import { Bytes, bytesLabel, field, hex } from '../core/bytes';
import { MAX_PIXELS } from '../core/limits';
import type { Field } from '../core/types';

/**
 * Windows' device-independent bitmaps (DIBs), as icons, cursors and bitmap
 * resources store them: a header (BITMAPINFOHEADER, 40 bytes, or a later one
 * that starts the same way; OS/2 and Windows 2's 12-byte BITMAPCOREHEADER),
 * the colors for 1, 4 and 8 bits per pixel, then the rows, each padded to 4
 * bytes, bottom row first unless the height is negative.
 *
 * An icon or cursor gives double the height: the color rows, then as many rows
 * of a 1-bit mask, where 1 means see-through (or, with color under it, the
 * screen inverted). A 32-bit icon carries its own alpha, and the mask is then
 * only for older systems.
 * See https://learn.microsoft.com/windows/win32/api/wingdi/ns-wingdi-bitmapinfoheader.
 *
 * A bitmap of 4 or 8 bits per pixel can be run-length compressed (RLE4, RLE8), as
 * Internet Explorer's and Windows' own DLLs keep many: pairs of a count and a
 * color, or a 0 and an escape: 0 ends a row, 1 ends the picture, 2 moves right
 * and up by the next two bytes, and 3 or more is that many colors as they are,
 * padded to 2 bytes. RLE4's colors are two to a byte, used in turn. Pixels the
 * moves and early ends skip aren't given a color: they're drawn see-through
 * here. The header's image size is how many bytes the compressed pixels take.
 * See https://learn.microsoft.com/windows/win32/gdi/bitmap-compression.
 *
 * The headers' fields are named as Microsoft's documentation of each names them: BITMAPCOREHEADER (bc…),
 * BITMAPINFOHEADER (bi…), BITMAPV4HEADER (bV4…) and BITMAPV5HEADER (bV5…), with LOGCOLORSPACE's color space types
 * and CIEXYZTRIPLE's endpoints. The 52- and 56-byte headers are BITMAPINFOHEADER with the color masks (and the
 * alpha mask) inside it, as Adobe's programs write them; Microsoft doesn't document them, so their masks are named
 * as BITMAPV4HEADER's.
 */

const COMPRESSIONS: Record<number, [string, string]> = {
    0: ['None', 'BI_RGB'],
    1: ['Run-length, 8 bits per pixel', 'BI_RLE8'],
    2: ['Run-length, 4 bits per pixel', 'BI_RLE4'],
    3: ['Bit fields', 'BI_BITFIELDS'],
    4: ['A JPEG picture, for printers', 'BI_JPEG'],
    5: ['A PNG picture, for printers', 'BI_PNG'],
    6: ['Bit fields with alpha (Windows CE)', 'BI_ALPHABITFIELDS'],
    11: ['CMYK, for printers', 'BI_CMYK'],
    12: ['CMYK, run-length, 8 bits per pixel', 'BI_CMYKRLE8'],
    13: ['CMYK, run-length, 4 bits per pixel', 'BI_CMYKRLE4'],
};

/** LOGCOLORSPACE's lcsCSType values: a number, or four letters read as a big-endian number. */
const COLOR_SPACES: Record<number, [string, string]> = {
    0: ['Calibrated RGB: the endpoints and gammas below say what its colors are', 'LCS_CALIBRATED_RGB'],
    0x73524742: ['sRGB', 'LCS_sRGB'],
    0x57696e20: ["Windows' default color space (sRGB)", 'LCS_WINDOWS_COLOR_SPACE'],
    0x4c494e4b: ['A profile in a file of its own, named after the header', 'PROFILE_LINKED'],
    0x4d424544: ['A profile inside the file, after the header', 'PROFILE_EMBEDDED'],
};

