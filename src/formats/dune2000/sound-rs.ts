import { bytesLabel, field } from '../../core/bytes';
import { FieldReader, plural } from '../../core/field-reader';
import { maxOf } from '../../core/math';
import type { Entry, FormatParser } from '../../core/types';
import { soundRsEntries } from './sound-rs-sniff';

/**
 * Dune 2000's sound effects (SOUND.RS, in its DATA\GAMESFX, made by Intelligent Games): an archive of WAV files. A
 * 32-bit size of the list that follows, then for each file its name, ending in a NUL, and a 32-bit offset and size.
 * SAMPLES.UIB names which effect each file is for.
 *
 * As OpenD2K reads it (src/formats/soundrs.cpp, GPL 3; facts only), whose header size, as the game's file has it,
 * counts the bytes after its own 4. Checked against the game's: 57 files, back to back from the end of the list to the
 * end of the archive.
 */

const parser: FormatParser = {
    parse(data) {
        const read = soundRsEntries(data);
        if (!read) throw new Error('This isn’t Dune 2000’s SOUND.RS: its list of names, offsets and sizes doesn’t fill the size it starts with, or points outside the archive.');
        const { listEnd, entries: listed } = read;
        const warnings: string[] = [];
        const entries: Entry[] = listed.map((e) => ({ name: e.name, label: e.name, offset: e.offset, size: e.size, data: data.subarray(e.offset, e.offset + e.size) }));

        // Files that overlap, or a name listed twice: the archive's own aren't.
        const sorted = listed.toSorted((a, b) => a.offset - b.offset);
        const overlaps = sorted.filter((e, i) => i && e.offset < sorted[i - 1].offset + sorted[i - 1].size).length;
        if (overlaps) warnings.push(`${overlaps} ${overlaps === 1 ? 'file starts' : 'files start'} inside another.`);
        const names = new Map<string, number>();
        for (const e of listed) names.set(e.name.toLowerCase(), (names.get(e.name.toLowerCase()) ?? 0) + 1);
        const twice = [...names].filter(([, n]) => n > 1).map(([n]) => n);
        if (twice.length)
            warnings.push(`${twice.length === 1 ? 'A name is' : `${twice.length} names are`} listed more than once (${twice.slice(0, 4).join(', ')}): the game finds only one file by each.`);
        const end = Math.max(listEnd, maxOf(sorted.map((e) => e.offset + e.size)));

        const r = new FieldReader(data, 0);
        r.u32('List size', undefined, { show: bytesLabel, note: 'How many bytes the list after it takes.' });
        r.group(
            'List',
            undefined,
            () => {
                for (const e of listed)
                    r.group(
                        e.name,
                        undefined,
                        () => {
                            r.string('Name', undefined, e.at + e.length - 8, 'The file’s name, ending in a 0. The game asks for a sound by it.');
                            r.u32('Offset', undefined, { note: 'Where the file starts, in bytes from the start of the archive.' });
                            r.u32('Size', undefined, { show: bytesLabel, note: 'How many bytes the file takes.' });
                            return bytesLabel(e.size);
                        },
                        'One of the archive’s files, and where to find it.'
                    );
                return plural(listed.length, 'file');
            },
            'The archive’s files, one after another. There’s no count: the list ends when its size is used up.'
        );
        // The files in their places, as far as they're one after another; those inside another are only in the list.
        r.group(
            'Files',
            undefined,
            () => {
                for (const e of sorted) {
                    if (e.offset < r.at) continue;
                    r.bytes('Unused', undefined, e.offset - r.at, 'Room between two files, which the list doesn’t mention.');
                    r.push(field(e.name, e.offset, e.size, bytesLabel(e.size), 'A sound, as a WAV file of its own. Open it from Contents.'));
                    r.at = e.offset + e.size;
                }
                r.at = Math.max(r.at, end);
                return bytesLabel(end - listEnd);
            },
            'The sounds themselves.'
        );
        return {
            title: 'Sound effects (Dune 2000 SOUND.RS)',
            summary: [
                ['Files', listed.length.toLocaleString('en-US')],
                ['Sound', bytesLabel(end - listEnd)],
            ],
            fields: r.fields,
            entries,
            end,
            warnings,
        };
    },
};

export default parser;
