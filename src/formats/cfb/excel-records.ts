import { CHARSET_NAMES } from '../charsets';
import { bytesLabel, hex } from '../../core/bytes';
import { type BitPart, bitsOf, glimpse, h, n, numberText, plural, quoted } from '../../core/field-reader';
import { type Book, booleanOrError, cellName, type Cell, colorText, ERRORS, fontName, formatName, type RecordReader, rkNumber, type Value, valueText } from './excel-book';
import { CHART_READERS } from './excel-charts';
import { characters, choice, inches, nothing, number, passwordCheck, PATTERNS, points, READING, type RecordFields, rotation, rounded, TURNED, yes } from './excel-readers';
import { encryptionHeader } from './crypto-header';
import { columnName } from './office-art';

/**
 * What's in each kind of record of an Excel workbook, value by value, for those that real workbooks have ([MS-XLS] 2.4).
 * A record without a reader here is named and explained, its contents left whole.
 *
 * Excel 5.0's and 95's records, which [MS-XLS] doesn't cover, differ where text and wider rows came in with Excel 97:
 * how is as OpenOffice.org's documentation of the format has it (facts only), checked against the xlrd library.
 */

export const ALIGN: Record<number, string> = { 0: 'As usual', 1: 'Left', 2: 'Center', 3: 'Right', 4: 'Filled', 5: 'Justified', 6: 'Centered across the selection', 7: 'Distributed' };
export const ALIGN_DOWN: Record<number, string> = { 0: 'Top', 1: 'Center', 2: 'Bottom', 3: 'Justified', 4: 'Distributed' };
// prettier-ignore
export const BORDERS: Record<number, string> = {
    0: 'None', 1: 'Thin', 2: 'Medium', 3: 'Dashed', 4: 'Dotted', 5: 'Thick', 6: 'Double', 7: 'Hairline', 8: 'Medium dashed', 9: 'Dash-dot', 10: 'Medium dash-dot', 11: 'Dash-dot-dot',
    12: 'Medium dash-dot-dot', 13: 'Slanted dash-dot',
};
const EXCELS: Record<number, string> = { 0: 'Excel 97', 1: 'Excel 2000', 2: 'Excel 2002', 3: 'Excel 2003', 4: 'Excel 2007', 6: 'Excel 2010', 7: 'Excel 2013 or later' };
const PARTS: Record<number, string> = { 5: 'The workbook’s settings', 6: 'Visual Basic module', 16: 'Sheet', 32: 'Chart', 64: 'Macro sheet', 256: 'Workspace' };
export const SHEET_KINDS: Record<number, string> = { 0: 'Worksheet', 1: 'Excel 4.0 macro sheet', 2: 'Chart', 6: 'Visual Basic module' };
export const HIDDEN: Record<number, string> = { 0: 'Shown', 1: 'Hidden', 2: 'Hidden, and only a macro can show it' };
export const PANES: Record<number, string> = { 0: 'Bottom right', 1: 'Top right', 2: 'Bottom left', 3: 'Top left, or the only one' };
// prettier-ignore
/** Names Excel gives a meaning, kept as one character: its place here. */
// prettier-ignore
export const BUILT_IN_NAMES = [
    'Consolidate_Area', 'Auto_Open', 'Auto_Close', 'Extract', 'Database', 'Criteria', 'Print_Area', 'Print_Titles', 'Recorder', 'Data_Form', 'Auto_Activate', 'Auto_Deactivate', 'Sheet_Title',
    '_FilterDatabase',
];
const STYLES = ['Normal', 'Row outline', 'Column outline', 'Comma', 'Currency', 'Percent', 'Comma, no decimals', 'Currency, no decimals', 'Link', 'Followed link'];
// prettier-ignore
export const PAPERS: Record<number, string> = {
    0: 'The printer’s own', 1: 'US Letter', 3: 'US Tabloid', 4: 'US Ledger', 5: 'US Legal', 6: 'US Statement', 7: 'US Executive', 8: 'A3', 9: 'A4', 11: 'A5', 12: 'B4 (JIS)', 13: 'B5 (JIS)', 14: 'Folio',
    15: 'Quarto', 16: '10 × 14 in', 17: '11 × 17 in', 18: 'US Note', 20: 'US Envelope #10', 27: 'Envelope DL', 28: 'Envelope C5', 42: 'B4 (ISO)', 70: 'A6',
};
/** Countries by telephone code. */
// prettier-ignore
const COUNTRIES: Record<number, string> = {
    1: 'United States', 2: 'Canada', 7: 'Russia', 20: 'Egypt', 30: 'Greece', 31: 'Netherlands', 32: 'Belgium', 33: 'France', 34: 'Spain', 36: 'Hungary', 39: 'Italy', 41: 'Switzerland', 43: 'Austria',
    44: 'United Kingdom', 45: 'Denmark', 46: 'Sweden', 47: 'Norway', 48: 'Poland', 49: 'Germany', 52: 'Mexico', 55: 'Brazil', 61: 'Australia', 64: 'New Zealand', 66: 'Thailand', 81: 'Japan',
    82: 'South Korea', 84: 'Vietnam', 86: 'China', 90: 'Turkey', 213: 'Algeria', 351: 'Portugal', 354: 'Iceland', 358: 'Finland', 420: 'Czechia', 886: 'Taiwan', 966: 'Saudi Arabia', 972: 'Israel',
    981: 'Iran',
};
export const COMPARED: Record<number, string> = {
    1: 'Between',
    2: 'Not between',
    3: 'Equal to',
    4: 'Not equal to',
    5: 'Greater than',
    6: 'Less than',
    7: 'Greater than or equal to',
    8: 'Less than or equal to',
};
export const RK_NOTE = 'A number in 4 bytes: 2 bits say whether it’s a whole number and whether it was multiplied by 100, and 30 hold it.';
export const HEADER_NOTE = 'Codes: &L, &C and &R start the left, center and right parts; &P is the page number, &D the date, &F the file’s name.';
const lower = (s: string) => s.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase());

/** One cell: its place, its format, and what `read` finds in it. */
function cell(r: RecordReader, book: Book, read: () => Value): string {
    const c = r.cell();
    const text = valueText(book, read(), c.format);
    return `${cellName(c.row, c.col)}${text ? `: ${glimpse(text)}` : ''}`;
}

const margin: RecordFields = (r) => inches(r.f64('Margin', 'num', { note: 'In inches.', show: inches }));
const pageText: RecordFields = (r, book) => (r.room ? glimpse(r.text('Text', 'ast', book.biff8 ? 2 : 1, HEADER_NOTE)) : 'None');

const breaks =
    (rows: boolean): RecordFields =>
    (r, book) => {
        const count = r.u16('Breaks', 'cbrk', { note: 'How many page breaks follow.' });
        const size = book.biff8 ? 6 : 2;
        for (let i = 0; i < count && r.room >= size && i < 1000; i++)
            r.group(`Break ${n(i + 1)}`, rows ? 'HorzBrk' : 'VertBrk', () => {
                const at = r.u16(rows ? 'Row' : 'Column', rows ? 'row' : 'col', { note: `The first ${rows ? 'row' : 'column'} after the break.`, show: rows ? (v) => n(v + 1) : columnName });
                if (size === 6) {
                    r.u16('From', rows ? 'colStart' : 'rowStart', { note: 'Where the break starts, counting from 0.' });
                    r.u16('To', rows ? 'colEnd' : 'rowEnd', { note: 'Where the break ends, counting from 0.' });
                }
                return `Before ${rows ? `row ${n(at + 1)}` : `column ${columnName(at)}`}`;
            });
        return plural(count, 'page break');
    };

const BOF_HISTORY: BitPart[] = [
    [0, 1, 'Last saved on Windows', 'fWin', 'Whether Excel for Windows saved it last.'],
    [1, 1, 'Last saved on a RISC computer', 'fRisc', 'Whether the computer that saved it last had a RISC processor.'],
    [2, 1, 'Last saved by a beta', 'fBeta', 'Whether a test version of Excel saved it last.'],
    [3, 1, 'Ever saved on Windows', 'fWinAny', 'Whether Excel for Windows ever saved it.'],
    [4, 1, 'Ever saved on a Mac', 'fMacAny', 'Whether Excel for the Mac ever saved it.'],
    [5, 1, 'Ever saved by a beta', 'fBetaAny', 'Whether a test version of Excel ever saved it.'],
    [6, 2, 'Unused', 'unused1', 'Ignored.'],
    [8, 1, 'Ever saved on a RISC computer', 'fRiscAny', 'Whether a computer with a RISC processor ever saved it.'],
    [9, 1, 'Ran out of memory', 'fOOM', 'Whether Excel ran out of memory with it.'],
    [10, 1, 'Ran out of memory drawing', 'fGlJmp', 'Whether Excel ran out of memory while drawing it.'],
    [13, 1, 'Reached the font limit', 'fFontLimit', 'Whether it had more than 255 fonts.'],
    [14, 4, 'Newest Excel that saved it', 'verXLHigh', 'The newest version of Excel that ever saved it.', EXCELS],
];

/** What a formula gave: a number, or 0xFFFF in the last 2 bytes and a value of another kind. */
function formulaValue(r: RecordReader): Value {
    if (r.u16At(r.at + 6) !== 0xffff) return { kind: 'number', v: r.f64('Value', 'val', { note: 'What the formula gave when the file was saved, as a 64-bit floating-point number.' }) };
    const kind = r.u8At(r.at);
    const x = r.u8At(r.at + 2);
    const value: Value = kind === 1 ? { kind: 'boolean', v: !!x } : kind === 2 ? { kind: 'error', v: ERRORS[x] ?? `Error ${n(x)}` } : { kind: 'text', v: '' };
    const said = kind === 1 ? (x ? 'TRUE' : 'FALSE') : kind === 2 ? (ERRORS[x] ?? `Error ${n(x)}`) : kind === 3 ? 'Empty text' : 'Text, in the next record';
    r.group(
        'Value',
        'val',
        () => {
            r.pick('Kind', 'val.byte1', 1, { 0: 'Text', 1: 'True or false', 2: 'Error', 3: 'Empty text' }, 'What kind of value it is. Text is in the record after this one.');
            r.u8('Unused', 'val.byte2', { note: 'Ignored.' });
            r.u8('True, false or error', 'val.byte3', { note: 'The value, when it’s one of those.', show: () => (kind === 1 || kind === 2 ? said : 'None') });
            r.bytes('Unused', 'val.byte4 to byte6', 3, 'Ignored.');
            r.u16('Not a number', 'val.fExprO', { note: '0xFFFF says the value isn’t a number.', hex: true });
            return said;
        },
        'What the formula gave when the file was saved.'
    );
    return value;
}

/** Records of a cell with a formula. Excel 3.0 and 4.0 gave it other numbers, which some programs write in newer workbooks too. */
export const CELL_FORMULAS = new Set([6, 518, 1030]);

/** The cells in a record, when it's one of those that hold cells. */
export function cellsOf(type: number, r: RecordReader, book: Book): Cell[] {
    const at = r.at;
    const row = r.u16At(at);
    const col = r.u16At(at + 2);
    const format = r.u16At(at + 4);
    const one = (value: Value): Cell[] => (r.room >= 6 || r.at > at ? [{ row, col, format, value }] : []);
    switch (type) {
        case 6:
        case 518:
        case 1030:
            r.at += 6;
            return one(formulaValue(r));
        case 253:
            return one({ kind: 'text', v: book.strings[r.u32At(at + 6)] ?? '' });
        case 515:
            return one({ kind: 'number', v: r.f64At(at + 6) });
        case 638:
            return one({ kind: 'number', v: rkNumber(r.u32At(at + 6)) });
        case 516:
            r.at += 6;
            return one({ kind: 'text', v: r.text('', '', 2) });
        case 517:
            return one(booleanOrError(r.u8At(at + 6), r.u8At(at + 7)));
        case 189: {
            const out: Cell[] = [];
            for (let p = at + 4, i = 0; p + 8 <= r.end; p += 6, i++) out.push({ row, col: col + i, format: r.u16At(p), value: { kind: 'number', v: rkNumber(r.u32At(p + 2)) } });
            return out;
        }
    }
    return [];
}

const CHANGED: BitPart[] = [
    [2, 1, 'Its own number format', 'fAtrNum', 'Whether it keeps a number format of its own, or its style’s.'],
    [3, 1, 'Its own font', 'fAtrFnt', 'Whether it keeps a font of its own, or its style’s.'],
    [4, 1, 'Its own alignment', 'fAtrAlc', 'Whether it keeps an alignment of its own, or its style’s.'],
    [5, 1, 'Its own borders', 'fAtrBdr', 'Whether it keeps borders of its own, or its style’s.'],
    [6, 1, 'Its own fill', 'fAtrPat', 'Whether it keeps a fill of its own, or its style’s.'],
    [7, 1, 'Its own protection', 'fAtrProt', 'Whether it keeps protection of its own, or its style’s.'],
];
const ALIGNMENT: BitPart[] = [
    [0, 3, 'Across', 'alc', 'How the contents are aligned, left to right. As usual, numbers go right and text left.', ALIGN],
    [3, 1, 'Wrapped', 'fWrap', 'Long text goes on in lines below.'],
    [4, 3, 'Up and down', 'alcV', 'How the contents are aligned, top to bottom.', ALIGN_DOWN],
    [7, 1, 'Last line justified', 'fJustLast', 'The last line is spread out too.'],
];
const alignmentText = (v: number) => `${ALIGN[v & 7]}, ${(ALIGN_DOWN[(v >>> 4) & 7] ?? 'unknown').toLowerCase()}`;
const line = (shift: number, width: number, name: string, term: string): BitPart => [shift, width, name, term, 'The kind of line, if any.', BORDERS];

