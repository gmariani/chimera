/**
 * A small, plain writer of the records in an Excel binary workbook (.xlsb), for tests and the samples: a number for the
 * kind of record, its size, and its values, as [MS-XLSB] 2.1.4 has them.
 */
type Bytes = readonly number[];
export const w8 = (...v: number[]): number[] => v.map((x) => x & 0xff);
export const w16 = (...v: number[]): number[] => v.flatMap((x) => [x & 0xff, (x >> 8) & 0xff]);
export const w32 = (...v: number[]): number[] => v.flatMap((x) => [x & 0xff, (x >> 8) & 0xff, (x >> 16) & 0xff, (x >>> 24) & 0xff]);
export const wf64 = (v: number): number[] => [...new Uint8Array(new Float64Array([v]).buffer)];
/** Text after how many characters it has. */
export const wide = (s: string): number[] => [...w32(s.length), ...chars(s)];
export const chars = (s: string): number[] => Array.from({ length: s.length }, (_, i) => w16(s.charCodeAt(i))).flat();

/** A number 7 bits to a byte, the lowest first; the eighth says another follows. */
const sevens = (v: number): number[] => (v < 0x80 ? [v] : [(v & 0x7f) | 0x80, ...sevens(v >>> 7)]);
/** A record. */
export const rec = (type: number, ...values: Bytes[]): number[] => {
    const data = values.flat();
    // Its number is two bytes whenever it's past 127, and never more.
    return [...sevens(type), ...sevens(data.length), ...data];
};
export const part = (...records: Bytes[]): Uint8Array => Uint8Array.from(records.flat());

/** Codes of formulas ([MS-XLSB] 2.5.97), each what a cell's own formula has. */
export const ptg = {
    /** A cell; `row` and `col` count from 0, and move with the formula unless they're said not to. */
    cell: (row: number, col: number, fixedRow = false, fixedCol = false) => [0x44, ...w32(row), ...w16(col | (fixedCol ? 0 : 0x4000) | (fixedRow ? 0 : 0x8000))],
    /** A cell in a shared formula: how far off it is. */
    off: (rows: number, cols: number) => [0x4c, ...w32(rows), ...w16((cols & 0x3fff) | 0xc000)],
    range: (r1: number, r2: number, c1: number, c2: number) => [0x25, ...w32(r1, r2), ...w16(c1 | 0xc000, c2 | 0xc000)],
    sheet: (reference: number, row: number, col: number) => [0x5a, ...w16(reference), ...w32(row), ...w16(col | 0xc000)],
    name: (number: number) => [0x43, ...w32(number)],
    int: (v: number) => [0x1e, ...w16(v)],
    text: (s: string) => [0x17, ...w16(s.length), ...chars(s)],
    func: (number: number) => [0x41, ...w16(number)],
    funcOf: (count: number, number: number) => [0x42, count, ...w16(number)],
    /** One sign or another, by its code. */
    add: [0x03],
    times: [0x05],
    more: [0x0d],
} as const;
/** A formula: its codes and what goes with them, each after its size. */
export const formula = (codes: Bytes, extra: Bytes = []): number[] => [...w32(codes.length), ...codes, ...w32(extra.length), ...extra];
/** What a cell that shares another's formula has: where that is. */
export const shares = (row: number, col: number) => formula([0x01, ...w32(row)], w32(col));

/** A cell's column and its format, which every cell starts with. */
const at = (col: number, style: number) => w32(col, style);
export const cell = {
    row: (row: number, hidden = false) => rec(0, w32(row, 0), w16(300), w8(0, hidden ? 0x10 : 0, 0), w32(0)),
    text: (col: number, index: number, style = 0) => rec(7, at(col, style), w32(index)),
    number: (col: number, v: number, style = 0) => rec(5, at(col, style), wf64(v)),
    whole: (col: number, v: number, style = 0) => rec(2, at(col, style), w32((v << 2) | 2)),
    formula: (col: number, v: number, f: Bytes, style = 0) => rec(9, at(col, style), wf64(v), w16(0), f),
    formulaTrue: (col: number, f: Bytes, style = 0) => rec(10, at(col, style), w8(1), w16(0), f),
};
/** The formula a range of cells shares, after the first of them. */
export const shared = (r1: number, r2: number, c1: number, c2: number, codes: Bytes) => rec(427, w32(r1, r2, c1, c2), formula(codes));
