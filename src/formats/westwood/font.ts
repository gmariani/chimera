import { laidOut, sharers, someOf } from '../../core/blocks';
import { Bytes, bytesLabel, field } from '../../core/bytes';
import { FieldReader, n } from '../../core/field-reader';
import { Listed } from '../../core/listed';
import type { Field, FormatParser, IndexedImage } from '../../core/types';

/**
 * TD/RA fonts. A header of block offsets, then: an info block (character count,
 * largest height and width), each character's data offset, its width, its
 * vertical offset and height, and the pixels at 4 bits each, two to a byte,
 * left pixel in the low nibble. Color 0 is transparent; the game maps 1–15
 * onto whatever colors it's printing in.
 *
 * Tiberian Sun's own fonts (8point.fnt) use the same blocks, but mark the
 * header 2, 0 instead of 0, 5, store a byte per pixel, and count each
 * character's offset from the data block.
 *
 * See https://moddingwiki.shikadi.net/wiki/Westwood_Font_Format_v3 and
 * https://moddingwiki.shikadi.net/wiki/Westwood_Font_Format_v4. The fields'
 * terms are the first's; the second, from Renegade's code, names the same ones
 * differently.
 */

/** A character's number, and what it looks like when it's one everyone has. */
const charName = (c: number) => `Character ${c}${c > 32 && c < 127 ? ` “${String.fromCharCode(c)}”` : c === 32 ? ' (space)' : ''}`;

/** 15 shades of white for the font's colors, so the preview reads as text. */
function fontPalette(): Uint8Array {
    const palette = new Uint8Array(768);
    for (let i = 1; i < 16; i++) palette.fill(Math.round(80 + (175 * i) / 15), i * 3, i * 3 + 3);
    return palette;
}

