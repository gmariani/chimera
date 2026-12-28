import { bytesLabel, hex } from '../../core/bytes';
import { crc32 } from '../../core/crc32';
import { deflateFields, pieceOf } from '../../core/deflate-steps';
import type { Budget } from '../../core/field-reader';
import { adler32, type Ends, inflate } from '../../core/inflate';
import { checkBytes, checkPixels, pixelBuffer } from '../../core/limits';
import { stepBudget } from '../../core/steps';
import type { Entry, Field, FormatParser, Preview } from '../../core/types';
import { zlibFields } from '../../core/zlib-fields';
import { exifSummary, readExif, whereTaken } from '../tiff/ifd';

/**
 * PNG pictures, as the W3C's PNG Specification (Third Edition, 2025; the same as ISO/IEC 15948 with its additions)
 * describes them: https://www.w3.org/TR/png-3/. An 8-byte signature, then chunks, each a big-endian length, a 4-letter
 * type, the data and a CRC of the type and data. IHDR says how the picture is stored; the IDAT chunks, joined, are one
 * zlib stream (RFC 1950) of deflate data (RFC 1951) holding the rows, each with a filter byte first. APNG's chunks
 * (acTL, fcTL, fdAT) are part of the Third Edition. The registered extensions (oFFs, sCAL, sTER, gIFg and the rest) are
 * from the PNG group's "Extensions to the PNG 1.2 Specification, Version 1.5.0"; ImageMagick's vpAg and caNv from its
 * coders/png.c; Apple's CgBI (iPhone PNGs: no zlib wrapper, BGRA with premultiplied alpha) from files.
 */

export const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const COLOR_TYPES: Record<number, string> = { 0: 'Grayscale', 2: 'RGB', 3: 'Palette', 4: 'Grayscale and alpha', 6: 'RGBA' };
/** Samples per pixel of each color type. */
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
/** The bit depths each color type allows. */
const DEPTHS: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
const FILTERS = ['None', 'Sub', 'Up', 'Average', 'Paeth'];
/** The most characters of a text kept for showing. */
const KEPT = 20_000;
/** The most entries of a list (palette, histogram, suggested palette) given a field each. */
const LISTED = 4096;

/** Each chunk's name in words, and what it's for. */
const CHUNKS: Record<string, [string, string]> = {
    IHDR: ['Header', "The picture's size and how its pixels are stored. It must be the first chunk."],
    PLTE: ['Palette', 'The colors a palette picture draws with: each pixel is an index into this list.'],
    IDAT: ['Picture data', "Part of the picture's pixels. Joined in order, every IDAT chunk's data makes one zlib stream, so a stream can be split across chunks at any byte."],
    IEND: ['End', "Marks the end of the PNG. It's always empty, and must be the last chunk."],
    tRNS: ['Transparency', 'Which colors are transparent, for a picture with no alpha channel of its own.'],
    gAMA: ['Gamma', "The gamma the picture's samples were encoded with, so a viewer can show it at the right brightness."],
    cHRM: ['Chromaticities', "What the picture's red, green, blue and white are, as points on the CIE 1931 color chart."],
    sRGB: ['sRGB color space', 'Says the picture is in the sRGB color space, and how to fit colors a display can’t show.'],
    iCCP: ['ICC profile', "An ICC color profile, which says exactly what the picture's colors mean."],
    cICP: ['Coding-independent code points', 'The color space as video standards name it (ITU-T H.273): used for HDR pictures.'],
    mDCV: ['Mastering display', 'The display the picture was made on: its colors and how bright and dark it went. Used for HDR pictures.'],
    cLLI: ['Content light levels', 'How bright the brightest pixel and the brightest frame are, for HDR displays.'],
    sBIT: ['Significant bits', 'How many bits of each sample were meaningful in the original, before it was scaled to this bit depth.'],
    tEXt: ['Text', 'A piece of text with a keyword that says what it is, in Latin-1.'],
    zTXt: ['Compressed text', 'A piece of text with a keyword that says what it is, in Latin-1, compressed with deflate.'],
    iTXt: ['International text', 'A piece of text with a keyword that says what it is, in UTF-8, with its language; it can be compressed.'],
    bKGD: ['Background color', 'The color to show behind the picture when there is nothing better, such as under transparent pixels.'],
    hIST: ['Palette histogram', 'Roughly how often each palette color is used.'],
    pHYs: ['Pixel size', "How big a pixel is: how many fit in a meter, or only their shape when the unit isn't known."],
    sPLT: ['Suggested palette', 'A shorter list of colors to use on a display that can show only a few.'],
    eXIf: ['EXIF', "EXIF metadata, the same as a camera's JPEG carries: the camera, the date, the settings."],
    tIME: ['Last changed', 'When the picture was last changed, in UTC.'],
    acTL: ['Animation control (APNG)', 'Makes the file an animation: how many frames it has and how many times it plays.'],
    fcTL: ['Frame control (APNG)', "One frame of the animation: where it goes, how long it shows, and how it's drawn over the last."],
    fdAT: ['Frame data (APNG)', "Part of a frame's pixels, stored like IDAT's but after a sequence number."],
    oFFs: ['Picture offset', 'Where the picture goes on a page, from its top left corner.'],
    sCAL: ['Physical scale', 'How big a pixel is in the real world, for maps and scientific pictures.'],
    pCAL: ['Pixel calibration', 'How pixel values map to physical quantities, such as heights on a map.'],
    sTER: ['Stereo picture', 'Says the picture is two views side by side, for 3D.'],
    gIFg: ['GIF graphic control', "A GIF frame's settings, kept when a GIF was converted."],
    gIFx: ['GIF application extension', 'A GIF application extension, kept when a GIF was converted.'],
    gIFt: ['GIF plain text', "A GIF's plain text extension, kept when a GIF was converted. It's been withdrawn."],
    fRAc: ['Fractal parameters', 'Parameters for fractal pictures. Registered, but its layout was never published.'],
    dSIG: ['Digital signature', 'A digital signature over the chunks between two dSIG chunks.'],
    vpAg: ['Virtual page (ImageMagick)', "ImageMagick's own chunk: the size of the page the picture sits on."],
    caNv: ['Canvas (ImageMagick)', "ImageMagick's own chunk: the canvas the picture sits on, and where."],
    CgBI: [
        'Apple iPhone mark',
        "Apple's mark for its own variant of PNG, made by Xcode for iPhone apps: no zlib wrapper, colors stored blue first, and alpha premultiplied. Other programs can't read it.",
    ],
};

/** Where chunks may go, by the spec's table of chunk ordering. */
const ORDER: Record<string, { once?: boolean; beforePlte?: boolean; afterPlte?: boolean; beforeIdat?: boolean }> = {
    IHDR: { once: true },
    PLTE: { once: true, beforeIdat: true },
    IEND: { once: true },
    cHRM: { once: true, beforePlte: true, beforeIdat: true },
    cICP: { once: true, beforePlte: true, beforeIdat: true },
    mDCV: { once: true, beforePlte: true, beforeIdat: true },
    cLLI: { once: true, beforePlte: true, beforeIdat: true },
    gAMA: { once: true, beforePlte: true, beforeIdat: true },
    iCCP: { once: true, beforePlte: true, beforeIdat: true },
    sBIT: { once: true, beforePlte: true, beforeIdat: true },
    sRGB: { once: true, beforePlte: true, beforeIdat: true },
    bKGD: { once: true, afterPlte: true, beforeIdat: true },
    hIST: { once: true, afterPlte: true, beforeIdat: true },
    tRNS: { once: true, afterPlte: true, beforeIdat: true },
    eXIf: { once: true },
    pHYs: { once: true, beforeIdat: true },
    sPLT: { beforeIdat: true },
    tIME: { once: true },
    acTL: { once: true, beforeIdat: true },
};

/** The keywords the spec defines for text chunks, and the common ones programs add. */
const KEYWORDS: Record<string, string> = {
    Title: 'a short title or caption for the picture',
    Author: "the name of the picture's creator",
    Description: 'a description of the picture, which can be long',
    Copyright: 'a copyright notice',
    'Creation Time': 'when the picture was first made',
    Software: 'the program that made the picture',
    Disclaimer: 'a legal disclaimer',
    Warning: "a warning about the picture's content",
    Source: 'the device that made the picture',
    Comment: 'any comment',
    'XML:com.adobe.xmp': 'XMP metadata, as XML',
};

/** ITU-T H.273's color primaries, transfer functions and matrices, as cICP uses them. */
const PRIMARIES: Record<number, string> = {
    1: 'BT.709 (the same as sRGB)',
    4: 'BT.470 System M',
    5: 'BT.601, 625 lines (PAL)',
    6: 'BT.601, 525 lines (NTSC)',
    7: 'SMPTE 240M',
    8: 'Generic film',
    9: 'BT.2020 and BT.2100 (wide gamut)',
    10: 'SMPTE ST 428 (CIE XYZ)',
    11: 'SMPTE RP 431 (DCI-P3, cinema)',
    12: 'SMPTE EG 432 (Display P3)',
    22: 'EBU Tech 3213',
};
const TRANSFERS: Record<number, string> = {
    1: 'BT.709',
    4: 'Gamma 2.2',
    5: 'Gamma 2.8',
    6: 'BT.601',
    7: 'SMPTE 240M',
    8: 'Linear',
    9: 'Logarithmic, 100:1',
    10: 'Logarithmic, 316:1',
    11: 'IEC 61966-2-4 (xvYCC)',
    12: 'BT.1361',
    13: 'sRGB',
    14: 'BT.2020, 10-bit',
    15: 'BT.2020, 12-bit',
    16: 'PQ (SMPTE ST 2084): HDR',
    17: 'SMPTE ST 428',
    18: 'HLG (ARIB STD-B67): HDR',
};

/** Adam7: each pass's first column and row, and its steps across and down. */
const ADAM7 = [
    [0, 0, 8, 8],
    [4, 0, 8, 8],
    [0, 4, 4, 8],
    [2, 0, 4, 4],
    [0, 2, 2, 4],
    [1, 0, 2, 2],
    [0, 1, 1, 2],
];

