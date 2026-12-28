import { bytesLabel } from '../../core/bytes';
import { Budget, FieldReader, glimpse, plural, quoted, within } from '../../core/field-reader';
import type { Field } from '../../core/types';
import { CELL_NOTE, cellName } from './common';
import { facing, MODE_NOTE, modeName, MONSTER_NOTE, monsterName, quarter } from './monsters';
import { INF_MONSTER, INF_MONSTERS, INF_TRIGGER, type InfLayout } from './sniff';

/**
 * The fields of an Eye of the Beholder level (.INF), in the file's order: see inf.ts for the format and its sources. The
 * terms are the ModdingWiki's names; what the bytes it leaves unknown are for is ScummVM's.
 */

/** What makes a cell run its script, by the bit in its entry (the low 3 bits are the game's count of monsters there). */
const EVENTS: [shift: number, name: string, short: string, note: string][] = [
    [3, 'Stepped onto', 'the party steps onto it', 'The script runs when the party steps onto the cell.'],
    [4, 'Stepped off', 'the party steps off it', 'The script runs when the party steps off the cell.'],
    [5, 'Item put down', 'an item is put down or lands on it', 'The script runs when an item is put down or lands on the cell.'],
    [6, 'Item picked up', 'an item is picked up from it', 'The script runs when an item is picked up from the cell.'],
    [7, 'Something flies in', 'something thrown flies into it', 'The script runs when something thrown or shot flies into the cell.'],
];
/** When a cell runs its script, in words. A click on one of its walls always can, whatever its bits; cell 0's is the level's timer's too. */
export function whenItRuns(cell: number, events: number): string {
    const when = EVENTS.filter(([shift]) => (events >> shift) & 1).map(([, , short]) => short);
    return when.join('; ') || (cell ? 'only when a wall there is clicked' : 'by the level’s timer');
}

/**
 * What clicking a side does. The ModdingWiki's maze page has another list, with levers at 6 and 7 and a niche at 10; only
 * the niche fits the game's levels, whose levers come in pairs of 3 and 4. This is ScummVM's (scene_eob.cpp, scene_rpg.cpp).
 */
const CLICKS = [
    'nothing',
    'opens or closes the door, by its button',
    'runs the script, if the click is on its decoration',
    'a lever: goes to the next maze number and runs the script',
    'a lever: goes back to the maze number before and runs the script',
    'a stuck door: someone strong may force it open',
    'a closed door: it can’t be forced',
    'runs the script',
    'runs the script, if the click is on its decoration',
    'runs the script',
    'a niche: takes or gives an item',
];
export const clickName = (v: number): string => CLICKS[v] ?? `unknown (${v})`;

/** What a side lets through, by bit, once the game flips bit 2 (0x04) as it loads them. */
const PASSES: [shift: number, short: string, term: string, note: string][] = [
    [0, 'the party and big thrown items', 'MAZE_FSIDE_PASSBIG', 'The party and big thrown things can pass.'],
    [1, 'small thrown items', 'MAZE_FSIDE_PASSSMALL', 'Small thrown things can pass, as through a grate.'],
    [2, 'monsters', 'MAZE_FSIDE_PASSMONSTER', 'Monsters can’t pass. The game flips this bit as it loads it: 0 in the file lets them through.'],
    [3, 'a door', 'MAZE_FSIDE_ISDOOR', 'It’s a door.'],
    [4, 'open', 'MAZE_FSIDE_DOORISOPEN', 'It’s a door that’s open.'],
    [5, 'closed', 'MAZE_FSIDE_DOORISCLOSED', 'It’s a door that’s closed.'],
    [6, 'with a knob', 'MAZE_FSIDE_HASDOORKNOB', 'It’s a door with a button beside it.'],
    [7, 'items lying in it show', 'MAZE_FSIDE_ONLYDEC', 'Items lying in the cell are drawn over it, as in a niche.'],
];
const PASS_NAMES = ['The party can pass', 'Small things can pass', 'Monsters can’t pass', 'A door', 'Open', 'Closed', 'Has a button', 'Items show in it'];
export const passWords = (flags: number): string =>
    PASSES.filter(([shift]) => ((flags ^ 4) >> shift) & 1)
        .map(([, short]) => short)
        .join(', ') || 'nothing';

const WALL_KINDS = ['no wall', 'solid wall', 'solid wall (the second kind)', 'doorway', 'stairs up', 'stairs down', 'portal'];
export const wallKind = (v: number): string => WALL_KINDS[v] ?? `kind ${v}`;

const TICKS = 'The game’s clock ticks about 18 times per second.';
const FILE_NOTE = 'It ends at the first 0 byte, and what’s after that is left over from other names.';

