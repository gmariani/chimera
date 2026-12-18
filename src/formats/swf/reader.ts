import { bytesLabel, field, hex } from '../../core/bytes';
import type { Field } from '../../core/types';
import { type Flag, flagsField } from '../pe-fields';

/**
 * Reading a SWF's values in order, each noted as a field named as the SWF File Format Specification (version 19) names
 * it: little-endian integers, NUL-terminated strings (UTF-8 from SWF 6, the system's code page before), and the
 * bit-packed records (RECT, MATRIX, CXFORM, shape records), whose values are bits read most significant first, starting
 * on a byte. Past the budget for fields, a reader goes on reading quietly, to find where things end, making none.
 */

export const n = (v: number) => v.toLocaleString('en-US');
export const plural = (count: number, word: string) => `${n(count)} ${count === 1 ? word : /[^aeiou]y$/.test(word) ? `${word.slice(0, -1)}ies` : /(s|x|ch)$/.test(word) ? `${word}es` : `${word}s`}`;
export const h = (v: number, digits = 2) => `0x${hex(v, digits)}`;
/** Twips (a twentieth of a pixel) as pixels. */
export const px = (twips: number) => +(twips / 20).toFixed(2);
export const pixels = (twips: number) => `${px(twips)} px`;
export const yesNo = (v: number) => (v ? 'Yes' : 'No');

/** Values broken out as fields, at most, across the whole movie: past it, long lists end in one "Not broken down" field. */
export const FIELD_BUDGET = 40_000;
/** Fields one list may take, so one long list can't starve the rest of the movie. */
const LIST_BUDGET = 3_000;

/** The fields a movie may still make. */
export class Budget {
    left = FIELD_BUDGET;

    /** How many of a list's items, each about `cost` fields, may be broken out: at most half of what's left, and LIST_BUDGET. */
    allow(cost: number): number {
        return Math.floor(Math.min(Math.max(0, this.left) / 2, LIST_BUDGET) / Math.max(1, cost));
    }
}

export const notBrokenDown = (offset: number, length: number, rest: string): Field =>
    field('Not broken down', offset, length, rest, 'More of it, not shown part by part: a movie this big has more parts than are broken down here.');

/** What's found wrong inside tags, by kind: how many times, and where first. */
export class Problems {
    readonly found = new Map<string, { first: string; count: number }>();
    add(kind: string, where: string): void {
        const p = this.found.get(kind);
        if (p) p.count++;
        else this.found.set(kind, { first: where, count: 1 });
    }
}

/** Thrown for a read past the end of what's being read: the tag, or a part of it with its own length. */
export class PastEnd extends Error {
    constructor(what?: string) {
        super(what ? `Its ${what} would run past the end of the tag.` : 'It ends before what the spec says it holds.');
    }
}

const decoders = new Map<string, TextDecoder>();
const decoder = (label: string) => {
    let d = decoders.get(label);
    if (!d) decoders.set(label, (d = new TextDecoder(label)));
    return d;
};

export class SwfReader {
    fields: Field[] = [];
    /** True past the budget: values are read, and no fields made. */
    quiet = false;
    readonly view: DataView;

    constructor(
        readonly data: Uint8Array,
        public at: number,
        readonly end: number,
        readonly version: number,
        readonly budget: Budget
    ) {
        this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    }

    get left(): number {
        return this.end - this.at;
    }

    /** A reader of the next `length` bytes only, sharing this one's budget and quiet. */
    sub(length: number): SwfReader {
        const s = new SwfReader(this.data, this.at, Math.min(this.end, this.at + length), this.version, this.budget);
        s.quiet = this.quiet;
        return s;
    }

    take(count: number, what?: string): number {
        if (count < 0 || this.at + count > this.end) throw new PastEnd(what);
        const at = this.at;
        this.at += count;
        return at;
    }

    push<F extends Field>(f: F): F {
        if (!this.quiet) {
            this.fields.push(f);
            this.budget.left--;
        }
        return f;
    }