const cellFormat: RecordFields = (r, book) => {
    const color = (shift: number, name: string, term: string): BitPart => [shift, 7, name, term, 'A color, by its place in the palette.', (v) => colorText(book, v)];
    const font = r.fontIndex('Font', 'ifnt', 'Which of the workbook’s fonts it uses. Number 4 is skipped.');
    const format = r.u16('Number format', 'ifmt', { note: 'How numbers are shown. Numbers under 164 are Excel’s own formats.', show: (v) => `${n(v)}: ${formatName(book, v)}` });
    const flags = r.bits(
        'Protection and parent',
        'fLocked to ixfParent',
        2,
        [
            [0, 1, 'Locked', 'fLocked', 'The cell can’t be changed once the sheet is protected.'],
            [1, 1, 'Formula hidden', 'fHidden', 'The formula isn’t shown once the sheet is protected.'],
            [2, 1, 'For a cell style', 'fStyle', 'It’s the formatting of a named style, not of cells.'],
            [3, 1, 'Lotus 1-2-3 prefixes', 'f123Prefix', 'Text starts with a mark for its alignment, as in Lotus 1-2-3.'],
            [4, 12, 'Style’s format', 'ixfParent', 'The cell style’s format it follows, by its place among the formats; 4,095 for a style itself.', (v) => (v === 4095 ? 'None' : n(v))],
        ],
        'What protection does to the cell, and the style it follows.'
    );
    const style = !!(flags & 4);
    const says = [`${style ? 'For a style: ' : ''}${formatName(book, format)}`, fontName(book, font)];
    if (book.biff8) {
        r.bits('Alignment', 'alc, fWrap, alcV, fJustLast', 1, ALIGNMENT, 'Where the contents are in the cell.', alignmentText);
        r.u8('Turned', 'trot', { note: 'Degrees the text is turned: up to 90 counterclockwise, 91 to 180 clockwise, 255 for letters stacked.', show: rotation });
        r.bits(
            'Indent',
            'cIndent, fShrinkToFit, iReadOrder',
            1,
            [
                [0, 4, 'Indent', 'cIndent', 'How far the contents are moved in.'],
                [4, 1, 'Shrunk to fit', 'fShrinkToFit', 'Text is made smaller until it fits.'],
                [6, 2, 'Reading order', 'iReadOrder', 'Which way the text reads.', READING],
            ],
            'How far the contents are moved in, and which way they read.',
            (v) => n(v & 15)
        );
        if (style) r.u8('Unused', 'unused', { note: 'Only cells’ formats use it, to say which parts are their own.' });
        else r.bits('Its own parts', 'fAtrNum to fAtrProt', 1, CHANGED, 'Which parts of its formatting are its own, not its style’s.');
        r.bits(
            'Borders',
            'dgLeft to grbitDiag',
            4,
            [
                line(0, 4, 'Left', 'dgLeft'),
                line(4, 4, 'Right', 'dgRight'),
                line(8, 4, 'Top', 'dgTop'),
                line(12, 4, 'Bottom', 'dgBottom'),
                color(16, 'Left’s color', 'icvLeft'),
                color(23, 'Right’s color', 'icvRight'),
                [30, 2, 'Diagonals', 'grbitDiag', 'Which diagonal lines cross the cell.', { 0: 'None', 1: 'Down', 2: 'Up', 3: 'Both' }],
            ],
            'The lines around the cell, and the colors of those at its sides.',
            bordersText
        );
        const more = r.bits(
            'More colors, and pattern',
            'icvTop to fls',
            4,
            [
                color(0, 'Top’s color', 'icvTop'),
                color(7, 'Bottom’s color', 'icvBottom'),
                color(14, 'Diagonals’ color', 'icvDiag'),
                line(21, 4, 'Diagonals', 'dgDiag'),
                [25, 1, 'Has additions', 'fHasXFExt', 'Whether an XFExt record adds to it.'],
                [26, 6, 'Pattern', 'fls', 'The pattern the cell is filled with.', PATTERNS],
            ],
            'The other borders’ colors, and the pattern that fills the cell.',
            (v) => PATTERNS[v >>> 26] ?? n(v >>> 26)
        );
        const fill = r.bits(
            'Fill colors',
            'icvFore, icvBack, fsxButton',
            2,
            [color(0, 'Pattern’s color', 'icvFore'), color(7, 'Color behind it', 'icvBack'), [14, 1, 'PivotTable button', 'fsxButton', 'The cell is a PivotTable’s button.']],
            'The colors of the pattern. A solid one shows only the first.',
            (v) => (more >>> 26 ? colorText(book, v & 127) : 'None')
        );
        if (more >>> 26) says.push(`filled ${lower(colorText(book, fill & 127))}`);
        return says.join(', ');
    }
    r.bits(
        'Alignment',
        'alc to fAtrProt',
        2,
        [...ALIGNMENT, [8, 2, 'Turned', 'ori', 'How the text is turned.', TURNED], ...CHANGED.map(([shift, width, ...rest]): BitPart => [shift + 8, width, ...rest])],
        'Where the contents are in the cell, and which parts of its formatting are its own, not its style’s.',
        alignmentText
    );
    r.bits(
        'Fill colors',
        'icvFore, icvBack, fsxButton',
        2,
        [color(0, 'Pattern’s color', 'icvFore'), color(7, 'Color behind it', 'icvBack'), [14, 1, 'PivotTable button', 'fsxButton', 'The cell is a PivotTable’s button.']],
        'The colors of the pattern. A solid one shows only the first.'
    );
    r.bits(
        'Pattern and bottom border',
        'fls, dgBottom, icvBottom',
        2,
        [[0, 6, 'Pattern', 'fls', 'The pattern the cell is filled with.', PATTERNS], line(6, 3, 'Bottom', 'dgBottom'), color(9, 'Bottom’s color', 'icvBottom')],
        'The pattern that fills the cell, and the line at its bottom.'
    );
    r.bits(
        'Top, left and right borders',
        'dgTop, dgLeft, dgRight, icvTop',
        2,
        [line(0, 3, 'Top', 'dgTop'), line(3, 3, 'Left', 'dgLeft'), line(6, 3, 'Right', 'dgRight'), color(9, 'Top’s color', 'icvTop')],
        'The lines at the cell’s other sides, and the top one’s color.'
    );
    r.bits('Side borders’ colors', 'icvLeft, icvRight', 2, [color(0, 'Left’s color', 'icvLeft'), color(7, 'Right’s color', 'icvRight')], 'The colors of the lines at the cell’s left and right.');
    return says.join(', ');
};

function bordersText(v: number): string {
    const set = ['left', 'right', 'top', 'bottom'].flatMap((side, i) => (bitsOf(v, i * 4, 4) ? [`${side} ${(BORDERS[bitsOf(v, i * 4, 4)] ?? 'unknown').toLowerCase()}`] : []));
    return set.length ? set.join(', ') : 'None';
}

/** What Excel writes for a drive (1), the same drive (2), a folder's end (3) and a folder up (4) in a path. */
const [VOLUME, SAME_VOLUME, FOLDER, UP] = ['\x01', '\x02', '\x03', '\x04'];
/** A path to another workbook, without Excel's codes. */
export function virtualPath(s: string): string {
    let out = '';
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        // The first 1 only says it's a path. After it, a 1 comes before a drive's letter, or "@" for a server.
        if (c === VOLUME && i > 0) out += s[++i] === '@' ? '\\\\' : `${s[i] ?? ''}:\\`;
        else if (c === SAME_VOLUME || c === FOLDER) out += '\\';
        else if (c === UP) out += '..\\';
        else if (c >= ' ') out += c;
    }
    return out;
}
/** Whether it's data from another running program (DDE, or OLE): the program's name, a 3, and the topic. */
export const isLiveData = (s: string) => s.length > 0 && s[0] >= ' ' && s.includes(FOLDER);
export const liveData = (s: string) => {
    const [program, ...topic] = s.split(FOLDER);
    return { program, topic: topic.join('\\') };
};

/** A link (a "Hyperlink Object", [MS-OSHARED] 2.3.7.1): what it says and where it goes. */
function hyperlink(r: RecordReader): string {
    const long = (name: string, term: string, note?: string) => {
        let s = '';
        r.group(
            name,
            term,
            () => {
                const count = r.u32('Length', 'length', { note: 'How many characters it has, counting the zero at its end.' });
                s = r.utf16('Characters', 'string', Math.min(count, r.room >> 1), 'The characters, in UTF-16.').replace(/\0.*$/s, '');
                return glimpse(s) || '(empty)';
            },
            note
        );
        return s;
    };
    r.u32('Version', 'streamVersion', { note: 'Always 2.' });
    // The hyperlink object's fields are named as [MS-OSHARED] names them.
    const flags = r.bits(
        'What it has',
        'hlstmfHasMoniker to hlstmfMonikerSavedAsStr',
        4,
        [
            [0, 1, 'An address', 'hlstmfHasMoniker', 'It leads to a file or a web page.'],
            [1, 1, 'A full address', 'hlstmfIsAbsolute', 'The address is whole, not relative to this file.'],
            [2, 1, 'Text given by hand', 'hlstmfSiteGaveDisplayName', 'What the link says was typed in.'],
            [3, 1, 'A place in the file', 'hlstmfHasLocationStr', 'It leads to a cell or a name.'],
            [4, 1, 'Text', 'hlstmfHasDisplayName', 'What the link says is kept.'],
            [5, 1, 'An ID', 'hlstmfHasGUID', 'A GUID is kept.'],
            [6, 1, 'A time', 'hlstmfHasCreationTime', 'When it was made is kept.'],
            [7, 1, 'A window', 'hlstmfHasFrameName', 'Which window or frame it opens in is kept.'],
            [8, 1, 'Address as text', 'hlstmfMonikerSavedAsStr', 'The address is kept as text, not as an object.'],
        ],
        'Which parts the link has.'
    );
    if (flags & 0x10) long('Text', 'displayName', 'What the link says.');
    if (flags & 0x80) long('Window', 'targetFrameName', 'Which window or frame it opens in.');
    let to = '';
    if (flags & 1) {
        const kind = flags & 0x100 ? '' : r.guid('Address’s kind', 'oleMoniker.monikerClsid', 'The COM class of what follows: a web address, or a file’s path.');
        if (flags & 0x100) to = long('Address', 'moniker', 'Where it leads.');
        else if (kind.startsWith('{79EAC9E0')) {
            const size = r.u32('Address’s size', 'oleMoniker.data.length', { note: 'How many bytes the address takes, with the zero at its end.', show: bytesLabel });
            to = r.utf16('Address', 'oleMoniker.data.url', Math.min(size, r.room) >> 1, 'Where it leads.').replace(/\0.*$/s, '');
        } else if (kind.startsWith('{00000303')) {
            r.u16('Folders up', 'oleMoniker.data.cAnti', { note: 'How many folders above this file’s the path starts.' });
            const size = r.u32('Short path’s size', 'oleMoniker.data.ansiLength', { note: 'How many bytes the short path takes, with the zero at its end.', show: bytesLabel });
            to = r.fixed('Short path', 'oleMoniker.data.ansiPath', Math.min(size, r.room), 'The file it leads to.');
            r.u16('Server’s part', 'oleMoniker.data.endServer', { note: 'How much of the path names the server; 0xFFFF for none.', hex: true });
            r.u16('Version', 'oleMoniker.data.versionNumber', { note: 'Always 0xDEAD.', hex: true });
            r.bytes('Reserved', 'oleMoniker.data.reserved1, reserved2', 20, 'Always zeros.');
            if (r.u32('Full path’s part', 'oleMoniker.data.cbUnicodePathSize', { note: 'How many bytes the Unicode path takes, with its size; 0 when the short one says it all.', show: bytesLabel })) {
                const bytes = r.u32('Full path’s size', 'oleMoniker.data.cbUnicodePathBytes', { note: 'How many bytes the path in Unicode takes.', show: bytesLabel });
                r.u16('Key', 'oleMoniker.data.usKeyValue', { note: 'Always 3.' });
                to = r.utf16('Full path', 'oleMoniker.data.unicodePath', Math.min(bytes, r.room) >> 1, 'The file it leads to, in Unicode.');
            }
        }
    }
    const place = flags & 8 && r.room >= 4 ? long('Place in the file', 'location', 'The cell or name it leads to.') : '';
    if (flags & 0x20 && r.room) r.guid('ID', 'guid', 'An ID for the link.');
    return [to, place].filter(Boolean).join('#');
}

