import { Budget, FieldReader, plural, within } from '../../core/field-reader';
import type { FormatParser, TableRow } from '../../core/types';
import { nameAt } from './common';
import { typeName } from './item-kinds';
import { flagWords, itemFields, itemName, readItem, whereItIs } from './item-record';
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
        const nameOf = (n: number): string | undefined => names[n];
        const warnings: string[] = [];
        const rows: TableRow[] = [];
        let badNames = 0;
        const r = new FieldReader(data, 0);
        const budget = new Budget();
        r.u16('Number of items', 'NumberOfItems', { note: 'How many items follow, 14 bytes each. The first two are the pointer and nothing: item 0 means “no item”.' });
        r.group(
            'Items',
            undefined,
            () => {
                for (let i = 0; i < counts.items; i++) {
                    const item = readItem(data, 2 + i * ITEM);
                    if (item.unidentified >= names.length || item.identified >= names.length) badNames++;
                    rows.push({
                        group: 'Item',
                        cells: { number: String(i), name: itemName(item, nameOf), type: typeName(item.type), where: whereItIs(item), flags: flagWords(item).join(', ') },
                    });
                    if (r.at === counts.namesAt) continue;
                    within(r, budget, counts.namesAt, plural(counts.items - i, 'item'), () =>
                        r.group(
                            `Item ${i}`,
                            `Item[${i}]`,
                            () => {
                                for (const f of itemFields(data, r.at, nameOf, `the list has ${names.length}`)) r.push(f);
                                r.at += ITEM;
                                return itemName(item, nameOf) || '(no name)';
                            },
                            'One item, as it is when a new game starts. Other files call it by its number here.'
                        )
                    );
                }
                return plural(counts.items, 'item');
            },
            'Every item in the game.'
        );
        if (badNames) warnings.push(`${badNames} item${badNames === 1 ? '’s name is a number' : 's’ names are numbers'} past the ${names.length} in the list.`);
        r.u16('Number of names', 'NumberOfItemName', { note: 'How many names follow, 35 bytes each.' });
        r.group(
            'Names',
            'ItemName',
            () => {
                for (let i = 0; i < names.length; i++) {
                    const more = within(r, budget, data.length, plural(names.length - i, 'name'), () => {
                        r.fixed(`Name ${i}`, `ItemName[${i}]`, ITEM_NAME, 'A name items can have. It ends at the first 0 byte, and what’s after that is left over from other names.');
                        return r.fields[r.fields.length - 1];
                    });
                    if (!more) break;
                }
                return plural(names.length, 'name');
            },
            'What the items are called. Several items can share a name.'
        );

        return {
            title: 'Items (Eye of the Beholder ITEM.DAT)',
            summary: [
                ['Items', counts.items.toLocaleString('en-US')],
                ['Names', counts.names.toLocaleString('en-US')],
            ],
            fields: r.fields,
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
