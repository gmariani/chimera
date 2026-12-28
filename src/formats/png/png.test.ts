import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { crc32 } from '../../core/crc32';
import { encodePng } from '../../core/png';
import type { Field } from '../../core/types';
import { testCard, testCardRgba } from '../../testing/samples';
import { detect } from '../index';
import png from './index';

const samples = join(__dirname, '../../../samples/images');
const generated = join(__dirname, '../../../samples/generated');
const parse = (data: Uint8Array) => png.parse(data, { name: null, names: [] });

const enc = new TextEncoder();
const be32 = (v: number) => [v >>> 24, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];
const text = (s: string) => Array.from(enc.encode(s));

/** A chunk, with its CRC worked out unless `crc` is given. */
function chunk(type: string, body: number[], crc?: number): number[] {
    const typed = [...type].map((c) => c.charCodeAt(0)).concat(body);
    return [...be32(body.length), ...typed, ...be32(crc ?? crc32(Uint8Array.from(typed)))];
}

/** zlib with the data stored: a header, one stored block, the Adler-32. */
function zlib(data: number[], adler?: number): number[] {
    let [a, b] = [1, 0];
    for (const v of data) [a, b] = [(a + v) % 65521, (b + ((a + v) % 65521)) % 65521];
    return [0x78, 0x01, 1, data.length & 0xff, data.length >> 8, ~data.length & 0xff, (~data.length >> 8) & 0xff, ...data, ...be32(adler ?? ((b << 16) | a) >>> 0)];
}

/** FLG with its check bits set, so that CMF and FLG together are a multiple of 31. */
const check = (cmf: number, flg: number) => flg | ((31 - ((cmf * 256 + flg) % 31)) % 31);
const ihdr = (width: number, height: number, depth: number, color: number, rest = [0, 0, 0]) => chunk('IHDR', [...be32(width), ...be32(height), depth, color, ...rest]);
/** A 2 × 2 RGB picture's rows: each a filter byte (None) and two pixels. */
const rows = [0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 255, 255, 255, 255];
const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** A file of these chunks, after the signature. */
const file = (...chunks: number[][]) => Uint8Array.from([...signature, ...chunks.flat()]);
/** The 2 × 2 RGB picture, with `extra` chunks between the header and the data. */
const rgb = (...extra: number[][]) => file(ihdr(2, 2, 8, 2), ...extra, chunk('IDAT', zlib(rows)), chunk('IEND', []));
/** A 2 × 2 palette picture (two colors), with `extra` chunks after the palette. */
const indexed = (...extra: number[][]) => file(ihdr(2, 2, 8, 3), chunk('PLTE', [255, 0, 0, 0, 0, 255]), ...extra, chunk('IDAT', zlib([0, 0, 1, 0, 1, 0])), chunk('IEND', []));

/** Every field, depth first. */
const flat = (fields: Field[]): Field[] => fields.flatMap((f) => [f, ...flat(f.children ?? [])]);
const termed = (fields: Field[], term: string) => flat(fields).find((f) => f.term === term);

describe('PNG', () => {
    it('reads back what it writes', () => {
        const rgba = Uint8Array.from({ length: 5 * 3 * 4 }, (_, i) => (i * 37) & 0xff);
        const file = encodePng(5, 3, rgba);
        expect(detect(file, null).id).toBe('png');
        const parsed = parse(file);
        expect(parsed.warnings).toEqual([]);
        expect(parsed.preview?.kind === 'picture' && parsed.preview.rgba).toEqual(rgba);
    });

    it.skipIf(!existsSync(samples))('draws a sample exactly as Pillow does', () => {
        const parsed = parse(new Uint8Array(readFileSync(join(samples, 'png-rgb.png'))));
        expect(parsed.summary).toEqual(
            expect.arrayContaining([
                ['Size', '626 × 626'],
                ['Color', 'RGB, 8-bit'],
            ])
        );
        expect(parsed.fields.map((f) => f.term)).toEqual(['PNG signature', 'IHDR', 'sRGB', 'gAMA', 'pHYs', 'IDAT', 'IDAT', 'IDAT', 'IEND']);
        const p = parsed.preview;
        if (p?.kind !== 'picture') throw new Error('expected a picture');
        const px = (x: number, y: number) => Array.from(p.rgba.subarray((y * p.width + x) * 4, (y * p.width + x) * 4 + 4));
        expect([px(0, 0), px(313, 313), px(625, 625)]).toEqual([
            [255, 254, 255, 255],
            [99, 68, 65, 255],
            [255, 254, 255, 255],
        ]);
        expect(parsed.warnings).toEqual([]);
    });
});

