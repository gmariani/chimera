import { bytesLabel, hex } from '../../core/bytes';
import { FieldReader, glimpse, h, n, numberText, plural, textOf, wideText } from '../../core/field-reader';
import type { Field } from '../../core/types';
import type { FormulaBook, Source } from '../ooxml/excel-tokens';
import { type FormulaAt, formulaFields } from './excel-formulas';
import { columnName } from './office-art';

/**
 * What the records of an Excel workbook share: the workbook as its settings describe it (character set, fonts, number
 * formats, cell formats, shared strings, sheets), which the sheets' records refer to by number; and a reader for one
 * record's values, with the strings, cells and colors they're made of.
 */

export interface Sheet {
    name: string;
    /** 0 a worksheet, 1 an Excel 4.0 macro sheet, 2 a chart, 6 a Visual Basic module. */
    kind: number;
    /** 0 shown, 1 hidden, 2 hidden so that only a macro can show it. */
    hidden: number;
    /** Where its BOF record is in the stream. */
    at: number;
    cells: Cell[];
    /** Rows that are hidden, and columns, from the first to the last of each lot. */
    hiddenRows: number[];
    hiddenColumns: [from: number, to: number][];
}

export type Value = { kind: 'number'; v: number } | { kind: 'text' | 'error'; v: string } | { kind: 'boolean'; v: boolean } | { kind: 'blank' };

export interface Cell {
    row: number;
    col: number;
    format: number;
    value: Value;
}

export interface Book {
    /** Excel 97 and later (BIFF8), whose text is Unicode; before, it's in the workbook's code page (BIFF5). */
    biff8: boolean;
    codePage: number;
    text: (bytes: Uint8Array) => string;
    from1904: boolean;
    encrypted: boolean;
    fonts: string[];
    formats: Map<number, string>;
    xfs: { font: number; format: number; style: boolean }[];
    strings: string[];
    colors: string[] | null;
    sheets: Sheet[];
    /** The workbooks and programs formulas refer to, in order. */
    books: string[];
    /** Each sheet a formula can name: its workbook, and its first and last sheet there. */
    references: [book: number, first: number, last: number][];
    /** What formulas get values from: this workbook, others, add-ins; and what each is called in a formula, by its number from 1. */
    sources: Source[];
    labels: string[];
    /** What formulas can name, once it's gathered from all of that. */
    naming?: FormulaBook;
    /** `sheet` is the one it's for, counting from 1; 0 for all of them. */
    names: { name: string; hidden: boolean; macro: boolean; sheet: number; formula: FormulaAt }[];
    /** The first of the cells that the rules being read are for: their formulas count from it. */
    origin: { row: number; col: number };
    /** The name the last person to use it gave Excel. */
    user: string;
}

export const newBook = (): Book => ({
    biff8: true,
    codePage: 1200,
    text: textOf,
    from1904: false,
    encrypted: false,
    fonts: [],
    formats: new Map(),
    xfs: [],
    strings: [],
    colors: null,
    sheets: [],
    books: [],
    references: [],
    sources: [],
    labels: [],
    names: [],
    origin: { row: 0, col: 0 },
    user: '',
});

/** Number formats every workbook has without listing them. */
// prettier-ignore
export const BUILT_IN_FORMATS: Record<number, string> = {
    0: 'General', 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 5: '$#,##0_);($#,##0)', 6: '$#,##0_);[Red]($#,##0)', 7: '$#,##0.00_);($#,##0.00)', 8: '$#,##0.00_);[Red]($#,##0.00)',
    9: '0%', 10: '0.00%', 11: '0.00E+00', 12: '# ?/?', 13: '# ??/??', 14: 'm/d/yy', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM', 20: 'h:mm', 21: 'h:mm:ss',
    22: 'm/d/yy h:mm', 37: '#,##0_);(#,##0)', 38: '#,##0_);[Red](#,##0)', 39: '#,##0.00_);(#,##0.00)', 40: '#,##0.00_);[Red](#,##0.00)', 45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mm:ss.0',
    48: '##0.0E+0', 49: '@',
    // East Asian versions' own: what they are depends on the version's language. These are the Japanese ones, as ECMA-376
    // Part 1, 18.8.30 lists them. Each is a date or a time in every language.
    27: '[$-411]ge.m.d', 28: '[$-411]ggge"年"m"月"d"日"', 29: '[$-411]ggge"年"m"月"d"日"', 30: 'm/d/yy', 31: 'yyyy"年"m"月"d"日"', 32: 'h"時"mm"分"', 33: 'h"時"mm"分"ss"秒"', 34: 'yyyy"年"m"月"',
    35: 'm"月"d"日"', 36: '[$-411]ge.m.d', 50: '[$-411]ge.m.d', 51: '[$-411]ggge"年"m"月"d"日"', 52: 'yyyy"年"m"月"', 53: 'm"月"d"日"', 54: '[$-411]ggge"年"m"月"d"日"', 55: 'yyyy"年"m"月"',
    56: 'm"月"d"日"', 57: '[$-411]ge.m.d', 58: '[$-411]ggge"年"m"月"d"日"',
};

