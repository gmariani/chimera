import { FieldReader } from '../../core/field-reader';
import type { FormatParser } from '../../core/types';
import { fplPalette } from './font-sniff';

/**
 * Dune 2000's font palette (FONTCOL.FPL, in its DATA): the colors of its colored font (FONTCOL.FNT). 256 colors of 4
 * bytes: blue, green, red and one unused (left over from memory in the game's own file). The game uses the first 16, as
 * the font's pixels are 0 to 15 (0 see-through, 1 its black outline, the rest shades of red in the game's). 1,024 bytes.
 *
 * As OpenD2K found it in the game (docs/formats.md, from Graphlib_font_pal; GPL 3, facts only). Checked against the
 * game's.
 */

const parser: FormatParser = {
    parse(data) {
        const colors = fplPalette(data);
        if (!colors) throw new Error(`This isn’t a Dune 2000 font palette: it’s ${data.length.toLocaleString('en-US')} bytes, not 1,024.`);
        const hex = (i: number) => `#${[...colors.subarray(i * 3, i * 3 + 3)].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
        const r = new FieldReader(data, 0);
        const color = (i: number) =>
            r.group(
                `Color ${i}`,
                undefined,
                () => {
                    r.u8('Blue', undefined, { note: 'How much blue, from 0 to 255.' });
                    r.u8('Green', undefined, { note: 'How much green, from 0 to 255.' });
                    r.u8('Red', undefined, { note: 'How much red, from 0 to 255.' });
                    r.u8('Unused', undefined, { note: 'The game ignores it. In its own file it’s whatever was in memory when the palette was saved.' });
                    return `${hex(i)}${i === 0 ? ' (see-through)' : ''}`;
                },
                i === 0
                    ? 'The font’s pixels of 0 aren’t drawn, so this color is never seen.'
                    : i === 1
                      ? 'The outline around each letter.'
                      : i < 16
                        ? 'A color of the font’s letters.'
                        : 'The font’s pixels stop at 15, so the game never uses it.'
            );
        r.group(
            'Used by the font',
            undefined,
            () => {
                for (let i = 0; i < 16; i++) color(i);
                return '16 colors';
            },
            'The colors of FONTCOL.FNT, whose pixels are numbers from 0 to 15.'
        );
        r.group(
            'The rest',
            undefined,
            () => {
                for (let i = 16; i < 256; i++) color(i);
                return '240 colors';
            },
            'A palette has room for 256 colors. The game doesn’t use these.'
        );
        return {
            title: 'Font palette (Dune 2000 FONTCOL.FPL)',
            summary: [
                ['Colors', '256; the game uses the first 16'],
                ['First 16', Array.from({ length: 16 }, (_, i) => hex(i)).join(' ')],
            ],
            fields: r.fields,
            preview: { kind: 'palette', colors },
            // The fourth bytes hold whatever was in memory when it was saved (some are letters): the game ignores them.
            warnings: [],
        };
    },
};

export default parser;
