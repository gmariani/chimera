import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Companion, Entry, Field, Parsed, Preview } from '../../core/types';
import { gameDir } from '../../testing/game-data';
import { eobDecorations, eobFont, eobItems, eobItemTypes, eobLevel, eobLevels, eobMaze, eobMazeWalls, eobSave, eobTiles, eobView } from '../../testing/samples';
import { lcwRuns } from '../westwood/encoders.test-util';
import pak from '../westwood/pak';
import pal from '../westwood/pal';
import { detect } from '../index';
import { inspect } from '../inspect';
import { unpacked } from './common';
import decorations from './decorations';
import font from './font';
import inf from './inf';
import items from './items';
import itemTypes from './item-types';
import levels from './levels';
import maze from './maze';
import save from './save';
import { partWalls, PART } from './sniff';
import vcn from './vcn';
import { drawView, readTiles, viewTiles } from './view';
import vmp from './vmp';

const files =
    (list: Record<string, Uint8Array>) =>
    (name: string): Companion[] => {
        const hit = Object.keys(list).find((n) => n.toLowerCase() === name.toLowerCase());
        return hit ? [{ data: list[hit], source: hit }] : [];
    };
const parse = (
    parser: { parse: (d: Uint8Array, c: { name: string | null; names: string[]; find?: (n: string) => Companion[] }) => Parsed },
    data: Uint8Array,
    name: string,
    companions: Record<string, Uint8Array> = {}
) => parser.parse(data, { name, names: [], find: files(companions) });
const summary = (r: Parsed, label: string) => r.summary.find(([l]) => l === label)?.[1];
const child = (r: Parsed, ...path: string[]): Field | undefined => {
    let found: Field | undefined;
    let list: Field[] = r.fields;
    for (const name of path) {
        found = list.find((c) => c.name === name);
        list = found?.children ?? [];
    }
    return found;
};
const stackTitles = (p: Preview | undefined) => (p?.kind === 'stack' ? p.items.map((i) => i.title) : []);
const u16 = (v: number) => [v & 0xff, v >> 8];
/** A 6-bit palette of 256 grays (0 to 63 and round again). */
const grays = Uint8Array.from({ length: 768 }, (_, i) => Math.floor(i / 3) & 63);

describe('Eye of the Beholder font (Westwood v2)', () => {
    it('reads the sample: 6 × 7, three drawn, the rest sharing a blank', () => {
        const data = eobFont();
        expect(detect(data, 'FONT6.FNT').id).toBe('fnt-eob');
        const r = parse(font, data, 'x.fnt');
        expect(r.warnings).toEqual([]);
        expect(summary(r, 'Size')).toBe('6 × 7');
        expect(summary(r, 'Shared')).toBe('124 characters use another’s rows');
        // E: the top row is five pixels from the left, the top bit first.
        const e = r.preview!.kind === 'images' ? r.preview!.frames[0x45] : null;
        expect([...e!.pixels.subarray(0, 6)]).toEqual([1, 1, 1, 1, 1, 0]);
        expect(r.fields.reduce((n, f) => n + f.length, 0)).toBe(data.length);
    });

    it('leaves another .fnt alone: Windows’ fonts have that extension too', () => {
        // How a Windows 3 font starts: version 2.0, its size, then who made it.
        const windows = new Uint8Array(400);
        windows.set([0x00, 0x02, 0x90, 0x01, 0, 0, ...new TextEncoder().encode('(c) Copyright Someone')]);
        expect(detect(windows, 'HELV.FNT').id).toBe('raw');
    });

    it('says when characters share part of their rows, or draw past the width; refuses what isn’t one', () => {
        const overlap = eobFont();
        overlap.set(u16(0x104 + 3), 2 + 0x45 * 2);
        expect(parse(font, overlap, 'x.fnt').warnings[0]).toMatch(/^1 character’s rows run into the next one’s/);
        const wide = eobFont();
        wide[0x104 + 7] |= 0x02;
        expect(parse(font, wide, 'x.fnt').warnings).toEqual(['1 character has pixels past the font’s width (6), which the game never draws.']);
        const size = eobFont();
        size[0] ^= 1;
        expect(() => parse(font, size, 'x.fnt')).toThrow(/^This isn’t a Westwood font \(v2\)/);
    });
});

