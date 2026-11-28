import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { detect } from '../index';
import font from './index';
import cffFile from './cff-file';
import { cffFont } from '../../testing/samples';

const samples = join(__dirname, '../../../samples/fonts');

describe.skipIf(!existsSync(samples))('sample fonts', () => {
    const open = (name: string) => {
        const data = new Uint8Array(readFileSync(join(samples, name)));
        expect(detect(data, name).id).toBe('sfnt');
        return font.parse(data, { name, names: [] });
    };
    /** The glyph sheet's share of dark pixels: glyphs drawn, not a blank or a solid fill. */
    const ink = (parsed: ReturnType<typeof open>) => {
        const sheet = parsed.preview?.kind === 'stack' ? parsed.preview.items[0].preview : parsed.preview;
        if (sheet?.kind !== 'picture') throw new Error('expected a glyph sheet');
        return sheet.rgba.filter((v, i) => i % 4 === 0 && v < 128).length / (sheet.width * sheet.height);
    };

    it('reads an OpenType font with CFF outlines', () => {
        const parsed = open('otf-cff.otf');
        expect(parsed.summary).toEqual(
            expect.arrayContaining([
                ['Family', 'C059'],
                ['Style', 'Bold Italic'],
                ['Glyphs', '855'],
                ['Outlines', 'CFF'],
            ])
        );
        expect(parsed.warnings).toEqual([]);
        expect(ink(parsed)).toBeGreaterThan(0.02);
        expect(ink(parsed)).toBeLessThan(0.3);
    });

    it('reads a TrueType font', () => {
        const parsed = open('ttf-truetype.ttf');
        expect(parsed.summary).toEqual(
            expect.arrayContaining([
                ['Family', 'Droid Sans Fallback'],
                ['Glyphs', '49382'],
                ['Units per em', '256'],
                ['Outlines', 'TrueType'],
            ])
        );
        expect(parsed.warnings).toEqual([]);
        expect(ink(parsed)).toBeGreaterThan(0.02);
    });

    it('says when a date in the head table isn’t one, and reads the rest of the table', () => {
        const data = new Uint8Array(readFileSync(join(samples, 'ttf-truetype.ttf')));
        const v = new DataView(data.buffer);
        const head = [...Array(v.getUint16(4)).keys()].map((i) => 12 + i * 16).find((e) => String.fromCharCode(...data.subarray(e, e + 4)) === 'head')!;
        const at = v.getUint32(head + 8);
        // Comic Sans Bold's creation date, as Internet Explorer 3 ships it: millions of years from 1904.
        v.setUint32(at + 20, 40902, false);
        v.setUint32(at + 24, 0x1c99_3e5a, false);
        const parsed = font.parse(data, { name: 'ttf-truetype.ttf', names: [] });
        const seconds = (40902 * 2 ** 32 + 0x1c99_3e5a).toLocaleString('en-US');
        expect(parsed.warnings).toEqual([`Its creation date isn’t a real one: ${seconds} seconds from 1904 is more than 200,000 years either way.`]);
        const fields = parsed.fields.find((f) => f.name.startsWith('head'))!.children!;
        expect(fields.find((f) => f.name === 'Created')!.value).toBe(`not a date (${seconds} seconds from 1904)`);
        expect(fields.find((f) => f.name === 'Units per em')!.value).toBe('256');
    });

    it('reads the first font of a collection, a CID-keyed CFF one', () => {
        const parsed = open('ttc-cid-cff.ttc');
        expect(parsed.title).toBe('Font (OpenType, CFF outlines, collection)');
        expect(parsed.summary).toEqual(
            expect.arrayContaining([
                ['Family', 'Noto Sans CJK JP'],
                ['Glyphs', '65535'],
            ])
        );
        expect(parsed.fields.find((f) => f.name.startsWith('CFF'))?.children?.some((c) => c.name === 'FDArray INDEX')).toBe(true);
        expect(parsed.warnings).toEqual([]);
        expect(ink(parsed)).toBeGreaterThan(0.02);
    });
});

describe('CFF on its own', () => {
    const sheetInk = (parsed: ReturnType<typeof cffFile.parse>, cell: number) => {
        if (parsed.preview?.kind !== 'picture') throw new Error('expected a glyph sheet');
        const { rgba, width } = parsed.preview;
        let dark = 0;
        for (let y = 0; y < 48; y++) for (let x = cell * 48 + 1; x < cell * 48 + 48; x++) if (rgba[(y * width + x) * 4] < 128) dark++;
        return dark;
    };

    it('reads the sample: its names, its two glyphs, the square drawn and .notdef empty', () => {
        const data = cffFont();
        expect(detect(data, 'font.cff').id).toBe('cff');
        const parsed = cffFile.parse(data, { name: 'font.cff', names: [] });
        expect(parsed.warnings).toEqual([]);
        expect(parsed.summary).toEqual(
            expect.arrayContaining([
                ['Name', 'ChimeraSample'],
                ['Full name', 'Chimera Sample Square'],
                ['Glyphs', '2'],
                ['Kind', 'Name-keyed, as a Type 1 font is'],
            ])
        );
        expect(sheetInk(parsed, 0)).toBe(0);
        expect(sheetInk(parsed, 1)).toBeGreaterThan(200);
        expect(parsed.fields.map((f) => f.name)).toEqual(['Header', 'Name INDEX', 'Top DICT INDEX', 'String INDEX', 'Global Subr INDEX', 'Charset', 'CharStrings INDEX', 'Private DICT']);
    });

    it('refuses what isn’t one, and says what doesn’t fit', () => {
        expect(() => cffFile.parse(Uint8Array.from([1, 0, 4, 1, ...new Array(20).fill(0)]), { name: 'x.cff', names: [] })).toThrow(
            'This isn’t a CFF font: it has no Name INDEX of fonts where its header ends.'
        );
        const bad = cffFont();
        const charsetAt = bad.indexOf(34) - 2;
        bad[charsetAt] = 7;
        expect(cffFile.parse(bad, { name: 'x.cff', names: [] }).warnings).toContain('Its charset is format 7, which CFF doesn’t have (0 to 2).');
    });

    it('takes the end of line a PDF stream leaves after it as just that', () => {
        const parsed = cffFile.parse(Uint8Array.from([...cffFont(), 13]), { name: 'x.cff', names: [] });
        expect(parsed.fields.at(-1)).toMatchObject({ name: 'End of line', length: 1 });
        expect(parsed.end).toBe(cffFont().length + 1);
    });
});

describe.skipIf(!existsSync(join(samples, 'otf-cff.otf')))('CFF taken from an OpenType font', () => {
    it('reads the same as the OpenType font it came from', () => {
        const otf = new Uint8Array(readFileSync(join(samples, 'otf-cff.otf')));
        const view = new DataView(otf.buffer, otf.byteOffset);
        let table = -1;
        for (let i = 0; i < view.getUint16(4); i++) if (String.fromCharCode(...otf.subarray(12 + i * 16, 16 + i * 16)) === 'CFF ') table = 12 + i * 16;
        const cff = otf.slice(view.getUint32(table + 8), view.getUint32(table + 8) + view.getUint32(table + 12));
        const parsed = cffFile.parse(cff, { name: 'x.cff', names: [] });
        expect(parsed.warnings).toEqual([]);
        const whole = font.parse(otf, { name: 'x.otf', names: [] });
        expect(parsed.summary.find(([k]) => k === 'Glyphs')).toEqual(whole.summary.find(([k]) => k === 'Glyphs'));
    });
});
