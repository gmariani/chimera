import { h, n } from '../../core/field-reader';
import { md5 } from '../../core/md5';
import { rc4 } from '../../core/rc4';
import { sha1 } from '../../core/sha1';
import { join, number, same, utf16 } from './office-crypt';
import { recordAt, u16, u32 } from './ppt-deck';

/**
 * Opening a Word, Excel or PowerPoint file up to 2003 that has a password to open it ([MS-OFFCRYPTO] 2.3.5 to 2.3.7,
 * https://learn.microsoft.com/openspecs/office_file_formats/ms-offcrypto). Each byte is encrypted in its place, so a stream
 * keeps its size, and what's decrypted is read as any other. There are three ways of doing it:
 *
 * - XOR obfuscation (Word and Excel 95, and later ones that are asked to): 16 bytes made from the password, over and over.
 * - RC4 with a 40-bit key (Word and Excel 97 on), by MD5.
 * - RC4 by the Windows CryptoAPI (Office 2002 on, and the only one PowerPoint has), by SHA-1, with keys of 40 to 128 bits.
 *   The properties are then encrypted too, in a stream of their own.
 *
 * What's encrypted, and how it's cut up, is each program's own: [MS-DOC] 2.2.6, [MS-XLS] 2.2.10, [MS-PPT] 2.3.7.
 */

/** What opens a stream, once the password is known to be right. */
export interface Key {
    /** Decrypts (or encrypts: it's the same) `data` as RC4's block `i`, from its first byte. */
    block(i: number, data: Uint8Array): Uint8Array;
}

export interface Rc4Method {
    /** Whether it's by the CryptoAPI, with SHA-1; if not, by the older way, with MD5. */
    api: boolean;
    keyBits: number;
    salt: Uint8Array;
    verifier: Uint8Array;
    verifierHash: Uint8Array;
    /** The properties aren't in a stream of their own, encrypted. */
    plainProperties: boolean;
}

const CIPHERS: Record<number, string> = { 0x6601: 'DES', 0x6602: 'RC2', 0x6603: 'Triple DES', 0x6609: 'Triple DES', 0x660e: 'AES', 0x660f: 'AES', 0x6610: 'AES' };

/** What an encryption header says (2.3.5.1, 2.3.6.1), or why no password can be tried. */
export function rc4Method(header: Uint8Array): Rc4Method | string {
    const major = u16(header, 0);
    const minor = u16(header, 2);
    const SHORT = 'its encryption header ends before what checks a password';
    if (major === 1 && minor === 1) {
        if (header.length < 52) return SHORT;
        return { api: false, keyBits: 40, salt: header.subarray(4, 20), verifier: header.subarray(20, 36), verifierHash: header.subarray(36, 52), plainProperties: true };
    }
    if (major < 2 || major > 4 || minor !== 2) return `its encryption is version ${n(major)}.${n(minor)}, and Office’s are 1.1, 2.2, 3.2 and 4.2`;
    const flags = u32(header, 4);
    const at = 12 + u32(header, 8);
    if (at + 60 > header.length) return SHORT;
    const cipher = u32(header, 20);
    const keyBits = u32(header, 28) || 40;
    if ((cipher && cipher !== 0x6801) || (!cipher && flags & 0x20))
        return `it’s encrypted with ${CIPHERS[cipher] ?? (cipher ? `cipher ${h(cipher, 4)}` : 'AES')}, and Office uses only RC4 for these files`;
    if (keyBits < 40 || keyBits > 128 || keyBits % 8) return `it says its key is ${n(keyBits)} bits, and one is 40 to 128, by eights`;
    return { api: true, keyBits, salt: header.subarray(at + 4, at + 20), verifier: header.subarray(at + 20, at + 36), verifierHash: header.subarray(at + 40, at + 60), plainProperties: !!(flags & 8) };
}

/** The key a password makes (2.3.5.2, 2.3.6.2), or null when it's not the right one (2.3.5.6, 2.3.6.4). */
export function rc4Key(m: Rc4Method, password: string): Key | null {
    const hash = m.api ? sha1 : md5;
    let first: Uint8Array;
    if (m.api) first = sha1(join(m.salt, utf16(password)));
    else {
        const part = join(md5(utf16(password)).subarray(0, 5), m.salt);
        first = md5(join(...Array.from({ length: 16 }, () => part))).subarray(0, 5);
    }
    const keyOf = (i: number) => {
        const last = hash(join(first, number(i)));
        if (!m.api) return last;
        const key = last.slice(0, m.keyBits / 8);
        // A 40-bit key is filled up with zeros to 128 bits; others are used as they are.
        return m.keyBits === 40 ? join(key, new Uint8Array(11)) : key;
    };
    const check = rc4(keyOf(0), join(m.verifier, m.verifierHash));
    if (!same(hash(check.subarray(0, 16)), check.subarray(16))) return null;
    return { block: (i, data) => rc4(keyOf(i), data) };
}

/** All of a stream, in blocks of `size` bytes, each with a key of its own. */
export function inBlocks(key: Key, data: Uint8Array, size: number): Uint8Array {
    const out = new Uint8Array(data.length);
    for (let at = 0, i = 0; at < data.length; at += size, i++) out.set(key.block(i, data.subarray(at, at + size)), at);
    return out;
}