describe('Eye of the Beholder wall tiles and view', () => {
    it('reads the tiles, in grays without the palette, and asks for it', () => {
        const r = parse(vcn, eobTiles(), 'BRICK.VCN', { other: new Uint8Array(1) });
        expect(r.warnings).toEqual([]);
        expect(summary(r, 'Tiles')).toBe('4');
        expect(r.wanted).toMatch(/^Open BRICK\.PAL/);
        expect(stackTitles(r.preview)).toEqual(['In the walls’ colors', 'In the floor and ceiling’s colors']);
        const bad = eobTiles();
        bad[0] = 5;
        expect(() => parse(vcn, bad, 'x.vcn')).toThrow(/^This isn’t Eye of the Beholder’s wall tiles/);
    });

    it('draws a wall’s tiles where the table puts them, through the walls’ colors', () => {
        const tiles = readTiles(eobTiles());
        const data = eobView();
        const numbers = Uint16Array.from({ length: 761 }, (_, i) => data[2 + i * 2] | (data[3 + i * 2] << 8));
        // The wall beside the party on the left (P) starts at its tile numbers' start, at the window's top left: tile 1.
        const image = drawView(tiles, numbers, viewTiles(numbers, 1, ['P-east']));
        // Tile 1's top-left pixel is 1 (mortar): the walls' color 1 is 33.
        expect(image.pixels[0]).toBe(33);
        // Where no wall is, the floor and ceiling (tile 2, through the other table: 16 + its pixel).
        expect(image.pixels[10 * 8]).toBe(16 + 2);
    });

    it('draws the view from its tiles and palette, and says when it uses tiles past them', () => {
        const companions = { 'BRICK.VCN': eobTiles(), 'BRICK.PAL': grays };
        const r = parse(vmp, eobView(), 'BRICK.VMP', companions);
        expect(r.warnings).toEqual([]);
        expect(stackTitles(r.preview)).toEqual(['Floor and ceiling', 'Wall 1 (solid wall): down a corridor', 'Wall 1 (solid wall): in front']);
        expect(r.links!.map((l) => [l.name, l.source])).toEqual([
            ['BRICK.VCN', 'BRICK.VCN'],
            ['BRICK.PAL', 'BRICK.PAL'],
        ]);
        const past = eobView();
        past.set(u16(9), 2 + 400 * 2);
        expect(parse(vmp, past, 'BRICK.VMP', companions).warnings).toEqual(['It uses tile 9, but BRICK.VCN has only 4: the game would draw what follows the tiles in its memory.']);
        expect(() => parse(vmp, eobView().subarray(0, 100), 'x.vmp')).toThrow(/^This isn’t Eye of the Beholder’s view of the dungeon/);
    });

    it('opens tiles packed as a CPS under their own name, as the game ships them', async () => {
        const tiles = eobTiles();
        const body = lcwRuns(tiles);
        const cps = Uint8Array.from([...u16(8 + body.length), ...u16(4), tiles.length & 0xff, (tiles.length >> 8) & 0xff, 0, 0, 0, 0, ...body]);
        const outer = await inspect(cps, { name: 'BRICK.VCN', names: [] });
        expect(outer.format.id).toBe('cps');
        expect(outer.checks.filter((c) => c.level === 'danger')).toEqual([]);
        const inner = outer.parsed.entries![0] as Entry;
        expect(inner.name).toBe('BRICK.VCN');
        expect(detect(inner.data, inner.name).id).toBe('vcn-eob');
        expect(unpacked(cps)).toEqual(tiles);
    });
});

