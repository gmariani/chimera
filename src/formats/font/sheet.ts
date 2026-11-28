import { pixelBuffer } from '../../core/limits';
import { maxOf, minOf } from '../../core/math';
import type { Preview } from '../../core/types';
import { Raster, type PathCommand } from './raster';

/** Glyphs drawn on the sheet, at most. */
const MAX_GLYPHS = 512;
const CELL = 48;
const COLUMNS = 16;

/** A sheet of a font's glyphs, each in its cell, `ascender` to `descender` filling it; failures are said in `warnings`. */
export function glyphSheet(outline: (g: number) => PathCommand[], glyphCount: number, ascender: number, descender: number, warnings: string[]): { title: string; preview: Preview } {
    const shown = Math.min(glyphCount, MAX_GLYPHS);
    const rows = Math.ceil(shown / COLUMNS);
    const width = COLUMNS * CELL;
    const height = rows * CELL;
    const rgba = pixelBuffer(width, height, 4).fill(255);
    const scale = (CELL - 10) / Math.max(1, ascender - descender);
    let failed = 0;
    for (let g = 0; g < shown; g++) {
        const cx = (g % COLUMNS) * CELL;
        const cy = Math.floor(g / COLUMNS) * CELL;
        // Each cell's edge, in light gray.
        for (let k = 0; k < CELL; k++) {
            rgba.set([220, 220, 220], ((cy + k) * width + cx) * 4);
            rgba.set([220, 220, 220], (cy * width + cx + k) * 4);
        }
        let path: PathCommand[];
        try {
            path = outline(g);
        } catch {
            failed++;
            continue;
        }
        // Centered across by the outline's extent; the baseline where the ascender puts it.
        const xs = path.flatMap((c) => (c[0] === 'Z' ? [] : (c.filter((_, k) => k % 2 === 1) as number[])));
        const left = xs.length ? minOf(xs) : 0;
        const right = xs.length ? maxOf(xs) : 0;
        const raster = new Raster(CELL, CELL);
        raster.fill(path, scale, CELL / 2 - ((left + right) / 2) * scale, 5 + ascender * scale);
        const cover = raster.coverage();
        for (let k = 0; k < cover.length; k++) {
            if (!cover[k]) continue;
            const o = ((cy + Math.floor(k / CELL)) * width + cx + (k % CELL)) * 4;
            const v = 255 - cover[k];
            rgba[o] = rgba[o + 1] = rgba[o + 2] = Math.min(rgba[o], v);
        }
    }
    if (failed) warnings.push(`${failed} glyph${failed === 1 ? '' : 's'} couldn't be drawn.`);
    return { title: `Glyphs${glyphCount > shown ? ` (the first ${shown} of ${glyphCount})` : ''}`, preview: { kind: 'picture', width, height, rgba } };
}
