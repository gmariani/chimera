import { bytesLabel, field, hex } from '../../core/bytes';
import type { Field } from '../../core/types';

/**
 * What the readers of a help file's parts share: reading values in order, each noted as a field named as helpdeco's
 * helpfile.txt names it (little-endian integers, strings ending in 0, and the "compressed" numbers of topics and
 * pictures); the budget of fields a file may make; what leads to a topic, named once the topics are read; and placing
 * the parts of unpacked data on the packed bytes they came from.
 */

export const n = (v: number) => v.toLocaleString('en-US');
export const plural = (count: number, one: string, many = /[^aeiou]y$/.test(one) ? `${one.slice(0, -1)}ies` : `${one}s`) => `${n(count)} ${count === 1 ? one : many}`;
export const h = (v: number, digits: number) => `0x${hex(v >>> 0, digits)}`;
export const quoted = (s: string) => `“${s}”`;
const ansi = new TextDecoder('windows-1252');
/** Text in Windows' Western character set. */
export const textOf = (bytes: Uint8Array) => ansi.decode(bytes);
/** The first line or so of some text, for a value in the tree. */
export const glimpse = (s: string, most = 80) => {
    const line = s.replace(/\s+/g, ' ').trim();
    return line.length > most ? `${line.slice(0, most)}…` : line;
};

/** Values broken out as fields, at most, across the whole help file: past it, parts are named whole. */
export const FIELD_BUDGET = 40_000;
/** Fields one list may take, so a long index can't starve the topics. */
const LIST_BUDGET = 3_000;

/** The fields a help file may still make. */
export class Budget {
    left = FIELD_BUDGET;

    /** Whether there's room for more. */
    get open(): boolean {
        return this.left > 0;
    }

    /** What one list may use: at most half of what's left, and LIST_BUDGET. Give it back what it doesn't use with `take`. */
    list(): Budget {
        const b = new Budget();
        b.left = Math.floor(Math.min(Math.max(0, this.left) / 2, LIST_BUDGET));
        return b;
    }

    /** Takes a field and all those in it. */
    take(...fields: Field[]): void {
        for (const f of fields) {
            this.left--;
            if (f.children) this.take(...f.children);
        }
    }
}

export const notBrokenDown = (offset: number, length: number, rest: string): Field =>
    field('Not broken down', offset, length, rest, 'More of it, not shown part by part: a help file this big has more parts than are broken down here.');

/** What names the topic something leads to, once the topics are read: by a TOPICOFFSET, a TOPICPOS, a context name's hash, or a topic's number. */
export interface TopicNames {
    offset(v: number): string | null;
    position(v: number): string | null;
    hash(v: number): string | null;
    number(v: number): string | null;
}

/** Fields whose value is where a topic is: the topic's title goes in them once every topic is known. */
export class References {
    private readonly list: { field: Field; kind: keyof TopicNames; value: number }[] = [];

    add(f: Field, kind: keyof TopicNames, value: number): Field {
        this.list.push({ field: f, kind, value });
        return f;
    }

    resolve(names: TopicNames): void {
        for (const { field: f, kind, value } of this.list) {
            const name = names[kind](value);
            if (name !== null) f.value = f.value ? `${f.value}: ${name}` : name;
        }
        this.list.length = 0;
    }
}

export interface Shown {
    note?: string;
    /** The value in words; the number itself without it. */
    show?: (v: number) => string | number;
    /** Shown as stored in hexadecimal. */
    hex?: boolean;
}

/** Reads values in order, noting each as a field. Reads past the end give 0, as Bytes does. */
export class HelpReader {
    fields: Field[] = [];

    constructor(
        readonly data: Uint8Array,
        public at: number,
        /** What's added to a place in `data` for a field's offset. */
        readonly shift = 0,
        /** Reads and makes no fields. */
        readonly quiet = false
    ) {}

    private byte(p: number): number {
        return this.data[p] ?? 0;
    }
    u8At(p: number): number {
        return this.byte(p);
    }
    u16At(p: number): number {
        return p + 2 <= this.data.length ? this.byte(p) | (this.byte(p + 1) << 8) : 0;
    }
    i16At(p: number): number {
        return (this.u16At(p) << 16) >> 16;
    }
    u32At(p: number): number {
        return p + 4 <= this.data.length ? (this.byte(p) | (this.byte(p + 1) << 8) | (this.byte(p + 2) << 16) | (this.byte(p + 3) << 24)) >>> 0 : 0;
    }
    i32At(p: number): number {
        return this.u32At(p) | 0;
    }

    push(f: Field): Field {
        if (!this.quiet) this.fields.push(f);
        return f;
    }

    private number(name: string, term: string | undefined, size: number, v: number, { note, show, hex: asHex }: Shown): number {
        if (!this.quiet) this.push(field(name, this.at + this.shift, size, show ? show(v) : asHex ? h(v, size * 2) : n(v), note, term, asHex ? h(v, size * 2) : v));
        this.at += size;
        return v;
    }

    u8(name: string, term: string | undefined, shown: Shown = {}): number {
        return this.number(name, term, 1, this.u8At(this.at), shown);
    }
    u16(name: string, term: string | undefined, shown: Shown = {}): number {
        return this.number(name, term, 2, this.u16At(this.at), shown);
    }
    i16(name: string, term: string | undefined, shown: Shown = {}): number {
        return this.number(name, term, 2, this.i16At(this.at), shown);
    }
    u32(name: string, term: string | undefined, shown: Shown = {}): number {
        return this.number(name, term, 4, this.u32At(this.at), shown);
    }
    i32(name: string, term: string | undefined, shown: Shown = {}): number {
        return this.number(name, term, 4, this.i32At(this.at), shown);
    }

