import { glimpse, n, plural } from '../../core/field-reader';
import type { Field } from '../../core/types';
import { shown } from '../ooxml/formulas';
import { BIFF8, biff5, type Formula, type FormulaBook, formulaText, type FormulaToken, namesOf, outsideText, sheetText, type Source } from '../ooxml/excel-tokens';
import type { Book } from './excel-book';

/**
 * The formulas of an Excel workbook from before 2007, as the text Excel shows: excel-tokens.ts puts the text together
 * from the codes, and what they stand for (sheets, names, other workbooks) is in the workbook's settings, here.
 */

/** Where a formula is: its codes, then what doesn't fit in them (lists of values), up to `end`. */
export interface FormulaAt {
    at: number;
    size: number;
    end: number;
}

/** Codes of one formula, shown one by one. */
const MOST_CODES = 300;

/** The names and sheets a workbook's formulas can use. */
function naming(book: Book): FormulaBook {
    if (book.naming) return book.naming;
    const own = book.names.map((x) => x.name);
    const nothing = () => undefined;
    if (book.biff8)
        return (book.naming = {
            ...namesOf(
                book.sources,
                book.references,
                book.names.map((x) => ({ name: x.name, sheet: x.sheet ? x.sheet - 1 : undefined }))
            ),
            table: nothing,
        });
    // Before Excel 97 a reference is the place of a workbook or a sheet in one list, less than 0 for this workbook's own.
    const from = (reference: number) => (reference > 0 ? book.sources[reference - 1] : undefined);
    const other = (source: Source | undefined) => source && (source.sheets[0] === undefined ? `[${source.number}]!` : sheetText(source.sheets[0], undefined, `[${source.number}]`));
    return (book.naming = {
        name: (number) => own[number - 1],
        sheet: nothing,
        table: nothing,
        sheets: (reference, first, last) => {
            if (reference > 0) return other(from(reference));
            const [a, b] = [book.sheets[first]?.name, book.sheets[last]?.name];
            return a === undefined || b === undefined ? undefined : sheetText(a, b);
        },
        outside: (reference, number) => (reference < 0 ? own[number - 1] : outsideText(from(reference), number, () => other(from(reference)) ?? '')),
    });
}

/** A formula's text, without its "=". `row` and `col` are the cell a shared formula is for; 0 for any other. */
export function readFormula(book: Book, data: Uint8Array, { at, size, end }: FormulaAt, row = 0, col = 0, token?: (t: FormulaToken) => void): Formula {
    const room = Math.min(size, Math.max(0, end - at));
    const read = formulaText(data, at, room, at + room, Math.max(0, end - at - room), naming(book), row, col, token, book.biff8 ? BIFF8 : biff5(book.text));
    return read.problem ? read : { ...read, text: shown(read.text, book.labels) };
}

/** What a formula comes to, for a field: its text, or why there's none. */
export function formulaSays(read: Formula): string {
    if (read.problem) return `Can’t be read: ${read.problem}`;
    if (read.shares) return `${read.table ? 'Part of the data table at' : 'Shared with'} ${read.text || 'another cell'}`;
    return `=${read.text}`;
}

/** Each code of a formula as a field, and the formula's text. */
export function formulaFields(book: Book, data: Uint8Array, place: FormulaAt, row: number, col: number): { fields: Field[]; text: string } {
    const fields: Field[] = [];
    let seen = 0;
    let last = place.at;
    let where = '';
    const read = readFormula(book, data, place, row, col, (t) => {
        if (t.term === 'PtgExp' || t.term === 'PtgTbl') where = t.value;
        if (seen++ >= MOST_CODES) return;
        last = t.at + t.size;
        fields.push({ name: t.name, offset: t.at, length: t.size, value: glimpse(shown(t.value, book.labels)), term: t.term });
    });
    const end = Math.min(place.end, place.at + place.size);
    if (last < end)
        fields.push({
            name: read.problem ? 'The rest, which can’t be read' : 'The rest',
            offset: last,
            length: end - last,
            value: plural(end - last, 'byte'),
            note: read.problem ? `The formula can’t be read here: ${read.problem}.` : `The formula’s other codes: it has ${n(seen)}.`,
        });
    return { fields, text: formulaSays({ ...read, text: read.shares ? where : read.text }) };
}
