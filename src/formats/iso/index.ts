import { bytesLabel, field } from '../../core/bytes';
import { checkBytes } from '../../core/limits';
import type { Entry, Field, FormatParser } from '../../core/types';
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
    suspSkip,
    systemUseAreas,
    SYSTEM_AREA,
    volumeDate,
    type Descriptor,
    type DirectoryRecord,
} from './layout';

/**
 * Disc images in ISO 9660 (.iso): CDs and DVDs, games' install discs among them. Every volume descriptor, the path
 * tables, every directory and file; Joliet's long names (Windows'), and Rock Ridge's (Unix'); El Torito's boot images.
 * The files are listed by the longest names the disc has: Rock Ridge's, then Joliet's, then ISO 9660's own. See
 * layout.ts for the layout and where it's from. A disc with UDF beside ISO 9660 (most DVDs) is read by its ISO 9660
 * side: UDF's own structures aren't.
 */

const MOST_FIELDS = 2000;
/** Directories deeper than this are left out: ISO 9660 allows 8, and Rock Ridge far more, but not this. */
const MOST_DEPTH = 64;
const VOLUME_KINDS: Record<number, string> = { 0: 'Boot record', 1: 'Primary volume descriptor', 2: 'Supplementary volume descriptor', 3: 'Volume partition descriptor', 255: 'Terminator' };
const PLATFORMS: Record<number, string> = { 0: 'x86 (BIOS)', 1: 'PowerPC', 2: 'Mac', 0xef: 'EFI' };
const MEDIA: Record<number, { name: string; size?: number }> = {
    0: { name: 'no emulation' },
    1: { name: '1.2 MB floppy', size: 1_228_800 },
    2: { name: '1.44 MB floppy', size: 1_474_560 },
    3: { name: '2.88 MB floppy', size: 2_949_120 },
    4: { name: 'hard disk' },
};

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
    const seen = new Set<number>();
    const queue = [{ path: '', extent: root.extent, size: root.size, depth: 0 }];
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
                if (rockRidge !== null && raw === '.') continuations.push(...systemUseAreas(data, r.systemUse, dir.path ? rockRidge : 0, block).continuations);
                continue;
            }
            let name = plainName(raw);
            if (rockRidge !== null) {
                const use = systemUseAreas(data, r.systemUse, rockRidge, block);
                continuations.push(...use.continuations);
                name = rockRidgeName(use.areas) ?? name;
            }
            const path = dir.path ? `${dir.path}/${name}` : name;
            if (r.flags & FLAG.directory) {
                if (dir.depth + 1 > MOST_DEPTH) deep++;
                else if (seen.has(r.extent)) problems.push(`${path} is a directory already listed elsewhere (sector ${r.extent.toLocaleString('en-US')}): a loop, or two names for one directory.`);
                else queue.push({ path, extent: r.extent, size: r.size, depth: dir.depth + 1 });
                items.push({ path, record: r, pieces: [{ extent: r.extent, size: r.size }], directory: true });
                continue;
            }
            // A file in pieces: each record but the last says more follow, under the same name.
            if (pending && pending.path === path) pending.pieces.push({ extent: r.extent, size: r.size });
            else {
                if (pending) items.push(pending);
                pending = { path, record: r, pieces: [{ extent: r.extent, size: r.size }], directory: false };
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
    return { items, directories, problems, mismatched, continuations };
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
        const rootDot = directoryRecord(data, root.extent * block, root.extent * block + SECTOR);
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
            const inTable = new Set(lTable.map((r) => r.extent));
            const missing = [...inTree].filter((e) => !inTable.has(e)).length;
            const extra = [...inTable].filter((e) => !inTree.has(e)).length;
            if (missing || extra)
                warnings.push(
                    `The path table and the directories disagree: ${missing.toLocaleString('en-US')} director${missing === 1 ? 'y' : 'ies'} only in the tree, ${extra.toLocaleString('en-US')} only in the table. Programs that use the table (DOS’s, for one) see another disc.`
                );
        }

        // El Torito: the boot catalog, and each boot image as a file.
        const boot = list.find((d) => d.type === 0 && String.fromCharCode(...data.subarray(d.at + 7, d.at + 30)) === 'EL TORITO SPECIFICATION');
        const bootFields: Field[] = [];
        const bootEntries: Entry[] = [];
        let bootPlatform: string | null = null;
        if (boot) {
            const catalog = le32(data, boot.at + 0x47) * SECTOR;
            if (catalog + 64 > data.length) warnings.push('The boot catalog is past the end of the image.');
            else {
                let sum = 0;
                for (let i = 0; i < 32; i += 2) sum = (sum + le16(data, catalog + i)) & 0xffff;
                if (data[catalog] !== 1 || data[catalog + 30] !== 0x55 || data[catalog + 31] !== 0xaa) warnings.push('The boot catalog doesn’t start with its validation entry (01 … 55 AA).');
                else if (sum) warnings.push('The boot catalog’s validation entry doesn’t add up to 0, as its checksum is meant to make it: a BIOS refuses it.');
                bootPlatform = PLATFORMS[data[catalog + 1]] ?? `platform ${data[catalog + 1]}`;
                bootFields.push(field('Validation entry', catalog, 32, bootPlatform, 'The platform, a maker’s name, and a checksum that makes the entry add up to 0, ending 55 AA.'));
                // The default entry, then sections (0x90, 0x91 for the last), each followed by its entries.
                const bootEntry = (at: number, label: string) => {
                    const bootable = data[at] === 0x88;
                    const media = MEDIA[data[at + 1] & 15] ?? { name: `media ${data[at + 1] & 15}` };
                    const [sectors, rba] = [le16(data, at + 6), le32(data, at + 8)];
                    const size = media.size ?? sectors * 512;
                    const from = rba * SECTOR;
                    bootFields.push(field(label, at, 32, `${bootable ? 'bootable' : 'not bootable'}, ${media.name}, sector ${rba.toLocaleString('en-US')}`, `Loads ${bytesLabel(size)} from there.`));
                    if (from + size > data.length) warnings.push(`${label}’s boot image is past the end of the image.`);
                    else {
                        const name = `[BOOT]/${label.replace(/\s+/g, '-')}-${media.name.replace(/[^\w.]+/g, '-')}.img`;
                        bootEntries.push({ name, label: name, offset: from, size, data: data.subarray(from, from + size), meta: { Boot: bootPlatform ?? '' } });
                    }
                };
                bootEntry(catalog + 32, 'Default entry');
                let at = catalog + 64;
                for (let section = 1; section <= 32 && at + 32 <= Math.min(data.length, catalog + 4 * SECTOR); section++) {
                    const kind = data[at];
                    if (kind !== 0x90 && kind !== 0x91) break;
                    const count = le16(data, at + 2);
                    const platform = PLATFORMS[data[at + 1]] ?? `platform ${data[at + 1]}`;
                    bootFields.push(field(`Section ${section}`, at, 32, `${count} entr${count === 1 ? 'y' : 'ies'}, ${platform}`, kind === 0x91 ? 'The last section.' : undefined));
                    at += 32;
                    for (let e = 0; e < count && e < 64 && at + 32 <= data.length; e++, at += 32) bootEntry(at, `Section ${section} entry ${e + 1}`);
                    if (kind === 0x91) break;
                }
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
        }
        for (const d of list.filter((d) => d.type === 1 || d.type === 2)) {
            const size = both32(data, d.at + 132).value;
            for (const o of [140, 144]) if (le32(data, d.at + o)) mark(le32(data, d.at + o) * block, size);
            for (const o of [148, 152]) if (be32(data, d.at + o)) mark(be32(data, d.at + o) * block, size);
        }
        if (boot) mark(le32(data, boot.at + 0x47) * SECTOR, SECTOR);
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

        // The fields: the system area, the descriptors, the tables, then directories and files in the order they lie.
        const system = data.subarray(0, SYSTEM_AREA * SECTOR);
        const mbr = system[510] === 0x55 && system[511] === 0xaa;
        const fields: Field[] = [
            field(
                'System area',
                0,
                SYSTEM_AREA * SECTOR,
                system.every((b) => !b) ? 'zeros' : mbr ? 'a boot sector (MBR)' : 'data',
                mbr ? 'A hybrid image: a PC can boot it from a USB stick too, from this boot sector.' : 'Sectors 0 to 15, left to the system that uses the disc.'
            ),
            ...list.map((d) => descriptorField(data, d, block)),
        ];
        const items: Field[] = [];
        const tables = [
            ['Path table (little-endian)', le32(data, p + 140)],
            ['Path table (big-endian)', be32(data, p + 148)],
        ] as const;
        for (const [name, at] of tables)
            if (at && at * block + tableSize <= data.length) items.push(field(name, at * block, tableSize, `${(lTable?.length ?? 0).toLocaleString('en-US')} directories`));
        if (boot) items.push({ name: 'Boot catalog', offset: le32(data, boot.at + 0x47) * SECTOR, length: SECTOR, value: bootPlatform ?? '', children: bootFields.length ? bootFields : undefined });
        for (const d of shown.directories) items.push(field(`Directory ${d.path || '/'}`, d.extent * block, d.size, bytesLabel(d.size)));
        for (const e of entries) items.push(field(e.name!, e.offset, e.size, bytesLabel(e.size)));
        for (const e of bootEntries) items.push(field(e.name!, e.offset, e.size, bytesLabel(e.size)));
        items.sort((a, b) => a.offset - b.offset || b.length - a.length);
        const listed = items.filter((f) => f.offset >= (SYSTEM_AREA + list.length) * SECTOR && f.offset + f.length <= data.length);
        fields.push(...listed.slice(0, MOST_FIELDS));
        if (listed.length > MOST_FIELDS) {
            const from = listed[MOST_FIELDS].offset;
            fields.push(field(`${(listed.length - MOST_FIELDS).toLocaleString('en-US')} more directories and files`, from, Math.min(volumeEnd, data.length) - from, 'not listed one by one'));
        }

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

/** A volume descriptor's sector as fields: the primary and supplementary ones named in full. */
function descriptorField(data: Uint8Array, d: Descriptor, block: number): Field {
    const at = d.at;
    if (d.udf)
        return field(
            `UDF: ${d.udf}`,
            at,
            SECTOR,
            { BEA01: 'start', NSR02: 'UDF 1.0x–1.50', NSR03: 'UDF 2.00 and later', TEA01: 'end' }[d.udf] ?? d.udf,
            'UDF’s volume recognition sequence: the disc has UDF beside ISO 9660 (ECMA-167).'
        );
    const kind = d.type === 2 && d.joliet ? `Supplementary volume descriptor (Joliet, level ${d.joliet})` : (VOLUME_KINDS[d.type] ?? `Descriptor of type ${d.type}`);
    const head = [field('Type', at, 1, d.type), field('Identifier', at + 1, 5, 'CD001'), field('Version', at + 6, 1, d.version)];
    if (d.type === 0) {
        const system = String.fromCharCode(...data.subarray(at + 7, at + 39)).replace(/\0+$/, '');
        return {
            name: kind,
            offset: at,
            length: SECTOR,
            value: system,
            children: [
                ...head,
                field('Boot system', at + 7, 32, system),
                ...(system === 'EL TORITO SPECIFICATION' ? [field('Boot catalog', at + 0x47, 4, `sector ${le32(data, at + 0x47).toLocaleString('en-US')}`)] : []),
            ],
        };
    }
    if (d.type !== 1 && d.type !== 2) return { name: kind, offset: at, length: SECTOR, children: head };
    const joliet = !!d.joliet;
    const text = (o: number, n: number) => (joliet ? recordName(data.subarray(at + o, at + o + n), true) : String.fromCharCode(...data.subarray(at + o, at + o + n))).replace(/[\0 ]+$/, '');
    const num = (o: number) => both32(data, at + o).value.toLocaleString('en-US');
    const date = (o: number, name: string) => field(name, at + o, 17, volumeDate(data, at + o) ?? 'not given');
    return {
        name: kind,
        offset: at,
        length: SECTOR,
        value: text(40, 32) || '(no name)',
        children: [
            ...head,
            field('System', at + 8, 32, text(8, 32), 'The system that may use sectors 0 to 15.'),
            field('Volume', at + 40, 32, text(40, 32)),
            field('Volume size', at + 80, 8, `${num(80)} blocks`, 'Both ways: little-endian, then big-endian, as every number here.'),
            ...(d.type === 2 ? [field('Escape sequences', at + 88, 32, joliet ? `Joliet, level ${d.joliet}` : 'none', 'Which character set the names are in.')] : []),
            field('Volume set size', at + 120, 4, both16(data, at + 120).value),
            field('Volume number', at + 124, 4, both16(data, at + 124).value),
            field('Block size', at + 128, 4, block),
            field('Path table size', at + 132, 8, `${num(132)} bytes`),
            field('Path table (L)', at + 140, 4, `sector ${le32(data, at + 140).toLocaleString('en-US')}`),
            field('Optional path table (L)', at + 144, 4, le32(data, at + 144) ? `sector ${le32(data, at + 144).toLocaleString('en-US')}` : 'none'),
            field('Path table (M)', at + 148, 4, `sector ${be32(data, at + 148).toLocaleString('en-US')}`),
            field('Optional path table (M)', at + 152, 4, be32(data, at + 152) ? `sector ${be32(data, at + 152).toLocaleString('en-US')}` : 'none'),
            field('Root directory', at + 156, 34, `sector ${both32(data, at + 158).value.toLocaleString('en-US')}`),
            field('Volume set', at + 190, 128, text(190, 128)),
            field('Publisher', at + 318, 128, text(318, 128)),
            field('Data preparer', at + 446, 128, text(446, 128)),
            field('Application', at + 574, 128, text(574, 128)),
            field('Copyright file', at + 702, 37, text(702, 37)),
            field('Abstract file', at + 739, 37, text(739, 37)),
            field('Bibliographic file', at + 776, 37, text(776, 37)),
            date(813, 'Created'),
            date(830, 'Modified'),
            date(847, 'Expires'),
            date(864, 'Effective'),
            field('File structure version', at + 881, 1, data[at + 881]),
            field('Application use', at + 883, 512, data.subarray(at + 883, at + 1395).every((b) => !b || b === 0x20) ? 'empty' : 'used'),
        ],
    };
}

export default parser;