const parser: FormatParser = {
    parse(data) {
        const b = new Bytes(data);
        const info = b.u16(4);
        const offsetBlock = b.u16(6);
        const widthBlock = b.u16(8);
        const dataBlock = b.u16(10);
        const heightBlock = b.u16(12);
        // A place, 2 bytes, for each character, up to where the widths start.
        const count = (widthBlock - offsetBlock) >> 1;
        if (count < 1) throw new Error('This isn’t a font: its table of widths should come after the one saying where each character is, but starts before it.');
        const maxHeight = b.u8(info + 4);
        const maxWidth = b.u8(info + 5);
        const eightBit = b.u8(2) === 2;
        const warnings: string[] = [];

        const frames: IndexedImage[] = [];
        const places: number[] = [];
        const sizes: [width: number, rows: number, length: number][] = [];
        for (let c = 0; c < count; c++) {
            // TS's offsets count from the data block; TD's and RA's from the start of the file.
            const at = (eightBit ? dataBlock : 0) + b.u16(offsetBlock + c * 2);
            const width = b.u8(widthBlock + c);
            const top = b.u8(heightBlock + c * 2);
            const rows = b.u8(heightBlock + c * 2 + 1);
            const stride = eightBit ? width : Math.ceil(width / 2);
            // Every glyph is drawn in a cell of the font's full size, so they line up as text does.
            const pixels = new Uint8Array(Math.max(width, 1) * maxHeight);
            for (let y = 0; y < rows && top + y < maxHeight; y++) {
                for (let x = 0; x < width; x++) {
                    const byte = b.u8(at + y * stride + (eightBit ? x : x >> 1));
                    pixels[(top + y) * Math.max(width, 1) + x] = eightBit ? byte : x & 1 ? byte >> 4 : byte & 0x0f;
                }
            }
            frames.push({ width: Math.max(width, 1), height: maxHeight, pixels });
            places.push(at);
            sizes.push([width, rows, stride * rows]);
        }

        const r = new FieldReader(data, 0);
        const place = (v: number) => `Byte ${n(v)}`;
        r.group(
            'Header',
            undefined,
            () => {
                r.u16('Size', 'Size', { show: bytesLabel, note: 'How long the whole file is.' });
                r.pick('Kind of font', 'CompMethod', 1, { 0: '4 bits per pixel (TD, RA)', 2: '8 bits per pixel (TS)' }, 'How the characters’ pixels are stored.');
                r.u8('Parts', 'NumBlks', { note: '5 in Tiberian Dawn and Red Alert, for the five places after this. 0 in Tiberian Sun.' });
                r.u16('Where the sizes are', 'InfoBlk', { show: place, note: 'From the start of the file, as all the places here are.' });
                r.u16('Where the places are', 'OffsetBlk', { show: place, note: 'The table saying where each character’s pixels are.' });
                r.u16('Where the widths are', 'WidthBlk', { show: place, note: 'The table of each character’s width.' });
                r.u16('Where the pixels are', 'DataBlk', {
                    show: place,
                    note: eightBit ? 'The characters’ places are counted from here.' : 'Where the first character’s pixels are. The game doesn’t need it.',
                });
                r.u16('Where the heights are', 'HeightBlk', { show: place, note: 'The table of each character’s height.' });
            },
            'What kind of font it is, and where each part of it starts.'
        );
        const i = new FieldReader(data, info);
        i.group(
            'Largest sizes',
            '_FontInfo',
            () => {
                if (eightBit) i.bytes('Unknown', 'huh', 4, 'Always 0, and the game doesn’t read it. Red Alert’s source names it “huh”.');
                else {
                    i.bytes('Unknown', 'Unknown', 3, 'Always 18, 16 and 0. The game doesn’t read them.');
                    i.u8('Last character', 'NrOfChars', { note: 'The number of the last character. The game doesn’t read it.' });
                }
                i.u8('Height', 'MaxHeight', { note: 'The tallest character’s height, which is a line’s height, in pixels.' });
                i.u8('Width', 'MaxWidth', { note: 'The widest character’s width, in pixels.' });
            },
            'How big the biggest characters are.'
        );
        const table = (name: string, at: number, size: number, note: string, each: (c: number) => Field): Field => {
            const list = new Listed('More characters');
            for (let c = 0; c < count; c++) list.add(each(c), () => []);
            return { ...field(name, at, count * size, `${n(count)} characters`, note), children: list.fields };
        };
        const blocks = [
            ...i.fields,
            table(
                'Where each character is',
                offsetBlock,
                2,
                `Where each character’s pixels start${eightBit ? ', stored as a count from where the pixels start' : ''}. Characters that look the same share one place.`,
                (c) => field(charName(c), offsetBlock + c * 2, 2, `Byte ${n(places[c])}`, 'Where its pixels start, from the start of the file.', undefined, b.u16(offsetBlock + c * 2))
            ),
            table('Widths', widthBlock, 1, 'How wide each character is.', (c) => field(charName(c), widthBlock + c, 1, sizes[c][0], 'Its width, in pixels.')),
            table('Heights', heightBlock, 2, 'How far down each character starts, and how tall it is.', (c) =>
                field(
                    charName(c),
                    heightBlock + c * 2,
                    2,
                    `${sizes[c][1]} tall, ${b.u8(heightBlock + c * 2)} down`,
                    'One byte for the empty rows above it, then one for the rows that are stored, in pixels.',
                    undefined,
                    `${b.u8(heightBlock + c * 2)} ${sizes[c][1]}`
                )
            ),
        ];
        // Characters that look the same share their pixels.
        const glyphs = new Listed(null);
        for (const [at, all] of sharers(places)) {
            const users = all.filter((c) => sizes[c][2] > 0);
            if (!users.length) continue;
            const first = users[0];
            const length = Math.max(...users.map((c) => sizes[c][2]));
            glyphs.add(
                field(
                    `${charName(first)}: pixels`,
                    at,
                    length,
                    `${sizes[first][0]} × ${sizes[first][1]}`,
                    `What it looks like, row by row, ${eightBit ? 'a byte per pixel' : 'two pixels per byte, the left one in the low half'}.${users.length > 1 ? ` Also used by character${users.length > 2 ? 's' : ''} ${someOf(users.slice(1))}.` : ''}`
                ),
                () => []
            );
        }
        blocks.push(...glyphs.fields);

        return {
            title: 'Font',
            summary: [
                ['Characters', String(count)],
                ['Largest', `${maxWidth} × ${maxHeight}`],
                ['Colors', eightBit ? '8-bit (Tiberian Sun)' : '4-bit: 15 shades plus transparent'],
            ],
            fields: [...r.fields, ...laidOut(data, blocks, r.at, data.length)],
            // TS's 8-bit glyphs are in the game palette's colors.
            preview: { kind: 'images', frames, palette: frames.some((f) => f.pixels.some((p) => p > 15)) ? undefined : fontPalette(), transparentIndex: 0 },
            warnings,
        };
    },
};

export default parser;
