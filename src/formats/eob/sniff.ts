import { lcw, type DecodeInfo } from '../westwood/compression';
import { CELLS, nameAt } from './common';

/**
 * What tells Eye of the Beholder's files from other bytes, and where their parts are: the readers use the same layouts.
 * Most have no signature, but their sizes add up exactly from the counts in them, and their values have narrow ranges.
 */

const u16 = (data: Uint8Array, at: number) => data[at] | (data[at + 1] << 8);

/** Font v2: the size of the rest, 128 offsets, the height and the width (at most 8); every offset inside the file. */
export const FONT_HEADER = 0x104;
export function sniffEobFont(data: Uint8Array): boolean {
    if (data.length <= FONT_HEADER || u16(data, 0) + 2 !== data.length) return false;
    const [height, width] = [data[0x102], data[0x103]];
    if (!height || !width || width > 8) return false;
    for (let c = 0; c < 128; c++) {
        const at = u16(data, 2 + c * 2);
        if (at < FONT_HEADER || at + height > data.length) return false;
    }
    return true;
}

/** VCN (and the EGA version, ECN): a tile count, 2 × 16 colors, then the tiles, 32 bytes each, the first left empty. */
export const VCN_HEADER = 34;
export function sniffVcn(data: Uint8Array): boolean {
    const count = u16(data, 0);
    if (count < 2 || data.length !== VCN_HEADER + count * 32) return false;
    // The first tile is see-through, all zeros; the rest have something in them.
    return data.subarray(VCN_HEADER, VCN_HEADER + 32).every((b) => !b) && data.subarray(VCN_HEADER + 32).some((b) => b);
}

/** VMP (and EMP): a count of tile numbers, then the numbers: 330 for the floor and ceiling, 431 for each kind of wall. */
export const BACKDROP = 330;
export const WALL_TILES = 431;
export function sniffVmp(data: Uint8Array): boolean {
    const count = u16(data, 0);
    return count > BACKDROP && (count - BACKDROP) % WALL_TILES === 0 && data.length === 2 + count * 2;
}

/** MAZ: width 32, height 32, 4 bytes a cell, then each cell's four sides. */
export const MAZE_HEADER = 6;
export function sniffMaze(data: Uint8Array): boolean {
    return data.length === MAZE_HEADER + CELLS * 4 && u16(data, 0) === 32 && u16(data, 2) === 32 && u16(data, 4) === 4;
}

export interface InfLayout {
    triggersAt: number;
    /** Monster groups' timers: pairs of group and ticks, ended by 0xFF. */
    timers: [number, number][];
    timersEnd: number;
    monstersAt: number;
    decorationsAt: number;
    commands: { at: number; code: number }[];
    scriptAt: number;
    triggers: number;
}

/** Where a level's header ends: the 3 file names, the doors, the timers and the 2 kinds of monster. */
export const INF_TIMERS = 73;
export const INF_MONSTERS = 30;
export const INF_MONSTER = 14;
export const INF_TRIGGER = 5;

/**
 * An Eye of the Beholder level's .INF, unpacked: where each part is, or null when its parts don't add up. Its header
 * (file names, doors, timers, monster pictures), the 30 monsters it starts with, the walls and decorations it sets up
 * (commands 0xEC and 0xFB), its script, and then where the script starts for each cell that runs it.
 */
export function infLayout(data: Uint8Array): InfLayout | null {
    if (data.length < INF_TIMERS + 3) return null;
    const triggersAt = u16(data, 0);
    if (triggersAt + 2 > data.length) return null;
    const maze = nameAt(data, 2, 12);
    if (!maze || !/\.maz$/i.test(maze) || nameAt(data, 14, 12) === null) return null;
    for (const at of [47, 60]) if (data[at] !== 0xff && nameAt(data, at + 1, 12) === null) return null;
    const timers: [number, number][] = [];
    let at = INF_TIMERS;
    while (data[at] !== 0xff) {
        if (timers.length >= 8 || at + 2 > triggersAt) return null;
        timers.push([data[at], data[at + 1]]);
        at += 2;
    }
    const timersEnd = at + 1;
    const decorationsAt = timersEnd + INF_MONSTERS * INF_MONSTER;
    if (decorationsAt + 2 > triggersAt) return null;
    const commands: { at: number; code: number }[] = [];
    at = decorationsAt + 2;
    for (let i = 0, n = u16(data, decorationsAt); i < n; i++) {
        const code = data[at];
        const size = code === 0xec ? 25 : code === 0xfb ? 6 : 0;
        if (!size || at + size > triggersAt) return null;
        if (code === 0xec && (!nameAt(data, at + 1, 12) || !nameAt(data, at + 13, 12))) return null;
        commands.push({ at, code });
        at += size;
    }
    const triggers = u16(data, triggersAt);
    if (triggersAt + 2 + triggers * INF_TRIGGER !== data.length) return null;
    return { triggersAt, timers, timersEnd, monstersAt: timersEnd, decorationsAt, commands, scriptAt: at, triggers };
}
export const sniffInf = (data: Uint8Array): boolean => infLayout(data) !== null;

