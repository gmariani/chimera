/**
 * Eye of the Beholder's spells by number, as a saved game's characters have them and a scroll's value names one. The
 * order is ScummVM's (engines/kyra/engine/magic_eob.cpp and staticres_eob.cpp, GPL 3; facts only), which leaves two of
 * the mage's with no name (5 and 9). A real save agrees: every spell its characters know is one of the right level.
 */

const MAGE: Record<number, string> = {
    1: 'Armor',
    2: 'Burning Hands',
    3: 'Detect Magic',
    4: 'Magic Missile',
    6: 'Shield',
    7: 'Shocking Grasp',
    8: 'Invisibility',
    10: 'Melf’s Acid Arrow',
    11: 'Stinking Cloud',
    12: 'Dispel Magic',
    13: 'Fireball',
    14: 'Flame Arrow',
    15: 'Haste',
    16: 'Hold Person',
    17: 'Invisibility 10’ Radius',
    18: 'Lightning Bolt',
    19: 'Vampiric Touch',
    20: 'Fear',
    21: 'Ice Storm',
    22: 'Stone Skin',
    23: 'Cloudkill',
    24: 'Cone of Cold',
    25: 'Hold Monster',
};
const CLERIC: Record<number, string> = {
    1: 'Bless',
    2: 'Cure Light Wounds',
    3: 'Cause Light Wounds',
    4: 'Detect Magic',
    5: 'Protection from Evil',
    6: 'Aid',
    7: 'Flame Blade',
    8: 'Hold Person',
    9: 'Slow Poison',
    10: 'Create Food',
    11: 'Dispel Magic',
    12: 'Magical Vestment',
    13: 'Prayer',
    14: 'Remove Paralysis',
    15: 'Cure Serious Wounds',
    16: 'Cause Serious Wounds',
    17: 'Neutralize Poison',
    18: 'Protection from Evil 10’ Radius',
    19: 'Protection from Lightning',
    20: 'Cure Critical Wounds',
    21: 'Cause Critical Wounds',
    22: 'Flame Strike',
    23: 'Raise Dead',
    24: 'Lay on Hands',
};
export type SpellList = 'mage' | 'cleric';
/** How many spells the mage has: the bits of a spellbook that mean something. */
export const MAGE_SPELLS = 25;

export const spellName = (list: SpellList, v: number): string => {
    const name = (list === 'mage' ? MAGE : CLERIC)[v];
    return name ? `${name} (${v})` : `Spell ${v}`;
};
