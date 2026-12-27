import { bytesLabel, field } from '../../core/bytes';
import { checkBytes } from '../../core/limits';
import type { Entry, Field, FormatParser } from '../../core/types';
import { bootCatalog, descriptorField, directoryField, extendedAttributes, pathTableField, pathTablePlaces, platformName, type RecordContext, systemArea, systemUseEntries } from './fields';
import {
    be32,
    both16,
    both32,
    descriptors,
    directoryRecord,
    FLAG,
    le16,
    le32,
    pathTable,
    plainName,
    recordDate,
    recordName,
    rockRidgeName,
    SECTOR,
    rootSkip,
    suspSkip,
    systemUseAreas,
    SYSTEM_AREA,
    volumeDate,
    type DirectoryRecord,
} from './layout';

/**
 * Disc images in ISO 9660 (.iso): CDs and DVDs, games' install discs among them. Every volume descriptor, the path
 * tables, every directory and file; Joliet's long names (Windows'), and Rock Ridge's (Unix'); El Torito's boot images.
 * The files are listed by the longest names the disc has: Rock Ridge's, then Joliet's, then ISO 9660's own. See
 * layout.ts for the layout and where it's from, and fields.ts for its structures' fields. A disc with UDF beside ISO 9660 (most DVDs) is read by its ISO 9660
 * side: UDF's own structures aren't.
 */

/** Files, directories and what's between them, listed one by one at most. */
const MOST_FIELDS = 4000;
/** Directories deeper than this are left out: ISO 9660 allows 8, and Rock Ridge far more, but not this. */
const MOST_DEPTH = 64;

interface Item {
    path: string;
    record: DirectoryRecord;
    /** Its extents: more than one for a file recorded in pieces (multi-extent). */
    pieces: { extent: number; size: number }[];
    directory: boolean;
}

interface Tree {
    items: Item[];
    /** The directories' own records (their extents), for the path tables to be checked against. */
    directories: { path: string; extent: number; size: number; depth: number }[];
    /** Where extended attribute records are, before what they're about. */
    extended: { path: string; at: number; size: number }[];
    problems: string[];
    mismatched: number;
    /** Rock Ridge's continuation areas, which the records point to. */
    continuations: { at: number; length: number }[];
}

const piecesBytes = (pieces: Item['pieces']) => pieces.reduce((n, p) => n + p.size, 0);

/** Walks a directory tree from its root record, breadth first, each directory once. */
function walk(data: Uint8Array, root: DirectoryRecord, block: number, joliet: boolean, rockRidge: number | null): Tree {
    const items: Item[] = [];
    const directories: Tree['directories'] = [];
    const problems: string[] = [];
    let mismatched = 0;
    const continuations: Tree['continuations'] = [];
    const extended: Tree['extended'] = [];
    const seen = new Set<number>();
    const queue = [{ path: '', extent: root.start, size: root.size, depth: 0 }];
    let deep = 0;
    while (queue.length) {
        const dir = queue.shift()!;
        if (seen.has(dir.extent)) continue;
        seen.add(dir.extent);
        directories.push(dir);
        const start = dir.extent * block;
        const end = Math.min(start + dir.size, data.length);
        if (start + dir.size > data.length) problems.push(`The directory ${dir.path || '/'} runs past the end of the image.`);
        let pending: Item | null = null;
        for (let at = start; at < end;) {
            const sectorEnd = Math.min(end, (Math.floor((at - start) / SECTOR) + 1) * SECTOR + start);
            if (data[at] === 0) {
                at = sectorEnd;
                continue;
            }
            const r = directoryRecord(data, at, sectorEnd);
            if (!r) {
                problems.push(`The directory ${dir.path || '/'} has a record at ${at.toLocaleString('en-US')} that doesn’t fit its sector: the rest of the sector is skipped.`);
                at = sectorEnd;
                continue;
            }
            at += r.length;
            if (!r.agrees) mismatched++;
            const raw = recordName(r.rawName, joliet);
            if (raw === '.' || raw === '..') {
                // The "." record's continuation areas (the root's holds Rock Ridge's ER entry) are the file system's too.
                if (rockRidge !== null && raw === '.') continuations.push(...systemUseAreas(data, r.systemUse, dir.path ? rockRidge : rootSkip(r.systemUse), block).continuations);
                continue;
            }
            let name = plainName(raw);
            if (rockRidge !== null) {
                const use = systemUseAreas(data, r.systemUse, rockRidge, block);
                continuations.push(...use.continuations);
                name = rockRidgeName(use.areas) ?? name;
            }
            const path = dir.path ? `${dir.path}/${name}` : name;
            if (r.extendedLength) extended.push({ path, at: r.extent * block, size: r.extendedLength * block });
            if (r.flags & FLAG.directory) {
                if (dir.depth + 1 > MOST_DEPTH) deep++;
                else if (seen.has(r.start)) problems.push(`${path} is a directory already listed elsewhere (sector ${r.start.toLocaleString('en-US')}): a loop, or two names for one directory.`);
                else queue.push({ path, extent: r.start, size: r.size, depth: dir.depth + 1 });
                items.push({ path, record: r, pieces: [{ extent: r.start, size: r.size }], directory: true });
                continue;
            }
            // A file in pieces: each record but the last says more follow, under the same name.
            if (pending && pending.path === path) pending.pieces.push({ extent: r.start, size: r.size });
            else {
                if (pending) items.push(pending);
                pending = { path, record: r, pieces: [{ extent: r.start, size: r.size }], directory: false };
            }
            if (!(r.flags & FLAG.multiExtent)) {
                items.push(pending);
                pending = null;
            }
        }
        if (pending) {
            problems.push(`${pending.path} says more of it follows, but its directory ends.`);
            items.push(pending);
        }
    }
    if (deep) problems.push(`${deep.toLocaleString('en-US')} director${deep === 1 ? 'y is' : 'ies are'} nested more than ${MOST_DEPTH} deep, and left out.`);
    return { items, directories, problems, mismatched, continuations, extended };
}

