import { bytesLabel, field, hex } from './bytes';
import type { Field } from './types';

/**
 * Reading a format's parts in order, each noted as a field with its plain name, what the format's specification calls it
 * and its value as stored: little-endian numbers, numbers made of bits, strings and colors; and the budget of fields a
 * file may make, so one built to have millions of parts can't use up the memory. Reads past the end give 0.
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

/** Values broken out as fields, at most, across a whole file: past it, parts are named whole. */
export const FIELD_BUDGET = 40_000;
/** Fields one list may take, so a long one can't starve the rest. */
const LIST_BUDGET = 3_000;

/** The fields a file may still make. */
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
    field('Not broken down', offset, length, rest, 'More of it, not shown part by part: a file this big has more parts than are broken down here.');

const utf16 = new TextDecoder('utf-16le');
export const wideText = (bytes: Uint8Array) => utf16.decode(bytes);
/** A floating-point number as people write it: at most 15 digits, all a double can be trusted for. */
export const numberText = (v: number) => {
    if (!Number.isFinite(v)) return 'Not a number';
    const size = Math.abs(v);
    return v && (size >= 1e15 || size < 1e-6) ? String(Number(v.toPrecision(15))) : v.toLocaleString('en-US', { maximumSignificantDigits: 15 });
};
const maskOf = (width: number) => (width >= 32 ? 0xffffffff : 2 ** width - 1);
export const bitsOf = (v: number, shift: number, width: number) => ((v >>> shift) & maskOf(width)) >>> 0;

/** One value in a number's bits: its lowest bit, how many it takes, its plain name, its term, what it's for, and its value in words. */
export type BitPart = [shift: number, width: number, name: string, term: string | undefined, note?: string, words?: Record<number, string> | ((v: number) => string)];

export interface Shown {
    note?: string;
    /** The value in words; the number itself without it. */
    show?: (v: number) => string | number;
    /** Shown as stored in hexadecimal. */
    hex?: boolean;
}

/** Reads values in order, noting each as a field. Reads past the end give 0, as Bytes does. */
export class FieldReader {
    fields: Field[] = [];

    constructor(
        readonly data: Uint8Array,
        public at: number,
        /** What's added to a place in `data` for a field's offset. */
        readonly shift = 0,
        /** Reads and makes no fields. */
        readonly quiet = false
    ) {}

