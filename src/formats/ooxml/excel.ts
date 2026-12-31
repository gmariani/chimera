import { glimpse, n, plural } from '../../core/field-reader';
import type { DocumentBlock, DocumentParagraph, DocumentPicture, DocumentRun, DocumentStyle, Preview, TableRow } from '../../core/types';
import { child, descendants, elements, textIn, type XmlNode } from '../../core/xml';
import { macroSheets, MOST_SHEETS, sheetList, SheetTable } from '../cfb/excel';
import { BUILT_IN_FORMATS, cellName, formatNumber } from '../cfb/excel-book';
import { MetafileDrawer } from '../metafile/inside';
import { type DrawnPicture, drawPicture } from '../pictures';
import { Charts } from './charts';
import type { Cells } from './chart-data';
import { chartIn } from './newer-chart';
import { embedded, type EmbeddedObject } from './embedded';
import { calls, cellAt, columnNumber, LONGEST, shown } from './formulas';
import { dateText, type Package, type PackageFile } from './package';

/**
 * Excel's workbooks since 2007 (.xlsx, .xlsm and their templates): SpreadsheetML. The workbook's own part lists the
 * sheets, the names formulas can use and the other workbooks they get values from; each sheet is a part, with its rows
 * of cells. A cell has its value, as last worked out, and its formula when it has one; text is kept once for all the
 * sheets, in a part of its own, and a cell has its number there. Dates are numbers too: only the cell's number format
 * says so.
 *
 * What's shown is what the file says: nothing is worked out again.
 *
 * ECMA-376, "Office Open XML File Formats", part 1, 18, "SpreadsheetML Reference Material"
 * (https://ecma-international.org/publications-and-standards/standards/ecma-376/); threaded comments, macro sheets and
 * where a workbook was saved are Microsoft's additions, [MS-XLSX]
 * (https://learn.microsoft.com/openspecs/office_standards/ms-xlsx). Values and formulas were compared with what
 * LibreOffice reads.
 */

export interface ExcelView {
    summary: [string, string][];
    items: { title: string; preview: Preview }[];
    warnings: string[];
    alerts: string[];
}

/** Rows of each list: formulas, names, comments, links. */
const MOST_ROWS = 5_000;
/** Cells kept to show, over all the sheets. */
const MOST_CELLS = 200_000;
const MOST_PICTURES = 1_000;
/** Characters of one item in a list; the rest is in the part itself. */
const MOST_TEXT = 1_000;
/** Other workbooks: Excel numbers them, and few have more than some dozens. */
const MOST_BOOKS = 10_000;
/** Cells kept for charts that have only their addresses. */
const MOST_CHARTED = 300_000;
/** Shapes and pictures in groups in groups. */
const MOST_NESTED = 50;

type Format = string;

/** Characters XML can't have, written as _x0007_; and an underscore that would look like the start of one. */
const plainText = (s: string) => (s.includes('_x') ? s.replace(/_x([\da-fA-F]{4})_/g, (_, code: string) => String.fromCharCode(parseInt(code, 16))) : s);

/** A string's text: whole, or in runs that each have a look; without how to say it aloud, which Japanese text can have beside it. */
function richText(node: XmlNode | undefined): string {
    let out = '';
    for (const e of elements(node)) {
        if (e.name === 'x:t') out += textIn(e);
        else if (e.name === 'x:r') out += textIn(child(e, 'x:t'));
    }
    return plainText(out);
}

const yes = (s: string | undefined) => /^(1|true|on)$/.test(s ?? '');
const fileName = (target: string) => {
    let name = target.slice(Math.max(target.lastIndexOf('/'), target.lastIndexOf('\\')) + 1);
    try {
        name = decodeURIComponent(name);
    } catch {
        // As it is.
    }
    // One in Excel's start folder has a control character for the folder.
    return Array.from(name || target, (c) => (c < ' ' ? '' : c)).join('');
};

interface Sheet {
    name: string;
    kind: number;
    hidden: number;
    part?: PackageFile;
    table: SheetTable;
    hiddenRows: number;
    hiddenColumns: number;
}

interface Book {
    /** What formulas show for it: a file's name, or "service|topic" for another program's data. */
    label: string;
    /** Where it is, as the file says. */
    target: string;
    dde: boolean;
}

/** How wide a sheet's columns are and how high its rows, in pixels, where they aren't the usual. */
class Sizes {
    width = 64;
    height = 20;
    readonly columns: { from: number; to: number; width: number }[] = [];
    readonly rows = new Map<number, number>();

    /** From one cell's corner, and as far into it, to another's. */
    span(from: XmlNode | undefined, to: XmlNode | undefined): [number, number] {
        const at = (e: XmlNode | undefined, k: string) => Math.max(0, Number(textIn(child(e, `xdr:${k}`))) || 0);
        const across = (e: XmlNode | undefined) => {
            const col = Math.min(16_384, at(e, 'col'));
            let x = col * this.width;
            for (const c of this.columns) x += Math.max(0, Math.min(col, c.to + 1) - c.from) * (c.width - this.width);
            return x + at(e, 'colOff') / 9_525;
        };
        const [first, last] = [at(from, 'row'), at(to, 'row')];
        let y = (last - first) * this.height + (at(to, 'rowOff') - at(from, 'rowOff')) / 9_525;
        // Past some hundreds of rows, it's no chart's height.
        for (let row = first; row < Math.min(last, first + 5_000); row++) y += (this.rows.get(row) ?? this.height) - this.height;
        return [across(to) - across(from), y];
    }
}