// prettier-ignore
const OBJECTS: Record<number, string> = {
    0: 'Group', 1: 'Line', 2: 'Rectangle', 3: 'Oval', 4: 'Arc', 5: 'Chart', 6: 'Text', 7: 'Button', 8: 'Picture', 9: 'Polygon', 11: 'Check box', 12: 'Radio button', 13: 'Edit box', 14: 'Label',
    15: 'Dialog box', 16: 'Spin control', 17: 'Scroll bar', 18: 'List', 19: 'Group box', 20: 'Drop-down list', 25: 'Comment', 30: 'Drawn shape',
};
const OBJECT_PARTS: Record<number, [term: string, name: string, note: string]> = {
    4: ['FtMacro', 'Macro', 'The macro that runs when it’s clicked.'],
    6: ['FtGmo', 'Group', 'Says it’s a group. What’s in it is ignored.'],
    7: ['FtCf', 'Picture format', 'What format the picture has on the Clipboard.'],
    8: ['FtPioGrbit', 'Picture options', 'How the picture is shown, and whether it’s another program’s object.'],
    9: ['FtPictFmla', 'Where its data is', 'The object’s program, and the stream or range with its data.'],
    10: ['FtCbls', 'Check box', 'Ignored: kept for older versions.'],
    11: ['FtRbo', 'Radio button', 'Ignored: kept for older versions.'],
    12: ['FtSbs', 'Scroll bar', 'A scroll bar’s range and place.'],
    13: ['FtNts', 'Comment', 'The comment’s own ID, and whether it’s shared.'],
    14: ['FtSbsFmla', 'Linked cell', 'The cell the control’s value goes to.'],
    15: ['FtGboData', 'Group box', 'The group box’s shortcut key and look.'],
    16: ['FtEdoData', 'Edit box', 'What can be typed in the edit box.'],
    17: ['FtRboData', 'Radio button’s group', 'Its place among the radio buttons that go together.'],
    18: ['FtCblsData', 'Check box’s state', 'Whether it’s checked, and its look.'],
    19: ['FtLbsData', 'List', 'The list’s lines, and which are picked.'],
    20: ['FtCblsFmla', 'Linked cell', 'The cell the control’s value goes to.'],
    21: ['FtCmo', 'What it is', 'What kind of object it is, its number, and whether it’s locked.'],
};
/** The parts that are a formula: a macro's name, or cells. */
const FORMULAS = new Set([4, 14, 20]);
const PICTURE_OPTIONS: BitPart[] = [
    [0, 1, 'Keeps its shape', 'fAutoPict', 'Its height and width keep their proportion.'],
    [1, 1, 'Live data', 'fDde', 'Its data comes from another program by DDE.'],
    [2, 1, 'Drawn anew for printing', 'fPrintCalc', 'It’s brought up to date when it’s printed.'],
    [3, 1, 'Shown as an icon', 'fIcon', 'It’s shown as its program’s icon, not as what it holds.'],
    [4, 1, 'ActiveX control', 'fCtl', 'It’s an ActiveX control: a part of a program that runs in the sheet.'],
    [5, 1, 'Data in the Ctls stream', 'fPrstm', 'Its data is in the Ctls stream, not in a storage of its own.'],
    [7, 1, 'Camera', 'fCamera', 'It’s a picture of some cells.'],
    [8, 1, 'Usual size', 'fDefaultSize', 'Excel picks its size.'],
    [9, 1, 'Loads itself', 'fAutoLoad', 'Its program is started when the file is opened.'],
];

/** A formula of an object's, in `size` bytes up to `end`: its codes, and maybe a byte to make them even. */
function objectFormula(r: RecordReader, size: number, end: number, note: string, term = 'fmla'): string {
    const stop = Math.min(end, r.at + size);
    if (stop - r.at < 6) return '';
    const codes = r.u16('Formula’s size', `${term}.fmla.cce`, { note: 'How many bytes the formula’s codes take.', show: (v) => bytesLabel(v & 0x7fff) }) & 0x7fff;
    r.bytes('Unused', `${term}.fmla.unused`, 4, 'Ignored.');
    // Another program's object has a code here that only says so.
    if (r.u8At(r.at) === 2 && codes && r.at < stop) {
        r.bytesAs('Formula', `${term}.fmla.rgce`, Math.min(codes, stop - r.at), 'None', 'A code that stands for the object itself, in place of a formula.');
        return '';
    }
    const text = r.tokens('Formula', `${term}.fmla.rgce`, Math.min(codes, stop - r.at), { note, extra: r.end - stop });
    if (stop > r.at) r.bytes('Padding', `${term}.padding`, stop - r.at, 'Makes the size even.');
    return text;
}

/** What a picture shows ([MS-XLS] 2.5.150 FtPictFmla): cells or another program's data, by a formula; or an object, by its program's name and where its data is. */
function pictureSource(r: RecordReader, end: number, options: number): string | undefined {
    if (end < r.at + 2) return undefined;
    const size = r.u16('Source’s size', 'fmla.cbFmla', { note: 'How many bytes say what the picture shows.', show: bytesLabel });
    const stop = Math.min(end, r.at + size);
    const embedded = stop >= r.at + 7 && r.u8At(r.at + 6) === 2;
    const formula = objectFormula(r, size, end, 'What the picture shows: cells, or another program’s data.');
    if (!embedded) return formula || undefined;
    let program = '';
    if (stop >= r.at + 3) {
        r.u8('Kind', 'fmla.embedInfo.ttb', { note: 'Always 3.' });
        const count = r.u8('Program’s name, length', 'fmla.embedInfo.cbClass', { note: 'How many characters the name has.' });
        r.u8('Reserved', 'fmla.embedInfo.reserved', { note: 'Always 0.' });
        if (count && stop > r.at + 1)
            program = r.chars(
                'Program’s name',
                'fmla.embedInfo.strClass',
                Math.min(count, r.u8At(r.at) & 1 ? (stop - r.at - 1) >> 1 : stop - r.at - 1),
                'What Windows calls the program or control that made the object: it’s started to edit it.'
            );
    }
    if (stop > r.at) r.bytes('Padding', 'fmla.padding', stop - r.at, 'Makes the size even.');
    const inStream = !!(options & 0x20);
    if (end >= r.at + 4)
        r.u32(inStream ? 'Starts at' : 'Storage', 'lPosInCtlStm', {
            note: inStream ? 'Where the object’s data starts in the Ctls stream.' : 'The storage in this file with the object’s data: “MBD”, then this number.',
            show: inStream ? n : (v) => `MBD${hex(v, 8)}`,
        });
    if (inStream && end >= r.at + 4) r.u32('Data’s size', 'cbBufInCtlStm', { note: 'How much of the Ctls stream is its data.', show: bytesLabel });
    if (options & 0x10 && end >= r.at + 4) {
        const key = r.u32('License key’s size', 'key.cbKey', { note: 'How many bytes the license key takes; 0 for none.', show: bytesLabel });
        if (key && end > r.at) r.bytes('License key', 'key.keyBuf', Math.min(key, end - r.at), 'Shows the control that this file may use it.');
        for (const [name, term, note] of LINKS) {
            if (end < r.at + 2) break;
            const room = r.u16(`${name}, size`, `${term}.cbFmla`, { note: 'How many bytes the formula takes; 0 for none.', show: bytesLabel });
            objectFormula(r, room, end, note, term);
        }
    }
    return program || undefined;
}
const LINKS = [
    ['Linked cell', 'key.fmlaLinkedCell', 'The cell the control’s value goes to.'],
    ['List’s cells', 'key.fmlaListFillRange', 'The cells with the control’s list.'],
];

const object: RecordFields = (r, book) => {
    if (!book.biff8) return undefined;
    let says = '';
    let picture = 0;
    for (let i = 0; r.room >= 4 && i < 64; i++) {
        const type = r.u16At(r.at);
        const size = r.u16At(r.at + 2);
        if (type === 0) {
            r.rest('End', 'reserved', 'Zeros that end the object’s parts.');
            break;
        }
        const [term, name, note] = OBJECT_PARTS[type] ?? [undefined, `Part ${n(type)}`, 'A part this app doesn’t know.'];
        // A list's size isn't its real one, and it's always the last part.
        const end = type === 19 ? r.end : Math.min(r.end, r.at + 4 + size);
        r.group(
            name,
            term,
            () => {
                r.u16('Part', 'ft', { note: 'Which part of the object this is.' });
                r.u16('Size', FORMULAS.has(type) ? 'fmla.cbFmla' : 'cb', { note: 'How many bytes of the part follow.', show: bytesLabel });
                let value: string | undefined;
                if (type === 21 && size >= 18) {
                    const kind = r.u16('Kind of object', 'ot', { note: 'What kind of object it is.', show: (v) => OBJECTS[v] ?? `Unknown (${n(v)})` });
                    const id = r.u16('Number', 'id', { note: 'The object’s own number on this sheet: a comment names its box by it.' });
                    r.bits(
                        'Options',
                        'fLocked to fRecalcObjAlways',
                        2,
                        [
                            [0, 1, 'Locked', 'fLocked', 'It can’t be changed once the sheet is protected.'],
                            [2, 1, 'Usual size', 'fDefaultSize', 'Excel picks its size.'],
                            [3, 1, 'Published', 'fPublished', 'It’s a chart that’s published with the sheet.'],
                            [4, 1, 'Printed', 'fPrint', 'It’s printed with the sheet.'],
                            [5, 2, 'Unused', 'unused1, unused2', 'Ignored.'],
                            [7, 1, 'Disabled', 'fDisabled', 'It can’t be used.'],
                            [8, 1, 'Excel’s own', 'fUIObj', 'Excel put it there itself, such as a filter’s button.'],
                            [9, 1, 'Updated when opened', 'fRecalcObj', 'It’s brought up to date when the file is opened.'],
                            [10, 2, 'Unused', 'unused3, unused4', 'Ignored.'],
                            [12, 1, 'Always updated', 'fRecalcObjAlways', 'It’s brought up to date whenever its cells change.'],
                            [13, 3, 'Unused', 'unused5 to unused7', 'Ignored.'],
                        ],
                        'How the object behaves.'
                    );
                    r.bytes('Unused', 'unused8 to unused10', 12, 'Ignored.');
                    value = says = `${OBJECTS[kind] ?? `Kind ${n(kind)}`} ${n(id)}`;
                } else if (type === 13 && size >= 22) {
                    r.guid('ID', 'guid', 'The comment’s own ID.');
                    r.yes('Shared', 'fSharedNote', 2, 'Whether it’s among a shared workbook’s comments.');
                    r.bytes('Unused', 'unused', 4, 'Ignored.');
                } else if (type === 8) picture = r.bits('Options', 'fAutoPict to fAutoLoad', 2, PICTURE_OPTIONS, 'How the picture is shown and kept.');
                else if (type === 7) r.pick('Format', 'cf', 2, { 2: 'Enhanced metafile', 9: 'Bitmap', 0xffff: 'Not said' }, 'The kind of picture.');
                else if (FORMULAS.has(type) && size) {
                    value = objectFormula(r, size, end, note) || undefined;
                    if (type === 4 && value) says += `, runs ${value.slice(1)}`;
                } else if (type === 9) {
                    value = pictureSource(r, end, picture);
                    if (value) says += `, ${value}`;
                }
                if (end > r.at) r.bytes('Contents', undefined, end - r.at, 'What this part of the object holds, as it is: this app doesn’t break it down.');
                return value;
            },
            note
        );
        r.at = Math.max(end, r.at);
    }
    return says;
};

export const COLOR_KINDS: Record<number, string> = { 0: 'Automatic', 1: 'From the palette', 2: 'A color', 3: 'From the theme', 4: 'Not set' };
// In the order of [MS-XLS] 2.5.49 ColorTheme.
export const THEME_COLORS = ['Dark 1', 'Light 1', 'Dark 2', 'Light 2', 'Accent 1', 'Accent 2', 'Accent 3', 'Accent 4', 'Accent 5', 'Accent 6', 'Link', 'Followed link'];
export const FONT_SCHEMES = { 0: 'None', 1: 'Headings', 2: 'Body' };
// prettier-ignore
const FORMAT_ADDITIONS: Record<number, string> = {
    4: 'Fill color', 5: 'Second fill color', 6: 'Gradient', 7: 'Top border’s color', 8: 'Bottom border’s color', 9: 'Left border’s color', 10: 'Right border’s color', 11: 'Diagonals’ color',
    13: 'Text color', 14: 'Font scheme', 15: 'Indent',
};
// prettier-ignore
const STYLE_ADDITIONS: Record<number, string> = {
    0: 'Pattern', 1: 'Pattern’s color', 2: 'Color behind it', 3: 'Gradient', 4: 'Gradient’s color', 5: 'Text color', 6: 'Top border', 7: 'Bottom border', 8: 'Left border', 9: 'Right border',
    10: 'Diagonal border', 24: 'Font name', 25: 'Weight', 26: 'Underline', 27: 'Superscript or subscript', 28: 'Italic', 29: 'Struck through', 36: 'Font size', 37: 'Font scheme', 38: 'Number format',
};

