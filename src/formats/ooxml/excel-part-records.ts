import { bytesLabel } from '../../core/bytes';
import { type BitPart, glimpse, h, n, numberText, plural, quoted } from '../../core/field-reader';
import { CHARSET_NAMES } from '../charsets';
import { ERRORS, formatName, rkNumber } from '../cfb/excel-book';
import { characters, inches, PATTERNS, points, READING, rotation } from '../cfb/excel-readers';
import { additions, ALIGN, ALIGN_DOWN, CALCULATION, COMPARED, FONT_SCHEMES, HEADER_NOTE, HIDDEN, INPUTS, PANES, PAPERS, RK_NOTE } from '../cfb/excel-records';
import { cellText, columnText, fontText, formatText, type PartReader, rowText, said } from './excel-part-reader';

/**
 * What's in each kind of record of Excel's binary workbooks (.xlsb), value by value, for those that real workbooks have
 * ([MS-XLSB] 2.4). A record without a reader here is named and explained, its contents left whole; so is the part of a
 * pivot table's records that only says how it's laid out.
 */
export type ReadPart = (r: PartReader) => string | void;

/** Bits that are each a yes or no: from the lowest up, or with their own places. */
const flags = (list: [bit: number, name: string, term: string, note?: string][]): BitPart[] => list.map(([bit, name, term, note]) => [bit, 1, name, term, note]);
const yes = (v: number) => (v ? 'Yes' : 'No');
const listed =
    (one: string, term: string, many?: string): ReadPart =>
    (r) =>
        r.room ? plural(r.count('How many', term, 'How many follow.'), one, many) : undefined;
const words =
    (name: string, term: string, note?: string): ReadPart =>
    (r) =>
        said(r.words(name, term, note));
const linked =
    (term: string, note: string): ReadPart =>
    (r) =>
        r.link('Part', term, note);

/** A cell: its column, unless it's the next one, then its format, then what it has. */
const cell =
    (short: boolean, read: (r: PartReader) => string): ReadPart =>
    (r) => {
        r.now.col = short ? r.now.col + 1 : r.column('Column', 'cell.column');
        r.look();
        return read(r);
    };
const blank = () => 'Empty';
const small = (r: PartReader) => numberText(rkNumber(r.u32('Number', 'value', { note: RK_NOTE, show: (v) => numberText(rkNumber(v)) })));
const whole = (r: PartReader) => numberText(r.f64('Number', 'xnum', { note: 'A number in 8 bytes (IEEE 754).' }));
const truth = (r: PartReader) => (r.pick('Value', 'fBool', 1, { 0: 'FALSE', 1: 'TRUE' }) ? 'TRUE' : 'FALSE');
const error = (r: PartReader) => ERRORS[r.pick('Error', 'bError', 1, ERRORS, 'Why there’s no value.')] ?? 'Unknown error';
const text = (r: PartReader) => said(r.words('Text', 'value'));
const shared = (r: PartReader) => {
    const show = (v: number) => (r.part.look.strings[v] === undefined ? `Text ${n(v)}` : quoted(glimpse(r.part.look.strings[v])));
    return show(r.u32('Text', 'isst', { note: 'Its place in the workbook’s shared text (sharedStrings.bin), counting from 0.', show }));
};
const richText = (r: PartReader) => said(r.rich());
/** A cell with a formula: the value it last gave, then the formula. */
const withFormula = (read: (r: PartReader) => string): ReadPart =>
    cell(false, (r) => {
        const value = read(r);
        r.bits('Options', 'grbitFlags', 2, [[1, 1, 'Worked out when opened', 'fAlwaysCalc', 'Whether it’s worked out again when the workbook is opened.']], 'When the formula is worked out.');
        const formula = r.codes('Formula', 'formula', 'What the cell works out.');
        return `${value}, from ${glimpse(formula)}`;
    });
const kept =
    (read: (r: PartReader) => string): ReadPart =>
    (r) => {
        const col = r.column('Column', 'col');
        return `${cellText(r.now.row, col)}: ${read(r)}`;
    };

const PROTECTED: [name: string, term: string, note: string][] = [
    ['Objects', 'fObjects', 'Whether people may change shapes and other objects.'],
    ['Scenarios', 'fScenarios', 'Whether people may change scenarios.'],
    ['Formatting cells', 'fFormatCells', 'Whether people may format cells.'],
    ['Formatting columns', 'fFormatColumns', 'Whether people may format columns.'],
    ['Formatting rows', 'fFormatRows', 'Whether people may format rows.'],
    ['Putting in columns', 'fInsertColumns', 'Whether people may put in columns.'],
    ['Putting in rows', 'fInsertRows', 'Whether people may put in rows.'],
    ['Putting in links', 'fInsertHyperlinks', 'Whether people may put in links.'],
    ['Deleting columns', 'fDeleteColumns', 'Whether people may delete columns.'],
    ['Deleting rows', 'fDeleteRows', 'Whether people may delete rows.'],
    ['Selecting locked cells', 'fSelLockedCells', 'Whether people may select locked cells.'],
    ['Sorting', 'fSort', 'Whether people may sort.'],
    ['Filtering', 'fAutoFilter', 'Whether people may filter.'],
    ['Using pivot tables', 'fPivotTables', 'Whether people may use pivot tables.'],
    ['Selecting unlocked cells', 'fSelUnlockedCells', 'Whether people may select unlocked cells.'],
];
const password = (r: PartReader, term: string, name = 'Password check') =>
    r.u16(name, term, { note: 'A 16-bit check of the password, not the password; 0 when there’s none.', show: (v) => (v ? h(v, 4) : 'None') });
const protection = (r: PartReader) => {
    const on = r.yes('Protected', 'fLocked', 4, 'Whether the sheet is protected at all: the rest only matters when it is.');
    for (const [name, term, note] of PROTECTED) r.pick(name, term, 4, { 0: 'Not allowed', 1: 'Allowed' }, note);
    return on;
};
/** A password's hash, made the newer way: the hash, the salt, and which algorithm. */
const hashed = (r: PartReader, name: string, term: string) => {
    let how = '';
    r.group(
        name,
        term,
        () => {
            for (const [part, partTerm, note] of [
                ['Hash', 'rgbHash', 'The password, hashed: whoever types the same one gets the same hash.'],
                ['Salt', 'rgbSalt', 'Random bytes hashed with the password, so the same one gives another hash in every file.'],
            ]) {
                const size = r.u32(`${part}’s size`, `${partTerm}.cb`, { show: bytesLabel });
                r.bytes(part, partTerm, Math.min(size, r.room), note);
            }
            how = r.words('Algorithm', 'szAlgName', 'What it’s hashed with.') ?? 'None';
            return how;
        },
        'How a password can be checked without the file having it.'
    );
    return how;
};
const SPINS = 'How many times the password is hashed over, so that guessing takes long.';
const LOCKS = flags([
    [0, 'Sheets', 'fLockStructure', 'Sheets can’t be added, moved, renamed, hidden or shown.'],
    [1, 'Windows', 'fLockWindow', 'The workbook’s windows can’t be moved or resized.'],
    [2, 'Tracked changes', 'fLockRevision', 'Tracking of changes can’t be turned off.'],
]);
const set = (v: number, parts: BitPart[]) => parts.filter(([bit]) => (v >>> bit) & 1).map((p) => p[2]);

const VIEW = flags([
    [0, 'Window locked', 'fWnProt', 'The window can’t be moved, as the workbook’s windows are protected.'],
    [1, 'Formulas shown', 'fDspFmla', 'Cells show their formulas, not what they give.'],
    [2, 'Gridlines', 'fDspGrid', 'Lines between the cells are shown.'],
    [3, 'Row and column headings', 'fDspRwCol', 'The numbers and letters at the edges are shown.'],
    [4, 'Zeros', 'fDspZeros', 'Cells with 0 show it, instead of nothing.'],
    [5, 'Right to left', 'fRightToLeft', 'Column A is on the right.'],
    [6, 'Selected', 'fSelected', 'Its tab is selected.'],
    [7, 'Ruler', 'fDspRuler', 'The ruler is shown, in the page layout view.'],
    [8, 'Outline', 'fDspGuts', 'The signs that fold rows and columns away are shown.'],
    [9, 'Usual gridline color', 'fDefaultHdr', 'Gridlines have the usual color.'],
    [10, 'White space hidden', 'fWhitespaceHidden', 'Margins are left out of the page layout view.'],
]);
const VIEWS = { 0: 'Normal', 1: 'Page breaks', 2: 'Page layout' };
const ZOOM = { note: 'In percent; 0 when it isn’t set.', show: (v: number) => (v ? `${n(v)}%` : 'Not set') };
const TWIPS = 'In twips, 1,440 to the inch.';
const SHEET = flags([
    [0, 'Page breaks shown', 'fShowAutoBreaks', 'The page breaks Excel works out are shown.'],
    [3, 'Published', 'fPublish', 'It’s published to a server.'],
    [4, 'Dialog box', 'fDialog', 'It’s a dialog box, from Excel 5.0.'],
    [5, 'Outline styles', 'fApplyStyles', 'Rows and columns get styles by how deep they are in the outline.'],
    [6, 'Totals below', 'fRowSumsBelow', 'Total rows are below the rows they add up.'],
    [7, 'Totals on the right', 'fColSumsRight', 'Total columns are on the right of those they add up.'],
    [8, 'Fit to pages', 'fFitToPage', 'It’s made smaller to fit a number of pages when printed.'],
    [10, 'Outline shown', 'fShowOutlineSymbols', 'The signs that fold rows and columns away are shown.'],
    [12, 'Scrolls sideways together', 'fSyncHoriz', 'Windows of it scroll sideways together.'],
    [13, 'Scrolls down together', 'fSyncVert', 'Windows of it scroll down together.'],
    [14, 'Lotus 1-2-3 formulas', 'fAltExprEval', 'Formulas are worked out as Lotus 1-2-3 did.'],
    [15, 'Lotus 1-2-3 typing', 'fAltFormulaEntry', 'Formulas are typed as in Lotus 1-2-3.'],
    [16, 'Filtered', 'fFilterMode', 'A filter hides some of its rows.'],
    [17, 'Conditional formatting worked out', 'fCondFmtCalc', 'Its conditional formatting is worked out.'],
]);
const FAMILIES = { 0: 'Any', 1: 'Roman (with serifs)', 2: 'Swiss (without serifs)', 3: 'Modern (fixed width)', 4: 'Script', 5: 'Decorative' };
const UNDERLINES = { 0: 'None', 1: 'Single', 2: 'Double', 0x21: 'Single, for accounting', 0x22: 'Double, for accounting' };
const FONT = flags([
    [1, 'Italic', 'fItalic', 'The letters slant.'],
    [3, 'Struck through', 'fStrikeout', 'A line runs through the text.'],
    [4, 'Outline', 'fOutline', 'Only the letters’ outlines, on a Mac.'],
    [5, 'Shadow', 'fShadow', 'With a shadow, on a Mac.'],
    [6, 'Condensed', 'fCondense', 'Letters closer together, on a Mac.'],
    [7, 'Extended', 'fExtend', 'Letters further apart, on a Mac.'],
]);
const PLACED: BitPart[] = [
    [0, 3, 'Across', 'alc', 'How the text is placed, left to right.', ALIGN],
    [3, 3, 'Down', 'alcv', 'How the text is placed, top to bottom.', ALIGN_DOWN],
    [6, 1, 'Wrapped', 'fWrap', 'Long text goes on in new lines inside the cell.'],
    [7, 1, 'Last line spread out', 'fJustLast', 'The last line of spread-out text is spread out too.'],
    [8, 1, 'Shrunk to fit', 'fShrinkToFit', 'Text is made smaller until it fits.'],
    [9, 1, 'Merged', 'fMergeCell', 'The cell is one of several shown as one.'],
    [10, 2, 'Reading order', 'iReadingOrder', 'Which way the text is read.', READING],
    [12, 1, 'Locked', 'fLocked', 'The cell can’t be changed when its sheet is protected.'],
    [13, 1, 'Formula hidden', 'fHidden', 'Its formula isn’t shown when its sheet is protected.'],
    [14, 1, 'Pivot table button', 'fSxButton', 'It has a pivot table’s button.'],
    [15, 1, 'Starts with a quote mark', 'f123Prefix', 'What’s typed is text even if it looks like a number: the quote mark in front isn’t shown.'],
];
const DIFFERS = flags([
    [0, 'Number format', 'xfGrbitAtr'],
    [1, 'Font', 'xfGrbitAtr'],
    [2, 'Placement', 'xfGrbitAtr'],
    [3, 'Borders', 'xfGrbitAtr'],
    [4, 'Fill', 'xfGrbitAtr'],
    [5, 'Protection', 'xfGrbitAtr'],
]);

