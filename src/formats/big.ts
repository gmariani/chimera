import { bytesLabel, field } from '../core/bytes';
import { FieldReader, n } from '../core/field-reader';
import { Listed } from '../core/listed';
import { refPackHeader } from '../core/refpack';
import type { Entry, Field, FormatParser } from '../core/types';
import { bigLayout, type BigRecord } from './big-layout';

/**
 * EA's BIG archives: Command & Conquer Generals and Zero Hour (BIGF), Red Alert 3 and the other SAGE games (BIG4). A
 * 16-byte header, a record for each file (offset, size, path), then the files. See big-layout.ts for the layout, as the
 * Reverse Engineering Wiki has it (https://rewiki.miraheze.org/wiki/EA_BIG_BIGF_Archive), whose names for the fields the
 * Structure view uses.
 *
 * What the game reads, from EA's released Generals source (Win32BIGFileSystem.cpp and ArchiveFile.cpp, GPL 3): the
 * signature, the count and the records; not the header's end. A path listed twice is the last one's: each replaces the
 * one before in the game's table. Red Alert 3 packs most of its files with RefPack: such a file is shown packed here,
 * as it's stored, and unpacked when it's opened (refpack.ts). What the tools leave between the records and the files
 * (the 8-byte marks, and "Buy ERTS" in Red Alert 3's world builder archives) was found in the games' own archives.
 */

const KINDS = { BIGF: 'BIGF: Generals and Zero Hour', BIG4: 'BIG4: Red Alert 3 and later SAGE games' };
/** What Red Alert 3's world builder archives (WBData.big and others) leave between files: these 8 letters, then zeros. */
const TOOL_TAG = 'Buy ERTS';

