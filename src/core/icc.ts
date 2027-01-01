/**
 * ICC color profiles (ICC.1:2022), as far as it takes to draw a picture in sRGB. There are two sorts. Screens' and
 * cameras' are mostly a curve for each channel, and for red, green and blue, where each lies among all colors (Annex F.2
 * and F.3). Printers' are measured: a grid of ink amounts with the color each gives (section 10.10 to 10.12), and what
 * falls between the grid's points is worked out from those around it. Colors are matched with the paper's white taken as
 * the screen's (the media-relative colorimetric intent), which is what a PDF asks for when it doesn't say, and the
 * darkest the inks can print as its black (black point compensation): without that, all that's dark looks washed out.
 * Ghostscript and Poppler do the same, and LittleCMS, which both use, is what the results are checked against.
 *
 * Not read: profiles for other numbers of inks than one, three or four, named colors, and calculations (multiProcessElements).
 */

export interface IccProfile {
    /** How many samples a color has: 1, 3 or 4. */
    channels: number;
    /** It gives what plain gray, or plain red, green and blue, would, but for rounding: most profiles for RGB are sRGB's own. */
    plain: boolean;
    /** One pixel's samples, from 0 to 65,535, to sRGB. */
    toSrgb(samples: ArrayLike<number>, at: number, out: Uint8Array | Uint8ClampedArray, to: number): void;
}

/** A table for every channel's 65,536 steps, from 0 to 1. */
type Curve = Float32Array;
/** What becomes of one pixel's numbers, in place. */
type Step = (v: Float64Array) => void;

/** More grid points than any real profile has: one of 33 steps for each of four inks is 3.6 million numbers. */
const MAX_GRID = 1 << 22;

/** From XYZ in the light profiles are made for (D50) to sRGB's own red, green and blue, as light. */
const TO_SRGB = [3.1338561, -1.6168667, -0.4906146, -0.9787684, 1.9161415, 0.033454, 0.0719453, -0.2289914, 1.4052427];

let shades: Uint8Array | null = null;
/** sRGB's own curve (IEC 61966-2-1), from light in 65,536 steps to a byte. */
const shadesOfLight = () =>
    (shades ??= Uint8Array.from({ length: 65536 }, (_, i) => {
        const v = i / 65535;
        return Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
    }));

const place16 = (v: number) => (v > 0 ? (v < 1 ? Math.round(v * 65535) : 65535) : 0);
const shade = (light: Uint8Array, v: number) => light[place16(v)];

function curveOf(f: (x: number) => number): Curve {
    const out = new Float32Array(65536);
    for (let i = 0; i < 65536; i++) {
        const y = f(i / 65535);
        out[i] = y > 0 ? Math.min(1, y) : 0;
    }
    return out;
}
/** A curve through evenly spaced values, from 0 to 1. */
function curveThrough(entries: number, valueAt: (i: number) => number): Curve {
    return curveOf((x) => {
        const place = x * (entries - 1);
        const i = Math.max(0, Math.min(entries - 2, Math.floor(place)));
        const a = valueAt(i);
        return entries < 2 ? a : a + (valueAt(i + 1) - a) * (place - i);
    });
}
const throughCurves =
    (curves: Curve[]): Step =>
    (v) => {
        for (let i = 0; i < curves.length; i++) v[i] = curves[i][place16(v[i])];
    };

/**
 * A grid of colors, each `outputs` numbers, `sizes` points along each channel, the last channel's next to each other. Between points, the cube
 * around a color is cut into six tetrahedra and the four corners of the one it's in are mixed, which keeps grays gray; of
 * four inks, that's done on both sides of the first and mixed. The standard leaves the way open: this is LittleCMS's.
 */
