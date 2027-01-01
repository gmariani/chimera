import { iccToSrgb, type IccProfile } from '../../core/icc';
import { checkBytes, checkPixels, pixelBuffer } from '../../core/limits';
import { MATRICES } from '../../core/video-colors';
import { cmykToRgb } from '../pdf/colors';
import type { Size } from './codestream';
import type { Decoded, Plane } from './decode';

/**
 * From a codestream's components to colors (ITU T.800 section I.3): a palette may turn one into three, a list says
 * which is which, and a color space says what they mean. The color spaces of Part 2 (T.801 Annex M), which JP2 files
 * also turn up with, are drawn where they're simple, and JPH's (T.814 Annex D). An ICC profile is applied when it's
 * of the kind a JP2 file may have: curves and a matrix, or a curve for gray.
 */

export interface Palette {
    /** Each column's bits and sign, and its values. */
    columns: { bits: number; signed: boolean; values: Int32Array }[];
}

/** What a JP2 file's header says about its channels and colors. */
export interface ColorInfo {
    palette: Palette | null;
    /** For each channel, the component it comes from, and the palette's column, or null for the component as it is. */
    mapping: { component: number; column: number | null }[] | null;
    /** What each channel is: 0 a color, 1 how opaque, 2 that and already multiplied in, 3 a color only its maker knows; and of which color, from 1, or 0 for all. */
    definitions: { channel: number; kind: number; color: number }[] | null;
    /** An enumerated color space's number, what an ICC profile says it's for ("RGB "), or "H.273" when it's given by `video`. */
    space: number | string | null;
    /** The ICC profile, when it's of a kind that's applied. */
    profile: IccProfile | null;
    /** From H.273: how brightness and color are made, and whether samples use their whole range. */
    video: { matrix: number; full: boolean } | null;
    /** For CIELab: the ranges and offsets after its number. */
    lab: number[] | null;
}

/** One channel: a component, and what its values are looked up in. */
export interface Channel {
    plane: Plane;
    values: Int32Array | null;
    bits: number;
    signed: boolean;
}

export const NO_COLOR: ColorInfo = { palette: null, mapping: null, definitions: null, space: null, profile: null, video: null, lab: null };

/** The channels a picture's components make, in order. */
export function channelsOf(planes: Plane[], info: ColorInfo): Channel[] {
    const plain = (plane: Plane): Channel => ({ plane, values: null, bits: plane.bits, signed: plane.signed });
    // A palette needs a mapping; files without one are read as if each column were mapped from the first component.
    const mapping = info.mapping ?? (info.palette ? info.palette.columns.map((_, column) => ({ component: 0, column })) : null);
    if (!mapping) return planes.map(plain);
    const channels = mapping.flatMap(({ component, column }): Channel[] => {
        const plane = planes[component];
        if (!plane) return [];
        if (column === null) return [plain(plane)];
        const c = info.palette?.columns[column];
        return c ? [{ plane, values: c.values, bits: c.bits, signed: c.signed }] : [];
    });
    return channels.length ? channels : planes.map(plain);
}

/** Channels split into colors, in their color space's order, and how opaque each pixel is. */
export function sortChannels(channels: Channel[], info: ColorInfo): { colors: Channel[]; alpha: Channel | null; multiplied: boolean } {
    if (!info.definitions) {
        // Without a list, they're in order. One more than the color space has is taken for opacity only where there's no telling otherwise.
        const count = info.space === null ? 0 : colorsIn(info.space);
        return { colors: count ? channels.slice(0, count) : channels, alpha: null, multiplied: false };
    }
    const colors: Channel[] = [];
    let alpha: Channel | null = null;
    let multiplied = false;
    const named = new Set<number>();
    const loose: Channel[] = [];
    for (const { channel, kind, color } of info.definitions) {
        const c = channels[channel];
        if (!c) continue;
        named.add(channel);
        if (kind === 3) loose.push(c);
        else if (kind === 0) {
            // OpenJPEG long wrote a gray picture's one color as of the whole picture (0), and not as the first color.
            if (color > 0 && color <= channels.length) colors[color - 1] = c;
            else loose.push(c);
        } else if ((kind === 1 || kind === 2) && !alpha) {
            alpha = c;
            multiplied = kind === 2;
        }
    }
    const list = [...Array.from({ length: colors.length }, (_, i) => colors[i]).filter((c) => c), ...loose];
    return { colors: list.length ? list : channels.filter((_, i) => !named.has(i)), alpha, multiplied };
}

