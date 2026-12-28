import { FieldReader } from '../../core/field-reader';
import type { FormatParser, Link } from '../../core/types';
import { companion, MAZE_SIZE, SIDES, stemOf } from './common';
import { FIXED, fixedKind, fixedName, infWallKinds, mazeMap, type WallKind } from './maze-map';
import { MAZE_HEADER, sniffInf, sniffMaze } from './sniff';

/**
 * An Eye of the Beholder maze (LEVEL1.MAZ to LEVEL12.MAZ): the level's 32 × 32 cells as they start, each four numbers,
 * one for each side (north, east, south, west), saying what that side is. A few numbers mean the same on every level
 * (0 nothing, 1 and 2 walls, 3 to 22 doors, 23 and 24 stairs); the level's .INF says what the rest are (which wall is
 * drawn, with which decoration, and what can pass), and its script can change any side as the game goes on. The
 * width, height and size of a cell at the start are only there to read: the game's are fixed.
 * See https://moddingwiki.shikadi.net/wiki/Eye_of_the_Beholder_Maze_Format.
 */

const INF_KINDS: Record<WallKind, string> = {
    open: 'nothing drawn',
    wall: 'wall',
    door: 'door',
    up: 'stairs up',
    down: 'stairs down',
    portal: 'portal or teleporter',
    decoration: 'something on the floor or ceiling',
    other: 'another kind of wall',
    unset: 'nothing',
};
const SIDE_NOTE = 'What this side of the cell is. 0 to 24 mean the same on every level; the level’s .INF says what the higher ones are, and its script can change any of them.';

const parser: FormatParser = {
    parse(data, context) {
        if (!sniffMaze(data)) throw new Error('This isn’t an Eye of the Beholder maze (MAZ): it has to start 32, 32, 4 and hold 1,024 cells of 4 bytes.');
        const walls = data.subarray(MAZE_HEADER);

        // The level's .INF says what its own numbers are.
        const links: Link[] = [];
        let kinds: Map<number, WallKind> | null = null;
        const stem = stemOf(context.name);
        if (stem && /^level\d+$/i.test(stem) && context.find) {
            const inf = companion(context.find, `${stem}.INF`, sniffInf);
            links.push({ name: `${stem}.INF`, role: 'What its numbers are', source: inf?.source });
            if (inf) kinds = infWallKinds(inf.data);
        }
        // With the .INF, a number it doesn't set up past the game's own is nothing: the game clears them as each level loads.
        const kindOf = (v: number): WallKind => kinds?.get(v) ?? (kinds && v > FIXED ? 'unset' : fixedKind(v));
        const named = (v: number) => {
            const kind = kinds?.get(v);
            if (kind) return `${v} (${INF_KINDS[kind]}, as ${stem}.INF sets it up)`;
            if (kinds && v > FIXED) return `${v} (not set up in ${stem}.INF: nothing)`;
            const name = fixedName(v);
            return name ? `${v} (${v > FIXED ? 'usually ' : ''}${name})` : `${v}`;
        };

        const r = new FieldReader(data, 0);
        r.u16('Width', undefined, { note: 'How many cells each row has. It’s only there to read: the game’s mazes are all 32 × 32.' });
        r.u16('Height', undefined, { note: 'How many rows of cells there are. The game doesn’t use this either.' });
        r.u16('Bytes per cell', undefined, { note: 'How many bytes each cell takes: one for each of its sides.' });
        r.group(
            'Cells',
            undefined,
            () => {
                for (let y = 0; y < MAZE_SIZE; y++)
                    r.group(
                        `Row ${y}`,
                        undefined,
                        () => {
                            for (let x = 0; x < MAZE_SIZE; x++)
                                r.group(
                                    `(${x}, ${y})`,
                                    undefined,
                                    () => {
                                        const sides = [...data.subarray(r.at, r.at + 4)];
                                        for (const side of SIDES) r.u8(side[0].toUpperCase() + side.slice(1), side.toUpperCase(), { show: named, note: SIDE_NOTE });
                                        return sides.join(', ');
                                    },
                                    `The cell in column ${x} of row ${y}, both counted from 0: its north, east, south and west sides, as seen from outside the cell.`
                                );
                            return '32 cells';
                        },
                        'A row of cells, from west to east.'
                    );
                return '32 rows of 32';
            },
            'The level’s cells as a new game starts, from the northwest corner. Each is a square the party can stand in, or solid rock.'
        );

        const count = (kind: WallKind) => {
            let n = 0;
            for (let i = 0; i < walls.length; i++) if (kindOf(walls[i]) === kind) n++;
            return n;
        };
        // Numbers the .INF doesn't set up: the game draws nothing for them. Level 1 has one (53), on the west side of (2, 4).
        const unset = kinds ? [...new Set([...walls].filter((v) => v > FIXED && !kinds!.has(v)))].sort((a, b) => a - b) : [];

        return {
            title: 'Maze (Eye of the Beholder MAZ)',
            summary: [
                ['Cells', `${MAZE_SIZE} × ${MAZE_SIZE}`],
                ['Doors', `${count('door').toLocaleString('en-US')} sides`],
                ['Stairs', `${count('up')} up, ${count('down')} down`],
                ['Numbers', kinds ? `as ${stem}.INF sets them up` : 'the usual ones: the level’s .INF isn’t open'],
                ...(unset.length ? ([['Not set up', `${unset.join(', ')}: drawn as nothing`]] as [string, string][]) : []),
            ],
            fields: r.fields,
            preview: mazeMap(walls, kindOf),
            links,
            wanted: kinds || !context.find || !stem ? undefined : `Open ${stem}.INF (in the same EOBDATA PAK) as well, to know what the level’s own numbers are.`,
            end: data.length,
            warnings: [],
        };
    },
};

export default parser;
