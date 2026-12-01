import { describe, expect, it } from 'vitest';
import type { Companion } from '../../core/types';
import {
    d2kStringTable,
    dune2000Armour,
    dune2000BuildingExplosions,
    dune2000Campaign,
    dune2000Circles,
    dune2000FontPalette,
    dune2000Map,
    dune2000Menus,
    dune2000Mission,
    dune2000ShadingTables,
    dune2000SoundRs,
    dune2000Speed,
    dune2000TileAttributes,
    dune2000TileData,
    dune2000UiColors,
    palette6,
} from '../../testing/samples';
import { detect } from '../index';
import { inspect } from '../inspect';
import armour from './armour';
import buildingExplosions from './building-explosions';
import campaign from './campaign';
import circles from './circles';
import fontPalette from './font-palette';
import houseColors from './house-colors';
import map from './map';
import menus from './menus';
import mission from './mission';
import { MIS } from './mission-sniff';
import shading from './shading-tables';
import soundRs from './sound-rs';
import speed from './speed';
import techpos from './techpos';
import templates from './templates';
import { AT, BUILDING_SIZE, TEMPLATES_SIZE, UNIT_SIZE, WEAPON_SIZE } from './templates-layout';
import tileAttributes from './tile-attributes';
import tileData from './tile-data';
import uiColors from './ui-colors';
import vars from './vars';

const ctx = (name: string, companions: Record<string, Uint8Array> = {}) => ({
    name,
    names: [],
    find: (n: string): Companion[] => (companions[n.toUpperCase()] ? [{ data: companions[n.toUpperCase()], source: 'DATA' }] : []),
});
const put = (out: Uint8Array, at: number, s: string) =>
    out.set(
        Array.from(s, (c) => c.charCodeAt(0)),
        at
    );
const u32 = (out: Uint8Array, at: number, v: number) => new DataView(out.buffer).setInt32(at, v, true);

/** A Templates.bin of 2 units, 2 buildings, 1 weapon and 1 explosion, in 2 unit and 2 building groups. */
function makeTemplates(change?: (t: Uint8Array) => void): Uint8Array {
    const t = new Uint8Array(TEMPLATES_SIZE);
    for (const [i, name, group] of [
        [0, 'LIGHT INF', 0],
        [1, 'TRIKE', 1],
    ] as const) {
        const b = AT.units + i * UNIT_SIZE;
        t.set([0xff, group], b);
        u32(t, b + 4, 100 * (i + 1));
        t[b + 12] = 0;
        t[b + 13] = 0xff;
        u32(t, b + 28, 50 * (i + 1));
        put(t, AT.unitNames + i * 450, name);
        put(t, AT.unitGroupNames + i * 50, ['LIGHT_INF', 'TRIKE'][i]);
    }
    for (const [i, name] of [
        [0, 'ATREIDES WIND TRAP'],
        [1, 'ATREIDES BARRACKS'],
    ] as const) {
        const b = AT.buildings + i * BUILDING_SIZE;
        t[b + 4] = 1;
        t[b + 12] = 0xff;
        t[b + 13] = 0xff;
        u32(t, b + 60, i ? 30 : -200);
        t[b + 136] = i;
        put(t, AT.buildingNames + i * 450, name);
        put(t, AT.buildingGroupNames + i * 50, ['WIND_TRAP', 'BARRACKS'][i]);
    }
    u32(t, AT.weapons + 4, 20);
    put(t, AT.weaponNames, 'LMG');
    put(t, AT.explosionNames, 'EX_SMALL');
    t[AT.unitCount] = 2;
    t[AT.buildingCount] = 2;
    u32(t, AT.weaponCount, 1);
    t[AT.explosionCount] = 1;
    t[AT.unitGroupCount] = 2;
    t[AT.buildingGroupCount] = 2;
    change?.(t);
    return t;
}

