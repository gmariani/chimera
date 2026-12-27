import { bytesLabel, field } from '../../core/bytes';
import { dosAttributes, dosDate as dateField, dosTime as timeField } from '../../core/dos-fields';
import { explode } from '../../core/explode';
import { FieldReader, n, plural } from '../../core/field-reader';
import { Budget, checkCount } from '../../core/limits';
import { Listed } from '../../core/listed';
import type { Entry, Field, FormatParser } from '../../core/types';
import { sniffInstallShieldZ } from './sniff';

/**
 * InstallShield 3's archives (.z, and _SETUP.LIB, which holds the installer's own files): what Windows 3.1 and 95
 * installers of 1994 to 1997 unpacked. Red Alert's Counterstrike ships Windows themes in THEMES.Z, and Westwood Chat
 * and its other extras in more. A 59-byte header, zeros to byte 255, each file's data, packed with PKWARE's implode
 * (see core/explode.ts) unless a flag says it's stored, then a table of directories (each a count of its files, the
 * entry's size and a name with a 16-bit length) and a table of files (each its directory, sizes, where it is, its date
 * and attributes, and a name with an 8-bit length), listed directory by directory.
 *
 * InstallShield never published the format. This follows unshieldv3 (Wolfgang Frisch, from Veit Kannegieser's "stix"):
 * https://github.com/wfr/unshieldv3. What it leaves unnamed is read from Counterstrike's nine archives: the files'
 * data always starts at the byte the header gives at 0x21 (255), and the 32 bits after a file's date are 0x20 or 0,
 * as DOS's file attributes are. The fields' terms are unshieldv3's names; the ones it calls u1 to u6 are its own unknowns.
 */

const HEADER = 59;
const DIRECTORY = 6;
const FILE = 30;
/** Flag: stored as it is, not packed. */
const STORED = 0x10;