const INTENTS: Record<number, [string, string]> = {
    1: ['Saturation: keep colors vivid, for business graphics', 'LCS_GM_BUSINESS'],
    2: ['Relative colorimetric: match colors, for proofs', 'LCS_GM_GRAPHICS'],
    4: ['Perceptual: keep how colors relate, for photographs', 'LCS_GM_IMAGES'],
    8: ['Absolute colorimetric: match colors exactly, white point and all', 'LCS_GM_ABS_COLORIMETRIC'],
};

/** What each header's size says it is, and the prefix its fields' names have. */
const HEADERS: Record<number, [string, string, string]> = {
    12: ['BITMAPCOREHEADER', 'bc', "OS/2 1's and Windows 2's header: 16-bit sizes, and colors of 3 bytes."],
    40: ['BITMAPINFOHEADER', 'bi', "Windows 3's header, the one most bitmaps have."],
    52: ['BITMAPV2INFOHEADER', 'bi', "BITMAPINFOHEADER with the red, green and blue masks inside it, as Adobe's programs write it."],
    56: ['BITMAPV3INFOHEADER', 'bi', "BITMAPINFOHEADER with the color and alpha masks inside it, as Adobe's programs write it."],
    108: ['BITMAPV4HEADER', 'bV4', "Windows 95's header: color masks, and the color space its colors are in."],
    124: ['BITMAPV5HEADER', 'bV5', "Windows 98's header: BITMAPV4HEADER's, with a rendering intent and an ICC profile."],
};

const plural = (v: number, noun: string) => `${v.toLocaleString('en-US')} ${noun}${v === 1 ? '' : 's'}`;

/** A mask's bits in words: "bits 16 to 23". */
function maskBits(mask: number): string {
    if (!mask) return 'none';
    let low = 0;
    while (!((mask >>> low) & 1)) low++;
    let high = 31;
    while (!((mask >>> high) & 1)) high--;
    const run = mask >>> low === 2 ** (high - low + 1) - 1;
    return `${low === high ? `bit ${low}` : `bits ${low} to ${high}`}${run ? '' : ', with gaps'}`;
}

/**
 * The bitmap header at `at`, each field named and explained, as the kind of header its size says it is. `masked` for an
 * icon's or cursor's, whose height counts the mask's rows too. Reads only what's inside `end`.
 */
