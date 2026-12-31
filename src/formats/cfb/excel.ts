import { bytesLabel, field } from '../../core/bytes';
import { type Budget, glimpse, h, n, notBrokenDown, plural, quoted } from '../../core/field-reader';
import type { Entry, Field, Preview } from '../../core/types';
import type { Source } from '../ooxml/excel-tokens';
import { type Book, type Cell, cellName, clip, newBook, rangeName, RecordReader, type Sheet, valueText } from './excel-book';
import { type FormulaAt, formulaSays, readFormula } from './excel-formulas';
import { formulaList, type List, nameList } from './excel-list';
import { RECORDS } from './excel-names';
import { textRun } from './excel-readers';
import { BUILT_IN_NAMES, CELL_FORMULAS, cellsOf, isLiveData, liveData, READERS, SHEET_KINDS, virtualPath } from './excel-records';
import { CLEAR } from './legacy-crypt';
import type { StreamLayout } from './msg';
import { type ArtPicture, columnName, isOfficeArt, readOfficeArt, unpackPicture } from './office-art';
import { place } from './place';

/**
 * Excel workbooks, from a compound file's "Workbook" stream (Excel 97 to 2003: BIFF8) or "Book" stream (Excel 5.0 and
 * 95: BIFF5). The stream is a list of records, each a number that says what it is, a size, and its values. A record
 * holds at most 8,224 bytes (2,080 in BIFF5); longer ones go on in the CONTINUE records after them.
 *
 * The records are in parts, each from a BOF record to an EOF: first the workbook's settings (its fonts, number formats,
 * cell formats, shared strings, and the list of its sheets, with where each one starts), then each sheet, with its cells
 * in blocks of 32 rows. A chart is a part of its own, inside its sheet's or by itself, its records nested by BEGIN and
 * END.
 *
 * See [MS-XLS], "Excel Binary File Format (.xls) Structure"
 * (https://learn.microsoft.com/openspecs/office_file_formats/ms-xls), and [MS-OSHARED] for its links. BIFF5, which it
 * doesn't cover, is as OpenOffice.org's documentation of the format has it (facts only). Cells' values were checked
 * against the xlrd library, and formulas against LibreOffice.
 */

export interface Workbook {
    version: string;
    layout: StreamLayout;
    book: Book;
    problems: string[];
    formulas: List;
    names: List;
    /** Pictures and the theme, to open or save, and where in the stream each starts. */
    entries: { name: string; at: number; data: Uint8Array }[];
}

interface Rec {
    type: number;
    /** Where its header is; its contents are 4 bytes on. */
    at: number;
    size: number;
    /** The CONTINUE records that go on with it. */
    more: Rec[];
}

const BOF = 2057;
const EOF = 10;
const CONTINUE = 60;
const BEGIN = 4147;
const END = 4148;
const FILE_PASS = 47;
const SST = 252;
const TXO = 438;
const DRAWINGS = 235;
const DRAWING = 236;
const DBCELL = 215;
const KEPT_DATA = 4197;
const CONTINUES = new Set([CONTINUE, 2066, 2165, 2175]);
/** Records of the table of cells: rows, then their cells. */
const CELLS = new Set([6, 189, 190, 253, 513, 515, 516, 517, 518, 519, 520, 545, 566, 638, 1030, 1212, DBCELL]);
/** How deep parts and Begin/End pairs are followed. */
const DEEPEST = 40;
/** Cells kept to show, in all the sheets. */
const MOST_CELLS = 200_000;
export const MOST_SHEETS = 40;
/** Bytes of formulas put into text, over the workbook: a formula of 8,000 bytes can be shared by every cell. */
const MOST_WORK = 20_000_000;
const MOST_ROWS = 2000;
const MOST_COLUMNS = 60;

const name = (type: number) => RECORDS[type]?.[1] ?? `Record ${h(type, 4)}`;

/** The stream's records, and where they stop. */
function records(data: Uint8Array, problems: string[]): { list: Rec[]; end: number } {
    const list: Rec[] = [];
    const u16 = (p: number) => data[p] | (data[p + 1] << 8);
    let at = 0;
    let long = 0;
    while (at + 4 <= data.length) {
        const type = u16(at);
        const size = u16(at + 2);
        if (!type && !size) break;
        if (at + 4 + size > data.length) {
            problems.push(
                `The workbook’s record at ${n(at)} (${name(type)}) says it holds ${bytesLabel(size)}, but only ${bytesLabel(data.length - at - 4)} are left: the rest of the workbook can’t be read.`
            );
            break;
        }
        if (size > 8224) long++;
        const rec: Rec = { type, at, size, more: [] };
        const last = list[list.length - 1];
        // A chart's own CONTINUE of a drawing's shapes, and every other, belongs to the record before.
        if (CONTINUES.has(type) && last) last.more.push(rec);
        else list.push(rec);
        at += 4 + size;
    }
    if (long) problems.push(`${plural(long, 'record')} of the workbook ${long === 1 ? 'is' : 'are'} longer than the 8,224 bytes a record may be.`);
    return { list, end: at };
}

/** Whether the stream is a workbook this reads: it starts with a BOF record of BIFF5 or BIFF8. */
export function isWorkbook(data: Uint8Array): boolean {
    const u16 = (p: number) => data[p] | (data[p + 1] << 8);
    return data.length >= 12 && u16(0) === BOF && u16(2) >= 8 && (u16(4) === 0x500 || u16(4) === 0x600);
}

/** Reads a workbook's stream; null when it isn't one. `unlocked` is for one that was encrypted, and is decrypted. */
export function readWorkbook(data: Uint8Array, budget: Budget, unlocked = false): Workbook | null {
    if (!isWorkbook(data)) return null;
    const problems: string[] = [];
    const { list, end } = records(data, problems);
    const book = newBook();
    book.biff8 = data[5] === 6;
    const strings = settings(data, list, book, budget, unlocked);
    const walk = new Walk(data, list, book, budget, strings, problems);
    const fields = walk.all();
    const formulas = walk.formulas();
    if (end < data.length)
        fields.push(field(data.subarray(end).every((v) => v === 0) ? 'Zeros' : 'Left over', end, data.length - end, bytesLabel(data.length - end), 'After the last record: not part of the workbook.'));
    warn(book, problems);
    const version = book.biff8 ? 'Excel 97 to 2003 (BIFF8)' : 'Excel 5.0 or 95 (BIFF5)';
    return {
        version,
        layout: {
            name: 'Workbook',
            value: version,
            note: 'The workbook: its settings, then its sheets, as a list of records. Each starts with a number that says what it is, and its size.',
            fields,
        },
        book,
        problems,
        formulas,
        names: names(data, book),
        entries: walk.entries,
    };
}

