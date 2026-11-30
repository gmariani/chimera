import { field } from '../../core/bytes';
import type { FormatParser, TableRow } from '../../core/types';
import { uiColours } from './tables-sniff';

/**
 * Dune 2000's menu colors (COLOURS.UIB, in its UI_DATA): the colors its screen layouts (.UIL) name, as in “Red // hi”.
 * A 32-bit count, then each color's name (a 16-bit length, the name and a NUL) and its value as 0x00RRGGBB.
 *
 * As OpenD2K reads it (src/formats/uil.hpp, GPL 3; facts only). Checked against the game's.
 */

const parser: FormatParser = {
    parse(data) {
        const colors = uiColours(data);
        if (!colors) throw new Error('This isn’t Dune 2000’s COLOURS.UIB: its count and the names and colors after it don’t end where the file does.');
        const hex = (v: number) => `#${v.toString(16).padStart(6, '0')}`;
        const palette = new Uint8Array(768);
        colors.slice(0, 256).forEach((c, i) => palette.set([c.rgb >> 16, (c.rgb >> 8) & 0xff, c.rgb & 0xff], i * 3));
        const rows: TableRow[] = colors.map((c, i) => ({ group: 'Colors', cells: { index: String(i), name: c.name, color: hex(c.rgb) } }));
        return {
            title: 'Menu colors (Dune 2000 COLOURS.UIB)',
            summary: [['Colors', colors.length.toLocaleString('en-US')]],
            fields: [
                field('Count', 0, 4, colors.length),
                ...colors.map((c, i) => {
                    const end = i + 1 < colors.length ? colors[i + 1].at : data.length;
                    return {
                        name: c.name,
                        offset: c.at,
                        length: end - c.at,
                        value: hex(c.rgb),
                        children: [field('Name', c.at, end - c.at - 4, c.name), field('Color', end - 4, 4, `0x${c.rgb.toString(16).padStart(8, '0')}`)],
                    };
                }),
            ],
            preview: {
                kind: 'stack',
                items: [
                    { title: 'Swatches', preview: { kind: 'palette', colors: palette } },
                    {
                        title: 'By name',
                        preview: {
                            kind: 'table',
                            columns: [
                                { key: 'index', label: '#', numeric: true },
                                { key: 'name', label: 'Name' },
                                { key: 'color', label: 'Color' },
                            ],
                            groups: ['Colors'],
                            rows,
                        },
                    },
                ],
            },
            warnings: [],
        };
    },
};

export default parser;
