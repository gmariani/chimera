import { field } from '../../core/bytes';
import type { Field, FormatParser, Link } from '../../core/types';
import { expandPalette } from '../westwood/vga';

/**
 * Dune 2000's shading tables (PALETTE.RES, in its DATA): tables of 256 bytes, each giving for every color of the game's
 * palette (PALETTE.BIN) the color to draw in its place, for drawing in 8-bit color what 16-bit color does by arithmetic.
 * The game's has 577. Drawn here a table a row, through PALETTE.BIN.
 *
 * Worked out here, from the file: no description has been published (OpenD2K lists it as not yet decoded). Through
 * PALETTE.BIN, tables 0 to 31 fade each color toward black in 32 steps (color × (32 − t) / 32), 32 to 63 toward white
 * (color + (255 − color) × t / 32), 64 + c blends each color half and half with palette color c, 320 + c adds palette
 * color c to it, and 576 halves it: each to within about 15 levels, as close as the nearest of 256 colors can come.
 * What the game uses each for isn't known; the reader says only what each does.
 */

/** What each part of the game's tables does, as measured. */
function role(t: number): string {
    if (t === 0) return 'leaves every color as it is';
    if (t < 32) return `fades toward black, ${t} of 32`;
    if (t === 32) return 'fades toward white, 0 of 32 (leaves every color as it is)';
    if (t < 64) return `fades toward white, ${t - 32} of 32`;
    if (t < 320) return `blends half and half with color ${t - 64}`;
    if (t < 576) return `adds color ${t - 320}`;
    if (t === 576) return 'halves each color';
    return 'past the game’s 577';
}

const sentence = (s: string) => s[0].toUpperCase() + s.slice(1);
const TABLE_NOTE = 'A byte for each of the palette’s 256 colors, in order: the number of the color to draw in its place.';

/** A table, with what it turns each color into. */
function table(data: Uint8Array, t: number, named: boolean): Field {
    const whole = field(`Table ${t}`, t * 256, 256, sentence(role(t)), named ? TABLE_NOTE : `${TABLE_NOTE} They aren’t shown one by one: there are too many.`);
    if (!named) return whole;
    const children = Array.from({ length: 256 }, (_, c) => {
        const to = data[t * 256 + c];
        return field(`Color ${c}`, t * 256 + c, 1, to === c ? `${c}: kept` : `Color ${to}`, `What’s drawn in place of color ${c}.`, undefined, to);
    });
    return { ...whole, children };
}

/** How many tables of each kind are shown color by color: every step of the fades, and the first of the 512 that blend or add. */
const MOST_NAMED = 45;

const parser: FormatParser = {
    parse(data, context) {
        if (data.length < 256 || data.length % 256) throw new Error(`This isn’t Dune 2000’s PALETTE.RES: it’s ${data.length.toLocaleString('en-US')} bytes, not a whole number of 256-byte tables.`);
        for (let i = 0; i < 256; i++) if (data[i] !== i) throw new Error('This isn’t Dune 2000’s PALETTE.RES: its first table doesn’t leave each color as it is.');
        const count = data.length / 256;
        const links: Link[] = [];
        const paletteFile = context.find?.('PALETTE.BIN').find((c) => c.data.length === 768);
        if (context.find) links.push({ name: 'PALETTE.BIN', role: 'The game’s palette', source: paletteFile?.source });
        const warnings: string[] = [];
        const fields: Field[] = [];
        const groups: [number, number, string, string][] = [
            [0, 32, 'Fading toward black', 'Each table is a step darker than the last, for shadows and for fading out.'],
            [32, 64, 'Fading toward white', 'Each table is a step lighter than the last.'],
            [64, 320, 'Blending with each color', 'A table for each color of the palette: what every color looks like seen half through that one.'],
            [320, 576, 'Adding each color', 'A table for each color of the palette: what every color turns into with that one’s light added to it.'],
            [576, 577, 'Halving', 'Every color at half its brightness.'],
            [577, Infinity, 'More tables', 'Past the 577 in the game’s own file.'],
        ];
        for (const [from, to, name, note] of groups) {
            if (from >= count) break;
            const end = Math.min(to, count);
            // Named one by one as far as the game's own go; what's past them isn't known, and could be millions.
            const children = from < 577 ? Array.from({ length: end - from }, (_, k) => table(data, from + k, k < MOST_NAMED)) : undefined;
            fields.push({ ...field(name, from * 256, (end - from) * 256, end - from === 1 ? `Table ${from}` : `Tables ${from}–${end - 1}`, note), children });
        }
        return {
            title: 'Shading tables (Dune 2000 PALETTE.RES)',
            summary: [['Tables', `${count.toLocaleString('en-US')}, each a color for each of the 256${count === 577 ? '' : ': the game’s has 577, and what each does is known only for those'}`]],
            fields,
            // Each table a row of 256 color indexes: through the palette, what it does to every color at once.
            preview: { kind: 'images', frames: [{ width: 256, height: count, pixels: data.slice() }], ...(paletteFile ? { palette: expandPalette(paletteFile.data) } : {}) },
            links,
            wanted: context.find && !paletteFile ? 'Open PALETTE.BIN (in DATA\\BIN) as well, to see the tables in the game’s colors.' : undefined,
            warnings,
        };
    },
};

export default parser;
