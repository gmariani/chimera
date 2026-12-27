import { aesCbcDecrypt } from '../../core/aes';
import { bytesLabel, field, fillGaps, hex } from '../../core/bytes';
import { FieldReader } from '../../core/field-reader';
import { Budget, MAX_BYTES, TooBig } from '../../core/limits';
import { Listed } from '../../core/listed';
import { minOf } from '../../core/math';
import { md5 } from '../../core/md5';
import { crc32 } from '../../core/crc32';
import type { Entry, FormatParser, Overlay } from '../../core/types';

/**
 * Petroglyph's MEG archives (Star Wars: Empire at War, Grey Goo, the Command
 * & Conquer Remastered Collection): a header, a table of file names (each a
 * 16-bit length and the characters), then a 20-byte record for each file,
 * sorted by the CRC-32 of its name (as stored, which the games store upper case). Three versions:
 *
 * - 1 (Empire at War and Forces of Corruption): just the name and file counts.
 * - 2 (Guardians of Graxia): FF FF FF FF, a version float (0.99), the data offset, then the counts.
 * - 3 (Grey Goo, the Remaster): the same, plus the name table's size; each record starts with
 *   flags (1: encrypted) and has a 16-bit name index.
 *
 * Version 3 can be encrypted: its first word is then 0x8FFFFFFF, and the name table (as one block), each record after
 * its flags (padded to 32 bytes) and each file's data (padded to a whole block) are each encrypted with AES-128 in
 * CBC mode, no padding, the same key and IV starting each. The keys are the games' own, as MD5s of strings in them:
 * Grey Goo's, 8-Bit Armies' and The Great War: Western Front's are known, and each is tried in turn; the one whose
 * names come out as names is the archive's.
 *
 * As Mike Lankamp's MEG documentation, kept by GlyphX Tools (https://github.com/GlyphXTools/GlyphXTools.github.io,
 * file-formats/meg-format.md, MIT), describes it (the Structure view's names for the fields are its), with its encryption as GlyphX Tools' Mega File Editor
 * (https://github.com/GlyphXTools/meg-editor, MegaFile.cs and EncryptionKeys.cs, MIT) reads and writes it: the keys,
 * and that each part starts the cipher afresh. Version 1's layout is also checked against the Reverse Engineering
 * Wiki's page (https://rewiki.miraheze.org/wiki/Petroglyph_MEG). Which games use which version is from the petro_meg
 * crate's documentation (https://docs.rs/petro-meg) and the Mega File Editor's.
 */

/** The 0.99 every version 2 and 3 header has, as a float's bits. */
const VERSION_FLOAT = 0x3f7d70a4;
/** Version 3's first word when the archive is encrypted. */
const ENCRYPTED = 0x8fffffff;

const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
/** Each game's key and IV: MD5s of strings, as the Mega File Editor makes them (and its documentation lists them in hex). */
export const KEYS = [
    { game: 'Grey Goo', key: md5(ascii('{CAF1CCE6-CC1D-40CE-AF2D-792BC446FD87}{83733AEE-CB3D-426E-BE9C-8CCB92E35B75}')), iv: md5(ascii('Goo')) },
    { game: '8-Bit Armies', key: md5(ascii('{CAF8CCE6-CC1D-40CE-AF2D-792BC4987D87}{83733AEE-CB3D-426E-B33C-8CC224E35B75}')), iv: md5(ascii('SimpleRTS')) },
    { game: 'The Great War: Western Front', key: md5(ascii('{88CCC849-676F-4E34-BDC2-A0C99C2D5F80}{EA1CB2E7-BFC4-4B44-97AA-52B7774F0713}')), iv: md5(ascii('SimpleRTS')) },
];
type Key = (typeof KEYS)[number];
/** A game's name, possessive: "Grey Goo’s", "8-Bit Armies’". */
const whose = (game: string) => (game.endsWith('s') ? `${game}’` : `${game}’s`);

/** A record's place and size in an encrypted archive: its flags, then the rest padded to 32 bytes. */
const ENCRYPTED_RECORD = 2 + 32;
const padded = (n: number) => Math.ceil(n / 16) * 16;

