import { bytesLabel, field, hex } from '../../core/bytes';
import type { Field } from '../../core/types';

/**
 * What every table reader of an sfnt font shares: reading big-endian values inside one table, refusing to read past
 * its end, and the budget of fields a font may make (a CJK font has 65,535 glyphs, each with a dozen parts).
 */

/** Values broken out as fields, at most, across the whole font: past it, long lists end in one "Not broken down" field. */
export const FIELD_BUDGET = 40_000;
/** Fields one list may take, so the glyphs (read last) still get some of a big font's budget. */
const LIST_BUDGET = 3_000;

export const plural = (n: number, word: string) =>
    `${n.toLocaleString('en-US')} ${n === 1 ? word : /[^aeiou]y$/.test(word) ? `${word.slice(0, -1)}ies` : /(s|x|ch)$/.test(word) ? `${word}es` : `${word}s`}`;
export const h = (v: number, digits: number) => `0x${hex(v, digits)}`;
export const unicode = (c: number) => `U+${hex(c, c > 0xffff ? 6 : 4)}`;
/** A character code and the character, when it's one that shows. */
export const character = (c: number) => {
    const shown = c >= 0x20 && c !== 0x7f && !(c >= 0x80 && c < 0xa0) && !(c >= 0xd800 && c < 0xe000) && c <= 0x10ffff ? ` ${String.fromCodePoint(c)}` : '';
    return `${unicode(c)}${shown}`;
};

/** The fields a font may still make. Lists take a share of what's left, so one long table can't starve the rest. */
export class Fields {
    left = FIELD_BUDGET;

    /** How many of a list's `count` entries to break out, each `cost` fields: at most half of what's left, and at most LIST_BUDGET. */
    share(count: number, cost: number): number {
        const most = Math.floor(Math.min(Math.max(0, this.left) / 2, LIST_BUDGET) / Math.max(1, cost));
        const n = Math.min(count, most);
        this.left -= n * cost;
        return n;
    }

    take(n: number): void {
        this.left -= n;
    }
}

/** The rest of a list, past what the budget allows. */
export const notBrokenDown = (offset: number, length: number, rest: string): Field =>
    field('Not broken down', offset, length, rest, 'More of it, not shown part by part: a font this big has more values than are broken down here.');

/** A table's bytes, read with the table's own offsets: a read past its end (or the file's) throws, saying so. */
export class Table {
    readonly view: DataView;
    readonly end: number;

    constructor(
        readonly data: Uint8Array,
        readonly tag: string,
        readonly at: number,
        readonly length: number
    ) {
        this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        this.end = Math.min(at + length, data.length);
    }

    get size(): number {
        return this.end - this.at;
    }

    /** Throws unless `n` bytes at `o` are in the table. */
    need(o: number, n: number, what?: string): void {
        if (o < 0 || this.at + o + n > this.end)
            throw new Error(`${what ? `Its ${what} would run` : 'It would need to read'} past the table’s end: byte ${(o + n).toLocaleString('en-US')} of ${this.size.toLocaleString('en-US')}.`);
    }

    has(o: number, n: number): boolean {
        return o >= 0 && this.at + o + n <= this.end;
    }

    u8(o: number): number {
        this.need(o, 1);
        return this.data[this.at + o];
    }
    i8(o: number): number {
        this.need(o, 1);
        return this.view.getInt8(this.at + o);
    }
    u16(o: number): number {
        this.need(o, 2);
        return this.view.getUint16(this.at + o);
    }
    i16(o: number): number {
        this.need(o, 2);
        return this.view.getInt16(this.at + o);
    }
    u24(o: number): number {
        this.need(o, 3);
        return (this.data[this.at + o] << 16) | (this.data[this.at + o + 1] << 8) | this.data[this.at + o + 2];
    }
    u32(o: number): number {
        this.need(o, 4);
        return this.view.getUint32(this.at + o);
    }
    i32(o: number): number {
        this.need(o, 4);
        return this.view.getInt32(this.at + o);
    }
    /** Fixed: a signed 16.16 number. */
    fixed(o: number): number {
        return +(this.i32(o) / 65536).toFixed(5);
    }
    /** F2DOT14: a signed 2.14 number. */
    f2dot14(o: number): number {
        return +(this.i16(o) / 16384).toFixed(5);
    }
    /** A Tag: four letters. */
    tag4(o: number): string {
        this.need(o, 4);
        return String.fromCharCode(...this.data.subarray(this.at + o, this.at + o + 4));
    }
    /** A version written as two 16-bit numbers, major then minor. */
    version(o: number): string {
        return `${this.u16(o)}.${this.u16(o + 2)}`;
    }
    bytes(o: number, n: number): Uint8Array {
        this.need(o, n);
        return this.data.subarray(this.at + o, this.at + o + n);
    }

    /** A field at offset `o` of the table. */
    f(name: string, o: number, n: number, value?: string | number, note?: string, term?: string, raw?: string | number): Field {
        return field(name, this.at + o, n, value, note, term, raw);
    }
    /** A field of bytes the table holds, said by size. */
    blob(name: string, o: number, n: number, note?: string, term?: string): Field {
        return field(name, this.at + o, n, bytesLabel(n), note, term);
    }
}

/** A font unit measure, signed (FWORD) or not (UFWORD), with its units. */
export const units = (v: number) => `${v.toLocaleString('en-US')} unit${Math.abs(v) === 1 ? '' : 's'}`;

/** Plain numbers for the values shown as stored. */
export const n = (v: number) => v.toLocaleString('en-US');