    private number(name: string, term: string, size: number, get: (at: number) => number, note?: string, show?: (v: number) => string | number): number {
        const at = this.take(size, name.toLowerCase());
        const v = get(at);
        if (!this.quiet) this.push(field(name, at, size, show ? show(v) : n(v), note, term, v));
        return v;
    }

    u8(name: string, term: string, note?: string, show?: (v: number) => string | number): number {
        return this.number(name, term, 1, (at) => this.data[at], note, show);
    }
    u16(name: string, term: string, note?: string, show?: (v: number) => string | number): number {
        return this.number(name, term, 2, (at) => this.view.getUint16(at, true), note, show);
    }
    s16(name: string, term: string, note?: string, show?: (v: number) => string | number): number {
        return this.number(name, term, 2, (at) => this.view.getInt16(at, true), note, show);
    }
    u24(name: string, term: string, note?: string, show?: (v: number) => string | number): number {
        return this.number(name, term, 3, (at) => this.data[at] | (this.data[at + 1] << 8) | (this.data[at + 2] << 16), note, show);
    }
    u32(name: string, term: string, note?: string, show?: (v: number) => string | number): number {
        return this.number(name, term, 4, (at) => this.view.getUint32(at, true), note, show);
    }
    s32(name: string, term: string, note?: string, show?: (v: number) => string | number): number {
        return this.number(name, term, 4, (at) => this.view.getInt32(at, true), note, show);
    }
    f32(name: string, term: string, note?: string): number {
        return this.number(
            name,
            term,
            4,
            (at) => this.view.getFloat32(at, true),
            note,
            (v) => +v.toPrecision(7)
        );
    }
    f64(name: string, term: string, note?: string): number {
        return this.number(
            name,
            term,
            8,
            (at) => this.view.getFloat64(at, true),
            note,
            (v) => String(v)
        );
    }
    /** FLOAT16: a sign bit, 5 bits of exponent, 10 of fraction. */
    f16(name: string, term: string, note?: string): number {
        return this.number(
            name,
            term,
            2,
            (at) => half(this.view.getUint16(at, true)),
            note,
            (v) => +v.toPrecision(5)
        );
    }
    /** FIXED8: a signed 8.8 fixed-point number, the fraction's byte first. */
    fixed8(name: string, term: string, note?: string, show?: (v: number) => string | number): number {
        return this.number(name, term, 2, (at) => this.view.getInt16(at, true) / 256, note, show ?? ((v) => v));
    }
    /** FIXED: a signed 16.16 fixed-point number, the fraction's two bytes first. */
    fixed(name: string, term: string, note?: string, show?: (v: number) => string | number): number {
        return this.number(name, term, 4, (at) => this.view.getInt32(at, true) / 65536, note, show ?? ((v) => +v.toFixed(5)));
    }

    /** A byte (or more) of flags, each a field of its own. */
    flags(name: string, term: string, size: 1 | 2 | 4, flags: Flag[], note: string, read?: (at: number) => number): number {
        const at = this.take(size, name.toLowerCase());
        const v = read ? read(at) : size === 1 ? this.data[at] : size === 2 ? this.view.getUint16(at, true) : this.view.getUint32(at, true);
        if (!this.quiet) {
            this.push(flagsField(name, at, size, v, flags, note, term));
            this.budget.left -= flags.length;
        }
        return v;
    }

    /** EncodedU32: 7 bits per byte, low first, while the top bit is set (up to 5 bytes). */
    encodedU32(name: string, term: string, note?: string, show?: (v: number) => string | number): number {
        const start = this.at;
        let v = 0;
        for (let i = 0; i < 5; i++) {
            const b = this.data[this.take(1, name.toLowerCase())];
            v += (b & 0x7f) * 2 ** (7 * i);
            if (!(b & 0x80)) break;
        }
        // Only 32 bits are kept: a fifth byte's extra bits are dropped, as Flash Player drops them.
        v = v % 2 ** 32;
        this.push(field(name, start, this.at - start, show ? show(v) : n(v), note, term, v));
        return v;
    }

