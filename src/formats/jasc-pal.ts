import { field } from '../core/bytes';
import type { FormatParser } from '../core/types';
import { readJascPalette } from './jasc-pal-sniff';

/**
 * Paint Shop Pro's palettes (JASC-PAL, from Jasc Software's Paint Shop Pro, 1990s on): a text file, "JASC-PAL", the
 * version ("0100"), how many colors, then a line of red, green and blue, 0 to 255, for each. Dune 2000's setup
 * has one (PAL.PAL: not the game's PALETTE.BIN, whose colors it shares none of); many tools still write them.
 *
 * As the files have it: Jasc never published a description, and the layout is plain to read.
 */

/** A line's color, or the line itself when it isn't one. */
function colorWords(line: string): string {
    const rgb = line.trim().split(/\s+/).map(Number);
    if (rgb.length !== 3 || rgb.some((v) => !(v >= 0 && v <= 255))) return line.trim();
    return `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')} (red ${rgb[0]}, green ${rgb[1]}, blue ${rgb[2]})`;
}

const parser: FormatParser = {
    parse(data) {
        const p = readJascPalette(data);
        if (!p) throw new Error('This isn’t a JASC palette: it doesn’t start with “JASC-PAL” and “0100”, or its color count isn’t a number.');
        const colors = new Uint8Array(768);
        colors.set(p.colors.subarray(0, 768));
        const shown = Math.min(p.count, 256, p.lines.length - 3);
        return {
            title: 'Palette (JASC, Paint Shop Pro)',
            summary: [
                ['Colors', String(p.count)],
                ['Depth', '8 bits per channel'],
            ],
            fields: [
                field('Signature', p.lines[0].at, p.lines[0].length, 'JASC-PAL', 'Marks the file as a palette of Paint Shop Pro’s.'),
                field('Version', p.lines[1].at, p.lines[1].length, p.lines[1].text.trim(), 'The version of the format: always 0100, for 1.0.'),
                field('Color count', p.lines[2].at, p.lines[2].length, p.count, 'How many lines of colors follow.'),
                {
                    name: 'Colors',
                    offset: p.lines[3]?.at ?? p.end,
                    length: p.end - (p.lines[3]?.at ?? p.end),
                    value: `${shown} colors`,
                    note: 'The colors, one on each line. A picture’s pixel is a number in this list, counted from 0.',
                    children: p.lines
                        .slice(3)
                        .map((l, i) => field(`Color ${i}`, l.at, l.length, colorWords(l.text), 'A color as red, green and blue, 0 to 255 each, written as text.', undefined, l.text.trim())),
                },
            ],
            preview: { kind: 'palette', colors },
            end: p.end,
            warnings: p.problems.map((x) => `${x[0].toUpperCase()}${x.slice(1)}.`),
        };
    },
};

export default parser;
