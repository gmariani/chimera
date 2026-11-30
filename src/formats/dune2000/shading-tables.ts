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
        const groups: [number, number, string][] = [
            [0, 32, 'Fading toward black'],
            [32, 64, 'Fading toward white'],
            [64, 320, 'Blending with each color'],
            [320, 576, 'Adding each color'],
            [576, 577, 'Halving'],
        ];
        for (const [from, to, name] of groups) {
            if (from >= count) break;
            const end = Math.min(to, count);
            fields.push({
                name,
                offset: from * 256,
                length: (end - from) * 256,
                value: `tables ${from}–${end - 1}`,
                children: Array.from({ length: end - from }, (_, k) => field(`Table ${from + k}`, (from + k) * 256, 256, role(from + k))),
            });
        }
        if (count > 577) fields.push(field('More tables', 577 * 256, (count - 577) * 256, `${count - 577} tables`));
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
