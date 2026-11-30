import { field } from '../../core/bytes';
import type { Field } from '../../core/types';
import { cellName } from './common';

/**
 * One item as Eye of the Beholder keeps it (14 bytes), in ITEM.DAT and in a saved game: its names (numbers in ITEM.DAT's
 * list of names, before and after it's identified), what's special about it, its picture and type, and where it is: in a
 * cell of a level, or in a character's hands or pack. Items in the same place are linked to each other.
 * See https://moddingwiki.shikadi.net/wiki/Eye_of_the_Beholder_item.dat_Format; the order of the fields as ScummVM
 * reads them (engines/kyra/engine/items_eob.cpp, GPL 3; facts only).
 */

/** Item types, as the ModdingWiki lists them for Eye of the Beholder (the gaps it leaves unnamed). */
export const ITEM_TYPES: Record<number, string> = {
    0: 'axe',
    1: 'long sword',
    2: 'short sword',
    3: 'orb of power',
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

const FLAGS: [number, string][] = [
    [0x80, 'glows magic'],
    [0x40, 'identified'],
    [0x20, 'cursed'],
    [0x08, 'drains its target’s hit points'],
];

export interface ItemRecord {
    unidentified: number;
    identified: number;
    flags: number;
    picture: number;
    type: number;
    place: number;
    cell: number;
    level: number;
    value: number;
}

export function readItem(data: Uint8Array, at: number): ItemRecord {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    return {
        unidentified: data[at],
        identified: data[at + 1],
        flags: data[at + 2],
        picture: view.getInt8(at + 3),
        type: view.getInt8(at + 4),
        place: view.getInt8(at + 5),
        cell: view.getInt16(at + 6, true),
        level: data[at + 12],
        value: view.getInt8(at + 13),
    };
}

export const typeName = (type: number): string => ITEM_TYPES[type] ?? `type ${type}`;
export const flagWords = (flags: number): string[] => FLAGS.filter(([bit]) => flags & bit).map(([, w]) => w);

/** Where it is, in words. */
export function whereItIs(item: ItemRecord): string {
    if (item.cell <= 0) return 'not on a level';
    return `level ${item.level}, ${cellName(item.cell)}`;
}

/** The name it shows: its identified name, or (when that one's blank, as for plain items) the other. */
export function itemName(item: ItemRecord, names: (n: number) => string): string {
    return names(item.identified) || names(item.unidentified);
}

/** Its 14 bytes as fields, with its names from the list when there is one. */
export function itemFields(data: Uint8Array, at: number, names: (n: number) => string): Field[] {
    const item = readItem(data, at);
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    return [
        field('Name', at, 1, `${item.unidentified}: ${names(item.unidentified)}`, 'Before it’s identified: a number in the list of names.'),
        field('Identified name', at + 1, 1, `${item.identified}: ${names(item.identified) || '(blank: it keeps the other)'}`),
        field('Flags', at + 2, 1, `0x${item.flags.toString(16).padStart(2, '0')}${flagWords(item.flags).length ? `: ${flagWords(item.flags).join(', ')}` : ''}`),
        field('Picture', at + 3, 1, item.picture, 'Its icon, in ITEMICN.CPS.'),
        field('Type', at + 4, 1, `${item.type}: ${typeName(item.type)}`, 'Its kind, in ITEMTYPE.DAT.'),
        field('Place', at + 5, 1, item.place, 'In a cell: 0 to 3, a quarter of the floor (northwest, northeast, southwest, southeast); 8, in a niche. Carried: its place in the pack.'),
        field('Cell', at + 6, 2, item.cell > 0 ? cellName(item.cell & 0x3ff) : item.cell, 'Where it lies, y × 32 + x; 0 or less, nowhere on a level.'),
        field('Next', at + 8, 2, view.getInt16(at + 8, true), 'The next item in the same place.'),
        field('Previous', at + 10, 2, view.getInt16(at + 10, true)),
        field('Level', at + 12, 1, item.level),
        field('Value', at + 13, 1, item.value, 'What kind of key, potion or wand it is; -1 once it’s used up.'),
    ];
}

/** Where an item of a type can go, by bit, as the ModdingWiki names them. */
const SLOTS: [number, string][] = [
    [0x01, 'quiver'],
    [0x02, 'armor'],
    [0x04, 'bracers'],
    [0x08, 'pack'],
    [0x10, 'boots'],
    [0x20, 'helmet'],
    [0x40, 'necklace'],
    [0x80, 'belt'],
    [0x100, 'ring'],
];
const CLASSES: [number, string][] = [
    [0x01, 'fighter'],
    [0x02, 'mage'],
    [0x04, 'cleric'],
    [0x08, 'thief'],
];

export interface ItemType {
    slots: string[];
    classes: string[];
    armor: number;
    hands: number;
    small: string;
    large: string;
}

const dice = (data: Uint8Array, at: number) => {
    const plus = (data[at + 2] << 24) >> 24;
    return `${data[at]}d${data[at + 1]}${plus ? (plus > 0 ? `+${plus}` : `${plus}`) : ''}`;
};

export function readItemType(data: Uint8Array, at: number): ItemType {
    const slots = data[at] | (data[at + 1] << 8);
    return {
        slots: SLOTS.filter(([bit]) => slots & bit).map(([, w]) => w),
        classes: CLASSES.filter(([bit]) => data[at + 5] & bit).map(([, w]) => w),
        armor: (data[at + 4] << 24) >> 24,
        hands: data[at + 6],
        small: dice(data, at + 7),
        large: dice(data, at + 10),
    };
}

/**
 * An item type's 16 bytes as fields: where it goes, the armor it adds, who can use it, the hands it takes and its damage.
 * See https://moddingwiki.shikadi.net/wiki/Eye_of_the_Beholder_itemtype.dat_Format; the last three bytes as ScummVM
 * reads them (a byte, then a 16-bit number of extra properties).
 */
export function itemTypeFields(data: Uint8Array, at: number): Field[] {
    const t = readItemType(data, at);
    const hex = (v: number, digits: number) => `0x${v.toString(16).padStart(digits, '0')}`;
    return [
        field('Goes in', at, 2, `${hex(data[at] | (data[at + 1] << 8), 4)}${t.slots.length ? `: ${t.slots.join(', ')}` : ''}`, 'Which of a character’s places it fits, by bit.'),
        field('Hands', at + 2, 2, hex(data[at + 2] | (data[at + 3] << 8), 4), 'Which hand it can be used in, by bit.'),
        field('Armor class', at + 4, 1, t.armor, 'What it adds to the armor class.'),
        field('Classes', at + 5, 1, `${hex(data[at + 5], 2)}${t.classes.length ? `: ${t.classes.join(', ')}` : ': none'}`, 'Who can use it, by bit.'),
        field('Hands needed', at + 6, 1, t.hands),
        field('Damage, small', at + 7, 3, t.small, 'Against small monsters: dice, sides, and what’s added.'),
        field('Damage, large', at + 10, 3, t.large, 'Against large ones.'),
        field('Unknown', at + 13, 1, data[at + 13]),
        field('Extra', at + 14, 2, data[at + 14] | (data[at + 15] << 8), 'Further properties the game’s code gives meaning to.'),
    ];
}
