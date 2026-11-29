import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { gameDir } from '../testing/game-data';
import { palette6, samples, testCard } from '../testing/samples';
import { decodeBlocks } from './dds-blocks';
import dds from './dds';
import { dds as ddsFile } from './dds.test-util';
import { detect } from './index';
import { inspect } from './inspect';
import meg from './meg/index';
import tga from './tga';
import { sniffAdl } from './westwood/adl-layout';
import zip from './zip';

const sample = (name: string) => samples().find((s) => s.name === name)!.data;
const pixel = (rgba: Uint8Array, width: number, x: number, y: number) => [...rgba.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)];
const picture = (p: ReturnType<typeof dds.parse>) => {
    const pic = p.preview?.kind === 'stack' ? p.preview.items[0].preview : p.preview;
    if (pic?.kind !== 'picture') throw new Error('expected a picture');
    return pic;
};
/** The test card's color at (x, y), in 8 bits a channel, as the samples make it. */
const card = (x: number, y: number, width: number, height: number) => {
    const c = testCard(width, height)[y * width + x] * 3;
    const pal = palette6();
    return [0, 1, 2].map((k) => (pal[c + k] << 2) | (pal[c + k] >> 4));
};

describe('block compression', () => {
    const decode = (format: Parameters<typeof decodeBlocks>[0], bytes: number[]) => {
        const rgba = new Uint8Array(64);
        decodeBlocks(format, Uint8Array.from(bytes), 0, 4, 4, rgba);
        return [0, 1, 2, 3].map((p) => [...rgba.subarray(p * 4, p * 4 + 4)]);
    };
    it('makes BC1’s four colors as the specification does: the endpoints, a third and two thirds of the way', () => {
        // Red (0xF800) above blue (0x001F): four colors. The first row's pixels take indices 0, 1, 2 and 3.
        expect(decode('BC1', [0x00, 0xf8, 0x1f, 0x00, 0b11100100, 0, 0, 0])).toEqual([
            [255, 0, 0, 255],
            [0, 0, 255, 255],
            [170, 0, 85, 255],
            [85, 0, 170, 255],
        ]);
    });
    it('makes BC1’s three colors and transparent black when the first endpoint isn’t above the second', () => {
        expect(decode('BC1', [0x1f, 0x00, 0x00, 0xf8, 0b11100100, 0, 0, 0])).toEqual([
            [0, 0, 255, 255],
            [255, 0, 0, 255],
            [128, 0, 128, 255],
            [0, 0, 0, 0],
        ]);
    });
    it('makes BC3’s alpha from eight levels, or six and 0 and 255', () => {
        // Indices 0, 1, 2, 3 for the first four pixels: 3 bits each, from bit 16.
        const indices = [0b10001000, 0b00000110, 0, 0, 0, 0];
        const white = [0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0];
        expect(decode('BC3', [255, 0, ...indices, ...white]).map((p) => p[3])).toEqual([255, 0, 219, 182]);
        expect(decode('BC3', [0, 255, ...indices, ...white]).map((p) => p[3])).toEqual([0, 255, 51, 102]);
    });
    it('shows BC4’s one channel as gray', () => {
        expect(decode('BC4', [200, 100, 0b10001000, 0b00000110, 0, 0, 0, 0])).toEqual([
            [200, 200, 200, 255],
            [100, 100, 100, 255],
            [186, 186, 186, 255],
            [171, 171, 171, 255],
        ]);
    });
});