describe('Eye of the Beholder maze and level', () => {
    it('reads the maze, and what its own numbers are from the level’s INF', () => {
        const alone = parse(maze, eobMaze(), 'LEVEL1.MAZ', { other: new Uint8Array(1) });
        expect(alone.warnings).toEqual([]);
        expect(summary(alone, 'Doors')).toBe('2 sides');
        expect(summary(alone, 'Stairs')).toBe('0 up, 1 down');
        expect(alone.wanted).toMatch(/^Open LEVEL1\.INF/);
        const both = parse(maze, eobMaze(), 'LEVEL1.MAZ', { 'LEVEL1.INF': eobLevel() });
        expect(summary(both, 'Numbers')).toBe('as LEVEL1.INF sets them up');
        expect(child(both, 'Cells', 'Row 6', '(4, 6)', 'North')!.value).toBe('40 (wall, as LEVEL1.INF sets it up)');
        // A number the INF doesn't set up is nothing, as the game clears them: said, not warned about.
        const unset = eobMaze();
        unset[6 + (6 * 32 + 5) * 4] = 53;
        const r = parse(maze, unset, 'LEVEL1.MAZ', { 'LEVEL1.INF': eobLevel() });
        expect(r.warnings).toEqual([]);
        expect(summary(r, 'Not set up')).toBe('53: drawn as nothing');
        expect(() => parse(maze, eobMaze().subarray(0, 4000), 'x.maz')).toThrow(/^This isn’t an Eye of the Beholder maze/);
    });

    it('reads the level: its files, monsters, walls, script and the cells that run it', () => {
        const data = eobLevel();
        expect(detect(data, 'LEVEL1.INF').id).toBe('inf-eob');
        const r = parse(inf, data, 'LEVEL1.INF');
        expect(r.warnings).toEqual([]);
        expect(summary(r, 'Monsters')).toBe('2');
        expect(summary(r, 'Script')).toBe('19 bytes');
        expect(child(r, 'Header', 'Monster timers')!.value).toBe('2 groups');
        expect(child(r, 'Walls and decorations', 'Maze number 40', 'What it lets through')!.value).toBe('nothing');
        expect(child(r, 'Walls and decorations', 'Maze number 41', 'What it lets through')!.value).toBe('the party and big thrown items, small thrown items, monsters');
        expect(child(r, 'Cells that run the script', 'Cell (4, 6)', 'When it runs')!.value).toBe('an item is put down or lands on it');
        expect(r.fields.reduce((n, f) => n + f.length, 0)).toBe(data.length);
    });

    it('says when a cell’s script starts outside the script, or a cell is listed twice or outside the level', () => {
        const data = eobLevel();
        const triggers = data[0] | (data[1] << 8);
        const outside = data.slice();
        outside.set(u16(10), triggers + 2 + 3);
        expect(parse(inf, outside, 'x.inf').warnings[0]).toMatch(/^The script for cell \(2, 5\) is said to start at 10, outside the script/);
        const twice = data.slice();
        twice.set(u16(5 * 32 + 2), triggers + 2 + 5);
        expect(parse(inf, twice, 'x.inf').warnings).toEqual(['1 cell is listed more than once: the game joins their events, but keeps only the last one’s script.']);
        const beyond = data.slice();
        beyond.set(u16(1024), triggers + 2);
        expect(parse(inf, beyond, 'x.inf').warnings[0]).toBe('Cell 1024, listed to run the script, is outside the level’s 1,024.');
        expect(() => parse(inf, data.subarray(0, data.length - 1), 'x.inf')).toThrow(/^This isn’t an Eye of the Beholder level/);
    });

    it('reads the decorations, and says when a rectangle reaches past the picture', () => {
        const r = parse(decorations, eobDecorations(), 'BRICK.DAT');
        expect(r.warnings).toEqual([]);
        expect(child(r, 'Decorations', 'Decoration 0', 'Drawn with it')!.value).toBe('decoration 1');
        expect(child(r, 'Rectangles', 'Rectangle 2')!.value).toBe('24 × 24 at (32, 20)');
        const wide = eobDecorations();
        wide.set(u16(40), wide.length - 8 + 4);
        expect(parse(decorations, wide, 'x.dat').warnings).toEqual(['1 rectangle reaches past the 320 × 200 picture they’re cut from.']);
        expect(() => parse(decorations, eobDecorations().subarray(0, 50), 'x.dat')).toThrow(/^This isn’t Eye of the Beholder’s decorations/);
    });
});

