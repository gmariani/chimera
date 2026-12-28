import { bytesLabel } from '../core/bytes';
import { Budget, FieldReader, h, n, plural, quoted, within, type BitPart } from '../core/field-reader';
import type { Field } from '../core/types';
import { BLOCK_BYTES, rgb565, type BlockFormat } from './dds-blocks';

/**
 * A DDS's parts as fields. The terms are Microsoft's: the members and flags of DDS_HEADER, DDS_PIXELFORMAT and
 * DDS_HEADER_DXT10, and the names its "Block compression" pages give what's in a block.
 */

const FLAGS: BitPart[] = [
    [0, 1, 'Kind of surfaces', 'DDSD_CAPS', 'Every DDS should set it.'],
    [1, 1, 'Height', 'DDSD_HEIGHT', 'Every DDS should set it.'],
    [2, 1, 'Width', 'DDSD_WIDTH', 'Every DDS should set it.'],
    [3, 1, 'Bytes per row', 'DDSD_PITCH', 'The header says how many bytes a row takes, for pixels stored as they are.'],
    [12, 1, 'Pixel format', 'DDSD_PIXELFORMAT', 'Every DDS should set it.'],
    [17, 1, 'Mipmap levels', 'DDSD_MIPMAPCOUNT', 'There are smaller copies of the picture.'],
    [19, 1, 'Size of the picture', 'DDSD_LINEARSIZE', 'The header says how many bytes the largest level takes, for compressed pixels.'],
    [23, 1, 'Depth', 'DDSD_DEPTH', 'It’s a volume: a stack of pictures.'],
];
const PIXEL_FLAGS: BitPart[] = [
    [0, 1, 'Has alpha', 'DDPF_ALPHAPIXELS', 'Each pixel has an alpha: how solid it is.'],
    [1, 1, 'Only alpha', 'DDPF_ALPHA', 'Each pixel is an alpha and nothing else.'],
    [2, 1, 'Four-letter code', 'DDPF_FOURCC', 'The format is given by the code that comes next.'],
    [6, 1, 'Red, green and blue', 'DDPF_RGB', 'The pixels are colors, stored as they are.'],
    [9, 1, 'Brightness and color', 'DDPF_YUV', 'The pixels are a brightness and two numbers for the color, as in video.'],
    [17, 1, 'Grays', 'DDPF_LUMINANCE', 'Each pixel is one brightness.'],
];
const CAPS: BitPart[] = [
    [3, 1, 'More than one surface', 'DDSCAPS_COMPLEX', 'It has mipmaps, the faces of a cube, or a volume.'],
    [12, 1, 'A texture', 'DDSCAPS_TEXTURE', 'Every DDS should set it.'],
    [22, 1, 'Mipmaps', 'DDSCAPS_MIPMAP', 'It has smaller copies of the picture.'],
];
const face = (shift: number, side: string, term: string): BitPart => [shift, 1, `Face ${side}`, `DDSCAPS2_CUBEMAP_${term}`, 'This face of the cube is in the file.'];
const CAPS2: BitPart[] = [
    [9, 1, 'A cube map', 'DDSCAPS2_CUBEMAP', 'Its pictures are the six faces of a cube: what’s seen all around from a point.'],
    face(10, '+X', 'POSITIVEX'),
    face(11, '−X', 'NEGATIVEX'),
    face(12, '+Y', 'POSITIVEY'),
    face(13, '−Y', 'NEGATIVEY'),
    face(14, '+Z', 'POSITIVEZ'),
    face(15, '−Z', 'NEGATIVEZ'),
    [21, 1, 'A volume', 'DDSCAPS2_VOLUME', 'It’s a stack of pictures, one behind another.'],
];

/** Which bits a mask takes, in words: "8 bits, from bit 16". */
function maskWords(v: number): string {
    if (!v) return 'none (0)';
    const low = 31 - Math.clz32(v & -v);
    const count = v.toString(2).replace(/0/g, '').length;
    return `${plural(count, 'bit')}, from bit ${low} (${h(v, 8)})`;
}

/** Text the program that wrote the file left where the header has room, such as its name. */
function leftText(bytes: Uint8Array): string[] {
    return new TextDecoder('latin1').decode(bytes).match(/[\x20-\x7e]{4,}/g) ?? [];
}