    text(bytes: Uint8Array): string {
        return decoder(this.version >= 6 ? 'utf-8' : 'windows-1252').decode(bytes);
    }

    /** STRING: characters up to a NUL. One the tag ends without counts as cut short (`unended` says so). */
    string(name: string, term: string, note?: string, unended?: () => void): string {
        let stop = this.at;
        while (stop < this.end && this.data[stop] !== 0) stop++;
        if (stop >= this.end) {
            if (unended) unended();
            else throw new PastEnd(name.toLowerCase());
        }
        const text = this.text(this.data.subarray(this.at, stop));
        const length = Math.min(stop + 1, this.end) - this.at;
        this.push(field(name, this.at, length, text, note ?? 'Text, ending with a 0 byte.', term));
        this.at += length;
        return text;
    }

    bytes(name: string, term: string | undefined, length: number, note?: string, value?: string): Uint8Array {
        const count = Math.max(0, Math.min(length, this.left));
        const at = this.take(count);
        this.push(field(name, at, count, value ?? bytesLabel(count), note, term));
        return this.data.subarray(at, at + count);
    }

    /** RGB, RGBA and ARGB: a color's bytes, in that order. */
    color(name: string, term: string, kind: 'RGB' | 'RGBA' | 'ARGB', note?: string): string {
        const size = kind === 'RGB' ? 3 : 4;
        const at = this.take(size, name.toLowerCase());
        const d = this.data;
        const [r, g, b, a] = kind === 'ARGB' ? [d[at + 1], d[at + 2], d[at + 3], d[at]] : [d[at], d[at + 1], d[at + 2], size === 4 ? d[at + 3] : 255];
        const css = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
        const value = kind === 'RGB' ? css : `${css}, ${a === 255 ? 'opaque' : a === 0 ? 'transparent' : `${Math.round((a / 255) * 100)}% opaque`}`;
        this.push(field(name, at, size, value, note ?? `A color: red, green and blue${kind === 'RGB' ? '' : ', and alpha (0 transparent, 255 opaque)'}, a byte each.`, term, kind));
        return value;
    }

    /** Bits from here; `done` moves this reader past them, to the next byte. */
    bits(): SwfBits {
        return new SwfBits(this, this.at * 8, this.end);
    }

    /** Groups the fields read since `from` (an index in `fields`) under one, from `start` to here. */
    group(name: string, term: string | undefined, from: number, start: number, value?: string, note?: string): Field {
        const children = this.fields.splice(from);
        const f: Field = { name, offset: start, length: this.at - start, value, note, children };
        if (term) f.term = term;
        if (!this.quiet) {
            this.fields.push(f);
            this.budget.left--;
        }
        return f;
    }

    /**
     * Reads a list's items, breaking out as many as the budget allows (each about `cost` fields) and reading the rest
     * quietly into one "Not broken down" field. `more` says whether there's another (`i` counts from 0).
     */
    list(cost: number, more: (i: number) => boolean, read: (i: number) => void, what: string): number {
        const allowed = this.quiet ? 0 : this.budget.allow(cost);
        let i = 0;
        for (; i < allowed && more(i); i++) read(i);
        if (!more(i)) return i;
        const start = this.at;
        const was = this.quiet;
        this.quiet = true;
        const shown = i;
        try {
            for (; more(i); i++) read(i);
        } finally {
            this.quiet = was;
            this.push(notBrokenDown(start, this.at - start, `${plural(i - shown, what)} more`));
        }
        return i;
    }

