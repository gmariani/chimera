/**
 * Block compression (BC1 to BC5, once called DXT1 to DXT5, ATI1 and ATI2): pictures in 4 × 4 blocks of 8 or 16 bytes,
 * each a few endpoint colors and a 2- or 3-bit index for each pixel, picking one of them or a blend. As Microsoft's
 * "Block compression" documentation (Direct3D 10, https://learn.microsoft.com/windows/win32/direct3d10/d3d10-graphics-programming-guide-resources-block-compression)
 * and the Direct3D 11 functional specification lay them out:
 *
 * - BC1: two RGB 5:6:5 colors and 2-bit indices. With the first above the second, the other two are blends a third and
 *   two thirds of the way; otherwise one is halfway and the last is transparent black.
 * - BC2: 4-bit alpha for each pixel, then a BC1 block always in its four-color mode.
 * - BC3: a BC4 block for alpha, then a BC1 block in four colors.
 * - BC4: two 8-bit endpoints and 3-bit indices: six blends between them, or (with the first not above the second) four
 *   blends, 0 and 255.
 * - BC5: two BC4 blocks, for red and green.
 *
 * Blends round to the nearest (the specification allows decoders to differ by a little here, and they do).
 */

export type BlockFormat = 'BC1' | 'BC2' | 'BC3' | 'BC4' | 'BC4S' | 'BC5' | 'BC5S';

export const BLOCK_BYTES: Record<BlockFormat, number> = { BC1: 8, BC2: 16, BC3: 16, BC4: 8, BC4S: 8, BC5: 16, BC5S: 16 };

/** A 5:6:5 color as 8-bit RGB, each part's top bits repeated into its low ones. */
export function rgb565(v: number, out: Uint8Array, at: number) {
    const r = (v >> 11) & 31;
    const g = (v >> 5) & 63;
    const b = v & 31;
    out[at] = (r << 3) | (r >> 2);
    out[at + 1] = (g << 2) | (g >> 4);
    out[at + 2] = (b << 3) | (b >> 2);
    out[at + 3] = 255;
}

/** A BC1 block's four colors (RGBA), into `palette`. */
function colors(data: Uint8Array, at: number, palette: Uint8Array, fourColors: boolean) {
    const c0 = data[at] | (data[at + 1] << 8);
    const c1 = data[at + 2] | (data[at + 3] << 8);
    rgb565(c0, palette, 0);
    rgb565(c1, palette, 4);
    if (c0 > c1 || fourColors) {
        for (let k = 0; k < 3; k++) {
            palette[8 + k] = Math.round((2 * palette[k] + palette[4 + k]) / 3);
            palette[12 + k] = Math.round((palette[k] + 2 * palette[4 + k]) / 3);
        }
        palette[11] = palette[15] = 255;
    } else {
        for (let k = 0; k < 3; k++) palette[8 + k] = Math.round((palette[k] + palette[4 + k]) / 2);
        palette[11] = 255;
        palette[12] = palette[13] = palette[14] = palette[15] = 0;
    }
}

/** A BC4 block's eight values, into `values`; `signed` reads the endpoints as −127 to 127, shown as 1 to 255. */
function levels(data: Uint8Array, at: number, values: Uint8Array, signed: boolean) {
    const read = (b: number) => (signed ? Math.max(-127, (b << 24) >> 24) : b);
    const [a0, a1] = [read(data[at]), read(data[at + 1])];
    const v = [a0, a1];
    if (a0 > a1) for (let i = 1; i < 7; i++) v.push(((7 - i) * a0 + i * a1) / 7);
    else {
        for (let i = 1; i < 5; i++) v.push(((5 - i) * a0 + i * a1) / 5);
        v.push(signed ? -127 : 0, signed ? 127 : 255);
    }
    for (let i = 0; i < 8; i++) values[i] = Math.round(signed ? (v[i] + 127) * (255 / 254) : v[i]);
}

/** A BC4 block's 3-bit index for pixel `p` (0 to 15). */
function levelIndex(data: Uint8Array, at: number, p: number): number {
    const bit = 16 + p * 3;
    const byte = at + (bit >> 3);
    const v = data[byte] | (data[byte + 1] << 8);
    return (v >> (bit & 7)) & 7;
}

/** Decodes `width` × `height` pixels of `format` from `data` at `at` into RGBA; blocks missing at the end are left clear. */
export function decodeBlocks(format: BlockFormat, data: Uint8Array, at: number, width: number, height: number, rgba: Uint8Array): void {
    const size = BLOCK_BYTES[format];
    const across = Math.max(1, Math.ceil(width / 4));
    const down = Math.max(1, Math.ceil(height / 4));
    const palette = new Uint8Array(16);
    const a = new Uint8Array(8);
    const b = new Uint8Array(8);
    for (let by = 0; by < down; by++)
        for (let bx = 0; bx < across; bx++) {
            const block = at + (by * across + bx) * size;
            if (block + size > data.length) return;
            const color = format === 'BC2' || format === 'BC3' ? block + 8 : block;
            if (format === 'BC1' || format === 'BC2' || format === 'BC3') colors(data, color, palette, format !== 'BC1');
            if (format === 'BC3' || format === 'BC4' || format === 'BC4S' || format === 'BC5' || format === 'BC5S') levels(data, block, a, format.endsWith('S'));
            if (format === 'BC5' || format === 'BC5S') levels(data, block + 8, b, format === 'BC5S');
            const indices = data[color + 4] | (data[color + 5] << 8) | (data[color + 6] << 16) | (data[color + 7] << 24);
            for (let p = 0; p < 16; p++) {
                const x = bx * 4 + (p & 3);
                const y = by * 4 + (p >> 2);
                if (x >= width || y >= height) continue;
                const o = (y * width + x) * 4;
                switch (format) {
                    case 'BC1':
                    case 'BC2':
                    case 'BC3': {
                        const c = ((indices >>> (p * 2)) & 3) * 4;
                        rgba[o] = palette[c];
                        rgba[o + 1] = palette[c + 1];
                        rgba[o + 2] = palette[c + 2];
                        rgba[o + 3] = format === 'BC1' ? palette[c + 3] : format === 'BC2' ? ((data[block + (p >> 1)] >> ((p & 1) * 4)) & 15) * 17 : a[levelIndex(data, block, p)];
                        break;
                    }
                    case 'BC4':
                    case 'BC4S': {
                        // One channel: shown as gray.
                        const v = a[levelIndex(data, block, p)];
                        rgba[o] = rgba[o + 1] = rgba[o + 2] = v;
                        rgba[o + 3] = 255;
                        break;
                    }
                    default:
                        // Two channels, red and green; blue left at 0, as most viewers show them.
                        rgba[o] = a[levelIndex(data, block, p)];
                        rgba[o + 1] = b[levelIndex(data, block + 8, p)];
                        rgba[o + 2] = 0;
                        rgba[o + 3] = 255;
                }
            }
        }
}
