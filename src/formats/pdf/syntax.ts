/**
 * PDF's object syntax (ISO 32000-1:2008 sections 7.2 and 7.3; the same in ISO 32000-2:2020): the tokens, and the
 * objects made of them. Eight kinds of value: booleans, numbers, strings (literal, in parentheses, or hex, in angle
 * brackets), names (a slash, then bytes, any of them written #xx), arrays, dictionaries, null, and references to
 * other objects ("12 0 R"). Streams are a dictionary followed by bytes between "stream" and "endstream"; an indirect
 * object wraps a value as "12 0 obj ... endobj".
 *
 * Everything here records where it came from, so the structure tree can point at each key and value, and notes what a
 * scanner reading the bytes as they are would miss: a name spelled with escapes ("/J#61vaScript" is /JavaScript), a
 * key given twice (readers disagree on which counts).
 */

/** A name, as decoded. `escaped` is how it's written when that used #xx escapes. */
export class Name {
    constructor(
        readonly value: string,
        readonly escaped?: string
    ) {}
    toString(): string {
        return `/${this.value}`;
    }
}

export class Ref {
    constructor(
        readonly num: number,
        readonly gen: number
    ) {}
    get key(): string {
        return `${this.num} ${this.gen}`;
    }
    toString(): string {
        return `${this.num} ${this.gen} R`;
    }
}

export class Str {
    constructor(
        public bytes: Uint8Array,
        readonly hex: boolean,
        /** Where it is in the file (its delimiters included), when it's in the file and not in a decoded stream. */
        readonly at = -1,
        readonly end = -1
    ) {}

    /** How many bytes are encrypted, when there's no password to decrypt them with: `bytes` only says that they are. */
    sealed?: number;
}

/** What stands in for a string's text while it's encrypted. */
export const SEALED = '(encrypted)';

export interface DictEntry {
    key: string;
    /** How the key is written, when that's with escapes. */
    escaped?: string;
    value: Value;
    /** The key's start, and the value's end. */
    at: number;
    valueAt: number;
    end: number;
}

export class Dict {
    readonly entries: DictEntry[] = [];
    readonly map = new Map<string, Value>();
    /** Keys given more than once: the first is kept. */
    readonly repeated: string[] = [];
    at = -1;
    end = -1;

    get(key: string): Value | undefined {
        return this.map.get(key);
    }
    has(key: string): boolean {
        return this.map.has(key);
    }
    /** The value of a name entry (/Type /Page gives "Page"), or null. */
    name(key: string): string | null {
        const v = this.map.get(key);
        return v instanceof Name ? v.value : null;
    }
}

/** A stream: its dictionary, and where its bytes are. */
export class Stream {
    constructor(
        readonly dict: Dict,
        /** The bytes as stored (still encoded, and encrypted if the file is), a view into the file or a decoded stream. */
        readonly raw: Uint8Array,
        /** Where they are in the file, or -1 inside a decoded stream (an object stream can't hold streams, so that's only inline images). */
        readonly dataAt: number
    ) {}
}

export type Value = null | boolean | number | Name | Str | Value[] | Dict | Ref | Stream;

/** Where each element of an array is, for the structure tree. */
export const ARRAY_SPANS = new WeakMap<Value[], [number, number][]>();

/** The bytes aren't PDF syntax: where, and why. */
export class PdfSyntaxError extends Error {
    override name = 'PdfSyntaxError';
    constructor(
        message: string,
        readonly at: number
    ) {
        super(message);
    }
}

/** Arrays and dictionaries inside each other this deep, and no deeper: past it a file is made to exhaust a reader's stack. */
export const MAX_DEPTH = 64;

/** Whitespace (section 7.2.2, table 1) and delimiters (table 2). */
export const WHITE = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) WHITE[c] = 1;
export const DELIMITER = new Uint8Array(256);
for (const c of '()<>[]{}/%') DELIMITER[c.charCodeAt(0)] = 1;
const regular = (c: number) => !WHITE[c] && !DELIMITER[c];
const HEX = new Int8Array(256).fill(-1);
for (let i = 0; i < 16; i++) HEX['0123456789abcdef'.charCodeAt(i)] = HEX['0123456789ABCDEF'.charCodeAt(i)] = i;
/** What each escape in a literal string stands for (section 7.3.4.2, table 3), -1 for the rest. */
const ESCAPES = new Int16Array(256).fill(-1);
for (const [c, v] of [
    ['n', 10],
    ['r', 13],
    ['t', 9],
    ['b', 8],
    ['f', 12],
    ['(', 0x28],
    [')', 0x29],
    ['\\', 0x5c],
] as const)
    ESCAPES[c.charCodeAt(0)] = v;
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)$/;