describe('DDS', () => {
    it('reads the samples: their mipmaps, and the picture drawn where it should be', () => {
        for (const name of ['texture-dxt1.dds', 'texture-dxt5.dds', 'texture-bgra.dds']) {
            const p = dds.parse(sample(name), { name, names: [] });
            expect(p.warnings, name).toEqual([]);
            expect(p.summary.find(([k]) => k === 'Mipmaps')?.[1], name).toBe('7 levels, down to 1 × 1');
            expect(
                p.fields.find((f) => f.name === 'Surfaces')?.children?.map((f) => f.value),
                name
            ).toEqual(
                ['64 × 64, 16,384 bytes', '32 × 32, 4,096 bytes', '16 × 16, 1,024 bytes', '8 × 8, 256 bytes', '4 × 4, 64 bytes', '2 × 2, 16 bytes', '1 × 1, 4 bytes'].map((v) =>
                    name === 'texture-bgra.dds' ? v : expect.any(String)
                )
            );
        }
        // Uncompressed, exactly the test card, its alpha fading downward.
        const bgra = picture(dds.parse(sample('texture-bgra.dds'), { name: 'b.dds', names: [] }));
        for (const [x, y] of [
            [0, 0],
            [10, 5],
            [30, 20],
            [40, 50],
            [63, 63],
        ])
            expect(pixel(bgra.rgba, 64, x, y)).toEqual([...card(x, y, 64, 64), 255 - y * 4]);
    });

    it('draws each face of a cube map', () => {
        const face = new Uint8Array(16).fill(0x80);
        const cube = ddsFile({ width: 2, height: 2, mips: 1, surfaces: Uint8Array.from(Array.from({ length: 6 }, () => [...face]).flat()) });
        cube[112] = 0x00;
        cube[113] = 0xfe; // Caps 2: a cube map (0x200) and all six faces (0x400 to 0x8000).
        const p = dds.parse(cube, { name: 'c.dds', names: [] });
        expect(p.warnings).toEqual([]);
        expect(p.preview?.kind === 'stack' && p.preview.items.map((i) => i.title)).toEqual(['Face +X', 'Face −X', 'Face +Y', 'Face −Y', 'Face +Z', 'Face −Z']);
    });

    it('names a DX10 format it doesn’t draw', () => {
        const file = ddsFile({ width: 4, height: 4, fourCC: 'DX10', mips: 1, surfaces: Uint8Array.from([98, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, ...new Array(16).fill(0)]) });
        const p = dds.parse(file, { name: 'b.dds', names: [] });
        expect(p.warnings).toEqual([]);
        expect(p.summary).toContainEqual(['Not drawn', 'DXGI_FORMAT_BC7_UNORM isn’t drawn here']);
    });

    it('says when it has more mipmaps than it can, or is cut short; refuses what isn’t one', () => {
        const file = sample('texture-dxt1.dds').slice();
        file[28] = 12;
        expect(dds.parse(file, { name: 'x.dds', names: [] }).warnings).toContain('It says it has 12 mipmap levels, but a 64 × 64 texture has at most 7.');
        expect(dds.parse(sample('texture-dxt1.dds').slice(0, 1000), { name: 'x.dds', names: [] }).warnings[0]).toMatch(
            /^Its surfaces need 2,744 bytes after the header, but there are 872 bytes: it’s been cut short\./
        );
        expect(() => dds.parse(new Uint8Array(200), { name: 'x.dds', names: [] })).toThrow('This isn’t a DDS: it doesn’t start with “DDS ” and a whole header.');
    });

    it('isn’t taken for AdLib music, as the Remastered Collection’s mostly empty textures were', () => {
        // Mostly zeros, as TD's TI8-*.DDS: what Westwood's AdLib tables look like.
        const quiet = ddsFile({ width: 128, height: 128, fourCC: 'DXT5', mips: 1, surfaces: new Uint8Array(32 * 32 * 16) });
        expect(sniffAdl(quiet)).toBe(false);
        expect(detect(quiet, null).id).toBe('dds');
    });
});

