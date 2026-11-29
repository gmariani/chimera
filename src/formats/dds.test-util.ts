/**
 * Textures for the tests and samples, written as plainly as a DDS can be: a BC1 or BC3 encoder that takes each block's
 * darkest and brightest pixels as its endpoints and gives every pixel the nearest of the four colors (no search for
 * better ones), and DDS and TGA files around them. This runs in Node without a bundler, so it imports nothing.
 */

const rgb565 = (r: number, g: number, b: number) => ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3);
const expand = (v: number) => [((v >> 11) << 3) | (v >> 13), (((v >> 5) & 63) << 2) | (((v >> 5) & 63) >> 4), ((v & 31) << 3) | ((v & 31) >> 2)];

/** The 4 × 4 block at (bx, by), clamped at the picture's edges. */
function block(rgba: Uint8Array, width: number, height: number, bx: number, by: number): number[][] {
    const out: number[][] = [];
    for (let p = 0; p < 16; p++) {
        const x = Math.min(width - 1, bx * 4 + (p & 3));
        const y = Math.min(height - 1, by * 4 + (p >> 2));
        const o = (y * width + x) * 4;
        out.push([rgba[o], rgba[o + 1], rgba[o + 2], rgba[o + 3]]);
    }
    return out;
}

/** A BC1 color block in its four-color mode (the first endpoint above the second), as 8 bytes. */
function colorBlock(pixels: number[][]): number[] {
    const luma = (p: number[]) => p[0] * 3 + p[1] * 6 + p[2];
    const sorted = [...pixels].sort((a, b) => luma(a) - luma(b));
    let c0 = rgb565(sorted[15][0], sorted[15][1], sorted[15][2]);
    let c1 = rgb565(sorted[0][0], sorted[0][1], sorted[0][2]);
    if (c0 < c1) [c0, c1] = [c1, c0];
    if (c0 === c1) return [c0 & 0xff, c0 >> 8, c1 & 0xff, c1 >> 8, 0, 0, 0, 0];
    const [e0, e1] = [expand(c0), expand(c1)];
    const palette = [e0, e1, e0.map((v, k) => Math.round((2 * v + e1[k]) / 3)), e0.map((v, k) => Math.round((v + 2 * e1[k]) / 3))];
    let indices = 0;
    pixels.forEach((p, i) => {
        let best = 0;
        let bestDistance = Infinity;
        palette.forEach((c, k) => {
            const d = (c[0] - p[0]) ** 2 + (c[1] - p[1]) ** 2 + (c[2] - p[2]) ** 2;
            if (d < bestDistance) [best, bestDistance] = [k, d];
        });
        indices |= best << (i * 2);
    });
    return [c0 & 0xff, c0 >> 8, c1 & 0xff, c1 >> 8, indices & 0xff, (indices >>> 8) & 0xff, (indices >>> 16) & 0xff, indices >>> 24];
}

/** A BC4 block of the pixels' alpha: its highest and lowest as endpoints, six blends between, each pixel the nearest. */
function alphaBlock(pixels: number[][]): number[] {
    const values = pixels.map((p) => p[3]);
    const [a0, a1] = [Math.max(...values), Math.min(...values)];
    const levels = a0 === a1 ? [a0, a1, a0, a0, a0, a0, a0, a0] : [a0, a1, ...[1, 2, 3, 4, 5, 6].map((i) => Math.round(((7 - i) * a0 + i * a1) / 7))];
    const bits: number[] = [];
    for (const v of values) bits.push(levels.reduce((best, l, k) => (Math.abs(l - v) < Math.abs(levels[best] - v) ? k : best), 0));
    const out = [a0, a1, 0, 0, 0, 0, 0, 0];
    bits.forEach((b, i) => {
        const bit = 16 + i * 3;
        for (let k = 0; k < 3; k++) if ((b >> k) & 1) out[(bit + k) >> 3] |= 1 << ((bit + k) & 7);
    });
    return out;
}

export function encodeBlocks(format: 'BC1' | 'BC3', rgba: Uint8Array, width: number, height: number): Uint8Array {
    const out: number[] = [];
    for (let by = 0; by < Math.ceil(height / 4); by++)
        for (let bx = 0; bx < Math.ceil(width / 4); bx++) {
            const pixels = block(rgba, width, height, bx, by);
            if (format === 'BC3') out.push(...alphaBlock(pixels));
            out.push(...colorBlock(pixels));
        }
    return Uint8Array.from(out);
}

/** Half the size, each pixel the average of the four it covers: the next mipmap level. */
export function halve(rgba: Uint8Array, width: number, height: number): { rgba: Uint8Array; width: number; height: number } {
    const [w, h] = [Math.max(1, width >> 1), Math.max(1, height >> 1)];
    const out = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++)
            for (let k = 0; k < 4; k++) {
                let sum = 0;
                for (const [dx, dy] of [
                    [0, 0],
                    [1, 0],
                    [0, 1],
                    [1, 1],
                ])
                    sum += rgba[(Math.min(height - 1, y * 2 + dy) * width + Math.min(width - 1, x * 2 + dx)) * 4 + k];
                out[(y * w + x) * 4 + k] = Math.round(sum / 4);
            }
    return { rgba: out, width: w, height: h };
}

const u32 = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, v >>> 24];

/** A DDS around `surfaces` (already encoded): a FourCC (DXT1, DXT5) or 32-bit BGRA masks, and how many mipmaps. */
export function dds({ width, height, fourCC, mips, surfaces }: { width: number; height: number; fourCC?: string; mips: number; surfaces: Uint8Array }): Uint8Array {
    const pf = fourCC
        ? [...u32(32), ...u32(4), ...Array.from(fourCC, (c) => c.charCodeAt(0)), ...u32(0), ...u32(0), ...u32(0), ...u32(0), ...u32(0)]
        : [...u32(32), ...u32(0x41), ...u32(0), ...u32(32), ...u32(0xff0000), ...u32(0xff00), ...u32(0xff), ...u32(0xff000000)];
    const flags = 0x1 | 0x2 | 0x4 | 0x1000 | (mips > 1 ? 0x20000 : 0) | (fourCC ? 0x80000 : 0x8);
    const pitch = fourCC ? Math.ceil(width / 4) * Math.ceil(height / 4) * (fourCC === 'DXT1' ? 8 : 16) : width * 4;
    const caps = 0x1000 | (mips > 1 ? 0x400008 : 0);
    const header = [
        ...u32(124),
        ...u32(flags),
        ...u32(height),
        ...u32(width),
        ...u32(pitch),
        ...u32(0),
        ...u32(mips),
        ...new Array(44).fill(0),
        ...pf,
        ...u32(caps),
        ...u32(0),
        ...u32(0),
        ...u32(0),
        ...u32(0),
    ];
    return Uint8Array.from([0x44, 0x44, 0x53, 0x20, ...header, ...surfaces]);
}
