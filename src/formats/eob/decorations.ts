import { Budget, FieldReader, plural } from '../../core/field-reader';
import type { FormatParser, TableRow } from '../../core/types';
import { within } from './common';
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
        const warnings: string[] = [];
        let outside = 0;
        for (let d = 0; d < counts.decorations; d++) {
            const at = 2 + d * DECORATION;
            const [next, flags] = [data[at + 10], data[at + 11]];
            const shown = data.subarray(at, at + 10).filter((v) => v !== 0xff).length;
            rows.push({ group: 'Decoration', cells: { number: String(d), places: String(shown), next: next ? String(next) : '', mirrored: flags & 1 ? 'yes' : '' } });
        }
        for (let i = 0; i < counts.rectangles; i++) {
            const [x, y, w, h] = [0, 2, 4, 6].map((o) => view.getUint16(counts.rectanglesAt + 2 + i * 8 + o, true));
            if ((x + w) * 8 > 320 || y + h > 200) outside++;
        }
        const r = new FieldReader(data, 0);
        const budget = new Budget();
        /** The same number for each of the 10 places. */
        const each = (name: string, term: string, read: (place: string, term: string) => void, note: string) =>
            r.group(
                name,
                term,
                () => {
                    const at = r.at;
                    PLACES.forEach((place, p) => read(`On ${place}`, `${term}[${p}]`));
                    const wide = r.at - at === 20;
                    return Array.from({ length: 10 }, (_, p) => (wide ? view.getInt16(at + p * 2, true) : data[at + p] === 0xff ? '–' : data[at + p])).join(' ');
                },
                note
            );
        r.u16('Number of decorations', 'nbrDecorations', { note: 'How many decorations follow, 52 bytes each.' });
        r.group(
            'Decorations',
            'decorations',
            () => {
                for (let d = 0; d < counts.decorations; d++) {
                    const more = within(r, budget, counts.rectanglesAt, plural(counts.decorations - d, 'decoration'), () =>
                        r.group(
                            `Decoration ${d}`,
                            `decorations[${d}]`,
                            () => {
                                const shown = [...data.subarray(r.at, r.at + 10)].filter((v) => v !== 0xff).length;
                                each(
                                    'Rectangles',
                                    'rectangleIndices',
                                    (place, term) =>
                                        r.u8(place, term, {
                                            show: (v) => (v === 0xff ? 'not drawn (255)' : `rectangle ${v}`),
                                            note: 'Which of the rectangles below is drawn when the decoration is at this place in view, counted from 0. 255 draws nothing.',
                                        }),
                                    'What’s drawn at each of the 10 places in view a decoration can be: nearer places use bigger pictures of the same thing.'
                                );
                                const next = r.u8('Drawn with it', 'linkToNextDecoration', {
                                    show: (v) => (v ? `decoration ${v}` : 'nothing (0)'),
                                    note: 'Another decoration drawn at the same time, for one made of several parts.',
                                });
                                r.bits(
                                    'Flags',
                                    'flags',
                                    1,
                                    [
                                        [
                                            0,
                                            1,
                                            'Mirrored too',
                                            undefined,
                                            'On a wall that’s straight ahead, it’s drawn a second time as in a mirror. This saves keeping the right half of something symmetric.',
                                        ],
                                    ],
                                    'How it’s drawn.'
                                );
                                const position = (way: string) => ({
                                    show: (v: number) => plural(v, 'pixel'),
                                    note: `Where its rectangle goes at this place in view: how far ${way} of the view, which is 176 × 120. It isn’t used when nothing’s drawn here.`,
                                });
                                each(
                                    'Positions, across',
                                    'xCoords',
                                    (place, term) => r.i16(place, term, position('from the left')),
                                    'Where the rectangle goes on the screen at each of the 10 places: how far across.'
                                );
                                each(
                                    'Positions, down',
                                    'yCoords',
                                    (place, term) => r.i16(place, term, position('from the top')),
                                    'Where the rectangle goes on the screen at each of the 10 places: how far down.'
                                );
                                return `drawn at ${shown} of 10 places${next ? `, with ${next}` : ''}`;
                            },
                            'Something drawn over a wall or on the floor, such as a lever, a plaque or a pit. The level’s .INF says which of its walls have it, by this number.'
                        )
                    );
                    if (!more) break;
                }
                return plural(counts.decorations, 'decoration');
            },
            'Every decoration this kind of dungeon has.'
        );
        r.u16('Number of rectangles', 'nbrDecorationRectangles', { note: 'How many rectangles follow, 8 bytes each.' });
        r.group(
            'Rectangles',
            'rectangles',
            () => {
                for (let i = 0; i < counts.rectangles; i++) {
                    const more = within(r, budget, data.length, plural(counts.rectangles - i, 'rectangle'), () =>
                        r.group(
                            `Rectangle ${i}`,
                            `rectangles[${i}]`,
                            () => {
                                const eights = (v: number) => plural(v * 8, 'pixel');
                                const pixels = (v: number) => plural(v, 'pixel');
                                const x = r.u16('Left', 'x', { show: eights, note: 'How far across the picture it starts, stored as a number of 8-pixel steps: 2 is 16 pixels.' });
                                const y = r.u16('Top', 'y', { show: pixels, note: 'How far down the picture it starts.' });
                                const w = r.u16('Width', 'w', { show: eights, note: 'How wide it is, stored in 8-pixel steps too.' });
                                const h = r.u16('Height', 'h', { show: pixels, note: 'How tall it is.' });
                                return `${w * 8} × ${h} at (${x * 8}, ${y})`;
                            },
                            'A part to cut out of the decorations’ picture, a 320 × 200 CPS file that the level’s .INF names beside this one.'
                        )
                    );
                    if (!more) break;
                }
                return plural(counts.rectangles, 'rectangle');
            },
            'Where each piece is in the decorations’ picture.'
        );
        if (outside) warnings.push(`${outside} rectangle${outside === 1 ? ' reaches' : 's reach'} past the 320 × 200 picture they’re cut from.`);

        return {
            title: 'Decorations (Eye of the Beholder DAT)',
            summary: [
                ['Decorations', counts.decorations.toLocaleString('en-US')],
                ['Rectangles', counts.rectangles.toLocaleString('en-US')],
            ],
            fields: r.fields,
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
