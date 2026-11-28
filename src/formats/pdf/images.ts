import { encodePng } from '../../core/png';
import { Budget, MAX_PIXELS, pixelBuffer, TooBig } from '../../core/limits';
import type { Resolver } from './file';
import type { Picture } from './document';
import { Dict, Name, Str, Stream, type Value } from './syntax';

/**
 * A picture (an image XObject, ISO 32000-1 section 8.9.5) as a file to save or open: a JPEG (DCTDecode) or JPEG 2000
 * (JPXDecode) as it's stored, with only the general filters undone; CCITT fax data put in a TIFF, so the TIFF reader
 * draws it; anything else, its samples through its color space (section 8.6) to a PNG. Color is plain: ICC profiles,
 * calibrated spaces and Lab are taken as the gray, RGB or CMYK they're closest to.
 */

export interface PictureFile {
    data: Uint8Array;
    ext: string;
    /** What it is and what was done to it, in words. */
    note: string;
    problem?: string;
}

/** A color space, as many components as it has and how they become RGB. */
interface Space {
    components: number;
    rgb(samples: number[], out: Uint8Array, at: number): void;
    name: string;
}

function space(r: Resolver, v: Value | undefined, depth = 0): Space | null {
    const cs = r.get(v);
    const gray: Space = { components: 1, name: 'gray', rgb: (s, o, at) => (o[at] = o[at + 1] = o[at + 2] = s[0] * 255) };
    const rgb: Space = { components: 3, name: 'RGB', rgb: (s, o, at) => ((o[at] = s[0] * 255), (o[at + 1] = s[1] * 255), (o[at + 2] = s[2] * 255)) };
    const cmyk: Space = {
        components: 4,
        name: 'CMYK',
        rgb: (s, o, at) => {
            const k = 1 - s[3];
            o[at] = 255 * (1 - s[0]) * k;
            o[at + 1] = 255 * (1 - s[1]) * k;
            o[at + 2] = 255 * (1 - s[2]) * k;
        },
    };
    const byName: Record<string, Space> = { DeviceGray: gray, G: gray, CalGray: gray, DeviceRGB: rgb, RGB: rgb, CalRGB: rgb, DeviceCMYK: cmyk, CMYK: cmyk, Lab: rgb };
    if (cs instanceof Name) return byName[cs.value] ?? null;
    if (!Array.isArray(cs) || depth > 4) return null;
    const family = r.get(cs[0]);
    if (!(family instanceof Name)) return null;
    switch (family.value) {
        case 'CalGray':
        case 'CalRGB':
        case 'Lab':
            return byName[family.value];
        case 'ICCBased': {
            const stream = r.stream(cs[1]);
            const count = r.number(stream?.dict.get('N'));
            return (stream && space(r, stream.dict.get('Alternate'), depth + 1)) ?? (count === 1 ? gray : count === 4 ? cmyk : rgb);
        }
        case 'Indexed':
        case 'I': {
            const base = space(r, cs[1], depth + 1);
            const high = r.number(cs[2]) ?? 0;
            const lookupValue = r.get(cs[3]);
            const lookup = lookupValue instanceof Str ? lookupValue.bytes : lookupValue instanceof Stream ? r.decode(lookupValue, 1 << 20).data : null;
            if (!base || !lookup || high < 0 || high > 255) return null;
            const table = new Uint8Array(256 * 3);
            for (let i = 0; i <= high; i++) {
                const samples = Array.from({ length: base.components }, (_, k) => (lookup[i * base.components + k] ?? 0) / 255);
                base.rgb(samples, table, i * 3);
            }
            return { components: 1, name: `indexed, ${high + 1} colors of ${base.name}`, rgb: (s, o, at) => o.set(table.subarray(Math.round(s[0]) * 3, Math.round(s[0]) * 3 + 3), at) };
        }
        case 'Separation':
        case 'DeviceN': {
            // A tint of an ink: drawn as gray, full ink as black.
            const inks = family.value === 'Separation' ? 1 : r.array(cs[1]).length || 1;
            return { components: inks, name: `${family.value} ink`, rgb: (s, o, at) => (o[at] = o[at + 1] = o[at + 2] = 255 * (1 - Math.min(1, s[0]))) };
        }
    }
    return null;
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
    const cs = picture.mask ? null : space(r, stream.dict.get('ColorSpace'));
    if (!picture.mask && !cs) return { data: decoded.data, ext: 'bin', note: 'samples in a color space not drawn here', problem: decoded.problem };
    if (width * height > MAX_PIXELS || width < 1 || height < 1) return { data: decoded.data, ext: 'bin', note: `samples for ${size} pixels, too many to draw`, problem: decoded.problem };
    try {
        budget.take(width * height * 4);
    } catch (e) {
        if (e instanceof TooBig) return { data: decoded.data, ext: 'bin', note: 'samples, not drawn: the file’s pictures together are more than the app draws', problem: decoded.problem };
        throw e;
    }
    const components = cs?.components ?? 1;
    const rowBytes = Math.ceil((width * components * bits) / 8);
    const samples = decoded.data;
    const rgba = pixelBuffer(width, height, 4, 'The picture');
    const max = (1 << Math.min(bits, 8)) - 1;
    const decode = r.array(stream.dict.get('Decode')).map((x) => r.number(x) ?? 0);
    const indexed = cs?.name.startsWith('indexed');
    const sample = new Array<number>(components);
    for (let y = 0; y < height; y++) {
        const row = y * rowBytes;
        for (let x = 0; x < width; x++) {
            for (let c = 0; c < components; c++) {
                const i = x * components + c;
                let v: number;
                if (bits === 8) v = samples[row + i] ?? 0;
                else if (bits === 16) v = samples[row + i * 2] ?? 0;
                else v = ((samples[row + ((i * bits) >> 3)] ?? 0) >> (8 - bits - ((i * bits) & 7))) & max;
                const [lo, hi] = decode.length >= 2 * (c + 1) ? [decode[2 * c], decode[2 * c + 1]] : [0, indexed ? max : 1];
                // Without /Decode, a sample of an indexed picture is the index; otherwise a fraction from 0 to 1.
                sample[c] = indexed ? lo + (v * (hi - lo)) / max : lo + (v / max) * (hi - lo);
            }
            const at = (y * width + x) * 4;
            if (picture.mask) {
                // A stencil: 0 paints (in black here), 1 leaves the page showing (section 8.9.6.2), unless /Decode swaps them.
                const paint = sample[0] < 0.5;
                rgba[at + 3] = paint ? 255 : 0;
            } else {
                cs!.rgb(sample, rgba, at);
                rgba[at + 3] = 255;
            }
        }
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