/** What a reader of the bytes as they stand would read differently: for the notes on hiding. */
export interface SyntaxNotes {
    /** Names written with escapes: as decoded, then as written. */
    escaped: Map<string, string>;
    /** Dictionaries with a key given twice: the keys. */
    repeated: string[];
}

export const newNotes = (): SyntaxNotes => ({ escaped: new Map(), repeated: [] });

export type Token =
    | { kind: 'value'; value: Value; at: number; end: number }
    /** A bare word: obj, endobj, R, stream, true and false aside, and every operator in a content stream. */
    | { kind: 'word'; word: string; at: number; end: number }
    /** ] or >>, or { and } (in PostScript calculator functions). */
    | { kind: 'mark'; mark: string; at: number; end: number }
    | { kind: 'end'; at: number };

const latin1 = (bytes: Uint8Array, from: number, to: number) => {
    let s = '';
    for (let i = from; i < to; i++) s += String.fromCharCode(bytes[i]);
    return s;
};

/** Reads tokens and values from `data`, between `pos` and `end`. */
export class Lexer {
    pos: number;

    constructor(
        readonly data: Uint8Array,
        pos = 0,
        readonly end = data.length,
        readonly notes: SyntaxNotes = newNotes(),
        /** Where `data` sits in the file, when it's part of it: positions in the file are `base + pos`, or -1 when it's decoded. */
        readonly base = 0
    ) {
        this.pos = pos;
    }

    private place(at: number): number {
        return this.base < 0 ? -1 : this.base + at;
    }

    /** Past whitespace and comments. */
    skip(): void {
        const { data, end } = this;
        while (this.pos < end) {
            const c = data[this.pos];
            if (WHITE[c]) this.pos++;
            else if (c === 0x25) {
                while (this.pos < end && data[this.pos] !== 10 && data[this.pos] !== 13) this.pos++;
            } else break;
        }
    }

    /** The word at the current position, without taking it, or null if it's something else. */
    peekWord(): string | null {
        this.skip();
        let p = this.pos;
        while (p < this.end && regular(this.data[p])) p++;
        return p > this.pos ? latin1(this.data, this.pos, p) : null;
    }

    /** True if the bytes at the current position are `word`, as a whole token. */
    at(word: string): boolean {
        this.skip();
        const p = this.pos;
        if (p + word.length > this.end) return false;
        for (let i = 0; i < word.length; i++) if (this.data[p + i] !== word.charCodeAt(i)) return false;
        return p + word.length === this.end || !regular(this.data[p + word.length]);
    }

    next(depth = 0): Token {
        this.skip();
        const { data, end } = this;
        const at = this.pos;
        if (at >= end) return { kind: 'end', at };
        const c = data[at];
        switch (c) {
            case 0x28: // (
                return { kind: 'value', value: this.literal(), at, end: this.pos };
            case 0x3c: // <
                if (data[at + 1] === 0x3c) {
                    this.pos += 2;
                    return { kind: 'value', value: this.dict(depth, at), at, end: this.pos };
                }
                return { kind: 'value', value: this.hexString(), at, end: this.pos };
            case 0x3e: // >
                if (data[at + 1] === 0x3e) {
                    this.pos += 2;
                    return { kind: 'mark', mark: '>>', at, end: this.pos };
                }
                throw new PdfSyntaxError('A lone “>”, outside a hex string or dictionary.', this.place(at));
            case 0x5b: // [
                this.pos++;
                return { kind: 'value', value: this.array(depth, at), at, end: this.pos };
            case 0x5d: // ]
            case 0x7b: // {
            case 0x7d: // }
                this.pos++;
                return { kind: 'mark', mark: String.fromCharCode(c), at, end: this.pos };
            case 0x29: // )
                throw new PdfSyntaxError('A “)” with no string open.', this.place(at));
            case 0x2f: // /
                return { kind: 'value', value: this.name(), at, end: this.pos };
        }
        let p = at;
        while (p < end && regular(data[p])) p++;
        const word = latin1(data, at, p);
        this.pos = p;
        if (NUMBER.test(word)) return { kind: 'value', value: Number(word), at, end: p };
        if (word === 'true' || word === 'false') return { kind: 'value', value: word === 'true', at, end: p };
        if (word === 'null') return { kind: 'value', value: null, at, end: p };
        return { kind: 'word', word, at, end: p };
    }

