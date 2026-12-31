import { n } from '../../core/field-reader';
import { cellName, ERRORS } from '../cfb/excel-book';
import { columnName } from '../cfb/office-art';
import { cellAt } from './formulas';
import { EXCEL_COMMANDS, EXCEL_FUNCTIONS, NAMED_FUNCTION } from './excel-functions';

/**
 * The formulas of Excel's binary workbooks (.xlsb, and .xls since Excel 5.0), as text. They're kept as Excel runs them: codes for values, cells
 * and operations, in the order they're worked out (1, 2, add), so the text a person typed is put together again here,
 * the way Excel does to show it. It's written as an .xlsx file has it, another workbook as a number in brackets, for
 * what reads those to go on from.
 *
 * [MS-XLSB] 2.5.97, "Formulas" (https://learn.microsoft.com/openspecs/office_file_formats/ms-xlsb), and [MS-XLS]
 * 2.5.198, "Formulas" (https://learn.microsoft.com/openspecs/office_file_formats/ms-xls): the codes are the same, but cells
 * and text take fewer bytes in an .xls file. Excel 5.0's and 95's, which have less still, are as OpenOffice.org's
 * documentation of the format has them (facts only). The text was compared with that of the same workbooks saved as
 * .xlsx, and with what LibreOffice shows.
 */

/** How a version of Excel keeps a formula: BIFF5 is Excel 5.0's and 95's, BIFF8 97's to 2003's, BIFF12 .xlsb's. */
export interface FormulaLayout {
    biff: 5 | 8 | 12;
    rows: number;
    columns: number;
    /** BIFF5's text, in the workbook's own character set. */
    text: (bytes: Uint8Array) => string;
}
const latin = (bytes: Uint8Array) => Array.from(bytes, (c) => String.fromCharCode(c)).join('');
export const BIFF12: FormulaLayout = { biff: 12, rows: 1_048_576, columns: 16_384, text: latin };
export const BIFF8: FormulaLayout = { biff: 8, rows: 65_536, columns: 256, text: latin };
export const biff5 = (text: FormulaLayout['text']): FormulaLayout => ({ biff: 5, rows: 16_384, columns: 256, text });

/** What the numbers in a workbook's formulas stand for. */
export interface FormulaBook {
    /** The names it defines, counting from 1. */
    name(number: number): string | undefined;
    /** The sheets a reference is to, ready to go before a cell: "Sheet1!", "'[1]My sheet'!", or "" for the same one. */
    sheet(reference: number): string | undefined;
    /** The same in Excel 5.0 and 95: a list's entry for another workbook's, or less than 0 and this one's sheets by number. */
    sheets?(reference: number, first: number, last: number): string | undefined;
    /** A name another workbook or an add-in defines. */
    outside(reference: number, number: number): string | undefined;
    /** A table by its number, and its columns. */
    table(number: number): { name: string; columns: string[] } | undefined;
}

/** One code of a formula, for showing each by itself. */
export interface FormulaToken {
    at: number;
    size: number;
    /** What it is, in plain words. */
    name: string;
    /** What [MS-XLSB] calls it. */
    term: string;
    value: string;
}

export interface Formula {
    text: string;
    /** Why it couldn't be read to the end; the text is then what came before. */
    problem?: string;
    /** The cell that has the formula, when this one only shares it. */
    shares?: { row: number; col: number };
    /** What it shares is a data table. */
    table?: boolean;
}

/** What a workbook gets values from: itself, or another by its number among those it lists. */
export interface Source {
    kind: 'self' | 'same' | 'functions' | 'book';
    number: number;
    sheets: string[];
    names: string[];
}

/** A name of the workbook's own, and the place in its list of the one sheet it's for, if it is. */
export interface OwnName {
    name: string;
    sheet?: number;
}