function throughGrid(sizes: number[], outputs: number, grid: Float32Array): Step {
    const steps = sizes.map((_, i) => outputs * sizes.slice(i + 1).reduce((a, b) => a * b, 1));
    const outer = sizes.length === 4 ? 1 : 0;
    const parts = new Float64Array(sizes.length);
    const order = Array.from({ length: sizes.length - outer }, (_, i) => i + outer);
    const found = new Float64Array(outputs);
    const mix = (from: number, share: number) => {
        let at = from;
        let left = 1;
        for (let i = 0; i <= order.length; i++) {
            const next = i < order.length ? parts[order[i]] : 0;
            const weight = (left - next) * share;
            if (weight) for (let k = 0; k < outputs; k++) found[k] += grid[at + k] * weight;
            if (i < order.length) at += next ? steps[order[i]] : 0;
            left = next;
        }
    };
    return (v) => {
        let base = 0;
        for (let i = 0; i < sizes.length; i++) {
            const place = Math.max(0, Math.min(1, v[i])) * (sizes[i] - 1);
            const whole = Math.max(0, Math.min(sizes[i] - 2, Math.floor(place)));
            parts[i] = place - whole;
            base += whole * steps[i];
        }
        // The largest part first: the way from the cube's first corner to its last that passes the color.
        for (let i = 1; i < order.length; i++)
            for (let j = i; j > 0 && parts[order[j]] > parts[order[j - 1]]; j--) {
                const other = order[j];
                order[j] = order[j - 1];
                order[j - 1] = other;
            }
        found.fill(0);
        const first = outer ? parts[0] : 0;
        mix(base, 1 - first);
        if (first) mix(base + steps[0], first);
        v.set(found);
    };
}

/** Light in XYZ, as profiles have white (D50). */
const WHITE = [0.9642, 1, 0.8249];

/** From a profile's numbers for L*a*b*, from 0 to 1, to light in XYZ. `old` is the 16-bit way of version 2, where 1 is just over 100 (table 42). */
function fromLab(old: boolean): Step {
    const scale = old ? 65535 / 65280 : 1;
    const back = (f: number) => (f > 6 / 29 ? f * f * f : (108 / 841) * (f - 4 / 29));
    return (v) => {
        const y = (Math.min(1, v[0] * scale) * 100 + 16) / 116;
        const x = y + (Math.min(1, v[1] * scale) * 255 - 128) / 500;
        const z = y - (Math.min(1, v[2] * scale) * 255 - 128) / 200;
        v[0] = WHITE[0] * back(x);
        v[1] = back(y);
        v[2] = WHITE[2] * back(z);
    };
}
/** And for XYZ, where 1 is just under 2 (table 11). */
const fromXyz: Step = (v) => {
    for (let k = 0; k < 3; k++) v[k] *= 65535 / 32768;
};

