import { bytesLabel, field } from '../../core/bytes';
import type { Field, FormatParser, Preview, TableRow } from '../../core/types';
import { CELLS, cellName, direction, nameAt } from './common';
import { INF_MONSTER, INF_MONSTERS, INF_TRIGGER, infLayout } from './sniff';

/**
 * An Eye of the Beholder level (LEVEL1.INF to LEVEL12.INF; .DRO and .ELO, unpacked, in the Spanish and German
 * versions): the files it's made of, its doors, the monsters it starts with, what each number in its maze is (a wall,
 * a door, stairs, with which decoration), its script, and which cells run the script when something happens on them.
 * The game packs it as a CPS picture is packed; this is what's inside.
 *
 * The header and the walls' and decorations' commands as the ModdingWiki has them
 * (https://moddingwiki.shikadi.net/wiki/Eye_of_the_Beholder_Maze_Information_Format); what each part does in the game,
 * the timers, and the list of cells that run the script (5 bytes each in the PC version, where the wiki's Amiga dump has
 * 6) as ScummVM reads them (engines/kyra/engine/scene_eob.cpp and sprites_eob.cpp, GPL 3; facts only). Checked against
 * all 12 of the game's levels. The script is shown as its bytes, not as commands.
 */

/** What makes a cell run its script, by the bit in its entry (the low 3 bits are the game's count of monsters there). */
const EVENTS: [number, string][] = [
    [0x08, 'the party steps onto it'],
    [0x10, 'the party steps off it'],
    [0x20, 'an item is put down or lands on it'],
    [0x40, 'an item is picked up from it'],
    [0x80, 'something thrown flies into it'],
];

/** What clicking a side does (the wall's special kind), as the ModdingWiki's maze page lists them. */
const CLICKS = ['nothing', 'door knob', 'force a door', 'pry a door', 'stairs up', 'stairs down', 'lever on', 'lever off', 'keyhole', 'stuck key', 'niche', 'message', 'hole in the floor'];
/** What a side lets through, by bit, once the game flips bit 2 (0x04) as it loads them. */
const PASSES: [number, string][] = [
    [0x01, 'the party and big thrown items'],
    [0x02, 'small thrown items'],
    [0x04, 'monsters'],
    [0x08, 'a door'],
    [0x10, 'open'],
    [0x20, 'closed'],
    [0x40, 'with a knob'],
    [0x80, 'only a decoration'],
];
const WALL_KINDS = ['no wall', 'solid wall', 'solid wall (the second kind)', 'doorway', 'stairs up', 'stairs down', 'portal'];

