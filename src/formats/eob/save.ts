import { FieldReader, plural, type BitPart } from '../../core/field-reader';
import type { FormatParser, Link, Preview, TableRow } from '../../core/types';
import { CELL_NOTE, cellName, direction, nameAt } from './common';
import { typeName } from './item-kinds';
import { itemFields, itemName as shownName, itemTypeFields, readItem, type ItemRecord } from './item-record';
import { levelState } from './level-state';
import { fixedKind, mazeMap } from './maze-map';
import { facing as facingWords } from './monsters';
import { MAGE_SPELLS, spellName, type SpellList } from './spells';
import { CHARACTER, ITEM, ITEM_NAME, ITEM_TYPE, itemCounts, LEVELS, PART, SAVE_ITEMS, sniffSave } from './sniff';

/**
 * Eye of the Beholder's saved game (EOBDATA.SAV; the game has the one): the party's six characters, where the party
 * is, the script's flags, all 500 items wherever they are, each level as the party left it, and the six item types
 * of the spells cast from the hand. 33,101 bytes, no header.
 *
 * The characters' fields as the ModdingWiki has them (https://moddingwiki.shikadi.net/wiki/Eye_of_the_Beholder_Save_Game_Format,
 * by TheAlmightyGuru); the rest of the file as ScummVM reads and writes it (engines/kyra/gui/saveload_eob.cpp,
 * readOriginalSaveFile; GPL 3; facts only), and what it's for as its game code uses it (timer_eob.cpp, magic_eob.cpp,
 * eobcommon.cpp). The terms are the wiki's names where it has one, and ScummVM's past them. Checked against a real save:
 * the parts add up to its size exactly, and its characters wear and carry what each place in the inventory is for.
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

const named = (list: string[]) => (v: number) => (list[v] ? `${list[v]} (${v})` : `unknown (${v})`);
/** The 27 places a character carries things in. */
const PLACES = [
    'Main hand',
    'Other hand',
    ...Array.from({ length: 14 }, (_, i) => `Pack, place ${i + 1}`),
    'Quiver',
    'Armor',
    'Bracers',
    'Helmet',
    'Necklace',
    'Boots',
    ...[1, 2, 3].map((i) => `Belt, place ${i}`),
    'First ring',
    'Second ring',
];
const CHARACTER_FLAGS: BitPart[] = [
    [0, 1, 'In the party', undefined, 'Without it, this place in the party is empty.'],
    [1, 1, 'Poisoned', undefined, 'Poison keeps taking hit points until it’s cured.'],
    [2, 1, 'Paralyzed', undefined, 'The character can’t do anything.'],
    [3, 1, 'Turned to stone', undefined, 'The character is a statue until a spell undoes it.'],
];
/** What a character's timer does when it runs out. Below 0, it ends the spell with that number. */
const EVENTS: Record<number, string> = {
    0: 'readies the main hand',
    1: 'readies the other hand',
    2: 'clears the main hand’s last hit',
    3: 'clears the other hand’s last hit',
    4: 'readies the main hand',
    5: 'readies the other hand',
    6: 'clears the damage shown',
    7: 'ends extra strength',
    8: 'poison takes hit points',
    9: 'ends paralysis',
    11: 'readies the spellbook',
    12: 'ends an effect',
};

const PARTY = 6 * CHARACTER;
const FLAGS = PARTY + 12;
const ITEMS = FLAGS + 13 * 4;
const PARTS = ITEMS + SAVE_ITEMS * ITEM;