export function infFields(data: Uint8Array, layout: InfLayout): Field[] {
    const r = new FieldReader(data, 0);
    const budget = new Budget();
    r.group('Header', undefined, () => header(r, layout), 'What the level is made of: its files, doors, timers and kinds of monster.');
    r.group('Monsters', 'monsters', () => monsters(r), 'Room for the 30 monsters a level can start with, 14 bytes each.');
    r.group(
        'Walls and decorations',
        undefined,
        () => walls(r, layout, budget),
        'What each number in the level’s maze is, as commands for the game: which pictures to take decorations from, and how each kind of wall looks and acts.'
    );
    r.group(
        'Script',
        undefined,
        () => script(r, layout, budget),
        'What happens on the level: doors that open, messages, traps, monsters that appear. It’s commands for the game to follow, one after another, with the messages it shows among them.'
    );
    r.group('Cells that run the script', undefined, () => triggers(r, layout, budget), 'The cells where something happens, and where in the script to start for each.');
    return r.fields;
}

function header(r: FieldReader, layout: InfLayout): string {
    r.u16('Where the cells’ list is', 'triggersOffset', { note: 'Where the list of cells that run the script starts, in bytes from the start of the file. The script is right before it.' });
    const maze = r.fixed('Maze', 'mazeName', 12, `The file with the level’s cells (.MAZ). ${FILE_NOTE}`);
    const kind = r.fixed('Kind of dungeon', 'vmpVcnName', 12, `The name its wall tiles (.VCN), view (.VMP) and colors (.PAL) share. ${FILE_NOTE}`);
    r.fixed('Palette', 'paletteName', 12, 'The name of its colors. The game doesn’t read it: it takes the ones named for the kind of dungeon.');
    for (const which of ['First', 'Second']) {
        const from = which === 'First' ? 0 : 2;
        r.u8(`${which} door`, `unknown[${from}]`, { show: (v) => (v === 0xff ? 'none (255)' : `${v}`), note: 'Which of the game’s kinds of door it is, as DOOR.CPS has them. 255 is no door.' });
        r.u8(`${which} door’s pictures`, `unknown[${from + 1}]`, { note: 'Where the game keeps this door’s 3 pictures, one for each distance: 0 for the first kind of door, 3 for the second.' });
    }
    r.bits(
        'When the script runs by itself',
        'unknown[4]',
        1,
        [
            [0, 1, 'By the clock', undefined, 'It runs every so many ticks of the clock, given next.'],
            [1, 1, 'By steps', undefined, 'It runs every so many steps the party takes, given after that.'],
        ],
        'What makes the game run the script of cell (0, 0), which is the level’s own.',
        (v) => ['never', 'by the clock', 'by steps', 'by the clock and by steps'][v & 3]
    );
    r.u16('Clock', 'unknown[5]', { show: (v) => plural(v, 'tick'), note: `How long between runs of the level’s script, when the clock runs it. ${TICKS}` });
    r.u16('Steps', 'unknown[7]', { show: (v) => plural(v, 'step'), note: 'How many steps the party takes between runs of the level’s script, when steps run it.' });
    for (const i of [1, 2])
        r.group(
            `Monster picture ${i}`,
            undefined,
            () => {
                const none = r.u8At(r.at) === 0xff;
                r.u8('Layout', `monster${i}CompressionMethod`, {
                    show: (v) => (v === 0xff ? 'no picture (255)' : `${v}`),
                    note: 'Which of the game’s layouts the picture has: where in it each frame of the monster is.',
                });
                const name = r.fixed('File', `monster${i}Name`, 12, `The CPS picture with the monster’s frames. ${FILE_NOTE}`);
                return none ? 'none' : name;
            },
            'A picture for monsters to be drawn from. A level has two at most.'
        );
    r.group(
        'Monster timers',
        undefined,
        () => {
            for (const [unit] of layout.timers)
                r.group(
                    `Group ${unit}`,
                    undefined,
                    () => {
                        r.u8('Group', undefined, { note: 'Which group of monsters this is for.' });
                        const ticks = r.u8('Time between moves', undefined, { show: (v) => plural(v, 'tick'), note: `How long the group waits between moves: fewer is faster. ${TICKS}` });
                        return `every ${plural(ticks, 'tick')}`;
                    },
                    'How often a group of monsters moves.'
                );
            r.u8('End', undefined, { hex: true, note: '0xFF ends the list.' });
            return plural(layout.timers.length, 'group');
        },
        'How fast each group of the level’s monsters is.'
    );
    return `${maze}, in the ${kind} dungeon`;
}

