import { Bytes, bytesLabel, dosDateTime, field, fillGaps } from '../core/bytes';
import { crc32 } from '../core/crc32';
import { explode } from '../core/explode';
import { h } from '../core/field-reader';
import { inflate } from '../core/inflate';
import { Budget, MAX_BYTES, TooBig } from '../core/limits';
import { Listed } from '../core/listed';
import { lzmaProperties, unlzma } from '../core/lzma';
import type { Entry, Field, FormatParser, Preview, TableRow } from '../core/types';
import { dosText } from './westwood/dune2-text';
import {
    CENTRAL,
    centralHeader,
    dataFields,
    DESCRIPTOR,
    descriptor,
    DIGITAL_SIGNATURE,
    digitalSignature,
    END,
    END64,
    endRecord,
    endRecord64,
    HOSTS,
    isLink,
    LOCAL,
    localHeader,
    LOCATOR,
    locator64,
    methodName,
    signingBlock,
    STRENGTHS,
} from './zip-fields';
import { openZipAes, openZipCrypto, passwordBytes } from './zip-crypt';
import { sniffZip } from './zip-sniff';
import { readOffice } from './ooxml';
import { stepBudget } from '../core/steps';
import { spriteSequence } from './meg/sprite-sequence';

/**
 * ZIP archives (PKWARE, 1989): .zip files, and what's built on them: Java's .jar (Internet Explorer 3's classes.zip),
 * Office's .docx, .xlsx and .pptx, OpenDocument, EPUB, Android's .apk. Each file is its own header ("PK", 3, 4: the
 * version needed, flags, how it's compressed, its DOS date and time, CRC-32, sizes packed and unpacked, its name and
 * extra fields), its packed data, and, when the header couldn't know the sizes yet (flag 8), a descriptor after the data
 * with them. Then the central directory: an entry for each file ("PK", 1, 2) with the same and more (the system it was
 * made on, its attributes, a comment, where its header is). Last, the end record ("PK", 5, 6: how many files, where
 * the directory is, the archive's comment). ZIP64 adds a bigger end record and its locator before it, and extra fields
 * holding 64-bit sizes and offsets, for archives over 4 GB or 65,535 files.
 *
 * Programs read a ZIP from its directory, or from the files' own headers in order: an archive whose two disagree shows
 * each something different, which malware has used to get past scanners. So both are read, and compared.
 *
 * An Android app signed since Android 7 has its signature between the files and the directory, where nothing points.
 *
 * Unpacked here: stored (0), Deflate (8), PKWARE's DCL implode (10) and LZMA (14). Others are listed. Encrypted files are
 * opened with the password (zip-crypt.ts), but for PKWARE's strong encryption, which is only listed.
 * The records are broken into fields in zip-fields.ts, which says where the extra fields' layouts come from.
 * See PKWARE's APPNOTE.TXT, version 6.3.10 (https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT), and
 * Info-ZIP's extra fields (its proginfo/extrafld.txt) for the ones it names.
 */

const UNPACKED = new Set([0, 8, 10, 14]);
/** How many AES keys are made for one archive: each takes thousands of hashes. */
const MAX_KEYS = 5000;
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** One file, as the directory and its own header say. */
interface Item {
    name: string;
    flags: number;
    method: number;
    date: string;
    crc: number;
    packed: number;
    size: number;
    local: number;
    host: number;
    comment: string;
    /** The system's attributes for it: Unix's mode in the top 16 bits. */
    attributes: number;
    /** WinZip's AES, when it's encrypted with that: 1 to 3 for 128, 192 and 256 bits. */
    aes: number;
    /** With AES: its version (2 for AE-2, which leaves the CRC out), and how the file was packed before (`method` is then 99). */
    vendorVersion: number;
    packedAs: number;
    /** Its sizes are in a descriptor after its data, and there's no directory to say them: it can't be taken out. */
    unknown?: boolean;
    /** Where its data is and ends (with a descriptor, past that), once its own header is read. */
    dataAt?: number;
    end?: number;
}