interface Header {
    width: number;
    height: number;
    depth: number;
    color: number;
    interlace: number;
}

/** What reading the chunks gathers. */
interface State {
    data: Uint8Array;
    view: DataView;
    header: Header | null;
    palette: Uint8Array | null;
    transparency: Uint8Array | null;
    frames: number;
    cgbi: boolean;
    warnings: string[];
    texts: string[];
    entries: Entry[];
    summary: [string, string][];
    /** The room for the codes of what's compressed in it. */
    steps: Budget;
    /** Where the eXIf chunk says the picture was taken. */
    where?: { title: string; preview: Preview };
}

const n = (v: number) => v.toLocaleString('en-US');
/** A count and its noun, plural unless it's 1. */
const plural = (v: number, noun: string) => `${n(v)} ${noun}${v === 1 ? '' : 's'}`;
/** A number with up to `digits` decimals. */
const dec = (v: number, digits: number) => v.toLocaleString('en-US', { maximumFractionDigits: digits });
const latin1 = new TextDecoder('latin1');

/** A field with the spec's name for it (`term`) and the value as stored (`raw`). */
function f(name: string, offset: number, length: number, value: string | number | undefined, note?: string, term?: string, raw?: string | number): Field {
    return {
        name,
        offset,
        length,
        value: typeof value === 'number' ? n(value) : value,
        note,
        term,
        raw: raw === undefined ? undefined : String(raw),
    };
}

/** Text to show, cut to what's kept. */
const shown = (text: string) => (text.length > KEPT ? `${text.slice(0, KEPT)}…` : text);

const rgbHex = (r: number, g: number, b: number) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;

const alphaLabel = (a: number) => (a === 255 ? '255 (opaque)' : a === 0 ? '0 (fully transparent)' : `${a} (${Math.round((a / 255) * 100)}% opaque)`);

const parser: FormatParser = {
    parse(data) {
        if (!PNG_SIGNATURE.every((b, i) => data[i] === b)) throw new Error('No PNG signature.');
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const s: State = { data, view, header: null, palette: null, transparency: null, frames: 0, cgbi: false, warnings: [], texts: [], entries: [], summary: [], steps: stepBudget() };
        const { warnings } = s;
        const fields: Field[] = [signature()];
        const idat: { children: Field[]; body: number; length: number }[] = [];
        /** An animation's later frames: the chunks of each. */
        const frames: (typeof idat)[] = [];
        const order: string[] = [];

        let at = 8;
        for (; at + 12 <= data.length;) {
            const length = view.getUint32(at);
            const typeBytes = data.subarray(at + 4, at + 8);
            const type = latin1.decode(typeBytes);
            if (!typeBytes.every((b) => (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a))) {
                warnings.push(`At byte ${n(at)} the next chunk's type, ${JSON.stringify(type)}, isn't four letters, so it isn't a chunk: the chunks stop here.`);
                break;
            }
            const body = at + 8;
            if (length > 0x7fffffff) warnings.push(`The ${type} chunk at byte ${n(at)} claims ${n(length)} bytes, more than the 2,147,483,647 the spec allows a chunk.`);
            if (body + length + 4 > data.length) {
                warnings.push(`The ${type} chunk at byte ${n(at)} says it holds ${bytesLabel(length)}, which runs past the end of the file.`);
                break;
            }
            order.push(type);
            const crc = view.getUint32(body + length);
            const actual = crc32(data.subarray(at + 4, body + length));
            if (actual !== crc) warnings.push(`The ${type} chunk at byte ${n(at)} fails its CRC: it says 0x${hex(crc)}, but its type and data give 0x${hex(actual)}. It's been damaged or changed.`);
            const [name, about] = CHUNKS[type] ?? [type[0] === type[0].toUpperCase() ? 'Unknown critical chunk' : 'Unknown chunk', "A chunk the spec doesn't define."];
            if (!CHUNKS[type] && type[0] === type[0].toUpperCase())
                warnings.push(
                    `The ${type} chunk is marked critical (its first letter is upper case), but it isn't one that PNG defines: a viewer that follows the spec must refuse to show the picture.`
                );
            if (type[2] !== type[2].toUpperCase()) warnings.push(`The ${type} chunk's third letter is lower case, which the spec reserves: no chunk may have it yet.`);

            const read = type === 'IDAT' ? { fields: [] } : readChunk(s, type, body, length);
            const children: Field[] = [
                f('Length', at, 4, bytesLabel(length), 'How many bytes of data the chunk holds, not counting the length itself, the type or the CRC.', 'Length', length),
                chunkType(type, at + 4),
                ...read.fields,
                f(
                    'CRC',
                    body + length,
                    4,
                    actual === crc ? `0x${hex(crc)} (correct)` : `0x${hex(crc)} (wrong: the type and data give 0x${hex(actual)})`,
                    "A CRC-32 of the chunk's type and data (not its length), so a reader can tell when the chunk has been damaged.",
                    'CRC',
                    `0x${hex(crc)}`
                ),
            ];
            if (type === 'IDAT') idat.push({ children, body, length });
            if (type === 'fcTL') frames.push([]);
            if (type === 'fdAT' && length > 4) frames.at(-1)?.push({ children, body: body + 4, length: length - 4 });
            fields.push({ name, offset: at, length: length + 12, value: read.value, note: about, term: type, children });
            at = body + length + 4;
            if (type === 'IEND') break;
        }
        const end = at;
        if (!s.header) throw new Error("There's no IHDR chunk, which every PNG starts with.");
        checkOrder(order, s);
        const header = s.header;

        // The picture data: one zlib stream across every IDAT.
        let preview: Preview | undefined;
        if (!idat.length) warnings.push("There's no IDAT chunk, so the file holds no picture.");
        else {
            const joined = new Uint8Array(idat.reduce((sum, c) => sum + c.length, 0));
            const starts: number[] = [];
            idat.reduce((o, c) => (starts.push(o), joined.set(data.subarray(c.body, c.body + c.length), o), o + c.length), 0);
            const place = (from: number, to: number, make: (offset: number, length: number, part: boolean, from: number) => Field) => {
                idat.forEach((c, i) => {
                    const a = Math.max(from, starts[i]);
                    const b = Math.min(to, starts[i] + c.length);
                    if (a < b) c.children.splice(c.children.length - 1, 0, make(c.body + a - starts[i], b - a, a !== from || b !== to, a));
                });
            };
            const decoded = decodeData(s, joined, place);
            if (decoded) preview = { kind: 'picture', width: header.width, height: header.height, rgba: decoded };
            idat.forEach((c, i) => {
                const chunk = fields.find((x) => x.children === c.children);
                if (chunk) chunk.value = idat.length > 1 ? `${bytesLabel(c.length)}, part ${n(i + 1)} of ${n(idat.length)}` : bytesLabel(c.length);
            });
        }
        for (const chunks of frames) {
            if (!s.steps.open || !chunks.length) continue;
            const joined = new Uint8Array(chunks.reduce((sum, c) => sum + c.length, 0));
            chunks.reduce((o, c) => (joined.set(data.subarray(c.body, c.body + c.length), o), o + c.length), 0);
            const parts = zlibFields(joined, 0, joined.length, s.steps);
            chunks.reduce((o, c) => {
                const whole = c.children.find((x) => x.offset === c.body);
                if (whole && parts.length) whole.children = pieceOf(parts, o, o + c.length, c.body);
                return o + c.length;
            }, 0);
        }
        if (order.at(-1) !== 'IEND') warnings.push('The file ends without an IEND chunk, which every PNG ends with: it may have been cut short.');
        if (end < data.length) fields.push(f('After the end', end, data.length - end, bytesLabel(data.length - end), "Bytes after the IEND chunk aren't part of the PNG."));

        const items = [
            ...(preview ? [{ title: 'Picture', preview }] : []),
            ...(s.texts.length ? [{ title: 'Text', preview: { kind: 'text', text: s.texts.join('\n\n') } as Preview }] : []),
            ...(s.where ? [s.where] : []),
        ];
        if (items.length > 1 || (items.length === 1 && !preview)) preview = items.length === 1 ? items[0].preview : { kind: 'stack', items };

        return {
            title: s.cgbi ? 'Picture (PNG, Apple iPhone variant)' : s.frames ? 'Picture (APNG, animated PNG)' : 'Picture (PNG)',
            summary: [
                ['Size', `${n(header.width)} × ${n(header.height)}`],
                ['Color', `${COLOR_TYPES[header.color] ?? header.color}, ${header.depth}-bit${s.transparency ? ', with transparency' : ''}`],
                ['Interlace', header.interlace ? 'Adam7' : 'None'],
                ...(s.frames ? [['Frames', `${n(s.frames)} (the first is shown)`] as [string, string]] : []),
                ...s.summary,
            ],
            fields,
            entries: s.entries.length ? s.entries : undefined,
            preview,
            end,
            warnings,
        };
    },
};

/** The signature, byte by byte: each is there to catch a way files get mangled. */
function signature(): Field {
    return {
        name: 'Signature',
        offset: 0,
        length: 8,
        value: '\\x89 PNG \\r \\n \\x1a \\n',
        note: 'Eight bytes every PNG starts with. Besides naming the format, each one catches a way a file can be damaged in transfer.',
        term: 'PNG signature',
        raw: '89 50 4E 47 0D 0A 1A 0A',
        children: [
            f(
                'High-bit byte',
                0,
                1,
                '0x89',
                'A byte with its top bit set. A transfer that keeps only 7 bits of each byte changes it, and it keeps the file from being taken for text.',
                undefined,
                '0x89'
            ),
            f('Name', 1, 3, 'PNG', "The format's name, in ASCII, so a person looking at the bytes can tell what the file is."),
            f('DOS line ending', 4, 2, 'CR LF', 'A carriage return and a line feed. A transfer that turns DOS line endings into Unix ones changes it.', undefined, '0D 0A'),
            f('End-of-file mark', 6, 1, 'Control-Z', "Stops the DOS type command, so it doesn't print the rest of the file to the screen.", undefined, '0x1A'),
            f('Unix line ending', 7, 1, 'LF', 'A line feed. A transfer that turns Unix line endings into DOS ones changes it.', undefined, '0x0A'),
        ],
    };
}

