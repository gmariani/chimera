/** VGA DACs take 6 bits per channel; this stretches 0–63 to 0–255. */
export function expandPalette(sixBit: Uint8Array): Uint8Array {
    return sixBit.map((v) => ((v & 63) << 2) | ((v & 63) >> 4));
}

/** The EGA's 16 default colors, as 8-bit RGB (the rest of the 256 black). */
const EGA = [
    [0, 0, 0],
    [0, 0, 170],
    [0, 170, 0],
    [0, 170, 170],
    [170, 0, 0],
    [170, 0, 170],
    [170, 85, 0],
    [170, 170, 170],
    [85, 85, 85],
    [85, 85, 255],
    [85, 255, 85],
    [85, 255, 255],
    [255, 85, 85],
    [255, 85, 255],
    [255, 255, 85],
    [255, 255, 255],
];
export function egaPalette(): Uint8Array {
    const out = new Uint8Array(768);
    EGA.forEach((c, i) => out.set(c, i * 3));
    return out;
}
