import { bytesLabel, field } from '../../core/bytes';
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
        const sorted = [...listed].sort((a, b) => a.offset - b.offset);
        const overlaps = sorted.filter((e, i) => i && e.offset < sorted[i - 1].offset + sorted[i - 1].size).length;
        if (overlaps) warnings.push(`${overlaps} ${overlaps === 1 ? 'file starts' : 'files start'} inside another.`);
        const names = new Map<string, number>();
        for (const e of listed) names.set(e.name.toLowerCase(), (names.get(e.name.toLowerCase()) ?? 0) + 1);
        const twice = [...names].filter(([, n]) => n > 1).map(([n]) => n);
        if (twice.length)
            warnings.push(`${twice.length === 1 ? 'A name is' : `${twice.length} names are`} listed more than once (${twice.slice(0, 4).join(', ')}): the game finds only one file by each.`);
        const end = Math.max(listEnd, maxOf(sorted.map((e) => e.offset + e.size)));

        return {
            title: 'Sound effects (Dune 2000 SOUND.RS)',
            summary: [
                ['Files', listed.length.toLocaleString('en-US')],
                ['Sound', bytesLabel(end - listEnd)],
            ],
            fields: [
                field('List size', 0, 4, `${(listEnd - 4).toLocaleString('en-US')} bytes`, 'How many bytes the list after it takes.'),
                {
                    name: 'List',
                    offset: 4,
                    length: listEnd - 4,
                    value: `${listed.length} files`,
                    children: listed.map((e) => ({
                        name: e.name,
                        offset: e.at,
                        length: e.length,
                        children: [
                            field('Name', e.at, e.length - 8, e.name, 'Ending in a NUL.'),
                            field('Offset', e.at + e.length - 8, 4, e.offset),
                            field('Size', e.at + e.length - 4, 4, bytesLabel(e.size)),
                        ],
                    })),
                },
                { name: 'Files', offset: listEnd, length: end - listEnd, value: bytesLabel(end - listEnd), children: sorted.map((e) => field(e.name, e.offset, e.size, bytesLabel(e.size))) },
            ],
            entries,
            end,
            warnings,
        };
    },
};

export default parser;
