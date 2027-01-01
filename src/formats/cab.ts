import { Bytes, bytesLabel, dosDateTime, field, fillGaps, hex } from '../core/bytes';
import { dosAttributes, dosDate, dosTime } from '../core/dos-fields';
import { deflateFields } from '../core/deflate-steps';
import { type BitPart, FieldReader, h, n } from '../core/field-reader';
import { inflate } from '../core/inflate';
import { MAX_BYTES } from '../core/limits';
import { Listed, type Room } from '../core/listed';
import { Lzx, type LzxBlock } from '../core/lzx';
import { Quantum } from '../core/quantum';
import { stepBudget } from '../core/steps';
import type { Entry, Field, FormatParser, TableRow } from '../core/types';
import { sniffCab } from './cab-sniff';
import { readSignature, signedBy } from './pkcs7';

/**
 * Microsoft cabinets (.cab), from 1994 on: Windows' and Office's installers, Internet Explorer's downloads, ActiveX
 * controls, DirectX's redistributables. A 36-byte header ("MSCF", the cabinet's size, where the file list is, version
 * 1.3, how many folders and files, flags, which cabinet of a set this is), space set aside for the program that made it
 * (a signature, for Internet Explorer's), the names of the cabinets before and after it in a set, then a list of
 * folders and a list of files. A folder is a stream of data in blocks, compressed as one ("none", MSZIP, Quantum or
 * LZX), that its files are stretches of. Each block has a checksum, its compressed size and its size unpacked.
 *
 * MSZIP: each block "CK" and raw Deflate, unpacking to at most 32 KB, its back-references able to reach into the 32 KB
 * before it, in the blocks before. Quantum (core/quantum.ts) and LZX (core/lzx.ts) reach back further, in a window the
 * folder's entry gives the size of.
 *
 * A signed cabinet (DirectX's redistributables) carries an Authenticode signature right after its end, and 20 bytes set
 * aside in its header say where: 0, 16 (the size of what follows), where the signature starts and its size, and 8
 * bytes of 0. That layout is as osslsigncode writes and checks it (https://github.com/mtrojnar/osslsigncode; facts only).
 *
 * See Microsoft's "Microsoft Cabinet Format" (https://learn.microsoft.com/previous-versions/bb417343(v=msdn.10)) and
 * [MS-MCI], "Microsoft ZIP (MSZIP) Compression and Decompression Data Structure"
 * (https://learn.microsoft.com/openspecs/exchange_server_protocols/ms-mci): the Structure view's names are theirs, and
 * tcomp's those of the Cabinet SDK's fci.h, which has the parts of typeCompress.
 */

/** A window of 2 to the power of `bits`: "32 KB", "2 MB". */
const windowLabel = (bits: number) => (bits >= 20 ? `${2 ** (bits - 20)} MB` : `${2 ** (bits - 10)} KB`);

const COMPRESSION = ['none', 'MSZIP', 'Quantum', 'LZX'];
const PREV = 0x01;
const NEXT = 0x02;
const RESERVE = 0x04;
/** A block unpacks to at most this. */
const BLOCK = 32768;

/** The checksum of a data block: its bytes, then its two sizes, each taken 4 bytes at a time and XORed together. */
export function cabChecksum(bytes: Uint8Array, seed = 0): number {
    let sum = seed;
    const whole = bytes.length & ~3;
    for (let i = 0; i < whole; i += 4) sum ^= bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24);
    // The 1 to 3 left over, the first of them highest.
    let rest = 0;
    for (let i = whole; i < bytes.length; i++) rest = (rest << 8) | bytes[i];
    return (sum ^ rest) >>> 0;
}

const ATTRIBUTES: [number, string][] = [
    [0x01, 'read-only'],
    [0x02, 'hidden'],
    [0x04, 'system'],
    [0x20, 'archive'],
    [0x40, 'run after extracting'],
    [0x80, 'name in UTF-8'],
];
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