/** A DOS date (low 16 bits) and time (high 16), as InstallShield stores them. */
function dosDate(v: number): string {
    const [d, t] = [v & 0xffff, v >>> 16];
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${1980 + (d >> 9)}-${pad((d >> 5) & 15)}-${pad(d & 31)} ${pad(t >> 11)}:${pad((t >> 5) & 63)}:${pad((t & 31) * 2)}`;
}

/** A date and time in 4 bytes, the date first. */
const dateAndTime = (r: FieldReader, name: string, note: string) =>
    r.group(
        name,
        'datetime',
        () => {
            const v = r.u32At(r.at);
            dateField(r, 'low 16 bits');
            timeField(r, 'high 16 bits');
            return dosDate(v);
        },
        note
    );

interface ArchivedFile {
    name: string;
    path: string;
    directory: number;
    size: number;
    packed: number;
    at: number;
    flags: number;
    split: number;
    entry: number;
}

const parser: FormatParser = {
    parse(data) {
        if (!sniffInstallShieldZ(data)) throw new Error("This isn't an InstallShield 3 archive: it doesn't start with 13 5D 65 8C 3A 01 02 00.");
        if (data.length < HEADER) throw new Error(`This InstallShield 3 archive is cut short: it's ${bytesLabel(data.length)}, too short for its ${HEADER}-byte header.`);
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const u8 = (at: number) => data[at];
        const u16 = (at: number) => view.getUint16(at, true);
        const u32 = (at: number) => view.getUint32(at, true);
        const latin1 = (at: number, length: number) => new TextDecoder('latin1').decode(data.subarray(at, at + length));
        const warnings: string[] = [];

        const spans = u16(10);
        const fileCount = u16(12);
        const date = u32(14);
        const archiveSize = u32(18);
        const unpackedSize = u32(22);
        const [disks, disk] = [u8(30), u8(31)];
        const dataStart = u32(33);
        const [dirsAt, dirsSize, dirCount, filesAt, filesSize] = [u32(41), u32(45), u16(49), u32(51), u32(55)];

        if (archiveSize !== data.length) warnings.push(`The header says the archive is ${bytesLabel(archiveSize)}, but it's ${bytesLabel(data.length)}.`);
        if (dirsAt < HEADER || dirsAt + dirsSize > data.length)
            throw new Error(`The directory table is said to be at ${dirsAt.toLocaleString('en-US')}, ${bytesLabel(dirsSize)} long, which isn't inside the archive (${bytesLabel(data.length)}).`);
        if (filesAt < HEADER || filesAt + filesSize > data.length)
            throw new Error(`The file table is said to be at ${filesAt.toLocaleString('en-US')}, ${bytesLabel(filesSize)} long, which isn't inside the archive (${bytesLabel(data.length)}).`);
        checkCount(dirCount, DIRECTORY, dirsSize, 'Directories');
        checkCount(fileCount, FILE + 1, filesSize, 'Files');

        const r = new FieldReader(data, 0);
        r.push(field('Signature', 0, 4, '13 5D 65 8C', 'What makes it an InstallShield 3 archive.', 'signature1'));
        r.push(field('Second signature', 4, 4, '3A 01 02 00', 'The same in every InstallShield 3 archive.', 'signature2'));
        r.at = 8;
        r.u16('Not known', 'u1', { note: 'What it’s for isn’t known.' });
        r.yes('One of a set', 'is_multivolume', 2, 'Whether it goes on in more archives, one per disk.');
        r.u16('Files', 'file_count', { note: 'How many files it holds.' });
        dateAndTime(r, 'Made', 'When the archive was made.');
        r.u32('Archive’s size', 'compressed_size', { note: 'How big this file is.', show: bytesLabel });
        r.u32('Unpacked size', 'uncompressed_size', { note: 'How big all its files are together, unpacked.', show: bytesLabel });
        r.u32('Not known', 'u2', { note: 'What it’s for isn’t known.' });
        r.u8('Disks in the set', 'volume_total', { note: 'Given on the first disk only: 0 on the others.' });
        r.u8('Disk’s number', 'volume_number', { note: 'Which of the set this is, from 1.' });
        r.u8('Not known', 'u3', { note: 'What it’s for isn’t known.' });
        r.u32('Files’ data starts at', 'split_begin_address', { note: 'Where the first file’s data is, in bytes from the archive’s start.' });
        r.u32('Split file ends at', 'split_end_address', { note: 'In a set: where a file carried over from the disk before ends.' });
        r.u32('Directory table at', 'toc_address', { note: 'Where the list of folders is, in bytes from the archive’s start.' });
        r.u32('Directory table’s size', 'u4', { note: 'How many bytes the list of folders takes.', show: bytesLabel });
        r.u16('Directories', 'dir_count', { note: 'How many folders it has, the top one included.' });
        r.u32('File table at', 'u5', { note: 'Where the list of files is: right after the folders.' });
        r.u32('File table’s size', 'u6', { note: 'How many bytes the list of files takes.', show: bytesLabel });
        const fields: Field[] = [{ ...field('Header', 0, HEADER, plural(fileCount, 'file'), 'What’s in the archive, and where its two lists are.', 'Header'), children: r.fields }];

        // The directories.
        const dirs: { name: string; files: number }[] = [];
        const dirFields = new Listed('More directories', 'Directory');
        let at = dirsAt;
        const dirsEnd = dirsAt + dirsSize;
        for (let i = 0; i < dirCount; i++) {
            if (at + DIRECTORY > dirsEnd) {
                warnings.push(`The directory table ends after ${i} of its ${dirCount} directories.`);
                break;
            }
            const [files, size, length] = [u16(at), u16(at + 2), u16(at + 4)];
            if (size < DIRECTORY + length || at + size > dirsEnd) {
                warnings.push(
                    `Directory ${i + 1}'s entry is said to be ${size} bytes, which ${size < DIRECTORY + length ? `doesn't hold its ${length}-character name` : 'runs past the end of the table'}.`
                );
                break;
            }
            const name = latin1(at + 6, length);
            dirs.push({ name, files });
            const from = at;
            dirFields.add(field(name || '(top)', from, size, plural(files, 'file'), 'A folder, and how many of the files listed next are in it.', 'Directory'), () => {
                const q = new FieldReader(data, from);
                q.u16('Files', 'file_count', { note: 'How many files it has: they’re listed folder by folder.' });
                q.u16('Entry’s size', 'chunk_size', { note: 'Where the next folder’s entry starts.', show: bytesLabel });
                q.u16('Name’s size', 'length of name', { note: 'How many bytes the name takes. None: the files go where the installer is told.', show: bytesLabel });
                if (length) q.push(field('Name', q.at, length, name, 'The folder, under the one the installer unpacks to.', 'name', name));
                q.at += length;
                q.bytes('Not known', undefined, from + size - q.at, 'Zeros in every archive seen.');
                return q.fields;
            });
            at += size;
        }
        if (at < dirsEnd) dirFields.fields.push(field('Not known', at, dirsEnd - at, bytesLabel(dirsEnd - at), 'After the last folder, or what can’t be read of them.'));
        fields.push({ ...field('Directory table', dirsAt, dirsSize, `${n(dirs.length)} director${dirs.length === 1 ? 'y' : 'ies'}`, 'The folders its files go in.'), children: dirFields.fields });
        if (at < dirsEnd) warnings.push(`The directory table has ${bytesLabel(dirsEnd - at)} after its last directory.`);
        if (filesAt !== dirsEnd) warnings.push(`The file table is said to be at ${filesAt.toLocaleString('en-US')}, but the directory table ends at ${dirsEnd.toLocaleString('en-US')}.`);
        const listedCount = dirs.reduce((sum, d) => sum + d.files, 0);
        if (listedCount !== fileCount)
            warnings.push(`The directories list ${listedCount.toLocaleString('en-US')} files between them, but the header says there are ${fileCount.toLocaleString('en-US')}.`);

        // The files, directory by directory.
        const listed: ArchivedFile[] = [];
        const fileFields = new Listed('More files', 'File');
        const filesEnd = filesAt + filesSize;
        const dirOf = dirs.flatMap((d, i) => Array<number>(d.files).fill(i));
        at = filesAt;
        for (let i = 0; i < fileCount; i++) {
            if (at + FILE > filesEnd) {
                warnings.push(`The file table ends after ${i} of its ${fileCount} files.`);
                break;
            }
            const directory = u16(at + 1);
            const [size, packed, offset, entry] = [u32(at + 3), u32(at + 7), u32(at + 11), u16(at + 23)];
            const [flags, split, length] = [u8(at + 25), u8(at + 26), u8(at + 29)];
            if (entry < FILE + length || at + entry > filesEnd) {
                warnings.push(`File ${i + 1}'s entry is said to be ${entry} bytes, which ${entry < FILE + length ? `doesn't hold its ${length}-character name` : 'runs past the end of the table'}.`);
                break;
            }
            const name = latin1(at + FILE, length);
            const folder = dirs[directory]?.name;
            const path = folder ? `${folder}\\${name}` : name;
            if (directory >= dirs.length) warnings.push(`${name} is said to be in directory ${directory}, but there are only ${dirs.length}.`);
            else if (dirOf[i] !== undefined && dirOf[i] !== directory)
                warnings.push(`${name} is listed with directory ${dirOf[i]} ("${dirs[dirOf[i]].name}"), but says it's in directory ${directory}.`);
            if (/[\\/]|^\.\.?$/.test(name) || !name)
                warnings.push(`File ${i + 1}'s name, "${name}", ${name ? 'isn’t a plain file name: saved as it says, it could land outside the folder it’s saved to' : 'is empty'}.`);
            listed.push({ name, path, directory, size, packed, at: offset, flags, split, entry: i });
            const from = at;
            fileFields.add(field(path, from, entry, bytesLabel(size), 'A file: where its data is, and how it’s packed.', 'File'), () => {
                const q = new FieldReader(data, from);
                q.u8('Last disk', 'volume_end', { note: 'In a set: the disk its data ends on.' });
                q.u16('Directory', 'index', { note: 'Which folder of the list above it’s in, from 0.', show: (v) => (dirs[v] ? `${v}: ${dirs[v].name || '(top)'}` : n(v)) });
                q.u32('Size', 'uncompressed_size', { note: 'How big it is once unpacked.', show: bytesLabel });
                q.u32('Packed size', 'compressed_size', { note: 'How many bytes it takes here.', show: bytesLabel });
                q.u32('Starts at', 'offset', { note: 'Where its data is, in bytes from the archive’s start.' });
                dateAndTime(q, 'Changed', 'When the file was last changed.');
                q.bits('Attributes', 'u2', 4, dosAttributes([0, 1, 2, 3, 4, 5].map((bit) => `bit ${bit}`)), 'As MS-DOS keeps them.');
                q.u16('Entry’s size', 'chunk_size', { note: 'Where the next file’s entry starts.', show: bytesLabel });
                q.bits(
                    'Flags',
                    'attrib',
                    1,
                    [
                        [0, 1, 'Read-only', 'READONLY'],
                        [1, 1, 'Hidden', 'HIDDEN'],
                        [2, 1, 'System', 'SYSTEM'],
                        [4, 1, 'Stored as it is', 'UNCOMPRESSED', 'Not packed: its data here is the file itself.'],
                        [5, 1, 'To be backed up', 'ARCHIVE'],
                    ],
                    flags & STORED ? 'Stored as it is, not packed.' : 'Packed with PKWARE’s implode, as no bit says it isn’t.'
                );
                q.yes('Goes on', 'is_split', 1, 'Whether the rest of it is in the next disk’s archive.');
                q.u8('Not known', 'u3', { note: 'What it’s for isn’t known.' });
                q.u8('First disk', 'volume_start', { note: 'In a set: the disk its data starts on.' });
                q.u8('Name’s size', 'length of name', { note: 'How many bytes the name takes.', show: bytesLabel });
                if (length) q.push(field('Name', q.at, length, name, 'The file’s name, without its folder.', 'name', name));
                q.at += length;
                q.bytes('Not known', undefined, from + entry - q.at, 'Zeros, or numbers that may be a program’s version.');
                return q.fields;
            });
            at += entry;
        }
        if (at < filesEnd) fileFields.fields.push(field('Not known', at, filesEnd - at, bytesLabel(filesEnd - at), 'After the last file, or what can’t be read of them.'));
        fields.push({ ...field('File table', filesAt, filesSize, plural(listed.length, 'file'), 'Every file, folder by folder.'), children: fileFields.fields });
        if (at < filesEnd) warnings.push(`The file table has ${bytesLabel(filesEnd - at)} after its last file.`);

        // Each file's data: unpacked, and where it lies, to find overlaps and bytes nothing points to.
        const entries: Entry[] = [];
        const budget = new Budget('The unpacked files');
        let unpackedTotal = 0;
        for (const f of listed) {
            const meta: Record<string, string> = { Folder: dirs[f.directory]?.name ?? '', Packed: bytesLabel(f.packed) };
            if (f.at + f.packed > data.length) {
                warnings.push(`${f.path} is said to be at ${f.at.toLocaleString('en-US')}, ${bytesLabel(f.packed)} long, past the end of the archive.`);
                continue;
            }
            const packed = data.subarray(f.at, f.at + f.packed);
            unpackedTotal += f.size;
            let unpacked: Uint8Array | null = null;
            if (f.split) warnings.push(`${f.path} carries on into the next disk's archive, which isn't read with this one: it's offered packed, as it is here.`);
            else if (f.flags & STORED) {
                unpacked = packed;
                if (f.packed !== f.size) warnings.push(`${f.path} is stored as it is, but its sizes differ: ${bytesLabel(f.packed)} here, ${bytesLabel(f.size)} unpacked.`);
            } else {
                try {
                    const r = explode(packed, f.size);
                    budget.take(r.data.length);
                    unpacked = r.data;
                    if (r.data.length !== f.size) warnings.push(`${f.path} unpacks to ${bytesLabel(r.data.length)}, but its entry says ${bytesLabel(f.size)}.`);
                    if (r.used < f.packed) warnings.push(`${f.path}'s packed data ends ${bytesLabel(f.packed - r.used)} before the space its entry gives it.`);
                } catch (e) {
                    if (e instanceof Error && e.name === 'TooBig') throw e;
                    warnings.push(`${f.path} can't be unpacked: ${e instanceof Error ? e.message : e} It's offered packed, as it is here.`);
                }
            }
            entries.push({
                name: unpacked ? f.name : `${f.name}.packed`,
                label: unpacked ? f.name : `${f.name} (packed)`,
                offset: f.at,
                // What it is once taken out; Packed says what it takes here.
                size: (unpacked ?? packed).length,
                data: unpacked ?? packed,
                meta: unpacked ? meta : { ...meta, Note: 'Not unpacked' },
            });
        }
        if (unpackedTotal !== unpackedSize && listed.length === fileCount)
            warnings.push(`The header says the files come to ${bytesLabel(unpackedSize)} unpacked, but their entries add up to ${bytesLabel(unpackedTotal)}.`);

        // The header's padding, the files' data in order, and the gaps between.
        const spansData = listed.filter((f) => f.at + f.packed <= data.length).sort((a, b) => a.at - b.at);
        const dataFields = new Listed('More files');
        const dataFrom = Math.max(HEADER, Math.min(spansData[0]?.at ?? dirsAt, dirsAt));
        let stray = 0;
        const gap = (from: number, to: number, what: string) => {
            if (to <= from) return;
            const zeros = data.subarray(from, to).every((v) => v === 0);
            if (!zeros) stray += to - from;
            const f = field(zeros ? 'Padding' : 'Not pointed to', from, to - from, bytesLabel(to - from), zeros ? what : 'No file in the list has its data here.');
            if (from < dataFrom) fields.push(f);
            else dataFields.add(f, () => []);
        };
        gap(HEADER, dataFrom, 'Zeros, to where the files’ data starts.');
        if (spansData.length && spansData[0].at !== dataStart)
            warnings.push(`The header says the files' data starts at ${dataStart.toLocaleString('en-US')}, but the first file is at ${spansData[0].at.toLocaleString('en-US')}.`);
        let covered = dataFrom;
        for (const f of spansData) {
            if (f.at < covered) warnings.push(`${f.path}'s data overlaps the file before it.`);
            else gap(covered, f.at, 'Zeros between files.');
            if (f.at >= HEADER)
                dataFields.add(
                    field(
                        f.path,
                        f.at,
                        f.packed,
                        bytesLabel(f.packed),
                        f.flags & STORED ? 'The file, stored as it is.' : `The file, packed with PKWARE’s implode: ${bytesLabel(f.size)} once unpacked.`
                    ),
                    () => []
                );
            else warnings.push(`${f.path}'s data is said to start at ${f.at}, inside the header.`);
            covered = Math.max(covered, f.at + f.packed);
        }
        if (covered > dirsAt) warnings.push('The files’ data runs into the directory table.');
        else gap(covered, dirsAt, 'Zeros before the directory table.');
        if (stray) warnings.push(`${bytesLabel(stray)} between the files aren't part of any of them.`);
        const dataSize = Math.min(covered, dirsAt) - dataFrom;
        if (dataFields.fields.length) fields.push({ ...field('File data', dataFrom, dataSize, bytesLabel(dataSize), 'The files themselves, one after another.'), children: dataFields.fields });
        fields.sort((a, b) => a.offset - b.offset);

        const end = Math.max(dirsEnd, filesEnd);
        return {
            title: 'InstallShield 3 archive',
            summary: [
                [
                    'Files',
                    `${entries.length.toLocaleString('en-US')}${
                        dirs.some((d) => d.name)
                            ? ` in ${dirs
                                  .filter((d) => d.name)
                                  .map((d) => d.name)
                                  .join(', ')}`
                            : ''
                    }`,
                ],
                ['Size', `${bytesLabel(unpackedTotal)} unpacked, ${bytesLabel(data.length)} packed`],
                ['Made', dosDate(date)],
                ...(spans ? [['Disk', `${disk}${disks ? ` of ${disks}` : ''}`] as [string, string]] : []),
            ],
            fields,
            entries,
            end,
            warnings,
        };
    },
};

export default parser;
