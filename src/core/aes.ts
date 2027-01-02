/**
 * AES (FIPS 197) with 128-, 192- and 256-bit keys, in CBC mode (NIST SP 800-38A), ECB and counter mode, synchronous, unlike the browser's
 * crypto.subtle, so a parser can use it. PDF encrypts with AES-128 (security handler revision 4) and AES-256
 * (revisions 5 and 6); revision 6's password hash also encrypts with AES-128.
 *
 * Each round is done with four lookup tables of 32-bit words (SubBytes, ShiftRows and MixColumns together, as FIPS 197
 * section 5 allows), built here from the S-box, which is built from its definition: the inverse in GF(2⁸), then an
 * affine map (section 5.1.1). Not hardened against timing: it decrypts files, it doesn't guard secrets.
 */

const SBOX = new Uint8Array(256);
const INV_SBOX = new Uint8Array(256);
/** Encryption's tables: a column's word for each input byte, turned 0 to 3 bytes. */
const TE = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
const TD = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];

/** Multiplication by x in GF(2⁸), modulo x⁸ + x⁴ + x³ + x + 1. */
const xtime = (v: number) => ((v << 1) ^ (v & 0x80 ? 0x11b : 0)) & 0xff;
function multiply(a: number, b: number): number {
    let p = 0;
    for (; b; b >>= 1, a = xtime(a)) if (b & 1) p ^= a;
    return p;
}

{
    // Powers of 3 run through every nonzero byte, so the inverse of 3ⁱ is 3²⁵⁵⁻ⁱ.
    const power = new Uint8Array(256);
    const log = new Uint8Array(256);
    for (let i = 0, v = 1; i < 255; i++, v = multiply(v, 3)) {
        power[i] = v;
        log[v] = i;
    }
    for (let i = 0; i < 256; i++) {
        const inverse = i ? power[(255 - log[i]) % 255] : 0;
        let s = inverse;
        for (let k = 1; k < 5; k++) s ^= ((inverse << k) | (inverse >> (8 - k))) & 0xff;
        s ^= 0x63;
        SBOX[i] = s;
        INV_SBOX[s] = i;
    }
    const turn = (w: number, bytes: number) => ((w >>> (8 * bytes)) | (w << (32 - 8 * bytes))) >>> 0;
    for (let i = 0; i < 256; i++) {
        const s = SBOX[i];
        const e = ((multiply(s, 2) << 24) | (s << 16) | (s << 8) | multiply(s, 3)) >>> 0;
        const v = INV_SBOX[i];
        const d = ((multiply(v, 14) << 24) | (multiply(v, 9) << 16) | (multiply(v, 13) << 8) | multiply(v, 11)) >>> 0;
        for (let k = 0; k < 4; k++) {
            TE[k][i] = turn(e, k);
            TD[k][i] = turn(d, k);
        }
    }
}

/** The round keys, as words: for encrypting, and (with InvMixColumns applied, in reverse) for decrypting. */
interface Schedule {
    rounds: number;
    encrypt: Uint32Array;
    decrypt: Uint32Array;
}

function schedule(key: Uint8Array): Schedule {
    if (key.length !== 16 && key.length !== 24 && key.length !== 32) throw new Error(`An AES key is 16, 24 or 32 bytes, not ${key.length}.`);
    const nk = key.length / 4;
    const rounds = nk + 6;
    const words = 4 * (rounds + 1);
    const w = new Uint32Array(words);
    for (let i = 0; i < nk; i++) w[i] = ((key[4 * i] << 24) | (key[4 * i + 1] << 16) | (key[4 * i + 2] << 8) | key[4 * i + 3]) >>> 0;
    const sub = (v: number) => ((SBOX[v >>> 24] << 24) | (SBOX[(v >>> 16) & 0xff] << 16) | (SBOX[(v >>> 8) & 0xff] << 8) | SBOX[v & 0xff]) >>> 0;
    for (let i = nk, rcon = 1; i < words; i++) {
        let t = w[i - 1];
        if (i % nk === 0) {
            t = (sub(((t << 8) | (t >>> 24)) >>> 0) ^ (rcon << 24)) >>> 0;
            rcon = xtime(rcon);
        } else if (nk > 6 && i % nk === 4) t = sub(t);
        w[i] = (w[i - nk] ^ t) >>> 0;
    }
    // The equivalent inverse cipher (section 5.3.5): the rounds in reverse, the inner keys through InvMixColumns.
    const d = new Uint32Array(words);
    for (let r = 0; r <= rounds; r++) {
        for (let c = 0; c < 4; c++) {
            const v = w[4 * (rounds - r) + c];
            d[4 * r + c] = r === 0 || r === rounds ? v : (TD[0][SBOX[v >>> 24]] ^ TD[1][SBOX[(v >>> 16) & 0xff]] ^ TD[2][SBOX[(v >>> 8) & 0xff]] ^ TD[3][SBOX[v & 0xff]]) >>> 0;
        }
    }
    return { rounds, encrypt: w, decrypt: d };
}

