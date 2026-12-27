import type { BitPart } from '../../core/field-reader';

/**
 * The names of Dune 2000's behaviors, flags and special uses of its templates, as D2kEditor's config/game_lists.ini and
 * _structures.pas have them (https://github.com/jkoncick/D2kEditor). Changed from the original: the INI and Pascal
 * constants made TypeScript tables, abbreviations written out, the flags with no name of their own left out, and a
 * sentence on each flag added. Its notice:
 *
 *   The MIT License (MIT)
 *
 *   Copyright (c) 2016
 *
 *   Permission is hereby granted, free of charge, to any person obtaining a copy
 *   of this software and associated documentation files (the "Software"), to deal
 *   in the Software without restriction, including without limitation the rights
 *   to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 *   copies of the Software, and to permit persons to whom the Software is
 *   furnished to do so, subject to the following conditions:
 *
 *   The above copyright notice and this permission notice shall be included in all
 *   copies or substantial portions of the Software.
 *
 *   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 *   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 *   FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 *   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 *   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 *   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 *   SOFTWARE.
 *
 */

export const UNIT_BEHAVIORS: Record<number, string> = {
    0: 'None',
    1: 'Harvester',
    2: 'Carryall',
    3: 'Engineer',
    4: 'Saboteur',
    5: 'Sandworm',
    6: 'MCV',
    7: 'Devastator',
    8: 'Frigate',
    9: 'Ornithopter',
    10: 'Death Hand missile',
    11: 'Sardaukar',
    12: 'Fremen',
    13: 'Unused',
    14: 'Thumper',
};

export const BUILDING_BEHAVIORS: Record<number, string> = {
    0: 'None',
    1: 'Radar',
    2: 'Construction Yard',
    3: 'Unused',
    4: 'Refinery',
    5: 'Silo',
    6: 'Repair Pad',
    7: 'Makes units (Light Factory)',
    8: 'Makes units (Heavy Factory)',
    9: 'Makes units (High Tech Factory)',
    10: 'Makes units (Atreides High Tech Factory)',
    11: 'Makes units (Barracks)',
    12: 'Makes units (unused)',
    13: 'Starport',
    14: 'Wall',
    15: 'Concrete',
    16: 'Turret',
    17: 'Makes units (Harkonnen Palace)',
    18: 'Makes units (Ordos Palace)',
    19: 'Makes units (Atreides Palace)',
};

export const WEAPON_BEHAVIORS: Record<number, string> = { 0: 'Normal', 1: 'Lightning', 2: 'Railgun' };

const flag = (bit: number, name: string, term: string, note: string): BitPart => [bit, 1, name, term, note];

export const UNIT_FLAGS: BitPart[] = [
    flag(4, 'Stealth', 'UF_STEALTH', 'It can’t be seen by the enemy until it fires.'),
    flag(11, 'No AI', 'UF_NO_AI', 'The computer’s sides don’t command it.'),
    flag(15, 'Fixed barrel', 'UF_FIXED_BARREL', 'Its barrel doesn’t turn by itself.'),
    flag(23, 'Heals itself', 'UF_SELFHEALING', 'It gets its hit points back with time.'),
];

export const BUILDING_FLAGS: BitPart[] = [
    flag(0, 'Repairing', 'BF_REPAIRING', 'It’s being repaired: set by the game while it runs.'),
    flag(4, 'Always animated', 'BF_ANIM_PERMANENT', 'Its animation never stops.'),
    flag(6, 'Has an animation', 'BF_HAS_ANIMATION', 'It has an animation to show.'),
    flag(8, 'Unknown', 'BF_UNKNOWN9', 'What it does isn’t known.'),
    flag(9, 'Can be selected and repaired', 'BF_SELECT_REPAIR', 'The player can pick it and have it repaired. Walls and concrete can’t be.'),
    flag(10, 'Can be captured', 'BF_CAN_CAPTURE', 'An engineer can take it over.'),
    flag(15, 'Decays', 'BF_DECAY', 'Without concrete under all of it, it wears down to half its hit points.'),
    flag(21, 'Has a skirt', 'BF_HAS_SKIRT', 'It has a strip of ground below it that belongs to it.'),
    flag(22, 'No concrete', 'BF_NO_CONCRETE', 'It doesn’t need concrete under it.'),
    flag(23, 'See-through animation', 'BF_ANIM_ALPHA', 'Its animation is blended with what’s behind it.'),
    flag(24, 'Can’t be sold', 'BF_CANNOT_SELL', 'The player can’t sell it.'),
];