export function dibHeader(data: Uint8Array, at: number, end: number, masked = false): Field {
    const b = new Bytes(data.subarray(0, end));
    const size = b.u32(at);
    const [kind, p, about] = HEADERS[size] ?? [`Header of ${size} bytes`, 'bi', "A size no Windows or OS/2 bitmap header has: what's after it can't be told."];
    const core = size === 12;
    const children: Field[] = [field('Header size', at, 4, bytesLabel(size), `How many bytes the header takes, which says what kind of header it is: ${kind}.`, `${p}Size`, size)];
    if (!HEADERS[size]) return { name: 'Bitmap header', offset: at, length: Math.min(4, end - at), value: kind, note: about, children };

    const width = core ? b.u16(at + 4) : b.i32(at + 4);
    const height = core ? b.u16(at + 6) : b.i32(at + 8);
    const planes = b.u16(at + (core ? 8 : 12));
    const bits = b.u16(at + (core ? 10 : 14));
    const shown = masked ? Math.floor(height / 2) : Math.abs(height);
    children.push(
        field('Width', at + 4, core ? 2 : 4, plural(width, 'pixel'), 'How many pixels wide the picture is.', `${p}Width`, width),
        field(
            'Height',
            at + (core ? 6 : 8),
            core ? 2 : 4,
            masked ? `${plural(shown, 'pixel')}, and as many rows of mask` : `${plural(Math.abs(height), 'pixel')}, ${height < 0 ? 'the top row first' : 'the bottom row first'}`,
            masked
                ? "An icon's or cursor's height counts its rows twice: its colors' rows, then as many rows of the 1-bit mask that says where it's see-through."
                : 'How many pixels high the picture is. When positive, the rows are stored from the bottom up; when negative, from the top down.',
            `${p}Height`,
            height
        ),
        field('Planes', at + (core ? 8 : 12), 2, planes, 'Always 1. Display cards once kept each bit of a pixel in a plane of its own; a bitmap keeps them together.', `${p}Planes`),
        field('Bits per pixel', at + (core ? 10 : 14), 2, bits <= 8 ? `${bits} (up to ${1 << bits} colors)` : `${bits} (colors as they are)`, bitsNote(bits), `${p}BitCount`, bits)
    );
    if (!core) {
        const compression = b.u32(at + 16);
        const [method, constant] = COMPRESSIONS[compression] ?? [`${compression}: none that Windows defines`, undefined];
        const image = b.u32(at + 20);
        const [x, y] = [b.i32(at + 24), b.i32(at + 28)];
        const used = b.u32(at + 32);
        const important = b.u32(at + 36);
        children.push(
            field(
                'Compression',
                at + 16,
                4,
                constant ? `${method} (${constant})` : method,
                'How the pixels are stored. With bit fields, masks say which bits of a pixel hold its red, green and blue.',
                `${p}Compression`,
                compression
            ),
            field(
                'Image size',
                at + 20,
                4,
                image ? bytesLabel(image) : '0 (not given)',
                'How many bytes the pixels take. It can be 0 when they aren’t compressed, since the width, height and bits per pixel say it.',
                `${p}SizeImage`,
                image
            ),
            field('Horizontal resolution', at + 24, 4, resolution(x), 'How many pixels fit in a meter across, for printing at the right size. 0 says it isn’t known.', `${p}XPelsPerMeter`, x),
            field('Vertical resolution', at + 28, 4, resolution(y), 'How many pixels fit in a meter down.', `${p}YPelsPerMeter`, y),
            field(
                'Colors used',
                at + 32,
                4,
                used ? plural(used, 'color') : bits <= 8 ? `0 (all ${1 << bits})` : '0 (no color table)',
                'How many colors the color table holds. 0 means as many as the bits per pixel allow; with more than 8 bits per pixel, any colors listed are only a suggestion for displays that show few.',
                `${p}ClrUsed`,
                used
            ),
            field(
                'Colors important',
                at + 36,
                4,
                important ? plural(important, 'color') : '0 (all of them)',
                'How many of the colors, from the first, a display short of colors should keep. 0 means all of them.',
                `${p}ClrImportant`,
                important
            )
        );
        if (size >= 52) {
            const masks = ['Red', 'Green', 'Blue', ...(size >= 56 ? ['Alpha'] : [])];
            const q = p === 'bi' ? 'bV4' : p;
            masks.forEach((color, i) => children.push(maskField(b, at + 40 + i * 4, color, `${q}${color}Mask`)));
        }
        if (size >= 108) children.push(...colorSpaceFields(b, at, p, size));
    }
    return { name: 'Bitmap header', offset: at, length: size, value: `${kind}, ${Math.abs(width)} × ${shown}, ${bits} bits per pixel`, note: about, term: kind, children };
}

function bitsNote(bits: number): string {
    if (bits <= 8) return `How many bits each pixel takes: each pixel is a color's number in the color table.`;
    if (bits === 16) return 'How many bits each pixel takes: 5 each of red, green and blue unless masks say otherwise.';
    if (bits === 24) return 'How many bits each pixel takes: a byte each of blue, green and red.';
    if (bits === 32) return 'How many bits each pixel takes: a byte each of blue, green and red, and one that’s unused or, by masks, alpha.';
    return 'How many bits each pixel takes. Windows defines 1, 4, 8, 16, 24 and 32 (and 0, for JPEG and PNG).';
}

const resolution = (ppm: number) => (ppm ? `${ppm.toLocaleString('en-US')} pixels per meter (${Math.round(ppm * 0.0254)} dpi)` : '0 (not given)');

function maskField(b: Bytes, at: number, color: string, term: string): Field {
    const mask = b.u32(at);
    return field(`${color} mask`, at, 4, `0x${hex(mask)} (${maskBits(mask)})`, `Which bits of a pixel hold its ${color.toLowerCase()}.`, term, `0x${hex(mask)}`);
}

