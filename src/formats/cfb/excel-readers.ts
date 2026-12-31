import { h, n, numberText } from '../../core/field-reader';
import { type Book, fontName, type RecordReader } from './excel-book';

/** What the readers of Excel's records share: the simplest kinds of record, and values several kinds of record have. */

/** Makes a record's fields, and gives what it says in a few words. */
export type RecordFields = (r: RecordReader, book: Book) => string | void;

/** A record that's one yes or no. */
export const yes =
    (name: string, term: string, on = 'Yes', off = 'No', note?: string): RecordFields =>
    (r) =>
        r.u16(name, term, { note, show: (x) => (x ? on : off) }) ? on : off;

/** A record that's one number of 2 bytes. */
export const number =
    (name: string, term: string, show: (v: number) => string = n, note?: string): RecordFields =>
    (r) =>
        show(r.u16(name, term, { note, show }));

/** A record that's one of a few things, in 2 bytes. */
export const choice =
    (name: string, term: string, words: Record<number, string>, note?: string): RecordFields =>
    (r) =>
        words[r.pick(name, term, 2, words, note)];

export const nothing: RecordFields = () => undefined;

/** A 16-bit check of a password. */
export const passwordCheck =
    (term: string): RecordFields =>
    (r) => {
        const v = r.u16('Password check', term, { note: 'A 16-bit check of the password, not the password; 0 when there’s none.', hex: true });
        return v ? h(v, 4) : 'None';
    };

export const inches = (v: number) => (Number.isFinite(v) ? `${v.toLocaleString('en-US', { maximumFractionDigits: 3 })} in` : 'Not a number');
/** A number with at most `places` decimals. */
export const rounded = (v: number, places: number) => numberText(Number(v.toFixed(places)));
export const points = (twips: number) => `${numberText(twips / 20)} points`;
export const characters = (v: number) => `${rounded(v / 256, 2)} characters`;
export const rotation = (v: number) => (v === 255 ? 'Letters stacked' : v > 90 ? `${v - 90}° clockwise` : v ? `${v}° counterclockwise` : 'No');

export const READING: Record<number, string> = { 0: 'By the text', 1: 'Left to right', 2: 'Right to left' };
export const TURNED: Record<number, string> = { 0: 'No', 1: 'Letters stacked', 2: '90° counterclockwise', 3: '90° clockwise' };
// prettier-ignore
export const PATTERNS: Record<number, string> = {
    0: 'None', 1: 'Solid', 2: '50% gray', 3: '75% gray', 4: '25% gray', 5: 'Horizontal stripes', 6: 'Vertical stripes', 7: 'Reverse diagonal stripes', 8: 'Diagonal stripes', 9: 'Diagonal crosshatch',
    10: 'Thick diagonal crosshatch', 11: 'Thin horizontal stripes', 12: 'Thin vertical stripes', 13: 'Thin reverse diagonal stripes', 14: 'Thin diagonal stripes', 15: 'Thin horizontal crosshatch',
    16: 'Thin diagonal crosshatch', 17: '12.5% gray', 18: '6.25% gray',
};

/** Where a font starts in some text. */
export function textRun(r: RecordReader, term: string, i: number): void {
    r.group(
        `Run ${n(i + 1)}`,
        term,
        () => {
            const at = r.u16('From character', 'ich', { note: 'Counting from 0.' });
            return `From ${n(at)}: ${fontName(r.book, r.fontIndex('Font', 'ifnt', 'Which of the workbook’s fonts. Number 4 is skipped.'))}`;
        },
        'Where the font changes in the text, and to which.'
    );
}
