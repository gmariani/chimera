import type { IndexedImage } from '../../core/types';
import { BACKDROP, VCN_HEADER, WALL_TILES } from './sniff';

/**
 * Drawing Eye of the Beholder's view of the dungeon, as the game does: a window of 22 × 15 tiles of 8 × 8 pixels
 * (176 × 120), the floor and ceiling first (the VMP's first 330 tile numbers), then the walls in view over them, each
 * placed by a table of where a wall at each of 25 places in view goes. A tile number's top bit says to draw the tile
 * over the floor and ceiling, letting them show through its color 0; the next says to draw it mirrored.
 *
 * The tiles' colors go through one of the VCN's two tables of 16 (the floor and ceiling's, or the walls'), then the
 * level's palette; the EGA version's tiles are the EGA's colors themselves.
 *
 * How the tiles are put together is as ScummVM draws them (engines/kyra/engine/scene_rpg.cpp, GPL 3; facts only); the
 * table of where each wall goes is the ModdingWiki's (https://moddingwiki.shikadi.net/wiki/Eye_of_the_Beholder_VMP_Format).
 */

export const VIEW_COLUMNS = 22;
export const VIEW_ROWS = 15;

export interface Tiles {
    count: number;
    /** The floor and ceiling's 16 colors, and the walls': numbers in the level's palette. */
    back: Uint8Array;
    wall: Uint8Array;
    pixels: Uint8Array;
    /** The EGA version: its color tables are empty, and its pixels are the EGA's colors themselves. */
    ega: boolean;
}

export function readTiles(data: Uint8Array): Tiles {
    const count = data[0] | (data[1] << 8);
    const [back, wall] = [data.subarray(2, 18), data.subarray(18, 34)];
    return { count, back, wall, pixels: data.subarray(VCN_HEADER), ega: back.every((v) => !v) && wall.every((v) => !v) };
}

/** Draws one tile at (x, y): through `colors` (or as is, for EGA), mirrored, and, when `over`, leaving color 0 as it was. */
export function drawTile(image: IndexedImage, tiles: Tiles, tile: number, x: number, y: number, colors: Uint8Array, flip: boolean, over = false): void {
    if (tile >= tiles.count) return;
    const src = tile * 32;
    for (let row = 0; row < 8; row++) {
        for (let col = 0; col < 8; col++) {
            const byte = tiles.pixels[src + row * 4 + (col >> 1)];
            const nibble = col & 1 ? byte & 15 : byte >> 4;
            const color = tiles.ega ? nibble : colors[nibble];
            if (over && !color) continue;
            const px = x + (flip ? 7 - col : col);
            if (px >= 0 && px < image.width && y + row < image.height) image.pixels[(y + row) * image.width + px] = color;
        }
    }
}

/** Every tile, 32 to a row, through one of the color tables. */
export function tileSheet(tiles: Tiles, colors: Uint8Array): IndexedImage {
    const perRow = 32;
    const image = { width: perRow * 8, height: Math.ceil(tiles.count / perRow) * 8, pixels: new Uint8Array(0) };
    image.pixels = new Uint8Array(image.width * image.height);
    for (let t = 0; t < tiles.count; t++) drawTile(image, tiles, t, (t % perRow) * 8, Math.floor(t / perRow) * 8, colors, false);
    return image;
}

/**
 * Where a wall at each place in view goes, from far to near, as the ModdingWiki's table has it: where its tile numbers
 * start among the wall's 431, where it goes in the window (x + 22 × y), its height and its width in tiles, the tile
 * numbers to skip after each row, and whether it's drawn mirrored (the walls on the right). The wiki calls the third and
 * fourth width and height, but its numbers fit the other way round: the wall beside the party (P) is 15 tiles tall and 3
 * across, and the wall in front of it (N) 12 tall and 16 across, the last 192 of the wall's 431. The places are the cells in view,
 * lettered from the far left (A) to the cells either side of the party (P, Q), and which side of the cell faces the party.
 */
