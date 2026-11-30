import { bytesLabel, field } from '../../core/bytes';
import type { Field } from '../../core/types';
import { cellName, direction } from './common';
import { PART, PART_MONSTER, PART_WALLS, partWalls } from './sniff';

/**
 * A level as the game left it, 2,040 bytes, in a saved game (EOBDATA.SAV) and in LEVELS.TMP: its maze as it stands now
 * (doors opened, walls moved), packed with LCW into 1,200 bytes, and its 30 monsters as they are, 28 bytes each.
 * As ScummVM reads it (engines/kyra/gui/saveload_eob.cpp, readOriginalSaveFile; GPL 3; facts only). Checked against a
 * real save: each level's walls are its .MAZ with the doors the party opened.
 */

export interface LevelState {
    field: Field;
    walls: Uint8Array | null;
    monsters: number;
}

export function levelState(data: Uint8Array, at: number, level: number, saved: boolean): LevelState {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    if (!saved) {
        const zeros = data.subarray(at, at + PART).every((b) => !b);
        return { field: field(`Level ${level}`, at, PART, zeros ? 'not visited: zeros' : 'not visited', 'The party hasn’t been here, so the game doesn’t read it.'), walls: null, monsters: 0 };
    }
    const unpacked = partWalls(data, at);
    const wallFields: Field[] = unpacked
        ? [
              field('Packed', at, unpacked.end - at, bytesLabel(unpacked.end - at), 'LCW, to the 4,096 bytes of the maze: each cell’s four sides, as in a .MAZ.'),
              ...(unpacked.end < at + PART_WALLS
                  ? [
                        field(
                            data.subarray(unpacked.end, at + PART_WALLS).every((b) => !b) ? 'Zeros' : 'Left over',
                            unpacked.end,
                            at + PART_WALLS - unpacked.end,
                            bytesLabel(at + PART_WALLS - unpacked.end),
                            'The rest of the room the game keeps for it; the game’s own buffer, not read.'
                        ),
                    ]
                  : []),
          ]
        : [];
    const monsters: Field[] = [];
    let count = 0;
    for (let i = 0; i < 30; i++) {
        const m = at + PART_WALLS + i * PART_MONSTER;
        const cell = view.getUint16(m + 2, true);
        // An empty slot is zeros but for its idle animation; a monster at cell 0 has left the level (killed: its hit points below 1).
        if (!cell && data.subarray(m, m + PART_MONSTER).every((b, k) => k === 23 || !b)) {
            monsters.push(field(`Slot ${i}`, m, PART_MONSTER, 'empty'));
            continue;
        }
        if (cell) count++;
        const [hpMax, hp] = [view.getInt16(m + 12, true), view.getInt16(m + 14, true)];
        monsters.push({
            name: `Monster ${i}`,
            offset: m,
            length: PART_MONSTER,
            value: cell ? `type ${data[m]} at ${cellName(cell)}, ${hp} of ${hpMax} hit points` : `type ${data[m]}, no longer on the level${hp < 1 ? ' (killed)' : ''}`,
            children: [
                field('Type', m, 1, data[m]),
                field('Unit', m + 1, 1, data[m + 1]),
                field('Cell', m + 2, 2, cell ? cellName(cell) : 'none', cell ? `Cell ${cell}.` : 'Not on the level.'),
                field('Place in the cell', m + 4, 1, data[m + 4]),
                field('Facing', m + 5, 1, direction(data[m + 5])),
                field('Animation step', m + 6, 1, data[m + 6]),
                field('Picture', m + 7, 1, data[m + 7]),
                field('Mode', m + 8, 1, view.getInt8(m + 8), 'What it’s doing.'),
                field('Stray', m + 9, 1, view.getInt8(m + 9)),
                field('Attack frame', m + 10, 1, view.getInt8(m + 10)),
                field('Spell', m + 11, 1, view.getInt8(m + 11), 'What’s left of a spell on it.'),
                field('Hit points, most', m + 12, 2, hpMax),
                field('Hit points', m + 14, 2, hp),
                field('Going to', m + 16, 2, cellName(view.getUint16(m + 16, true)), 'The cell it’s heading for.'),
                field('Random item', m + 18, 2, view.getUint16(m + 18, true)),
                field('Item it carries', m + 20, 2, view.getUint16(m + 20, true)),
                field('Flags', m + 22, 1, `0x${data[m + 22].toString(16).padStart(2, '0')}`),
                field('Idle animation', m + 23, 1, data[m + 23]),
                field('Steps to a ranged attack', m + 24, 1, data[m + 24]),
                field('Ranged attacks', m + 25, 1, data[m + 25]),
                field('Palette', m + 26, 1, view.getInt8(m + 26)),
                field('Unused', m + 27, 1, data[m + 27]),
            ],
        });
    }
    return {
        field: {
            name: `Level ${level}`,
            offset: at,
            length: PART,
            value: unpacked ? `${count} monster${count === 1 ? '' : 's'}` : 'its walls don’t unpack',
            children: [
                { name: 'Walls', offset: at, length: PART_WALLS, value: unpacked ? 'the maze as it stands' : 'damaged', children: wallFields.length ? wallFields : undefined },
                { name: 'Monsters', offset: at + PART_WALLS, length: 30 * PART_MONSTER, value: `${count} of 30`, children: monsters },
            ],
        },
        walls: unpacked?.walls ?? null,
        monsters: count,
    };
}
