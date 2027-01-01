import { readIcc } from '../../core/icc';
import type { Resolver } from './file';
import { readFunction } from './functions';
import { Dict, Name, Str, Stream, type Value } from './syntax';

/**
 * PDF's color spaces (ISO 32000-1 section 8.6), each as how its numbers become red, green and blue. Colors with an
 * ICC profile go through it (src/core/icc.ts); when it can't be read, they're taken as what the file gives in its place,
 * or as the gray, RGB or CMYK they have as many numbers as. An ink of its own (Separation,
 * DeviceN) goes through the function the file gives for showing it in ordinary colors.
 *
 * CMYK with no profile is shown as inks on paper: each of the sixteen ways to lay the four over each other has a color, and a mix is
 * those by how much of the paper each covers (Neugebauer's equations). The solid inks' colors are the ones Adobe's
 * programs show for them with U.S. web printing's profile (pure cyan is #00AEEF, pure black #231F20).
 */
export interface Space {
    components: number;
    /** The components, each as the space has them (0 to 1 in most), as RGB from 0 to 255. */
    rgb(samples: ArrayLike<number>, out: Uint8Array | Uint8ClampedArray, at: number): void;
    name: string;
    /** What its components go between, for a picture's samples: 0 to 1 when it's not said. */
    range?: number[];
    /** The color a space starts with (section 8.6.5.1): black, or an ink in full. */
    start: number[];
    pattern?: { under: Space | null };
}

const byte = (v: number) => (v > 0 ? (v < 1 ? Math.round(v * 255) : 255) : 0);
const unit = (v: number) => (v > 0 ? (v < 1 ? v : 1) : 0);

/** The sixteen overprints: bit 0 is cyan, 1 magenta, 2 yellow, 3 black. */
const INKS = [
    0xffffff, 0x00aeef, 0xec008c, 0x2e3192, 0xfff200, 0x00a651, 0xed1c24, 0x363639,
    0x231f20, 0x00080c, 0x130005, 0x05020a, 0x1c1a00, 0x000c03, 0x120000, 0x000000,
].map((c) => [c >> 16, (c >> 8) & 255, c & 255]); // prettier-ignore

export function cmykToRgb(c: number, m: number, y: number, k: number, out: Uint8Array | Uint8ClampedArray, at: number): void {
    [c, m, y, k] = [unit(c), unit(m), unit(y), unit(k)];
    let r = 0;
    let g = 0;
    let b = 0;
    for (let i = 0; i < 16; i++) {
        const w = (i & 1 ? c : 1 - c) * (i & 2 ? m : 1 - m) * (i & 4 ? y : 1 - y) * (i & 8 ? k : 1 - k);
        if (!w) continue;
        const ink = INKS[i];
        r += w * ink[0];
        g += w * ink[1];
        b += w * ink[2];
    }
    out[at] = Math.round(r);
    out[at + 1] = Math.round(g);
    out[at + 2] = Math.round(b);
}

export const GRAY: Space = { components: 1, name: 'gray', start: [0], rgb: (s, o, at) => void (o[at] = o[at + 1] = o[at + 2] = byte(s[0])) };
export const RGB: Space = {
    components: 3,
    name: 'RGB',
    start: [0, 0, 0],
    rgb: (s, o, at) => {
        o[at] = byte(s[0]);
        o[at + 1] = byte(s[1]);
        o[at + 2] = byte(s[2]);
    },
};
export const CMYK: Space = { components: 4, name: 'CMYK', start: [0, 0, 0, 1], rgb: (s, o, at) => cmykToRgb(s[0], s[1], s[2], s[3], o, at) };
const NAMED: Record<string, Space> = { DeviceGray: GRAY, G: GRAY, CalGray: GRAY, DeviceRGB: RGB, RGB, CalRGB: RGB, DeviceCMYK: CMYK, CMYK };
const PATTERN: Space = { components: 0, name: 'pattern', start: [], pattern: { under: null }, rgb: (_, o, at) => void (o[at] = o[at + 1] = o[at + 2] = 0) };

/** CIE L*a*b* (section 8.6.5.4) to sRGB, its white made the screen's. */
function lab(range: number[]): Space {
    const gamma = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
    const back = (v: number) => (v >= 6 / 29 ? v ** 3 : (108 / 841) * (v - 4 / 29));
    return {
        components: 3,
        name: 'Lab',
        range: [0, 100, ...(range.length === 4 ? range : [-100, 100, -100, 100])],
        start: [0, 0, 0],
        rgb(s, o, at) {
            const m = (s[0] + 16) / 116;
            // Against D65, since the white the file gives is the paper's and should come out white.
            const [x, y, z] = [0.9505 * back(m + s[1] / 500), back(m), 1.089 * back(m - s[2] / 200)];
            o[at] = byte(gamma(3.2406 * x - 1.5372 * y - 0.4986 * z));
            o[at + 1] = byte(gamma(-0.9689 * x + 1.8758 * y + 0.0415 * z));
            o[at + 2] = byte(gamma(0.0557 * x - 0.204 * y + 1.057 * z));
        },
    };
}

/** The most a file's profiles may be together, far more than real ones are (half a megabyte for print); past it, colors are taken as if there were none. */
const MAX_PROFILE_BYTES = 1 << 25;
const MAX_PROFILES = 64;
/** Each file's profiles as color spaces, null for those that can't be read: a page names the same one over and over. */
const profiles = new WeakMap<Resolver, { spaces: Map<Stream, Space | null>; left: number }>();

