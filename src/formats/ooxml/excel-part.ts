import { bytesLabel, field } from '../../core/bytes';
import { Budget, glimpse, h, n, notBrokenDown, plural, quoted } from '../../core/field-reader';
import type { Field, FormatParser, ParseContext } from '../../core/types';
import { type Book, clip, newBook } from '../cfb/excel-book';
import zip from '../zip';
import { type BinaryRecord, BinaryPackage, binaryRecords, isBinaryPart } from './excel-binary';
import { RECORDS } from './excel-part-names';
import { cellText, type PartBook, PartReader, type Place, rowText } from './excel-part-reader';
import { READERS } from './excel-part-records';
import { child, elements } from '../../core/xml';

/**
 * One part of an Excel binary workbook (.xlsb), opened from it: the workbook's list of sheets, a sheet, the styles, the
 * shared text. It's a list of records, each a number that says what it is, its size and its values, and shown that way.
 * What the values stand for is in the other parts (a cell's text, a formula's sheets), so the file it's in is read too.
 *
 * [MS-XLSB], "Excel (.xlsb) Binary File Format" (https://learn.microsoft.com/openspecs/office_file_formats/ms-xlsb):
 * the parts are in its 2.1.7, the records in 2.4. What the sheets come to is read by excel-binary.ts.
 */

/** What each kind of part is, by the record it starts with. */
const PARTS: Record<number, [name: string, note: string]> = {
    42: ['Index of a sheet’s rows', 'Where each block of rows starts in the sheet’s part, so Excel can go to a cell without reading all that’s before it.'],
    129: ['Sheet', 'A sheet: its cells row by row, how it’s shown and how it’s printed.'],
    131: ['Workbook', 'The workbook’s settings, the list of its sheets, and its names. Everything else is found from here.'],
    159: ['Shared text', 'The text of the workbook’s cells, each different one once. Cells give a place in this list.'],
    179: ['Pivot table’s data', 'The fields of a copy of the data that pivot tables were made from.'],
    193: ['Pivot table’s rows', 'The rows of a copy of the data that pivot tables were made from.'],
    277: ['Index of a sheet’s rows', 'Where each block of rows starts in the sheet’s part. This sheet has none.'],
    278: ['Styles', 'How the workbook’s cells look: number formats, fonts, fills, borders, and the formats made of them.'],
    280: ['Pivot table', 'How a pivot table is laid out.'],
    332: ['Metadata', 'More about some cells and values: formulas that spill, values from a cube.'],
    341: ['Cells from XML', 'Single cells filled from an XML file.'],
    343: ['Table', 'A range of cells made a table.'],
    360: ['Another workbook', 'Another workbook or program that formulas get values from, and the values last seen there.'],
    429: ['Connections', 'The places the workbook gets data from.'],
    447: ['Fetched table', 'A range filled from a connection.'],
    514: ['Live data', 'Cells that get values from other programs.'],
    528: ['Calculation order', 'The cells with formulas, in the order Excel last worked them out in.'],
    628: ['Comments', 'The comments on a sheet’s cells, and who wrote them.'],
};
/** Lists whose records are given by their place, counting from 0. */
const NUMBERED = new Set([19, 43, 45, 46, 47, 48, 51, 52, 183, 285, 475, 507, 632]);
const [ROW, SHEET_DATA, END_SHEET_DATA, ALTERNATE, END_ALTERNATE, ROOM_BELOW, FIRST_CELL, LAST_CELL] = [0, 145, 146, 37, 38, 1024, 1, 18];
const isCell = (type: number) => (type >= FIRST_CELL && type <= LAST_CELL) || type === 61 || type === 62;
/** How deep lists in lists are followed. */
const DEEPEST = 40;

interface Frame {
    /** The record that ends it; undefined for a row, which the next one ends. */
    end?: number;
    name: string;
    term?: string;
    note?: string;
    value?: string;
    at: number;
    fields: Field[];
    budget: Budget;
    /** What the budget was, to say what was used. */
    given: number;
    /** How many of each kind of record it's had, for their places in the list. */
    seen: Map<number, number>;
    /** Where what's not shown starts, and how many records that is. */
    from?: number;
    hidden: number;
    /** Of a row: how many cells, and whether its own record has come. */
    cells?: number;
    headed?: boolean;
}

/** Makes a field of each record, those of a list inside it, and the cells of a row in the row. */
class Walk {
    readonly fields: Field[] = [];
    readonly count = new Map<number, number>();
    private readonly frames: Frame[] = [];
    private readonly now: Place = { row: 0, col: -1, outside: 0 };
    private readonly top: Frame;

