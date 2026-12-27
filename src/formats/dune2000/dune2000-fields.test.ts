import { describe, expect, it } from 'vitest';
import type { Companion, Parsed } from '../../core/types';
import { allFields, expectTiled, fieldAt, says } from '../../testing/fields.test-util';
import { d2kStringTable, dune2000Armour, dune2000BuildingExplosions, dune2000Font, dune2000Map, dune2000Script, dune2000Templates, samples } from '../../testing/samples';
import { FORMATS } from '../index';
import buildingExplosions from './building-explosions';
import font from './font';
import map from './map';
import mission from './mission';
import { ARG_NOTES, CONDITION_KINDS, CONDITION_NOTES, EVENT_KINDS, EVENT_NOTES } from './mission-kinds';
import { MIS } from './mission-sniff';
import screen from './screen';
import templates from './templates';
import { AT, BUILDING_SIZE, UNIT_SIZE } from './templates-layout';

/** Dune 2000's formats with a sample that .chimera makes: all but its screens (r8-screen), too big for one. */
const DUNE_2000 = [
    ...['armour-d2k', 'builexp-d2k', 'campaign-d2k', 'circles-d2k', 'fnt-d2k', 'font-map-d2k', 'fpl-d2k', 'house-colors-d2k', 'map-d2k', 'menus-d2k', 'mission-d2k', 'r8'],
    ...['shading-d2k', 'sound-rs', 'speed-d2k', 'techpos-d2k', 'templates-d2k', 'tileatr-d2k', 'tiledata-d2k', 'ui-colors-d2k', 'uib', 'uil', 'vars-d2k', 'word-filter-d2k'],
];
const context = (files: Record<string, Uint8Array> = {}) => ({
    name: 'x',
    names: [],
    find: (n: string): Companion[] => (files[n.toUpperCase()] ? [{ data: files[n.toUpperCase()], source: 'DATA' }] : []),
});
const put32 = (d: Uint8Array, at: number, v: number) => new DataView(d.buffer).setInt32(at, v, true);
const expectWhole = (r: Parsed, length: number) => {
    expectTiled(r.fields, 0, r.end ?? length);
    expect(
        allFields(r.fields)
            .filter((f) => !f.note)
            .map((f) => f.name)
    ).toEqual([]);
};

describe('The fields of Dune 2000’s formats', () => {
    it('has a note for each of the game’s own 20 kinds of event and 10 of condition, and every argument any kind takes', () => {
        expect([EVENT_NOTES.length, CONDITION_NOTES.length]).toEqual([20, 10]);
        // coord0, the place, has notes of its own in mission-fields.ts.
        const args = [...EVENT_KINDS, ...CONDITION_KINDS].flatMap((k) => Object.entries(k.args).flatMap(([key, a]) => (key === 'coord0' ? [] : [a.name])));
        expect(args.filter((name) => !ARG_NOTES[name])).toEqual([]);
    });

    it.each(
        samples()
            .filter((s) => DUNE_2000.includes(s.format))
            .map((s) => [s.name, s] as const)
    )('%s: fill it, each with a note', async (_name, s) => {
        const parser = await FORMATS.find((f) => f.id === s.format)!.load();
        expectWhole((await parser.parse(s.data, context())) as Parsed, s.data.length);
    });

    it('has a sample of each', () => {
        const made = new Set(samples().map((s) => s.format));
        expect(DUNE_2000.filter((id) => !made.has(id))).toEqual([]);
    });

    it('a screen’s are its 400 rows', () => {
        const r = screen.parse(new Uint8Array(640 * 400 * 2), context()) as Parsed;
        expectWhole(r, 640 * 400 * 2);
        expect(r.fields[0].children).toHaveLength(400);
    });
});

describe('Templates.bin’s fields', () => {
    const data = dune2000Templates((t) => {
        // The Trike: a pixel and a half per tick, armor 1, sound 1 for its first answer; and its build speed.
        const u = AT.units + UNIT_SIZE;
        t[u + 2] = 1;
        put32(t, u + 8, 65536 * 1.5);
        put32(t, u + 32, 90);
        put32(t, u + 92, 1);
        // The Barracks: 2 × 2 cells, and out at (1, 1).
        const b = AT.buildings + BUILDING_SIZE;
        put32(t, b + 80, 0x33);
        t.set([1, 1], b + 96);
        t[b + 88] = 0x00;
        t[b + 89] = 0x07;
    });
    const read = (files = {}, bytes = data) => templates.parse(bytes, context(files)) as Parsed;

    it('say values in the game’s units, by the names in its other files', () => {
        const trike = fieldAt(read({ 'ARMOUR.BIN': dune2000Armour(), 'SAMPLES.UIB': d2kStringTable() }).fields, 'Units', 'Unit 1 “Trike”');
        expect(says(trike)).toMatchObject({ Armor: 'HEAVY (1)', Speed: '1.5 pixels per tick', 'Second weapon': 'None', 'Unit group': 'Trike (1)' });
        // 23,040 ÷ 90 = 256 ticks, 25 to a second.
        expect(says(trike)['Build speed']).toBe('90 (about 10 seconds)');
        expect(fieldAt([trike], 'Unit 1 “Trike”', 'Voices', 'When it’s picked, Atreides 1').value).toMatch(/ \(1\)$/);
        expect(says(fieldAt(read().fields, 'Units', 'Unit 1 “Trike”')).Armor).toBe('Type 1');
    });

    it('draw a building’s cells, and tell a way out from a muzzle flash', () => {
        const barracks = fieldAt(read().fields, 'Buildings', 'Building 1 “Atreides Barracks”');
        expect(says(barracks)).toMatchObject({ 'Cells it takes': '##.. ##..', 'Way out, across': '1 cell', Power: 'Uses 30', Flags: 'Unknown, Can be selected and repaired, Can be captured' });
        const turret = data.slice();
        turret.set([1], AT.buildings + BUILDING_SIZE + 15);
        expect(says(fieldAt(read({}, turret).fields, 'Buildings', 'Building 1 “Atreides Barracks”'))['Muzzle flash, across']).toBe('1 pixel');
    });

    it('name the community patch’s settings only when there are any', () => {
        const patched = data.slice();
        patched[AT.units + 192] = 1;
        const units = (d: Uint8Array) => fieldAt(read({}, d).fields, 'Units', 'Unit 0 “Light Inf”').children!.at(-1)!;
        expect(units(data)).toMatchObject({ name: 'Room for more', length: 85 });
        expect(says(units(patched))).toMatchObject({ 'Not eaten': 'Yes', Storage: '0' });
        const r = read({}, patched);
        expectWhole(r, patched.length);
    });

    it('name what the game looks for', () => {
        expect(fieldAt(read().fields, 'Special uses').children).toHaveLength(86);
        expect(fieldAt(read().fields, 'Special uses', 'Carryalls')).toMatchObject({ value: 'Light Inf (0)', term: 'GroupIDs[0]' });
        expect(fieldAt(read().fields, 'Special uses', 'Debris weapons used').offset).toBe(AT.groupIds + 49);
    });
});

