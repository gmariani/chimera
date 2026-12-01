import { describe, expect, it } from 'vitest';
import type { Companion } from '../../core/types';
import { d2kLayout, d2kStringTable, dune2000Font, dune2000FontMap, dune2000Graphics, dune2000Map, dune2000Mission, dune2000WordFilter, palette6, samples } from '../../testing/samples';
import { expandPalette } from '../westwood/vga';
import { detect } from '../index';
import jasc from '../jasc-pal';
import font from './font';
import fontMap from './font-map';
import graphics from './graphics';
import map from './map';
import screen from './screen';
import uib from './uib';
import uil from './uil';
import wordFilter from './word-filter';

const latin1 = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

describe('Dune 2000 fonts', () => {
    it('reads each character from code 0x21, wrapping round, and isn’t taken for a Westwood font', () => {
        const data = dune2000Font();
        expect(detect(data, 'font.fnt').id).toBe('fnt-d2k');
        const r = font.parse(data, { name: 'font.fnt', names: [] });
        expect(r.warnings).toEqual([]);
        expect(r.summary).toEqual(
            expect.arrayContaining([
                ['Characters', '7 drawn, of 255'],
                ['Height', '7 pixels'],
                ['Space', '4 pixels wide'],
            ])
        );
        const characters = r.fields.find((f) => f.name === 'Characters')!.children!;
        // Code 0x43 ("C") is the 0x22nd character after 0x21.
        expect(characters[0x43 - 0x21]).toMatchObject({ name: 'Code 0x43', value: '5 × 7' });
        expect(characters[255]).toMatchObject({ name: 'Code 0x20', value: 'the space (ignored)' });
        // The first row of C: .XXX.
        const c = r.preview?.kind === 'images' ? r.preview.frames[0] : null;
        expect(c && [...c.pixels.subarray(0, 5)]).toEqual([0, 1, 1, 1, 0]);
    });

    it('names each character by the letters FONT.BIN draws with it', () => {
        // A map drawing "é" (0xE9) with code 0x45, "E"'s, and the rest as themselves.
        const map = Uint8Array.from({ length: 256 }, (_, i) => (i < 0x21 ? 0x20 : i));
        map[0xe9] = 0x45;
        const find = (name: string): Companion[] => (name === 'FONT.BIN' ? [{ data: map, source: 'DATA\\BIN' }] : []);
        const r = font.parse(dune2000Font(), { name: 'font.fnt', names: [], find });
        expect(r.fields.find((f) => f.name === 'Characters')!.children![0x45 - 0x21].name).toBe('Code 0x45 “E”, “é”');
        expect(r.links).toEqual([{ name: 'FONT.BIN', role: 'Character codes', source: 'DATA\\BIN' }]);
        expect(font.parse(dune2000Font(), { name: 'font.fnt', names: [], find: () => [] }).wanted).toMatch(/^Open FONT\.BIN/);
    });

    it('says when its first code isn’t 0x21, or the space has a picture; refuses what isn’t one', () => {
        const moved = dune2000Font();
        moved[2] = 0x20;
        expect(font.parse(moved, { name: 'f.fnt', names: [] }).warnings[0]).toMatch(/^Its first character is code 0x20, not 0x21/);
        // The space (the last entry) given a 1 × 1 picture.
        const base = dune2000Font();
        const withSpace = new Uint8Array([...base.subarray(0, base.length - 8), 1, 0, 0, 0, 1, 0, 0, 0, 9]);
        expect(font.parse(withSpace, { name: 'f.fnt', names: [] }).warnings).toEqual([
            'Its last entry, the space, has a 1 × 1 picture: the game ignores it, and draws the space as 4 pixels of nothing.',
        ]);
        expect(() => font.parse(dune2000Font().slice(0, 2000), { name: 'f.fnt', names: [] })).toThrow(/^This isn’t a Dune 2000 font/);
    });
});