/** The workbook's names, and what each stands for. */
function names(data: Uint8Array, book: Book): List {
    const list = nameList();
    for (const x of book.encrypted ? [] : book.names) {
        // A name for a function newer than the format, which a workbook has for each it uses.
        if (x.name.startsWith('_xlfn.')) continue;
        const read = x.formula.size && !list.full ? readFormula(book, data, x.formula) : null;
        list.add('Names', {
            name: x.name,
            is: read ? formulaSays(read) : 'Nothing',
            where: x.sheet ? (book.sheets[x.sheet - 1]?.name ?? `Sheet ${n(x.sheet)}`) : 'Every sheet',
            about: [x.macro ? 'It’s a macro.' : '', x.hidden ? 'Hidden: Excel doesn’t list it.' : ''].filter(Boolean).join(' '),
        });
    }
    return list;
}

/** What to say of Excel 4.0 macros, in either kind of workbook. */
export function macroSheets(sheets: readonly Pick<Sheet, 'name' | 'kind' | 'hidden'>[], names: readonly { name: string }[]): string[] {
    const macros = sheets.filter((s) => s.kind === 1);
    if (!macros.length) return [];
    const runs = names.filter((x) => /^auto_(open|close|activate|deactivate)/i.test(x.name)).map((x) => x.name);
    return [
        `It has Excel 4.0 macros, on ${macros.map((s) => `${quoted(s.name)}${s.hidden ? ' (hidden)' : ''}`).join(', ')}: macros kept as a sheet of formulas, from before Visual Basic. ${
            runs.length ? `Its name ${runs.map(quoted).join(', ')} makes them run by themselves, if Excel is allowed to. ` : ''
        }Malware uses them because fewer security tools look at them.`,
    ];
}

function warn(book: Book, problems: string[]): void {
    problems.push(...macroSheets(book.sheets, book.names));
    const live = book.books.filter((s) => s.startsWith('Live data from '));
    if (live.length)
        problems.push(
            `Its formulas get data from other programs while it’s open (DDE): ${live.map((s) => s.slice(15)).join('; ')}. Malware uses this to start programs, if the person who opens it lets it.`
        );
}

/** Reads what the workbook's settings say, before any fields are made: the sheets' records refer to it. */
function settings(data: Uint8Array, list: Rec[], book: Book, budget: Budget, unlocked: boolean): Map<Rec, Field[]> {
    const made = new Map<Rec, Field[]>();
    let depth = 0;
    const later: (() => void)[] = [];
    for (const rec of list) {
        if (rec.type === BOF) depth++;
        if (rec.type === EOF && --depth <= 0) break;
        const r = new RecordReader(data, rec.at + 4, rec.at + 4 + rec.size, book, 0, true);
        if (rec.type === FILE_PASS) book.encrypted = !unlocked;
        if (book.encrypted) continue;
        switch (rec.type) {
            case 34:
                book.from1904 = !!r.u16At(r.at);
                break;
            case 49: {
                r.at += 14;
                book.fonts.push(r.text('', '', 1));
                break;
            }
            case 66: {
                book.codePage = r.u16At(r.at);
                book.text = decoder(book.codePage);
                break;
            }
            case 92:
                book.user = r.text('', '', book.biff8 ? 2 : 1).trim();
                break;
            case 133: {
                const at = r.u32At(r.at);
                const hidden = r.u8At(r.at + 4) & 3;
                const kind = r.u8At(r.at + 5);
                r.at += 6;
                book.sheets.push({ at, hidden, kind, name: r.text('', '', 1), cells: [], hiddenRows: [], hiddenColumns: [] });
                break;
            }
            case 146:
                book.colors = Array.from({ length: Math.min(56, Math.floor((rec.size - 2) / 4)) }, (_, i) => {
                    const p = r.at + 2 + i * 4;
                    return `#${[0, 1, 2]
                        .map((k) =>
                            r
                                .u8At(p + k)
                                .toString(16)
                                .padStart(2, '0')
                        )
                        .join('')}`;
                });
                break;
            case 224:
                book.xfs.push({ font: r.u16At(r.at), format: r.u16At(r.at + 2), style: !!(r.u16At(r.at + 4) & 4) });
                break;
            case 1054: {
                const id = r.u16At(r.at);
                r.at += 2;
                book.formats.set(id, r.text('', '', book.biff8 ? 2 : 1));
                break;
            }
            case 23: {
                if (book.biff8) {
                    for (let left = r.u16At(r.at), p = r.at + 2; left > 0 && p + 6 <= r.end; left--, p += 6)
                        book.references.push([r.u16At(p), (r.u16At(p + 2) << 16) >> 16, (r.u16At(p + 4) << 16) >> 16]);
                    break;
                }
                const count = r.u8At(r.at++);
                sheetsBefore97(book, r.chars('', '', count + (r.u8At(r.at) === 3 ? 1 : 0)));
                break;
            }
            case 35: {
                r.at += 6;
                book.sources.at(-1)?.names.push(r.text('', '', 1));
                break;
            }
            case 430: {
                const count = r.u16At(r.at);
                const cch = r.u16At(r.at + 2);
                r.at += 4;
                const raw = cch === 0x0401 || cch === 0x3a01 ? '' : r.chars('', '', cch);
                const live = isLiveData(raw) ? liveData(raw) : null;
                const kind = cch === 0x0401 ? 'self' : cch === 0x3a01 ? 'functions' : raw === '\0' ? 'same' : 'book';
                const sheets = kind === 'self' ? book.sheets.map((s) => s.name) : [];
                if (kind === 'book' && !live) for (let i = 0; i < count && r.room >= 3; i++) sheets.push(r.text('', '', 2));
                if (kind === 'book') book.labels.push(outsideLabel(raw));
                book.sources.push({ kind, number: book.labels.length, sheets, names: [] });
                book.books.push(
                    cch === 0x0401
                        ? 'This workbook'
                        : cch === 0x3a01
                          ? 'Add-ins’ functions'
                          : live
                            ? `Live data from ${quoted(live.program)}, about ${quoted(live.topic)}`
                            : raw === ' ' || raw === '\0'
                              ? 'Not used'
                              : virtualPath(raw)
                );
                break;
            }
            case 24: {
                const flags = r.u16At(r.at);
                const count = r.u8At(r.at + 3);
                const size = r.u16At(r.at + 4);
                const sheet = r.u16At(r.at + 8);
                r.at += 14;
                const stored = r.chars('', '', count);
                book.names.push({
                    name: flags & 0x20 ? (BUILT_IN_NAMES[stored.charCodeAt(0)] ?? stored) : stored,
                    hidden: !!(flags & 1),
                    macro: !!(flags & 0xe),
                    sheet,
                    formula: { at: r.at, size, end: r.end },
                });
                break;
            }
            case SST:
                // The formats of runs in it name fonts, which come first.
                later.push(() => made.set(rec, sharedStrings(data, rec, book, budget)));
                break;
        }
    }
    for (const f of later) f();
    return made;
}