/** The chunk type, letter by letter: the case of each letter (bit 5 of its byte) is a property of the chunk. */
function chunkType(type: string, at: number): Field {
    const upper = (i: number) => type[i] === type[i].toUpperCase();
    const letter = (i: number, name: string, term: string, ifUpper: string, ifLower: string) =>
        f(name, at + i, 1, `${type[i]}: ${upper(i) ? ifUpper : ifLower}`, undefined, term, upper(i) ? '0' : '1');
    const letters = [
        letter(0, 'Critical or not', 'Ancillary bit', 'critical', 'ancillary'),
        letter(1, 'Public or private', 'Private bit', 'public', 'private'),
        letter(2, 'Reserved', 'Reserved bit', 'as required', 'not allowed yet'),
        letter(3, 'Safe to copy or not', 'Safe-to-copy bit', 'unsafe to copy', 'safe to copy'),
    ];
    letters[0].note = 'Upper case means critical: a reader must understand the chunk to show the picture. Lower case means ancillary: a reader that doesn’t know the chunk can skip it.';
    letters[1].note = 'Upper case means public: the chunk is one the spec or the PNG group’s register defines. Lower case means a program defined it for itself.';
    letters[2].note = 'Reserved for future use: it must be upper case for now.';
    letters[3].note =
        'Lower case means safe to copy: an editor that changes the picture can keep the chunk even if it doesn’t know it. Upper case means the chunk depends on the picture, so such an editor must drop it.';
    return {
        name: 'Chunk type',
        offset: at,
        length: 4,
        value: type,
        note: "The chunk's name: four ASCII letters. The case of each letter (bit 5 of its byte) says something about the chunk, as the letters below show.",
        term: 'Chunk Type',
        raw: type,
        children: letters,
    };
}