describe('Dune 2000 graphics', () => {
    const px = (rgba: Uint8Array, width: number, x: number, y: number) => [...rgba.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)];

    it('draws each frame in its own palette, the last one’s, its 16-bit colors, or the game’s', () => {
        const data = dune2000Graphics();
        expect(detect(data, 'data.r8').id).toBe('r8');
        const pal = palette6();
        const find = (name: string): Companion[] => (name === 'PALETTE.BIN' ? [{ data: pal, source: 'DATA\\BIN' }] : []);
        const r = graphics.parse(data, { name: 'data.r8', names: [], find });
        expect(r.warnings).toEqual([]);
        expect(r.end).toBe(data.length);
        expect(r.links).toEqual([{ name: 'PALETTE.BIN', role: 'The game’s palette', source: 'DATA\\BIN' }]);
        expect(r.summary).toEqual(
            expect.arrayContaining([
                ['Frames', '6, 2 of them empty'],
                ['Sizes', '4 × 4'],
                ['Colors', '8-bit, and 1 frame 16-bit'],
                ['Palettes', '1 frame brings its own'],
            ])
        );
        if (r.preview?.kind !== 'picture') throw new Error('no sheet');
        const { rgba, width } = r.preview;
        // Four frames in a row, 2 pixels apart.
        expect(width).toBe(4 * 4 + 3 * 2);
        // Frame 0: index 0 see-through, 1 shadow, 2 its own palette's red 2 and blue 29 (5 bits, spread to 8).
        expect([px(rgba, width, 0, 0), px(rgba, width, 1, 0), px(rgba, width, 2, 0)]).toEqual([
            [0, 0, 0, 0],
            [0, 0, 0, 140],
            [16, 0, 239, 255],
        ]);
        // Frame 1 (type 2) takes frame 0's palette: index 16, red 16 and blue 15.
        expect(px(rgba, width, 6, 0)).toEqual([132, 0, 123, 255]);
        // Frame 2 is 16-bit: rows of red, green, blue, white.
        expect([0, 1, 2, 3].map((y) => px(rgba, width, 12, y))).toEqual([
            [255, 0, 0, 255],
            [0, 255, 0, 255],
            [0, 0, 255, 255],
            [255, 255, 255, 255],
        ]);
        // Frame 3 has no palette: the game's, index 32.
        expect(px(rgba, width, 18, 0)).toEqual([...[0, 1, 2].map((k) => (pal[96 + k] << 2) | (pal[96 + k] >> 4)), 255]);
        // The two zeros before the next frame are empty entries: frames 1 and 2.
        expect(r.fields[1]).toMatchObject({ name: 'Frames 1–2', offset: 29 + 16 + 520, length: 2, value: '2 empty' });
        expect(r.fields[2].name).toBe('Frame 3');
    });

    it('shows frames in the game’s palette as sprites, and says when it needs PALETTE.BIN or no palette at all', () => {
        const sprites = graphics.parse(dune2000Graphics([{ width: 2, height: 1, pixels: [0, 5] }]), { name: 'mouse.r8', names: [], find: () => [] });
        expect(sprites.preview).toMatchObject({ kind: 'images', transparentIndex: 0, shadowIndex: 1 });
        expect(sprites.wanted).toMatch(/^Open PALETTE\.BIN/);
        const sixteen = graphics.parse(dune2000Graphics([{ width: 1, height: 1, bits: 16, pixels: [0, 0x7c] }]), { name: 'x.r16', names: [], find: () => [] });
        expect(sixteen.summary).toEqual(expect.arrayContaining([['Palettes', 'none needed: its colors are in its pixels']]));
        expect(sixteen.wanted).toBeUndefined();
        expect(sixteen.links).toEqual([]);
    });

    it('says when a frame takes the palette of a frame before that has none; refuses what isn’t one', () => {
        const orphan = graphics.parse(dune2000Graphics([{ type: 2, width: 1, height: 1, pixels: [3] }]), { name: 'x.r8', names: [] });
        expect(orphan.warnings).toEqual(['1 frame takes the palette of a frame before, but none before it has one.']);
        expect(() => graphics.parse(dune2000Graphics([{ width: 1, height: 1, bits: 24, pixels: [1, 2, 3] }]), { name: 'x.r8', names: [] })).toThrow(/^This isn’t Dune 2000 graphics/);
        // Cut short: the last frame's pixels go past the end.
        expect(() => graphics.parse(dune2000Graphics().slice(0, -3), { name: 'x.r8', names: [] })).toThrow(/^This isn’t Dune 2000 graphics/);
        // UIBB.R8 is a bare 640 × 400 picture: named .r8, but not this format, and not taken for it.
        const bare = Uint8Array.from({ length: 640 * 400 }, (_, i) => (i * 7) & 0xff);
        expect(detect(bare, 'UIBB.R8').id).not.toBe('r8');
    });
});