/** What a formula calls another workbook, by its file's name, or another program's data: "program|topic". */
function outsideLabel(raw: string): string {
    if (isLiveData(raw)) return `${liveData(raw).program}|${liveData(raw).topic}`;
    return virtualPath(raw).replace(/^.*[\\/]/, '');
}

/** One of the sheets formulas use, in Excel 5.0 and 95: this workbook's own, another's with its file in brackets, an add-in, or a program's data. */
function sheetsBefore97(book: Book, raw: string): void {
    const add = (kind: Source['kind'], sheets: string[] = []) => book.sources.push({ kind, number: book.labels.length, sheets, names: [] });
    if (raw.startsWith('\x03')) add('self', [raw.slice(1)]);
    else if (raw === ':') add('functions');
    else if (raw.length <= 1) add('same');
    else {
        const live = isLiveData(raw) ? liveData(raw) : null;
        const path = virtualPath(raw);
        const [, folder, file, sheet] = /^(.*)\[([^[\]]*)\](.*)$/s.exec(path) ?? [];
        book.labels.push(live || file === undefined ? outsideLabel(raw) : file);
        add('book', sheet ? [sheet] : []);
        const from = live ? `Live data from ${quoted(live.program)}, about ${quoted(live.topic)}` : file === undefined ? path : `${folder}${file}`;
        if (!book.books.includes(from)) book.books.push(from);
    }
}