const parser: FormatParser = {
    parse(data, context) {
        const b = new Bytes(data);
        const warnings: string[] = [];
        const fields: Field[] = [];
        const u64 = (at: number) => b.u32(at) + b.u32(at + 4) * 2 ** 32;
        const name = (at: number, length: number, utf8: boolean) => {
            const bytes = data.subarray(at, Math.min(data.length, at + length));
            return utf8 ? new TextDecoder().decode(bytes) : dosText(bytes);
        };

        // The end record: the last "PK", 5, 6 whose comment fits in what's left (the comment can be up to 65,535 bytes).
        let endAt = -1;
        for (let at = data.length - 22; at >= Math.max(0, data.length - 22 - 0xffff); at--) {
            if (b.u32(at) === END && at + 22 + b.u16(at + 20) <= data.length) {
                endAt = at;
                break;
            }
        }

        // A ZIP starts with a file's header; one with something in front of it (a self-extractor's program) is read
        // when it's opened as a ZIP, from its end record.
        if (!sniffZip(data) && endAt < 0) throw new Error('This isn’t a ZIP archive: it doesn’t start with a file’s header, and has no end record.');
        const items: Item[] = [];
        let directoryAt = 0;
        let directoryEnd = 0;
        let base = 0;
        let end = data.length;
        let comment = '';
        if (endAt < 0) {
            // No end record: cut short, or never finished. What can be read is the files' own headers, in order.
            warnings.push('It has no end record, so no directory: it’s been cut short, or was never finished. Its files are read from their own headers, in order.');
            for (let at = 0; at + 30 <= data.length && b.u32(at) === LOCAL;) {
                const flags = b.u16(at + 6);
                const n = b.u16(at + 26);
                const item: Item = {
                    name: name(at + 30, n, !!(flags & 0x800)),
                    flags,
                    method: b.u16(at + 8),
                    date: dosDateTime(b.u16(at + 12), b.u16(at + 10)),
                    crc: b.u32(at + 14),
                    packed: b.u32(at + 18),
                    size: b.u32(at + 22),
                    local: at,
                    host: 0,
                    comment: '',
                    attributes: 0,
                    aes: 0,
                    vendorVersion: 0,
                    packedAs: 0,
                };
                items.push(item);
                // With a descriptor, the header doesn't know the size: the walk can't go on past it.
                if (flags & 8) {
                    item.unknown = true;
                    break;
                }
                at += 30 + n + b.u16(at + 28) + item.packed;
            }
        } else {
            let count = b.u16(endAt + 10);
            let size = b.u32(endAt + 12);
            let offset = b.u32(endAt + 16);
            const commentLength = b.u16(endAt + 20);
            comment = dosText(data.subarray(endAt + 22, endAt + 22 + commentLength));
            end = endAt + 22 + commentLength;
            const disk = b.u16(endAt + 4);
            if (disk || b.u16(endAt + 6) || b.u16(endAt + 8) !== count)
                warnings.push(`It’s part ${disk + 1} of an archive split across disks: only the files whose data is in this part can be taken out.`);
            fields.push({
                ...field('End record', endAt, 22 + commentLength, plural(count, 'file'), 'Where programs start: it says where the directory is.', 'end of central directory record'),
                children: endRecord(data, endAt, end),
            });
            let directoryEnds = endAt;
            // ZIP64: its locator right before the end record, pointing to the bigger end record.
            if (endAt >= 20 && b.u32(endAt - 20) === LOCATOR) {
                const at = u64(endAt - 12);
                fields.push({
                    ...field(
                        'ZIP64 locator',
                        endAt - 20,
                        20,
                        `Points to ${at.toLocaleString('en-US')}`,
                        'Says where the ZIP64 end record is. Programs that don’t know ZIP64 pass over it.',
                        'zip64 end of central directory locator'
                    ),
                    children: locator64(data, endAt - 20),
                });
                directoryEnds = endAt - 20;
                // Its offset counts from the archive's start, which may not be the file's.
                const at64 = at + 56 <= endAt - 20 && b.u32(at) === END64 ? at : endAt - 20 - 56 >= 0 && b.u32(endAt - 76) === END64 ? endAt - 76 : -1;
                if (at64 < 0) warnings.push('Its ZIP64 locator points to a ZIP64 end record that isn’t there.');
                else {
                    const recordSize = u64(at64 + 4);
                    count = u64(at64 + 32);
                    size = u64(at64 + 40);
                    offset = u64(at64 + 48);
                    const length = Math.min(Math.max(56, 12 + recordSize), endAt - 20 - at64);
                    fields.push({
                        ...field(
                            'ZIP64 end record',
                            at64,
                            length,
                            plural(count, 'file'),
                            'The end record again, with room for more than 65,535 files and 4 GB.',
                            'zip64 end of central directory record'
                        ),
                        children: endRecord64(data, at64, at64 + length),
                    });
                    directoryEnds = at64;
                }
            }
            // The directory ends where the end records start. If its offset says otherwise, something came before the
            // archive (a self-extracting program), and every offset in it counts from the archive's own start.
            directoryAt = offset;
            if (directoryEnds - size >= 0 && b.u32(directoryEnds - size) === CENTRAL && (offset + 4 > data.length || b.u32(offset) !== CENTRAL)) {
                base = directoryEnds - size - offset;
                directoryAt = directoryEnds - size;
            } else if (count && (offset + 4 > data.length || b.u32(offset) !== CENTRAL)) {
                warnings.push(`Its end record says the directory is at ${offset.toLocaleString('en-US')}, but it isn’t there: its files can’t be found.`);
                count = 0;
            }
            // A digital signature may follow the entries: the specification doesn't say whether the size counts it.
            const signatureAt = directoryAt + size;
            const signed = signatureAt + 6 <= directoryEnds && b.u32(signatureAt) === DIGITAL_SIGNATURE && signatureAt + 6 + b.u16(signatureAt + 4) === directoryEnds;
            if (count && directoryAt + size !== directoryEnds && !signed)
                warnings.push(
                    `Its directory is said to be ${bytesLabel(size)}, but it runs from ${directoryAt.toLocaleString('en-US')} to the end record at ${directoryEnds.toLocaleString('en-US')}.`
                );

            // The directory.
            const listed = new Listed('More entries', 'file header');
            let p = directoryAt;
            const stop = Math.min(directoryEnds, data.length);
            for (let i = 0; i < count; i++) {
                if (p + 46 > stop || b.u32(p) !== CENTRAL) {
                    warnings.push(`Its directory ends after ${plural(i, 'file')}, of the ${count.toLocaleString('en-US')} its end record says.`);
                    break;
                }
                const flags = b.u16(p + 8);
                const [n, extraLength, commentLength] = [b.u16(p + 28), b.u16(p + 30), b.u16(p + 32)];
                const item: Item = {
                    name: name(p + 46, n, !!(flags & 0x800)),
                    flags,
                    method: b.u16(p + 10),
                    date: dosDateTime(b.u16(p + 14), b.u16(p + 12)),
                    crc: b.u32(p + 16),
                    packed: b.u32(p + 20),
                    size: b.u32(p + 24),
                    local: b.u32(p + 42),
                    host: data[p + 5],
                    comment: name(p + 46 + n + extraLength, commentLength, !!(flags & 0x800)),
                    attributes: b.u32(p + 38),
                    aes: 0,
                    vendorVersion: 0,
                    packedAs: 0,
                };
                takeExtras(p + 46 + n, extraLength, item, p + 46);
                items.push(item);
                const length = Math.min(46 + n + extraLength + commentLength, stop - p);
                const at = p;
                listed.add(
                    field(item.name, p, length, `${methodName(item.method)}, ${bytesLabel(item.size)}`, 'What the directory says about one file, and where that file is.', 'central directory header'),
                    () => centralHeader(data, at, at + length)
                );
                p += length;
            }
            if (items.length && p + 6 <= stop && b.u32(p) === DIGITAL_SIGNATURE) {
                const length = Math.min(6 + b.u16(p + 4), stop - p);
                listed.fields.push({
                    ...field('Digital signature', p, length, bytesLabel(length), 'PKWARE’s signature of the directory. It isn’t checked here.', 'digital signature'),
                    children: digitalSignature(data, p, p + length),
                });
                p += length;
            }
            directoryEnd = p;
            if (items.length)
                fields.push({
                    ...field(
                        'Directory',
                        directoryAt,
                        p - directoryAt,
                        plural(items.length, 'file'),
                        'Every file listed again, after the files themselves: a program can show what’s in the archive, and go to any file, without reading it all.',
                        'central directory structure'
                    ),
                    children: listed.fields,
                });
        }

        /** What the extra fields from `at` say that the header has no room for, put into `item`: ZIP64's sizes, a name in UTF-8, AES. */
        function takeExtras(at: number, length: number, item: Item, nameAt: number): void {
            const stop = Math.min(data.length, at + length);
            for (let p = at; p + 4 <= stop;) {
                const id = b.u16(p);
                const size = Math.min(b.u16(p + 2), stop - p - 4);
                const v = p + 4;
                if (id === 0x0001) {
                    // Only the values the header left at 0xFFFFFFFF are here, in this order.
                    let q = v;
                    for (const key of ['size', 'packed', 'local'] as const)
                        if (item[key] === 0xffffffff && q + 8 <= v + size) {
                            item[key] = u64(q);
                            q += 8;
                        }
                } else if (id === 0x7075 && size >= 5 && data[v] === 1 && b.u32(v + 1) === crc32(data.subarray(nameAt, at))) {
                    item.name = new TextDecoder().decode(data.subarray(v + 5, v + size));
                } else if (id === 0x9901 && size >= 7 && STRENGTHS[data[v + 4]]) {
                    item.aes = data[v + 4];
                    item.vendorVersion = b.u16(v);
                    item.packedAs = b.u16(v + 5);
                }
                p = v + size;
            }
        }

        // Something before the archive only explains a directory that isn't where the end record says if the files'
        // headers are then where it puts them. If they're where the offsets say as they are, the end record is wrong.
        const signature = (at: number) => (at >= 0 && at + 4 <= data.length ? b.u32(at) : -1);
        const headers = (from: number) => items.reduce((n, x) => n + (signature(from + x.local) === LOCAL ? 1 : 0), 0);
        if (base && headers(0) > headers(base)) {
            warnings.push(`Its end record says the directory is at ${(directoryAt - base).toLocaleString('en-US')}, but it’s at ${directoryAt.toLocaleString('en-US')}.`);
            base = 0;
        }

        // Each file's own header, compared with the directory; then its data, unpacked.
        const entries: Entry[] = [];
        const rows: TableRow[] = [];
        const steps = stepBudget();
        const fileFields = new Listed(null, undefined, { fields: 20_000, files: 3_000, steps });
        // The encrypted files: with the password, each is tried; one it doesn't open may have another.
        const passwords = context.password ? passwordBytes(context.password) : [];
        const ciphers = new Set<string>();
        const ciphertext = new Budget('Its files, decrypted,');
        const changed: string[] = [];
        let encrypted = 0;
        let lockedFiles = 0;
        let opened = 0;
        let refused = 0;
        let derived = 0;
        let unmade = 0;
        /** A file's packed data, decrypted; null when the password isn't its. */
        const decrypt = (item: Item, method: number, packed: Uint8Array, time: number): { data: Uint8Array; intact: boolean } | null => {
            for (const password of passwords) {
                if (item.aes) {
                    derived++;
                    const open = openZipAes(packed, password, item.aes);
                    if (open) return open;
                    continue;
                }
                const open = openZipCrypto(packed, password, item.flags & 8 ? [time >>> 8, item.crc >>> 24] : [item.crc >>> 24]);
                if (!open) continue;
                // One wrong password in 256 gets this far: only what it unpacks to tells.
                try {
                    const limit = Math.min(item.size, MAX_BYTES);
                    if (crc32(open.length || item.size ? unpack(method, item.size, open, limit) : open) === item.crc) return { data: open, intact: true };
                } catch {
                    // Not what was encrypted.
                }
            }
            return null;
        };
        const climbing: string[] = [];
        const rooted: string[] = [];
        const budget = new Budget('Its files, unpacked');
        let overBudget = false;
        const disagree: string[] = [];
        const counts = { crc: 0, failed: 0, skipped: 0 };
        const seen = new Map<string, number>();
        for (const item of items) {
            const at = base + item.local;
            let note = '';
            // Before the start: its front is cut off, or the end record gives the wrong place for the directory.
            if (at < 0 || at + 30 > data.length || b.u32(at) !== LOCAL) {
                warnings.push(`${item.name}’s header isn’t where the directory says (${(at < 0 ? item.local : at).toLocaleString('en-US')}): it can’t be taken out.`);
                rows.push(row(item, 'its header isn’t there'));
                continue;
            }
            const flags = b.u16(at + 6);
            const [n, extraLength] = [b.u16(at + 26), b.u16(at + 28)];
            const own: Item = { ...item, name: name(at + 30, n, !!(flags & 0x800)), flags, method: b.u16(at + 8), crc: b.u32(at + 14), packed: b.u32(at + 18), size: b.u32(at + 22) };
            takeExtras(at + 30 + n, extraLength, own, at + 30);
            // Programs that go by the headers in order see the header's; those that go by the directory, its.
            const differences = [
                own.name !== item.name ? `its name (${JSON.stringify(own.name)})` : '',
                own.method !== item.method ? `how it’s compressed (${methodName(own.method)})` : '',
                !(flags & 8) && own.crc !== item.crc ? 'its CRC' : '',
                !(flags & 8) && (own.packed !== item.packed || own.size !== item.size) ? `its sizes (${bytesLabel(own.packed)} packed, ${bytesLabel(own.size)})` : '',
            ].filter(Boolean);
            if (differences.length) disagree.push(`${item.name}: its own header gives ${differences.join(', ')}`);
            const dataAt = at + 30 + n + extraLength;
            let dataEnd = dataAt + item.packed;
            if (dataEnd > data.length) {
                warnings.push(`${item.name}’s data runs past the end of the file: it’s been cut short.`);
                dataEnd = data.length;
            }
            // The descriptor: its signature was left out at first, and its sizes are 8 bytes in ZIP64, which nothing says
            // outright. The layout with the directory's values in it is the one; failing that, what the header suggests.
            const packedEnd = dataEnd;
            let after: { signed: boolean; wide: boolean } | null = null;
            if (flags & 8 && !item.unknown && dataEnd + 12 <= data.length) {
                const matches = [true, false]
                    .flatMap((signed) => [false, true].map((wide) => ({ signed, wide })))
                    .find(({ signed, wide }) => {
                        const p = dataEnd + (signed ? 4 : 0);
                        if ((signed && b.u32(dataEnd) !== DESCRIPTOR) || p + (wide ? 20 : 12) > data.length || b.u32(p) !== item.crc) return false;
                        return wide ? u64(p + 4) === item.packed && u64(p + 12) === item.size : b.u32(p + 4) === item.packed && b.u32(p + 8) === item.size;
                    });
                const signed = b.u32(dataEnd) === DESCRIPTOR;
                const wide = b.u32(at + 18) === 0xffffffff && b.u32(at + 22) === 0xffffffff;
                if (matches) after = matches;
                else if (![LOCAL, CENTRAL].includes(b.u32(dataEnd)) && dataEnd + (signed ? 4 : 0) + (wide ? 20 : 12) <= data.length) {
                    after = { signed, wide };
                    disagree.push(`${item.name}: the descriptor after its data gives another CRC or other sizes`);
                }
                if (after) dataEnd += (after.signed ? 4 : 0) + (after.wide ? 20 : 12);
            }
            item.dataAt = dataAt;
            item.end = dataEnd;
            const whole = field(item.name, at, dataEnd - at, `${bytesLabel(item.size)}, ${methodName(item.method)}`, 'One file: its header, then its data.', 'file');
            fileFields.add(whole, () => {
                const headerEnd = Math.min(dataAt, data.length);
                return [
                    {
                        ...field('Header', at, headerEnd - at, own.name, 'What the file is, and how it’s packed. The directory says the same again.', 'local file header'),
                        children: localHeader(data, at, headerEnd),
                    },
                    ...(packedEnd > dataAt ? dataFields(data, dataAt, packedEnd, item, steps) : []),
                    ...(after
                        ? [
                              {
                                  ...field(
                                      'Descriptor',
                                      packedEnd,
                                      dataEnd - packedEnd,
                                      `CRC ${h(b.u32(packedEnd + (after.signed ? 4 : 0)), 8)}`,
                                      'The CRC and sizes, written after the data: the archive was made in one go, without going back to fill in the header.',
                                      'data descriptor'
                                  ),
                                  children: descriptor(data, packedEnd, after.signed, after.wide),
                              },
                          ]
                        : []),
                ];
            });

            // What a careless extractor would do with the name.
            const path = item.name.replace(/\\/g, '/');
            if (/^[A-Za-z]:|(^|\/)\.\.(\/|$)/.test(path)) {
                note = 'its name climbs out of the folder it’s extracted to';
                climbing.push(item.name);
            } else if (path.startsWith('/')) {
                note = 'its name starts at the top of the disk';
                rooted.push(item.name);
            }
            seen.set(path.toLowerCase(), (seen.get(path.toLowerCase()) ?? 0) + 1);
            const folder = path.endsWith('/') && !item.size;
            if (folder) {
                rows.push(row(item, 'a folder'));
                continue;
            }
            if (item.flags & 1) {
                encrypted++;
                const cipher = item.aes ? STRENGTHS[item.aes] : item.flags & 0x40 ? 'PKWARE’s strong encryption' : 'PKWARE’s old cipher, which is weak';
                ciphers.add(cipher);
                const openable = !item.unknown && (!!item.aes || !(item.flags & 0x40)) && UNPACKED.has(item.aes ? item.packedAs : item.method);
                if (!openable || !passwords.length) {
                    if (openable) lockedFiles++;
                    rows.push(row(item, `encrypted (${cipher}): not taken out`));
                    continue;
                }
            }
            if (item.unknown) {
                rows.push(row(item, 'its sizes are after its data, and with no directory, where that ends can’t be told'));
                continue;
            }
            const method = item.aes ? item.packedAs : item.method;
            if (!UNPACKED.has(method)) {
                counts.skipped++;
                rows.push(row(item, `${methodName(method)} isn’t unpacked here`));
                continue;
            }
            if (item.aes && derived >= MAX_KEYS) {
                unmade++;
                rows.push(row(item, 'encrypted: past how many the app opens in one archive'));
                continue;
            }
            if (overBudget) {
                rows.push(row(item, 'past what the app unpacks for one file'));
                continue;
            }
            let packed = data.subarray(dataAt, Math.min(dataAt + item.packed, data.length));
            const sealed = (item.flags & 1) !== 0;
            let out: Uint8Array;
            try {
                budget.take(item.size);
                if (sealed) {
                    ciphertext.take(packed.length);
                    const open = decrypt(item, method, packed, b.u16(at + 10));
                    if (!open) {
                        refused++;
                        rows.push(row(item, 'encrypted, and the password given doesn’t open it: it has another, or is damaged'));
                        continue;
                    }
                    opened++;
                    if (!open.intact) changed.push(item.name);
                    packed = open.data;
                }
                const limit = Math.min(item.size, MAX_BYTES);
                // Nothing at all, though Deflate has an end even for nothing: how some programs write folders.
                out = packed.length === 0 && item.size === 0 ? new Uint8Array(0) : unpack(method, item.size, packed, limit);
            } catch (e) {
                if (e instanceof TooBig && /^Its files, (unpacked|decrypted)/.test(e.message)) {
                    overBudget = true;
                    warnings.push(
                        `Its files would unpack to more than the app allows for one file: ${item.name} and those after it aren’t taken out. Sizes like that mean a damaged archive, or one made to exhaust memory (a zip bomb).`
                    );
                    rows.push(row(item, 'past what the app unpacks for one file'));
                    continue;
                }
                counts.failed++;
                warnings.push(
                    e instanceof TooBig
                        ? `${item.name} unpacks to more than the ${bytesLabel(item.size)} it says: it’s damaged, or made to exhaust memory.`
                        : `${item.name} can’t be unpacked: ${e instanceof Error ? e.message : e}`
                );
                rows.push(row(item, 'can’t be unpacked'));
                continue;
            }
            if (out.length !== item.size) {
                counts.failed++;
                warnings.push(`${item.name} unpacks to ${bytesLabel(out.length)}, not the ${bytesLabel(item.size)} it says.`);
            }
            // AE-2 leaves the CRC at 0: its authentication code is what checks it.
            if (item.aes && item.vendorVersion === 2 && !item.crc) whole.value += ', decrypted';
            else {
                const right = crc32(out) === item.crc;
                if (!right) counts.crc++;
                whole.value += `${sealed ? ', decrypted' : ''}${right ? ', matches its CRC' : ', doesn’t match its CRC'}`;
            }
            if (sealed) note ||= 'decrypted with the password';
            // Unix's links are files holding what they lead to. One leading out, then a file put "inside" it, writes there.
            if (isLink(item.host, item.attributes) && out.length < 4096) {
                const target = new TextDecoder().decode(out);
                note ||= `a symbolic link to ${target}`;
                if (leadsOut(path, target)) warnings.push(`${item.name} is a symbolic link to ${target}, outside the folder it’s extracted to: a file extracted through it would be written there.`);
            }
            entries.push({ name: path.replace(/^\/+/, ''), label: path, offset: at, size: out.length, data: out, meta: { Date: item.date } });
            rows.push(row(item, note));
        }
        const some = (names: string[]) => `${names.slice(0, 3).join(', ')}${names.length > 3 ? `, and ${(names.length - 3).toLocaleString('en-US')} more` : ''}`;
        if (climbing.length === 1) warnings.push(`${climbing[0]}: its name climbs out of the folder it’s extracted to: a program extracting it without care would write outside that folder.`);
        else if (climbing.length)
            warnings.push(
                `${plural(climbing.length, 'name')} climb out of the folder they’re extracted to: a program extracting them without care would write outside that folder (${some(climbing)}).`
            );
        if (rooted.length)
            warnings.push(
                `${plural(rooted.length, 'name')} ${rooted.length === 1 ? 'starts' : 'start'} with “/”, the top of the disk, though names in a ZIP shouldn’t. Most programs drop it; one that doesn’t would write there, not in the folder picked (${some(rooted)}).`
            );
        if (unmade)
            warnings.push(
                `${plural(unmade, 'encrypted file')} ${unmade === 1 ? 'isn’t' : 'aren’t'} opened: each takes thousands of steps to decrypt, and the app stops after ${MAX_KEYS.toLocaleString('en-US')} in one archive.`
            );
        if (changed.length)
            warnings.push(
                `${plural(changed.length, 'file')} ${changed.length === 1 ? 'doesn’t' : 'don’t'} match ${changed.length === 1 ? 'its' : 'their'} authentication code: damaged, or changed after being encrypted (${some(changed)}).`
            );
        if (disagree.length)
            warnings.push(
                `${plural(disagree.length, 'file')}${disagree.length === 1 ? '’s' : '’'} own headers disagree with the directory, so programs that read one or the other see different files: ${disagree.slice(0, 3).join('; ')}${disagree.length > 3 ? `; and ${disagree.length - 3} more` : ''}.`
            );
        if (counts.crc)
            warnings.push(`${plural(counts.crc, 'file')} ${counts.crc === 1 ? 'doesn’t' : 'don’t'} match ${counts.crc === 1 ? 'its' : 'their'} CRC: damaged, or changed after the archive was made.`);
        const twice = [...seen].filter(([, k]) => k > 1);
        if (twice.length)
            warnings.push(
                `${plural(twice.length, 'name')} ${twice.length === 1 ? 'is' : 'are'} in it more than once (${twice
                    .slice(0, 3)
                    .map(([nm]) => nm)
                    .join(', ')}): which one a program takes out differs.`
            );

        // Files sharing their data: a zip bomb's trick, or damage.
        const spans = items.filter((x) => x.end !== undefined).sort((x, y) => x.local - y.local);
        let overlaps = 0;
        for (let i = 1; i < spans.length; i++) if (base + spans[i].local < spans[i - 1].end!) overlaps++;
        if (overlaps) warnings.push(`${plural(overlaps, 'file')} ${overlaps === 1 ? 'overlaps' : 'overlap'} the one before: they share data, as a zip bomb’s do, or the archive is damaged.`);

        // Files' headers the directory doesn't list: what a program going by the directory never shows.
        const block = endAt >= 0 && items.length ? signingBlock(data, directoryAt) : null;
        if (block) {
            fields.push({
                ...field(
                    'APK signing block',
                    block.at,
                    directoryAt - block.at,
                    block.schemes.length ? `Signature version ${block.schemes.join(', ')}` : 'No signature known here',
                    'What Android signs an app with: it covers the whole file but itself. The signatures aren’t checked here.',
                    'APK Signing Block'
                ),
                children: block.fields,
            });
            block.certificates.forEach((c, i) => entries.push({ name: null, label: `Signer’s certificate ${i + 1}`, offset: c.at, size: c.data.length, data: c.data, format: 'x509' }));
        }
        // The end record can put the directory anywhere, past the end of the file too.
        const filesEnd = Math.min(data.length, endAt < 0 ? (spans.at(-1)?.end ?? data.length) : (block?.at ?? directoryAt));
        const hidden: string[] = [];
        let covered = Math.max(0, base);
        let shown = 0;
        const claimed = new Set(spans.map((x) => base + x.local));
        for (const s of [...spans, null]) {
            const to = s ? base + s.local : filesEnd;
            for (let at = covered; at + 30 <= to; at++) {
                if (b.u32(at) !== LOCAL || claimed.has(at)) continue;
                const n = b.u16(at + 26);
                if (at + 30 + n > to) continue;
                hidden.push(name(at + 30, n, !!(b.u16(at + 6) & 0x800)));
                // Its fields: its data too, when its header says how much there is and that fits before what's listed.
                if (endAt < 0 || at < shown || hidden.length > 3000) continue;
                const dataAt = Math.min(at + 30 + n + b.u16(at + 28), to);
                const [flags, method, packed] = [b.u16(at + 6), b.u16(at + 8), b.u32(at + 18)];
                const whole = !(flags & 8) && dataAt + packed <= to;
                shown = whole ? dataAt + packed : dataAt;
                fileFields.add(
                    field(
                        hidden.at(-1)!,
                        at,
                        shown - at,
                        'Not in the directory',
                        'A file the directory doesn’t list: programs going by the directory don’t show it, and it isn’t taken out here.',
                        'file'
                    ),
                    () => [
                        {
                            ...field('Header', at, dataAt - at, hidden.at(-1)!, 'What the file is, and how it’s packed.', 'local file header'),
                            children: localHeader(data, at, dataAt),
                        },
                        ...(whole && packed ? dataFields(data, dataAt, shown, { flags, method, aes: 0 }, steps) : []),
                    ]
                );
            }
            if (s) covered = Math.max(covered, s.end!);
        }
        if (hidden.length && endAt >= 0)
            warnings.push(
                `${plural(hidden.length, 'file')} ${hidden.length === 1 ? 'is' : 'are'} in it that the directory doesn’t list, which programs going by the directory never show: ${hidden
                    .slice(0, 5)
                    .map((x) => JSON.stringify(x))
                    .join(', ')}.`
            );

        if (!sniffZip(data) && !items.length) throw new Error('This isn’t a ZIP archive: it has what looks like an end record, but no files where it says.');
        fields.push(...fileFields.fields);
        // Bytes before its first file (or its directory, when it has no files): a self-extractor's program, or worse.
        const first = Math.min(spans.length ? base + spans[0].local : Infinity, endAt >= 0 && directoryAt < data.length ? directoryAt : Infinity);
        if (Number.isFinite(first) && first > 0)
            fields.push(
                field(
                    'Before the archive',
                    0,
                    first,
                    bytesLabel(first),
                    base ? 'Its offsets count from after this: a self-extracting archive’s program, or something put in front.' : 'Its offsets count from the file’s start, this included.'
                )
            );

        const has = (file: string) => items.some((x) => x.name === file);
        // Apps signed as .jar files are have a META-INF/MANIFEST.MF too. The SDK's android.jar has an app's manifest, but
        // Java's classes: an app has them as .dex.
        const office = has('[Content_Types].xml') ? readOffice(entries, context) : null;
        const kind = office
            ? office.kind
            : has('AndroidManifest.xml') && !items.some((x) => x.name.endsWith('.class'))
              ? has('classes.jar')
                  ? 'Android library (.aar)'
                  : 'Android app (.apk)'
              : has('META-INF/MANIFEST.MF')
                ? 'Java archive (.jar)'
                : items[0]?.name === 'mimetype'
                  ? `OpenDocument or EPUB (${new TextDecoder().decode(entries.find((e) => e.name === 'mimetype')?.data.subarray(0, 80) ?? new Uint8Array(0)) || 'its type unread'})`
                  : '';
        // oneSafe, a password manager by Lunabee, backs up to a ZIP, its names starting with "/": "keys.plist", a folder
        // for each category ("c_…") and, in it, each item ("i_…"). Worked out from the names in one such backup: what its
        // files hold wasn't seen.
        const oneSafe = has('keys.plist') && items.some((x) => x.name.startsWith('/contextKeys/')) && items.some((x) => /^\/RootUserDocument\/c_[^/]+\//.test(x.name));
        const count = (pattern: RegExp) => items.filter((x) => pattern.test(x.name)).length;
        // A sprite's frames (the Remastered Collection's TGAs and their placements): played as the animation they are.
        const sequence = spriteSequence(entries);
        if (sequence) warnings.push(...sequence.warnings);
        const methods = [...new Set(items.map((x) => methodName(x.method)))];
        const unpacked = [...UNPACKED].map(methodName);
        const hosts = [...new Set(items.map((x) => HOSTS[x.host] ?? `system ${x.host}`))];
        const stem = (context.name ?? context.label ?? 'archive').replace(/^.*[\\/]/, '');
        const files: Preview = {
            kind: 'table',
            columns: [
                { key: 'name', label: 'Name' },
                { key: 'size', label: 'Size', numeric: true },
                { key: 'packed', label: 'Packed', numeric: true },
                { key: 'method', label: 'Compression' },
                { key: 'date', label: 'Date' },
                { key: 'note', label: 'Note' },
            ],
            groups: ['Files'],
            rows,
        };
        if (office) {
            for (const e of entries) if (e.name !== null && office.binary.has(e.name)) e.format = 'xlsb-part';
            warnings.push(...office.warnings);
            for (const r of rows) r.cells.note ||= office.notes.get(r.cells.name) ?? '';
            for (const f of fileFields.fields) if (office.notes.has(f.name)) f.note = `One file: ${office.notes.get(f.name)}. Its header, then its data.`;
        }
        const views = [...(office?.items ?? []), ...(sequence ? [{ title: 'Animation', preview: sequence.preview }] : [])];
        return {
            title: office?.title ?? (oneSafe ? 'oneSafe backup' : 'ZIP archive'),
            summary: [
                ...(office?.summary ?? []),
                ...(oneSafe
                    ? ([
                          ['Kind', 'Backup of oneSafe, a password manager, as a ZIP archive'],
                          [
                              'Holds',
                              `${plural(count(/^\/RootUserDocument\/(c_[^/]+\/)+i_[^/]+\/item-info\.plist$/), 'item')} in ${plural(count(/^\/RootUserDocument\/(c_[^/]+\/)+category-info\.plist$/), 'category', 'categories')}`,
                          ],
                      ] as [string, string][])
                    : []),
                ...(kind ? [['Kind', kind] as [string, string]] : []),
                ['Files', `${items.filter((x) => !x.name.endsWith('/')).length.toLocaleString('en-US')}, ${bytesLabel(items.reduce((n, x) => n + x.size, 0))} unpacked`],
                ['Compression', methods.join(', ') || 'none'],
                ...(endAt >= 0 && items.length ? [['Made on', hosts.join(', ')] as [string, string]] : []),
                ...(counts.skipped
                    ? [['Not unpacked', `${plural(counts.skipped, 'file')}, in ${methods.filter((m) => !unpacked.includes(m) && m !== methodName(99)).join(' and ')}`] as [string, string]]
                    : []),
                ...(encrypted ? [['Encrypted', `${plural(encrypted, 'file')}, with ${[...ciphers].join('; ')}`] as [string, string]] : []),
                ...(block?.schemes.length ? [['Signed', `as an Android app, signature version ${block.schemes.join(', ')}`] as [string, string]] : []),
                ...(base > 0 ? [['Before it', `${bytesLabel(base)}: ${stem} is a self-extracting archive, or has something in front`] as [string, string]] : []),
                ...(comment ? [['Comment', comment] as [string, string]] : []),
                ...(sequence ? [sequence.summary] : []),
            ],
            fields: fillGaps(data, fields, 0, end, 'Not pointed to').map(explained),
            preview: views.length ? { kind: 'stack', items: [...views, { title: 'Files', preview: files }] } : files,
            entries: [...(office?.entries ?? []), ...entries],
            ...(office?.alerts.length ? { alerts: office.alerts } : {}),
            end: Math.max(end, directoryEnd),
            warnings,
            ...(lockedFiles || refused
                ? {
                      locked: {
                          why: opened
                              ? `That password opened ${plural(opened, 'file')}, but not ${refused.toLocaleString('en-US')} more, which may have another.`
                              : `${lockedFiles === 1 ? 'A file in it is' : 'Its files are'} encrypted. With the password, ${lockedFiles === 1 ? 'it’s' : 'they’re'} decrypted here, in your browser, and can be opened.`,
                          ...(refused && !opened ? { wrong: true } : {}),
                      },
                  }
                : {}),
        };
    },
};

const GAPS: Record<string, string> = {
    Zeros: 'Zeros nothing in the archive points to: room left to put what follows at a round place.',
    'Not pointed to': 'Nothing in the archive says what this is, so programs pass over it. An archive changed in place can leave what was there before.',
};
const explained = (f: Field): Field => (!f.note && GAPS[f.name] ? { ...f, note: GAPS[f.name] } : f);

function unpack(method: number, unpacked: number, packed: Uint8Array, limit: number): Uint8Array {
    if (method === 0) return packed;
    if (method === 8) return inflate(packed, unpacked, limit, { raw: true });
    if (method === 10) return explode(packed, unpacked, limit).data;
    // LZMA: the version of its SDK, its properties' size (5) and the properties, before the data.
    const size = packed.length >= 9 ? packed[2] | (packed[3] << 8) : 0;
    if (size !== 5) throw new Error(`its LZMA properties are said to be ${bytesLabel(size)}: they’re 5.`);
    return unlzma(lzmaProperties(packed.subarray(4, 9)), packed.subarray(9), unpacked, limit).data;
}

/** Whether a link at `path` leads out of the folder the archive is extracted to. */
function leadsOut(path: string, target: string): boolean {
    if (/^\/|^[A-Za-z]:/.test(target)) return true;
    let depth = path.split('/').filter((s) => s && s !== '.').length - 1;
    for (const part of target.split('/')) {
        if (part === '..') depth--;
        else if (part && part !== '.') depth++;
        if (depth < 0) return true;
    }
    return false;
}

function row(item: Item, note: string): TableRow {
    return {
        group: 'Files',
        cells: {
            name: item.name,
            size: item.size.toLocaleString('en-US'),
            packed: item.packed.toLocaleString('en-US'),
            method: methodName(item.method),
            date: item.date,
            note,
        },
    };
}

export default parser;
