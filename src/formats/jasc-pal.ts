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
                field('Signature', p.lines[0].at, p.lines[0].length, 'JASC-PAL'),
                field('Version', p.lines[1].at, p.lines[1].length, p.lines[1].text.trim(), 'Always 0100.'),
                field('Color count', p.lines[2].at, p.lines[2].length, p.count),
                {
                    name: 'Colors',
                    offset: p.lines[3]?.at ?? p.end,
                    length: p.end - (p.lines[3]?.at ?? p.end),
                    value: `${shown} colors`,
                    children: p.lines.slice(3).map((l, i) => field(`Color ${i}`, l.at, l.length, l.text.trim())),
                },
            ],
            preview: { kind: 'palette', colors },
            end: p.end,
            warnings: p.problems.map((x) => `${x[0].toUpperCase()}${x.slice(1)}.`),
        };
    },
};

export default parser;
