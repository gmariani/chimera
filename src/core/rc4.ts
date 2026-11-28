/**
 * RC4 (Ron Rivest's stream cipher, 1987; described publicly since 1994, with test vectors in RFC 6229). The same
 * operation encrypts and decrypts: each byte is XORed with the next of a key stream. Long broken, but it's what PDF's
 * standard security handler used before AES (revisions 2 to 4), with keys of 40 to 128 bits.
 */
export function rc4(key: Uint8Array, data: Uint8Array): Uint8Array {
    const s = new Uint8Array(256);
    for (let i = 0; i < 256; i++) s[i] = i;
    // The key schedule: the key, repeated, stirs the state.
    for (let i = 0, j = 0; i < 256; i++) {
        j = (j + s[i] + key[i % key.length]) & 0xff;
        [s[i], s[j]] = [s[j], s[i]];
    }
    const out = new Uint8Array(data.length);
    for (let n = 0, i = 0, j = 0; n < data.length; n++) {
        i = (i + 1) & 0xff;
        j = (j + s[i]) & 0xff;
        const t = s[i];
        s[i] = s[j];
        s[j] = t;
        out[n] = data[n] ^ s[(s[i] + s[j]) & 0xff];
    }
    return out;
}