/** Decorations (.DAT): a count, 52 bytes each, then a count of rectangles, 8 bytes each, and nothing after. */
export const DECORATION = 52;
export function decorationCounts(data: Uint8Array): { decorations: number; rectangles: number; rectanglesAt: number } | null {
    const decorations = u16(data, 0);
    const rectanglesAt = 2 + decorations * DECORATION;
    if (!decorations || rectanglesAt + 2 > data.length) return null;
    const rectangles = u16(data, rectanglesAt);
    if (!rectangles || rectanglesAt + 2 + rectangles * 8 !== data.length) return null;
    for (let d = 0; d < decorations; d++) {
        const at = 2 + d * DECORATION;
        for (let i = 0; i < 10; i++) if (data[at + i] !== 0xff && data[at + i] >= rectangles) return null;
        if (data[at + 10] >= decorations) return null;
    }
    return { decorations, rectangles, rectanglesAt };
}
export const sniffDecorations = (data: Uint8Array): boolean => decorationCounts(data) !== null;

/** ITEM.DAT: a count of items, 14 bytes each, then a count of names, 35 bytes each. */
export const ITEM = 14;
export const ITEM_NAME = 35;
export function itemCounts(data: Uint8Array): { items: number; names: number; namesAt: number } | null {
    const items = u16(data, 0);
    const namesAt = 2 + items * ITEM;
    if (!items || namesAt + 2 > data.length) return null;
    const names = u16(data, namesAt);
    if (!names || namesAt + 2 + names * ITEM_NAME !== data.length) return null;
    for (let i = 0; i < names; i++) if (nameAt(data, namesAt + 2 + i * ITEM_NAME, ITEM_NAME) === null) return null;
    return { items, names, namesAt };
}
export const sniffItems = (data: Uint8Array): boolean => itemCounts(data) !== null;

/** ITEMTYPE.DAT: a count of item types, 16 bytes each. */
export const ITEM_TYPE = 16;
export function sniffItemTypes(data: Uint8Array): boolean {
    const count = u16(data, 0);
    if (!count || count > 255 || data.length !== 2 + count * ITEM_TYPE) return false;
    // Hands an item takes: 0 to 2; dice: at most 20 of them, of at most 100 sides.
    for (let i = 0; i < count; i++) {
        const at = 2 + i * ITEM_TYPE;
        if (data[at + 6] > 2 || data[at + 7] > 20 || data[at + 8] > 100 || data[at + 10] > 20 || data[at + 11] > 100) return false;
    }
    return true;
}

/** A level's saved state, in the save game and LEVELS.TMP: the walls packed into 1,200 bytes, then 30 monsters. */
export const PART = 2040;
export const PART_WALLS = 1200;
export const PART_MONSTER = 28;
export const MONSTER_SLOTS = 30;
export const LEVELS = 12;

/** A part's walls, unpacked, and where their packed data ends; null when it doesn't unpack to the 4,096 bytes of a level. */
export function partWalls(data: Uint8Array, at: number): { walls: Uint8Array; end: number } | null {
    if (at + PART > data.length) return null;
    const walls = new Uint8Array(CELLS * 4);
    const info: DecodeInfo = { read: 0, ended: false, badRefs: 0 };
    const written = lcw(data.subarray(at, at + PART_WALLS), walls, 0, info);
    return written === walls.length && info.ended && !info.badRefs ? { walls, end: at + info.read } : null;
}

/** Zeros: a level the party hasn't been to. */
export const emptyPart = (data: Uint8Array, at: number): boolean => data.subarray(at, at + PART).every((b) => !b);

/** LEVELS.TMP: the 12 levels' states, one after another, each unpacking to a level's walls or all zeros. */
export function sniffLevelStates(data: Uint8Array): boolean {
    if (data.length !== LEVELS * PART) return false;
    let any = false;
    for (let i = 0; i < LEVELS; i++) {
        if (emptyPart(data, i * PART)) continue;
        if (!partWalls(data, i * PART)) return false;
        any = true;
    }
    return any;
}

/** EOBDATA.SAV: 6 characters of 243 bytes, the party, the script's flags, 500 items, the 12 levels, 6 item types. */
export const CHARACTER = 243;
export const SAVE_ITEMS = 500;
export const SAVE_SIZE = 6 * CHARACTER + 12 + 13 * 4 + SAVE_ITEMS * ITEM + LEVELS * PART + 3 + 6 * ITEM_TYPE;
export function sniffSave(data: Uint8Array): boolean {
    if (data.length !== SAVE_SIZE) return false;
    for (let c = 0; c < 6; c++) if (nameAt(data, c * CHARACTER + 2, 11) === null) return false;
    return true;
}
