import { FieldReader, plural } from '../../core/field-reader';
import type { Field } from '../../core/types';
import { CELL_NOTE, cellName } from './common';
import { cellOrNone, facing, MODE_NOTE, modeName, MONSTER_FLAGS, MONSTER_NOTE, monsterName, quarter } from './monsters';
import { MONSTER_SLOTS, PART, PART_MONSTER, PART_WALLS, partWalls } from './sniff';

/**
 * A level as the game left it, 2,040 bytes, in a saved game (EOBDATA.SAV) and in LEVELS.TMP: its maze as it stands now
 * (doors opened, walls moved), packed with LCW into 1,200 bytes, and its 30 monsters as they are, 28 bytes each.
 * As ScummVM reads it (engines/kyra/gui/saveload_eob.cpp, readOriginalSaveFile; GPL 3; facts only), whose names for a monster's
 * fields are the terms here. Checked against a real save: each level's walls are its .MAZ with the doors the party opened.
 */

export interface LevelState {
    field: Field;
    walls: Uint8Array | null;
    monsters: number;
}

/** A monster of 28 bytes as it stands. Returns what to say of it. */
function monsterFields(r: FieldReader): string {
    const type = r.u8('Kind', 'type', { show: monsterName, note: MONSTER_NOTE });
    r.u8('Group', 'unit', { note: 'Which of the level’s 4 groups of monsters it moves with. Each group has a timer of its own.' });
    const cell = r.u16('Cell', 'block', { show: cellOrNone, note: `Where it is. With 0, it’s no longer on the level. ${CELL_NOTE}` });
    r.u8('Place in the cell', 'pos', { show: quarter, note: 'Which part of the cell it stands in.' });
    r.u8('Facing', 'dir', { show: facing, note: 'Which way it looks.' });
    r.u8('Animation step', 'animStep', { note: 'Which of its 2 walking pictures it shows. It changes with every step.' });
    r.u8('Picture', 'shpIndex', { show: (v) => (v ? `the second (${v})` : 'the first (0)'), note: 'Which of the 2 monster pictures named in the level’s .INF it’s drawn from.' });
    r.i8('What it’s doing', 'mode', { show: modeName, note: MODE_NOTE });
    r.i8('Wandering', 'stray', {
        show: (v) => ({ [-1]: 'just turned (-1)', 0: 'was stopped by a wall (0)', 1: 'moving along (1)' })[v] ?? `${v}`,
        note: 'For a monster that wanders along a wall: how its last step went.',
    });
    r.i8('Attack picture', 'curAttackFrame', { note: 'Which picture of its attack it’s showing, counting up from below 0. 0 when it isn’t attacking.' });
    r.i8('Spell time left', 'spellStatusLeft', { note: 'How many more turns a spell keeps it scared or held.' });
    const most = r.i16('Most hit points', 'hitPointsMax', { note: 'The hit points it started with.' });
    const hp = r.i16('Hit points', 'hitPointsCur', { note: 'The hit points it has left. Below 1, it’s dead.' });
    r.u16('Going to', 'dest', { show: cellOrNone, note: `The cell it’s heading for: where it last noticed the party. ${CELL_NOTE}` });
    r.u16('Item it may drop', 'randItem', { note: 'An item it leaves half of the time when it dies, by its number in ITEM.DAT. 0 is none.' });
    r.u16('Item it drops', 'fixedItem', { note: 'An item it always leaves when it dies, by its number in ITEM.DAT. 0 is none.' });
    r.bits('Flags', 'flags', 1, MONSTER_FLAGS, 'What’s happened to it.');
    r.bits(
        'Idle movement',
        'idleAnimState',
        1,
        [
            [4, 4, 'Right', undefined, 'How many pixels to the right it’s drawn.'],
            [0, 4, 'Down', undefined, 'How many pixels lower it’s drawn.'],
        ],
        'How far it’s drawn from its place. This changes at random, so that a monster standing still seems alive.',
        (v) => `${v >> 4} right, ${v & 15} down`
    );
    r.u8('Until it attacks from afar', 'stepsTillRemoteAttack', { note: 'A count that has to run out before it throws, shoots or casts something again.' });
    r.u8('Attacks from afar left', 'numRemoteAttacks', { show: (v) => (v === 255 ? 'no limit (255)' : `${v}`), note: 'How many more times it can attack without being next to the party.' });
    r.i8('Colors', 'palette', { note: 'Which set of colors it’s drawn in. Eye of the Beholder only uses 0.' });
    r.u8('Not used', undefined, { note: 'The game doesn’t use it.' });
    return cell ? `${monsterName(type)} at ${cellName(cell)}, ${hp} of ${most} hit points` : `${monsterName(type)}, no longer on the level${hp < 1 ? ': killed' : ''}`;
}

export function levelState(data: Uint8Array, at: number, level: number, saved: boolean): LevelState {
    const r = new FieldReader(data, at);
    if (!saved) {
        const zeros = data.subarray(at, at + PART).every((b) => !b);
        r.bytes(`Level ${level}`, undefined, PART, `Room for level ${level}, which the party hasn’t been to: the game doesn’t read it.`);
        return { field: { ...r.fields[0], value: zeros ? 'not visited: zeros' : 'not visited' }, walls: null, monsters: 0 };
    }
    const unpacked = partWalls(data, at);
    let count = 0;
    const field = r.group(
        `Level ${level}`,
        undefined,
        () => {
            r.group(
                'Walls',
                undefined,
                () => {
                    if (!unpacked) {
                        r.bytes('Damaged', undefined, PART_WALLS, 'These bytes should unpack to the level’s 4,096 bytes of walls, but they don’t.');
                        return 'damaged';
                    }
                    r.bytes(
                        'Packed walls',
                        undefined,
                        unpacked.end - at,
                        'The four sides of each of the level’s 1,024 cells, as in its .MAZ, packed with Westwood’s LCW compression. They unpack to 4,096 bytes.'
                    );
                    const rest = at + PART_WALLS - r.at;
                    const zeros = data.subarray(r.at, r.at + rest).every((b) => !b);
                    r.bytes(zeros ? 'Zeros' : 'Left over', undefined, rest, 'The rest of the 1,200 bytes the game keeps for the walls. It isn’t read.');
                    return 'the maze as it stands';
                },
                'The level’s walls as they are now: with the doors the party opened and the walls the script moved.'
            );
            r.group(
                'Monsters',
                undefined,
                () => {
                    for (let i = 0; i < MONSTER_SLOTS; i++) {
                        const m = r.at;
                        const cell = r.u16At(m + 2);
                        // An empty slot is zeros but for its idle movement; a monster at cell 0 has left the level (killed: its hit points below 1).
                        if (!cell && data.subarray(m, m + PART_MONSTER).every((b, k) => k === 23 || !b)) {
                            r.bytes(`Slot ${i}`, undefined, PART_MONSTER, 'Room for a monster, with none in it.');
                            const empty = r.fields[r.fields.length - 1];
                            empty.value = 'empty';
                            continue;
                        }
                        if (cell) count++;
                        r.group(`Monster ${i}`, undefined, () => monsterFields(r), 'One of the level’s monsters, as the party left it.');
                    }
                    return `${count} on the level`;
                },
                'Room for the 30 monsters a level can have, 28 bytes each.'
            );
            return unpacked ? plural(count, 'monster') : 'its walls don’t unpack';
        },
        `Level ${level} as the party left it, in 2,040 bytes: its walls, then its monsters.`
    )!;
    return { field, walls: unpacked?.walls ?? null, monsters: count };
}