/** Whether a rule looks at a value, a formula's answer and so on; and which test it makes. */
const RULES = { 1: 'By the cell’s value', 2: 'By a formula or a test', 3: 'Color scale', 4: 'Data bars', 5: 'Top or bottom values', 6: 'Icons' };
// prettier-ignore
const TESTS = {
    0: 'Compares the value', 1: 'Formula', 2: 'Color scale', 3: 'Data bars', 4: 'Icons', 5: 'Top or bottom values', 7: 'Values there once', 8: 'Has some text', 9: 'Empty', 10: 'Not empty', 11: 'Has an error', 12: 'Has no error',
    15: 'Today', 16: 'Tomorrow', 17: 'Yesterday', 18: 'Last 7 days', 19: 'Last month', 20: 'Next month', 21: 'This week', 22: 'Next week', 23: 'Last week', 24: 'This month', 25: 'Above average', 26: 'Below average',
    27: 'Values there more than once', 29: 'Average or above', 30: 'Average or below',
};
// prettier-ignore
const TABLE_PARTS = {
    0: 'Whole table', 1: 'Header row', 2: 'Total row', 3: 'First column', 4: 'Last column', 5: 'First row stripe', 6: 'Second row stripe', 7: 'First column stripe', 8: 'Second column stripe', 9: 'First header cell', 10: 'Last header cell',
    11: 'First total cell', 12: 'Last total cell', 13: 'First subtotal column', 14: 'Second subtotal column', 15: 'Third subtotal column', 16: 'First subtotal row', 17: 'Second subtotal row', 18: 'Third subtotal row', 19: 'Empty row',
    20: 'First column subheading', 21: 'Second column subheading', 22: 'Third column subheading', 23: 'First row subheading', 24: 'Second row subheading', 25: 'Third row subheading', 26: 'Page fields’ names', 27: 'Page fields’ values',
};
const TOTALS = { 0: 'None', 1: 'Average', 2: 'Count', 3: 'Count of numbers', 4: 'Highest', 5: 'Lowest', 6: 'Sum', 7: 'Standard deviation', 8: 'Variance', 9: 'Its own formula' };
// In the order of [MS-XLSB] 2.5.104 PivotItemType.
// prettier-ignore
const ITEMS = {
    0: 'A value', 1: 'Subtotal', 2: 'Sum', 3: 'Count', 4: 'Average', 5: 'Highest', 6: 'Lowest', 7: 'Product', 8: 'Count of numbers', 9: 'Standard deviation', 10: 'Standard deviation of all', 11: 'Variance', 12: 'Variance of all',
    13: 'Grand total', 14: 'Empty line',
};
const SUMMED = {
    0: 'Sum',
    1: 'Count',
    2: 'Average',
    3: 'Highest',
    4: 'Lowest',
    5: 'Product',
    6: 'Count of numbers',
    7: 'Standard deviation',
    8: 'Standard deviation of all',
    9: 'Variance',
    10: 'Variance of all',
};
const SIDES = flags([
    [0, 'Rows', 'sxaxisRw', 'It’s down the side.'],
    [1, 'Columns', 'sxaxisCol', 'It’s across the top.'],
    [2, 'Page', 'sxaxisPage', 'The whole table can be filtered by it.'],
    [3, 'Values', 'sxaxisData', 'It’s added up, counted or averaged.'],
]);
const LEVEL = { note: 'What a program must be able to do, as a version: 3 for Excel 2007, 4 for 2010, 5 for 2013, 6 for 2016, more for later ones.' };
const LAYOUT = 'How it’s laid out, and what can be done with it.';
const restOf = (r: PartReader, note = LAYOUT) => r.rest('Layout and options', undefined, note);
const fieldNumber = (v: number) => (v === 0xfffffffe ? 'The values' : n(v));

const SUPPORT: Record<number, ReadPart> = {
    355: (r) => {
        const to = r.link('Part', 'strRelID', 'The part with what’s known of the other workbook.');
        return to;
    },
    357: () => undefined,
    358: (r) => r.rest('Unused', undefined, 'Not part of the record, but some programs write it.'),
    359: (r) => {
        const count = r.count('How many', 'cTab', 'How many sheets it has.');
        const names: string[] = [];
        for (let i = 0; i < count && r.room >= 4 && i < 2_000; i++) names.push(r.words(`Sheet ${n(i + 1)}`, 'sheetNames') ?? '');
        return glimpse(names.map(quoted).join(', ')) || 'None';
    },
    360: (r) => {
        const kind = r.pick('Kind', 'sbt', 2, { 0: 'Another workbook', 1: 'A program (DDE)', 2: 'A linked object (OLE)' }, 'What the values come from.');
        r.now.outside = kind;
        if (kind === 0) {
            const to = r.link('Workbook', 'string1', 'Where the other workbook is.');
            r.words('Unused', 'string2', 'Always left out.');
            return to;
        }
        const one = kind === 1 ? r.words('Program', 'string1', 'The program that gives the values: a DDE server.') : r.link('Linked file', 'string1', 'The file that gives the values.');
        const two = r.words(
            kind === 1 ? 'Topic' : 'Program',
            'string2',
            kind === 1 ? 'What it’s asked about. A program that isn’t running is started with this, which malware uses to run commands.' : 'The program the file is for.'
        );
        return kind === 1 ? `${one ?? ''}|${two ?? ''}` : `${one ?? ''} (${two ?? 'unknown'})`;
    },
    361: words('Name', 'name'),
    362: (r) => {
        const count = r.count('How many', 'cXti', 'How many follow.');
        const show = (what: string) => (v: number) => (v === 0xffffffff ? 'A sheet that’s gone' : v === 0xfffffffe ? 'The whole workbook' : `${what} ${n(v + 1)}`);
        for (let i = 0; i < count && r.room >= 12; i++) {
            if (i >= 200) {
                r.bytes('More of them', 'rgXti', Math.min(r.room, (count - i) * 12));
                break;
            }
            r.group(
                `Reference ${n(i)}`,
                'rgXti',
                () => {
                    r.u32('Workbook', 'externalLink', { note: 'Its place in the list before this one, counting from 0.' });
                    r.u32('First sheet', 'firstSheet', { note: 'Its place among that workbook’s sheets, counting from 0.', show: show('Sheet') });
                    r.u32('Last sheet', 'lastSheet', { note: 'The same as the first, unless the formula is about several sheets in a row.', show: show('Sheet') });
                    return (r.part.names.sheet(i) ?? '').replace(/!$/, '') || 'No sheet';
                },
                'What a formula means by this number.'
            );
        }
        return plural(count, 'reference');
    },
    363: (r) => {
        const sheet = r.u32('Sheet', 'iTab', { note: 'Its place in the list of the other workbook’s sheets, counting from 0.' });
        r.bits('Options', 'fRefreshError', 1, [[0, 1, 'Couldn’t be fetched', 'fRefreshError', 'Getting its values failed the last time.']], 'How getting its values went.');
        return `Sheet ${n(sheet + 1)}`;
    },
    366: (r) => {
        r.now.row = r.row('Row', 'rw');
        return rowText(r.now.row);
    },
    367: kept(() => 'Empty'),
    368: kept(whole),
    369: kept(truth),
    370: kept(error),
    371: kept(text),
    577: words('Name', 'name'),
    578: (r) => {
        const rows = r.count('Rows', 'cRw', 'How many rows of values it gave.');
        const cols = r.count('Columns', 'cCol', 'How many columns of values it gave.');
        return `${plural(rows, 'row')} of ${n(cols)}`;
    },
    580: (r) => whole(r),
    581: (r) => error(r),
    582: (r) => text(r),
    583: () => 'Nothing',
    584: (r) => truth(r),
    585: (r) => {
        const size = r.u32('Size', 'cb', { note: 'How many bytes follow.', show: bytesLabel });
        r.bytes('Code', 'val', Math.min(size, r.room), 'The cells the name is for, as one of a formula’s codes; none when the other workbook doesn’t have the name.');
        return size ? bytesLabel(size) : 'Nothing';
    },
    586: (r) => {
        if (r.now.outside) {
            const v = r.bits(
                'How it’s given',
                'contents',
                2,
                flags([
                    [1, 'Kept up to date', 'fWantAdvise', 'The program is asked to say when the value changes.'],
                    [2, 'As a picture', 'fWantPict', 'The program is asked for a picture.'],
                ]),
                'How the program gives the value.'
            );
            r.rest('Unused', undefined, 'Ignored.');
            return v & 2 ? 'Kept up to date' : 'Fetched when asked';
        }
        // Real files have something in the bytes the description says are 0.
        r.bits('Options', 'fBuiltIn', 2, [[1, 1, 'Excel’s own', 'fBuiltIn', 'A name Excel gives a meaning, such as Print_Area.']], 'What kind of name it is.');
        const sheet = r.u32('Sheet', 'iSheet', { note: 'The sheet the name is for, counting from 1; 0 for the whole workbook.', show: (v) => (v ? n(v) : 'The whole workbook') });
        r.rest('Reserved', undefined, 'Ignored.');
        return sheet ? `Sheet ${n(sheet)}` : 'The whole workbook';
    },
    667: () => undefined,
};

const CELLS: Record<number, ReadPart> = {
    0: (r) => {
        r.now.row = r.row('Row', 'rw');
        r.now.col = -1;
        r.look();
        const height = r.u16('Height', 'miyRw', { note: 'In twentieths of a point; it only counts when it was set by hand or by the text in the row.', show: points });
        const v = r.bits(
            'Options',
            'fExtraAsc to fUnsynced',
            2,
            [
                [0, 1, 'Room at the top', 'fExtraAsc', 'It’s higher, for a thick line at the top of its cells.'],
                [1, 1, 'Room at the bottom', 'fExtraDsc', 'It’s higher, for a thick line at the bottom of its cells.'],
                [8, 3, 'Depth in the outline', 'iOutLevel', 'How many groups that can be folded away it’s in.'],
                [11, 1, 'Folded', 'fCollapsed', 'The group before it is folded away.'],
                [12, 1, 'Hidden', 'fDyZero', 'The row isn’t shown.'],
                [13, 1, 'Height was set', 'fUnsynced', 'The height above counts.'],
                [14, 1, 'Has a format', 'fGhostDirty', 'Its empty cells have the format above.'],
            ],
            'How the row is shown.'
        );
        r.bits('More options', 'fPhShow', 1, [[0, 1, 'Pronunciation shown', 'fPhShow', 'How it’s said is shown over Japanese text.']], 'How the row is shown.');
        const count = r.count('Runs of columns', 'ccolspan', 'How many runs follow: where in the row there may be cells.');
        const spans: string[] = [];
        for (let i = 0; i < Math.min(count, 16) && r.room >= 8; i++)
            r.group(`Run ${n(i + 1)}`, 'rgBrtColspan', () => {
                const [a, b] = [r.column('First column', 'colMic'), r.column('Last column', 'colLast')];
                spans.push(`${columnText(a)} to ${columnText(b)}`);
                return spans.at(-1);
            });
        return `Row ${rowText(r.now.row)}${v & 0x1000 ? ', hidden' : ''}${v & 0x2000 ? `, ${points(height)} high` : ''}`;
    },
    1: cell(false, blank),
    2: cell(false, small),
    3: cell(false, error),
    4: cell(false, truth),
    5: cell(false, whole),
    6: cell(false, text),
    7: cell(false, shared),
    8: withFormula(text),
    9: withFormula(whole),
    10: withFormula(truth),
    11: withFormula(error),
    12: cell(true, blank),
    13: cell(true, small),
    14: cell(true, error),
    15: cell(true, truth),
    16: cell(true, whole),
    17: cell(true, text),
    18: cell(true, shared),
    61: cell(true, richText),
    62: cell(false, richText),
    49: (r) => `Block ${n(r.u32('Block', 'icmb', { note: 'Which of the metadata blocks for cells, in metadata.bin, counting from 1.' }))}`,
    50: (r) => `Block ${n(r.u32('Block', 'ivmb', { note: 'Which of the metadata blocks for values, in metadata.bin, counting from 1.' }))}`,
    426: (r) => {
        const cells = r.area('Cells', 'rfx', 'The cells the formula fills.');
        r.bits('Options', 'fAlwaysCalc', 1, [[0, 1, 'Worked out when opened', 'fAlwaysCalc', 'Whether it’s worked out again when the workbook is opened.']], 'When the formula is worked out.');
        return `${cells}: ${glimpse(r.codes('Formula', 'formula', 'What the cells work out together.'))}`;
    },
    427: (r) => {
        const cells = r.area('Cells', 'rfx', 'The range with the cells that share the formula.');
        return `${cells}: ${glimpse(r.codes('Formula', 'formula', 'The formula as it is for the first cell. For the others its cells move along.', r.now.row, Math.max(0, r.now.col)))}`;
    },
    428: (r) => {
        const cells = r.area('Cells', 'rfx', 'The cells filled.');
        const [row1, col1] = [r.row('First input’s row', 'rwInput1'), r.column('First input’s column', 'colInput1')];
        const [row2, col2] = [r.row('Second input’s row', 'rwInput2'), r.column('Second input’s column', 'colInput2')];
        const v = r.bits(
            'Options',
            'fRow to fAlwaysCalc',
            1,
            flags([
                [0, 'Values across the top', 'fRow', 'With one input: its values are in a row, not a column.'],
                [1, 'Two inputs', 'fTable2', 'Values are tried in two cells at once.'],
                [2, 'First input is gone', 'fDeleted1', 'The first cell values were tried in was deleted.'],
                [3, 'Second input is gone', 'fDeleted2', 'The second cell values were tried in was deleted.'],
                [4, 'Worked out when opened', 'fAlwaysCalc', 'Whether it’s worked out again when the workbook is opened.'],
            ]),
            'How the values are tried.'
        );
        return `${cells}, by trying values in ${v & 4 ? 'a deleted cell' : cellText(row1, col1)}${v & 2 ? ` and ${v & 8 ? 'a deleted cell' : cellText(row2, col2)}` : ''}`;
    },
    63: (r) => {
        const sheet = r.u32('Sheet', undefined, { note: 'The sheet’s own number, which the workbook’s list of sheets gives.' });
        const [row, col] = [r.row('Row', undefined as never), r.column('Column', undefined as never)];
        r.u8('Options', undefined, { note: 'Unknown: this record isn’t in Microsoft’s description. Seen: 0, 1, 2 and 8.', hex: true });
        return `${cellText(row, col)} on sheet number ${n(sheet)}`;
    },
};

const TEXT: Record<number, ReadPart> = {
    19: richText,
    159: (r) => {
        if (!r.room) return undefined;
        r.count('Uses', 'cstTotal', 'How many cells use one of the texts.');
        return plural(r.count('Texts', 'cstUnique', 'How many different texts follow.'), 'text');
    },
    59: words('Text', 'st'),
    632: words('Author', 'author'),
    635: (r) => {
        const author = r.u32('Author', 'iauthor', { note: 'Their place in the list of authors, counting from 0.' });
        const at = r.area('Cell', 'rfx', 'The cell it’s on.');
        r.guid('Its own number', 'guid', 'Tells the comment apart, in a shared workbook.');
        return `${at}, by author ${n(author)}`;
    },
    637: richText,
    3072: (r) => r.guid('Number', undefined as never, 'A GUID: a random number no other thing should have.'),
    3073: (r) => {
        r.bytes('Numbers', undefined, Math.min(8, r.room), 'How many changes there have been, by whom they were made last.');
        const last = r.words('Which change', undefined as never, 'Which change it was, and a mark for the computer’s copy of the file it was made in.');
        r.rest('Other marks', undefined, 'More about the changes, as Microsoft’s services use it.');
        return said(last);
    },
};

