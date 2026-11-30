import { field } from '../../core/bytes';
import type { Field, FormatParser, Link, Preview, TableRow } from '../../core/types';
import { cellName, direction, nameAt } from './common';
import { itemFields, itemName as shownName, itemTypeFields, readItem } from './item-record';
import { levelState } from './level-state';
import { fixedKind, mazeMap } from './maze-map';
import { CHARACTER, ITEM, ITEM_NAME, ITEM_TYPE, itemCounts, LEVELS, PART, SAVE_ITEMS, sniffSave } from './sniff';

/**
 * Eye of the Beholder's saved game (EOBDATA.SAV; the game has the one): the party's six characters, where the party
 * is, the script's flags, all 500 items wherever they are, each level as the party left it, and the six item types
 * of the spells cast from the hand. 33,101 bytes, no header.
 *
 * The characters' fields as the ModdingWiki has them (https://moddingwiki.shikadi.net/wiki/Eye_of_the_Beholder_Save_Game_Format,
 * by TheAlmightyGuru); the rest of the file as ScummVM reads and writes it (engines/kyra/gui/saveload_eob.cpp,
 * readOriginalSaveFile; GPL 3; facts only). Checked against a real save: the parts add up to its size exactly.
 */

const RACES = ['human', 'elf', 'half-elf', 'dwarf', 'gnome', 'halfling'];
const CLASSES = [
    'fighter',
    'ranger',
    'paladin',
    'mage',
    'cleric',
    'thief',
    'fighter/cleric',
    'fighter/thief',
    'fighter/mage',
    'fighter/mage/thief',
    'thief/mage',
    'cleric/thief',
    'fighter/cleric/mage',
    'ranger/cleric',
    'cleric/mage',
];
const ALIGNMENTS = ['lawful good', 'neutral good', 'chaotic good', 'lawful neutral', 'true neutral', 'chaotic neutral', 'lawful evil', 'neutral evil', 'chaotic evil'];
const race = (v: number) => (RACES[v >> 1] ? `${RACES[v >> 1]}, ${v & 1 ? 'female' : 'male'}` : `${v}`);

const PARTY = 6 * CHARACTER;
const FLAGS = PARTY + 12;
const ITEMS = FLAGS + 13 * 4;
const PARTS = ITEMS + SAVE_ITEMS * ITEM;
const SKIPPED = PARTS + LEVELS * PART;
const TYPES = SKIPPED + 3;

