import type { BitPart } from '../../core/field-reader';
import { cellName, direction } from './common';

/**
 * Eye of the Beholder's monsters in words, for a level's .INF and a saved game: the kinds, what each is doing and where
 * in its cell it stands.
 *
 * The files only number the kinds. Their names here were worked out from the game's 12 levels: each monster in a level's
 * .INF says which of the level's two pictures it's drawn from, and the pictures are named for what's in them
 * (KOBOLD, LEECH). Xanathar, 21, is only made by a script: it's the kind whose death ends the game. What the modes and
 * flags do is as ScummVM has them (engines/kyra/engine/sprites_eob.cpp and eob.cpp, GPL 3; facts only).
 */

const MONSTERS: Record<number, string> = {
    0: 'kobold',
    1: 'giant leech',
    2: 'skeleton',
    3: 'zombie',
    4: 'kuo-toa',
    5: 'flind',
    6: 'giant spider',
    7: 'dwarf',
    8: 'skeletal warrior',
    9: 'displacer beast',
    10: 'mantis',
    12: 'drow elf',
    13: 'golem',
    15: 'drider',
    16: 'kenku',
    17: 'mind flayer',
    18: 'rust monster',
    19: 'xorn',
    20: 'hell hound',
    21: 'Xanathar',
};
/** A kind of monster in words: "kobold (0)", or its number alone. */
export const monsterName = (type: number): string => (MONSTERS[type] ? `${MONSTERS[type]} (${type})` : `kind ${type}`);
export const MONSTER_NOTE = 'Which of the game’s kinds of monster it is. The file only has the number: the names were worked out from the pictures the levels use.';

export const MODES: Record<number, string> = {
    0: 'Goes after the party',
    1: 'Walks straight, turning back at a wall',
    2: 'Walks straight, turning left at a wall',
    3: 'Walks straight, turning right at a wall',
    4: 'Stands still',
    5: 'Wanders along the wall on its left',
    6: 'Wanders along the wall on its right',
    7: 'Doesn’t act until it’s attacked',
    8: 'Friendly until it’s attacked',
    10: 'Held by a spell',
};
export const modeName = (mode: number): string => (MODES[mode] ? `${MODES[mode]} (${mode})` : `Unknown (${mode})`);
export const MODE_NOTE = 'What it does until it notices the party.';

/** The quarters of a cell's floor, and its middle. */
const QUARTERS = ['northwest quarter', 'northeast quarter', 'southwest quarter', 'southeast quarter', 'middle'];
export const quarter = (v: number): string => (QUARTERS[v] ? `${QUARTERS[v]} (${v})` : `${v}`);
export const facing = (v: number): string => `${direction(v)} (${v})`;
export const cellOrNone = (v: number): string => (v ? cellName(v) : 'none');

export const MONSTER_FLAGS: BitPart[] = [
    [0, 1, 'Has been hit', undefined, 'It turns on the party once it’s hit.'],
    [1, 1, 'Flashing', undefined, 'It’s drawn in one color for a moment as it’s hit.'],
    [2, 1, 'Attacks this time', undefined, 'A monster next to the party attacks every other time it could: this bit takes turns.'],
    [3, 1, 'Afraid', undefined, 'It runs from the party: scared by a spell or a cleric.'],
    [4, 1, 'A cleric tried to turn it', undefined, 'An undead monster can only be turned once.'],
    [5, 1, 'Can’t move', undefined, 'A spell stops it.'],
    [6, 1, 'There from the start', undefined, 'The level’s .INF put it there.'],
];
