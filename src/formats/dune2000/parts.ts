import { n, plural, type BitPart, type FieldReader } from '../../core/field-reader';

/**
 * What Dune 2000's readers share: the houses, the units its numbers are in, and colors as its files store them.
 *
 * A tick is one step of the game, 25 to a second of game time (D2kEditor's help for its events, MIT). Distances are in
 * pixels, 32 to a cell, and speeds in 65,536ths of a pixel per tick, as OpenD2K uses them (src/game/movement.cpp,
 * projectiles.cpp; GPL 3, facts only).
 */

export const HOUSES = ['Atreides', 'Harkonnen', 'Ordos', 'Emperor', 'Fremen', 'Smugglers', 'Mercenaries', 'Sandworm'];
/** The three a player can choose. */
export const PLAYABLE = HOUSES.slice(0, 3);

/** The houses whose bits are set. */
export const housesOf = (mask: number) => (mask === 0xff ? 'Every house' : HOUSES.filter((_, i) => mask & (1 << i)).join(', ') || 'None');
export const HOUSE_BITS: BitPart[] = HOUSES.map((house, i) => [i, 1, house, undefined, `Bit ${i}: whether it’s for the ${house === 'Sandworm' ? 'sandworms’ side' : house}.`]);

const round = (v: number, places: number) => Number(v.toFixed(places)).toLocaleString('en-US');

/** A length of time, with what it comes to in the game's seconds. */
export const ticks = (v: number) => (Math.abs(v) < 2 ? plural(v, 'tick') : `${n(v)} ticks (${round(v / 25, 1)} s)`);
/** A distance in pixels, with what it comes to in cells. */
export const pixels = (v: number) => (Math.abs(v) < 16 ? plural(v, 'pixel') : `${n(v)} pixels (${round(v / 32, 2)} cells)`);
/** A speed, in 65,536ths of a pixel per tick. */
export const perTick = (v: number) => `${round(v / 65536, 3)} ${v === 65536 ? 'pixel' : 'pixels'} per tick`;
/** An index with what it names; none below 0. */
export const named = (v: number, name: string | undefined, what: string) => (v < 0 ? 'None' : name ? `${name} (${v})` : `${what} ${v}`);

/** A 5:5:5 RGB color (red highest) as 8 bits each. */
export function rgb555Hex(v: number): string {
    const five = (x: number) => ((x << 3) | (x >> 2)).toString(16).padStart(2, '0');
    return `#${five((v >> 10) & 31)}${five((v >> 5) & 31)}${five(v & 31)}`;
}

const COLOR_PARTS: BitPart[] = [
    [10, 5, 'Red', undefined, 'Bits 10 to 14: how much red, from 0 to 31.'],
    [5, 5, 'Green', undefined, 'Bits 5 to 9: how much green, from 0 to 31.'],
    [0, 5, 'Blue', undefined, 'Bits 0 to 4: how much blue, from 0 to 31.'],
];
/** A 5:5:5 RGB color, and its parts. */
export const colorField = (r: FieldReader, name: string, term: string | undefined, note: string) => r.bits(name, term, 2, COLOR_PARTS, note, rgb555Hex);