const LOOKS: Record<number, ReadPart> = {
    43: (r) => {
        const height = r.u16('Height', 'dyHeight', { note: 'How big the font is, in twentieths of a point.', show: points });
        const v = r.bits('Style', 'grbit', 2, FONT, 'How the letters look.');
        const weight = r.u16('Weight', 'bls', { note: '400 is normal, 700 bold.', show: (x) => (x === 400 ? 'Normal' : x === 700 ? 'Bold' : n(x)) });
        r.pick('Raised or lowered', 'sss', 2, { 0: 'No', 1: 'Superscript', 2: 'Subscript' }, 'Whether the text is raised or lowered.');
        r.pick('Underline', 'uls', 1, UNDERLINES, 'How the text is underlined.');
        r.pick('Family', 'bFamily', 1, FAMILIES, 'The kind of font to use when this one isn’t there.');
        r.pick('Character set', 'bCharSet', 1, CHARSET_NAMES, 'Which set of characters the font has.');
        r.u8('Unused', 'unused', { note: 'Ignored.' });
        r.paint('Color', 'brtColor', 'The text’s color.');
        r.pick('Font scheme', 'bFontScheme', 1, FONT_SCHEMES, 'Which of the theme’s fonts it follows, if either: it changes when the theme does.');
        const name = r.words('Name', 'name', 'The font’s name.') ?? '';
        return `${name}, ${points(height)}${weight >= 600 ? ', bold' : ''}${v & 2 ? ', italic' : ''}`;
    },
    44: (r) => {
        const id = r.u16('Number', 'ifmt', { note: 'What cell formats call it. Excel’s own go up to 163.' });
        return `${n(id)}: ${r.words('Format', 'stFmtCode', 'How a number is shown: 0 for a digit, # for one only when it’s there, d, m and y for dates.') ?? ''}`;
    },
    45: (r) => {
        const kind = r.pick('Pattern', 'fls', 4, { ...PATTERNS, 40: 'Gradient' }, 'What kind of fill it is.');
        const front = r.paint('Color', 'brtColorFore', 'The pattern’s color; the whole color of a solid fill.');
        const back = r.paint('Color behind', 'brtColorBack', 'The color behind the pattern.');
        r.pick('Gradient', 'iGradientType', 4, { 0: 'In a line', 1: 'From a rectangle' }, 'Which way a gradient’s colors change.');
        r.f64('Angle', 'xnumDegree', { note: 'Which way a gradient in a line goes, in degrees.' });
        for (const [name, term] of [
            ['Left', 'xnumFillToLeft'],
            ['Right', 'xnumFillToRight'],
            ['Top', 'xnumFillToTop'],
            ['Bottom', 'xnumFillToBottom'],
        ])
            r.f64(name, term, { note: 'Where the rectangle a gradient starts from is, as a fraction of the cell.' });
        const stops = r.count('Gradient’s colors', 'cNumStop', 'How many colors the gradient goes through.');
        for (let i = 0; i < stops && r.room >= 16 && i < 256; i++)
            r.group(`Color ${n(i + 1)}`, 'xfillGradientStop', () => {
                const color = r.paint('Color', 'brtColor', 'A color of the gradient.');
                return `${color}, at ${numberText(r.f64('Where', 'xnumPosition', { note: 'How far along: 0 at the start, 1 at the end.' }) * 100)}%`;
            });
        return kind === 40 ? `Gradient of ${plural(stops, 'color')}` : kind === 1 ? `Solid: ${front}` : kind ? `${PATTERNS[kind] ?? 'Unknown'}: ${front}, on ${back}` : 'None';
    },
    46: (r) => {
        r.bits(
            'Lines across the cell',
            'fBdrDiagDown, fBdrDiagUp',
            1,
            flags([
                [0, 'Down', 'fBdrDiagDown', 'From the top left to the bottom right.'],
                [1, 'Up', 'fBdrDiagUp', 'From the bottom left to the top right.'],
            ]),
            'Which diagonal lines there are.'
        );
        const lines = (
            [
                ['Top', 'blxfTop'],
                ['Bottom', 'blxfBottom'],
                ['Left', 'blxfLeft'],
                ['Right', 'blxfRight'],
                ['Diagonal', 'blxfDiag'],
            ] as const
        ).flatMap(([name, term]) => {
            const line = r.border(name, term, 'One of the cell’s lines.');
            return line === 'None' ? [] : [`${name.toLowerCase()} ${line}`];
        });
        return glimpse(lines.join('; '), 120) || 'None';
    },
    47: (r) => {
        const from = r.u16('Based on', 'ixfeParent', {
            note: 'The style’s format this one starts from, counting from 0; a style’s own says so.',
            show: (v) => (v === 0xffff ? 'Nothing: it’s a style’s' : `Style’s format ${n(v)}`),
        });
        const format = r.u16('Number format', 'iFmt', { note: 'How numbers are shown.', show: (v) => formatName(r.part.look, v) });
        const font = r.u16('Font', 'iFont', { note: 'Which of the workbook’s fonts, counting from 0.', show: (v) => fontText(r.part.look, v) });
        const fill = r.u16('Fill', 'iFill', { note: 'Which of the workbook’s fills, counting from 0. The first is none.' });
        const border = r.u16('Borders', 'ixBorder', { note: 'Which of the workbook’s borders, counting from 0.' });
        r.u8('Turned', 'trot', { note: 'How far the text is turned.', show: rotation });
        r.u8('Indent', 'indent', { note: 'How far the text is moved in: 3 spaces each.' });
        r.bits(
            'Placement and protection',
            'alc to f123Prefix',
            2,
            PLACED,
            'How what’s in the cell is placed, and whether it can be changed.',
            (v) => `${ALIGN[v & 7]}, ${(ALIGN_DOWN[(v >> 3) & 7] ?? 'unknown').toLowerCase()}`
        );
        r.bits(
            from === 0xffff ? 'Left out of the style' : 'Different from its style',
            'xfGrbitAtr',
            2,
            DIFFERS,
            from === 0xffff ? 'What picking the style leaves as it was.' : 'What this format has of its own: when its style changes, that stays.'
        );
        return `${formatName(r.part.look, format)}, ${fontText(r.part.look, font)}${fill ? `, fill ${n(fill)}` : ''}${border ? `, borders ${n(border)}` : ''}`;
    },
    48: (r) => {
        r.u32('Format', 'ixf', { note: 'Which of the styles’ formats it stands for, counting from 0.' });
        r.bits(
            'Options',
            'grbitObj1',
            2,
            flags([
                [0, 'Excel’s own', 'fBuiltIn', 'It’s one of the styles Excel comes with.'],
                [1, 'Hidden', 'fHidden', 'It isn’t in the list people pick from.'],
                [2, 'Changed', 'fCustom', 'It’s one of Excel’s own, changed.'],
            ]),
            'What kind of style it is.'
        );
        r.u8('Excel’s number for it', 'iStyBuiltIn', { note: 'Which of Excel’s own styles it is: 0 is Normal.' });
        r.u8('Depth in the outline', 'iLevel', { note: 'For the styles of an outline’s rows and columns.', show: (v) => (v === 255 ? 'Not one of those' : n(v + 1)) });
        return said(r.words('Name', 'stName', 'What it’s called.'));
    },
    475: (r) => r.color('Color', 'bRed, bGreen, bBlue', 'The color, in place of Excel’s in the same place.'),
    507: (r) => {
        r.u16('Options', 'fNewBorder', { note: 'Whether it can say the lines between a range’s cells too.', show: (v) => (v & 0x8000 ? 'Lines between cells too' : 'None'), hex: false });
        r.u16('Reserved', 'xfprops.reserved', { note: 'Always 0.' });
        return additions(r, r.part.look, r.u16('Properties', 'xfprops.cprops', { note: 'How many things it changes.' }), true);
    },
    508: (r) => {
        r.count('How many', 'cts', 'How many styles of its own the workbook has; Excel’s aren’t listed.');
        const table = r.words('For new tables', 'strDefList', 'The style a new table gets.');
        r.words('For new pivot tables', 'strDefPivot', 'The style a new pivot table gets.');
        return said(table);
    },
    510: (r) => {
        r.bits(
            'For',
            'fIsPivot, fIsTable',
            2,
            flags([
                [1, 'Pivot tables', 'fIsPivot', 'It can be picked for pivot tables.'],
                [2, 'Tables', 'fIsTable', 'It can be picked for tables.'],
            ]),
            'What it can be picked for.'
        );
        r.count('How many', 'ctse', 'How many parts follow.');
        return said(r.words('Name', 'strName', 'What it’s called.'));
    },
    512: (r) => {
        const part = r.pick('Part', 'tseType', 4, TABLE_PARTS, 'Which part of a table it’s for.');
        r.u32('Rows or columns in a stripe', 'size', { note: 'How wide a stripe is; ignored for other parts.' });
        r.partial('Format', 'dxfId', 'How the part looks.');
        return TABLE_PARTS[part as 0] ?? 'Unknown';
    },
    572: (r) => r.paint('Color', 'colorMRU', 'The color.'),
    564: (r) => r.paint('Color', 'color', 'The color.'),
    1142: (r) => {
        r.blank();
        return said(r.words('For new slicers', 'stDefSlicer', 'The style a new slicer gets.'));
    },
    2098: (r) => {
        r.blank();
        return said(r.words('For new timelines', 'stDefTimelineStyle', 'The style a new timeline gets.'));
    },
};