describe('Dune 2000 graphics placed on the screen, and the screen’s backdrop', () => {
    const placedSample = () => samples().find((x) => x.name === 'graphics-dune2000-placed.r8')!.data;
    const at = (rgba: Uint8Array, x: number, y: number) => [...rgba.subarray((y * 640 + x) * 4, (y * 640 + x) * 4 + 4)];

    it('reads the positions between frames, and draws the first frame after each there, over the backdrop', () => {
        const data = placedSample();
        expect(detect(data, 'UI_ENG.R8').id).toBe('r8');
        const pal = palette6();
        const color = (i: number) => [...expandPalette(pal).subarray(i * 3, i * 3 + 3), 255];
        // The backdrop all color 5.
        const companions: Record<string, Uint8Array> = { 'UIBB.R8': new Uint8Array(640 * 400).fill(5), 'PALETTE.BIN': pal };
        const find = (name: string): Companion[] => (companions[name] ? [{ data: companions[name], source: 'DATA' }] : []);
        const r = graphics.parse(data, { name: 'UI_ENG.R8', names: [], find });
        expect(r.warnings).toEqual([]);
        expect(r.summary).toContainEqual(['Placed', '2 positions on the screen, drawn over its backdrop']);
        expect(r.fields[0]).toMatchObject({ name: 'Position', offset: 0, length: 8, value: '600, 380' });
        // The 8 zeros before the last frame are its position, (0, 0), not padding.
        expect(r.fields.filter((f) => f.name === 'Position').map((f) => f.value)).toEqual(['600, 380', '0, 0']);
        expect(r.fields.some((f) => /empty/.test(f.value ?? ''))).toBe(false);
        if (r.preview?.kind !== 'stack') throw new Error('no screen');
        const shown = r.preview.items[0].preview;
        if (shown.kind !== 'picture') throw new Error('no picture');
        // Frame 0 at (600, 380), its first pixel index 32; the second and third (the button pressed, and what's behind
        // it) aren't drawn; frame 3 at (0, 0); the backdrop everywhere else.
        expect([at(shown.rgba, 600, 380), at(shown.rgba, 1, 1), at(shown.rgba, 300, 200)]).toEqual([color(32), color(43), color(5)]);
    });

    it('takes each zero byte between frames for an empty entry, which keeps the frames after it numbered', () => {
        const r = graphics.parse(
            dune2000Graphics([
                { width: 1, height: 1, pixels: [2] },
                { width: 1, height: 1, pixels: [3], zeros: 8 },
            ]),
            { name: 'x.r8', names: [] }
        );
        expect(r.fields.map((f) => f.name)).toEqual(['Frame 0', 'Frames 1–8', 'Frame 9']);
        expect(r.summary).toContainEqual(['Frames', '10, 8 of them empty']);
    });

    it('reads the backdrop, 640 × 400 at 8 or 16 bits, and refuses any other length', () => {
        const eight = Uint8Array.from({ length: 640 * 400 }, (_, i) => (i % 7) + 2);
        expect(detect(eight, 'UIBB.R8').id).toBe('r8-screen');
        const find = (name: string): Companion[] => (name === 'PALETTE.BIN' ? [{ data: palette6(), source: 'DATA\\BIN' }] : []);
        const r = screen.parse(eight, { name: 'UIBB.R8', names: [], find });
        expect(r.preview).toMatchObject({ kind: 'images', frames: [{ width: 640, height: 400 }] });
        expect(r.links).toEqual([{ name: 'PALETTE.BIN', role: 'The game’s palette', source: 'DATA\\BIN' }]);
        // 16-bit, all red.
        const sixteen = new Uint8Array(640 * 400 * 2);
        for (let i = 0; i < sixteen.length; i += 2) sixteen.set([0x00, 0x7c], i);
        const red = screen.parse(sixteen, { name: 'UIBB.R16', names: [] });
        expect(red.preview?.kind === 'picture' && [...red.preview.rgba.subarray(0, 4)]).toEqual([255, 0, 0, 255]);
        expect(() => screen.parse(new Uint8Array(1000), { name: 'x.r8', names: [] })).toThrow(/^This isn’t Dune 2000 graphics or its screen backdrop: it’s 1,000 bytes/);
    });
});

