import { decodeJpeg, segmentsOf } from '../jpeg/decode';
import { decodeCcitt } from '../tiff/ccitt';
import { encodePng } from '../../core/png';
import { Budget, checkPixels, MAX_PIXELS, pixelBuffer, TooBig } from '../../core/limits';
import type { Resolver } from './file';
import type { Picture } from './document';
import { CMYK, GRAY, readSpace, RGB, type Space } from './colors';
import { Dict, Stream } from './syntax';

/**
 * A picture (an image XObject, ISO 32000-1 section 8.9.5) as a file to save or open: a JPEG (DCTDecode) or JPEG 2000
 * (JPXDecode) as it's stored, with only the general filters undone; CCITT fax data put in a TIFF, so the TIFF reader
 * draws it; anything else, its samples through its color space (section 8.6) to a PNG. For drawing a
 * page, the same pictures as pixels, with what lets the page show through them: a stencil, a mask, a range of colors
 * (section 8.9.6) or a soft mask (section 11.6.5.3).
 */

export interface PictureFile {
    data: Uint8Array;
    ext: string;
    /** What it is and what was done to it, in words. */
    note: string;
    problem?: string;
}

/** A little-endian TIFF holding one strip of CCITT data, for the TIFF reader to draw (TIFF 6.0 sections 2, 8, 11). */
function ccittTiff(data: Uint8Array, width: number, height: number, parms: Dict | null, r: Resolver): Uint8Array {
    const k = r.number(parms?.get('K')) ?? 0;
    const align = r.get(parms?.get('EncodedByteAlign')) === true;
    const compression = k < 0 ? 4 : 3;
    // T4Options: bit 0 is 2D coding, bit 2 that end-of-line codes are padded to a byte.
    const t4 = (k > 0 ? 1 : 0) | (align ? 4 : 0);
    const tags: [number, number, number, number][] = [
        [256, 4, 1, width],
        [257, 4, 1, height],
        [258, 3, 1, 1],
        [259, 3, 1, compression],
        [262, 3, 1, 0],
        [273, 4, 1, 0],
        [277, 3, 1, 1],
        [278, 4, 1, height],
        [279, 4, 1, data.length],
        compression === 3 ? [292, 4, 1, t4] : [293, 4, 1, 0],
    ];
    const ifdSize = 2 + tags.length * 12 + 4;
    const out = new Uint8Array(8 + ifdSize + data.length);
    const view = new DataView(out.buffer);
    out.set([0x49, 0x49, 42, 0]);
    view.setUint32(4, 8, true);
    view.setUint16(8, tags.length, true);
    tags.forEach(([tag, type, count, value], i) => {
        const at = 10 + i * 12;
        view.setUint16(at, tag, true);
        view.setUint16(at + 2, type, true);
        view.setUint32(at + 4, count, true);
        if (tag === 273) value = 8 + ifdSize;
        if (type === 3) view.setUint16(at + 8, value, true);
        else view.setUint32(at + 8, value, true);
    });
    out.set(data, 8 + ifdSize);
    return out;
}