/** The palette of a workbook that doesn't bring its own: colors 8 to 63. */
const COLORS = (
    '000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF 800000 008000 000080 808000 800080 008080 C0C0C0 808080 9999FF 993366 FFFFCC CCFFFF 660066 FF8080 0066CC CCCCFF ' +
    '000080 FF00FF FFFF00 00FFFF 800080 800000 008080 0000FF 00CCFF CCFFFF CCFFCC FFFF99 99CCFF FF99CC CC99FF FFCC99 3366FF 33CCCC 99CC00 FFCC00 FF9900 FF6600 666699 969696 ' +
    '003366 339966 003300 333300 993300 993366 333399 333333'
).split(' ');

export function colorText(book: Book, i: number): string {
    if (i < 8) return `#${COLORS[i].toLowerCase()}`;
    if (i < 64) return book.colors?.[i - 8] ?? `#${COLORS[i - 8].toLowerCase()}`;
    return (
        {
            64: 'The usual text color',
            65: 'The usual background',
            77: 'The chart’s text color',
            78: 'The chart’s background',
            79: 'The chart’s border color',
            81: 'The tooltip’s text color',
            0x7fff: 'Automatic',
        }[i] ?? `Color ${n(i)}`
    );
}

export const ERRORS: Record<number, string> = { 0: '#NULL!', 7: '#DIV/0!', 15: '#VALUE!', 23: '#REF!', 29: '#NAME?', 36: '#NUM!', 42: '#N/A', 43: '#GETTING_DATA' };

export const cellName = (row: number, col: number) => `${columnName(col)}${row + 1}`;
export const rangeName = (r1: number, r2: number, c1: number, c2: number) => (r1 === r2 && c1 === c2 ? cellName(r1, c1) : `${cellName(r1, c1)}:${cellName(r2, c2)}`);

/** A number format without its quoted text, escaped characters, colors and conditions: what's left says what it shows. */
const bare = (format: string) =>
    format
        .replace(/"[^"]*"|\\.|_.|\*./g, '')
        .replace(/\[(?!h+\]|m+\]|s+\])[^\]]*\]/gi, '')
        .toLowerCase();

