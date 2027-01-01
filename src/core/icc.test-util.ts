/** ICC profiles for tests: the header's letters, and tags of the kinds that are read. */

const be32 = (v: number) => [(v >>> 24) & 255, (v >> 16) & 255, (v >> 8) & 255, v & 255];
const letters = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
const fixed = (v: number) => be32(Math.round(v * 65536));

export const place = (x: number, y: number, z: number): number[] => [...letters('XYZ '), 0, 0, 0, 0, ...fixed(x), ...fixed(y), ...fixed(z)];
/** No entries is a straight line, one is a power (8 bits of fraction), more are a table. */
export const curve = (...entries: number[]): number[] => [...letters('curv'), 0, 0, 0, 0, ...be32(entries.length), ...entries.flatMap((v) => [v >> 8, v & 255])];
export const formula = (kind: number, ...parameters: number[]): number[] => [...letters('para'), 0, 0, 0, 0, 0, kind, 0, 0, ...parameters.flatMap(fixed)];

export function iccFile(space: string, tags: Record<string, number[]>, leadsTo = 'XYZ ', version = 2): Uint8Array {
    const names = Object.keys(tags);
    const list: number[] = [];
    const body: number[] = [];
    for (const name of names) {
        list.push(...letters(name), ...be32(132 + names.length * 12 + body.length), ...be32(tags[name].length));
        body.push(...tags[name]);
        while (body.length % 4) body.push(0);
    }
    const size = 132 + list.length + body.length;
    const light = [0.9642, 1, 0.8249].flatMap(fixed);
    const header = [
        ...be32(size),
        0,
        0,
        0,
        0,
        version,
        0x20,
        0,
        0,
        ...letters(space === 'CMYK' ? 'prtr' : 'mntr'),
        ...letters(space),
        ...letters(leadsTo),
        ...Array<number>(12).fill(0),
        ...letters('acsp'),
    ];
    return Uint8Array.from([...header, ...Array<number>(28).fill(0), ...light, ...Array<number>(48).fill(0), ...be32(names.length), ...list, ...body]);
}

/** Apple's old RGB: its colors, and a power of 1.8. */
export const APPLE_RGB = iccFile('RGB ', {
    rXYZ: place(0.4755, 0.2552, 0.0184),
    gXYZ: place(0.3397, 0.6726, 0.1133),
    bXYZ: place(0.149, 0.0722, 0.6932),
    rTRC: curve(461),
    gTRC: curve(461),
    bTRC: curve(461),
});
export const GRAY_FORMULA = iccFile('GRAY', { kTRC: formula(3, 2.4, 1 / 1.055, 0.055 / 1.055, 1 / 12.92, 0.04045) });

const be16 = (v: number) => [(v >> 8) & 255, v & 255];
/** Every color of a grid of `across` points for each of `inputs`, the last changing fastest; `f` takes and gives 0 to 1. */
const grid = (inputs: number, across: number, f: (v: number[]) => number[]) =>
    Array.from({ length: across ** inputs }, (_, i) => f(Array.from({ length: inputs }, (_, k) => (Math.floor(i / across ** (inputs - 1 - k)) % across) / (across - 1)))).flat();

/** The table types of version 2 (lut8Type, lut16Type), with straight lines for curves but the first, which bends. */
export function oldTable(inputs: number, outputs: number, across: number, f: (v: number[]) => number[], wide = true): number[] {
    const write = (v: number) => (wide ? be16(Math.round(v * 65535)) : [Math.round(v * 255)]);
    const entries = wide ? 3 : 256;
    const line = (power: number) => Array.from({ length: entries }, (_, i) => write((i / (entries - 1)) ** power)).flat();
    const matrix = [1, 0, 0, 0, 1, 0, 0, 0, 1].flatMap(fixed);
    const lines = (n: number) => Array.from({ length: n }, () => line(1)).flat();
    const head = [...letters(wide ? 'mft2' : 'mft1'), 0, 0, 0, 0, inputs, outputs, across, 0, ...matrix, ...(wide ? [0, entries, 0, entries] : [])];
    return [...head, ...line(1.5), ...lines(inputs - 1), ...grid(inputs, across, f).flatMap(write), ...lines(outputs)];
}

/** Version 4's table types (lutAToBType, lutBToAType): `parts` are the B curves, the matrix, the M curves, the grid and the A curves. */
export function newTable(kind: 'mAB ' | 'mBA ', inputs: number, outputs: number, parts: number[][]): number[] {
    const offsets: number[] = [];
    const body: number[] = [];
    for (const part of parts) {
        offsets.push(part.length ? 32 + body.length : 0);
        body.push(...part);
    }
    return [...letters(kind), 0, 0, 0, 0, inputs, outputs, 0, 0, ...offsets.flatMap(be32), ...body];
}
/** Curves one after another, each filled up to four bytes. */
export const curves = (...each: number[][]): number[] => each.flatMap((c) => [...c, ...Array<number>(-c.length & 3).fill(0)]);
export const matrix = (...v: number[]): number[] => v.flatMap(fixed);
export function gridPart(inputs: number, across: number, f: (v: number[]) => number[], wide = false): number[] {
    const values = grid(inputs, across, f).flatMap((v) => (wide ? be16(Math.round(v * 65535)) : [Math.round(v * 255)]));
    return curves([...Array.from({ length: 16 }, (_, i) => (i < inputs ? across : 0)), wide ? 2 : 1, 0, 0, 0, ...values]);
}

/** Four inks whose paper is white and whose blackest black is a dark gray, and the way back, which asks for three quarters of each. */
const print = ([c, m, y, k]: number[]) => {
    const light = (1 - 0.4 * c) * (1 - 0.45 * m) * (1 - 0.1 * y) * (1 - 0.8 * k);
    return [light, 0.5 + 0.3 * (m - c) * light, 0.5 + 0.35 * (y - 0.5 * c) * light];
};
const ink = ([l]: number[]) => new Array<number>(4).fill(0.75 * (1 - l));
export const CMYK_TABLES = iccFile('CMYK', { A2B0: oldTable(4, 3, 3, print), B2A0: oldTable(3, 4, 2, ink) }, 'Lab ');
export const CMYK_BYTES = iccFile('CMYK', { A2B0: oldTable(4, 3, 3, print, false), B2A0: oldTable(3, 4, 2, ink, false) }, 'Lab ');
const BEND = curves(formula(0, 1.2), curve(), curve(0, 30000, 65535));
export const CMYK_NEW = iccFile(
    'CMYK',
    {
        A2B0: newTable('mAB ', 4, 3, [BEND, matrix(0.9, 0.05, 0, 0.02, 0.9, 0.02, 0, 0.05, 0.95, 0.01, -0.01, 0.02), BEND, gridPart(4, 3, print), curves(curve(), curve(300), curve(), curve())]),
        B2A0: newTable('mBA ', 3, 4, [BEND, [], [], gridPart(3, 2, ink, true), curves(curve(), curve(), curve(300), curve())]),
    },
    'Lab ',
    4
);
/** Red, green and blue by a table to XYZ, where its black is a dark gray. */
export const RGB_TABLES = iccFile('RGB ', {
    A2B1: oldTable(3, 3, 3, ([r, g, b]) => [0.02 + 0.2 * r + 0.18 * g + 0.08 * b, 0.02 + 0.1 * r + 0.34 * g + 0.04 * b, 0.02 + 0.01 * r + 0.05 * g + 0.33 * b]),
});