/** A picture as a file, `budget` taking what its pixels need. */
export function pictureFile(r: Resolver, picture: Picture, budget: Budget): PictureFile | null {
    const { stream, width, height } = picture;
    const decoded = r.decode(stream, 1 << 28);
    const filters = r.filters(stream.dict);
    const parms = filters.find((f) => f.name === decoded.image || (f.name === 'CCF' && decoded.image === 'CCITTFaxDecode'))?.parms ?? null;
    const size = `${width.toLocaleString('en-US')} × ${height.toLocaleString('en-US')}`;
    if (decoded.image === 'DCTDecode') return { data: decoded.data, ext: 'jpg', note: `JPEG, ${size}`, problem: decoded.problem };
    if (decoded.image === 'JPXDecode') return { data: decoded.data, ext: 'jp2', note: `JPEG 2000, ${size}`, problem: decoded.problem };
    if (decoded.image === 'JBIG2Decode') return { data: decoded.data, ext: 'jb2', note: `JBIG2, ${size} (without its file header, and its shared /JBIG2Globals apart)`, problem: decoded.problem };
    if (decoded.image === 'CCITTFaxDecode') {
        if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || width > 1 << 16 || height > 1 << 20) return null;
        return { data: ccittTiff(decoded.data, width, height, parms, r), ext: 'tif', note: `CCITT fax, ${size}, put in a TIFF`, problem: decoded.problem };
    }
    if (decoded.problem && !decoded.data.length) return { data: stream.raw, ext: 'bin', note: 'as stored', problem: decoded.problem };

    // Samples, row by row, each row starting on a byte.
    const bits = picture.mask ? 1 : picture.bits;
    if (![1, 2, 4, 8, 16].includes(bits)) return { data: decoded.data, ext: 'bin', note: `samples of ${bits} bits, which PDF doesn’t have`, problem: decoded.problem };
    const cs = picture.mask ? null : readSpace(r, stream.dict.get('ColorSpace'));
    if (!picture.mask && (!cs || cs.pattern)) return { data: decoded.data, ext: 'bin', note: 'samples in a color space not drawn here', problem: decoded.problem };
    if (width * height > MAX_PIXELS || width < 1 || height < 1) return { data: decoded.data, ext: 'bin', note: `samples for ${size} pixels, too many to draw`, problem: decoded.problem };
    const samples = decoded.data;
    const rowBytes = Math.ceil((width * (cs?.components ?? 1) * bits) / 8);
    const decode = r.array(stream.dict.get('Decode')).map((x) => r.number(x) ?? 0);
    let rgba: Uint8Array;
    try {
        budget.take(width * height * 4);
        rgba = toPixels(samples, width, height, bits, cs, decode);
    } catch (e) {
        if (e instanceof TooBig) return { data: samples, ext: 'bin', note: 'samples, not drawn: the file’s pictures together are more than the app draws', problem: decoded.problem };
        throw e;
    }
    const shortRows = samples.length < rowBytes * height;
    return {
        data: encodePng(width, height, rgba),
        ext: 'png',
        note: `${size}, ${picture.mask ? 'a stencil mask' : `${bits}-bit ${cs!.name}`}, as a PNG`,
        problem:
            decoded.problem ?? (shortRows ? `its samples are ${samples.length.toLocaleString('en-US')} bytes, short of the ${(rowBytes * height).toLocaleString('en-US')} its size needs` : undefined),
    };
}

/**
 * Samples, row by row, each row starting on a byte, as RGBA. Without a color space they're a stencil (section
 * 8.9.6.2): 0 paints, in black here, and 1 leaves the page showing, unless /Decode swaps them.
 */
function toPixels(samples: Uint8Array, width: number, height: number, bits: number, cs: Space | null, decode: number[], hidden?: number[]): Uint8Array {
    const components = cs?.components ?? 1;
    const rowBytes = Math.ceil((width * components * bits) / 8);
    const rgba = pixelBuffer(width, height, 4, 'The picture');
    const max = (1 << Math.min(bits, 8)) - 1;
    const indexed = cs?.name.startsWith('indexed');
    // Without /Decode, a sample of an indexed picture is the index; in Lab, a number in its range; otherwise a fraction from 0 to 1.
    const ranges = Array.from({ length: components }, (_, c) =>
        decode.length >= 2 * (c + 1) ? [decode[2 * c], decode[2 * c + 1]] : indexed ? [0, max] : cs?.range ? [cs.range[2 * c], cs.range[2 * c + 1]] : [0, 1]
    );
    const valueOf = ranges.map(([lo, hi]) => Float32Array.from({ length: max + 1 }, (_, v) => lo + (v / max) * (hi - lo)));
    const raw = new Array<number>(components).fill(0);
    const sample = new Array<number>(components).fill(0);
    // One component has at most 256 values: each one's color is worked out once.
    let known: Uint8Array | null = null;
    if (cs && components === 1) {
        known = new Uint8Array((max + 1) * 3);
        for (let v = 0; v <= max; v++) cs.rgb([valueOf[0][v]], known, v * 3);
    }
    let last = -1;
    for (let y = 0; y < height; y++) {
        const row = y * rowBytes;
        if (row >= samples.length && !cs) break;
        for (let x = 0; x < width; x++) {
            let key = 0;
            for (let c = 0; c < components; c++) {
                const i = x * components + c;
                let v: number;
                if (bits === 8) v = samples[row + i] ?? 0;
                else if (bits === 16) v = samples[row + i * 2] ?? 0;
                else v = ((samples[row + ((i * bits) >> 3)] ?? 0) >> (8 - bits - ((i * bits) & 7))) & max;
                raw[c] = v;
                key = key * 256 + v;
            }
            const at = (y * width + x) * 4;
            if (!cs) {
                rgba[at + 3] = valueOf[0][raw[0]] < 0.5 ? 255 : 0;
                continue;
            }
            if (known) {
                rgba[at] = known[raw[0] * 3];
                rgba[at + 1] = known[raw[0] * 3 + 1];
                rgba[at + 2] = known[raw[0] * 3 + 2];
            } else if (key === last && x && components <= 4) {
                // Neighbors are often the same.
                rgba[at] = rgba[at - 4];
                rgba[at + 1] = rgba[at - 3];
                rgba[at + 2] = rgba[at - 2];
            } else {
                for (let c = 0; c < components; c++) sample[c] = valueOf[c][raw[c]];
                cs.rgb(sample, rgba, at);
            }
            last = key;
            // A range of each component that isn't painted (section 8.9.6.4).
            rgba[at + 3] = hidden && raw.every((v, c) => v >= hidden[2 * c] && v <= hidden[2 * c + 1]) ? 0 : 255;
        }
    }
    return rgba;
}