const BOOK: Record<number, ReadPart> = {
    39: (r) => {
        const v = r.bits(
            'Options',
            'fHidden to fFutureFunction',
            4,
            [
                [0, 1, 'Hidden', 'fHidden', 'Excel doesn’t list it.'],
                [1, 1, 'Excel 4.0 macro', 'fFunc', 'It’s a macro’s, on a macro sheet.'],
                [2, 1, 'Visual Basic macro', 'fOB', 'It’s a macro’s, in Visual Basic.'],
                [3, 1, 'Macro', 'fProc', 'It’s a macro’s.'],
                [4, 1, 'May give several values', 'fCalcExp', 'Its formula calls something that can fill several cells.'],
                [5, 1, 'Excel’s own', 'fBuiltin', 'A name Excel gives a meaning, such as Print_Area.'],
                [6, 9, 'Category', 'fgrp', 'Which list of functions a macro is shown in.'],
                [15, 1, 'Published', 'fPublished', 'It’s published to a server.'],
                [16, 1, 'Parameter', 'fWorkbookParam', 'People can set it on the server.'],
                [17, 1, 'Newer function', 'fFutureFunction', 'It stands for a function newer than the format, which formulas call by this name.'],
            ],
            'What kind of name it is.'
        );
        r.u8('Shortcut key', 'chKey', { note: 'The letter that runs it with Ctrl, when it’s a macro’s.', show: (x) => (x ? String.fromCharCode(x) : 'None') });
        r.u32('Sheet', 'itab', { note: 'The sheet it’s for, by its place in the list, counting from 0.', show: (x) => (x === 0xffffffff ? 'The whole workbook' : `Sheet ${n(x + 1)}`) });
        const name = r.words('Name', 'name', 'What it’s called.') ?? '';
        const formula = r.room >= 4 ? r.codes('Stands for', 'formula', 'The cells, the value or the formula it’s a name for.') : 'None';
        if (r.room) r.words('Comment', 'comment', 'What whoever made it said of it.');
        if (v & 8 && r.room) {
            r.words('Unused', 'unusedstring1', 'Ignored.');
            r.words('Description', 'description', 'What the macro does, for the list of functions.');
            r.words('Help', 'helpTopic', 'Where the macro’s help is.');
            r.words('Unused', 'unusedstring2', 'Ignored.');
        }
        return `${name}: ${glimpse(formula)}`;
    },
    128: (r) => {
        r.guid('Macros’ project', 'guidCodeName', 'The macros’ type library; usually 0.');
        const app = r.words('Program', 'stAppName', 'The program that saved it: “xl” is Excel.');
        const last = r.words('Last saved by version', 'stLastEdited', '4 is Excel 2007, 5 is 2010, 6 is 2013, 7 is 2016 or later.');
        r.words('Lowest version', 'stLowestEdited', 'The oldest version that has saved it.');
        const build = r.words('Build', 'stRupBuild', 'Which build of the program.');
        return `${app === 'xl' ? 'Excel' : (app ?? 'Unknown')}, version ${last ?? 'unknown'}, build ${build ?? 'unknown'}`;
    },
    153: (r) => {
        if (!r.room) return undefined;
        const v = r.bits(
            'Options',
            'f1904 to fRefreshAll',
            4,
            [
                [0, 1, 'Dates from 1904', 'f1904', 'Days are counted from January 1, 1904, as on early Macs, not from 1900.'],
                [2, 1, 'Tables’ borders hidden', 'fHideBorderUnselLists', 'A table’s border is hidden when it isn’t selected.'],
                [3, 1, 'Personal details removed', 'fFilterPrivacy', 'Names and the like are taken out when it’s saved.'],
                [4, 1, 'Asked about a smart document', 'fBuggedUserAboutSolution', 'The person was already asked whether to load what goes with it.'],
                [5, 1, 'Ink shown', 'fShowInkAnnotation', 'Handwritten comments are shown.'],
                [6, 1, 'Keep a backup', 'fBackup', 'The last version is kept when it’s saved.'],
                [7, 1, 'Outside values not kept', 'fNoSaveSup', 'Values from other workbooks aren’t kept in it.'],
                [8, 2, 'Updating links', 'grbitUpdateLinks', 'Whether links to other files are updated when it’s opened.', { 0: 'Asks', 1: 'Never', 2: 'Always, without asking' }],
                [10, 1, 'Pivot table’s fields hidden', 'fHidePivotTableFList', 'The list of a pivot table’s fields is hidden.'],
                [11, 1, 'Published', 'fPublishedBookItems', 'It’s published to a server as a whole.'],
                [12, 1, 'Checked for older Excels', 'fCheckCompat', 'Saving it says what older versions would lose.'],
                [13, 2, 'Pictures and shapes', 'mdDspObj', 'Whether pictures and shapes are shown.', { 0: 'Shown', 1: 'As gray boxes', 2: 'Hidden' }],
                [15, 1, 'Pivot charts’ filters shown', 'fShowPivotChartFilter', 'The panel for filtering a pivot table’s chart is shown.'],
                [16, 1, 'Pictures made smaller', 'fAutoCompressPictures', 'Pictures are compressed when it’s saved.'],
                [18, 1, 'Fetch everything when opened', 'fRefreshAll', 'All data from outside is fetched again when it’s opened.'],
            ],
            'What the workbook is set to.'
        );
        r.u32('Theme’s version', 'dwThemeVersion', { note: 'Which version of Office’s usual theme it has.' });
        const name = r.room ? r.words('Name to macros', 'strName', 'What macros call the workbook.') : undefined;
        return `Dates from ${v & 1 ? 1904 : 1900}${name ? `, ${quoted(name)} to macros` : ''}`;
    },
    154: (r) => {
        r.bits('Options', 'fEmbedFactoids, mdFactoidDisplay', 1, [
            [0, 1, 'Saved with it', 'fEmbedFactoids', 'Smart tags are saved in the workbook.'],
            [1, 2, 'Shown', 'mdFactoidDisplay', 'How smart tags show themselves.', { 0: 'With a sign and a button', 1: 'Not at all', 2: 'With a button' }],
        ]);
    },
    155: (r) => {
        const v = r.bits(
            'How it was saved',
            'fDontAutoRecover to fOpenedViaSafeLoad',
            1,
            flags([
                [0, 'Not saved by itself', 'fDontAutoRecover', 'Excel doesn’t keep copies while it’s being worked on.'],
                [1, 'Saved while recovering', 'fSavedDuringRecovery', 'It was saved while recovering from a crash.'],
                [2, 'Only what was needed', 'fCreatedViaMinimalSave', 'Only the least was saved, in a hurry.'],
                [3, 'Opened by repair', 'fOpenedViaDataRecovery', 'It was opened by taking its data out of a damaged file.'],
                [4, 'Opened safely', 'fOpenedViaSafeLoad', 'It was opened in a way that skips what may be damaged.'],
            ])
        );
        return v & 0x1e ? undefined : 'Saved as usual';
    },
    156: (r) => {
        const state = r.pick('Shown', 'hsState', 4, HIDDEN, 'Whether its tab is shown.');
        r.u32('Its own number', 'iTabID', { note: 'Stays with the sheet when others are moved or deleted.' });
        const part = r.link('Part', 'strRelID', 'The part with the sheet.');
        const name = r.words('Name', 'strName', 'What’s on its tab.');
        return `${said(name)}, in ${part}${state ? `. ${HIDDEN[state] ?? 'Unknown'}` : ''}`;
    },
    157: (r) => {
        r.u32('Engine', 'recalcID', { note: 'Which version of Excel’s calculation last worked it out: a newer one works everything out again.' });
        const when = r.pick('When', 'fAutoRecalc', 4, CALCULATION, 'When formulas are worked out.');
        r.u32('Most rounds', 'cCalcCount', { note: 'How many times formulas that depend on themselves are worked out.' });
        r.f64('Smallest change', 'xnumDelta', { note: 'Those formulas stop when nothing changes by more than this.' });
        r.u32('Threads', 'cUserThreadCount', { note: 'How many calculations may run at once, when it was set.' });
        r.bits(
            'Options',
            'fFullCalcOnLoad to fNoDeps',
            r.room > 1 ? 2 : 1,
            flags([
                [0, 'Everything when opened', 'fFullCalcOnLoad', 'Everything is worked out when it’s opened.'],
                [1, 'Cells by letter and number', 'fRefA1', 'Cells are called A1, not R1C1.'],
                [2, 'Goes around', 'fIter', 'Formulas may depend on themselves, and are worked out over and over.'],
                [3, 'Full precision', 'fFullPrec', 'Numbers are worked with in full, not as they’re shown.'],
                [4, 'Not finished', 'fSomeUncalced', 'Some formulas weren’t worked out when it was saved.'],
                [5, 'Before saving', 'fSaveRecalc', 'Formulas are worked out before it’s saved.'],
                [6, 'Several at once', 'fMTREnabled', 'Several calculations may run at once.'],
                [7, 'Threads were set', 'fUserSetThreadCount', 'Someone set how many run at once.'],
                [8, 'Everything each time', 'fNoDeps', 'All cells are worked out each time, not only those that changed.'],
            ]),
            'How formulas are worked out.'
        );
        return CALCULATION[when];
    },
    158: (r) => {
        r.i32('Left', 'xWn', { note: TWIPS });
        r.i32('Top', 'yWn', { note: TWIPS });
        r.u32('Width', 'dxWn', { note: TWIPS });
        r.u32('Height', 'dyWn', { note: TWIPS });
        r.u32('Room for tabs', 'iTabRatio', { note: 'How much of the bottom edge is for tabs, in thousandths.' });
        r.u32('First tab shown', 'itabFirst', { note: 'The leftmost sheet among the tabs, counting from 0.' });
        const sheet = r.u32('Sheet shown', 'itabCur', { note: 'The sheet that was open, counting from 0.' });
        r.bits(
            'Options',
            'fHidden to fAFDateGroup',
            1,
            flags([
                [0, 'Hidden', 'fHidden', 'The window is hidden: opening the workbook shows nothing.'],
                [1, 'Hidden from the list', 'fVeryHidden', 'It’s hidden, and isn’t listed as that.'],
                [2, 'Minimized', 'fIconic', 'The window is minimized.'],
                [3, 'Scroll bar below', 'fDspHScroll', 'It has a scroll bar for going sideways.'],
                [4, 'Scroll bar at the side', 'fDspVScroll', 'It has a scroll bar for going down.'],
                [5, 'Tabs', 'fBotAdornment', 'The sheets’ tabs are shown.'],
                [6, 'Dates grouped', 'fAFDateGroup', 'Filters list dates by year and month.'],
            ]),
            'How the window is shown.'
        );
        return `On sheet ${n(sheet + 1)}`;
    },
    386: (r) => {
        const id = r.u32('Number', 'idSx', { note: 'What pivot tables call the data.' });
        return `${n(id)}: ${r.link('Part', 'irstcacheRelID', 'The part with the data’s fields.')}`;
    },
    534: (r) => {
        password(r, 'protpwdBook');
        password(r, 'protpwdRev', 'Password check for changes');
        return set(r.bits('Protected', 'wFlags', 2, LOCKS, 'What can’t be changed without the password.'), LOCKS).join(', ') || 'Nothing';
    },
    677: (r) => {
        r.u32('Rounds', 'dwBookSpinCount', { note: SPINS });
        r.u32('Rounds for changes', 'dwRevSpinCount', { note: SPINS });
        const v = r.bits('Protected', 'wFlags', 2, LOCKS, 'What can’t be changed without the password.');
        const how = hashed(r, 'Password', 'ipdBookPasswordData');
        hashed(r, 'Password for changes', 'ipdRevPasswordData');
        return `${set(v, LOCKS).join(', ') || 'Nothing'}, by ${how}`;
    },
    549: (r) => r.area('Cells', 'rfx', 'The cells shown.'),
    553: (r) => {
        r.bits(
            'Options',
            'fRelyOnCSS to fAllowPNG',
            2,
            flags([
                [0, 'Styles', 'fRelyOnCSS', 'Fonts are said in styles (CSS).'],
                [1, 'Pictures in a folder', 'fOrganizeInFolder', 'Pictures go in a folder of their own.'],
                [2, 'Long file names', 'fUseLongFileNames', 'Files can have long names.'],
                [4, 'Drawings as VML', 'fRelyOnVML', 'Drawings are kept as VML, which only Internet Explorer showed.'],
                [5, 'PNG', 'fAllowPNG', 'Pictures may be PNG files.'],
            ]),
            'How the page is made.'
        );
        r.pick(
            'Screen',
            'screenSize',
            1,
            {
                0: '544 × 376',
                1: '640 × 480',
                2: '720 × 512',
                3: '800 × 600',
                4: '1024 × 768',
                5: '1152 × 882',
                6: '1152 × 900',
                7: '1280 × 1024',
                8: '1600 × 1200',
                9: '1800 × 1440',
                10: '1920 × 1200',
            },
            'The smallest screen the page is made for.'
        );
        r.u32('Dots per inch', 'dwPixelsPerInch', { note: 'How fine its pictures are.' });
        r.u32('Code page', 'uiCodePage', { note: 'The character set of the page: 65001 is UTF-8.' });
    },
    1117: (r) => {
        r.blank();
        r.bits('Options', 'fDiscardImgEditData', 1, [[0, 1, 'Cropped parts thrown away', 'fDiscardImgEditData', 'What was cut off pictures isn’t kept.']], 'How pictures are saved.');
        const dots = r.u32('Pictures’ dots per inch', 'iImageDPI', { note: 'How fine pictures are when they’re made smaller.' });
        r.u32('Functions’ version', 'accuracyVersion', { note: 'Which way functions that were made more exact are worked out; usually 0.' });
        return `Pictures at ${n(dots)} dots per inch`;
    },
    2071: words('Folder', 'stAbsPath', 'Where it was saved: a folder on a computer, a server or in the cloud.'),
    2091: (r) => {
        if (r.room > 1) r.blank();
        r.bits(
            'Options',
            'fChartTrackingRefBased',
            1,
            [[0, 1, 'Charts follow cells', 'fChartTrackingRefBased', 'A chart point’s look stays with its cell when cells move, not with its place in the chart.']],
            'How charts are kept.'
        );
    },
    5097: (r) => {
        r.blank();
        return r.words('Feature', 'szName', 'What Microsoft calls it.');
    },
};