/** What later versions add to a cell format, or to a style: each a kind, a size, then a value. */
export function additions(r: RecordReader, book: Book, count: number, style: boolean): string {
    const names: string[] = [];
    for (let i = 0; i < count && r.room >= 4; i++) {
        const type = r.u16At(r.at);
        const end = Math.min(r.end, r.at + Math.max(4, r.u16At(r.at + 2)));
        const name = (style ? STYLE_ADDITIONS : FORMAT_ADDITIONS)[type] ?? `Property ${n(type)}`;
        names.push(name);
        r.group(
            name,
            style ? 'XFProp' : 'ExtProp',
            () => {
                r.u16('Property', style ? 'xfPropType' : 'extType', { note: 'What it adds.' });
                r.u16('Size', 'cb', { note: 'How many bytes the property takes, with these 4.', show: bytesLabel });
                let value: string | undefined;
                if (!style && [4, 5, 7, 8, 9, 10, 11, 13].includes(type) && end - r.at >= 16) {
                    const how = r.pick('Kind of color', 'xclrType', 2, COLOR_KINDS, 'How the color is given: by itself, by its place in the palette, or from the theme.');
                    const tint = r.i16('Tint', 'nTintShade', { note: 'Lighter when it’s above 0, darker when below: 32,767 is white, -32,767 black.' });
                    const at = r.u32At(r.at);
                    const color =
                        how === 2
                            ? `#${[0, 1, 2]
                                  .map((k) =>
                                      r
                                          .u8At(r.at + k)
                                          .toString(16)
                                          .padStart(2, '0')
                                  )
                                  .join('')}`
                            : how === 3
                              ? (THEME_COLORS[at] ?? `Color ${n(at)}`)
                              : how === 1
                                ? colorText(book, at)
                                : 'Automatic';
                    r.u32('Color', 'xclrValue', { note: 'The color, its place in the palette, or its place in the theme.', show: () => color });
                    r.bytes('Unused', 'unused', 8, 'Ignored.');
                    value = `${color}${tint ? `, ${tint > 0 ? 'lighter' : 'darker'}` : ''}`;
                } else if (style && [1, 2, 5].includes(type) && end - r.at >= 8) {
                    r.bits(
                        'Kind of color',
                        'fValidRGBA, xclrType',
                        1,
                        [
                            [0, 1, 'Has a color', 'fValidRGBA', 'The last 4 bytes hold the color.'],
                            [1, 7, 'Kind', 'xclrType', 'How the color is given.', COLOR_KINDS],
                        ],
                        'Whether a color is kept, and how it’s given.'
                    );
                    r.u8('Which color', 'icv', { note: 'Its place in the palette or the theme.' });
                    r.i16('Tint', 'nTintShade', { note: 'Lighter when it’s above 0, darker when below.' });
                    value = r.color('Color', 'dwRgba', 'The color itself.');
                } else if (!style && type === 14 && end > r.at)
                    value = FONT_SCHEMES[r.pick('Font scheme', 'FontScheme', end - r.at >= 2 ? 2 : 1, FONT_SCHEMES, 'Which of the theme’s fonts it follows.') as 0];
                if (end > r.at) r.bytes('Value', style ? 'xfPropDataBlob' : 'extPropData', end - r.at, 'The value, as the kind of property has it.');
                return value;
            },
            'One of the format’s properties: its kind, its size, and its value.'
        );
        r.at = Math.max(r.at, end);
    }
    return names.length ? glimpse(names.join(', ')) : 'None';
}

export const CALCULATION: Record<number, string> = { 0: 'When asked', 1: 'As cells change', 2: 'As cells change, except data tables' };
export const INPUTS: Record<number, string> = { 0: 'Anything', 1: 'Whole numbers', 2: 'Numbers', 3: 'A list', 4: 'Dates', 5: 'Times', 6: 'Text of some length', 7: 'What a formula allows' };
const FEATURES: Record<number, string> = { 2: 'Protection options', 3: 'Errors to ignore', 4: 'Smart tags', 5: 'Tables' };
// prettier-ignore
const STILL_ALLOWED: BitPart[] = [
    [0, 1, 'Objects', 'iprotObjects', 'People may change shapes and other objects.'], [1, 1, 'Scenarios', 'iprotScenarios', 'People may change scenarios.'], [2, 1, 'Formatting cells', 'iprotFormatCells', 'People may format cells.'], [3, 1, 'Formatting columns', 'iprotFormatColumns', 'People may format columns.'],
    [4, 1, 'Formatting rows', 'iprotFormatRows', 'People may format rows.'], [5, 1, 'Putting in columns', 'iprotInsertColumns', 'People may put in columns.'], [6, 1, 'Putting in rows', 'iprotInsertRows', 'People may put in rows.'], [7, 1, 'Putting in links', 'iprotInsertHyperlinks', 'People may put in links.'],
    [8, 1, 'Deleting columns', 'iprotDeleteColumns', 'People may delete columns.'], [9, 1, 'Deleting rows', 'iprotDeleteRows', 'People may delete rows.'], [10, 1, 'Selecting locked cells', 'iprotSelLockedCells', 'People may select locked cells.'], [11, 1, 'Sorting', 'iprotSort', 'People may sort.'],
    [12, 1, 'Filtering', 'iprotAutoFilter', 'People may filter.'], [13, 1, 'Using PivotTables', 'iprotPivotTables', 'People may use PivotTables.'], [14, 1, 'Selecting unlocked cells', 'iprotSelUnlockedCells', 'People may select unlocked cells.'],
];

const cellFormula: RecordFields = (r, book) => {
    let said = '';
    const what = cell(r, book, () => {
        const v = formulaValue(r);
        r.bits(
            'Options',
            'fAlwaysCalc to fClearErrors',
            2,
            [
                [0, 1, 'Worked out next time', 'fAlwaysCalc', 'The formula is worked out again when the file is opened.'],
                [2, 1, 'Fills across', 'fFill', 'The cell’s alignment fills or centers across others.'],
                [3, 1, 'Shared', 'fShrFmla', 'It’s part of a formula that several cells share.'],
                [5, 1, 'Errors not checked', 'fClearErrors', 'Excel doesn’t mark problems it sees in the formula.'],
            ],
            'How the formula is worked out and kept.'
        );
        r.u32('Calculation cache', 'chn', { note: 'For Excel’s own use while it works formulas out.', hex: true });
        said = r.formula();
        return v.kind === 'text' ? { kind: 'text', v: 'text' } : v;
    });
    return `${what}, from ${said}`;
};