describe('Dune 2000 character map and word filter', () => {
    it('reads FONT.BIN: which font code each character is drawn with', () => {
        const data = dune2000FontMap();
        expect(detect(data, 'FONT.BIN').id).toBe('font-map-d2k');
        const r = fontMap.parse(data, { name: 'FONT.BIN', names: [] });
        expect(r.warnings).toEqual([]);
        expect(r.summary).toEqual([
            ['Characters', '97 drawn, 159 as the space'],
            ['Moved', '2 drawn with a font code other than their own'],
        ]);
        expect(r.fields[0xe9]).toMatchObject({ name: '0xE9 “é”', offset: 0xe9, value: 'font code 0x80' });
        expect(r.fields[0x41]).toMatchObject({ name: '0x41 “A”', value: '0x41, its own' });
        // Read directly, a code below the space is called out; such a file isn't taken for one by its contents.
        const low = dune2000FontMap();
        low[0xe9] = 5;
        expect(detect(low, 'FONT.BIN').id).not.toBe('font-map-d2k');
        expect(fontMap.parse(low, { name: 'FONT.BIN', names: [] }).warnings).toEqual([
            '1 character is given a code below the space (0x20), where the font has nothing: the font’s first character is 0x21.',
        ]);
        expect(detect(new Uint8Array(256).fill(0x61), 'FONT.BIN').id).not.toBe('font-map-d2k');
    });

    it('reads NL.CFG shifted back, and doesn’t take plain text for it', () => {
        const data = dune2000WordFilter();
        expect(detect(data, 'NL.CFG').id).toBe('word-filter-d2k');
        const r = wordFilter.parse(data, { name: 'NL.CFG', names: [] });
        expect(r.preview).toEqual({ kind: 'text', text: 'spice\nsandworm\nthumper\nw@rm sign' });
        expect(r.summary).toContainEqual(['Entries', '4']);
        expect(r.fields[0]).toMatchObject({ name: 'Line 1', offset: 0, length: 7, value: 'spice' });
        const plain = latin1('spice\r\nsandworm\r\nthumper\r\n');
        expect(detect(plain, 'NL.CFG').id).toBe('text');
        expect(() => wordFilter.parse(plain, { name: 'NL.CFG', names: [] })).toThrow(/^This isn’t Dune 2000’s word filter/);
    });
});