interface Layout {
    version: 1 | 2 | 3;
    header: number;
    names: number;
    files: number;
    dataStart?: number;
    namesSize?: number;
    encrypted?: boolean;
}

/** Works out the version from the header (2 and 3 look alike up to the name table's size). */
function layout(data: Uint8Array, view: DataView): Layout {
    const u32 = (at: number) => view.getUint32(at, true);
    const sig = u32(0);
    if ((sig === 0xffffffff || sig === ENCRYPTED) && u32(4) === VERSION_FLOAT) {
        // Only version 3 can be encrypted: it's the one that says how big the (encrypted) name table is.
        if (sig === ENCRYPTED) return { version: 3, header: 24, names: u32(12), files: u32(16), dataStart: u32(8), namesSize: u32(20), encrypted: true };
        // Version 3 gives the name table's size: the names from byte 24 must fill exactly that.
        const [names, size] = [u32(12), u32(20)];
        let at = 24;
        for (let i = 0; i < names && at + 2 <= data.length; i++) at += 2 + view.getUint16(at, true);
        if (at - 24 === size) return { version: 3, header: 24, names, files: u32(16), dataStart: u32(8), namesSize: size };
        return { version: 2, header: 20, names: u32(12), files: u32(16), dataStart: u32(8) };
    }
    return { version: 1, header: 8, names: u32(0), files: u32(4) };
}

/** `count` names from `bytes` (each a 16-bit length and the characters), or null when they don't fit or aren't text. */
function readNames(bytes: Uint8Array, count: number, strict: boolean): { names: string[]; places: [number, number][]; end: number } | null {
    const names: string[] = [];
    const places: [number, number][] = [];
    let at = 0;
    for (let i = 0; i < count; i++) {
        if (at + 2 > bytes.length) return strict ? null : { names, places, end: at };
        const length = bytes[at] | (bytes[at + 1] << 8);
        if (strict && (length === 0 || at + 2 + length > bytes.length)) return null;
        const text = bytes.subarray(at + 2, at + 2 + length);
        // A key that isn't the archive's makes noise: names of printable ASCII are how the right one is told.
        if (strict && !text.every((c) => c >= 0x20 && c < 0x7f)) return null;
        names.push(new TextDecoder('latin1').decode(text));
        places.push([at, 2 + length]);
        at += 2 + length;
    }
    return { names, places, end: at };
}

