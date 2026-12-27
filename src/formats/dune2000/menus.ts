import { FieldReader } from '../../core/field-reader';
import type { FormatParser, TableRow } from '../../core/types';
import { stringFields } from './string-field';
import { uiMenus } from './tables-sniff';

/**
 * Dune 2000's menus (MENUS.UIB, in its UI_DATA): each of the game's screens and dialogs by name, with the layout it's
 * drawn from (named as a .uid, which the game loads as the .uil of the same name) and two 32-bit numbers. A 32-bit
 * count, then each menu's name and file (a 16-bit length, the text and a NUL) and the two numbers.
 *
 * As OpenD2K reads it (src/formats/uil.hpp, GPL 3; facts only), which doesn't say what the two numbers are either.
 * Checked against the game's.
 */

const UNKNOWN = 'What it’s for isn’t known. In the game’s file it’s always 0, 1, 2 or 3.';

const parser: FormatParser = {
    parse(data) {
        const menus = uiMenus(data);
        if (!menus) throw new Error('This isn’t Dune 2000’s MENUS.UIB: its count and the menus after it don’t end where the file does.');
        const rows: TableRow[] = menus.map((m) => ({
            group: 'Menus',
            cells: { name: m.name, file: m.file, layout: m.file.replace(/\.uid$/i, '.uil'), first: String(m.first), second: String(m.second) },
        }));
        const r = new FieldReader(data, 0);
        r.u32('Count', undefined, { note: 'How many screens follow.' });
        for (const m of menus)
            r.group(
                m.name,
                undefined,
                () => {
                    stringFields(r, 'Name', 'What the game and the other screens call it: a layout’s JumpToMenu line names the screen to go to.');
                    stringFields(r, 'File', 'The layout it’s drawn from. It’s named .uid here, but the game loads the .uil of the same name.');
                    r.u32('First number', undefined, { note: UNKNOWN });
                    r.u32('Second number', undefined, { note: UNKNOWN });
                    return m.file;
                },
                'One of the game’s screens or dialogs, and the layout file that says what’s on it.'
            );
        return {
            title: 'Menus (Dune 2000 MENUS.UIB)',
            summary: [['Menus', menus.length.toLocaleString('en-US')]],
            fields: r.fields,
            preview: {
                kind: 'table',
                columns: [
                    { key: 'name', label: 'Menu' },
                    { key: 'file', label: 'File' },
                    { key: 'layout', label: 'Layout loaded' },
                    { key: 'first', label: 'First number', numeric: true },
                    { key: 'second', label: 'Second number', numeric: true },
                ],
                groups: ['Menus'],
                rows,
            },
            warnings: [],
        };
    },
};

export default parser;
