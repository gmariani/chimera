import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Parsed } from '../core/types';
import { gameDir } from '../testing/game-data';
import { bitmap, bitmapColor } from '../testing/samples';
import bmp from './bmp';
import { detect } from './index';
import { inspect } from './inspect';

const parse = (data: Uint8Array, name = 'picture.bmp') => bmp.parse(data, { name, names: [] }) as Parsed;
const summary = (r: Parsed, key: string) => r.summary.find(([k]) => k === key)?.[1];

/** Every pixel drawn as the pattern it was written from. */
function expectPattern(r: Parsed, bits: 4 | 8 | 24) {
    const p = r.preview!;
    if (p.kind !== 'picture') throw new Error(`a ${p.kind} preview`);
    expect([p.width, p.height]).toEqual([33, 10]);
    for (let y = 0; y < 10; y++) for (let x = 0; x < 33; x++) expect([...p.rgba.subarray((y * 33 + x) * 4, (y * 33 + x) * 4 + 4)], `${x}, ${y}`).toEqual([...bitmapColor(bits, x, y), 255]);
}

describe('Windows bitmaps (BMP)', () => {
    it('reads 8, 4 and 24 bits per pixel, bottom row first or top row first', async () => {
        for (const bits of [8, 4, 24] as const) {
            const data = bitmap(bits);
            expect(detect(data, 'picture.bmp').id).toBe('bmp');
            expect(detect(data, null).id).toBe('bmp');
            const inspected = await inspect(data, { name: 'picture.bmp', names: [] });
            expect(inspected.checks, `${bits} bits`).toEqual([]);
            const r = inspected.parsed;
            expect(r.warnings).toEqual([]);
            expectPattern(r, bits);
            expect(summary(r, 'Colors')).toBe(bits === 24 ? '24-bit' : `${1 << bits} (${bits} bits per pixel)`);
            expect(summary(r, 'Resolution')).toBe('72 dpi');
            expect(r.end).toBe(data.length);
            // Every byte is in a field.
            expect(r.fields.reduce((n, f) => n + f.length, 0)).toBe(data.length);
        }
    });

    it('takes the zeros some programs pad the file with, and flags anything else after the pixels', async () => {
        const padded = bitmap(8, { pad: true });
        const plain = bitmap(8);
        expect(padded.length - plain.length).toBe(2);
        const r = parse(padded);
        expect(r.warnings).toEqual([]);
        expect(r.fields.at(-1)).toMatchObject({ name: 'Padding', offset: plain.length, length: 2 });
        expect((await inspect(padded, { name: 'picture.bmp', names: [] })).checks).toEqual([]);
        // Counted in the pixels' size too, as the Remastered Collection's launcher's bitmaps have it: still quiet.
        new DataView(padded.buffer).setUint32(34, 360 + 2, true);
        expect(parse(padded).warnings).toEqual([]);
        // But only when the padding is there.
        new DataView(plain.buffer).setUint32(34, 360 + 2, true);
        expect(parse(plain).warnings).toEqual(['The header says the pixels take 362 bytes, but 33 × 10 at 8 bits per pixel takes 360 bytes.']);
        new DataView(plain.buffer).setUint32(34, 360, true);

        const tail = new Uint8Array(plain.length + 2);
        tail.set(plain);
        tail.set([0x41, 0x42], plain.length);
        new DataView(tail.buffer).setUint32(2, tail.length, true);
        expect(parse(tail).end).toBe(plain.length);
        expect((await inspect(tail, { name: 'picture.bmp', names: [] })).checks.map((c) => c.text).join()).toMatch(/^There are 2 bytes after the end/);
    });

    it('starts the pixels where the file header says, past a gap after the colors', () => {
        const plain = bitmap(4);
        const data = new Uint8Array(plain.length + 8);
        const offset = 14 + 40 + 16 * 4;
        data.set(plain.subarray(0, offset));
        data.set(plain.subarray(offset), offset + 8);
        const v = new DataView(data.buffer);
        v.setUint32(2, data.length, true);
        v.setUint32(10, offset + 8, true);
        const r = parse(data);
        expect(r.warnings).toEqual([]);
        expect(r.fields.find((f) => f.name === 'Padding')).toMatchObject({ offset, length: 8 });
        expectPattern(r, 4);
        data[offset + 1] = 7;
        expect(parse(data).warnings).toEqual(["8 bytes between the colors and the pixels aren't part of the picture."]);
    });

    it('says what doesn’t fit', () => {
        const at = (data: Uint8Array) => new DataView(data.buffer);
        const size = bitmap(8);
        at(size).setUint32(2, 1000, true);
        expect(parse(size).warnings).toEqual([`The header says the file is 1,000 bytes, but it's ${size.length.toLocaleString('en-US')} bytes.`]);

        const reserved = bitmap(8);
        at(reserved).setUint16(6, 5, true);
        expect(parse(reserved).warnings).toEqual(['The two reserved words are 5 and 0, not 0: something kept its own data there.']);

        const planes = bitmap(8);
        at(planes).setUint16(26, 3, true);
        expect(parse(planes).warnings).toEqual(['It says it has 3 planes; a bitmap always has 1.']);

        const image = bitmap(8);
        at(image).setUint32(34, 99, true);
        expect(parse(image).warnings).toEqual(['The header says the pixels take 99 bytes, but 33 × 10 at 8 bits per pixel takes 360 bytes.']);

        const important = bitmap(4);
        at(important).setUint32(50, 20, true);
        expect(parse(important).warnings).toEqual(['It says 20 colors are important, but it has only 16.']);

        // Colors used: 4, but the pattern uses all 16. The pixels start at the same place (the header says so).
        const few = bitmap(4);
        at(few).setUint32(46, 4, true);
        const r = parse(few);
        // The 12 colors left in the file after the 4 it says it has are no longer part of the picture.
        expect(r.warnings).toEqual([
            "48 bytes between the colors and the pixels aren't part of the picture.",
            expect.stringMatching(/^\d+ pixels use colors past the 4 in its table; they’re drawn black here/),
        ]);
        expect(r.fields.find((f) => f.name === 'Not pointed to')).toMatchObject({ offset: 54 + 16, length: 48 });
    });

    it('marks what it can of a picture it can’t draw', () => {
        const cut = bitmap(8).slice(0, 600);
        const r = parse(cut);
        expect(r.warnings).toContain("The picture can't be drawn: its 33 × 10 pixels run past the end of the data it’s given.");
        expect(r.preview).toBeUndefined();
        expect(r.end).toBe(cut.length);

        const fields = bitmap(8);
        new DataView(fields.buffer).setUint32(30, 3, true);
        expect(parse(fields).warnings).toContain("The picture can't be drawn: it’s compressed (method 3), which isn’t drawn here.");
        const compression = parse(fields)
            .fields.find((f) => f.name === 'Bitmap header')!
            .children!.find((f) => f.name === 'Compression')!;
        expect(compression).toMatchObject({ value: 'Bit fields (BI_BITFIELDS)', term: 'biCompression', raw: '3' });

        const inside = bitmap(8);
        new DataView(inside.buffer).setUint32(10, 100, true);
        expect(parse(inside).warnings).toContain("The picture can't be drawn: its pixels are said to start at 86, inside its own header and colors (which end at 1064).");
    });

    it('names every part of the headers as Microsoft’s documentation does', () => {
        const r = parse(bitmap(8));
        const [file, header, colors] = r.fields;
        expect(file.children!.map((f) => f.term)).toEqual(['bfType', 'bfSize', 'bfReserved1', 'bfReserved2', 'bfOffBits']);
        expect(header.term).toBe('BITMAPINFOHEADER');
        expect(header.children!.map((f) => f.term)).toEqual([
            'biSize',
            'biWidth',
            'biHeight',
            'biPlanes',
            'biBitCount',
            'biCompression',
            'biSizeImage',
            'biXPelsPerMeter',
            'biYPelsPerMeter',
            'biClrUsed',
            'biClrImportant',
        ]);
        expect(header.children!.find((f) => f.term === 'biHeight')!.value).toBe('10 pixels, the bottom row first');
        expect(header.children!.find((f) => f.term === 'biXPelsPerMeter')!.value).toBe('2,835 pixels per meter (72 dpi)');
        expect(colors).toMatchObject({ name: 'Color table', term: 'bmiColors', value: '256 colors', length: 1024 });
        expect(colors.children![1]).toMatchObject({ term: 'RGBQUAD 1', offset: 58, length: 4 });
        expect(colors.children![1].value).toMatch(/^#[0-9A-F]{6} \(red \d+, green \d+, blue \d+\)$/);
        expect(r.fields.at(-1)!.facts).toEqual([
            ['Bytes per row', '36: 33 of pixels, then 3 of padding'],
            ['Rows', '10, the bottom row first'],
        ]);
    });

    it('marks the color masks after a BITMAPINFOHEADER, and a 24-bit bitmap’s suggested colors', () => {
        // 16 bits per pixel in bit fields (5-6-5).
        const data = new Uint8Array(14 + 40 + 12 + 4 * 2);
        const v = new DataView(data.buffer);
        data.set([0x42, 0x4d]);
        v.setUint32(2, data.length, true);
        v.setUint32(10, 66, true);
        v.setUint32(14, 40, true);
        v.setInt32(18, 2, true);
        v.setInt32(22, 2, true);
        v.setUint16(26, 1, true);
        v.setUint16(28, 16, true);
        v.setUint32(30, 3, true);
        [0xf800, 0x07e0, 0x001f].forEach((m, i) => v.setUint32(54 + i * 4, m, true));
        // The bottom row: red, then a green half as bright as it goes.
        v.setUint16(66, 0xf800, true);
        v.setUint16(68, 0x0400, true);
        const shown = parse(data).preview;
        if (shown?.kind !== 'picture') throw new Error('Not drawn');
        expect(Array.from(shown.rgba.subarray(8))).toEqual([255, 0, 0, 255, 0, 130, 0, 255]);
        const masks = parse(data).fields.find((f) => f.name === 'Color masks')!;
        expect(masks).toMatchObject({ offset: 54, length: 12 });
        expect(masks.children!.map((f) => [f.term, f.value])).toEqual([
            ['RedMask', '0x0000F800 (bits 11 to 15)'],
            ['GreenMask', '0x000007E0 (bits 5 to 10)'],
            ['BlueMask', '0x0000001F (bits 0 to 4)'],
        ]);

        // A 24-bit bitmap with 2 colors listed for displays that show few: they're part of it, not left over.
        const plain = bitmap(24);
        const suggested = new Uint8Array(plain.length + 8);
        suggested.set(plain.subarray(0, 54));
        suggested.set([0, 0, 255, 0, 255, 0, 0, 0], 54);
        suggested.set(plain.subarray(54), 62);
        const s = new DataView(suggested.buffer);
        s.setUint32(2, suggested.length, true);
        s.setUint32(10, 62, true);
        s.setUint32(46, 2, true);
        const r = parse(suggested);
        expect(r.warnings).toEqual([]);
        expect(r.fields.find((f) => f.name === 'Color table')).toMatchObject({ offset: 54, length: 8, value: '2 colors' });
        expect(r.fields.find((f) => f.name === 'Color table')!.children!.map((f) => f.value)).toEqual(['#FF0000 (red 255, green 0, blue 0)', '#0000FF (red 0, green 0, blue 255)']);
        s.setUint32(46, 9, true);
        expect(parse(suggested).warnings).toEqual(["It says it lists 9 colors, but there's room for only 2 before its pixels."]);
    });

    it('reads a BITMAPV5HEADER, with its color profile embedded or linked', async () => {
        /** bitmap(24) with a V5 header, and `profile` after the pixels as the color space says. */
        const v5 = (space: string, profile: Uint8Array) => {
            const plain = bitmap(24);
            const pixels = plain.subarray(54);
            const data = new Uint8Array(14 + 124 + pixels.length + profile.length);
            const v = new DataView(data.buffer);
            data.set(plain.subarray(0, 54));
            data.set(pixels, 138);
            data.set(profile, 138 + pixels.length);
            v.setUint32(2, data.length, true);
            v.setUint32(10, 138, true);
            v.setUint32(14, 124, true);
            [0xff0000, 0xff00, 0xff, 0].forEach((m, i) => v.setUint32(54 + i * 4, m, true));
            v.setUint32(
                70,
                [...space].reduce((n, c) => n * 256 + c.charCodeAt(0), 0),
                true
            );
            v.setUint32(122, 4, true);
            v.setUint32(126, 124 + pixels.length, true);
            v.setUint32(130, profile.length, true);
            return data;
        };
        const icc = new Uint8Array(132);
        icc.set([0x61, 0x63, 0x73, 0x70], 36);
        const embedded = v5('MBED', icc);
        const inspected = await inspect(embedded, { name: 'picture.bmp', names: [] });
        expect(inspected.checks).toEqual([]);
        const r = inspected.parsed;
        expect(r.warnings).toEqual([]);
        expect(r.end).toBe(embedded.length);
        expectPattern(r, 24);
        const header = r.fields[1];
        expect(header.term).toBe('BITMAPV5HEADER');
        expect(header.children!.find((f) => f.term === 'bV5CSType')).toMatchObject({ value: 'A profile inside the file, after the header (PROFILE_EMBEDDED)', raw: '"MBED"' });
        expect(header.children!.find((f) => f.term === 'bV5Endpoints')!.children!.map((f) => f.term)).toEqual(['ciexyzRed', 'ciexyzGreen', 'ciexyzBlue']);
        expect(header.children!.find((f) => f.term === 'bV5Intent')!.value).toBe('Perceptual: keep how colors relate, for photographs (LCS_GM_IMAGES)');
        expect(r.fields.at(-1)).toMatchObject({ name: 'Color profile', offset: 138 + 1000, length: 132 });

        const linked = v5('LINK', new TextEncoder().encode('C:\\profiles\\sRGB.icm\0'));
        expect(parse(linked).warnings).toEqual([]);
        expect(parse(linked).fields.at(-1)).toMatchObject({ name: 'Linked profile', value: 'C:\\profiles\\sRGB.icm' });

        const unsigned = v5('MBED', new Uint8Array(132));
        expect(parse(unsigned).warnings).toEqual(["The embedded color profile doesn't have an ICC profile's signature (acsp)."]);
        new DataView(unsigned.buffer).setUint32(130, 5000, true);
        expect(parse(unsigned).warnings).toEqual(['The header says its color profile is 5,000 bytes at byte 1,138, which runs past the end of the file.']);
    });

    it('takes nothing that only starts with "BM"', () => {
        const text = new TextEncoder().encode('BMW owners club newsletter, spring edition.');
        const wrongHeader = bitmap(8);
        wrongHeader[14] = 41;
        expect(detect(wrongHeader, null).id).not.toBe('bmp');
        expect(() => parse(wrongHeader)).toThrow(/^This isn't a Windows bitmap/);
        // Pixels said to start inside the headers.
        const inHeader = bitmap(8);
        new DataView(inHeader.buffer).setUint32(10, 20, true);
        expect(detect(inHeader, null).id).not.toBe('bmp');
        expect(detect(text, null).id).not.toBe('bmp');
    });
});

const ts = gameDir('tiberianSun');
const ra2 = gameDir('redAlert2');
const cnc = gameDir('cncRemastered');
const real = [
    ...(ts ? ['00000409.256', '00000409.016', 'LAUNCHER.BMP'].map((n) => join(ts, n)) : []),
    ...(ra2 ? ['00000409.256', '00000409.016', 'LAUNCHER.BMP', 'launchermd.bmp'].map((n) => join(ra2, n)) : []),
    ...(cnc ? ['SETUP95/SETUP.BMP', 'PLANETWW/SETUP.BMP'].map((n) => join(cnc, 'RED_ALERT/COUNTERSTRIKE', n)) : []),
].filter((p) => existsSync(p));

describe.skipIf(!real.length)('the games’ bitmaps', () => {
    it('reads the launchers’ and autorun screens’ bitmaps, with nothing left over', async () => {
        for (const path of real) {
            const data = new Uint8Array(readFileSync(path));
            const inspected = await inspect(data, { name: path.split('/').at(-1)!, names: [] });
            expect(inspected.format.id, path).toBe('bmp');
            expect(inspected.checks, path).toEqual([]);
            expect(inspected.parsed.warnings, path).toEqual([]);
            expect(inspected.parsed.preview?.kind, path).toBe('picture');
        }
    });
});