describe('Dune 2000 Templates.bin', () => {
    it('reads each template, named, with its references named too', () => {
        const data = makeTemplates();
        expect(detect(data, 'x.bin').id).toBe('templates-d2k');
        const r = templates.parse(data, ctx('Templates.bin'));
        expect(r.warnings).toEqual([]);
        expect(r.summary).toEqual([
            ['Units', '2 templates, in 2 groups'],
            ['Buildings', '2 templates, in 2 groups'],
            ['Weapons', '1'],
            ['Explosions', '1'],
        ]);
        const trike = r.fields[0].children![1];
        expect(trike.name).toBe('Unit 1 “Trike”');
        expect(trike.children!.find((f) => f.name === 'Main weapon')!.value).toBe('0: LMG');
        expect(trike.children!.find((f) => f.name === 'Unit group')!.value).toBe('1: Trike');
        const trap = r.fields[1].children![0];
        expect(trap.children!.find((f) => f.name === 'Power')!.value).toBe('makes 200');
        expect(r.fields[1].children![2]).toMatchObject({ name: 'Slots 2–99', value: 'unused' });
    });

    it('says when a reference is past its table; refuses what isn’t one', () => {
        const bad = makeTemplates((t) => (t[AT.units + UNIT_SIZE + 12] = 5));
        expect(templates.parse(bad, ctx('Templates.bin')).warnings).toEqual(['A reference is past the end of its table: Trike’s weapon (5).']);
        expect(() => templates.parse(new Uint8Array(1000), ctx('Templates.bin'))).toThrow(/^This isn’t Dune 2000’s Templates\.bin/);
        // A size it can’t be: not taken for one by its contents, even with the name.
        expect(detect(new Uint8Array(TEMPLATES_SIZE), 'x.bin').id).not.toBe('templates-d2k');
        expect(detect(new Uint8Array(100), 'Templates.bin').id).toBe('templates-d2k');
        void WEAPON_SIZE;
    });
});

/** A mission: Atreides (no AI) against the Harkonnen (AI), a timer condition, and a message event when it holds. */
function makeMission(change?: (m: Uint8Array) => void): Uint8Array {
    const m = dune2000Mission('BLOXBGBS');
    put(m, MIS.tileAttributes, 'TILEATR3');
    m.set([3, 2], MIS.tech);
    u32(m, MIS.money, 5000);
    m.set([0, 1, 2, 3, 4, 5, 6, 7], MIS.houses);
    m[MIS.ai + 7608 + 1] = 1;
    for (let s = 0; s < 8; s++) for (let t = 0; t < 8; t++) m[MIS.allegiance + s * 8 + t] = s === t ? 0 : 1;
    // Condition 0: a timer, = (2) 100 ticks.
    const c = MIS.conditions;
    m[c + 25] = 3;
    m[c + 27] = 2;
    u32(m, c, 100);
    // Event 0: Show Message, text 2 of TEXT.UIB (“Returning to game menu”), when condition 0.
    const e = MIS.events;
    m[e + 12] = 1;
    m[e + 13] = 17;
    u32(m, e + 8, 500);
    m[e + 19] = 0;
    u32(m, e + 47 + 21, 2);
    m[MIS.counts] = 1;
    m[MIS.counts + 1] = 1;
    u32(m, MIS.timeLimit, -1);
    change?.(m);
    return m;
}

describe('Dune 2000 missions', () => {
    it('reads the sides, the script in words, and the tile set', () => {
        const data = makeMission();
        expect(detect(data, '_x.mis').id).toBe('mission-d2k');
        const r = mission.parse(data, ctx('_x.mis', { 'TEXT.UIB': d2kStringTable() }));
        expect(r.warnings).toEqual([]);
        expect(r.summary).toEqual([
            ['Tile set', 'BLOXBGBS, attributes TILEATR3'],
            ['Script', '1 events, 1 conditions'],
            ['Time limit', 'none'],
            ['AI on', 'side 1 (Harkonnen)'],
        ]);
        if (r.preview?.kind !== 'stack') throw new Error('no preview');
        const script = r.preview.items[1].preview;
        expect(script.kind === 'text' && script.text.split('\n')).toEqual([
            'C0  Timer: Operation: =; Ticks: 100',
            '',
            'E0  Show Message: Screen pos.: Chat; Color: Red; Sound mode: Default sound; Duration: 500 | “Returning to game menu” (text 2)',
            '      when C0',
        ]);
    });

    it('says when an event’s condition or a kind doesn’t exist; reads the community patch’s longer layout; refuses the rest', () => {
        const badRef = makeMission((m) => (m[MIS.events + 19] = 7));
        expect(mission.parse(badRef, ctx('_x.mis')).warnings).toEqual(['1 of the events’ conditions are past the 1 the mission has.']);
        // 58 is an empty slot in the community patch's kinds; conditions stop at 41.
        const badKind = makeMission((m) => ((m[MIS.events + 13] = 58), (m[MIS.conditions + 25] = 99)));
        expect(mission.parse(badKind, ctx('_x.mis')).warnings).toEqual([
            'Condition 0 is of kind 99, which neither the game nor the community patch has.',
            'Event 0 is of kind 58, which neither the game nor the community patch has.',
        ]);
        // The patch's layout: 16-bit counts, 208 more conditions, the events past 64.
        const longer = new Uint8Array(MIS.size + 4 + 208 * 28 + 72);
        longer.set(makeMission());
        longer.set([65, 0, 1, 0], MIS.size);
        expect(detect(longer, '_x.mis').id).toBe('mission-d2k');
        expect(mission.parse(longer, ctx('_x.mis')).summary).toContainEqual(['Script', '65 events, 1 conditions (the community patch’s longer layout)']);
        // A length that doesn't add up: CD's test missions are 6,144 bytes longer than the game's, and laid out otherwise.
        expect(() => mission.parse(new Uint8Array(MIS.size + 6144), ctx('_testh.mis'))).toThrow(/^This isn’t a Dune 2000 mission/);
        expect(
            detect(
                makeMission((m) => (m[MIS.allegiance] = 9)),
                '_x.mis'
            ).id
        ).not.toBe('mission-d2k');
    });
});