/** Reads a chunk's data into fields, and whatever the rest of the file needs from it into `s`. */
function readChunk(s: State, type: string, body: number, length: number): { value?: string; fields: Field[] } {
    const { data, view, warnings } = s;
    const d = data.subarray(body, body + length);
    const u16 = (o: number) => view.getUint16(body + o);
    const u32 = (o: number) => view.getUint32(body + o);
    const i32 = (o: number) => view.getInt32(body + o);
    const rest = (from: number, name = 'Extra bytes', note = "Bytes the chunk's layout has no place for.") =>
        from < length ? [f(name, body + from, length - from, bytesLabel(length - from), note)] : [];
    /** The data as one field, when its size is wrong for its type. */
    const sized = (expected: number) => {
        if (length === expected) return true;
        warnings.push(`The ${type} chunk holds ${bytesLabel(length)}, but ${type} chunks are always ${bytesLabel(expected)}.`);
        return false;
    };
    const asData = (note?: string) => ({ fields: length ? [f('Data', body, length, bytesLabel(length), note, 'Chunk Data')] : [] });
    const h = s.header;

    switch (type) {
        case 'IHDR': {
            if (!sized(13) && length < 13) return asData();
            const header: Header = { width: u32(0), height: u32(4), depth: d[8], color: d[9], interlace: d[12] };
            if (s.header) return { value: 'A second header', fields: [f('Data', body, length, bytesLabel(length), 'Only the first IHDR chunk counts.', 'Chunk Data')] };
            s.header = header;
            const [compression, filter] = [d[10], d[11]];
            const max = header.depth <= 16 ? 2 ** header.depth - 1 : 0;
            if (!header.width || !header.height) warnings.push(`The picture is ${n(header.width)} × ${n(header.height)}: the spec doesn't allow a width or height of 0.`);
            if (header.width > 0x7fffffff || header.height > 0x7fffffff)
                warnings.push(`The picture is ${n(header.width)} × ${n(header.height)}, more than the 2,147,483,647 the spec allows either way.`);
            if (!COLOR_TYPES[header.color]) warnings.push(`The color type is ${header.color}, which isn't one PNG defines (0, 2, 3, 4 or 6).`);
            else if (!DEPTHS[header.color].includes(header.depth))
                warnings.push(`Color type ${header.color} (${COLOR_TYPES[header.color]}) can't have a bit depth of ${header.depth}: the spec allows ${DEPTHS[header.color].join(', ')}.`);
            if (compression) warnings.push(`The compression method is ${compression}, but 0 (deflate) is the only one PNG defines.`);
            if (filter) warnings.push(`The filter method is ${filter}, but 0 is the only one PNG defines.`);
            if (header.interlace > 1) warnings.push(`The interlace method is ${header.interlace}, but PNG defines only 0 (none) and 1 (Adam7).`);
            return {
                value: `${n(header.width)} × ${n(header.height)}, ${COLOR_TYPES[header.color] ?? `color type ${header.color}`}, ${header.depth}-bit`,
                fields: [
                    f('Width', body, 4, `${n(header.width)} pixels`, 'How many pixels wide the picture is: from 1 to 2,147,483,647.', 'Width', header.width),
                    f('Height', body + 4, 4, `${n(header.height)} pixels`, 'How many pixels tall the picture is: from 1 to 2,147,483,647.', 'Height', header.height),
                    f(
                        'Bit depth',
                        body + 8,
                        1,
                        header.color === 3 ? `${header.depth} bits per palette index (up to ${n(2 ** header.depth)} colors)` : `${header.depth} bits per sample (0 to ${n(max)})`,
                        "How many bits each sample takes: a pixel's red, green, blue, gray or alpha, or its index into the palette. Each color type allows only some depths: grayscale 1, 2, 4, 8 or 16; palette 1, 2, 4 or 8; the others 8 or 16.",
                        'Bit depth',
                        header.depth
                    ),
                    f(
                        'Color type',
                        body + 9,
                        1,
                        COLOR_TYPES[header.color] ?? 'Unknown',
                        'What each pixel holds. It adds up three flags: 1 means a palette is used, 2 means color rather than gray, and 4 means an alpha channel. So 0 is grayscale, 2 is RGB, 3 is palette, 4 is grayscale with alpha and 6 is RGB with alpha.',
                        'Color type',
                        header.color
                    ),
                    f(
                        'Compression method',
                        body + 10,
                        1,
                        compression ? 'Unknown' : 'Deflate, in a zlib stream',
                        'How the picture data is compressed. 0, deflate in a zlib stream, is the only method PNG defines.',
                        'Compression method',
                        compression
                    ),
                    f(
                        'Filter method',
                        body + 11,
                        1,
                        filter ? 'Unknown' : 'Each row picks one of five filters',
                        "How rows are prepared before they're compressed. Method 0, the only one PNG defines, lets each row pick one of five filters (None, Sub, Up, Average and Paeth), which store each byte as its difference from a guess based on its neighbors.",
                        'Filter method',
                        filter
                    ),
                    f(
                        'Interlace method',
                        body + 12,
                        1,
                        header.interlace === 0 ? 'None: rows in order, top to bottom' : header.interlace === 1 ? 'Adam7: seven passes, coarse to fine' : 'Unknown',
                        'In what order the pixels are stored. 0 stores the rows in order. 1 (Adam7) stores seven smaller pictures, each filling in more of the pixels, so a viewer can show a rough picture before the rest has arrived.',
                        'Interlace method',
                        header.interlace
                    ),
                    ...rest(13),
                ],
            };
        }
        case 'PLTE': {
            if (length % 3) warnings.push(`The PLTE chunk holds ${n(length)} bytes, which isn't a whole number of 3-byte colors.`);
            const count = Math.floor(length / 3);
            if (!count || count > 256) warnings.push(`The palette has ${n(count)} colors, but the spec allows from 1 to 256.`);
            if (h && h.color === 3 && h.depth <= 8 && count > 2 ** h.depth)
                warnings.push(`The palette has ${n(count)} colors, more than the ${2 ** h.depth} that a ${h.depth}-bit index can reach, which the spec doesn't allow.`);
            if (h && (h.color === 0 || h.color === 4)) warnings.push("The picture is grayscale, but it has a palette (PLTE), which the spec doesn't allow.");
            s.palette ??= d.subarray(0, count * 3);
            return {
                value: plural(count, 'color'),
                fields: [
                    ...listed(
                        count,
                        (i) => {
                            const [r, g, b] = d.subarray(i * 3, i * 3 + 3);
                            return f(
                                `Color ${i}`,
                                body + i * 3,
                                3,
                                `${rgbHex(r, g, b)} (red ${r}, green ${g}, blue ${b})`,
                                `Pixels whose palette index is ${i} are drawn in this color. It's three bytes: red, green and blue, each from 0 to 255.`,
                                `Palette entry ${i}`,
                                `${r} ${g} ${b}`
                            );
                        },
                        body + count * 3
                    ),
                    ...rest(count * 3),
                ],
            };
        }
        case 'tRNS': {
            s.transparency ??= d;
            if (!h || h.color === 4 || h.color === 6) {
                warnings.push("The picture already has an alpha channel, so a tRNS chunk isn't allowed: the spec says to use one or the other.");
                return asData();
            }
            if (h.color === 3) {
                const colors = s.palette ? s.palette.length / 3 : 0;
                if (length > colors) warnings.push(`The tRNS chunk gives ${n(length)} alpha values, more than the palette's ${n(colors)} colors.`);
                return {
                    value: plural(length, 'palette alpha'),
                    fields: listed(
                        length,
                        (i) =>
                            f(
                                `Alpha of color ${i}`,
                                body + i,
                                1,
                                alphaLabel(d[i]),
                                `How opaque pixels drawn in palette color ${i} are: 0 is fully transparent and 255 fully opaque. Colors past the end of this list are fully opaque.`,
                                `Alpha for palette index ${i}`,
                                d[i]
                            ),
                        body + length
                    ),
                };
            }
            const note = (what: string) =>
                `Pixels whose ${what} matches this exactly (with the other samples too) are fully transparent, and all others are opaque. It takes 2 bytes whatever the bit depth; only the low bits a sample has are used.`;
            if (h.color === 0) {
                if (!sized(2)) return asData();
                return {
                    value: `Gray ${n(u16(0))} is transparent`,
                    fields: [f('Transparent gray', body, 2, u16(0), note('gray value').replace(' (with the other samples too)', ''), 'Gray sample value', u16(0))],
                };
            }
            if (!sized(6)) return asData();
            return {
                value: `Red ${n(u16(0))}, green ${n(u16(2))}, blue ${n(u16(4))} is transparent`,
                fields: [
                    f('Transparent red', body, 2, u16(0), note('red'), 'Red sample value', u16(0)),
                    f('Transparent green', body + 2, 2, u16(2), note('green'), 'Green sample value', u16(2)),
                    f('Transparent blue', body + 4, 2, u16(4), note('blue'), 'Blue sample value', u16(4)),
                ],
            };
        }
        case 'gAMA': {
            if (!sized(4)) return asData();
            const g = u32(0);
            if (!g) warnings.push("The gAMA chunk gives a gamma of 0, which the spec doesn't allow.");
            const value = g ? `${dec(g / 100000, 5)} (made for a display gamma of ${+(100000 / g).toFixed(2)})` : '0';
            return {
                value,
                fields: [
                    f(
                        'Gamma',
                        body,
                        4,
                        value,
                        "The gamma the samples were encoded with, times 100,000. 45,455 means 0.45455, which is 1/2.2: a picture made for a typical display, whose gamma is 2.2. A viewer uses it to show the picture's midtones at the right brightness.",
                        'Image gamma',
                        g
                    ),
                ],
            };
        }
        case 'cHRM': {
            if (!sized(32)) return asData();
            const names = ['White point', 'Red', 'Green', 'Blue'];
            const values = Array.from({ length: 8 }, (_, i) => u32(i * 4));
            const isSrgb = values.join() === [31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000].join();
            return {
                value: isSrgb ? "sRGB's (BT.709's)" : `White at ${dec(values[0] / 100000, 5)}, ${dec(values[1] / 100000, 5)}`,
                fields: values.map((v, i) => {
                    const [what, axis] = [names[i >> 1], i & 1 ? 'y' : 'x'];
                    return f(
                        `${what} ${axis}`,
                        body + i * 4,
                        4,
                        dec(v / 100000, 5),
                        `The ${axis} coordinate of the picture's ${what === 'White point' ? 'white' : `pure ${what.toLowerCase()}`} on the CIE 1931 color chart, times 100,000. With its ${axis === 'x' ? 'y' : 'x'} it places that color on the chart.`,
                        `${what} ${axis}`,
                        v
                    );
                }),
            };
        }
        case 'sRGB': {
            if (!sized(1)) return asData();
            const intents = ['Perceptual', 'Relative colorimetric', 'Saturation', 'Absolute colorimetric'];
            const value = intents[d[0]] ?? 'Unknown';
            if (!intents[d[0]]) warnings.push(`The sRGB chunk's rendering intent is ${d[0]}, but only 0 to 3 are defined.`);
            return {
                value,
                fields: [
                    f(
                        'Rendering intent',
                        body,
                        1,
                        value,
                        "How a color-managed viewer should fit colors the display can't show: 0, perceptual, for photographs; 1, relative colorimetric, for logos; 2, saturation, for charts; 3, absolute colorimetric, for proofs.",
                        'Rendering intent',
                        d[0]
                    ),
                ],
            };
        }
        case 'iCCP': {
            const key = keyword(s, type, body, length);
            const p = key.next;
            const out = [...key.fields];
            if (p >= length) return { value: key.text, fields: out };
            out.push(
                f(
                    'Compression method',
                    body + p,
                    1,
                    d[p] ? 'Unknown' : 'Deflate, in a zlib stream',
                    'How the profile is compressed. 0, deflate in a zlib stream, is the only method PNG defines.',
                    'Compression method',
                    d[p]
                )
            );
            if (d[p]) warnings.push(`The iCCP chunk's compression method is ${d[p]}, but 0 (deflate) is the only one PNG defines.`);
            let profile: Uint8Array | null = null;
            try {
                profile = inflate(d.subarray(p + 1), 0, 1 << 26);
            } catch (e) {
                warnings.push(`The ICC profile "${key.text}" couldn't be inflated: ${(e as Error).message}`);
            }
            if (profile) s.entries.push({ name: null, label: `${key.text || 'profile'}.icc`, offset: body + p + 1, size: length - p - 1, data: profile });
            out.push({
                ...f(
                    'Compressed profile',
                    body + p + 1,
                    length - p - 1,
                    profile ? `${bytesLabel(length - p - 1)}, ${bytesLabel(profile.length)} once inflated` : bytesLabel(length - p - 1),
                    'The ICC profile, compressed. It can be saved from the Contents tab.',
                    'Compressed profile'
                ),
                children: inZlib(s, body + p + 1, length - p - 1),
            });
            return { value: key.text, fields: out };
        }
        case 'cICP': {
            if (!sized(4)) return asData();
            const [primaries, transfer, matrix, full] = d;
            if (matrix) warnings.push(`The cICP chunk's matrix coefficients are ${matrix}, but PNG pictures are RGB, so the spec allows only 0.`);
            if (full > 1) warnings.push(`The cICP chunk's full range flag is ${full}, but only 0 and 1 are defined.`);
            return {
                value: `${PRIMARIES[primaries] ?? `primaries ${primaries}`}, ${TRANSFERS[transfer] ?? `transfer ${transfer}`}`,
                fields: [
                    f(
                        'Color primaries',
                        body,
                        1,
                        PRIMARIES[primaries] ?? 'Unknown',
                        "Which red, green, blue and white the picture uses, by their number in ITU-T H.273's list.",
                        'Color Primaries',
                        primaries
                    ),
                    f(
                        'Transfer function',
                        body + 1,
                        1,
                        TRANSFERS[transfer] ?? 'Unknown',
                        "How sample values map to light, by their number in ITU-T H.273's list. 16 (PQ) and 18 (HLG) are HDR.",
                        'Transfer Function',
                        transfer
                    ),
                    f(
                        'Matrix coefficients',
                        body + 2,
                        1,
                        matrix ? 'Unknown' : 'None: RGB',
                        "How video stores color as brightness and color difference. PNG stores RGB, so it's always 0.",
                        'Matrix Coefficients',
                        matrix
                    ),
                    f(
                        'Full range',
                        body + 3,
                        1,
                        full === 1 ? 'Yes: samples use their whole range' : full === 0 ? 'No: video range (16 to 235 in 8 bits)' : 'Unknown',
                        "1 means black and white are the lowest and highest values; 0 means they're inset, as video does, with 16 as black and 235 as white in 8 bits.",
                        'Video Full Range Flag',
                        full
                    ),
                ],
            };
        }
        case 'mDCV': {
            if (!sized(24)) return asData();
            const coordinate = (i: number, what: string, axis: string) =>
                f(
                    `${what} ${axis}`,
                    body + i * 2,
                    2,
                    dec(u16(i * 2) * 0.00002, 5),
                    `The ${axis} coordinate of the mastering display's ${what.toLowerCase()} on the CIE 1931 color chart, in steps of 0.00002.`,
                    `${what} ${axis}`,
                    u16(i * 2)
                );
            return {
                value: `${dec(u32(16) / 10000, 4)} to ${dec(u32(20) / 10000, 4)} cd/m²`,
                fields: [
                    ...['Red', 'Green', 'Blue', 'White point'].flatMap((what, i) => [coordinate(i * 2, what, 'x'), coordinate(i * 2 + 1, what, 'y')]),
                    f(
                        'Most luminance',
                        body + 16,
                        4,
                        `${dec(u32(16) / 10000, 4)} cd/m²`,
                        'The brightest the mastering display could show, in steps of 0.0001 candelas per square meter.',
                        'Mastering display maximum luminance',
                        u32(16)
                    ),
                    f(
                        'Least luminance',
                        body + 20,
                        4,
                        `${dec(u32(20) / 10000, 4)} cd/m²`,
                        'The darkest the mastering display could show, in steps of 0.0001 candelas per square meter.',
                        'Mastering display minimum luminance',
                        u32(20)
                    ),
                ],
            };
        }
        case 'cLLI': {
            if (!sized(8)) return asData();
            return {
                value: `Up to ${dec(u32(0) / 10000, 4)} cd/m²`,
                fields: [
                    f(
                        'Brightest pixel',
                        body,
                        4,
                        `${dec(u32(0) / 10000, 4)} cd/m²`,
                        'How bright the brightest pixel is, in steps of 0.0001 candelas per square meter.',
                        'Maximum Content Light Level (MaxCLL)',
                        u32(0)
                    ),
                    f(
                        'Brightest frame, on average',
                        body + 4,
                        4,
                        `${dec(u32(4) / 10000, 4)} cd/m²`,
                        'How bright the brightest frame is, averaged over its pixels, in steps of 0.0001 candelas per square meter. A still picture is one frame.',
                        'Maximum Frame-Average Light Level (MaxFALL)',
                        u32(4)
                    ),
                ],
            };
        }
        case 'sBIT': {
            if (!h || !CHANNELS[h.color]) return asData();
            const names = { 0: ['gray'], 2: ['red', 'green', 'blue'], 3: ['red', 'green', 'blue'], 4: ['gray', 'alpha'], 6: ['red', 'green', 'blue', 'alpha'] }[h.color]!;
            if (!sized(names.length)) return asData();
            const most = h.color === 3 ? 8 : h.depth;
            names.forEach((what, i) => {
                if (!d[i] || d[i] > most) warnings.push(`The sBIT chunk says ${d[i]} bits of ${what} were meaningful, but it must be from 1 to ${most}.`);
            });
            return {
                value: names.map((what, i) => `${what} ${d[i]}`).join(', '),
                fields: names.map((what, i) =>
                    f(
                        `Bits of ${what}`,
                        body + i,
                        1,
                        `${d[i]} bits`,
                        `How many bits of ${what} the original had${h.color === 3 ? ' in its palette colors' : ''}. The samples were scaled up to fill ${most} bits, so a reader can scale them back.`,
                        `Significant ${what} bits`,
                        d[i]
                    )
                ),
            };
        }
        case 'tEXt':
        case 'zTXt':
        case 'iTXt':
            return readText(s, type, body, length);
        case 'bKGD': {
            if (!h) return asData();
            const note = 'The color to show behind the picture when there is nothing better, such as under transparent pixels. It takes 2 bytes whatever the bit depth.';
            if (h.color === 3) {
                if (!sized(1)) return asData();
                const colors = s.palette ? s.palette.length / 3 : 0;
                if (d[0] >= colors) warnings.push(`The background color is palette color ${d[0]}, but the palette has only ${n(colors)}.`);
                const value = d[0] < colors ? `Color ${d[0]} (${rgbHex(...(Array.from(s.palette!.subarray(d[0] * 3, d[0] * 3 + 3)) as [number, number, number]))})` : `Color ${d[0]}`;
                return {
                    value,
                    fields: [f('Palette index', body, 1, value, 'The palette color to show behind the picture, by its place in the palette (PLTE), counting from 0.', 'Palette index', d[0])],
                };
            }
            if (h.color === 0 || h.color === 4) {
                if (!sized(2)) return asData();
                return { value: `Gray ${n(u16(0))}`, fields: [f('Gray', body, 2, u16(0), note, 'Gray', u16(0))] };
            }
            if (!sized(6)) return asData();
            return {
                value: `Red ${n(u16(0))}, green ${n(u16(2))}, blue ${n(u16(4))}`,
                fields: [f('Red', body, 2, u16(0), note, 'Red', u16(0)), f('Green', body + 2, 2, u16(2), note, 'Green', u16(2)), f('Blue', body + 4, 2, u16(4), note, 'Blue', u16(4))],
            };
        }
        case 'hIST': {
            const colors = s.palette ? s.palette.length / 3 : 0;
            if (length !== colors * 2) warnings.push(`The hIST chunk has ${bytesLabel(length)}, but it should have 2 bytes for each of the palette's ${n(colors)} colors.`);
            const count = Math.floor(length / 2);
            return {
                value: plural(count, 'color'),
                fields: [
                    ...listed(
                        count,
                        (i) =>
                            f(
                                `Use of color ${i}`,
                                body + i * 2,
                                2,
                                u16(i * 2) ? u16(i * 2) : '0 (unused)',
                                `Roughly how often palette color ${i} is used, scaled so the most used color is near 65,535. A viewer that can show fewer colors uses it to choose which to keep.`,
                                'Frequency',
                                u16(i * 2)
                            ),
                        body + count * 2
                    ),
                    ...rest(count * 2),
                ],
            };
        }
        case 'pHYs': {
            if (!sized(9)) return asData();
            const [x, y, unit] = [u32(0), u32(4), d[8]];
            const per = (v: number) => (unit === 1 ? `${n(v)} per meter (${n(Math.round(v * 0.0254))} dpi)` : n(v));
            if (unit > 1) warnings.push(`The pHYs chunk's unit is ${unit}, but only 0 (none) and 1 (meter) are defined.`);
            return {
                value: unit === 1 ? (x === y ? `${n(Math.round(x * 0.0254))} dpi` : `${n(Math.round(x * 0.0254))} × ${n(Math.round(y * 0.0254))} dpi`) : `Pixels are ${n(x)}:${n(y)} in shape`,
                fields: [
                    f(
                        'Pixels across',
                        body,
                        4,
                        per(x),
                        'How many pixels fit in a unit across. With no unit, only how it compares with the number down matters: it gives the shape of a pixel.',
                        'Pixels per unit, X axis',
                        x
                    ),
                    f('Pixels down', body + 4, 4, per(y), 'How many pixels fit in a unit down.', 'Pixels per unit, Y axis', y),
                    f(
                        'Unit',
                        body + 8,
                        1,
                        unit === 1 ? 'Meter' : unit === 0 ? 'None: the numbers give only the shape of a pixel' : 'Unknown',
                        '1 means the numbers are pixels per meter; 0 means there is no unit.',
                        'Unit specifier',
                        unit
                    ),
                ],
            };
        }
        case 'sPLT': {
            const key = keyword(s, type, body, length, 'Palette name');
            const p = key.next;
            if (p >= length) return { value: key.text, fields: key.fields };
            const depth = d[p];
            const size = depth === 16 ? 10 : 6;
            if (depth !== 8 && depth !== 16) warnings.push(`The suggested palette "${key.text}" has a sample depth of ${depth}, but only 8 and 16 are allowed.`);
            const count = Math.floor((length - p - 1) / size);
            if ((length - p - 1) % size) warnings.push(`The suggested palette "${key.text}" has bytes left over after its last ${size}-byte color.`);
            const at = p + 1;
            const sample = (o: number) => (depth === 16 ? u16(o) : d[o]);
            return {
                value: `${key.text}, ${plural(count, 'color')}`,
                fields: [
                    ...key.fields,
                    f('Sample depth', body + p, 1, `${depth} bits`, 'How many bits each color’s red, green, blue and alpha take: 8 or 16.', 'Sample depth', depth),
                    ...listed(
                        count,
                        (i) => {
                            const o = at + i * size;
                            const step = depth === 16 ? 2 : 1;
                            const [r, g, b, a] = [0, 1, 2, 3].map((k) => sample(o + k * step));
                            const freq = u16(o + 4 * step);
                            return f(
                                `Color ${i}`,
                                body + o,
                                size,
                                `red ${n(r)}, green ${n(g)}, blue ${n(b)}, alpha ${n(a)}; used ${n(freq)}`,
                                "A suggested color: red, green, blue and alpha, then a frequency, which says roughly how much it's used (relative to the others).",
                                `Entry ${i}`
                            );
                        },
                        body + at + count * size
                    ),
                    ...rest(at + count * size),
                ],
            };
        }
        case 'eXIf': {
            if (length < 8 || !((d[0] === 0x49 && d[1] === 0x49) || (d[0] === 0x4d && d[1] === 0x4d))) {
                warnings.push("The eXIf chunk doesn't start with a TIFF byte order (II or MM), as EXIF data must.");
                return asData();
            }
            const exif = readExif(data, body, body + length);
            s.summary.push(...exifSummary(exif));
            warnings.push(...exif.warnings);
            s.where ??= whereTaken(exif);
            if (exif.thumbnail)
                s.entries.push({
                    name: null,
                    label: 'exif thumbnail',
                    offset: exif.thumbnail.offset,
                    size: exif.thumbnail.length,
                    data: data.subarray(exif.thumbnail.offset, exif.thumbnail.offset + exif.thumbnail.length),
                });
            return { value: exif.little ? 'Little-endian (II)' : 'Big-endian (MM)', fields: exif.fields };
        }
        case 'tIME': {
            if (!sized(7)) return asData();
            const p2 = (v: number) => String(v).padStart(2, '0');
            const [year, month, day, hour, minute, second] = [u16(0), d[2], d[3], d[4], d[5], d[6]];
            const ranges: [string, number, number, number][] = [
                ['month', month, 1, 12],
                ['day', day, 1, 31],
                ['hour', hour, 0, 23],
                ['minute', minute, 0, 59],
                ['second', second, 0, 60],
            ];
            for (const [what, v, lo, hi] of ranges) if (v < lo || v > hi) warnings.push(`The tIME chunk's ${what} is ${v}, but it must be from ${lo} to ${hi}.`);
            const part = (name: string, o: number, size: number, v: number, note: string) => f(name, body + o, size, v, note, name, v);
            return {
                value: `${year}-${p2(month)}-${p2(day)} ${p2(hour)}:${p2(minute)}:${p2(second)} UTC`,
                fields: [
                    part('Year', 0, 2, year, 'The full year, such as 2024.'),
                    part('Month', 2, 1, month, 'From 1 (January) to 12.'),
                    part('Day', 3, 1, day, 'The day of the month, from 1 to 31.'),
                    part('Hour', 4, 1, hour, 'From 0 to 23, in UTC.'),
                    part('Minute', 5, 1, minute, 'From 0 to 59.'),
                    part('Second', 6, 1, second, 'From 0 to 60 (60 allows for a leap second).'),
                ],
            };
        }
        case 'acTL': {
            if (!sized(8)) return asData();
            s.frames = u32(0);
            return {
                value: `${n(u32(0))} frames, ${u32(4) ? `${n(u32(4))} plays` : 'plays forever'}`,
                fields: [
                    f(
                        'Frames',
                        body,
                        4,
                        u32(0),
                        "How many frames the animation has. The picture in IDAT counts as the first when an fcTL chunk comes before it; otherwise it's only for viewers that can't animate.",
                        'num_frames',
                        u32(0)
                    ),
                    f('Plays', body + 4, 4, u32(4) || '0 (forever)', 'How many times the animation plays: 0 means it loops forever.', 'num_plays', u32(4)),
                ],
            };
        }
        case 'fcTL': {
            if (!sized(26)) return asData();
            const [num, den] = [u16(20), u16(22)];
            const seconds = num / (den || 100);
            const dispose = ['Leave it', 'Clear it to transparent', 'Put back what was there before'][d[24]];
            const blend = ['Replace what is there', 'Draw over what is there'][d[25]];
            if (!dispose) warnings.push(`Frame ${u32(0)}'s dispose op is ${d[24]}, but only 0 to 2 are defined.`);
            if (!blend) warnings.push(`Frame ${u32(0)}'s blend op is ${d[25]}, but only 0 and 1 are defined.`);
            if (h && (u32(12) + u32(4) > h.width || u32(16) + u32(8) > h.height))
                warnings.push(`Frame ${u32(0)} reaches outside the ${n(h.width)} × ${n(h.height)} picture, which the spec doesn't allow.`);
            return {
                value: `${n(u32(4))} × ${n(u32(8))} at ${n(u32(12))}, ${n(u32(16))}, for ${+seconds.toFixed(3)} s`,
                fields: [
                    f('Sequence number', body, 4, u32(0), 'Counts every fcTL and fdAT chunk in order, from 0, so a reader can tell when one is missing or out of place.', 'sequence_number', u32(0)),
                    f('Width', body + 4, 4, `${n(u32(4))} pixels`, "The frame's width. A frame can cover only part of the picture.", 'width', u32(4)),
                    f('Height', body + 8, 4, `${n(u32(8))} pixels`, "The frame's height.", 'height', u32(8)),
                    f('Left', body + 12, 4, `${n(u32(12))} pixels`, "How far from the picture's left edge the frame is drawn.", 'x_offset', u32(12)),
                    f('Top', body + 16, 4, `${n(u32(16))} pixels`, "How far from the picture's top edge the frame is drawn.", 'y_offset', u32(16)),
                    f('Delay, top', body + 20, 2, num, 'How long the frame shows, as a fraction of a second: this number over the next one.', 'delay_num', num),
                    f('Delay, bottom', body + 22, 2, den ? den : '0 (means 100)', 'The bottom of the delay fraction. 0 means 100, so the delay is in hundredths of a second.', 'delay_den', den),
                    f(
                        'After it shows',
                        body + 24,
                        1,
                        dispose ?? 'Unknown',
                        "What happens to the frame's area before the next frame is drawn: 0 leaves it, 1 clears it to transparent black, 2 puts back what was there before.",
                        'dispose_op',
                        d[24]
                    ),
                    f(
                        'How it’s drawn',
                        body + 25,
                        1,
                        blend ?? 'Unknown',
                        "0 replaces the frame's area, transparency and all; 1 draws the frame over what's there, mixing by its alpha.",
                        'blend_op',
                        d[25]
                    ),
                ],
            };
        }
        case 'fdAT': {
            if (length < 4) return asData();
            return {
                value: `Sequence ${n(u32(0))}, ${bytesLabel(length - 4)}`,
                fields: [
                    f('Sequence number', body, 4, u32(0), 'Counts every fcTL and fdAT chunk in order, from 0, so a reader can tell when one is missing or out of place.', 'sequence_number', u32(0)),
                    f(
                        'Frame data',
                        body + 4,
                        length - 4,
                        bytesLabel(length - 4),
                        "Part of the frame's compressed pixels, stored as IDAT's are: joined in order, a frame's fdAT chunks make one zlib stream.",
                        'frame_data'
                    ),
                ],
            };
        }
        case 'oFFs': {
            if (!sized(9)) return asData();
            const unit = d[8] === 0 ? 'pixels' : d[8] === 1 ? 'micrometers' : 'unknown units';
            return {
                value: `${n(i32(0))}, ${n(i32(4))} ${unit}`,
                fields: [
                    f('Left', body, 4, `${n(i32(0))} ${unit}`, "How far right of the page's left edge the picture goes. It can be negative.", 'X position', i32(0)),
                    f('Top', body + 4, 4, `${n(i32(4))} ${unit}`, "How far below the page's top edge the picture goes. It can be negative.", 'Y position', i32(4)),
                    f('Unit', body + 8, 1, d[8] === 0 ? 'Pixel' : d[8] === 1 ? 'Micrometer' : 'Unknown', '0 means pixels; 1 means micrometers.', 'Unit specifier', d[8]),
                ],
            };
        }
        case 'sCAL': {
            if (length < 4) return asData();
            const zero = d.indexOf(0, 1);
            const width = latin1.decode(d.subarray(1, zero < 0 ? length : zero));
            const height = zero < 0 ? '' : latin1.decode(d.subarray(zero + 1));
            const unit = d[0] === 1 ? 'meters' : d[0] === 2 ? 'radians' : 'unknown units';
            return {
                value: `${width} × ${height} ${unit} a pixel`,
                fields: [
                    f('Unit', body, 1, d[0] === 1 ? 'Meter' : d[0] === 2 ? 'Radian' : 'Unknown', '1 means meters; 2 means radians, for pictures of the sky.', 'Unit specifier', d[0]),
                    f('Pixel width', body + 1, (zero < 0 ? length : zero) - 1, `${width} ${unit}`, 'How wide a pixel is, written as a decimal number in ASCII.', 'Pixel width'),
                    ...(zero < 0
                        ? []
                        : [
                              f('Separator', body + zero, 1, '0', 'A zero byte ends the width.', 'Null separator'),
                              f('Pixel height', body + zero + 1, length - zero - 1, `${height} ${unit}`, 'How tall a pixel is, written as a decimal number in ASCII.', 'Pixel height'),
                          ]),
                ],
            };
        }
        case 'sTER': {
            if (!sized(1)) return asData();
            const mode = ['Cross-fuse: the right eye’s view is on the left', 'Diverging-fuse: the left eye’s view is on the left'][d[0]] ?? 'Unknown';
            return { value: mode, fields: [f('Layout', body, 1, mode, 'How the two views are arranged: 0 cross-fuse, 1 diverging-fuse.', 'Mode', d[0])] };
        }
        case 'gIFg': {
            if (!sized(4)) return asData();
            return {
                value: `${n(u16(2) / 100)} s`,
                fields: [
                    f('Disposal method', body, 1, d[0], "What the GIF did with the frame after showing it, as GIF's own numbers.", 'Disposal Method', d[0]),
                    f('Waits for input', body + 1, 1, d[1] ? 'Yes' : 'No', 'Whether the GIF waited for the user before going on.', 'User Input Flag', d[1]),
                    f('Delay', body + 2, 2, `${n(u16(2) / 100)} s`, 'How long the frame showed, in hundredths of a second.', 'Delay Time', u16(2)),
                ],
            };
        }
        case 'vpAg': {
            if (!sized(9)) return asData();
            return {
                value: `${n(u32(0))} × ${n(u32(4))}`,
                fields: [
                    f('Page width', body, 4, u32(0), 'How wide the page is.', 'width', u32(0)),
                    f('Page height', body + 4, 4, u32(4), 'How tall the page is.', 'height', u32(4)),
                    f('Unit', body + 8, 1, d[8] === 0 ? 'Pixel' : 'Unknown', '0 means pixels, the only unit ImageMagick writes.', 'unit', d[8]),
                ],
            };
        }
        case 'caNv': {
            if (!sized(16)) return asData();
            return {
                value: `${n(u32(0))} × ${n(u32(4))}, the picture at ${n(i32(8))}, ${n(i32(12))}`,
                fields: [
                    f('Canvas width', body, 4, `${n(u32(0))} pixels`, 'How wide the canvas is.', 'width', u32(0)),
                    f('Canvas height', body + 4, 4, `${n(u32(4))} pixels`, 'How tall the canvas is.', 'height', u32(4)),
                    f('Left', body + 8, 4, `${n(i32(8))} pixels`, "How far from the canvas's left edge the picture is.", 'x_offset', i32(8)),
                    f('Top', body + 12, 4, `${n(i32(12))} pixels`, "How far from the canvas's top edge the picture is.", 'y_offset', i32(12)),
                ],
            };
        }
        case 'CgBI':
            s.cgbi = true;
            return asData("Apple's flags; what they mean isn't published.");
        case 'IEND':
            if (length) warnings.push(`The IEND chunk holds ${bytesLabel(length)}, but it's always empty.`);
            return asData();
        default:
            return asData();
    }
}

