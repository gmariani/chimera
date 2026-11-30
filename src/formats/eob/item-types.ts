import { field } from '../../core/bytes';
import type { FormatParser, TableRow } from '../../core/types';
import { itemTypeFields, readItemType, typeName } from './item-record';
import { ITEM_TYPE, sniffItemTypes } from './sniff';

/**
 * Eye of the Beholder's item types (ITEMTYPE.DAT): for each kind of item (an axe, a potion, a key), where a character
 * can carry it, the armor it adds, which classes can use it, how many hands it takes and the damage it does. A saved
 * game keeps the last six (51 to 56, the types of the spells cast from the hand) as they stand.
 * See https://moddingwiki.shikadi.net/wiki/Eye_of_the_Beholder_itemtype.dat_Format.
 */

const parser: FormatParser = {
    parse(data) {
        if (!sniffItemTypes(data)) throw new Error('This isn’t Eye of the Beholder’s ITEMTYPE.DAT: its count of 16-byte types has to make up the file, and their hands and dice be in range.');
        const count = data[0] | (data[1] << 8);
        const rows: TableRow[] = [];
        const types = Array.from({ length: count }, (_, i) => {
            const at = 2 + i * ITEM_TYPE;
            const t = readItemType(data, at);
            rows.push({
                group: 'Type',
                cells: {
                    number: String(i),
                    name: typeName(i),
                    slots: t.slots.join(', '),
                    armor: t.armor ? String(t.armor) : '',
                    classes: t.classes.join(', '),
                    hands: String(t.hands),
                    small: t.small,
                    large: t.large,
                },
            });
            return { name: `Type ${i}`, offset: at, length: ITEM_TYPE, value: typeName(i), children: itemTypeFields(data, at) };
        });
        return {
            title: 'Item types (Eye of the Beholder ITEMTYPE.DAT)',
            summary: [['Types', count.toLocaleString('en-US')]],
            fields: [field('Number of types', 0, 2, count), { name: 'Types', offset: 2, length: count * ITEM_TYPE, children: types }],
            preview: {
                kind: 'table',
                columns: [
                    { key: 'number', label: 'Type', numeric: true },
                    { key: 'name', label: 'Name' },
                    { key: 'slots', label: 'Goes in' },
                    { key: 'armor', label: 'Armor', numeric: true },
                    { key: 'classes', label: 'Classes' },
                    { key: 'hands', label: 'Hands', numeric: true },
                    { key: 'small', label: 'Damage, small' },
                    { key: 'large', label: 'Damage, large' },
                ],
                groups: ['Type'],
                rows,
            },
            end: data.length,
            warnings: [],
        };
    },
};

export default parser;