    protected byte(p: number): number {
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

    f32At(p: number): number {
        return p + 4 <= this.data.length ? new DataView(this.data.buffer, this.data.byteOffset + p, 4).getFloat32(0, true) : 0;
    }
    f64At(p: number): number {
        return p + 8 <= this.data.length ? new DataView(this.data.buffer, this.data.byteOffset + p, 8).getFloat64(0, true) : 0;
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
    i8(name: string, term: string | undefined, shown: Shown = {}): number {
        return this.number(name, term, 1, (this.u8At(this.at) << 24) >> 24, shown);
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

    /** A big-endian number of `size` bytes. */
    big(name: string, term: string | undefined, size: 2 | 3 | 4, shown: Shown = {}): number {
        let v = 0;
        for (let i = 0; i < size; i++) v = v * 256 + this.byte(this.at + i);
        return this.number(name, term, size, v, shown);
    }

    f32(name: string, term: string | undefined, { note, show }: Shown = {}): number {
        const v = this.f32At(this.at);
        // A 32-bit float is good to about 7 digits; more would show its rounding.
        if (!this.quiet) this.push(field(name, this.at + this.shift, 4, show ? show(v) : numberText(Number(v.toPrecision(6))), note, term, String(v)));
        this.at += 4;
        return v;
    }

    f64(name: string, term: string | undefined, { note, show }: Shown = {}): number {
        const v = this.f64At(this.at);
        if (!this.quiet) this.push(field(name, this.at + this.shift, 8, show ? show(v) : numberText(v), note, term, String(v)));
        this.at += 8;
        return v;
    }

    /** A number that stands for one of a few things, said in words. */
    pick(name: string, term: string | undefined, size: 1 | 2 | 4, words: Record<number, string>, note?: string): number {
        const v = size === 1 ? this.u8At(this.at) : size === 2 ? this.u16At(this.at) : this.u32At(this.at);
        return this.number(name, term, size, v, { note, show: (x) => words[x] ?? `Unknown (${n(x)})` });
    }

    /** A yes or no taking the whole number. */
    yes(name: string, term: string | undefined, size: 1 | 2 | 4, note?: string): boolean {
        return !!this[size === 1 ? 'u8' : size === 2 ? 'u16' : 'u32'](name, term, { note, show: (v) => (v ? 'Yes' : 'No') });
    }

    /**
     * A number whose bits are several values: a field for the whole, and one inside it for each part, all at its bytes.
     * What it says is the parts that are set, or the first one's value.
     */
    bits(name: string, term: string | undefined, size: 1 | 2 | 4, parts: BitPart[], note?: string, says?: (v: number) => string): number {
        const v = size === 1 ? this.u8At(this.at) : size === 2 ? this.u16At(this.at) : this.u32At(this.at);
        if (!this.quiet) {
            const at = this.at + this.shift;
            const set: string[] = [];
            const children = parts.map(([shift, width, plain, partTerm, about, words]) => {
                const x = bitsOf(v, shift, width);
                const text = words ? (typeof words === 'function' ? words(x) : (words[x] ?? `Unknown (${n(x)})`)) : width === 1 ? (x ? 'Yes' : 'No') : n(x);
                if (!words && width === 1 && x) set.push(plain);
                return field(plain, at, size, text, about, partTerm, x);
            });
            const known = parts.reduce((m, [shift, width]) => (m | (maskOf(width) << shift)) >>> 0, 0);
            const value = says ? says(v) : set.length ? glimpse(set.join(', '), 100) : parts.every((p) => p[1] === 1 && !p[5]) ? 'None set' : h(v, size * 2);
            const other = (v & ~known) >>> 0;
            if (other) children.push(field('Other bits', at, size, h(other, size * 2), 'Bits with no known meaning.'));
            this.push({ ...field(name, at, size, value, note, term, h(v, size * 2)), children: children.length ? children : undefined });
        }
        this.at += size;
        return v;
    }

    /** `chars` characters of UTF-16. */
    utf16(name: string, term: string | undefined, chars: number, note?: string): string {
        if (chars <= 0) return '';
        const text = wideText(this.data.subarray(this.at, this.at + chars * 2));
        if (!this.quiet) this.push(field(name, this.at + this.shift, chars * 2, glimpse(text.replace(/\0+$/, '')) || '(empty)', note, term));
        this.at += chars * 2;
        return text;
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
    fixed(name: string, term: string | undefined, size: number, note?: string, decode: (bytes: Uint8Array) => string = textOf): string {
        const text = decode(this.data.subarray(this.at, this.at + size)).replace(/\0.*$/s, '');
        if (!this.quiet) this.push(field(name, this.at + this.shift, size, text || '(empty)', note, term, text));
        this.at += size;
        return text;
    }

    /** Bytes as they are, said by size. A size under 0, from a part that's already past its end, reads nothing. */
    bytes(name: string, term: string | undefined, size: number, note?: string): void {
        if (size <= 0) return;
        if (!this.quiet) this.push(field(name, this.at + this.shift, size, bytesLabel(size), note, term));
        this.at += size;
    }

    /** A color: a COLORREF's red, green, blue and an unused byte, or (`size` 3) just the first three. */
    color(name: string, term: string | undefined, note?: string, size: 3 | 4 = 4): string {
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

/** The fields, and those in them, without what runs past `end`: a part cut short. */
export function cutAt(end: number, fields: Field[]): Field[] {
    return fields.flatMap((f) => {
        if (f.offset + f.length <= end) return [f];
        return f.offset < end ? [{ ...f, length: end - f.offset, children: f.children && cutAt(end, f.children) }] : [];
    });
}

/** Adds what `read` makes, one of a list ending at `end`, when there's room for more, or says the rest isn't broken down. Returns whether there was. */
export function within(r: FieldReader, budget: Budget, end: number, rest: string, read: () => Field | null): boolean {
    if (!budget.open) {
        r.push(notBrokenDown(r.at, end - r.at, rest));
        r.at = end;
        return false;
    }
    const f = read();
    if (f) budget.take(f);
    return true;
}
