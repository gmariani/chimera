import { bytesLabel, field } from '../core/bytes';
import { refPackHeader } from '../core/refpack';
import type { Entry, Field, FormatParser } from '../core/types';
import { bigLayout, type BigRecord } from './big-layout';

/**
 * EA's BIG archives: Command & Conquer Generals and Zero Hour (BIGF), Red Alert 3 and the other SAGE games (BIG4). A
 * 16-byte header, a record for each file (offset, size, path), then the files. See big-layout.ts for the layout, as the
 * Reverse Engineering Wiki has it (https://rewiki.miraheze.org/wiki/EA_BIG_BIGF_Archive).
 *
 * What the game reads, from EA's released Generals source (Win32BIGFileSystem.cpp and ArchiveFile.cpp, GPL 3): the
 * signature, the count and the records; not the header's end. A path listed twice is the last one's: each replaces the
 * one before in the game's table. Red Alert 3 packs most of its files with RefPack: such a file is shown packed here,
 * as it's stored, and unpacked when it's opened (refpack.ts). What the tools leave between the records and the files
 * (the 8-byte marks, and "Buy ERTS" in Red Alert 3's world builder archives) was found in the games' own archives.
 */

const MOST_FIELDS = 2000;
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
                            ? 'Zeros, to start the next file on a round offset.'
                            : tag
                              ? 'Left by the tool that built Red Alert 3’s world builder archives; the game doesn’t read it.'
                              : 'Not part of any file.'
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

        const recordFields: Field[] = records.slice(0, MOST_FIELDS).map((r) => ({
            name: r.path,
            offset: r.at,
            length: r.end - r.at,
            value: bytesLabel(r.size),
            children: [
                field('Offset', r.at, 4, r.offset.toLocaleString('en-US'), 'Where the file starts, big-endian.'),
                field('Size', r.at + 4, 4, bytesLabel(r.size), 'Big-endian.'),
                field('Path', r.at + 8, r.end - r.at - 8, r.path, 'Folders split by backslashes; ends in a NUL.'),
            ],
        }));
        if (records.length > MOST_FIELDS)
            recordFields.push(field(`${(records.length - MOST_FIELDS).toLocaleString('en-US')} more`, records[MOST_FIELDS].at, recordsEnd - records[MOST_FIELDS].at, 'not listed one by one'));
        const tool = headerEnd > recordsEnd && headerEnd <= firstFile ? data.subarray(recordsEnd, headerEnd) : null;
        const fileFields: Field[] = sorted.slice(0, MOST_FIELDS).map((r) => field(r.path, r.offset, Math.min(r.size, data.length - r.offset), bytesLabel(r.size)));
        const between = [...fileFields, ...gaps].sort((a, b) => a.offset - b.offset).slice(0, MOST_FIELDS);
        const filesStart = afterHeader;

        return {
            title: `EA BIG archive (${signature})`,
            summary: [
                ['Kind', KINDS[signature]],
                ['Files', count.toLocaleString('en-US')],
                ...(packed ? ([['Packed', `${packed.toLocaleString('en-US')} with RefPack, unpacked when opened`]] as [string, string][]) : []),
                ...(tool ? ([['Made with', `a tool that marks its archives “${printable(tool.subarray(0, 4))}”`]] as [string, string][]) : []),
            ],
            fields: [
                {
                    name: 'Header',
                    offset: 0,
                    length: 16,
                    children: [
                        field('Signature', 0, 4, signature),
                        field('Archive size', 4, 4, bytesLabel(archiveSize), 'Little-endian, unlike every other number here. The game reads it, but goes by its records.'),
                        field('Files', 8, 4, count.toLocaleString('en-US')),
                        field('Header end', 12, 4, headerEnd.toLocaleString('en-US'), 'Where the records and the tool’s mark end. The game doesn’t read it.'),
                    ],
                },
                { name: 'Records', offset: 16, length: recordsEnd - 16, value: `${count.toLocaleString('en-US')} files`, children: recordFields },
                ...(tool
                    ? [
                          field(
                              'The tool’s mark',
                              recordsEnd,
                              tool.length,
                              `“${printable(tool)}”`,
                              'What the tool that built the archive writes after the records (EA’s, as “L231” or “L280” and four more bytes). The game doesn’t read it.'
                          ),
                      ]
                    : []),
                ...(sorted.length ? [{ name: 'Files', offset: filesStart, length: end - filesStart, value: `${sorted.length.toLocaleString('en-US')} with data`, children: between }] : []),
            ],
            entries,
            // Past the last file is nothing the archive lists; the usual checks look at it.
            end,
            warnings,
        };
    },
};

export default parser;
