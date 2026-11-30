import { field } from '../../core/bytes';
import type { Field, FormatParser, Link } from '../../core/types';
import { CELLS, companion, MAZE_SIZE, SIDES, stemOf } from './common';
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
            if (kind) return `${v} (${kind === 'open' ? 'nothing drawn' : kind} as ${stem}.INF sets it up)`;
            if (kinds && v > FIXED) return `${v} (not set up in ${stem}.INF: nothing)`;
            const name = fixedName(v);
            return name ? `${v} (${v > FIXED ? 'usually ' : ''}${name})` : `${v}`;
        };

        const rows: Field[] = Array.from({ length: MAZE_SIZE }, (_, y) => {
            const at = MAZE_HEADER + y * MAZE_SIZE * 4;
            return {
                name: `Row ${y}`,
                offset: at,
                length: MAZE_SIZE * 4,
                children: Array.from({ length: MAZE_SIZE }, (_, x) => {
                    const cell = (y * MAZE_SIZE + x) * 4;
                    const sides = [...walls.subarray(cell, cell + 4)];
                    return {
                        name: `(${x}, ${y})`,
                        offset: MAZE_HEADER + cell,
                        length: 4,
                        value: sides.join(', '),
                        children: sides.map((v, s) => field(SIDES[s][0].toUpperCase() + SIDES[s].slice(1), MAZE_HEADER + cell + s, 1, named(v))),
                    };
                }),
            };
        });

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
            fields: [
                field('Width', 0, 2, 32, 'In cells. Only there to read: the game’s mazes are all 32 × 32.'),
                field('Height', 2, 2, 32),
                field('Cell size', 4, 2, 4, 'Bytes a cell: one for each side.'),
                { name: 'Cells', offset: MAZE_HEADER, length: CELLS * 4, value: '32 rows of 32', note: 'Each cell’s north, east, south and west side.', children: rows },
            ],
            preview: mazeMap(walls, kindOf),
            links,
            wanted: kinds || !context.find || !stem ? undefined : `Open ${stem}.INF (in the same EOBDATA PAK) as well, to know what the level’s own numbers are.`,
            end: data.length,
            warnings: [],
        };
    },
};

export default parser;