/** Reads a profile, or gives null when it's damaged, or of a kind that isn't read. */
export function readIcc(data: Uint8Array): IccProfile | null {
    if (data.length < 132) return null;
    const view = new DataView(data.buffer, data.byteOffset, data.length);
    const letters = (at: number) => String.fromCharCode(...data.subarray(at, at + 4));
    const count = view.getUint32(128);
    const lab = letters(20) === 'Lab ';
    if (letters(36) !== 'acsp' || (!lab && letters(20) !== 'XYZ ') || count > 1000 || 132 + count * 12 > data.length) return null;
    const tags = new Map<string, { at: number; end: number }>();
    for (let i = 0; i < count; i++) {
        const at = view.getUint32(132 + i * 12 + 4);
        const end = at + view.getUint32(132 + i * 12 + 8);
        if (end <= data.length && end - at >= 12) tags.set(letters(132 + i * 12), { at, end });
    }
    const number = (at: number) => view.getInt32(at) / 65536;

    /** A curve at a place, and where its data ends. */
    const curveAt = (at: number, end: number): { curve: Curve; end: number } | null => {
        if (at + 12 > end) return null;
        if (letters(at) === 'curv') {
            const entries = view.getUint32(at + 8);
            const after = at + 12 + entries * 2;
            if (after > end) return null;
            if (!entries) return { curve: curveOf((x) => x), end: after };
            if (entries === 1) {
                const power = view.getUint16(at + 12) / 256;
                return { curve: curveOf((x) => x ** power), end: after };
            }
            return { curve: curveThrough(entries, (i) => view.getUint16(at + 12 + i * 2) / 65535), end: after };
        }
        if (letters(at) !== 'para') return null;
        const kind = view.getUint16(at + 8);
        const needs = [1, 3, 4, 5, 7][kind];
        if (!needs || at + 12 + needs * 4 > end) return null;
        const [g, a = 1, b = 0, c = 0, d = 0, e = 0, f = 0] = Array.from({ length: needs }, (_, i) => number(at + 12 + i * 4));
        const formula = [
            (x: number) => x ** g,
            (x: number) => (x >= -b / a ? (a * x + b) ** g : 0),
            (x: number) => (x >= -b / a ? (a * x + b) ** g + c : c),
            (x: number) => (x >= d ? (a * x + b) ** g + e : c * x + f),
        ][Math.min(kind, 3)];
        return { curve: curveOf(formula), end: at + 12 + needs * 4 };
    };
    const curve = (name: string): Curve | null => {
        const tag = tags.get(name);
        return (tag && curveAt(tag.at, tag.end)?.curve) ?? null;
    };
    /** Several curves one after another, each starting at a multiple of four bytes from the tag. */
    const curvesAt = (tag: number, at: number, end: number, n: number): Curve[] | null => {
        const out: Curve[] = [];
        for (let i = 0; i < n; i++) {
            const one = curveAt(at, end);
            if (!one) return null;
            out.push(one.curve);
            at = tag + Math.ceil((one.end - tag) / 4) * 4;
        }
        return out;
    };
    /** `n` numbers of one or two bytes, as 0 to 1. */
    const fractions = (at: number, n: number, wide: boolean) => {
        const out = new Float32Array(n);
        for (let i = 0; i < n; i++) out[i] = wide ? view.getUint16(at + i * 2) / 65535 : data[at + i] / 255;
        return out;
    };

    /** Three rows of three numbers, and then, when there are four, a number to add to each row. */
    const throughMatrix = (at: number, columns: 3 | 4): Step => {
        const e = Array.from({ length: 12 }, (_, i) => (i < columns * 3 ? number(at + i * 4) : 0));
        return (v) => {
            const [x, y, z] = v;
            for (let k = 0; k < 3; k++) v[k] = e[k * 3] * x + e[k * 3 + 1] * y + e[k * 3 + 2] * z + e[9 + k];
        };
    };

    const space = letters(16);
    const channels = { GRAY: 1, 'RGB ': 3, CMYK: 4 }[space];
    if (!channels) return null;

    /**
     * A table of colors (an AToB tag), as the steps from a pixel's samples to the numbers it has for L*a*b* or XYZ, or (a
     * BToA tag) the other way, all from 0 to 1. `old` is whether it's the 16-bit kind of version 2, with its own L*a*b*.
     */
    const table = (name: string, inputs: number, outputs: number): { steps: Step[]; old: boolean } | null => {
        const tag = tags.get(name);
        if (!tag) return null;
        const { at, end } = tag;
        const kind = letters(at);
        if (end - at < 32 || data[at + 8] !== inputs || data[at + 9] !== outputs) return null;
        if (kind === 'mft1' || kind === 'mft2') {
            const wide = kind === 'mft2';
            const bytes = wide ? 2 : 1;
            const across = data[at + 10];
            const start = at + (wide ? 52 : 48);
            if (start > end) return null;
            const into = wide ? view.getUint16(at + 48) : 256;
            const outOf = wide ? view.getUint16(at + 50) : 256;
            const points = across ** inputs * outputs;
            const middle = start + into * inputs * bytes;
            const last = middle + points * bytes;
            if (!into || !outOf || !across || points > MAX_GRID || last + outOf * outputs * bytes > end) return null;
            const curves = (from: number, n: number, entries: number) =>
                Array.from({ length: n }, (_, c) => {
                    const values = fractions(from + c * entries * bytes, entries, wide);
                    return curveThrough(entries, (i) => values[i]);
                });
            const grid = throughGrid(new Array<number>(inputs).fill(across), outputs, fractions(middle, points, wide));
            const steps = [throughCurves(curves(start, inputs, into)), grid, throughCurves(curves(last, outputs, outOf))];
            // Its matrix is only for what starts from XYZ.
            if (name[0] === 'B' && !lab) steps.unshift(throughMatrix(at + 12, 3));
            return { steps, old: wide };
        }
        const forward = kind === 'mAB ';
        if (!forward && kind !== 'mBA ') return null;
        const offsets = [12, 16, 20, 24, 28].map((i) => view.getUint32(at + i));
        const [b, matrix, m, grid, a] = offsets;
        if (!offsets.some((o) => o) || (!grid && inputs !== outputs)) return null;
        // Each part may be left out, which `undefined` stands for; null is one that's damaged.
        const curves = (offset: number, n: number) => {
            const found = offset ? curvesAt(at, at + offset, end, n) : undefined;
            return found && throughCurves(found);
        };
        const gridAt = () => {
            const from = at + grid;
            if (from + 20 > end) return null;
            const sizes = Array.from(data.subarray(from, from + inputs));
            const points = sizes.reduce((x, y) => x * y, outputs);
            const bytes = data[from + 16];
            if (!points || points > MAX_GRID || (bytes !== 1 && bytes !== 2) || from + 20 + points * bytes > end) return null;
            return throughGrid(sizes, outputs, fractions(from + 20, points, bytes === 2));
        };
        const parts = [
            curves(a, forward ? inputs : outputs),
            grid ? gridAt() : undefined,
            curves(m, 3),
            matrix ? (at + matrix + 48 > end ? null : throughMatrix(at + matrix, 4)) : undefined,
            curves(b, 3),
        ];
        if (parts.includes(null)) return null;
        const steps = parts.filter((p): p is Step => !!p);
        return { steps: forward ? steps : steps.reverse(), old: false };
    };

    const light = shadesOfLight();
    const found = table('A2B1', channels, 3) ?? table('A2B0', channels, 3);
    if (found) {
        const v = new Float64Array(4);
        const steps = [...found.steps, lab ? fromLab(found.old) : fromXyz];
        // Its black: for inks, the color of what it would print for black (they can't all be laid on in full); otherwise, of
        // no light at all. With no table for that, nothing is known of it, and it's left (as LittleCMS does).
        let black = 0;
        const back = channels === 4 ? table('B2A0', 3, 4) : null;
        if (back || (channels < 4 && tags.has('A2B1'))) {
            const middle = back?.old ? 32768 / 65535 : 128 / 255;
            // Since version 4, the black of the table for pictures isn't quite no light: it's a good print's (6.3.3).
            const least = data[8] >= 4 ? 0.0034731 : 0;
            if (back) v.set(lab ? [(least * 903.3) / 100, middle, middle] : WHITE.map((w) => (w * least * 32768) / 65535));
            for (const step of [...(back?.steps ?? []), ...steps]) step(v);
            // As a gray, and no lighter than halfway (L* 50).
            black = Math.max(0, Math.min(0.18418651851, v[1]));
        }
        steps.push((v) => {
            for (let k = 0; k < 3; k++) v[k] = (v[k] - black * WHITE[k]) / (1 - black);
        });
        const toSrgb: IccProfile['toSrgb'] = (samples, at, out, to) => {
            for (let i = 0; i < channels; i++) v[i] = samples[at + i] / 65535;
            for (const step of steps) step(v);
            for (let k = 0; k < 3; k++) out[to + k] = shade(light, TO_SRGB[k * 3] * v[0] + TO_SRGB[k * 3 + 1] * v[1] + TO_SRGB[k * 3 + 2] * v[2]);
        };
        return finished(channels, toSrgb);
    }
    if (channels === 1) {
        const gray = curve('kTRC');
        if (!gray) return null;
        // Leading to L*a*b*, the curve is for lightness, not light.
        const lightness = fromLab(false);
        const v = new Float64Array(3);
        return finished(1, (samples, at, out, to) => {
            let y = gray[samples[at]];
            if (lab) {
                v[0] = y;
                lightness(v);
                y = v[1];
            }
            out[to] = out[to + 1] = out[to + 2] = shade(light, y);
        });
    }
    if (channels !== 3 || lab) return null;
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
    const [red, green, blue] = curves as Curve[];
    return finished(3, (samples, at, out, to) => {
        const r = red[samples[at]];
        const g = green[samples[at + 1]];
        const b = blue[samples[at + 2]];
        out[to] = shade(light, matrix[0] * r + matrix[1] * g + matrix[2] * b);
        out[to + 1] = shade(light, matrix[3] * r + matrix[4] * g + matrix[5] * b);
        out[to + 2] = shade(light, matrix[6] * r + matrix[7] * g + matrix[8] * b);
    });
}

/** The profile, with whether it makes a difference: tried on every gray, or 18 shades each of red, green and blue. */
function finished(channels: number, toSrgb: IccProfile['toSrgb']): IccProfile {
    const out = new Uint8Array(3);
    const same = (r: number, g: number, b: number) => {
        toSrgb([r * 257, g * 257, b * 257], 0, out, 0);
        return Math.abs(out[0] - r) <= 1 && Math.abs(out[1] - g) <= 1 && Math.abs(out[2] - b) <= 1;
    };
    let plain = channels < 4;
    if (channels === 1) for (let v = 0; v < 256 && plain; v++) plain = same(v, v, v);
    else for (let i = 0; i < 18 ** 3 && plain; i++) plain = same((i % 18) * 15, (Math.floor(i / 18) % 18) * 15, Math.floor(i / 324) * 15);
    return { channels, plain, toSrgb };
}