/** How many colors a color space has, or 0 when it isn't known here. */
function colorsIn(space: number | string): number {
    if (typeof space === 'string') return ({ GRAY: 1, 'RGB ': 3, CMYK: 4, 'Lab ': 3, YCbr: 3, 'CMY ': 3, 'H.273': 3 } as Record<string, number>)[space] ?? 0;
    if (space === 0 || space === 15 || space === 17) return 1;
    return space === 12 || space === 13 ? 4 : space in SPACES ? 3 : 0;
}

/** The enumerated color spaces, by number: T.800's three (Table I.10), and T.801's. */
export const SPACES: Record<number, string> = {
    0: 'Black and white',
    1: 'YCbCr (HDTV)',
    3: 'YCbCr (625-line TV)',
    4: 'YCbCr (525-line TV)',
    9: 'PhotoYCC',
    11: 'CMY',
    12: 'CMYK',
    13: 'YCCK',
    14: 'CIELab',
    15: 'Black and white (black is 0)',
    16: 'sRGB',
    17: 'Grayscale',
    18: 'sYCC (YCbCr of sRGB)',
    19: 'CIEJab',
    20: 'e-sRGB',
    21: 'ROMM-RGB',
    22: 'YPbPr (1125-line TV, 60 Hz)',
    23: 'YPbPr (1250-line TV, 50 Hz)',
    24: 'e-sYCC',
};

/** How large the picture is: a pixel for each of the grid's points, or for each sample when every component skips some (section I.5.3.1.1). */
function sizeOf(size: Size, halved: number): { width: number; height: number; x: number; y: number; step: number } {
    const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
    const step = size.components.reduce((a, c) => gcd(gcd(a, c.dx), c.dy), 0);
    const at = (v: number) => Math.ceil(Math.ceil(v / step) / 2 ** halved);
    const [x, y] = [at(size.x0), at(size.y0)];
    return { width: at(size.x1) - x, height: at(size.y1) - y, x, y, step };
}

/**
 * Channels' samples side by side for each pixel, a byte each: components with fewer samples are spread out. Values
 * are scaled from their own bits to 0 to 255, or `plain`, left as they are (a color's number in a PDF's palette).
 */
export function gather(size: Size, decoded: Decoded, channels: Channel[], plain = false): { width: number; height: number; samples: Uint8Array } {
    const at = sizeOf(size, decoded.halved);
    const samples = pixelBuffer(at.width, at.height, channels.length);
    spread(at, size, decoded, channels, samples, plain ? null : 255);
    return { width: at.width, height: at.height, samples };
}

/** The same scaled to 0 to 65,535: a byte has too few steps for a profile's curves. */
function gatherWide(size: Size, decoded: Decoded, channels: Channel[]): { width: number; height: number; samples: Uint16Array } {
    const at = sizeOf(size, decoded.halved);
    const samples = new Uint16Array(checkBytes(checkPixels(at.width, at.height) * channels.length * 2, 'The picture’s samples') / 2);
    spread(at, size, decoded, channels, samples, 65535);
    return { width: at.width, height: at.height, samples };
}

