import { bytesLabel, field } from '../../core/bytes';
import { BigReader } from '../../core/big-reader';
import { glimpse, n, plural, type Budget } from '../../core/field-reader';
import { readIcc } from '../../core/icc';
import type { Entry, Field } from '../../core/types';
import { MATRICES, PRIMARIES, TRANSFERS } from '../../core/video-colors';
import { readExif, type Tiff } from '../tiff/ifd';
import { NO_COLOR, SPACES, type ColorInfo } from './color';
import { readSampleBits, sampleBits } from './fields';
import { JP2_SIGNATURE } from './sniff';

/**
 * The boxes of a JP2 file (ITU T.800 Annex I): each has a length, four letters that say what it is, and its data,
 * which for some is more boxes. JPX (T.801 Annex M) and the other files of the family add boxes of their own; the
 * ones without a layout here are named, and their data left whole. Written from T.800; Part 2's names from T.801.
 */

export interface Box {
    type: string;
    at: number;
    /** After its length and type. */
    body: number;
    end: number;
    /** It runs to the end of the file, or says it runs past it. */
    open: boolean;
    cut: boolean;
}

/** Each box's four letters, its name in words, and what it's for. */
const BOXES: Record<string, [string, string]> = {
    'jP  ': ['Signature', 'Every file of the JPEG 2000 family starts with this box. Its bytes come out wrong if the file was ever sent as text.'],
    ftyp: ['File type', 'Which file format of the family this is, and which ones a reader can take it for.'],
    jp2h: ['Header', 'The picture’s size, and what its colors are.'],
    ihdr: ['Picture size', 'The picture’s size and components, as its codestream has them too.'],
    bpcc: ['Bits of each component', 'How many bits each component’s samples have, when they’re not all alike.'],
    colr: ['Color', 'What the numbers mean as colors. A file may have several ways of saying it: readers take the first they know.'],
    pclr: ['Palette', 'A list of colors: the picture’s samples are numbers into it.'],
    cmap: ['Channels from components', 'Which channel (such as red) comes from which component, and through which column of the palette.'],
    cdef: ['Channel kinds', 'What each channel is: a color, or how opaque the picture is.'],
    'res ': ['Resolution', 'How large the picture is in the world.'],
    resc: ['Resolution when captured', 'How many of the grid’s points there were in a meter of what was photographed or scanned.'],
    resd: ['Resolution for showing', 'How many of the grid’s points to show in a meter.'],
    jp2c: ['Codestream', 'The picture itself.'],
    jp2i: ['Rights', 'Who owns the picture, and what may be done with it, as XML.'],
    'xml ': ['XML', 'Data about the picture, as XML.'],
    uuid: ['Extra data', 'Data of a kind a program made up for itself, told by a number 16 bytes long (a UUID).'],
    uinf: ['About extra data', 'Where to read about the extra data in this file.'],
    ulst: ['Kinds of extra data', 'The numbers of the kinds of extra data that the address after it tells about.'],
    'url ': ['Address', 'Where on the web to read more.'],
    rreq: ['Features needed', 'What a reader has to be able to do to show the file as meant.'],
    jpch: ['One codestream’s header', 'What’s true of one codestream, when the file has several.'],
    jplh: ['One layer’s header', 'What’s true of one of the pictures the file is put together from.'],
    cgrp: ['Colors of a layer', 'One or more ways of saying what a layer’s colors are.'],
    opct: ['Opacity', 'How see-through a layer is.'],
    creg: ['Codestream registration', 'How several codestreams line up.'],
    comp: ['Composition', 'How the layers are put together into one picture, or an animation.'],
    copt: ['Composition options', 'How large the finished picture is, and how often it plays.'],
    inst: ['Instructions', 'Which layer goes where, and when.'],
    asoc: ['Association', 'Boxes that belong together: the first says what the rest are about.'],
    nlst: ['Numbers', 'Which codestreams or layers the boxes beside it are about.'],
    'lbl ': ['Label', 'A name for what the boxes beside it hold.'],
    ftbl: ['Fragment table', 'Where the codestream’s pieces are, when it isn’t in one.'],
    flst: ['Fragments', 'Each piece’s place and length.'],
    cref: ['Cross reference', 'A box whose data is somewhere else.'],
    dtbl: ['Files referred to', 'Other files that parts of this one are in.'],
    mdat: ['Media data', 'Data that other boxes point into.'],
    free: ['Free space', 'Nothing: room left for later.'],
    roid: ['Regions', 'Parts of the picture worth singling out.'],
    gtso: ['Output tones', 'How the picture’s tones should come out.'],
    chck: ['Signature', 'A digital signature or a checksum of parts of the file.'],
    mp7b: ['MPEG-7 description', 'What the picture shows, in MPEG-7’s binary form.'],
    moov: ['Movie', 'A Motion JPEG 2000 movie’s tracks and timing.'],
    iptr: ['Index finder', 'Where the codestream’s index is, for a server to send parts of it.'],
    cidx: ['Codestream index', 'Where each part of the codestream is, for a server to send parts of it.'],
    fidx: ['File index', 'Where the file’s boxes are, for a server to send parts of it.'],
};
/** Boxes that hold boxes. */
const HOLDS_BOXES = new Set(['jp2h', 'res ', 'uinf', 'jpch', 'jplh', 'cgrp', 'comp', 'asoc', 'ftbl']);

