import { notBrokenDown, type Budget, type FieldReader } from '../../core/field-reader';
import type { Field } from '../../core/types';
import { lcw, type DecodeInfo } from '../westwood/compression';
import { cpsKind } from '../westwood/sniff';

/**
 * What Eye of the Beholder's files share: a level is 32 × 32 cells, a cell's number is y × 32 + x (going north takes
 * 32 off it), a cell has four sides (north, east, south, west), and most of the level's files are packed the way
 * Westwood's CPS pictures are.
 */

export const MAZE_SIZE = 32;
export const CELLS = MAZE_SIZE * MAZE_SIZE;
export const SIDES = ['north', 'east', 'south', 'west'] as const;

/** A cell's number as the game counts them, in words: "(10, 4)", x then y. */
export function cellName(block: number): string {
    return `(${block & 31}, ${(block >> 5) & 31})`;
}

/** What a cell's number is, for the note of a field that has one. */
export const CELL_NOTE = 'Cells are numbered from 0, row by row from the northwest corner, 32 in each row. It’s shown as (column, row).';

/** A direction (0 to 3), in words. */
export const direction = (d: number): string => SIDES[d] ?? `${d}`;

/** A fixed-width name as the game's files have them: text up to a NUL, then anything (the game's own leftovers). */
export function nameAt(data: Uint8Array, at: number, width: number): string | null {
    let s = '';
    for (let i = 0; i < width && at + i < data.length; i++) {
        const c = data[at + i];
        if (!c) return s;
        if (c < 0x20 || c > 0x7e) return null;
        s += String.fromCharCode(c);
    }
    return null;
}

/**
 * The file inside one packed CPS-style (Eye of the Beholder packs its .INF, .VCN and .ECN files so), or the bytes as
 * they are when they aren't packed: what a reader of one of those gets when it finds it among the files open.
 */
export function unpacked(data: Uint8Array): Uint8Array | null {
    if (cpsKind(data) !== 'packed') return data;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const [compression, size, palette] = [view.getUint16(2, true), view.getUint32(4, true), view.getUint16(8, true)];
    if (compression !== 4 && compression !== 0) return null;
    const out = new Uint8Array(size);
    if (compression === 0) {
        out.set(data.subarray(10 + palette, 10 + palette + size));
        return out;
    }
    const info: DecodeInfo = { read: 0, ended: false, badRefs: 0 };
    const written = lcw(data, out, 10 + palette, info);
    return written === size && !info.badRefs ? out : null;
}

/** The first companion found under this name that unpacks and passes `fits`, and where it was. */
export function companion(
    find: ((name: string) => { data: Uint8Array; source: string }[]) | undefined,
    name: string,
    fits: (data: Uint8Array) => boolean
): { data: Uint8Array; source: string } | undefined {
    for (const c of find?.(name) ?? []) {
        const data = unpacked(c.data);
        if (data && fits(data)) return { data, source: c.source };
    }
    return undefined;
}

/** The file's name without its extension, as the game names a level's files after each other (BRICK.VCN, BRICK.VMP). */
export const stemOf = (name: string | null): string | null =>
    name
        ?.split(/[\\/]/)
        .at(-1)
        ?.replace(/\.[^.]*$/, '') ?? null;

/** Adds what `read` makes when there's room for more, or says the rest isn't broken down. Returns whether there was. */
export function within(r: FieldReader, budget: Budget, end: number, rest: string, read: () => Field | null): boolean {
    if (!budget.open) {
        r.push(notBrokenDown(r.at, end - r.at, rest));
        r.at = end;
        return false;
    }
    const f = read();
    if (f) budget.take(f);
    return true;
}