/** One list shown as a table: its rows up to what's worth showing, and how many there are. */
class List {
    readonly rows: TableRow[] = [];
    count = 0;
    constructor(
        readonly title: string,
        readonly columns: [key: string, label: string][]
    ) {}
    get full(): boolean {
        return this.rows.length >= MOST_ROWS;
    }
    add(group: string, cells: Record<string, string>): void {
        this.count++;
        if (this.full) return;
        for (const key in cells) if (cells[key].length > MOST_TEXT) cells[key] = `${cells[key].slice(0, MOST_TEXT)}…`;
        this.rows.push({ group, cells });
    }
    item(): ExcelView['items'] {
        if (!this.rows.length) return [];
        // A column nothing has isn't shown; groups past a few would be more buttons than rows.
        const columns = this.columns.filter(([key]) => this.rows.some((r) => r.cells[key])).map(([key, label]) => ({ key, label }));
        const groups = [...new Set(this.rows.map((r) => r.group))];
        return [
            {
                title: `${this.title}${this.count > this.rows.length ? ` (the first ${n(this.rows.length)} of ${n(this.count)})` : ''}`,
                preview: { kind: 'table', columns, groups: groups.length > 30 ? [] : groups, rows: this.rows },
            },
        ];
    }
}

class ExcelReader {
    readonly sheets: Sheet[] = [];
    readonly books: Book[] = [];
    readonly warnings: string[] = [];
    readonly alerts: string[] = [];
    readonly objects: EmbeddedObject[] = [];
    readonly controls: string[] = [];
    readonly names = new List('Names', [
        ['name', 'Name'],
        ['is', 'Stands for'],
        ['where', 'Where it can be used'],
        ['about', 'About it'],
    ]);
    readonly formulas = new List('Formulas', [
        ['sheet', 'Sheet'],
        ['cell', 'Cell'],
        ['formula', 'Formula'],
        ['result', 'Result, as saved'],
        ['fills', 'Fills'],
    ]);
    readonly comments = new List('Comments', [
        ['sheet', 'Sheet'],
        ['cell', 'Cell'],
        ['who', 'Who'],
        ['when', 'When'],
        ['text', 'Text'],
    ]);
    readonly links = new List('Links', [
        ['sheet', 'Sheet'],
        ['cell', 'Cell'],
        ['to', 'Leads to'],
        ['text', 'Text shown when pointed at'],
    ]);
    readonly connections = new List('Where it gets data', [
        ['name', 'Name'],
        ['kind', 'Kind'],
        ['from', 'From'],
        ['asks', 'Asks for'],
        ['when', 'When'],
    ]);
    readonly kept = new List('Kept from other workbooks', [
        ['book', 'Workbook'],
        ['sheet', 'Sheet'],
        ['cell', 'Cell'],
        ['value', 'Value'],
    ]);
    readonly drawn: { styles: DocumentStyle[]; pictures: DocumentPicture[]; blocks: DocumentBlock[] } = {
        styles: [
            { family: 'sans-serif', size: 10 },
            { family: 'sans-serif', size: 9, bold: true, color: '#666666' },
        ],
        pictures: [],
        blocks: [],
    };
    pictures = 0;
    undrawn = 0;
    cells = 0;
    protectedSheets: string[] = [];
    readonly autoNames: { name: string }[] = [];
    /** Functions that reach outside the workbook, with the first cell each is in. */
    readonly reaching = new Map<string, { cell: string; formula: string }>();
    /** Formulas that name a program to start: “cmd|'/c …'!A0”. */
    readonly dde = new Set<string>();
    private readonly strings: string[] = [];
    private readonly formats: Format[] = [];
    private readonly drawer = new MetafileDrawer();
    private readonly decoded = new Map<string, DrawnPicture | null>();
    /** Charts, drawn once the cells they can be of are read. */
    private readonly waiting: { file: PackageFile; at: number; size: [number, number] }[] = [];
    readonly charts: Charts;
    private kinds = 0;
    private missing = 0;
    private from1904 = false;
    private readonly root: XmlNode | null;

    constructor(
        private readonly pkg: Package,
        private readonly main: string
    ) {
        this.root = pkg.xml(main);
        this.from1904 = yes(child(this.root, 'x:workbookPr')?.attributes.date1904);
        this.charts = new Charts(pkg, main, { cells: (formula) => this.range(formula), ground: true });
        this.otherBooks();
        this.styles();
        const strings = pkg.related1(main, 'sharedStrings');
        if (strings) pkg.each(strings, 'x:si', (e) => this.strings.push(richText(e)));
        this.listSheets();
        this.listNames();
        this.listConnections();
        for (const sheet of this.sheets) {
            if (!sheet.part) continue;
            if (!this.first(sheet.part)) {
                this.warnings.push(`Its sheet “${sheet.name}” is the same part as another (${sheet.part.name}), which Excel never writes: it’s read once here.`);
                if (this.warnings.length > 20) break;
                continue;
            }
            this.sheet(sheet, sheet.part);
        }
        const missing = this.missing;
        for (const { file, at, size } of this.waiting) this.drawn.pictures[at] = this.charts.picture(file, ...size);
        this.missing = missing;
        if (this.missing)
            this.warnings.push(`${plural(this.missing, 'cell')} ${this.missing === 1 ? 'names' : 'name'} text that isn’t in the workbook’s list of it: Excel would call the file damaged.`);
    }

