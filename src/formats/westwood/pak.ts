import { bytesLabel, field } from '../../core/bytes';
import { FieldReader } from '../../core/field-reader';
import type { Entry, Field, FormatParser } from '../../core/types';
import { pakLayout } from './pak-layout';

/**
 * Westwood PAK archives; the layout, and what makes bytes one, are in pak-layout.ts (which the sniffers use without
 * loading this). The Structure view's names for the fields are the ModdingWiki's.
 */
const GAMES = { 1: 'Eye of the Beholder', 2: 'Dune II, Legend of Kyrandia', 3: 'Legend of Kyrandia 2 and 3, Lands of Lore' };

const parser: FormatParser = {
    parse(data) {
        const layout = pakLayout(data);
        if (!layout) throw new Error("This isn't a Westwood PAK: its offsets and names don't make a list of files that fits the archive.");
        const { version, headerEnd, header, files, end, badEnd } = layout;
        // Version 1's end offset is garbage in about half of Eye of the Beholder's own archives: the game never reads it
        // (EOB.EXE has a table of every file's size), so it isn't warned about. The field says so, and the archive's end is used.
        const warnings: string[] = [];

        const entries: Entry[] = files.map((f, i) => {
            const next = i + 1 < files.length ? files[i + 1].offset : end;
            return { name: f.name, label: f.name, offset: f.offset, size: next - f.offset, data: data.subarray(f.offset, next) };
        });

        // A name listed twice: the game only finds the first. Copies that differ are worth a look (a second file hiding behind a name).
        const byName = new Map<string, Entry[]>();
        for (const e of entries) byName.set(e.name!.toLowerCase(), [...(byName.get(e.name!.toLowerCase()) ?? []), e]);
        for (const [, same] of byName) {
            if (same.length < 2) continue;
            const identical = same.every((e) => e.size === same[0].size && e.data.every((v, i) => v === same[0].data[i]));
            warnings.push(
                `${same[0].name} is listed ${same.length} times (at ${same.map((e) => e.offset.toLocaleString('en-US')).join(', ')}); the game only finds the first. ${identical ? 'The copies are identical.' : 'The copies differ, so the later ones are never used.'}`
            );
        }
        const empty = entries.filter((e) => e.size === 0).length;
        if (empty) warnings.push(`${empty} file${empty === 1 ? ' is' : 's are'} empty (0 bytes).`);

        const headerFields: Field[] = header.map((e, i) => {
            if (e.kind === 'zero') return field('End of the list', e.at, 4, '0', 'A place of 0, where the next file’s would be: there are no more.', 'end of header flag', 0);
            const isEnd = e.kind === 'end';
            const garbage = isEnd && badEnd !== null;
            const endNote = garbage
                ? `Where the last file ends, but this is past the archive or before that file: it’s garbage, as in about half of Eye of the Beholder’s own archives. The game never reads it (EOB.EXE has a table of every file’s size), so the last file is taken to run to the end of the archive.`
                : 'Where the last file ends, in bytes from the archive’s start. That’s how its size is known.';
            const r = new FieldReader(data, e.at);
            r.u32(isEnd ? 'Files’ end' : 'Place', 'Offset', { note: isEnd ? endNote : 'Where the file starts, in bytes from the archive’s start. It ends where the next one starts.' });
            if (e.length > 4)
                r.push(
                    field(
                        'Name',
                        r.at,
                        e.length - 4,
                        e.name || '(empty)',
                        isEnd ? 'Empty: this isn’t a file.' : 'The file’s name, at most 8 letters, a dot and 3 more. Ends in a zero.',
                        'Filename',
                        e.name
                    )
                );
            return {
                ...field(
                    isEnd ? 'End marker' : `Entry ${i + 1}`,
                    e.at,
                    e.length,
                    garbage ? `${e.offset.toLocaleString('en-US')}: garbage, not used` : isEnd ? `The last file ends at ${e.offset.toLocaleString('en-US')}` : e.name,
                    isEnd ? 'Says where the last file ends.' : 'Where one file starts, and its name.',
                    'File Entry'
                ),
                children: r.fields,
            };
        });

        return {
            title: `Westwood PAK archive (version ${version})`,
            summary: [
                ['Version', `${version} (${GAMES[version]})`],
                ['Files', entries.length.toLocaleString('en-US')],
                ['Header', bytesLabel(headerEnd)],
            ],
            fields: [
                {
                    ...field(
                        'Header',
                        0,
                        headerEnd,
                        `${entries.length} file${entries.length === 1 ? '' : 's'}`,
                        'Every file’s place and name, one after another. It has no signature and no count: a program reads on until the list ends.',
                        'File Entry[]'
                    ),
                    children: headerFields,
                },
                {
                    ...field('Files', headerEnd, end - headerEnd, bytesLabel(end - headerEnd), 'The files themselves, one after another, not packed.'),
                    children: entries.map((e) => field(e.label, e.offset, e.size, bytesLabel(e.size), 'The file, as it is.')),
                },
            ],
            entries,
            // Past the last file is nothing the archive lists (only versions 1 and 3 can have that); the usual checks look at it.
            end,
            warnings,
        };
    },
};

export default parser;
