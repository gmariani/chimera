import { field } from '../../core/bytes';
import type { Field, FormatParser, TableRow } from '../../core/types';
import { DECORATION, decorationCounts } from './sniff';

/**
 * Eye of the Beholder's decorations (BRICK.DAT, BLUE.DAT and the rest, one for each kind of dungeon): what's drawn over
 * a wall or the floor (levers, plaques, niches, pits) at each of the 10 places in view a decoration can be. Each
 * decoration names, for each place, a rectangle of the decorations' picture (the CPS the level's .INF names with it) and
 * where on the screen it goes; one can go on to another, to be drawn with it. The rectangles follow, in units of 8
 * pixels across and 1 down.
 * See https://moddingwiki.shikadi.net/wiki/Eye_of_the_Beholder_Decorations_Format.
 */

/**
 * The 10 places in view, as the wiki numbers them (its table of which wall in view takes which): the party's own cell,
 * the wall ahead and those 1 and 2 cells beyond it, the wall beside the party and those beside the cells 1, 2 and 3
 * ahead, and two a cell farther out to the side.
 */
const PLACES = [
    'the party’s own cell',
    'the wall ahead',
    'the wall a cell beyond',
    'the wall 2 cells beyond',
    'beside the party',
    'beside, a cell ahead',
    'beside, 2 cells ahead',
    'beside, 3 cells ahead',
    'a cell over, 2 cells ahead',
    'a cell over, 3 cells ahead',
];

const parser: FormatParser = {
    parse(data) {
        const counts = decorationCounts(data);
        if (!counts)
            throw new Error(
                'This isn’t Eye of the Beholder’s decorations (DAT): its two counts, of 52-byte decorations and 8-byte rectangles, have to make up the file and its rectangle numbers be in range.'
            );
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const rows: TableRow[] = [];
        const decorations: Field[] = Array.from({ length: counts.decorations }, (_, d) => {
            const at = 2 + d * DECORATION;
            const next = data[at + 10];
            const flags = data[at + 11];
            const places = Array.from({ length: 10 }, (_, p) => ({ rect: data[at + p], x: view.getInt16(at + 12 + p * 2, true), y: view.getInt16(at + 32 + p * 2, true) }));
            const shown = places.map((p, i) => ({ ...p, i })).filter((p) => p.rect !== 0xff);
            rows.push({ group: 'Decoration', cells: { number: String(d), places: String(shown.length), next: next ? String(next) : '', mirrored: flags & 1 ? 'yes' : '' } });
            return {
                name: `Decoration ${d}`,
                offset: at,
                length: DECORATION,
                value: `${shown.length} of 10 places${next ? `, then ${next}` : ''}`,
                children: [
                    {
                        name: 'Rectangles',
                        offset: at,
                        length: 10,
                        value: places.map((p) => (p.rect === 0xff ? '–' : p.rect)).join(' '),
                        note: 'For each of the 10 places in view, a rectangle below (0xFF: not drawn there).',
                    },
                    field('Then', at + 10, 1, next || 'nothing', 'Another decoration drawn with it (0: none).'),
                    field(
                        'Flags',
                        at + 11,
                        1,
                        `0x${flags.toString(16).padStart(2, '0')}`,
                        flags & 1 ? 'Bit 0: on a wall in front, drawn mirrored too (the right half of something symmetric).' : 'Bit 0, unset: not mirrored.'
                    ),
                    { name: 'Across', offset: at + 12, length: 20, value: places.map((p) => p.x).join(' '), note: 'Where each place’s rectangle goes on the 176-pixel-wide view.' },
                    { name: 'Down', offset: at + 32, length: 20, value: places.map((p) => p.y).join(' ') },
                ],
                note: shown.map((p) => `${PLACES[p.i]}: rectangle ${p.rect} at (${p.x}, ${p.y})`).join('; ') || undefined,
            };
        });
        const rectangles: Field[] = Array.from({ length: counts.rectangles }, (_, r) => {
            const at = counts.rectanglesAt + 2 + r * 8;
            const [x, y, w, h] = [0, 2, 4, 6].map((o) => view.getUint16(at + o, true));
            return field(`Rectangle ${r}`, at, 8, `${w * 8} × ${h} at (${x * 8}, ${y})`, 'Across and its width in 8s of pixels, down and its height in pixels, in the decorations’ picture.');
        });
        const warnings: string[] = [];
        const outside = rectangles.filter((_, r) => {
            const at = counts.rectanglesAt + 2 + r * 8;
            return (view.getUint16(at, true) + view.getUint16(at + 4, true)) * 8 > 320 || view.getUint16(at + 2, true) + view.getUint16(at + 6, true) > 200;
        }).length;
        if (outside) warnings.push(`${outside} rectangle${outside === 1 ? ' reaches' : 's reach'} past the 320 × 200 picture they’re cut from.`);

        return {
            title: 'Decorations (Eye of the Beholder DAT)',
            summary: [
                ['Decorations', counts.decorations.toLocaleString('en-US')],
                ['Rectangles', counts.rectangles.toLocaleString('en-US')],
            ],
            fields: [
                field('Number of decorations', 0, 2, counts.decorations),
                { name: 'Decorations', offset: 2, length: counts.decorations * DECORATION, children: decorations },
                field('Number of rectangles', counts.rectanglesAt, 2, counts.rectangles),
                { name: 'Rectangles', offset: counts.rectanglesAt + 2, length: counts.rectangles * 8, children: rectangles },
            ],
            preview: {
                kind: 'table',
                columns: [
                    { key: 'number', label: 'Decoration', numeric: true },
                    { key: 'places', label: 'Places shown', numeric: true },
                    { key: 'next', label: 'Then', numeric: true },
                    { key: 'mirrored', label: 'Mirrored' },
                ],
                groups: ['Decoration'],
                rows,
            },
            end: data.length,
            warnings,
        };
    },
};

export default parser;