describe('A mission’s fields', () => {
    it('name an event’s numbers by its kind, and say what it comes to', () => {
        const r = mission.parse(dune2000Script(), context({ 'TEXT.UIB': d2kStringTable() })) as Parsed;
        const event = fieldAt(r.fields, 'Events', 'Event 0');
        expect(event.value).toBe('Show Message');
        expect(says(event)).toMatchObject({ Duration: '500 ticks (20 s)', 'Screen pos.': 'Chat', 'Conditions it has': '1' });
        expect(says(fieldAt([event], 'Event 0', 'Which conditions'))).toMatchObject({ 'Condition 1': 'Timer (0)' });
        expect(says(fieldAt([event], 'Event 0', 'Message')).Text).toBe('“Returning to game menu” (2)');
        expect(event.facts?.at(-1)).toEqual(['When', 'C0']);
        const condition = fieldAt(r.fields, 'Conditions', 'Condition 0');
        expect(says(condition)).toMatchObject({ Operation: '=', Ticks: '100 ticks (4 s)', Kind: 'Timer (3)' });
        expect(fieldAt(r.fields, 'Conditions', 'Unused 1–47').note).toBe('Room for more conditions.');
    });

    it('list the units an event brings, and leave a kind’s unused numbers unnamed', () => {
        const data = dune2000Script((m) => {
            const e = MIS.events;
            m.set([7, 0, 0, 0, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 1], e);
            m.set([1, 0], e + 47);
        });
        const event = fieldAt((mission.parse(data, context({ 'TEMPLATES.BIN': dune2000Templates() })) as Parsed).fields, 'Events', 'Event 0');
        expect(says(event)).toMatchObject({ Kind: 'Reinforcement (0)', Side: 'Side 1 (Harkonnen)', 'Not used': '0', 'Places, across': '7' });
        expect(says(fieldAt([event], 'Event 0', 'Units'))).toMatchObject({ 'Unit 1': 'Trike (1)', 'Unit 2': 'Light Inf (0)' });
        expect(event.facts?.at(-1)).toEqual(['When', 'At once: it has no conditions']);
    });

    it('fill the community patch’s longer layout too', () => {
        const longer = new Uint8Array(MIS.size + 4 + 208 * 28 + 72);
        longer.set(dune2000Script());
        longer.set([65, 0, 49, 0], MIS.size);
        const r = mission.parse(longer, context()) as Parsed;
        expectWhole(r, longer.length);
        expect(fieldAt(r.fields, 'More events', 'Event 64').offset).toBe(longer.length - 72);
        expect(fieldAt(r.fields, 'More conditions', 'Condition 48').offset).toBe(MIS.size + 4);
    });
});

describe('Other Dune 2000 fields', () => {
    it('a building smokes at places on its picture, every so many ticks', () => {
        const first = (buildingExplosions.parse(dune2000BuildingExplosions(), context()) as Parsed).fields[0];
        expect(first.facts).toEqual([
            ['Place 1', 'explosion 3 at (0, 0), every 0 ticks'],
            ['Place 2', 'explosion 4 at (16, 8), every 5 ticks'],
        ]);
    });

    it('a map’s cell is its tile and what’s on it; the patch’s bits only when they’re set', () => {
        const r = map.parse(dune2000Map(), context()) as Parsed;
        expect(Object.keys(says(fieldAt(r.fields, 'Row 0', '(0, 0)')))).toEqual(['Tile', 'Special']);
        const patched = dune2000Map();
        patched[5] = 0x50;
        const tile = fieldAt((map.parse(patched, context()) as Parsed).fields, 'Row 0', '(0, 0)', 'Tile');
        expect(says(tile)).toMatchObject({ Concrete: 'Yes', 'Concrete’s side': 'Ordos' });
    });

    it('a map too big to list cell by cell is listed by rows', () => {
        const [width, height] = [300, 250];
        const big = new Uint8Array(4 + width * height * 4);
        big.set([width & 255, width >> 8, height, 0]);
        const r = map.parse(big, context()) as Parsed;
        expect(allFields(r.fields)).toHaveLength(2 + height);
        expectWhole(r, big.length);
    });

    it('a font’s letters are drawn row by row', () => {
        const r = font.parse(dune2000Font(), context()) as Parsed;
        expect(fieldAt(r.fields, 'Characters', 'Code 0x43', 'Pixels').children![0].value).toBe('.###.');
    });
});