describe('Dune 2000 maps from the community patch', () => {
    it('reads concrete and spice in the tile word, and the special numbers that name their templates', () => {
        // Tile 3 with concrete owned by side 2; tile 4 with spice 3 (thick); a Harkonnen (1) Trike (template 1) as 0x4000.
        const data = dune2000Map({
            width: 3,
            height: 1,
            cells: [
                [0x1000 | (2 << 13) | 3, 0],
                [(3 << 13) | 4, 0],
                [5, 0x4000 | (1 << 6) | 1],
            ],
        });
        expect(detect(data, 'x.map').id).toBe('map-d2k');
        const r = map.parse(data, ctx('x.map', { 'TEMPLATES.BIN': makeTemplates() }));
        expect(r.warnings).toEqual([]);
        expect(r.fields[2].children!.map((f) => f.value)).toEqual(['tile 3, concrete (Ordos’s)', 'tile 4, spice 3 (thick)', 'tile 5, Harkonnen Trike']);
        expect(r.summary).toContainEqual(['The community patch’s', '1 cell of concrete, 1 cell of spice in the tile word: the original game reads those bits as part of the tile']);
    });
});

describe('Dune 2000 SOUND.RS', () => {
    it('lists its WAV files, each readable', async () => {
        const data = dune2000SoundRs();
        expect(detect(data, 'SOUND.RS').id).toBe('sound-rs');
        const r = soundRs.parse(data, ctx('SOUND.RS'));
        expect(r.warnings).toEqual([]);
        expect(r.entries!.map((e) => e.name)).toEqual(['TONE1.WAV', 'TONE2.WAV']);
        const wav = await inspect(r.entries![1].data, { name: 'TONE2.WAV', names: [] });
        expect(wav.format.id).toBe('wav');
        expect(r.end).toBe(data.length);
    });

    it('says when a name is listed twice; refuses a list that doesn’t fit', () => {
        const tone = dune2000SoundRs().subarray(4 + 2 * 18);
        const twice = dune2000SoundRs([
            ['A.WAV', tone],
            ['a.wav', tone],
        ]);
        expect(soundRs.parse(twice, ctx('SOUND.RS')).warnings).toEqual(['A name is listed more than once (a.wav): the game finds only one file by each.']);
        const bad = dune2000SoundRs();
        bad[0] += 1;
        expect(() => soundRs.parse(bad, ctx('SOUND.RS'))).toThrow(/^This isn’t Dune 2000’s SOUND\.RS/);
        // A name as long as a file can make it (300,000 letters): read, not a crash.
        const long = soundRs.parse(dune2000SoundRs([[`${'A'.repeat(300_000)}.WAV`, tone]]), ctx('SOUND.RS'));
        expect(long.entries![0].name).toHaveLength(300_004);
    });
});

