import type { EachXml, XmlNode } from '../../core/xml';
import { cellName, ERRORS, rangeName, rkNumber } from '../cfb/excel-book';
import { type FormulaBook, formulaText, sheetText } from './excel-tokens';
import { Package, type PackageFile } from './package';

/**
 * Excel's binary workbooks (.xlsb): the same package as an .xlsx file, with the same parts, but the workbook's own are
 * records rather than XML, which Excel opens and saves faster. A record is a number for what kind it is, its size, and
 * its values. What they say is what the XML says, so each part is made the same tree here as an .xlsx file's, for
 * excel.ts to read.
 *
 * [MS-XLSB], "Excel (.xlsb) Binary File Format" (https://learn.microsoft.com/openspecs/office_file_formats/ms-xlsb).
 * Sheets were compared with what LibreOffice reads, and with the same workbooks saved as .xlsx.
 */

/** One record of a binary part: where its values are, after its number and its size. */
export interface BinaryRecord {
    type: number;
    /** Where its number starts. */
    start: number;
    at: number;
    end: number;
}

/** The records of a part, in order; `problem` is asked to say what's wrong when they don't fit the part. */
export function* binaryRecords(data: Uint8Array, problem?: (what: string) => void): Generator<BinaryRecord> {
    let at = 0;
    while (at < data.length) {
        const start = at;
        let type = data[at++];
        // Seven bits a byte, the lowest first; the eighth says another follows.
        if (type & 0x80) type = (type & 0x7f) | ((data[at++] & 0x7f) << 7);
        let size = 0;
        let more = true;
        for (let i = 0; i < 4 && more; i++) {
            if (at >= data.length) {
                problem?.('ends in the middle of a record');
                return;
            }
            size |= (data[at] & 0x7f) << (7 * i);
            more = !!(data[at++] & 0x80);
        }
        if (at + size > data.length) {
            problem?.('ends in the middle of a record');
            yield { type, start, at, end: data.length };
            return;
        }
        yield { type, start, at, end: at + size };
        at += size;
    }
}

/** Whether a part starts as a binary one does: with the record that starts a workbook, a sheet, and so on, not with "<". */
export const isBinaryPart = (data: Uint8Array) =>
    data.length >= 2 && data[0] !== 0x3c && !(data[0] === 0xef && data[1] === 0xbb) && !(data[0] === 0xff && data[1] === 0xfe) && !(data[0] === 0xfe && data[1] === 0xff);

const wide = new TextDecoder('utf-16le', { ignoreBOM: true });
const NONE: Readonly<Record<string, string>> = Object.freeze(Object.create(null));
/** Values of records kept from one part, as xml.ts keeps elements. */
const MOST_NODES = 1_500_000;
/** Formulas told about that can't be read, by their cells. */
const MOST_TOLD = 3;

type Attributes = Record<string, string | undefined>;
interface Node extends XmlNode {
    attributes: Record<string, string>;
}
const element = (name: string, attributes?: Attributes, ...children: (XmlNode | string)[]): Node => {
    let own = NONE as Record<string, string>;
    if (attributes) {
        own = Object.create(null) as Record<string, string>;
        for (const key in attributes) if (attributes[key] !== undefined) own[key] = attributes[key];
    }
    return { name, attributes: own, children };
};
/** Text that would look like the _x0007_ XML has for characters it can't: marked, as Excel does when it writes XML. */
const escaped = (s: string) => (s.includes('_x') ? s.replace(/_(?=x[\da-fA-F]{4}_)/g, '_x005F_') : s);