// XOR obfuscation (2.3.7).

const PAD = [0xbb, 0xff, 0xff, 0xba, 0xff, 0xff, 0xb9, 0x80, 0x00, 0xbe, 0x0f, 0x00, 0xbf, 0x0f, 0x00];
const FIRST = [0xe1f0, 0x1d0f, 0xcc9c, 0x84c0, 0x110c, 0x0e10, 0xf1ce, 0x313e, 0x1872, 0xe139, 0xd40f, 0x84f9, 0x280c, 0xa96a, 0x4ec3];
/** Seven for each place of the password, one for each bit of the character there. */
// prettier-ignore
const MATRIX = [
    0xaefc, 0x4dd9, 0x9bb2, 0x2745, 0x4e8a, 0x9d14, 0x2a09,
    0x7b61, 0xf6c2, 0xfda5, 0xeb6b, 0xc6f7, 0x9dcf, 0x2bbf,
    0x4563, 0x8ac6, 0x05ad, 0x0b5a, 0x16b4, 0x2d68, 0x5ad0,
    0x0375, 0x06ea, 0x0dd4, 0x1ba8, 0x3750, 0x6ea0, 0xdd40,
    0xd849, 0xa0b3, 0x5147, 0xa28e, 0x553d, 0xaa7a, 0x44d5,
    0x6f45, 0xde8a, 0xad35, 0x4a4b, 0x9496, 0x390d, 0x721a,
    0xeb23, 0xc667, 0x9cef, 0x29ff, 0x53fe, 0xa7fc, 0x5fd9,
    0x47d3, 0x8fa6, 0x0f6d, 0x1eda, 0x3db4, 0x7b68, 0xf6d0,
    0xb861, 0x60e3, 0xc1c6, 0x93ad, 0x377b, 0x6ef6, 0xddec,
    0x45a0, 0x8b40, 0x06a1, 0x0d42, 0x1a84, 0x3508, 0x6a10,
    0xaa51, 0x4483, 0x8906, 0x022d, 0x045a, 0x08b4, 0x1168,
    0x76b4, 0xed68, 0xcaf1, 0x85c3, 0x1ba7, 0x374e, 0x6e9c,
    0x3730, 0x6e60, 0xdcc0, 0xa9a1, 0x4363, 0x86c6, 0x1dad,
    0x3331, 0x6662, 0xccc4, 0x89a9, 0x0373, 0x06e6, 0x0dcc,
    0x1021, 0x2042, 0x4084, 0x8108, 0x1231, 0x2462, 0x48c4,
];

/** The password as bytes, both ways 2.3.7.4 says to try: each character's low byte (its high one when that's 0), and Windows' Western code page. */
export function passwordBytes(password: string): number[][] {
    const low = Array.from({ length: password.length }, (_, i) => password.charCodeAt(i) & 0xff || password.charCodeAt(i) >> 8).slice(0, 15);
    const western = new TextDecoder('windows-1252').decode(Uint8Array.from({ length: 256 }, (_, i) => i));
    const ansi = Array.from(password, (c) => western.indexOf(c)).slice(0, 15);
    return ansi.includes(-1) || ansi.join() === low.join() ? [low] : [low, ansi];
}

/** The 16 bits the array is mixed with, and the 16 that check the password: what a file keeps (2.3.7.1, 2.3.7.2). */
export function xorCheck(password: readonly number[]): { key: number; check: number } {
    if (!password.length) return { key: 0, check: 0 };
    let key = FIRST[password.length - 1];
    let element = MATRIX.length - 1;
    for (const c of [...password].reverse()) for (let bit = 0x40; bit; bit >>= 1, element--) if (c & bit) key ^= MATRIX[element];
    let check = 0;
    for (const c of [password.length, ...password].reverse()) check = ((check & 0x4000 ? 1 : 0) | ((check << 1) & 0x7fff)) ^ c;
    return { key, check: check ^ 0xce4b };
}

/** The 16 bytes: the password, filled up, each mixed with half of the key in turn. */
function xorArray(password: readonly number[]): Uint8Array {
    const { key } = xorCheck(password);
    return Uint8Array.from([...password, ...PAD].slice(0, 16), (c, i) => {
        const v = c ^ (i & 1 ? key >> 8 : key & 0xff);
        return (v >> 1) | (v << 7);
    });
}

/** Word's way (2.3.7.6): a byte that's 0, or would become 0, is left as it is. */
export function xorWord(password: readonly number[], data: Uint8Array): Uint8Array {
    const array = xorArray(password);
    return data.map((v, i) => (v && v !== array[i & 15] ? v ^ array[i & 15] : v));
}

/** Excel's (2.3.7.3): each byte is turned by 5 bits too. The array starts at a place that depends on where the record is. */
function xorExcel(array: Uint8Array, data: Uint8Array, index: number): Uint8Array {
    return data.map((v, i) => {
        const x = v ^ array[(index + i) & 15];
        return (x >> 5) | (x << 3);
    });
}

// What each program encrypts.