/** Windows' and the Mac's character sets by number, for BIFF5's text. */
function decoder(codePage: number): (bytes: Uint8Array) => string {
    const names: Record<number, string> = { 932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5', 874: 'windows-874', 10000: 'macintosh', 0x8000: 'macintosh', 866: 'ibm866' };
    const label = names[codePage] ?? (codePage >= 1250 && codePage <= 1258 ? `windows-${codePage}` : 'windows-1252');
    const d = new TextDecoder(label);
    return (bytes) => d.decode(bytes);
}

/** A record's contents and its CONTINUEs' as one, with where each part of it is in the stream. */
function joined(data: Uint8Array, rec: Rec): { bytes: Uint8Array; parts: { at: number; from: number; size: number }[] } {
    const parts: { at: number; from: number; size: number }[] = [];
    let size = 0;
    for (const p of [rec, ...rec.more]) {
        parts.push({ at: p.at + 4, from: size, size: p.size });
        size += p.size;
    }
    if (parts.length === 1) return { bytes: data.subarray(rec.at + 4, rec.at + 4 + rec.size), parts };
    const bytes = new Uint8Array(size);
    for (const p of parts) bytes.set(data.subarray(p.at, p.at + p.size), p.from);
    return { bytes, parts };
}

/**
 * The shared strings, over the record and its CONTINUEs. A string's characters may be split between two; the second
 * part then starts with a byte of its own that says whether they take 1 byte or 2 from there on.
 */
function sharedStrings(data: Uint8Array, rec: Rec, book: Book, budget: Budget): Field[] {
    const { bytes, parts } = joined(data, rec);
    const r = new RecordReader(bytes, 0, bytes.length, book);
    const own = budget.list();
    r.u32('Uses', 'cstTotal', { note: 'How many cells use one of the strings.' });
    const count = r.u32('Strings', 'cstUnique', { note: 'How many different strings follow.' });
    let part = 0;
    const partEnd = () => {
        while (part < parts.length - 1 && r.at >= parts[part].from + parts[part].size) part++;
        return parts[part].from + parts[part].size;
    };
    const quiet = new RecordReader(bytes, 0, bytes.length, book, 0, true);
    let hiddenFrom = -1;
    for (let i = 0; i < count && r.room >= 3; i++) {
        if (hiddenFrom < 0 && !own.open) {
            hiddenFrom = r.at;
            quiet.at = r.at;
        }
        const s = hiddenFrom < 0 ? r : quiet;
        let text = '';
        const f = s.group(
            `String ${n(i)}`,
            `rgb[${i}]`,
            () => {
                const chars = s.u16('Length', 'cch', { note: 'How many characters it has.' });
                const flags = s.bits(
                    'What it has',
                    'fHighByte, fExtSt, fRichSt',
                    1,
                    [
                        [0, 1, 'Two bytes each', 'fHighByte', 'Whether each character takes 2 bytes. When every one is among Unicode’s first 256, 1 is enough.'],
                        [2, 1, 'Pronunciation', 'fExtSt', 'Whether how it’s said follows, for Japanese.'],
                        [3, 1, 'Formatting', 'fRichSt', 'Whether the font changes inside it.'],
                    ],
                    'How the string’s characters are kept, and what follows them.',
                    (v) => [`${v & 1 ? 2 : 1} ${v & 1 ? 'bytes' : 'byte'} per character`, v & 8 ? 'formatting' : '', v & 4 ? 'pronunciation' : ''].filter(Boolean).join(', ')
                );
                const runs = flags & 8 ? s.u16('Font changes', 'cRun', { note: 'How many places the font changes at.' }) : 0;
                const extra = flags & 4 ? s.u32('Pronunciation’s size', 'cbExtRst', { note: 'How many bytes of pronunciation come after the characters.', show: bytesLabel }) : 0;
                let wide = !!(flags & 1);
                let left = chars;
                const pieces: string[] = [];
                while (left > 0 && s.room > 0) {
                    r.at = s.at;
                    const until = partEnd();
                    // A CONTINUE that starts inside the characters begins with a byte of its own.
                    if (left < chars && s.at === parts[part].from && part > 0) {
                        wide = !!(
                            s.u8('Characters are', 'fHighByte', {
                                note: 'Whether the characters from here on, in this Continue record, take 2 bytes each.',
                                show: (v) => (v & 1 ? '2 bytes each' : '1 byte each'),
                            }) & 1
                        );
                    }
                    const width = wide ? 2 : 1;
                    const take = Math.min(left, Math.floor((until - s.at) / width));
                    if (take <= 0) {
                        if (until >= bytes.length || s.at >= until) break;
                        s.bytes('Half a character', undefined, until - s.at, 'The record ends partway through a character.');
                        continue;
                    }
                    const piece = s.wideOrNot(take * width, wide);
                    s.bytesAs(
                        'Characters',
                        'rgb',
                        take * width,
                        glimpse(piece) || '(spaces)',
                        wide ? 'The characters, in UTF-16.' : 'The characters, 1 byte each: the low byte of each one’s UTF-16 code.'
                    );
                    pieces.push(piece);
                    left -= take;
                }
                text = pieces.join('');
                for (let k = 0; k < runs && s.room >= 4; k++) {
                    if (k >= 200) {
                        s.bytes('More font changes', 'rgRun', Math.min(s.room, (runs - k) * 4));
                        break;
                    }
                    textRun(s, `rgRun[${k}]`, k);
                }
                if (extra > 0) s.bytes('Pronunciation', 'ExtRst', Math.min(extra, s.room), 'How the string is said, in Japanese syllables, and which characters each part goes with.');
                return glimpse(text) || (text ? '(spaces)' : '(empty)');
            },
            'One of the shared strings.'
        );
        if (f) own.take(f);
        book.strings.push(text);
        r.at = s.at;
    }
    if (hiddenFrom >= 0) r.push(notBrokenDown(hiddenFrom, r.at - hiddenFrom, plural(book.strings.length, 'string')));
    if (r.room) r.rest('Left over', undefined, 'After the last string: not part of the list.');
    budget.take(...r.fields);
    const fields = clip(r.fields, bytes.length);
    return parts.length === 1 ? shifted(fields, parts[0].at) : fields;
}

const shifted = (fields: Field[], by: number): Field[] => fields.map((f) => ({ ...f, offset: f.offset + by, children: f.children && shifted(f.children, by) }));

/** The parts of a record (or of its CONTINUE) that its joined contents' fields put in it. */
const inPart = (fields: Field[], p: { at: number; from: number; size: number }) => place(fields, [{ streamAt: p.from, fileAt: p.at, length: p.size }]);

/** A formula that several cells share, or that fills a range by itself; its cells, and for a data table the cells it tries values in. */
interface Shared {
    kind: number;
    row: number;
    col: number;
    /** The last cell it fills. */
    to: { row: number; col: number };
    ref: string;
    formula: FormulaAt;
    table?: { flags: number; at: number[] };
}

/** A data table as Excel shows it: the cells it tries values in, for its rows and for its columns. */
function tableFormula({ flags, at }: NonNullable<Shared['table']>): string {
    const one = flags & 0x10 ? '#REF!' : cellName(at[0], at[1]);
    const two = flags & 0x20 ? '#REF!' : cellName(at[2], at[3]);
    return `=TABLE(${flags & 8 ? `${one},${two}` : flags & 4 ? `${one},` : `,${one}`})`;
}

interface Frame {
    kind: 'part' | 'block' | 'cells' | 'kept';
    fields: Field[];
    at: number;
    /** Of a part: what its BOF says it is, and its sheet. */
    part?: { type: number; sheet?: Sheet };
    /** Of a block of cells: the rows seen. */
    rows?: [number, number];
    title: string;
}

/** Goes through the records, making a field of each and nesting them. */
class Walk {
    readonly entries: { name: string; at: number; data: Uint8Array }[] = [];
    private readonly fields: Field[] = [];
    private readonly frames: Frame[] = [];
    private kept = 0;
    private parts = 0;
    /** The CONTINUE records of the record being read, to add after it. */
    private readonly pending: Field[] = [];
    private lastCell: Sheet['cells'][number] | null = null;
    /** The cells with formulas, and by sheet and cell the formulas that several share. */
    private readonly withFormulas: { sheet: Sheet; cell: Cell; formula: FormulaAt }[] = [];
    private readonly shared = new Map<string, Shared>();

    constructor(
        private readonly data: Uint8Array,
        private readonly list: Rec[],
        private readonly book: Book,
        private readonly budget: Budget,
        private readonly strings: Map<Rec, Field[]>,
        private readonly problems: string[]
    ) {}

    private get top(): Frame | undefined {
        return this.frames[this.frames.length - 1];
    }

    private add(f: Field): void {
        (this.top?.fields ?? this.fields).push(f);
    }

    all(): Field[] {
        const { list } = this;
        for (const [i, rec] of list.entries()) {
            const part = this.frames.findLast((f) => f.part)?.part;
            const chart = part?.type === 0x20;
            const top = this.top;
            // Cells go in blocks of rows, which a DBCELL ends; a chart's copy of its data goes by kind.
            if (top?.kind === 'cells' && !CELLS.has(rec.type)) this.close(rec.at);
            if (top?.kind === 'kept' && (rec.type === KEPT_DATA || !CELLS.has(rec.type))) this.close(rec.at);
            if (rec.type === BOF) this.open(rec);
            else if (rec.type === BEGIN && this.frames.length < DEEPEST) {
                const about = list[i - 1] ? name(list[i - 1].type) : '';
                this.frames.push({ kind: 'block', fields: [], at: rec.at, title: about });
            } else if (rec.type === KEPT_DATA && chart) this.frames.push({ kind: 'kept', fields: [], at: rec.at, title: '' });
            else if (CELLS.has(rec.type) && !chart && this.top?.kind === 'part') this.frames.push({ kind: 'cells', fields: [], at: rec.at, title: '' });
            const sheet = part?.sheet;
            if (sheet && !chart && !this.book.encrypted) this.collect(rec, sheet);
            this.record(rec);
            if (rec.type === EOF) this.closePart(this.after(rec));
            else if (rec.type === END && this.top?.kind === 'block') this.close(this.after(rec));
            else if (rec.type === DBCELL && this.top?.kind === 'cells') this.close(this.after(rec));
        }
        const last = list[list.length - 1];
        if (this.frames.length) {
            this.problems.push('The workbook stops partway: its last part has no EOF record.');
            while (this.frames.length) this.close(this.after(last));
        }
        for (const s of this.book.sheets)
            if (!this.book.encrypted && !list.some((r) => r.type === BOF && r.at === s.at))
                this.problems.push(`The workbook says its sheet ${quoted(s.name)} starts at ${n(s.at)}, but no sheet does.`);
        return this.fields;
    }

    private after(rec: Rec): number {
        const last = rec.more[rec.more.length - 1] ?? rec;
        return last.at + 4 + last.size;
    }

    private open(rec: Rec): void {
        const type = this.data[rec.at + 6] | (this.data[rec.at + 7] << 8);
        const sheet = this.book.sheets.find((s) => s.at === rec.at);
        const nested = this.frames.some((f) => f.part);
        const title =
            type === 5
                ? 'The workbook’s settings'
                : sheet
                  ? `${type === 0x20 ? 'Chart' : (SHEET_KINDS[sheet.kind] ?? 'Sheet')} ${quoted(sheet.name)}`
                  : type === 0x20
                    ? nested
                        ? 'Chart on the sheet'
                        : 'Chart'
                    : `Part ${n(this.parts + 1)}`;
        this.parts++;
        if (this.frames.length < DEEPEST) this.frames.push({ kind: 'part', fields: [], at: rec.at, part: { type, sheet }, title });
    }

    /** Ends the innermost part, and what's still open inside it. */
    private closePart(at: number): void {
        while (this.top && this.top.kind !== 'part') this.close(at);
        if (this.top) this.close(at);
    }

    private close(at: number): void {
        const f = this.frames.pop();
        if (!f) return;
        const size = at - f.at;
        const made = (title: string, value: string | undefined, note: string, term?: string): Field => ({ ...field(title, f.at, size, value, note, term), children: f.fields });
        if (f.kind === 'part') {
            const type = f.part!.type;
            const cells = f.part!.sheet?.cells.length ?? 0;
            this.add(
                type === 5
                    ? made(f.title, undefined, 'What all the sheets share: fonts, number formats, cell formats, text, and the list of sheets.', 'Globals Substream')
                    : type === 0x20
                      ? made(f.title, undefined, 'A chart: what it draws, and how. Each part’s records are inside a Begin and an End.', 'Chart Sheet Substream')
                      : made(
                            f.title,
                            cells ? plural(cells, 'cell with something in it', 'cells with something in them') : undefined,
                            'One sheet: how it’s shown and printed, then its rows and cells.',
                            type === 0x40 ? 'Macro Sheet Substream' : 'Worksheet Substream'
                        )
            );
        } else if (f.kind === 'block') this.add(made(`Inside: ${f.title}`, undefined, 'What describes the part of the chart named before it.', 'Begin … End'));
        else if (f.kind === 'kept') this.add(made('Kept data', f.fields[0]?.value, 'The chart’s own copy of its data, so it can be drawn without the cells. Rows are points, and columns series.'));
        else {
            const [a, z] = f.rows ?? [0, 0];
            this.add(
                made(
                    a === z ? `Row ${n(a + 1)}` : `Rows ${n(a + 1)} to ${n(z + 1)}`,
                    undefined,
                    'Rows, then the cells in them. Excel keeps cells in blocks of at most 32 rows, to find one quickly.',
                    'Row block'
                )
            );
        }
    }

    /** Keeps a record's cells, to show. */
    private collect(rec: Rec, sheet: Sheet): void {
        const r = () => new RecordReader(this.data, rec.at + 4, rec.at + 4 + rec.size, this.book, 0, true);
        if (rec.type === 519) {
            if (this.lastCell && this.lastCell.value.kind === 'text') this.lastCell.value.v = r().text('', '', 2);
            this.lastCell = null;
            return;
        }
        const start = rec.at + 4;
        const end = start + rec.size;
        const shares = { 545: 12, 1212: 8, 566: 0 }[rec.type];
        if (shares !== undefined) {
            const v = r();
            const [r1, r2, c1, c2] = [v.u16At(start), v.u16At(start + 2), v.u8At(start + 4), v.u8At(start + 5)];
            const last = this.withFormulas.at(-1);
            // The cell before has it: the others that share it name that cell.
            const [row, col] = last?.sheet === sheet && last.formula.size >= 5 && this.data[last.formula.at] <= 2 ? [v.u16At(last.formula.at + 1), v.u16At(last.formula.at + 3)] : [r1, c1];
            const table = rec.type === 566 && rec.size >= 16 ? { flags: v.u16At(start + 6), at: [8, 10, 12, 14].map((p) => v.u16At(start + p)) } : undefined;
            const formula = { at: start + shares + 2, size: shares ? v.u16At(start + shares) : 0, end };
            if (this.shared.size < MOST_CELLS)
                this.shared.set(`${sheet.at} ${row} ${col}`, { kind: rec.type, row: r1, col: c1, to: { row: r2, col: c2 }, ref: rangeName(r1, r2, c1, c2), formula, table });
            return;
        }
        if (rec.type === 520 && rec.size >= 16) {
            const v = r();
            // Its height, unless it's the usual one, or the bit that says so.
            const none = v.u16At(start + 6) === 0;
            if (none || v.u16At(start + 12) & 0x20) sheet.hiddenRows.push(v.u16At(start));
            return;
        }
        if (rec.type === 125 && rec.size >= 10) {
            const v = r();
            if (v.u16At(start + 4) === 0 || v.u16At(start + 8) & 1) sheet.hiddenColumns.push([v.u16At(start), v.u16At(start + 2)]);
            return;
        }
        if (this.kept >= MOST_CELLS) return;
        const cells = cellsOf(rec.type, r(), this.book);
        if (!cells.length) return;
        this.kept += cells.length;
        for (const c of cells) sheet.cells.push(c);
        this.lastCell = CELL_FORMULAS.has(rec.type) ? cells[0] : null;
        if (CELL_FORMULAS.has(rec.type) && rec.size >= 22) this.withFormulas.push({ sheet, cell: cells[0], formula: { at: start + 22, size: r().u16At(start + 20), end } });
    }

    /** The formulas, each as its cell has it; a macro sheet's cells show theirs. */
    formulas(): List {
        const { book, data } = this;
        const list = formulaList();
        let work = MOST_WORK;
        const unread: string[] = [];
        let count = 0;
        const read = (formula: FormulaAt, where: string, row = 0, col = 0) => {
            work -= formula.size + 20;
            const got = readFormula(book, data, formula, row, col);
            if (got.problem) {
                count++;
                if (unread.length < 3) unread.push(`${where} (${got.problem})`);
            }
            return got.problem ? '(can’t be read)' : `=${got.text}`;
        };
        for (const { sheet, cell, formula } of this.withFormulas) {
            const where = cellName(cell.row, cell.col);
            const first = data[formula.at];
            const from =
                first <= 2 && formula.size === 5
                    ? this.shared.get(`${sheet.at} ${data[formula.at + 1] | (data[formula.at + 2] << 8)} ${data[formula.at + 3] | (data[formula.at + 4] << 8)}`)
                    : undefined;
            const whole = from && from.kind !== 1212;
            const inside = from && cell.row >= from.row && cell.row <= from.to.row && cell.col >= from.col && cell.col <= from.to.col;
            // The rest of a range that one formula fills have none of their own.
            if (whole && inside && (from.row !== cell.row || from.col !== cell.col)) continue;
            const macro = sheet.kind === 1;
            if (work < 0 || (list.full && !macro)) {
                list.count++;
                continue;
            }
            const at = `${sheet.name}, ${where}`;
            let text = '(shared with a cell that doesn’t have it)';
            // LibreOffice has written these, copying array formulas (its bug 100582).
            if (whole && !inside) text = `(said to be part of ${from.ref}, which it’s not in)`;
            else if (from?.table) text = tableFormula(from.table);
            else if (from?.kind === 1212) text = read(from.formula, at, cell.row, cell.col);
            else if (from) text = read(from.formula, at);
            else if (first > 2 || formula.size !== 5) text = read(formula, at);
            list.add(sheet.name, { sheet: sheet.name, cell: where, formula: text, result: valueText(book, cell.value, cell.format), fills: whole && inside && from.ref !== where ? from.ref : '' });
            if (macro) cell.value = { kind: 'text', v: text };
        }
        if (count)
            this.problems.push(
                `${plural(count, 'formula')} can’t be read: ${unread.join('; ')}${count > unread.length ? '; and others' : ''}. ${count === 1 ? 'Its cell still shows' : 'Their cells still show'} the value saved.`
            );
        return list;
    }

    private record(rec: Rec): void {
        const { budget, data, book } = this;
        const start = rec.at + 4;
        const end = start + rec.size;
        const top = this.top;
        if (top?.kind === 'cells' && rec.type !== DBCELL && rec.type !== 519 && rec.size >= 2) {
            const row = data[start] | (data[start + 1] << 8);
            top.rows = top.rows ? [Math.min(top.rows[0], row), Math.max(top.rows[1], row)] : [row, row];
        }
        const [term, , note] = RECORDS[rec.type] ?? [undefined, '', 'A record the specification doesn’t list.'];
        const locked = book.encrypted && !CLEAR.has(rec.type);
        // Out of room for fields: each record is still named, and past twice that, they're one.
        if (!budget.open) {
            const siblings = top?.fields ?? this.fields;
            const last = siblings[siblings.length - 1];
            if (budget.left < -40_000 && last?.name === 'Not broken down') {
                last.length = this.after(rec) - last.offset;
                return;
            }
            budget.left--;
            this.add(
                budget.left < -40_000 ? notBrokenDown(rec.at, this.after(rec) - rec.at, 'More records') : field(name(rec.type), rec.at, this.after(rec) - rec.at, bytesLabel(rec.size), note, term)
            );
            return;
        }
        const header = [
            field('Record type', rec.at, 2, `${h(rec.type, 4)}${term ? `: ${term}` : ''}`, 'What the record is.', 'type', rec.type),
            field('Size', rec.at + 2, 2, bytesLabel(rec.size), 'How many bytes of the record follow.', 'size', rec.size),
        ];
        const says: { value?: string } = {};
        if (locked) for (const more of rec.more) this.continued(more, []);
        const body = locked ? [field('Encrypted', start, rec.size, bytesLabel(rec.size), 'Can’t be read without the password.')] : this.body(rec, says);
        // A record that holds one value: what the record is says what the value is.
        if (body.length === 1 && !body[0].note && !body[0].children) body[0] = { ...body[0], note };
        const f: Field = { ...field(name(rec.type), rec.at, 4 + rec.size, says.value || undefined, note, term), children: [...header, ...body].filter((x) => x.length > 0) };
        const known = f.children!.reduce((m, c) => Math.max(m, c.offset + c.length), rec.at);
        if (known < end)
            f.children!.push(
                body.length
                    ? field('The rest', known, end - known, bytesLabel(end - known), 'More of the record than this app reads: what a newer version of Excel adds, or bytes left over.')
                    : field('Contents', known, end - known, bytesLabel(end - known), 'What the record holds, as it is: this app doesn’t break it down.')
            );
        this.add(f);
        for (const more of this.pending.splice(0)) this.add(more);
        if (rec.type !== SST) budget.take(f);
    }

    private body(rec: Rec, says: { value?: string }): Field[] {
        const { data, book, budget } = this;
        const start = rec.at + 4;
        const end = start + rec.size;
        const art = rec.type === DRAWINGS || rec.type === DRAWING || rec.type === 237;
        if (rec.type === SST || (art && rec.more.length)) {
            const { bytes, parts } = joined(data, rec);
            const pictures: ArtPicture[] = [];
            const all = rec.type === SST ? (this.strings.get(rec) ?? []) : readOfficeArt(bytes, 0, bytes.length, budget, 0, pictures);
            this.keepPictures(bytes, pictures, (x) => {
                const part = parts.find((q) => x >= q.from && x < q.from + q.size) ?? parts[0];
                return part.at + x - part.from;
            });
            if (rec.type === SST) says.value = plural(book.strings.length, 'string');
            if (parts.length === 1) return all;
            for (const [i, more] of rec.more.entries()) this.continued(more, inPart(all, parts[i + 1]));
            return inPart(all, parts[0]);
        }
        if (art) {
            const pictures: ArtPicture[] = [];
            const fields = readOfficeArt(data, start, end, budget, 0, pictures);
            this.keepPictures(data, pictures, (x) => x);
            return fields;
        }
        const r = new RecordReader(data, start, end, book);
        if (rec.type === TXO) {
            says.value = this.objectText(r, rec);
            return clip(r.fields, end);
        }
        if (rec.type === 2150 && rec.size > 14) {
            r.future();
            r.u16('Options', 'fIsDrawing, fIsDrawingGroup, fContinue', { note: 'Whether it’s a drawing or the pictures drawings share, and whether it goes on from the last record.', hex: true });
            const pictures: ArtPicture[] = [];
            const fields = isOfficeArt(data, r.at) ? readOfficeArt(data, r.at, end, budget, 0, pictures) : [];
            this.keepPictures(data, pictures, (x) => x);
            return [...r.fields, ...fields];
        }
        const read = READERS[rec.type];
        const value = read?.(r, book);
        if (value) says.value = value;
        if (!read && rec.size >= 12 && rec.type >= 2048 && rec.type < 2304 && rec.type !== 2048) r.future(rec.type < 2146);
        for (const more of rec.more) this.continued(more, []);
        if (rec.type === 2198 && rec.size > 16) this.entries.push({ name: 'Theme.zip', at: start + 16, data: data.subarray(start + 16, end) });
        return clip(r.fields, end);
    }

    /** A CONTINUE record, with what it holds of the record before it. It's put after that one. */
    private continued(rec: Rec, inside: Field[]): void {
        const [term, title, note] = RECORDS[rec.type];
        const children = [
            field('Record type', rec.at, 2, `${h(rec.type, 4)}: ${term}`, 'What the record is.', 'type', rec.type),
            field('Size', rec.at + 2, 2, bytesLabel(rec.size), 'How many bytes of the record follow.', 'size', rec.size),
            ...inside,
        ];
        const known = children.reduce((m, c) => Math.max(m, c.offset + c.length), rec.at);
        if (known < rec.at + 4 + rec.size) children.push(field('Contents', known, rec.at + 4 + rec.size - known, bytesLabel(rec.at + 4 + rec.size - known), 'More of the record before it.'));
        this.pending.push({ ...field(title, rec.at, 4 + rec.size, bytesLabel(rec.size), note, term), children });
        this.budget.left -= 3;
    }
    /** A text box's text: its settings here, its characters in the first CONTINUE, and where its font changes in the last. */
    private objectText(r: RecordReader, rec: Rec): string {
        r.bits(
            'Options',
            'hAlignment to fSecretEdit',
            2,
            [
                [1, 3, 'Across', 'hAlignment', 'How the text is aligned, left to right.', { 1: 'Left', 2: 'Center', 3: 'Right', 4: 'Justified', 7: 'Distributed' }],
                [4, 3, 'Up and down', 'vAlignment', 'How the text is aligned, top to bottom.', { 1: 'Top', 2: 'Center', 3: 'Bottom', 4: 'Justified', 7: 'Distributed' }],
                [9, 1, 'Locked', 'fLockText', 'The text can’t be changed once the sheet is protected.'],
                [14, 1, 'Last line justified', 'fJustLast', 'The last line is spread out too.'],
                [15, 1, 'For a password', 'fSecretEdit', 'What’s typed shows as stars.'],
            ],
            'How the text box’s text is aligned, and whether it’s locked.'
        );
        r.pick('Turned', 'rot', 2, { 0: 'No', 1: 'Letters stacked', 2: '90° counterclockwise', 3: '90° clockwise' }, 'How the text is turned.');
        r.bytes('Reserved, or the control’s settings', 'reserved4, reserved5, controlInfo', 6, 'For a button or a check box, its shortcut key; otherwise zeros.');
        const count = r.u16('Characters', 'cchText', { note: 'How many characters the text has, in the Continue records after this.' });
        r.u16('Font changes’ size', 'cbRuns', { note: 'How many bytes the list of font changes takes, in the last Continue record.', show: bytesLabel });
        r.fontIndex('Font when empty', 'ifntEmpty', 'The font of an empty text box.');
        const link = r.room >= 2 ? r.u16('Linked cell’s size', 'fmla.cbFmla', { note: 'How many bytes follow for the cell the text comes from; 0 when it’s the text’s own.', show: bytesLabel }) : 0;
        if (link >= 6 && r.room >= 6) {
            const codes = r.u16('Formula’s size', 'fmla.cce', { note: 'How many bytes the formula’s codes take.', show: bytesLabel }) & 0x7fff;
            r.bytes('Unused', 'fmla.unused', 4, 'Ignored.');
            r.tokens('Linked cell', 'fmla.rgce', codes, { note: 'The cell the text comes from, as Excel’s codes for a formula.' });
        }
        if (r.room) r.rest('Padding', 'fmla.padding', 'Fills the record out.');
        let left = count;
        let text = '';
        for (const more of rec.more) {
            const c = new RecordReader(this.data, more.at + 4, more.at + 4 + more.size, this.book);
            if (left > 0) {
                const piece = c.chars('Characters', 'XLUnicodeStringNoCch', left);
                if (!piece) left = 0;
                left -= piece.length;
                text += piece;
            } else
                for (let i = 0; c.room >= 8 && i < 500; i++) {
                    if (c.room < 16)
                        c.group(
                            'End',
                            'lastRun',
                            () => {
                                c.u16('Characters', 'cchText', { note: 'How many characters the text has, again.' });
                                c.bytes('Unused', 'unused', 6, 'Ignored.');
                            },
                            'Where the list of font changes ends.'
                        );
                    else
                        c.group(
                            `Run ${n(i + 1)}`,
                            `rgTxoRuns[${i}]`,
                            () => {
                                textRun(c, 'formatRun', i);
                                c.bytes('Unused', 'unused', 4, 'Ignored.');
                            },
                            'Where the font changes in the text.'
                        );
                }
            this.continued(more, clip(c.fields, c.end));
        }
        return glimpse(text);
    }

    /** Pictures, as entries; `where` says where a place in `bytes` is in the stream. */
    private keepPictures(bytes: Uint8Array, pictures: ArtPicture[], where: (at: number) => number): void {
        for (const p of pictures) {
            if (this.entries.length >= 500) return;
            const data = unpackPicture(bytes, p);
            if (data) this.entries.push({ name: `Picture ${this.entries.filter((e) => e.name.startsWith('Picture')).length + 1}.${p.ext}`, at: where(p.from), data });
        }
    }
}

/** The sheets by name, with what's unusual about each. */
export function sheetList(sheets: readonly Pick<Sheet, 'name' | 'kind' | 'hidden'>[]): string {
    const say = (s: Pick<Sheet, 'name' | 'kind' | 'hidden'>) => {
        const about = [
            s.kind ? (SHEET_KINDS[s.kind] ?? 'unknown kind').replace(/^[A-DF-Z]/, (c) => c.toLowerCase()) : '',
            s.hidden === 2 ? 'hidden so only a macro can show it' : s.hidden ? 'hidden' : '',
        ].filter(Boolean);
        return `${s.name}${about.length ? ` (${about.join(', ')})` : ''}`;
    };
    const rest = sheets.slice(20);
    const hidden = rest.filter((s) => s.hidden);
    const past = hidden.length ? `, with ${hidden.slice(0, 20).map(say).join(', ')}${hidden.length > 20 ? ` and ${plural(hidden.length - 20, 'other hidden one')}` : ''}` : '';
    return `${n(sheets.length)}: ${sheets.slice(0, 20).map(say).join(', ')}${rest.length ? ` and ${n(rest.length)} more${past}` : ''}`;
}

/** What a workbook's summary says. */
export function workbookSummary({ version, book, formulas, names }: Workbook): [string, string][] {
    const summary: [string, string][] = [['Excel', version]];
    const { sheets } = book;
    if (sheets.length) summary.push(['Sheets', sheetList(sheets)]);
    summary.push(...hiddenParts(sheets.map((s) => ({ name: s.name, table: sheetTable(book, s) }))));
    if (book.user) summary.push(['Last user', book.user]);
    const others = book.books.filter((s) => !['This workbook', 'Add-ins’ functions', 'Not used'].includes(s) && !s.startsWith('Live data'));
    if (others.length) summary.push(['Uses', others.slice(0, 10).join(', ')]);
    if (formulas.count) summary.push(['Formulas', n(formulas.count)]);
    if (names.count) summary.push(['Names', n(names.count)]);
    return summary;
}

/** The sheets' cells, each sheet as a table with its rows' numbers and columns' letters; then the formulas, and the names. */
export function workbookPreviews({ book, formulas, names }: Workbook): { title: string; preview: Preview }[] {
    const sheets = book.sheets
        .filter((s) => s.cells.length)
        .slice(0, MOST_SHEETS)
        .map((s) => sheetTable(book, s).preview(s));
    return [...sheets, ...formulas.item(), ...names.item()];
}

const tables = new WeakMap<Sheet, SheetTable>();
function sheetTable(book: Book, sheet: Sheet): SheetTable {
    let table = tables.get(sheet);
    if (table) return table;
    table = new SheetTable();
    for (const row of sheet.hiddenRows) table.hideRow(row);
    for (const [from, to] of sheet.hiddenColumns) table.hideColumns(from, to);
    for (const c of sheet.cells) table.add(c.row, c.col, valueText(book, c.value, c.format));
    tables.set(sheet, table);
    return table;
}

/** Which rows and columns of its sheets are hidden, for the summary. */
export function hiddenParts(sheets: readonly { name: string; table: SheetTable }[]): [string, string][] {
    const some = sheets.flatMap(({ name, table }) => (table.hidden ? [`${name}: ${table.hidden}`] : []));
    return some.length ? [['Hidden rows and columns', `${some.slice(0, 10).join('; ')}${some.length > 10 ? `; and some on ${plural(some.length - 10, 'other sheet')}` : ''}`]] : [];
}

/** Rows or columns from the first to the last of each run: “rows 2 to 4, 7 and 9”. */
function runsText(what: string, runs: readonly [from: number, to: number][], show: (v: number) => string): string {
    if (!runs.length) return '';
    const said = runs.slice(0, MOST_RUNS).map(([a, b]) => (a === b ? show(a) : `${show(a)} to ${show(b)}`));
    if (runs.length > MOST_RUNS) said.push(`${n(runs.length - MOST_RUNS)} more places`);
    const last = said.pop()!;
    return `${what}${runs.length > 1 || runs[0][0] !== runs[0][1] ? 's' : ''} ${said.length ? `${said.join(', ')} and ` : ''}${last}`;
}
/** Runs of hidden rows or columns named one by one. */
const MOST_RUNS = 12;

/** A sheet's cells as a table, as far as is worth showing: its rows' numbers, and its columns' letters. */
export class SheetTable {
    private readonly rows = new Map<number, Record<string, string>>();
    private last = -1;
    /** Cells past what's shown. */
    private left = 0;
    private readonly hiddenRows = new Set<number>();
    /** Those of them that have something in them. */
    private readonly hiding = new Set<number>();
    private readonly hiddenColumns: [from: number, to: number][] = [];
    /** The last column with something in it, shown or not. */
    private widest = -1;

    /** Say so before adding the row's cells. */
    hideRow(row: number): void {
        this.hiddenRows.add(row);
    }
    hideColumns(from: number, to: number): void {
        if (from >= 0 && to >= from) this.hiddenColumns.push([from, to]);
    }

    /** A cell that's there, whether it's added or not. */
    has(row: number, col: number): void {
        if (this.hiddenRows.has(row)) this.hiding.add(row);
        this.widest = Math.max(this.widest, col);
    }

    /** The hidden columns among those with something in them: hiding the empty rest of a sheet is only tidy. */
    private columnRuns(): [from: number, to: number][] {
        const runs: [number, number][] = [];
        for (const [a, z] of [...this.hiddenColumns].sort((x, y) => x[0] - y[0])) {
            const to = Math.min(z, this.widest);
            const last = runs[runs.length - 1];
            if (last && a <= last[1] + 1) last[1] = Math.max(last[1], to);
            else if (a <= to) runs.push([a, to]);
        }
        return runs;
    }

    /** The hidden rows with something in them, and those between that are hidden too. */
    private rowRuns(): [from: number, to: number][] {
        const runs: [number, number][] = [];
        for (const row of [...this.hiding].sort((a, b) => a - b)) {
            const last = runs[runs.length - 1];
            let next = last ? last[1] + 1 : row;
            while (next < row && this.hiddenRows.has(next)) next++;
            if (last && next === row) last[1] = row;
            else runs.push([row, row]);
        }
        return runs;
    }

    /** Which columns and rows are hidden, in words; empty when none are. */
    get hidden(): string {
        return [runsText('column', this.columnRuns(), columnName), runsText('row', this.rowRuns(), (v) => n(v + 1))].filter(Boolean).join(', and ');
    }

    /** Whether it has a cell. */
    get any(): boolean {
        return this.last >= 0 || this.left > 0;
    }

    /** False when the cell is past what's shown. */
    fits(row: number, col: number): boolean {
        return col < MOST_COLUMNS && (this.rows.size < MOST_ROWS || this.rows.has(row));
    }

    add(row: number, col: number, text: string): void {
        this.has(row, col);
        if (!this.fits(row, col)) {
            this.left++;
            return;
        }
        const cells = this.rows.get(row) ?? { row: n(row + 1) };
        cells[`c${col}`] = glimpse(text, 200);
        this.rows.set(row, cells);
        this.last = Math.max(this.last, col);
    }

    preview(sheet: Pick<Sheet, 'name' | 'kind' | 'hidden'>): { title: string; preview: Preview } {
        const runs = this.columnRuns();
        const { hidden } = this;
        const note = [
            sheet.hidden === 2
                ? 'Excel hides this sheet, and doesn’t offer to show it: only a macro or its Visual Basic editor can.'
                : sheet.hidden
                  ? 'Excel hides this sheet: it can be shown from the menu on the sheets’ tabs.'
                  : '',
            hidden ? `Hidden in Excel, and marked here: ${hidden}.` : '',
        ].filter(Boolean);
        const past = this.left ? `, without ${plural(this.left, 'cell')} past its first ${n(MOST_ROWS)} rows and ${n(MOST_COLUMNS)} columns` : '';
        return {
            title: `Sheet: ${sheet.name}${sheet.kind === 1 ? ' (Excel 4.0 macros)' : ''}${sheet.hidden ? ' (hidden)' : ''}${past}`,
            preview: {
                kind: 'table',
                sheet: true,
                columns: [
                    { key: 'row', label: 'Row', numeric: true },
                    ...Array.from({ length: this.last + 1 }, (_, i) => ({ key: `c${i}`, label: columnName(i), ...(runs.some(([a, z]) => i >= a && i <= z) ? { hidden: true } : {}) })),
                ],
                groups: [sheet.name],
                rows: [...this.rows].sort((a, b) => a[0] - b[0]).map(([row, cells]) => ({ group: sheet.name, cells, ...(this.hiddenRows.has(row) ? { hidden: true } : {}) })),
                ...(note.length ? { note: note.join(' ') } : {}),
            },
        };
    }
}

export const workbookEntries = (w: Workbook, offset: (at: number) => number, prefix: string): Entry[] =>
    w.entries.map((e) => ({ name: e.name, label: `${prefix}${e.name}`, offset: offset(e.at), size: e.data.length, data: e.data }));