    /** A value; a whole number may turn out to start a reference ("12 0 R"). */
    value(depth = 0): Value {
        const t = this.next(depth);
        if (t.kind === 'value') return this.maybeRef(t.value, t.at);
        if (t.kind === 'end') throw new PdfSyntaxError('The data ends where a value should be.', this.place(t.at));
        throw new PdfSyntaxError(`“${t.kind === 'word' ? t.word : t.mark}” where a value should be.`, this.place(t.at));
    }

    /** After a whole number: if two more tokens make "gen R", the reference. */
    maybeRef(v: Value, at: number): Value {
        if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || !/^\d/.test(latin1(this.data, at, at + 1))) return v;
        const save = this.pos;
        this.skip();
        let p = this.pos;
        while (p < this.end && this.data[p] >= 0x30 && this.data[p] <= 0x39) p++;
        if (p > this.pos && p < this.end && WHITE[this.data[p]]) {
            const gen = Number(latin1(this.data, this.pos, p));
            this.pos = p;
            if (this.at('R')) {
                this.pos += 1;
                return new Ref(v, gen);
            }
        }
        this.pos = save;
        return v;
    }

    private literal(): Str {
        const { data, end } = this;
        const start = this.pos;
        let p = start + 1;
        let depth = 1;
        let out = new Uint8Array(64);
        let n = 0;
        const push = (b: number) => {
            if (n === out.length) {
                const bigger = new Uint8Array(out.length * 2);
                bigger.set(out);
                out = bigger;
            }
            out[n++] = b;
        };
        while (p < end) {
            const c = data[p++];
            if (c === 0x5c) {
                if (p >= end) break;
                const e = data[p++];
                if (ESCAPES[e] >= 0) push(ESCAPES[e]);
                else if (e >= 0x30 && e <= 0x37) {
                    let v = e - 0x30;
                    for (let k = 0; k < 2 && p < end && data[p] >= 0x30 && data[p] <= 0x37; k++) v = v * 8 + data[p++] - 0x30;
                    push(v & 0xff);
                } else if (e === 13) {
                    if (data[p] === 10) p++;
                } else if (e !== 10) push(e); // A backslash before anything else is ignored (section 7.3.4.2).
            } else if (c === 0x28) {
                depth++;
                push(c);
            } else if (c === 0x29) {
                if (--depth === 0) {
                    this.pos = p;
                    return new Str(out.slice(0, n), false, this.place(start), this.place(p));
                }
                push(c);
            } else if (c === 13) {
                // An end of line in a string is read as a line feed, however it's written.
                push(10);
                if (data[p] === 10) p++;
            } else push(c);
        }
        throw new PdfSyntaxError('A string that never ends: its “(” has no matching “)”.', this.place(start));
    }

    private hexString(): Str {
        const { data, end } = this;
        const start = this.pos;
        let p = start + 1;
        const out: number[] = [];
        let high = -1;
        while (p < end && data[p] !== 0x3e) {
            const c = data[p++];
            if (WHITE[c]) continue;
            const v = HEX[c];
            if (v < 0) throw new PdfSyntaxError(`A hex string with “${String.fromCharCode(c)}” in it, which isn’t a hex digit.`, this.place(p - 1));
            if (high < 0) high = v;
            else {
                out.push((high << 4) | v);
                high = -1;
            }
        }
        if (p >= end) throw new PdfSyntaxError('A hex string that never ends: its “<” has no matching “>”.', this.place(start));
        // An odd digit at the end is as if followed by 0 (section 7.3.4.3).
        if (high >= 0) out.push(high << 4);
        this.pos = p + 1;
        return new Str(Uint8Array.from(out), true, this.place(start), this.place(p + 1));
    }

    private name(): Name {
        const { data, end } = this;
        const start = this.pos;
        let p = start + 1;
        let escaped = false;
        let value = '';
        while (p < end && regular(data[p])) {
            const c = data[p];
            if (c === 0x23 && p + 2 < end && HEX[data[p + 1]] >= 0 && HEX[data[p + 2]] >= 0) {
                value += String.fromCharCode((HEX[data[p + 1]] << 4) | HEX[data[p + 2]]);
                escaped = true;
                p += 3;
            } else {
                value += String.fromCharCode(c);
                p++;
            }
        }
        this.pos = p;
        if (!escaped) return new Name(value);
        const written = latin1(data, start, p);
        this.notes.escaped.set(value, written);
        return new Name(value, written);
    }

    private array(depth: number, start: number): Value[] {
        if (depth >= MAX_DEPTH)
            throw new PdfSyntaxError(`Arrays and dictionaries nested more than ${MAX_DEPTH} deep: no real file needs that, and it’s a way to exhaust a reader’s stack.`, this.place(start));
        const out: Value[] = [];
        const spans: [number, number][] = [];
        for (;;) {
            const t = this.next(depth + 1);
            if (t.kind === 'mark' && t.mark === ']') break;
            if (t.kind === 'end') throw new PdfSyntaxError('An array that never ends: its “[” has no matching “]”.', this.place(start));
            if (t.kind !== 'value') throw new PdfSyntaxError(`“${t.kind === 'word' ? t.word : t.mark}” in an array, where a value should be.`, this.place(t.at));
            out.push(this.maybeRef(t.value, t.at));
            spans.push([this.place(t.at), this.place(this.pos)]);
        }
        ARRAY_SPANS.set(out, spans);
        return out;
    }

    private dict(depth: number, start: number): Dict {
        if (depth >= MAX_DEPTH)
            throw new PdfSyntaxError(`Arrays and dictionaries nested more than ${MAX_DEPTH} deep: no real file needs that, and it’s a way to exhaust a reader’s stack.`, this.place(start));
        const d = new Dict();
        d.at = this.place(start);
        for (;;) {
            const k = this.next(depth + 1);
            if (k.kind === 'mark' && k.mark === '>>') break;
            if (k.kind === 'end') throw new PdfSyntaxError('A dictionary that never ends: its “<<” has no matching “>>”.', this.place(start));
            if (k.kind !== 'value' || !(k.value instanceof Name)) throw new PdfSyntaxError('A dictionary’s key that isn’t a name.', this.place(k.at));
            this.skip();
            const valueAt = this.pos;
            // A key with no value before the end (">>" straight after it) is read as null, as Acrobat does.
            let value: Value;
            if (this.data[this.pos] === 0x3e && this.data[this.pos + 1] === 0x3e) value = null;
            else value = this.value(depth + 1);
            const key = k.value.value;
            if (d.map.has(key)) {
                d.repeated.push(key);
                this.notes.repeated.push(key);
            } else {
                d.map.set(key, value);
                d.entries.push({ key, escaped: k.value.escaped, value, at: this.place(k.at), valueAt: this.place(valueAt), end: this.place(this.pos) });
            }
        }
        d.end = this.place(this.pos);
        return d;
    }
}

