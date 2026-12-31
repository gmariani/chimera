import { aesCbcDecrypt, aesEcbDecrypt } from '../../core/aes';
import { h, n, quoted } from '../../core/field-reader';
import { hmac } from '../../core/hmac';
import { md5 } from '../../core/md5';
import { sha1 } from '../../core/sha1';
import { sha256, sha384, sha512 } from '../../core/sha2';

/**
 * Opening a Word, Excel or PowerPoint file from 2007 on that's encrypted with a password ([MS-OFFCRYPTO] 2.3.4,
 * https://learn.microsoft.com/openspecs/office_file_formats/ms-offcrypto): a compound file, whose EncryptionInfo stream says
 * how, and whose EncryptedPackage stream is the whole document (a ZIP), encrypted. There are two ways of doing it:
 *
 * - Standard encryption (Office 2007): the password, hashed 50,000 times with SHA-1, makes an AES key, which the document
 *   is encrypted with, each 16 bytes by themselves (ECB).
 * - Agile encryption (Office 2010 and on): the ciphers and hashes are named in XML. The password, hashed as many times as it
 *   says, makes a key that decrypts another, the document's own, made at random; the document is encrypted in
 *   pieces of 4,096 bytes, each chained by itself (CBC). An HMAC of it all shows whether it was changed.
 *
 * AES is read here, the only cipher Office uses unless it's told to by policy, with MD5, SHA-1 and SHA-2.
 *
 * Two passwords are built into Office, which opens files encrypted with them without asking: Excel's, for workbooks
 * protected against changes, and PowerPoint's, for presentations. Both are in LibreOffice's source
 * (oox/source/core/filterdetect.cxx, sd/source/filter/ppt/pptin.cxx). Malware is encrypted with them, so a scanner sees nothing.
 */

export const BUILT_IN: { password: string; program: string }[] = [
    { password: 'VelvetSweatshop', program: 'Excel' },
    { password: '/01Hannes Ruescher/01', program: 'PowerPoint' },
];

/** What to say of a file one of them opens, in the program that has it. */
export const builtInAlert = ({ password, program }: (typeof BUILT_IN)[number]): string =>
    `It’s encrypted with the password built into ${program}, “${password}”: ${program} opens it without asking for one, but a scanner that doesn’t try it sees only encrypted bytes. Malware is hidden this way. What’s inside is shown here, decrypted.`;

/** The most times a password is hashed here to try one of Office's own, and to try one the user gives: a second or two, and some 20. */
const MOST_SPINS_UNASKED = 500_000;
const MOST_SPINS = 5_000_000;
/** What [MS-OFFCRYPTO] 2.3.4.10 allows. */
export const ALLOWED_SPINS = 10_000_000;

interface Hash {
    of: (data: Uint8Array) => Uint8Array;
    size: number;
    block: number;
}
/** By the names [MS-OFFCRYPTO] gives them, and the ones with and without a hyphen that files have. */
const HASHES = new Map<string, Hash>([
    ['MD5', { of: md5, size: 16, block: 64 }],
    ['SHA1', { of: sha1, size: 20, block: 64 }],
    ['SHA256', { of: sha256, size: 32, block: 64 }],
    ['SHA384', { of: sha384, size: 48, block: 128 }],
    ['SHA512', { of: sha512, size: 64, block: 128 }],
]);
const hashNamed = (name: string) => HASHES.get(name.toUpperCase().replace('-', ''));

/** What one of agile encryption's elements says to encrypt with. */
export interface Cipher {
    cipher: string;
    chaining: string;
    keyBits: number;
    blockSize: number;
    hash: string;
    hashSize: number;
    salt: Uint8Array;
}

export interface Agile {
    kind: 'agile';
    /** How the document is encrypted; its key comes from `password`'s. */
    document: Cipher;
    /** What shows whether the document was changed, encrypted with its key. */
    integrity?: { key: Uint8Array; value: Uint8Array };
    /** How a password opens it. */
    password?: Cipher & { spins: number; verifier: Uint8Array; verifierHash: Uint8Array; key: Uint8Array };
}

export interface Standard {
    kind: 'standard';
    keyBits: number;
    salt: Uint8Array;
    verifier: Uint8Array;
    verifierHash: Uint8Array;
}

export type Method = Agile | Standard;

export interface Opened {
    /** The password that opened it. */
    password: string;
    /** The document. */
    data: Uint8Array;
    /** Whether the check against changes holds; null when it has none, or none that can be made here. */
    intact: boolean | null;
    /** The document says it's longer than what's there: how long. */
    short?: number;
}