const parser: FormatParser = {
    parse(data) {
        const layout = infLayout(data);
        if (!layout) throw new Error('This isn’t an Eye of the Beholder level (INF), unpacked: its header, monsters, wall commands and list of cells that run its script don’t add up to the file.');
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const u16 = (at: number) => view.getUint16(at, true);
        const warnings: string[] = [];
        const [maze, walls, palette] = [nameAt(data, 2, 12)!, nameAt(data, 14, 12)!, nameAt(data, 26, 12)!];
        const name12 = (at: number, label: string, note: string) => field(label, at, 12, nameAt(data, at, 12) ?? '', note);

        // The monsters it starts with: a slot whose cell is 0 is empty.
        const monsterRows: TableRow[] = [];
        const monsters: Field[] = [];
        for (let i = 0; i < INF_MONSTERS; i++) {
            const at = layout.monstersAt + i * INF_MONSTER;
            const cell = u16(at + 2);
            if (!cell) continue;
            if (cell >= CELLS) warnings.push(`Monster slot ${i + 1} is at cell ${cell}, outside the level’s 1,024.`);
            const [slot, unit, place, facing, type, picture, mode, spell] = [data[at], data[at + 1], data[at + 4], data[at + 5], data[at + 6], data[at + 7], data[at + 8], data[at + 9]];
            const [random, carried] = [u16(at + 10), u16(at + 12)];
            monsterRows.push({
                group: 'Monster',
                cells: {
                    slot: String(slot),
                    cell: cellName(cell),
                    place: String(place),
                    facing: direction(facing),
                    type: String(type),
                    picture: String(picture),
                    random: String(random),
                    carried: String(carried),
                },
            });
            monsters.push({
                name: `Monster ${slot}`,
                offset: at,
                length: INF_MONSTER,
                value: `type ${type}, at ${cellName(cell)}`,
                children: [
                    field('Slot', at, 1, slot, 'Its number among the level’s 30 monsters.'),
                    field('Unit', at + 1, 1, unit, 'Monsters move in units; with the slot’s lowest bit this makes its unit.'),
                    field('Cell', at + 2, 2, cellName(cell), `Cell ${cell}: y × 32 + x.`),
                    field('Place in the cell', at + 4, 1, place),
                    field('Facing', at + 5, 1, direction(facing)),
                    field('Type', at + 6, 1, type, 'Which of the game’s kinds of monster.'),
                    field('Picture', at + 7, 1, picture, 'Which of the level’s two monster pictures (above).'),
                    field('Mode', at + 8, 1, mode, 'What it starts out doing.'),
                    field('Spell', at + 9, 1, spell),
                    field('Random item', at + 10, 2, random, 'An item it may drop: a number in ITEM.DAT, 0 for none.'),
                    field('Item it carries', at + 12, 2, carried, 'Dropped when it dies: a number in ITEM.DAT, 0 for none.'),
                ],
            });
        }
        // The empty slots, wherever they fall among the rest.
        for (let i = 0; i < INF_MONSTERS; i++) {
            const at = layout.monstersAt + i * INF_MONSTER;
            if (!u16(at + 2)) monsters.push(field(`Slot ${i + 1}`, at, INF_MONSTER, 'empty', 'No monster: its cell is 0.'));
        }
        monsters.sort((a, b) => a.offset - b.offset);

        // The walls and their decorations.
        const wallRows: TableRow[] = [];
        const commands: Field[] = layout.commands.map(({ at, code }) => {
            if (code === 0xec) {
                const [picture, rectangles] = [nameAt(data, at + 1, 12)!, nameAt(data, at + 13, 12)!];
                return {
                    name: 'Decorations from',
                    offset: at,
                    length: 25,
                    value: `${picture}, ${rectangles}`,
                    children: [
                        field('Command', at, 1, '0xEC'),
                        name12(at + 1, 'Picture', 'The CPS picture the decorations are cut from.'),
                        name12(at + 13, 'Rectangles', 'Where in it each decoration is (a .DAT).'),
                    ],
                };
            }
            const [index, kind, decoration, click, flags] = [data[at + 1], data[at + 2], data[at + 3], data[at + 4], data[at + 5]];
            const passes = flags ^ 4;
            const passWords = PASSES.filter(([bit]) => passes & bit).map(([, w]) => w);
            wallRows.push({
                group: 'Wall',
                cells: {
                    number: String(index),
                    kind: WALL_KINDS[kind] ?? String(kind),
                    decoration: decoration === 0xff ? '' : String(decoration),
                    click: CLICKS[click] ?? String(click),
                    passes: passWords.join(', ') || 'nothing',
                },
            });
            return {
                name: `Maze number ${index}`,
                offset: at,
                length: 6,
                value: `${WALL_KINDS[kind] ?? `kind ${kind}`}${decoration === 0xff ? '' : `, decoration ${decoration}`}`,
                children: [
                    field('Command', at, 1, '0xFB'),
                    field('Number', at + 1, 1, index, 'The number the maze (.MAZ) uses for a cell’s side.'),
                    field('Wall', at + 2, 1, WALL_KINDS[kind] ?? kind, 'Which of the view’s (.VMP’s) kinds of wall it’s drawn as; 0 draws none.'),
                    field('Decoration', at + 3, 1, decoration === 0xff ? 'none' : decoration, 'Drawn over it: a number in the decorations’ .DAT.'),
                    field('When clicked', at + 4, 1, CLICKS[click] ?? click),
                    field(
                        'Lets through',
                        at + 5,
                        1,
                        `0x${flags.toString(16).padStart(2, '0')}: ${passWords.join(', ') || 'nothing'}`,
                        'Bits, as the ModdingWiki names them. The game flips bit 2 (0x04) as it loads them: set in the file, monsters can’t pass.'
                    ),
                ],
            };
        });

        // The cells that run the script, and what makes them.
        const triggerRows: TableRow[] = [];
        const triggers: Field[] = [];
        const seen = new Map<number, number>();
        for (let i = 0; i < layout.triggers; i++) {
            const at = layout.triggersAt + 2 + i * INF_TRIGGER;
            const [cell, events, start] = [u16(at), data[at + 2], u16(at + 3)];
            const when = EVENTS.filter(([bit]) => events & bit).map(([, w]) => w);
            if (cell >= CELLS) warnings.push(`Cell ${cell}, listed to run the script, is outside the level’s 1,024.`);
            if (start < layout.scriptAt || start >= layout.triggersAt)
                warnings.push(
                    `The script for cell ${cellName(cell)} is said to start at ${start.toLocaleString('en-US')}, outside the script (${layout.scriptAt.toLocaleString('en-US')} to ${layout.triggersAt.toLocaleString('en-US')}): the game would run whatever is there.`
                );
            seen.set(cell, (seen.get(cell) ?? 0) + 1);
            triggerRows.push({ group: 'Cell', cells: { cell: cellName(cell), when: when.join('; ') || 'never', at: start.toLocaleString('en-US') } });
            triggers.push({
                name: `Cell ${cellName(cell)}`,
                offset: at,
                length: INF_TRIGGER,
                value: when.join('; ') || 'never',
                children: [
                    field('Cell', at, 2, cellName(cell), `Cell ${cell}.`),
                    field('When', at + 2, 1, `0x${events.toString(16).padStart(2, '0')}`, `It runs when ${when.join(', or ') || 'nothing sets it off: none of the bits that do are set'}.`),
                    field('Script', at + 3, 2, start.toLocaleString('en-US'), 'Where its part of the script starts, from the start of the file.'),
                ],
            });
        }
        const twice = [...seen].filter(([, n]) => n > 1).length;
        if (twice) warnings.push(`${twice} cell${twice === 1 ? ' is' : 's are'} listed more than once: the game joins their events, but keeps only the last one’s script.`);

        const doors = [...data.subarray(38, 42)];
        const timerList = layout.timers.map(([unit, ticks]) => `unit ${unit} every ${ticks} ticks`).join(', ');
        const monsterPicture = (at: number, n: number): Field => ({
            name: `Monster picture ${n}`,
            offset: at,
            length: 13,
            value: data[at] === 0xff ? 'none' : (nameAt(data, at + 1, 12) ?? ''),
            children: [field('Layout', at, 1, data[at] === 0xff ? 'none (0xFF)' : data[at], 'How the monster’s frames are laid out in its picture.'), name12(at + 1, 'File', 'Its CPS picture.')],
        });
        const preview: Preview = {
            kind: 'stack',
            items: [
                {
                    title: 'Monsters',
                    preview: {
                        kind: 'table',
                        columns: [
                            { key: 'slot', label: 'Slot', numeric: true },
                            { key: 'cell', label: 'Cell' },
                            { key: 'place', label: 'Place', numeric: true },
                            { key: 'facing', label: 'Facing' },
                            { key: 'type', label: 'Type', numeric: true },
                            { key: 'picture', label: 'Picture', numeric: true },
                            { key: 'random', label: 'Random item', numeric: true },
                            { key: 'carried', label: 'Carries', numeric: true },
                        ],
                        groups: ['Monster'],
                        rows: monsterRows,
                    },
                },
                {
                    title: 'Maze numbers',
                    preview: {
                        kind: 'table',
                        columns: [
                            { key: 'number', label: 'Number', numeric: true },
                            { key: 'kind', label: 'Wall' },
                            { key: 'decoration', label: 'Decoration', numeric: true },
                            { key: 'click', label: 'When clicked' },
                            { key: 'passes', label: 'Lets through' },
                        ],
                        groups: ['Wall'],
                        rows: wallRows,
                    },
                },
                {
                    title: 'Cells that run the script',
                    preview: {
                        kind: 'table',
                        columns: [
                            { key: 'cell', label: 'Cell' },
                            { key: 'when', label: 'When' },
                            { key: 'at', label: 'Script at', numeric: true },
                        ],
                        groups: ['Cell'],
                        rows: triggerRows,
                    },
                },
            ],
        };

        return {
            title: 'Level (Eye of the Beholder INF)',
            summary: [
                ['Maze', maze],
                ['Walls', walls],
                ['Monsters', `${monsterRows.length}`],
                ['Script', bytesLabel(layout.triggersAt - layout.scriptAt)],
                ['Cells that run it', layout.triggers.toLocaleString('en-US')],
            ],
            fields: [
                {
                    name: 'Header',
                    offset: 0,
                    length: layout.timersEnd,
                    children: [
                        field('Cells list', 0, 2, layout.triggersAt.toLocaleString('en-US'), 'Where the list of cells that run the script starts; the script is everything before it.'),
                        name12(2, 'Maze', 'Its cells’ walls, at the start.'),
                        name12(14, 'Walls', `The kind of dungeon: its tiles (${walls.toUpperCase()}.VCN), its view (.VMP) and its palette (.PAL) are named for it.`),
                        name12(
                            26,
                            'Palette',
                            palette === walls
                                ? 'The game doesn’t read it: it takes the palette named for the walls.'
                                : 'The game doesn’t read it: it takes the palette named for the walls, which here is another.'
                        ),
                        field('Doors', 38, 4, doors.map((d) => (d === 0xff ? 'none' : d)).join(', '), 'The level’s two kinds of door, and the pictures in DOOR.CPS each starts at (0xFF: none).'),
                        field('Timer', 42, 1, data[42], 'How the level’s script timer runs.'),
                        field('Timer ticks', 43, 2, u16(43), 'How often it runs the script, in the game’s ticks.'),
                        field('Steps', 45, 2, u16(45), 'Steps the party takes between runs of the script.'),
                        monsterPicture(47, 1),
                        monsterPicture(60, 2),
                        field('Monster timers', 73, layout.timersEnd - 73, timerList || 'none', 'How often each unit of monsters moves: a unit and a number of ticks each, then 0xFF.'),
                    ],
                },
                { name: 'Monsters', offset: layout.monstersAt, length: INF_MONSTERS * INF_MONSTER, value: `${monsterRows.length} of 30`, children: monsters },
                {
                    name: 'Walls and decorations',
                    offset: layout.decorationsAt,
                    length: layout.scriptAt - layout.decorationsAt,
                    value: `${layout.commands.length} commands`,
                    children: [field('Count', layout.decorationsAt, 2, layout.commands.length), ...commands],
                },
                field(
                    'Script',
                    layout.scriptAt,
                    layout.triggersAt - layout.scriptAt,
                    bytesLabel(layout.triggersAt - layout.scriptAt),
                    'What happens on the level (doors that open, messages, traps, monsters that appear), as commands for the game’s interpreter, messages among them. Shown as bytes.'
                ),
                {
                    name: 'Cells that run the script',
                    offset: layout.triggersAt,
                    length: data.length - layout.triggersAt,
                    value: `${layout.triggers}`,
                    children: [field('Count', layout.triggersAt, 2, layout.triggers), ...triggers],
                },
            ],
            preview,
            end: data.length,
            warnings,
        };
    },
};

export default parser;