/** BITMAPV4HEADER's color space (and BITMAPV5HEADER's intent and profile), after the masks. */
function colorSpaceFields(b: Bytes, at: number, p: string, size: number): Field[] {
    const type = b.u32(at + 56);
    const letters = String.fromCharCode(type >>> 24, (type >>> 16) & 255, (type >>> 8) & 255, type & 255);
    const [space, constant] = COLOR_SPACES[type] ?? [`0x${hex(type)}: not a color space Windows defines`, undefined];
    const calibrated = type === 0;
    const unused = calibrated ? '' : ' Used only for calibrated RGB, so not here.';
    const fixed30 = (v: number) => (v / 2 ** 30).toFixed(4);
    const endpoints: Field[] = ['Red', 'Green', 'Blue'].map((color, i) => {
        const o = at + 60 + i * 12;
        const xyz = [0, 1, 2].map((k) => b.i32(o + k * 4));
        return {
            name: `${color} endpoint`,
            offset: o,
            length: 12,
            value: `X ${fixed30(xyz[0])}, Y ${fixed30(xyz[1])}, Z ${fixed30(xyz[2])}`,
            note: `Where pure ${color.toLowerCase()} is in the CIE XYZ color space.`,
            term: `ciexyz${color}`,
            children: ['X', 'Y', 'Z'].map((axis, k) => field(axis, o + k * 4, 4, fixed30(xyz[k]), 'A fixed-point number: 2 bits before the point and 30 after.', `ciexyz${axis}`, `0x${hex(xyz[k])}`)),
        };
    });
    const out: Field[] = [
        field('Color space', at + 56, 4, constant ? `${space} (${constant})` : space, 'What the picture’s colors mean.', `${p}CSType`, /^[\x20-\x7e]{4}$/.test(letters) ? `"${letters}"` : type),
        {
            name: 'Endpoints',
            offset: at + 60,
            length: 36,
            value: calibrated ? undefined : 'Not used',
            note: `The red, green and blue the picture's colors are made of.${unused}`,
            term: `${p}Endpoints`,
            children: endpoints,
        },
        ...['Red', 'Green', 'Blue'].map((color, i) => {
            const v = b.u32(at + 96 + i * 4);
            return field(
                `${color} gamma`,
                at + 96 + i * 4,
                4,
                (v / 65536).toFixed(4),
                `The gamma of the ${color.toLowerCase()} curve, as a fixed-point number: 16 bits before the point and 16 after.${unused}`,
                `${p}Gamma${color}`,
                `0x${hex(v)}`
            );
        }),
    ];
    if (size >= 124) {
        const intent = b.u32(at + 108);
        const [what, name] = INTENTS[intent] ?? [`${intent}: none that Windows defines`, undefined];
        const [profileAt, profileSize] = [b.u32(at + 112), b.u32(at + 116)];
        const profiled = type === 0x4c494e4b || type === 0x4d424544;
        out.push(
            field('Rendering intent', at + 108, 4, name ? `${what} (${name})` : what, 'How to fit colors that a display or printer can’t show.', `${p}Intent`, intent),
            field(
                'Profile at',
                at + 112,
                4,
                profiled ? `${profileAt.toLocaleString('en-US')}, from the start of this header` : `${profileAt} (no profile)`,
                'Where the ICC profile, or a linked profile’s file name, starts, counting from the start of this header.',
                `${p}ProfileData`,
                profileAt
            ),
            field(
                'Profile size',
                at + 116,
                4,
                profiled ? bytesLabel(profileSize) : `${profileSize} (no profile)`,
                'How many bytes the profile, or the file name, takes.',
                `${p}ProfileSize`,
                profileSize
            ),
            field('Reserved', at + 120, 4, b.u32(at + 120), 'Always 0.', `${p}Reserved`)
        );
    }
    return out;
}

