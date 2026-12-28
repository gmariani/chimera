import { describe, expect, it } from 'vitest';
import type { Companion, Parsed } from '../../core/types';
import { allFields, expectTiled, fieldAt } from '../../testing/fields.test-util';
import { eobDecorations, eobItems, eobLevel, eobMaze, eobSave, eobTiles, samples } from '../../testing/samples';
import { FORMATS } from '../index';
import decorations from './decorations';
import inf from './inf';
import { itemFields } from './item-record';
import items from './items';
import { fixedName } from './maze-map';
import maze from './maze';
import save from './save';
import vcn from './vcn';

const EOB = ['dec-eob', 'fnt-eob', 'inf-eob', 'item-types-eob', 'items-eob', 'levels-eob', 'maz-eob', 'save-eob', 'vcn-eob', 'vmp-eob'];
const context = (files: Record<string, Uint8Array> = {}) => ({
    name: 'x',
    names: [],
    find: (n: string): Companion[] => (files[n.toUpperCase()] ? [{ data: files[n.toUpperCase()], source: 'DATA' }] : []),
});
const expectWhole = (r: Parsed, length: number) => {
    expectTiled(r.fields, 0, r.end ?? length);
    expect(
        allFields(r.fields)
            .filter((f) => !f.note)
            .map((f) => f.name)
    ).toEqual([]);
};
const value = (r: Parsed, ...path: string[]) => fieldAt(r.fields, ...path)?.value;
const CHARACTER = 243;

describe('The fields of Eye of the Beholder’s formats', () => {
    it.each(
        samples()
            .filter((s) => EOB.includes(s.format))
            .map((s) => [s.name, s] as const)
    )('%s: fill it, each with a note', async (_name, s) => {
        const parser = await FORMATS.find((f) => f.id === s.format)!.load();
        expectWhole((await parser.parse(s.data, context())) as Parsed, s.data.length);
    });

    it('has a sample of each', () => {
        const made = new Set(samples().map((s) => s.format));
        expect(EOB.filter((id) => !made.has(id))).toEqual([]);
    });
});

describe('A level’s fields', () => {
    const data = eobLevel();
    const read = (d = data) => inf.parse(d, context()) as Parsed;
    const triggers = data[0] | (data[1] << 8);

    it('says what a click on each wall does: levers are 3 and 4, 6 is a door that can’t be forced', () => {
        const at = data.findIndex((b, i) => b === 0xfb && data[i + 1] === 40) + 4;
        const click = (v: number) => {
            const d = data.slice();
            d[at] = v;
            return value(read(d), 'Walls and decorations', 'Maze number 40', 'When it’s clicked');
        };
        expect(click(3)).toBe('a lever: goes to the next maze number and runs the script (3)');
        expect(click(4)).toMatch(/^a lever: goes back/);
        expect(click(6)).toMatch(/^a closed door: it can’t be forced/);
        expect(click(10)).toMatch(/^a niche/);
        expect(click(99)).toMatch(/^unknown/);
    });

    it('says a cell with no events runs when a wall there is clicked, and cell 0 by the level’s timer', () => {
        const none = data.slice();
        none[triggers + 2 + 5 + 2] = 0;
        expect(value(read(none), 'Cells that run the script', 'Cell (4, 6)', 'When it runs')).toMatch(/clicked/);
        none.set([0, 0], triggers + 2 + 5);
        expect(value(read(none), 'Cells that run the script', 'Cell (0, 0)', 'When it runs')).toBe('by the level’s timer');
    });

    it('splits the script where each cell’s starts, with its message', () => {
        const parts = fieldAt(read().fields, 'Script')!.children!;
        expect(parts).toHaveLength(2);
        const message = parts[0].children!.find((f) => f.name === 'Message')!;
        expect(message.children!.map((f) => f.value)).toEqual(['0xF8', 'going down...', '5', '0']);
    });
});

