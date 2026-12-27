import { Bytes, field } from '../../core/bytes';
import { FieldReader, n } from '../../core/field-reader';
import { Listed } from '../../core/listed';
import type { FormatParser } from '../../core/types';
import { checkCount } from '../../core/limits';
import { swatches } from './mrf';
import { paletteField } from './vga';

/**
 * TS and RA2's voxel lighting tables (voxels.vpl). The games light each voxel
 * by how its normal faces the light, as one of a number of levels (32), and
 * each level is a table: for every palette color, the color to draw instead.
 * A header (the range of colors that take the owner's color, the number of
 * levels), a palette, then the tables, darkest first.
 *
 * The layout is as ModEnc's page gives it
 * (https://modenc.renegadeprojects.com/VPL), checked against TS's voxels.vpl,
 * whose 8,976 bytes are exactly the header, the palette and 32 tables.
 */

const parser: FormatParser = {
    parse(data) {
        const b = new Bytes(data);
        const [start, end, sections] = [b.u32(0), b.u32(4), b.u32(8)];
        checkCount(sections, 256, data.length - 784, 'The number of lighting tables');
        const tables = Array.from({ length: sections }, (_, i) => data.subarray(784 + i * 256, 784 + (i + 1) * 256));
        // The palette is 6-bit in some files and 8-bit in others.
        const raw = data.subarray(16, 784);
        const sixBit = raw.every((v) => v < 64);
        const palette = sixBit ? raw.map((v) => (v << 2) | (v >> 4)) : raw;
        const r = new FieldReader(data, 0);
        r.group(
            'Header',
            undefined,
            () => {
                r.u32('First owner’s color', undefined, { note: 'The palette’s first color that’s swapped for the owner’s.' });
                r.u32('Last owner’s color', undefined, { note: 'The last one.' });
                r.u32('Lighting levels', undefined, { note: 'How many tables there are. Tiberian Sun uses only the first 16 of the 32.' });
                r.u32('Unknown', undefined, { hex: true, note: 'It isn’t known to mean anything.' });
            },
            'Which colors are the owner’s, and how many levels of light there are.'
        );
        const levels = new Listed('More levels');
        tables.forEach((t, i) =>
            levels.add(
                field(
                    `Level ${i}`,
                    784 + i * 256,
                    256,
                    '256 colors',
                    `What each color turns into ${i ? (i === sections - 1 ? 'in full light' : 'at this level of light') : 'facing right away from the light'}.`
                ),
                () => Array.from(t, (v, c) => field(`Color ${c}`, 784 + i * 256 + c, 1, v === c ? `${c}: kept` : v, `What color ${c} is drawn as.`, undefined, v))
            )
        );
        return {
            title: 'Voxel lighting tables (VPL)',
            summary: [
                ['Lighting levels', String(sections)],
                ["Owner's colors", `${start}–${end}`],
                ['Preview', 'Each level applied to the palette, darkest first'],
            ],
            fields: [
                ...r.fields,
                paletteField(data, 16, 256, 'Palette', undefined, 'The colors the tables were made from. The game doesn’t read it: it draws with its own palette for units.', !sixBit),
                {
                    ...field(
                        'Lighting levels',
                        784,
                        sections * 256,
                        `${n(sections)} tables of 256 colors`,
                        'What each color looks like at each level of light, from facing away from it to facing it.'
                    ),
                    children: levels.fields,
                },
            ],
            preview: { kind: 'images', frames: tables.map(swatches), palette },
            warnings: [],
        };
    },
};

export default parser;
