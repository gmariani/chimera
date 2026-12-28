import { spellName } from './spells';

/**
 * What Eye of the Beholder's items are, by number: the 57 types, the way each is used, and what an item's value means
 * for its type (a sword's bonus, a scroll's spell, a key's kind).
 *
 * The types' names, the keys' and the stones' are the ModdingWiki's
 * (https://moddingwiki.shikadi.net/wiki/Eye_of_the_Beholder_item.dat_Format). It leaves 4 and 19 unnamed; the names here
 * are those of the items in ITEM.DAT that have these types. How each is used, and that a wand's charges are in its
 * item's flags, is as ScummVM has it (engines/kyra/gui/gui_eob.cpp, engines/kyra/engine/items_eob.cpp and eob.cpp;
 * GPL 3, facts only), and agrees with every item in the game's ITEM.DAT.
 */

/** Item types; the gaps are ones neither the wiki nor the game's items name. */
export const ITEM_TYPES: Record<number, string> = {
    0: 'axe',
    1: 'long sword',
    2: 'short sword',
    3: 'orb of power',
    4: 'adamantite dart',
    5: 'dagger',
    6: 'potion',
    7: 'bow',
    9: 'spear',
    10: 'halberd',
    11: 'mace',
    12: 'flail',
    13: 'staff',
    14: 'sling',
    15: 'dart',
    16: 'arrow',
    18: 'rock',
    19: 'banded armor',
    20: 'chain mail',
    21: 'helmet',
    22: 'leather armor',
    24: 'plate mail',
    25: 'scale mail',
    27: 'shield',
    28: 'lock picks',
    29: 'spellbook',
    30: 'holy symbol',
    31: 'food',
    32: 'boots',
    33: 'bones',
    34: 'mage scroll',
    35: 'cleric scroll',
    36: 'text scroll',
    37: 'stone',
    38: 'key',
    39: 'potion',
    40: 'gem',
    41: 'robe',
    42: 'ring of protection',
    43: 'bracers',
    44: 'necklace',
    46: 'medallion',
    47: 'ring',
    48: 'wand',
    49: 'kenku egg',
};
export const typeName = (type: number): string => ITEM_TYPES[type] ?? `type ${type}`;
export const WAND = 48;

/** The ways an item is used: the low 7 bits of its type's extra properties. */
export const USES: Record<number, string> = {
    0: 'Works by being worn',
    1: 'A weapon that’s swung',
    2: 'A weapon that’s thrown or shot',
    3: 'A weapon that shoots',
    4: 'Not used from a hand',
    5: 'A spellbook',
    6: 'A holy symbol',
    7: 'Eaten',
    8: 'Bones: someone to bring back to life',
    9: 'A mage’s scroll, cast once',
    10: 'A cleric’s scroll, cast once',
    11: 'Read',
    12: 'A stone, for a portal',
    13: 'A key',
    14: 'Drunk',
    15: 'A gem',
    16: 'A ring, which works by being worn',
    18: 'A wand',
};

const KEYS = ['', 'silver key', 'gold key', 'dwarven key', 'key', 'skull key', 'drow key', 'jeweled key', 'ruby key'];
const STONES = ['', 'holy symbol', 'necklace', 'orb', 'dagger', 'medallion', 'scepter', 'ring'];
const signed = (v: number) => (v > 0 ? `+${v}` : `${v}`);
const of = (list: string[]) => (v: number) => (v > 0 && list[v] ? `${list[v]} (${v})` : `${v}`);

interface ValueSpec {
    types: number[];
    note: string;
    show: (v: number) => string;
}
const VALUES: ValueSpec[] = [
    { types: [0, 1, 2, 4, 5, 7, 9, 10, 11, 12, 13, 14, 15, 16, 18], note: 'A weapon’s magic bonus to hit and to its damage. Below 0, it’s a penalty.', show: signed },
    { types: [19, 20, 21, 22, 24, 25, 27, 41, 42, 43], note: 'How much better than plain it protects. Below 0, it’s worse.', show: signed },
    { types: [31, 49], note: 'How much of the food bar eating it fills. With -1 it can’t be eaten.', show: (v) => (v === -1 ? 'can’t be eaten (-1)' : `${v}%`) },
    { types: [33], note: 'Whose bones they are: a number for each character who can be brought back to life.', show: String },
    { types: [34], note: 'The mage’s spell on the scroll.', show: (v) => spellName('mage', v) },
    { types: [35], note: 'The cleric’s spell on the scroll.', show: (v) => spellName('cleric', v) },
    { types: [36], note: 'Which of the game’s texts is written on it.', show: String },
    { types: [37], note: 'Which stone it is. Each portal needs one of them.', show: of(STONES) },
    { types: [38], note: 'Which key it is. Each lock needs one of them.', show: of(KEYS) },
    { types: [6, 39], note: 'Which potion it is.', show: String },
    { types: [47], note: 'What the ring does.', show: String },
    { types: [48], note: 'Which spell the wand casts, by the game’s list of wands.', show: String },
];
const BY_TYPE = new Map(VALUES.flatMap((v) => v.types.map((t) => [t, v] as const)));
/** What an item's value means for its type: in words, and a note. */
export const valueOf = (type: number): Omit<ValueSpec, 'types'> => BY_TYPE.get(type) ?? { note: 'What it stands for depends on the item’s type; this type doesn’t use it.', show: String };