export interface Pixels {
    width: number;
    height: number;
    rgba: Uint8Array;
    /** Only where to paint, in the color in force: the alpha says. */
    stencil: boolean;
}

/** A picture's samples, whatever they're stored as. */
function samplesOf(r: Resolver, stream: Stream, width: number, height: number, depth: number): { samples: Uint8Array; components?: number; width: number; height: number; bits: number } {
    const decoded = r.decode(stream, 1 << 28);
    if (decoded.sealed) throw new Error('it’s encrypted');
    const parms =
        r.filters(stream.dict).find((f) => f.name === decoded.image || (f.name === 'CCF' && decoded.image === 'CCITTFaxDecode') || (f.name === 'DCT' && decoded.image === 'DCTDecode'))?.parms ?? null;
    switch (decoded.image) {
        case undefined:
            return { samples: decoded.data, width, height, bits: depth };
        case 'DCTDecode': {
            const given = r.number(parms?.get('ColorTransform'));
            const p = decodeJpeg(decoded.data, segmentsOf(decoded.data).segments, given === null ? undefined : given !== 0, true);
            return { samples: p.samples!, components: p.components!, width: p.width, height: p.height, bits: 8 };
        }
        case 'CCITTFaxDecode': {
            const k = r.number(parms?.get('K')) ?? 0;
            const columns = r.number(parms?.get('Columns')) ?? 1728;
            const rows = Math.max(r.number(parms?.get('Rows')) ?? 0, height);
            checkPixels(columns, rows);
            const options = (k > 0 ? 1 : 0) | (r.get(parms?.get('EncodedByteAlign')) === true ? 8 : 0);
            const samples = decodeCcitt(k < 0 ? 4 : 3, decoded.data, columns, rows, options, true);
            // Black is 0 in a PDF's samples, unless /BlackIs1.
            if (r.get(parms?.get('BlackIs1')) !== true) for (let i = 0; i < samples.length; i++) samples[i] ^= 255;
            return { samples, width: columns, height: rows, bits: 1 };
        }
    }
    throw new Error(`${decoded.image === 'JPXDecode' ? 'JPEG 2000' : decoded.image === 'JBIG2Decode' ? 'JBIG2' : decoded.image} pictures aren’t drawn here`);
}

/** Every `by` × `by` pixels averaged into one: a scan at 600 dots to the inch has more than a page on screen can show. */
function shrunk({ width, height, rgba, stencil }: Pixels, by: number): Pixels {
    const [w, h] = [Math.ceil(width / by), Math.ceil(height / by)];
    const out = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
            let [red, green, blue, alpha, count] = [0, 0, 0, 0, 0];
            for (let sy = y * by; sy < Math.min(height, (y + 1) * by); sy++)
                for (let sx = x * by; sx < Math.min(width, (x + 1) * by); sx++) {
                    const i = (sy * width + sx) * 4;
                    const a = rgba[i + 3];
                    red += rgba[i] * a;
                    green += rgba[i + 1] * a;
                    blue += rgba[i + 2] * a;
                    alpha += a;
                    count++;
                }
            const o = (y * w + x) * 4;
            if (alpha) {
                out[o] = red / alpha;
                out[o + 1] = green / alpha;
                out[o + 2] = blue / alpha;
            }
            out[o + 3] = alpha / count;
        }
    return { width: w, height: h, rgba: out, stencil };
}