/** What a workbook's formulas can name, from its lists of sources, of the sheets in them, and of its own names. */
export function namesOf(sources: readonly Source[], references: readonly (readonly [source: number, first: number, last: number])[], names: readonly OwnName[]): Omit<FormulaBook, 'table'> {
    const source = (reference: number) => (references[reference] ? sources[references[reference][0]] : undefined);
    const sheet = (reference: number): string | undefined => {
        const from = source(reference);
        if (!from) return undefined;
        const [, first, last] = references[reference];
        const book = from.kind === 'book' ? `[${from.number}]` : '';
        if (from.kind === 'same' || first === -2) return book && `${book}!`;
        const [a, b] = [from.sheets[first], from.sheets[last]];
        return a === undefined || b === undefined ? '#REF!' : sheetText(a, b, book);
    };
    return {
        name: (number) => names[number - 1]?.name,
        sheet,
        outside: (reference, number) => {
            const from = source(reference);
            if (from?.kind !== 'self') return outsideText(from, number, () => sheet(reference) ?? '');
            // Another sheet's name is given with that sheet, though the reference may name none.
            const own = names[number - 1];
            const its = own?.sheet === undefined ? undefined : from.sheets[own.sheet];
            return own && `${sheet(reference) || (its === undefined ? '' : sheetText(its))}${own.name}`;
        },
    };
}

/** A name that's another workbook's, a program's or an add-in's. */
export function outsideText(from: Source | undefined, number: number, sheet: () => string): string | undefined {
    const name = from?.names[number - 1];
    if (name === undefined || from?.kind === 'functions') return name;
    // Another program's data can be called anything.
    return `${sheet()}${/^[\p{L}_\\][\p{L}\p{N}_.\\?]*$/u.test(name) ? name : `'${name.replace(/'/g, "''")}'`}`;
}

/** As long as a formula can be ([MS-XLSB] 2.5.97.4), and as long as its text is let grow. */
const MOST_BYTES = 16_384;
const MOST_TEXT = 65_536;

const OPERATORS: Record<number, [sign: string, name: string, term: string]> = {
    3: ['+', 'Add', 'PtgAdd'],
    4: ['-', 'Subtract', 'PtgSub'],
    5: ['*', 'Multiply', 'PtgMul'],
    6: ['/', 'Divide', 'PtgDiv'],
    7: ['^', 'To the power', 'PtgPower'],
    8: ['&', 'Join text', 'PtgConcat'],
    9: ['<', 'Less than', 'PtgLt'],
    10: ['<=', 'Less than or equal to', 'PtgLe'],
    11: ['=', 'Equal to', 'PtgEq'],
    12: ['>=', 'Greater than or equal to', 'PtgGe'],
    13: ['>', 'Greater than', 'PtgGt'],
    14: ['<>', 'Not equal to', 'PtgNe'],
    15: [' ', 'Where both ranges are', 'PtgIsect'],
    16: [',', 'Both ranges', 'PtgUnion'],
    17: [':', 'From one to the other', 'PtgRange'],
};
/** The rows of a table a formula takes. */
const ROWS: Record<number, string[]> = { 1: ['#All'], 2: ['#Headers'], 6: ['#Headers', '#Data'], 8: ['#Totals'], 12: ['#Data', '#Totals'], 16: ['#This Row'] };
/** What the codes that only steer or space a formula are, by their second byte. */
const HINTS: Record<number, [name: string, term: string, value: string]> = {
    0x01: ['Worked out every time', 'PtgAttrSemi', 'Whenever anything changes'],
    0x02: ['Skip ahead unless true', 'PtgAttrIf', 'For IF'],
    0x04: ['Skip to the one chosen', 'PtgAttrChoose', 'For CHOOSE'],
    0x08: ['Skip ahead', 'PtgAttrGoTo', 'For IF and CHOOSE'],
    0x20: ['Assigned to a name', 'PtgAttrBaxcel', 'In a macro'],
    0x21: ['Assigned to a name', 'PtgAttrBaxcel', 'In a macro'],
    0x80: ['Skip ahead unless an error', 'PtgAttrIfError', 'For IFERROR'],
};

