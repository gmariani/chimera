import { field } from '../../core/bytes';
import type { Field, FormatParser, TableRow } from '../../core/types';
import { nameAt } from './common';
import { flagWords, itemFields, itemName, readItem, typeName, whereItIs } from './item-record';
import { ITEM, ITEM_NAME, itemCounts } from './sniff';

/**
 * Eye of the Beholder's items (ITEM.DAT): every item in the game as a new game starts, where each lies, then the list of
 * names the items take theirs from (35 bytes each). A saved game keeps its own copy of the items.
 * See https://moddingwiki.shikadi.net/wiki/Eye_of_the_Beholder_item.dat_Format.
 */

const parser: FormatParser = {
    parse(data) {
        const counts = itemCounts(data);
        if (!counts) throw new Error('This isn’t Eye of the Beholder’s ITEM.DAT: its count of 14-byte items and count of 35-byte names have to make up the file.');
        const names = Array.from({ length: counts.names }, (_, i) => nameAt(data, counts.namesAt + 2 + i * ITEM_NAME, ITEM_NAME) ?? '');
        const nameOf = (n: number) => names[n] ?? `not in the list (${names.length} names)`;
        const warnings: string[] = [];
        const rows: TableRow[] = [];
        let badNames = 0;
        const items: Field[] = Array.from({ length: counts.items }, (_, i) => {
            const at = 2 + i * ITEM;
            const item = readItem(data, at);
            if (item.unidentified >= names.length || item.identified >= names.length) badNames++;
            rows.push({
                group: 'Item',
                cells: { number: String(i), name: itemName(item, nameOf), type: typeName(item.type), where: whereItIs(item), flags: flagWords(item.flags).join(', ') },
            });
            return { name: `Item ${i}`, offset: at, length: ITEM, value: itemName(item, nameOf), children: itemFields(data, at, nameOf) };
        });
        if (badNames) warnings.push(`${badNames} item${badNames === 1 ? '’s name is a number' : 's’ names are numbers'} past the ${names.length} in the list.`);
        const nameFields = names.map((n, i) => field(`Name ${i}`, counts.namesAt + 2 + i * ITEM_NAME, ITEM_NAME, n));

        return {
            title: 'Items (Eye of the Beholder ITEM.DAT)',
            summary: [
                ['Items', counts.items.toLocaleString('en-US')],
                ['Names', counts.names.toLocaleString('en-US')],
            ],
            fields: [
                field('Number of items', 0, 2, counts.items),
                { name: 'Items', offset: 2, length: counts.items * ITEM, children: items },
                field('Number of names', counts.namesAt, 2, counts.names),
                { name: 'Names', offset: counts.namesAt + 2, length: counts.names * ITEM_NAME, note: '35 bytes each, ending in a NUL; what follows it is left over.', children: nameFields },
            ],
            preview: {
                kind: 'table',
                columns: [
                    { key: 'number', label: 'Item', numeric: true },
                    { key: 'name', label: 'Name' },
                    { key: 'type', label: 'Type' },
                    { key: 'where', label: 'Where' },
                    { key: 'flags', label: 'Flags' },
                ],
                groups: ['Item'],
                rows,
            },
            end: data.length,
            warnings,
        };
    },
};

export default parser;
