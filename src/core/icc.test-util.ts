/** ICC profiles for tests: the header's letters, and tags of the kinds that are read. */

const be32 = (v: number) => [(v >>> 24) & 255, (v >> 16) & 255, (v >> 8) & 255, v & 255];
const letters = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
const fixed = (v: number) => be32(Math.round(v * 65536));

export const place = (x: number, y: number, z: number): number[] => [...letters('XYZ '), 0, 0, 0, 0, ...fixed(x), ...fixed(y), ...fixed(z)];
/** No entries is a straight line, one is a power (8 bits of fraction), more are a table. */
export const curve = (...entries: number[]): number[] => [...letters('curv'), 0, 0, 0, 0, ...be32(entries.length), ...entries.flatMap((v) => [v >> 8, v & 255])];
export const formula = (kind: number, ...parameters: number[]): number[] => [...letters('para'), 0, 0, 0, 0, 0, kind, 0, 0, ...parameters.flatMap(fixed)];

export function iccFile(space: string, tags: Record<string, number[]>, leadsTo = 'XYZ '): Uint8Array {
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
    const header = [...be32(size), 0, 0, 0, 0, 2, 0x20, 0, 0, ...letters('mntr'), ...letters(space), ...letters(leadsTo), ...Array<number>(12).fill(0), ...letters('acsp')];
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
