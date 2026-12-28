import { describe, expect, it } from 'vitest';
import type { FormatParser, Parsed } from '../core/types';
import { allFields, expectTiled, fieldAt, says } from '../testing/fields.test-util';
import { pcxFile, samples } from '../testing/samples';
import dds from './dds';
import { dds as ddsFile } from './dds.test-util';
import jasc from './jasc-pal';
import pcx from './pcx';
import tga from './tga';

const PARSERS: Record<string, FormatParser> = { dds, tga, pcx, 'jasc-pal': jasc };
const read = (parser: FormatParser, data: Uint8Array) => parser.parse(data, { name: 'x', names: [] }) as Parsed;
const expectWhole = (r: Parsed, length: number) => {
    expectTiled(r.fields, 0, length);
    expect(
        allFields(r.fields)
            .filter((f) => !f.note)
            .map((f) => f.name)
    ).toEqual([]);
};
const EGA = Uint8Array.from([0, 0, 0, 0, 0, 170, 0, 170, 0, 0, 170, 170, 170, 0, 0, 170, 0, 170, 170, 85, 0, 170, 170, 170]);

describe('The fields of simple pictures', () => {
    it.each(
        samples()
            .filter((s) => PARSERS[s.format])
            .map((s) => [s.name, s] as const)
    )('%s: fill it, each with a note', (_name, s) => {
        const r = read(PARSERS[s.format], s.data);
        expect(r.warnings).toEqual([]);
        expectWhole(r, s.data.length);
    });
});

describe('PCX', () => {
    const drawn = (r: Parsed) => (r.preview?.kind === 'images' ? r.preview : null)!;

    it('puts pixels together from their planes, the lowest bits first, and from several in a byte', () => {
        for (const [bits, planes] of [
            [1, 1],
            [1, 2],
            [1, 3],
            [1, 4],
            [2, 1],
            [2, 2],
            [4, 1],
        ]) {
            // 11 pixels wide: the last byte of each row is part used, and the stride rounds up to an even number.
            const pixels = Uint8Array.from({ length: 11 * 3 }, (_, i) => (i * 7) & ((1 << (bits * planes)) - 1));
            const data = pcxFile(
                pixels,
                11,
                3,
                bits,
                planes,
                Uint8Array.from({ length: 48 }, (_, i) => i * 5)
            );
            const r = read(pcx, data);
            expect(r.warnings).toEqual([]);
            expect([bits, planes, ...drawn(r).frames[0].pixels]).toEqual([bits, planes, ...pixels]);
            expectWhole(r, data.length);
        }
    });

    it('takes the colors from the header, the EGA or the CGA’s settings, as each version and kind has them', () => {
        const colors = Uint8Array.from({ length: 48 }, (_, i) => 200 - i);
        const palette = (bits: number, planes: number, from: Uint8Array, version?: number) => {
            const r = read(pcx, pcxFile(new Uint8Array(8), 8, 1, bits, planes, from, version));
            return [r.summary.find(([l]) => l === 'Palette')![1], ...drawn(r).palette!.subarray(0, 12)];
        };
        expect(palette(1, 4, colors)).toEqual(['In its header', ...colors.subarray(0, 12)]);
        expect(palette(1, 4, colors, 3)).toEqual(['The EGA’s own', ...EGA.subarray(0, 12)]);
        expect(palette(1, 1, colors).slice(0, 7)).toEqual(['Black and white', 0, 0, 0, 255, 255, 255]);
        // Background 1 (blue), palette 1 and bright: light cyan, light magenta and white.
        expect(palette(2, 1, Uint8Array.from([0x10, 0, 0, 0x60, 0, 0]))).toEqual(['The CGA’s, by its settings in the header', 0, 0, 170, 85, 255, 255, 255, 85, 255, 255, 255, 255]);
    });

    it('breaks each row into its runs and the bytes between', () => {
        const pixels = Uint8Array.from([9, 9, 9, 1, 2, 200, 5, 5]);
        const r = read(pcx, pcxFile(pixels, 8, 1, 8, 1, new Uint8Array(768)));
        const row = fieldAt(r.fields, 'Picture data', 'Row 1');
        expect(row.value).toBe('3 runs, 8 bytes unpacked');
        expect(row.children!.map((f) => [f.name, f.value])).toEqual([
            ['Run', '3 × 0x09'],
            ['As they are', '2 bytes'],
            ['Run', '1 × 0xC8'],
            ['Run', '2 × 0x05'],
        ]);
    });

    it('says when the rows end early or are too narrow, and refuses kinds there aren’t', () => {
        const data = pcxFile(new Uint8Array(64 * 4), 64, 4, 8, 1, new Uint8Array(768));
        expect(read(pcx, data.subarray(0, 132)).warnings[0]).toBe('The picture data ends before the last row.');
        const narrow = data.slice();
        narrow[66] = 10;
        expect(read(pcx, narrow).warnings).toContain('Its rows are said to take 10 bytes in each plane, too few for 64 pixels.');
        const odd = data.slice();
        odd[65] = 2;
        expect(() => read(pcx, odd)).toThrow('This isn’t a PCX picture of a kind there is: it says it has 8 bits per pixel in 2 planes.');
    });
});