const parser: FormatParser = {
    parse(data, context) {
        if (!sniffSave(data)) throw new Error('This isn’t Eye of the Beholder’s saved game (EOBDATA.SAV): that’s 33,101 bytes, starting with six characters named in their 11 bytes.');
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const [i8, u16, i16, u32] = [(at: number) => view.getInt8(at), (at: number) => view.getUint16(at, true), (at: number) => view.getInt16(at, true), (at: number) => view.getUint32(at, true)];
        // Hit points are a byte, but the game counts below 0 to -10 as dying.
        const hp = (at: number) => (i8(at) < -10 ? data[at] : i8(at));

        // The item names, from ITEM.DAT when it's open: the save keeps only their numbers.
        const links: Link[] = [];
        let names: string[] = [];
        if (context.find) {
            const found = context.find('ITEM.DAT').find((c) => itemCounts(c.data));
            links.push({ name: 'ITEM.DAT', role: 'Item names', source: found?.source });
            const counts = found && itemCounts(found.data);
            if (found && counts) names = Array.from({ length: counts.names }, (_, i) => nameAt(found.data, counts.namesAt + 2 + i * ITEM_NAME, ITEM_NAME) ?? '');
        }
        const nameOf = (n: number) => names[n] ?? (names.length ? `not in ITEM.DAT’s ${names.length}` : 'ITEM.DAT isn’t open');
        const itemName = (n: number) => (n > 0 && n < SAVE_ITEMS ? shownName(readItem(data, ITEMS + n * ITEM), nameOf) : '');

        const partyRows: TableRow[] = [];
        const characters: Field[] = Array.from({ length: 6 }, (_, c) => {
            const at = c * CHARACTER;
            const name = nameAt(data, at + 2, 11) ?? '';
            const active = !!(data[at + 1] & 1);
            const levels = [...data.subarray(at + 36, at + 39)].filter((l) => l).join('/');
            if (active)
                partyRows.push({
                    group: 'Character',
                    cells: {
                        name,
                        race: race(data[at + 31]),
                        class: CLASSES[data[at + 32]] ?? String(data[at + 32]),
                        alignment: ALIGNMENTS[data[at + 33]] ?? String(data[at + 33]),
                        level: levels,
                        hp: `${hp(at + 27)} of ${hp(at + 28)}`,
                        ac: String(i8(at + 29)),
                        food: `${data[at + 35]}%`,
                    },
                });
            const stat = (label: string, o: number) => field(label, at + o, 2, `${i8(at + o)} (${i8(at + o + 1)} without what changes it)`);
            const spells = (label: string, o: number) => ({
                name: label,
                offset: at + o,
                length: 30,
                value: [...data.subarray(at + o, at + o + 30)].filter((s) => s).length + ' memorized',
                note: '6 for each of 5 spell levels: the spells memorized, by number.',
                children: Array.from({ length: 5 }, (_, l) => field(`Level ${l + 1}`, at + o + l * 6, 6, [...data.subarray(at + o + l * 6, at + o + l * 6 + 6)].join(', '))),
            });
            const inventory = Array.from({ length: 27 }, (_, s) => {
                const item = i16(at + 119 + s * 2);
                return field(`Slot ${s}`, at + 119 + s * 2, 2, item ? `item ${item}: ${itemName(item)}` : 'empty');
            });
            return {
                name: `Character ${c + 1}`,
                offset: at,
                length: CHARACTER,
                value: active ? name : 'none',
                children: [
                    field('Number', at, 1, data[at]),
                    field('Flags', at + 1, 1, `0x${data[at + 1].toString(16).padStart(2, '0')}`, `Bit 0: in the party${active ? '' : ' (not set: this slot is empty)'}.`),
                    field('Name', at + 2, 11, name, 'Up to 10 letters, ending in a NUL.'),
                    stat('Strength', 13),
                    stat('Exceptional strength', 15),
                    stat('Intelligence', 17),
                    stat('Wisdom', 19),
                    stat('Dexterity', 21),
                    stat('Constitution', 23),
                    stat('Charisma', 25),
                    field('Hit points', at + 27, 1, hp(at + 27)),
                    field('Hit points, most', at + 28, 1, hp(at + 28)),
                    field('Armor class', at + 29, 1, i8(at + 29), 'Worked out again as armor changes.'),
                    field('Slots out of use', at + 30, 1, data[at + 30]),
                    field('Race', at + 31, 1, race(data[at + 31])),
                    field('Class', at + 32, 1, CLASSES[data[at + 32]] ?? data[at + 32]),
                    field('Alignment', at + 33, 1, ALIGNMENTS[data[at + 33]] ?? data[at + 33]),
                    field('Portrait', at + 34, 1, i8(at + 34)),
                    field('Food', at + 35, 1, `${data[at + 35]}%`),
                    field('Levels', at + 36, 3, [...data.subarray(at + 36, at + 39)].join(', '), 'One for each class a multi-class character has.'),
                    field('Experience', at + 39, 12, [0, 1, 2].map((i) => u32(at + 39 + i * 4).toLocaleString('en-US')).join(', '), 'For each class.'),
                    field('Unused', at + 51, 4, u32(at + 51)),
                    spells('Mage spells', 55),
                    spells('Cleric spells', 85),
                    field(
                        'Spellbook',
                        at + 115,
                        4,
                        `0x${u32(at + 115)
                            .toString(16)
                            .padStart(8, '0')}`,
                        'The mage spells in the book, by bit.'
                    ),
                    { name: 'Inventory', offset: at + 119, length: 54, note: '27 places, each an item’s number in the items below (0: empty).', children: inventory },
                    field('Timers', at + 173, 40, `${[...Array(10).keys()].filter((i) => u32(at + 173 + i * 4)).length} running`, 'Ticks left of 10 timed effects.'),
                    field('Timed events', at + 213, 10, [...data.subarray(at + 213, at + 223)].join(', '), 'What each timer does when it runs out.'),
                    field('Effects left', at + 223, 4, [...data.subarray(at + 223, at + 227)].join(', ')),
                    field(
                        'Effects',
                        at + 227,
                        4,
                        `0x${u32(at + 227)
                            .toString(16)
                            .padStart(8, '0')}`,
                        'Spells on the character, by bit (Eye of the Beholder’s own, unlike its sequel’s).'
                    ),
                    field('Damage taken', at + 231, 1, data[at + 231]),
                    field('Slot status', at + 232, 5, [...data.subarray(at + 232, at + 237)].join(', ')),
                    field('Unused', at + 237, 6, [...data.subarray(at + 237, at + 243)].join(', ')),
                ],
            };
        });

        const [level, cell, facing, inHand, kept, effects] = [u16(PARTY), u16(PARTY + 2), u16(PARTY + 4), i16(PARTY + 6), u16(PARTY + 8), u16(PARTY + 10)];
        const keptLevels = Array.from({ length: LEVELS }, (_, i) => !!(kept & (1 << i)));
        const warnings: string[] = [];
        if (level < 1 || level > LEVELS) warnings.push(`The party is said to be on level ${level}; the game has 1 to 12.`);
        if (kept >> LEVELS) warnings.push(`Levels past the 12th are marked as kept (0x${kept.toString(16)}).`);

        const items: Field[] = Array.from({ length: SAVE_ITEMS }, (_, i) => {
            const at = ITEMS + i * ITEM;
            const empty = data.subarray(at, at + ITEM).every((b) => !b);
            return empty
                ? field(`Item ${i}`, at, ITEM, 'unused')
                : { name: `Item ${i}`, offset: at, length: ITEM, value: shownName(readItem(data, at), nameOf), children: itemFields(data, at, nameOf) };
        });
        const levels = keptLevels.map((k, i) => levelState(data, PARTS + i * PART, i + 1, k));
        const broken = levels.filter((l, i) => keptLevels[i] && !l.walls).map((l) => l.field.name);
        if (broken.length)
            warnings.push(`${broken.join(', ')} ${broken.length === 1 ? 'is' : 'are'} marked as kept, but ${broken.length === 1 ? 'its walls don’t' : 'their walls don’t'} unpack to a maze.`);
        const types: Field[] = Array.from({ length: 6 }, (_, i) => ({
            name: `Type ${51 + i}`,
            offset: TYPES + i * ITEM_TYPE,
            length: ITEM_TYPE,
            children: itemTypeFields(data, TYPES + i * ITEM_TYPE),
        }));

        const maps = levels.flatMap((l, i) =>
            l.walls ? [{ title: `Level ${i + 1}${i + 1 === level ? ', where the party is' : ''}`, preview: mazeMap(l.walls, fixedKind, i + 1 === level ? cell : undefined) }] : []
        );
        maps.sort((a, b) => Number(b.title.includes('party')) - Number(a.title.includes('party')));
        const preview: Preview = {
            kind: 'stack',
            items: [
                {
                    title: 'The party',
                    preview: {
                        kind: 'table',
                        columns: [
                            { key: 'name', label: 'Name' },
                            { key: 'race', label: 'Race' },
                            { key: 'class', label: 'Class' },
                            { key: 'alignment', label: 'Alignment' },
                            { key: 'level', label: 'Level' },
                            { key: 'hp', label: 'Hit points' },
                            { key: 'ac', label: 'Armor class', numeric: true },
                            { key: 'food', label: 'Food' },
                        ],
                        groups: ['Character'],
                        rows: partyRows,
                    },
                },
                ...maps,
            ],
        };

        return {
            title: 'Saved game (Eye of the Beholder)',
            summary: [
                ['Party', partyRows.map((r) => r.cells.name).join(', ')],
                ['Where', `level ${level}, ${cellName(cell)}, facing ${direction(facing)}`],
                [
                    'Levels kept',
                    keptLevels
                        .map((k, i) => (k ? i + 1 : null))
                        .filter((n) => n)
                        .join(', ') || 'none',
                ],
            ],
            fields: [
                { name: 'Characters', offset: 0, length: PARTY, value: `${partyRows.length} in the party`, children: characters },
                {
                    name: 'The party',
                    offset: PARTY,
                    length: 12,
                    children: [
                        field('Level', PARTY, 2, level),
                        field('Cell', PARTY + 2, 2, cellName(cell), `Cell ${cell}.`),
                        field('Facing', PARTY + 4, 2, direction(facing)),
                        field('In hand', PARTY + 6, 2, inHand ? `item ${inHand}: ${itemName(inHand)}` : 'nothing', 'The item held by the pointer.'),
                        field('Levels kept', PARTY + 8, 2, `0x${kept.toString(16).padStart(4, '0')}`, 'A bit for each level whose state is kept below: the levels the party has been to.'),
                        field('Party effects', PARTY + 10, 2, `0x${effects.toString(16).padStart(4, '0')}`, 'Spells on the whole party, by bit.'),
                    ],
                },
                {
                    name: 'Script flags',
                    offset: FLAGS,
                    length: 52,
                    note: 'What the scripts have set: 32 flags for each level, by its number (0 to 11: the levels count from 1, so the 12th level’s aren’t kept), then 32 for the whole game.',
                    children: [
                        ...Array.from({ length: LEVELS }, (_, i) =>
                            field(
                                i ? `Level ${i}` : 'Entry 0',
                                FLAGS + i * 4,
                                4,
                                `0x${u32(FLAGS + i * 4)
                                    .toString(16)
                                    .padStart(8, '0')}`
                            )
                        ),
                        field(
                            'Game',
                            FLAGS + 48,
                            4,
                            `0x${u32(FLAGS + 48)
                                .toString(16)
                                .padStart(8, '0')}`
                        ),
                    ],
                },
                {
                    name: 'Items',
                    offset: ITEMS,
                    length: SAVE_ITEMS * ITEM,
                    value: `${items.filter((f) => f.value !== 'unused').length} of 500 in use`,
                    note: 'As in ITEM.DAT, where they stand now.',
                    children: items,
                },
                { name: 'Levels', offset: PARTS, length: LEVELS * PART, value: `${keptLevels.filter(Boolean).length} kept`, children: levels.map((l) => l.field) },
                field('Unused', SKIPPED, 3, [...data.subarray(SKIPPED, SKIPPED + 3)].join(', '), 'The game skips these.'),
                { name: 'Hand spells', offset: TYPES, length: 6 * ITEM_TYPE, note: 'Item types 51 to 56, as ITEMTYPE.DAT has them: the spells cast from a hand, as they stand.', children: types },
            ],
            preview,
            links,
            wanted: names.length || !context.find ? undefined : 'Open ITEM.DAT (in EOBDATA6.PAK) as well, to see the items’ names.',
            end: data.length,
            warnings,
        };
    },
};

export default parser;
