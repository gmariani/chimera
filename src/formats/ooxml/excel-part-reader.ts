import { glimpse, n, plural, quoted } from '../../core/field-reader';
import { cellName, type Book, colorText, formatName, rangeName, RecordReader } from '../cfb/excel-book';
import { BORDERS, COLOR_KINDS, THEME_COLORS } from '../cfb/excel-records';
import { rounded } from '../cfb/excel-readers';
import { columnName } from '../cfb/office-art';
import { type FormulaBook, formulaText } from './excel-tokens';
import { shown } from './formulas';

/** Reads the values that records of Excel's binary workbooks (.xlsb) share, noting each as a field: see excel-part.ts. */

/** What a part's numbers stand for, from the rest of the workbook; empty when the part is by itself. */
export interface PartBook {
    /** Fonts, formats, shared text and colors. */
    look: Book;
    /** Sheets, names and tables, for formulas. */
    names: FormulaBook;
    /** The other workbooks and programs formulas name, by their numbers from 1. */
    books: string[];
    /** Where a relationship of the part leads. */
    target: (id: string) => string | undefined;
}

/** Where the reader is, from one record to the next. */
export interface Place {
    row: number;
    col: number;
    /** What the last record of another workbook's or program's was: 0 a workbook, 1 DDE, 2 OLE. */
    outside: number;
}

const MOST_ROWS = 1_048_576;
const MOST_COLUMNS = 16_384;
const NOTHING = 0xffffffff;
/** Ranges and other lists in one record, shown one by one. */
const MOST_LISTED = 200;
/** Codes of one formula, shown one by one. */
const MOST_CODES = 300;

export const rowText = (v: number) => (v < MOST_ROWS ? n(v + 1) : v === NOTHING ? 'None' : `${n(v)}, which no sheet has`);
export const columnText = (v: number) => (v < MOST_COLUMNS ? columnName(v) : v === NOTHING ? 'None' : `${n(v)}, which no sheet has`);
export const cellText = (row: number, col: number) => (row < MOST_ROWS && col < MOST_COLUMNS ? cellName(row, col) : 'A cell there isn’t');
const COUNTED = 'Counting from 0 in the file;';

export class PartReader extends RecordReader {
    constructor(
        data: Uint8Array,
        at: number,
        end: number,
        readonly part: PartBook,
        readonly now: Place,
        quiet = false
    ) {
        super(data, at, end, part.look, 0, quiet);
    }

    count(name: string, term: string, note: string): number {
        return this.u32(name, term, { note });
    }

    override row(name: string, term: string, note = `${COUNTED} Excel shows rows from 1.`): number {
        return this.u32(name, term, { note, show: rowText });
    }
    override column(name: string, term: string, note = `${COUNTED} Excel shows letters.`): number {
        return this.u32(name, term, { note, show: columnText });
    }

    /** Text with its length first; undefined, and said to be left out, when the length marks it as not there. */
    words(name: string, term: string, note?: string): string | undefined {
        if (this.u32At(this.at) === NOTHING && this.room >= 4) {
            this.bytesAs(name, term, 4, 'None', note);
            return undefined;
        }
        let text = '';
        this.group(
            name,
            term,
            () => {
                const count = this.u32('Length', 'cchCharacters', { note: 'How many characters it has.' });
                text = this.utf16('Characters', 'rgchData', Math.min(count, Math.floor(this.room / 2)), 'The characters, in UTF-16.');
                return glimpse(text) || (text ? '(spaces)' : '(empty)');
            },
            note
        );
        return text;
    }

    /** The part a relationship leads to, by the relationship's ID. */
    link(name: string, term: string, note: string): string {
        const from = this.at;
        const id = this.words(name, term, `${note} It’s given by its ID in the part’s list of connections, in _rels.`);
        const to = id ? this.part.target(id) : undefined;
        const f = this.fields.at(-1);
        if (to && f?.offset === from) f.value = `${id}: ${to}`;
        return to ?? id ?? 'None';
    }

    area(name: string, term: string, note?: string): string {
        let text = '';
        this.group(
            name,
            term,
            () => {
                const [r1, r2] = [this.row('First row', 'rwFirst'), this.row('Last row', 'rwLast')];
                const [c1, c2] = [this.column('First column', 'colFirst'), this.column('Last column', 'colLast')];
                return (text = Math.max(r1, r2) < MOST_ROWS && Math.max(c1, c2) < MOST_COLUMNS ? rangeName(r1, r2, c1, c2) : 'Cells there aren’t');
            },
            note
        );
        return text;
    }