const parser: FormatParser = {
    parse(data) {
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const u16 = (at: number) => view.getUint16(at, true);
        const l = layout(data, view);
        const warnings: string[] = [];
        if (l.names > 1_000_000 || l.files > 1_000_000) throw new Error('The name or file count is far too big for a MEG.');
        const overlays: Overlay[] = [];

        const h = new FieldReader(data, 0);
        const headerFields = h.fields;
        if (l.version > 1) {
            if (l.version === 3)
                h.pick('Encrypted', 'flags', 4, { 0xffffffff: 'No', [ENCRYPTED]: 'Yes' }, 'Whether the names, records and files are encrypted: 0x8FFFFFFF when they are, 0xFFFFFFFF when not.');
            else h.u32('Mark', 'id1', { note: 'Always 0xFFFFFFFF. Version 1 has how many names there are here, which is never so many.', hex: true });
            h.u32('Version', l.version === 3 ? 'id' : 'id2', {
                note: 'Always 0.99, as a floating-point number, in versions 2 and 3 alike. What it means isn’t known.',
                show: (v) => (v === VERSION_FLOAT ? '0.99' : hex(v)),
            });
            h.u32('Data’s place', 'dataStart', { note: 'Where the first file’s data is, in bytes from the archive’s start.' });
        }
        h.u32('Names', 'numFilenames', { note: 'How many names the list of names has.' });
        h.u32('Files', 'numFiles', { note: 'How many files the archive has: one for each name.' });
        if (l.version === 3)
            h.u32('Names’ size', 'filenamesSize', { note: `How many bytes the list of names takes${l.encrypted ? ', encrypted: a whole number of 16-byte blocks' : ''}.`, show: bytesLabel });
        const HEADER_NOTE = 'What kind of archive it is, and how many files it has.';

        // The name table: as it is, or decrypted with whichever known key makes names of it.
        let key: Key | null = null;
        let nameBytes = data.subarray(l.header);
        if (l.encrypted) {
            const size = l.namesSize!;
            if (24 + size > data.length) throw new Error(`Its encrypted name table is said to be ${bytesLabel(size)}, more than the file has after its header.`);
            if (size % 16) warnings.push(`Its encrypted name table is ${bytesLabel(size)}, not a whole number of 16-byte blocks: the last ${size % 16} can’t be decrypted.`);
            const sealed = data.subarray(24, 24 + size);
            for (const k of KEYS) {
                const plain = aesCbcDecrypt(k.key, k.iv, sealed);
                if (readNames(plain, l.names, true)) {
                    key = k;
                    nameBytes = plain;
                    break;
                }
            }
            if (!key) {
                // Encrypted with a key that isn't known: the header can be read, and nothing else.
                return {
                    title: 'Petroglyph MEG archive (version 3, encrypted)',
                    summary: [
                        ['Version', '3'],
                        ['Encrypted', `with a key that isn’t known here (it isn’t ${KEYS.map((k) => whose(k.game)).join(', ')})`],
                        ['Files', String(l.files)],
                    ],
                    fields: [
                        { ...field('Header', 0, 24, `${l.files.toLocaleString('en-US')} files`, HEADER_NOTE, 'Header'), children: headerFields },
                        field('Encrypted name table', 24, size, bytesLabel(size), 'The names of the files, encrypted with a key that isn’t known here.', 'Filename Table'),
                        field(
                            'Encrypted records and files',
                            24 + size,
                            data.length - 24 - size,
                            bytesLabel(data.length - 24 - size),
                            'Where each file is, then the files, encrypted with the same key.',
                            'File Table, file data'
                        ),
                    ],
                    warnings: [...warnings, `It’s encrypted with a key that isn’t any of the games’ known here (${KEYS.map((k) => k.game).join(', ')}): its names, records and files can’t be read.`],
                };
            }
            overlays.push({ offset: 24, bytes: nameBytes, label: `The name table, decrypted with ${whose(key.game)} key` });
        }
        const read = readNames(nameBytes, l.names, false)!;
        const names = read.names;
        const nameFields = new Listed('More names', 'Filename Table record', { fields: 20_000, files: 5_000 });
        read.places.forEach(([at, length], i) =>
            nameFields.add(
                field(`Name ${i.toLocaleString('en-US')}`, l.header + at, length, names[i], 'One file’s name. The records say which is theirs by its number, from 0.', 'Filename Table record'),
                () => {
                    const q = new FieldReader(nameBytes, at, l.header);
                    q.u16('Length', 'length', { note: 'How many letters the name has.' });
                    q.push(field('Name', l.header + at + 2, length - 2, names[i], 'The file’s name and the folders it’s in, in capitals, with “\\” between them.', 'name', names[i]));
                    return q.fields;
                }
            )
        );
        if (read.names.length < l.names) warnings.push(`The name table ends after ${read.names.length.toLocaleString('en-US')} of its ${l.names.toLocaleString('en-US')} names.`);
        const namesEnd = l.encrypted ? 24 + l.namesSize! : l.header + read.end;

        // The file records: in an encrypted archive, flags then 32 encrypted bytes; otherwise 20 bytes as they are.
        const entries: Entry[] = [];
        const recordFields = new Listed('More records', 'File Table record', { fields: 20_000, files: 5_000 });
        const budget = new Budget('Its files, decrypted');
        let overBudget = false;
        let encrypted = 0;
        let r = namesEnd;
        /** Each record as read, for the checks after. */
        const records: { crc: number; index: number; nameIndex: number; start: number; size: number }[] = [];
        for (let i = 0; i < l.files; i++) {
            const recordLength = l.encrypted && u16(r) === 1 ? ENCRYPTED_RECORD : 20;
            if (r + recordLength > data.length) {
                warnings.push('The file records run past the end of the file.');
                break;
            }
            const flags = l.version === 3 ? u16(r) : 0;
            // The record's fields after the flags: decrypted when they're encrypted.
            let body = data.subarray(l.version === 3 ? r + 2 : r, r + recordLength);
            if (flags === 1 && key) {
                body = aesCbcDecrypt(key.key, key.iv, data.subarray(r + 2, r + 2 + 32));
                if (overlays.length < 5000) overlays.push({ offset: r + 2, bytes: body, label: `Record ${i}, decrypted` });
            } else if (flags === 1) encrypted++;
            const bv = new DataView(body.buffer, body.byteOffset, body.byteLength);
            const b32 = (at: number) => (at + 4 <= body.length ? bv.getUint32(at, true) : 0);
            const [crc, index, size, start, nameIndex] =
                l.version === 3 ? [b32(0), b32(4), b32(8), b32(12), body.length >= 18 ? bv.getUint16(16, true) : 0] : [b32(0), b32(4), b32(8), b32(12), b32(16)];
            const path = names[nameIndex] ?? `file ${i}`;
            const from = r;
            recordFields.add(field(path.split('\\').pop()!, r, recordLength, bytesLabel(size), 'Which file it is, how big, and where its data is.', 'File Table record'), () => {
                const first = new FieldReader(data, from);
                if (l.version === 3)
                    first.u16('Encrypted', 'flags', { note: 'Whether the rest of the record is encrypted: 1 when it is.', show: (v) => (v === 1 ? 'Yes' : v ? `Unknown (${v})` : 'No') });
                const q = new FieldReader(body, 0, first.at);
                q.u32('Name’s CRC-32', 'crc', {
                    note: 'A checksum of the file’s name. The records are sorted by it: the game works out the checksum of the name it wants, and looks for that.',
                    hex: true,
                });
                q.u32('Place in the list', 'index', { note: 'Which record this is, from 0.' });
                q.u32('Size', 'size', { note: 'How many bytes the file takes.', show: bytesLabel });
                q.u32('Data’s place', 'start', { note: 'Where the file’s data starts, in bytes from the archive’s start.' });
                const named = { note: 'Which of the names is this file’s, counting from 0.', show: (v: number) => `${v.toLocaleString('en-US')}${names[v] ? ` (${names[v]})` : ''}` };
                if (l.version === 3) q.u16('Name', 'name', named);
                else q.u32('Name', 'name', named);
                if (recordLength === ENCRYPTED_RECORD) q.bytes('Padding', '(padding)', 14, 'Fills the record out to 32 bytes, as it’s encrypted 16 at a time.');
                return [...first.fields, ...q.fields];
            });
            records.push({ crc, index, nameIndex, start, size });
            r += recordLength;

            // The file's data: decrypted, in an encrypted archive, from a whole number of blocks cut back to its size.
            const stored = key ? padded(size) : size;
            if (start + stored > data.length) {
                warnings.push(`${path} runs past the end of the archive.`);
                continue;
            }
            let file = data.subarray(start, start + size);
            let fileNote = flags === 1 && !key ? 'Encrypted' : '';
            if (key && !overBudget) {
                try {
                    budget.take(stored);
                    file = aesCbcDecrypt(key.key, key.iv, data.subarray(start, start + stored)).subarray(0, size);
                } catch (e) {
                    if (!(e instanceof TooBig)) throw e;
                    overBudget = true;
                    warnings.push(
                        `Its files come to more than ${bytesLabel(MAX_BYTES)}, what the app decrypts for one archive: ${path} and the files after it are as they’re stored, still encrypted.`
                    );
                }
            }
            if (key && overBudget) fileNote = 'Still encrypted';
            const slash = path.lastIndexOf('\\');
            entries.push({
                name: path.slice(slash + 1),
                label: path.slice(slash + 1),
                offset: start,
                size,
                data: file,
                meta: { Folder: slash >= 0 ? path.slice(0, slash) : '', ...(fileNote ? { Note: fileNote } : {}) },
            });
        }
        if (encrypted) warnings.push(`${encrypted} file${encrypted === 1 ? ' is' : 's are'} encrypted, and won't open as what they are.`);

        const recordsEnd = r;

        // What the Mega File Editor checks a MEG for, and what a game relies on to find its files: every record a name of
        // its own, sorted by its name's CRC (the game searches them by halves), each CRC its name's, each index its place.
        // Every MEG of the Remastered Collection and 8-Bit Armies holds to all of it.
        const n = (v: number) => v.toLocaleString('en-US');
        const examples = (list: string[]) => `${list.slice(0, 3).join(', ')}${list.length > 3 ? ', …' : ''}`;
        if (l.names !== l.files) warnings.push(`It has ${n(l.names)} names for ${n(l.files)} files: a MEG has one name for each.`);
        const noName = records.filter((x) => x.nameIndex >= names.length);
        if (noName.length) warnings.push(`${n(noName.length)} ${noName.length === 1 ? 'record names' : 'records name'} a name past the ${n(names.length)} in its table.`);
        const wrongCrc = records.filter((x) => x.nameIndex < names.length && crc32(ascii(names[x.nameIndex])) !== x.crc).map((x) => names[x.nameIndex]);
        if (wrongCrc.length)
            warnings.push(
                `${n(wrongCrc.length)} ${wrongCrc.length === 1 ? 'record’s CRC isn’t' : 'records’ CRCs aren’t'} the CRC-32 of ${wrongCrc.length === 1 ? 'its' : 'their'} name (${examples(wrongCrc)}): the game, looking for a file by its name’s CRC, won’t find ${wrongCrc.length === 1 ? 'it' : 'them'}.`
            );
        let unsorted = 0;
        for (let i = 1; i < records.length; i++) if (records[i].crc < records[i - 1].crc) unsorted++;
        if (unsorted)
            warnings.push(`Its records aren’t sorted by CRC (${n(unsorted)} ${unsorted === 1 ? 'is' : 'are'} out of order): the game searches them by halves, so it can miss files that are there.`);
        const misplaced = records.filter((x, i) => x.index !== i).length;
        if (misplaced) warnings.push(`${n(misplaced)} ${misplaced === 1 ? 'record’s index isn’t its place' : 'records’ indexes aren’t their places'} in the table.`);
        const counted = new Map<string, number>();
        for (const x of records) if (x.nameIndex < names.length) counted.set(names[x.nameIndex].toUpperCase(), (counted.get(names[x.nameIndex].toUpperCase()) ?? 0) + 1);
        const twice = [...counted].filter(([, k]) => k > 1).map(([name]) => name);
        if (twice.length)
            warnings.push(`${n(twice.length)} ${twice.length === 1 ? 'name is' : 'names are'} in it more than once (${examples(twice)}): which file a game takes depends on where its search lands.`);
        // Files' data: in the data area, and each its own.
        const stored = (x: (typeof records)[number]) => (key ? padded(x.size) : x.size);
        const inTables = records.filter((x) => x.size && x.start < recordsEnd).length;
        if (inTables) warnings.push(`${n(inTables)} ${inTables === 1 ? 'file’s data starts' : 'files’ data start'} inside the header, names or records.`);
        const spans = records.filter((x) => x.size).sort((a, b) => a.start - b.start);
        let shared = 0;
        for (let i = 1; i < spans.length; i++) if (spans[i].start < spans[i - 1].start + stored(spans[i - 1])) shared++;
        if (shared) warnings.push(`${n(shared)} ${shared === 1 ? 'file’s data overlaps' : 'files’ data overlap'} another’s: they share bytes, which no MEG a game ships does.`);
        // Bytes between files (and after the last) that none uses: a place to hide data. The games' own leave a few
        // bytes of padding here and there (up to 3, in the Remastered Collection's and 8-Bit Armies' MUSIC and MODELS),
        // which is left alone.
        let unused = 0;
        let places = 0;
        let largest: [number, number] = [0, 0];
        let reach = spans.length ? spans[0].start : data.length;
        for (const x of [...spans, null]) {
            const next = x ? x.start : data.length;
            if (next - reach > 3) {
                unused += next - reach;
                places++;
                if (next - reach > largest[1]) largest = [reach, next - reach];
            }
            if (x) reach = Math.max(reach, x.start + stored(x));
        }
        if (unused)
            warnings.push(
                `${bytesLabel(unused)} between its files ${places === 1 ? 'isn’t' : `(in ${n(places)} places) aren’t`} any file’s${places > 1 ? `; the most, ${bytesLabel(largest[1])} at ${n(largest[0])}` : `, at ${n(largest[0])}`}: no game reads ${unused === 1 ? 'it' : 'them'}, and data can be hidden there.`
            );
        if (l.dataStart !== undefined && spans.length && l.dataStart > spans[0].start)
            warnings.push(`Its header says the data starts at ${n(l.dataStart)}, after the first file’s, at ${n(spans[0].start)}.`);
        const dataStart = entries.length ? minOf(entries.map((e) => e.offset)) : recordsEnd;
        // Each file where it lies, and what's between them.
        const placed = () => {
            const files = entries
                .filter((e) => e.size && e.offset >= dataStart)
                .sort((a, b) => a.offset - b.offset)
                .slice(0, 5_000)
                .map((e) => {
                    const folder = e.meta!.Folder;
                    return field(
                        e.label,
                        e.offset,
                        Math.min(key ? padded(e.size) : e.size, data.length - e.offset),
                        bytesLabel(e.size),
                        `The file, as it’s stored${folder ? `. It goes in ${folder}` : ''}.`
                    );
                });
            const all = entries.length > 5_000 ? files.at(-1)!.offset + files.at(-1)!.length : data.length;
            const out = fillGaps(data, files, dataStart, all, 'Not any file’s').map((f) => (f.note ? f : { ...f, note: 'Between files: no record points here, so the game never reads it.' }));
            return all < data.length ? [...out, field('More files', all, data.length - all, '', 'More of the same: an archive this big has more than are shown one by one.')] : out;
        };
        const total = entries.reduce((n, e) => n + e.size, 0);
        const folders = new Set(entries.map((e) => e.meta!.Folder));
        return {
            title: `Petroglyph MEG archive (version ${l.version}${key ? ', encrypted' : ''})`,
            summary: [
                ['Version', String(l.version)],
                ...(key ? [['Encrypted', `AES-128, with ${whose(key.game)} key; decrypted`] as [string, string]] : []),
                ['Files', String(entries.length)],
                ['Folders', String(folders.size)],
                ['Data', bytesLabel(total)],
            ],
            fields: [
                { ...field('Header', 0, l.header, `${n(l.files)} files`, HEADER_NOTE, 'Header'), children: headerFields },
                {
                    ...field(
                        'File names',
                        l.header,
                        namesEnd - l.header,
                        `${n(names.length)} names${key ? ', encrypted' : ''}`,
                        `The names of all the files.${key ? ` Encrypted as one block with AES, and shown decrypted, with ${whose(key.game)} key.` : ''}`,
                        'Filename Table'
                    ),
                    children:
                        l.encrypted && l.header + read.end < namesEnd
                            ? [
                                  ...nameFields.fields,
                                  field(
                                      'Padding',
                                      l.header + read.end,
                                      namesEnd - l.header - read.end,
                                      bytesLabel(namesEnd - l.header - read.end),
                                      'Fills out the last 16 bytes, as AES encrypts 16 at a time.'
                                  ),
                              ]
                            : nameFields.fields,
                },
                {
                    ...field('File records', namesEnd, recordsEnd - namesEnd, `${n(records.length)} records`, 'Where each file is, sorted by the checksums of their names.', 'File Table'),
                    children: recordFields.fields,
                },
                ...(dataStart > recordsEnd ? [field('Padding', recordsEnd, dataStart - recordsEnd, bytesLabel(dataStart - recordsEnd), 'Not used: the first file starts after it.')] : []),
                {
                    ...field(
                        'File data',
                        dataStart,
                        data.length - dataStart,
                        bytesLabel(data.length - dataStart),
                        `The files themselves.${key ? ' Each is encrypted on its own, and filled out to a multiple of 16 bytes.' : ' They’re not packed.'}`,
                        'file data'
                    ),
                    children: placed(),
                },
            ],
            entries,
            ...(overlays.length ? { overlays } : {}),
            warnings,
        };
    },
};

export default parser;