/** Records whose contents aren't encrypted when the rest is ([MS-XLS] 2.2.10). */
export const CLEAR = new Set([2057, 47, 225, 312, 404, 405, 406]);
const FILE_PASS = 47;
const SHEET = 133;

/** An Excel stream's records, decrypted: those after the FilePass record, or all of them in a stream that has none of its own. */
function records(data: Uint8Array, fromStart: boolean, decrypt: (from: number, to: number, record: { at: number; size: number }) => Uint8Array): Uint8Array {
    const out = data.slice();
    let on = fromStart;
    for (let at = 0; at + 4 <= data.length;) {
        const type = u16(data, at);
        const size = u16(data, at + 2);
        const end = Math.min(data.length, at + 4 + size);
        // Where a sheet's records start isn't encrypted.
        const from = Math.min(end, at + 4 + (type === SHEET ? 4 : 0));
        if (on && !CLEAR.has(type) && from < end) out.set(decrypt(from, end, { at: at + 4, size }), from);
        if (type === FILE_PASS) on = true;
        at = end;
    }
    return out;
}

/** Where the FilePass record is, which says a workbook is encrypted; -1 when it has none. */
export function filePass(data: Uint8Array): number {
    // It's among the first records, before anything that's encrypted.
    for (let at = 0, i = 0; at + 4 <= data.length && i < 100; at += 4 + u16(data, at + 2), i++) {
        const type = u16(data, at);
        if (type === FILE_PASS) return at;
        if (type === 10 || (!type && !u16(data, at + 2))) break;
    }
    return -1;
}

const EXCEL_BLOCK = 1024;
export function workbookByRc4(key: Key, data: Uint8Array, fromStart = false): Uint8Array {
    const plain = inBlocks(key, data, EXCEL_BLOCK);
    return records(data, fromStart, (from, to) => plain.subarray(from, to));
}
export function workbookByXor(password: readonly number[], data: Uint8Array, fromStart = false): Uint8Array {
    const array = xorArray(password);
    return records(data, fromStart, (from, to, rec) => xorExcel(array, data.subarray(from, to), rec.at + rec.size + from - rec.at));
}

/** One of Word's streams, whose first bytes aren't encrypted: they count, all the same. */
export function wordStream(all: (data: Uint8Array) => Uint8Array, data: Uint8Array, plain: number): Uint8Array {
    const out = all(data);
    out.set(data.subarray(0, plain));
    return out;
}
export const WORD_BLOCK = 512;
/** How much of the FIB is left plain: from Word 97 on ([MS-DOC] 2.2.6), and in Word 6.0 and 95 (where LibreOffice starts, in sw/source/filter/ww8/ww8par.cxx). */
export const WORD_PLAIN = 68;
export const WORD_95_PLAIN = 52;

/** A presentation's objects: each is encrypted by itself, with its number as RC4's block. `objects` is where each is. */
export function presentationObjects(key: Key, data: Uint8Array, objects: ReadonlyMap<number, number>, session: number): Uint8Array {
    const out = data.slice();
    let done = 0;
    for (const [id, at] of [...objects].sort((a, b) => a[1] - b[1])) {
        // Objects don't overlap: two at one place, or one inside another, are only decrypted once.
        if (id === session || at < done || at + 8 > data.length) continue;
        const size = 8 + u32(key.block(id, data.subarray(at, at + 8)), 4);
        done = Math.min(data.length, at + size);
        out.set(key.block(id, data.subarray(at, done)), at);
    }
    return out;
}

/** Pictures with two IDs rather than one, by the instance their record has ([MS-ODRAW] 2.2.24 to 2.2.31). */
const TWO_IDS = new Set([0x217, 0x3d5, 0x46b, 0x543, 0x6e1, 0x6e3, 0x6e5, 0x7a9]);

/**
 * A presentation's pictures: each field of each is encrypted by itself, always as RC4's block 0. A picture is its record's
 * header, one ID or two, then for a metafile its sizes, how it's compressed and filtered, or for a bitmap a byte, then its data.
 */
export function presentationPictures(key: Key, data: Uint8Array): Uint8Array {
    const out = data.slice();
    let at = 0;
    const open = (size: number, end: number) => {
        const to = Math.min(end, at + size);
        out.set(key.block(0, data.subarray(at, to)), at);
        at = to;
    };
    while (at + 8 <= data.length) {
        const r = recordAt(key.block(0, data.subarray(at, at + 8)), 0)!;
        const end = at + 8 + r.size;
        // What isn't a picture isn't decrypted: the pictures after it couldn't be found.
        if (r.type < 0xf007 || r.type > 0xf117 || end > data.length) break;
        open(8, end);
        if (r.type === 0xf007) for (const size of [1, 1, 16, 2, 4, 4, 4, 1, 1, 1, 1]) open(size, end);
        else {
            open(16, end);
            if (TWO_IDS.has(r.instance)) open(16, end);
            for (const size of r.type >= 0xf01a && r.type <= 0xf01c ? [4, 4, 4, 4, 4, 4, 4, 4, 1, 1] : [1]) open(size, end);
            open(end - at, end);
        }
    }
    return out;
}
