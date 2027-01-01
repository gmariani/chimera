/**
 * ICC color profiles (ICC.1:2022), as far as it takes to draw a picture in sRGB: the two kinds that are a curve for each
 * channel, and for red, green and blue, where each lies among all colors (Annex F.2 and F.3). Those made of large
 * tables, as printers have, aren't read.
 */

export interface IccProfile {
    /** Each channel's curve: for 65,536 even steps, how much light. */
    curves: Float32Array[];
    /** From light to sRGB's, by rows; null for gray. */
    matrix: number[] | null;
}

/** From XYZ in the light profiles are made for (D50) to sRGB's own red, green and blue, as light. */
const TO_SRGB = [3.1338561, -1.6168667, -0.4906146, -0.9787684, 1.9161415, 0.033454, 0.0719453, -0.2289914, 1.4052427];

let shades: Uint8Array | null = null;
/** sRGB's own curve (IEC 61966-2-1), from light in 65,536 steps to a byte. */
const shadesOfLight = () =>
    (shades ??= Uint8Array.from({ length: 65536 }, (_, i) => {
        const v = i / 65535;
        return Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
    }));

/** Reads a profile, or gives null when it's damaged, or of a kind that isn't read. */
export function readIcc(data: Uint8Array): IccProfile | null {
    if (data.length < 132) return null;
    const view = new DataView(data.buffer, data.byteOffset, data.length);
    const letters = (at: number) => String.fromCharCode(...data.subarray(at, at + 4));
    const count = view.getUint32(128);
    // Its colors have to lead to XYZ: with Lab there are only tables.
    if (letters(36) !== 'acsp' || letters(20) !== 'XYZ ' || count > 1000 || 132 + count * 12 > data.length) return null;
    const tags = new Map<string, { at: number; end: number }>();
    for (let i = 0; i < count; i++) {
        const at = view.getUint32(132 + i * 12 + 4);
        const end = at + view.getUint32(132 + i * 12 + 8);
        if (end <= data.length && end - at >= 12) tags.set(letters(132 + i * 12), { at, end });
    }
    const number = (at: number) => view.getInt32(at) / 65536;

    const curve = (name: string): Float32Array | null => {
        const tag = tags.get(name);
        if (!tag) return null;
        const { at, end } = tag;
        const made = (f: (x: number) => number) =>
            Float32Array.from({ length: 65536 }, (_, i) => {
                const y = f(i / 65535);
                return y > 0 ? Math.min(1, y) : 0;
            });
        if (letters(at) === 'curv') {
            const entries = view.getUint32(at + 8);
            if (!entries) return made((x) => x);
            if (at + 12 + entries * 2 > end) return null;
            if (entries === 1) {
                const power = view.getUint16(at + 12) / 256;
                return made((x) => x ** power);
            }
            return made((x) => {
                const place = x * (entries - 1);
                const i = Math.min(entries - 2, Math.floor(place));
                const a = view.getUint16(at + 12 + i * 2);
                return (a + (view.getUint16(at + 14 + i * 2) - a) * (place - i)) / 65535;
            });
        }
        if (letters(at) !== 'para') return null;
        const kind = view.getUint16(at + 8);
        const needs = [1, 3, 4, 5, 7][kind];
        if (!needs || at + 12 + needs * 4 > end) return null;
        const [g, a = 1, b = 0, c = 0, d = 0, e = 0, f = 0] = Array.from({ length: needs }, (_, i) => number(at + 12 + i * 4));
        if (kind === 0) return made((x) => x ** g);
        if (kind === 1) return made((x) => (x >= -b / a ? (a * x + b) ** g : 0));
        if (kind === 2) return made((x) => (x >= -b / a ? (a * x + b) ** g + c : c));
        return made((x) => (x >= d ? (a * x + b) ** g + e : c * x + f));
    };

    const space = letters(16);
    if (space === 'GRAY') {
        const gray = curve('kTRC');
        return gray && { curves: [gray], matrix: null };
    }
    if (space !== 'RGB ') return null;
    const curves = ['rTRC', 'gTRC', 'bTRC'].map(curve);
    const places = ['rXYZ', 'gXYZ', 'bXYZ'].map((name) => {
        const tag = tags.get(name);
        return tag && tag.end - tag.at >= 20 && letters(tag.at) === 'XYZ ' ? [8, 12, 16].map((i) => number(tag.at + i)) : null;
    });
    if (curves.some((c) => !c) || places.some((p) => !p)) return null;
    const matrix = Array.from({ length: 9 }, (_, i) => {
        const row = Math.floor(i / 3) * 3;
        return places[i % 3]!.reduce((sum, v, k) => sum + TO_SRGB[row + k] * v, 0);
    });
    return { curves: curves as Float32Array[], matrix };
}

/** One pixel's samples, from 0 to 65,535, to sRGB. */
export function iccToSrgb({ curves, matrix }: IccProfile, samples: Uint16Array, at: number, out: Uint8Array, to: number): void {
    const light = shadesOfLight();
    const shade = (v: number) => light[v <= 0 ? 0 : v >= 1 ? 65535 : Math.round(v * 65535)];
    const r = curves[0][samples[at]];
    if (!matrix) {
        out[to] = out[to + 1] = out[to + 2] = shade(r);
        return;
    }
    const g = curves[1][samples[at + 1]];
    const b = curves[2][samples[at + 2]];
    out[to] = shade(matrix[0] * r + matrix[1] * g + matrix[2] * b);
    out[to + 1] = shade(matrix[3] * r + matrix[4] * g + matrix[5] * b);
    out[to + 2] = shade(matrix[6] * r + matrix[7] * g + matrix[8] * b);
}