/** A list's first entries, a field each, then one field for the rest, up to `to`. */
function listed(count: number, make: (i: number) => Field, to: number): Field[] {
    const out: Field[] = [];
    for (let i = 0; i < Math.min(count, LISTED); i++) out.push(make(i));
    if (count > LISTED) {
        const from = out.at(-1)!.offset + out.at(-1)!.length;
        out.push(f('Not listed one by one', from, to - from, `${n(count - LISTED)} more`, `Only the first ${n(LISTED)} are listed.`));
    }
    return out;
}

/** A keyword (Latin-1, 1 to 79 bytes) and the zero byte that ends it. */
function keyword(s: State, type: string, body: number, length: number, name = 'Keyword'): { text: string; next: number; fields: Field[] } {
    const d = s.data.subarray(body, body + length);
    const zero = d.indexOf(0);
    const end = zero < 0 ? length : zero;
    const text = latin1.decode(d.subarray(0, Math.min(end, 200)));
    if (zero < 0) s.warnings.push(`The ${type} chunk's ${name.toLowerCase()} has no zero byte after it, so nothing follows it.`);
    if (end < 1 || end > 79) s.warnings.push(`The ${type} chunk's ${name.toLowerCase()} is ${n(end)} bytes long, but the spec allows from 1 to 79: readers that trust that limit can overflow.`);
    const meaning = KEYWORDS[text];
    const note =
        type === 'iCCP'
            ? 'A name for the profile, in Latin-1, up to 79 bytes.'
            : type === 'sPLT'
              ? 'A name for the palette, in Latin-1, up to 79 bytes. Each suggested palette has its own.'
              : meaning
                ? `“${text}” is one of the keywords the spec defines: ${meaning}.`
                : text.startsWith('Raw profile type ')
                  ? `ImageMagick's way of keeping a ${text.slice(17).toUpperCase()} profile in a text chunk: a line with the profile's name, its length, then the bytes in hexadecimal.`
                  : 'What the text is. The spec defines some keywords (Title, Author, Description, Copyright, Creation Time, Software, Disclaimer, Warning, Source, Comment); others are free for anyone to use. Latin-1, up to 79 bytes.';
    return {
        text,
        next: end + 1,
        fields: [
            f(name, body, end, text, note, type === 'iCCP' ? 'Profile name' : type === 'sPLT' ? 'Palette name' : 'Keyword'),
            ...(zero < 0 ? [] : [f('Separator', body + zero, 1, '0', `A zero byte ends the ${name.toLowerCase()}.`, 'Null separator')]),
        ],
    };
}