    constructor(
        private readonly data: Uint8Array,
        private readonly records: BinaryRecord[],
        private readonly book: PartBook,
        budget: Budget
    ) {
        this.top = { name: '', at: 0, fields: this.fields, budget, given: budget.left, seen: new Map(), hidden: 0 };
    }

    private get frame(): Frame {
        return this.frames.at(-1) ?? this.top;
    }

    all(): Field[] {
        const { records } = this;
        const main = mainOf(records);
        const end = RECORDS[records[main].type]?.[3];
        for (const [i, rec] of records.entries()) {
            this.count.set(rec.type, (this.count.get(rec.type) ?? 0) + 1);
            const inside = this.frames.findIndex((f) => f.end === rec.type);
            if (inside >= 0) {
                while (this.frames.length > inside + 1) this.close(rec.start);
                this.add(rec, 'End', this.termOf(rec.type), 'Ends the list.');
                this.close(rec.end);
                continue;
            }
            const cells = this.frames.some((f) => f.end === END_SHEET_DATA);
            // A row starts with its own record, or, since Excel 2010, with what goes before that: the room below its text.
            if (cells && (rec.type === ROW || (rec.type === ALTERNATE && records[i + 1]?.type === ROOM_BELOW))) {
                const row = this.frames.findLast((f) => f.cells !== undefined);
                if (rec.type !== ROW || !row || row.headed) {
                    while (this.frame.end !== END_SHEET_DATA) this.close(rec.start);
                    this.open(rec.start, { name: 'Row', note: 'One row: its own record, then a record for each cell that has something in it or a format.', cells: 0 });
                }
            }
            const row = this.frame.cells === undefined ? undefined : this.frame;
            if (rec.type === ROW && row) row.headed = true;
            if (isCell(rec.type) && row) row.cells!++;

            const [term, name, note, closes] = RECORDS[rec.type] ?? [undefined, `Record ${n(rec.type)}`, 'A kind of record Microsoft’s description of the format doesn’t have.'];
            if (rec.type === end) this.add(rec, 'End of the part', term ?? this.termOf(rec.type), 'The last record of the part.');
            else if (closes && i !== main && this.frames.length < DEEPEST && this.frame.budget.open) {
                const outer = this.frame;
                const seen = this.place(outer, rec.type);
                this.open(rec.start, { end: closes, name: NUMBERED.has(rec.type) ? `${name} ${n(seen)}` : name, term, note }, rec.type === SHEET_DATA);
                this.frame.value = this.add(rec, 'Start', term, 'Starts the list, and says what goes for all of it.') || undefined;
            } else {
                const seen = this.place(this.frame, rec.type);
                const said = this.add(rec, i !== main || !closes ? (NUMBERED.has(rec.type) ? `${name} ${n(seen)}` : name) : 'Start of the part', term, note);
                if (rec.type === ROW && row) {
                    row.name = `Row ${rowText(this.now.row)}`;
                    if (said.includes('hidden')) row.value = 'hidden';
                }
            }
        }
        const last = records.at(-1)!.end;
        while (this.frames.length) this.close(last);
        this.tail(this.top, last);
        return this.fields;
    }

    private place(frame: Frame, type: number): number {
        const seen = frame.seen.get(type) ?? 0;
        frame.seen.set(type, seen + 1);
        return seen;
    }

    private termOf(type: number): string | undefined {
        return ENDS.get(type);
    }

    private open(at: number, about: Pick<Frame, 'name' | 'end' | 'term' | 'note' | 'cells'>, most = false): void {
        const outer = this.frame.budget;
        // A sheet's cells get most of what there is, so what follows them still has some; a row, what its sheet has.
        const budget = new Budget();
        budget.left = about.cells === undefined && !most ? outer.list().left : Math.floor(Math.max(0, outer.left) * (most ? 0.8 : 1));
        this.frames.push({ ...about, at, fields: [], budget, given: budget.left, seen: new Map(), hidden: 0 });
    }

    private close(at: number): void {
        const f = this.frames.pop()!;
        const outer = this.frame;
        // Nothing in it was shown: it's among what's not shown around it.
        if (!f.fields.length) {
            if (f.from !== undefined) {
                outer.from ??= f.at;
                outer.hidden += f.hidden;
            }
            return;
        }
        this.tail(f, at);
        outer.budget.left -= f.given - f.budget.left + 1;
        const value = f.cells === undefined ? f.value : [plural(f.cells, 'cell'), f.value].filter(Boolean).join(', ');
        this.tail(outer, f.at);
        outer.fields.push({ ...field(f.name, f.at, at - f.at, value, f.note, f.term), children: f.fields });
    }