    areas(name: string, term: string, note?: string): string {
        const all: string[] = [];
        const count = this.count('Ranges', `${term}.crfx`, 'How many ranges of cells follow.');
        for (let i = 0; i < count && this.room >= 16; i++) {
            if (i >= MOST_LISTED) {
                this.bytes('More ranges', `${term}.rgrfx`, Math.min(this.room, (count - i) * 16));
                break;
            }
            all.push(this.area(count > 1 ? `${name} ${n(i + 1)}` : name, `${term}.rgrfx`, note));
        }
        return all.length > 8 ? `${all.slice(0, 8).join(', ')} and ${plural(count - 8, 'other')}` : all.join(', ') || 'None';
    }

    /** Which of the workbook's cell formats: 24 bits, and 8 for the cell's options. */
    look(name = 'Format'): number {
        const at = this.at;
        const v = this.u32At(at) & 0xffffff;
        this.bytesAs(name, 'iStyleRef', 3, formatText(this.book, v), 'Which of the workbook’s cell formats it has, by its place in styles.bin, counting from 0.', v);
        this.bits('Options', 'fPhShow', 1, [[0, 1, 'Pronunciation shown', 'fPhShow', 'How it’s said is shown over Japanese text.']], 'What else is said of it.');
        return v;
    }

    /** A color: how it's given, which one, and itself. */
    paint(name: string, term: string, note: string): string {
        let text = '';
        this.group(
            name,
            term,
            () => {
                const how =
                    this.bits(
                        'Kind of color',
                        'fValidRGB, xColorType',
                        1,
                        [
                            [0, 1, 'Color is kept', 'fValidRGB', 'The last 4 bytes hold the color.'],
                            [1, 7, 'Kind', 'xColorType', 'How the color is given.', COLOR_KINDS],
                        ],
                        'Whether the color itself is kept, and how it’s given.',
                        (v) => COLOR_KINDS[v >> 1] ?? `Unknown (${n(v >> 1)})`
                    ) >> 1;
                const which = this.u8('Which color', 'index', {
                    note: 'Its place in the theme or the palette; ignored otherwise.',
                    show: (v) => (how === 3 ? (THEME_COLORS[v] ?? `Color ${n(v)}`) : how === 1 ? colorText(this.book, v) : n(v)),
                });
                const tint = this.i16('Tint', 'nTintAndShade', { note: 'Lighter when it’s above 0, darker when below: 32,767 is white, -32,767 black.' });
                const color = this.color('Color', 'bRed to bAlpha', 'The color itself: red, green and blue, and a byte for how solid it is, which is always 255.');
                const base = how === 3 ? (THEME_COLORS[which] ?? `Color ${n(which)}`) : how === 2 ? color : how === 1 ? colorText(this.book, which) : (COLOR_KINDS[how] ?? 'Unknown');
                return (text = `${base}${tint ? `, ${rounded((Math.abs(tint) / 32767) * 100, 0)}% ${tint > 0 ? 'lighter' : 'darker'}` : ''}`);
            },
            note
        );
        return text;
    }

    /** One line of a cell's borders. */
    border(name: string, term: string, note: string): string {
        let text = '';
        this.group(
            name,
            term,
            () => {
                const line = this.pick('Line', 'dg', 1, BORDERS, 'What kind of line it is.');
                this.u8('Reserved', 'reserved', { note: 'Always 0.' });
                const color = this.paint('Color', 'brtColor', 'The line’s color.');
                return (text = line ? `${BORDERS[line] ?? 'Unknown'}, ${color}` : 'None');
            },
            note
        );
        return text;
    }