/** The parts of a zlib stream in a chunk, when it is one. */
function inZlib(s: State, at: number, length: number): Field[] | undefined {
    const parts = zlibFields(s.data, at, length, s.steps);
    return parts.length ? parts : undefined;
}

/** tEXt, zTXt and iTXt. */
function readText(s: State, type: string, body: number, length: number): { value?: string; fields: Field[] } {
    const d = s.data.subarray(body, body + length);
    const key = keyword(s, type, body, length);
    const out = [...key.fields];
    let p = key.next;
    let text = '';
    const unpack = (from: number) => {
        try {
            return inflate(d.subarray(from), 0, 1 << 24);
        } catch (e) {
            s.warnings.push(`The ${type} chunk "${key.text}" couldn't be inflated: ${(e as Error).message}`);
            return null;
        }
    };
    if (type === 'tEXt') {
        text = latin1.decode(d.subarray(Math.min(p, length)));
        out.push(f('Text', body + p, Math.max(0, length - p), shown(text), 'The text, in Latin-1. Lines end with a line feed alone.', 'Text string'));
    } else if (type === 'zTXt' && p < length) {
        out.push(
            f(
                'Compression method',
                body + p,
                1,
                d[p] ? 'Unknown' : 'Deflate, in a zlib stream',
                'How the text is compressed. 0, deflate in a zlib stream, is the only method PNG defines.',
                'Compression method',
                d[p]
            )
        );
        const raw = unpack(p + 1);
        text = raw ? latin1.decode(raw) : '';
        out.push({
            ...f(
                'Compressed text',
                body + p + 1,
                length - p - 1,
                shown(text),
                'The text, compressed with deflate in a zlib stream. Once inflated, it’s Latin-1, with lines ending in a line feed alone.',
                'Compressed text datastream'
            ),
            children: inZlib(s, body + p + 1, length - p - 1),
        });
    } else if (type === 'iTXt' && p + 2 <= length) {
        const compressed = d[p];
        out.push(
            f('Compressed', body + p, 1, compressed ? 'Yes' : 'No', '1 means the text is compressed; 0 means it’s stored as it is.', 'Compression flag', compressed),
            f(
                'Compression method',
                body + p + 1,
                1,
                d[p + 1] ? 'Unknown' : 'Deflate, in a zlib stream',
                'How the text is compressed, when it is. 0, deflate in a zlib stream, is the only method PNG defines.',
                'Compression method',
                d[p + 1]
            )
        );
        p += 2;
        const zeroed = (name: string, term: string, note: string, decoder: TextDecoder) => {
            const zero = d.indexOf(0, p);
            const end = zero < 0 ? length : zero;
            const value = decoder.decode(d.subarray(p, end));
            out.push(f(name, body + p, end - p, value || '(none)', note, term));
            if (zero >= 0) out.push(f('Separator', body + zero, 1, '0', `A zero byte ends the ${name.toLowerCase()}.`, 'Null separator'));
            else s.warnings.push(`The iTXt chunk "${key.text}" ends inside its ${name.toLowerCase()}.`);
            p = end + 1;
            return value;
        };
        const language = zeroed('Language', 'Language tag', 'The language the text is in, as a tag such as "en" or "de-AT" (RFC 3066). Empty means it isn’t said.', latin1);
        const translated = zeroed('Translated keyword', 'Translated keyword', 'The keyword in the text’s own language, in UTF-8.', new TextDecoder());
        if (p <= length) {
            const raw = compressed ? unpack(p) : d.subarray(p);
            text = raw ? new TextDecoder().decode(raw) : '';
            out.push({
                ...f(
                    compressed ? 'Compressed text' : 'Text',
                    body + p,
                    length - p,
                    shown(text),
                    compressed ? 'The text, compressed with deflate in a zlib stream; UTF-8 once inflated.' : 'The text, in UTF-8.',
                    'Text'
                ),
                children: compressed ? inZlib(s, body + p, length - p) : undefined,
            });
        }
        s.texts.push(`${key.text}${translated && translated !== key.text ? ` (${translated})` : ''}${language ? `, in ${language}` : ''}:\n${text}`);
        return { value: key.text, fields: out };
    }
    s.texts.push(`${key.text}:\n${text}`);
    return { value: key.text, fields: out };
}

