import { createCipheriv, createHmac, pbkdf2Sync } from 'node:crypto';
import { crc32 } from '../core/crc32.ts';

/**
 * Encrypts a ZIP's files, for tests and the samples, apart from what opens them (zip-crypt.ts): AES is Node's, and 7-Zip
 * opens what it makes. Nothing is random, so these files are worthless as protection.
 */
const made = (size: number) => Array.from({ length: size }, (_, i) => (i * 73 + 7) & 0xff);

/** PKWARE's old cipher, in whole numbers as APPNOTE.TXT writes it. */
export function lockZipCrypto(data: ArrayLike<number>, password: string, check: number): number[] {
    // One step of the CRC, without the turning around that crc32() does before and after.
    const step = (crc: number, v: number) => ~crc32(Uint8Array.of(v), ~crc >>> 0) >>> 0;
    let [k0, k1, k2] = [305419896n, 591751049n, 878082192n];
    const update = (v: number) => {
        k0 = BigInt(step(Number(k0), v));
        k1 = ((k1 + (k0 & 255n)) * 134775813n + 1n) % 2n ** 32n;
        k2 = BigInt(step(Number(k2), Number(k1 >> 24n)));
    };
    for (const v of new TextEncoder().encode(password)) update(v);
    return [...made(11), check, ...Array.from(data)].map((v) => {
        const t = (k2 & 0xffffn) | 2n;
        const key = Number(((t * (t ^ 1n)) >> 8n) & 255n);
        update(v);
        return v ^ key;
    });
}

/** WinZip's AES: `strength` 1 to 3 for 128, 192 and 256 bits. */
export function lockZipAes(data: ArrayLike<number>, password: string, strength: 1 | 2 | 3): number[] {
    const size = 8 + 8 * strength;
    const salt = Uint8Array.from(made(size / 2));
    const keys = pbkdf2Sync(password, salt, 1000, size * 2 + 2, 'sha1');
    const plain = Uint8Array.from(data);
    const encrypted: number[] = [];
    for (let at = 0, i = 1; at < plain.length; at += 16, i++) {
        const counter = new Uint8Array(16);
        new DataView(counter.buffer).setUint32(0, i, true);
        const pad = createCipheriv(`aes-${size * 8}-ecb`, keys.subarray(0, size), null).update(counter);
        plain.subarray(at, at + 16).forEach((v, j) => encrypted.push(v ^ pad[j]));
    }
    const code = createHmac('sha1', keys.subarray(size, size * 2))
        .update(Uint8Array.from(encrypted))
        .digest();
    return [...salt, ...keys.subarray(size * 2), ...encrypted, ...code.subarray(0, 10)];
}