describe('the generated palette PNG', () => {
    // Interlaced, 4 bits a pixel, every row filter in turn: it must come out as the test card it was made from.
    const data = new Uint8Array(readFileSync(join(generated, 'png-palette.png')));
    const parsed = parse(data);

    it('draws the test card, with color 0 transparent', () => {
        const card = testCard(64, 40);
        const p = parsed.preview?.kind === 'stack' ? parsed.preview.items[0].preview : parsed.preview;
        expect(p?.kind === 'picture' && p.rgba).toEqual(testCardRgba(64, 40, (x, y) => (card[y * 64 + x] ? 255 : 0)));
        expect(parsed.warnings).toEqual([]);
        expect(parsed.summary).toEqual(expect.arrayContaining([['Row filters', 'None 15, Sub 15, Up 15, Average 15, Paeth 15']]));
    });

    it('explains each chunk, in words and in the spec’s names', () => {
        const { fields } = parsed;
        expect(fields.map((f) => f.term)).toEqual(['PNG signature', 'IHDR', 'sBIT', 'gAMA', 'cHRM', 'PLTE', 'tRNS', 'bKGD', 'hIST', 'pHYs', 'tIME', 'tEXt', 'zTXt', 'iTXt', 'IDAT', 'IDAT', 'IEND']);
        expect(fields.map((f) => f.name).slice(0, 4)).toEqual(['Signature', 'Header', 'Significant bits', 'Gamma']);
        // What Pillow reads from the same file: gamma 0.45455, sRGB's chromaticities, 72 dpi, the three texts.
        expect(termed(fields, 'Image gamma')).toMatchObject({ value: '0.45455 (made for a display gamma of 2.2)', raw: '45455' });
        expect(termed(fields, 'cHRM')?.value).toBe("sRGB's (BT.709's)");
        expect(termed(fields, 'pHYs')?.value).toBe('72 dpi');
        expect(termed(fields, 'Interlace method')).toMatchObject({ value: 'Adam7: seven passes, coarse to fine', raw: '1' });
        expect(termed(fields, 'Palette entry 9')).toMatchObject({ value: '#5555ff (red 85, green 85, blue 255)', raw: '85 85 255' });
        expect(termed(fields, 'Alpha for palette index 0')?.value).toBe('0 (fully transparent)');
        expect(termed(fields, 'Palette index')?.value).toBe('Color 15 (#ffffff)');
        expect(termed(fields, 'tIME')?.value).toBe('2026-12-02 09:30:00 UTC');
        expect(termed(fields, 'Compressed text datastream')?.value).toBe('Sixteen EGA colors.\nColor 0 is transparent.');
        expect(termed(fields, 'Language tag')?.value).toBe('de');
        expect(termed(fields, 'Translated keyword')?.value).toBe('Beschreibung');
        expect(termed(fields, 'Text string')?.value).toBe('Test card');
        // The chunk type's letters each carry a property.
        const type = fields.find((f) => f.term === 'tEXt')!.children!.find((f) => f.term === 'Chunk Type')!;
        expect(type.children!.map((f) => f.value)).toEqual(['t: ancillary', 'E: public', 'X: as required', 't: safe to copy']);
    });

    it('marks the zlib stream across the IDAT chunks', () => {
        const [first, second] = parsed.fields.filter((f) => f.term === 'IDAT');
        expect(first.children!.map((f) => f.term)).toEqual(['Length', 'Chunk Type', 'CMF, FLG', 'compressed data', 'CRC']);
        expect(second.children!.map((f) => f.term)).toEqual(['Length', 'Chunk Type', 'compressed data', 'ADLER32', 'CRC']);
        expect(second.children![2].name).toBe('Deflate data (part)');
        expect(termed(first.children!, 'CINFO')?.value).toBe('32 KB');
        expect(termed(first.children!, 'FCHECK')?.value).toBe('1 (correct)');
        expect(termed(second.children!, 'ADLER32')?.value).toMatch(/^0x[0-9A-F]{8} \(correct\)$/);
        expect(termed(first.children!, 'BTYPE')).toBeDefined();
        // Every byte is in exactly one leaf, but for the Deflate codes, which start and end inside bytes.
        const whole = (list: Field[]): Field[] => list.map((f) => ({ ...f, children: f.term === 'compressed data' ? undefined : f.children && whole(f.children) }));
        const leaves = flat(whole(parsed.fields)).filter((f) => !f.children?.length);
        const covered = new Uint8Array(data.length);
        for (const f of leaves)
            if (f.term !== 'CM' && f.term !== 'CINFO' && f.term !== 'FDICT' && f.term !== 'FLEVEL' && f.term !== 'FCHECK') for (let i = f.offset; i < f.offset + f.length; i++) covered[i]++;
        for (const f of flat(parsed.fields).filter((f) => f.term === 'CMF, FLG')) covered.fill(1, f.offset, f.offset + f.length);
        expect([...covered].every((c) => c === 1)).toBe(true);
    });
});

