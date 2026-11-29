import { describe, expect, it } from 'vitest';
import type { Companion } from '../../core/types';
import { dune2000Font, dune2000Graphics, palette6, samples } from '../../testing/samples';
import { detect } from '../index';
import jasc from '../jasc-pal';
import font from './font';
import graphics from './graphics';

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
                ['Frames', '4'],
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
        expect(r.fields[1]).toMatchObject({ name: 'Zeros', offset: 29 + 16 + 520, length: 2 });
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
    });
});