describe('Eye of the Beholder items', () => {
    it('reads the items by the names they show, and the types', () => {
        const r = parse(items, eobItems(), 'ITEM.DAT');
        expect(r.warnings).toEqual([]);
        const rows = r.preview!.kind === 'table' ? r.preview!.rows.map((row) => [row.cells.name, row.cells.type, row.cells.where]) : [];
        // The sword's identified name is the blank one: it keeps its other name.
        expect(rows).toEqual([
            ['Long Sword', 'long sword', 'not on a level'],
            ['Healing Potion', 'potion', 'level 1, (4, 5)'],
            ['Key', 'key', 'level 1, (4, 6)'],
        ]);
        const bad = eobItems();
        bad[2] = 99;
        expect(parse(items, bad, 'ITEM.DAT').warnings).toEqual(['1 item’s name is a number past the 6 in the list.']);
        expect(() => parse(items, eobItems().subarray(0, 40), 'ITEM.DAT')).toThrow(/^This isn’t Eye of the Beholder’s ITEM\.DAT/);

        const t = parse(itemTypes, eobItemTypes(), 'ITEMTYPE.DAT');
        expect(t.preview!.kind === 'table' && t.preview!.rows.map((row) => [row.cells.name, row.cells.slots, row.cells.classes, row.cells.small])).toEqual([
            ['axe', 'pack', 'fighter, thief', '1d6'],
            ['long sword', 'pack', 'fighter, mage, cleric, thief', '0d0'],
            ['short sword', 'ring', 'fighter, mage, cleric, thief', '0d0'],
        ]);
        expect(() => parse(itemTypes, eobItemTypes().subarray(0, 20), 'ITEMTYPE.DAT')).toThrow(/^This isn’t Eye of the Beholder’s ITEMTYPE\.DAT/);
    });
});

describe('Eye of the Beholder saved game and LEVELS.TMP', () => {
    it('gives back the maze it packed, its door opened, and counts the monsters still there', () => {
        const data = eobLevels();
        expect(detect(data, 'LEVELS.TMP').id).toBe('levels-eob');
        const r = parse(levels, data, 'LEVELS.TMP');
        expect(r.warnings).toEqual([]);
        expect(summary(r, 'Levels')).toBe('1 of 12 kept');
        expect(summary(r, 'Monsters')).toBe('1');
        const walls = partWalls(data, 0)!.walls;
        const expected = eobMazeWalls();
        expected.set([0, 7, 0, 7], (5 * 32 + 10) * 4);
        expect(walls).toEqual(expected);
        expect(child(r, 'Level 1', 'Monsters', 'Monster 1')!.value).toBe('kobold (0), no longer on the level: killed');
        const broken = data.slice();
        broken.set([0x81, 1, 0x80], PART);
        expect(parse(levels, broken, 'LEVELS.TMP').warnings).toEqual(['1 level’s walls don’t unpack to a maze: Level 2.']);
        expect(() => parse(levels, data.subarray(0, PART), 'LEVELS.TMP')).toThrow(/^This isn’t Eye of the Beholder’s LEVELS\.TMP/);
    });

    it('reads the save: the party, where it is, and the levels kept', () => {
        const data = eobSave();
        expect(data.length).toBe(33_101);
        expect(detect(data, 'EOBDATA.SAV').id).toBe('save-eob');
        const r = parse(save, data, 'EOBDATA.SAV', { 'ITEM.DAT': eobItems() });
        expect(r.warnings).toEqual([]);
        expect(summary(r, 'Party')).toBe('ANYA, BRAM');
        expect(summary(r, 'Where')).toBe('level 1, (3, 5), facing east');
        expect(summary(r, 'Levels kept')).toBe('1');
        expect(child(r, 'Characters', 'Character 2', 'Race')!.value).toBe('dwarf, male (6)');
        expect(child(r, 'Characters', 'Character 1', 'Inventory', 'Main hand')!.value).toBe('Long Sword (1)');
        expect(stackTitles(r.preview)).toEqual(['The party', 'Level 1, where the party is']);
        expect(r.fields.reduce((n, f) => n + f.length, 0)).toBe(data.length);
    });

    it('says when the party’s level is out of range, or a kept level doesn’t unpack', () => {
        const PARTY = 6 * 243;
        const level = eobSave();
        level.set(u16(13), PARTY);
        expect(parse(save, level, 'EOBDATA.SAV').warnings).toEqual(['The party is said to be on level 13; the game has 1 to 12.']);
        const kept = eobSave();
        kept.set(u16(0x2001), PARTY + 8);
        expect(parse(save, kept, 'EOBDATA.SAV').warnings).toEqual(['Levels past the 12th are marked as kept (0x2001).']);
        const broken = eobSave();
        broken.set(u16(3), PARTY + 8);
        expect(parse(save, broken, 'EOBDATA.SAV').warnings).toEqual(['Level 2 is marked as kept, but its walls don’t unpack to a maze.']);
        expect(() => parse(save, eobSave().subarray(1), 'EOBDATA.SAV')).toThrow(/^This isn’t Eye of the Beholder’s saved game/);
    });
});