describe('TGA', () => {
    const header = (type: number, width: number, height: number, bits: number, descriptor = 0, map: number[] = [0, 0, 0, 0, 0]) => [
        0,
        map[2] ? 1 : 0,
        type,
        ...map,
        0,
        0,
        0,
        0,
        width,
        0,
        height,
        0,
        bits,
        descriptor,
    ];

    it('breaks run-length rows into packets, bottom row first, and says when one runs on', () => {
        // 3 × 2, 24-bit: a run of 2, 1 as it is; then a run of 3. Then the same with one run across both rows.
        const data = Uint8Array.from([...header(10, 3, 2, 24), 0x81, 0, 0, 255, 0x00, 255, 0, 0, 0x82, 0, 255, 0]);
        const r = read(tga, data);
        const pixels = fieldAt(r.fields, 'Pixels');
        expect(pixels.children!.map((f) => [f.name, f.value])).toEqual([
            ['Row 2', '2 packets'],
            ['Row 1', '1 packet'],
        ]);
        expect(pixels.children![0].children!.map((f) => [f.term, f.value])).toEqual([
            ['Run-length Packet', '2 × #ff0000'],
            ['Raw Packet', '#0000ff'],
        ]);
        expectWhole(r, data.length);
        const across = Uint8Array.from([...header(10, 3, 2, 24), 0x85, 0, 0, 255]);
        const joined = read(tga, across);
        expect(fieldAt(joined.fields, 'Pixels').children!.map((f) => [f.name, f.value])).toEqual([['Row 2', '1 packet, running on into the next row']]);
        expectWhole(joined, across.length);
    });

    it('names a map’s colors by their numbers, and draws a color-mapped picture’s stamp by them', () => {
        // Colors 5 and 6 (blue, green), 2 × 1; then a 1 × 1 stamp of color 6, the extension area and the footer.
        const picture = [...header(1, 2, 1, 8, 0, [5, 0, 2, 0, 24]), 255, 0, 0, 0, 255, 0, 5, 6];
        const stampAt = picture.length;
        const extension = new Uint8Array(495);
        extension.set([495 & 255, 495 >> 8]);
        extension[486] = stampAt;
        const footer = [stampAt + 3, 0, 0, 0, 0, 0, 0, 0, ...new TextEncoder().encode('TRUEVISION-XFILE.'), 0];
        const data = Uint8Array.from([...picture, 1, 1, 6, ...extension, ...footer]);
        const r = read(tga, data);
        expect(r.warnings).toEqual([]);
        expect(fieldAt(r.fields, 'Color map').children!.map((f) => [f.name, f.value])).toEqual([
            ['Color 5', '#0000ff'],
            ['Color 6', '#00ff00'],
        ]);
        expect(r.preview?.kind === 'stack' && r.preview.items[1].preview).toMatchObject({ kind: 'picture', width: 1, height: 1, rgba: Uint8Array.of(0, 255, 0, 255) });
        expectWhole(r, data.length);
    });
});

describe('DDS', () => {
    const block = (fourCC: string, bytes: number[]) =>
        fieldAt(read(dds, ddsFile({ width: 4, height: 4, fourCC, mips: 1, surfaces: Uint8Array.from(bytes) })).fields, 'Surfaces', 'Level 0', 'Block at (0, 0)');

    it('takes a BC1 block apart: two colors, then each pixel’s choice, and what 3 means by the colors’ order', () => {
        // Red over blue: 0xF800 above 0x001F. The first row is 0 1 2 3, the leftmost pixel in the lowest bits.
        const four = block('DXT1', [0x00, 0xf8, 0x1f, 0x00, 0b11100100, 0, 0, 0]);
        expect(four.value).toBe('#ff0000 to #0000ff');
        expect(says(four)).toMatchObject({ 'Color 0': '#ff0000', 'Color 1': '#0000ff', 'Pixels of row 1': '0 1 2 3' });
        expect(four.children![2].note).toMatch(/2 and 3 are a third and two thirds/);
        const three = block('DXT1', [0x1f, 0x00, 0x00, 0xf8, 0, 0, 0, 0]);
        expect(three.children![2].note).toMatch(/3 is see-through/);
    });

    it('reads a BC3 block’s 3-bit alpha choices from the lowest bits up', () => {
        // Choices 0 to 7 for the first two rows: 0b111_110_101_100_011_010_001_000 is 0xFAC688, stored lowest byte first.
        const bc3 = block('DXT5', [200, 100, 0x88, 0xc6, 0xfa, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        expect(says(bc3)).toMatchObject({ 'Alpha 0': '200', 'Alpha 1': '100', 'Pixels of rows 1 and 2': '0 1 2 3 / 4 5 6 7' });
    });

    it('says which bits a mask takes, and keeps the name a program left in the header', () => {
        const data = ddsFile({ width: 2, height: 1, mips: 1, surfaces: new Uint8Array(8) });
        data.set(new TextEncoder().encode('NVTT'), 32 + 36);
        const r = read(dds, data);
        expect(fieldAt(r.fields, 'Header', 'Reserved').value).toBe('“NVTT”');
        expect(fieldAt(r.fields, 'Header', 'Pixel format', 'Red').value).toBe('8 bits, from bit 16 (0x00FF0000)');
        expectWhole(r, data.length);
    });

    it('stops breaking down a big texture’s blocks, and still marks every byte of every level', () => {
        const surfaces = new Uint8Array((256 * 256 + 128 * 128) * 8);
        const data = ddsFile({ width: 1024, height: 1024, fourCC: 'DXT1', mips: 2, surfaces });
        const r = read(dds, data);
        expectWhole(r, data.length);
        const count = allFields(r.fields).length;
        expect(count).toBeGreaterThan(5_000);
        expect(count).toBeLessThan(10_000);
    });
});

describe('JASC palettes', () => {
    it('shows each line’s color', () => {
        const r = read(jasc, new TextEncoder().encode('JASC-PAL\r\n0100\r\n2\r\n0 0 0\r\n255 128 0\r\n'));
        expect(fieldAt(r.fields, 'Colors', 'Color 1')).toMatchObject({ value: '#ff8000 (red 255, green 128, blue 0)', raw: '255 128 0' });
    });
});
