import { field } from '../../core/bytes';
import type { FormatParser } from '../../core/types';
import { fplPalette } from './font-sniff';

/**
 * Dune 2000's font palette (FONTCOL.FPL, in its DATA): the colors of its colored font (FONTCOL.FNT). 256 colors of 4
 * bytes, blue, green, red and one unused (left over from memory in the game's: the game ignores it); the game uses the first 16, as the font's pixels are 0 to 15 (0 see-through,
 * 1 its black outline, the rest shades of red in the game's). 1,024 bytes.
 *
 * As OpenD2K found it in the game (docs/formats.md, from Graphlib_font_pal; GPL 3, facts only). Checked against the
 * game's.
 */

const parser: FormatParser = {
    parse(data) {
        const colors = fplPalette(data);
        if (!colors) throw new Error(`This isn’t a Dune 2000 font palette: it’s ${data.length.toLocaleString('en-US')} bytes, not 1,024.`);
        const hex = (i: number) => `#${[...colors.subarray(i * 3, i * 3 + 3)].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
        return {
            title: 'Font palette (Dune 2000 FONTCOL.FPL)',
            summary: [
                ['Colors', '256; the game uses the first 16'],
                ['First 16', Array.from({ length: 16 }, (_, i) => hex(i)).join(' ')],
            ],
            fields: [
                { name: 'Used by the font', offset: 0, length: 64, children: Array.from({ length: 16 }, (_, i) => field(`Color ${i}`, i * 4, 4, `${hex(i)}${i === 0 ? ' (see-through)' : ''}`)) },
                field('The rest', 64, 960, '240 colors the game doesn’t use'),
            ],
            preview: { kind: 'palette', colors },
            // The fourth bytes hold whatever was in memory when it was saved (some are letters): the game ignores them.
            warnings: [],
        };
    },
};

export default parser;