/** A character's 243 bytes. */
function characterFields(r: FieldReader, itemName: (n: number) => string): void {
    const start = r.at;
    r.u8('Number', 'Character Id', { note: 'The place the character had in the party when it was made, counted from 0. Someone who joined in the dungeon can have the same number as another.' });
    r.bits('Condition', 'Active', 1, CHARACTER_FLAGS, 'Whether there’s a character here, and what’s wrong with them.');
    r.fixed('Name', 'Name', 11, 'Up to 10 letters, then a 0 byte.');
    for (const [name, what] of [
        ['Strength', 'How strong the character is, from 3 to 18 or a little more.'],
        ['Exceptional Strength', 'Extra strength that a fighter with 18 can have, as a percentage.'],
        ['Intelligence', 'How clever the character is.'],
        ['Wisdom', 'How wise the character is.'],
        ['Dexterity', 'How quick the character is. It helps the armor class.'],
        ['Constitution', 'How healthy the character is. It helps the hit points.'],
        ['Charisma', 'How others see the character.'],
    ]) {
        const plain = name === name.split(' ')[0] ? name : 'Exceptional strength';
        r.i8(`${plain} now`, `Modified ${name}`, { note: `${what} This is with any spell or curse on them.` });
        r.i8(`${plain} normally`, `Base ${name}`, { note: `${what} This is without spells or curses.` });
    }
    // A byte, but the game counts below 0 to -10 as dying: only lower ones are meant as 128 and up.
    const points = (name: string, term: string, note: string) => r.u8(name, term, { show: (v) => `${v > 245 ? v - 256 : v}`, note });
    points('Hit points', 'Hit Points', 'How much more damage the character can take. At 0 and below they’re unconscious, and at -10 dead.');
    points('Most hit points', 'Max Hit Points', 'The hit points the character has when healthy.');
    r.i8('Armor class', 'Armor Class', { note: 'How hard the character is to hit: lower is better. The game works it out again whenever their armor changes.' });
    r.bits(
        'Not ready',
        'disabledSlots',
        1,
        [
            [0, 1, 'Main hand', undefined, 'It was just used, and can’t be used again yet.'],
            [1, 1, 'Other hand', undefined, 'It was just used, and can’t be used again yet.'],
            [2, 1, 'Spellbook', undefined, 'A spell was just cast, and another can’t be yet.'],
        ],
        'What the character has just used, and can’t use again for a moment.'
    );
    r.u8('Race', 'Race', { show: (v) => `${race(v)} (${v})`, note: 'The character’s race, with a number for a man and one for a woman of each.' });
    r.u8('Class', 'Class', { show: named(CLASSES), note: 'What the character does. Some have two or three classes at once.' });
    r.u8('Alignment', 'Alignment', { show: named(ALIGNMENTS), note: 'What the character believes in.' });
    r.i8('Portrait', 'Portrait', {
        show: (v) => (v < 0 ? `someone met in the dungeon (${v})` : `${v}`),
        note: 'Which of the game’s faces the character has. Below 0, it’s one of the faces kept for people met in the dungeon.',
    });
    r.u8('Food', 'Food %', { show: (v) => `${v}%`, note: 'How full the character is. At 0 they’re starving.' });
    const which = ['', ' in the second class', ' in the third class'];
    for (let i = 0; i < 3; i++) r.u8(`Level${which[i]}`, i ? `Level Multi-Class ${i}` : 'Level', { note: 'How far the character has come. Only those with several classes use the second and third.' });
    for (let i = 0; i < 3; i++) r.u32(`Experience${which[i]}`, i ? `Experience Multi-Class ${i}` : 'Experience', { note: 'The points earned so far. Enough of them bring the next level.' });
    r.u32('Not used', 'faceShape', { hex: true, note: 'Where the character’s portrait was in the game’s memory when it saved. It isn’t read back.' });
    const spells = (list: SpellList, name: string, term: string) =>
        r.group(
            name,
            term,
            () => {
                let known = 0;
                for (let l = 1; l <= 5; l++)
                    r.group(
                        `Spell level ${l}`,
                        undefined,
                        () => {
                            let ready = 0;
                            for (let i = 1; i <= 6; i++) {
                                const v = r.i8(`Spell ${i}`, `${term}[${(l - 1) * 6 + i - 1}]`, {
                                    show: (x) => (x ? `${spellName(list, Math.abs(x))}${x < 0 ? ', not ready' : ''}` : 'none (0)'),
                                    note: 'A spell to cast, by its number. Below 0, it’s been cast and has to be learned again with some rest.',
                                });
                                if (v) known++;
                                if (v > 0) ready++;
                            }
                            return ready ? `${ready} ready` : 'none';
                        },
                        'Room for the 6 spells of this level a character can have ready.'
                    );
                return known ? plural(known, 'spell') : 'none';
            },
            `The ${list}’s spells the character has ready, for each of 5 spell levels.`
        );
    spells('mage', 'Mage spells', 'mageSpells');
    spells('cleric', 'Cleric spells', 'clericSpells');
    r.bits(
        'Spellbook',
        'mageSpellsAvailableFlags',
        4,
        Array.from({ length: MAGE_SPELLS }, (_, i) => [i, 1, spellName('mage', i + 1), undefined, 'Whether this spell is in the character’s book.']),
        'The mage’s spells in the character’s book, a bit for each. Only these can be made ready.'
    );
    r.group(
        'Inventory',
        'inventory',
        () => {
            let carried = 0;
            for (const [i, place] of PLACES.entries()) {
                const v = r.i16(place, `inventory[${i}]`, {
                    show: (x) => (x ? `${itemName(x) || 'not one of the save’s items'} (${x})` : 'empty (0)'),
                    note: i === 16 ? 'The first of the arrows in the quiver, by its number in the items below: each leads to the next.' : 'The item here, by its number in the items below.',
                });
                if (v) carried++;
            }
            return plural(carried, 'item');
        },
        'What the character holds, wears and carries, in 27 places.'
    );
    const timers = r.at;
    const running = Array.from({ length: 10 }, (_, i) => r.u32At(timers + i * 4)).filter((v) => v).length;
    r.group(
        'Timers',
        'timers',
        () => {
            for (let i = 0; i < 10; i++)
                r.u32(`Timer ${i + 1}`, `timers[${i}]`, {
                    show: (v) => (v ? plural(v, 'tick') : 'not running'),
                    note: 'How long until it runs out, in ticks of the game’s clock, about 18 per second. What it does then comes next.',
                });
            return `${running} running`;
        },
        'Ten timers for things that end or happen later.'
    );
    r.group(
        'What the timers do',
        'events',
        () => {
            for (let i = 0; i < 10; i++) {
                const on = r.u32At(timers + i * 4);
                r.i8(`Timer ${i + 1}`, `events[${i}]`, {
                    show: (v) => (!on && !v ? 'nothing (0)' : `${v < 0 ? `ends spell ${-v}` : (EVENTS[v] ?? 'unknown')} (${v})${on ? '' : ', not running'}`),
                    note: 'What happens when the timer runs out. A timer that isn’t running still has what it last did.',
                });
            }
            return `${running} running`;
        },
        'What each of the ten timers does when it runs out.'
    );
    r.group(
        'What’s left of spells',
        'effectsRemainder',
        () => {
            r.u8('Armor', 'effectsRemainder[0]', { note: 'How much more damage the spell Armor takes before it ends.' });
            r.u8('Stone Skin', 'effectsRemainder[1]', { note: 'How many more hits the spell Stone Skin stops.' });
            r.u8('Not known', 'effectsRemainder[2]', { note: 'What this is for isn’t known.' });
            r.u8('Aid', 'effectsRemainder[3]', { note: 'How many of the extra hit points from the spell Aid are left.' });
            const left = ['Armor', 'Stone Skin', '', 'Aid'].filter((name, n) => name && r.u8At(r.at - 4 + n));
            return left.join(', ') || 'nothing';
        },
        'Spells that wear off by being used, not with time.'
    );
    r.u32('Spells on the character', 'effectFlags', {
        hex: true,
        note: 'The spells working on the character, a bit for each. Which bit is which isn’t known: they aren’t the ones Eye of the Beholder II uses.',
    });
    r.u8('Damage shown', 'damageTaken', { note: 'The number shown over the portrait after a hit. 0 shows nothing.' });
    r.i8('Main hand’s last hit', 'slotStatus[0]', { note: 'The damage shown over the hand after it’s used. 0 shows nothing, and below 0 is a miss.' });
    r.i8('Other hand’s last hit', 'slotStatus[1]', { note: 'The same for the other hand.' });
    r.i8('Spell picked', 'slotStatus[2]', { note: 'Which line of the open spellbook is picked.' });
    r.i8('Spell level shown', 'slotStatus[3]', { note: 'Which spell level the spellbook is open at.' });
    r.i8('Spellbook’s first line', 'slotStatus[4]', { note: 'How far down the list of spells has been moved.' });
    r.bytes('Not used', undefined, start + CHARACTER - r.at, 'The game skips these.');
}