    /** RECT: how many bits each value has (5 bits), then Xmin, Xmax, Ymin and Ymax, in twips. */
    rect(name: string, term: string, note?: string): { xMin: number; xMax: number; yMin: number; yMax: number } {
        const start = this.at;
        const from = this.fields.length;
        const b = this.bits();
        const bits = b.ub('Bits per value', 'Nbits', 5, 'How many bits each of the four values after takes.');
        const side = (label: string, t: string, what: string) => b.sb(label, t, bits, `Where its ${what} is, in twips (a twentieth of a pixel).`, pixels);
        const xMin = side('Left', 'Xmin', 'left edge');
        const xMax = side('Right', 'Xmax', 'right edge');
        const yMin = side('Top', 'Ymin', 'top edge');
        const yMax = side('Bottom', 'Ymax', 'bottom edge');
        b.done();
        this.group(name, term, from, start, `${px(xMax - xMin)} × ${px(yMax - yMin)} px at (${px(xMin)}, ${px(yMin)})`, note ?? 'A rectangle, bit-packed, in twips (a twentieth of a pixel).');
        return { xMin, xMax, yMin, yMax };
    }

    /** MATRIX: an optional scale and rotation (16.16 fixed point), then the translation in twips. */
    matrix(name: string, term: string, note?: string): string {
        const start = this.at;
        const from = this.fields.length;
        const b = this.bits();
        const parts: string[] = [];
        const factor = (v: number) => +v.toFixed(4);
        if (b.ub('Has scale', 'HasScale', 1, 'Whether a scale follows.', yesNo)) {
            const bits = b.ub('Scale bits', 'NScaleBits', 5, 'How many bits each scale takes.');
            const x = b.fb('Scale x', 'ScaleX', bits, 'How much it’s stretched across: 1 is its own size. 16.16 fixed point.', factor);
            const y = b.fb('Scale y', 'ScaleY', bits, 'How much it’s stretched down: 1 is its own size. 16.16 fixed point.', factor);
            if (x !== 1 || y !== 1) parts.push(`scale ${factor(x)} × ${factor(y)}`);
        }
        if (b.ub('Has rotation', 'HasRotate', 1, 'Whether a rotation (or skew) follows.', yesNo)) {
            const bits = b.ub('Rotation bits', 'NRotateBits', 5, 'How many bits each value of the rotation takes.');
            const r0 = b.fb('Rotate and skew 0', 'RotateSkew0', bits, 'The first of the two values that rotate and skew it. 16.16 fixed point.', factor);
            const r1 = b.fb('Rotate and skew 1', 'RotateSkew1', bits, 'The second of the two values that rotate and skew it. 16.16 fixed point.', factor);
            if (r0 || r1) parts.push(`rotate/skew ${factor(r0)}, ${factor(r1)}`);
        }
        const bits = b.ub('Move bits', 'NTranslateBits', 5, 'How many bits each of the two moves takes.');
        const x = b.sb('Move x', 'TranslateX', bits, 'How far it’s moved across, in twips (a twentieth of a pixel).', pixels);
        const y = b.sb('Move y', 'TranslateY', bits, 'How far it’s moved down, in twips.', pixels);
        b.done();
        if (x || y || !parts.length) parts.unshift(`move ${px(x)}, ${px(y)} px`);
        const value = parts.join('; ');
        this.group(name, term, from, start, value, note ?? 'Where it goes and how it’s turned and stretched: a scale and a rotation, each if it has one, then a move.');
        return value;
    }

