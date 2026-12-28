import { FieldReader, plural, quoted, type BitPart } from '../../core/field-reader';
import type { Field } from '../../core/types';
import { CELL_NOTE, cellName } from './common';
import { typeName, USES, valueOf, WAND } from './item-kinds';

/**
 * One item as Eye of the Beholder keeps it (14 bytes), in ITEM.DAT and in a saved game: its names (numbers in ITEM.DAT's
 * list of names, before and after it's identified), what's special about it, its picture and type, and where it is: in a
 * cell of a level, or in a character's hands or pack. Items in the same place are linked to each other.
 * See https://moddingwiki.shikadi.net/wiki/Eye_of_the_Beholder_item.dat_Format; the order of the fields as ScummVM
 * reads them (engines/kyra/engine/items_eob.cpp, GPL 3; facts only). What -1 and -2 mean as a cell is ScummVM's too:
 * the game's own ITEM.DAT has both.
 */

/** Bits 0 to 5 are a wand's charges instead. */
const MAGIC: BitPart = [7, 1, 'Magic', 'GlowMagic', 'It glows when someone casts Detect Magic.'];
const IDENTIFIED: BitPart = [6, 1, 'Identified', 'IsIdentified', 'The party knows what it is, so it’s called by its second name.'];
const FLAGS: BitPart[] = [
    MAGIC,
    IDENTIFIED,
    [5, 1, 'Cursed', 'IsCursed', 'Once it’s in use, it can’t be put away.'],
    [4, 1, 'Gone once it hits', undefined, 'It’s used up by its first hit. Some weapons made by a spell are.'],
    [3, 1, 'Drains hit points', undefined, 'The damage it does is given to whoever holds it.'],
];
const WAND_FLAGS: BitPart[] = [MAGIC, IDENTIFIED, [0, 6, 'Charges', undefined, 'How many more times the wand can be used.']];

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

/** What's special about it, in words. */
export function flagWords(item: ItemRecord): string[] {
    const wand = item.type === WAND;
    const words = (wand ? WAND_FLAGS : FLAGS).filter(([shift, width]) => width === 1 && (item.flags >> shift) & 1).map(([, , name]) => name.toLowerCase());
    return wand && item.flags & 0x3f ? [...words, plural(item.flags & 0x3f, 'charge')] : words;
}

/** Where it is, in words. */
export function whereItIs(item: ItemRecord): string {
    if (item.cell <= 0) return 'not on a level';
    return `level ${item.level}, ${cellName(item.cell)}`;
}

/** A name by its number in ITEM.DAT's list. Undefined when it isn't there, or the list isn't. */
export type Names = (n: number) => string | undefined;

/** The name it shows: its identified name, or (when that one's blank, as for plain items) the other. */
export function itemName(item: ItemRecord, names: Names): string {
    return names(item.identified) || names(item.unidentified) || '';
}

const PLACES = ['northwest quarter', 'northeast quarter', 'southwest quarter', 'southeast quarter'];
const placeName = (v: number) => (PLACES[v] ? `${PLACES[v]} (${v})` : v === 8 ? 'in a niche (8)' : `${v}`);
const cellWords = (v: number) => (v > 0 ? cellName(v & 0x3ff) : v === -1 ? 'gone (-1)' : v === -2 ? 'in a quiver (-2)' : v ? `${v}` : 'not on a level (0)');

/** Its 14 bytes as fields, with its names from the list. `missing` says why one isn't there. */
export function itemFields(data: Uint8Array, at: number, names: Names, missing: string): Field[] {
    const r = new FieldReader(data, at);
    const item = readItem(data, at);
    const called = (v: number) => {
        const name = names(v);
        return name === undefined ? `name ${v}: ${missing}` : name ? `${quoted(name)} (${v})` : `blank (${v})`;
    };
    r.u8('Name', 'unid', { show: called, note: 'What it’s called until it’s identified: a number in ITEM.DAT’s list of names, counted from 0.' });
    r.u8('Identified name', 'id', { show: called, note: 'What it’s called once it’s identified, from the same list. A blank one has the game make a name from the first and the item’s value.' });
    r.bits('Flags', 'bits', 1, item.type === WAND ? WAND_FLAGS : FLAGS, 'What’s special about it.', () => flagWords(item).join(', ') || 'none');
    r.i8('Picture', 'pic', { note: 'Its icon’s number in the game’s item pictures, counted from 0.' });
    r.i8('Type', 'type', { show: (v) => `${typeName(v)} (${v})`, note: 'Which kind of item it is: an entry of ITEMTYPE.DAT, counted from 0.' });
    r.i8('Place in the cell', 'subpos', { show: placeName, note: 'Which quarter of the cell’s floor it lies on, or that it’s in a niche. While it’s carried, this is left as it was.' });
    r.i16('Cell', 'pos', { show: cellWords, note: `Where on the level it lies. ${CELL_NOTE}` });
    r.i16('Next item', 'next', { note: 'The items in one place are linked in a ring: this is the number of the next one. An item alone has its own number, and one that isn’t on a level has 0.' });
    r.i16('Previous item', 'prev', { note: 'The number of the one before it in the same ring.' });
    r.u8('Level', 'level', { show: (v) => (v ? `level ${v}` : 'none (0)'), note: 'Which level it’s on, counted from 1.' });
    const value = valueOf(item.type);
    r.i8('Value', 'value', { show: value.show, note: value.note });
    return r.fields;
}