export const WEAPON_FLAGS: BitPart[] = [
    flag(0, 'Flies in an arc', 'WF_ARC_TRAJECTORY', 'It goes up and comes down, as a howitzer’s shell does.'),
    flag(1, 'Debris', 'WF_DEBRIS', 'It’s a piece of something that blew up, drawn with a shadow.'),
    flag(4, 'Leaves a trail', 'WF_MAKE_TRAIL', 'Its trail explosion is shown behind it as it flies.'),
    flag(5, 'Homes in', 'WF_HOMING', 'It follows its target.'),
    flag(6, 'Changes sides', 'WF_DEVIATOR', 'What it hits fights for the other side for a while, as the Deviator’s gas makes it.'),
    flag(7, 'Animated', 'WF_ANIM_PROJECTILE', 'Its frames are played one after another, rather than being one for each direction.'),
    flag(8, 'Falls', 'WF_FALLING', 'It starts high up and drops, as a bomb does.'),
    flag(9, 'See-through', 'WF_PROJECTILE_ALPHA', 'It’s blended with what’s behind it.'),
    flag(11, 'Sonic', 'WF_SONIC', 'It’s a wave that hurts what it passes through, as the Sonic Tank’s is.'),
    flag(12, 'Stopped by walls', 'WF_BLOCKED_BY_WALL', 'A wall in the way stops it.'),
    flag(24, 'Strays together', 'WF_SYNCHRONIZED_INACCURACY', 'Shots fired together stray by the same amount. The community patch’s.'),
];

export const EXPLOSION_FLAGS: BitPart[] = [
    flag(0, 'Rises', 'EF_RISE_UP', 'It drifts upward, as smoke does.'),
    flag(1, 'Darkens', 'EF_SUBTRACTIVE_ALPA', 'Its colors are taken away from what’s behind it.'),
    flag(2, 'Joins bits', 'EF_OR_OPERATION', 'Its bits are added to those of what’s behind it.'),
    flag(3, 'In the house’s color', 'EF_HOUSE_COLORED', 'It’s drawn in the color of the side it belongs to.'),
    flag(4, 'Half see-through', 'EF_SEMI_TRANSPARENCY', 'What’s behind it shows through.'),
    flag(6, 'Red', 'EF_RED', 'It’s drawn in red.'),
    flag(7, 'Green', 'EF_GREEN', 'It’s drawn in green.'),
    flag(9, 'Brightens', 'EF_ADDITIVE_ALPHA', 'Its colors are added to what’s behind it, as light is.'),
    flag(10, 'Muzzle flash', 'EF_MUZZLE_FLASH', 'It’s the flash of a gun: it blinks by its pattern, and has a frame for each direction.'),
    flag(11, 'Invisible', 'EF_INVISIBLE', 'It isn’t drawn.'),
];

/** What each of the 86 special uses is of: a unit or building group, a unit, a weapon, an explosion, a count, or nothing. */
export type GroupIdKind = 'unit group' | 'building group' | 'unit' | 'weapon' | 'explosion' | 'count' | 'unused';
const times = (count: number, what: (i: number) => string) => Array.from({ length: count }, (_, i) => what(i));

/** The special uses, in the file's order: a kind, and the uses of that kind that follow one another. */
const RUNS: [GroupIdKind, string[]][] = [
    ['unit group', ['Carryalls']],
    [
        'building group',
        [
            'Builds in the Barracks’ queue',
            'Builds in an unused queue',
            'Builds in the Light Factory’s queue',
            'Builds in the Heavy Factory’s queue',
            'Builds in the High Tech Factory’s queue',
            'Builds in the Atreides High Tech Factory’s queue',
            'Refinery',
            'Exploding barrel',
            'Scenery (unused)',
            'Builds in the Atreides Palace’s queue',
            'Builds in the Harkonnen Palace’s queue',
            'Builds in the Ordos Palace’s queue',
            'Concrete',
        ],
    ],
    ['unit', ['Frigate', 'MCV', 'Harvester', 'Carryall', 'Ornithopter', 'Death Hand missile', 'Saboteur', 'Fremen']],
    ['weapon', ['Exploding barrel', 'Exploding crate', 'Dying Sardaukar', ...times(8, (i) => `Debris ${i + 1}`)]],
    ['explosion', ['Crate: stealth', 'Crate: full repair', 'Crate: 50% repair', 'Crate: 25% repair', 'Crate: better unit', ...times(3, (i) => `Crate: unused ${i + 1}`)]],
    ['unused', times(8, (i) => `Unused ${i + 1}`)],
    ['count', ['Debris weapons used']],
    ['weapon', ['Spice bloom', 'Devastator blowing itself up']],
    ['unused', ['Unused 9']],
    [
        'explosion',
        [
            'Crate: reveals the map',
            'Crate: cash',
            'Crate: hides the map',
            'Crate: stealth',
            'Puff at the mouse pointer',
            'Flash of a unit destroyed',
            'Smoke of a damaged unit',
            'Unknown flash',
            'Death Hand missile’s trail',
            'Death Hand missile’s explosion',
            'Spice bloom rising',
            'Harvester unloading',
            ...times(8, (i) => `Harvester’s dust, direction ${i + 1}`),
            ...times(6, (i) => `Sign of a sandworm ${i + 1}`),
            'Thumper’s puff',
            'Refinery at work',
            ...times(3, (i) => `Devastator’s sparks ${i + 1}`),
            'Devastator’s own explosion',
        ],
    ],
    ['unused', ['Unused 10']],
];
export const GROUP_IDS: { kind: GroupIdKind; name: string }[] = RUNS.flatMap(([kind, names]) => names.map((name) => ({ kind, name })));