const parser: FormatParser = {
    parse(data) {
        const list = descriptors(data);
        if (!list) throw new Error('This isn’t an ISO 9660 disc image: it has no volume descriptors (“CD001”) at sector 16, or none of them is the primary one.');
        const warnings: string[] = [];
        const primary = list.find((d) => d.type === 1)!;
        const p = primary.at;
        const block = both16(data, p + 128).value;
        if (block !== 512 && block !== 1024 && block !== 2048) throw new Error(`This isn’t an ISO 9660 disc image the app can read: its logical block size is ${block}, not 512, 1,024 or 2,048.`);
        const volumeBlocks = both32(data, p + 80).value;
        const volumeEnd = volumeBlocks * block;
        if (volumeEnd > data.length) warnings.push(`The volume is ${bytesLabel(volumeEnd)}, but the image is ${bytesLabel(data.length)}: it has been cut short, and what was past its end is missing.`);

        const root = directoryRecord(data, p + 156, p + 190);
        if (!root) throw new Error('This isn’t an ISO 9660 disc image the app can read: its primary volume descriptor’s root directory record is damaged.');
        // Rock Ridge (or another SUSP extension): the root's "." record starts its system use area with SP.
        const rootDot = directoryRecord(data, root.start * block, root.start * block + SECTOR);
        const rockRidge = rootDot ? suspSkip(rootDot.systemUse) : null;
        const primaryTree = walk(data, root, block, false, rockRidge);
        const jolietDescriptor = list.filter((d) => d.type === 2 && d.joliet).sort((a, b) => b.joliet! - a.joliet!)[0];
        const jolietRoot = jolietDescriptor ? directoryRecord(data, jolietDescriptor.at + 156, jolietDescriptor.at + 190) : null;
        const jolietTree = jolietRoot ? walk(data, jolietRoot, block, true, null) : null;
        // The names the files go by: Rock Ridge's, then Joliet's, then ISO 9660's own.
        const shown = rockRidge === null && jolietTree ? jolietTree : primaryTree;
        for (const t of [primaryTree, jolietTree]) if (t) for (const problem of t.problems) warnings.push(problem);
        const mismatched = primaryTree.mismatched + (jolietTree?.mismatched ?? 0);
        if (mismatched) warnings.push(`${mismatched.toLocaleString('en-US')} record${mismatched === 1 ? '’s' : 's’'} big-endian copy of a number doesn’t match its little-endian one (which is read).`);

        // The two lists of names should be of the same files.
        if (jolietTree) {
            const key = (i: Item) => `${i.pieces[0].extent}:${piecesBytes(i.pieces)}`;
            const files = (t: Tree) => new Set(t.items.filter((i) => !i.directory && piecesBytes(i.pieces)).map(key));
            const [a, b] = [files(primaryTree), files(jolietTree)];
            const onlyPrimary = [...a].filter((k) => !b.has(k)).length;
            const onlyJoliet = [...b].filter((k) => !a.has(k)).length;
            if (onlyPrimary || onlyJoliet)
                warnings.push(
                    `The disc’s two lists of names don’t list the same files: ${onlyJoliet.toLocaleString('en-US')} only in Joliet’s (what Windows shows), ${onlyPrimary.toLocaleString('en-US')} only in ISO 9660’s (what DOS and others show). A file can be hidden from one that way.`
                );
        }

        // The path table: every directory, as DOS finds them. Checked against the tree.
        const tableSize = both32(data, p + 132).value;
        const lTable = pathTable(data, le32(data, p + 140) * block, tableSize, false, Math.floor(tableSize / 8) + 1);
        const mTable = pathTable(data, be32(data, p + 148) * block, tableSize, true, Math.floor(tableSize / 8) + 1);
        if (!lTable) warnings.push('The path table (little-endian) runs past the end of the image, or its records don’t fit it.');
        if (lTable && mTable && (lTable.length !== mTable.length || lTable.some((r, i) => r.extent !== mTable[i].extent || r.parent !== mTable[i].parent)))
            warnings.push('The two path tables, little- and big-endian, don’t list the same directories.');
        if (lTable) {
            const inTree = new Set(primaryTree.directories.map((d) => d.extent));
            const inTable = new Set(lTable.map((r) => r.extent + r.extendedLength));
            const missing = [...inTree].filter((e) => !inTable.has(e)).length;
            const extra = [...inTable].filter((e) => !inTree.has(e)).length;
            if (missing || extra)
                warnings.push(
                    `The path table and the directories disagree: ${missing.toLocaleString('en-US')} director${missing === 1 ? 'y' : 'ies'} only in the tree, ${extra.toLocaleString('en-US')} only in the table. Programs that use the table (DOS’s, for one) see another disc.`
                );
        }

        // El Torito: the boot catalog, and each boot image as a file.
        const boot = list.find((d) => d.type === 0 && String.fromCharCode(...data.subarray(d.at + 7, d.at + 30)) === 'EL TORITO SPECIFICATION');
        const bootEntries: Entry[] = [];
        let bootPlatform: string | null = null;
        let bootField: Field | null = null;
        if (boot) {
            const catalog = le32(data, boot.at + 0x47) * SECTOR;
            if (catalog + 64 > data.length) warnings.push('The boot catalog is past the end of the image.');
            else {
                let sum = 0;
                for (let i = 0; i < 32; i += 2) sum = (sum + le16(data, catalog + i)) & 0xffff;
                if (data[catalog] !== 1 || data[catalog + 30] !== 0x55 || data[catalog + 31] !== 0xaa) warnings.push('The boot catalog doesn’t start with its validation entry (01 … 55 AA).');
                else if (sum) warnings.push('The boot catalog’s validation entry doesn’t add up to 0, as its checksum is meant to make it: a BIOS refuses it.');
                bootPlatform = platformName(data[catalog + 1]);
                const read = bootCatalog(data, catalog, Math.min(data.length, catalog + 4 * SECTOR));
                for (const image of read.images) {
                    if (image.at + image.size > data.length) warnings.push(`${image.label}’s boot image is past the end of the image.`);
                    else {
                        const name = `[BOOT]/${image.label.replace(/\s+/g, '-')}-${image.media.replace(/[^\w.]+/g, '-')}.img`;
                        bootEntries.push({ name, label: name, offset: image.at, size: image.size, data: data.subarray(image.at, image.at + image.size), meta: { Boot: bootPlatform } });
                    }
                }
                const length = Math.min(Math.ceil((read.end - catalog) / SECTOR) * SECTOR, data.length - catalog);
                bootField = {
                    ...field('Boot catalog', catalog, length, bootPlatform, 'What a computer can start from on this disc, in entries of 32 bytes.', 'Boot Catalog'),
                    children: [
                        ...read.fields,
                        ...(read.end < catalog + length ? [field('Rest of the catalog', read.end, catalog + length - read.end, bytesLabel(catalog + length - read.end), 'No more entries.')] : []),
                    ],
                };
            }
        }

        // The files, by the names shown, with what the disc says about them.
        const entries: Entry[] = [];
        const climbing: string[] = [];
        let hidden = 0;
        let interleaved = 0;
        let pastEnd = 0;
        for (const item of shown.items) {
            if (item.directory) continue;
            const r = item.record;
            if (item.path.split('/').some((c) => c === '..' || c === '.' || c.includes('\\')) || item.path.startsWith('/')) climbing.push(item.path);
            if (r.flags & FLAG.hidden) hidden++;
            if (r.unitSize || r.gap) interleaved++;
            const size = piecesBytes(item.pieces);
            let bytes: Uint8Array;
            const first = item.pieces[0].extent * block;
            const contiguous = item.pieces.every((piece, i) => i === 0 || piece.extent * block === item.pieces[i - 1].extent * block + item.pieces[i - 1].size);
            if (contiguous) {
                if (first + size > data.length) pastEnd++;
                bytes = data.subarray(Math.min(first, data.length), Math.min(first + size, data.length));
            } else {
                bytes = new Uint8Array(checkBytes(size, `${item.path} (in pieces)`));
                let o = 0;
                for (const piece of item.pieces) {
                    const from = piece.extent * block;
                    if (from + piece.size > data.length) pastEnd++;
                    bytes.set(data.subarray(Math.min(from, data.length), Math.min(from + piece.size, data.length)), o);
                    o += piece.size;
                }
            }
            const date = recordDate(r.date);
            entries.push({
                name: item.path,
                label: item.path,
                offset: first,
                size: bytes.length,
                data: bytes,
                meta: { ...(date ? { Date: date } : {}), ...(r.flags & FLAG.hidden ? { Hidden: 'yes' } : {}), ...(item.pieces.length > 1 ? { Pieces: String(item.pieces.length) } : {}) },
            });
        }
        if (pastEnd) warnings.push(`${pastEnd.toLocaleString('en-US')} file${pastEnd === 1 ? ' runs' : 's run'} past the end of the image: only what’s there is kept.`);
        if (interleaved)
            warnings.push(`${interleaved.toLocaleString('en-US')} file${interleaved === 1 ? ' is' : 's are'} interleaved (recorded in units with gaps between): shown as stored, gaps included.`);
        for (const path of climbing.slice(0, 10)) warnings.push(`${path}: its name climbs out of the folder it’s extracted to: a program extracting it without care would write outside that folder.`);

        // Files that share bytes: the same extent under two names is a link; a part of another file is hidden in it.
        const spans = shown.items
            .filter((i) => !i.directory && i.pieces.length === 1 && i.pieces[0].size)
            .map((i) => ({ path: i.path, from: i.pieces[0].extent * block, to: i.pieces[0].extent * block + i.pieces[0].size }))
            .sort((a, b) => a.from - b.from || b.to - a.to);
        let overlaps = 0;
        let example = '';
        for (let i = 1; i < spans.length; i++) {
            const [prev, cur] = [spans[i - 1], spans[i]];
            if (cur.from < prev.to && !(cur.from === prev.from && cur.to === prev.to)) {
                overlaps++;
                example ||= `${cur.path} inside ${prev.path}`;
            }
        }
        if (overlaps) warnings.push(`${overlaps.toLocaleString('en-US')} file${overlaps === 1 ? ' shares' : 's share'} part of another’s bytes (${example}): one is hidden in the other.`);

        // Bytes no part of the file system accounts for. (Not with UDF beside it: its structures aren't read here.)
        const udf = list.filter((d) => d.udf);
        const used = new Uint8Array(Math.ceil(Math.min(volumeEnd, data.length) / SECTOR) + 1);
        const mark = (from: number, length: number) => {
            for (let s = Math.floor(from / SECTOR); s * SECTOR < from + length && s < used.length; s++) used[s] = 1;
        };
        mark(0, (SYSTEM_AREA + list.length + 1) * SECTOR);
        for (const t of [primaryTree, jolietTree]) {
            if (!t) continue;
            for (const d of t.directories) mark(d.extent * block, d.size);
            for (const i of t.items) for (const piece of i.pieces) mark(piece.extent * block, piece.size);
            for (const c of t.continuations) mark(c.at, c.length);
            for (const x of t.extended) mark(x.at, x.size);
        }
        const volumes = list.filter((d) => d.type === 1 || d.type === 2);
        for (const d of volumes) for (const t of pathTablePlaces(data, d, block)) mark(t.at, both32(data, d.at + 132).value);
        if (bootField) mark(bootField.offset, bootField.length);
        for (const e of bootEntries) mark(e.offset, e.size);
        let unaccounted = 0;
        if (!udf.length)
            for (let s = 0; s < used.length; s++) {
                if (used[s]) continue;
                const sector = data.subarray(s * SECTOR, Math.min((s + 1) * SECTOR, volumeEnd, data.length));
                if (sector.some((b) => b)) unaccounted += sector.length;
            }
        if (unaccounted)
            warnings.push(
                `${bytesLabel(unaccounted)} of the volume is in sectors no file, directory or table uses, and isn’t zeros: data hidden on the disc, or left over from what was there before.`
            );

        // The fields: the system area, the descriptors, then everything on the disc in the order it lies. Directories,
        // with their records, and path tables come first at the room there is for fields.
        const last = Math.min(volumeEnd, data.length);
        const items: Field[] = [];
        const taken = new Set<string>();
        const add = (f: Field) => {
            const key = `${f.offset}:${f.length}`;
            if (!f.length || f.offset >= last || taken.has(key)) return;
            taken.add(key);
            items.push(f);
        };
        let room = { fields: 24_000, files: 8_000 };
        const trees = [
            { tree: primaryTree, kind: jolietTree ? ' (ISO 9660’s names)' : '', context: { block, joliet: false, skip: rockRidge } },
            ...(jolietTree ? [{ tree: jolietTree, kind: ' (Joliet’s names)', context: { block, joliet: true, skip: null } }] : []),
        ] satisfies { tree: Tree; kind: string; context: RecordContext }[];
        for (const { tree, kind, context } of trees)
            for (const d of tree.directories.slice(0, MOST_FIELDS)) {
                if (d.extent * block >= last) continue;
                const read = directoryField(data, d, context, kind, room);
                room = read.spare;
                add(read.field);
            }
        room = { fields: 8_000, files: 4_000 };
        for (const d of volumes) {
            const size = both32(data, d.at + 132).value;
            const kind = d.type === 1 ? '' : d.joliet ? ', Joliet’s' : ', supplementary';
            for (const t of pathTablePlaces(data, d, block)) {
                if (t.at + size > data.length) continue;
                const records = pathTable(data, t.at, size, t.bigEndian, Math.floor(size / 8) + 1);
                const name = `Path table (${t.bigEndian ? 'big-endian' : 'little-endian'}${kind}${t.spare ? ', spare copy' : ''})`;
                const read = pathTableField(name, t.at, size, records, { block, joliet: !!d.joliet, skip: null }, t.bigEndian, room, data);
                room = read.spare;
                add(read.field);
            }
        }
        if (bootField) add(bootField);
        const itemsOf = [...shown.items, ...(shown === primaryTree ? [] : primaryTree.items)].filter((i) => !i.directory);
        for (const item of itemsOf)
            for (const [i, piece] of item.pieces.entries())
                add(
                    field(
                        item.pieces.length > 1 ? `${item.path} (part ${i + 1})` : item.path,
                        piece.extent * block,
                        Math.max(0, Math.min(piece.size, data.length - piece.extent * block)),
                        bytesLabel(piece.size),
                        item.pieces.length > 1 ? 'A part of the file: it’s recorded in several.' : 'The file, as it’s stored.',
                        'File Section'
                    )
                );
        for (const e of bootEntries) add(field(e.name!, e.offset, e.size, bytesLabel(e.size), 'What the computer loads and runs when it starts from the disc.'));
        for (const t of [primaryTree, jolietTree]) {
            for (const x of t?.extended ?? []) if (items.length < 4 * MOST_FIELDS && x.at + x.size <= data.length) add(extendedAttributes(data, x.at, x.size, x.path));
            for (const c of t?.continuations.slice(0, MOST_FIELDS) ?? [])
                add({
                    ...field('Rock Ridge’s entries, going on', c.at, c.length, bytesLabel(c.length), 'The rest of the entries of a record that had no more room.', 'Continuation Area'),
                    children: systemUseEntries(data, c.at, c.at + c.length, block),
                });
        }
        items.sort((a, b) => a.offset - b.offset || b.length - a.length);

        const fields: Field[] = [systemArea(data), ...list.map((d) => descriptorField(data, d))];
        const heads = fields.length;
        let covered = (SYSTEM_AREA + list.length) * SECTOR;
        let over: Field | null = null;
        const gap = (to: number) => {
            if (to <= covered) return;
            // The end of the sector the last thing ended in is said by itself.
            const sector = Math.ceil(covered / SECTOR) * SECTOR;
            if (sector < to && sector > covered && data.subarray(covered, sector).every((b) => !b)) {
                fields.push(field('Rest of the sector', covered, sector - covered, 'Zeros', 'What’s next starts in a sector of its own.'));
                covered = sector;
            }
            const zeros = data.subarray(covered, to).every((b) => !b);
            const slack = covered % SECTOR !== 0;
            const [name, note] = zeros
                ? slack
                    ? ['Rest of the sector', 'What’s next starts in a sector of its own.']
                    : ['Empty', 'Sectors nothing uses.']
                : udf.length
                  ? ['Not part of ISO 9660’s side', 'UDF’s structures are in here: this app doesn’t read them.']
                  : ['Not part of any file', 'Nothing on the disc points here.'];
            fields.push(field(name, covered, to - covered, zeros ? 'Zeros' : bytesLabel(to - covered), note));
        };
        for (const f of items) {
            if (fields.length - heads >= MOST_FIELDS) {
                fields.push(field('More directories and files', covered, last - covered, '', 'More of the same: a disc this big has more than are shown one by one.'));
                covered = last;
                break;
            }
            const end = f.offset + f.length;
            // What's wholly inside a file is shown inside it.
            if (over && end <= covered && f.offset >= over.offset && (!over.children || over.term === 'File Section')) {
                (over.children ??= []).push(f);
                continue;
            }
            if (f.offset < covered && end <= covered) continue;
            gap(f.offset);
            fields.push(f);
            over = f;
            covered = Math.max(covered, end);
        }
        gap(last);

        const files = entries.length;
        const folders = shown.directories.length - 1;
        const total = entries.reduce((n, e) => n + e.size, 0);
        const volumeName = String.fromCharCode(...data.subarray(p + 40, p + 72)).replace(/[\0 ]+$/, '');
        const jolietName = jolietDescriptor ? recordName(data.subarray(jolietDescriptor.at + 40, jolietDescriptor.at + 72), true).replace(/[\0 ]+$/, '') : '';
        return {
            title: `Disc image (ISO 9660${jolietDescriptor ? ', Joliet' : ''}${rockRidge !== null ? ', Rock Ridge' : ''}${udf.length ? ', UDF' : ''})`,
            summary: [
                ['Volume', jolietName || volumeName || '(no name)'],
                ['Files', `${files.toLocaleString('en-US')} in ${folders.toLocaleString('en-US')} folder${folders === 1 ? '' : 's'}, ${bytesLabel(total)}`],
                ['Size', `${volumeBlocks.toLocaleString('en-US')} blocks of ${block.toLocaleString('en-US')} bytes (${bytesLabel(volumeEnd)})`],
                ...(volumeDate(data, p + 813) ? ([['Created', volumeDate(data, p + 813)!]] as [string, string][]) : []),
                ['Names', rockRidge !== null ? 'Rock Ridge’s (Unix)' : jolietDescriptor ? `Joliet’s (Windows, level ${jolietDescriptor.joliet})` : 'ISO 9660’s own (8.3)'],
                ...(bootPlatform ? ([['Boots', `${bootPlatform} (El Torito)`]] as [string, string][]) : []),
                ...(hidden ? ([['Hidden', `${hidden.toLocaleString('en-US')} file${hidden === 1 ? '' : 's'} marked hidden`]] as [string, string][]) : []),
                ...(udf.length ? ([['UDF', 'Also on the disc (most DVDs): its structures aren’t read, only ISO 9660’s']] as [string, string][]) : []),
            ],
            fields,
            entries: [...entries, ...bootEntries],
            // Past the volume is nothing the disc has; the usual checks look at it.
            end: Math.min(volumeEnd, data.length),
            warnings,
        };
    },
};

export default parser;
