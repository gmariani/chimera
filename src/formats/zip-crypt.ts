import { aesCtrLittleEndian } from '../core/aes';
import { CRC32_TABLE } from '../core/crc32';
import { hmac } from '../core/hmac';
import { sha1, SHA1_START, sha1Block } from '../core/sha1';
import { dosText } from './westwood/dune2-text';

/**
 * Opens the encrypted files of a ZIP archive with a password.
 *
 * PKWARE's old cipher (APPNOTE.TXT 6.3.10, section 6.1): three 32-bit keys the password is mixed into, which change with
 * each byte. The data starts with 12 more bytes, encrypted too, whose last is the high byte of the file's CRC, or of its
 * time when the CRC wasn't known yet (flag 8; the APPNOTE only tells of the CRC, and the time is what Info-ZIP writes).
 * So one wrong password in 256 passes that check, and only the file's CRC tells it from the right one.
 *
 * WinZip's AES (its "AES Encryption Information", https://www.winzip.com/en/support/aes-encryption/): a salt, two bytes to
 * check the password by, the data, and ten bytes of an HMAC-SHA1 of the encrypted data. The keys and the two bytes come
 * from the password and the salt, by PBKDF2 (RFC 8018, section 5.2) with 1,000 rounds of HMAC-SHA1. The data is AES in
 * counter mode, its counter starting at 1 with its lowest byte first.
 */

/** A password as the bytes it may have been typed as: UTF-8, then code page 437 and Windows's Latin-1, which older programs used. */
export function passwordBytes(password: string): Uint8Array[] {
    const ways = [new TextEncoder().encode(password)];
    if (/^[\x20-\x7e]*$/.test(password)) return ways;
    const dos = Array.from(password, (c) => (c < '\x80' ? c.charCodeAt(0) : DOS.indexOf(c)));
    if (!dos.includes(-1)) ways.push(Uint8Array.from(dos));
    const latin = Array.from(password, (c) => c.codePointAt(0)!);
    if (latin.every((v) => v < 256)) ways.push(Uint8Array.from(latin));
    return ways;
}
const DOS = Array.from({ length: 256 }, (_, i) => (i < 0x80 ? '' : dosText(Uint8Array.of(i))));

/** The old cipher's file, without its 12 bytes, or null when the last of them isn't one of `checks`: another password. */
export function openZipCrypto(data: Uint8Array, password: Uint8Array, checks: number[]): Uint8Array | null {
    if (data.length < 12) return null;
    let k0 = 0x12345678;
    let k1 = 0x23456789;
    let k2 = 0x34567890;
    const update = (v: number) => {
        k0 = CRC32_TABLE[(k0 ^ v) & 0xff] ^ (k0 >>> 8);
        k1 = (Math.imul(k1 + (k0 & 0xff), 134775813) + 1) | 0;
        k2 = CRC32_TABLE[(k2 ^ (k1 >>> 24)) & 0xff] ^ (k2 >>> 8);
    };
    const next = (v: number) => {
        const t = (k2 | 2) & 0xffff;
        const plain = v ^ ((Math.imul(t, t ^ 1) >>> 8) & 0xff);
        update(plain);
        return plain;
    };
    for (const v of password) update(v);
    let check = 0;
    for (let i = 0; i < 12; i++) check = next(data[i]);
    if (!checks.includes(check)) return null;
    const out = new Uint8Array(data.length - 12);
    for (let i = 0; i < out.length; i++) out[i] = next(data[i + 12]);
    return out;
}

/** PBKDF2 with HMAC-SHA1: the 20-byte blocks of its output from the `first` (counting from 1) up to `length` bytes in all. */
export function pbkdf2(password: Uint8Array, salt: Uint8Array, rounds: number, length: number, first = 1): Uint8Array {
    // HMAC hashes the key's block first, both times: where that leaves the hash is kept, and each round goes on from it.
    const key = new Uint8Array(64);
    key.set(password.length > 64 ? sha1(password) : password);
    const keyed = (fill: number) => {
        const state = Int32Array.from(SHA1_START);
        sha1Block(
            state,
            key.map((v) => v ^ fill),
            0
        );
        return state;
    };
    const [inner, outer, state] = [keyed(0x36), keyed(0x5c), new Int32Array(5)];
    // Every message after the first is 20 bytes: with the key's block, 84, or 672 bits.
    const message = new Uint8Array(64);
    const view = new DataView(message.buffer);
    message[20] = 0x80;
    view.setUint32(60, 672);
    const put = () => {
        for (let j = 0; j < 5; j++) view.setInt32(j * 4, state[j]);
    };
    const start = new Uint8Array(salt.length + 4);
    start.set(salt);
    const out = new Uint8Array(length - (first - 1) * 20);
    for (let at = 0, i = first; at < out.length; at += 20, i++) {
        new DataView(start.buffer).setUint32(salt.length, i);
        const t = hmac(sha1, 64, password, start);
        message.set(t);
        for (let r = 1; r < rounds; r++) {
            state.set(inner);
            sha1Block(state, message, 0);
            put();
            state.set(outer);
            sha1Block(state, message, 0);
            put();
            for (let j = 0; j < 20; j++) t[j] ^= message[j];
        }
        out.set(t.subarray(0, Math.min(20, out.length - at)), at);
    }
    return out;
}

/** WinZip's AES file (`strength` 1 to 3), and whether its authentication code is right; or null when its two bytes say the password isn't. */
export function openZipAes(data: Uint8Array, password: Uint8Array, strength: number): { data: Uint8Array; intact: boolean } | null {
    const key = 8 + 8 * strength;
    const salt = key / 2;
    if (data.length < salt + 12) return null;
    // The two bytes are the last, whole in the last block: a wrong password is told without making the rest.
    const length = key * 2 + 2;
    const check = pbkdf2(password, data.subarray(0, salt), 1000, length, Math.ceil(length / 20)).subarray(-2);
    if (check[0] !== data[salt] || check[1] !== data[salt + 1]) return null;
    const keys = pbkdf2(password, data.subarray(0, salt), 1000, key * 2);
    const encrypted = data.subarray(salt + 2, data.length - 10);
    const code = hmac(sha1, 64, keys.subarray(key, key * 2), encrypted);
    return { data: aesCtrLittleEndian(keys.subarray(0, key), encrypted), intact: data.subarray(data.length - 10).every((v, i) => v === code[i]) };
}