export const join = (...parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
    let at = 0;
    for (const p of parts) {
        out.set(p, at);
        at += p.length;
    }
    return out;
};
export const number = (v: number) => Uint8Array.of(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, v >>> 24);
export const utf16 = (s: string) => Uint8Array.from({ length: s.length * 2 }, (_, i) => (s.charCodeAt(i >> 1) >> (i & 1 ? 8 : 0)) & 0xff);
export const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);
/** Cut to a size, or filled up to it with 0x36, as 2.3.4.11 and 2.3.4.12 say. */
const fitted = (bytes: Uint8Array, size: number) => (bytes.length >= size ? bytes.subarray(0, size) : join(bytes, new Uint8Array(size - bytes.length).fill(0x36)));

/** Hashes made so far, by everything that goes into them: a file is read several times (its streams, its reopening), and each takes most of a second. */
const spun = new Map<string, Uint8Array>();
const MOST_SPUN = 16;

/** The password hashed over and over (2.3.4.7, 2.3.4.11): with the salt first, then with the count of each time before the last hash. */
function spin(name: string, { of, size }: Hash, salt: Uint8Array, password: string, times: number): Uint8Array {
    const key = `${name} ${times} ${salt.join()} ${password}`;
    const known = spun.get(key);
    if (known) return known;
    let last = of(join(salt, utf16(password)));
    const next = new Uint8Array(4 + size);
    for (let i = 0; i < times; i++) {
        next[0] = i;
        next[1] = i >>> 8;
        next[2] = i >>> 16;
        next[3] = i >>> 24;
        next.set(last, 4);
        last = of(next);
    }
    if (spun.size >= MOST_SPUN) spun.delete(spun.keys().next().value!);
    spun.set(key, last);
    return last;
}

/** What each of the password's keys is for: mixed in last, so they all differ (2.3.4.13, 2.3.4.14). */
const VERIFIER = Uint8Array.of(0xfe, 0xa7, 0xd2, 0x76, 0x3b, 0x4b, 0x9e, 0x79);
const VERIFIER_HASH = Uint8Array.of(0xd7, 0xaa, 0x0f, 0x6d, 0x30, 0x61, 0x34, 0x4e);
const DOCUMENT_KEY = Uint8Array.of(0x14, 0x6e, 0x0b, 0xe7, 0xab, 0xac, 0xd0, 0xd6);
const HMAC_KEY = Uint8Array.of(0x5f, 0xb2, 0xad, 0x01, 0x0c, 0xb9, 0xe1, 0xf6);
const HMAC_VALUE = Uint8Array.of(0xa0, 0x67, 0x7f, 0x02, 0xb2, 0x2c, 0x84, 0x33);

/** The size of the pieces agile encryption encrypts the document in (2.3.4.15). */
const PIECE = 4096;

/** Why a cipher can't be used here, or null when it can. */
function trouble(c: Cipher): string | null {
    if (c.cipher.toUpperCase() !== 'AES')
        return `it’s encrypted with ${c.cipher ? quoted(c.cipher.slice(0, 40)) : 'a cipher it doesn’t name'}, and only AES, what Office uses unless it’s set up otherwise, is read here`;
    if (c.chaining !== 'ChainingModeCBC') return `it’s encrypted with AES chained as ${quoted(c.chaining.slice(0, 40))}, and only CBC, what Office uses unless it’s set up otherwise, is read here`;
    if (![128, 192, 256].includes(c.keyBits)) return `it says its AES key is ${n(c.keyBits)} bits, and one is 128, 192 or 256`;
    if (c.blockSize !== 16) return `it says AES works in blocks of ${n(c.blockSize)} bytes, and it’s always 16`;
    if (!hashNamed(c.hash)) return `its password is hashed with ${c.hash ? quoted(c.hash.slice(0, 40)) : 'a hash it doesn’t name'}, which isn’t read here`;
    return null;
}

/** Why no password can be tried, whatever it is; null when one can. */
export function unreadable(m: Method): string | null {
    if (m.kind === 'standard') return [128, 192, 256].includes(m.keyBits) ? null : `it says its AES key is ${n(m.keyBits)} bits, and one is 128, 192 or 256`;
    if (!m.password) return 'it has no settings for a password: it opens only with a certificate';
    if (m.password.spins > MOST_SPINS) return `it says to hash the password ${n(m.password.spins)} times over, which would take too long (Office does it 100,000 times)`;
    return trouble(m.password) ?? trouble(m.document);
}

/** Whether a password it might have is worth trying without being asked to: not when that takes long. */
export const quick = (m: Method) => m.kind === 'standard' || (m.password?.spins ?? 0) <= MOST_SPINS_UNASKED;

