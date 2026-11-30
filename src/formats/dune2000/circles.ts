import { field } from '../../core/bytes';
import type { FormatParser, IndexedImage } from '../../core/types';

/**
 * Dune 2000's sight circles (CIRCLES.BIN, in its DATA\BIN): which cells around a unit it sees, for each sight radius 0
 * to 7: a square (2r + 1) cells across, a byte a cell, 0 inside the circle and 0xFF outside. 680 bytes.
 *
 * As OpenD2K reads it (src/game/shroud.cpp, GPL 3; facts only), which also uses the masks for the community patch's
 * spice bloom event. Checked against the game's.
 */

const parser: FormatParser = {
    parse(data) {
        if (data.length !== 680) throw new Error(`This isn’t Dune 2000’s CIRCLES.BIN: it’s ${data.length} bytes, not 680.`);
        const warnings: string[] = [];
        const frames: IndexedImage[] = [];
        const fields = [];
        let at = 0;
        let odd = 0;
        for (let r = 0; r < 8; r++) {
            const n = 2 * r + 1;
            const cells = data.subarray(at, at + n * n);
            odd += cells.filter((v) => v !== 0 && v !== 0xff).length;
            // 1 (light) inside, 2 (dark) outside.
            frames.push({ width: n, height: n, pixels: Uint8Array.from(cells, (v) => (v === 0 ? 1 : 2)) });
            const inside = cells.filter((v) => v === 0).length;
            fields.push(field(`Radius ${r}`, at, n * n, `${n} × ${n}, ${inside} cells inside`));
            at += n * n;
        }
        if (odd) warnings.push(`${odd} of its cells are neither 0 (inside) nor 0xFF (outside).`);
        const palette = new Uint8Array(768);
        palette.set([0, 0, 0, 240, 230, 200, 40, 50, 70]);
        return {
            title: 'Sight circles (Dune 2000 CIRCLES.BIN)',
            summary: [['Radii', '0 to 7']],
            fields,
            preview: { kind: 'images', frames, palette },
            warnings,
        };
    },
};

export default parser;