/** The header, 124 bytes after "DDS ". `format` is what its pixels are, in words. */
export function headerFields(r: FieldReader, format: string): void {
    r.fixed('Signature', 'dwMagic', 4, '“DDS ” marks the file as a DirectDraw Surface.');
    const [height, width] = [r.u32At(12), r.u32At(16)];
    r.group(
        'Header',
        'DDS_HEADER',
        () => {
            r.u32('Size', 'dwSize', { show: (v) => plural(v, 'byte'), note: 'How long this header is: always 124.' });
            r.bits('What’s filled in', 'dwFlags', 4, FLAGS, 'Which of the numbers in the header count. Programs don’t rely on it, because many files leave some out.');
            r.u32('Height', 'dwHeight', { show: (v) => plural(v, 'pixel'), note: 'How tall the picture is.' });
            r.u32('Width', 'dwWidth', { show: (v) => plural(v, 'pixel'), note: 'How wide the picture is.' });
            r.u32('Bytes per row, or in all', 'dwPitchOrLinearSize', { note: 'The bytes in a row, or for a compressed picture, in its whole largest level. Many programs leave it 0.' });
            r.u32('Depth', 'dwDepth', { note: 'For a volume, how many pictures are stacked in it. Otherwise it isn’t used.' });
            r.u32('Mipmap levels', 'dwMipMapCount', { note: 'How many sizes the picture is kept in, each half the one before. A game uses the small ones for things far away.' });
            const from = r.at;
            r.bytes('Reserved', 'dwReserved1', 44, 'Not used by Direct3D. Some programs leave their name here.');
            const text = leftText(r.data.subarray(from, r.at));
            const kept = r.fields[r.fields.length - 1];
            kept.value = text.length ? text.map((t) => quoted(t)).join(', ') : r.data.subarray(from, r.at).every((b) => !b) ? 'zeros' : 'not zeros';
            r.group(
                'Pixel format',
                'ddspf (DDS_PIXELFORMAT)',
                () => {
                    r.u32('Size', 'dwSize', { show: (v) => plural(v, 'byte'), note: 'How long this part is: always 32.' });
                    const flags = r.bits('Kind of pixels', 'dwFlags', 4, PIXEL_FLAGS, 'How the pixels are stored, and which of the numbers after it count.');
                    const coded = (flags & 4) !== 0;
                    const code = r.data.subarray(r.at, r.at + 4);
                    const letters = code.every((c) => c >= 0x20 && c < 0x7f);
                    r.u32('Four-letter code', 'dwFourCC', {
                        hex: !letters,
                        show: (v) => (letters ? String.fromCharCode(...code) : coded ? `${n(v)}: a number instead of letters` : v ? h(v, 8) : 'none (0)'),
                        note: 'Which compressed format it is, such as DXT1. DX10 says another header follows. Some formats are a Direct3D 9 number instead.',
                    });
                    const only = coded ? ' Not used with a four-letter code.' : '';
                    r.u32('Bits per pixel', 'dwRGBBitCount', { note: `How many bits each pixel takes, for pixels stored as they are.${only}` });
                    const mask = (name: string, term: string, what: string) => r.u32(name, term, { show: maskWords, hex: true, note: `Which of a pixel’s bits are its ${what}.${only}` });
                    mask('Red', 'dwRBitMask', 'red, or its gray');
                    mask('Green', 'dwGBitMask', 'green');
                    mask('Blue', 'dwBBitMask', 'blue');
                    mask('Alpha', 'dwABitMask', 'alpha');
                    return format;
                },
                'What each pixel is, and how it’s stored.'
            );
            r.bits('Kind of surfaces', 'dwCaps', 4, CAPS, 'Whether there’s one picture or several.');
            r.bits('Cube or volume', 'dwCaps2', 4, CAPS2, 'Whether its pictures are the faces of a cube, or stacked in a volume.');
            for (const i of [3, 4]) r.u32(`More kinds ${i - 2}`, `dwCaps${i}`, { hex: true, note: 'Not used.' });
            r.u32('Reserved', 'dwReserved2', { hex: true, note: 'Not used.' });
            return `${n(width)} × ${n(height)}, ${format}`;
        },
        'What the texture is: its size, what its pixels are, and how many pictures it has.'
    );
}

