import { hmac } from './hmac';
import { sha256 } from './sha2';

/**
 * scrypt (RFC 7914): makes a key from a password slowly, and with a lot of memory, so that guessing passwords is
 * costly. `n` (a power of 2) is how many steps each of the `p` parts takes, and `r` how big its blocks are: it holds
 * 128 × n × r bytes at once. Callers give the numbers a program is known to use, not ones read from a file.
 */
export function scrypt(password: Uint8Array, salt: Uint8Array, n: number, r: number, p: number, length: number): Uint8Array {
    const size = 128 * r;
    const bytes = pbkdf2Once(password, salt, p * size);
    const view = new DataView(bytes.buffer);
    const words = size / 4;
    const x = new Uint32Array(words);
    const y = new Uint32Array(words);
    const kept = new Uint32Array(words * n);
    for (let part = 0; part < p; part++) {
        const at = part * size;
        for (let i = 0; i < words; i++) x[i] = view.getUint32(at + i * 4, true);
        // Every step is kept, then gone back to in an order that depends on the password.
        for (let i = 0; i < n; i++) {
            kept.set(x, i * words);
            mix(x, y, r);
        }
        for (let i = 0; i < n; i++) {
            const from = (x[words - 16] & (n - 1)) * words;
            for (let j = 0; j < words; j++) x[j] ^= kept[from + j];
            mix(x, y, r);
        }
        for (let i = 0; i < words; i++) view.setUint32(at + i * 4, x[i], true);
    }
    return pbkdf2Once(password, bytes, length);
}

/** PBKDF2 with HMAC-SHA256 and a single round, which is how scrypt starts and ends. */
function pbkdf2Once(password: Uint8Array, salt: Uint8Array, length: number): Uint8Array {
    const message = new Uint8Array(salt.length + 4);
    message.set(salt);
    const count = new DataView(message.buffer);
    const out = new Uint8Array(length);
    for (let at = 0, i = 1; at < length; at += 32, i++) {
        count.setUint32(salt.length, i);
        out.set(hmac(sha256, 64, password, message).subarray(0, Math.min(32, length - at)), at);
    }
    return out;
}

const s = new Uint32Array(16);

/** scryptBlockMix (section 4): each 64 bytes through Salsa20/8 with the last, then the even ones first and the odd ones after. */
function mix(x: Uint32Array, y: Uint32Array, r: number): void {
    s.set(x.subarray(x.length - 16));
    for (let i = 0; i < 2 * r; i++) {
        for (let j = 0; j < 16; j++) s[j] ^= x[i * 16 + j];
        salsa(s);
        y.set(s, ((i >> 1) + (i & 1 ? r : 0)) * 16);
    }
    x.set(y);
}

/** Salsa20 with 8 rounds (section 3), in place. */
function salsa(b: Uint32Array): void {
    let [x0, x1, x2, x3, x4, x5, x6, x7] = [b[0] | 0, b[1] | 0, b[2] | 0, b[3] | 0, b[4] | 0, b[5] | 0, b[6] | 0, b[7] | 0];
    let [x8, x9, x10, x11, x12, x13, x14, x15] = [b[8] | 0, b[9] | 0, b[10] | 0, b[11] | 0, b[12] | 0, b[13] | 0, b[14] | 0, b[15] | 0];
    let t = 0;
    for (let i = 0; i < 4; i++) {
        t = (x0 + x12) | 0;
        x4 ^= (t << 7) | (t >>> 25);
        t = (x4 + x0) | 0;
        x8 ^= (t << 9) | (t >>> 23);
        t = (x8 + x4) | 0;
        x12 ^= (t << 13) | (t >>> 19);
        t = (x12 + x8) | 0;
        x0 ^= (t << 18) | (t >>> 14);
        t = (x5 + x1) | 0;
        x9 ^= (t << 7) | (t >>> 25);
        t = (x9 + x5) | 0;
        x13 ^= (t << 9) | (t >>> 23);
        t = (x13 + x9) | 0;
        x1 ^= (t << 13) | (t >>> 19);
        t = (x1 + x13) | 0;
        x5 ^= (t << 18) | (t >>> 14);
        t = (x10 + x6) | 0;
        x14 ^= (t << 7) | (t >>> 25);
        t = (x14 + x10) | 0;
        x2 ^= (t << 9) | (t >>> 23);
        t = (x2 + x14) | 0;
        x6 ^= (t << 13) | (t >>> 19);
        t = (x6 + x2) | 0;
        x10 ^= (t << 18) | (t >>> 14);
        t = (x15 + x11) | 0;
        x3 ^= (t << 7) | (t >>> 25);
        t = (x3 + x15) | 0;
        x7 ^= (t << 9) | (t >>> 23);
        t = (x7 + x3) | 0;
        x11 ^= (t << 13) | (t >>> 19);
        t = (x11 + x7) | 0;
        x15 ^= (t << 18) | (t >>> 14);
        t = (x0 + x3) | 0;
        x1 ^= (t << 7) | (t >>> 25);
        t = (x1 + x0) | 0;
        x2 ^= (t << 9) | (t >>> 23);
        t = (x2 + x1) | 0;
        x3 ^= (t << 13) | (t >>> 19);
        t = (x3 + x2) | 0;
        x0 ^= (t << 18) | (t >>> 14);
        t = (x5 + x4) | 0;
        x6 ^= (t << 7) | (t >>> 25);
        t = (x6 + x5) | 0;
        x7 ^= (t << 9) | (t >>> 23);
        t = (x7 + x6) | 0;
        x4 ^= (t << 13) | (t >>> 19);
        t = (x4 + x7) | 0;
        x5 ^= (t << 18) | (t >>> 14);
        t = (x10 + x9) | 0;
        x11 ^= (t << 7) | (t >>> 25);
        t = (x11 + x10) | 0;
        x8 ^= (t << 9) | (t >>> 23);
        t = (x8 + x11) | 0;
        x9 ^= (t << 13) | (t >>> 19);
        t = (x9 + x8) | 0;
        x10 ^= (t << 18) | (t >>> 14);
        t = (x15 + x14) | 0;
        x12 ^= (t << 7) | (t >>> 25);
        t = (x12 + x15) | 0;
        x13 ^= (t << 9) | (t >>> 23);
        t = (x13 + x12) | 0;
        x14 ^= (t << 13) | (t >>> 19);
        t = (x14 + x13) | 0;
        x15 ^= (t << 18) | (t >>> 14);
    }
    b[0] += x0;
    b[1] += x1;
    b[2] += x2;
    b[3] += x3;
    b[4] += x4;
    b[5] += x5;
    b[6] += x6;
    b[7] += x7;
    b[8] += x8;
    b[9] += x9;
    b[10] += x10;
    b[11] += x11;
    b[12] += x12;
    b[13] += x13;
    b[14] += x14;
    b[15] += x15;
}