/**
 * The color masks a BITMAPINFOHEADER's bit fields keep after the header (three, or four with alpha), when the header
 * says its pixels are bit fields; null when there are none outside it.
 */
export function dibMasks(data: Uint8Array, at: number, end: number): Field | null {
    const b = new Bytes(data.subarray(0, end));
    const size = b.u32(at);
    const compression = b.u32(at + 16);
    if (size !== 40 || (compression !== 3 && compression !== 6)) return null;
    const colors = compression === 6 ? ['Red', 'Green', 'Blue', 'Alpha'] : ['Red', 'Green', 'Blue'];
    const from = at + 40;
    return {
        name: 'Color masks',
        offset: from,
        length: colors.length * 4,
        note: 'With bit fields and BITMAPINFOHEADER, the masks come after the header, where the color table would start.',
        children: colors.map((color, i) => maskField(b, from + i * 4, color, `${color}Mask`)),
    };
}

/** At most this many of a color table's colors get a field each. */
const LISTED = 4096;

/**
 * A color table of `count` colors at `at`: 3 bytes each after a BITMAPCOREHEADER (RGBTRIPLE), else 4 (RGBQUAD), blue
 * first. `kept` says what the colors are for, when that isn't drawing the pixels (a 24-bit bitmap's suggestions).
 */
export function dibColors(data: Uint8Array, at: number, count: number, core: boolean, kept?: string): Field {
    const entry = core ? 3 : 4;
    const note = `Pixels whose number is {i} are drawn in this color. It's ${core ? 'three bytes: blue, green and red' : 'four bytes: blue, green, red and a byte left as 0'}, each color from 0 to 255.`;
    const children = Array.from({ length: Math.min(count, LISTED) }, (_, i): Field => {
        const c = at + i * entry;
        const [b, g, r] = [data[c] ?? 0, data[c + 1] ?? 0, data[c + 2] ?? 0];
        const rgb = `#${[r, g, b].map((v) => hex(v, 2)).join('')}`;
        const raw = Array.from(data.subarray(c, c + entry)).join(' ');
        return field(`Color ${i}`, c, entry, `${rgb} (red ${r}, green ${g}, blue ${b})`, note.replace('{i}', String(i)), core ? `RGBTRIPLE ${i}` : `RGBQUAD ${i}`, raw);
    });
    if (count > LISTED) children.push(field('More colors', at + LISTED * entry, (count - LISTED) * entry, plural(count - LISTED, 'color'), 'Not listed one by one.'));
    return {
        name: 'Color table',
        offset: at,
        length: count * entry,
        value: plural(count, 'color'),
        note: kept ?? `The colors the pixels are numbers into, counting from 0. Each is ${core ? '3 bytes: blue, green and red' : '4 bytes: blue, green, red and a byte left as 0'}.`,
        term: 'bmiColors',
        children,
    };
}

export interface DibInfo {
    width: number;
    height: number;
    bits: number;
    /** Colors in its table (0 for 16, 24 and 32 bits). */
    colors: number;
    headerSize: number;
    /** Where the colors, the pixels and the mask start, from the DIB's start. */
    colorsAt: number;
    pixelsAt: number;
    maskAt: number | null;
    /** How many bytes it takes in all. */
    length: number;
    /** Pixels the mask marks as the screen inverted (drawn see-through here). */
    inverted: number;
    /** Pixels whose color number is past the end of the color table (drawn black here). */
    beyond: number;
    /** 0 for none, 1 for RLE8, 2 for RLE4. */
    compression: number;
    /** For a compressed bitmap, the pixels it skips (drawn see-through). */
    skipped: number;
    /** What's wrong with a compressed bitmap that could still be drawn, as sentences. */
    problems: string[];
}