export const BRANDS: Record<string, string> = {
    'jp2 ': 'JP2 (Part 1)',
    'jpx ': 'JPX (Part 2, extended)',
    jpxb: 'JPX, the basic kind',
    'jpm ': 'JPM (Part 6, compound documents)',
    mjp2: 'Motion JPEG 2000 (Part 3)',
    mj2s: 'Motion JPEG 2000, the simple kind',
    'jph ': 'JPH (Part 15, high throughput)',
    J2P0: 'JP2, Profile 0',
    J2P1: 'JP2, Profile 1',
};

/** Kinds of extra data known by their number: as ExifTool's Jpeg2000.pm has them. */
const KNOWN: Record<string, { name: string; note: string }> = {
    'b14bf8bd-083d-4b43-a5ae-8cd7d5a6ce03': { name: 'GeoTIFF', note: 'Where on Earth the picture is, as a tiny GeoTIFF file.' },
    'be7acfcb-97a9-42e8-9c71-999491e3afac': { name: 'XMP', note: 'Adobe’s metadata, as XML: titles, keywords, editing history and the like.' },
    '4a706754-6966-6645-7869-662d3e4a5032': { name: 'EXIF', note: 'The camera’s data, laid out as a TIFF file is. The kind’s number spells “JpgTiffExif->JP2”.' },
    '33c7a4d2-b81d-4723-a0ba-f1a3e097ad38': { name: 'IPTC', note: 'Captions, keywords and credits, as news agencies keep them.' },
    '0537cdab-9d0c-4431-a72a-fa561f2a113e': { name: 'EXIF (Adobe)', note: 'The camera’s data, laid out as a TIFF file is, as Photoshop wrote it.' },
    '09a14e97-c0b4-42e0-bebf-36df6f0ce36f': { name: 'IPTC (Adobe)', note: 'Captions, keywords and credits, as Photoshop wrote them.' },
    '2c4c0100-8504-40b9-a03e-562148d6dfeb': { name: 'Photoshop', note: 'Photoshop’s image resource blocks (“8BIM”).' },
};

/** The most boxes read from a file. */
const MOST_BOXES = 20_000;

export interface FileInfo {
    brand: string | null;
    /** Brands a reader can take it for. */
    fits: string[];
    size: { width: number; height: number; components: number; bits: number; compression: number } | null;
    /** From `bpcc`. */
    bits: number[] | null;
    color: ColorInfo;
    /** The color space in words. */
    colorName: string | null;
    /** Points per meter, across and down: when captured, and for showing. */
    resolution: { kind: string; across: number; down: number } | null;
    streams: Box[];
    texts: { title: string; text: string; language?: 'xml' }[];
    exif: Tiff | null;
    entries: Entry[];
    warnings: string[];
    fields: Field[];
    /** The top boxes' types, in order. */
    order: string[];
    end: number;
}