    private styles() {
        const root = this.pkg.xml(this.pkg.related1(this.main, 'styles')?.name ?? '');
        const codes = new Map<string, string>();
        for (const e of elements(child(root, 'x:numFmts'))) codes.set(e.attributes.numFmtId ?? '', e.attributes.formatCode ?? '');
        for (const e of elements(child(root, 'x:cellXfs'))) {
            const id = e.attributes.numFmtId ?? '0';
            this.formats.push((codes.get(id) ?? BUILT_IN_FORMATS[Number(id)] ?? 'General').slice(0, 500));
        }
    }

    private listSheets() {
        for (const e of elements(child(this.root, 'x:sheets'))) {
            if (e.name !== 'x:sheet') continue;
            const r = this.pkg.relationship(this.main, e.attributes['r:id']);
            const state = e.attributes.state;
            this.sheets.push({
                name: (e.attributes.name ?? '').slice(0, 200),
                kind: /^xl(Intl)?Macrosheet$/i.test(r?.type ?? '') ? 1 : r?.type === 'chartsheet' ? 2 : 0,
                hidden: state === 'veryHidden' ? 2 : state === 'hidden' ? 1 : 0,
                part: r?.part,
                table: new SheetTable(),
                hiddenRows: 0,
                hiddenColumns: 0,
            });
        }
    }

    private listNames() {
        for (const e of elements(child(this.root, 'x:definedNames'))) {
            const name = (e.attributes.name ?? '').replace(/^_xlnm\./i, '').slice(0, 300);
            const sheet = e.attributes.localSheetId;
            if (/^auto_/i.test(name) && this.autoNames.length < 20) this.autoNames.push({ name });
            this.check(textIn(e), `the name ${name}`);
            if (this.names.full) {
                this.names.count++;
                continue;
            }
            this.names.add('Names', {
                name,
                is: `=${this.shown(textIn(e))}`,
                where: sheet === undefined ? 'Every sheet' : (this.sheets[Number(sheet)]?.name ?? `Sheet ${sheet}`),
                about: [yes(e.attributes.hidden) ? 'Hidden: Excel doesn’t list it.' : '', e.attributes.comment ?? ''].filter(Boolean).join(' '),
            });
        }
    }

    /** A formula as Excel shows it, as much of it as a list shows. */
    private shown(formula: string, rows = 0, cols = 0, most = MOST_TEXT): string {
        this.labels ??= this.books.map((b) => b.label.slice(0, 200));
        // Cut a little further on, so that what's cut in two is never seen.
        return shown(formula.length > most + 100 ? formula.slice(0, most + 100) : formula, this.labels, rows, cols);
    }
    private labels?: string[];
    /** Parts read once, however many times they're named. */
    private readonly done = new Set<string>();
    private first(part: PackageFile): boolean {
        if (this.done.has(part.name)) return false;
        this.done.add(part.name);
        return true;
    }

    /** The workbooks and programs its formulas get values from, with the values it keeps of theirs. */
    private otherBooks() {
        for (const e of elements(child(this.root, 'x:externalReferences'))) {
            if (this.books.length >= MOST_BOOKS) break;
            const part = this.pkg.relationship(this.main, e.attributes['r:id'])?.part;
            const inside = elements(part && this.pkg.xml(part.name))[0] as XmlNode | undefined;
            const a = inside?.attributes ?? {};
            if (inside?.name === 'x:ddeLink') {
                const label = `${a.ddeService ?? ''}|${a.ddeTopic ?? ''}`;
                this.books.push({ label, target: label, dde: true });
                continue;
            }
            const target = (part && this.pkg.relationship(part.name, a['r:id'])?.target) ?? '';
            this.books.push({ label: inside?.name === 'x:oleLink' ? `${a.progId ?? ''}|${fileName(target)}` : fileName(target) || 'a workbook it doesn’t name', target, dde: false });
            if (inside?.name !== 'x:externalBook' || !part || !this.first(part)) continue;
            const names = elements(child(inside, 'x:sheetNames')).map((x) => x.attributes.val ?? '');
            for (const data of elements(child(inside, 'x:sheetDataSet')))
                for (const row of elements(data))
                    for (const c of elements(row)) {
                        const value = textIn(child(c, 'x:v'));
                        if (value)
                            this.kept.add(fileName(target), { book: fileName(target), sheet: names[Number(data.attributes.sheetId)] ?? '', cell: c.attributes.r ?? '', value: plainText(value) });
                    }
        }
    }