/** What a DIB's pixels field says they are, for the fields under it. */
export function pixelsNote(info: DibInfo, topDown = false): string {
    if (!info.compression) return `Row by row, ${topDown ? 'the top row first' : 'the bottom row first'}, each padded to 4 bytes.`;
    const skipped = info.skipped ? ` It skips ${info.skipped.toLocaleString('en-US')} pixel${info.skipped === 1 ? '' : 's'}, drawn see-through here.` : '';
    return `Run-length compressed (RLE${info.compression === 1 ? 8 : 4}): counts and colors, row by row, the bottom row first.${skipped}`;
}

/** A bitmap drawn, or why not: `unsupported` when it's a kind this doesn't draw, rather than one that's wrong. */
export type Dib = { info: DibInfo; rgba: Uint8Array } | { problem: string; unsupported?: boolean };

/**
 * Decodes a DIB at `at` (at most `length` bytes) to RGBA; `masked` for icons and cursors. `pixelsFrom`, from the DIB's
 * start, is where its pixels are when something else says so (a .bmp file's header); otherwise right after the colors.
 */
export function decodeDib(data: Uint8Array, at: number, length: number, masked: boolean, pixelsFrom?: number): Dib {
    const b = new Bytes(data);
    const end = Math.min(data.length, at + length);
    if (at + 12 > end) return { problem: 'it’s too short for a bitmap header' };
    const size = b.u32(at);
    const core = size === 12;
    if (!core && ![40, 52, 56, 108, 124].includes(size)) return { problem: `its header is ${size} bytes, which isn’t a bitmap header’s size (40, or 12, 108, 124)` };
    if (at + size > end) return { problem: 'it’s too short for its own header' };
    const width = core ? b.u16(at + 4) : b.i32(at + 4);
    const rawHeight = core ? b.u16(at + 6) : b.i32(at + 8);
    const bits = b.u16(at + (core ? 10 : 14));
    const compression = core ? 0 : b.u32(at + 16);
    const topDown = rawHeight < 0 && !masked;
    const height = masked ? Math.floor(rawHeight / 2) : Math.abs(rawHeight);
    if (width <= 0 || height <= 0) return { problem: `it says it’s ${width} × ${height}` };
    // As big as the app draws any picture (Dune 2000's MOONSPIN.BMP is a 4800 × 75 strip of frames): past that, not drawn.
    if (width * height > MAX_PIXELS) return { problem: `it says it’s ${width.toLocaleString('en-US')} × ${height.toLocaleString('en-US')}, more pixels than the app draws` };
    const rle = (compression === 1 || compression === 2) && !masked;
    // Bit fields: masks say which of a pixel's bits are red, green and blue; after the header, or in a longer one.
    const masks = compression === 3 && (bits === 16 || bits === 32) ? [0, 1, 2].map((i) => b.u32(at + 40 + i * 4)) : null;
    if (compression !== 0 && !rle && !masks) return { problem: `it’s compressed (method ${compression}), which isn’t drawn here`, unsupported: true };
    if (rle && bits !== (compression === 1 ? 8 : 4))
        return { problem: `it’s run-length compressed for ${compression === 1 ? 8 : 4} bits per pixel (RLE${compression === 1 ? 8 : 4}), but has ${bits}` };
    if (rle && rawHeight < 0) return { problem: 'it’s compressed and its height is negative (the top row first), which a compressed bitmap can’t be' };
    if (![1, 4, 8, 16, 24, 32].includes(bits)) return { problem: `it has ${bits} bits per pixel` };
    const used = core ? 0 : b.u32(at + 32);
    const colors = bits <= 8 ? (used && used <= 1 << bits ? used : 1 << bits) : 0;
    const entry = core ? 3 : 4;
    const colorsAt = size + (masks && size === 40 ? 12 : 0);
    const stride = ((width * bits + 31) >> 5) * 4;
    const maskStride = ((width + 31) >> 5) * 4;
    if (pixelsFrom !== undefined && pixelsFrom < colorsAt + colors * entry)
        return { problem: `its pixels are said to start at ${pixelsFrom}, inside its own header and colors (which end at ${colorsAt + colors * entry})` };
    const pixelsAt = pixelsFrom ?? colorsAt + colors * entry;
    const rgba = new Uint8Array(width * height * 4);
    let beyond = 0;
    const color = (i: number) => {
        const c = at + colorsAt + i * entry;
        if (i < colors) return [data[c + 2], data[c + 1], data[c]];
        beyond++;
        return [0, 0, 0];
    };
    if (rle) {
        if (at + colorsAt + colors * entry > end) return { problem: 'its colors run past the end of the data it’s given' };
        const said = b.u32(at + 20);
        const there = Math.max(0, end - at - pixelsAt);
        const r = unpackRle(data, at + pixelsAt, Math.min(there, said || there), width, height, compression === 1 ? 8 : 4);
        const problems: string[] = [];
        if (!said) problems.push('It doesn’t say how many bytes its compressed pixels take (its image size is 0), as a compressed bitmap must.');
        else if (said > there) problems.push(`It says its compressed pixels take ${bytesLabel(said)}, but only ${bytesLabel(there)} are there.`);
        problems.push(...r.problems);
        // Real files can have two zeros after the marker that ends the picture, and count them (LockNote 2's pictures, which look to be Photoshop's: 72 dots per inch).
        const rest = data.subarray(at + pixelsAt + r.used, at + pixelsAt + Math.min(said, there));
        if (rest.length > 2 || rest.some((v) => v !== 0))
            problems.push(`Its compressed pixels end ${bytesLabel(r.used)} in, ${bytesLabel(Math.min(said, there) - r.used)} short of the ${bytesLabel(said)} its image size gives them.`);
        let skipped = 0;
        for (let y = 0; y < height; y++)
            for (let x = 0; x < width; x++) {
                const i = r.pixels[(height - 1 - y) * width + x];
                if (i < 0) skipped++;
                else rgba.set([...color(i), 255], (y * width + x) * 4);
            }
        const length = pixelsAt + (said && said <= there ? said : r.used);
        return { info: { width, height, bits, colors, headerSize: size, colorsAt, pixelsAt, maskAt: null, length, inverted: 0, beyond, compression, skipped, problems }, rgba };
    }
    const maskAt = masked ? pixelsAt + stride * height : null;
    const total = (maskAt ?? pixelsAt) + (masked ? maskStride : stride) * height;
    if (at + total > end) return { problem: `its ${width} × ${height} pixels run past the end of the data it’s given` };

    // 32-bit icons carry alpha; if every pixel's is 0, it's an older one that relies on the mask.
    let alpha = false;
    if (bits === 32) for (let i = 0; i < width * height && !alpha; i++) if (data[at + pixelsAt + i * 4 + 3]) alpha = true;
    let inverted = 0;
    for (let y = 0; y < height; y++) {
        const row = at + pixelsAt + (topDown ? y : height - 1 - y) * stride;
        const maskRow = maskAt === null ? 0 : at + maskAt + (height - 1 - y) * maskStride;
        for (let x = 0; x < width; x++) {
            const o = (y * width + x) * 4;
            let rgb: number[];
            let a = 255;
            if (bits <= 8) {
                const bit = x * bits;
                rgb = color((data[row + (bit >> 3)] >> (8 - bits - (bit & 7))) & ((1 << bits) - 1));
            } else if (masks) {
                const v = bits === 16 ? b.u16(row + x * 2) : b.u32(row + x * 4);
                rgb = masks.map((m) => (m ? Math.round((((v & m) >>> 0) / m) * 255) : 0));
                if (alpha) a = data[row + x * 4 + 3];
            } else if (bits === 16) {
                const v = data[row + x * 2] | (data[row + x * 2 + 1] << 8);
                rgb = [((v >> 10) & 31) * 8.23, ((v >> 5) & 31) * 8.23, (v & 31) * 8.23].map(Math.round);
            } else {
                const p = row + x * (bits / 8);
                rgb = [data[p + 2], data[p + 1], data[p]];
                if (bits === 32 && alpha) a = data[p + 3];
            }
            if (maskAt !== null && !(bits === 32 && alpha) && (data[maskRow + (x >> 3)] >> (7 - (x & 7))) & 1) {
                if (rgb.some((v) => v)) inverted++;
                a = 0;
            }
            rgba.set([rgb[0], rgb[1], rgb[2], a], o);
        }
    }
    return { info: { width, height, bits, colors, headerSize: size, colorsAt, pixelsAt, maskAt, length: total, inverted, beyond, compression: 0, skipped: 0, problems: [] }, rgba };
}