    /** Says where records weren't shown, up to `at`. */
    private tail(f: Frame, at: number): void {
        if (f.from === undefined) return;
        f.fields.push(notBrokenDown(f.from, at - f.from, plural(f.hidden, 'record')));
        f.from = undefined;
        f.hidden = 0;
    }

    /** Adds one record, or counts it among those not shown; what it says, in a few words. */
    private add(rec: BinaryRecord, name: string, term: string | undefined, note: string): string {
        const f = this.frame;
        const shown = f.budget.open;
        // What comes later needs to know which row and cell it's at, shown or not.
        if (!shown && rec.type !== ROW && rec.type !== 366 && rec.type !== 360) {
            f.from ??= rec.start;
            f.hidden++;
            return '';
        }
        const r = new PartReader(this.data, rec.at, rec.end, this.book, this.now, !shown);
        const read = READERS[rec.type];
        const said = (read?.(r) ?? '') || '';
        if (!shown) {
            f.from ??= rec.start;
            f.hidden++;
            return said;
        }
        const type = this.termOf(rec.type) ?? RECORDS[rec.type]?.[0];
        const head = field(
            'Record',
            rec.start,
            rec.at - rec.start,
            `Number ${n(rec.type)}, ${bytesLabel(rec.end - rec.at)}`,
            'Which kind of record it is, then how many bytes it has: 7 bits of each number in a byte, the lowest first.',
            'Record type, size',
            rec.type
        );
        if (r.room) r.rest(read ? 'The rest' : 'Contents', undefined, read ? 'More than the record is known to have.' : 'Not broken down here.');
        const cell = isCell(rec.type) ? `${cellText(this.now.row, this.now.col)}: ` : '';
        const out: Field = {
            ...field(cell ? `${cell}${name.charAt(0).toLowerCase()}${name.slice(1)}` : name, rec.start, rec.end - rec.start, glimpse(said, 300) || undefined, note, term ?? type),
            children: [head, ...clip(r.fields, rec.end)],
        };
        this.tail(f, rec.start);
        f.fields.push(out);
        f.budget.take(out);
        return said;
    }
}

/** Which record says what the part is: the first, but for what newer Excels put before it for themselves. */
function mainOf(records: readonly BinaryRecord[]): number {
    let i = 0;
    while (records[i]?.type === ALTERNATE) {
        const end = records.findIndex((r, j) => j > i && r.type === END_ALTERNATE);
        if (end < 0) return 0;
        i = end + 1;
    }
    return i < records.length ? i : 0;
}

/** What [MS-XLSB] calls the records that end lists. */
const ENDS = new Map(Object.values(RECORDS).flatMap(([, , , end, term]) => (end && term ? [[end, term] as const] : [])));
const ENDING = new Set(Object.values(RECORDS).flatMap(([, , , end]) => end ?? []));

const nothing = (): PartBook => ({
    look: newBook(),
    names: { name: () => undefined, sheet: () => undefined, outside: () => undefined, table: () => undefined },
    books: [],
    target: () => undefined,
});

/** What the rest of the workbook says that this part's numbers stand for. */
function around(inside: NonNullable<ParseContext['inside']>, context: ParseContext): { book: PartBook; sheet?: string } {
    const files = (zip.parse(inside.data, { ...context, name: inside.name, label: undefined, inside: undefined }).entries ?? []).flatMap((e) =>
        e.name === null ? [] : [{ name: e.name, data: e.data }]
    );
    const pkg = new BinaryPackage(files);
    const main = pkg.related1('', 'officeDocument');
    const book = nothing();
    const { look } = book;
    let sheet: string | undefined;
    if (main) {
        book.names = pkg.names;
        const root = pkg.xml(main.name);
        look.from1904 = child(root, 'x:workbookPr')?.attributes.date1904 === '1';
        for (const s of elements(child(root, 'x:sheets'))) if (pkg.relationship(main.name, s.attributes['r:id'])?.part?.name === inside.entry) sheet = s.attributes.name;
        for (const x of elements(child(root, 'x:externalReferences'))) book.books.push(outsideName(pkg, main.name, x.attributes['r:id']));
        const text = pkg.related1(main.name, 'sharedStrings');
        if (text) for (const s of reads(text.data, look)) look.strings.push(s);
        const styles = pkg.related1(main.name, 'styles');
        if (styles) gather(styles.data, look);
    }
    const from = pkg.part(inside.entry)?.name ?? inside.entry;
    book.target = (id) => {
        const r = pkg.relationship(from, id);
        return r && (r.part?.name ?? r.target);
    };
    return { book, sheet };
}