describe('Eye of the Beholder palettes', () => {
    it('takes values with bit 5 copied up quietly, as the game’s level palettes have them, and still warns of others', () => {
        // 42 stored as 0xEA and 63 as 0xFF, as in BRICK.PAL.
        const signed = Uint8Array.from({ length: 768 }, (_, i) => [0, 0xea, 0xff, 0x15][i % 4]);
        const r = parse(pal, signed, 'BRICK.PAL');
        expect(r.warnings).toEqual([]);
        expect(r.fields[0].value).toBe('#00aaff (red 0, green 42, blue 63)');
        const mixed = signed.slice();
        mixed[5] = 0x80;
        expect(parse(pal, mixed, 'x.pal').warnings[0]).toMatch(/values are over 63, more than VGA's 6 bits can hold/);
    });
});

/** Every file of the game, and every file in its PAKs (unpacked when packed), read as the app reads them. */
const folder = gameDir('eyeOfTheBeholder');
describe.skipIf(!folder)('Eye of the Beholder, the real files', () => {
    const real = (name: string) => new Uint8Array(readFileSync(join(folder!, name)));
    const entries = () =>
        readdirSync(folder!)
            .filter((n) => /\.pak$/i.test(n))
            .flatMap((n) => pak.parse(real(n), { name: n, names: [] }).entries!);

    it('reads every file with nothing to say, but for the known quirks of the shipped files', async () => {
        // ADLIB.DAT's songs use an instrument it lacks; EOBDATA4.PAK lists 7 palettes twice (identical copies); EOBTITLE.CMP's
        // picture runs past its end (ScummVM's decoder reads it the same way): all as the game shipped them.
        const known = ['ADLIB.DAT', 'EOBDATA4.PAK', 'EOBTITLE.CMP'];
        const said: string[] = [];
        const look = async (data: Uint8Array, name: string, depth: number) => {
            const r = await inspect(data, { name, names: [] });
            const told = [...r.parsed.warnings, ...r.checks.filter((c) => c.level !== 'info').map((c) => c.text)];
            if (told.length && !known.includes(name)) said.push(`${name}: ${told.join(' | ')}`);
            if (depth < 2) for (const e of r.parsed.entries ?? []) await look(e.data, e.name ?? e.label, depth + 1);
        };
        for (const n of readdirSync(folder!)) await look(real(n), n, 0);
        expect(said).toEqual([]);
    }, 60_000);

    it('has LEVELS.TMP’s levels as the save’s, and level 1’s maze as its MAZ with doors opened', () => {
        const tmp = real('LEVELS.TMP');
        const sav = real('EOBDATA.SAV');
        expect(sav.subarray(sav.length - 99 - tmp.length, sav.length - 99)).toEqual(tmp);
        const mazeFile = entries()
            .find((e) => e.name === 'LEVEL1.MAZ')!
            .data.subarray(6);
        const now = partWalls(tmp, 0)!.walls;
        const changed = [...now].map((v, i) => [mazeFile[i], v]).filter(([was, is]) => was !== is);
        // The party opened 10 doors' sides on level 1: each from closed to open (3 to 7, 8 to 12), as the maze's fields say.
        const doors = changed.filter(([was]) => was >= 3 && was <= 22);
        expect(doors.length).toBe(10);
        expect(doors.every(([was, is]) => is === was + 4)).toBe(true);
    });

    it('lays out every view as 330 numbers and 6 kinds of wall, and every level’s parts add up', () => {
        const all = entries();
        for (const e of all.filter((e) => /\.(vmp|emp)$/i.test(e.name!))) expect(parse(vmp, e.data, e.name!).summary[0]).toEqual(['Kinds of wall', '6']);
        const infs = all.filter((e) => /\.inf$/i.test(e.name!));
        expect(infs.length).toBe(12);
        for (const e of infs) {
            const r = parse(inf, unpacked(e.data)!, e.name!);
            expect(r.warnings, e.name!).toEqual([]);
            expect(Number(summary(r, 'Cells that run it'))).toBeGreaterThan(30);
        }
    });
});
