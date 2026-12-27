import { field } from '../../core/bytes';
import { FieldReader, plural } from '../../core/field-reader';
import type { FormatParser, IndexedImage } from '../../core/types';

/**
 * Dune 2000's sight circles (CIRCLES.BIN, in its DATA\BIN): which cells around a unit it sees, for each sight radius 0
 * to 7: a square (2r + 1) cells across, a byte per cell, 0 inside the circle and 0xFF outside. 680 bytes.
 *
 * As OpenD2K reads it (src/game/shroud.cpp, GPL 3; facts only), which also uses the masks for the community patch's
 * spice bloom event. Checked against the game's.
 */

const parser: FormatParser = {
    parse(data) {
        if (data.length !== 680) throw new Error(`This isn’t Dune 2000’s CIRCLES.BIN: it’s ${data.length} bytes, not 680.`);
        const warnings: string[] = [];
        const frames: IndexedImage[] = [];
        const r = new FieldReader(data, 0);
        let odd = 0;
        for (let radius = 0; radius < 8; radius++) {
            const n = 2 * radius + 1;
            const cells = data.subarray(r.at, r.at + n * n);
            odd += cells.filter((v) => v !== 0 && v !== 0xff).length;
            // 1 (light) inside, 2 (dark) outside.
            frames.push({ width: n, height: n, pixels: Uint8Array.from(cells, (v) => (v === 0 ? 1 : 2)) });
            const inside = cells.filter((v) => v === 0).length;
            r.group(
                `Radius ${radius}`,
                undefined,
                () => {
                    for (let y = 0; y < n; y++) {
                        const row = data.subarray(r.at, r.at + n);
                        r.push(
                            field(
                                `Row ${y}`,
                                r.at,
                                n,
                                Array.from(row, (v) => (v === 0 ? '#' : v === 0xff ? '.' : '?')).join(''),
                                'A byte per cell, from the left: # one it sees (0), a dot one it doesn’t (0xFF).'
                            )
                        );
                        r.at += n;
                    }
                    return `${n} × ${n} cells, ${plural(inside, 'cell')} inside`;
                },
                radius ? `Which cells are seen from the one in the middle, ${plural(radius, 'cell')} around it.` : 'Sees only the cell it’s on.'
            );
        }
        if (odd) warnings.push(`${odd} of its cells are neither 0 (inside) nor 0xFF (outside).`);
        const palette = new Uint8Array(768);
        palette.set([0, 0, 0, 240, 230, 200, 40, 50, 70]);
        return {
            title: 'Sight circles (Dune 2000 CIRCLES.BIN)',
            summary: [['Radii', '0 to 7']],
            fields: r.fields,
            preview: { kind: 'images', frames, palette },
            warnings,
        };
    },
};

export default parser;