const SHEETS: Record<number, ReadPart> = {
    60: (r) => {
        const [first, last] = [r.column('First column', 'colFirst'), r.column('Last column', 'colLast')];
        const width = r.u32('Width', 'coldx', { note: 'In 256ths of a character: a digit of the workbook’s usual font.', show: characters });
        r.u32('Format', 'ixfe', { note: 'Which of the workbook’s cell formats its empty cells have, counting from 0.', show: (v) => formatText(r.part.look, v) });
        const v = r.bits(
            'Options',
            'fHidden to fCollapsed',
            2,
            [
                [0, 1, 'Hidden', 'fHidden', 'The columns aren’t shown.'],
                [1, 1, 'Width was set', 'fUserSet', 'The width isn’t the usual one.'],
                [2, 1, 'Fits what’s in it', 'fBestFit', 'The width was made to fit the cells.'],
                [3, 1, 'Pronunciation shown', 'fPhonetic', 'How it’s said is shown over Japanese text.'],
                [8, 3, 'Depth in the outline', 'iOutLevel', 'How many groups that can be folded away they’re in.'],
                [12, 1, 'Folded', 'fCollapsed', 'The group next to them is folded away.'],
            ],
            'How the columns are shown.'
        );
        return `${columnText(first)}${last === first ? '' : ` to ${columnText(last)}`}: ${characters(width)}${v & 1 ? ', hidden' : ''}`;
    },
    64: (r) => {
        const v = r.bits(
            'Rule',
            'valType to typOperator',
            4,
            [
                [0, 4, 'What may be typed', 'valType', 'What kind of thing the cells take.', INPUTS],
                [4, 3, 'When it isn’t that', 'errStyle', 'What Excel does with anything else.', { 0: 'Refuses it', 1: 'Warns, and asks', 2: 'Only says so' }],
                [8, 1, 'May be empty', 'fAllowBlank', 'The cells can be left empty.'],
                [9, 1, 'No arrow', 'fSuppressCombo', 'A list has no arrow for picking from it.'],
                [10, 8, 'Input method', 'mdImeMode', 'Which way of typing Japanese, Chinese or Korean is turned on.'],
                [18, 1, 'Hint shown', 'fShowInputMsg', 'A hint shows when the cell is selected.'],
                [19, 1, 'Message shown', 'fShowErrorMsg', 'A message shows when something else is typed.'],
                [20, 4, 'Compared', 'typOperator', 'How what’s typed is compared with the formulas below.', (x) => COMPARED[x + 1] ?? `Unknown (${n(x)})`],
            ],
            'What may be typed, and what happens otherwise.',
            (x) => INPUTS[x & 15] ?? 'Unknown'
        );
        const cells = r.areas('Cells', 'sqrfx', 'The cells the rule is for.');
        r.words('Message’s title', 'strErrorTitle');
        r.words('Message', 'strError', 'What Excel says when something else is typed.');
        r.words('Hint’s title', 'strPromptTitle');
        r.words('Hint', 'strPrompt', 'What shows when the cell is selected.');
        const first = r.codes('First value', 'formula1', 'What’s compared with, the lower of two, or the list to pick from.');
        r.codes('Second value', 'formula2', 'The higher of two values, when there are two.');
        return `${cells}: ${INPUTS[v & 15] ?? 'Unknown'}${v & 15 ? `, ${glimpse(first)}` : ''}`;
    },
    137: (r) => {
        r.bits('Options', 'fWnProt to fWhitespaceHidden', 2, VIEW, 'What’s shown.');
        const view = r.pick('View', 'xlView', 4, VIEWS, 'Which way the sheet is shown.');
        r.row('First row', 'rwTop', 'The row at the top of the window, counting from 0.');
        r.column('First column', 'colLeft', 'The column at the left of the window, counting from 0.');
        r.u8('Gridlines’ color', 'icvHdr', { note: 'By its place in the palette. 64 is the usual one.' });
        r.u8('Reserved', 'reserved2', { note: 'Always 0.' });
        r.u16('Reserved', 'reserved3', { note: 'Always 0.' });
        const zoom = r.u16('Zoom', 'wScale', ZOOM);
        r.u16('Zoom in the normal view', 'wScaleNormal', ZOOM);
        r.u16('Zoom in the page breaks view', 'wScaleSLV', ZOOM);
        r.u16('Zoom in the page layout view', 'wScalePLV', ZOOM);
        r.u32('Window', 'iWbkView', { note: 'Which of the workbook’s windows, counting from 0.' });
        return `${VIEWS[view as 0] ?? 'Unknown'}, ${zoom ? `${n(zoom)}%` : 'usual size'}`;
    },
    141: (r) => {
        r.bits('Options', 'fSelected', 2, flags([[0, 'Selected', 'fSelected', 'Its tab is selected.']]), 'What’s said of the view.');
        const zoom = r.u32('Zoom', 'wScale', ZOOM);
        r.u32('Window', 'iwbkview', { note: 'Which of the workbook’s windows, counting from 0.' });
        return zoom ? `${n(zoom)}%` : 'As big as the window';
    },
    147: (r) => {
        const low = r.u16At(r.at) | (r.u8At(r.at + 2) << 16);
        const at = r.at;
        r.group(
            'Options',
            'fShowAutoBreaks to fCondFmtCalc',
            () => {
                // Three bytes of bits: each part is noted at all of them.
                for (const [bit, , name, term, note] of SHEET) r.push({ name, offset: at, length: 3, value: yes((low >> bit) & 1), note, term, raw: String((low >> bit) & 1) });
                r.at = at + 3;
                return set(low, SHEET).join(', ') || 'None set';
            },
            'What the sheet is set to.'
        );
        const color = r.paint('Tab’s color', 'brtcolorTab', 'The color of the sheet’s tab.');
        r.row('Row windows scroll with', 'rwSync', 'For windows that scroll together.');
        r.column('Column windows scroll with', 'colSync', 'For windows that scroll together.');
        const name = r.words('Name to macros', 'strName', 'What macros call the sheet, whatever its tab says.');
        return [name ? `${quoted(name)} to macros` : '', color === 'Automatic' ? '' : `tab ${color}`].filter(Boolean).join(', ') || undefined;
    },
    148: (r) => (r.room >= 16 ? r.area('Cells', 'rfx', 'From the first row and column in use to the last.') : r.rest('Not whole', 'rfx', 'Too short for a range of cells.')),
    151: (r) => {
        const x = r.f64('Across', 'xnumXSplit', { note: 'How many columns are kept in view, or where the split is, in twips.' });
        const y = r.f64('Down', 'xnumYSplit', { note: 'How many rows are kept in view, or where the split is, in twips.' });
        r.row('First row below', 'rwTop');
        r.column('First column on the right', 'colLeft');
        r.pick('In use', 'pnnAct', 4, PANES, 'The part of the window that was in use.');
        const v = r.bits(
            'Options',
            'fFrozen, fFrozenNoSplit',
            1,
            flags([
                [0, 'Kept in view', 'fFrozen', 'The first rows and columns stay in view, not just apart.'],
                [1, 'Kept in view from the start', 'fFrozenNoSplit', 'They were kept in view without splitting the window first.'],
            ]),
            'How the window is split.'
        );
        return v & 3 ? `${plural(y, 'row')} and ${plural(x, 'column')} kept in view` : 'Split';
    },
    152: (r) => {
        r.pick('Part of the window', 'pnn', 4, PANES, 'Which part of a split window.');
        const [row, col] = [r.row('Row', 'rwAct'), r.column('Column', 'colAct')];
        r.u32('In range', 'dwRfxAct', { note: 'Which of the ranges below has that cell, counting from 0.' });
        r.areas('Selected', 'sqrfx', 'The cells selected.');
        return cellText(row, col);
    },
    161: (r) => r.area('Cells', 'rfx', 'The cells that are filtered, with their header.'),
    163: (r) => {
        const col = r.u32('Column', 'dwCol', { note: 'Which column of the filtered cells, counting from 0.' });
        r.bits(
            'Options',
            'fHideArrow, fNoBtn',
            2,
            flags([
                [0, 'No button', 'fHideArrow', 'The column has no filter button.'],
                [1, 'Button is on the next', 'fNoBtn', 'Its button is on the column after.'],
            ]),
            'How its button is shown.'
        );
        return `Column ${n(col + 1)}`;
    },
    165: (r) => {
        r.yes('Empty cells too', 'fBlank', 4, 'Whether rows with nothing in the column are shown.');
        r.bytes('Unused', 'unused', Math.min(4, r.room), 'Ignored.');
    },
    167: words('Value', 'rgch', 'What a cell shows when its row is let through.'),
    176: (r) => r.area('Cells', 'rfx', 'The cells shown as one.'),
    392: (r) => breaks(r),
    394: (r) => breaks(r),
    396: (r) => {
        const at = r.u32('After', 'unRwCol', { note: 'The new page starts at the row or column with this number, counting from 1.' });
        r.u32('From', 'unColRwStrt', { note: 'The first column or row the break is for, counting from 0.' });
        r.u32('To', 'unColRwEnd', { note: 'The last column or row the break is for, counting from 0.' });
        const manual = r.yes('Set by hand', 'fMan', 4, 'Whether someone put it there.');
        r.yes('Pivot table’s', 'fPivot', 4, 'Whether a pivot table put it there.');
        return `After ${n(at)}${manual ? ', set by hand' : ''}`;
    },
    461: (r) => {
        r.count('Rules', 'ccf', 'How many rules follow.');
        r.yes('Pivot table’s', 'fPivot', 4, 'Whether it’s only for a pivot table.');
        return r.areas('Cells', 'sqrfx', 'The cells whose look changes.');
    },
    463: (r) => {
        const kind = r.pick('Kind', 'iType', 4, RULES, 'What the rule does.');
        const test = r.pick('Test', 'iTemplate', 4, TESTS, 'What it looks for.');
        r.partial('Format', 'dxfId', 'How the cells then look.');
        r.i32('Order', 'iPri', { note: 'Rules with a lower number go first.' });
        r.i32('Setting', 'iParam', { note: 'What it compares by, or how many cells it’s for: it depends on the test.', show: (v) => (kind === 1 ? (COMPARED[v] ?? n(v)) : n(v)) });
        r.u32('Reserved', 'reserved1', { note: 'Always 0.' });
        r.u32('Reserved', 'reserved2', { note: 'Always 0.' });
        r.bits(
            'Options',
            'fStopTrue to fPercent',
            2,
            flags([
                [1, 'Stops here', 'fStopTrue', 'Later rules are skipped when this one is met.'],
                [2, 'Above', 'fAbove', 'For a rule about the average: above it, not below.'],
                [3, 'Bottom', 'fBottom', 'For the top or bottom values: the bottom ones.'],
                [4, 'In percent', 'fPercent', 'For the top or bottom values: a part of them, not a number.'],
            ]),
            'How the rule works.'
        );
        const sizes = [1, 2, 3].map((i) => r.u32(`Formula ${n(i)}’s size`, `cbFmla${i}`, { note: 'How many bytes its codes take; 0 when there’s none.' }));
        r.words('Text', 'strParam', 'The text to look for, when it looks for some.');
        const formulas = sizes.flatMap((size, i) => (size && r.room >= 8 ? [r.codes(`Formula ${n(i + 1)}`, `rgce${i + 1}`, 'What the cells are compared with, or what has to be true.')] : []));
        return `${TESTS[test as 0] ?? 'Unknown'}${formulas.length ? `: ${glimpse(formulas.join(', '))}` : ''}`;
    },
    471: (r) => {
        const kinds = { 1: 'A number', 2: 'The lowest', 3: 'The highest', 4: 'Percent', 5: 'Percentile', 7: 'A formula' };
        const kind = r.pick('Kind', 'iType', 4, kinds, 'How the point is found.');
        const value = r.f64('Number', 'numParam', { note: 'The number or the percentage; ignored for the lowest and the highest.' });
        r.yes('Next one counts', 'fSaveGTE', 4, 'Whether the next value says anything: only for icons.');
        r.yes('The value itself too', 'fGTE', 4, 'Whether an icon starts at the value, not just above it.');
        const size = r.u32('Formula’s size', 'cbFmla', { note: 'How many bytes its codes take; 0 when there’s none.' });
        const formula = size && r.room >= 8 ? r.codes('Formula', 'formula', 'What gives the value.') : '';
        return `${kinds[kind as 1] ?? 'Unknown'}${formula ? `: ${glimpse(formula)}` : [1, 4, 5].includes(kind) ? `: ${numberText(value)}` : ''}`;
    },
    476: (r) => {
        const all = (
            [
                ['Left', 'xnumLeft'],
                ['Right', 'xnumRight'],
                ['Top', 'xnumTop'],
                ['Bottom', 'xnumBottom'],
                ['Header', 'xnumHeader'],
                ['Footer', 'xnumFooter'],
            ] as const
        ).map(([name, term]) => r.f64(name, term, { note: 'In inches.', show: inches }));
        return `${inches(all[0])} left, ${inches(all[1])} right, ${inches(all[2])} top, ${inches(all[3])} bottom`;
    },
    477: (r) => {
        const parts = flags([
            [0, 'Centered across', 'fHCenter', 'In the middle of the page, left to right.'],
            [1, 'Centered down', 'fVCenter', 'In the middle of the page, top to bottom.'],
            [2, 'Row and column headings', 'fPrintHeaders', 'The numbers and letters at the edges are printed.'],
            [3, 'Gridlines', 'fPrintGrid', 'The lines between cells are printed.'],
        ]);
        return set(r.bits('Options', 'fHCenter to fPrintGrid', 2, parts, 'What’s printed, and where.'), parts).join(', ') || 'Only the cells';
    },
    478: (r) => {
        const paper = r.u32('Paper', 'iPaperSize', { note: 'Paper sizes are numbered as Windows numbers them.', show: (v) => PAPERS[v] ?? `Size ${n(v)}` });
        const scale = r.u32('Scale', 'iScale', { note: 'How much it’s scaled for printing, in percent.', show: (v) => `${n(v)}%` });
        r.u32('Resolution', 'iRes', { note: 'Dots per inch across the page.' });
        r.u32('Resolution down the page', 'iVRes', { note: 'Dots per inch down the page.' });
        r.u32('Copies', 'iCopies', { note: 'How many copies are printed.' });
        r.i32('First page number', 'iPageStart', { note: 'The number the first page gets.' });
        r.u32('Pages across', 'iFitWidth', { note: 'How many pages wide to make it, when it’s fitted to pages; 0 for as many as needed.' });
        r.u32('Pages down', 'iFitHeight', { note: 'How many pages high to make it, when it’s fitted to pages; 0 for as many as needed.' });
        const v = r.bits(
            'Options',
            'fLeftToRight to iErrors',
            2,
            [
                [0, 1, 'Across, then down', 'fLeftToRight', 'Which way the pages go.'],
                [1, 1, 'On its side', 'fLandscape', 'Landscape; otherwise, upright.'],
                [3, 1, 'Black and white', 'fNoColor', 'It’s printed in black and white.'],
                [4, 1, 'Draft', 'fDraft', 'It’s printed without its pictures.'],
                [5, 1, 'Comments printed', 'fNotes', 'Comments are printed.'],
                [6, 1, 'Direction not set', 'fNoOrient', 'The page’s direction isn’t set: the printer’s own is used.'],
                [7, 1, 'First page number set', 'fUsePage', 'The first page’s number is set, not counted from 1.'],
                [8, 1, 'Comments at the end', 'fEndNotes', 'Comments are printed at the end, not where they are.'],
                [9, 2, 'Errors are', 'iErrors', 'How cells with errors are printed.', { 0: 'As shown', 1: 'Blank', 2: 'Dashes', 3: '#N/A' }],
            ],
            'How the sheet is printed.'
        );
        r.link('Printer’s settings', 'szRelID', 'The part with the printer’s own settings.');
        return `${PAPERS[paper] ?? `Paper ${n(paper)}`}, ${v & 0x42 ? (v & 0x40 ? 'the printer’s direction' : 'on its side') : 'upright'}, ${n(scale)}%`;
    },
    479: (r) => {
        r.bits(
            'Options',
            'fHFDiffOddEven to fHFAlignMargins',
            2,
            flags([
                [0, 'Even pages differ', 'fHFDiffOddEven', 'Even pages have their own.'],
                [1, 'First page differs', 'fHFDiffFirst', 'The first page has its own.'],
                [2, 'Scaled with the sheet', 'fHFScaleWithDoc', 'They’re made bigger or smaller with the sheet.'],
                [3, 'Aligned with the margins', 'fHFAlignMargins', 'They start and end where the page’s margins do.'],
            ]),
            'Which pages they’re on, and how they’re placed.'
        );
        const all = (
            [
                ['Header', 'stHeader'],
                ['Footer', 'stFooter'],
                ['Even pages’ header', 'stHeaderEven'],
                ['Even pages’ footer', 'stFooterEven'],
                ['First page’s header', 'stHeaderFirst'],
                ['First page’s footer', 'stFooterFirst'],
            ] as const
        ).map(([name, term]) => r.words(name, term, HEADER_NOTE));
        return glimpse(all.filter(Boolean).join('; ')) || 'None';
    },
    485: (r) => {
        const width = r.u32('Columns’ width', 'dxGCol', { note: 'In 256ths of a character.', show: (v) => (v === 0xffffffff ? 'Not set' : characters(v)) });
        const count = r.u16('Columns’ width in characters', 'cchDefColWidth', { note: 'What counts when the width isn’t set.' });
        const height = r.u16('Rows’ height', 'miyDefRwHeight', { note: 'In twentieths of a point.', show: points });
        r.bits(
            'Options',
            'fUnsynced to fExDesc',
            2,
            flags([
                [0, 'Height was set', 'fUnsynced', 'Rows’ height isn’t the font’s usual one.'],
                [1, 'Rows hidden', 'fDyZero', 'Rows are hidden unless they say otherwise.'],
                [2, 'Room at the top', 'fExAsc', 'Rows are higher, for a thick line at the top.'],
                [3, 'Room at the bottom', 'fExDesc', 'Rows are higher, for a thick line at the bottom.'],
            ]),
            'How rows are shown.'
        );
        r.u8('Rows’ outline', 'iOutLevelRw', { note: 'How deep the rows’ outline goes; 0 for none.' });
        r.u8('Columns’ outline', 'iOutLevelCol', { note: 'How deep the columns’ outline goes; 0 for none.' });
        return `${width === 0xffffffff ? plural(count, 'character') : characters(width)} wide, ${points(height)} high`;
    },
    494: (r) => {
        const cells = r.area('Cells', 'rfx', 'The cells with the link.');
        const to = r.words('Where to', 'relId', 'The ID of the address, in the part’s list of connections, in _rels; empty for a place in the workbook.');
        const place = r.words('Place in it', 'location', 'Which cells or name to go to there.');
        r.words('Hint', 'tooltip', 'What shows when the pointer is over it.');
        r.words('Text', 'display', 'What the link says.');
        return `${cells}: ${[to ? (r.part.target(to) ?? to) : '', place].filter(Boolean).join('#') || 'nowhere'}`;
    },
    535: (r) => {
        const check = password(r, 'protpwd');
        return protection(r) ? `Protected${check ? ', with a password' : ', without a password'}` : 'Not protected';
    },
    678: (r) => {
        r.u32('Rounds', 'dwSpinCount', { note: SPINS });
        const on = protection(r);
        return `${on ? 'Protected' : 'Not protected'}, by ${hashed(r, 'Password', 'ipdPasswordData')}`;
    },
    669: (r) => {
        const check = password(r, 'protpwd');
        const on = r.yes('Protected', 'fLocked', 4, 'Whether the chart can’t be changed.');
        r.yes('Objects protected', 'fObjects', 4, 'Whether shapes on it can’t be changed.');
        return on ? `Protected${check ? ', with a password' : ', without a password'}` : 'Not protected';
    },
    537: (r) => {
        r.u16('Font', 'iFnt', { note: 'Which of the workbook’s fonts it’s written in.', show: (v) => fontText(r.part.look, v) });
        const kinds = { 0: 'Narrow katakana', 1: 'Wide katakana', 2: 'Hiragana', 3: 'As typed' };
        const kind = r.pick('Characters', 'phType', 4, kinds, 'Which Japanese syllables it’s written in.');
        r.pick('Placed', 'phAli', 4, { 0: 'From the left, together', 1: 'From the left', 2: 'Centered', 3: 'Spread out' }, 'How it’s placed over the text.');
        return kinds[kind as 0] ?? 'Unknown';
    },
    550: linked('stRelId', 'The part with the drawing.'),
    551: linked('stRelId', 'The part with the older drawing.'),
    552: linked('stRelId', 'The part with the older drawing.'),
    562: linked('stRelId', 'The part with the picture.'),
    573: (r) => {
        r.bits('Options', 'fWnClosed', 2, [[0, 1, 'Hints turned off', 'fWnClosed', 'No hints show on the sheet.']], 'How hints are shown.');
        r.u32('Hint’s left', 'xLeft', { note: 'Where the hint shows, in pixels.' });
        r.u32('Hint’s top', 'yTop', { note: 'Where the hint shows, in pixels.' });
        r.u32('Unused', 'unused3', { note: 'Ignored.' });
        return plural(r.count('How many', 'idvMac', 'How many rules follow.'), 'rule');
    },
    639: (r) => {
        r.pick('Shown', 'dwAspect', 4, { 1: 'What’s in it', 4: 'An icon' }, 'What stands for it on the sheet.');
        r.pick('Updated', 'dwOleUpdate', 4, { 0: 'Never: it isn’t a link', 1: 'By itself', 3: 'When asked' }, 'When a linked one is fetched again.');
        r.u32('Shape', 'shapeId', { note: 'The number of the shape that shows it, in the sheet’s older drawing.' });
        const v = r.bits(
            'Options',
            'fLinked, fAutoLoad',
            2,
            flags([
                [0, 'Linked', 'fLinked', 'It’s another file’s, not in this one.'],
                [1, 'Opened with the workbook', 'fAutoLoad', 'Its program is started when the workbook opens.'],
            ]),
            'How it’s kept.'
        );
        const program = r.words('Program', 'strProgID', 'The program it’s for.');
        const from = v & 1 ? glimpse(r.codes('Linked to', 'link', 'Where the object is.')) : r.link('Part', 'strRelID', 'The part with the object.');
        return `${program ?? 'Unknown'}: ${from}`;
    },
    644: (r) => {
        r.u32('Shape', 'shapeId', { note: 'The number of the shape that shows it, in the sheet’s older drawing.' });
        const part = r.link('Part', 'strRelID', 'The part with the control.');
        return `${said(r.words('Name', 'strName', 'What macros call it.'))}, in ${part}`;
    },
    649: (r) => {
        const parts = flags([
            [0, 'Errors', 'ffecCalcError', 'A formula gives an error.'],
            [1, 'Empty cells used', 'ffecEmptyCellRef', 'A formula uses cells with nothing in them.'],
            [2, 'Numbers kept as text', 'ffecNumStoredAsText', 'Text looks like a number.'],
            [3, 'Cells left out', 'ffecInconsistRange', 'A formula leaves out cells next to those it uses.'],
            [4, 'Unlike its neighbors', 'ffecInconsistFmla', 'A formula is unlike those around it.'],
            [5, 'Years in two digits', 'ffecTextDateInsuff', 'A date kept as text has a year of two digits.'],
            [6, 'Unprotected formulas', 'ffecUnprotFmla', 'A formula can be changed on a protected sheet.'],
            [7, 'Input not allowed', 'ffecDataValidation', 'What’s in a cell isn’t what its input rule allows.'],
            [8, 'Unlike its column', 'ffecCalcCol', 'A formula is unlike the others in its table’s column.'],
        ]);
        const off = set(r.bits('Ignored', 'ffecCalcError to ffecCalcCol', 4, parts, 'Which warnings are off.'), parts);
        return `${r.areas('Cells', 'sqrfxu', 'The cells they’re off for.')}: ${off.join(', ') || 'none'}`;
    },
    651: (r) => {
        r.bits('Options', 'fPublish', 2, flags([[0, 'Published', 'fPublish', 'It’s published to a server.']]), 'What the sheet is set to.');
        r.paint('Tab’s color', 'brtcolorTab', 'The color of the sheet’s tab.');
        return said(r.words('Name to macros', 'strName', 'What macros call the sheet, whatever its tab says.'));
    },
    652: (r) => {
        const paper = r.u32('Paper', 'iPaperSize', { note: 'Paper sizes are numbered as Windows numbers them.', show: (v) => PAPERS[v] ?? `Size ${n(v)}` });
        r.u32('Resolution', 'iRes', { note: 'Dots per inch across the page.' });
        r.u32('Resolution down the page', 'iVRes', { note: 'Dots per inch down the page.' });
        r.u32('Copies', 'iCopies', { note: 'How many copies are printed.' });
        r.i16('First page number', 'iPageStart', { note: 'The number the first page gets.' });
        const v = r.bits(
            'Options',
            'fLandscape to fDraft',
            2,
            flags([
                [0, 'On its side', 'fLandscape', 'Landscape; otherwise, upright.'],
                [2, 'Black and white', 'fNoColor', 'It’s printed in black and white.'],
                [3, 'Direction not set', 'fNoOrient', 'The page’s direction isn’t set: the printer’s own is used.'],
                [4, 'First page number set', 'fUsePage', 'The first page’s number is set, not counted from 1.'],
                [5, 'Draft', 'fDraft', 'It’s printed without its pictures.'],
            ]),
            'How the chart is printed.'
        );
        r.link('Printer’s settings', 'szRelID', 'The part with the printer’s own settings.');
        return `${PAPERS[paper] ?? `Paper ${n(paper)}`}, ${v & 8 ? 'the printer’s direction' : v & 1 ? 'on its side' : 'upright'}`;
    },
    661: linked('stRelID', 'The part with the table.'),
    663: (r) => {
        const v = r.bits(
            'Options',
            'fFullCalcOnLoad',
            1,
            flags([[0, 'Everything when opened', 'fFullCalcOnLoad', 'All its formulas are worked out when it’s opened.']]),
            'When its formulas are worked out.'
        );
        return v & 1 ? 'Everything when opened' : 'As usual';
    },
    1024: (r) => `${n(r.u16('Room below', 'dyDescent', { note: 'In pixels.' }))} pixels`,
    1045: (r) => `${n(r.u16('Room below', 'dyDescent', { note: 'In pixels.' }))} pixels`,
    42: (r) => {
        const first = r.u32('First row', 'rwMic', { note: 'Counting from 0.' });
        const last = r.u32('Row after the last', 'rwMac', { note: 'Counting from 0, so it’s the last row’s number as Excel shows it.' });
        r.rest('Unused', 'unused1 to unused3', 'Ignored.');
        return `Rows ${n(first + 1)} to ${n(last)}`;
    },
    40: (r) => {
        const mask = r.u32('Rows with cells', 'grbitRowMask', { note: 'A bit for each of the 32 rows, the first lowest.', hex: true });
        const place = r.u32At(r.at) + r.u32At(r.at + 4) * 2 ** 32;
        r.bytesAs('Where they start', 'ibBaseOffset', 8, n(place), 'Where the first of the rows is in the sheet’s part.', place);
        const rows = mask.toString(2).replace(/0/g, '').length;
        r.bytes('Columns with cells', 'arrayColbitMask', Math.min(r.room, rows * 2), 'For each row with cells, 16 bits that say which stretches of columns have some.');
        r.rest('Where each row starts', 'arraySubBaseOffset', 'For each row with cells, how far after the first it starts.');
        return `${plural(rows, 'row')}, from ${n(place)}`;
    },
};