    private listConnections() {
        const passwords: string[] = [];
        const opening: string[] = [];
        for (const e of elements(this.pkg.xml(this.pkg.related1(this.main, 'connections')?.name ?? ''))) {
            const [db, web, text, olap] = ['dbPr', 'webPr', 'textPr', 'olapPr'].map((k) => child(e, `x:${k}`)?.attributes);
            const from = db?.connection ?? web?.url ?? text?.sourceFile ?? olap?.localConnection ?? e.attributes.sourceFile ?? '';
            const name = e.attributes.name ?? '';
            if (/\b(password|pwd)\s*=\s*[^;\s]/i.test(from)) passwords.push(name);
            if (yes(e.attributes.refreshOnLoad)) opening.push(`${name}: ${glimpse(from, 200)}`);
            this.connections.add('Connections', {
                name,
                kind: /Microsoft\.Mashup/i.test(from)
                    ? 'A Power Query'
                    : web
                      ? 'A web page or file'
                      : text
                        ? 'A text file'
                        : db
                          ? 'A database'
                          : olap
                            ? 'A data cube'
                            : `Type ${e.attributes.type ?? 'not said'}`,
                from,
                asks: plainText(db?.command ?? web?.post ?? ''),
                when: yes(e.attributes.refreshOnLoad) ? 'Each time it’s opened' : Number(e.attributes.interval) > 0 ? `Every ${n(Number(e.attributes.interval))} minutes` : 'When asked to',
            });
        }
        if (opening.length)
            this.warnings.push(
                `It gets data from outside each time it’s opened, once Excel is allowed to (${opening.slice(0, 3).join('; ')}${opening.length > 3 ? '…' : ''}). Workbooks have been used this way to bring in commands from a web server.`
            );
        if (passwords.length) this.warnings.push(`A password is written out, for anyone to read, in how it connects to its data (${passwords.slice(0, 3).join(', ')}): see “Where it gets data”.`);
    }