const ascii = (d: Uint8Array, at: number, length: number) => String.fromCharCode(...d.subarray(at, at + length));
const printable = (type: string) => (/^[\x20-\x7e]{4}$/.test(type) ? type : type.replace(/[^\x20-\x7e]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`));

/** The box at `at`, or null when there isn't a whole header there, or its letters couldn't be a box's. */
function boxAt(r: BigReader, at: number, limit: number): Box | null {
    if (at + 8 > limit) return null;
    const type = ascii(r.data, at + 4, 4);
    if (!/^[\x20-\x7e]{4}$/.test(type)) return null;
    const length = r.u32At(at);
    const body = at + (length === 1 ? 16 : 8);
    if (length === 1 && body > limit) return null;
    const long = length === 1 ? r.u32At(at + 8) * 2 ** 32 + r.u32At(at + 12) : length;
    if (length !== 0 && long < body - at) return null;
    const end = length === 0 ? limit : at + long;
    return { type, at, body, end: Math.min(end, limit), open: length === 0, cut: end > limit };
}

/** Reads a JP2 file's boxes. `streamFields` gives the parts of a codestream's box. */
export function readBoxes(d: Uint8Array, budget: Budget, streamFields: (box: Box) => Field[]): FileInfo {
    const info: FileInfo = {
        brand: null,
        fits: [],
        size: null,
        bits: null,
        color: { ...NO_COLOR },
        colorName: null,
        resolution: null,
        streams: [],
        texts: [],
        exif: null,
        entries: [],
        warnings: [],
        fields: [],
        order: [],
        end: 0,
    };
    const r = new BigReader(d, 0);
    let count = 0;

    /** Boxes from `at` to `limit`; where they stop. */
    const read = (at: number, limit: number, parent: string | null, depth: number): number => {
        while (at < limit) {
            const box = count++ < MOST_BOXES ? boxAt(r, at, limit) : null;
            if (!box) {
                if (parent) info.warnings.push(`The ${BOXES[parent][0].toLowerCase()} box (${parent.trim()}) has ${bytesLabel(limit - at)} at byte ${n(at)} that aren’t a box.`);
                break;
            }
            if (box.cut) info.warnings.push(`The “${printable(box.type)}” box at byte ${n(at)} says it runs past the end of ${parent ? 'the box it’s in' : 'the file'}.`);
            if (!parent) info.order.push(box.type);
            readBox(box, parent, depth);
            at = box.end;
        }
        return at;
    };

    const readBox = (box: Box, parent: string | null, depth: number): void => {
        const [name, note] = BOXES[box.type] ?? ['Unknown box', 'A box of a kind T.800 doesn’t have, or not read here. Readers pass over it by its length.'];
        const outer = r.fields;
        r.fields = [];
        r.at = box.at;
        r.u32('Length', 'LBox', { note: 'How many bytes the box takes, these included.', show: (v) => (v === 0 ? 'Up to the end of the file' : v === 1 ? 'Given below, in 8 bytes' : bytesLabel(v)) });
        r.fixed('Type', 'TBox', 4, 'Four letters that say what the box holds.');
        if (box.body - box.at === 16) {
            r.push(field('Long length', r.at, 8, bytesLabel(box.end - box.at), 'The box’s length, when 4 bytes might not hold it.', 'XLBox'));
            r.at += 8;
        }
        const room = box.end - box.body;
        let value: string | undefined;
        if (HOLDS_BOXES.has(box.type) && depth < 8) r.at = read(box.body, box.end, box.type, depth + 1);
        else if (box.type === 'jp2c') {
            info.streams.push(box);
            r.fields.push(...streamFields(box));
            r.at = box.end;
        } else value = contents(box, room, parent);
        if (r.at < box.end) r.bytes(r.at === box.body ? 'Data' : 'More', undefined, box.end - r.at, r.at === box.body ? undefined : 'Bytes past what the box should have.');
        const f: Field = {
            ...field(name, box.at, box.end - box.at, value ?? (BOXES[box.type] ? undefined : `“${printable(box.type)}”`), note, box.type.trim()),
            children: r.fields.flatMap((c) => (c.offset >= box.end ? [] : c.offset + c.length <= box.end ? [c] : [{ ...c, length: box.end - c.offset, children: undefined }])),
        };
        if (!budget.open) f.children = undefined;
        budget.take({ ...f, children: f.children?.filter((c) => !c.children) });
        r.fields = outer;
        r.fields.push(f);
        r.at = box.end;
    };

    /** What a box with data says; its value in words. Only the first header's say counts for the picture. */
    const contents = (box: Box, room: number, parent: string | null): string | undefined => {
        const own = parent === 'jp2h' || ((parent === 'jpch' || parent === 'cgrp') && info.colorName === null);
        switch (box.type) {
            case 'jP  ':
                r.bytes('Signature', undefined, room, '0D 0A 87 0A: a line end, a byte only 8-bit channels keep, and another line end.');
                if (!JP2_SIGNATURE.every((b, i) => d[box.at + i] === b)) info.warnings.push('The signature box isn’t as it should be.');
                return undefined;
            case 'ftyp': {
                const brandOf = (at: number) => ascii(d, at, 4);
                const show = (b: string) => BRANDS[b] ?? `“${printable(b)}”`;
                info.brand = brandOf(r.at);
                r.push(field('Brand', r.at, 4, show(info.brand), 'The format the file is written to.', 'BR', printable(info.brand)));
                r.at += 4;
                r.u32('Version', 'MinV', { note: 'The brand’s minor version: 0. Readers don’t mind it.' });
                while (r.at + 4 <= box.end && info.fits.length < 200) {
                    info.fits.push(brandOf(r.at));
                    r.push(field('Also fits', r.at, 4, show(brandOf(r.at)), info.fits.length > 1 ? undefined : 'A format whose readers can read this file too.', 'CL', printable(brandOf(r.at))));
                    r.at += 4;
                }
                return show(info.brand);
            }
            case 'ihdr': {
                if (room < 14) return void info.warnings.push('The picture size box (ihdr) is cut short.');
                const height = r.u32('Height', 'HEIGHT', { note: 'In points of the codestream’s grid: the picture’s height, unless every component skips some.' });
                const width = r.u32('Width', 'WIDTH', { note: 'The same, across.' });
                const components = r.u16('Components', 'NC');
                const bits = r.u8At(r.at);
                if (bits === 255) r.u8('Sample size', 'BPC', { note: 'The components differ: a box of its own (bpcc) says how many bits each has.', show: () => 'Not all the same' });
                else readSampleBits(r, 'Sample size', 'BPC', 'How many bits each sample has.');
                const compression = r.pick('Compression', 'C', 1, { 7: 'JPEG 2000' }, 'Always 7 in a JP2 file.');
                r.pick('Color known', 'UnkC', 1, { 0: 'Yes', 1: 'No: the color box is a guess' }, 'Whether the program that made the file knew what its colors are.');
                r.pick('Rights given', 'IPR', 1, { 0: 'No', 1: 'Yes' }, 'Whether a box says who owns the picture (jp2i).');
                if (!info.size) info.size = { width, height, components, bits, compression };
                return `${n(width)} × ${n(height)}, ${plural(components, 'component')}`;
            }
            case 'bpcc': {
                const all = Array.from(d.subarray(box.body, box.end));
                for (let i = 0; i < room && budget.open; i++) {
                    readSampleBits(r, `Component ${i}`, 'BPC');
                    budget.take(field('', 0, 0));
                }
                if (own) info.bits = all;
                return glimpse(all.map(sampleBits).join('; '));
            }
            case 'colr':
                return color(box, own);
            case 'pclr':
                return palette(box, own);
            case 'cmap': {
                const mapping: NonNullable<ColorInfo['mapping']> = [];
                while (r.at + 4 <= box.end && mapping.length < 1024) {
                    r.group(`Channel ${mapping.length}`, undefined, () => {
                        const component = r.u16('Component', 'CMP', { note: 'Which component it comes from.' });
                        const kind = r.pick('How', 'MTYP', 1, { 0: 'As it is', 1: 'Through the palette' });
                        const column = r.u8('Palette column', 'PCOL', { note: 'Which of each color’s parts it takes.' });
                        mapping.push({ component, column: kind === 1 ? column : null });
                        return `Component ${component}${kind === 1 ? `, through the palette’s column ${column}` : ''}`;
                    });
                }
                if (own) info.color.mapping = mapping;
                return plural(mapping.length, 'channel');
            }
            case 'cdef': {
                const definitions: NonNullable<ColorInfo['definitions']> = [];
                const many = r.u16('Channels', 'N');
                for (let i = 0; i < many && r.at + 6 <= box.end && i < 1024; i++)
                    r.group(`Channel ${i}`, undefined, () => {
                        const channel = r.u16('Channel', 'Cn');
                        const kind = r.pick(
                            'Kind',
                            'Typ',
                            2,
                            { 0: 'Color', 1: 'How opaque', 2: 'How opaque, already multiplied in', 3: 'A color its maker defined', 65535: 'Not said' },
                            'What the channel is.'
                        );
                        const of = r.u16('Of', 'Asoc', {
                            note: kind === 3 ? 'A number the program that made the file gave the color, which only it knows.' : 'Which color it is, or is about, counting from 1: red, green, blue.',
                            show: (v) => (kind === 3 ? n(v) : v === 0 ? 'The whole picture' : v === 65535 ? 'No color' : `Color ${v}`),
                        });
                        definitions.push({ channel, kind, color: of });
                        return `Channel ${channel}: ${kind === 0 ? (of > 0 && of < 65535 ? `color ${of}` : 'a color') : kind === 1 || kind === 2 ? 'how opaque' : kind === 3 ? 'a color its maker defined' : 'not said'}`;
                    });
                if (own) info.color.definitions = definitions;
                return plural(definitions.length, 'channel');
            }
            case 'resc':
            case 'resd': {
                if (room < 10) return undefined;
                const at = r.at;
                const along = (i: number) => (r.u16At(at + i * 4) / (r.u16At(at + i * 4 + 2) || 1)) * 10 ** ((d[at + 8 + i] << 24) >> 24);
                const letter = box.type === 'resc' ? 'c' : 'd';
                r.u16('Down, top of the fraction', `VR${letter}N`, { note: 'The number is a fraction, times a power of ten: points per meter.' });
                r.u16('Down, bottom of the fraction', `VR${letter}D`);
                r.u16('Across, top of the fraction', `HR${letter}N`);
                r.u16('Across, bottom of the fraction', `HR${letter}D`);
                r.i8('Down, power of ten', `VR${letter}E`);
                r.i8('Across, power of ten', `HR${letter}E`);
                const [down, across] = [along(0), along(1)];
                info.resolution = { kind: box.type, across, down };
                return resolutionText(across, down);
            }
            case 'xml ':
            case 'jp2i': {
                const text = new TextDecoder().decode(d.subarray(box.body, box.end)).replace(/\0+$/, '');
                info.texts.push({ title: box.type === 'xml ' ? 'XML' : 'Rights', text, language: 'xml' });
                r.push({ ...field('Text', box.body, room, text.slice(0, 20_000)), language: 'xml' });
                r.at = box.end;
                return undefined;
            }
            case 'lbl ':
                return r.fixed('Text', undefined, room, undefined, (b) => new TextDecoder().decode(b));
            case 'url ':
                r.u8('Version', 'VERS');
                r.big('Flags', 'FLAG', 3);
                return r.string('Address', 'LOC', box.end);
            case 'ulst': {
                const many = r.u16('Kinds', 'NU');
                for (let i = 0; i < many && r.at + 16 <= box.end && budget.open; i++) {
                    const id = uuidAt(d, r.at);
                    r.push(field(`Kind ${i + 1}`, r.at, 16, `${id}${KNOWN[id] ? ` (${KNOWN[id].name})` : ''}`, undefined, 'ID'));
                    r.at += 16;
                    budget.take(field('', 0, 0));
                }
                return plural(many, 'kind');
            }
            case 'uuid':
                return extra(box, room);
        }
        return undefined;
    };

    const color = (box: Box, own: boolean): string | undefined => {
        // Only the first counts in a JP2 file (section I.5.3.3).
        const counts = own && info.colorName === null;
        const method = r.pick(
            'Method',
            'METH',
            1,
            { 1: 'By number', 2: 'ICC profile, a simple one', 3: 'ICC profile, of any kind', 4: 'A maker’s own', 5: 'By numbers for its parts' },
            'How the color space is given.'
        );
        r.i8('Precedence', 'PREC', { note: 'For choosing among several: 0 in a JP2 file.' });
        r.pick('How close', 'APPROX', 1, { 0: 'Not said', 1: 'Exact', 2: 'Very close', 3: 'Close', 4: 'Poor' }, 'How near this comes to the picture’s true colors.');
        let name: string | undefined;
        if (method === 1) {
            const number = r.pick('Color space', 'EnumCS', 4, SPACES, 'A color space known by its number. A JP2 file has 16, 17 or 18; JPX files more.');
            name = SPACES[number] ?? `Unknown (${number})`;
            if (counts) info.color.space = number;
            if (number === 14 && box.end - r.at >= 24) {
                const lab: number[] = [];
                for (const [part, term] of [
                    ['L', 'L'],
                    ['a', 'a'],
                    ['b', 'b'],
                ])
                    lab.push(r.u32(`Range of ${part}`, `R${term}`), r.u32(`Offset of ${part}`, `O${term}`, { note: 'The sample value that stands for 0.' }));
                if (box.end - r.at >= 4)
                    r.u32('Light', 'IL', {
                        note: 'The light the colors are meant to be seen in, such as daylight.',
                        show: (v) => (v === 0x00443530 ? 'D50' : v === 0x00443635 ? 'D65' : `0x${v.toString(16)}`),
                    });
                if (counts) info.color.lab = lab;
            }
        } else if (method === 2 || method === 3) {
            const at = r.at;
            const size = box.end - at;
            const space = size >= 20 ? ascii(d, at + 16, 4) : '';
            name = `ICC profile${space.trim() ? ` for ${space.trim()}` : ''}`;
            r.bytes('Profile', 'PROFILE', size, 'An ICC color profile, which says exactly what the colors mean.');
            if (size > 0) info.entries.push({ name: null, label: 'color profile.icc', offset: at, size, data: d.subarray(at, at + size) });
            if (counts) {
                info.color.space = space;
                info.color.profile = readIcc(d.subarray(at, at + size));
            }
        } else if (method === 5 && box.end - r.at >= 7) {
            const primaries = r.pick('Primaries', 'COLPRIMS', 2, PRIMARIES, 'Which red, green, blue and white the picture uses, by their number in ITU-T H.273’s list.');
            const transfer = r.pick('Transfer function', 'TRANSFC', 2, TRANSFERS, 'How sample values map to light, by its number there. 16 (PQ) and 18 (HLG) are HDR.');
            const names = Object.fromEntries(Object.entries(MATRICES).map(([k, v]) => [k, v.name]));
            const matrix = r.pick('Matrix', 'MATCOEFFS', 2, names, 'How brightness and color differences are made from red, green and blue, by its number there.');
            const range = r.bits('Range', 'VIDFRNG', 1, [
                [0, 7, 'Reserved', 'VIDFRNG_RSVD'],
                [7, 1, 'Full range', undefined, 'Whether samples use all their values. If not, black is 16 and white 235 of 255, as in video.'],
            ]);
            name = `${PRIMARIES[primaries] ?? `Primaries ${primaries}`}, ${TRANSFERS[transfer] ?? `transfer ${transfer}`}`;
            if (counts) {
                info.color.space = 'H.273';
                info.color.video = { matrix, full: range > 127 };
            }
        }
        if (counts) info.colorName = name ?? 'Unknown';
        return name;
    };

    const palette = (box: Box, own: boolean): string | undefined => {
        const count = r.u16('Colors', 'NE', { note: 'Up to 1,024.' });
        const width = r.u8('Parts of each', 'NPC', { note: 'How many numbers each color has: 3 for red, green and blue.' });
        const bits: number[] = [];
        for (let i = 0; i < width && r.at < box.end; i++) bits.push(readSampleBits(r, `Part ${i}’s size`, 'B'));
        const wide = bits.map((b) => Math.ceil(((b & 127) + 1) / 8));
        const each = wide.reduce((a, b) => a + b, 0);
        if (!count || count > 1024 || !width || bits.length < width || r.at + count * each > box.end) {
            info.warnings.push(`The palette says it has ${plural(count, 'color')} of ${plural(width, 'part')}, which ${count > 1024 || !count || !width ? 'can’t be' : 'its box has no room for'}.`);
            return undefined;
        }
        const columns = bits.map((b) => ({ bits: (b & 127) + 1, signed: b > 127, values: new Int32Array(count) }));
        let at = r.at;
        for (let i = 0; i < count; i++) {
            const from = at;
            wide.forEach((size, c) => {
                let v = 0;
                for (let k = 0; k < size; k++) v = (v << 8) | d[at++];
                columns[c].values[i] = columns[c].signed && v >= 2 ** (columns[c].bits - 1) ? v - 2 ** columns[c].bits : v;
            });
            if (!budget.open) continue;
            const f = r.push(field(`Color ${i}`, from, each, columns.map((c) => c.values[i]).join(' '), undefined, 'C'));
            budget.take(f);
        }
        r.at = at;
        if (own) info.color.palette = { columns };
        return `${plural(count, 'color')}, ${plural(width, 'part')} each`;
    };

    const extra = (box: Box, room: number): string | undefined => {
        if (room < 16) return undefined;
        const id = uuidAt(d, r.at);
        const known = KNOWN[id];
        r.push(field('Kind', r.at, 16, `${id}${known ? ` (${known.name})` : ''}`, known?.note ?? 'The number that says what kind of data this is. It isn’t one known here.', 'ID'));
        r.at += 16;
        const at = r.at;
        const data = d.subarray(at, box.end);
        if (!known) return id;
        if (known.name === 'XMP') {
            const text = new TextDecoder().decode(data).replace(/\0+$/, '');
            info.texts.push({ title: 'XMP', text, language: 'xml' });
            r.push({ ...field('Packet', at, data.length, text.slice(0, 20_000), undefined, 'DATA'), language: 'xml' });
            r.at = box.end;
        } else if (known.name.startsWith('EXIF')) {
            // Some writers keep the "Exif" and two NULs a JPEG has before it.
            const skip = ascii(d, at, 4) === 'Exif' ? 6 : 0;
            if (d[at + skip] === 0x49 || d[at + skip] === 0x4d) {
                if (skip) r.bytes('Identifier', undefined, skip, '“Exif” and two NULs, as in a JPEG.');
                const exif = readExif(d, at + skip, box.end);
                info.exif ??= exif;
                r.fields.push(...exif.fields);
                r.at = box.end;
            }
        } else if (known.name === 'GeoTIFF') info.entries.push({ name: null, label: 'location.tif', offset: at, size: data.length, data });
        return known.name;
    };

    info.end = read(0, d.length, null, 0);
    info.fields = r.fields;
    return info;
}

function uuidAt(d: Uint8Array, at: number): string {
    const hex = Array.from(d.subarray(at, at + 16), (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Points per meter, as people say it: per inch. */
export function resolutionText(across: number, down: number): string {
    const inch = (v: number) => (v * 0.0254).toLocaleString('en-US', { maximumSignificantDigits: 4 });
    return Math.abs(across - down) < 1e-6 * across ? `${inch(across)} points per inch` : `${inch(across)} × ${inch(down)} points per inch`;
}
