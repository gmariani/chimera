import { Bytes, field } from '../../core/bytes';
import { Listed } from '../../core/listed';
import type { FormatParser } from '../../core/types';
import { VQP_TABLE } from './sniff';

/**
 * VQA palette blending tables (.vqp), one per movie in RA. To play a 320-wide
 * movie at 640 wide, the game fills each gap between two pixels with the
 * palette color closest to their average; these tables hold the answers.
 * Each is triangular: the color for (a, b) is the same as for (b, a), so only
 * a ≥ b is stored, row by row.
 *
 * Worked out from RA's .vqp files, with no description of the format to go on:
 * each is exactly the triangle of a 256-color table. The code in the source
 * Electronic Arts released reads the full 256 × 256 table (INTERPAL.CPP; see
 * blend-table.ts), not this one.
 */
const parser: FormatParser = {
    parse(data) {
        const count = new Bytes(data).u32(0);
        const tables = Array.from({ length: count }, (_, i) => 4 + i * VQP_TABLE);

        // The first table as a picture: (a, b) on a 256 × 256 grid, mirrored across the diagonal.
        const pixels = new Uint8Array(256 * 256);
        let at = 4;
        for (let a = 0; a < 256; a++) {
            for (let b = 0; b <= a; b++) {
                pixels[a * 256 + b] = data[at];
                pixels[b * 256 + a] = data[at++];
            }
        }

        const list = new Listed('More tables');
        tables.forEach((offset, i) =>
            list.add(
                field(`Table ${i + 1}`, offset, VQP_TABLE, '256 rows', 'The color halfway between each two colors of one palette. A pair is stored once, so each row is one longer than the last.'),
                () =>
                    Array.from({ length: 256 }, (_, a) =>
                        field(`Color ${a}`, offset + (a * (a + 1)) / 2, a + 1, a ? `With colors 0 to ${a}` : 'With itself', `The color to draw between color ${a} and each of these, one byte each.`)
                    )
            )
        );
        return {
            title: 'Palette blending tables (VQP)',
            summary: [
                ['Tables', String(count)],
                ['Each', '256 × 256 color pairs, stored as a triangle'],
            ],
            fields: [field('Tables', 0, 4, count, 'How many tables there are: one for each palette the movie uses.'), ...list.fields],
            preview: { kind: 'images', frames: [{ width: 256, height: 256, pixels }] },
            warnings: [],
        };
    },
};

export default parser;
