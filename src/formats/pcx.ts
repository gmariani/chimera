import { bytesLabel, field } from '../core/bytes';
import { Budget, FieldReader, n, plural, within } from '../core/field-reader';
import { pixelBuffer } from '../core/limits';
import type { FormatParser } from '../core/types';
import { egaPalette } from './westwood/vga';

/**
 * ZSoft PCX pictures (PC Paintbrush, 1985 on). A 128-byte header, run-length encoded rows (a byte with the top two bits
 * set is a count for the byte after it), and for 256-color pictures, a 0x0C byte and 768 bytes of palette at the end.
 * Pictures of up to 16 colors have theirs in the header, and are often kept in bit planes, as an EGA's memory was: each
 * row is a bit of every pixel, then the next bit of every pixel. Westwood used 256-color ones for RA's high-resolution
 * title and menu screens. True-color ones (TS's menus and map previews) store each row as a red, a green and a blue
 * plane in turn.
 *
 * The format is ZSoft's, as its "PCX File Format Technical Reference Manual" (revision 5) gives it: the header, whose names
 * are the terms here, the run-length coding, the planes, the palette at the end and the CGA's colors. What it leaves
 * open is from ModdingWiki's page (https://moddingwiki.shikadi.net/wiki/PCX_Format): that versions 0 and 3 have no
 * palette and use the EGA's own colors (FFmpeg, ImageMagick and Pillow use whatever is in the header), and that a
 * picture doesn't say whether its header holds a CGA's settings.
 */

const VERSIONS: Record<number, string> = {
    0: 'PC Paintbrush 2.5 (0)',
    2: 'PC Paintbrush 2.8, with a palette (2)',
    3: 'PC Paintbrush 2.8, without a palette (3)',
    4: 'PC Paintbrush for Windows (4)',
    5: 'PC Paintbrush 3.0 or later (5)',
};
/** Bits per pixel in each plane, and how many planes, that PCX pictures come in. */
const KINDS = ['1×1', '1×2', '1×3', '1×4', '2×1', '2×2', '4×1', '8×1', '8×3'];

/** A palette of up to 16 colors, and where it's from. */
function fewColors(data: Uint8Array, bits: number, planes: number): { palette: Uint8Array; from: string } {
    const palette = new Uint8Array(768);
    const ega = egaPalette();
    const put = (i: number, c: number) => palette.set(ega.subarray(c * 3, c * 3 + 3), i * 3);
    const header = data.subarray(16, 64);
    const version = data[1];
    if (bits * planes === 1) {
        // Black and white whatever the header says, as FFmpeg and Pillow show them. (ImageMagick ignores it too, but has the two the other way round.)
        put(1, 15);
        return { palette, from: 'Black and white' };
    }
    if (version === 0 || version === 3) {
        return { palette: ega, from: 'The EGA’s own' };
    }
    // A CGA picture has its card's settings where the colors would be, and nothing past the second.
    if (bits === 2 && planes === 1 && header.subarray(6).every((v) => !v)) {
        const bright = header[3] & 0x20 ? 8 : 0;
        put(0, header[0] >> 4);
        (header[3] & 0x40 ? [3, 5, 7] : [2, 4, 6]).forEach((c, i) => put(1 + i, c + bright));
        return { palette, from: 'The CGA’s, by its settings in the header' };
    }
    palette.set(header);
    return { palette, from: 'In its header' };
}

/** The rows' run-length packets, one row at a time: how many bytes each row unpacks to is known, and no run crosses rows. */
function rowFields(r: FieldReader, end: number, rows: number, rowBytes: number, planes: number, budget: Budget): void {
    for (let y = 0; y < rows && r.at < end; y++) {
        const more = within(r, budget, end, plural(rows - y, 'row'), () =>
            r.group(
                `Row ${y + 1}`,
                undefined,
                () => {
                    let runs = 0;
                    for (let x = 0; x < rowBytes && r.at < end;) {
                        const from = r.at;
                        if (r.u8At(from) >= 0xc0) {
                            const count = r.u8At(from) & 0x3f;
                            r.group(
                                'Run',
                                undefined,
                                () => {
                                    r.bits(
                                        'Count',
                                        'count',
                                        1,
                                        [
                                            [6, 2, 'Mark', undefined, 'Both bits set say this byte is a count. Any other byte is stored as it is.', { 3: 'a count (3)' }],
                                            [0, 6, 'How many', undefined, 'How many times the next byte is repeated, up to 63.'],
                                        ],
                                        'The top two bits mark it as a count, and the rest are how many.',
                                        () => n(count)
                                    );
                                    if (r.at < end) r.u8('Byte', 'data', { hex: true, note: 'The byte to repeat.' });
                                    return `${n(count)} × 0x${r
                                        .u8At(from + 1)
                                        .toString(16)
                                        .toUpperCase()
                                        .padStart(2, '0')}`;
                                },
                                'One byte repeated: a count, then the byte.'
                            );
                            x += count;
                            runs++;
                        } else {
                            let k = 1;
                            while (x + k < rowBytes && from + k < end && r.u8At(from + k) < 0xc0) k++;
                            r.bytes('As they are', 'data', k, 'Bytes below 0xC0 stand for themselves, once each.');
                            x += k;
                        }
                    }
                    return `${plural(runs, 'run')}, ${bytesLabel(rowBytes)} unpacked`;
                },
                `A row of the picture, from the top. The runs start afresh with each row${planes > 1 ? ', but can go on from one plane into the next' : ''}.`
            )
        );
        if (!more) return;
    }
}

