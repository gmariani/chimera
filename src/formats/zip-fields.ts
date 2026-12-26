import { bytesLabel, field, fileTime, hex } from '../core/bytes';
import { crc32 } from '../core/crc32';
import { type BitPart, FieldReader, glimpse, h, n, plural, quoted, type Shown } from '../core/field-reader';
import type { Field } from '../core/types';
import { dosText } from './westwood/dune2-text';

/**
 * A ZIP archive's records, field by field, in the names of PKWARE's APPNOTE.TXT (6.3.10, section 4.3), and the extra
 * fields in them: PKWARE's own (4.5) and others' as Info-ZIP's extrafld.txt gives them (Unix's and extended times, owners,
 * security descriptors, names in UTF-8), WinZip's AES (https://www.winzip.com/en/support/aes-encryption/) and Android's
 * alignment (its zipalign and apksigner write it: an alignment, then zeros). What Android signs an app with is the APK
 * signing block, between the files and the directory (https://source.android.com/docs/security/features/apksigning/v2, and
 * v3; the IDs of its other parts are in apksig's source, Apache 2.0, facts only).
 */

export const LOCAL = 0x04034b50;
export const CENTRAL = 0x02014b50;
export const END = 0x06054b50;
export const END64 = 0x06064b50;
export const LOCATOR = 0x07064b50;
export const DESCRIPTOR = 0x08074b50;
export const DIGITAL_SIGNATURE = 0x05054b50;

export const METHODS: Record<number, string> = {
    0: 'stored',
    1: 'shrunk',
    2: 'reduced (1)',
    3: 'reduced (2)',
    4: 'reduced (3)',
    5: 'reduced (4)',
    6: 'imploded',
    7: 'tokenized',
    8: 'Deflate',
    9: 'Deflate64',
    10: 'PKWARE DCL implode',
    12: 'bzip2',
    14: 'LZMA',
    16: 'IBM z/OS CMPSC',
    18: 'IBM TERSE',
    19: 'IBM LZ77',
    20: 'Zstandard (old number)',
    91: 'ZEE-encrypted',
    93: 'Zstandard',
    94: 'MP3',
    95: 'xz',
    96: 'JPEG',
    97: 'WavPack',
    98: 'PPMd',
    99: 'AES-encrypted',
};
export const methodName = (method: number) => METHODS[method] ?? `method ${method}`;

export const HOSTS: Record<number, string> = {
    0: 'MS-DOS or Windows (FAT)',
    1: 'Amiga',
    2: 'OpenVMS',
    3: 'Unix',
    4: 'VM/CMS',
    5: 'Atari ST',
    6: 'OS/2 (HPFS)',
    7: 'Macintosh',
    8: 'Z-System',
    9: 'CP/M',
    10: 'Windows (NTFS)',
    11: 'MVS',
    12: 'VSE',
    13: 'Acorn RISC OS',
    14: 'VFAT',
    15: 'alternate MVS',
    16: 'BeOS',
    17: 'Tandem',
    18: 'OS/400',
    19: 'macOS',
};
const hostName = (host: number) => HOSTS[host] ?? `system ${host}`;

/** Versions of the specification that brought something a reader has to know (4.4.3.2). */
const VERSIONS: Record<number, string> = {
    10: 'the first',
    11: 'volume labels',
    20: 'folders, Deflate, passwords',
    21: 'Deflate64',
    25: 'DCL implode',
    27: 'patches',
    45: 'ZIP64',
    46: 'bzip2',
    50: 'DES, 3DES, RC2, RC4',
    51: 'AES',
    52: 'corrected RC2',
    61: 'certificates without OAEP',
    62: 'an encrypted directory',
    63: 'LZMA, PPMd, Blowfish, Twofish',
};
const version = (v: number) => `${Math.floor((v & 255) / 10)}.${(v & 255) % 10}`;

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const pad = (v: number) => String(v).padStart(2, '0');

/** Unix permissions as `ls` writes them: "-rwxr-xr-x". */
const KINDS: Record<number, [letter: string, words: string]> = {
    1: ['p', 'A pipe'],
    2: ['c', 'A character device'],
    4: ['d', 'A folder'],
    6: ['b', 'A block device'],
    8: ['-', 'A file'],
    10: ['l', 'A symbolic link'],
    12: ['s', 'A socket'],
};
export const isLink = (host: number, attributes: number) => (host === 3 || host === 19) && attributes >>> 28 === 10;
function modeText(mode: number): string {
    const bits = Array.from('rwxrwxrwx', (c, i) => (mode & (0x100 >> i) ? c : '-'));
    if (mode & 0x800) bits[2] = bits[2] === 'x' ? 's' : 'S';
    if (mode & 0x400) bits[5] = bits[5] === 'x' ? 's' : 'S';
    if (mode & 0x200) bits[8] = bits[8] === 'x' ? 't' : 'T';
    return (KINDS[mode >>> 12]?.[0] ?? '?') + bits.join('');
}
const MODE_BITS: [number, string, string][] = [
    [11, 'Runs as its owner', 'S_ISUID'],
    [10, 'Runs as its group', 'S_ISGID'],
    [9, 'Only owners delete in it', 'S_ISVTX'],
    [8, 'Owner can read', 'S_IRUSR'],
    [7, 'Owner can write', 'S_IWUSR'],
    [6, 'Owner can run', 'S_IXUSR'],
    [5, 'Group can read', 'S_IRGRP'],
    [4, 'Group can write', 'S_IWGRP'],
    [3, 'Group can run', 'S_IXGRP'],
    [2, 'Others can read', 'S_IROTH'],
    [1, 'Others can write', 'S_IWOTH'],
    [0, 'Others can run', 'S_IXOTH'],
];
/** A Unix mode's bits, its lowest at bit `at` of the number they're in. */
const modeParts = (at: number): BitPart[] => [
    [at + 12, 4, 'Kind', 'S_IFMT', 'What it is on the disk.', (v) => KINDS[v]?.[1] ?? (v ? `Unknown (${v})` : 'Not given')],
    ...MODE_BITS.map(([bit, name, term]): BitPart => [at + bit, 1, name, term]),
];

/** Reads a record's fields, none of them past `end`. */
export class ZipReader extends FieldReader {
    constructor(
        data: Uint8Array,
        at: number,
        public end: number
    ) {
        super(data, at);
    }
    get room(): number {
        return Math.max(0, this.end - this.at);
    }
    /** 64 bits, as a number: exact to 2⁵³, past any file. */
    u64(name: string, term: string, { note, show }: Shown = {}): number {
        const v = this.u32At(this.at) + this.u32At(this.at + 4) * 2 ** 32;
        this.push(field(name, this.at, 8, show ? show(v) : n(v), note, term, v));
        this.at += 8;
        return v;
    }
    signature(term: string, letters: string, note: string): void {
        this.u32('Signature', term, { note, show: () => `“PK” ${letters}` });
    }
    text(name: string, term: string, size: number, utf8: boolean, note: string): string {
        size = Math.min(size, this.room);
        if (!size) return '';
        const bytes = this.data.subarray(this.at, this.at + size);
        const text = utf8 ? new TextDecoder().decode(bytes) : dosText(bytes);
        this.push(field(name, this.at, size, glimpse(text, 300), note, term, text.slice(0, 1000)));
        this.at += size;
        return text;
    }
    /** What's left, up to `end`. */
    rest(name: string, term: string | undefined, note: string): void {
        if (this.room) this.bytes(name, term, this.room, note);
    }
    size(name: string, term: string, note: string): number {
        return this.u32(name, term, { note: `${note} 0xFFFFFFFF when it’s in the ZIP64 extra field.`, show: (v) => (v === 0xffffffff ? 'In the ZIP64 extra field' : bytesLabel(v)) });
    }
    /** Seconds since 1970, signed. */
    unixTime(name: string, term: string, note: string): void {
        const v = this.i32At(this.at);
        this.push(field(name, this.at, 4, `${new Date(v * 1000).toISOString().slice(0, 19).replace('T', ' ')} UTC`, `${note} In seconds since 1970, in UTC.`, term, v));
        this.at += 4;
    }
    fileTime(name: string, term: string, note: string): void {
        const [low, high] = [this.u32At(this.at), this.u32At(this.at + 4)];
        this.push(field(name, this.at, 8, fileTime(low, high) ?? 'Not given', `${note} In 100-nanosecond steps from 1601, in UTC.`, term, `0x${hex(high)}${hex(low)}`));
        this.at += 8;
    }
}