describe('Dune 2000 tile attributes and special numbers', () => {
    it('reads what each tile allows, its ground and its hint', () => {
        const data = dune2000TileAttributes();
        expect(detect(data, 'x.bin').id).toBe('tileatr-d2k');
        const text = d2kStringTable(Array.from({ length: 230 }, (_, i): [string, string] => [`K${i}`, i === 229 ? 'Spice' : '']));
        const r = tileAttributes.parse(data, ctx('TILEATR1.BIN', { 'TEXT.UIB': text, 'SPEED.BIN': dune2000Speed() }));
        expect(r.warnings).toEqual([]);
        expect(r.fields[0].children![3].value).toBe('nothing can cross, buildable, ground 0');
        expect(r.fields[0].children![1].value).toBe('anything can cross, ground 1 (rock)');
        expect(r.fields[1].children![5].value).toBe('229: “Spice”');
        expect(r.summary[1][1]).toMatch(/^0: 267 tiles \(infantry ×1, tracked ×1, wheeled ×1, flying ×1\); 1 \(rock\): 267 tiles \(infantry ×0\.9/);
    });

    it('says when a tile has bits only a map’s cells have; refuses the wrong size', () => {
        const data = dune2000TileAttributes();
        data[0] |= 0x08;
        expect(tileAttributes.parse(data, ctx('TILEATR1.BIN')).warnings[0]).toMatch(/^1 tile has bits set that the game sets on a map’s cells as it runs/);
        expect(detect(data, 'x.bin').id).not.toBe('tileatr-d2k');
        expect(() => tileAttributes.parse(new Uint8Array(100), ctx('TILEATR1.BIN'))).toThrow(/^This isn’t a Dune 2000 TILEATR/);
    });

    it('reads TILEDATA.BIN: what each number places, named from Templates.bin', () => {
        const data = dune2000TileData();
        expect(detect(data, 'x.bin').id).toBe('tiledata-d2k');
        const r = tileData.parse(data, ctx('TILEDATA.BIN'));
        expect(r.warnings).toEqual([]);
        expect(r.summary).toEqual([
            ['Numbers that place something', '4'],
            ['Units', '2'],
            ['Buildings', '1'],
        ]);
        expect(r.fields.find((f) => f.name === '4')!.value).toBe('Atreides building group 6');
        const named = tileData.parse(dune2000TileData(), ctx('TILEDATA.BIN', { 'TEMPLATES.BIN': makeTemplates() }));
        expect(named.fields.find((f) => f.name === '180')!.value).toBe('Atreides Light Inf');
        const odd = dune2000TileData();
        odd[180 * 4 + 3] = 7;
        expect(tileData.parse(odd, ctx('TILEDATA.BIN')).warnings).toEqual(['1 entry is of a kind that isn’t 0, 1, 2, 128 or 255.']);
        expect(detect(odd, 'x.bin').id).not.toBe('tiledata-d2k');
    });
});

describe('Dune 2000’s other tables', () => {
    it('reads SPEED.BIN and ARMOUR.BIN, and says when their values are off', () => {
        expect(detect(dune2000Speed(), 'x.bin').id).toBe('speed-d2k');
        const s = speed.parse(dune2000Speed(), ctx('SPEED.BIN'));
        expect([s.warnings, s.summary]).toEqual([[], [['Unit kinds', 'Infantry, Tracked, Wheeled, Flying']]]);
        const tail = dune2000Speed();
        tail[300] = 1;
        expect(speed.parse(tail, ctx('SPEED.BIN')).warnings).toEqual(['Its last 128 bytes, zeros in the game’s, aren’t all zero.']);

        expect(detect(dune2000Armour(), 'x.bin').id).toBe('armour-d2k');
        const a = armour.parse(dune2000Armour(), ctx('ARMOUR.BIN'));
        expect(a.warnings).toEqual([]);
        expect(a.fields[0].children![1].children![0].children!.map((f) => f.value).slice(0, 2)).toEqual(['0%', '50%']);
        const many = dune2000Armour();
        many[2700] = 40;
        expect(armour.parse(many, ctx('ARMOUR.BIN')).warnings).toEqual(['It says 40 warheads are used, but there’s room for 30.']);
    });

    it('knows VARS.BIN, TECHPOS.BIN and COLOURS.BIN by their names alone', async () => {
        const v = new Uint8Array(80);
        v[0x04] = 100;
        expect(detect(v, 'VARS.BIN').id).toBe('vars-d2k');
        expect(detect(v, 'other.bin').id).not.toBe('vars-d2k');
        expect(vars.parse(v, ctx('VARS.BIN')).summary).toContainEqual(['Spice a load is worth', '100']);
        // Opened by its name: read as such, with nothing to warn about.
        expect((await inspect(v, { name: 'VARS.BIN', names: [] })).format.id).toBe('vars-d2k');

        const t = new Uint8Array(500).fill(0xff);
        t.set([0, 0, 1, 2, 0xfe], 0);
        expect(detect(t, 'TECHPOS.BIN').id).toBe('techpos-d2k');
        const tp = techpos.parse(t, ctx('TECHPOS.BIN', { 'TEMPLATES.BIN': makeTemplates() }));
        expect(tp.fields[0].children![0].value).toBe('Atreides Light Inf, Harkonnen Light Inf, Ordos Trike, at (2, -2)');

        const c = new Uint8Array(256);
        new DataView(c.buffer).setUint16(0, 0x7c00, true);
        expect(detect(c, 'COLOURS.BIN').id).toBe('house-colors-d2k');
        const hc = houseColors.parse(c, ctx('COLOURS.BIN'));
        expect(hc.preview?.kind === 'picture' && [...hc.preview.rgba.subarray(0, 4)]).toEqual([255, 0, 0, 255]);
        expect(hc.fields[0].children![0].value).toBe('#ff0000');
    });

    it('reads BUILEXP.BIN, CIRCLES.BIN and PALETTE.RES, and refuses what isn’t them', () => {
        const b = buildingExplosions.parse(dune2000BuildingExplosions(), ctx('BUILEXP.BIN', { 'TEMPLATES.BIN': makeTemplates() }));
        expect(b.fields[0]).toMatchObject({ name: '0: Atreides Wind Trap', value: '2 explosions' });
        expect(b.fields[0].children![1].value).toBe('explosion 3 at (0, 0), after 0 frames');

        const c = circles.parse(dune2000Circles(), ctx('CIRCLES.BIN'));
        expect(c.preview?.kind === 'images' && c.preview.frames.map((f) => f.width)).toEqual([1, 3, 5, 7, 9, 11, 13, 15]);
        const lopsided = dune2000Circles();
        lopsided[1 + 9 + 25] = 0;
        expect(detect(lopsided, 'x.bin').id).not.toBe('circles-d2k');

        const pal = palette6();
        const s = shading.parse(dune2000ShadingTables(), ctx('PALETTE.RES', { 'PALETTE.BIN': pal }));
        expect(s.preview).toMatchObject({ kind: 'images', frames: [{ width: 256, height: 3 }] });
        expect(s.summary).toEqual([['Tables', '3, each a color for each of the 256: the game’s has 577, and what each does is known only for those']]);
        const shifted = dune2000ShadingTables();
        shifted[1] = 2;
        expect(() => shading.parse(shifted, ctx('PALETTE.RES'))).toThrow(/its first table doesn’t leave each color as it is/);
    });

    it('reads FONTCOL.FPL and the UI’s colors, menus and campaign', () => {
        const f = fontPalette.parse(dune2000FontPalette(), ctx('FONTCOL.FPL'));
        expect(f.preview?.kind === 'palette' && [...f.preview.colors.subarray(6, 9)]).toEqual([104, 0, 0]);

        const colors = uiColors.parse(dune2000UiColors(), ctx('colours.uib'));
        expect(colors.fields[2]).toMatchObject({ name: 'Red', value: '#5a0010' });
        expect(detect(dune2000UiColors([['Red', 0x1000000]]), 'colours.uib').id).not.toBe('ui-colors-d2k');

        const m = menus.parse(dune2000Menus(), ctx('menus.uib'));
        expect(m.preview?.kind === 'table' && m.preview.rows[0].cells).toEqual({ name: 'MAINMENU', file: 'mainmenu.uid', layout: 'mainmenu.uil', first: '0', second: '1' });

        const c = campaign.parse(dune2000Campaign(), ctx('campaign.uib'));
        const first = c.fields[0].children![1];
        expect(first).toMatchObject({ name: 'Mission 1', value: 'a1v1 or a1v2' });
        expect(first.children!.find((x) => x.name === 'Enemy house')!.value).toBe('Harkonnen');
        expect(() => campaign.parse(new Uint8Array(100), ctx('campaign.uib'))).toThrow(/^This isn’t Dune 2000’s CAMPAIGN\.UIB/);
    });
});