function breaks(r: PartReader): string {
    const count = r.count('How many', 'ibrkMac', 'How many breaks follow.');
    r.count('Set by hand', 'ibrkManMac', 'How many of them someone put there.');
    return plural(count, 'break');
}

const TABLES: Record<number, ReadPart> = {
    343: (r) => {
        const cells = r.area('Cells', 'rfxList', 'Where on the sheet it is, with its header and totals.');
        r.pick('Filled', 'lt', 4, { 0: 'By hand', 2: 'From XML', 3: 'By a query' }, 'Where its values come from.');
        r.u32('Its own number', 'idList', { note: 'What formulas call it.' });
        r.yes('Header row', 'crwHeader', 4, 'Whether its first row is a header.');
        r.yes('Total row', 'crwTotals', 4, 'Whether its last row has totals.');
        r.bits(
            'Options',
            'fShownTotalRow to fPublished',
            4,
            flags([
                [0, 'Has shown totals', 'fShownTotalRow', 'Its total row has been shown at some time.'],
                [1, 'One cell', 'fSingleCell', 'It’s a single cell, from XML.'],
                [2, 'Row for adding shown', 'fForceInsertToBeVisible', 'The row for new entries is shown.'],
                [3, 'Moved cells for adding', 'fInsertRowInsCells', 'Cells were moved down for the row for new entries.'],
                [4, 'Published', 'fPublished', 'It’s published to a server.'],
            ]),
            'How it’s shown.'
        );
        for (const [name, term] of [
            ['Header’s format', 'nDxfHeader'],
            ['Cells’ format', 'nDxfData'],
            ['Totals’ format', 'nDxfAgg'],
            ['Borders', 'nDxfBorder'],
            ['Header’s borders', 'nDxfHeaderBorder'],
            ['Totals’ borders', 'nDxfAggBorder'],
        ])
            r.partial(name, term, 'How that part looks, over the table’s style.');
        r.u32('Connection', 'dwConnID', { note: 'Where XML comes from; 0 for none.' });
        const name = r.words('Name', 'stName', 'What macros call it.');
        const shown = r.words('Name in formulas', 'stDisplayName', 'What people and formulas call it.');
        r.words('Comment', 'stComment');
        r.words('Header’s style', 'stStyleHeader');
        r.words('Cells’ style', 'stStyleData');
        r.words('Totals’ style', 'stStyleAgg');
        return `${said(shown ?? name)}, ${cells}`;
    },
    347: (r) => {
        r.u32('Its own number', 'idField', { note: 'Stays with the column when others are moved.' });
        const total = r.pick('Total', 'ilta', 4, TOTALS, 'What its cell in the total row works out.');
        r.partial('Header’s format', 'nDxfHdr', 'How its header looks.');
        r.partial('Cells’ format', 'nDxfInsertRow', 'How its cells look.');
        r.partial('Total’s format', 'nDxfAgg', 'How its total looks.');
        r.u32('Query’s column', 'idqsif', { note: 'Which column of a query it’s filled from; 0 for none.' });
        const name = r.words('Name', 'stName', 'What it’s called.');
        const shown = r.words('Name shown', 'stCaption', 'What its header says.');
        r.words('Total’s label', 'stTotal', 'What its cell in the total row says, when that isn’t a number.');
        r.words('Header’s style', 'stStyleHeader');
        r.words('Cells’ style', 'stStyleInsertRow');
        r.words('Total’s style', 'stStyleAgg');
        return `${said(shown ?? name)}${total ? `, total: ${(TOTALS[total as 0] ?? 'unknown').toLowerCase()}` : ''}`;
    },
    351: (r) => columnFormula(r),
    352: (r) => columnFormula(r),
    513: (r) => {
        const parts = flags([
            [0, 'First column', 'fFirstColumn', 'The first column stands out.'],
            [1, 'Last column', 'fLastColumn', 'The last column stands out.'],
            [2, 'Row stripes', 'fRowStripes', 'Every other row is shaded.'],
            [3, 'Column stripes', 'fColumnStripes', 'Every other column is shaded.'],
            [4, 'Row headings', 'fRowHeaders', 'A pivot table’s row headings stand out.'],
            [5, 'Column headings', 'fColumnHeaders', 'A pivot table’s column headings stand out.'],
        ]);
        r.bits('Parts that show', 'fFirstColumn to fColumnHeaders', 2, parts, 'Which parts of the style the table shows.');
        return said(r.words('Style', 'stStyleName', 'What the style is called.'));
    },
};