/** Reads one record's values in order; past its end they're 0 and ''. */
class Values {
    private readonly view: DataView;
    constructor(
        readonly data: Uint8Array,
        public at: number,
        readonly end: number
    ) {
        this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    }
    get room(): number {
        return Math.max(0, this.end - this.at);
    }
    private go(size: number): number | null {
        const at = this.at;
        this.at += size;
        return this.at <= this.end ? at : null;
    }
    u8(): number {
        const at = this.go(1);
        return at === null ? 0 : this.data[at];
    }
    u16(): number {
        const at = this.go(2);
        return at === null ? 0 : this.view.getUint16(at, true);
    }
    u32(): number {
        const at = this.go(4);
        return at === null ? 0 : this.view.getUint32(at, true);
    }
    f64(): number {
        const at = this.go(8);
        return at === null ? 0 : this.view.getFloat64(at, true);
    }
    skip(size: number): this {
        this.at += size;
        return this;
    }
    /** Text after how many characters it has; undefined when it's marked as not there at all. */
    maybe(): string | undefined {
        const count = this.u32();
        if (count === 0xffffffff) return undefined;
        const size = Math.min(count * 2, this.room);
        this.at += size;
        return wide.decode(this.data.subarray(this.at - size, this.at));
    }
    text(): string {
        return this.maybe() ?? '';
    }
    /** Four numbers for a range of cells: rows, then columns. */
    range(): { r1: number; r2: number; c1: number; c2: number } {
        return { r1: this.u32(), r2: this.u32(), c1: this.u32(), c2: this.u32() };
    }
    ref(): string {
        const { r1, r2, c1, c2 } = this.range();
        return Math.max(r1, r2) < 1_048_576 && Math.max(c1, c2) < 16_384 ? rangeName(r1, r2, c1, c2) : '';
    }
}

/** What a workbook gets values from: itself, or another by its number among those it lists. */
interface Source {
    kind: 'self' | 'same' | 'functions' | 'book';
    number: number;
    sheets: string[];
    names: string[];
}

/** An Office package whose parts can be records too. */
export class BinaryPackage extends Package {
    private book?: FormulaBook;
    private readonly untold = new Map<string, number>();

    protected override read(file: PackageFile, each?: EachXml): XmlNode | null {
        if (!/\.bin$/i.test(file.name) || !isBinaryPart(file.data)) return super.read(file, each);
        return this.translated(file, each);
    }