function versionNeeded(r: ZipReader): void {
    r.u16('Version needed', 'version needed to extract', {
        note: 'The first version of the ZIP specification with everything this file uses, times 10. A program older than that is to leave the file alone.',
        show: (v) => `${version(v)}${VERSIONS[v & 255] ? ` (${VERSIONS[v & 255]})` : ''}${v >>> 8 ? `, on ${hostName(v >>> 8)}` : ''}`,
    });
}

function flagParts(method: number): BitPart[] {
    const compressor: BitPart[] =
        method === 6
            ? [
                  [1, 1, 'Dictionary', 'Bit 1', 'How far back a repeat can reach.', { 0: '4 KB', 1: '8 KB' }],
                  [2, 1, 'Shannon-Fano trees', 'Bit 2', 'How many sets of codes the data uses.', { 0: '2', 1: '3' }],
              ]
            : method === 8 || method === 9
              ? [
                    [
                        1,
                        2,
                        'How hard it was compressed',
                        'Bits 1 and 2',
                        'What the compressor was asked for. Nothing needs it to unpack the file.',
                        { 0: 'Normal', 1: 'Maximum', 2: 'Fast', 3: 'Super fast' },
                    ],
                ]
              : method === 14
                ? [[1, 1, 'Has an end marker', 'Bit 1', 'The LZMA data says where it ends.']]
                : [[1, 2, 'Compressor’s own', 'Bits 1 and 2', 'Means something only for some ways of compressing.']];
    return [
        [0, 1, 'Encrypted', 'Bit 0', 'The data needs a password or a key.'],
        ...compressor,
        [3, 1, 'Sizes after the data', 'Bit 3', 'The CRC and sizes weren’t known when the header was written: they’re 0 there, and in a data descriptor after the data.'],
        [4, 1, 'Enhanced deflating', 'Bit 4', 'Reserved for a better Deflate.'],
        [5, 1, 'A patch', 'Bit 5', 'The data isn’t a file, but what to change in one.'],
        [6, 1, 'Strong encryption', 'Bit 6', 'Encrypted with a modern cipher, as PKWARE does it.'],
        [7, 4, 'Unused', 'Bits 7 to 10', 'Nothing uses them.'],
        [11, 1, 'Name in UTF-8', 'Bit 11 (EFS)', 'The name and comment are in UTF-8. When it isn’t set, they’re in code page 437, or whatever the computer used.'],
        [12, 1, 'Enhanced compression', 'Bit 12', 'Reserved by PKWARE.'],
        [13, 1, 'Header masked', 'Bit 13', 'The directory is encrypted, and this header’s values are hidden.'],
        [14, 1, 'Alternate streams', 'Bit 14', 'Reserved by PKWARE.'],
        [15, 1, 'Reserved', 'Bit 15', 'Reserved by PKWARE.'],
    ];
}