/** The second header, 20 bytes, of a DDS whose four-letter code is DX10. */
export function dx10Fields(r: FieldReader, formats: Record<number, string>): void {
    r.group(
        'DX10 header',
        'DDS_HEADER_DXT10',
        () => {
            const format = r.u32('Format', 'dxgiFormat', {
                show: (v) => (formats[v] ? `${formats[v]} (${v})` : `unknown (${n(v)})`),
                note: 'What the pixels are, as Direct3D 10 and later number them: each letter is a channel, and the number after it its bits.',
            });
            r.pick(
                'Dimensions',
                'resourceDimension',
                4,
                { 2: '1D: a single row (2)', 3: '2D: a picture (3)', 4: '3D: a volume (4)' },
                'Whether it’s a row of pixels, a picture or a stack of pictures.'
            );
            r.bits('Options', 'miscFlag', 4, [[2, 1, 'A cube map', 'DDS_RESOURCE_MISC_TEXTURECUBE', 'Its pictures are the six faces of a cube.']], 'Whether it’s a cube map.');
            r.u32('Number of textures', 'arraySize', { note: 'How many textures are in the file, one after another. For cube maps, it’s how many cubes.' });
            r.bits(
                'More options',
                'miscFlags2',
                4,
                [
                    [
                        0,
                        3,
                        'Alpha',
                        'DDS_ALPHA_MODE',
                        'What the alpha channel is for. Premultiplied means the colors have already been multiplied by it.',
                        { 0: 'not said (0)', 1: 'straight (1)', 2: 'premultiplied (2)', 3: 'all opaque (3)', 4: 'something else, not how solid a pixel is (4)' },
                    ],
                ],
                'What the alpha channel is for.',
                (v) => ['not said', 'straight alpha', 'premultiplied alpha', 'all opaque', 'custom'][v & 7] ?? n(v)
            );
            return formats[format] ?? n(format);
        },
        'A second header, for formats that the four-letter codes don’t have.'
    );
}