    /** What the workbook's formulas can name, gathered before any is read. */
    get names(): FormulaBook {
        if (this.book) return this.book;
        const main = this.related1('', 'officeDocument');
        const sheets: string[] = [];
        const names: string[] = [];
        const sources: Source[] = [];
        const references: [source: number, first: number, last: number][] = [];
        let books = 0;
        if (main && isBinaryPart(main.data))
            for (const { type, at, end } of binaryRecords(main.data)) {
                const v = new Values(main.data, at, end);
                if (type === 156) sheets.push((v.skip(8).maybe(), v.text()));
                else if (type === 39) names.push(v.skip(9).text());
                else if (type === 357 || type === 358 || type === 667) sources.push({ kind: type === 357 ? 'self' : type === 358 ? 'same' : 'functions', number: 0, sheets, names: [] });
                else if (type === 355) sources.push({ kind: 'book', number: ++books, ...this.outside(this.relationship(main.name, v.text())?.part) });
                else if (type === 361) sources.at(-1)?.names.push(v.text());
                else if (type === 362) for (let left = Math.min(v.u32(), v.room / 12); left >= 1; left--) references.push([v.u32(), v.u32() | 0, v.u32() | 0]);
            }
        const tables = new Map<number, { name: string; columns: string[] }>();
        for (const f of this.files) {
            // Only a table's part starts with one.
            if (!/\.bin$/i.test(f.name) || f.data[0] !== 0xd7 || f.data[1] !== 0x02) continue;
            let table: { name: string; columns: string[] } | undefined;
            for (const { type, at, end } of binaryRecords(f.data)) {
                const v = new Values(f.data, at, end);
                if (type === 343) {
                    const number = v.skip(20).u32();
                    const name = v.skip(40).maybe();
                    table = { name: v.maybe() ?? name ?? '', columns: [] };
                    tables.set(number, table);
                } else if (type === 347) {
                    const name = v.skip(24).maybe();
                    table?.columns.push(v.maybe() ?? name ?? '');
                }
            }
        }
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
        return (this.book = {
            name: (number) => names[number - 1],
            sheet,
            outside: (reference, number) => {
                const from = source(reference);
                const name = from?.kind === 'self' ? names[number - 1] : from?.names[number - 1];
                if (name === undefined || from?.kind === 'functions') return name;
                // Another program's data can be called anything.
                return `${sheet(reference) ?? ''}${/^[\p{L}_\\][\p{L}\p{N}_.\\?]*$/u.test(name) ? name : `'${name.replace(/'/g, "''")}'`}`;
            },
            table: (number) => tables.get(number),
        });
    }

    /** The sheets and names of another workbook that this one uses. */
    private outside(part: PackageFile | undefined): Pick<Source, 'sheets' | 'names'> {
        const out: Pick<Source, 'sheets' | 'names'> = { sheets: [], names: [] };
        if (!part || !isBinaryPart(part.data)) return out;
        for (const { type, at, end } of binaryRecords(part.data)) {
            const v = new Values(part.data, at, end);
            if (type === 359) for (let left = v.u32(); left > 0 && v.room; left--) out.sheets.push(v.text());
            else if (type === 577) out.names.push(v.text());
        }
        return out;
    }

    /** A formula's text, from where its size is; what's wrong with it is said for the first few of each part. */
    private formula(part: string, v: Values, where: string, row = 0, col = 0): { text: string; shares?: { row: number; col: number } } {
        const size = v.u32();
        const at = v.at;
        const extra = v.skip(Math.min(size, v.room)).u32();
        const { text, shares, problem } = formulaText(v.data, at, Math.min(size, Math.max(0, v.end - at)), v.at, Math.min(extra, v.room), this.names, row, col);
        if (problem) {
            const told = this.untold.get(part) ?? 0;
            this.untold.set(part, told + 1);
            if (told < MOST_TOLD) this.problems.push(`${part} has a formula that can’t be read, in ${where}: ${problem}.`);
            else if (told === MOST_TOLD) this.problems.push(`${part} has more formulas that can’t be read.`);
        }
        return { text, shares };
    }

    private translated(file: PackageFile, each?: EachXml): XmlNode | null {
        const { data, name: part } = file;
        this.untold.delete(part);
        let root: Node | null = null;
        let nodes = 0;
        let full = false;
        /** The lists the records are in now, and the row and the cell. */
        const lists = new Map<string, Node>();
        const now: { row: Node | null; cell: { formula: Node; col: number } | null } = { row: null, cell: null };
        let rowNumber = 0;
        let lastColumn = -1;
        /** The cells whose formula others share, and those whose formula fills a range by itself. */
        const arrays = new Set<number>();
        let last: Node | null = null;

        const start = (name: string, attributes?: Attributes) => (root ??= element(name, attributes));
        const put = (inside: Node | null, node: Node): Node => {
            nodes++;
            if (nodes > MOST_NODES) full = true;
            else inside?.children.push(node);
            return node;
        };
        const list = (name: string, inside: Node | null = root): Node => {
            const kept = lists.get(name);
            if (kept) return kept;
            const node = put(inside, element(name));
            lists.set(name, node);
            return node;
        };
        const hand = (node: Node) => {
            if (each?.name === node.name) each.use(node);
            else put(node.name === 'x:row' ? list('x:sheetData') : root, node);
        };
        const endRow = () => {
            if (now.row) hand(now.row);
            now.row = now.cell = null;
        };
        /** A cell with what it has, which each kind of record keeps after its column and its format. */
        const addCell = (v: Values, type: string | undefined, read: (v: Values) => string, hasFormula = false, short = false) => {
            const col = short ? lastColumn + 1 : v.u32();
            const style = v.u32() & 0xffffff;
            lastColumn = col;
            const value = read(v);
            if (col >= 16_384 || !now.row) return;
            const node = element('x:c', { r: cellName(rowNumber, col), s: style ? String(style) : undefined, t: type });
            now.cell = null;
            if (hasFormula) {
                const { text, shares } = this.formula(part, v.skip(2), cellName(rowNumber, col));
                const f = element('x:f', {}, ...(text ? [text] : []));
                if (shares) {
                    const key = shares.row * 16_384 + shares.col;
                    // The rest of a range one formula fills have none of their own.
                    if (!arrays.has(key)) {
                        f.attributes.t = 'shared';
                        f.attributes.si = String(key);
                        node.children.push(f);
                    }
                } else node.children.push(f);
                now.cell = { formula: f, col };
            }
            node.children.push(element('x:v', undefined, value));
            nodes += 2;
            put(now.row, node);
        };
        const flag = (v: number, bit: number) => (v & bit ? '1' : undefined);
        const rich = (v: Values) => element('x:t', undefined, escaped((v.u8(), v.text())));
        const error = (v: Values) => ERRORS[v.u8()] ?? '#VALUE!';
        const yes = (v: Values) => (v.u8() ? '1' : '0');
        const number = (v: Values) => String(v.f64());
        const text = (v: Values) => escaped(v.text());

        for (const { type, at, end } of binaryRecords(data, (what) => this.problems.push(`${part} ${what}. Excel would call the file damaged; what comes before that is read here.`))) {
            if (full) {
                this.problems.push(`${part} has more than the ${MOST_NODES.toLocaleString('en-US')} parts the app reads from one file.`);
                break;
            }
            const v = new Values(data, at, end);
            switch (type) {
                // A sheet's rows and cells, the most of any workbook, first.
                case 0: {
                    endRow();
                    rowNumber = v.u32();
                    lastColumn = -1;
                    const height = v.skip(4).u16();
                    const flags = v.u8() | (v.u8() << 8);
                    if (rowNumber >= 1_048_576) break;
                    now.row = element('x:row', { r: String(rowNumber + 1), ht: flags & 0x2000 ? String(height / 20) : undefined, hidden: flag(flags, 0x1000) });
                    break;
                }
                // From 12 to 18, and 61, is a cell without its column: it's the next one. Microsoft's description leaves
                // them out; LibreOffice's reader has them.
                case 1:
                case 12:
                    lastColumn = type === 1 ? v.u32() : lastColumn + 1;
                    break;
                case 2:
                case 13:
                    addCell(v, undefined, (x) => String(rkNumber(x.u32())), false, type === 13);
                    break;
                case 3:
                case 14:
                    addCell(v, 'e', error, false, type === 14);
                    break;
                case 4:
                case 15:
                    addCell(v, 'b', yes, false, type === 15);
                    break;
                case 5:
                case 16:
                    addCell(v, undefined, number, false, type === 16);
                    break;
                case 6:
                case 17:
                    addCell(v, 'str', text, false, type === 17);
                    break;
                case 7:
                case 18:
                    addCell(v, 's', (x) => String(x.u32()), false, type === 18);
                    break;
                case 61:
                case 62:
                    addCell(v, 'str', (x) => text(x.skip(1)), false, type === 61);
                    break;
                case 8:
                    addCell(v, 'str', text, true);
                    break;
                case 9:
                    addCell(v, undefined, number, true);
                    break;
                case 10:
                    addCell(v, 'b', yes, true);
                    break;
                case 11:
                    addCell(v, 'e', error, true);
                    break;
                // What a cell's formula fills or shares, after the cell.
                case 426:
                case 427: {
                    const range = v.ref();
                    if (type === 426) v.skip(1);
                    const { cell } = now;
                    if (!cell) break;
                    const { text } = this.formula(part, v, cellName(rowNumber, cell.col), type === 427 ? rowNumber : 0, type === 427 ? cell.col : 0);
                    const f = cell.formula;
                    f.children = text ? [text] : [];
                    if (type === 426) {
                        arrays.add(rowNumber * 16_384 + cell.col);
                        delete f.attributes.si;
                        f.attributes.t = 'array';
                    }
                    f.attributes.ref = range;
                    break;
                }
                case 428: {
                    const range = v.ref();
                    const at1 = [v.u32(), v.u32()];
                    const at2 = [v.u32(), v.u32()];
                    const flags = v.u8();
                    // The table's values are plain cells: the first is the one it's written with.
                    const first = now.row?.children.at(-1) as Node | undefined;
                    if (!first) break;
                    const name = ([r, c]: number[]) => (r < 1_048_576 && c < 16_384 ? cellName(r, c) : '');
                    const f = element('x:f', {
                        t: 'dataTable',
                        ref: range,
                        dt2D: flag(flags, 2),
                        dtr: flag(flags, 1),
                        r1: flags & 4 ? '#REF!' : name(at1),
                        r2: flags & 2 ? (flags & 8 ? '#REF!' : name(at2)) : undefined,
                    });
                    first.children = [f, ...first.children.filter((c) => typeof c === 'string' || c.name !== 'x:f')];
                    break;
                }
                case 146:
                    endRow();
                    break;

                case 159:
                    start('x:sst');
                    break;
                case 19:
                    start('x:sst');
                    hand(element('x:si', undefined, rich(v)));
                    break;

                // A sheet's own.
                case 129:
                    start('x:worksheet');
                    break;
                case 485: {
                    const width = v.u32();
                    const digits = v.u16();
                    const height = v.u16();
                    const flags = v.u16();
                    put(
                        root,
                        element('x:sheetFormatPr', {
                            baseColWidth: String(digits),
                            defaultColWidth: width === 0xffffffff ? undefined : String(width / 256),
                            defaultRowHeight: flags & 1 ? String(height / 20) : undefined,
                        })
                    );
                    break;
                }
                case 60: {
                    const [min, max, width] = [v.u32(), v.u32(), v.u32()];
                    put(list('x:cols'), element('x:col', { min: String(min + 1), max: String(max + 1), width: String(width / 256), hidden: flag(v.skip(4).u16(), 1) }));
                    break;
                }
                // One with a password checked the newer way is followed by the older kind of record, which says the rest.
                case 535:
                    put(root, element('x:sheetProtection', { sheet: v.skip(2).u32() ? '1' : '0' }));
                    break;
                case 669:
                    put(root, element('x:sheetProtection', { sheet: v.skip(2).u32() ? '1' : '0' }));
                    break;
                case 494: {
                    const ref = v.ref();
                    const id = v.text();
                    const [location, tooltip] = [v.text(), v.text()];
                    put(list('x:hyperlinks'), element('x:hyperlink', { ref, 'r:id': id || undefined, location: location || undefined, tooltip: tooltip || undefined }));
                    break;
                }
                case 550:
                    put(root, element('x:drawing', { 'r:id': v.text() }));
                    break;
                case 639: {
                    const shape = v.skip(8).u32();
                    const flags = v.u16();
                    const program = v.text();
                    const link = flags & 1 ? this.formula(part, v, 'an embedded object').text || '(a link that can’t be read)' : undefined;
                    put(list('x:oleObjects'), element('x:oleObject', { progId: program, shapeId: String(shape), link, 'r:id': flags & 1 ? undefined : v.maybe() }));
                    break;
                }
                case 644: {
                    const shape = v.u32();
                    const id = v.maybe();
                    put(list('x:controls'), element('x:control', { shapeId: String(shape), 'r:id': id, name: v.text() }));
                    break;
                }

                // The workbook's.
                case 131:
                    start('x:workbook');
                    break;
                case 153:
                    put(root, element('x:workbookPr', { date1904: flag(v.u32(), 1) }));
                    break;
                case 534: {
                    const flags = v.skip(4).u16();
                    put(root, element('x:workbookProtection', { lockStructure: flag(flags, 1), lockWindows: flag(flags, 2) }));
                    break;
                }
                case 2071:
                    put(root, element('mc:AlternateContent', undefined, element('mc:Choice', undefined, element('x15ac:absPath', { url: v.text() }))));
                    break;
                case 156: {
                    const state = v.u32();
                    const number = v.u32();
                    const id = v.maybe();
                    put(list('x:sheets'), element('x:sheet', { name: v.text(), sheetId: String(number), state: state === 2 ? 'veryHidden' : state === 1 ? 'hidden' : undefined, 'r:id': id }));
                    break;
                }
                case 355:
                    put(list('x:externalReferences'), element('x:externalReference', { 'r:id': v.text() }));
                    break;
                case 39: {
                    const flags = v.u32();
                    const sheet = v.skip(1).u32();
                    const name = v.text();
                    // A name for a function newer than the format, which a workbook lists for each it uses.
                    if (flags & 0x20000) break;
                    // One a formula uses but nobody has defined: there's nothing it stands for.
                    if (v.room >= 4 && !new Values(data, v.at, end).u32()) break;
                    const { text } = this.formula(part, v, `the name ${name.slice(0, 100)}`);
                    put(list('x:definedNames'), element('x:definedName', { name, localSheetId: sheet === 0xffffffff ? undefined : String(sheet), hidden: flag(flags, 1), comment: v.maybe() }, text));
                    break;
                }

                // How cells look: only their number formats matter here.
                case 278:
                    start('x:styleSheet');
                    break;
                case 44:
                    put(list('x:numFmts'), element('x:numFmt', { numFmtId: String(v.u16()), formatCode: v.text() }));
                    break;
                case 617:
                    list('x:cellXfs');
                    break;
                case 618:
                    lists.delete('x:cellXfs');
                    break;
                case 47: {
                    const formats = lists.get('x:cellXfs');
                    if (formats) put(formats, element('x:xf', { numFmtId: String(v.skip(2).u16()) }));
                    break;
                }

                // Comments.
                case 628:
                    start('x:comments');
                    break;
                case 632:
                    put(list('x:authors'), element('x:author', undefined, v.text()));
                    break;
                case 635: {
                    const author = v.u32();
                    last = put(list('x:commentList'), element('x:comment', { ref: v.ref(), authorId: String(author) }));
                    break;
                }
                case 637:
                    last?.children.push(element('x:text', undefined, rich(v)));
                    last = null;
                    break;

                // Another workbook, and the values kept from it.
                case 360: {
                    const kind = v.u16();
                    const [one, two] = [v.text(), v.text()];
                    root = element('x:externalLink');
                    last = put(
                        root,
                        kind === 1
                            ? element('x:ddeLink', { ddeService: one, ddeTopic: two })
                            : kind === 2
                              ? element('x:oleLink', { 'r:id': one, progId: two })
                              : element('x:externalBook', { 'r:id': one })
                    );
                    lists.set('link', last);
                    break;
                }
                case 359: {
                    const names = put(lists.get('link') ?? null, element('x:sheetNames'));
                    for (let left = v.u32(); left > 0 && v.room && !full; left--) put(names, element('x:sheetName', { val: v.text() }));
                    break;
                }
                case 363:
                    last = put(list('x:sheetDataSet', lists.get('link')), element('x:sheetData', { sheetId: String(v.u32()) }));
                    break;
                case 366:
                    if (last) lists.set('kept', put(last, element('x:row', { r: String((rowNumber = v.u32()) + 1) })));
                    break;
                case 368:
                case 369:
                case 370:
                case 371: {
                    const col = v.u32();
                    const value = type === 368 ? String(v.f64()) : type === 369 ? (v.u8() ? 'TRUE' : 'FALSE') : type === 370 ? error(v) : escaped(v.text());
                    if (col < 16_384 && rowNumber < 1_048_576) put(lists.get('kept') ?? null, element('x:cell', { r: cellName(rowNumber, col) }, element('x:v', undefined, value)));
                    break;
                }

                // Where it gets data.
                case 429:
                    start('x:connections');
                    break;
                case 201: {
                    const minutes = v.skip(4).u16();
                    const flags = v.u16();
                    const has = v.u16();
                    const kind = v.u32();
                    v.skip(9);
                    const file = has & 1 ? v.text() : undefined;
                    if (has & 2) v.text();
                    if (has & 4) v.text();
                    last = put(
                        root,
                        element('x:connection', { name: v.text(), type: String(kind), sourceFile: file, interval: minutes ? String(minutes) : undefined, refreshOnLoad: flag(flags, 32) })
                    );
                    break;
                }
                case 203: {
                    const has = v.skip(4).u8();
                    const connection = v.text();
                    put(last, element('x:dbPr', { connection, command: has & 2 ? v.text() : undefined }));
                    break;
                }
                case 205: {
                    const has = v.skip(5).u8();
                    put(last, element('x:olapPr', { localConnection: has & 1 ? v.text() : undefined }));
                    break;
                }
                case 261: {
                    const has = v.skip(4).u8();
                    const url = has & 4 ? v.text() : undefined;
                    put(last, element('x:webPr', { url, post: has & 1 ? v.text() : undefined }));
                    break;
                }
                case 538:
                    put(last, element('x:textPr', { sourceFile: v.skip(12).text() }));
                    break;
            }
        }
        endRow();
        if (!root) this.problems.push(`${part} doesn’t start as one of a workbook’s parts does: nothing in it is read here.`);
        return root;
    }
}