/** Another workbook's name, or a program's and what it's asked, as formulas show them. */
function outsideName(pkg: BinaryPackage, main: string, id: string): string {
    const part = pkg.relationship(main, id)?.part;
    const first = part && isBinaryPart(part.data) ? binaryRecords(part.data).next().value : undefined;
    if (!part || first?.type !== 360) return 'unknown';
    const r = quietly(part.data, first, newBook());
    const kind = r.u16('', '');
    const [one, two] = [r.words('', ''), r.words('', '')];
    if (kind === 1) return `${one ?? ''}|${two ?? ''}`;
    const to = pkg.relationship(part.name, one)?.target ?? 'unknown';
    return to.replace(/^.*[\\/]/, '');
}

const quietly = (data: Uint8Array, { at, end }: BinaryRecord, look: Book) => new PartReader(data, at, end, { ...nothing(), look }, { row: 0, col: -1, outside: 0 }, true);

function* reads(data: Uint8Array, look: Book): Generator<string> {
    for (const rec of binaryRecords(data)) if (rec.type === 19) yield quietly(data, rec, look).rich();
}

/** The fonts, number formats and cell formats, for what cells say of theirs. */
function gather(data: Uint8Array, look: Book): void {
    let cells = false;
    for (const rec of binaryRecords(data)) {
        const r = quietly(data, rec, look);
        if (rec.type === 43) {
            r.at += 21;
            look.fonts.push(r.words('', '') ?? '');
        } else if (rec.type === 44) {
            const id = r.u16('', '');
            look.formats.set(id, r.words('', '') ?? '');
        } else if (rec.type === 617) cells = true;
        else if (rec.type === 618) cells = false;
        else if (rec.type === 47 && cells) look.xfs.push({ format: r.u16At(r.at + 2), font: r.u16At(r.at + 4), style: false });
    }
}

const parser: FormatParser = {
    parse(data, context) {
        const warnings: string[] = [];
        const records: BinaryRecord[] = [];
        let whole = true;
        if (isBinaryPart(data)) for (const r of binaryRecords(data, () => (whole = false))) records.push(r);
        const first = records[0]?.type;
        if (first === undefined || !RECORDS[first] || (records.length === 1 && !whole)) throw new Error('This isn’t a part of an Excel binary workbook: it doesn’t start with one of their records.');
        const { book, sheet }: ReturnType<typeof around> = context.inside ? around(context.inside, context) : { book: nothing() };
        const what = records[mainOf(records)].type;
        const [kind, note] = PARTS[what] ?? RECORDS[what]?.slice(1, 3) ?? ['Records', 'What kind of part it is isn’t known here.'];
        const walk = new Walk(data, records, book, new Budget());
        const fields = walk.all();
        const last = records.at(-1)!;
        if (!whole) warnings.push('It ends in the middle of a record: it’s been cut short, or is damaged. Excel would offer to repair the workbook.');
        const closes = RECORDS[what]?.[3];
        if (whole && closes && !records.some((r) => r.type === closes)) warnings.push('It has no record that ends it: it’s been cut short, or whatever wrote it left it out.');
        if (last.end < data.length) fields.push(field('Left over', last.end, data.length - last.end, bytesLabel(data.length - last.end), 'After the last whole record.'));
        const strange = [...walk.count].filter(([type]) => !RECORDS[type] && !ENDING.has(type));
        return {
            title: `${kind}${sheet ? ` ${quoted(sheet)}` : ''}, a part of ${context.inside ? quoted(context.inside.name) : 'an Excel binary workbook'}`,
            summary: [
                ...(context.inside ? ([['Part', context.inside.entry]] as [string, string][]) : []),
                ['What it is', note],
                ['Records', n(records.length)],
                ...(strange.length
                    ? ([
                          [
                              'Unknown records',
                              strange
                                  .map(([type, count]) => `${n(type)} (${h(type, 4)}), ${plural(count, 'time')}`)
                                  .slice(0, 8)
                                  .join('; '),
                          ],
                      ] as [string, string][])
                    : []),
                ['Size', bytesLabel(data.length)],
            ],
            fields,
            end: data.length,
            warnings,
        };
    },
};

export default parser;