/** How many of a picture's pixels are made one, when it's drawn `across` by `down` points: leaves it about 360 to the inch, enough for four times the page's size. */
const shrinkBy = (width: number, height: number, across: number, down: number) => Math.max(1, Math.min(64, Math.floor(Math.min(width / Math.max(across, 1), height / Math.max(down, 1)) / 5)));

/**
 * A picture as a page shows it, `across` by `down` points there. Throws, saying what's wrong, when it can't be drawn.
 * `budget` takes what its pixels need.
 */
export function pagePicture(r: Resolver, stream: Stream, resources: Dict | null, across: number, down: number, budget: Budget, isMask = false): Pixels {
    const { dict } = stream;
    const width = r.number(dict.get('Width')) ?? 0;
    const height = r.number(dict.get('Height')) ?? 0;
    if (width < 1 || height < 1) throw new Error(`a picture is ${width} × ${height}`);
    checkPixels(width, height);
    const stencil = r.get(dict.get('ImageMask')) === true;
    const from = samplesOf(r, stream, width, height, stencil ? 1 : (r.number(dict.get('BitsPerComponent')) ?? 8));
    checkPixels(from.width, from.height);
    if (![1, 2, 4, 8, 16].includes(from.bits)) throw new Error(`a picture’s samples are ${from.bits} bits, which PDF doesn’t have`);
    budget.take(from.width * from.height * 4);
    let cs = stencil ? null : readSpace(r, dict.get('ColorSpace'), resources);
    if (!stencil && from.components && (!cs || cs.components !== from.components)) cs = from.components === 1 ? GRAY : from.components === 4 ? CMYK : RGB;
    if (!stencil && (!cs || cs.pattern)) throw new Error('a picture’s color space can’t be read');
    const mask = r.get(dict.get('Mask'));
    const hidden = Array.isArray(mask) && cs && mask.length >= cs.components * 2 ? mask.map((x) => r.number(x) ?? 0) : undefined;
    const numbers = (d: Dict, key: string) => r.array(d.get(key)).map((x) => r.number(x) ?? 0);
    let made: Pixels = { width: from.width, height: from.height, stencil, rgba: toPixels(from.samples, from.width, from.height, from.bits, cs, numbers(dict, 'Decode'), hidden) };
    const by = shrinkBy(made.width, made.height, across, down);
    if (by > 1) made = shrunk(made, by);

    // What shows through it: a soft mask's gray, or a stencil whose painted parts are the ones left out.
    const soft = r.stream(dict.get('SMask'));
    const hard = mask instanceof Stream ? mask : null;
    const over = soft ?? hard;
    if (over && !stencil && !isMask) {
        const alpha = pagePicture(r, over, null, across, down, budget, true);
        const value = (i: number) => (alpha.stencil ? alpha.rgba[i * 4 + 3] : alpha.rgba[i * 4]);
        // Whichever has more pixels decides how many the picture gets.
        if (alpha.width * alpha.height > made.width * made.height) {
            budget.take(alpha.width * alpha.height * 4);
            const bigger = new Uint8Array(alpha.width * alpha.height * 4);
            for (let y = 0; y < alpha.height; y++)
                for (let x = 0; x < alpha.width; x++) {
                    const i = (Math.floor((y * made.height) / alpha.height) * made.width + Math.floor((x * made.width) / alpha.width)) * 4;
                    const o = (y * alpha.width + x) * 4;
                    bigger[o] = made.rgba[i];
                    bigger[o + 1] = made.rgba[i + 1];
                    bigger[o + 2] = made.rgba[i + 2];
                    bigger[o + 3] = made.rgba[i + 3];
                }
            made = { width: alpha.width, height: alpha.height, rgba: bigger, stencil };
        }
        // /Matte: the picture was mixed with this color by its mask, and is unmixed (section 11.6.5.3).
        const matte = soft && cs ? numbers(soft.dict, 'Matte') : [];
        const under = new Uint8Array(3);
        if (cs && matte.length === cs.components) cs.rgb(matte, under, 0);
        for (let y = 0; y < made.height; y++)
            for (let x = 0; x < made.width; x++) {
                const a = value(Math.floor((y * alpha.height) / made.height) * alpha.width + Math.floor((x * alpha.width) / made.width));
                const o = (y * made.width + x) * 4;
                if (matte.length && a) for (let k = 0; k < 3; k++) made.rgba[o + k] = Math.max(0, Math.min(255, under[k] + ((made.rgba[o + k] - under[k]) * 255) / a));
                made.rgba[o + 3] = (made.rgba[o + 3] * a) / 255;
            }
    }
    return made;
}