/** Labels used as names ([MS-XLS] 2.5.198.44 to 54), and how each says which cells the label is in. */
const LABELS: Record<number, [term: string, how: 'one' | 'several' | 'gone']> = {
    0x01: ['PtgElfLel', 'gone'],
    0x02: ['PtgElfRw', 'one'],
    0x03: ['PtgElfCol', 'one'],
    0x06: ['PtgElfRwV', 'one'],
    0x07: ['PtgElfColV', 'one'],
    0x0a: ['PtgElfRadical', 'one'],
    0x0b: ['PtgElfRadicalS', 'several'],
    0x0d: ['PtgElfColS', 'several'],
    0x0f: ['PtgElfColSV', 'several'],
    0x10: ['PtgElfRadicalLel', 'gone'],
};
const wide = new TextDecoder('utf-16le', { ignoreBOM: true });
/** Inside brackets, these are marked as being only themselves. */
const columnText = (s: string) => s.replace(/['#[\]]/g, "'$&");
const wrapped = (v: number, most: number) => ((v % most) + most) % most;
/** A number as Excel shows it in a formula: to 15 digits, all it works with. */
const digits = (v: number) => (Number.isFinite(v) ? String(Number(v.toPrecision(15))).toUpperCase() : '#NUM!');

class Unreadable extends Error {}

/** A sheet's name as it goes before a cell: in quotes unless it's plain letters, and not like a cell's own name. */
export function sheetText(name: string, to = name, book = ''): string {
    const both = `${book}${name}${to === name ? '' : `:${to}`}`;
    const plain = (s: string) => /^[\p{L}_][\p{L}\p{N}_.]*$/u.test(s) && !cellAt(s) && !/^(r\d*c?\d*|c\d*|true|false)$/i.test(s);
    return `${plain(name) && plain(to) ? both : `'${both.replace(/'/g, "''")}'`}!`;
}

/** Which columns of a table, and which of its rows: Table1[[#Headers],[Price]]. */
function tableText(name: string, rows: number, first?: string, last?: string): string {
    const parts = (ROWS[rows] ?? []).map((r) => `[${r}]`);
    if (first !== undefined) parts.push(last === undefined || last === first ? `[${columnText(first)}]` : `[${columnText(first)}]:[${columnText(last)}]`);
    if (!parts.length) return `${name}[]`;
    // One by itself needs no second pair of brackets.
    return parts.length === 1 && !parts[0].includes(':') ? `${name}${parts[0]}` : parts.length === 1 ? `${name}[${parts[0]}]` : `${name}[${parts.join(',')}]`;
}

/**
 * The formula in `size` bytes at `at`, with `extra` bytes after it for what doesn't fit in its codes. `row` and `col` are
 * the cell a shared formula is for, whose cells are kept as how far off they are; 0 for any other formula.
 */