    /**
     * A number written short when it's small: doubled, in the short form (a byte, or a word for a long), or doubled plus
     * 1 in one twice as long. A signed one has half the form's range added first.
     */
    packed(kind: 'word' | 'short' | 'long' | 'signed long' | 'unsigned long', name: string, term: string, { note, show }: Shown = {}): number {
        const wide = this.byte(this.at) & 1;
        const small = kind === 'word' || kind === 'short' ? 1 : 2;
        const size = wide ? small * 2 : small;
        const stored = size === 1 ? this.byte(this.at) : size === 2 ? this.u16At(this.at) : this.u32At(this.at);
        const added = kind === 'short' || kind === 'signed long' ? 2 ** (size * 8 - 2) : 0;
        const v = (stored >>> 1) - added;
        if (!this.quiet) {
            const f = field(name, this.at + this.shift, size, show ? show(v) : n(v), note, term, v);
            f.facts = [
                ['Written as', `${h(stored, size * 2)}: ${added ? `the number with ${h(added, size * 2)} added, doubled` : 'the number doubled'}${wide ? ', plus 1 to say it’s the longer form' : ''}`],
            ];
            this.push(f);
        }
        this.at += size;
        return v;
    }

    /** A string ending in 0, at most to `end`: its text. */
    string(name: string, term: string | undefined, end: number, note?: string): string {
        let z = this.at;
        while (z < end && this.byte(z)) z++;
        const text = textOf(this.data.subarray(this.at, z));
        const next = Math.min(z + 1, Math.max(end, this.at));
        if (!this.quiet) this.push(field(name, this.at + this.shift, next - this.at, text || '(empty)', note, term, text));
        this.at = next;
        return text;
    }

    /** A string with `size` bytes of its own, 0s after it when it's shorter. */
    fixed(name: string, term: string, size: number, note?: string): string {
        const text = textOf(this.data.subarray(this.at, this.at + size)).replace(/\0.*$/s, '');
        if (!this.quiet) this.push(field(name, this.at + this.shift, size, text || '(empty)', note, term, text));
        this.at += size;
        return text;
    }

    /** Bytes as they are, said by size. */
    bytes(name: string, term: string | undefined, size: number, note?: string): void {
        if (!this.quiet && size > 0) this.push(field(name, this.at + this.shift, size, bytesLabel(size), note, term));
        this.at += size;
    }

    /** A color: a COLORREF's red, green, blue and an unused byte, or (`size` 3) just the first three. */
    color(name: string, term: string, note?: string, size: 3 | 4 = 4): string {
        const rgb = Array.from({ length: 3 }, (_, i) => this.byte(this.at + i));
        const css = `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
        if (!this.quiet) this.push(field(name, this.at + this.shift, size, `${css} (red ${rgb[0]}, green ${rgb[1]}, blue ${rgb[2]})`, note, term, rgb.join(' ')));
        this.at += size;
        return css;
    }

    /** The fields `read` makes, as one field they're in. */
    group(name: string, term: string | undefined, read: () => string | number | void, note?: string): Field | null {
        if (this.quiet) {
            read();
            return null;
        }
        const outer = this.fields;
        const from = this.at;
        this.fields = [];
        const value = read();
        const f: Field = { ...field(name, from + this.shift, this.at - from, value ?? undefined, note, term), children: this.fields };
        this.fields = outer;
        this.fields.push(f);
        return f;
    }
}

/**
 * For data that was unpacked, where each of its bytes came from: for the byte at i, the first packed byte of the first
 * code that starts at i or after it, so that the parts of the unpacked data share the packed bytes out between them,
 * none twice. A part that a copy begun before it writes whole has none of its own.
 */
export type Origins = Int32Array;

/** Fills in the bytes no code starts at (-1), each with where the next code starts. */
export function finishOrigins(origins: Origins, size: number, used: number): Origins {
    const out = origins.subarray(0, size + 1);
    out[size] = used;
    for (let i = size - 1; i >= 0; i--) if (out[i] < 0) out[i] = out[i + 1];
    return out;
}

export interface Placing {
    /** Where the packed data is, and the unpacked data's first byte (in the fields' offsets) and size. */
    to: number;
    from: number;
    size: number;
    /** None when it isn't packed. */
    origins?: Origins;
    /** How a field says how many bytes it is unpacked, when that isn't how many it takes. */
    fact?: string;
}

/**
 * A field of unpacked data, and those in it, placed on the packed bytes they came from; null when it isn't in this piece
 * of the data. One that's also in another piece is named "(part)".
 */
export function placeField(f: Field, p: Placing): Field | null {
    const a = Math.max(f.offset, p.from);
    const z = Math.min(f.offset + f.length, p.from + p.size);
    if (a > z || (a === z && (f.length > 0 || a === p.from + p.size))) return null;
    const at = (i: number) => p.to + (p.origins ? p.origins[i - p.from] : i - p.from);
    const offset = at(a);
    const length = at(z) - offset;
    const whole = z - a === f.length;
    const out: Field = { ...f, offset, length };
    if (!whole) out.name = `${f.name} (part)`;
    if (p.origins && length !== z - a)
        out.facts = [...(f.facts ?? []), [p.fact ?? 'Unpacked', bytesLabel(z - a)], ...(length ? [] : ([['Packed', 'In the code before it, which writes this too']] as [string, string][]))];
    if (f.children) out.children = f.children.flatMap((c) => placeField(c, p) ?? []);
    return out;
}