const parser: FormatParser = {
    parse(data, context) {
        if (!sniffCab(data)) throw new Error('This isn’t a Microsoft cabinet: it doesn’t start with "MSCF" and a header that fits.');
        const b = new Bytes(data);
        const warnings: string[] = [];
        const size = b.u32(8);
        const filesAt = b.u32(16);
        const [minor, major] = [data[24], data[25]];
        const folderCount = b.u16(26);
        const fileCount = b.u16(28);
        const flags = b.u16(30);
        const setId = b.u16(32);
        const number = b.u16(34);
        let end = Math.min(size, data.length);
        if (size > data.length) warnings.push(`It says it’s ${bytesLabel(size)}, but the file is ${bytesLabel(data.length)}: it’s been cut short.`);
        if (major !== 1 || minor !== 3) warnings.push(`It says it’s version ${major}.${minor}; cabinets are 1.3.`);
        for (const [at, name] of [
            [12, 'second'],
            [20, 'third'],
        ] as const)
            if (b.u32(at)) warnings.push(`Its header’s ${name} reserved field is 0x${hex(b.u32(at))}, not 0.`);
        if (flags & ~7) warnings.push(`Its header has flags the format doesn’t define (0x${hex(flags & ~7, 4)}).`);

        const fields: Field[] = [];
        const r = new FieldReader(data, 0);
        const header = r.fields;
        const reserved = (name: string) => r.u32('Reserved', name, { note: 'Always 0.' });
        r.fixed('Signature', 'signature', 4, 'Always “MSCF”, for Microsoft cabinet file.');
        reserved('reserved1');
        r.u32('Size', 'cbCabinet', { note: 'How big the whole cabinet is. A signature after it isn’t counted.', show: bytesLabel });
        reserved('reserved2');
        r.u32('List of files’ place', 'coffFiles', { note: 'Where the list of files starts, in bytes from the cabinet’s start.' });
        reserved('reserved3');
        r.u8('Version, minor', 'versionMinor', { note: 'The second part of the format’s version: 3.' });
        r.u8('Version, major', 'versionMajor', { note: 'The first part of the format’s version: 1. Every cabinet is 1.3.' });
        r.u16('Folders', 'cFolders', { note: 'How many folders the cabinet has. A folder here isn’t a directory, but files compressed together as one stream.' });
        r.u16('Files', 'cFiles', { note: 'How many files the cabinet lists.' });
        r.bits(
            'Flags',
            'flags',
            2,
            [
                [0, 1, 'Goes on from another', 'cfhdrPREV_CABINET', 'Its first file started in the cabinet before it in the set, which is named below.'],
                [1, 1, 'Goes on in another', 'cfhdrNEXT_CABINET', 'Its last file goes on in the cabinet after it in the set, which is named below.'],
                [2, 1, 'Has space set aside', 'cfhdrRESERVE_PRESENT', 'The program that made it kept space in the header, folders or blocks for its own use, such as a signature.'],
            ],
            'What else the header has.'
        );
        r.u16('Set', 'setID', { note: 'A number that’s the same in every cabinet of a set, to tell they belong together.' });
        r.u16('Number in its set', 'iCabinet', { note: 'Which cabinet of the set this is, from 0.' });
        let p = 36;
        let signature: { at: number; length: number } | null = null;
        let folderReserve = 0;
        let blockReserve = 0;
        if (flags & RESERVE) {
            const headerReserve = b.u16(36);
            folderReserve = data[38];
            blockReserve = data[39];
            r.u16('Set aside in the header', 'cbCFHeader', { note: 'How many bytes of the header are kept for the program that made the cabinet.', show: bytesLabel });
            r.u8('Set aside in each folder', 'cbCFFolder', { note: 'How many bytes are kept in each folder’s entry.', show: bytesLabel });
            r.u8('Set aside in each block', 'cbCFData', { note: 'How many bytes are kept in each block of data.', show: bytesLabel });
            p = 40;
            if (p + headerReserve > end) throw new Error(`This isn’t a Microsoft cabinet: it sets aside ${bytesLabel(headerReserve)} in its header, past its end.`);
            if (headerReserve >= 20 && b.u16(p) === 0 && b.u16(p + 2) === 16) {
                signature = { at: b.u32(p + 4), length: b.u32(p + 8) };
                const there = signature.at;
                r.group(
                    'Set aside',
                    'abReserve',
                    () => {
                        r.u32('Marker', undefined, { note: '0, then 16: how many bytes follow here.', hex: true });
                        r.u32('Signature’s place', undefined, { note: 'Where the signature starts, in bytes from the file’s start: right after the cabinet.' });
                        r.u32('Signature’s size', undefined, { note: 'How many bytes it takes.', show: bytesLabel });
                        r.bytes('Zeros', undefined, 8, 'Always 0.');
                        r.bytes('The rest', undefined, headerReserve - 20, 'Not used by the signature.');
                        return `The signature is at ${n(there)}`;
                    },
                    'Space kept for the program that made the cabinet. Here, it says where its signature is.'
                );
            } else {
                const empty = data.subarray(p, p + headerReserve).every((v) => v === 0);
                r.bytes(
                    'Set aside',
                    'abReserve',
                    headerReserve,
                    empty ? 'Space kept for the program that made the cabinet, as for a signature. It’s empty.' : 'Whatever the program that made the cabinet keeps here.'
                );
            }
            p += headerReserve;
        }
        /** A string ending in a 0, at most 255 bytes and the 0. */
        const string = (at: number, utf: boolean): { text: string; next: number } | null => {
            const stop = Math.min(end, at + 256);
            let z = at;
            while (z < stop && data[z]) z++;
            if (z >= stop) return null;
            return { text: new TextDecoder(utf ? 'utf-8' : 'latin1').decode(data.subarray(at, z)), next: z + 1 };
        };
        const links: [string, string][] = [];
        for (const [flag, which] of [
            [PREV, 'before'],
            [NEXT, 'after'],
        ] as const) {
            if (!(flags & flag)) continue;
            const cabinet = string(p, false);
            const disk = cabinet && string(cabinet.next, false);
            if (!cabinet || !disk) throw new Error(`This isn’t a Microsoft cabinet: the name of the cabinet ${which} it runs past its end.`);
            const other = which === 'before' ? 'Prev' : 'Next';
            r.at = p;
            r.string(`Cabinet ${which}`, `szCabinet${other}`, cabinet.next, `The file name of the cabinet ${which} this one in the set, ending in a zero.`);
            r.string(`Disk ${which}`, `szDisk${other}`, disk.next, 'What’s written on the disk it’s on, for asking for it. Ends in a zero.');
            links.push([`Cabinet ${which}`, `${cabinet.text}${disk.text ? ` (on “${disk.text}”)` : ''}`]);
            p = disk.next;
        }
        fields.push({
            ...field('Header', 0, p, `Version ${major}.${minor}, ${plural(folderCount, 'folder')}, ${plural(fileCount, 'file')}`, 'What the cabinet is and how much it holds.', 'CFHEADER'),
            children: header,
        });

        // Folders.
        const folders: { at: number; blocks: number; type: number }[] = [];
        const folderFields: Field[] = [];
        for (let i = 0; i < folderCount; i++, p += 8 + folderReserve) {
            if (p + 8 + folderReserve > end) {
                warnings.push(`The list of folders ends after ${plural(i, 'folder')}, of the ${folderCount.toLocaleString('en-US')} its header says.`);
                break;
            }
            const f = { at: b.u32(p), blocks: b.u16(p + 4), type: b.u16(p + 6) };
            folders.push(f);
            const method = COMPRESSION[f.type & 15] ?? `method ${f.type & 15}`;
            const window = (f.type & 15) >= 2 ? `, a ${windowLabel((f.type >> 8) & 31)} window` : '';
            const q = new FieldReader(data, p);
            q.u32('Data’s place', 'coffCabStart', { note: 'Where the folder’s first block of data is, in bytes from the cabinet’s start.' });
            q.u16('Blocks', 'cCFData', { note: 'How many blocks of data the folder has in this cabinet.' });
            const windowed = (f.type & 15) >= 2;
            q.bits(
                'Compression',
                'typeCompress',
                2,
                [
                    [0, 4, 'Kind', 'tcompMASK_TYPE', 'How the folder’s data is packed.', (v) => COMPRESSION[v] ?? `Unknown (${v})`],
                    ...((f.type & 15) === 2 ? [[4, 4, 'Level', 'tcompMASK_QUANTUM_LEVEL', 'How hard Quantum tried, from 1 to 7.'] as BitPart] : []),
                    ...(windowed
                        ? [
                              [
                                  8,
                                  5,
                                  'Window',
                                  (f.type & 15) === 3 ? 'tcompMASK_LZX_WINDOW' : 'tcompMASK_QUANTUM_MEM',
                                  'How far back a repeat can reach, as a power of 2.',
                                  (v: number) => bytesLabel(2 ** v),
                              ] as BitPart,
                          ]
                        : []),
                ],
                'How the folder’s blocks are packed: as they are, with MSZIP (Deflate), Quantum or LZX.',
                () => `${method}${window}`
            );
            q.bytes('Set aside', 'abReserve', folderReserve, 'Whatever the program that made the cabinet keeps here.');
            folderFields.push({
                ...field(
                    `Folder ${i + 1}`,
                    p,
                    8 + folderReserve,
                    `${method}${window}, ${plural(f.blocks, 'block')}`,
                    'Files packed together as one stream: where it is, and how it’s packed.',
                    'CFFOLDER'
                ),
                children: q.fields,
            });
            if ((f.type & 15) > 3) warnings.push(`Folder ${i + 1} says it’s compressed with method ${f.type & 15}, which cabinets don’t have.`);
        }
        if (folderFields.length)
            fields.push({
                ...field('Folders', folderFields[0].offset, p - folderFields[0].offset, plural(folderFields.length, 'folder'), 'The streams the files are packed in, one after another.', 'CFFOLDER[]'),
                children: folderFields,
            });
        if (filesAt !== p) warnings.push(`Its header says the list of files is at ${filesAt.toLocaleString('en-US')}, but the folders end at ${p.toLocaleString('en-US')}.`);

        // Files.
        p = filesAt;
        const files: { name: string; size: number; offset: number; folder: number; date: string; attributes: number; at: number }[] = [];
        const fileFields = new Listed('More files', 'CFFILE');
        for (let i = 0; i < fileCount; i++) {
            if (p + 17 > end) {
                warnings.push(`The list of files ends after ${plural(i, 'file')}, of the ${fileCount.toLocaleString('en-US')} its header says.`);
                break;
            }
            const attributes = b.u16(p + 14);
            const name = string(p + 16, !!(attributes & 0x80));
            if (!name) {
                warnings.push(`File ${i + 1}’s name runs past the end of the cabinet, or past 255 bytes.`);
                break;
            }
            const f = { name: name.text, size: b.u32(p), offset: b.u32(p + 4), folder: b.u16(p + 8), date: dosDateTime(b.u16(p + 10), b.u16(p + 12)), attributes, at: p };
            files.push(f);
            const [at, next] = [p, name.next];
            fileFields.add(field(f.name, p, next - p, bytesLabel(f.size), 'One file: its name, and which stretch of a folder it is.', 'CFFILE'), () => {
                const q = new FieldReader(data, at);
                q.u32('Size', 'cbFile', { note: 'How big the file is unpacked.', show: bytesLabel });
                q.u32('Place in its folder', 'uoffFolderStart', { note: 'Where the file starts in its folder, in bytes from the folder’s start, once unpacked.' });
                q.u16('Folder', 'iFolder', {
                    note: 'Which folder the file is in, from 0. The last three numbers there are say it’s split between cabinets.',
                    show: (v) =>
                        ({ 0xfffd: 'Starts in the cabinet before', 0xfffe: 'Goes on in the cabinet after', 0xffff: 'Starts in the cabinet before, and goes on in the one after' })[v] ??
                        `${n(v)} (folder ${n(v + 1)})`,
                });
                dosDate(q, 'date');
                dosTime(q, 'time');
                q.bits(
                    'Attributes',
                    'attribs',
                    2,
                    [
                        ...dosAttributes(['_A_RDONLY', '_A_HIDDEN', '_A_SYSTEM', null, null, '_A_ARCH']),
                        [
                            11,
                            1,
                            'Compressed on disk',
                            undefined,
                            'Windows kept the file compressed on the disk it was packed from: Internet Explorer 4’s cabinets have it. It’s not one of cabinets’ own.',
                        ],
                        [6, 1, 'Run after extracting', '_A_EXEC', 'The program extracting it is to run it then.'],
                        [7, 1, 'Name in UTF-8', '_A_NAME_IS_UTF', 'The name is in UTF-8. When it isn’t set, it’s in whatever code page the computer used.'],
                    ],
                    'The file’s attributes, as MS-DOS keeps them, and two of cabinets’ own.'
                );
                q.push(field('Name', q.at, next - q.at, f.name || '(empty)', 'The file’s name, and the folders it’s in with “\\” between them. Ends in a zero.', 'szName', f.name));
                return q.fields;
            });
            // (0x800 is Windows' own "compressed", which some packers copied in with the rest.)
            if (attributes & ~0x8e7) warnings.push(`${f.name} has attributes the format doesn’t define (0x${hex(attributes & ~0x8e7, 4)}).`);
            if (f.folder < 0xfffd && f.folder >= folderCount)
                warnings.push(`${f.name} says it’s in folder ${f.folder + 1}, but there ${folderCount === 1 ? 'is' : 'are'} ${folderCount.toLocaleString('en-US')}.`);
            p = name.next;
        }
        if (files.length)
            fields.push({ ...field('Files', filesAt, p - filesAt, plural(files.length, 'file'), 'Every file in the cabinet, in the order they’re packed.', 'CFFILE[]'), children: fileFields.fields });

        // Each folder's blocks, unpacked when it's a kind unpacked here.
        const unpacked: (Uint8Array | null)[] = [];
        let total = 0;
        let badSums = 0;
        const steps = stepBudget();
        let room: Room = { fields: 20_000, files: 3_000, steps };
        // Every block is one folder's: folders sharing blocks would have them read over and over.
        let visited = 0;
        for (const [i, f] of folders.entries()) {
            const method = f.type & 15;
            const blockFields = new Listed('More blocks', 'CFDATA', room);
            const parts: Uint8Array[] = [];
            let q = f.at;
            let failed = '';
            let history: Uint8Array = new Uint8Array(0);
            /** What unpacks a Quantum or LZX folder, from its first block on. */
            let decoder: Lzx | Quantum | null = null;
            let lzxBlocks: LzxBlock[] = [];
            /** The size an LZX folder's CALLs were translated with. */
            let translated: number | null = null;
            let short = 0;
            // Its first block's start, and the size of what's before it, are in the cabinet before.
            const headless = i === 0 && files.some((x) => x.folder === 0xfffd || x.folder === 0xffff);
            for (let k = 0; k < f.blocks; k++) {
                if (q + 8 + blockReserve > end) {
                    failed = `its block ${k + 1} of ${f.blocks.toLocaleString('en-US')} would start past the end of the cabinet`;
                    break;
                }
                const sum = b.u32(q);
                const packed = b.u16(q + 4);
                const unpackedSize = b.u16(q + 6);
                const at = q + 8 + blockReserve;
                if (at + packed > end) {
                    failed = `its block ${k + 1} runs past the end of the cabinet`;
                    break;
                }
                visited += 8 + blockReserve + packed;
                if (visited > end) {
                    failed = `its block ${k + 1} is in other folders too: the blocks come to more than the cabinet`;
                    break;
                }
                const bytes = data.subarray(at, at + packed);
                const before = history;
                lzxBlocks = [];
                const unpack = () => {
                    // A block split between two cabinets: half of it is here, and the cabinet with the rest has its size.
                    if (!unpackedSize && packed && k === f.blocks - 1 && flags & NEXT) return;
                    if (failed || headless || method > 3) return;
                    if (unpackedSize > BLOCK) {
                        failed = `its block ${k + 1} says it unpacks to ${bytesLabel(unpackedSize)}, more than the 32 KB a block can`;
                        return;
                    }
                    // Big installers pass this honestly: what fits is still taken out, and the structure shown.
                    if (total + unpackedSize > MAX_BYTES) {
                        failed = `its block ${k + 1} takes what’s unpacked past the ${bytesLabel(MAX_BYTES)} the app allows, so it stops there`;
                        return;
                    }
                    total += unpackedSize;
                    if (method === 0) {
                        if (packed !== unpackedSize) failed = `its block ${k + 1} is ${bytesLabel(packed)}, but says it’s ${bytesLabel(unpackedSize)} unpacked, and it isn’t compressed`;
                        else parts.push(bytes);
                        return;
                    }
                    if (method > 1) {
                        try {
                            decoder ??= method === 2 ? new Quantum((f.type >> 8) & 31) : new Lzx((f.type >> 8) & 31);
                            if (decoder instanceof Lzx) {
                                const made = decoder.frame(bytes, unpackedSize);
                                lzxBlocks = made.blocks;
                                translated = decoder.translation;
                                parts.push(made.data);
                            } else parts.push(decoder.frame(bytes, unpackedSize));
                            // The blocks are counted on being 32 KB, where each starts afresh.
                            if (k < f.blocks - 1 && unpackedSize < BLOCK) short++;
                        } catch (e) {
                            failed = `its block ${k + 1} can’t be unpacked: ${e instanceof Error ? e.message.replace(/\.$/, '') : e}`;
                        }
                        return;
                    }
                    if (bytes[0] !== 0x43 || bytes[1] !== 0x4b) {
                        failed = `its block ${k + 1} doesn’t start with "CK", as an MSZIP block does`;
                        return;
                    }
                    try {
                        const out = inflate(bytes.subarray(2), unpackedSize, BLOCK, { raw: true, dictionary: history });
                        if (out.length !== unpackedSize) failed = `its block ${k + 1} unpacks to ${bytesLabel(out.length)}, not the ${bytesLabel(unpackedSize)} it says`;
                        // Every block but the last is a full 32 KB in every real cabinet: the history is then the same
                        // whether a program keeps it as a 32 KB window (libmspack, cabextract) or as what came before.
                        if (k < f.blocks - 1 && out.length < BLOCK) short++;
                        parts.push(out);
                        // What the next block can reach back into: the last 32 KB, of this block and those before.
                        const next = new Uint8Array(Math.min(BLOCK, history.length + out.length));
                        const fromOut = Math.min(out.length, next.length);
                        next.set(history.subarray(history.length - (next.length - fromOut)));
                        next.set(out.subarray(out.length - fromOut), next.length - fromOut);
                        history = next;
                    } catch (e) {
                        failed = `its block ${k + 1} can’t be unpacked: ${e instanceof Error ? e.message : e}`;
                    }
                };
                unpack();
                const starts = lzxBlocks;
                const translation = k === 0 ? translated : null;
                const start = q;
                blockFields.add(
                    field(
                        `Block ${k + 1}`,
                        q,
                        8 + blockReserve + packed,
                        `${bytesLabel(packed)}, ${unpackedSize ? `${bytesLabel(unpackedSize)} unpacked` : 'goes on in the next cabinet'}`,
                        'A stretch of the folder’s data, 32 KB unpacked but for the last.',
                        'CFDATA'
                    ),
                    () => {
                        const w = new FieldReader(data, start);
                        w.u32('Checksum', 'csum', { note: 'Of the block’s data and its two sizes, to tell whether it’s damaged. 0 when there’s none.', show: (v) => (v ? h(v, 8) : 'None') });
                        w.u16('Packed size', 'cbData', { note: 'How many bytes of data the block has here.', show: bytesLabel });
                        w.u16('Size', 'cbUncomp', { note: 'How many bytes it unpacks to: at most 32,768. 0 when the block goes on in the next cabinet.', show: bytesLabel });
                        w.bytes('Set aside', 'abReserve', blockReserve, 'Whatever the program that made the cabinet keeps here.');
                        if (method === 1 && packed > 2 && bytes[0] === 0x43 && bytes[1] === 0x4b) {
                            w.fixed('Mark', 'MSZIP signature', 2, 'Always “CK”, for Phil Katz, who made ZIP: it starts every MSZIP block.');
                            w.bytes('Data', 'Compressed data', packed - 2, 'The block’s data, in Deflate. A repeat can reach back into the blocks before.');
                            w.fields.at(-1)!.children = deflateFields(data, at + 2, at + packed, steps, { dictionary: before });
                        } else {
                            w.bytes('Data', 'ab', packed, method ? `The block’s data, packed with ${COMPRESSION[method] ?? 'a method that isn’t known'}.` : 'The block’s data, as it is.');
                            const facts: [string, string][] = starts.slice(0, 50).map((x) => ['LZX block starts', `${x.kind}, unpacks to ${bytesLabel(x.size)}`]);
                            if (translation !== null)
                                facts.unshift(['Program code', translation ? `The targets of CALLs are made absolute, for a size of ${bytesLabel(translation)}` : 'Packed as it is']);
                            if (facts.length && w.fields.length) w.fields.at(-1)!.facts = facts;
                        }
                        return w.fields;
                    }
                );
                if (sum && cabChecksum(data.subarray(q + 4, q + 8), cabChecksum(bytes)) !== sum) badSums++;
                q = at + packed;
            }
            room = blockFields.spare;
            if (blockFields.fields.length)
                fields.push({
                    ...field(`Folder ${i + 1}’s data`, f.at, q - f.at, plural(f.blocks, 'block'), 'The folder’s data, in blocks: its files one after another, packed as one.', 'CFDATA[]'),
                    children: blockFields.fields,
                });
            if (short)
                warnings.push(
                    `${plural(short, 'block')} of folder ${i + 1} ${short === 1 ? 'unpacks' : 'unpack'} to less than 32 KB, though not the last: programs differ on what the blocks after reach back into, so its files may come out differently elsewhere.`
                );
            if (failed) warnings.push(`Folder ${i + 1} can’t be unpacked in full: ${failed}. The files past where it stops aren’t taken out.`);
            if (method > 3 || headless) {
                unpacked.push(null);
                continue;
            }
            const joined = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
            let w = 0;
            for (const x of parts) {
                joined.set(x, w);
                w += x.length;
            }
            unpacked.push(joined);
        }
        if (badSums) warnings.push(`${plural(badSums, 'block')}’ checksums don’t match ${badSums === 1 ? 'its' : 'their'} data: the cabinet was damaged or changed after it was made.`);

        // The files, from their folders.
        const entries: Entry[] = [];
        const rows: TableRow[] = [];
        let continued = 0;
        const continues = files.some((x) => x.folder === 0xfffd || x.folder === 0xffff);
        let skipped = 0;
        for (const f of files) {
            const folder = f.folder >= 0xfffd ? null : unpacked[f.folder];
            if (f.folder >= 0xfffd) continued++;
            const inside = folder && f.offset + f.size <= folder.length ? folder.subarray(f.offset, f.offset + f.size) : null;
            if (folder && !inside) skipped++;
            const path = f.name.replace(/\\/g, '/');
            if (inside) entries.push({ name: path, label: path, offset: folders[f.folder].at, size: f.size, data: inside, meta: { Date: f.date } });
            rows.push({
                group: 'Files',
                cells: {
                    name: f.name,
                    size: f.size.toLocaleString('en-US'),
                    date: f.date,
                    attributes: ATTRIBUTES.filter(([bit]) => f.attributes & bit)
                        .map(([, text]) => text)
                        .join(', '),
                    folder: f.folder >= 0xfffd ? 'spans cabinets' : `${f.folder + 1}${f.folder === 0 && continues ? ' (starts in the cabinet before)' : ''}`,
                },
            });
        }
        if (skipped)
            warnings.push(
                `${plural(skipped, 'file')} ${skipped === 1 ? 'runs' : 'run'} past what ${skipped === 1 ? 'its' : 'their'} folder unpacks to: ${skipped === 1 ? 'it isn’t' : 'they aren’t'} taken out.`
            );

        // The signature, right after the cabinet.
        let signed = '';
        if (signature) {
            const { at, length } = signature;
            if (at !== size || at + length > data.length)
                warnings.push(
                    `Its header says its signature is ${bytesLabel(length)} at ${at.toLocaleString('en-US')}, ${at + length > data.length ? 'past the end of the file' : 'not right after the cabinet, where Windows looks for it'}.`
                );
            else {
                const inside: Field[] = [];
                try {
                    const info = readSignature(data, at, at + length);
                    inside.push(...info.fields);
                    warnings.push(...info.problems.map((t) => `Its signature: ${t}`));
                    signed = `${signedBy(info)}${info.digest ? `; the cabinet’s ${info.digest.algorithm} hash` : ''}${info.signers[0]?.timestamp ? `; timestamped ${info.signers[0].timestamp.at.slice(0, 10)}` : ''} (Authenticode), not checked here`;
                } catch (e) {
                    warnings.push(`Its signature isn’t one Windows could read: ${e instanceof Error ? e.message : String(e)}.`);
                }
                fields.push({
                    ...field(
                        'Signature',
                        at,
                        length,
                        signed ? signed.split(';')[0] : bytesLabel(length),
                        'Who made the cabinet, and proof that it hasn’t changed since: a PKCS #7 signature, as Authenticode uses it.'
                    ),
                    children: fillGaps(data, inside, at, at + length, 'Padding'),
                });
                const stem = (context.name ?? context.label ?? 'cabinet').replace(/^.*[\\/]/, '').replace(/\.[^.]*$/, '');
                entries.push({ name: `${stem}-signature.p7s`, label: 'Signature', offset: at, size: length, data: data.subarray(at, at + length), format: 'pkcs7' });
                end = at + length;
            }
        }

        const methods = [...new Set(folders.map((f) => COMPRESSION[f.type & 15] ?? 'unknown'))];
        return {
            title: 'Microsoft cabinet (CAB)',
            summary: [
                ['Files', `${fileCount.toLocaleString('en-US')}, ${bytesLabel(files.reduce((n, f) => n + f.size, 0))} unpacked`],
                ['Compression', methods.join(', ') || 'none'],
                ...(flags & (PREV | NEXT)
                    ? [
                          [
                              'Set',
                              `number ${number + 1}, set ${setId}${continued ? `; ${plural(continued, 'file')} ${continued === 1 ? 'spans' : 'span'} cabinets, and can’t be taken out of this one alone` : ''}`,
                          ] as [string, string],
                      ]
                    : []),
                ...links,
                ...(signed ? [['Signed', signed] as [string, string]] : []),
            ],
            fields: fillGaps(data, fields, 0, end, 'Not pointed to'),
            preview: {
                kind: 'table',
                columns: [
                    { key: 'name', label: 'Name' },
                    { key: 'size', label: 'Size', numeric: true },
                    { key: 'date', label: 'Date' },
                    { key: 'attributes', label: 'Attributes' },
                    { key: 'folder', label: 'Folder' },
                ],
                groups: ['Files'],
                rows,
            },
            entries,
            end,
            warnings,
        };
    },
};

export default parser;