export function formulaText(
    data: Uint8Array,
    at: number,
    size: number,
    extraAt: number,
    extraSize: number,
    book: FormulaBook,
    row = 0,
    col = 0,
    token?: (t: FormulaToken) => void,
    layout: FormulaLayout = BIFF12
): Formula {
    const { biff, rows: MOST_ROWS, columns: MOST_COLUMNS } = layout;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const end = Math.min(data.length, at + Math.min(size, MOST_BYTES));
    const extraEnd = Math.min(data.length, extraAt + extraSize);
    const stack: string[] = [];
    let length = 0;
    /** Spaces and line breaks waiting for what they go before: a value or a sign, or one of a pair of parentheses. */
    let [before, open, close] = ['', '', ''];

    const need = (count: number) => {
        if (at + count > end) throw new Unreadable('it’s cut short');
    };
    const u8 = () => (need(1), data[at++]);
    const u16 = () => (need(2), (at += 2), view.getUint16(at - 2, true));
    const u32 = () => (need(4), (at += 4), view.getUint32(at - 4, true));
    const i16 = () => (u16() << 16) >> 16;
    const skip = (count: number) => {
        need(count);
        at += count;
    };
    const characters = (from: number, count: number, both = true) =>
        both ? wide.decode(data.subarray(from, from + count * 2)) : biff === 5 ? layout.text(data.subarray(from, from + count)) : latin(data.subarray(from, from + count));
    /** Text, after how long it is and, in BIFF8, whether each character takes 2 bytes. */
    const string = () => {
        const count = biff === 12 ? u16() : u8();
        const both = biff === 12 || (biff === 8 && !!(u8() & 1));
        skip(count * (both ? 2 : 1));
        return characters(at - count * (both ? 2 : 1), count, both);
    };
    /** The bytes one cell takes, and a range. */
    const [CELL, RANGE] = { 5: [3, 6], 8: [4, 8], 12: [6, 12] }[biff];
    const more = (count: number) => {
        if (extraAt + count > extraEnd) throw new Unreadable('values that go with it are missing');
        extraAt += count;
        return extraAt - count;
    };
    const push = (s: string) => {
        const text = before + s;
        before = '';
        length += text.length;
        if (length > MOST_TEXT) throw new Unreadable('its text would be far longer than a formula can be');
        stack.push(text);
        return s;
    };
    const pop = () => {
        const s = stack.pop();
        if (s === undefined) throw new Unreadable('it works on more values than it has');
        length -= s.length;
        return s;
    };
    const take = (count: number) => {
        if (count > stack.length) throw new Unreadable('it works on more values than it has');
        const list = stack.splice(stack.length - count, count);
        for (const s of list) length -= s.length;
        return list;
    };
    /** A row in as many bytes as it takes; BIFF5 has what moves with the row, not with the column. */
    const rowIn = () => (biff === 12 ? u32() : u16());
    const columnIn = () => (biff === 5 ? u8() : u16());
    const placed = (r: number, c: number, relative: boolean) => {
        const flags = biff === 5 ? r & 0xc000 : c & 0xc000;
        let [y, x] = biff === 5 ? [r & 0x3fff, c] : [r, c & 0x3fff];
        // Counted back from the cell, they're less than 0.
        if (relative && biff === 5 && flags & 0x8000) y = (y << 18) >> 18;
        if (relative && biff === 5 && flags & 0x4000) x = (x << 24) >> 24;
        const [rowMoves, colMoves] = [!!(flags & 0x8000), !!(flags & 0x4000)];
        if (relative && colMoves) x = wrapped(x + col, MOST_COLUMNS);
        if (relative && rowMoves) y = wrapped((y | 0) + row, MOST_ROWS);
        return { row: `${rowMoves ? '' : '$'}${y + 1}`, col: `${colMoves ? '' : '$'}${columnName(x)}`, x, y };
    };
    const one = (relative: boolean) => {
        const r = rowIn();
        const c = placed(r, columnIn(), relative);
        return c.col + c.row;
    };
    const area = (relative: boolean) => {
        const [r1, r2, c1, c2] = [rowIn(), rowIn(), columnIn(), columnIn()];
        const [a, b] = [placed(r1, c1, relative), placed(r2, c2, relative)];
        if (a.y === 0 && b.y === MOST_ROWS - 1) return `${a.col}:${b.col}`;
        if (a.x === 0 && b.x === MOST_COLUMNS - 1) return `${a.row}:${b.row}`;
        return `${a.col}${a.row}:${b.col}${b.row}`;
    };
    const sheet = () => {
        if (biff === 5) {
            const reference = i16();
            skip(8);
            const [first, last] = [i16(), i16()];
            return (first < 0 ? '#REF!' : book.sheets?.(reference, first, last)) ?? `'(sheet reference ${n(reference)})'!`;
        }
        const reference = u16();
        return reference === 0xffff ? '#REF!' : (book.sheet(reference) ?? `'(sheet reference ${n(reference)})'!`);
    };
    const array = () => {
        let [rows, cols] = [0, 0];
        if (biff === 12) {
            const p = more(8);
            [rows, cols] = [view.getUint32(p, true), view.getUint32(p + 4, true)];
        } else {
            // One less than there are; before BIFF8 as many as there are, 256 columns as 0.
            const p = more(3);
            [rows, cols] = biff === 8 ? [view.getUint16(p + 1, true) + 1, data[p] + 1] : [view.getUint16(p + 1, true), data[p] || 256];
        }
        if (!rows || !cols || rows * cols > MOST_BYTES) throw new Unreadable('a list of values in it has no size a formula’s can have');
        const lines: string[] = [];
        for (let r = 0; r < rows; r++) {
            const line: string[] = [];
            for (let c = 0; c < cols; c++) {
                const code = data[more(1)];
                const kind = biff === 12 ? code : ({ 0: 'nothing', 1: 0, 2: 1, 4: 2, 16: 4 } as const)[code as 0];
                if (kind === 0) line.push(digits(view.getFloat64(more(8), true)));
                else if (kind === 1) {
                    const count = biff === 5 ? data[more(1)] : view.getUint16(more(2), true);
                    const both = biff === 12 || (biff === 8 && !!(data[more(1)] & 1));
                    line.push(`"${characters(more(count * (both ? 2 : 1)), count, both).replace(/"/g, '""')}"`);
                } else if (kind === 2) line.push(data[more(biff === 12 ? 1 : 8)] ? 'TRUE' : 'FALSE');
                else if (kind === 4) line.push(ERRORS[data[more(biff === 12 ? 4 : 8)]] ?? '#VALUE!');
                else if (kind === 'nothing') {
                    more(8);
                    line.push('');
                } else throw new Unreadable('a list of values in it has a kind of value there isn’t');
            }
            lines.push(line.join(','));
        }
        return `{${lines.join(';')}}`;
    };
    /** A table in another workbook, whose names are written out. */
    const elsewhere = (books: string) => {
        const p = more(5);
        const count = view.getUint16(p + 3, true);
        const from = more(count * 2);
        const name = wide.decode(data.subarray(from, from + count * 2));
        const columns: string[] = [];
        if (data[p]) {
            const several = data[more(3) + 2] === 2;
            for (let i = 0; i < (several ? 2 : 1); i++) {
                const length = view.getUint32(more(7) + 3, true);
                const text = more(length * 2);
                columns.push(wide.decode(data.subarray(text, text + length * 2)));
            }
        }
        return tableText(books + name, data[p + 1] & 31, ...columns);
    };
    /** A label beside cells, used as their name: Excel 97 to 2003 could read “=Sales Total” that way. */
    const label = (kind: number): [name: string, term: string, value: string] => {
        const known = LABELS[kind];
        if (!known || biff === 5) throw new Unreadable(kind === 0x1d ? 'it uses a name only a pivot table has' : `it has a code there isn’t (0x18, then ${n(kind)})`);
        need(4);
        const [r, c] = [view.getUint16(at, true), view.getUint16(at + 2, true) & 0x3fff];
        at += 4;
        const [term, how] = known;
        if (how === 'several') more((view.getUint32(more(4), true) & 0x3fffffff) * 4);
        const where = how === 'one' && c < MOST_COLUMNS ? `the label in ${cellName(r, c)}` : how === 'gone' ? 'a label that’s gone' : 'a label in several cells';
        // The cells it stands for come next, as a range of their own.
        if (term.includes('Radical')) return ['Cells by their label', term, where];
        push(`(${where})`);
        return ['Label', term, where];
    };
    const call = (name: string, count: number) => push(`${name}(${take(count).join(',')})`);

    let shares: Formula['shares'];
    let isTable = false;
    try {
        while (at < end) {
            const start = at;
            const code = u8();
            // Codes past 0x20 are there three times, for a place, one value or a list of them.
            const kind = code >= 0x20 ? 0x20 | (code & 0x1f) : code;
            let said: [name: string, term: string, value: string];
            if (OPERATORS[kind]) {
                const [sign, name, term] = OPERATORS[kind];
                const [left, right] = take(2);
                const space = before;
                before = '';
                push(`${left}${space}${sign}${right}`);
                said = [name, term, sign === ' ' ? 'A space' : sign];
            } else
                switch (kind) {
                    case 0x01:
                    case 0x02: {
                        if (kind === 0x02 && biff === 12) throw new Unreadable('it has a code there isn’t (2)');
                        const r = rowIn();
                        shares = { row: r, col: biff === 12 ? view.getUint32(more(4), true) : u16() };
                        isTable = kind === 0x02;
                        push('');
                        if (isTable) {
                            said = ['In the data table at', 'PtgTbl', shares.col < MOST_COLUMNS ? cellName(r, shares.col) : 'A cell there isn’t'];
                            break;
                        }
                        said = ['The same formula as', 'PtgExp', shares.col < MOST_COLUMNS ? cellName(r, shares.col) : 'A cell there isn’t'];
                        break;
                    }
                    case 0x12:
                    case 0x13: {
                        const sign = kind === 0x12 ? '+' : '-';
                        push(`${sign}${pop()}`);
                        said = kind === 0x12 ? ['Plus sign', 'PtgUPlus', '+'] : ['Minus sign', 'PtgUMinus', '-'];
                        break;
                    }
                    case 0x14: {
                        const space = before;
                        before = '';
                        push(`${pop()}${space}%`);
                        said = ['Percent', 'PtgPercent', '%'];
                        break;
                    }
                    case 0x15: {
                        const inside = pop();
                        const space = open + before;
                        before = '';
                        push(`${space}(${inside}${close})`);
                        [open, close] = ['', ''];
                        said = ['Parentheses', 'PtgParen', '( )'];
                        break;
                    }
                    case 0x16:
                        push('');
                        said = ['A value left out', 'PtgMissArg', 'Nothing between two commas'];
                        break;
                    case 0x17:
                        said = ['Text', 'PtgStr', push(`"${string().replace(/"/g, '""')}"`)];
                        break;
                    case 0x18: {
                        if (biff !== 12) {
                            said = label(u8());
                            break;
                        }
                        if (u8() !== 0x19) throw new Unreadable('it uses a code only pivot tables have');
                        const reference = u16();
                        const flags = u16();
                        const [number, first, last] = [u32(), u16(), u16()];
                        const table = flags & 0x400 ? undefined : book.table(number);
                        const columns = flags & 3;
                        const text =
                            flags & 0x400
                                ? '#REF!'
                                : flags & 0x800
                                  ? elsewhere((book.sheet(reference) ?? '').replace(/^'|'(?=!$)/g, ''))
                                  : table
                                    ? tableText(
                                          table.name,
                                          (flags >> 2) & 31,
                                          columns ? (table.columns[first] ?? `(column ${n(first + 1)})`) : undefined,
                                          columns === 2 ? (table.columns[last] ?? `(column ${n(last + 1)})`) : undefined
                                      )
                                    : tableText(`(table ${n(number)})`, (flags >> 2) & 31, columns ? `(column ${n(first + 1)})` : undefined, columns === 2 ? `(column ${n(last + 1)})` : undefined);
                        said = ['Part of a table', 'PtgList', push(text)];
                        break;
                    }
                    case 0x19: {
                        const hint = u8();
                        const value = u16();
                        if (hint === 0x10) {
                            call('SUM', 1);
                            said = ['Function', 'PtgAttrSum', 'SUM, of one value'];
                        } else if (hint === 0x40 || hint === 0x41) {
                            const [where, count] = [value & 0xff, value >> 8];
                            const space = (where & 1 ? '\n' : ' ').repeat(count);
                            if (where === 2 || where === 3) open += space;
                            else if (where === 4 || where === 5) close += space;
                            else before += space;
                            said = ['Spacing', hint === 0x40 ? 'PtgAttrSpace' : 'PtgAttrSpaceSemi', `${n(count)} ${where & 1 ? 'line break' : 'space'}${count === 1 ? '' : 's'}`];
                        } else {
                            if (hint === 0x04) {
                                need((value + 1) * 2);
                                at += (value + 1) * 2;
                            }
                            const known = HINTS[hint];
                            if (!known) throw new Unreadable(`it has a code there isn’t (0x19, then ${n(hint)})`);
                            said = known;
                        }
                        break;
                    }
                    case 0x1c:
                        said = ['Error', 'PtgErr', push(ERRORS[u8()] ?? '#VALUE!')];
                        break;
                    case 0x1d:
                        said = ['True or false', 'PtgBool', push(u8() ? 'TRUE' : 'FALSE')];
                        break;
                    case 0x1e:
                        said = ['Whole number', 'PtgInt', push(String(u16()))];
                        break;
                    case 0x1f:
                        need(8);
                        at += 8;
                        said = ['Number', 'PtgNum', push(digits(view.getFloat64(at - 8, true)))];
                        break;
                    case 0x20:
                        skip(biff === 12 ? 14 : 7);
                        said = ['List of values', 'PtgArray', push(array())];
                        break;
                    case 0x21: {
                        const number = u16();
                        const f = EXCEL_FUNCTIONS.get(number);
                        if (f?.takes === undefined) throw new Unreadable(f ? `it calls ${f.name} without saying how many values it’s given` : `it calls a function there isn’t (number ${n(number)})`);
                        call(f.name, f.takes);
                        said = ['Function', 'PtgFunc', `${f.name}, of ${n(f.takes)}`];
                        break;
                    }
                    case 0x22: {
                        // Its highest bit, before Excel 97, said to ask the person using a macro.
                        const count = u8() & 0x7f;
                        const number = u16();
                        if (number === NAMED_FUNCTION) {
                            if (!count) throw new Unreadable('it calls a function without its name');
                            const [name, ...values] = take(count);
                            push(`${name}(${values.join(',')})`);
                            said = ['Function', 'PtgFuncVar', `The one named first, of ${n(count - 1)}`];
                            break;
                        }
                        const f = number & 0x8000 ? EXCEL_COMMANDS.get(number & 0x7fff) : EXCEL_FUNCTIONS.get(number);
                        if (!f) throw new Unreadable(`it calls a function there isn’t (number ${n(number & 0x7fff)})`);
                        call(f.name, count);
                        said = [number & 0x8000 ? 'Macro command' : 'Function', 'PtgFuncVar', `${f.name}, of ${n(count)}`];
                        break;
                    }
                    case 0x23: {
                        const number = biff === 5 ? u16() : u32();
                        if (biff === 5) skip(12);
                        said = ['Name', 'PtgName', push(book.name(number) ?? `(name ${n(number)})`)];
                        break;
                    }
                    case 0x24:
                    case 0x2c:
                        said = ['Cell', kind === 0x24 ? 'PtgRef' : 'PtgRefN', push(one(kind === 0x2c))];
                        break;
                    case 0x25:
                    case 0x2d:
                        said = ['Range of cells', kind === 0x25 ? 'PtgArea' : 'PtgAreaN', push(area(kind === 0x2d))];
                        break;
                    case 0x26:
                        need(6);
                        at += 6;
                        more(biff === 12 ? view.getUint32(more(4), true) * 16 : view.getUint16(more(2), true) * RANGE);
                        said = ['Kept result', 'PtgMemArea', 'Cells, worked out beforehand'];
                        break;
                    case 0x27:
                    case 0x28:
                        need(6);
                        at += 6;
                        said = ['Kept result', kind === 0x27 ? 'PtgMemErr' : 'PtgMemNoMem', 'None'];
                        break;
                    case 0x29:
                        u16();
                        said = ['No kept result', 'PtgMemFunc', 'The cells change'];
                        break;
                    case 0x2a:
                    case 0x2b:
                        skip(kind === 0x2a ? CELL : RANGE);
                        said = ['Cells that are gone', kind === 0x2a ? 'PtgRefErr' : 'PtgAreaErr', push('#REF!')];
                        break;
                    case 0x39: {
                        const reference = biff === 5 ? i16() : u16();
                        if (biff === 5) skip(8);
                        const number = biff === 5 ? u16() : u32();
                        if (biff === 5) skip(12);
                        said = ['Name from outside', 'PtgNameX', push(book.outside(reference, number) ?? `(outside name ${n(number)})`)];
                        break;
                    }
                    // In a name, these are how far off the cells are, from A1; in a cell's formula they're the cells
                    // themselves, and `row` and `col` are 0, so they're the same thing.
                    case 0x3a:
                        said = ['Cell on a sheet', 'PtgRef3d', push(sheet() + one(true))];
                        break;
                    case 0x3b:
                        said = ['Range on a sheet', 'PtgArea3d', push(sheet() + area(true))];
                        break;
                    case 0x3c:
                    case 0x3d: {
                        const where = sheet();
                        skip(kind === 0x3c ? CELL : RANGE);
                        said = ['Cells that are gone', kind === 0x3c ? 'PtgRefErr3d' : 'PtgAreaErr3d', push(where === '#REF!' ? where : `${where}#REF!`)];
                        break;
                    }
                    default:
                        throw new Unreadable(`it has a code there isn’t (${n(code)})`);
                }
            token?.({ at: start, size: at - start, name: said[0], term: said[1], value: said[2] });
        }
        if (stack.length !== 1) throw new Unreadable(stack.length ? 'it ends with values nothing is done with' : 'it’s empty');
    } catch (e) {
        if (!(e instanceof Unreadable)) throw e;
        return { text: '', problem: e.message };
    }
    return { text: stack[0], shares, ...(isTable ? { table: true } : {}) };
}
