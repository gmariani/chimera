import type { IndexedImage, Preview } from '../../core/types';
import { CELLS, MAZE_SIZE } from './common';
import { infLayout } from './sniff';

/**
 * A level's map from above, drawn from its cells' four sides (north, east, south, west: a number each, what that side
 * of the cell is). The game sets up 1 to 24 itself as each level loads (walls, doors, stairs: ScummVM's resetWallData)
 * and clears the rest; the level's .INF sets up the rest, and can change the first ones too. Without the .INF, the
 * ModdingWiki's maze page says what the game's own ones are (https://moddingwiki.shikadi.net/wiki/Eye_of_the_Beholder_Maze_Format).
 * Its list of the ones past them (25 to 45) doesn't fit the game: in all 12 levels' .INF files the niche is 29, not 30, the
 * stuck doors are 30 and 31, not 31 and 32, and the teleporter is 52, not 45, as in ScummVM (eobcommon.cpp; facts only).
 * The ones here are those that mean the same in every level.
 */

export type WallKind = 'open' | 'wall' | 'door' | 'up' | 'down' | 'portal' | 'decoration' | 'other' | 'unset';

/** The numbers the game sets up itself. */
export const FIXED = 24;
/** The game draws moving stars for this number, whatever the .INF says of it. */
export const TELEPORTER = 52;

/** What a side's number usually is, when the level's .INF isn't there to say. */
export function fixedKind(v: number): WallKind {
    if (v === 0) return 'open';
    if (v === 1 || v === 2) return 'wall';
    if ((v >= 3 && v <= 22) || v === 30 || v === 31) return 'door';
    if (v === 23) return 'up';
    if (v === 24) return 'down';
    if (v === 25) return 'open';
    if (v === TELEPORTER) return 'portal';
    if (v >= 26 && v <= 29) return 'decoration';
    return 'other';
}

const LEVELS_OWN: Record<number, string> = {
    23: 'stairs up',
    24: 'stairs down',
    25: 'nothing, but monsters can’t pass',
    26: 'something on the floor or ceiling',
    27: 'pit',
    28: 'something on the floor or ceiling',
    29: 'niche',
    30: 'stuck door, the first kind',
    31: 'stuck door, the second kind',
    [TELEPORTER]: 'teleporter',
};
/** The fixed numbers, in words, for a cell's fields. A door goes from closed (3, 8, 13, 18) to open (4 more), as a saved game's maze shows the doors the party opened. */
export function fixedName(v: number): string | null {
    if (v === 0) return 'nothing';
    if (v === 1 || v === 2) return 'wall';
    if (v >= 3 && v <= 22)
        return `door, ${v <= 12 ? 'the first' : 'the second'} kind, ${(v - 3) % 10 < 5 ? 'with a button' : 'no button'}, ${['closed', 'partly open', 'partly open', 'partly open', 'open'][(v - 3) % 5]}`;
    return LEVELS_OWN[v] ?? null;
}

const COLORS: [WallKind | 'floor' | 'rock' | 'party', string, [number, number, number]][] = [
    ['floor', 'Floor', [34, 40, 56]],
    ['rock', 'Rock', [10, 12, 18]],
    ['wall', 'Wall', [170, 176, 190]],
    ['door', 'Door', [214, 140, 60]],
    ['up', 'Stairs up', [90, 200, 120]],
    ['down', 'Stairs down', [60, 150, 210]],
    ['portal', 'Portal or teleporter', [190, 110, 220]],
    ['decoration', 'Something on the floor or wall', [220, 210, 90]],
    ['other', 'Set up by the level’s .INF', [200, 80, 80]],
    ['unset', 'Not set up: the game draws nothing and lets nothing through', [120, 40, 40]],
    ['party', 'The party', [200, 255, 0]],
];
const INDEX = new Map(COLORS.map(([k], i) => [k, i + 1]));
const CELL = 8;

/** The map, its colors and their key. `party` marks a cell. */
export function mazeMap(walls: Uint8Array, kindOf: (v: number) => WallKind, party?: number): Preview {
    const size = MAZE_SIZE * CELL;
    const image: IndexedImage = { width: size, height: size, pixels: new Uint8Array(size * size) };
    const set = (x: number, y: number, kind: string) => {
        if (x >= 0 && y >= 0 && x < size && y < size) image.pixels[y * size + x] = INDEX.get(kind as WallKind)!;
    };
    for (let cell = 0; cell < CELLS; cell++) {
        const [x0, y0] = [(cell % MAZE_SIZE) * CELL, Math.floor(cell / MAZE_SIZE) * CELL];
        const sides = [0, 1, 2, 3].map((s) => kindOf(walls[cell * 4 + s]));
        const solid = sides.every((k) => k === 'wall');
        for (let y = 0; y < CELL; y++) for (let x = 0; x < CELL; x++) set(x0 + x, y0 + y, solid ? 'rock' : 'floor');
        if (solid) continue;
        sides.forEach((kind, side) => {
            if (kind === 'open') return;
            // Walls a pixel thick along the side; anything else two, to stand out.
            const thick = kind === 'wall' ? 1 : 2;
            for (let i = 0; i < CELL; i++)
                for (let t = 0; t < thick; t++) {
                    if (side === 0) set(x0 + i, y0 + t, kind);
                    if (side === 1) set(x0 + CELL - 1 - t, y0 + i, kind);
                    if (side === 2) set(x0 + i, y0 + CELL - 1 - t, kind);
                    if (side === 3) set(x0 + t, y0 + i, kind);
                }
        });
    }
    if (party !== undefined && party >= 0 && party < CELLS) {
        const [x0, y0] = [(party % MAZE_SIZE) * CELL, Math.floor(party / MAZE_SIZE) * CELL];
        for (let y = 2; y < 6; y++) for (let x = 2; x < 6; x++) set(x0 + x, y0 + y, 'party');
    }
    const palette = new Uint8Array(768);
    COLORS.forEach(([, , rgb], i) => palette.set(rgb, (i + 1) * 3));
    const used = new Set(image.pixels);
    return { kind: 'images', frames: [image], palette, legend: COLORS.map(([, label], i) => ({ label, index: i + 1 })).filter((l) => used.has(l.index)) };
}

/** What the level's .INF says each maze number is (its 0xFB commands), or null when it isn't one. */
export function infWallKinds(inf: Uint8Array): Map<number, WallKind> | null {
    const layout = infLayout(inf);
    if (!layout) return null;
    const kinds = new Map<number, WallKind>();
    for (const { at, code } of layout.commands) {
        if (code !== 0xfb) continue;
        const [index, wall, decoration] = [inf[at + 1], inf[at + 2], inf[at + 3]];
        const drawn: WallKind[] = ['wall', 'wall', 'door', 'up', 'down', 'portal'];
        kinds.set(index, index === TELEPORTER ? 'portal' : wall === 0 ? (decoration === 0xff ? 'open' : 'decoration') : (drawn[wall - 1] ?? 'other'));
    }
    return kinds;
}