const css = (c: ArrayLike<number>) => `#${[c[0], c[1], c[2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
function color565(v: number): string {
    const c = new Uint8Array(4);
    rgb565(v, c, 0);
    return css(c);
}

/** A BC1 block's 8 bytes: two colors, and which of the four each pixel is. */
function colorBlock(r: FieldReader, always4: boolean): string {
    const note = 'One of the block’s two colors, in 2 bytes: 5 bits of red, 6 of green and 5 of blue.';
    const c0 = r.u16('Color 0', 'color_0', { show: color565, hex: true, note });
    const c1 = r.u16('Color 1', 'color_1', { show: color565, hex: true, note });
    const four = always4 || c0 > c1;
    const last = four ? '2 and 3 are a third and two thirds of the way between them' : '2 is halfway between them, and 3 is see-through, because color 0 isn’t above color 1';
    for (let y = 0; y < 4; y++)
        r.u8(`Pixels of row ${y + 1}`, undefined, {
            show: (v) => [0, 1, 2, 3].map((x) => (v >> (x * 2)) & 3).join(' '),
            hex: true,
            note: `Which color each of the row’s 4 pixels is, 2 bits each, the leftmost lowest. 0 and 1 are the two colors; ${last}.`,
        });
    return `${color565(c0)} to ${color565(c1)}`;
}

/** A BC4 block's 8 bytes: two levels of a channel, and which of the eight each pixel is. */
function levelBlock(r: FieldReader, channel: string, signed: boolean): string {
    const read = (i: number) => (signed ? r.i8(`${channel} ${i}`, `${channel.toLowerCase()}_${i}`, { note }) : r.u8(`${channel} ${i}`, `${channel.toLowerCase()}_${i}`, { note }));
    const note = `One of the block’s two levels of ${channel.toLowerCase()}, from ${signed ? '-127 to 127' : '0 to 255'}.`;
    const [a, b] = [read(0), read(1)];
    const rest = a > b ? '2 to 7 are steps between them' : '2 to 5 are steps between them, 6 is the lowest level there is, and 7 the highest';
    for (const y of [0, 2])
        r.big(`Pixels of rows ${y + 1} and ${y + 2}`, undefined, 3, {
            // Little-endian: the first byte has the lowest bits.
            show: (v) => {
                const bits = ((v >> 16) & 255) | (v & 0xff00) | ((v & 255) << 16);
                const list = Array.from({ length: 8 }, (_, i) => (bits >> (i * 3)) & 7);
                return `${list.slice(0, 4).join(' ')} / ${list.slice(4).join(' ')}`;
            },
            hex: true,
            note: `Which level each of 8 pixels is, 3 bits each. 0 and 1 are the two levels; ${rest}.`,
        });
    return `${channel.toLowerCase()} ${a} to ${b}`;
}

/** The parts of one block, said by its colors. */
function blockFields(r: FieldReader, format: BlockFormat): string {
    switch (format) {
        case 'BC1':
            return colorBlock(r, false);
        case 'BC2':
            for (let y = 0; y < 4; y++)
                r.u16(`Alpha of row ${y + 1}`, undefined, {
                    show: (v) => [0, 1, 2, 3].map((x) => ((v >> (x * 4)) & 15) * 17).join(' '),
                    hex: true,
                    note: 'How solid each of the row’s 4 pixels is, 4 bits each, shown here from 0 to 255.',
                });
            return colorBlock(r, true);
        case 'BC3': {
            const alpha = levelBlock(r, 'Alpha', false);
            return `${colorBlock(r, true)}, ${alpha}`;
        }
        case 'BC4':
        case 'BC4S':
            return levelBlock(r, 'Red', format === 'BC4S');
        default: {
            const red = levelBlock(r, 'Red', format === 'BC5S');
            return `${red}, ${levelBlock(r, 'Green', format === 'BC5S')}`;
        }
    }
}

export interface Surface {
    label: string;
    at: number;
    size: number;
    width: number;
    height: number;
    depth: number;
}
/** How a surface's pixels are stored: in blocks, or each with some bits, with how to read one when that's known. */
export type Stored = { kind: 'blocks'; format: BlockFormat | 'BC6H' | 'BC7'; bytes: number } | { kind: 'pixels'; bits: number; read?: (word: number, out: Uint8Array, at: number) => void };

/** One surface, as rows of blocks or rows of pixels. */
export function surfaceFields(data: Uint8Array, s: Surface, stored: Stored, budget: Budget): Field {
    const r = new FieldReader(data, s.at);
    const end = Math.min(s.at + s.size, data.length);
    const list = budget.list();
    const before = list.left;
    const slice = (z: number) => (s.depth > 1 ? `Slice ${z + 1}, ` : '');
    const named = (z: number, rest: string) => (s.depth > 1 ? `${slice(z)}${rest}` : `${rest[0].toUpperCase()}${rest.slice(1)}`);
    const blocks = () => {
        if (stored.kind !== 'blocks') return;
        const [across, down] = [Math.max(1, Math.ceil(s.width / 4)), Math.max(1, Math.ceil(s.height / 4))];
        const total = across * down * s.depth;
        for (let i = 0; i < total && r.at < end; i++) {
            const [x, y] = [(i % across) * 4, (Math.floor(i / across) % down) * 4];
            const more = within(r, list, end, plural(total - i, 'block'), () => {
                const name = named(Math.floor(i / (across * down)), `block at (${x}, ${y})`);
                const known = stored.format !== 'BC6H' && stored.format !== 'BC7' && r.at + BLOCK_BYTES[stored.format] <= end ? stored.format : null;
                if (known)
                    return r.group(
                        name,
                        undefined,
                        () => blockFields(r, known),
                        'A square of 4 × 4 pixels, by the place of its top left one: (column, row). It has two colors, and a number for each pixel that picks one of them or a mix.'
                    );
                r.bytes(name, undefined, Math.min(stored.bytes, end - r.at), 'A square of 4 × 4 pixels, by the place of its top left one: (column, row).');
                return r.fields[r.fields.length - 1];
            });
            if (!more) return;
        }
    };
    const rows = () => {
        if (stored.kind !== 'pixels') return;
        const rowBytes = Math.ceil((s.width * stored.bits) / 8);
        const bytes = stored.bits / 8;
        for (let i = 0; i < s.height * s.depth && r.at < end; i++) {
            const more = within(r, list, end, plural(s.height * s.depth - i, 'row'), () => {
                const from = r.at;
                r.bytes(
                    named(Math.floor(i / s.height), `row ${(i % s.height) + 1}`),
                    undefined,
                    Math.min(rowBytes, end - from),
                    `One row of pixels, from the left, ${plural(stored.bits, 'bit')} each.`
                );
                const f = r.fields[r.fields.length - 1];
                const few = Math.min(4, s.width, bytes >= 1 && bytes <= 4 ? Math.floor(f.length / bytes) : 0);
                if (stored.read && few) {
                    const words = Array.from({ length: few }, (_, k) => {
                        let v = 0;
                        for (let b = bytes - 1; b >= 0; b--) v = v * 256 + data[from + k * bytes + b];
                        const c = new Uint8Array(4);
                        stored.read!(v, c, 0);
                        return `${css(c)}${c[3] < 255 ? `, alpha ${c[3]}` : ''}`;
                    });
                    f.value = `${words.join('; ')}${s.width > 4 ? ` … ${plural(s.width, 'pixel')}` : ''}`;
                }
                return f;
            });
            if (!more) return;
        }
    };
    const f = r.group(
        s.label,
        undefined,
        () => {
            if (stored.kind === 'blocks') blocks();
            else rows();
            return `${n(s.width)} × ${n(s.height)}${s.depth > 1 ? ` × ${n(s.depth)}` : ''}, ${bytesLabel(s.size)}`;
        },
        /evel 0$/.test(s.label) ? 'The picture at its full size.' : 'A smaller copy of the picture. Each level is half as wide and half as tall as the one before.'
    )!;
    budget.left -= before - list.left + 1;
    return f;
}