/** One 16-byte block, from `input` at `at` into `out` at `to`, through tables `t` and the final S-box. */
function block(k: Uint32Array, rounds: number, t: Uint32Array[], box: Uint8Array, inverse: boolean, input: Uint8Array, at: number, out: Uint8Array, to: number) {
    const word = (i: number) => ((input[at + i] << 24) | (input[at + i + 1] << 16) | (input[at + i + 2] << 8) | input[at + i + 3]) >>> 0;
    const s = new Uint32Array(4);
    const n = new Uint32Array(4);
    for (let i = 0; i < 4; i++) s[i] = word(4 * i) ^ k[i];
    // ShiftRows moves the rows left to encrypt and right to decrypt: which column each byte of a column comes from.
    const b = inverse ? 3 : 1;
    const d = inverse ? 1 : 3;
    const [t0, t1, t2, t3] = t;
    for (let r = 1; r < rounds; r++) {
        for (let col = 0; col < 4; col++) n[col] = t0[s[col] >>> 24] ^ t1[(s[(col + b) & 3] >>> 16) & 0xff] ^ t2[(s[(col + 2) & 3] >>> 8) & 0xff] ^ t3[s[(col + d) & 3] & 0xff] ^ k[4 * r + col];
        s.set(n);
    }
    for (let col = 0; col < 4; col++) {
        const v =
            (((box[s[col] >>> 24] << 24) | (box[(s[(col + b) & 3] >>> 16) & 0xff] << 16) | (box[(s[(col + 2) & 3] >>> 8) & 0xff] << 8) | box[s[(col + d) & 3] & 0xff]) ^ k[4 * rounds + col]) >>> 0;
        out[to + 4 * col] = v >>> 24;
        out[to + 4 * col + 1] = (v >>> 16) & 0xff;
        out[to + 4 * col + 2] = (v >>> 8) & 0xff;
        out[to + 4 * col + 3] = v & 0xff;
    }
}

/**
 * Decrypts whole 16-byte blocks in CBC mode, leaving the padding on: what's left of a last partial block is ignored.
 * PDF puts the 16-byte IV in front of the data; `aesCbcDecrypt` here takes it apart from the data.
 */
export function aesCbcDecrypt(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Uint8Array {
    const { rounds, decrypt } = schedule(key);
    const blocks = Math.floor(data.length / 16);
    const out = new Uint8Array(blocks * 16);
    let previous = iv;
    let previousAt = 0;
    for (let i = 0; i < blocks; i++) {
        block(decrypt, rounds, TD, INV_SBOX, true, data, i * 16, out, i * 16);
        for (let j = 0; j < 16; j++) out[i * 16 + j] ^= previous[previousAt + j];
        previous = data;
        previousAt = i * 16;
    }
    return out;
}

/** Encrypts whole 16-byte blocks in CBC mode, adding no padding (`data` must be a whole number of blocks). */
export function aesCbcEncrypt(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Uint8Array {
    if (data.length % 16) throw new Error('AES-CBC with no padding needs whole 16-byte blocks.');
    const { rounds, encrypt } = schedule(key);
    const out = new Uint8Array(data.length);
    const x = new Uint8Array(16);
    for (let at = 0; at < data.length; at += 16) {
        for (let j = 0; j < 16; j++) x[j] = data[at + j] ^ (at ? out[at - 16 + j] : iv[j]);
        block(encrypt, rounds, TE, SBOX, false, x, 0, out, at);
    }
    return out;
}

/** Encrypts or decrypts (it's the same) in counter mode, as WinZip does: the counter starts at 1, its lowest byte first. */
export function aesCtrLittleEndian(key: Uint8Array, data: Uint8Array): Uint8Array {
    const { rounds, encrypt } = schedule(key);
    const out = new Uint8Array(data.length);
    const counter = new Uint8Array(16);
    const pad = new Uint8Array(16);
    for (let at = 0; at < data.length; at += 16) {
        for (let j = 0; j < 16 && (counter[j] = (counter[j] + 1) & 0xff) === 0; j++);
        block(encrypt, rounds, TE, SBOX, false, counter, 0, pad, 0);
        for (let j = 0; j < 16 && at + j < data.length; j++) out[at + j] = data[at + j] ^ pad[j];
    }
    return out;
}

/** One block with no chaining, for checking against FIPS 197's examples. */
export function aesEncryptBlock(key: Uint8Array, data: Uint8Array): Uint8Array {
    return aesCbcEncrypt(key, new Uint8Array(16), data.subarray(0, 16));
}

/** Decrypts whole 16-byte blocks each by itself (ECB mode), as Office 2007 encrypts its files: what's left of a last partial block is ignored. */
export function aesEcbDecrypt(key: Uint8Array, data: Uint8Array): Uint8Array {
    const { rounds, decrypt } = schedule(key);
    const out = new Uint8Array(data.length - (data.length % 16));
    for (let at = 0; at < out.length; at += 16) block(decrypt, rounds, TD, INV_SBOX, true, data, at, out, at);
    return out;
}