export const READERS: Record<number, RecordFields> = {
    ...CHART_READERS,
    6: cellFormula,
    518: cellFormula,
    1030: cellFormula,
    10: nothing,
    12: number('Iterations', 'cIter'),
    13: (r) => CALCULATION[r.i16('Mode', 'fAutoRecalc', { show: (v) => (v === -1 ? CALCULATION[2] : (CALCULATION[v] ?? n(v))) })] ?? CALCULATION[2],
    14: yes('Precision', 'fFullPrec', 'Full', 'As shown'),
    15: yes('Style', 'fRefA1', 'A1', 'R1C1'),
    16: (r) => numberText(r.f64('Least change', 'numDelta')),
    17: yes('Iteration', 'vfIter', 'On', 'Off'),
    18: yes('Protected', 'fLock'),
    19: passwordCheck('wPassword'),
    20: pageText,
    21: pageText,
    // Excel 5.0's and 95's: [MS-XLS] doesn't have it, nor a name for its field.
    22: (r) => n(r.u16('Links', undefined, { note: 'How many EXTERNSHEET records follow.' })),
    23: (r, book) => {
        if (!book.biff8) {
            // Its length leaves out the 3 that says it's one of this workbook's.
            const count = r.u8('Length', 'cch', { note: 'How many characters it has, without the 3 a sheet of this workbook starts with.' });
            return glimpse(virtualPath(r.chars('Sheet', 'rgch', count + (r.u8At(r.at) === 3 ? 1 : 0), 'The workbook and the sheet. A 3 at the start means a sheet of this workbook.')));
        }
        const count = r.u16('Sheets', 'cXTI', { note: 'How many follow.' });
        for (let i = 0; i < count && r.room >= 6 && i < 2000; i++)
            r.group(
                `Sheet reference ${n(i)}`,
                `rgXTI[${i}]`,
                () => {
                    const b = r.u16('Workbook', 'iSupBook', { note: 'Which of the SupBook records: this workbook, or another.', show: (v) => book.books[v] ?? n(v) });
                    const own = book.books[b] === 'This workbook';
                    const sheet = (v: number) => (v === -1 ? 'A deleted sheet' : v === -2 ? 'No sheet: the workbook' : ((own ? book.sheets[v]?.name : undefined) ?? `Sheet ${n(v + 1)}`));
                    const first = r.i16('First sheet', 'itabFirst', { note: 'Counting from 0.', show: sheet });
                    const last = r.i16('Last sheet', 'itabLast', { note: 'The same as the first, unless a formula covers several.', show: sheet });
                    return `${own ? '' : `${book.books[b] ?? n(b)}: `}${sheet(first)}${last !== first ? ` to ${sheet(last)}` : ''}`;
                },
                'Which workbook, and which of its sheets, a formula’s reference means.'
            );
        return plural(count, 'sheet');
    },
    24: (r, book) => {
        const flags = r.bits(
            'Kind of name',
            'fHidden to fWorkbookParam',
            2,
            [
                [0, 1, 'Hidden', 'fHidden', 'It isn’t listed among the workbook’s names.'],
                [1, 1, 'Macro function', 'fFunc', 'It names an Excel 4.0 macro that gives a value.'],
                [2, 1, 'Visual Basic macro', 'fOB', 'It names a macro in Visual Basic.'],
                [3, 1, 'Macro', 'fProc', 'It names a macro.'],
                [4, 1, 'Gives an array', 'fCalcExp', 'Its formula can give several values.'],
                [5, 1, 'Built in', 'fBuiltin', 'It’s one of Excel’s own names, kept as a number.'],
                [6, 6, 'Function category', 'fGrp', 'The category a macro function is listed in.'],
                [13, 1, 'Published', 'fPublished', 'It’s published to a server.'],
                [14, 1, 'Parameter', 'fWorkbookParam', 'It’s a parameter of the published workbook.'],
            ],
            'What kind of name it is, and whether it’s listed.'
        );
        r.u8('Shortcut key', 'chKey', { note: 'The letter that runs the macro with Ctrl; 0 for none.', show: (v) => (v ? String.fromCharCode(v) : 'None') });
        const count = r.u8('Name’s length', 'cch', { note: 'How many characters the name has.' });
        const size = r.u16('Formula’s size', 'cce', { show: bytesLabel, note: 'How many bytes the formula’s codes take.' });
        if (book.biff8) r.u16('Reserved', 'reserved3', { note: 'Always 0.' });
        else r.u16('Sheet among the links', 'ixals', { note: 'The sheet it belongs to, among the workbook’s links; 0 for the whole workbook.' });
        const sheet = r.u16('Sheet', 'itab', {
            note: 'The sheet it belongs to, counting from 1; 0 for the whole workbook.',
            show: (v) => (v ? (book.sheets[v - 1]?.name ?? n(v)) : 'The whole workbook'),
        });
        if (book.biff8) r.bytes('Reserved', 'reserved4 to reserved7', 4, 'Always zeros.');
        else r.bytes('Other texts’ lengths', 'cchCustMenu to cchStatusText', 4, 'How long its menu text, description, help topic and status text are, a byte each.');
        const stored = r.chars('Name', 'Name', count, flags & 0x20 ? 'One character, whose number says which of Excel’s own names it is.' : undefined);
        const name = flags & 0x20 ? (BUILT_IN_NAMES[stored.charCodeAt(0)] ?? `Built-in name ${stored.charCodeAt(0)}`) : stored;
        const is = r.tokens('What it stands for', 'rgce', size, { note: 'The cells, value or formula it stands for, as Excel’s codes.' });
        return `${name}${flags & 1 ? ' (hidden)' : ''}${sheet && book.sheets[sheet - 1] ? `, for ${book.sheets[sheet - 1].name}` : ''}${is ? `: ${is}` : ''}`;
    },
    25: yes('Locked', 'fLockWn'),
    26: breaks(false),
    27: breaks(true),
    28: (r, book) => {
        const row = r.row('Row', 'row');
        const col = r.column('Column', 'col');
        if (!book.biff8) {
            const size = r.u16('Length', 'cchTotal', { note: 'How many characters the comment has.' });
            return `${cellName(row, col)}: ${glimpse(r.chars('Text', 'rgch', size))}`;
        }
        r.bits('Options', 'fShow, fRwHidden, fColHidden', 2, [
            [1, 1, 'Always shown', 'fShow', 'The comment shows without the pointer over it.'],
            [3, 1, 'Unused', 'unused1', 'Ignored.'],
            [7, 1, 'Row hidden', 'fRwHidden', 'Its cell’s row is hidden.'],
            [8, 1, 'Column hidden', 'fColHidden', 'Its cell’s column is hidden.'],
        ]);
        r.u16('Its box', 'idObj', { note: 'The number of the object that has its text.' });
        const who = r.text('Author', 'stAuthor', 2, 'Who wrote it.');
        r.rest('Padding', 'unused2', 'Ignored.');
        return `${cellName(row, col)}${who ? `, by ${who}` : ''}`;
    },
    29: (r) => {
        const pane = r.pick('Pane', 'pnn', 1, PANES, 'Which pane of the window this selection is in.');
        const row = r.row('Active cell’s row', 'rwAct');
        const col = r.column('Active cell’s column', 'colAct');
        r.u16('Active range', 'irefAct', { note: 'Which of the ranges the active cell is in, counting from 0.' });
        const count = r.u16('Ranges', 'cref', { note: 'How many ranges are selected.' });
        for (let i = 0; i < count && r.room >= 6 && i < 1000; i++) r.range(count > 1 ? `Range ${n(i + 1)}` : 'Range', `rgref[${i}]`, 1, 'A range of the selected cells.');
        return `${cellName(row, col)}${pane === 3 ? '' : `, in the ${(PANES[pane] ?? 'unknown').toLowerCase()} pane`}`;
    },
    34: yes('First day', 'f1904DateSystem', 'January 2, 1904', 'January 1, 1900'),
    35: (r) => {
        const flags = r.bits(
            'Kind',
            'fBuiltIn to fIcon',
            2,
            [
                [0, 1, 'Built in', 'fBuiltIn', 'It’s one of Excel’s own names.'],
                [1, 1, 'Kept up to date', 'fWantAdvise', 'The other program sends new values by itself.'],
                [2, 1, 'As a picture', 'fWantPict', 'The data comes as a picture.'],
                [3, 1, 'Document’s name', 'fOle', 'It’s the item every DDE program has, StdDocumentName.'],
                [4, 1, 'OLE link', 'fOleLink', 'It’s an object in another file.'],
                [5, 10, 'Clipboard format', 'cf', 'What form the data comes in.'],
                [15, 1, 'As an icon', 'fIcon', 'The object is shown as an icon.'],
            ],
            'What kind of name it is, and how its data is fetched.'
        );
        if (flags & 0x10) return 'OLE link';
        r.u16('Sheet', 'ixals', { note: 'For a name in another workbook, the sheet it belongs to, counting from 1; 0 for the whole workbook.' });
        r.u16('Reserved', 'reserved', { note: 'Always 0.' });
        return glimpse(r.text('Name', 'extName', 1, 'The name, function or item.'));
    },
    38: margin,
    39: margin,
    40: margin,
    41: margin,
    42: yes('Printed', 'printRwCol'),
    43: yes('Printed', 'fPrintGrid'),
    47: (r, book) => {
        const kind = book.biff8 ? r.pick('Method', 'wEncryptionType', 2, { 0: 'XOR obfuscation', 1: 'RC4' }) : 0;
        if (kind === 0) {
            r.u16('Key', 'key', { note: 'Made from the password. The bytes are mixed up with it.', hex: true });
            r.u16('Password check', 'verificationBytes', { note: 'A 16-bit check of the password.', hex: true });
            return 'XOR obfuscation, weak enough to undo without the password';
        }
        return encryptionHeader(r, r.end);
    },
    49: (r) => {
        const height = r.twips('Height', 'dyHeight', 'How big the font is.');
        const flags = r.bits(
            'Style',
            'fItalic to fExtend',
            2,
            [
                [0, 1, 'Unused', 'unused1', 'Ignored. Excel sets it for bold.'],
                [1, 1, 'Italic', 'fItalic', 'The letters slant.'],
                [2, 1, 'Unused', 'unused2', 'Ignored. Excel sets it for underlined.'],
                [3, 1, 'Struck through', 'fStrikeOut', 'A line runs through the text.'],
                [4, 1, 'Outline', 'fOutline', 'Only the letters’ outlines, on a Mac.'],
                [5, 1, 'Shadow', 'fShadow', 'With a shadow, on a Mac.'],
                [6, 1, 'Condensed', 'fCondense', 'Letters closer together, on a Mac.'],
                [7, 1, 'Extended', 'fExtend', 'Letters further apart, on a Mac.'],
            ],
            'How the letters look.'
        );
        r.colorIndex('Color', 'icv');
        const weight = r.u16('Weight', 'bls', { note: '400 is normal, 700 bold.', show: (v) => (v === 400 ? 'Normal' : v === 700 ? 'Bold' : n(v)) });
        r.pick('Raised or lowered', 'sss', 2, { 0: 'No', 1: 'Superscript', 2: 'Subscript' }, 'Whether the text is raised or lowered.');
        r.pick('Underline', 'uls', 1, { 0: 'None', 1: 'Single', 2: 'Double', 0x21: 'Single, for accounting', 0x22: 'Double, for accounting' }, 'How the text is underlined.');
        r.pick(
            'Family',
            'bFamily',
            1,
            { 0: 'Any', 1: 'Roman (with serifs)', 2: 'Swiss (without serifs)', 3: 'Modern (fixed width)', 4: 'Script', 5: 'Decorative' },
            'The kind of font to use when this one isn’t there.'
        );
        r.pick('Character set', 'bCharSet', 1, CHARSET_NAMES, 'Which set of characters the font has.');
        r.u8('Unused', 'unused3', { note: 'Ignored.' });
        const name = r.text('Name', 'fontName', 1, 'The font’s name.');
        return `${name}, ${points(height)}${weight >= 600 ? ', bold' : ''}${flags & 2 ? ', italic' : ''}`;
    },
    51: choice('Size', 'printSize', { 0: 'As usual', 1: 'Fills the page', 2: 'Fills the page, keeping its shape', 3: 'As big as the chart says' }),
    61: (r, book) => {
        r.i16('Left', 'xWn', { note: 'In twips, 1,440 to the inch.' });
        r.i16('Top', 'yWn', { note: 'In twips.' });
        r.i16('Width', 'dxWn', { note: 'In twips.' });
        r.i16('Height', 'dyWn', { note: 'In twips.' });
        const flags = r.bits(
            'Options',
            'fHidden to fNoAFDateGroup',
            2,
            [
                [0, 1, 'Hidden', 'fHidden', 'The workbook’s window isn’t shown.'],
                [1, 1, 'Minimized', 'fIconic', 'The window is minimized.'],
                [2, 1, 'Hidden for good', 'fVeryHidden', 'Only a macro can show the window.'],
                [3, 1, 'Scroll bar across', 'fDspHScroll', 'The scroll bar along the bottom is shown.'],
                [4, 1, 'Scroll bar down', 'fDspVScroll', 'The scroll bar at the side is shown.'],
                [5, 1, 'Sheet tabs', 'fBotAdornment', 'The sheets’ tabs show at the bottom.'],
                [6, 1, 'Dates listed one by one', 'fNoAFDateGroup', 'Filters don’t group dates by year and month.'],
            ],
            'How the workbook’s window and its parts are shown.'
        );
        const sheet = (v: number) => book.sheets[v]?.name ?? n(v);
        const current = r.u16('Sheet shown', 'itabCur', { note: 'Counting from 0.', show: sheet });
        r.u16('First tab', 'itabFirst', { note: 'The first tab that shows, counting from 0.', show: sheet });
        r.u16('Sheets selected', 'ctabSel', { note: 'How many sheets’ tabs are selected.' });
        r.u16('Tabs’ share', 'wTabRatio', { note: 'How much of the bar at the bottom the tabs take, in 1,000ths.' });
        return `Shows ${sheet(current)}${flags & 5 ? ', hidden' : ''}`;
    },
    64: yes('Backup', 'fBackup'),
    65: (r) => {
        const x = r.u16('Split across', 'x', { note: 'Where it’s split left to right: in columns when the panes are frozen, in twips otherwise.' });
        const y = r.u16('Split down', 'y', { note: 'Where it’s split top to bottom: in rows when the panes are frozen, in twips otherwise.' });
        r.row('First row below', 'rwTop');
        r.column('First column at the right', 'colLeft');
        r.pick('Active pane', 'pnnAcct', 1, PANES);
        r.rest('Reserved', 'reserved', 'Always 0.');
        return `${n(x)} across, ${n(y)} down`;
    },
    66: number('Code page', 'cv', (v) => (v === 1200 ? 'Unicode (UTF-16)' : v === 0x8000 ? 'Mac Roman' : v === 0x8001 ? 'Windows 1252' : `Windows ${v}`)),
    77: (r) => {
        const windows = r.u16('Reserved', 'reserved', { note: '0 for a Windows printer.' }) === 0;
        const name = windows && r.room >= 64 ? r.utf16('Printer', 'rgb.dmDeviceName', 32, 'The printer’s name, cut to 31 characters.').replace(/\0.*$/s, '') : '';
        r.rest('Its settings', 'rgb', 'Paper, copies and quality, then what the printer’s driver keeps for itself.');
        return name;
    },
    85: number('Characters', 'cchdefColWidth'),
    89: (r) => {
        const count = Math.abs(r.i16('Rows', 'ccrn', { note: 'How many CRN records follow.' }));
        if (r.room >= 2) r.u16('Sheet', 'itab', { note: 'Which of the other workbook’s sheets, counting from 0.' });
        return plural(count, 'row');
    },
    90: (r, book) => {
        const last = r.u8('Last column', 'colLast', { note: 'Counting from 0 in the file; Excel shows letters.', show: columnName });
        const first = r.u8('First column', 'colFirst', { note: 'Counting from 0 in the file; Excel shows letters.', show: columnName });
        const row = r.row('Row', 'row');
        const said: string[] = [];
        for (let c = first; c <= last && r.room >= 3; c++)
            r.group(
                cellName(row, c),
                `crnOper[${c - first}]`,
                () => {
                    const kind = r.pick('Kind', 'reserved', 1, { 0: 'Empty', 1: 'Number', 2: 'Text', 4: 'True or false', 16: 'Error' }, 'What kind of value it is.');
                    let v = '';
                    if (kind === 1) v = numberText(r.f64('Value', 'num', { note: 'The number, as a 64-bit floating-point number.' }));
                    else if (kind === 2) v = r.text('Value', 'st', book.biff8 ? 2 : 1, 'The cell’s text.');
                    else {
                        const says = (b: number) => (kind === 4 ? (b ? 'TRUE' : 'FALSE') : kind === 16 ? (ERRORS[b] ?? n(b)) : '');
                        v = says(r.u8('Value', kind === 16 ? 'err' : kind === 4 ? 'f' : 'unused', { show: (b) => says(b) || 'None' }));
                        r.bytes('Unused', 'unused', 7, 'Ignored.');
                    }
                    said.push(v);
                    return v;
                },
                'One cell’s value, kept from the other workbook.'
            );
        return `${cellName(row, first)}: ${glimpse(said.join(', '))}`;
    },
    91: (r, book) => {
        r.yes('Read-only suggested', 'fReadOnlyRec', 2);
        const check = r.u16('Password check', 'wResPass', { note: 'A 16-bit check of the password that lets changes be saved; 0 for none.', hex: true });
        if (r.room > 2) return `Reserved by ${r.text('Reserved by', 'stUNUsername', book.biff8 ? 2 : 1)}`;
        r.rest('No password', 'iNoResPass', 'Always 0.');
        return check ? 'With a password' : 'No password';
    },
    92: (r, book) => {
        const name = r.text('Name', 'userName', book.biff8 ? 2 : 1, 'As it’s set in Excel’s options.');
        r.rest('Padding', 'unused', 'Spaces that fill the record, so another name fits in its place.');
        return name.trim() || 'None';
    },
    93: object,
    94: number('Reserved', 'reserved', n, 'Always 0.'),
    95: yes('Calculated', 'fSaveRecalc'),
    99: yes('Protected', 'fLockObj'),
    125: (r) => {
        const first = r.column('First column', 'colFirst');
        const last = r.column('Last column', 'colLast');
        const width = r.u16('Width', 'coldx', { note: 'In 256ths of a character.', show: characters });
        r.format();
        const flags = r.bits(
            'Options',
            'fHidden to fCollapsed',
            2,
            [
                [0, 1, 'Hidden', 'fHidden', 'The columns are hidden.'],
                [1, 1, 'Width set by hand', 'fUserSet', 'The width was set by hand, not by Excel.'],
                [2, 1, 'Fits its contents', 'fBestFit', 'The width was set to fit what’s in the cells.'],
                [3, 1, 'Phonetic guides shown', 'fPhonetic', 'Guides to how East Asian text is read are shown.'],
                [8, 3, 'Outline level', 'iOutLevel', 'How deep the columns are in the outline; 0 for not in it.'],
                [12, 1, 'Folded', 'fCollapsed', 'The columns under it in the outline are folded away.'],
            ],
            'Whether the columns are hidden, and their place in the outline.'
        );
        r.rest('Unused', 'unused2', 'Ignored.');
        return `${columnName(first)}${last !== first ? ` to ${columnName(Math.min(last, 255))}` : ''}: ${flags & 1 ? 'hidden' : characters(width)}`;
    },
    128: (r) => {
        r.u16('Unused', 'unused1', { note: 'The outline’s width at the left, in Excel 95 and before.' });
        r.u16('Unused', 'unused2', { note: 'The outline’s height at the top, in Excel 95 and before.' });
        const levels = (v: number) => (v > 1 ? plural(v - 1, 'level') : 'None');
        const rows = r.u16('Rows', 'iLevelRwMac', { note: 'The deepest level of the rows’ outline, plus 1; 0 for none.', show: levels });
        const cols = r.u16('Columns', 'iLevelColMac', { note: 'The deepest level of the columns’ outline, plus 1; 0 for none.', show: levels });
        return rows || cols ? `Rows: ${lower(levels(rows))}; columns: ${lower(levels(cols))}` : 'None';
    },
    129: (r) => {
        const v = r.bits(
            'Options',
            'fShowAutoBreaks to fAltFormulaEntry',
            2,
            [
                [0, 1, 'Page breaks shown', 'fShowAutoBreaks', 'The breaks Excel puts in itself are shown.'],
                [4, 1, 'Dialog box', 'fDialog', 'The sheet is a dialog box, from Excel 5.0.'],
                [5, 1, 'Outline styled', 'fApplyStyles', 'Outlines get styles by themselves.'],
                [6, 1, 'Totals below', 'fRowSumsBelow', 'Summary rows are below what they sum up.'],
                [7, 1, 'Totals at the right', 'fColSumsRight', 'Summary columns are at the right of what they sum up.'],
                [8, 1, 'Fits the pages', 'fFitToPage', 'It’s printed small enough for a number of pages.'],
                [10, 2, 'Unused', 'unused', 'Ignored.'],
                [12, 1, 'Scrolled across together', 'fSyncHoriz', 'The panes scroll across together.'],
                [13, 1, 'Scrolled down together', 'fSyncVert', 'The panes scroll down together.'],
                [14, 1, 'Lotus 1-2-3 values', 'fAltExprEval', 'Formulas are worked out as Lotus 1-2-3 did.'],
                [15, 1, 'Lotus 1-2-3 formulas', 'fAltFormulaEntry', 'Formulas are typed as in Lotus 1-2-3.'],
            ],
            'How the sheet is shown, and how its outline works.'
        );
        return v & 0x10 ? 'A dialog box' : undefined;
    },
    130: number('Reserved', 'gridset', n, 'Always 1.'),
    131: yes('Centered', 'hcenter'),
    132: yes('Centered', 'vcenter'),
    133: (r) => {
        r.u32('Starts at', 'lbPlyPos', { note: 'Where the sheet’s BOF record is in this stream.', hex: true });
        const hidden = r.bits('Hidden', 'hsState', 1, [[0, 2, 'State', 'hsState', 'Whether the sheet’s tab shows.', HIDDEN]], 'Whether the sheet’s tab shows.', (v) => HIDDEN[v & 3] ?? 'Unknown') & 3;
        const kind = r.pick('Kind', 'dt', 1, SHEET_KINDS, 'What kind of sheet it is.');
        const name = r.text('Name', 'stName', 1, 'The sheet’s name, as its tab shows it.');
        return [quoted(name), ...(kind ? [lower(SHEET_KINDS[kind] ?? 'unknown kind').replace(/^excel/, 'Excel')] : []), ...(hidden ? [lower(HIDDEN[hidden] ?? 'hidden')] : [])].join(', ');
    },
    140: (r) => {
        const show = (v: number) => COUNTRIES[v] ?? `Code ${n(v)}`;
        const a = r.u16('Excel’s', 'iCountryDef', { note: 'The country of Excel’s own language.', show });
        const b = r.u16('Windows’', 'iCountryWinIni', { note: 'The country in Windows’ regional settings.', show });
        return a === b ? show(a) : `Excel’s ${show(a)}, Windows’ ${show(b)}`;
    },
    141: choice('Objects are', 'hideObj', { 0: 'Shown', 1: 'Shown as gray boxes', 2: 'Hidden' }),
    146: (r) => {
        const count = r.u16('Colors', 'ccv', { note: 'How many colors follow: 56.' });
        for (let i = 0; i < count && r.room >= 4 && i < 56; i++) r.color(`Color ${i + 8}`, `rgColor[${i}]`, 'What the palette’s color of this number is, in place of Excel’s own.');
        return plural(count, 'color');
    },
    153: number('Width', 'dxgCol', characters),
    156: number('Categories', 'count'),
    157: number('Columns', 'cEntries'),
    160: (r) => {
        const a = r.i16('Zoom', 'nscl', { note: 'The number over the line of the fraction.' });
        const b = r.i16('Divided by', 'dscl', { note: 'The number under it.' });
        return b ? `${rounded((a / b) * 100, 1)}%` : undefined;
    },
    161: (r) => {
        const flags = r.u16At(r.at + 10);
        // The printer's values were never set, and hold anything.
        const set = !(flags & 4);
        const orNot = (show: (v: number) => string) => (v: number) => (set ? show(v) : `Not set (${n(v)})`);
        const paper = r.u16('Paper', 'iPaperSize', { note: 'Paper sizes are numbered as Windows numbers them.', show: orNot((v) => PAPERS[v] ?? `Size ${n(v)}`) });
        const scale = r.u16('Scale', 'iScale', { note: 'How much it’s scaled for printing, in percent.', show: orNot((v) => `${n(v)}%`) });
        r.i16('First page number', 'iPageStart', { note: 'The number the first page gets.' });
        r.u16('Pages across', 'iFitWidth', { note: 'How many pages wide to make it, when it’s fitted to pages; 0 for as many as needed.' });
        r.u16('Pages down', 'iFitHeight', { note: 'How many pages high to make it, when it’s fitted to pages; 0 for as many as needed.' });
        r.bits(
            'Options',
            'fLeftToRight to iErrors',
            2,
            [
                [0, 1, 'Across, then down', 'fLeftToRight', 'Which way the pages go.'],
                [1, 1, 'Upright', 'fPortrait', 'Portrait; otherwise, landscape.'],
                [2, 1, 'Printer not set', 'fNoPls', 'Paper, scale, resolution, copies and direction were never set, and say nothing.'],
                [3, 1, 'Black and white', 'fNoColor', 'It’s printed in black and white.'],
                [4, 1, 'Draft', 'fDraft', 'It’s printed at draft quality.'],
                [5, 1, 'Comments printed', 'fNotes', 'Comments are printed.'],
                [6, 1, 'Direction not set', 'fNoOrient', 'The page’s direction isn’t set: the printer’s own is used.'],
                [7, 1, 'First page number set', 'fUsePage', 'The first page’s number is set, not counted from 1.'],
                [9, 1, 'Comments at the end', 'fEndNotes', 'Comments are printed at the end, not where they are.'],
                [10, 2, 'Errors are', 'iErrors', 'How cells with errors are printed.', { 0: 'As shown', 1: 'Blank', 2: 'Dashes', 3: '#N/A' }],
            ],
            'How the sheet is printed.'
        );
        r.u16('Resolution', 'iRes', { note: 'Dots per inch across the page.', show: orNot((v) => `${n(v)} dots per inch`) });
        r.u16('Resolution down the page', 'iVRes', { note: 'Dots per inch down the page.', show: orNot((v) => `${n(v)} dots per inch`) });
        r.f64('Header’s margin', 'numHdr', { note: 'From the top of the page to the header, in inches.', show: inches });
        r.f64('Footer’s margin', 'numFtr', { note: 'From the bottom of the page to the footer, in inches.', show: inches });
        r.u16('Copies', 'iCopies', { note: 'How many copies are printed.', show: orNot(n) });
        return set ? `${PAPERS[paper] ?? `Paper ${n(paper)}`}, ${flags & 0x42 ? 'upright' : 'on its side'}, ${n(scale)}%` : 'Printer not set';
    },
    189: (r, book) => {
        const row = r.row('Row', 'rw');
        const first = r.column('First column', 'colFirst');
        const said: string[] = [];
        for (let c = first; r.room >= 8; c++)
            r.group(
                cellName(row, c),
                `rgrkrec[${c - first}]`,
                () => {
                    const format = r.format();
                    const v = rkNumber(r.u32At(r.at));
                    r.u32('Number', 'RK', { note: RK_NOTE, show: () => numberText(v) });
                    const text = valueText(book, { kind: 'number', v }, format);
                    said.push(text);
                    return text;
                },
                'One cell: its format and its number.'
            );
        r.column('Last column', 'colLast');
        return `${cellName(row, first)}: ${glimpse(said.join(', '))}`;
    },
    190: (r) => {
        const row = r.row('Row', 'rw');
        const first = r.column('First column', 'colFirst');
        let c = first;
        for (; r.room >= 4; c++) r.format(`rgixfe[${c - first}]`, `Format of ${columnName(c)}`);
        r.column('Last column', 'colLast');
        return `${cellName(row, first)}:${cellName(row, Math.max(first, c - 1))}`;
    },
    193: (r) => {
        r.u8('Reserved', 'reserved1', { note: 'How many menus were added, in Excel 95 and before.' });
        r.u8('Reserved', 'reserved2', { note: 'How many menus were taken out, in Excel 95 and before.' });
    },
    215: (r) => {
        r.u32('Back to the first row', 'dbRtrw', { note: 'How many bytes before this record the block’s first Row record is.', show: bytesLabel });
        for (let i = 0; r.room >= 2; i++)
            r.u16(`Row ${n(i + 1)} of the block`, `rgdb[${i}]`, {
                note: i ? 'How far the row’s first cell is from the row before’s.' : 'How far the first row’s first cell is from the block’s second Row record.',
                show: bytesLabel,
            });
    },
    218: (r) => {
        r.bits(
            'Options',
            'fNoSaveSup to fHideBorderUnselLists',
            2,
            [
                [0, 1, 'Linked values not kept', 'fNoSaveSup', 'Values from other workbooks aren’t kept here.'],
                [2, 1, 'Mail envelope', 'fHasEnvelope', 'It was sent as a message.'],
                [3, 1, 'Envelope shown', 'fEnvelopeVisible', 'The envelope for mailing the workbook is shown.'],
                [4, 1, 'Envelope filled in', 'fEnvelopeInitDone', 'The envelope for mailing the workbook has been set up.'],
                [5, 2, 'Links are updated', 'grUpdateLinks', 'What Excel does about links to other files when it opens this one.', { 0: 'After asking', 1: 'Never', 2: 'Without asking' }],
                [8, 1, 'Table borders hidden', 'fHideBorderUnselLists', 'Tables show their border only while they’re in use.'],
            ],
            'Settings of the workbook as a whole.'
        );
    },
    224: cellFormat,
    225: (r) => (r.room ? number('Code page', 'codePage', (v) => (v === 1200 ? 'Unicode (UTF-16)' : v ? n(v) : 'None'))(r, r.book) : undefined),
    226: nothing,
    229: (r) => r.ranges('Merged cells', 'rgref', 'Cells merged into one.'),
    239: (r) => {
        r.fontIndex('Font', 'phs.ifnt', 'The font of the pronunciation.');
        r.bits(
            'Style',
            'phs.phType, phs.alcH',
            2,
            [
                [0, 2, 'Characters', 'phType', 'Which kind of characters the guide is in.', { 0: 'Narrow Katakana', 1: 'Wide Katakana', 2: 'Hiragana', 3: 'Any' }],
                [2, 2, 'Aligned', 'alcH', 'How the guide is aligned over the text.', { 0: 'As usual', 1: 'Left', 2: 'Center', 3: 'Distributed' }],
                [4, 12, 'Unused', 'unused', 'Ignored.'],
            ],
            'What the pronunciation guides are written in, and how they’re aligned.'
        );
        return r.ranges('Cells', 'sqref', 'The cells it’s for.') || 'No cells';
    },
    253: (r, book) =>
        cell(r, book, () => {
            const i = r.u32('String', 'isst', { note: 'Its place among the shared strings, counting from 0.', show: (v) => `${n(v)}: ${glimpse(book.strings[v] ?? '(none)')}` });
            return { kind: 'text', v: book.strings[i] ?? '(no such string)' };
        }),
    255: (r) => {
        const every = r.u16('Strings between places', 'dsst', { note: 'One place is kept for each of this many strings.' });
        for (let i = 0; r.room >= 8; i++) {
            if (i >= 128) {
                r.rest('More places', 'rgISSTInf', 'Where more of the strings are, for quicker finding: unused when reading.');
                break;
            }
            r.group(
                `String ${n(i * every)}`,
                `rgISSTInf[${i}]`,
                () => {
                    const at = r.u32('Place in the stream', 'ib', { note: 'Where the string is in this stream.', hex: true });
                    r.u16('Place in the record', 'cbOffset', { note: 'Where it is in its SST or Continue record.' });
                    r.u16('Reserved', 'reserved', { note: 'Always 0.' });
                    return `At ${h(at, 8)}`;
                },
                'Where one of every few shared strings is, for quicker finding.'
            );
        }
    },
    317: (r) => {
        for (let i = 0; r.room >= 2; i++) r.u16(`Sheet ${n(i + 1)}`, `rgtabid[${i}]`, { note: 'The sheet’s own number.' });
    },
    352: yes('Allowed', 'useselfs'),
    353: number('Reserved', 'reserved'),
    430: (r) => {
        const cch = r.u16At(r.at + 2);
        const kind = cch === 0x0401 ? 'This workbook' : cch === 0x3a01 ? 'Add-ins’ functions' : null;
        const count = r.u16('Sheets', 'ctab', { note: kind ? 'Not used for this kind.' : 'How many of its sheets are named here.' });
        r.u16('Kind', 'cch', {
            note: '0x0401 for this workbook, 0x3A01 for add-ins’ functions; otherwise, the length of a path to another workbook.',
            show: (v) => kind ?? `A path of ${plural(v, 'character')}`,
        });
        if (kind) return kind;
        const raw = r.chars('Path', 'virtPath', cch, 'Where the workbook is. Codes stand for parts of the path: 1 before a drive’s letter, 3 between folders.');
        if (raw === '\0' || raw === ' ') return raw === ' ' ? 'Not used' : 'The same sheet';
        if (isLiveData(raw)) return `Live data from ${liveData(raw).program}, about ${liveData(raw).topic}`;
        for (let i = 0; i < count && r.room >= 3 && i < 2000; i++) r.text(`Sheet ${n(i + 1)}`, `rgst[${i}]`, 2, 'The name of one of the other workbook’s sheets.');
        return virtualPath(raw);
    },
    431: yes('Protected', 'fRevLock'),
    432: (r, book) => {
        const rules = r.u16('Rules', 'ccf', { note: 'How many rules follow, in records of their own.' });
        r.bits(
            'Number',
            'fToughRecalc, nID',
            2,
            [
                [0, 1, 'Slow to work out', 'fToughRecalc', 'The cells’ look takes some working out.'],
                [1, 15, 'Number', 'nID', 'What later records call it.'],
            ],
            undefined,
            (v) => n(v >>> 1)
        );
        r.range('All its cells are in', 'refBound', 2);
        book.origin = { row: r.u16At(r.at + 2), col: r.u16At(r.at + 6) };
        return `${r.ranges('Cells', 'sqref', 'The cells the rules are for.')}: ${plural(rules, 'rule')}`;
    },
    433: (r, book) => {
        const kind = r.pick('Kind', 'ct', 1, { 1: 'By the cell’s value', 2: 'By a formula' });
        const how = r.pick('Comparison', 'cp', 1, { 0: 'None', ...COMPARED }, 'How the value is compared.');
        const a = r.u16('First formula’s size', 'cce1', { show: bytesLabel });
        const b = r.u16('Second formula’s size', 'cce2', { show: bytesLabel });
        r.bytes('Formatting', 'rgbdxf', Math.max(0, r.room - a - b), 'What changes in the cells’ look: a partial format (DXFN).');
        const one = r.tokens('First formula', 'rgce1', a, { ...book.origin, extra: b });
        const two = r.tokens('Second formula', 'rgce2', b, book.origin);
        return kind === 2 ? `By a formula: ${one}` : `${COMPARED[how] ?? 'Compared'}${one ? `: ${[one, two].filter(Boolean).join(' and ')}` : ''}`;
    },
    434: (r) => {
        r.bits('Options', 'fWnClosed', 2, [
            [0, 1, 'Prompt closed', 'fWnClosed', 'The prompt’s window was closed.'],
            [2, 1, 'Unused', 'unused', 'Ignored.'],
        ]);
        r.u32('Prompt’s left', 'xLeft', { note: 'Where the prompt’s window was, from the left, in pixels.' });
        r.u32('Prompt’s top', 'yTop', { note: 'Where the prompt’s window was, from the top, in pixels.' });
        r.i32('List’s object', 'idObj', { note: 'The object that’s the drop-down list; -1 for none.' });
        return plural(r.u32('Checks', 'idvMac', { note: 'How many Dv records follow.' }), 'check');
    },
    439: yes('Refreshed', 'refreshAll'),
    440: (r) => {
        const cells = r.range('Cells', 'ref8', 2, 'The cells the link is on.');
        r.guid('Link’s class', 'hlinkClsid', 'The COM class of links.');
        return `${cells} to ${glimpse(hyperlink(r)) || 'nowhere'}`;
    },
    442: (r) => r.text('Name', 'codeName', 2, 'The name Visual Basic knows it by.'),
    444: passwordCheck('protPwdRev'),
    445: nothing,
    446: (r) => {
        const v = r.bits(
            'What’s allowed',
            'valType to typOperator',
            4,
            [
                [0, 4, 'Kind', 'valType', 'What kind of value the cell must have.', INPUTS],
                [4, 3, 'When it’s wrong', 'errStyle', 'How the message about it looks.', { 0: 'Refused', 1: 'A warning', 2: 'A message' }],
                [7, 1, 'List kept here', 'fStrLookup', 'The list’s values are in the first formula itself.'],
                [8, 1, 'May be left empty', 'fAllowBlank', 'An empty cell passes the check.'],
                [9, 1, 'No drop-down', 'fSuppressCombo', 'The list’s button isn’t shown.'],
                [10, 8, 'Input method', 'mdImeMode', 'How East Asian text is typed in the cell; 0 for no change.'],
                [18, 1, 'Prompt shown', 'fShowInputMsg', 'The prompt is shown when the cell is selected.'],
                [19, 1, 'Error shown', 'fShowErrorMsg', 'The error message is shown when a value fails the check.'],
                [20, 4, 'Compared', 'typOperator', undefined, (x) => COMPARED[x + 1] ?? n(x)],
            ],
            undefined,
            (x) => INPUTS[x & 15] ?? 'Unknown'
        );
        r.text('Prompt’s title', 'PromptTitle', 2);
        r.text('Error’s title', 'ErrorTitle', 2);
        r.text('Prompt', 'Prompt', 2, 'Shown when the cell is selected.');
        r.text('Error', 'Error', 2, 'Shown when what’s typed isn’t allowed.');
        // The formulas count from the first of the cells, which come after them.
        const first = r.u16At(r.at);
        const cells = r.at + 8 + first + r.u16At(r.at + 4 + first) + 2;
        const [row, col] = [r.u16At(cells), r.u16At(cells + 4)];
        const said: string[] = [];
        for (const [name, term] of [
            ['First formula', 'formula1'],
            ['Second formula', 'formula2'],
        ]) {
            const size = r.u16(`${name}’s size`, `${term}.cce`, { show: bytesLabel });
            r.u16('Unused', `${term}.unused`, { note: 'Ignored.' });
            said.push(r.tokens(name, `${term}.rgce`, size, { row, col, extra: r.room }));
        }
        const rule = said.filter(Boolean).join(' and ');
        return `${r.ranges('Cells', 'sqref', 'The cells the check is for.')}: ${lower(INPUTS[v & 15] ?? 'unknown')}${rule ? `, ${rule}` : ''}`;
    },
    448: nothing,
    449: (r) => {
        r.u16('Record type again', 'rt', { note: 'Always 449.' });
        r.u16('Reserved', 'reserved', { note: 'Always 0.' });
        return `Build ${n(r.u32('Build', 'dwBuild', { note: 'The number of the calculation engine.' }))}`;
    },
    512: (r, book) => {
        const row = (name: string, term: string, show: (v: number) => string) =>
            book.biff8 ? r.u32(name, term, { note: 'Counting from 0.', show }) : r.u16(name, term, { note: 'Counting from 0.', show });
        const r1 = row('First row', 'rwMic', (v) => n(v + 1));
        const r2 = row('Row after the last', 'rwMac', (v) => n(v + 1));
        const c1 = r.column('First column', 'colMic');
        const c2 = r.column('Column after the last', 'colMac');
        r.u16('Reserved', 'reserved', { note: 'Always 0.' });
        return r2 && c2 ? `${cellName(r1, c1)}:${cellName(r2 - 1, c2 - 1)}` : 'No cells';
    },
    513: (r) => {
        const c = r.cell();
        return cellName(c.row, c.col);
    },
    515: (r, book) => cell(r, book, () => ({ kind: 'number', v: r.f64('Number', 'num', { note: 'A 64-bit floating-point number. Dates are numbers too: days since the workbook’s first day.' }) })),
    516: (r, book) => cell(r, book, () => ({ kind: 'text', v: r.text('Text', 'st', 2, 'The cell’s text.') })),
    517: (r, book) =>
        cell(r, book, () => {
            const error = r.u8At(r.at + 1);
            const v = r.u8('Value', 'bes.bBoolErr', { note: 'TRUE or FALSE, or which error.', show: (x) => (error ? (ERRORS[x] ?? n(x)) : x ? 'TRUE' : 'FALSE') });
            r.yes('It’s an error', 'bes.fError', 1, 'Whether the value is an error, not TRUE or FALSE.');
            return booleanOrError(v, error);
        }),
    519: (r) => glimpse(r.text('Text', 'string', 2, 'The text the formula before it gave.')),
    520: (r) => {
        const row = r.row('Row', 'rw');
        r.column('First column used', 'colMic');
        r.column('Column after the last used', 'colMac');
        const height = r.bits(
            'Height',
            'miyRw',
            2,
            [
                [0, 15, 'Height', 'miyRw', 'In twentieths of a point.', points],
                [15, 1, 'As usual', 'miyRw, bit 15', 'It’s the sheet’s usual height. Excel 97 and later leave it 0.'],
            ],
            'The row’s height, and whether it’s the sheet’s usual one.',
            (v) => points(v & 0x7fff)
        );
        r.u16('Reserved', 'reserved1', { note: 'Always 0.' });
        r.u16('Unused', 'unused1', { note: 'Where the row’s cells are, in Excel 95 and before.' });
        const words = (v: number) =>
            [v & 7 ? `Outline level ${v & 7}` : '', v & 16 ? 'folded' : '', v & 32 ? 'hidden' : '', v & 64 ? 'height set by hand' : '', v & 128 ? 'formatted' : ''].filter(Boolean).join(', ');
        const flags = r.bits(
            'Options',
            'iOutLevel to fGhostDirty',
            2,
            [
                [0, 3, 'Outline level', 'iOutLevel', 'How deep the row is in the outline; 0 for not in it.'],
                [4, 1, 'Folded', 'fCollapsed', 'The rows under it in the outline are folded away.'],
                [5, 1, 'Hidden', 'fDyZero', 'The row is hidden.'],
                [6, 1, 'Height set by hand', 'fUnsynced', 'The height was set by hand, not by Excel to fit.'],
                [7, 1, 'Formatted', 'fGhostDirty', 'The whole row has a format, for its empty cells too.'],
                [8, 8, 'Reserved', 'reserved3', 'Always 1.'],
            ],
            'The row’s place in the outline, and whether it’s hidden.',
            (v) => words(v).replace(/^./, (c) => c.toUpperCase()) || 'None'
        );
        r.bits(
            'Format',
            'ixfe_val to fPhonetic',
            2,
            [
                [0, 12, 'Format', 'ixfe_val', 'The format of the row’s empty cells.'],
                [12, 1, 'Thick line above', 'fExAsc', 'A cell has a thick top border, so the row is higher.'],
                [13, 1, 'Thick line below', 'fExDes', 'A cell has a thick bottom border, so the row is higher.'],
                [14, 1, 'Phonetic guides', 'fPhonetic', 'A cell shows its pronunciation.'],
            ],
            'The format of the row’s empty cells, and the borders it adds.',
            (v) => `Format ${n(v & 0xfff)}`
        );
        return `${n(row + 1)}: ${flags & 32 ? 'hidden' : `${points(height & 0x7fff)} high`}`;
    },
    523: (r, book) => {
        r.u32('Reserved', 'reserved', { note: 'Always 0.' });
        const show = (v: number) => n(v + 1);
        const first = book.biff8
            ? r.u32('First row', 'rwMic', { note: 'The first row with something in it, counting from 0.', show })
            : r.u16('First row', 'rwMic', { note: 'The first row with something in it, counting from 0.', show });
        const last = book.biff8
            ? r.u32('Row after the last', 'rwMac', { note: 'One past the last row with something in it, counting from 0.', show })
            : r.u16('Row after the last', 'rwMac', { note: 'One past the last row with something in it, counting from 0.', show });
        r.u32('Usual column width’s place', 'ibXF', { note: 'Where the DefColWidth record is in this stream.', hex: true });
        for (let i = 0; r.room >= 4; i++) r.u32(`Block ${n(i + 1)}`, `rgibRw[${i}]`, { note: 'Where the block’s DBCell record is in this stream.', hex: true });
        return last ? `Rows ${n(first + 1)} to ${n(last)}` : 'No rows';
    },
    545: (r) => {
        const cells = r.range('Cells', 'ref', 1);
        r.bits('Options', 'fAlwaysCalc', 2, [[0, 1, 'Worked out next time', 'fAlwaysCalc', 'It’s worked out again when the file is opened.']]);
        r.u32('Unused', 'unused', { note: 'For Excel’s own use while it works formulas out.', hex: true });
        return `${cells}: ${r.formula()}`;
    },
    549: (r) => {
        r.bits(
            'Options',
            'fUnsynced to fExDsc',
            2,
            [
                [0, 1, 'Set by hand', 'fUnsynced', 'The usual height was set by hand.'],
                [1, 1, 'Empty rows hidden', 'fDyZero', 'Rows with nothing in them are hidden.'],
                [2, 1, 'Thick line above', 'fExAsc', 'Empty rows have a thick top border.'],
                [3, 1, 'Thick line below', 'fExDsc', 'Empty rows have a thick bottom border.'],
            ],
            'How rows are when nothing else sets them.'
        );
        return points(r.twips('Height', 'miyRw', 'How high rows are.'));
    },
    566: (r) => {
        const cells = r.range('Cells', 'ref', 1);
        r.bits('Options', 'fAlwaysCalc to fDeleted2', 2, [
            [0, 1, 'Worked out next time', 'fAlwaysCalc', 'The formulas are worked out at the next calculation.'],
            [2, 1, 'By row', 'fRw', 'The one input cell takes the values along the top row.'],
            [3, 1, 'Two inputs', 'fTbl2', 'Two cells are tried, one for the row and one for the column.'],
            [4, 1, 'First input deleted', 'fDeleted1', 'The first input cell was deleted.'],
            [5, 1, 'Second input deleted', 'fDeleted2', 'The second input cell was deleted.'],
        ]);
        const row = r.row('First input: row', 'rwInpRw');
        const col = r.column('First input: column', 'colInpRw');
        r.row('Second input: row', 'rwInpCol');
        r.column('Second input: column', 'colInpCol');
        return `${cells}, trying ${cellName(row, col)}`;
    },
    574: (r, book) => {
        const v = r.bits(
            'Options',
            'fDspFmlaRt to fSLV',
            2,
            [
                [0, 1, 'Formulas shown', 'fDspFmlaRt', 'Cells show their formulas, not their values.'],
                [1, 1, 'Gridlines shown', 'fDspGridRt', 'Gridlines are shown.'],
                [2, 1, 'Headings shown', 'fDspRwColRt', 'Row numbers and column letters show.'],
                [3, 1, 'Panes frozen', 'fFrozenRt', 'The first rows or columns stay while the rest scrolls.'],
                [4, 1, 'Zeros shown', 'fDspZerosRt', 'Cells that are 0 show it; otherwise they’re blank.'],
                [5, 1, 'Gridlines in the usual color', 'fDefaultHdr', 'The gridlines and headings are in the usual color.'],
                [6, 1, 'Right to left', 'fRightToLeft', 'Column A is at the right.'],
                [7, 1, 'Outline shown', 'fDspGuts', 'The outline’s symbols are shown.'],
                [8, 1, 'Frozen without a split', 'fFrozenNoSplit', 'The panes were frozen without splitting them first.'],
                [9, 1, 'Tab selected', 'fSelected', 'The sheet’s tab is selected.'],
                [10, 1, 'Sheet shown', 'fPaged', 'It’s the sheet the window shows.'],
                [11, 1, 'Page breaks view', 'fSLV', 'It’s shown in Page Break Preview.'],
            ],
            'How the sheet is shown in its window.'
        );
        const row = r.row('First row shown', 'rwTop');
        const col = r.column('First column shown', 'colLeft');
        if (book.biff8) {
            r.colorIndex('Gridlines’ color', 'icvHdr');
            r.u16('Reserved', 'reserved2', { note: 'Always 0.' });
            r.u16('Zoom, page breaks view', 'wScaleSLV', { note: 'In percent; 0 for the usual.' });
            r.u16('Zoom, normal view', 'wScaleNormal', { note: 'In percent; 0 for the usual.' });
            r.u16('Unused', 'unused', { note: 'Ignored.' });
            r.u16('Reserved', 'reserved3', { note: 'Always 0.' });
        } else r.color('Gridlines’ color', 'rgbHdr', 'The color of the gridlines.');
        return `From ${cellName(row, col)}${v & 8 ? ', panes frozen' : ''}${v & 1 ? ', showing formulas' : ''}`;
    },
    638: (r, book) =>
        cell(r, book, () => {
            const v = rkNumber(r.u32At(r.at));
            r.u32('Number', 'RK', { note: RK_NOTE, show: () => numberText(v) });
            return { kind: 'number', v };
        }),
    659: (r, book) => {
        const v = r.bits(
            'Format',
            'ixfe, fBuiltIn',
            2,
            [
                [0, 12, 'Format', 'ixfe', 'The style’s format, by its place among the cell formats.'],
                [15, 1, 'Built in', 'fBuiltIn', 'It’s one of Excel’s own styles.'],
            ],
            'The style’s format, and whether it’s one of Excel’s own.',
            (x) => `Format ${n(x & 0xfff)}`
        );
        if (!(v & 0x8000)) return r.text('Name', 'user', book.biff8 ? 2 : 1, 'The style’s name.');
        const i = r.u8('Which style', 'builtInData.istyBuiltIn', { note: 'Which of Excel’s own styles it is.', show: (x) => STYLES[x] ?? `Built-in style ${n(x)}` });
        const level = r.u8('Outline level', 'builtInData.iLevel', { note: 'For the outline styles, how deep, counting from 0; 255 otherwise.' });
        return `${STYLES[i] ?? `Built-in style ${n(i)}`}${i === 1 || i === 2 ? ` ${n(level + 1)}` : ''}`;
    },
    1054: (r, book) => {
        const id = r.u16('Number', 'ifmt', { note: 'What cell formats call it: from 164 for the workbook’s own.' });
        const note = '0 and # stand for digits, y, m and d for dates, h, m and s for times. Parts between semicolons are for numbers above 0, below 0, 0 itself and text.';
        return `${n(id)}: ${r.text('Format', 'stFormat', book.biff8 ? 2 : 1, note)}`;
    },
    1212: (r) => {
        const [row, col] = [r.u16At(r.at), r.u8At(r.at + 4)];
        const cells = r.range('Cells', 'ref', 1, 'The cells that use it.');
        r.u8('Reserved', 'reserved', { note: 'Always 0.' });
        r.u8('Used by', 'cUse', { note: 'How many cells use it.', show: (v) => plural(v, 'cell') });
        return `${cells}: ${r.formula('Formula, for the first of them', 'rgce', row, col)}`;
    },
    2057: (r) => {
        const version = r.u16('Version', 'vers', {
            note: 'The version of the format: 0x0500 for Excel 5.0 and 95, 0x0600 for Excel 97 and later.',
            show: (v) => (v === 0x600 ? 'BIFF8 (Excel 97 and later)' : v === 0x500 ? 'BIFF5 (Excel 5.0 and 95)' : h(v, 4)),
        });
        const kind = r.u16('Begins', 'dt', { note: 'What part of the workbook this begins.', show: (v) => PARTS[v] ?? h(v, 4) });
        const build = r.u16('Build', 'rupBuild', { note: 'The build of Excel that saved it.' });
        const year = r.u16('Year', 'rupYear', { note: 'The year this version of the format is from: 1996 or 1997 for Excel 97 and later.', show: String });
        if (version === 0x600 && r.room >= 8) {
            r.bits(
                'History',
                'fWin to verXLHigh',
                4,
                BOF_HISTORY,
                'Where the file has been.',
                (v) => `${v & 1 ? 'Windows' : 'Not Windows'}, up to ${EXCELS[bitsOf(v, 14, 4)] ?? 'an unknown version'}`
            );
            r.bits(
                'Versions',
                'verLowestBiff, verLastXLSaved',
                4,
                [
                    [0, 8, 'Oldest format that reads it', 'verLowestBiff', 'The oldest version of the format a program has to know: 6.'],
                    [8, 4, 'Last saved by', 'verLastXLSaved', 'The version of Excel that saved it last.', EXCELS],
                ],
                'Which versions of Excel can read it, and saved it last.',
                (v) => `Last saved by ${EXCELS[bitsOf(v, 8, 4)] ?? 'an unknown version'}`
            );
        }
        return `${PARTS[kind] ?? 'Unknown'}, build ${n(build)}${year ? ` (${year})` : ''}`;
    },
    2147: (r) => {
        r.future();
        r.u32('Size', 'cb', { note: 'How many bytes the record takes.', show: bytesLabel });
        r.bits(
            'Options',
            'fDontAutoRecover to fOpenedViaSafeLoad',
            4,
            [
                [0, 1, 'No AutoRecover', 'fDontAutoRecover', 'Excel doesn’t save copies of it as it’s worked on.'],
                [1, 1, 'PivotTable fields hidden', 'fHidePivotList', 'The PivotTable field list is hidden.'],
                [2, 1, 'Names left out', 'fFilterPrivacy', 'Excel takes personal details out when it saves.'],
                [3, 1, 'Smart tags kept', 'fEmbedFactoids', 'Smart tags are saved with the workbook.'],
                [4, 2, 'Smart tags shown', 'mdFactoidDisplay', 'How smart tags are shown.', { 0: 'With their buttons', 1: 'Buttons only', 2: 'No' }],
                [6, 1, 'Saved while recovering', 'fSavedDuringRecovery', 'It was saved by AutoRecover.'],
                [7, 1, 'Saved in a hurry', 'fCreatedViaMinimalSave', 'Excel saved as little as it could, because something was wrong.'],
                [8, 1, 'Repaired', 'fOpenedViaDataRecovery', 'It was opened by taking the data out of a damaged file.'],
                [9, 1, 'Opened carefully', 'fOpenedViaSafeLoad', 'It was opened in Excel’s mode for damaged files.'],
            ],
            'How Excel recovers and opens the workbook.'
        );
        r.u8('Options from Excel 2003', 'grbit1', { note: 'Smart documents’ warnings, and whether ink notes are shown.', hex: true });
        r.u8('Options from Excel 2007', 'grbit2', { note: 'How published items and PivotTables’ data are treated.', hex: true });
    },
    2151: (r) => {
        r.future();
        const kind = r.pick('Feature', 'isf', 2, FEATURES, 'What the feature is.');
        r.u8('Reserved', 'reserved', { note: 'Always 1.' });
        const has = r.u32('Has data', 'cbHdrData', { note: '0xFFFFFFFF when the feature’s data follows.', show: (v) => (v ? 'Yes' : 'No') });
        if (has && kind === 2 && r.room >= 4) r.bits('Still allowed when protected', 'rgbHdrData', 4, STILL_ALLOWED, 'What can still be done once the sheet is protected.');
        return FEATURES[kind];
    },
    2172: (r) => {
        r.future();
        r.u16('Reserved', 'reserved', { note: 'Always 0.' });
        const count = r.u16('Formats', 'cxfs', { note: 'How many cell formats there are.' });
        r.u32('Checksum', 'crc', { note: 'A checksum of all the XF records.', hex: true });
        return plural(count, 'format');
    },
    2173: (r, book) => {
        r.future();
        r.u16('Reserved', 'reserved1', { note: 'Always 0.' });
        const i = r.u16('Format', 'ixfe', { note: 'The cell format it adds to, by its place.' });
        r.u16('Reserved', 'reserved2', { note: 'Always 0.' });
        const count = r.u16('Additions', 'cexts', { note: 'How many follow.' });
        return `Format ${n(i)}: ${lower(additions(r, book, count, false))}`;
    },
    2187: (r) => {
        r.future();
        r.u16('Zoom', 'wScalePLV', { note: 'How big the sheet is shown in Page Layout view, in percent.', show: (v) => (v ? `${n(v)}%` : 'As usual') });
        const v = r.bits(
            'Options',
            'fPageLayoutView, fRulerVisible, fWhitespaceHidden',
            2,
            [
                [0, 1, 'In use', 'fPageLayoutView', 'The sheet is shown in Page Layout view.'],
                [1, 1, 'Ruler shown', 'fRulerVisible', 'The ruler shows in Page Layout view.'],
                [2, 1, 'Margins hidden', 'fWhitespaceHidden', 'The space around pages is hidden in Page Layout view.'],
            ],
            'How Page Layout view shows the sheet.'
        );
        return v & 1 ? 'In use' : 'Not in use';
    },
    2188: (r) => {
        r.future();
        return r.yes('Not checked', 'fNoCompatChk', 4, 'Whether Excel skips checking what older versions would lose.') ? 'Not checked' : 'Checked';
    },
    2190: (r) => {
        r.future();
        const count = r.u32('Styles', 'cts', { note: 'How many table styles there are, counting Excel’s own 144.' });
        const a = r.u16('Tables’ style: length', 'cchDefTableStyle', { note: 'How many characters the tables’ style has.' });
        const b = r.u16('PivotTables’ style: length', 'cchDefPivotStyle', { note: 'How many characters the PivotTables’ style has.' });
        r.utf16('Tables’ style', 'rgchDefTableStyle', Math.min(a, r.room >> 1), 'The style new tables get.');
        r.utf16('PivotTables’ style', 'rgchDefPivotStyle', Math.min(b, r.room >> 1), 'The style new PivotTables get.');
        return plural(count, 'style');
    },
    2194: (r, book) => {
        r.future();
        const v = r.bits(
            'Options',
            'fBuiltIn, fHidden, fCustom',
            1,
            [
                [0, 1, 'Built in', 'fBuiltIn', 'It’s one of Excel’s own styles.'],
                [1, 1, 'Hidden', 'fHidden', 'It isn’t listed.'],
                [2, 1, 'Changed', 'fCustom', 'It’s one of Excel’s own styles, changed.'],
            ],
            'Whether it’s one of Excel’s own styles, and whether it’s listed.'
        );
        r.pick(
            'Category',
            'iCategory',
            1,
            { 0: 'Custom', 1: 'Good, bad and neutral', 2: 'Data and model', 3: 'Titles and headings', 4: 'Themed', 5: 'Number format', 255: 'None' },
            'Where it’s listed.'
        );
        r.u8('Which built-in style', 'builtInData.istyBuiltIn', { note: 'Which of Excel’s own styles it is.', show: (x) => (v & 1 ? (STYLES[x] ?? `Built-in style ${n(x)}`) : 'None') });
        r.u8('Outline level', 'builtInData.iLevel', { note: 'For the outline styles, how deep, counting from 0; 255 otherwise.' });
        const count = r.u16('Name’s length', 'stName.cchCharacters', { note: 'How many characters the name has.' });
        const name = r.utf16('Name', 'stName.rgchData', Math.min(count, r.room >> 1), 'The style’s name, in UTF-16.');
        r.u16('Reserved', 'xfProps.reserved', { note: 'Always 0.' });
        additions(r, book, r.u16('Additions', 'xfProps.cprops', { note: 'How many follow.' }), true);
        return `${name}${v & 2 ? ' (hidden)' : ''}`;
    },
    2198: (r) => {
        r.future();
        const v = r.u32('Theme', 'dwThemeVersion', {
            note: '0 for a theme of the workbook’s own, which follows; otherwise, the version of Office whose usual theme it is.',
            show: (x) => (x ? n(x) : 'Its own'),
        });
        r.rest('The theme', 'rgb', 'A Zip file with the theme as XML, as .xlsx files hold it.');
        return v ? 'Office’s usual one' : 'Its own';
    },
    2202: (r) => {
        r.future();
        const on = r.yes('Several threads', 'fMTREnabled', 4, 'Whether formulas are worked out on several threads at once.');
        r.yes('Number set by hand', 'fUserSetThreadCount', 4, 'Whether the number of threads was set by hand.');
        const count = r.i32('Threads', 'cUserThreadCount', { note: 'How many threads, when set by hand.' });
        return on ? plural(count, 'thread') : 'One thread';
    },
    2203: (r) => {
        r.future();
        return r.yes('Compressed', 'fAutoCompressPictures', 4, 'Whether pictures are made smaller when saved.') ? 'Yes' : 'No';
    },
    2204: (r) => {
        r.future();
        r.guid('View', 'guidSView', 'The custom view it’s for; zeros for the sheet itself.');
        r.bits(
            'Options',
            'fHFDiffOddEven to fHFAlignMargins',
            2,
            [
                [0, 1, 'Even pages differ', 'fHFDiffOddEven', 'Even pages have a header and footer of their own.'],
                [1, 1, 'First page differs', 'fHFDiffFirst', 'The first page has a header and footer of its own.'],
                [2, 1, 'Scaled with the sheet', 'fHFScaleWithDoc', 'The header and footer grow and shrink when the sheet is scaled for printing.'],
                [3, 1, 'Lined up with the margins', 'fHFAlignMargins', 'The header and footer start and end where the page’s margins do.'],
            ],
            'Which pages have headers and footers of their own.'
        );
        const all: [string, string][] = [
            ['Even pages’ header', 'HeaderEven'],
            ['Even pages’ footer', 'FooterEven'],
            ['First page’s header', 'HeaderFirst'],
            ['First page’s footer', 'FooterFirst'],
        ];
        const counts = all.map(([name, term]) => r.u16(`${name}: length`, `cch${term}`, { note: 'How many characters it has; 0 for none.' }));
        // The lengths come first, so the text has none of its own.
        const said = all.flatMap(([name, term], i) => (counts[i] && r.room ? [r.chars(name, `str${term}`, counts[i], HEADER_NOTE)] : []));
        return said.length ? glimpse(said.join(', ')) : 'None';
    },
    2211: (r) => {
        r.future();
        return r.yes('Everything, each time', 'fNoDeps', 4, 'Whether every formula is worked out each time, not only those whose cells changed.') ? 'Yes' : 'No';
    },
};