/** Where an item of a type can go, by bit, as the ModdingWiki names them. A saved game's hands hold items with the pack's bit. */
const SLOTS: BitPart[] = [
    [0, 1, 'Quiver', 'INVENTORY_USAGE_QUIVER', 'It fits in the quiver.'],
    [1, 1, 'Armor', 'INVENTORY_USAGE_ARMOUR', 'It’s worn on the body.'],
    [2, 1, 'Bracers', 'INVENTORY_USAGE_BRACERS', 'It’s worn on the wrists.'],
    [3, 1, 'Pack', 'INVENTORY_USAGE_BACKPACK', 'It fits in the pack and the hands.'],
    [4, 1, 'Boots', 'INVENTORY_USAGE_BOOTS', 'It’s worn on the feet.'],
    [5, 1, 'Helmet', 'INVENTORY_USAGE_HELMET', 'It’s worn on the head.'],
    [6, 1, 'Necklace', 'INVENTORY_USAGE_NECKLACE', 'It’s worn around the neck.'],
    [7, 1, 'Belt', 'INVENTORY_USAGE_BELT', 'It hangs from the belt.'],
    [8, 1, 'Ring', 'INVENTORY_USAGE_RING', 'It’s worn on a finger.'],
];
const CLASSES: BitPart[] = [
    [0, 1, 'Fighter', 'CLASS_USAGE_FIGHTER', 'A fighter can use it.'],
    [1, 1, 'Mage', 'CLASS_USAGE_MAGE', 'A mage can use it.'],
    [2, 1, 'Cleric', 'CLASS_USAGE_CLERIC', 'A cleric can use it.'],
    [3, 1, 'Thief', 'CLASS_USAGE_THIEF', 'A thief can use it.'],
];
const words = (parts: BitPart[], v: number) => parts.filter(([shift]) => (v >> shift) & 1).map(([, , name]) => name.toLowerCase());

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
        slots: words(SLOTS, slots),
        classes: words(CLASSES, data[at + 5]),
        armor: (data[at + 4] << 24) >> 24,
        hands: data[at + 6],
        small: dice(data, at + 7),
        large: dice(data, at + 10),
    };
}

/**
 * An item type's 16 bytes as fields: where it goes, the armor it adds, who can use it, the hands it takes and its damage.
 * See https://moddingwiki.shikadi.net/wiki/Eye_of_the_Beholder_itemtype.dat_Format; the last number, which the wiki has as
 * unknown bytes, as ScummVM reads it. In the game's file the second number has the same bits as the first, for the one
 * place each type does its work from (a helmet the head, a weapon the hands): worked out from the file.
 */
export function itemTypeFields(data: Uint8Array, at: number): Field[] {
    const r = new FieldReader(data, at);
    const list = (parts: BitPart[], none: string) => (v: number) => words(parts, v).join(', ') || none;
    r.bits('Where it goes', 'invbits', 2, SLOTS, 'The places on a character it can be put in.', list(SLOTS, 'nowhere'));
    r.bits('Where it works', 'handbits', 2, SLOTS, 'The places it does its work from, by the same bits.', list(SLOTS, 'nowhere'));
    r.i8('Armor class', 'acadd', { note: 'What it adds to the armor class of whoever wears it. Lower is better, so armor has a number below 0.' });
    r.bits('Who can use it', 'profallowed', 1, CLASSES, 'The classes that can use it.', list(CLASSES, 'no one'));
    r.u8('Hands it needs', 'handallowed', { note: 'With 2, the other hand has to be empty. A weapon with 0 can be used in the second hand as well.' });
    const roll = (name: string, term: string, note: string) =>
        r.group(
            name,
            term,
            () => {
                const from = r.at;
                r.u8('Dice', 'rolls', { note: 'How many dice are rolled.' });
                r.u8('Sides', 'sides', { note: 'How many sides each die has.' });
                r.i8('Added', 'base', { note: 'What’s added to the roll.' });
                return dice(data, from);
            },
            note
        );
    roll('Damage to small monsters', 'damageVsSmall', 'How much it hurts a monster of a person’s size or smaller, as a roll of dice: 1d8 is one die of 8 sides.');
    roll('Damage to large monsters', 'damageVsBig', 'How much it hurts a bigger monster.');
    r.u8('Unknown', 'unknown1', { note: 'Always 0 in Eye of the Beholder.' });
    r.bits(
        'How it’s used',
        'unknown2, unknown3',
        2,
        [
            [0, 7, 'Use', undefined, 'What happens when it’s used from a hand.', USES],
            [7, 1, 'A monster can destroy it', undefined, 'Some monsters destroy things that whoever they hit is carrying: only those with this bit.'],
        ],
        'What kind of thing it is to use, and whether a monster can destroy it.',
        (v) => USES[v & 0x7f] ?? `Unknown (${v & 0x7f})`
    );
    return r.fields;
}