function spread(place: ReturnType<typeof sizeOf>, size: Size, decoded: Decoded, channels: Channel[], samples: Uint8Array | Uint16Array, full: number | null): void {
    const { width, height, x: left, y: top, step } = place;
    const by = 2 ** decoded.halved;
    const limit = full ?? 255;
    channels.forEach((channel, index) => {
        const { plane, values } = channel;
        const lowest = channel.signed ? -(2 ** (channel.bits - 1)) : 0;
        const scale = full === null ? 1 : full / (2 ** channel.bits - 1);
        const x0 = Math.ceil(Math.ceil(size.x0 / plane.dx) / by);
        const y0 = Math.ceil(Math.ceil(size.y0 / plane.dy) / by);
        const nearest = (i: number, from: number, d: number, first: number, count: number) => Math.max(0, Math.min(count - 1, Math.floor(((from + i) * step) / d) - first));
        const columns = new Int32Array(width);
        for (let i = 0; i < width; i++) columns[i] = nearest(i, left, plane.dx, x0, plane.width);
        if (!plane.width || !plane.height) return;
        for (let y = 0; y < height; y++) {
            const row = nearest(y, top, plane.dy, y0, plane.height) * plane.width;
            for (let x = 0, to = y * width * channels.length + index; x < width; x++, to += channels.length) {
                let v = plane.samples[row + columns[x]];
                if (values) v = values[Math.max(0, Math.min(values.length - 1, v))];
                const scaled = (v - lowest) * scale + 0.5;
                samples[to] = scaled < 0 ? 0 : scaled > limit ? limit : scaled;
            }
        }
    });
}

const clamp = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v + 0.5);

/** CIELab (T.801 section M.11.7.4) to sRGB, by way of XYZ seen in D50 light, from samples of 0 to 255. */
function labColor(info: ColorInfo, bits: number[]) {
    // Without the numbers after it, the usual ones: L from 0 to 100, a of 170 and b of 200 around their middles.
    const full = bits.map((b) => 2 ** b - 1);
    const given = info.lab ?? [100, 0, 170, 2 ** ((bits[1] ?? 8) - 1), 200, 2 ** ((bits[2] ?? 8) - 2) + 2 ** ((bits[2] ?? 8) - 3)];
    const back = (t: number) => (t > 6 / 29 ? t ** 3 : (108 / 841) * (t - 4 / 29));
    const gamma = (v: number) => clamp(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.max(0, v) ** (1 / 2.4) - 0.055));
    const part = (v: number, i: number) => ((v / 255) * full[i] - given[2 * i + 1]) * (given[2 * i] / full[i]);
    return (s: ArrayLike<number>, at: number, out: Uint8Array, to: number) => {
        const m = (part(s[at], 0) + 16) / 116;
        const x = 0.9642 * back(m + part(s[at + 1], 1) / 500);
        const y = back(m);
        const z = 0.8249 * back(m - part(s[at + 2], 2) / 200);
        out[to] = gamma(3.1339 * x - 1.6169 * y - 0.4906 * z);
        out[to + 1] = gamma(-0.9788 * x + 1.9161 * y + 0.0335 * z);
        out[to + 2] = gamma(0.0719 * x - 0.229 * y + 1.4052 * z);
    };
}

