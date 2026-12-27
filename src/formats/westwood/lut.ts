import { field } from '../../core/bytes';
import { FieldReader } from '../../core/field-reader';
import type { Field, FormatParser, IndexedImage } from '../../core/types';
import { VORTEX_SIZE } from './sniff';

/**
 * RA's chronal vortex, one frame per file: HOLE0000.LUT to HOLE0047.LUT, 16
 * frames each of growing, spinning and shrinking (VORTEX.CPP). For each of the
 * vortex's 64 × 64 pixels, three bytes: the x and y of the screen pixel to copy
 * from, and a shade (0 darkest, 15 unchanged) to darken it by.
 *
 * The layout is RA's own (VORTEX.CPP, in the source Electronic Arts released:
 * https://github.com/electronicarts/CnC_Remastered_Collection), and agrees with
 * ModdingWiki's page
 * (https://moddingwiki.shikadi.net/wiki/Command_%26_Conquer:_Red_Alert_Vortex_Lookup_Table).
 */

const SHADES = 16;
/** Own palette: a color per 8 × 8 block of a test grid for where pixels come from, then the shades as grays. */
const GRID = 8;
const SHADE_BASE = GRID * GRID;

function palette(): Uint8Array {
    const out = new Uint8Array(768);
    for (let y = 0; y < GRID; y++) {
        for (let x = 0; x < GRID; x++) {
            const check = (x + y) % 2 ? 1 : 0.7;
            out.set([((x * 255) / (GRID - 1)) * check, ((y * 255) / (GRID - 1)) * check, 160 * check], (y * GRID + x) * 3);
        }
    }
    // The game fades shade i toward black by (240 - 16i) / 256 (Build_Fading_Table).
    for (let i = 0; i < SHADES; i++) out.fill(Math.round(255 * (1 - (240 - 16 * i) / 256)), (SHADE_BASE + i) * 3, (SHADE_BASE + i + 1) * 3);
    return out;
}

const parser: FormatParser = {
    parse(data, context) {
        if (data.length !== VORTEX_SIZE * VORTEX_SIZE * 3) throw new Error(`A vortex frame is ${VORTEX_SIZE * VORTEX_SIZE * 3} bytes; this is ${data.length}.`);
        const size = VORTEX_SIZE * VORTEX_SIZE;
        const warp = new Uint8Array(size);
        const shade = new Uint8Array(size);
        for (let i = 0; i < size; i++) {
            const [x, y, s] = [data[i * 3], data[i * 3 + 1], data[i * 3 + 2]];
            warp[i] = Math.floor(y / GRID) * GRID + Math.floor(x / GRID);
            shade[i] = SHADE_BASE + Math.min(s, SHADES - 1);
        }
        const frames: IndexedImage[] = [warp, shade].map((pixels) => ({ width: VORTEX_SIZE, height: VORTEX_SIZE, pixels }));
        const number = context.name?.match(/(\d+)\.lut$/i);
        const frame = number ? Number(number[1]) : null;
        const stage = frame === null ? null : ['growing', 'spinning', 'shrinking'][Math.floor(frame / 16)];

        const row = VORTEX_SIZE * 3;
        const fields: Field[] = Array.from({ length: VORTEX_SIZE }, (_, y) => ({
            ...field(`Row ${y}`, y * row, row, `${VORTEX_SIZE} pixels`, 'One row of the vortex, from the left.'),
            children: Array.from({ length: VORTEX_SIZE }, (_, x) => {
                const at = y * row + x * 3;
                const r = new FieldReader(data, at);
                r.u8('Copied from, across', 'X', { note: 'Which pixel of the screen under the vortex shows here: how far from the left, 0 to 63.' });
                r.u8('Copied from, down', 'Y', { note: 'How far from the top, 0 to 63.' });
                r.u8('Brightness', 'B', { note: 'How bright it’s drawn: 0 is darkest, 15 as it is.' });
                const from = data[at] === x && data[at + 1] === y ? 'In place' : `From ${data[at]}, ${data[at + 1]}`;
                return { ...field(`Pixel ${x}, ${y}`, at, 3, `${from}, brightness ${data[at + 2]}`, 'One pixel: where on the screen it’s copied from, and how bright.'), children: r.fields };
            }),
        }));

        return {
            title: 'Chronal vortex frame (RA)',
            summary: [
                ['Size', `${VORTEX_SIZE} × ${VORTEX_SIZE} pixels`],
                ...(stage ? [['Frame', `${(frame! % 16) + 1} of 16, ${stage}`] as [string, string]] : []),
                ['Preview', 'A test grid pulled through the vortex, then its shading'],
            ],
            fields,
            preview: { kind: 'images', frames, palette: palette() },
            warnings: [],
        };
    },
};

export default parser;