/** The document in `encrypted` (the EncryptedPackage stream), or null when the password is wrong. */
export function open(m: Method, encrypted: Uint8Array, password: string): Opened | null {
    return m.kind === 'standard' ? openStandard(m, encrypted, password) : openAgile(m, encrypted, password);
}

/** The document's size comes first, 8 bytes; what's past it, once decrypted, only fills the last block. */
function sized(encrypted: Uint8Array, plain: Uint8Array): Pick<Opened, 'data' | 'short'> {
    const view = new DataView(encrypted.buffer, encrypted.byteOffset, encrypted.byteLength);
    const size = encrypted.length >= 8 ? view.getUint32(0, true) + view.getUint32(4, true) * 2 ** 32 : 0;
    return { data: plain.subarray(0, Math.min(size, plain.length)), ...(size > plain.length ? { short: size } : {}) };
}

function openStandard(m: Standard, encrypted: Uint8Array, password: string): Opened | null {
    const last = sha1(join(spin('SHA1', HASHES.get('SHA1')!, m.salt, password, 50_000), number(0)));
    const half = (fill: number) => {
        const b = new Uint8Array(64).fill(fill);
        last.forEach((v, i) => (b[i] ^= v));
        return sha1(b);
    };
    const key = join(half(0x36), half(0x5c)).subarray(0, m.keyBits / 8);
    const verifier = aesEcbDecrypt(key, m.verifier);
    if (!same(sha1(verifier), aesEcbDecrypt(key, m.verifierHash).subarray(0, 20))) return null;
    return { password, ...sized(encrypted, aesEcbDecrypt(key, encrypted.subarray(8))), intact: null };
}

function openAgile(m: Agile, encrypted: Uint8Array, password: string): Opened | null {
    const p = m.password!;
    const hash = hashNamed(p.hash)!;
    const last = spin(p.hash, hash, p.salt, password, p.spins);
    const unlock = (purpose: Uint8Array, data: Uint8Array) => aesCbcDecrypt(fitted(hash.of(join(last, purpose)), p.keyBits / 8), fitted(p.salt, 16), data);
    const verifier = unlock(VERIFIER, p.verifier);
    if (!verifier.length || !same(hash.of(verifier.subarray(0, p.salt.length)), unlock(VERIFIER_HASH, p.verifierHash).subarray(0, hash.size))) return null;

    const d = m.document;
    const key = unlock(DOCUMENT_KEY, p.key).subarray(0, d.keyBits / 8);
    if (key.length !== d.keyBits / 8) throw new Error(`The password is right, but the document’s key is ${n(key.length * 8)} bits, not the ${n(d.keyBits)} it says`);
    const own = hashNamed(d.hash)!;
    const body = encrypted.subarray(8);
    const plain = new Uint8Array(body.length - (body.length % 16));
    for (let at = 0, i = 0; at < plain.length; at += PIECE, i++) plain.set(aesCbcDecrypt(key, fitted(own.of(join(d.salt, number(i))), 16), body.subarray(at, Math.min(at + PIECE, plain.length))), at);

    let intact: boolean | null = null;
    if (m.integrity) {
        const about = (purpose: Uint8Array, data: Uint8Array) => aesCbcDecrypt(key, fitted(own.of(join(d.salt, purpose)), 16), data).subarray(0, own.size);
        intact = same(hmac(own.of, own.block, about(HMAC_KEY, m.integrity.key), encrypted), about(HMAC_VALUE, m.integrity.value));
    }
    return { password, ...sized(encrypted, plain), intact };
}

/** The method standard encryption's EncryptionInfo gives, or what's wrong with it. */
export function standardMethod(info: Uint8Array): Standard | string {
    const view = new DataView(info.buffer, info.byteOffset, info.byteLength);
    if (info.length < 12 + 32) return 'its EncryptionInfo stream ends before it says how it’s encrypted';
    const size = view.getUint32(8, true);
    const at = 12 + size;
    const cipher = view.getUint32(12 + 8, true);
    const bits = view.getUint32(12 + 16, true);
    if (at + 4 + 16 + 16 + 4 + 32 > info.length) return 'its EncryptionInfo stream ends before what checks a password';
    if (cipher && ![0x660e, 0x660f, 0x6610].includes(cipher)) return `it’s encrypted with cipher ${h(cipher, 4)}, and Office uses only AES for these files`;
    // 2.3.2: without a cipher, the flags say AES, and it's 128-bit.
    return { kind: 'standard', keyBits: bits || 128, salt: info.subarray(at + 4, at + 20), verifier: info.subarray(at + 20, at + 36), verifierHash: info.subarray(at + 40, at + 72) };
}