/**
 * Unpacks RLE8 or RLE4 pixels (`length` bytes at `at`) to color numbers, the bottom row first, -1 where it gives no
 * color; `used` is how many bytes it took, up to and with the end-of-picture marker.
 */
function unpackRle(data: Uint8Array, at: number, length: number, width: number, height: number, bits: 8 | 4): { pixels: Int16Array; used: number; problems: string[] } {
    const pixels = new Int16Array(width * height).fill(-1);
    const end = at + length;
    const problems: string[] = [];
    let p = at;
    let x = 0;
    let y = 0;
    let outside = 0;
    let ended = false;
    const put = (i: number) => {
        if (x < width && y < height) pixels[y * width + x] = i;
        else outside++;
        x++;
    };
    // Every turn takes at least 2 bytes, so the loop ends with the data.
    while (p + 2 <= end) {
        const count = data[p];
        const value = data[p + 1];
        p += 2;
        if (count) {
            for (let n = 0; n < count; n++) put(bits === 8 ? value : n & 1 ? value & 15 : value >> 4);
        } else if (value === 0) {
            x = 0;
            y++;
        } else if (value === 1) {
            ended = true;
            break;
        } else if (value === 2) {
            if (p + 2 > end) break;
            x += data[p];
            y += data[p + 1];
            p += 2;
        } else {
            const bytes = bits === 8 ? value : (value + 1) >> 1;
            if (p + bytes > end) {
                problems.push(`Its compressed pixels end partway through a run of ${value} colors.`);
                p = end;
                break;
            }
            for (let n = 0; n < value; n++) put(bits === 8 ? data[p + n] : n & 1 ? data[p + (n >> 1)] & 15 : data[p + (n >> 1)] >> 4);
            p += bytes + (bytes & 1);
        }
    }
    if (!ended)
        problems.push(
            `Its compressed pixels run out without the marker that ends the picture${y < height ? `, at row ${(y + 1).toLocaleString('en-US')} of ${height.toLocaleString('en-US')} from the bottom` : ''}.`
        );
    if (outside)
        problems.push(
            `${outside.toLocaleString('en-US')} of its compressed pixel${outside === 1 ? ' falls' : 's fall'} outside the picture, past a row’s end or above its top row: ${outside === 1 ? 'it’s' : 'they’re'} left out here.`
        );
    return { pixels, used: Math.min(p, end) - at, problems };
}

/** A device-independent bitmap as a BMP file: the 14-byte file header before it, saying where its pixels start. */
export function dibToBmp(dib: Uint8Array): Uint8Array {
    if (dib.length < 16) return dib;
    const v = new DataView(dib.buffer, dib.byteOffset, dib.byteLength);
    const header = v.getUint32(0, true);
    const core = header === 12;
    if (!core && dib.length < 40) return dib;
    const bits = v.getUint16(core ? 10 : 14, true);
    const used = core ? 0 : v.getUint32(32, true);
    const palette = bits <= 8 ? (used || 1 << bits) * (core ? 3 : 4) : header === 40 && v.getUint32(16, true) === 3 ? 12 : 0;
    const out = new Uint8Array(14 + dib.length);
    const o = new DataView(out.buffer);
    out.set([0x42, 0x4d]);
    o.setUint32(2, out.length, true);
    o.setUint32(10, 14 + header + palette, true);
    out.set(dib, 14);
    return out;
}