    /** Notes a formula that reaches outside the workbook. */
    private check(formula: string, cell: string) {
        // Most have none of this.
        if (/WEBSERVICE|IMAGE|RTD/i.test(formula))
            for (const f of calls(formula)) if (/^(WEBSERVICE|IMAGE|RTD)$/.test(f) && !this.reaching.has(f)) this.reaching.set(f, { cell, formula: `=${glimpse(this.shown(formula), 200)}` });
        if (!formula.includes('|') || this.dde.size >= 20) return;
        // “program|topic!item”: only a formula with that in it has a “|” outside its text.
        const bare = formula.slice(0, LONGEST).replace(/"(?:[^"]|"")*"/g, '""');
        for (let at = bare.indexOf('|'), tries = 0; at >= 0 && tries < 20; at = bare.indexOf('|', at + 1), tries++) {
            const program = /[\w.]+$/.exec(bare.slice(Math.max(0, at - 100), at))?.[0];
            const topic = /^\|(?:'(?:[^']|''){0,500}'|[^\s!'"|]{1,500})![^\s,)]{0,100}/.exec(bare.slice(at, at + 700))?.[0];
            if (program && topic) this.dde.add(program + topic);
        }
    }

    private value(c: XmlNode): { text: string; found: boolean } {
        const type = c.attributes.t ?? 'n';
        if (type === 'inlineStr') return { text: richText(child(c, 'x:is')), found: true };
        const v = child(c, 'x:v');
        if (!v) return { text: '', found: false };
        const raw = textIn(v);
        const found = true;
        if (type === 's') {
            const text = /^\s*\d+\s*$/.test(raw) ? this.strings[Number(raw)] : undefined;
            if (text === undefined) this.missing++;
            return { text: text ?? '(text that isn’t in the file)', found };
        }
        if (type === 'b') return { text: /^\s*(1|true)\s*$/.test(raw) ? 'TRUE' : 'FALSE', found };
        if (type === 'str' || type === 'e') return { text: plainText(raw), found };
        if (type === 'd') return { text: dateText(raw.trim().replace(/T00:00(:00(\.0+)?)?Z?$/, '')), found };
        const number = raw.trim() ? Number(raw) : NaN;
        return { text: Number.isNaN(number) ? raw : formatNumber(number, this.formats[Number(c.attributes.s ?? 0)] ?? 'General', this.from1904), found };
    }

    private sheet(sheet: Sheet, part: PackageFile) {
        const shared = new Map<string, { formula: string; row: number; col: number }>();
        const macros = sheet.kind === 1;
        let last = -1;
        const sizes = new Sizes();
        const root = this.pkg.each(part, 'x:row', (tr) => {
            const said = Number(tr.attributes.r) - 1;
            const row = said >= 0 && said < 1_048_576 ? said : last + 1;
            last = row;
            if (tr.attributes.ht || yes(tr.attributes.hidden)) sizes.rows.set(row, yes(tr.attributes.hidden) ? 0 : Math.max(0, Math.min(546, (Number(tr.attributes.ht) * 4) / 3 || 0)));
            let before = -1;
            let any = false;
            for (const c of elements(tr)) {
                if (c.name !== 'x:c') continue;
                const place = cellAt(c.attributes.r);
                const col = place?.col ?? before + 1;
                before = col;
                const f = child(c, 'x:f');
                const { text, found } = this.value(c);
                if (!f && !text) continue;
                any = true;
                this.cells++;
                let formula = '';
                if (f) {
                    const a = f.attributes;
                    const own = textIn(f);
                    // With another number format for text, or none, a formula can be there without a word of it.
                    const from = a.t === 'shared' ? (own ? { formula: own, row, col } : shared.get(a.si ?? '')) : { formula: own, row, col };
                    if (a.t === 'shared' && own) shared.set(a.si ?? '', { formula: own, row, col });
                    if (own) this.check(own, `${sheet.name}, ${cellName(row, col)}`);
                    if (a.t === 'dataTable') formula = `=TABLE(${yes(a.dt2D) ? `${a.r1 ?? ''},${a.r2 ?? ''}` : yes(a.dtr) ? `${a.r1 ?? ''},` : `,${a.r1 ?? ''}`})`;
                    else if (from?.formula && (!this.formulas.full || (!found && sheet.table.fits(row, col))))
                        formula = `=${this.shown(from.formula, row - from.row, col - from.col, this.formulas.full ? 200 : MOST_TEXT)}`;
                    if (formula || own || a.t === 'shared')
                        this.formulas.add(sheet.name, {
                            sheet: sheet.name,
                            cell: cellName(row, col),
                            formula: formula || '(shared with a cell that doesn’t have it)',
                            result: found ? text : 'None saved',
                            fills: (a.t === 'array' || a.t === 'dataTable') && a.ref !== cellName(row, col) ? (a.ref ?? '') : '',
                        });
                }
                // A macro sheet is read for its formulas: that's what it shows in Excel too.
                if (this.cells <= MOST_CELLS) sheet.table.add(row, col, (macros && formula) || (found ? text : formula));
            }
            if (any && yes(tr.attributes.hidden)) sheet.hiddenRows++;
        });
        // A width is in digits of the usual font, seven pixels each.
        const pixels = (s: string | undefined) => Math.max(0, Math.min(2_000, Math.trunc(Number(s) * 7 + 0.5) || 0));
        for (const e of elements(root)) {
            const a = e.attributes;
            switch (e.name) {
                case 'x:sheetFormatPr':
                    if (Number(a.defaultColWidth) > 0) sizes.width = pixels(a.defaultColWidth);
                    if (Number(a.defaultRowHeight) > 0) sizes.height = Math.min(546, (Number(a.defaultRowHeight) * 4) / 3);
                    break;
                case 'x:cols':
                    for (const c of elements(e).slice(0, 16_384))
                        if (c.attributes.width || yes(c.attributes.hidden))
                            sizes.columns.push({ from: Number(c.attributes.min) - 1 || 0, to: Number(c.attributes.max) - 1 || 0, width: yes(c.attributes.hidden) ? 0 : pixels(c.attributes.width) });
                    for (const c of elements(e))
                        // To the last column there is, it's the empty rest of the sheet that's hidden.
                        if (yes(c.attributes.hidden) && Number(c.attributes.max) < 16_384) sheet.hiddenColumns += Math.max(0, Number(c.attributes.max) - Number(c.attributes.min) + 1) || 0;
                    break;
                case 'x:sheetProtection':
                    if (yes(a.sheet)) this.protectedSheets.push(sheet.name);
                    break;
                case 'x:hyperlinks':
                    for (const x of elements(e)) {
                        const r = this.pkg.relationship(part.name, x.attributes['r:id']);
                        const inside = x.attributes.location;
                        this.links.add(sheet.name, {
                            sheet: sheet.name,
                            cell: x.attributes.ref ?? '',
                            to: r ? `${r.target}${inside ? `#${inside}` : ''}` : (inside ?? 'It doesn’t say'),
                            text: x.attributes.tooltip ?? '',
                        });
                    }
                    break;
                case 'x:drawing': {
                    const file = this.pkg.relationship(part.name, a['r:id'])?.part;
                    if (file && this.first(file)) this.drawing(sheet.name, file, sizes);
                    break;
                }
            }
        }
        this.held(root, part);
        this.commentsOf(sheet.name, part);
    }

    /** Embedded objects and controls: each can be there twice, for Excel 2010 and for those before it. */
    private held(root: XmlNode | null, part: PackageFile) {
        const seen = new Set<string>();
        for (const kind of ['x:oleObjects', 'x:controls', 'mc:AlternateContent'])
            for (const outer of elements(root).filter((e) => e.name === kind))
                for (const e of descendants(outer)) {
                    if (e.name !== 'x:oleObject' && e.name !== 'x:control') continue;
                    const id = e.attributes['r:id'] ?? `${e.name}${e.attributes.shapeId ?? ''}`;
                    if (seen.has(id)) continue;
                    seen.add(id);
                    const target = this.pkg.relationship(part.name, e.attributes['r:id']);
                    if (e.name === 'x:oleObject') {
                        if (this.objects.length < MOST_ROWS) this.objects.push({ program: (e.attributes.progId ?? '').slice(0, 100), linked: !!e.attributes.link, target });
                        // The buttons and lists Excel has of its own are here too, and are no danger.
                    } else if (target?.type === 'control' && this.controls.length < MOST_ROWS) this.controls.push((e.attributes.name ?? '').slice(0, 100));
                }
    }

    private commentsOf(sheet: string, part: PackageFile) {
        for (const r of this.pkg.relationships(part.name)) {
            if (!r.part || !/^(comments|threadedComment)$/.test(r.type) || !this.first(r.part)) continue;
            if (r.type === 'comments') {
                const root = this.pkg.xml(r.part.name);
                const authors = elements(child(root, 'x:authors')).map(textIn);
                for (const e of elements(child(root, 'x:commentList'))) {
                    const who = authors[Number(e.attributes.authorId)] ?? '';
                    // A copy of a threaded comment, for versions of Excel that don't have them.
                    if (who.startsWith('tc=')) continue;
                    this.comments.add(sheet, { sheet, cell: e.attributes.ref ?? '', who, when: '', text: richText(child(e, 'x:text')) });
                }
            } else {
                for (const e of elements(this.pkg.xml(r.part.name)))
                    this.comments.add(sheet, {
                        sheet,
                        cell: e.attributes.ref ?? '',
                        who: this.people.get(e.attributes.personId ?? '') ?? '',
                        when: (e.attributes.dT ?? '').replace('T', ' ').replace(/\.\d+$/, ''),
                        text: `${e.attributes.parentId ? '(answer) ' : ''}${plainText(textIn(child(e, 'tc:text')))}`,
                    });
            }
        }
    }
    private get people(): Map<string, string> {
        return (this.persons ??= new Map(
            this.pkg
                .relationships(this.main)
                .filter((r) => r.type === 'person' && r.part)
                .flatMap((r) => elements(this.pkg.xml(r.part!.name)))
                .map((e) => [e.attributes.id ?? '', e.attributes.displayName ?? ''])
        ));
    }
    private persons?: Map<string, string>;

    /** What lies over a sheet's cells: pictures, charts, and shapes with text, in the order the file has them. */
    private drawing(sheet: string, part: PackageFile, sizes: Sizes) {
        let size: [number, number] = [0, 0];
        const inside = (e: XmlNode, runs: DocumentRun[], depth: number) => {
            for (const c of elements(e)) {
                if (this.kinds > MOST_PICTURES) return;
                const about = elements(c).find((x) => x.name.startsWith('xdr:nv'));
                const own = child(about, 'xdr:cNvPr')?.attributes ?? {};
                const click = child(about, 'xdr:cNvPr', 'a:hlinkClick')?.attributes['r:id'];
                const link = click === undefined ? undefined : this.pkg.relationship(part.name, click)?.target;
                const before = runs.length;
                if (c.name === 'xdr:pic') {
                    const blip = child(c, 'xdr:blipFill', 'a:blip')?.attributes ?? {};
                    this.picture(part, blip['r:embed'] || blip['r:link'], own.descr, runs);
                } else if (c.name === 'xdr:graphicFrame') {
                    const chart = chartIn(c);
                    const file = chart && this.pkg.relationship(part.name, chart.attributes['r:id'])?.part;
                    if (file) {
                        const at = this.drawn.pictures.push({ width: 120, height: 40, about: 'A chart', hotspots: [] }) - 1;
                        const ext = depth ? child(c, 'xdr:xfrm', 'a:ext')?.attributes : undefined;
                        this.waiting.push({ file, at, size: Number(ext?.cx) > 0 ? [Number(ext?.cx) / 9_525, Number(ext?.cy) / 9_525] : size });
                        runs.push({ kind: 'picture', picture: at, place: 'inline' });
                    } else runs.push({ kind: 'object', text: chart ? '[A chart that isn’t in the file]' : `[A chart or diagram${own.name ? ` (${own.name.slice(0, 200)})` : ''}]` });
                } else if (c.name === 'xdr:sp') {
                    const text = this.words(child(c, 'xdr:txBody'));
                    if (text) runs.push({ kind: 'text', text: text.slice(0, 5_000), style: 0 });
                } else if (c.name === 'xdr:grpSp' && depth < MOST_NESTED) inside(c, runs, depth + 1);
                else if (c.name === 'mc:AlternateContent') {
                    const chosen = child(c, 'mc:Choice') ?? child(c, 'mc:Fallback');
                    if (chosen && depth < MOST_NESTED) inside(chosen, runs, depth + 1);
                }
                if (runs.length === before && !c.attributes.macro && !link) continue;
                this.kinds++;
                if (c.attributes.macro) runs.push({ kind: 'object', text: ` [Runs the macro ${c.attributes.macro.replace(/^\[0\]!/, '').slice(0, 200)} when it’s clicked]` });
                if (link) runs.push({ kind: 'object', text: ` [Leads to ${link.slice(0, 500)} when it’s clicked]` });
                if (yes(own.hidden)) runs.push({ kind: 'object', text: ' [Hidden]' });
            }
        };
        for (const anchor of elements(this.pkg.xml(part.name))) {
            const runs: DocumentRun[] = [];
            const from = child(anchor, 'xdr:from');
            const [to, ext] = [child(anchor, 'xdr:to'), child(anchor, 'xdr:ext')?.attributes];
            size = to ? sizes.span(from, to) : [Number(ext?.cx) / 9_525, Number(ext?.cy) / 9_525];
            inside(anchor, runs, 0);
            if (!runs.length) continue;
            const [col, row] = ['col', 'row'].map((k) => Number(textIn(child(from, `xdr:${k}`))) || 0);
            const heading: DocumentParagraph = {
                kind: 'paragraph',
                runs: [{ kind: 'text', text: `${sheet}${from && row >= 0 && col >= 0 && col < 16_384 ? `, at ${cellName(row, col)}` : ''}`, style: 1 }],
                spaceBefore: 12,
                spaceAfter: 4,
            };
            this.drawn.blocks.push(heading, { kind: 'paragraph', runs });
        }
    }

    /** A shape's or a title's text, its paragraphs on one line. */
    private words(node: XmlNode | undefined): string {
        const out: string[] = [];
        for (const e of descendants(node)) {
            if (e.name === 'a:p' && out.length) out.push(' ');
            else if (e.name === 'a:t') out.push(textIn(e));
        }
        return out.join('').trim();
    }

    private picture(part: PackageFile, id: string | undefined, says: string | undefined, runs: DocumentRun[]) {
        const r = this.pkg.relationship(part.name, id);
        if (!r) return;
        if (!r.part) {
            runs.push({ kind: 'object', text: r.external ? `[A picture kept elsewhere: ${r.target.slice(0, 300)}]` : '[A picture that isn’t in the file]' });
            return;
        }
        this.pictures++;
        let drawn = this.decoded.get(r.part.name);
        if (drawn === undefined) this.decoded.set(r.part.name, (drawn = drawPicture(r.part.data, this.drawer)));
        if (!drawn) this.undrawn++;
        const about = `${fileName(r.part.name)}${says ? `: ${says.slice(0, 500)}` : ''}`;
        this.drawn.pictures.push({ ...(drawn ?? { width: 120, height: 40 }), about, hotspots: [] });
        runs.push({ kind: 'picture', picture: this.drawn.pictures.length - 1, place: 'inline' });
    }

    /** What's in the cells a chart is of: “Sheet1!$B$2:$B$9”, or several such, or a name for one. */
    private range(formula: string, depth = 0): ReturnType<Cells> {
        let columns = 1;
        const values: (number | string | null)[] = [];
        const formats: (string | undefined)[] = [];
        for (const [area] of formula
            .slice(0, LONGEST)
            .replace(/^\(|\)$/g, '')
            .matchAll(/(?:'(?:[^']|'')*'|[^,'])+/g)) {
            const m = /^(?:'((?:[^']|'')+)'|([^!']+))!\$?([A-Z]{1,3})\$?(\d{1,7})(?::\$?([A-Z]{1,3})\$?(\d{1,7}))?$/i.exec(area.trim());
            if (!m) {
                const name = area.trim().replace(/^.*!/, '').toLowerCase();
                const own = depth ? undefined : elements(child(this.root, 'x:definedNames')).find((e) => (e.attributes.name ?? '').toLowerCase() === name);
                const found = own ? this.range(textIn(own), depth + 1) : null;
                if (!found) return null;
                for (const v of found.values) values.push(v);
                for (const f of found.formats) formats.push(f);
                columns = found.columns ?? 1;
                continue;
            }
            const name = (m[1]?.replace(/''/g, "'") ?? m[2]).toLowerCase();
            const sheet = this.sheets.find((s) => s.name.toLowerCase() === name);
            if (!sheet?.part) return null;
            const cells = this.cellsOf(sheet.part);
            const [c1, r1] = [columnNumber(m[3]), Number(m[4]) - 1];
            const [c2, r2] = m[5] ? [columnNumber(m[5]), Number(m[6]) - 1] : [c1, r1];
            columns = c2 - c1 + 1;
            // However many charts there are, and whole columns in each.
            this.ranged += (r2 - r1 + 1) * (c2 - c1 + 1);
            if (this.ranged > MOST_CHARTED * 10) return null;
            for (let row = r1; row <= r2 && values.length < MOST_CHARTED; row++)
                for (let col = c1; col <= c2 && values.length < MOST_CHARTED; col++) {
                    const cell = cells.get(row * 16_384 + col);
                    values.push(cell?.value ?? null);
                    formats.push(cell?.format);
                }
        }
        return { values, formats, columns };
    }
    /** One sheet's cells, read again for the charts that need them. */
    private cellsOf(part: PackageFile) {
        const kept = this.charted.get(part.name);
        if (kept) return kept;
        const cells = new Map<number, { value: number | string; format?: string }>();
        this.charted.set(part.name, cells);
        this.pkg.each(part, 'x:row', (tr) => {
            for (const c of elements(tr)) {
                const at = this.chartedCells < MOST_CHARTED ? cellAt(c.attributes.r) : null;
                if (!at) continue;
                const raw = textIn(child(c, 'x:v')).trim();
                const isNumber = (c.attributes.t ?? 'n') === 'n';
                const value = isNumber ? (raw ? Number(raw) : NaN) : this.value(c).text;
                if (value === '' || Number.isNaN(value)) continue;
                this.chartedCells++;
                cells.set(at.row * 16_384 + at.col, { value, ...(isNumber ? { format: this.formats[Number(c.attributes.s ?? 0)] } : {}) });
            }
        });
        return cells;
    }
    private readonly charted = new Map<string, Map<number, { value: number | string; format?: string }>>();
    private chartedCells = 0;
    private ranged = 0;

    /** The folder it was last saved in, which newer versions of Excel write down. */
    get savedIn(): string {
        for (const e of elements(this.root))
            if (e.name === 'mc:AlternateContent') {
                const url = child(e, 'mc:Choice', 'x15ac:absPath')?.attributes.url;
                if (url) return url.slice(0, 500);
            }
        return '';
    }
    get structureProtected(): boolean {
        const a = child(this.root, 'x:workbookProtection')?.attributes;
        return yes(a?.lockStructure) || yes(a?.lockWindows);
    }
}

