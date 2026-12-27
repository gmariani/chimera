import type { BitPart, FieldReader } from './field-reader';

/** A file's date, time and attributes as MS-DOS keeps them, which ZIP, cabinets and other archives took over: as fields. */

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const pad = (v: number) => String(v).padStart(2, '0');

export function dosTime(r: FieldReader, term: string | undefined): void {
    r.bits(
        'Time',
        term,
        2,
        [
            [11, 5, 'Hour', 'bits 11 to 15', 'From 0 to 23.'],
            [5, 6, 'Minute', 'bits 5 to 10', 'From 0 to 59.'],
            [0, 5, 'Second', 'bits 0 to 4', 'Kept in steps of 2 seconds.', (v) => String(v * 2)],
        ],
        'When the file was last changed, as MS-DOS keeps it: local time, wherever that was, in steps of 2 seconds.',
        (v) => `${pad(v >>> 11)}:${pad((v >>> 5) & 63)}:${pad((v & 31) * 2)}`
    );
}

export function dosDate(r: FieldReader, term: string | undefined): void {
    r.bits(
        'Date',
        term,
        2,
        [
            [9, 7, 'Year', 'bits 9 to 15', 'Counted from 1980.', (v) => String(1980 + v)],
            [5, 4, 'Month', 'bits 5 to 8', 'From 1 to 12.'],
            [0, 5, 'Day', 'bits 0 to 4', 'From 1 to 31.'],
        ],
        'The day it was last changed, as MS-DOS keeps it: from 1980 to 2107.',
        (v) => {
            const [year, month, day] = [1980 + (v >>> 9), (v >>> 5) & 15, v & 31];
            const real = month >= 1 && month <= 12 && day >= 1;
            return `${year}-${pad(month)}-${pad(day)}${real ? ` (${WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()]})` : ''}`;
        }
    );
}

/** The bits of a file's attributes, under the names `terms` gives them (in order: read-only, hidden, system, label, folder, archive; null leaves one out). */
export const dosAttributes = (terms: readonly (string | null)[]): BitPart[] =>
    (
        [
            ['Read-only', 'Not to be changed.'],
            ['Hidden', 'Left out when files are listed.'],
            ['System', 'Part of the system itself.'],
            ['Volume label', 'Not a file, but a disk’s name.'],
            ['Folder', 'A folder, not a file.'],
            ['To be backed up', 'Changed since the last backup.'],
        ] as const
    ).flatMap(([name, note], i): BitPart[] => (terms[i] === null ? [] : [[i, 1, name, terms[i], note]]));
export const WINDOWS_ATTRIBUTES = ['FILE_ATTRIBUTE_READONLY', 'FILE_ATTRIBUTE_HIDDEN', 'FILE_ATTRIBUTE_SYSTEM', 'bit 3', 'FILE_ATTRIBUTE_DIRECTORY', 'FILE_ATTRIBUTE_ARCHIVE'];