function columnFormula(r: PartReader): string {
    r.bits('Options', 'fArray', 1, flags([[0, 'Fills cells by itself', 'fArray', 'It’s an array formula.']]), 'What kind of formula it is.');
    return glimpse(r.codes('Formula', 'formula', 'What it works out.'));
}

const PIVOT: Record<number, ReadPart> = {
    21: (r) => (whole(r), r.rest('Server’s format', 'sxvcellextra'), undefined),
    22: (r) => truth(r),
    23: (r) => error(r),
    24: (r) => text(r),
    26: (r) => `Value ${n(r.u32('Value', 'iitem', { note: 'Its place in the field’s list, counting from 0.' }))}`,
    31: (r) => {
        const value = text(r);
        r.rest('More about it', 'info', 'Whether it’s still in the data, whether it’s worked out, and its caption.');
        return value;
    },
    33: (r) => {
        r.rest('Values', 'rgb', 'For each field in turn: a value of its own, or a place in the field’s list of values. Which it is depends on the field, in the part with the data’s fields.');
    },
    179: (r) => {
        r.u8('Refreshed by', 'bVerCacheLastRefresh', LEVEL);
        r.u8('Refreshed by at least', 'bVerCacheRefreshableMin', LEVEL);
        r.u8('Made by', 'bVerCacheCreated', LEVEL);
        r.bits(
            'Options',
            'fSaveData to fUpgradeOnRefresh',
            1,
            flags([
                [0, 'Rows kept', 'fSaveData', 'The rows of the source are kept in the workbook.'],
                [1, 'Not valid', 'fInvalid', 'The rows kept aren’t to be used.'],
                [2, 'Fetch when opened', 'fRefreshOnLoad', 'The source is read again when the workbook is opened.'],
                [3, 'Saves memory', 'fOptimizeCache', 'It’s kept in a way that takes less memory.'],
                [4, 'May be refreshed', 'fEnableRefresh', 'People can have it read again.'],
                [5, 'In the background', 'fBackgroundQuery', 'It’s fetched while Excel goes on.'],
                [6, 'Brought up to date', 'fUpgradeOnRefresh', 'It’s made a newer Excel’s kind when it’s next refreshed.'],
            ]),
            'How the data is kept.'
        );
        r.i32('Old values kept', 'citmGhostMax', { note: 'How many values no longer in the source are kept in the lists; -1 for Excel’s usual number.' });
        r.f64('Refreshed', 'xnumRefreshedDate', {
            note: 'When it was last refreshed: days since the end of 1899.',
            show: (v) => (v > 0 && v < 2_958_466 ? new Date(Math.round((v - 25_569) * 86_400) * 1000).toISOString().replace('T', ' ').slice(0, 19) : numberText(v)),
        });
        const v = r.bits(
            'What it has',
            'fLoadRefreshedWho to fSupportAttribDrill',
            1,
            flags([
                [0, 'Who refreshed it', 'fLoadRefreshedWho', 'The name follows.'],
                [1, 'Rows', 'fLoadRelIDRecords', 'Which part has the rows follows.'],
                [2, 'Part of a cube', 'fSupportSubquery', 'The source can give a part of a cube.'],
                [3, 'Goes into detail', 'fSupportAttribDrill', 'The source can go into the detail of a property.'],
            ]),
            'What follows, and what the source can do.'
        );
        const rows = r.count('Rows', 'cRecords', 'How many rows are kept.');
        const who = v & 1 ? r.words('Refreshed by', 'stRefreshedWho', 'Who last refreshed it.') : undefined;
        if (v & 2) r.link('Rows', 'stRelIDRecords', 'The part with the rows.');
        r.rest('Unused', 'unused', 'Ignored.');
        return `${plural(rows, 'row')}${who ? `, refreshed by ${quoted(who)}` : ''}`;
    },
    183: (r) => {
        const v = r.bits(
            'Options',
            'fServerBased to fLoadPropName',
            2,
            flags([
                [0, 'Filtered by the server', 'fServerBased', 'The server picks its rows.'],
                [1, 'List not available', 'fCantGetUniqueItems', 'The source didn’t give the list of its values.'],
                [2, 'From the source', 'fSrcField', 'It’s a column of the source, not worked out here.'],
                [3, 'Has a caption', 'fCaption', 'A name to show follows.'],
                [4, 'Cube’s property', 'fOlapMemPropField', 'It’s a property of a cube’s members.'],
                [8, 'Has a formula', 'fLoadFmla', 'A formula that works it out follows.'],
                [9, 'Has a property’s name', 'fLoadPropName', 'The property’s name follows.'],
            ]),
            'What kind of field it is, and what follows.'
        );
        r.u32('Number format', 'ifmt', { note: 'How its numbers are shown.', show: (x) => formatName(r.part.look, x) });
        r.i16('Database’s type', 'wTypeSql', { note: 'What the database calls its kind of value.' });
        r.u32('Hierarchy', 'ihdb', { note: 'For a cube: which hierarchy it’s from.' });
        r.u32('Level', 'isxtl', { note: 'For a cube: which level of the hierarchy.' });
        const properties = r.count('Properties', 'cIsxtmps', 'For a cube: how many properties go with it.');
        const name = r.words('Name', 'stFldName', 'The column’s name.');
        const shown = v & 8 ? r.words('Name shown', 'stFldCaption', 'What to show instead.') : undefined;
        const formula = v & 0x100 && r.room >= 8 ? r.codes('Formula', 'fldFmla', 'What works it out from the other fields.') : '';
        if (properties && r.room >= 4) {
            const size = r.u32('Properties’ size', 'cbRgisxtmp', { show: bytesLabel });
            r.bytes('Properties’ fields', 'rgisxtmp', Math.min(size, r.room), 'Which fields the properties are.');
        }
        if (v & 0x200) r.words('Property’s name', 'stMemPropName');
        return `${said(shown ?? name)}${formula ? `: ${glimpse(formula)}` : ''}`;
    },
    185: (r) => {
        const kinds = { 0: 'Cells of a sheet', 1: 'From outside', 2: 'Several ranges of cells', 3: 'Scenarios' };
        const kind = r.pick('Kind', 'iSrcType', 4, kinds, 'Where the data came from.');
        r.u32('Connection', 'dwConnID', { note: 'Which connection, when it’s from outside.' });
        return kinds[kind as 0] ?? 'Unknown';
    },
    187: (r) => {
        const v = r.u8At(r.at);
        r.bits('Given by', 'fName', 1, flags([[0, 'Name', 'fName', 'By a name, not by a range of cells.']]), 'How the range is given.');
        r.bits('Name is', 'fBuiltIn', 1, flags([[0, 'Excel’s own', 'fBuiltIn', 'A name Excel gives a meaning.']]), 'What kind of name it is.');
        const has = r.bits(
            'What follows',
            'fLoadRelId, fLoadSheet',
            1,
            flags([
                [0, 'Another workbook', 'fLoadRelId', 'The range is in another workbook.'],
                [1, 'Sheet', 'fLoadSheet', 'The sheet’s name follows.'],
            ]),
            'What else is said of it.'
        );
        const sheet = has & 2 ? r.words('Sheet', 'sheetName') : undefined;
        const book = has & 1 ? r.link('Workbook', 'relId', 'Where the other workbook is.') : undefined;
        const range = v & 1 ? (r.words('Name', 'namedRange') ?? '') : r.area('Cells', 'range');
        return `${[book, sheet && quoted(sheet)].filter(Boolean).join(', ')}${sheet || book ? ', ' : ''}${range}`;
    },
    189: (r) => {
        const v = r.bits(
            'Kinds of value',
            'fTextEtcField to fHasLongTextItem',
            2,
            flags([
                [0, 'Something besides numbers', 'fTextEtcField', 'Text, nothing, TRUE or FALSE, or an error.'],
                [1, 'Something besides dates', 'fNonDates'],
                [2, 'Dates', 'fDateInField'],
                [3, 'Text', 'fHasTextItem', 'Text, TRUE or FALSE, or an error.'],
                [4, 'Nothing', 'fHasBlankItem', 'Some rows have nothing in the column.'],
                [5, 'Several kinds', 'fMixedTypesIgnoringBlanks', 'More than one kind of value.'],
                [6, 'Numbers', 'fNumField'],
                [7, 'Only whole numbers', 'fIntField'],
                [8, 'Lowest and highest', 'fNumMinMaxValid', 'They follow.'],
                [9, 'Long text', 'fHasLongTextItem', 'Text of more than 255 characters.'],
            ]),
            'What the column has in it.'
        );
        const count = r.count('How many', 'citems', 'How many values are listed: none when the rows have the values themselves.');
        if (!(v & 0x100)) return count ? plural(count, 'value') : 'Not listed';
        const [low, high] = [r.f64('Lowest', 'xnumMin'), r.f64('Highest', 'xnumMax')];
        return `${count ? plural(count, 'value') : 'Not listed'}, from ${numberText(low)} to ${numberText(high)}`;
    },
    191: (r) => {
        const kinds = { 1: 'Numbers', 2: 'Texts', 16: 'Errors', 32: 'Dates' };
        const kind = r.pick('Kind', 'mdSxoper', 2, kinds, 'What kind of value they are.');
        const count = r.count('How many', 'cItems', 'How many follow.');
        for (let i = 0; i < Math.min(count, 1_000) && r.room; i++) {
            if (kind === 1) r.f64(`Value ${n(i)}`, 'rgPCDINumber');
            else if (kind === 2) r.words(`Value ${n(i)}`, 'rgPCDIString');
            else if (kind === 16) error(r);
            else break;
        }
        r.rest('More of them', undefined, 'The rest of the values.');
        return `${n(count)} ${(kinds[kind as 1] ?? 'values').toLowerCase()}`;
    },
    255: (r) => {
        r.u32('Field', 'ifdb', { note: 'Which of the data’s fields, counting from 0.', show: (v) => (v === 0xffffffff ? 'None' : n(v)) });
        r.rest('How it’s used', undefined, 'Which total of the field the formula takes.');
    },
    280: (r) => {
        r.u8('Made by', 'bVerSxMacro', LEVEL);
        r.bytes('Layout and options', 'fDisplayImmediateItems to fNonDefaultSortOrder', Math.min(11, r.room), LAYOUT);
        r.bits('Values are', 'sxaxis4Data', 1, SIDES, 'Where the values’ names go, when there are several.');
        r.u8('Page fields in a column', 'cWrapPage', { note: 'How many page fields go under each other before the next column; 0 for all.' });
        r.u8('Last changed by', 'bVerSxLastUpdated', LEVEL);
        r.u8('Changed by at least', 'bVerSxUpdateableMin', LEVEL);
        r.i32('Values’ place', 'ipos4Data', { note: 'Where the values’ names go among the other fields; -1 for last.' });
        r.u16('Automatic format', 'itblAutoFmt', { note: 'Which of Excel’s older formats it has.' });
        r.u16('Reserved', 'reserved6', { note: 'Always 0.' });
        r.u32('Next chart’s number', 'dwCrtFmtId', { note: 'For the next chart made from it.' });
        const data = r.u32('Data', 'idCache', { note: 'Which data it’s made from, by the number the workbook gives it.' });
        const name = r.words('Name', 'irstName', 'What it’s called.');
        if (r.room >= 4) r.words('Values’ name', 'irstData', 'What the values’ own field is called.');
        restOf(r, 'What else it says: what to show for errors and empty cells, and its styles.');
        return `${said(name)}, from data ${n(data)}`;
    },
    282: (r) => {
        const kind = r.pick('Kind', 'itmtype', 1, ITEMS, 'What it is in the table.');
        const v = r.bits(
            'Options',
            'fHidden to fOlapFilterSelected',
            2,
            flags([
                [0, 'Hidden', 'fHidden', 'A filter leaves it out.'],
                [1, 'Folded', 'fHideDetail', 'What’s under it isn’t shown.'],
                [2, 'Worked out', 'fFormula', 'It’s a calculated item.'],
                [3, 'No longer in the data', 'fMissing', 'The source doesn’t have it anymore.'],
                [4, 'Has a caption', 'fDisplayName', 'A name to show follows.'],
                [5, 'Opened', 'fDrilledMember', 'For a cube: what’s under it is shown.'],
                [6, 'May have more under it', 'fHasChildrenEst', 'For a cube.'],
                [7, 'Closed', 'fCollapsedMember', 'For a cube.'],
                [8, 'Chosen', 'fOlapFilterSelected', 'For a cube: the filter lets it through.'],
            ]),
            'How it’s shown.'
        );
        const value = r.i32('Value', 'iCache', { note: 'Its place in the field’s list of values, counting from 0; -1 when it isn’t one.' });
        const name = v & 16 ? r.words('Name shown', 'displayName') : undefined;
        return `${kind ? (ITEMS[kind as 0] ?? 'Unknown') : `Value ${n(value)}`}${name ? `, shown as ${quoted(name)}` : ''}${v & 1 ? ', hidden' : ''}`;
    },
    285: (r) => {
        const v = r.bits('Used for', 'sxaxis', 1, SIDES, 'Where in the table it is.');
        restOf(r, 'Which subtotals it has, how it’s laid out, and what can be done with it.');
        return set(v, SIDES).join(', ') || 'Not in the table';
    },
    293: (r) => {
        const field = r.u32('Field', 'isxvdData', { note: 'Which of the data’s fields, counting from 0.' });
        const how = r.pick('Worked out as', 'iiftab', 4, SUMMED, 'What’s done with its values.');
        r.pick(
            'Shown as',
            'df',
            4,
            {
                0: 'It is',
                1: 'Difference from',
                2: 'Percent of',
                3: 'Percent difference from',
                4: 'Running total',
                5: 'Percent of the row',
                6: 'Percent of the column',
                7: 'Percent of the total',
                8: 'Index',
            },
            'What the result is compared with.'
        );
        r.u32('Compared by', 'isxvd', { note: 'The field of what it’s compared with.', show: fieldNumber });
        r.u32('Compared with', 'isxvi', { note: 'The item it’s compared with.' });
        r.u32('Number format', 'ifmt', { note: 'How it’s shown.', show: (x) => formatName(r.part.look, x) });
        const named = r.yes('Has a name', 'fLoadDisplayName', 1, 'Whether its name follows.');
        const name = named ? r.words('Name', 'stDisplayName', 'What its heading says.') : undefined;
        return `${name ? `${quoted(name)}: ` : ''}${(SUMMED[how as 0] ?? 'Unknown').toLowerCase()} of field ${n(field)}`;
    },
    297: (r) => {
        const same = r.u16('Same as before', 'cSic', { note: 'How many of its items are the same as in the line before, and left out here.' });
        const kind = r.pick('Kind', 'itmtype', 1, ITEMS, 'What the line shows.');
        r.u8('Reserved', 'reserved', { note: 'Always 0.' });
        r.u32('Items', 'cisxvis', { note: 'How many items follow.' });
        r.u32('Value', 'iData', { note: 'Which of the table’s values it shows, counting from 0.' });
        return `${ITEMS[kind as 0] ?? 'Unknown'}${same ? `, ${plural(same, 'item')} as before` : ''}`;
    },
    309: (r) => fieldList(r, 'rgisxvdrws'),
    311: (r) => fieldList(r, 'rgisxvdcols'),
    314: (r) => {
        const cells = r.area('Cells', 'rfxGeom', 'Where it is, without its page fields.');
        r.row('First row of headings', 'rwFirstHead');
        r.row('First row of values', 'rwFirstData');
        r.column('First column of values', 'colFirstData');
        r.u32('Page fields’ rows', 'crwPage', { note: 'How many rows its page fields take, above it.' });
        r.u32('Page fields’ columns', 'ccolPage', { note: 'How many columns its page fields take, above it.' });
        return cells;
    },
    1062: (r) => {
        r.blank();
        restOf(r);
    },
    1066: (r) => {
        r.blank();
        r.bits(
            'Options',
            'fSlicerData to fSrvSupportAddCalcMems',
            1,
            flags([
                [0, 'Slicer uses it', 'fSlicerData', 'A slicer filters it.'],
                [1, 'Calculated members in parts', 'fSrvSupportSubQueryCalcMem', 'For a cube: what its server can do.'],
                [2, 'Totals of all', 'fSrvSupportSubQueryNonVisual', 'For a cube: totals can include what’s hidden.'],
                [3, 'More calculated members', 'fSrvSupportAddCalcMems', 'For a cube: what its server can do.'],
            ]),
            'What it’s used for, and what a server can do.'
        );
        return `Number ${n(r.i32('Number', 'icacheId', { note: 'What slicers call it.' }))}`;
    },
};