/** The spec's rules on chunk order: what comes before what, and what may appear only once. */
function checkOrder(order: string[], s: State) {
    const first = order[0] === 'CgBI' ? order[1] : order[0];
    if (first !== 'IHDR') s.warnings.push(`The first chunk is ${first}, not IHDR: the spec says the header must come first, so a reader knows the picture's size before anything else.`);
    const firstPlte = order.indexOf('PLTE');
    const firstIdat = order.indexOf('IDAT');
    const lastIdat = order.lastIndexOf('IDAT');
    if (firstIdat >= 0 && order.slice(firstIdat, lastIdat).some((t) => t !== 'IDAT'))
        s.warnings.push('The IDAT chunks aren’t all together: the spec says they must follow one another, with no other chunk between.');
    if (s.header?.color === 3 && firstPlte < 0) s.warnings.push("It's a palette picture, but there's no palette (PLTE), so its colors can't be known.");
    const counted = new Map<string, number>();
    order.forEach((type, i) => {
        counted.set(type, (counted.get(type) ?? 0) + 1);
        const rule = ORDER[type];
        if (!rule) return;
        if (rule.once && counted.get(type) === 2) s.warnings.push(`There's more than one ${type} chunk, but the spec allows only one.`);
        if (rule.beforePlte && firstPlte >= 0 && i > firstPlte) s.warnings.push(`The ${type} chunk comes after the palette (PLTE), but the spec says it must come before it.`);
        if (rule.beforeIdat && firstIdat >= 0 && i > firstIdat) s.warnings.push(`The ${type} chunk comes after the picture data (IDAT), but the spec says it must come before it.`);
        if (rule.afterPlte && firstPlte > i) s.warnings.push(`The ${type} chunk comes before the palette (PLTE), but the spec says it must come after it, since it refers to the palette's colors.`);
    });
}

/** How many bytes of rows the picture needs, filter bytes and all, and how many rows that is. */
function rowsSize(h: Header): { size: number; rows: number } {
    const channels = CHANNELS[h.color];
    let size = 0;
    let rows = 0;
    for (const [x0, y0, dx, dy] of h.interlace ? ADAM7 : [[0, 0, 1, 1]]) {
        const w = Math.ceil((h.width - x0) / dx);
        const r = Math.ceil((h.height - y0) / dy);
        if (w <= 0 || r <= 0) continue;
        size += r * (1 + Math.ceil((w * channels * h.depth) / 8));
        rows += r;
    }
    return { size, rows };
}

/**
 * Inflates the joined IDAT data, marks its parts (zlib header, deflate data, Adler-32) in the IDAT chunks, checks it,
 * and draws the picture.
 */