describe('Dune 2000 maps', () => {
    const cell = (r: ReturnType<typeof map.parse>, x: number, y: number) => r.fields.find((f) => f.name === `Row ${y}`)!.children![x].value;

    it('reads each cell’s tile and what its special number places, by the shipped game’s table', () => {
        const data = dune2000Map();
        expect(detect(data, 'x.map').id).toBe('map-d2k');
        const r = map.parse(data, { name: 'x.map', names: [], find: () => [] });
        expect(r.warnings).toEqual([]);
        expect(r.summary).toEqual([
            ['Size', '4 × 3 cells'],
            ['Tile set', 'BLOXBGBS, as maps without a mission use (_x.MIS isn’t among the files in use)'],
            ['Spice', '1 cell thin, 1 thick'],
            ['Players start', 'at 1 place'],
            ['Placed', '1 building, 2 units (as the shipped TILEDATA.BIN has them)'],
        ]);
        expect([cell(r, 0, 0), cell(r, 2, 0), cell(r, 0, 1), cell(r, 1, 1), cell(r, 2, 1), cell(r, 3, 1), cell(r, 0, 2)]).toEqual([
            'tile 0, thin spice',
            'tile 2, where a player starts',
            'tile 4, Atreides Construction Yard',
            'tile 5, Harkonnen Harvester',
            'tile 6, Sandworm',
            'tile 7, special 335: places nothing',
            'tile 8',
        ]);
    });

    it('takes what each number places from TILEDATA.BIN when it’s in use', () => {
        // Only 335 placing anything: an Ordos (side 2) Starport (building 16).
        const tileData = new Uint8Array(4000).fill(0xff);
        tileData.set([16, 0, 2, 0x80], 335 * 4);
        const find = (name: string): Companion[] => (name === 'TILEDATA.BIN' ? [{ data: tileData, source: 'DATA\\BIN' }] : []);
        const r = map.parse(dune2000Map(), { name: 'x.map', names: [], find });
        expect([cell(r, 0, 1), cell(r, 3, 1)]).toEqual(['tile 4, special 8: places nothing', 'tile 7, Ordos Starport']);
        expect(r.links).toContainEqual({ name: 'TILEDATA.BIN', role: 'What each special number places', source: 'DATA\\BIN' });
    });

    it('draws each cell with the tile set its mission names, and what’s placed over it', () => {
        // Tile i filled with color i + 2.
        const tiles = dune2000Graphics(Array.from({ length: 800 }, (_, i) => ({ width: 32, height: 32, pixels: new Array(1024).fill((i % 200) + 2) })));
        const companions: Record<string, Uint8Array> = { '_X.MIS': dune2000Mission('BloxIce'), 'BLOXICE.R8': tiles, 'PALETTE.BIN': palette6() };
        const find = (name: string): Companion[] => (companions[name.toUpperCase()] ? [{ data: companions[name.toUpperCase()], source: 'DATA' }] : []);
        const r = map.parse(dune2000Map(), { name: 'x.map', names: [], find });
        expect(r.summary).toContainEqual(['Tile set', 'BLOXICE, as its mission names']);
        expect(r.wanted).toBeUndefined();
        if (r.preview?.kind !== 'images' || !r.preview.toggle) throw new Error('no map');
        expect(r.preview.frames[0]).toMatchObject({ width: 128, height: 96 });
        // Without what's placed: each cell its tile, cell (1, 2) tile 9.
        const plain = r.preview.toggle.off()[0];
        expect([plain.pixels[0], plain.pixels[32], plain.pixels[64 * 128 + 32]]).toEqual([2, 3, 11]);
        expect(r.preview.toggle.legend!.map((l) => l.label)).toEqual([
            'Thin spice (1 cell)',
            'Thick spice (1 cell)',
            'Where players start, numbered in the map’s order (1)',
            'Spice blooms (1)',
            'Atreides: Construction Yard',
            'Harkonnen: Harvester',
            'Sandworms (1)',
            'Special numbers that place nothing: 335 (1)',
        ]);
    });

    it('says when a cell’s tile is past the tile set’s; refuses what isn’t a map', () => {
        const past = dune2000Map({ width: 1, height: 1, cells: [[900, 0]] });
        expect(map.parse(past, { name: 'x.map', names: [] }).warnings).toEqual(['1 cell uses a tile past the 800 in a tile set.']);
        expect(() => map.parse(dune2000Map().slice(0, -1), { name: 'x.map', names: [] })).toThrow(/^This isn’t a Dune 2000 map: it says it’s 4 × 3 cells, which would take 52 bytes, but it has 51\./);
        // A tile number no tile set could have: not taken for a map by its contents.
        expect(detect(dune2000Map({ width: 1, height: 1, cells: [[1000, 0]] }), 'x.map').id).not.toBe('map-d2k');
    });
});