    /** A formula: its size, its codes one by one, and what doesn't fit in them. Gives its text. */
    codes(name: string, term: string, note: string, row = 0, col = 0): string {
        let text = '';
        this.group(
            name,
            term,
            () => {
                const size = this.u32('Size of the codes', 'cce', { note: 'How many bytes the formula’s codes take.' });
                const at = this.at;
                const codes = Math.min(size, this.room);
                const extraAt = at + codes + 4;
                const extra = Math.min(this.u32At(at + codes), Math.max(0, this.end - extraAt));
                let seen = 0;
                let last = at;
                const outer = this.fields;
                this.fields = [];
                const read = formulaText(this.data, at, codes, extraAt, extra, this.part.names, row, col, (t) => {
                    if (seen++ >= MOST_CODES) return;
                    last = t.at + t.size;
                    this.push({ name: t.name, offset: t.at, length: t.size, value: glimpse(shown(t.value, this.part.books)), term: t.term });
                });
                const list = this.fields;
                this.fields = outer;
                this.at = last;
                if (last < at + codes) {
                    this.fields = list;
                    this.bytes(
                        read.problem ? 'The rest, which can’t be read' : 'The rest',
                        undefined,
                        at + codes - last,
                        read.problem ? `The formula can’t be read here: ${read.problem}.` : 'The formula’s other codes.'
                    );
                    this.fields = outer;
                }
                if (codes)
                    this.push({
                        name: 'Codes',
                        offset: at,
                        length: codes,
                        value: plural(seen, 'code'),
                        note: 'The formula as Excel runs it: values, cells and operations, in the order they’re worked out.',
                        term: 'rgce',
                        children: list,
                    });
                this.at = at + codes;
                if (this.room >= 4) this.u32('Size of what goes with them', 'cb', { note: 'How many bytes of lists and names follow, which don’t fit among the codes.' });
                this.bytes('What goes with them', 'rgcb', Math.min(extra, this.room), 'Lists of values, and names, that the codes use.');
                text = read.shares
                    ? `Shared with ${cellText(read.shares.row, read.shares.col)}`
                    : read.problem
                      ? `Can’t be read: ${read.problem}`
                      : codes
                        ? `=${shown(read.text, this.part.books)}`
                        : 'None';
                return glimpse(text, 300);
            },
            note
        );
        return text;
    }

    /** Text whose fonts may change in it, and how it's said, for Japanese. */
    rich(name = 'Text', term = 'richStr'): string {
        const flags = this.bits(
            'What it has',
            `${term}.fRichStr, fExtStr`,
            1,
            [
                [0, 1, 'Formatting', 'fRichStr', 'The font changes inside it.'],
                [1, 1, 'Pronunciation', 'fExtStr', 'How it’s said follows, for Japanese.'],
            ],
            'What follows the text.'
        );
        const text = this.words(name, `${term}.str`) ?? '';
        if (flags & 1) {
            const count = this.count('Font changes', `${term}.dwSizeStrRun`, 'How many places the font changes at.');
            for (let i = 0; i < count && this.room >= 4; i++) {
                if (i >= MOST_LISTED) {
                    this.bytes('More font changes', `${term}.rgsStrRun`, Math.min(this.room, (count - i) * 4));
                    break;
                }
                this.group(
                    `Change ${n(i + 1)}`,
                    `${term}.rgsStrRun`,
                    () => {
                        const from = this.u16('From character', 'ich', { note: 'Counting from 0.' });
                        const font = this.u16('Font', 'ifnt', { note: 'Which of the workbook’s fonts, counting from 0.', show: (v) => fontText(this.book, v) });
                        return `From ${n(from)}: ${fontText(this.book, font)}`;
                    },
                    'Where the font changes in the text, and to which.'
                );
            }
        }
        if (flags & 2) {
            this.words('Pronunciation', `${term}.phoneticStr`, 'How the text is said, in Japanese syllables.');
            const count = this.count('Pronunciation’s parts', `${term}.dwPhoneticRun`, 'How many parts it’s in, each over some of the text.');
            this.bytes('Where each part goes', `${term}.rgsPhRun`, Math.min(this.room, count * 10), 'For each part: where it starts, which characters it’s over, and its font.');
        }
        return text;
    }

    /** How the records added since Excel 2010 start. */
    blank(): void {
        this.bytesAs('Newer record’s header', 'FRTHeader', 4, 'Empty', 'How some records added since Excel 2010 start; always 0.');
    }

    partial(name: string, term: string, note: string): number {
        return this.u32(name, term, {
            note: `${note} It’s one of the partial formats in styles.bin, by its place, counting from 0.`,
            show: (v) => (v === NOTHING ? 'None' : `Partial format ${n(v)}`),
        });
    }
}

export const fontText = (book: Book, i: number) => book.fonts[i] ?? `Font ${n(i)}`;
export const formatText = (book: Book, i: number) => (book.xfs[i] ? `Format ${n(i)}: ${formatName(book, book.xfs[i].format)}, ${fontText(book, book.xfs[i].font)}` : `Format ${n(i)}`);
export const said = (s: string | undefined) => (s ? quoted(glimpse(s)) : 'None');