function monsters(r: FieldReader): string {
    let used = 0;
    for (let i = 0; i < INF_MONSTERS; i++) {
        if (!r.u16At(r.at + 2)) {
            r.bytes(`Slot ${i + 1}`, `monsters[${i}]`, INF_MONSTER, 'Room for a monster, with none in it: its cell is 0.');
            r.fields[i].value = 'empty';
            continue;
        }
        used++;
        r.group(
            `Monster ${r.u8At(r.at)}`,
            `monsters[${i}]`,
            () => {
                r.u8('Number', 'index', { note: 'Its place among the 30 monsters the game keeps track of on a level.' });
                r.u8('Group', 'levelType', { note: 'Which group it moves with, whose timer is above. Each group moves in two halves: the monsters with even numbers, then those with odd ones.' });
                const cell = r.u16('Cell', 'pos', { show: cellName, note: `Where it starts. ${CELL_NOTE}` });
                r.u8('Place in the cell', 'subpos', { show: quarter, note: 'Which part of the cell it stands in.' });
                r.u8('Facing', 'direction', { show: facing, note: 'Which way it looks.' });
                const type = r.u8('Kind', 'type', { show: monsterName, note: MONSTER_NOTE });
                r.u8('Picture', 'picture', { show: (v) => (v ? `the second (${v})` : 'the first (0)'), note: 'Which of the level’s two monster pictures, above, it’s drawn from.' });
                r.u8('What it’s doing', 'phase', { show: modeName, note: MODE_NOTE });
                r.u8('Spell time left', 'pause', { note: 'How long a spell keeps it from acting. 0 in all of the game’s levels.' });
                r.u16('Item it may drop', 'weapon', { note: 'An item it leaves half of the time when it dies, by its number in ITEM.DAT. 0 is none.' });
                r.u16('Item it drops', 'pocket_item', { note: 'An item it always leaves when it dies, by its number in ITEM.DAT. 0 is none.' });
                return `${monsterName(type)} at ${cellName(cell)}`;
            },
            'A monster that’s on the level when the party first arrives.'
        );
    }
    return `${used} of 30`;
}

function walls(r: FieldReader, layout: InfLayout, budget: Budget): string {
    r.u16('Number of commands', 'nbrDecCommands', { note: 'How many commands follow. Each starts with a byte that says which it is.' });
    for (const [i, { code }] of layout.commands.entries()) {
        const read = () =>
            code === 0xec
                ? r.group(
                      'Take decorations from',
                      `commands[${i}]`,
                      () => {
                          r.u8('Command', 'command code', { hex: true, note: '0xEC: load a picture with decorations. The walls after it use them.' });
                          const picture = r.fixed('Picture', 'graphics data name', 12, `The CPS picture the decorations are cut from. ${FILE_NOTE}`);
                          const rectangles = r.fixed('Rectangles', 'rectangles data name', 12, `The .DAT file that says where in the picture each decoration is. ${FILE_NOTE}`);
                          return `${picture}, ${rectangles}`;
                      },
                      'Names the picture that the next walls’ decorations are in, and the file that says where.'
                  )
                : r.group(
                      `Maze number ${r.u8At(r.at + 1)}`,
                      `commands[${i}]`,
                      () => {
                          r.u8('Command', 'command code', { hex: true, note: '0xFB: say what a number in the maze is.' });
                          r.u8('Number', 'wallMappingIndex', { note: 'The number the maze (.MAZ) uses for a cell’s side.' });
                          const kind = r.u8('Wall', 'wallType', {
                              show: (v) => `${wallKind(v)} (${v})`,
                              note: 'Which kind of wall is drawn, as the view (.VMP) has them, counted from 1. 0 draws none.',
                          });
                          const decoration = r.u8('Decoration', 'decorationID', {
                              show: (v) => (v === 0xff ? 'none (255)' : `decoration ${v}`),
                              note: 'What’s drawn over the wall or on the floor: a number in the decorations’ .DAT, counted from 0. 255 is nothing.',
                          });
                          r.u8('When it’s clicked', 'unknownFlags1', { show: (v) => (CLICKS[v] ? `${CLICKS[v]} (${v})` : clickName(v)), note: 'What the game does when the player clicks it.' });
                          r.bits(
                              'What it lets through',
                              'unknownFlags2',
                              1,
                              PASSES.map(([shift, , term, note]) => [shift, 1, PASS_NAMES[shift], term, note]),
                              'What can pass this side of a cell, and what kind of door it is.',
                              passWords
                          );
                          return `${wallKind(kind)}${decoration === 0xff ? '' : `, decoration ${decoration}`}`;
                      },
                      'What a side of a cell with this number looks like, and what it does.'
                  );
        if (!within(r, budget, layout.scriptAt, plural(layout.commands.length - i, 'command'), read)) break;
    }
    return plural(layout.commands.length, 'command');
}