const parser: FormatParser = {
    parse(data) {
        const r = new FieldReader(data, 0);
        const [bits, planes, stride] = [data[3], data[65], r.u16At(66)];
        const [width, height] = [r.u16At(8) - r.u16At(4) + 1, r.u16At(10) - r.u16At(6) + 1];
        const warnings: string[] = [];
        if (!KINDS.includes(`${bits}×${planes}`)) throw new Error(`This isn’t a PCX picture of a kind there is: it says it has ${plural(bits, 'bit')} per pixel in ${plural(planes, 'plane')}.`);
        const trueColor = planes === 3 && bits === 8;
        const depth = bits * planes;

        const pixels = pixelBuffer(width, height);
        const rgba = trueColor ? pixelBuffer(width, height, 4) : null;
        const row = pixelBuffer(stride, planes);
        if (stride * 8 < width * bits) warnings.push(`Its rows are said to take ${plural(stride, 'byte')} in each plane, too few for ${plural(width, 'pixel')}.`);
        let s = 128;
        let short = false;
        for (let y = 0; y < height; y++) {
            if (s >= data.length) {
                short = true;
                break;
            }
            // Runs can carry on from one plane into the next.
            for (let x = 0; x < row.length && s < data.length;) {
                const v = data[s++];
                if ((v & 0xc0) === 0xc0) {
                    const value = data[s++];
                    for (let k = v & 0x3f; k > 0 && x < row.length; k--) row[x++] = value;
                } else {
                    row[x++] = v;
                }
            }
            if (rgba) {
                for (let x = 0; x < width; x++) rgba.set([row[x], row[stride + x], row[stride * 2 + x], 255], (y * width + x) * 4);
            } else if (bits === 8) {
                pixels.set(row.subarray(0, Math.min(width, stride)), y * width);
            } else {
                // The leftmost pixel is in a byte's highest bits, and each plane adds higher bits to the pixels' numbers.
                const per = 8 / bits;
                for (let x = 0; x < width; x++) {
                    let v = 0;
                    const byte = Math.floor(x / per);
                    if (byte < stride) for (let p = 0; p < planes; p++) v |= ((row[p * stride + byte] >> (8 - bits * ((x % per) + 1))) & ((1 << bits) - 1)) << (p * bits);
                    pixels[y * width + x] = v;
                }
            }
        }
        s = Math.min(s, data.length);
        if (short) warnings.push('The picture data ends before the last row.');
        const paletteAt = data.length - 769;
        const paletteBlock = paletteAt >= s && data[paletteAt] === 0x0c;
        const hasPalette = depth === 8 && paletteBlock;
        if (depth === 8 && !hasPalette) warnings.push("There's no palette at the end of the file.");
        // TS writes the palette marker after a 24-bit picture, with nothing after it.
        const loneMarker = trueColor && !paletteBlock && s === data.length - 1 && data[s] === 0x0c;
        const few = depth < 8 ? fewColors(data, bits, planes) : null;

        r.group(
            'Header',
            undefined,
            () => {
                r.u8('Manufacturer', 'Manufacturer', { show: (v) => (v === 10 ? 'ZSoft (10)' : n(v)), note: 'Always 10. It marks the file as a PCX.' });
                r.u8('Version', 'Version', {
                    show: (v) => VERSIONS[v] ?? n(v),
                    note: 'Which version of PC Paintbrush’s format it is. From 5 on, there can be a palette of 256 colors at the end, or 24-bit color.',
                });
                r.pick('Encoding', 'Encoding', 1, { 1: 'run-length (1)' }, 'How the rows are packed. Run-length is the only way there is.');
                r.u8('Bits per pixel', 'BitsPerPixel', { note: 'How many bits of each pixel are in each plane. Times the number of planes, that’s the whole pixel.' });
                r.u16('Left', 'Xmin', { note: 'The column of the leftmost pixel, usually 0. The width is the right less this, plus 1.' });
                r.u16('Top', 'Ymin', { note: 'The row of the top pixels, usually 0. The height is the bottom less this, plus 1.' });
                r.u16('Right', 'Xmax', { note: 'The column of the rightmost pixel.' });
                r.u16('Bottom', 'Ymax', { note: 'The row of the bottom pixels.' });
                r.u16('Horizontal resolution', 'HDpi', {
                    show: (v) => plural(v, 'dot') + ' per inch',
                    note: 'How finely it was scanned or is to be printed. Many programs write the picture’s or the screen’s width instead.',
                });
                r.u16('Vertical resolution', 'VDpi', { show: (v) => plural(v, 'dot') + ' per inch', note: 'The same from top to bottom. Many programs write a height instead.' });
                r.group(
                    'Colors',
                    'Colormap',
                    () => {
                        for (let i = 0; i < 16; i++)
                            r.color(`Color ${i}`, `Colormap[${i}]`, 'A color as red, green and blue, 0 to 255 each. For a CGA picture, the first two hold the card’s settings instead.', 3);
                        return few ? few.from : 'not used';
                    },
                    few ? 'The picture’s 16 colors or fewer. A pixel is a number in this list, counted from 0.' : 'Room for 16 colors. A picture with more doesn’t use them.'
                );
                r.u8('Reserved', 'Reserved', { note: 'Should be 0.' });
                r.u8('Planes', 'NPlanes', { note: 'How many parts each row is in: 1; 3 for red, green and blue; or 2 to 4 that each have some of every pixel’s bits, the lowest first.' });
                r.u16('Bytes per row', 'BytesPerLine', { note: 'How many bytes a row takes in each plane, once unpacked. It’s always even, so there can be a few more than the pixels need.' });
                r.u16('Kind of colors', 'PaletteInfo', {
                    show: (v) => ({ 1: 'color, or black and white (1)', 2: 'grays (2)' })[v] ?? n(v),
                    note: 'Whether the colors are grays. Later versions of PC Paintbrush ignore it.',
                });
                r.u16('Screen width', 'HscreenSize', { note: 'The width of the screen it was made on, in pixels. Only PC Paintbrush IV wrote it.' });
                r.u16('Screen height', 'VscreenSize', { note: 'The height of that screen, in pixels.' });
                r.bytes('Filler', 'Filler', 54, 'It fills the header up to 128 bytes. Should be zeros.');
                return `${n(width)} × ${n(height)}, ${depth}-bit`;
            },
            'What the picture is: its size, its colors and how its rows are stored.'
        );
        if (s > 128) {
            const layout = trueColor
                ? 'Each row is its red, then its green, then its blue.'
                : planes > 1
                  ? `Each row is in ${planes} planes, one after another, with some of every pixel’s bits in each.`
                  : bits < 8
                    ? 'Each byte has several pixels, the leftmost in the highest bits.'
                    : 'Each byte is a pixel: a number in the palette.';
            r.group(
                'Picture data',
                undefined,
                () => (rowFields(r, s, height, row.length, planes, new Budget()), bytesLabel(s - 128)),
                `The pixels, row by row from the top, run-length encoded. ${layout}`
            );
        }
        if (paletteBlock) {
            if (paletteAt > s) r.bytes('Not pointed to', undefined, paletteAt - s, 'Bytes after the picture’s last row and before the palette. Nothing says what they are.');
            r.group(
                hasPalette ? 'Palette' : 'Palette (not used)',
                undefined,
                () => {
                    r.u8('Mark', undefined, { hex: true, note: 'Always 0x0C. It shows there’s a palette here.' });
                    for (let i = 0; i < 256; i++) r.color(`Color ${i}`, undefined, 'A color as red, green and blue, 0 to 255 each.', 3);
                    return '256 colors';
                },
                hasPalette
                    ? 'The picture’s 256 colors, in the file’s last 769 bytes. A pixel is a number in this list, counted from 0.'
                    : trueColor
                      ? 'A 24-bit picture has no use for one, but some programs (TS’s) write it anyway.'
                      : 'A picture with this few colors has them in its header.'
            );
        } else if (loneMarker) r.push(field('Palette mark', s, 1, '0x0C', 'It says a palette follows, but nothing does. A 24-bit picture needs none.'));

        return {
            title: 'Picture (PCX)',
            summary: [
                ['Size', `${width} × ${height}`],
                ['Colors', trueColor ? '24-bit' : n(2 ** depth)],
                ...(trueColor ? [] : [['Palette', few ? few.from : hasPalette ? 'Included' : 'Missing'] as [string, string]]),
            ],
            fields: r.fields,
            preview: rgba
                ? { kind: 'picture', width, height, rgba }
                : { kind: 'images', frames: [{ width, height, pixels }], palette: few ? few.palette : hasPalette ? data.slice(paletteAt + 1) : undefined },
            warnings,
            end: paletteBlock ? data.length : loneMarker ? s + 1 : s,
        };
    },
};

export default parser;
