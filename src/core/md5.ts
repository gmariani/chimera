/**
 * MD5 (RFC 1321), synchronous, unlike the browser's crypto.subtle (which has no MD5 at all), so a parser can use it.
 * Broken for signatures long ago, but it's what older formats key their encryption with: PDF's standard security
 * handler, up to AES-128.
 */

/** How far each step turns its word left, four steps to a pattern, a pattern to each round. */
const SHIFTS = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
/** The sines table: the whole part of 2³² × |sin(i + 1)|, as RFC 1321 section 3.4 defines it. */
const SINES = Int32Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32));

export function md5(data: Uint8Array): Uint8Array {
    let a0 = 0x67452301;
    let b0 = 0xefcdab89 | 0;
    let c0 = 0x98badcfe | 0;
    let d0 = 0x10325476;
    const w = new Int32Array(16);

    // The last block or two: the message's end, a 1 bit, zeros, and the length in bits as 64 bits, low word first.
    const length = data.length;
    const whole = Math.floor(length / 64) * 64;
    const tail = new Uint8Array(length - whole < 56 ? 64 : 128);
    tail.set(data.subarray(whole));
    tail[length - whole] = 0x80;
    const tailView = new DataView(tail.buffer);
    tailView.setUint32(tail.length - 8, (length * 8) >>> 0, true);
    tailView.setUint32(tail.length - 4, Math.floor((length * 8) / 2 ** 32), true);

    const run = (bytes: Uint8Array, start: number) => {
        for (let i = 0; i < 16; i++) {
            const at = start + i * 4;
            w[i] = bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24);
        }
        let a = a0;
        let b = b0;
        let c = c0;
        let d = d0;
        for (let i = 0; i < 64; i++) {
            let f: number;
            let g: number;
            if (i < 16) {
                f = (b & c) | (~b & d);
                g = i;
            } else if (i < 32) {
                f = (d & b) | (~d & c);
                g = (5 * i + 1) & 15;
            } else if (i < 48) {
                f = b ^ c ^ d;
                g = (3 * i + 5) & 15;
            } else {
                f = c ^ (b | ~d);
                g = (7 * i) & 15;
            }
            const s = SHIFTS[((i >> 4) << 2) | (i & 3)];
            const t = (a + f + SINES[i] + w[g]) | 0;
            a = d;
            d = c;
            c = b;
            b = (b + ((t << s) | (t >>> (32 - s)))) | 0;
        }
        a0 = (a0 + a) | 0;
        b0 = (b0 + b) | 0;
        c0 = (c0 + c) | 0;
        d0 = (d0 + d) | 0;
    };
    for (let at = 0; at < whole; at += 64) run(data, at);
    for (let at = 0; at < tail.length; at += 64) run(tail, at);

    const out = new Uint8Array(16);
    const view = new DataView(out.buffer);
    [a0, b0, c0, d0].forEach((v, i) => view.setUint32(i * 4, v >>> 0, true));
    return out;
}