/** Where `pattern` next appears in `data`, from `from` up to `to`, or -1. */
export function indexOf(data: Uint8Array, pattern: string, from = 0, to = data.length): number {
    const first = pattern.charCodeAt(0);
    const last = to - pattern.length;
    outer: for (let i = Math.max(0, from); i <= last; i++) {
        if (data[i] !== first) continue;
        for (let k = 1; k < pattern.length; k++) if (data[i + k] !== pattern.charCodeAt(k)) continue outer;
        return i;
    }
    return -1;
}

/** Where `pattern` last appears in `data` before `before`, or -1. */
export function lastIndexOf(data: Uint8Array, pattern: string, before = data.length, after = 0): number {
    const first = pattern.charCodeAt(0);
    outer: for (let i = Math.min(before, data.length) - pattern.length; i >= after; i--) {
        if (data[i] !== first) continue;
        for (let k = 1; k < pattern.length; k++) if (data[i + k] !== pattern.charCodeAt(k)) continue outer;
        return i;
    }
    return -1;
}

/** A value as it's written, short: for the structure tree. */
export function show(v: Value | undefined, room = 80): string {
    const out = describe(v, room);
    return out.length > room ? `${out.slice(0, room - 1)}…` : out;
}

function describe(v: Value | undefined, room: number): string {
    if (v === undefined) return '';
    if (v === null) return 'null';
    if (typeof v === 'boolean' || typeof v === 'number') return String(v);
    if (v instanceof Name) return String(v);
    if (v instanceof Ref) return String(v);
    if (v instanceof Str) return stringText(v);
    if (v instanceof Stream) return 'stream';
    if (v instanceof Dict) {
        const type = v.name('Type');
        return `<< ${type ? `/Type /${type} ` : ''}${v.entries.length} ${v.entries.length === 1 ? 'entry' : 'entries'} >>`;
    }
    const parts: string[] = [];
    let length = 2;
    for (const item of v) {
        const s = describe(item, room);
        length += s.length + 1;
        if (length > room) {
            parts.push(`… ${v.length} in all`);
            break;
        }
        parts.push(s);
    }
    return `[${parts.join(' ')}]`;
}