const parser: FormatParser = {
    parse(data, context) {
        if (!sniffSave(data)) throw new Error('This isn’t Eye of the Beholder’s saved game (EOBDATA.SAV): that’s 33,101 bytes, starting with six characters named in their 11 bytes.');
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const [i8, u16] = [(at: number) => view.getInt8(at), (at: number) => view.getUint16(at, true)];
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
        const nameOf = (n: number): string | undefined => names[n];
        const missing = names.length ? `ITEM.DAT has ${names.length}` : 'ITEM.DAT isn’t open';
        // Without its names, an item's type still says what it is.
        const called = (item: ItemRecord) => shownName(item, nameOf) || typeName(item.type);
        const itemName = (n: number) => (n > 0 && n < SAVE_ITEMS ? called(readItem(data, ITEMS + n * ITEM)) : '');

        const partyRows: TableRow[] = [];
        for (let c = 0; c < 6; c++) {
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
        }

        const [level, cell, facing, kept] = [u16(PARTY), u16(PARTY + 2), u16(PARTY + 4), u16(PARTY + 8)];
        const keptLevels = Array.from({ length: LEVELS }, (_, i) => !!(kept & (1 << i)));
        const warnings: string[] = [];
        if (level < 1 || level > LEVELS) warnings.push(`The party is said to be on level ${level}; the game has 1 to 12.`);
        if (kept >> LEVELS) warnings.push(`Levels past the 12th are marked as kept (0x${kept.toString(16)}).`);

        const levels = keptLevels.map((k, i) => levelState(data, PARTS + i * PART, i + 1, k));
        const broken = levels.filter((l, i) => keptLevels[i] && !l.walls).map((l) => l.field.name);
        if (broken.length)
            warnings.push(`${broken.join(', ')} ${broken.length === 1 ? 'is' : 'are'} marked as kept, but ${broken.length === 1 ? 'its walls don’t' : 'their walls don’t'} unpack to a maze.`);
        const r = new FieldReader(data, 0);
        r.group(
            'Characters',
            undefined,
            () => {
                for (let c = 0; c < 6; c++)
                    r.group(
                        `Character ${c + 1}`,
                        undefined,
                        () => {
                            characterFields(r, itemName);
                            return data[c * CHARACTER + 1] & 1 ? (nameAt(data, c * CHARACTER + 2, 11) ?? '') : 'none';
                        },
                        'One of the 6 places in the party, in 243 bytes. It’s here even when it’s empty.'
                    );
                return `${partyRows.length} in the party`;
            },
            'The party’s characters: what they’re like, what they know and what they carry.'
        );
        r.group(
            'The party',
            undefined,
            () => {
                r.u16('Level', '_currentLevel', { note: 'Which level the party is on, counted from 1.' });
                r.u16('Cell', '_currentBlock', { show: cellName, note: `Where on the level the party stands. ${CELL_NOTE}` });
                r.u16('Facing', '_currentDirection', { show: facingWords, note: 'Which way the party looks.' });
                r.i16('In hand', '_itemInHand', {
                    show: (v) => (v > 0 ? `${itemName(v) || 'not one of the save’s items'} (${v})` : 'nothing'),
                    note: 'The item the mouse pointer holds, by its number in the items below.',
                });
                r.bits(
                    'Levels kept',
                    '_hasTempDataFlags',
                    2,
                    keptLevels.map((_, i) => [i, 1, `Level ${i + 1}`, undefined, 'The party has been there, so the level is kept below as it was left.']),
                    'Which levels the party has been to.'
                );
                r.u16('Party’s spells', '_partyEffectFlags', { hex: true, note: 'The spells working on the whole party, a bit for each. Which bit is which isn’t known.' });
                return `level ${level}, ${cellName(cell)}`;
            },
            'Where the party is.'
        );
        r.group(
            'Script flags',
            '_flagTable',
            () => {
                const flags = (name: string, term: string, note: string) => {
                    const set = Array.from({ length: 32 }, (_, i) => i).filter((i) => r.u32At(r.at) & (1 << i));
                    r.u32(name, term, { show: () => (set.length ? `set: ${set.join(', ')}` : 'none set'), note });
                    const f = r.fields[r.fields.length - 1];
                    f.raw = `0x${(Number(f.raw) >>> 0).toString(16).padStart(8, '0')}`;
                };
                for (let i = 0; i < LEVELS; i++)
                    flags(
                        i ? `Level ${i}` : 'Not used',
                        `_flagTable[${i}]`,
                        i
                            ? 'The 32 flags of this level’s script, a bit for each, counted from 0. What each means is up to the script.'
                            : 'There’s no level 0. Because of this first one, there’s no room here for the 12th level’s flags.'
                    );
                flags('Whole game', '_flagTable[17]', 'The 32 flags every level’s script can use, a bit for each, counted from 0.');
                return '13 sets of 32';
            },
            'What the levels’ scripts remember, such as whether something has already happened.'
        );
        let used = 0;
        r.group(
            'Items',
            '_items',
            () => {
                for (let i = 0; i < SAVE_ITEMS; i++) {
                    if (data.subarray(r.at, r.at + ITEM).every((b) => !b)) {
                        r.bytes(`Item ${i}`, `_items[${i}]`, ITEM, 'Room for an item, with none in it.');
                        r.fields[i].value = 'unused';
                        continue;
                    }
                    r.group(
                        `Item ${i}`,
                        `_items[${i}]`,
                        () => {
                            const item = readItem(data, r.at);
                            if (item.cell !== -1) used++;
                            for (const f of itemFields(data, r.at, nameOf, missing)) r.push(f);
                            r.at += ITEM;
                            return called(item);
                        },
                        'One item, wherever it is now: on a level or carried by someone.'
                    );
                }
                return `${used} of 500 in use`;
            },
            'Every item in the game, as ITEM.DAT has them but where they are now. A new one takes the place of one that’s gone, or is added at the end.'
        );
        r.group(
            'Levels',
            undefined,
            () => {
                for (const l of levels) r.push(l.field);
                r.at += LEVELS * PART;
                return `${keptLevels.filter(Boolean).length} kept`;
            },
            'The 12 levels, 2,040 bytes each, as the party left them.'
        );
        r.bytes('Not used', undefined, 3, 'The game skips these.');
        r.group(
            'Types of the spells’ weapons',
            '_itemTypes',
            () => {
                for (let i = 0; i < 6; i++)
                    r.group(
                        `Type ${51 + i}`,
                        `_itemTypes[${51 + i}]`,
                        () => {
                            for (const f of itemTypeFields(data, r.at)) r.push(f);
                            r.at += ITEM_TYPE;
                        },
                        'An item type the game fills in when a spell makes a weapon, such as Flame Blade.'
                    );
                return '6 types';
            },
            'Item types 51 to 56, as ITEMTYPE.DAT has them. They change during the game, so they’re kept here.'
        );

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
            fields: r.fields,
            preview,
            links,
            wanted: names.length || !context.find ? undefined : 'Open ITEM.DAT (in EOBDATA6.PAK) as well, to see the items’ names.',
            end: data.length,
            warnings,
        };
    },
};

export default parser;