/** The color space an ICC profile makes, `plain` being the one without it. */
function byProfile(r: Resolver, stream: Stream, plain: Space): Space | null {
    let known = profiles.get(r);
    if (!known) profiles.set(r, (known = { spaces: new Map(), left: MAX_PROFILE_BYTES }));
    const before = known.spaces.get(stream);
    if (before !== undefined) return before;
    if (known.spaces.size >= MAX_PROFILES) return null;
    const { data } = r.decode(stream, known.left);
    known.left = Math.max(0, known.left - data.length);
    const profile = readIcc(data);
    let space: Space | null = null;
    if (profile?.channels === plain.components) {
        const samples = new Uint16Array(profile.channels);
        space = profile.plain
            ? plain
            : {
                  components: plain.components,
                  name: `${plain.name} by an ICC profile`,
                  start: plain.start,
                  rgb(s, o, at) {
                      for (let i = 0; i < samples.length; i++) samples[i] = Math.round(unit(s[i]) * 65535);
                      profile.toSrgb(samples, 0, o, at);
                  },
              };
    }
    known.spaces.set(stream, space);
    return space;
}

/** The color space a value names, `resources` holding those a page names itself; null when it can't be read. */
export function readSpace(r: Resolver, v: Value | undefined, resources: Dict | null = null, depth = 0): Space | null {
    const cs = r.get(v);
    if (depth > 6) return null;
    if (cs instanceof Name) {
        if (cs.value === 'Pattern') return PATTERN;
        const known = NAMED[cs.value];
        if (known) return known;
        const own = r.dict(resources?.get('ColorSpace'))?.get(cs.value);
        return own === undefined ? null : readSpace(r, own, resources, depth + 1);
    }
    if (!Array.isArray(cs)) return null;
    const family = r.get(cs[0]);
    if (!(family instanceof Name)) return null;
    switch (family.value) {
        case 'Lab':
            return lab(r.array(r.dict(cs[1])?.get('Range')).map((x) => r.number(x) ?? 0));
        case 'Pattern':
            return { ...PATTERN, pattern: { under: cs[1] === undefined ? null : readSpace(r, cs[1], resources, depth + 1) } };
        case 'ICCBased': {
            const stream = r.stream(cs[1]);
            const count = r.number(stream?.dict.get('N'));
            const device = count === 1 ? GRAY : count === 4 ? CMYK : RGB;
            // It starts with every number 0, even for CMYK, where that's no ink at all (table 74).
            const plain = count === 4 ? { ...CMYK, start: [0, 0, 0, 0] } : device;
            const own = stream && byProfile(r, stream, plain);
            if (own) return own;
            const other = stream && readSpace(r, stream.dict.get('Alternate'), resources, depth + 1);
            // An alternate with another number of components can't be what the numbers are for.
            return other && other !== device && other.components === plain.components ? other : plain;
        }
        case 'Indexed':
        case 'I': {
            const base = readSpace(r, cs[1], resources, depth + 1);
            const high = r.number(cs[2]) ?? 0;
            const lookupValue = r.get(cs[3]);
            const lookup = lookupValue instanceof Str ? lookupValue.bytes : lookupValue instanceof Stream ? r.decode(lookupValue, 1 << 20).data : null;
            if (!base || base.pattern || !lookup || high < 0 || high > 255) return null;
            const table = new Uint8Array(256 * 3);
            for (let i = 0; i <= high; i++) {
                const samples = Array.from({ length: base.components }, (_, k) => {
                    const [lo, hi] = base.range ? [base.range[2 * k], base.range[2 * k + 1]] : [0, 1];
                    return lo + ((lookup[i * base.components + k] ?? 0) / 255) * (hi - lo);
                });
                base.rgb(samples, table, i * 3);
            }
            return {
                components: 1,
                name: `indexed, ${high + 1} colors of ${base.name}`,
                start: [0],
                rgb: (s, o, at) => {
                    const i = Math.max(0, Math.min(high, Math.round(s[0]) || 0)) * 3;
                    o[at] = table[i];
                    o[at + 1] = table[i + 1];
                    o[at + 2] = table[i + 2];
                },
            };
        }
        case 'Separation':
        case 'DeviceN': {
            const inks = family.value === 'Separation' ? 1 : r.array(cs[1]).length || 1;
            if (inks > 32) return null;
            const other = readSpace(r, cs[2], resources, depth + 1);
            const tint = readFunction(r, cs[3]);
            const name = `${family.value} ink`;
            const start = new Array<number>(inks).fill(1);
            // With no way to show it given, a tint is drawn as gray, full ink as black.
            if (!other || other.pattern || !tint) return { components: inks, name, start, rgb: (s, o, at) => void (o[at] = o[at + 1] = o[at + 2] = byte(1 - unit(s[0]))) };
            const known = new Map<number, number>();
            const color = new Uint8Array(3);
            const samples = new Array<number>(inks);
            return {
                components: inks,
                name,
                start,
                rgb: (s, o, at) => {
                    // A picture asks for the same few tints over and over: those of one ink are kept.
                    const key = inks === 1 ? s[0] : NaN;
                    let c = known.get(key);
                    if (c === undefined) {
                        for (let i = 0; i < inks; i++) samples[i] = s[i] ?? 0;
                        other.rgb(tint(samples), color, 0);
                        c = (color[0] << 16) | (color[1] << 8) | color[2];
                        if (inks === 1 && known.size < 65_536) known.set(key, c);
                    }
                    o[at] = c >> 16;
                    o[at + 1] = (c >> 8) & 255;
                    o[at + 2] = c & 255;
                },
            };
        }
    }
    return NAMED[family.value] ?? null;
}

const css = new Uint8Array(3);
/** A color as CSS writes it. */
export function cssColor(space: Space, samples: ArrayLike<number>): string {
    space.rgb(samples, css, 0);
    return `#${((1 << 24) | (css[0] << 16) | (css[1] << 8) | css[2]).toString(16).slice(1)}`;
}