export function readExcel(pkg: Package, main: string): ExcelView {
    const r = new ExcelReader(pkg, main);
    const { warnings, alerts } = r;
    const summary: [string, string][] = [];
    if (r.sheets.length) summary.push(['Sheets', sheetList(r.sheets)]);
    else warnings.push(`${main} lists no sheets: Excel wouldn’t open it.`);
    summary.push([
        'Cells',
        `${n(r.cells)} with something in ${r.cells === 1 ? 'it' : 'them'}${r.formulas.count ? `, ${plural(r.formulas.count, 'formula')}` : ''}${r.cells > MOST_CELLS ? `; the first ${n(MOST_CELLS)} are shown` : ''}`,
    ]);
    if (r.names.count) summary.push(['Names', n(r.names.count)]);
    if (r.pictures) summary.push(['Pictures', n(r.pictures)]);
    summary.push(...r.charts.summary);
    if (r.links.count) summary.push(['Links', n(r.links.count)]);
    if (r.comments.count) summary.push(['Comments by readers', n(r.comments.count)]);
    const others = [...new Set(r.books.filter((b) => !b.dde).map((b) => b.target || b.label))];
    if (others.length) summary.push(['Uses', `${others.slice(0, 10).join(', ').slice(0, 1_000)}${others.length > 10 ? '…' : ''}`]);
    if (r.kept.count) summary.push(['Kept from other workbooks', `${plural(r.kept.count, 'value')}: copies, there even for someone who can’t open the workbooks they’re from`]);
    if (r.savedIn) summary.push(['Last saved in', r.savedIn]);
    const locked = [
        ...(r.structureProtected ? ['its list of sheets'] : []),
        ...(r.protectedSheets.length ? [`${plural(r.protectedSheets.length, 'sheet')} (${r.protectedSheets.slice(0, 5).join(', ')}${r.protectedSheets.length > 5 ? '…' : ''})`] : []),
    ];
    if (locked.length) summary.push(['Protected', `${locked.join(', and ')} can’t be changed. Only Excel holds to that: nothing is encrypted`]);
    const held = embedded(r.objects, r.controls, 'Excel');
    summary.push(...held.summary);
    warnings.push(...held.warnings, ...macroSheets(r.sheets, r.autoNames));

    for (const s of [...r.books.filter((b) => b.dde).map((b) => b.label), ...r.dde].slice(0, 20))
        alerts.push(`Its formulas ask another program for data (DDE: “${s.slice(0, 200)}”): Excel starts the program it names, after asking, and workbooks have used it to run commands.`);
    for (const [f, { cell, formula }] of r.reaching)
        warnings.push(
            f === 'RTD'
                ? `A formula gets data from another program on the computer (RTD, in ${cell}: ${formula}): Excel starts it to do so.`
                : `A formula fetches something from the web (${f}, in ${cell}: ${formula}): that tells the server the workbook was opened, and can send it what’s in other cells.`
        );

    const items: ExcelView['items'] = r.sheets
        .filter((s) => s.table.any)
        .slice(0, MOST_SHEETS)
        .map((s) => {
            const out = [s.hiddenRows ? plural(s.hiddenRows, 'hidden row') : '', s.hiddenColumns ? plural(s.hiddenColumns, 'hidden column') : ''].filter(Boolean);
            return s.table.preview(s, out.length ? ` (shown with its ${out.join(' and ')})` : '');
        });
    items.push(...r.formulas.item(), ...r.names.item());
    if (r.drawn.blocks.length)
        items.push({
            title: 'Pictures, charts and text over the cells',
            preview: {
                kind: 'document',
                title: 'Over the cells',
                pages: [{ title: 'Over the cells', fixed: [], body: r.drawn.blocks }],
                start: 0,
                styles: r.drawn.styles,
                pictures: r.drawn.pictures,
                note: `What lies over the sheets’ cells, and where each one’s top left corner is.${r.charts.note}${r.undrawn ? ' Pictures in a kind not read here are shown as their names.' : ''}`,
            },
        });
    items.push(...r.comments.item(), ...r.links.item(), ...r.connections.item(), ...r.kept.item());
    return { summary, items, warnings, alerts };
}