describe('TGA', () => {
    it('reads the samples: rows from the bottom or the top, run-length packets, the postage stamp', () => {
        const plain = tga.parse(sample('picture.tga'), { name: 'p.tga', names: [] });
        expect(plain.warnings).toEqual([]);
        const rle = tga.parse(sample('picture-rle.tga'), { name: 'p.tga', names: [] });
        expect(rle.warnings).toEqual([]);
        for (const [x, y] of [
            [0, 0],
            [5, 3],
            [33, 20],
            [60, 40],
            [63, 47],
        ]) {
            expect(pixel(picture(plain).rgba, 64, x, y)).toEqual([...card(x, y, 64, 48), 255]);
            expect(pixel(picture(rle).rgba, 64, x, y)).toEqual([...card(x, y, 64, 48), (x + y) & 1 ? 255 : 128]);
        }
        expect(rle.summary).toEqual(
            expect.arrayContaining([
                ['Author', 'Chimera'],
                ['Software', 'Chimera sample generator'],
                ['Saved', '2026-11-28 12:00:00'],
            ])
        );
        expect(rle.preview?.kind === 'stack' && rle.preview.items[1].preview).toMatchObject({ kind: 'picture', width: 16, height: 12 });
    });

    it('takes 32-bit pixels whose alpha is all 0 as opaque, and 16-bit pixels’ colors', () => {
        // 2 × 1, 32-bit, alpha all 0 (and none said in the descriptor): no alpha was written.
        const zeroAlpha = Uint8Array.from([0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 1, 0, 32, 0, 10, 20, 30, 0, 40, 50, 60, 0]);
        expect([...picture(tga.parse(zeroAlpha, { name: 'z.tga', names: [] })).rgba]).toEqual([30, 20, 10, 255, 60, 50, 40, 255]);
        // 16-bit: 5 bits each, red highest (0x7C00 is red).
        const sixteen = Uint8Array.from([0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 16, 0, 0x00, 0x7c]);
        expect([...picture(tga.parse(sixteen, { name: 's.tga', names: [] })).rgba]).toEqual([255, 0, 0, 255]);
        // 16-bit, the descriptor saying 1 alpha bit, and it 0 in every pixel, as Dune 2000's are: opaque, not invisible.
        const dune2000 = Uint8Array.from([0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 1, 0, 16, 1, 0x00, 0x7c, 0xe0, 0x03]);
        const opaque = tga.parse(dune2000, { name: 'd.tga', names: [] });
        expect([...picture(opaque).rgba]).toEqual([255, 0, 0, 255, 0, 255, 0, 255]);
        expect(opaque.summary).toContainEqual(['Alpha', 'no']);
        // With the bit set in one pixel, it's alpha: the other is see-through.
        const keyed = Uint8Array.from([0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 1, 0, 16, 1, 0x00, 0xfc, 0xe0, 0x03]);
        expect([...picture(tga.parse(keyed, { name: 'k.tga', names: [] })).rgba]).toEqual([255, 0, 0, 255, 0, 255, 0, 0]);
    });

    it('says when packets cross rows, colors aren’t in the map, or it’s cut short; refuses what isn’t one', () => {
        // 2 × 2, 24-bit, run-length: one run of all four pixels, across both rows.
        const crossing = Uint8Array.from([0, 0, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 2, 0, 24, 0, 0x83, 1, 2, 3]);
        expect(tga.parse(crossing, { name: 'c.tga', names: [] }).warnings).toEqual([
            '1 run-length packet runs from one row into the next, which TGA 2.0 doesn’t allow (older writers did, and readers take it).',
        ]);
        // 2 × 1, color-mapped, a map of one 24-bit color: the second pixel is index 5.
        const mapped = Uint8Array.from([0, 1, 1, 0, 0, 1, 0, 24, 0, 0, 0, 0, 2, 0, 1, 0, 8, 0, 9, 9, 9, 0, 5]);
        expect(tga.parse(mapped, { name: 'm.tga', names: [] }).warnings).toEqual(['1 pixel is a color its color map doesn’t have.']);
        const footed = sample('picture-rle.tga');
        const cut = new Uint8Array([...footed.subarray(0, 200), ...footed.subarray(footed.length - 26)]);
        expect(tga.parse(cut, { name: 'c.tga', names: [] }).warnings).toContain('Its pixels end before the picture does: it’s been cut short.');
        expect(() =>
            tga.parse(
                Uint8Array.from({ length: 40 }, (_, i) => i * 7),
                { name: 'x.tga', names: [] }
            )
        ).toThrow(/^This isn’t a TGA/);
    });
});

// The Remastered Collection's textures: every DDS and TGA in its smallest texture archive, with nothing to warn about.
const cnc = gameDir('cncRemastered');
const common = cnc ? join(cnc, '..', 'TEXTURES_COMMON_SRGB.MEG') : '';
describe.skipIf(!cnc || !existsSync(common))('the Remastered Collection’s textures', () => {
    it('reads every DDS and TGA in TEXTURES_COMMON_SRGB.MEG', async () => {
        const files: [string, Uint8Array][] = [];
        for (const e of meg.parse(new Uint8Array(readFileSync(common)), { name: 'TEXTURES_COMMON_SRGB.MEG', names: [] }).entries ?? []) {
            if (/\.(tga|dds)$/i.test(e.name ?? '')) files.push([e.name!, e.data]);
            else if (/\.zip$/i.test(e.name ?? '')) for (const z of zip.parse(e.data, { name: e.name, names: [] }).entries ?? []) if (/\.(tga|dds)$/i.test(z.name ?? '')) files.push([z.name!, z.data]);
        }
        expect(files.length).toBeGreaterThan(500);
        for (const [name, data] of files) {
            const r = await inspect(data, { name, names: [] });
            expect(r.format.id, name).toBe(name.toLowerCase().endsWith('.dds') ? 'dds' : 'tga');
            expect([...r.parsed.warnings, ...r.checks.filter((c) => c.level !== 'info').map((c) => c.text)], name).toEqual([]);
        }
    }, 120_000);
});