function fieldList(r: PartReader, term: string, count = r.count('How many', 'cisxvd', 'How many follow.')): string {
    const all: string[] = [];
    for (let i = 0; i < count && r.room >= 4 && i < 1_000; i++)
        all.push(fieldNumber(r.u32(`Field ${n(i + 1)}`, term, { note: 'Which of the fields, counting from 0; -2 is for the values’ names.', show: fieldNumber })));
    r.rest('More of them', term);
    return glimpse(all.join(', ')) || 'None';
}

const META: Record<number, ReadPart> = {
    335: (r) => {
        r.bits(
            'What happens to it',
            'grbit',
            4,
            flags([
                [0, 'New rows get it', 'fGhostRw'],
                [1, 'New columns get it', 'fGhostCol'],
                [2, 'Kept when the cell is changed', 'fEdit'],
                [3, 'Kept when what’s in it is deleted', 'fDelete'],
                [4, 'Copied', 'fCopy'],
                [5, 'Pasted with everything', 'fPasteAll'],
                [6, 'Pasted with formulas', 'fPasteFmlas'],
                [7, 'Pasted with values', 'fPasteValues'],
                [8, 'Pasted with formats', 'fPasteFmts'],
                [9, 'Pasted with comments', 'fPasteComments'],
                [10, 'Pasted with input rules', 'fPasteDv'],
                [11, 'Pasted with borders', 'fPasteBorders'],
                [12, 'Pasted with widths', 'fPasteColWidths'],
                [13, 'Pasted with number formats', 'fPasteNumFmts'],
                [14, 'Kept when cells are merged', 'fMerge'],
                [15, 'First cell keeps it when split', 'fSplitFirst'],
                [16, 'All cells keep it when split', 'fSplitAll'],
                [17, 'Kept when cells move', 'fRwColShift'],
                [18, 'Kept when all is cleared', 'fClearAll'],
                [19, 'Kept when formats are cleared', 'fClearFmts'],
                [20, 'Kept when what’s in it is cleared', 'fClearContents'],
                [21, 'Kept when comments are cleared', 'fClearComments'],
                [22, 'Goes with the value', 'fAssign', 'A formula that uses the value gets it too.'],
                [28, 'Kept when the value changes kind', 'fCanCoerce'],
                [29, 'Follows its cell', 'fAdjust', 'It’s changed when the cell moves.'],
                [30, 'For cells', 'fCellMeta', 'It’s about cells, not about values.'],
                [31, 'Reserved', 'reserved3', 'Always set.'],
            ]),
            'What happens to it when its cell is copied, moved or cleared.'
        );
        r.u32('Version', 'metadataID', { note: 'Which version of Excel brought it in.' });
        return said(r.words('Name', 'stName', 'Which kind it is: XLDAPR is for formulas that spill.'));
    },
    337: (r) => {
        const count = r.count('How many', 'cMdb', 'How many follow.');
        const cells = r.yes('For cells', 'fCellMeta', 4, 'Whether they’re about cells; otherwise, about values.');
        return `${plural(count, 'block')}, for ${cells ? 'cells' : 'values'}`;
    },
    339: (r) => {
        r.count('How many', 'cFmd', 'How many follow.');
        return said(r.words('Kind', 'stName', 'Which kind they’re of.'));
    },
    51: (r) => {
        const count = r.count('How many', 'cMdir', 'How many follow.');
        for (let i = 0; i < count && r.room >= 8 && i < 200; i++)
            r.group(`Part ${n(i + 1)}`, 'rgMdir', () => {
                const kind = r.u32('Kind', 'iMdt', { note: 'Which of the kinds of metadata, counting from 1.' });
                return `Kind ${n(kind)}, record ${n(r.u32('Record', 'mdd', { note: 'Which of that kind’s records, counting from 0.' }))}`;
            });
        return plural(count, 'part');
    },
};

const CREDENTIALS = { 0: 'The person’s Windows sign-in', 1: 'None', 2: 'Kept by a sign-in service' };
const PLACES = {
    1: 'A database (ODBC)',
    2: 'A database (DAO)',
    3: 'An older file',
    4: 'A web page',
    5: 'A database (OLE DB)',
    6: 'A text file',
    7: 'A database (ADO)',
    8: 'A database (OLE DB), given by a macro',
};
const CONNECTIONS: Record<number, ReadPart> = {
    201: (r) => {
        r.u8('Refreshed by', 'bVerRefreshed', LEVEL);
        r.u8('Refreshed by at least', 'bVerRefreshableMin', LEVEL);
        r.pick('Password kept', 'pc', 1, { 1: 'Yes, in the file', 2: 'No' }, 'Whether the password is in the text below.');
        r.u8('Reserved', 'reserved1', { note: 'Always 0.' });
        r.u16('Refreshed every', 'wInterval', { note: 'How often it’s fetched again by itself, in minutes.', show: (v) => (v ? plural(v, 'minute') : 'Never') });
        const v = r.bits(
            'Options',
            'fMaintain to fSaveData',
            2,
            flags([
                [0, 'Stays connected', 'fMaintain', 'The connection stays open.'],
                [1, 'Not fetched yet', 'fNewQuery', 'It hasn’t been refreshed yet.'],
                [2, 'Deleted', 'fDeleted', 'It was deleted, but something still uses it.'],
                [3, 'Always by its file', 'fAlwaysUseConnectionFile', 'It’s read from its own file each time.'],
                [4, 'In the background', 'fBackgroundQuery', 'It’s fetched while Excel goes on.'],
                [5, 'Fetch when opened', 'fRefreshOnLoad', 'It’s fetched again when the workbook is opened.'],
                [6, 'Data kept', 'fSaveData', 'What it gave is kept in the workbook.'],
            ]),
            'When it’s fetched, and what’s kept.'
        );
        const has = r.bits(
            'What follows',
            'fLoadSourceDataFile to fLoadSSOApplicationID',
            2,
            flags([
                [0, 'Data’s file', 'fLoadSourceDataFile'],
                [1, 'Connection’s file', 'fLoadSourceConnectionFile'],
                [2, 'Description', 'fLoadConnectionDesc'],
                [4, 'Sign-in service', 'fLoadSSOApplicationID'],
            ]),
            'Which of the texts below there are.'
        );
        const kind = r.pick('Kind', 'idbtype', 4, PLACES, 'What kind of place the data comes from.');
        r.u32('Asks again', 'irecontype', { note: 'When its own file is read again: 1 as needed, 2 always, 3 never.' });
        r.u32('Its own number', 'dwConnID', { note: 'What tables and pivot tables call it.' });
        r.pick('Signs in with', 'iCredMethod', 1, CREDENTIALS, 'Whose name and password it uses.');
        if (has & 1) r.words('Data’s file', 'stDataFile', 'The file the data is in.');
        if (has & 2) r.words('Connection’s file', 'stConnectionFile', 'A file that says how to connect.');
        if (has & 4) r.words('Description', 'stConnDesc');
        const name = r.words('Name', 'stConnName', 'What it’s called.');
        if (has & 16) r.words('Sign-in service', 'stSso', 'What the service calls it.');
        return `${said(name)}, ${(PLACES[kind as 1] ?? 'unknown').replace(/^A/, 'a')}${v & 32 ? ', fetched when opened' : ''}`;
    },
    203: (r) => {
        r.pick('Kind of command', 'icmdtype', 4, { 1: 'A cube’s name', 2: 'SQL', 3: 'A table’s name', 4: 'Whatever it is', 5: 'A list’s name' }, 'What the command is.');
        const has = r.bits(
            'What follows',
            'fLoadCmdSvr, fLoadCmd',
            1,
            flags([
                [0, 'Command for the server', 'fLoadCmdSvr'],
                [1, 'Command', 'fLoadCmd'],
            ]),
            'Which of the texts below there are.'
        );
        const to = r.words('How to connect', 'stConn', 'What the database’s driver is told: the server, the database, and sometimes a name and password.');
        if (has & 2) r.words('Command', 'stCmd', 'What the database is asked.');
        if (has & 1) r.words('Command for the server', 'stCmdSvr', 'What it’s asked when the server picks the rows.');
        return said(to);
    },
};

/** How each list's first record says how many follow. */
const COUNTS: Record<number, ReadPart> = {
    177: listed('range', 'cmcs'),
    181: listed('field', 'cFields'),
    193: listed('row', 'crecords'),
    253: listed('name', 'cnames'),
    283: listed('item', 'csxvis'),
    287: listed('field', 'csxvds'),
    295: listed('value', 'csxdis'),
    299: listed('line', 'csxlis'),
    301: listed('line', 'csxlis'),
    334: listed('kind', 'cMdtinfo'),
    345: listed('column', 'nCols'),
    388: (r) => fieldList(r, 'rgisxvis', Math.floor(r.room / 4)),
    505: listed('format', 'cdxfs'),
    603: listed('fill', 'cfills'),
    611: listed('font', 'cfonts'),
    613: listed('kind of borders', 'cborders', 'kinds of borders'),
    615: listed('format', 'cfmts'),
    617: listed('format', 'cxfs'),
    619: listed('style', 'cstyles'),
    626: listed('format', 'cxfs'),
    660: listed('table', 'cParts'),
};

/** A version: the main one in the high byte, and which of its updates in the low one. */
const OFFICE: Record<number, string> = { 12: '2007', 14: '2010', 15: '2013', 16: '2016' };
const release = (v: number) => `Office ${OFFICE[v >> 8] ?? n(v >> 8)}${v & 255 ? `, update ${n(v & 255)}` : ''}`;
const RELEASE = 'The main version, and which of its updates: 14 is Office 2010, 15 is 2013, 16 is 2016 and all those since.';
const NEWER: Record<number, ReadPart> = {
    35: (r) => {
        const version = r.u16('Version', 'version', { note: `Which version brought in what’s inside. ${RELEASE}`, show: release });
        r.u16('Program', 'product', { note: 'Which program: 0 is Excel.' });
        return `From ${release(version)}`;
    },
    37: (r) => {
        const count = r.u16('How many', 'cver', { note: 'How many programs follow.' });
        const all: string[] = [];
        for (let i = 0; i < count && r.room >= 4 && i < 200; i++)
            r.group(`Program ${n(i + 1)}`, 'RgACVer', () => {
                const version = r.u16('Version', 'fileVersion', { note: RELEASE, show: release });
                const v = r.bits(
                    'Program',
                    'fileProduct, fileExtension',
                    2,
                    [
                        [0, 15, 'Program', 'fileProduct', '0 is Excel.'],
                        [15, 1, 'Later ones too', 'fileExtension', 'Versions after that one read it too.'],
                    ],
                    'Which program, and whether later versions count.',
                    (x) => (x & 0x7fff ? `Program ${n(x & 0x7fff)}` : 'Excel')
                );
                all.push(`${release(version)}${v & 0x8000 ? ' or later' : ''}`);
                return all.at(-1);
            });
        return `For ${all.join('; ')}`;
    },
    4097: (r) => {
        const v = r.bits('Options', 'fDynamic', r.room > 1 ? 2 : 1, flags([[0, 'Spills', 'fDynamic', 'The formula fills as many cells as it needs.']]), 'What’s said of the formula.');
        return v & 1 ? 'It spills' : undefined;
    },
    4096: (r) => {
        if (r.room >= 4) r.blank();
        restOf(r, 'What’s said of the formula.');
    },
};

export const READERS: Partial<Record<number, ReadPart>> = { ...COUNTS, ...CELLS, ...TEXT, ...LOOKS, ...BOOK, ...SUPPORT, ...SHEETS, ...TABLES, ...PIVOT, ...META, ...CONNECTIONS, ...NEWER };