/** The picture, and what had to be taken for granted about its colors, if anything. */
export function drawPicture(size: Size, decoded: Decoded, info: ColorInfo): { width: number; height: number; rgba: Uint8Array; note: string | null } {
    const { colors, alpha, multiplied } = sortChannels(channelsOf(decoded.planes, info), info);
    let { space } = info;
    let note: string | null = null;
    const matrix = MATRICES[info.video?.matrix ?? 0];
    if (space === 'H.273') {
        // Gray is the same whatever it would be mixed with.
        if (colors.length < 3) space = 17;
        else if (!matrix?.parts && info.video?.matrix) space = null;
        if (space === null) note = 'How its colors are made from brightness and color differences isn’t one drawn here: it’s drawn as red, green and blue.';
    }
    const need = space === null ? 0 : colorsIn(space);
    if (info.definitions?.some((d) => d.kind === 3)) {
        note = 'What its colors are is known only to the program that made it: the first is drawn, in gray.';
        colors.length = Math.min(1, colors.length);
        space = 17;
    } else if (!need || colors.length < need) {
        if (space !== null) {
            const why = need ? `Its color space needs ${need} channels, and it has ${colors.length}` : 'Its color space isn’t one drawn here';
            note = `${why}: it’s drawn as ${colors.length >= 3 ? 'red, green and blue' : 'gray'}.`;
        }
        // Components with fewer samples than the first are how color is stored apart from brightness.
        space = colors.length < 3 ? 17 : colors[1].plane.dx > colors[0].plane.dx ? 18 : 16;
    }
    const used = colors.slice(0, colorsIn(space ?? 17));
    const count = used.length + (alpha ? 1 : 0);
    const { profile } = info;
    if (profile && typeof space === 'string' && used.length === profile.curves.length) {
        const { width, height, samples } = gatherWide(size, decoded, alpha ? [...used, alpha] : used);
        const rgba = pixelBuffer(width, height, 4);
        for (let i = 0, from = 0, to = 0; i < width * height; i++, from += count, to += 4) {
            const opaque = alpha ? samples[from + used.length] : 65535;
            if (multiplied && opaque) for (let k = 0; k < used.length; k++) samples[from + k] = Math.min(65535, (samples[from + k] * 65535) / opaque);
            iccToSrgb(profile, samples, from, rgba, to);
            rgba[to + 3] = Math.round(opaque / 257);
        }
        return { width, height, rgba, note };
    }
    const { width, height, samples } = gather(size, decoded, alpha ? [...used, alpha] : used);
    const rgba = pixelBuffer(width, height, 4);
    const lab =
        space === 14 || space === 'Lab '
            ? labColor(
                  info,
                  used.map((c) => c.bits)
              )
            : null;
    // TV's ranges leave room at each end: brightness from 16 to 235, colors from 16 to 240.
    const video = space === 'H.273' ? info.video : null;
    const tv = video ? !video.full : space === 1 || space === 3 || space === 4;
    const [kr, kb] = (video && matrix?.parts) ?? (space === 1 ? [0.2126, 0.0722] : [0.299, 0.114]);
    const mixed = video ? video.matrix > 0 : tv || space === 18 || space === 24 || space === 13 || space === 'YCbr';
    const green = 1 - kr - kb;
    for (let i = 0, from = 0, to = 0; i < width * height; i++, from += count, to += 4) {
        const [a, b, c, d] = [samples[from], samples[from + 1], samples[from + 2], samples[from + 3]];
        rgba[to + 3] = alpha ? samples[from + used.length] : 255;
        if (used.length === 1) rgba[to] = rgba[to + 1] = rgba[to + 2] = space === 0 ? 255 - a : a;
        else if (lab) lab(samples, from, rgba, to);
        else if (space === 12 || space === 'CMYK') cmykToRgb(a / 255, b / 255, c / 255, d / 255, rgba, to);
        else if (space === 11 || space === 'CMY ') {
            rgba[to] = 255 - a;
            rgba[to + 1] = 255 - b;
            rgba[to + 2] = 255 - c;
        } else if (mixed) {
            const y = tv ? ((a - 16) * 255) / 219 : a;
            const cb = (b - 128) * (tv ? 255 / 224 : 1);
            const cr = (c - 128) * (tv ? 255 / 224 : 1);
            const red = y + 2 * (1 - kr) * cr;
            const blue = y + 2 * (1 - kb) * cb;
            const mid = y - (2 * kb * (1 - kb) * cb + 2 * kr * (1 - kr) * cr) / green;
            if (space === 13) cmykToRgb(1 - clamp(red) / 255, 1 - clamp(mid) / 255, 1 - clamp(blue) / 255, d / 255, rgba, to);
            else {
                rgba[to] = clamp(red);
                rgba[to + 1] = clamp(mid);
                rgba[to + 2] = clamp(blue);
            }
        } else {
            rgba[to] = a;
            rgba[to + 1] = b;
            rgba[to + 2] = c;
        }
        if (multiplied && rgba[to + 3]) for (let k = 0; k < 3; k++) rgba[to + k] = Math.min(255, (rgba[to + k] * 255) / rgba[to + 3]);
    }
    return { width, height, rgba, note };
}