describe('A maze’s fields', () => {
    it('names the numbers that are the same on every level, as the game’s levels use them', () => {
        expect(fixedName(29)).toMatch(/niche/);
        expect(fixedName(30)).toMatch(/stuck/);
        expect(fixedName(52)).toMatch(/teleporter/);
    });

    it('has each cell’s four sides', () => {
        const r = maze.parse(eobMaze(), context()) as Parsed;
        expect(fieldAt(r.fields, 'Cells', 'Row 5', '(10, 5)')!.children!.map((f) => f.name)).toEqual(['North', 'East', 'South', 'West']);
        expect(value(r, 'Cells', 'Row 5', '(10, 5)', 'East')).toMatch(/^3 \(.*door/);
    });
});

describe('An item’s fields', () => {
    it('reads the low bits of a wand’s flags as its charges, and of anything else’s as what it does', () => {
        const item = eobItems().slice(2, 16);
        item[2] = 0x40 | 0x25;
        const flags = (type: number) => {
            item[4] = type;
            return itemFields(item, 0, () => '', '').find((f) => f.name === 'Flags')!.value;
        };
        expect(flags(48)).toBe('identified, 37 charges');
        expect(flags(1)).toBe('identified, cursed');
    });

    it('says when a name isn’t in the list', () => {
        const d = eobItems();
        d[2] = 99;
        expect(value(items.parse(d, context()) as Parsed, 'Items', 'Item 0', 'Name')).toBe('name 99: the list has 6');
    });
});

describe('A saved game’s fields', () => {
    const read = (change: (d: Uint8Array) => void = () => {}, files = {}) => {
        const d = eobSave();
        change(d);
        return save.parse(d, context(files)) as Parsed;
    };
    const first = ['Characters', 'Character 1'];

    it('names the places things are carried in, and the things by their type without ITEM.DAT', () => {
        const wear = (d: Uint8Array) => (d[119 + 17 * 2] = 1);
        expect(value(read(wear), ...first, 'Inventory', 'Armor')).toBe('long sword (1)');
        expect(value(read(wear, { 'ITEM.DAT': eobItems() }), ...first, 'Inventory', 'Armor')).toBe('Long Sword (1)');
        expect(value(read(wear), ...first, 'Inventory')).toBe('2 items');
        expect(value(read(), 'Items', 'Item 1', 'Name')).toBe('name 2: ITEM.DAT isn’t open');
    });

    it('names the spells that are ready, those to learn again and the ones in the book', () => {
        const r = read((d) => {
            d.set([4, 0xfc], 55);
            d.set([0x08, 0, 0, 0], 115);
        });
        expect(value(r, ...first, 'Mage spells', 'Spell level 1', 'Spell 1')).toBe('Magic Missile (4)');
        expect(value(r, ...first, 'Mage spells', 'Spell level 1', 'Spell 2')).toBe('Magic Missile (4), not ready');
        expect(value(r, ...first, 'Mage spells', 'Spell level 1')).toBe('1 ready');
        expect(value(r, ...first, 'Spellbook')).toBe('Magic Missile (4)');
    });

    it('says what a timer that’s running does', () => {
        const r = read((d) => {
            d[173] = 18;
            d[213] = 8;
            d[214] = 9;
        });
        expect(value(r, ...first, 'Timers', 'Timer 1')).toBe('18 ticks');
        expect(value(r, ...first, 'What the timers do', 'Timer 1')).toBe('poison takes hit points (8)');
        expect(value(r, ...first, 'What the timers do', 'Timer 2')).toBe('ends paralysis (9), not running');
        expect(value(r, ...first, 'What the timers do', 'Timer 3')).toBe('nothing (0)');
    });

    it('lists the script flags that are set, by level', () => {
        const r = read((d) => d.set([0x05, 0, 0, 0x80], 6 * CHARACTER + 12 + 4));
        const flags = fieldAt(r.fields, 'Script flags', 'Level 1')!;
        expect([flags.value, flags.raw]).toEqual(['set: 0, 2, 31', '0x80000005']);
    });
});

describe('Big files of these formats', () => {
    it('stop breaking down their parts, and still mark every byte', () => {
        const tiles = new Uint8Array(34 + 65_535 * 32);
        tiles.set(eobTiles().subarray(0, 34));
        tiles.set([0xff, 0xff]);
        tiles[tiles.length - 1] = 1;
        expectWhole(vcn.parse(tiles, context()) as Parsed, tiles.length);
        const small = eobDecorations();
        const many = new Uint8Array(2 + 20_000 * 52 + 2 + 65_535 * 8);
        many.set([20_000 & 255, 20_000 >> 8]);
        many.set(small.subarray(2, 54), 2);
        many.set([0xff, 0xff], 2 + 20_000 * 52);
        expectWhole(decorations.parse(many, context()) as Parsed, many.length);
    });
});