function decodeData(s: State, joined: Uint8Array, place: (from: number, to: number, make: (offset: number, length: number, part: boolean, from: number) => Field) => void): Uint8Array | null {
    const h = s.header!;
    const { warnings } = s;
    if (!CHANNELS[h.color] || !DEPTHS[h.color].includes(h.depth) || !h.width || !h.height) {
        place(0, joined.length, (o, l) =>
            f('Compressed data', o, l, bytesLabel(l), "The picture's pixels, compressed. They can't be read, since the header doesn't describe a picture PNG allows.", 'compressed data')
        );
        return null;
    }
    const need = rowsSize(h);
    try {
        checkBytes(need.size, 'The picture data');
        checkPixels(h.width, h.height);
    } catch (e) {
        warnings.push((e as Error).message);
        place(0, joined.length, (o, l) => f('Compressed data', o, l, bytesLabel(l), "The picture's pixels, compressed. They aren't read, since the picture is too big.", 'compressed data'));
        return null;
    }

    // The zlib header: CMF (method and window) and FLG (check bits, dictionary, level). Apple's variant has none.
    const zlib = !s.cgbi && joined.length >= 2;
    let start = 0;
    if (zlib) {
        const [cmf, flg] = joined;
        const [cm, cinfo, fdict, flevel] = [cmf & 15, cmf >> 4, (flg >> 5) & 1, flg >> 6];
        const levels = ['Fastest', 'Fast', 'Default', 'Best'];
        if (cm !== 8 || ((cmf << 8) | flg) % 31) {
            warnings.push(`The picture data doesn't start with a zlib header for deflate (it starts 0x${hex(cmf, 2)} 0x${hex(flg, 2)}).`);
        } else {
            start = fdict ? 6 : 2;
            if (fdict) warnings.push('The picture data asks for a preset dictionary, which PNG doesn’t allow.');
            if (cinfo > 7) warnings.push(`The zlib header asks for a window of ${windowLabel(cinfo)}, more than deflate's 32 KB.`);
            s.summary.push(['Compression level', `${levels[flevel]} (as the zlib header says)`]);
            place(0, 2, (o, l, part) => ({
                ...f(
                    part ? 'zlib header (part)' : 'zlib header',
                    o,
                    l,
                    `Deflate, ${windowLabel(cinfo)} window, ${levels[flevel].toLowerCase()} compression`,
                    'Two bytes that start every zlib stream (RFC 1950): how the data is compressed, and a check that this is a zlib header.',
                    'CMF, FLG'
                ),
                children:
                    part || l < 2
                        ? undefined
                        : [
                              f('Compression method', o, 1, cm === 8 ? 'Deflate' : 'Unknown', 'The low 4 bits of the first byte. 8 is deflate, the only method PNG allows.', 'CM', cm),
                              f(
                                  'Window size',
                                  o,
                                  1,
                                  windowLabel(cinfo),
                                  'The high 4 bits of the first byte: how far back the compressor could refer, as 2 to the power of (this + 8). 7 means 32 KB, the most deflate allows.',
                                  'CINFO',
                                  cinfo
                              ),
                              f(
                                  'Check bits',
                                  o + 1,
                                  1,
                                  fcheckValue(cmf, flg),
                                  'The low 5 bits of the second byte, chosen so that the two bytes, read as one 16-bit number, are a multiple of 31: a quick test that this is a zlib header.',
                                  'FCHECK',
                                  flg & 31
                              ),
                              f(
                                  'Preset dictionary',
                                  o + 1,
                                  1,
                                  fdict ? 'Yes' : 'No',
                                  'Bit 5 of the second byte: whether a dictionary must be loaded before inflating. PNG doesn’t allow one.',
                                  'FDICT',
                                  fdict
                              ),
                              f(
                                  'Compression level',
                                  o + 1,
                                  1,
                                  levels[flevel],
                                  "The top 2 bits of the second byte: how hard the compressor tried, from 0 (fastest) to 3 (best). It's only for information; inflating doesn't need it.",
                                  'FLEVEL',
                                  flevel
                              ),
                          ],
            }));
            if (fdict) place(2, 6, (o, l) => f('Dictionary ID', o, l, bytesLabel(l), 'The Adler-32 of the preset dictionary.', 'DICTID'));
        }
    }

    const partial: { problem?: string } = {};
    const ends: Ends = { blocks: [] };
    let raw: Uint8Array;
    try {
        raw = inflate(joined.subarray(start), need.size, need.size + 65536, { raw: true, partial, ends });
    } catch (e) {
        warnings.push(`The picture data couldn't be inflated: ${(e as Error).message}`);
        place(start, joined.length, (o, l) => f('Deflate data', o, l, bytesLabel(l), 'The rows, compressed with deflate (RFC 1951).', 'compressed data'));
        return null;
    }
    const deflateEnd = partial.problem ? joined.length : start + (ends.at ?? joined.length - start);
    // The chunks cut the blocks and codes wherever they fall, so one can start in one chunk and end in the next.
    const codes = deflateFields(joined, start, deflateEnd, s.steps, { known: { ends, out: raw, from: start }, most: Infinity });
    place(start, deflateEnd, (o, l, part, at) => ({
        ...f(
            part ? 'Deflate data (part)' : 'Deflate data',
            o,
            l,
            `${bytesLabel(deflateEnd - start)}, ${bytesLabel(raw.length)} once inflated`,
            `The rows, compressed with deflate (RFC 1951). Inflated, each row is a filter byte, then the row's samples: ${n(need.rows)} rows${h.interlace ? ' over the seven passes' : ''}, ${bytesLabel(need.size)} in all.`,
            'compressed data'
        ),
        children: pieceOf(codes, at, at + l, o),
    }));
    if (partial.problem) warnings.push(`The picture data is damaged: ${partial.problem} Only what came before is drawn.`);
    else if (!s.cgbi) {
        if (deflateEnd + 4 > joined.length) warnings.push('The picture data ends without its Adler-32 check.');
        else {
            const stored = ((joined[deflateEnd] << 24) | (joined[deflateEnd + 1] << 16) | (joined[deflateEnd + 2] << 8) | joined[deflateEnd + 3]) >>> 0;
            const actual = adler32(raw);
            if (stored !== actual) warnings.push(`The picture data's Adler-32 check is wrong: it says 0x${hex(stored)}, but the inflated rows give 0x${hex(actual)}.`);
            place(deflateEnd, deflateEnd + 4, (o, l, part) =>
                f(
                    part ? 'Adler-32 check (part)' : 'Adler-32 check',
                    o,
                    l,
                    stored === actual ? `0x${hex(stored)} (correct)` : `0x${hex(stored)} (wrong: the rows give 0x${hex(actual)})`,
                    'A checksum of the inflated rows, which ends the zlib stream, so a reader can tell they came out right.',
                    'ADLER32',
                    `0x${hex(stored)}`
                )
            );
            if (deflateEnd + 4 < joined.length) {
                warnings.push(`The picture data has ${bytesLabel(joined.length - deflateEnd - 4)} after the end of its zlib stream.`);
                place(deflateEnd + 4, joined.length, (o, l) => f('After the zlib stream', o, l, bytesLabel(l), "Bytes after the zlib stream's end aren't part of the picture."));
            }
        }
    }
    if (raw.length > need.size) warnings.push(`The picture data inflates to ${bytesLabel(raw.length)}, more than the ${bytesLabel(need.size)} its rows need.`);
    if (raw.length < need.size) {
        if (!partial.problem) warnings.push(`The picture data inflates to ${bytesLabel(raw.length)}, less than the ${bytesLabel(need.size)} its rows need: the rest of the picture is missing.`);
        const padded = new Uint8Array(need.size);
        padded.set(raw);
        raw = padded;
    }

    const filters = [0, 0, 0, 0, 0];
    try {
        const rgba = decodePng(h, raw, s.palette, s.transparency, filters);
        s.summary.push(['Row filters', filters.flatMap((count, i) => (count ? [`${FILTERS[i]} ${n(count)}`] : [])).join(', ')]);
        if (s.cgbi) unApple(rgba);
        return rgba;
    } catch (e) {
        warnings.push(`The picture couldn't be drawn: ${(e as Error).message}`);
        return null;
    }
}

/** The window CINFO gives: 2 to the power of (CINFO + 8) bytes. */
const windowLabel = (cinfo: number) => (cinfo >= 2 ? `${n(2 ** (cinfo - 2))} KB` : `${2 ** (cinfo + 8)} bytes`);

/** FCHECK's value, and whether the two bytes check out. */
function fcheckValue(cmf: number, flg: number): string {
    return ((cmf << 8) | flg) % 31 ? `${flg & 31} (wrong: the two bytes aren't a multiple of 31)` : `${flg & 31} (correct)`;
}

/** Apple's variant stores blue first and premultiplies by alpha: swap blue and red back, and divide alpha out. */
function unApple(rgba: Uint8Array) {
    for (let i = 0; i < rgba.length; i += 4) {
        const [b, g, r, a] = [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]];
        const un = (v: number) => (a && a < 255 ? Math.min(255, Math.round((v * 255) / a)) : v);
        rgba[i] = un(r);
        rgba[i + 1] = un(g);
        rgba[i + 2] = un(b);
    }
}

/**
 * Undoes each row's filter, then reads the samples (every pass, if interlaced) into RGBA. `filters`, when given, counts
 * the rows that used each filter.
 */
export function decodePng(h: Header, raw: Uint8Array, palette: Uint8Array | null, trns: Uint8Array | null, filters?: number[]): Uint8Array {
    const channels = CHANNELS[h.color];
    if (!channels) throw new Error(`Unknown color type ${h.color}.`);
    const bpp = Math.max(1, (channels * h.depth) >> 3);
    const rgba = pixelBuffer(h.width, h.height, 4);
    const max = (1 << h.depth) - 1;
    // The transparent color, for types 0 and 2.
    const key = trns && h.color === 0 && trns.length >= 2 ? [(trns[0] << 8) | trns[1]] : trns && h.color === 2 && trns.length >= 6 ? [0, 2, 4].map((i) => (trns[i] << 8) | trns[i + 1]) : null;
    let at = 0;
    const passes = h.interlace ? ADAM7 : [[0, 0, 1, 1]];
    for (const [x0, y0, dx, dy] of passes) {
        const w = Math.ceil((h.width - x0) / dx);
        const rows = Math.ceil((h.height - y0) / dy);
        if (w <= 0 || rows <= 0) continue;
        const stride = Math.ceil((w * channels * h.depth) / 8);
        let previous = new Uint8Array(stride);
        for (let r = 0; r < rows; r++) {
            const filter = raw[at];
            const line = raw.slice(at + 1, at + 1 + stride);
            at += 1 + stride;
            if (line.length < stride) throw new Error('The picture data ends early.');
            unfilter(filter, line, previous, bpp);
            if (filters) filters[filter]++;
            previous = line;
            const sample = (i: number): number => {
                if (h.depth === 8) return line[i];
                if (h.depth === 16) return (line[i * 2] << 8) | line[i * 2 + 1];
                const bit = i * h.depth;
                return (line[bit >> 3] >> (8 - h.depth - (bit & 7))) & max;
            };
            const to8 = (v: number) => (h.depth === 16 ? v >> 8 : h.depth === 8 ? v : Math.round((v * 255) / max));
            for (let i = 0; i < w; i++) {
                const o = ((y0 + r * dy) * h.width + x0 + i * dx) * 4;
                const at = i * channels;
                let px: number[];
                switch (h.color) {
                    case 0: {
                        const v = sample(at);
                        px = [to8(v), to8(v), to8(v), key && v === key[0] ? 0 : 255];
                        break;
                    }
                    case 2: {
                        const [r16, g16, b16] = [sample(at), sample(at + 1), sample(at + 2)];
                        px = [to8(r16), to8(g16), to8(b16), key && r16 === key[0] && g16 === key[1] && b16 === key[2] ? 0 : 255];
                        break;
                    }
                    case 3: {
                        const p = sample(at);
                        px = palette && p * 3 < palette.length ? [palette[p * 3], palette[p * 3 + 1], palette[p * 3 + 2], trns && p < trns.length ? trns[p] : 255] : [0, 0, 0, 255];
                        break;
                    }
                    case 4:
                        px = [to8(sample(at)), to8(sample(at)), to8(sample(at)), to8(sample(at + 1))];
                        break;
                    default:
                        px = [to8(sample(at)), to8(sample(at + 1)), to8(sample(at + 2)), to8(sample(at + 3))];
                }
                rgba.set(px, o);
            }
        }
    }
    return rgba;
}

/** The five filters: each byte was stored as its difference from a prediction (left, up, their average, or Paeth's pick). */
function unfilter(filter: number, line: Uint8Array, up: Uint8Array, bpp: number) {
    if (filter > 4) throw new Error(`Unknown row filter ${filter} (filters are ${FILTERS.map((name, i) => `${i} ${name}`).join(', ')}).`);
    for (let i = 0; i < line.length; i++) {
        const a = i >= bpp ? line[i - bpp] : 0;
        const b = up[i];
        const c = i >= bpp ? up[i - bpp] : 0;
        switch (filter) {
            case 0:
                return;
            case 1:
                line[i] = (line[i] + a) & 0xff;
                break;
            case 2:
                line[i] = (line[i] + b) & 0xff;
                break;
            case 3:
                line[i] = (line[i] + ((a + b) >> 1)) & 0xff;
                break;
            default: {
                const p = a + b - c;
                const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
                line[i] = (line[i] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
            }
        }
    }
}

export default parser;
