import { FieldReader, plural } from '../../core/field-reader';
import type { FormatParser, TableRow } from '../../core/types';
import { typeName } from './item-kinds';
import { itemTypeFields, readItemType } from './item-record';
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
        const r = new FieldReader(data, 0);
        r.u16('Number of types', 'NumberOfItems', { note: 'How many types follow, 16 bytes each.' });
        const type = (i: number) => {
            const t = readItemType(data, r.at);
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
            r.group(
                `Type ${i}`,
                `Items[${i}]`,
                () => {
                    for (const f of itemTypeFields(data, r.at)) r.push(f);
                    r.at += ITEM_TYPE;
                    return typeName(i);
                },
                i > 50 && i < 57 ? 'One of six types the game fills in itself, for the weapons its spells make.' : 'One kind of item. An item in ITEM.DAT says its type by this number.'
            );
        };
        r.group(
            'Types',
            'Items',
            () => {
                for (let i = 0; i < count; i++) type(i);
                return plural(count, 'type');
            },
            'Every kind of item. The file has only numbers: the names are what the items of each type are.'
        );
        return {
            title: 'Item types (Eye of the Beholder ITEMTYPE.DAT)',
            summary: [['Types', count.toLocaleString('en-US')]],
            fields: r.fields,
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