/** A string as a person would read it: text in quotes, or its bytes in hex when it isn't text. */
export function stringText(s: Str): string {
    if (s.sealed !== undefined) return `encrypted, ${s.sealed.toLocaleString('en-US')} ${s.sealed === 1 ? 'byte' : 'bytes'}`;
    const text = textString(s.bytes);
    // eslint-disable-next-line no-control-regex
    if (!/[\u0000-\u0008\u000b\u000e-\u001f�]/.test(text)) return JSON.stringify(text);
    return `<${Array.from(s.bytes.subarray(0, 64), (b) => b.toString(16).padStart(2, '0')).join('')}${s.bytes.length > 64 ? '…' : ''}>`;
}

/**
 * PDFDocEncoding (Annex D.3): Latin-1, but for 0x18 to 0x1F (accents), 0x80 to 0x9F (typographic marks), and 0x7F,
 * 0x9F and 0xAD, which it leaves undefined.
 */
const PDF_DOC: Record<number, number> = {
    0x18: 0x02d8, 0x19: 0x02c7, 0x1a: 0x02c6, 0x1b: 0x02d9, 0x1c: 0x02dd, 0x1d: 0x02db, 0x1e: 0x02da, 0x1f: 0x02dc,
    0x80: 0x2022, 0x81: 0x2020, 0x82: 0x2021, 0x83: 0x2026, 0x84: 0x2014, 0x85: 0x2013, 0x86: 0x0192, 0x87: 0x2044, 0x88: 0x2039, 0x89: 0x203a, 0x8a: 0x2212, 0x8b: 0x2030,
    0x8c: 0x201e, 0x8d: 0x201c, 0x8e: 0x201d, 0x8f: 0x2018, 0x90: 0x2019, 0x91: 0x201a, 0x92: 0x2122, 0x93: 0xfb01, 0x94: 0xfb02, 0x95: 0x0141, 0x96: 0x0152, 0x97: 0x0160,
    0x98: 0x0178, 0x99: 0x017d, 0x9a: 0x0131, 0x9b: 0x0142, 0x9c: 0x0153, 0x9d: 0x0161, 0x9e: 0x017e, 0xa0: 0x20ac,
}; // prettier-ignore

/** A text string (section 7.9.2.2): UTF-16BE after its byte order mark, UTF-8 after its own (PDF 2.0), or PDFDocEncoding. */
export function textString(bytes: Uint8Array): string {
    if (bytes[0] === 0xfe && bytes[1] === 0xff) {
        let s = '';
        for (let i = 2; i + 1 < bytes.length; i += 2) s += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
        return s;
    }
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder().decode(bytes.subarray(3));
    let s = '';
    for (const b of bytes) s += String.fromCharCode(PDF_DOC[b] ?? b);
    return s;
}

/** Text in PDFDocEncoding, or null when it has a character that isn't in it. */
export function pdfDocBytes(text: string): Uint8Array | null {
    const out: number[] = [];
    for (const c of text) {
        const at = c.codePointAt(0)!;
        const special = Object.keys(PDF_DOC).find((k) => PDF_DOC[Number(k)] === at);
        if (special === undefined && (at > 0xff || PDF_DOC[at] !== undefined)) return null;
        out.push(special === undefined ? at : Number(special));
    }
    return Uint8Array.from(out);
}

/** A date (section 7.9.4): D:YYYYMMDDHHmmSSOHH'mm, any part after the year left out. As "2024-05-01 12:00:00 +02:00", or null when it isn't one. */
export function dateString(text: string): string | null {
    const m = /^(?:D:)?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?\s*(Z|[+-])?(\d{2})?'?(\d{2})?'?$/.exec(text.trim());
    if (!m) return null;
    const [, y, mo = '01', d = '01', h = '00', mi = '00', s = '00', zone, zh, zm = '00'] = m;
    const zoneText = zone === 'Z' ? ' UTC' : zone && zh ? ` ${zone}${zh}:${zm}` : '';
    return `${y}-${mo}-${d} ${h}:${mi}:${s}${zoneText}`;
}