/** A cell's number as its format shows it, near enough: dates and times written out in full, percents, decimals. */
export function formatNumber(v: number, format: string, from1904: boolean): string {
    const plain = () => (Number.isFinite(v) ? String(Number(v.toPrecision(15))) : 'Not a number');
    const sections = format.split(';');
    const pattern = bare(sections[v < 0 && sections.length > 1 ? 1 : 0]);
    if (!pattern || pattern === 'general' || pattern === '@' || !Number.isFinite(v)) return plain();
    if (/[dmyhs]/.test(pattern) && !/[0#?]{2}|[#?]/.test(pattern.replace(/s\]?\.0+/, 's'))) return dateText(v, pattern, from1904) ?? plain();
    const m = /[0#?][0#?,]*(?:\.([0#?]*))?(,*)(%?)/.exec(pattern);
    if (!m || /e[+-]|\//.test(pattern)) return plain();
    const places = m[1] ?? '';
    const percent = pattern.includes('%');
    const scale = (percent ? 100 : 1) / 1000 ** m[2].length;
    const size = Math.abs(v * scale);
    if (size >= 1e21) return plain();
    const text = numberFormat(Math.min(20, places.replace(/[^0]/g, '').length), Math.min(20, places.length), /[0#?],[0#?]/.test(m[0])).format(size);
    const money = /[$€£¥]/.exec(format)?.[0] ?? '';
    return `${v < 0 && /[1-9]/.test(text) ? '-' : ''}${money}${text}${percent ? '%' : ''}`;
}

/** Making one takes far longer than using it, and a workbook has the same few on every cell. */
const numberFormats = new Map<string, Intl.NumberFormat>();
function numberFormat(minimumFractionDigits: number, maximumFractionDigits: number, useGrouping: boolean): Intl.NumberFormat {
    const key = `${minimumFractionDigits} ${maximumFractionDigits} ${useGrouping}`;
    const made = numberFormats.get(key) ?? new Intl.NumberFormat('en-US', { minimumFractionDigits, maximumFractionDigits, useGrouping });
    numberFormats.set(key, made);
    return made;
}

/** A day number, and the time in its fraction, as "2003-05-04 13:30". */
function dateText(v: number, pattern: string, from1904: boolean): string | null {
    const day = /[dy]|mmm/.test(pattern);
    const time = /[hs]/.test(pattern);
    if (v < 0 || v > 2_958_466) return null;
    const seconds = Math.round((v - Math.floor(v)) * 86400);
    if (!day) {
        const total = Math.round(v * 86400);
        // Counted up, rather than turning over at 60: [s] seconds, [mm]:ss minutes.
        if (pattern.includes('[s')) return n(total);
        const hours = pattern.includes('[h') ? Math.floor(total / 3600) : Math.floor(seconds / 3600) % 24;
        const two = (x: number) => String(x).padStart(2, '0');
        if (pattern.includes('[m')) return `${two(Math.floor(total / 60))}${/s/.test(pattern) ? `:${two(total % 60)}` : ''}`;
        return `${two(hours)}:${two(Math.floor(seconds / 60) % 60)}${/s/.test(pattern) ? `:${two(seconds % 60)}` : ''}`;
    }
    // Excel counts February 29, 1900, which never was, as Lotus 1-2-3 did: day 60. Days before it are one off.
    const whole = Math.floor(v);
    if (!from1904 && whole === 60) return '1900-02-29';
    if (!from1904 && whole === 0) return null;
    const days = from1904 ? whole + 1462 : whole < 60 ? whole + 1 : whole;
    const iso = new Date((days - 25569) * 86400_000 + Math.min(seconds, 86399) * 1000).toISOString();
    return time ? iso.slice(0, /s/.test(pattern) ? 19 : 16).replace('T', ' ') : iso.slice(0, 10);
}

export function valueText(book: Book, value: Value, xf: number): string {
    if (value.kind === 'blank') return '';
    if (value.kind === 'number') return formatNumber(value.v, formatOf(book, xf), book.from1904);
    if (value.kind === 'boolean') return value.v ? 'TRUE' : 'FALSE';
    return value.v;
}

const formatOf = (book: Book, xf: number) => {
    const id = book.xfs[xf]?.format ?? 0;
    return book.formats.get(id) ?? BUILT_IN_FORMATS[id] ?? 'General';
};
export const formatName = (book: Book, id: number) => book.formats.get(id) ?? BUILT_IN_FORMATS[id] ?? `format ${n(id)}`;
/** The font a number names: Excel leaves number 4 out. */
export const fontName = (book: Book, i: number) => book.fonts[i > 3 ? i - 1 : i] ?? `font ${n(i)}`;
export const xfText = (book: Book, i: number) => (book.xfs[i] ? `Format ${n(i)}: ${formatName(book, book.xfs[i].format)}, ${fontName(book, book.xfs[i].font)}` : `Format ${n(i)}`);

/** An RK number: 30 bits of a floating-point number or a whole one, and whether it was multiplied by 100. */
export function rkNumber(raw: number): number {
    let v: number;
    if (raw & 2) v = raw >> 2;
    else {
        const view = new DataView(new ArrayBuffer(8));
        view.setUint32(4, raw & 0xfffffffc, true);
        v = view.getFloat64(0, true);
    }
    return raw & 1 ? v / 100 : v;
}

/** A Boolean or an error, from its two bytes. */
export const booleanOrError = (v: number, error: number): Value => (error ? { kind: 'error', v: ERRORS[v] ?? `Error ${n(v)}` } : { kind: 'boolean', v: !!v });

/** Reads one record's values: what's past `end` reads as 0, and fields there are left out by the caller. */
export class RecordReader extends FieldReader {
    constructor(
        data: Uint8Array,
        at: number,
        readonly end: number,
        readonly book: Book,
        shift = 0,
        quiet = false
    ) {
        super(data.subarray(0, end), at, shift, quiet);
    }

    get room(): number {
        return Math.max(0, this.end - this.at);
    }

    /** Characters without their count: in Excel 97 and later a byte that says whether they take 1 byte or 2, then them. */
    chars(name: string, term: string, count: number, note?: string): string {
        if (!this.book.biff8) {
            const size = Math.min(count, this.room);
            const text = this.book.text(this.data.subarray(this.at, this.at + size));
            if (size && !this.quiet) this.bytesAs(name, term, size, glimpse(text), note ?? 'The characters, in the workbook’s code page.');
            else this.at += size;
            return text;
        }
        const wide = this.highByte();
        const size = Math.min(this.room, count * (wide ? 2 : 1));
        const text = this.wideOrNot(size, wide);
        if (size)
            this.bytesAs(
                name,
                term === 'rgb' ? term : `${term}.rgb`,
                size,
                glimpse(text) || '(spaces)',
                note ?? (wide ? 'The characters, in UTF-16.' : 'The characters, 1 byte each: the low byte of each one’s UTF-16 code.')
            );
        return text;
    }

    wideOrNot(size: number, wide: boolean): string {
        const bytes = this.data.subarray(this.at, this.at + size);
        // One byte each means the character's high byte is 0: they're Unicode's first 256, not Windows' set.
        return wide ? wideText(bytes) : Array.from(bytes, (c) => String.fromCharCode(c)).join('');
    }

    private highByte(): boolean {
        return !!(this.bits('Characters are', 'fHighByte', 1, HIGH_BYTE, 'Whether the characters take 1 byte each or 2.', (v) => (v & 1 ? '2 bytes each' : '1 byte each')) & 1);
    }

    bytesAs(name: string, term: string | undefined, size: number, value: string, note?: string, raw?: string | number): void {
        if (!this.quiet && size > 0) this.push({ name, offset: this.at + this.shift, length: size, value, note, term, ...(raw === undefined ? {} : { raw: String(raw) }) });
        this.at += size;
    }

    /** A string with its count of characters first, in 1 byte or 2. */
    text(name: string, term: string, countSize: 1 | 2, note?: string): string {
        let text = '';
        this.group(
            name,
            term,
            () => {
                const count = countSize === 1 ? this.u8('Length', 'cch', { note: 'How many characters it has.' }) : this.u16('Length', 'cch', { note: 'How many characters it has.' });
                text = count ? this.chars('Characters', this.book.biff8 ? 'rgb' : term, count) : this.book.biff8 && this.room ? (this.highByte(), '') : '';
                return glimpse(text) || (text ? '(spaces)' : '(empty)');
            },
            note
        );
        return text;
    }

    /** Whatever's left of the record, as it is. */
    rest(name: string, term: string | undefined, note?: string): void {
        this.bytes(name, term, this.room, note);
    }

    /** Which cell the record is for, and its format. */
    cell(): { row: number; col: number; format: number } {
        const row = this.row('Row', 'rw');
        const col = this.column('Column', 'col');
        return { row, col, format: this.format() };
    }
    format(term = 'ixfe', name = 'Format'): number {
        return this.u16(name, term, { note: 'Which of the workbook’s cell formats it has, counting from 0.', show: (v) => xfText(this.book, v) });
    }
    row(name: string, term: string, note = 'Counting from 0 in the file; Excel shows rows from 1.'): number {
        return this.u16(name, term, { note, show: (v) => n(v + 1) });
    }
    column(name: string, term: string, note = 'Counting from 0 in the file; Excel shows letters.'): number {
        return this.u16(name, term, { note, show: columnName });
    }
    /** A range of cells: its rows, then its columns, in 1 byte each or 2. */
    range(name: string, term: string, columnSize: 1 | 2, note?: string): string {
        let text = '';
        this.group(
            name,
            term,
            () => {
                const r1 = this.row('First row', 'rwFirst', undefined);
                const r2 = this.row('Last row', 'rwLast', undefined);
                const c1 =
                    columnSize === 1 ? this.u8('First column', 'colFirst', { note: 'Counting from 0 in the file; Excel shows letters.', show: columnName }) : this.column('First column', 'colFirst');
                const c2 =
                    columnSize === 1 ? this.u8('Last column', 'colLast', { note: 'Counting from 0 in the file; Excel shows letters.', show: columnName }) : this.column('Last column', 'colLast');
                return (text = rangeName(r1, r2, c1, c2));
            },
            note
        );
        return text;
    }
    /** Ranges with their count first. */
    ranges(name: string, term: string, note?: string): string {
        const all: string[] = [];
        const count = this.u16('Ranges', 'cref', { note: 'How many ranges of cells follow.' });
        for (let i = 0; i < count && this.room >= 8; i++) {
            if (i >= 500) {
                this.bytes('More ranges', term, Math.min(this.room, (count - i) * 8));
                break;
            }
            all.push(this.range(count > 1 ? `${name} ${n(i + 1)}` : name, term, 2, note));
        }
        return all.length > 8 ? `${all.slice(0, 8).join(', ')} and ${plural(count - 8, 'other')}` : all.join(', ');
    }
    colorIndex(name: string, term: string, note?: string): number {
        return this.u16(name, term, { note: note ?? 'A color, by its place in the palette.', show: (v) => colorText(this.book, v) });
    }
    fontIndex(name: string, term: string, note: string): number {
        return this.u16(name, term, { note, show: (v) => fontName(this.book, v) });
    }
    /** Points and their fraction, in 16 bits each. */
    fixedPoint(name: string, term: string, note?: string): number {
        return this.i32(name, term, { note, show: (v) => (v / 65536).toLocaleString('en-US', { maximumFractionDigits: 2 }) }) / 65536;
    }
    twips(name: string, term: string, note: string): number {
        return this.u16(name, term, { note: `${note} In twentieths of a point.`, show: (v) => `${numberText(v / 20)} points` });
    }
    /** A formula's codes for values, cells and operations, each a field, and the text they make, which it gives. `extra` bytes at the end of the record aren't its own. */
    tokens(name: string, term: string, size: number, { note = FORMULA_NOTE, row = 0, col = 0, extra = 0 }: { note?: string; row?: number; col?: number; extra?: number } = {}): string {
        const length = Math.min(size, this.room);
        if (length <= 0) return '';
        const { fields, text } = formulaFields(this.book, this.data, { at: this.at, size: length, end: Math.max(this.at + length, this.end - extra) }, row, col);
        if (!this.quiet) this.push({ name, offset: this.at + this.shift, length, value: glimpse(text, 300), note, term, children: this.shift ? moved(fields, this.shift) : fields });
        this.at += length;
        return text;
    }
    /** A formula with its size first. */
    formula(name = 'Formula', term = 'rgce', row = 0, col = 0): string {
        const size = this.u16(`${name}’s size`, term.replace(/rgce/, 'cce'), { note: 'How many bytes the formula’s codes take.', show: bytesLabel });
        const text = this.tokens(name, term, size, { row, col });
        if (this.room) this.rest('Formula’s constants', 'rgcb', 'Arrays and names the formula uses that don’t fit among its codes.');
        return text;
    }
    /** The header records added since Excel 2000 start with, so older versions pass over them. */
    future(old = false): void {
        this.group(old ? 'Newer record’s header (short)' : 'Newer record’s header', old ? 'frtHeaderOld' : 'frtHeader', () => {
            const type = this.u16('Record type again', 'rt', { note: 'The record’s own number, repeated.', show: (v) => h(v, 4) });
            this.bits('Flags', 'grbitFrt', 2, [
                [0, 1, 'Says which cells', 'fFrtRef', 'The cells the record is for are in the next 8 bytes.'],
                [1, 1, 'Warn when it’s lost', 'fFrtAlert', 'Excel says so when it can’t keep the record.'],
            ], 'What the header says about the record.');
            if (!old) this.bytes('Reserved', 'reserved', 8, 'Zeros, or the cells the record is for.');
            return h(type, 4);
        }, 'How every record added since Excel 2000 starts, so that older versions can pass over it.'); // prettier-ignore
    }
    guid(name: string, term: string, note?: string): string {
        const at = this.at;
        const d = this.data;
        const part = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => hex(d[at + from + i] ?? 0, 2)).join('');
        const text = `{${hex(this.u32At(at), 8)}-${hex(this.u16At(at + 4), 4)}-${hex(this.u16At(at + 6), 4)}-${part(8, 10)}-${part(10, 16)}}`;
        this.bytesAs(name, term, 16, text, note);
        return text;
    }
}

const HIGH_BYTE: [number, number, string, string, string][] = [
    [0, 1, 'Two bytes each', 'fHighByte', 'Whether each character takes 2 bytes. When every one is among Unicode’s first 256, 1 is enough.'],
];
const FORMULA_NOTE = 'The formula as Excel runs it: codes for values, cells and operations, in the order they’re worked out.';
const moved = (fields: Field[], by: number): Field[] => fields.map((f) => ({ ...f, offset: f.offset + by }));

/** Fields cut to what's before `end`, and those past it left out. */
export function clip(fields: Field[], end: number): Field[] {
    if (!fields.some((f) => f.offset + f.length > end)) return fields;
    return fields.flatMap((f) => {
        if (f.offset >= end) return [];
        if (f.offset + f.length <= end) return [f];
        return [{ ...f, name: `${f.name} (cut short)`, length: end - f.offset, children: f.children && clip(f.children, end) }];
    });
}