describe("Apple's iPhone variant (CgBI)", () => {
    it('reads blue first and divides premultiplied alpha out', () => {
        // One pixel stored as B, G, R, A with alpha 128 premultiplied: red 200 → 100.
        const raw = [0, 25, 50, 100, 128];
        const deflate = [1, raw.length, 0, ~raw.length & 0xff, 0xff, ...raw];
        const parsed = parse(file(chunk('CgBI', [0x50, 0, 0x20, 6]), ihdr(1, 1, 8, 6), chunk('IDAT', deflate), chunk('IEND', [])));
        expect(parsed.title).toBe('Picture (PNG, Apple iPhone variant)');
        expect(parsed.preview?.kind === 'picture' && Array.from(parsed.preview.rgba)).toEqual([199, 100, 50, 128]);
    });
});

describe('PNG warnings', () => {
    const cases: [string, Uint8Array, RegExp][] = [
        ['a wrong CRC', file(ihdr(2, 2, 8, 2), chunk('IDAT', zlib(rows), 1), chunk('IEND', [])), /The IDAT chunk at byte 33 fails its CRC: it says 0x00000001/],
        ['an unknown critical chunk', rgb(chunk('ABCD', [])), /The ABCD chunk is marked critical/],
        ['the reserved letter in lower case', rgb(chunk('abcd', [])), /The abcd chunk's third letter is lower case/],
        ['a type that isn’t letters', rgb(chunk('ab1d', [])), /the next chunk's type, "ab1d", isn't four letters/],
        ['a chunk past the end', file(ihdr(2, 2, 8, 2), [0, 0, 1, 0, ...text('IDAT'), 0, 0, 0, 0]), /The IDAT chunk at byte 33 says it holds 256 bytes, which runs past the end/],
        ['a length over 2^31', file(ihdr(2, 2, 8, 2), [0x80, 0, 0, 0, ...text('IDAT'), 0, 0, 0, 0]), /claims 2,147,483,648 bytes, more than the 2,147,483,647/],
        ['a width of 0', file(ihdr(0, 2, 8, 2), chunk('IEND', [])), /the spec doesn't allow a width or height of 0/],
        ['a width over 2^31', file(ihdr(0x80000000, 1, 8, 2), chunk('IEND', [])), /more than the 2,147,483,647 the spec allows either way/],
        ['an unknown color type', file(ihdr(2, 2, 8, 5), chunk('IEND', [])), /The color type is 5, which isn't one PNG defines/],
        ['a depth the color type doesn’t allow', file(ihdr(2, 2, 4, 2), chunk('IEND', [])), /Color type 2 \(RGB\) can't have a bit depth of 4: the spec allows 8, 16/],
        ['an unknown compression method', file(ihdr(2, 2, 8, 2, [1, 0, 0]), chunk('IEND', [])), /The compression method is 1/],
        ['an unknown filter method', file(ihdr(2, 2, 8, 2, [0, 1, 0]), chunk('IEND', [])), /The filter method is 1/],
        ['an unknown interlace method', file(ihdr(2, 2, 8, 2, [0, 0, 2]), chunk('IEND', [])), /The interlace method is 2/],
        ['a header of the wrong size', file(chunk('IHDR', [...be32(2), ...be32(2), 8, 2, 0, 0, 0, 0]), chunk('IEND', [])), /The IHDR chunk holds 14 bytes, but IHDR chunks are always 13 bytes/],
        ['a second header', rgb(ihdr(2, 2, 8, 2)), /There's more than one IHDR chunk/],
        [
            'a palette not in threes',
            file(ihdr(2, 2, 8, 3), chunk('PLTE', [1, 2, 3, 4]), chunk('IDAT', zlib([0, 0, 0, 0, 0, 0])), chunk('IEND', [])),
            /holds 4 bytes, which isn't a whole number of 3-byte colors/,
        ],
        ['an empty palette', file(ihdr(2, 2, 8, 3), chunk('PLTE', []), chunk('IDAT', zlib([0, 0, 0, 0, 0, 0])), chunk('IEND', [])), /The palette has 0 colors, but the spec allows from 1 to 256/],
        [
            'more colors than the index reaches',
            file(ihdr(1, 1, 1, 3), chunk('PLTE', [0, 0, 0, 1, 1, 1, 2, 2, 2]), chunk('IDAT', zlib([0, 0])), chunk('IEND', [])),
            /more than the 2 that a 1-bit index can reach/,
        ],
        ['a palette in a gray picture', file(ihdr(1, 1, 8, 0), chunk('PLTE', [0, 0, 0]), chunk('IDAT', zlib([0, 0])), chunk('IEND', [])), /The picture is grayscale, but it has a palette/],
        ['a palette picture with no palette', file(ihdr(1, 1, 8, 3), chunk('IDAT', zlib([0, 0])), chunk('IEND', [])), /It's a palette picture, but there's no palette/],
        [
            'transparency with alpha',
            file(ihdr(1, 1, 8, 6), chunk('tRNS', [0, 0]), chunk('IDAT', zlib([0, 0, 0, 0, 0])), chunk('IEND', [])),
            /already has an alpha channel, so a tRNS chunk isn't allowed/,
        ],
        ['more alphas than colors', indexed(chunk('tRNS', [0, 0, 0])), /gives 3 alpha values, more than the palette's 2 colors/],
        [
            'transparency before the palette',
            file(ihdr(2, 2, 8, 3), chunk('tRNS', [0]), chunk('PLTE', [255, 0, 0, 0, 0, 255]), chunk('IDAT', zlib([0, 0, 1, 0, 1, 0])), chunk('IEND', [])),
            /The tRNS chunk comes before the palette \(PLTE\)/,
        ],
        ['a gamma of 0', rgb(chunk('gAMA', [0, 0, 0, 0])), /a gamma of 0/],
        ['a chunk of the wrong size', rgb(chunk('gAMA', [0, 0, 1])), /The gAMA chunk holds 3 bytes, but gAMA chunks are always 4 bytes/],
        ['an unknown rendering intent', rgb(chunk('sRGB', [7])), /rendering intent is 7/],
        ['an ICC profile with an unknown method', rgb(chunk('iCCP', [...text('icc'), 0, 1, ...zlib([1, 2, 3])])), /The iCCP chunk's compression method is 1/],
        ['an ICC profile that won’t inflate', rgb(chunk('iCCP', [...text('icc'), 0, 0, 0x78, 0x01, 7])), /The ICC profile "icc" couldn't be inflated/],
        ['cICP with a matrix', rgb(chunk('cICP', [1, 13, 1, 1])), /matrix coefficients are 1/],
        ['cICP with an unknown range', rgb(chunk('cICP', [1, 13, 0, 2])), /full range flag is 2/],
        ['significant bits out of range', rgb(chunk('sBIT', [8, 9, 0])), /says 9 bits of green were meaningful, but it must be from 1 to 8/],
        ['a keyword with no end', rgb(chunk('tEXt', text('Title'))), /The tEXt chunk's keyword has no zero byte after it/],
        ['a keyword too long', rgb(chunk('tEXt', [...text('k'.repeat(80)), 0])), /keyword is 80 bytes long, but the spec allows from 1 to 79/],
        ['compressed text that won’t inflate', rgb(chunk('zTXt', [...text('Comment'), 0, 0, 0x78, 0x01, 7])), /The zTXt chunk "Comment" couldn't be inflated/],
        ['international text cut short', rgb(chunk('iTXt', [...text('Title'), 0, 0, 0, ...text('en')])), /The iTXt chunk "Title" ends inside its language/],
        ['a background past the palette', indexed(chunk('bKGD', [5])), /The background color is palette color 5, but the palette has only 2/],
        ['a histogram of the wrong size', indexed(chunk('hIST', [0, 1])), /should have 2 bytes for each of the palette's 2 colors/],
        ['an unknown pixel size unit', rgb(chunk('pHYs', [...be32(1), ...be32(1), 2])), /The pHYs chunk's unit is 2/],
        ['a suggested palette of an odd depth', rgb(chunk('sPLT', [...text('p'), 0, 7])), /has a sample depth of 7/],
        ['a suggested palette with bytes over', rgb(chunk('sPLT', [...text('p'), 0, 8, 1, 2, 3, 4, 0, 5, 9])), /has bytes left over after its last 6-byte color/],
        ['EXIF with no byte order', rgb(chunk('eXIf', [1, 2, 3, 4, 5, 6, 7, 8])), /doesn't start with a TIFF byte order/],
        ['a 13th month', rgb(chunk('tIME', [7, 234, 13, 1, 0, 0, 0])), /The tIME chunk's month is 13, but it must be from 1 to 12/],
        ['an unknown dispose op', rgb(chunk('fcTL', [...be32(0), ...be32(1), ...be32(1), ...be32(0), ...be32(0), 0, 1, 0, 10, 3, 0])), /Frame 0's dispose op is 3/],
        ['an unknown blend op', rgb(chunk('fcTL', [...be32(0), ...be32(1), ...be32(1), ...be32(0), ...be32(0), 0, 1, 0, 10, 0, 2])), /Frame 0's blend op is 2/],
        ['a frame outside the picture', rgb(chunk('fcTL', [...be32(0), ...be32(2), ...be32(2), ...be32(1), ...be32(0), 0, 1, 0, 10, 0, 0])), /Frame 0 reaches outside the 2 × 2 picture/],
        ['an IEND with data', file(ihdr(2, 2, 8, 2), chunk('IDAT', zlib(rows)), chunk('IEND', [1])), /The IEND chunk holds 1 byte, but it's always empty/],
        ['a header that isn’t first', file(chunk('tEXt', [...text('a'), 0]), ihdr(2, 2, 8, 2), chunk('IDAT', zlib(rows)), chunk('IEND', [])), /The first chunk is tEXt, not IHDR/],
        [
            'data chunks apart',
            file(ihdr(2, 2, 8, 2), chunk('IDAT', zlib(rows).slice(0, 5)), chunk('tEXt', [...text('a'), 0]), chunk('IDAT', zlib(rows).slice(5)), chunk('IEND', [])),
            /The IDAT chunks aren’t all together/,
        ],
        [
            'gamma after the palette',
            file(ihdr(2, 2, 8, 3), chunk('PLTE', [255, 0, 0, 0, 0, 255]), chunk('gAMA', be32(45455)), chunk('IDAT', zlib([0, 0, 1, 0, 1, 0])), chunk('IEND', [])),
            /The gAMA chunk comes after the palette \(PLTE\)/,
        ],
        [
            'pixel size after the data',
            file(ihdr(2, 2, 8, 2), chunk('IDAT', zlib(rows)), chunk('pHYs', [...be32(1), ...be32(1), 0]), chunk('IEND', [])),
            /The pHYs chunk comes after the picture data \(IDAT\)/,
        ],
        ['no data', file(ihdr(2, 2, 8, 2), chunk('IEND', [])), /There's no IDAT chunk, so the file holds no picture/],
        ['no end', file(ihdr(2, 2, 8, 2), chunk('IDAT', zlib(rows))), /The file ends without an IEND chunk/],
        ['no zlib header', file(ihdr(2, 2, 8, 2), chunk('IDAT', zlib(rows).slice(2)), chunk('IEND', [])), /doesn't start with a zlib header for deflate \(it starts 0x01 0x0E\)/],
        ['a preset dictionary', file(ihdr(2, 2, 8, 2), chunk('IDAT', [0x78, check(0x78, 0x20), ...be32(1), ...zlib(rows).slice(2)]), chunk('IEND', [])), /asks for a preset dictionary/],
        ['a window over 32 KB', file(ihdr(2, 2, 8, 2), chunk('IDAT', [0x88, check(0x88, 0), ...zlib(rows).slice(2)]), chunk('IEND', [])), /asks for a window of 64 KB, more than deflate's 32 KB/],
        ['damaged data', file(ihdr(2, 2, 8, 2), chunk('IDAT', [0x78, 0x01, 0xff, 0xff]), chunk('IEND', [])), /The picture data is damaged: /],
        ['a wrong Adler-32', file(ihdr(2, 2, 8, 2), chunk('IDAT', zlib(rows, 5)), chunk('IEND', [])), /Adler-32 check is wrong: it says 0x00000005/],
        ['no Adler-32', file(ihdr(2, 2, 8, 2), chunk('IDAT', zlib(rows).slice(0, -4)), chunk('IEND', [])), /ends without its Adler-32 check/],
        ['data after the stream', file(ihdr(2, 2, 8, 2), chunk('IDAT', [...zlib(rows), 0, 0]), chunk('IEND', [])), /has 2 bytes after the end of its zlib stream/],
        ['too many rows', file(ihdr(2, 1, 8, 2), chunk('IDAT', zlib(rows)), chunk('IEND', [])), /inflates to 14 bytes, more than the 7 bytes its rows need/],
        ['too few rows', file(ihdr(2, 3, 8, 2), chunk('IDAT', zlib(rows)), chunk('IEND', [])), /inflates to 14 bytes, less than the 21 bytes its rows need/],
        ['a picture too big to draw', file(ihdr(100_000, 100_000, 8, 2), chunk('IDAT', zlib(rows)), chunk('IEND', [])), /The picture/],
        ['an unknown row filter', file(ihdr(2, 2, 8, 2), chunk('IDAT', zlib([7, ...rows.slice(1)])), chunk('IEND', [])), /The picture couldn't be drawn: Unknown row filter 7/],
    ];
    it.each(cases)('warns about %s', (_, data, re) => {
        const { warnings } = parse(data);
        expect(
            warnings.some((w) => re.test(w)),
            warnings.join('\n')
        ).toBe(true);
    });

    it('takes nothing for a PNG without its header', () => {
        expect(() => parse(file(chunk('IEND', [])))).toThrow("There's no IHDR chunk");
        expect(() => parse(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0]))).toThrow('No PNG signature');
    });

    it('lists a long palette histogram up to a limit, then the rest as one field', () => {
        const parsed = parse(rgb(chunk('sPLT', [...text('p'), 0, 8, ...Array.from({ length: 5000 * 6 }, () => 1)])));
        const splt = parsed.fields.find((f) => f.term === 'sPLT')!;
        expect(splt.children!.at(-2)).toMatchObject({ name: 'Not listed one by one', value: '904 more' });
    });
});
