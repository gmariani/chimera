import { columnName } from '../cfb/office-art';

/**
 * Excel's formulas as the file writes them, made what Excel shows. A formula filled down a column can be written once and
 * shared: the cells after the first only name it, and its cells move with them. Another workbook is a number in brackets.
 * A function newer than the format has a prefix, for programs that don't know it (ECMA-376, part 1, 18.17).
 */

const MOST_COLUMNS = 16_384;
const MOST_ROWS = 1_048_576;
/** As long as Excel lets a formula be. */
export const LONGEST = 8_192;

/** Text; a quoted sheet's name; brackets, which can have more inside; sheets from one to another; whole columns or rows; and names, cells and numbers. */
const PIECES =
    /"(?:[^"]|"")*"|'(?:[^']|'')*'|\[(?:'.|[^'[\]]|\[(?:'.|[^'[\]])*\])*\]|[\p{L}\p{N}_.]+:[\p{L}\p{N}_.]+!|\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}(?![\p{L}\p{N}_.(!$])|\$?\d{1,7}:\$?\d{1,7}(?![\p{L}\p{N}_.(!$])|[\p{L}\p{N}_.\\?$]+/gu;
const CELL = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})$/;
const NEWER = /^(?:_xlfn\.|_xlws\.|_xlpm\.|_xleta\.|_xludf\.|_xll\.|_xlbgnm\.)+/;

/** What a workbook or a sheet can be called without quotes. */
const PLAIN = /^[\p{L}_][\p{L}\p{N}_.]*$/u;
const quoted = (name: string) => (PLAIN.test(name) ? name : `'${name.replace(/'/g, "''")}'`);

export const columnNumber = (letters: string) => [...letters.toUpperCase()].reduce((v, c) => v * 26 + c.charCodeAt(0) - 64, 0) - 1;

/** A cell's place from its name, counting from 0; null when it isn't one Excel has. */
export function cellAt(name: string | undefined): { row: number; col: number } | null {
    const m = CELL.exec(name ?? '');
    if (!m) return null;
    const [row, col] = [Number(m[4]) - 1, columnNumber(m[2])];
    return row >= 0 && row < MOST_ROWS && col < MOST_COLUMNS ? { row, col } : null;
}

/** Past the last row or column, a shared formula's cells go on from the first. */
const moved = (v: number, by: number, most: number) => (((v + by) % most) + most) % most;

/**
 * A formula as Excel shows it, without its "=". `books` are the workbooks it can name, by their numbers from 1; `rows`
 * and `cols` are how far the cell is from the one the formula was written for.
 */
export function shown(formula: string, books: readonly string[] = [], rows = 0, cols = 0): string {
    const book = (number: string, whole: string, alone = false) => {
        const name = books[Number(number) - 1];
        if (name === undefined) return whole;
        // Another program's data (DDE) is “service|topic”, with no brackets; nor has a workbook when no sheet follows.
        const [service, topic] = [name.slice(0, name.indexOf('|')), name.slice(name.indexOf('|') + 1)];
        if (name.includes('|')) return `${service}|${quoted(topic)}`;
        return alone ? quoted(name) : `[${name}]`;
    };
    /** A quote opened before a workbook's name, to close after its sheet's. */
    let open = false;
    const close = (sheet: string) => {
        const after = open ? "'" : '';
        open = false;
        return sheet.replace(/(?=!?$)/, after);
    };
    const column = (fixed: string, letters: string) => (fixed ? `$${letters}` : columnName(moved(columnNumber(letters), cols, MOST_COLUMNS)));
    const row = (fixed: string, digits: string) => (fixed ? `$${digits}` : String(moved(Number(digits) - 1, rows, MOST_ROWS) + 1));
    // Two that Excel shows as signs: all of an array that starts in a cell (A1#), and one value where there could be many (@A1).
    const signs = formula
        .slice(0, LONGEST)
        // This same workbook.
        .replace(/\[0\]!/g, '')
        .replace(/_xlfn\.ANCHORARRAY\((\$?[A-Z]{1,3}\$?\d{1,7})\)/g, '$1#')
        .replace(/_xlfn\.SINGLE\((\$?[A-Z]{1,3}\$?\d{1,7}#?|[\w.]{1,255})\)/g, '@$1');
    return signs.replace(PIECES, (piece, at: number, all: string) => {
        if (piece[0] === '"') return piece;
        if (piece[0] === "'") return piece.replace(/^'\[(\d{1,5})\]/, (whole, number: string) => `'${book(number, whole.slice(1)).replace(/'/g, "''")}`);
        // After a name it's a table's column.
        if (piece[0] === '[' && books[Number(piece.slice(1, -1)) - 1] !== undefined && /^[\p{L}\p{N}_.]+(?::[\p{L}\p{N}_.]+)?!/u.test(all.slice(at + piece.length, at + piece.length + 80))) {
            const name = book(piece.slice(1, -1), piece);
            open = name[0] === '[' && !PLAIN.test(name.slice(1, -1));
            return open ? `'${name.replace(/'/g, "''")}` : name;
        }
        if (piece[0] === '[') return /^\[\d{1,5}\]$/.test(piece) && !/[\p{L}\p{N}_.\]]/u.test(all[at - 1] ?? '') ? book(piece.slice(1, -1), piece, all[at + piece.length] === '!') : piece;
        if (piece.endsWith('!')) return close(piece);
        const next = all[at + piece.length];
        const [from, to] = piece.split(':');
        if (to !== undefined) {
            if (!rows && !cols) return piece;
            const one = (s: string) => {
                const [fixed, rest] = s[0] === '$' ? ['$', s.slice(1)] : ['', s];
                return /\d/.test(rest) ? row(fixed, rest) : column(fixed, rest);
            };
            return `${one(from)}:${one(to)}`;
        }
        if (next === '!') return close(piece.replace(NEWER, ''));
        if (next === '(') return piece.replace(NEWER, '');
        const m = CELL.exec(piece);
        if (m && (rows || cols) && cellAt(piece)) return `${column(m[1], m[2])}${row(m[3], m[4])}`;
        return piece.replace(NEWER, '');
    });
}

/** The functions a formula calls, in capitals, leaving out what's in its text and its sheets' names. */
export function calls(formula: string): string[] {
    return Array.from(formula.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'/g, '""').matchAll(/([A-Za-z_][\w.]*)\(/g), (m) => m[1].replace(NEWER, '').toUpperCase());
}
