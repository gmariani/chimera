import { FieldReader } from '../../core/field-reader';
import type { FormatParser, TableRow } from '../../core/types';
import { stringFields } from './string-field';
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
        const r = new FieldReader(data, 0);
        r.u32('Count', undefined, { note: 'How many colors follow.' });
        for (const c of colors)
            r.group(
                c.name,
                undefined,
                () => {
                    stringFields(r, 'Name', 'What the screen layouts call it.');
                    r.group(
                        'Color',
                        undefined,
                        () => {
                            r.u8('Blue', undefined, { note: 'How much blue, from 0 to 255.' });
                            r.u8('Green', undefined, { note: 'How much green, from 0 to 255.' });
                            r.u8('Red', undefined, { note: 'How much red, from 0 to 255.' });
                            r.u8('Unused', undefined, { note: 'Always 0.' });
                            return hex(c.rgb);
                        },
                        'The color itself, a byte for each part.'
                    );
                    return hex(c.rgb);
                },
                'A color with a name. A layout asks for it by that name, so changing it here changes it on every screen.'
            );
        return {
            title: 'Menu colors (Dune 2000 COLOURS.UIB)',
            summary: [['Colors', colors.length.toLocaleString('en-US')]],
            fields: r.fields,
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