/** The fields the directory and a file's own header share, from the flags to the sizes. */
function common(r: ZipReader, inDirectory: boolean): void {
    const method = r.u16At(r.at + 2);
    const flags = r.bits('Flags', 'general purpose bit flag', 2, flagParts(method), 'What’s special about the file: each bit is one thing.', (v) => {
        const set = [
            v & 1 ? (v & 0x40 ? 'Strongly encrypted' : 'Encrypted') : '',
            v & 8 ? 'Sizes after the data' : '',
            v & 0x20 ? 'A patch' : '',
            v & 0x800 ? 'Name in UTF-8' : '',
            v & 0x2000 ? 'Header masked' : '',
        ].filter(Boolean);
        return set.join(', ') || 'None that matter to a reader';
    });
    r.u16('Compression', 'compression method', { note: 'How the data is packed. Stored means it isn’t.', show: (v) => methodName(v) });
    r.bits(
        'Time',
        'last mod file time',
        2,
        [
            [11, 5, 'Hour', 'bits 11 to 15', 'From 0 to 23.'],
            [5, 6, 'Minute', 'bits 5 to 10', 'From 0 to 59.'],
            [0, 5, 'Second', 'bits 0 to 4', 'Kept in steps of 2 seconds.', (v) => String(v * 2)],
        ],
        'When the file was last changed, as MS-DOS keeps it: local time, wherever that was, in steps of 2 seconds.',
        (v) => `${pad(v >>> 11)}:${pad((v >>> 5) & 63)}:${pad((v & 31) * 2)}`
    );
    r.bits(
        'Date',
        'last mod file date',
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
    const later = !inDirectory && !!(flags & 8);
    r.u32('CRC-32', 'crc-32', {
        note: 'A checksum of the file unpacked, to tell whether it came out right.',
        show: (v) => (later && !v ? 'In the descriptor after the data' : h(v, 8)),
    });
    const sizes = later && !r.u32At(r.at) && !r.u32At(r.at + 4);
    if (sizes) {
        r.u32('Packed size', 'compressed size', { note: 'How many bytes the data takes in the archive.', show: () => 'In the descriptor after the data' });
        r.u32('Size', 'uncompressed size', { note: 'How big the file is unpacked.', show: () => 'In the descriptor after the data' });
    } else {
        r.size('Packed size', 'compressed size', 'How many bytes the data takes in the archive, any encryption’s included.');
        r.size('Size', 'uncompressed size', 'How big the file is unpacked.');
    }
}

const NAME_NOTE = 'The file’s name and the folders it’s in, with “/” between them. A name ending in “/” is a folder.';

/** A file's own header, from `at`; `end` is where the bytes there are to read end. */
export function localHeader(data: Uint8Array, at: number, end: number): Field[] {
    const r = new ZipReader(data, at, end);
    r.signature('local file header signature', '3 4', 'Every file starts with these: “PK”, for Phil Katz, who made the format, then 3 and 4.');
    versionNeeded(r);
    const utf8 = !!(r.u16At(r.at) & 0x800);
    const [packed, size] = [r.u32At(at + 18), r.u32At(at + 22)];
    common(r, false);
    const length = r.u16('Name’s length', 'file name length', { note: 'How many bytes the name takes.', show: bytesLabel });
    const extra = r.u16('Extra fields’ length', 'extra field length', { note: 'How many bytes the extra fields take.', show: bytesLabel });
    const nameAt = r.at;
    r.text('Name', 'file name', length, utf8, NAME_NOTE);
    extraFields(r, extra, { local: true, packed, size, offset: 0, disk: 0, nameAt, nameLength: length });
    return r.fields;
}

/** A file's entry in the directory. */
export function centralHeader(data: Uint8Array, at: number, end: number): Field[] {
    const r = new ZipReader(data, at, end);
    r.signature('central file header signature', '1 2', 'Every entry in the directory starts with these.');
    const host = r.u8At(at + 5);
    r.bits(
        'Made by',
        'version made by',
        2,
        [
            [0, 8, 'ZIP version', 'lower byte', 'The version of the ZIP specification the program that made it knows, times 10.', version],
            [8, 8, 'System', 'upper byte', 'What system the attributes below are for.', hostName],
        ],
        'What made the entry: a version of the ZIP specification, and the system whose file attributes it keeps.',
        (v) => `${hostName(v >>> 8)}, ZIP ${version(v)}`
    );
    versionNeeded(r);
    const utf8 = !!(r.u16At(r.at) & 0x800);
    const [packed, size, offset, disk] = [r.u32At(at + 20), r.u32At(at + 24), r.u32At(at + 42), r.u16At(at + 34)];
    common(r, true);
    const length = r.u16('Name’s length', 'file name length', { note: 'How many bytes the name takes.', show: bytesLabel });
    const extra = r.u16('Extra fields’ length', 'extra field length', { note: 'How many bytes the extra fields take.', show: bytesLabel });
    const commentLength = r.u16('Comment’s length', 'file comment length', { note: 'How many bytes the file’s comment takes.', show: bytesLabel });
    r.u16('Disk', 'disk number start', { note: 'Which part of the archive the file starts in, from 0, when it’s split into several. 0xFFFF when it’s in the ZIP64 extra field.' });
    r.bits(
        'Internal attributes',
        'internal file attributes',
        2,
        [
            [0, 1, 'Looks like text', 'Bit 0', 'The program that packed it took it for text. Only a hint.'],
            [1, 1, 'Has record lengths', 'Bit 1', 'Each record in it starts with its length, as mainframes write them.'],
            [2, 1, 'Reserved', 'Bit 2', 'Reserved by PKWARE.'],
        ],
        'About what’s in the file.',
        (v) => (v & 1 ? 'Text' : 'Binary, or not said')
    );
    const unix = host === 3 || host === 19;
    r.bits(
        'Attributes',
        'external file attributes',
        4,
        [
            [0, 1, 'Read-only', 'FILE_ATTRIBUTE_READONLY', 'Not to be changed.'],
            [1, 1, 'Hidden', 'FILE_ATTRIBUTE_HIDDEN', 'Left out when files are listed.'],
            [2, 1, 'System', 'FILE_ATTRIBUTE_SYSTEM', 'Part of the system itself.'],
            [3, 1, 'Volume label', 'bit 3', 'Not a file, but a disk’s name.'],
            [4, 1, 'Folder', 'FILE_ATTRIBUTE_DIRECTORY', 'A folder, not a file.'],
            [5, 1, 'To be backed up', 'FILE_ATTRIBUTE_ARCHIVE', 'Changed since the last backup.'],
            ...(unix ? modeParts(16) : []),
        ],
        unix
            ? 'What the file is and who can use it: Unix’s mode in the top 16 bits, and MS-DOS’s attributes in the lowest 8.'
            : 'The file’s attributes, as the system it was made on keeps them: MS-DOS’s and Windows’ are in the lowest 8 bits.',
        (v) => {
            const dos = ['Read-only', 'hidden', 'system', 'volume label', 'folder', 'archive'].filter((_, i) => v & (1 << i)).join(', ');
            return unix && v >>> 16 ? modeText(v >>> 16) : dos ? dos[0].toUpperCase() + dos.slice(1) : v ? h(v, 8) : 'None';
        }
    );
    r.u32('File’s place', 'relative offset of local header', {
        note: 'Where the file’s own header is, in bytes from the archive’s start. 0xFFFFFFFF when it’s in the ZIP64 extra field.',
        show: (v) => (v === 0xffffffff ? 'In the ZIP64 extra field' : n(v)),
    });
    const nameAt = r.at;
    r.text('Name', 'file name', length, utf8, NAME_NOTE);
    extraFields(r, extra, { local: false, packed, size, offset, disk, nameAt, nameLength: length });
    r.text('Comment', 'file comment', commentLength, utf8, 'A comment about the file, for people.');
    return r.fields;
}

/** The CRC and sizes after a file's data: `signed` when they start with a signature, `wide` when the sizes are 64-bit. */
export function descriptor(data: Uint8Array, at: number, signed: boolean, wide: boolean): Field[] {
    const r = new ZipReader(data, at, data.length);
    if (signed) r.signature('data descriptor signature', '7 8', 'Marks a data descriptor. It wasn’t in the first specifications, and some programs leave it out.');
    r.u32('CRC-32', 'crc-32', { note: 'A checksum of the file unpacked.', hex: true });
    for (const [name, term, note] of [
        ['Packed size', 'compressed size', 'How many bytes the data before this takes.'],
        ['Size', 'uncompressed size', 'How big the file is unpacked.'],
    ])
        if (wide) r.u64(name, term, { note: `${note} 8 bytes, as the archive is ZIP64.`, show: bytesLabel });
        else r.u32(name, term, { note, show: bytesLabel });
    return r.fields;
}

export function endRecord(data: Uint8Array, at: number, end: number): Field[] {
    const r = new ZipReader(data, at, end);
    const big = ' 0xFFFF when the ZIP64 end record has it.';
    r.signature('end of central dir signature', '5 6', 'Marks the end record. Programs look for it from the end of the file backward, and find everything else from it.');
    r.u16('This disk', 'number of this disk', { note: `Which part this is, from 0, of an archive split into several.${big}` });
    r.u16('Directory’s disk', 'number of the disk with the start of the central directory', { note: `Which part the directory starts in.${big}` });
    r.u16('Files on this disk', 'total number of entries in the central directory on this disk', { note: `How many of the directory’s entries are in this part.${big}` });
    r.u16('Files', 'total number of entries in the central directory', { note: `How many entries the directory has: files, and folders kept by themselves.${big}` });
    r.size('Directory’s size', 'size of the central directory', 'How many bytes the directory takes.');
    r.u32('Directory’s place', 'offset of start of central directory with respect to the starting disk number', {
        note: 'Where the directory starts, in bytes from the archive’s start. 0xFFFFFFFF when the ZIP64 end record has it.',
        show: (v) => (v === 0xffffffff ? 'In the ZIP64 end record' : n(v)),
    });
    const length = r.u16('Comment’s length', '.ZIP file comment length', { note: 'How many bytes the archive’s comment takes: it’s the last thing in the file.', show: bytesLabel });
    r.text('Comment', '.ZIP file comment', length, false, 'A comment about the archive, for people.');
    return r.fields;
}

export function locator64(data: Uint8Array, at: number): Field[] {
    const r = new ZipReader(data, at, at + 20);
    r.signature('zip64 end of central dir locator signature', '6 7', 'Marks the locator, always right before the end record.');
    r.u32('Record’s disk', 'number of the disk with the start of the zip64 end of central directory', { note: 'Which part the ZIP64 end record is in, from 0.' });
    r.u64('Record’s place', 'relative offset of the zip64 end of central directory record', { note: 'Where the ZIP64 end record starts, in bytes from the archive’s start.' });
    r.u32('Disks', 'total number of disks', { note: 'How many parts the archive is in.' });
    return r.fields;
}

export function endRecord64(data: Uint8Array, at: number, end: number): Field[] {
    const r = new ZipReader(data, at, end);
    r.signature('zip64 end of central dir signature', '6 6', 'Marks the ZIP64 end record.');
    r.u64('Record’s size', 'size of zip64 end of central directory record', { note: 'How many bytes follow in this record.', show: bytesLabel });
    r.bits('Made by', 'version made by', 2, [
        [0, 8, 'ZIP version', 'lower byte', 'The version of the ZIP specification the program knows, times 10.', version],
        [8, 8, 'System', 'upper byte', 'The system it was made on.', hostName],
    ], 'What made the archive.', (v) => `${hostName(v >>> 8)}, ZIP ${version(v)}`); // prettier-ignore
    versionNeeded(r);
    r.u32('This disk', 'number of this disk', { note: 'Which part this is, from 0, of an archive split into several.' });
    r.u32('Directory’s disk', 'number of the disk with the start of the central directory', { note: 'Which part the directory starts in.' });
    r.u64('Files on this disk', 'total number of entries in the central directory on this disk', { note: 'How many of the directory’s entries are in this part.' });
    r.u64('Files', 'total number of entries in the central directory', { note: 'How many entries the directory has.' });
    r.u64('Directory’s size', 'size of the central directory', { note: 'How many bytes the directory takes.', show: bytesLabel });
    r.u64('Directory’s place', 'offset of start of central directory with respect to the starting disk number', { note: 'Where the directory starts, in bytes from the archive’s start.' });
    r.rest('Extensible data', 'zip64 extensible data sector', 'Room for more, each part with its own ID and size. Used when the directory is encrypted.');
    return r.fields;
}

/** The signature of a directory's entries, right after them (4.3.13), up to `end`. */
export function digitalSignature(data: Uint8Array, at: number, end: number): Field[] {
    const r = new ZipReader(data, at, end);
    r.signature('header signature', '5 5', 'Marks a digital signature.');
    r.u16('Signature’s size', 'size of data', { note: 'How many bytes the signature takes.', show: bytesLabel });
    r.rest('Signature', 'signature data', 'The signature, of the directory’s entries.');
    return r.fields;
}

export const STRENGTHS: Record<number, string> = { 1: 'AES-128', 2: 'AES-192', 3: 'AES-256' };
const CIPHERS: Record<number, string> = {
    0x6601: 'DES',
    0x6602: 'RC2 (old)',
    0x6603: '3DES, 168-bit',
    0x6609: '3DES, 112-bit',
    0x660e: 'AES-128',
    0x660f: 'AES-192',
    0x6610: 'AES-256',
    0x6702: 'RC2',
    0x6720: 'Blowfish',
    0x6721: 'Twofish',
    0x6801: 'RC4',
    0xffff: 'Unknown',
};

/** What an encrypted or LZMA file's data starts and ends with, and the data between. */
export function dataFields(data: Uint8Array, at: number, end: number, item: { flags: number; method: number; aes: number }): Field[] {
    const r = new ZipReader(data, at, end);
    let what = item.method ? `The file, packed: ${methodName(item.method)}.` : 'The file as it is: it isn’t packed.';
    let trailer = 0;
    if (item.aes && r.room >= item.aes * 4 + 16) {
        r.bytes('Salt', 'Salt value', 4 + item.aes * 4, 'Random bytes mixed into the password, so that the same password gives each file its own key.');
        r.bytes('Password check', 'Password verification value', 2, 'Two bytes worked out from the password: a wrong one is told by them, all but once in 65,536.');
        trailer = 10;
        what = 'The file, packed, then encrypted.';
    } else if (item.flags & 0x40) {
        strongHeader(r);
        what = 'The file, packed, then encrypted.';
    } else if (item.flags & 1 && r.room >= 12) {
        r.bytes(
            'Encryption header',
            'encryption header',
            12,
            'Eleven random bytes and one of the CRC or the time, encrypted: they start the cipher off, and tell a wrong password. PKWARE’s old cipher can be broken when part of a file is known.'
        );
        what = 'The file, packed, then encrypted.';
    } else if (item.method === 14 && r.room >= 9) {
        r.u16('LZMA version', 'LZMA Version Information', { note: 'The version of the LZMA SDK that packed it.', show: (v) => `${v & 255}.${v >>> 8}` });
        const size = r.u16('Properties’ size', 'LZMA Properties Size', { note: 'How many bytes the properties take: 5.', show: bytesLabel });
        if (size === 5) {
            r.u8('Properties', 'LZMA Properties Data', {
                note: 'How the codes are worked out: literal context bits (lc), literal position bits (lp) and position bits (pb), as (pb × 5 + lp) × 9 + lc.',
                show: (v) => `lc ${v % 9}, lp ${Math.floor(v / 9) % 5}, pb ${Math.floor(v / 45)}`,
            });
            r.u32('Dictionary', 'LZMA Properties Data', { note: 'How far back a repeat can reach.', show: bytesLabel });
        } else r.bytes('Properties', 'LZMA Properties Data', Math.min(size, r.room), 'How the codes are worked out.');
    }
    if (r.room > trailer) r.bytes('File’s data', 'file data', r.room - trailer, what);
    if (trailer) r.bytes('Authentication code', 'Authentication code', trailer, 'A checksum only the password’s holder can make (HMAC-SHA1, cut to 10 bytes): it shows the data hasn’t been changed.');
    return r.fields;
}

function strongHeader(r: ZipReader): void {
    const iv = r.u16At(r.at);
    const rest = r.u32At(r.at + 2 + iv);
    const size = 2 + iv + 4 + rest;
    if (size > r.room || rest < 10) return;
    const whole = r.end;
    r.group('Decryption header', 'Decryption Header', () => {
        r.end = r.at + size;
        r.u16('Starting vector’s size', 'IVSize', { note: 'How many bytes the starting vector takes.', show: bytesLabel });
        r.bytes('Starting vector', 'IVData', iv, 'Random bytes the cipher starts from.');
        r.u32('Rest’s size', 'Size', { note: 'How many bytes of this header follow.', show: bytesLabel });
        r.u16('Layout', 'Format', { note: 'Always 3.' });
        const cipher = cipherFields(r);
        r.rest('Keys and checks', 'ErdSize, ErdData, Reserved1, Reserved2, VSize, VData, VCRC32', 'Random data the file’s key is made from, and what tells a wrong password.');
        return cipher;
    }, 'What’s needed to decrypt the file, but the password.'); // prettier-ignore
    r.end = whole;
}

function cipherFields(r: ZipReader): string {
    const id = r.pick('Cipher', 'AlgID', 2, CIPHERS, 'How the data is encrypted.');
    r.u16('Key’s length', 'Bitlen', { note: 'How many bits the key has.' });
    r.pick('Opened with', 'Flags', 2, { 1: 'A password', 2: 'A certificate', 3: 'A password or a certificate' }, 'What’s needed to decrypt it.');
    return CIPHERS[id] ?? h(id, 4);
}

/** What the header around the extra fields says, which some of them depend on. */
interface Around {
    local: boolean;
    packed: number;
    size: number;
    offset: number;
    disk: number;
    nameAt: number;
    nameLength: number;
}

/** An extra field: its name, its name in the specification, what it's for, and its parts. */
type Extra = [name: string, term: string, note: string, read?: (r: ZipReader, around: Around) => string | void];

const unixId = (r: ZipReader, name: string, term: string, note: string) => r.u16(name, term, { note });

const EXTRAS: Record<number, Extra> = {
    0x0001: ['ZIP64 sizes', 'Zip64 Extended Information Extra Field', 'The sizes and places too big for the header’s 32 bits: only those the header has as 0xFFFFFFFF.', (r, a) => {
        const show = bytesLabel;
        const wanted = [a.size, a.packed, a.offset].some((v) => v === 0xffffffff) || a.disk === 0xffff;
        // Some programs write both sizes in a file's own header though they fit there.
        const both = a.local && !wanted;
        if ((a.size === 0xffffffff || both) && r.room >= 8) r.u64('Size', 'Original Size', { note: 'How big the file is unpacked.', show });
        if ((a.packed === 0xffffffff || both) && r.room >= 8) r.u64('Packed size', 'Compressed Size', { note: 'How many bytes the data takes in the archive.', show });
        if (a.offset === 0xffffffff && r.room >= 8) r.u64('File’s place', 'Relative Header Offset', { note: 'Where the file’s own header is, in bytes from the archive’s start.' });
        if (a.disk === 0xffff && r.room >= 4) r.u32('Disk', 'Disk Start Number', { note: 'Which part of the archive the file starts in.' });
        r.rest('More', undefined, 'Bytes the header has no use for: it gives these values itself.');
    }],
    0x0007: ['Authenticity', 'AV Info', 'PKZIP’s authenticity verification, which said who made the archive.'],
    0x0009: ['OS/2 attributes', 'OS/2 Extra Field', 'The file’s extended attributes on OS/2 (its icon, its type), packed.', (r) => {
        r.u32('Size', 'BSize', { note: 'How big they are unpacked.', show: bytesLabel });
        if (r.room >= 6) {
            r.u16('Compression', 'CType', { note: 'How they’re packed, by the same numbers as files.', show: methodName });
            r.u32('CRC-32', 'EACRC', { note: 'A checksum of them unpacked.', hex: true });
        }
        r.rest('Attributes', '(var)', 'The attributes, packed.');
    }],
    0x000a: ['Windows times', 'NTFS Extra Field', 'The file’s times as Windows keeps them, finer than MS-DOS’s and in UTC.', (r) => {
        r.u32('Reserved', 'Reserved', { note: 'Always 0.' });
        let modified = '';
        while (r.room >= 4) {
            const tag = r.u16('Attribute', 'Tag1', { note: 'What follows: 1 for the times, the only kind there is.', show: (v) => (v === 1 ? 'Times' : n(v)) });
            const size = Math.min(r.u16('Attribute’s size', 'Size1', { note: 'How many bytes it takes.', show: bytesLabel }), r.room);
            if (tag === 1 && size >= 24) {
                modified = fileTime(r.u32At(r.at), r.u32At(r.at + 4)) ?? '';
                r.fileTime('Modified', 'Mtime', 'When the file was last changed.');
                r.fileTime('Opened', 'Atime', 'When it was last read.');
                r.fileTime('Created', 'Ctime', 'When it was made.');
                if (size > 24) r.bytes('More', '(var)', size - 24, 'More than the three times.');
            } else r.bytes('Attribute’s data', '(var)', size, 'In a layout that isn’t described.');
        }
        return modified;
    }],
    0x000c: ['OpenVMS attributes', 'OpenVMS Extra Field', 'The file’s attributes on OpenVMS.', (r) => {
        r.u32('CRC-32', 'CRC', { note: 'A checksum of the rest of this extra field.', hex: true });
        r.rest('Attributes', 'Tag1, Size1, (var)', 'Each with its tag and size, as OpenVMS numbers them.');
    }],
    0x000d: ['Unix', 'UNIX Extra Field', 'The file’s times and owner on Unix, as PKZIP writes them.', (r) => {
        if (r.room < 12) return;
        r.unixTime('Opened', 'Atime', 'When the file was last read.');
        r.unixTime('Modified', 'Mtime', 'When it was last changed.');
        unixId(r, 'Owner', 'Uid', 'The number of the user it belongs to.');
        unixId(r, 'Group', 'Gid', 'The number of the group it belongs to.');
        r.rest('Link or device', '(var)', 'For a link, the name of what it leads to; for a device, its numbers.');
    }],
    0x000f: ['Patch', 'PATCH Descriptor Extra Field', 'What file the patch is for: its size and CRC before and after.', (r) => {
        if (r.room < 22) return;
        r.u16('Version', 'Version', { note: 'The version of this description.' });
        r.u32('What to do', 'Flags', { note: 'Whether to add, delete or patch, and what to do when the file isn’t as expected.', hex: true });
        r.u32('Old size', 'OldSize', { note: 'How big the file to patch is.', show: bytesLabel });
        r.u32('Old CRC-32', 'OldCRC', { note: 'A checksum of the file to patch.', hex: true });
        r.u32('New size', 'NewSize', { note: 'How big the patched file is.', show: bytesLabel });
        r.u32('New CRC-32', 'NewCRC', { note: 'A checksum of the patched file.', hex: true });
    }],
    0x0014: ['Certificates', 'PKCS#7 Store for X.509 Certificates', 'The certificates the archive’s files are signed with.'],
    0x0015: ['File’s signature', 'X.509 Certificate ID and Signature for individual file', 'Which certificate signed the file, and the signature.'],
    0x0016: ['Directory’s signature', 'X.509 Certificate ID and Signature for central directory', 'Which certificate signed the directory.'],
    0x0017: ['Strong encryption', 'Strong Encryption Header', 'How the file is encrypted.', (r) => {
        if (r.room < 8) return;
        r.u16('Layout', 'Format', { note: 'Always 2.' });
        const cipher = cipherFields(r);
        r.rest('Certificates', 'CertData', 'What certificates open it.');
        return cipher;
    }],
    0x0018: ['Record management', 'Record Management Controls', 'Attributes for keeping records.'],
    0x0019: ['Recipients’ certificates', 'PKCS#7 Encryption Recipient Certificate List', 'Whose certificates open the file.'],
    0x0021: ['Policy key', 'Policy Decryption Key Record Extra Field', 'A key an organization can open the file with.'],
    0x0022: ['Key provider', 'Key Provider Record Extra Field', 'Where the file’s key comes from.'],
    0x0023: ['Policy key’s data', 'Policy Key Data Record Record Extra Field', 'More about an organization’s key.'],
    0x0065: ['Mainframe attributes', 'IBM S/390 (Z390), AS/400 (I400) attributes', 'The file’s attributes on an IBM mainframe or AS/400.'],
    0x07c8: ['Macintosh (old)', 'Macintosh', 'The file’s Mac attributes, as Info-ZIP first wrote them.'],
    0x1986: ['Pixar USD padding', 'Pixar USD header ID', 'Zeros that put the data at a multiple of 64 bytes, for USD scenes (.usdz).'],
    0x2605: ['Macintosh (ZipIt)', 'ZipIt Macintosh Extra Field (long)', 'The file’s Mac name, type and creator.', (r) => zipIt(r, true)],
    0x2705: ['Macintosh (ZipIt)', 'ZipIt Macintosh Extra Field (short, for files)', 'The file’s Mac type and creator.', (r) => zipIt(r, false)],
    0x2805: ['Macintosh folder (ZipIt)', 'ZipIt Macintosh Extra Field (short, for directories)', 'How the folder is shown.'],
    0x334d: ['Macintosh', 'Info-ZIP Macintosh', 'The file’s Mac attributes and its resource fork’s size.'],
    0x4154: ['Tandem', 'Tandem', 'The file’s attributes on a Tandem computer.'],
    0x4341: ['Acorn', 'Acorn/SparkFS', 'The file’s type and attributes on RISC OS.'],
    0x4453: ['Windows permissions', 'Windows NT security descriptor (binary ACL)', 'Who can use the file on Windows, packed.', (r) => {
        if (r.room < 4) return;
        r.u32('Size', 'BSize', { note: 'How big the security descriptor is unpacked.', show: bytesLabel });
        if (r.room >= 7) {
            r.u8('Version', 'Version', { note: 'Always 0.' });
            r.u16('Compression', 'CType', { note: 'How it’s packed, by the same numbers as files.', show: methodName });
            r.u32('CRC-32', 'EACRC', { note: 'A checksum of it unpacked.', hex: true });
        }
        r.rest('Security descriptor', '(var.)', 'The owner, group and access list, packed.');
    }],
    0x4704: ['VM/CMS', 'VM/CMS', 'The file’s attributes on VM/CMS.'],
    0x470f: ['MVS', 'MVS', 'The file’s attributes on MVS.'],
    0x4b46: ['MD5', 'FWKCS MD5 Extra Field', 'The MD5 of the file unpacked.', (r) => {
        if (r.room < 19) return;
        r.fixed('Mark', 'Preface', 3, 'Always “MD5”.');
        const sum = Array.from(r.data.subarray(r.at, r.at + 16), (v) => hex(v, 2)).join('');
        r.push(field('MD5', r.at, 16, sum, 'A checksum of the file unpacked.', '128_bit MD5 hash'));
        r.at += 16;
    }],
    0x4c41: ['OS/2 access list', 'OS/2 access control list (text ACL)', 'Who can use the file on OS/2, packed.'],
    0x4d49: ['OpenVMS (Info-ZIP)', 'Info-ZIP OpenVMS', 'The file’s attributes on OpenVMS.'],
    0x4f4c: ['Original place (Xceed)', 'Xceed original location extra field', 'Where the file was.'],
    0x5356: ['AOS/VS', 'AOS/VS (ACL)', 'The file’s attributes on AOS/VS.'],
    0x5455: ['Times', 'Extended Timestamp Extra Field', 'The file’s times as Unix keeps them, to the second and in UTC.', (r, a) => {
        const flags = r.bits('Which times', 'Flags', 1, [
            [0, 1, 'Modified', 'bit 0', 'When it was last changed.'],
            [1, 1, 'Opened', 'bit 1', 'When it was last read.'],
            [2, 1, 'Created', 'bit 2', 'When it was made.'],
        ], a.local ? 'Which times follow.' : 'Which times the file’s own header has. Only the first is repeated here.'); // prettier-ignore
        const modified = flags & 1 && r.room >= 4 ? new Date(r.i32At(r.at) * 1000).toISOString().slice(0, 19).replace('T', ' ') + ' UTC' : '';
        if (flags & 1 && r.room >= 4) r.unixTime('Modified', 'ModTime', 'When the file was last changed.');
        if (flags & 2 && r.room >= 4) r.unixTime('Opened', 'AcTime', 'When it was last read.');
        if (flags & 4 && r.room >= 4) r.unixTime('Created', 'CrTime', 'When it was made.');
        return modified;
    }],
    0x554e: ['Name in Unicode (Xceed)', 'Xceed unicode extra field', 'The file’s name in Unicode.'],
    0x5855: ['Unix (old)', 'Info-ZIP Unix Extra Field (type 1)', 'The file’s times, and in its own header its owner, as Info-ZIP wrote them until 1996.', (r) => {
        if (r.room < 8) return;
        r.unixTime('Opened', 'AcTime', 'When the file was last read.');
        r.unixTime('Modified', 'ModTime', 'When it was last changed.');
        if (r.room >= 4) {
            unixId(r, 'Owner', 'UID', 'The number of the user it belongs to.');
            unixId(r, 'Group', 'GID', 'The number of the group it belongs to.');
        }
    }],
    0x6375: ['Comment in UTF-8', 'Info-ZIP Unicode Comment Extra Field', 'The file’s comment again, in UTF-8.', (r) => unicode(r, 'Comment', 'ComCRC32', 'UnicodeCom')],
    0x6542: ['BeOS attributes', 'BeOS/BeBox', 'The file’s attributes on BeOS.'],
    0x7075: ['Name in UTF-8', 'Info-ZIP Unicode Path Extra Field', 'The file’s name again, in UTF-8.', (r, a) => {
        const same = r.u32At(r.at + 1) === crc32(r.data.subarray(a.nameAt, a.nameAt + a.nameLength));
        const name = unicode(r, 'Name', 'NameCRC32', 'UnicodeName');
        return same ? name : `${name} (not used: the header’s name has changed since)`;
    }],
    0x7441: ['AtheOS attributes', 'AtheOS/Syllable', 'The file’s attributes on AtheOS.'],
    0x756e: ['Unix (ASi)', 'ASi Unix Extra Field', 'The file’s mode, owner and what it links to on Unix.', (r) => {
        if (r.room < 14) return;
        r.u32('CRC-32', 'CRC', { note: 'A checksum of the rest of this extra field.', hex: true });
        const mode = r.bits('Mode', 'Mode', 2, modeParts(0), 'What the file is and who can use it.', modeText);
        r.u32('Link’s size or device', 'SizDev', { note: 'For a link, how long the name it leads to is; for a device, its numbers.' });
        unixId(r, 'Owner', 'UID', 'The number of the user it belongs to.');
        unixId(r, 'Group', 'GID', 'The number of the group it belongs to.');
        if (r.room) r.text('Leads to', '(var.)', r.room, true, 'What the link leads to.');
        return modeText(mode);
    }],
    0x7855: ['Unix owner (old)', 'Info-ZIP Unix Extra Field (type 2)', 'Who the file belongs to on Unix. Empty in the directory: the file’s own header has it.', (r) => {
        if (r.room < 4) return;
        unixId(r, 'Owner', 'UID', 'The number of the user it belongs to.');
        unixId(r, 'Group', 'GID', 'The number of the group it belongs to.');
    }],
    0x7875: ['Unix owner', 'Info-ZIP New Unix Extra Field', 'Who the file belongs to on Unix, by number.', (r) => {
        if (!r.room) return;
        r.u8('Version', 'Version', { note: 'Always 1.' });
        const ids: string[] = [];
        for (const [what, term] of [['Owner', 'UID'], ['Group', 'GID']]) {
            if (!r.room) break;
            const size = Math.min(r.u8(`${what}’s size`, `${term}Size`, { note: 'How many bytes the number takes.', show: bytesLabel }), r.room);
            let v = 0;
            for (let i = size; i--;) v = v * 256 + r.u8At(r.at + i);
            if (size) r.push(field(what, r.at, size, n(v), `The number of the ${what === 'Owner' ? 'user' : 'group'} it belongs to. 0 is root, the administrator.`, term, v));
            r.at += size;
            ids.push(`${what.toLowerCase()} ${n(v)}`);
        }
        return ids.join(', ').replace(/^o/, 'O');
    }],
    0x9101: ['ZEE encryption', 'Visware LLC ZIP Extractor Encryption (ZEE)', 'How ZIP Extractor encrypted the file.'],
    0x9901: ['AES encryption', 'AES extra data field', 'How the file is encrypted, as WinZip does it.', (r) => {
        if (r.room < 7) return;
        r.pick('Version', 'Integer version number specific to the zip vendor', 2, { 1: 'AE-1', 2: 'AE-2' }, 'AE-2 leaves the CRC at 0, as it can give away what a very small file says.');
        r.fixed('Vendor', '2-character vendor ID', 2, 'Always “AE”.');
        const strength = r.pick('Strength', 'Integer mode value indicating AES encryption strength', 1, STRENGTHS, 'How long the key is.');
        r.u16('Compression', 'The actual compression method used to compress the file', { note: 'How the file was packed before it was encrypted.', show: methodName });
        return STRENGTHS[strength];
    }],
    0xa11e: ['Alignment (Apache)', 'Data Stream Alignment (Apache Commons-Compress)', 'Zeros that put the data at a round place, so it can be used without being copied.', (r) => {
        if (r.room < 2) return;
        r.bits('Alignment', 'alignment', 2, [
            [0, 15, 'Multiple of', 'lower 15 bits', 'The data starts at a multiple of this many bytes.'],
            [15, 1, 'Can be repacked', 'Bit 15', 'Whether it may be compressed another way.'],
        ], 'What the data’s place is a multiple of.', (v) => bytesLabel(v & 0x7fff)); // prettier-ignore
        r.rest('Padding', '0x00', 'Zeros.');
    }],
    0xa220: ['Room to grow', 'Microsoft Open Packaging Growth Hint', 'Room left so the header can be made longer in place.', (r) => {
        if (r.room < 4) return;
        r.u16('Mark', 'Sig', { note: 'Always 0xA028.', hex: true });
        r.u16('Room at first', 'PadVal', { note: 'How much room was left.', show: bytesLabel });
        r.rest('Room', 'Padding', 'Zeros.');
    }],
    0xcafe: ['Java archive marker', 'Java JAR file Extra Field Header ID', 'Empty. On the first file, it marks the archive as a Java .jar.'],
    0xd935: ['Alignment (Android)', 'Android ZIP Alignment Extra Field', 'Zeros that put the data at a round place, so Android can use it without unpacking or copying it.', (r) => {
        if (r.room < 2) return;
        r.u16('Alignment', 'alignment', { note: 'The data starts at a multiple of this many bytes.', show: bytesLabel });
        r.rest('Padding', 'padding', 'Zeros.');
    }],
}; // prettier-ignore

function unicode(r: ZipReader, name: string, crc: string, term: string): string {
    if (r.room < 5) return '';
    r.u8('Version', 'Version', { note: 'Always 1.' });
    r.u32(`${name}’s CRC-32`, crc, { note: `A checksum of the ${name.toLowerCase()} in the header. If that was changed since, this one is out of date, and isn’t used.`, hex: true });
    return r.text(name, term, r.room, true, `The ${name.toLowerCase()}, in UTF-8.`);
}

function zipIt(r: ZipReader, long: boolean): string | void {
    if (r.room < 4) return;
    r.fixed('Mark', 'extra-field signature', 4, 'Always “ZPIT”.');
    if (long && r.room) {
        const size = Math.min(r.u8('Name’s length', 'FnLen', { note: 'How many bytes the name takes.', show: bytesLabel }), r.room);
        if (size) r.fixed('Name', 'FileName', size, 'The file’s whole name on the Mac.');
    }
    if (r.room < 8) return;
    const type = r.fixed('Type', 'FileType', 4, 'What kind of file it is on the Mac: four letters.');
    r.fixed('Creator', 'Creator', 4, 'The program it belongs to on the Mac: four letters.');
    if (r.room >= 2) r.bytes('Finder’s flags', 'fdFlags', 2, 'How the Finder shows it. Big-endian.');
    return quoted(type);
}

/** The extra fields in the `length` bytes at `r.at`. */
function extraFields(r: ZipReader, length: number, around: Around): void {
    length = Math.min(length, r.room);
    if (!length) return;
    const whole = r.end;
    const to = r.at + length;
    r.group('Extra fields', 'extra field', () => {
        const names: string[] = [];
        while (to - r.at >= 4) {
            const id = r.u16At(r.at);
            const size = r.u16At(r.at + 2);
            // Android's old zipalign pads with zeros, and other tools leave less than a field: it isn't one.
            if (4 + size > to - r.at || (!id && !size)) break;
            const [name, term, note, read] = EXTRAS[id] ?? ['Unknown extra field', undefined, 'Not one the specifications name: some program’s own.'];
            names.push(EXTRAS[id] ? name : h(id, 4));
            r.end = r.at + 4 + size;
            r.group(name, term ?? h(id, 4), () => {
                r.u16('ID', 'Header ID', { note: 'What kind of extra field it is.', hex: true });
                r.u16('Size', 'Data Size', { note: 'How many bytes follow in it.', show: bytesLabel });
                const value = read?.(r, around);
                r.rest('Data', '(var)', read ? 'More than it’s meant to have.' : 'In a layout that isn’t broken down here.');
                return value || bytesLabel(size);
            }, note);
        }
        r.end = to;
        const zeros = r.data.subarray(r.at, to).every((v) => !v);
        r.rest(zeros ? 'Padding' : 'Not an extra field', undefined, zeros ? 'Zeros, as Android’s zipalign adds to put a file’s data at a round place.' : 'Bytes that don’t make an extra field: it needs an ID, a size and that many bytes.');
        return names.length > 4 ? `${names.slice(0, 4).join(', ')}…` : names.join(', ') || bytesLabel(length);
    }, 'More about the file than the header has room for. Each has an ID and a size, so programs can pass over those they don’t know.'); // prettier-ignore
    r.end = whole;
}

// ---- Android's signing block --------------------------------------------------------------------------------------------

const BLOCK_IDS: Record<number, [name: string, note: string]> = {
    0x7109871a: ['Signature (version 2)', 'Signs the whole file, for Android 7 and later.'],
    0xf05368c0: ['Signature (version 3)', 'Signs the whole file, for Android 9 and later. It can prove that a new key follows an old one.'],
    0x1b93ad61: ['Signature (version 3.1)', 'As version 3, for Android 13 and later.'],
    0x42726577: ['Padding', 'Zeros that make the block a multiple of 4,096 bytes.'],
    0x2b09189e: ['Source stamp (version 1)', 'Says which store or tool the app came through.'],
    0x6dff800d: ['Source stamp (version 2)', 'Says which store or tool the app came through.'],
    0x504b4453: ['Dependencies', 'Which libraries the app was built with, encrypted for Google Play.'],
};
const ALGORITHMS: Record<number, string> = {
    0x0101: 'RSA-PSS with SHA-256',
    0x0102: 'RSA-PSS with SHA-512',
    0x0103: 'RSA (PKCS #1 v1.5) with SHA-256',
    0x0104: 'RSA (PKCS #1 v1.5) with SHA-512',
    0x0201: 'ECDSA with SHA-256',
    0x0202: 'ECDSA with SHA-512',
    0x0301: 'DSA with SHA-256',
    0x0421: 'RSA (PKCS #1 v1.5) with SHA-256, for fs-verity',
    0x0423: 'ECDSA with SHA-256, for fs-verity',
    0x0425: 'DSA with SHA-256, for fs-verity',
};
const ATTRIBUTES: Record<number, string> = {
    0x3ba06f8c: 'Proof that this key follows an older one',
    0xbeeff00d: 'It’s signed with a later version too, so a file without that has been tampered with',
    0x559f8b02: 'The first Android version the new key is for',
    0xc2a6b3ba: 'The new key is for an unreleased Android',
};
const SCHEMES: Record<number, string> = { 0x7109871a: '2', 0xf05368c0: '3', 0x1b93ad61: '3.1' };

export interface SigningBlock {
    at: number;
    fields: Field[];
    /** The versions of the signatures in it. */
    schemes: string[];
    certificates: { at: number; data: Uint8Array }[];
}

/** The APK signing block that ends at `end` (where the directory starts), or null when there's none. */
export function signingBlock(data: Uint8Array, end: number): SigningBlock | null {
    const magic = 'APK Sig Block 42';
    if (end < 32 || end > data.length || !Array.from(magic).every((c, i) => data[end - 16 + i] === c.charCodeAt(0))) return null;
    const r = new ZipReader(data, end - 24, end);
    const size = r.u32At(end - 24) + r.u32At(end - 20) * 2 ** 32;
    const at = end - size - 8;
    if (size < 24 || at < 0 || r.u32At(at) + r.u32At(at + 4) * 2 ** 32 !== size) return null;
    r.at = at;
    const out: SigningBlock = { at, fields: r.fields, schemes: [], certificates: [] };
    r.u64('Block’s size', 'size of block', { note: 'How many bytes follow in the block.', show: bytesLabel });
    r.end = end - 24;
    while (r.room >= 12) {
        const length = r.u32At(r.at) + r.u32At(r.at + 4) * 2 ** 32;
        if (length < 4 || length > r.room - 8) break;
        const id = r.u32At(r.at + 8);
        const [name, note] = BLOCK_IDS[id] ?? ['Unknown part', 'Not one Android’s documentation names. Android passes over it.'];
        const to = r.at + 8 + length;
        r.end = to;
        r.group(name, `ID-value pair ${h(id, 8)}`, () => {
            r.u64('Part’s size', 'length of the pair', { note: 'How many bytes follow in this part.', show: bytesLabel });
            r.u32('ID', 'ID', { note: 'What the part is.', hex: true });
            if (SCHEMES[id]) {
                out.schemes.push(SCHEMES[id]);
                sequence(r, 'Signers', 'sequence of signer', 'Who signed it: each has to be the same on every update.', 'Signer', 'signer', 'What this signer signed, the signatures, and the key to check them with.', () => signer(r, SCHEMES[id] !== '2', out));
            }
            r.rest('Value', 'value', 'The part’s data.');
            return bytesLabel(length - 4);
        }, note); // prettier-ignore
        r.end = end - 24;
    }
    r.rest('Not a part', undefined, 'Bytes that don’t make a part: it needs a size, an ID and that many bytes.');
    r.end = end;
    r.u64('Block’s size again', 'size of block', { note: 'The same as at the start, so the block can be read from its end.', show: bytesLabel });
    r.fixed('Mark', 'magic', 16, 'Always “APK Sig Block 42”.');
    return out;
}

/** Something after its length in 32 bits: `read` reads it, and nothing past it. */
function prefixed(r: ZipReader, name: string, term: string, note: string, read: () => string | void): void {
    if (r.room < 4) return;
    const outer = r.end;
    const length = r.u32At(r.at);
    if (length > r.room - 4) {
        r.rest(name, term, `${note} Its length runs past what it’s in.`);
        return;
    }
    r.end = r.at + 4 + length;
    r.group(name, term, () => {
        r.u32('Length', 'length', { note: 'How many bytes follow.', show: bytesLabel });
        const value = read();
        r.rest('Rest', undefined, 'More than it’s meant to have.');
        return value || bytesLabel(length);
    }, note); // prettier-ignore
    r.end = outer;
}

function sequence(r: ZipReader, name: string, term: string, note: string, one: string, oneTerm: string, oneNote: string, read: (i: number) => string | void): void {
    prefixed(r, name, term, note, () => {
        let i = 0;
        for (; r.room >= 4 && i < 50; i++) prefixed(r, `${one} ${i + 1}`, oneTerm, oneNote, () => read(i));
        return n(i);
    });
}

function signer(r: ZipReader, third: boolean, out: SigningBlock): string {
    const before = out.certificates.length;
    const algorithm = () => r.u32('Algorithm', 'signature algorithm ID', { note: 'How it’s signed, and with that how the file is summed up.', show: (v) => ALGORITHMS[v] ?? h(v, 8) });
    const sdks = (note: string) => {
        if (!third || r.room < 8) return;
        r.u32('From Android API', 'minSDK', { note: `The first version of Android this signer is for, by API level.${note}` });
        r.u32('To Android API', 'maxSDK', { note: `The last version it’s for.${note}`, show: (v) => (v === 0x7fffffff ? 'Any later one' : n(v)) });
    };
    prefixed(r, 'What’s signed', 'signed data', 'The part the signatures are made over: it holds the file’s digests, so changing the file breaks them.', () => {
        sequence(r, 'Digests', 'sequence of digests', 'Checksums of the whole file but this block, one for each algorithm.', 'Digest', 'digest', 'The checksum that goes with one way of signing.', () => {
            if (r.room < 8) return;
            const id = algorithm();
            prefixed(r, 'Digest', 'digest', 'The checksum: of the checksums of each megabyte.', () => r.bytes('Bytes', 'digest', r.room, 'The checksum.'));
            return ALGORITHMS[id];
        });
        sequence(r, 'Certificates', 'sequence of X.509 certificates', 'The signer’s certificate, and any it was issued under.', 'Certificate', 'X.509 certificate', 'One certificate: a key, and whose it is.', () => {
            out.certificates.push({ at: r.at, data: r.data.slice(r.at, r.end) });
            r.bytes('Certificate', 'X.509 certificate (ASN.1 DER form)', r.room, 'Who signed it. It’s under Contents, where its parts are read.');
        });
        sdks('');
        sequence(r, 'More attributes', 'sequence of additional attributes', 'More the signer says, such as proof that a new key follows an old one.', 'Attribute', 'additional attribute', 'One thing more, with its ID.', () => {
            if (r.room < 4) return;
            const id = r.u32('ID', 'ID', { note: 'What it says.', hex: true });
            r.rest('Value', 'value', 'Its data.');
            return ATTRIBUTES[id] ?? h(id, 8);
        });
        // apksigner writes 4 zeros more here in version 2, which the documentation doesn't mention.
        if (r.room && r.data.subarray(r.at, r.end).every((v) => !v)) r.bytes('Zeros', undefined, r.room, 'Android’s own signing tool leaves these.');
    }); // prettier-ignore
    sdks(' The same as in what’s signed.');
    sequence(
        r,
        'Signatures',
        'sequence of signatures',
        'What’s signed, signed with the signer’s key, once for each algorithm.',
        'Signature',
        'signature',
        'One signature, and how it was made.',
        () => {
            if (r.room < 8) return;
            const id = algorithm();
            prefixed(r, 'Signature', 'signature over signed data', 'The signature.', () => r.bytes('Bytes', 'signature', r.room, 'The signature.'));
            return ALGORITHMS[id];
        }
    );
    prefixed(r, 'Public key', 'public key', 'The signer’s key, the same as in the certificate.', () =>
        r.bytes('Key', 'SubjectPublicKeyInfo, ASN.1 DER form', r.room, 'The key the signatures are checked with.')
    );
    return plural(out.certificates.length - before, 'certificate');
}
