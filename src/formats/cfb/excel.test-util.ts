/**
 * A small, plain writer of the records of an Excel workbook from before 2007, for tests and the samples: a number for the
 * kind of record, its size, and its values, as [MS-XLS] 2.1.4 has them. Text and references are as Excel 97 and later
 * keep them (BIFF8), but for `old`, which has Excel 5.0 and 95's (BIFF5).
 */
type Bytes = readonly number[];
export const w8 = (...v: number[]): number[] => v.map((x) => x & 0xff);
export const w16 = (...v: number[]): number[] => v.flatMap((x) => [x & 0xff, (x >> 8) & 0xff]);
export const w32 = (...v: number[]): number[] => v.flatMap((x) => [x & 0xff, (x >> 8) & 0xff, (x >> 16) & 0xff, (x >>> 24) & 0xff]);
export const wf64 = (v: number): number[] => [...new Uint8Array(new Float64Array([v]).buffer)];
export const latin = (s: string): number[] => Array.from(s, (c) => c.charCodeAt(0));
/** Characters, 1 byte each, after the byte that says so. */
export const chars = (s: string): number[] => [0, ...latin(s)];
export const short = (s: string): number[] => [s.length, ...chars(s)];
export const long = (s: string): number[] => [...w16(s.length), ...chars(s)];

export const rec = (type: number, ...values: Bytes[]): number[] => {
    const data = values.flat();
    return [...w16(type, data.length), ...data];
};

/** A column with whether it and its row move with the formula, in its 2 highest bits. */
const column = (col: number, fixedRow: boolean, fixedCol: boolean) => w16((col & 0xff) | (fixedCol ? 0 : 0x4000) | (fixedRow ? 0 : 0x8000));

/** Codes of formulas ([MS-XLS] 2.5.198). */
export const ptg = {
    /** A cell, counted from 0. */
    cell: (row: number, col: number, fixed = false) => [0x44, ...w16(row), ...column(col, fixed, fixed)],
    range: (r1: number, r2: number, c1: number, c2: number, code = 0x25) => [code, ...w16(r1, r2), ...column(c1, false, false), ...column(c2, false, false)],
    /** A cell in a shared formula: how far off it is. */
    off: (rows: number, cols: number) => [0x4c, ...w16(rows), ...column(cols, false, false)],
    sheet: (reference: number, row: number, col: number, fixed = false) => [0x5a, ...w16(reference, row), ...column(col, fixed, fixed)],
    name: (number: number) => [0x43, ...w32(number)],
    outside: (reference: number, number: number) => [0x59, ...w16(reference), ...w32(number)],
    int: (v: number) => [0x1e, ...w16(v)],
    text: (s: string) => [0x17, ...short(s)],
    func: (number: number) => [0x41, ...w16(number)],
    funcOf: (count: number, number: number) => [0x42, count, ...w16(number)],
    /** A list of values: what's in it goes after the codes. */
    array: [0x60, 0, 0, 0, 0, 0, 0, 0],
    sum: [0x19, 0x10, 0, 0],
    add: [0x03],
    times: [0x05],
    join: [0x08],
} as const;

/** A formula: how long its codes are, them, and what goes with them. */
export const formula = (codes: Bytes, extra: Bytes = []): number[] => [...w16(codes.length), ...codes, ...extra];
/** What a cell that shares another's formula has: where that is. */
export const shares = (row: number, col: number, code = 1) => formula([code, ...w16(row, col)]);
const ref = (r1: number, r2: number, c1: number, c2: number) => [...w16(r1, r2), ...w8(c1, c2)];

export const cell = {
    number: (row: number, col: number, v: number) => rec(515, w16(row, col, 1), wf64(v)),
    formula: (row: number, col: number, v: number, f: Bytes, type = 6) => rec(type, w16(row, col, 1), wf64(v), w16(0), w32(0), f),
    /** One that shares the formula of the cell at `from`, and is marked so. */
    shares: (row: number, col: number, v: number, ...from: [row: number, col: number]) => rec(6, w16(row, col, 1), wf64(v), w16(8), w32(0), shares(...from)),
    /** One that gives text, which is in the record after it. */
    formulaText: (row: number, col: number, v: string, f: Bytes) => [...rec(6, w16(row, col, 1), w8(0, 0, 0, 0, 0, 0, 0xff, 0xff), w16(0), w32(0), f), ...rec(519, long(v))],
};
export const shared = (r1: number, r2: number, c1: number, c2: number, codes: Bytes) => rec(1212, ref(r1, r2, c1, c2), w8(0, (r2 - r1 + 1) * (c2 - c1 + 1)), formula(codes));
export const array = (r1: number, r2: number, c1: number, c2: number, codes: Bytes) => rec(545, ref(r1, r2, c1, c2), w16(0), w32(0), formula(codes));
export const table = (r1: number, r2: number, c1: number, c2: number, flags: number, ...at: number[]) => rec(566, ref(r1, r2, c1, c2), w16(flags, ...at));

/** This workbook, as a source of cells for its own formulas; then the sheets of each source that formulas name. */
export const own = (sheets: number) => rec(430, w16(sheets, 0x0401));
export const references = (...list: [source: number, first: number, last: number][]) => rec(23, w16(list.length), ...list.map((x) => w16(...x)));
/** A name; `sheet` is the one it's for, counting from 1. */
export const name = (text: string, codes: Bytes, sheet = 0, flags = 0) => rec(24, w16(flags), w8(0, text.length), w16(codes.length, 0, sheet), w32(0), chars(text), codes);