const printable = (bytes: Uint8Array) => [...bytes].map((b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.')).join('');
const isTag = (bytes: Uint8Array) => printable(bytes.subarray(0, 8)) === TOOL_TAG && bytes.subarray(8).every((b) => !b);

const parser: FormatParser = {
    parse(data) {
        const layout = bigLayout(data);
        if (!layout) throw new Error('This isn’t an EA BIG archive: it has to start “BIGF” or “BIG4”, and its records (an offset, a size and a path each) have to fit the file.');
        const { signature, archiveSize, count, headerEnd, records, recordsEnd } = layout;
        const warnings: string[] = [];
        if (archiveSize !== data.length) warnings.push(`The header says the archive is ${bytesLabel(archiveSize)}, but it’s ${bytesLabel(data.length)}.`);

        // Each file, cut to what the archive holds.
        const outside = records.filter((r) => r.offset + r.size > data.length);
        if (outside.length)
            warnings.push(
                `${outside.length.toLocaleString('en-US')} file${outside.length === 1 ? ' runs' : 's run'} past the end of the archive (${outside
                    .slice(0, 3)
                    .map((r) => r.path)
                    .join(', ')}${outside.length > 3 ? ' …' : ''}): only what’s there is kept.`
            );
        const inHeader = records.filter((r) => r.size && r.offset < recordsEnd);
        if (inHeader.length)
            warnings.push(`${inHeader.length.toLocaleString('en-US')} file${inHeader.length === 1 ? ' starts' : 's start'} inside the records, at ${inHeader[0].offset.toLocaleString('en-US')}.`);
        const sorted = records.filter((r) => r.size && r.offset < data.length).sort((a, b) => a.offset - b.offset || a.size - b.size);
        const overlaps: [BigRecord, BigRecord][] = [];
        for (let i = 1; i < sorted.length; i++) if (sorted[i].offset < sorted[i - 1].offset + sorted[i - 1].size) overlaps.push([sorted[i - 1], sorted[i]]);
        if (overlaps.length)
            warnings.push(
                `${overlaps.length.toLocaleString('en-US')} file${overlaps.length === 1 ? ' shares' : 's share'} bytes with the one before (${overlaps[0][1].path} with ${overlaps[0][0].path}): one is hidden in another.`
            );
        const firstFile = sorted.length ? sorted[0].offset : data.length;
        if (headerEnd < recordsEnd) warnings.push(`The header says it ends at ${headerEnd.toLocaleString('en-US')}, before its records do (${recordsEnd.toLocaleString('en-US')}).`);
        else if (headerEnd > firstFile) warnings.push(`The header says it ends at ${headerEnd.toLocaleString('en-US')}, after the first file starts (${firstFile.toLocaleString('en-US')}).`);

        // Paths: one listed twice is the last one's; one that climbs out of its folder is a trap for a careless extractor.
        const seen = new Map<string, BigRecord[]>();
        for (const r of records) {
            const key = r.path.replace(/\\/g, '/').toLowerCase();
            seen.set(key, [...(seen.get(key) ?? []), r]);
        }
        const twice = [...seen.values()].filter((list) => list.length > 1);
        if (twice.length)
            warnings.push(
                `${twice.length.toLocaleString('en-US')} path${twice.length === 1 ? ' is' : 's are'} listed more than once (${twice[0][0].path}): the game keeps only the last, so the others are never used.`
            );
        for (const r of records) {
            if (/^[\\/]|^[A-Za-z]:|(^|[\\/])\.\.([\\/]|$)/.test(r.path))
                warnings.push(`${r.path}: its path climbs out of the folder it’s extracted to: a program extracting it without care would write outside that folder.`);
        }

        // Between the files: zeros, the tools' tag, or something else.
        const gaps: Field[] = [];
        let hidden = 0;
        const afterHeader = Math.max(recordsEnd, Math.min(headerEnd, firstFile));
        let covered = afterHeader;
        for (const r of sorted) {
            if (r.offset > covered) {
                const bytes = data.subarray(covered, r.offset);
                const zeros = bytes.every((b) => !b);
                const tag = !zeros && isTag(bytes);
                if (!zeros && !tag) hidden += bytes.length;
                gaps.push(
                    field(
                        zeros ? 'Padding' : tag ? 'The tool’s tag' : 'Between files',
                        covered,
                        r.offset - covered,
                        zeros ? bytesLabel(bytes.length) : `“${printable(bytes.subarray(0, 24))}”${bytes.length > 24 ? '…' : ''}`,
                        zeros
                            ? 'Zeros, to start the next file at a round place.'
                            : tag
                              ? 'Left by the tool that built Red Alert 3’s world builder archives; the game doesn’t read it.'
                              : 'Not part of any file: nothing in the archive points to it.',
                        zeros ? 'padding' : undefined
                    )
                );
            }
            covered = Math.max(covered, Math.min(r.offset + r.size, data.length));
        }
        const end = covered;
        if (hidden) warnings.push(`${bytesLabel(hidden)} between the files isn’t part of any of them, and isn’t padding: data hidden in the gaps.`);

        const entries: Entry[] = records.map((r) => {
            const stored = data.subarray(Math.min(r.offset, data.length), Math.min(r.offset + r.size, data.length));
            const packed = !!refPackHeader(stored) || (stored.length > 10 && printable(stored.subarray(0, 3)) === 'EAR' && stored[3] === 0 && !!refPackHeader(stored, 8));
            const name = r.path.replace(/\\/g, '/');
            return { name, label: name, offset: r.offset, size: stored.length, data: stored, ...(packed ? { meta: { Packed: 'RefPack' }, format: 'refpack' } : {}) };
        });
        const packed = entries.filter((e) => e.format === 'refpack').length;

        const recordFields = new Listed('More files', 'file record');
        for (const r of records)
            recordFields.add(field(r.path, r.at, r.end - r.at, bytesLabel(r.size), 'Where one file is, how big it is, and its name.', 'file record'), () => {
                const q = new FieldReader(data, r.at);
                q.big('Place', 'file offset', 4, { note: 'Where the file starts, in bytes from the archive’s start. Big-endian.' });
                q.big('Size', 'file size', 4, { note: 'How many bytes the file takes. Big-endian.', show: bytesLabel });
                q.push(field('Name', q.at, r.end - q.at, r.path, 'The file’s name and the folders it’s in, with “\\” between them. Ends in a zero.', 'file name, null terminator', r.path));
                return q.fields;
            });
        const tool = headerEnd > recordsEnd && headerEnd <= firstFile ? data.subarray(recordsEnd, headerEnd) : null;
        const fileFields = sorted.slice(0, 5_000).map((r) => field(r.path, r.offset, Math.min(r.size, data.length - r.offset), bytesLabel(r.size), 'The file, as it’s stored.', 'file data'));
        const between = [...fileFields, ...gaps].sort((a, b) => a.offset - b.offset).slice(0, 5_000);
        const last = between.at(-1);
        if (last && last.offset + last.length < end)
            between.push(field('More files', last.offset + last.length, end - last.offset - last.length, '', 'More of the same: an archive this big has more than are shown one by one.', 'file data'));
        const filesStart = afterHeader;

        const header = new FieldReader(data, 0);
        header.fixed('Signature', 'signature', 4, 'What kind of archive it is: “BIGF” for Generals, “BIG4” for Red Alert 3 and later.');
        header.u32('Archive’s size', 'archive size', {
            note: 'How big the archive is. Little-endian, unlike every other number here. The game reads it, but goes by its list of files.',
            show: bytesLabel,
        });
        header.big('Files', 'number of files', 4, { note: 'How many files the list has. Big-endian.' });
        header.big('End of the list', 'header size', 4, { note: 'Where the list of files, and the tool’s mark after it, end. Big-endian. The game doesn’t read it.' });
        return {
            title: `EA BIG archive (${signature})`,
            summary: [
                ['Kind', KINDS[signature]],
                ['Files', count.toLocaleString('en-US')],
                ...(packed ? ([['Packed', `${packed.toLocaleString('en-US')} with RefPack, unpacked when opened`]] as [string, string][]) : []),
                ...(tool ? ([['Made with', `a tool that marks its archives “${printable(tool.subarray(0, 4))}”`]] as [string, string][]) : []),
            ],
            fields: [
                { ...field('Header', 0, 16, `${n(count)} files`, 'What kind of archive it is, and how much it holds.', 'header'), children: header.fields },
                {
                    ...field('List of files', 16, recordsEnd - 16, `${n(count)} files`, 'Where every file is, and its name. The game reads this once, then goes straight to any file.', 'file records'),
                    children: recordFields.fields,
                },
                ...(tool
                    ? [
                          field(
                              'The tool’s mark',
                              recordsEnd,
                              tool.length,
                              `“${printable(tool)}”`,
                              'What the tool that built the archive writes after the list (EA’s, as “L231” or “L280” and four more bytes). The game doesn’t read it.',
                              'directory name',
                              printable(tool)
                          ),
                      ]
                    : []),
                ...(sorted.length
                    ? [{ ...field('Files', filesStart, end - filesStart, `${n(sorted.length)} with data`, 'The files themselves, one after another.', 'file data'), children: between }]
                    : []),
            ],
            entries,
            // Past the last file is nothing the archive lists; the usual checks look at it.
            end,
            warnings,
        };
    },
};

export default parser;
