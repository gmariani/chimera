import { field } from '../../core/bytes';
import type { FormatParser, TableRow } from '../../core/types';
import { uiMenus } from './tables-sniff';

/**
 * Dune 2000's menus (MENUS.UIB, in its UI_DATA): each of the game's screens and dialogs by name, with the layout it's
 * drawn from (named as a .uid, which the game loads as the .uil of the same name) and two 32-bit numbers. A 32-bit
 * count, then each menu's name and file (a 16-bit length, the text and a NUL) and the two numbers.
 *
 * As OpenD2K reads it (src/formats/uil.hpp, GPL 3; facts only), which doesn't say what the two numbers are either.
 * Checked against the game's.
 */

const parser: FormatParser = {
    parse(data) {
        const menus = uiMenus(data);
        if (!menus) throw new Error('This isn’t Dune 2000’s MENUS.UIB: its count and the menus after it don’t end where the file does.');
        const rows: TableRow[] = menus.map((m) => ({
            group: 'Menus',
            cells: { name: m.name, file: m.file, layout: m.file.replace(/\.uid$/i, '.uil'), first: String(m.first), second: String(m.second) },
        }));
        return {
            title: 'Menus (Dune 2000 MENUS.UIB)',
            summary: [['Menus', menus.length.toLocaleString('en-US')]],
            fields: [
                field('Count', 0, 4, menus.length),
                ...menus.map((m, i) => {
                    const end = i + 1 < menus.length ? menus[i + 1].at : data.length;
                    return {
                        name: m.name,
                        offset: m.at,
                        length: end - m.at,
                        value: m.file,
                        children: [field('Name and file', m.at, end - m.at - 8, `${m.name}, ${m.file}`), field('First number', end - 8, 4, m.first), field('Second number', end - 4, 4, m.second)],
                    };
                }),
            ],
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
