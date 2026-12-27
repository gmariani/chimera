/**
 * The codes a CD's data sectors carry to find and fix errors, as ECMA-130 defines them: EDC, a 32-bit CRC (14.3), and
 * ECC, a Reed-Solomon product code (annex A). Here they're only checked, which takes less than making them.
 */

const EDC_TABLE = new Uint32Array(256).map((_, i) => {
    let v = i;
    // (x¹⁶ + x¹⁵ + x² + 1)(x¹⁶ + x² + x + 1), its bits in reverse, as bytes go in lowest bit first.
    for (let bit = 0; bit < 8; bit++) v = v & 1 ? (v >>> 1) ^ 0xd8018001 : v >>> 1;
    return v;
});

/** The EDC of data[from..to). */
export function edc(data: Uint8Array, from: number, to: number): number {
    let v = 0;
    for (let i = from; i < to; i++) v = (v >>> 8) ^ EDC_TABLE[(v ^ data[i]) & 0xff];
    return v >>> 0;
}

/** Twice each value in GF(2⁸), by x⁸ + x⁴ + x³ + x² + 1 (A.3). */
const DOUBLE = new Uint8Array(256).map((_, i) => (i << 1) ^ (i & 0x80 ? 0x1d : 0));

/** Bytes 12 to 2,351 of a sector, which ECC covers: 1,170 words, each half a code of its own. */
const COVERED = 2340;
const [P_VECTORS, P_LENGTH] = [86, 26];
const [Q_VECTORS, Q_LENGTH] = [52, 45];
/** The words Q's vectors run over: the header, data and P. Its own parity comes after. */
const Q_WORDS = 1118;

/** Where each byte of each Q vector is, one place in all of them after another: the diagonals of A.3's matrix. */
const Q_PLACES = (() => {
    const places = new Uint16Array(Q_VECTORS * Q_LENGTH);
    for (let m = 0; m < Q_LENGTH; m++)
        for (let v = 0; v < Q_VECTORS; v++) {
            const n = v >> 1;
            const word = m < 43 ? (44 * m + 43 * n) % Q_WORDS : Q_WORDS + (m - 43) * 26 + n;
            places[m * Q_VECTORS + v] = word * 2 + (v & 1);
        }
    return places;
})();

const covered = new Uint8Array(COVERED);
const sums = new Uint8Array(P_VECTORS);
const weighted = new Uint8Array(P_VECTORS);

/**
 * Whether the ECC of the sector at `at` is right: every vector's bytes add up to 0, and so do they with each weighted by
 * a power of 2 (the check matrices HP and HQ). CD-ROM XA's is worked out with the header as zeros, so that a file can be
 * copied elsewhere without changing it.
 */
export function eccMatches(data: Uint8Array, at: number, withoutHeader: boolean): boolean {
    covered.set(data.subarray(at + 12, at + 12 + COVERED));
    if (withoutHeader) covered.fill(0, 0, 4);
    sums.fill(0);
    weighted.fill(0);
    for (let row = 0, p = 0; row < P_LENGTH; row++)
        for (let v = 0; v < P_VECTORS; v++, p++) {
            sums[v] ^= covered[p];
            weighted[v] = DOUBLE[weighted[v]] ^ covered[p];
        }
    for (let v = 0; v < P_VECTORS; v++) if (sums[v] | weighted[v]) return false;
    for (let m = 0, p = 0; m < Q_LENGTH; m++)
        for (let v = 0; v < Q_VECTORS; v++, p++) {
            const byte = covered[Q_PLACES[p]];
            sums[v] ^= byte;
            weighted[v] = DOUBLE[weighted[v]] ^ byte;
        }
    for (let v = 0; v < Q_VECTORS; v++) if (sums[v] | weighted[v]) return false;
    return true;
}