    /** CXFORM and CXFORMWITHALPHA: multiply terms (8.8 fixed point) and add terms, each if it has them. */
    cxform(name: string, term: string, alpha: boolean, note?: string): string {
        const start = this.at;
        const from = this.fields.length;
        const b = this.bits();
        const add = b.ub('Has add terms', 'HasAddTerms', 1, 'Whether numbers to add to each channel follow.', yesNo);
        const mult = b.ub('Has multiply terms', 'HasMultTerms', 1, 'Whether numbers to multiply each channel by follow.', yesNo);
        const bits = b.ub('Bits per value', 'Nbits', 4, 'How many bits each number after takes.');
        const channels = alpha ? ['Red', 'Green', 'Blue', 'Alpha'] : ['Red', 'Green', 'Blue'];
        const parts: string[] = [];
        if (mult) {
            const vs = channels.map((c) =>
                b.sb(`${c} multiply`, `${c}MultTerm`, bits, `What the ${c.toLowerCase()} channel is multiplied by, in 256ths: 256 leaves it as it is.`, (v) => `× ${+(v / 256).toFixed(3)}`)
            );
            parts.push(`multiply ${vs.map((v) => +(v / 256).toFixed(3)).join(', ')}`);
        }
        if (add) {
            const vs = channels.map((c) => b.sb(`${c} add`, `${c}AddTerm`, bits, `What’s added to the ${c.toLowerCase()} channel, after it’s multiplied (from −255 to 255).`));
            parts.push(`add ${vs.join(', ')}`);
        }
        b.done();
        const value = parts.join('; ') || 'None';
        this.group(name, term, from, start, value, note ?? `A change to the colors: each channel (red, green, blue${alpha ? ', alpha' : ''}) multiplied, then added to.`);
        return value;
    }
}

/** FLOAT16 (IEEE 754 half precision) as a number. */
function half(v: number): number {
    const sign = v & 0x8000 ? -1 : 1;
    const exponent = (v >> 10) & 0x1f;
    const fraction = v & 0x3ff;
    if (exponent === 0) return sign * fraction * 2 ** -24;
    if (exponent === 31) return fraction ? NaN : sign * Infinity;
    return sign * (1 + fraction / 1024) * 2 ** (exponent - 15);
}

/** Bits, most significant first, made into fields covering the bytes they touch. */
export class SwfBits {
    constructor(
        private readonly r: SwfReader,
        private bit: number,
        private readonly end: number
    ) {}

    get position(): number {
        return this.bit;
    }

    /** The next `count` bits, without moving past them (as far as there are bits). */
    peek(count: number): number {
        let v = 0;
        for (let i = 0, b = this.bit; i < count; i++, b++) v = v * 2 + (b < this.end * 8 ? (this.r.data[b >> 3] >> (7 - (b & 7))) & 1 : 0);
        return v;
    }

    read(count: number, what?: string): number {
        if (this.bit + count > this.end * 8) throw new PastEnd(what);
        let v = 0;
        for (let i = 0; i < count; i++, this.bit++) v = v * 2 + ((this.r.data[this.bit >> 3] >> (7 - (this.bit & 7))) & 1);
        return v;
    }

    /** Moves the reader to the byte after these bits. */
    done(): void {
        this.r.at = (this.bit + 7) >> 3;
    }

    private make(name: string, term: string, from: number, value: string | number, note: string, raw: string | number): void {
        if (this.r.quiet || this.bit === from) return;
        const offset = from >> 3;
        this.r.push(field(name, offset, ((this.bit + 7) >> 3) - offset, value, note, term, raw));
    }

    /** UB[count]: an unsigned number. */
    ub(name: string, term: string, count: number, note: string, show?: (v: number) => string | number): number {
        const from = this.bit;
        const v = this.read(count, name.toLowerCase());
        this.make(name, term, from, show ? show(v) : n(v), note, count <= 8 ? v.toString(2).padStart(count, '0') : v);
        return v;
    }

    /** SB[count]: a signed (two's complement) number. */
    sb(name: string, term: string, count: number, note: string, show?: (v: number) => string | number): number {
        const from = this.bit;
        const u = this.read(count, name.toLowerCase());
        const v = count && u >= 2 ** (count - 1) ? u - 2 ** count : u;
        this.make(name, term, from, show ? show(v) : n(v), note, v);
        return v;
    }

    /** FB[count]: a signed 16.16 fixed-point number. */
    fb(name: string, term: string, count: number, note: string, show?: (v: number) => string | number): number {
        const from = this.bit;
        const u = this.read(count, name.toLowerCase());
        const v = (count && u >= 2 ** (count - 1) ? u - 2 ** count : u) / 65536;
        this.make(name, term, from, show ? show(v) : v, note, v);
        return v;
    }
}