/** The longest message looked for: the game's own have under 300 characters. */
const MESSAGE = 600;
/**
 * Where a message's text ends, when one starts here: the command 0xF8, text, a 0, then its two colors. The script isn't
 * followed command by command, so this goes by looks; every message in the game's 12 levels is found, and nothing else.
 */
function messageEnd(data: Uint8Array, at: number, end: number): number | null {
    if (data[at] !== 0xf8) return null;
    let p = at + 1;
    while (p < end && p - at <= MESSAGE && ((data[p] >= 0x20 && data[p] < 0x7f) || data[p] === 13 || data[p] === 10)) p++;
    return p - at > 3 && p + 2 < end && !data[p] && data[p + 1] < 16 && data[p + 2] < 16 ? p : null;
}

function script(r: FieldReader, layout: InfLayout, budget: Budget): string {
    const end = layout.triggersAt;
    // Where each cell's part starts: a part goes on to the next one's start.
    const cells = new Map<number, number[]>();
    for (let i = 0; i < layout.triggers; i++) {
        const at = end + 2 + i * INF_TRIGGER;
        const start = r.u16At(at + 3);
        if (start < layout.scriptAt || start >= end) continue;
        const list = cells.get(start);
        if (list) list.push(r.u16At(at));
        else cells.set(start, [r.u16At(at)]);
    }
    if (!cells.has(layout.scriptAt) && layout.scriptAt < end) cells.set(layout.scriptAt, []);
    const starts = [...cells.keys()].sort((a, b) => a - b);
    let messages = 0;
    const commands = (to: number) => {
        // The value says how many: the commands themselves aren't listed.
        r.bytes('Commands', undefined, to - r.at, 'Commands for the game to follow, a byte for each and then what it needs. They aren’t listed one by one here.');
    };
    for (const [i, start] of starts.entries()) {
        const to = starts[i + 1] ?? end;
        const from = cells.get(start)!;
        const read = () =>
            r.group(
                from.length ? `For ${from.slice(0, 4).map(cellName).join(', ')}${from.length > 4 ? ` and ${from.length - 4} more` : ''}` : 'Before the first cell’s',
                undefined,
                () => {
                    let first = '';
                    let p = r.at;
                    while (p < to) {
                        const z = messageEnd(r.data, p, to);
                        if (z === null) {
                            p++;
                            continue;
                        }
                        commands(p);
                        messages++;
                        r.group(
                            'Message',
                            '0xf8 (Message)',
                            () => {
                                r.u8('Command', undefined, { hex: true, note: '0xF8: show a message.' });
                                const text = r.string('Text', undefined, z + 1, 'What the game shows below the view. A 0 byte ends it.');
                                r.u8('Color', undefined, { note: 'The color of its letters, as a number in the level’s palette.' });
                                r.u8('Background', undefined, { note: 'The color behind them.' });
                                first ||= text;
                                return quoted(glimpse(text));
                            },
                            'Text the script shows. These were found by how they look: 0xF8, some text, a 0 and two colors.'
                        );
                        p = z + 3;
                    }
                    commands(to);
                    return first ? quoted(glimpse(first)) : bytesLabel(to - start);
                },
                from.length ? 'The part of the script that starts here, up to where the next cell’s starts. It can jump to other parts.' : 'No cell starts here. Other parts can still jump to it.'
            );
        if (!within(r, budget, end, plural(starts.length - i, 'part'), read)) break;
    }
    return `${plural(starts.length, 'part')}, ${plural(messages, 'message')}`;
}

function triggers(r: FieldReader, layout: InfLayout, budget: Budget): string {
    const end = r.data.length;
    r.u16('Number of cells', undefined, { note: 'How many cells follow, 5 bytes each.' });
    for (let i = 0; i < layout.triggers; i++) {
        const read = () =>
            r.group(
                `Cell ${cellName(r.u16At(r.at))}`,
                undefined,
                () => {
                    const cell = r.u16('Cell', undefined, { show: cellName, note: `Which cell this is for. ${CELL_NOTE}` });
                    const events = r.bits(
                        'When it runs',
                        undefined,
                        1,
                        EVENTS.map(([shift, name, , note]) => [shift, 1, name, undefined, note]),
                        cell
                            ? 'What makes the game run this cell’s script. Whatever this says, a click on a wall there that does something runs it too.'
                            : 'What makes the game run this cell’s script. Whatever this says, the level’s timer runs it too: cell (0, 0) is the level’s own.',
                        (v) => whenItRuns(cell, v)
                    );
                    r.u16('Where it starts', undefined, { note: 'Where in the script to start, in bytes from the start of the file.' });
                    return whenItRuns(cell, events);
                },
                'A cell where something happens.'
            );
        if (!within(r, budget, end, plural(layout.triggers - i, 'cell'), read)) break;
    }
    return plural(layout.triggers, 'cell');
}