describe('Dune 2000 string tables and screen layouts', () => {
    it('reads each key and its text, listing keys used more than once', () => {
        const data = d2kStringTable();
        expect(detect(data, 'TEXT.UIB').id).toBe('uib');
        const r = uib.parse(data, { name: 'TEXT.UIB', names: [] });
        expect(r.warnings).toEqual([]);
        expect(r.summary).toEqual([
            ['Texts', '5, 1 of them empty'],
            ['Language', 'ENG'],
            ['Keys used more than once', '“CreditEntry” 2 times'],
        ]);
        expect(r.fields[2]).toMatchObject({ name: 'map_2PLAY1', value: 'Chimera Basin (SM 2 player)' });
        expect(r.preview).toMatchObject({ kind: 'table', groups: ['Other'] });
    });

    it('shows a layout a control at a time, with what each text key says in TEXT.UIB', () => {
        const data = d2kLayout();
        expect(detect(data, 'abort.uil').id).toBe('uil');
        const find = (name: string): Companion[] => (name === 'TEXT.UIB' ? [{ data: d2kStringTable(), source: 'UI_DATA' }] : []);
        const r = uil.parse(data, { name: 'abort.uil', names: [], find });
        expect(r.warnings).toEqual([]);
        expect(r.summary).toEqual([
            ['Lines', '13'],
            ['Controls', '2: 1 group box, 1 text box'],
            ['Texts', '1 line names a text in TEXT.UIB'],
        ]);
        expect(r.preview?.kind === 'text' && r.preview.text.split('\n').slice(6, 9)).toEqual(['END_GROUPBOX', '', '240, 200']);
        expect(r.preview?.kind === 'text' && r.preview.text).toContain('ReturnToMainMenu    → “Returning to game menu”');
        expect(r.links).toEqual([{ name: 'TEXT.UIB', role: 'The texts its keys name', source: 'UI_DATA' }]);
        expect(uil.parse(data, { name: 'abort.uil', names: [], find: () => [] }).wanted).toMatch(/^Open TEXT\.UIB/);
    });

    it('says when lines aren’t as the game writes them, or a control isn’t closed; refuses what doesn’t fit', () => {
        const open = uil.parse(d2kLayout(['BUTTON ok', '10, 10']), { name: 'x.uil', names: [] });
        expect(open.warnings).toEqual(['Its last 2 lines aren’t part of a control: no END_ line closes them.']);
        // A string with no NUL at its end: still read, but not taken for a layout by its contents.
        const bare = Uint8Array.from([1, 0, 0, 0, 2, 0, 0x4f, 0x4b]);
        expect(detect(bare, 'x.uil').id).not.toBe('uil');
        expect(uil.parse(bare, { name: 'x.uil', names: [] }).warnings).toEqual([
            '1 of its lines isn’t as the game writes them (ending in a NUL, with no control characters): what’s after a NUL is never read.',
            'Its last line isn’t part of a control: no END_ line closes it.',
        ]);
        // One byte short, or one over: the strings don't end where the file does.
        const table = d2kStringTable();
        expect(() => uib.parse(table.slice(0, -1), { name: 'x.uib', names: [] })).toThrow(/^This isn’t a Dune 2000 string table/);
        expect(() => uil.parse(new Uint8Array([...d2kLayout(), 0]), { name: 'x.uil', names: [] })).toThrow(/^This isn’t a Dune 2000 screen layout/);
        // COLOURS.UIB is laid out otherwise: its name doesn't make it a string table.
        expect(detect(Uint8Array.from([3, 0, 0, 0, 0x0c, 0, 0x54, 0x72]), 'COLOURS.UIB').id).not.toBe('uib');
    });
});

describe('JASC palettes', () => {
    it('reads the sample: 256 colors at 8 bits', () => {
        const data = samples().find((s) => s.name === 'palette-jasc.pal')!.data;
        expect(detect(data, 'x.pal').id).toBe('jasc-pal');
        const r = jasc.parse(data, { name: 'x.pal', names: [] });
        expect(r.warnings).toEqual([]);
        expect(r.preview?.kind === 'palette' && [...r.preview.colors.subarray(0, 6)]).toEqual([0, 0, 0, 0, 0, 170]);
    });

    it('says when colors are missing or out of range; refuses what isn’t one', () => {
        expect(jasc.parse(latin1('JASC-PAL\r\n0100\r\n3\r\n1 2 3\r\n4 5 6\r\n'), { name: 'x.pal', names: [] }).warnings).toEqual(['It says it has 3 colors, but 2 are in it.']);
        expect(jasc.parse(latin1('JASC-PAL\n0100\n1\n1 2 300\n'), { name: 'x.pal', names: [] }).warnings).toEqual(['Its color 0 has a value over 255 (1 2 300).']);
        expect(() => jasc.parse(latin1('JASC-PAL\n0100\nmany\n'), { name: 'x.pal', names: [] })).toThrow(/^This isn’t a JASC palette/);
        // A line as long as the file (here 2 MB, with no line break): refused as a palette, not a crash.
        const long = new Uint8Array([...latin1('JASC-PAL\r\n0100\r\n'), ...new Uint8Array(2_000_000).fill(0x31)]);
        expect(() => jasc.parse(long, { name: 'x.pal', names: [] })).toThrow(/^This isn’t a JASC palette/);
    });
});