export const WALL_PLACES: Record<string, [number, number, number, number, number, boolean]> = {
    'A-east': [104, 66, 5, 1, 2, false],
    'B-east': [102, 68, 5, 3, 0, false],
    'C-east': [97, 74, 5, 1, 0, false],
    'E-west': [97, 79, 5, 1, 0, true],
    'F-west': [102, 83, 5, 3, 0, true],
    'G-west': [104, 87, 5, 1, 2, true],
    'B-south': [133, 66, 5, 2, 4, false],
    'C-south': [129, 68, 5, 6, 0, false],
    'D-south': [129, 74, 5, 6, 0, false],
    'E-south': [129, 80, 5, 6, 0, false],
    'F-south': [129, 86, 5, 2, 4, false],
    'H-east': [117, 66, 6, 2, 0, false],
    'I-east': [81, 50, 8, 2, 0, false],
    'K-west': [81, 58, 8, 2, 0, true],
    'L-west': [117, 86, 6, 2, 0, true],
    'I-south': [163, 44, 8, 6, 4, false],
    'J-south': [159, 50, 8, 10, 0, false],
    'K-south': [159, 60, 8, 6, 4, false],
    'M-east': [45, 25, 12, 3, 0, false],
    'O-west': [45, 38, 12, 3, 0, true],
    'M-south': [252, 22, 12, 3, 13, false],
    'O-south': [239, 41, 12, 3, 13, false],
    'N-south': [239, 25, 12, 16, 0, false],
    'P-east': [0, 0, 15, 3, 0, false],
    'Q-west': [0, 19, 15, 3, 0, true],
};

/** A corridor three cells long, walled on both sides and at its end; and a wall right in front of the party. */
export const CORRIDOR = ['C-east', 'E-west', 'D-south', 'I-east', 'K-west', 'M-east', 'O-west', 'P-east', 'Q-west'];
export const FACING = ['N-south'];

/** The view's tile numbers: the floor and ceiling, with walls of one kind (1 and up) at the places named, far ones first. */
export function viewTiles(vmp: Uint16Array, kind: number, places: string[]): Uint16Array {
    const out = new Uint16Array(BACKDROP);
    const base = BACKDROP + (kind - 1) * WALL_TILES;
    for (const place of places) {
        const [start, at, height, width, skip, mirrored] = WALL_PLACES[place];
        let offset = start;
        for (let row = 0; row < height; row++) {
            for (let col = 0; col < width; col++) {
                const cell = at + row * VIEW_COLUMNS + (mirrored ? width - 1 - col : col);
                const tile = vmp[base + offset] ?? 0;
                if (tile && cell < BACKDROP) out[cell] = mirrored ? tile ^ 0x4000 : tile;
                offset++;
            }
            offset += skip;
        }
    }
    return out;
}

/** The view drawn: the floor and ceiling (the VMP's first 330 numbers), with `walls` over them. */
export function drawView(tiles: Tiles, vmp: Uint16Array, walls: Uint16Array): IndexedImage {
    const image = { width: VIEW_COLUMNS * 8, height: VIEW_ROWS * 8, pixels: new Uint8Array(VIEW_COLUMNS * 8 * VIEW_ROWS * 8) };
    for (let i = 0; i < BACKDROP; i++) {
        const [x, y] = [(i % VIEW_COLUMNS) * 8, Math.floor(i / VIEW_COLUMNS) * 8];
        const wall = walls[i];
        const floor = vmp[i] ?? 0;
        // A wall tile alone, unless it's 0 or marked to go over the floor and ceiling.
        if (wall & 0x3fff && !(wall & 0x8000)) {
            drawTile(image, tiles, wall & 0x3fff, x, y, tiles.wall, !!(wall & 0x4000));
            continue;
        }
        drawTile(image, tiles, floor & 0x3fff, x, y, tiles.back, !!(floor & 0x4000));
        if (wall & 0x8000) drawTile(image, tiles, wall & 0x3fff, x, y, tiles.wall, !!(wall & 0x4000), true);
    }
    return image;
}
