import { describe, expect, it } from 'vitest';
import { encodeCodestream, box, jp2 } from '../jpeg2000/encoder.test-util';
import { pageInfo, segment, symbols, text } from '../jbig2/encoders.test-util';
import type { DrawingItem, DrawingPreview, Preview } from '../../core/types';
import { APPLE_RGB, CMYK_TABLES, GRAY_FORMULA } from '../../core/icc.test-util';
import { cffFont } from '../../testing/samples';
import { readCff } from '../font/cff';
import { Fields } from '../font/table';
import { cmykToRgb, readSpace } from './colors';
import { readFile } from './file';
import { standardName } from '../font/glyph-names';
import { readFunction } from './functions';
import pdf from './index';
import { buildPdf, type PdfObject } from './pdf.test-util';
import { Ref } from './syntax';
import { readType1 } from '../font/type1';

const latin1 = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);

interface Asked {
    resources?: string;
    page?: string;
    catalog?: string;
    objects?: PdfObject[];
}
/** A document of one page, 200 by 100 points, with this content; `objects` are numbered from 10. */
const document = (content: string, { resources = '', page = '', catalog = '', objects = [] }: Asked = {}) =>
    buildPdf(
        [
            { num: 1, value: `<< /Type /Catalog /Pages 2 0 R ${catalog} >>` },
            { num: 2, value: '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 200 100] >>' },
            { num: 3, value: `<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << ${resources} >> ${page} >>` },
            { num: 4, value: '<< >>', stream: content },
            ...objects,
        ],
        { trailer: '/Root 1 0 R' }
    );
function pages(data: Uint8Array): Extract<Preview, { kind: 'slides' }> {
    const { preview } = pdf.parse(data, { name: 'a.pdf', names: [] });
    const items = preview?.kind === 'stack' ? preview.items.map((i) => i.preview) : [preview];
    const found = items.find((p) => p?.kind === 'slides');
    if (found?.kind !== 'slides') throw new Error('no pages');
    return found;
}
const draw = (content: string, asked?: Asked) => pages(document(content, asked)).draw(0);
type Shape = Extract<DrawingItem, { kind: 'shape' }>;
type Inner = Extract<DrawingItem, { kind: 'drawing' }>;
const shapes = (d: DrawingPreview) => d.items as Shape[];
const color = (i: DrawingItem) => (i.kind === 'shape' && i.fill?.kind === 'color' ? i.fill.color : null);

/** A file with one object, 2 0: what reads it, and a reference to it. */
function holding(value: string, stream?: string | Uint8Array) {
    const data = buildPdf(
        [
            { num: 1, value: '<< /Type /Catalog >>' },
            { num: 2, value, ...(stream === undefined ? {} : { stream }) },
        ],
        { trailer: '/Root 1 0 R' }
    );
    return { r: readFile(data).resolver, ref: new Ref(2, 0) };
}
/** What a function given as PDF text gives. */
function calculate(dict: string, inputs: number[], stream?: string | Uint8Array) {
    const { r, ref } = holding(dict, stream);
    const f = readFunction(r, ref);
    return f && f(inputs).map((v) => Math.round(v * 1e4) / 1e4);
}

describe('PDF: functions', () => {
    it('reads a table of samples, with the values between them (type 0)', () => {
        const dict = '<< /FunctionType 0 /Domain [0 1] /Range [0 1 0 1] /Size [3] /BitsPerSample 8 >>';
        const table = Uint8Array.of(0, 255, 255, 0, 0, 255);
        expect(calculate(dict, [0], table)).toEqual([0, 1]);
        expect(calculate(dict, [0.25], table)).toEqual([0.5, 0.5]);
        expect(calculate(dict, [0.5], table)).toEqual([1, 0]);
        expect(calculate(dict, [7], table)).toEqual([0, 1]);
    });
    it('reads a curve between two values (type 2), and others joined end to end (type 3)', () => {
        const curve = '<< /FunctionType 2 /Domain [0 1] /C0 [0 1] /C1 [1 0] /N 2 >>';
        expect(calculate(curve, [0.5])).toEqual([0.25, 0.75]);
        const joined = `<< /FunctionType 3 /Domain [0 1] /Bounds [0.5] /Encode [0 1 1 0] /Functions [${curve} ${curve}] >>`;
        expect(calculate(joined, [0.25])).toEqual([0.25, 0.75]);
        expect(calculate(joined, [0.5])).toEqual([1, 0]);
        expect(calculate(joined, [1])).toEqual([0, 1]);
    });
    it('runs a calculator program (type 4): the double-dot spot function the specification works through (7.10.5)', () => {
        const dict = '<< /FunctionType 4 /Domain [-1 1 -1 1] /Range [-1 1] >>';
        const program = '{ 360 mul sin 2 div exch 360 mul sin 2 div add }';
        expect(calculate(dict, [0.25, 0.25], program)).toEqual([1]);
        expect(calculate(dict, [0, 0.75], program)).toEqual([-0.5]);
        const more = (p: string, x: number) => calculate('<< /FunctionType 4 /Domain [-100 100] /Range [-100 100 -100 100] >>', [x], p);
        expect(more('{ dup 0 lt { neg 1 } { 2 } ifelse }', -5)).toEqual([5, 1]);
        expect(more('{ dup 0 lt { neg 1 } { 2 } ifelse }', 5)).toEqual([5, 2]);
        // 1 2 3 3 -1 roll is 2 3 1 (PostScript's own example).
        expect(more('{ pop 1 2 3 3 -1 roll }', 0)).toEqual([3, 1]);
        expect(more('{ 7 3 mod exch pop 1 index bitshift 9 exch }', 0)![0]).toBe(9);
    });
    it('is none when its program isn’t closed', () => {
        expect(calculate('<< /FunctionType 4 /Domain [0 1] /Range [0 1] >>', [0], '{ dup')).toBeNull();
    });
});

describe('PDF: colors', () => {
    it('shows the solid inks as Adobe’s programs do, and no ink as white', () => {
        const css = (...ink: [number, number, number, number]) => {
            const o = new Uint8Array(3);
            cmykToRgb(...ink, o, 0);
            return Array.from(o, (v) => v.toString(16).padStart(2, '0')).join('');
        };
        expect([css(0, 0, 0, 0), css(1, 0, 0, 0), css(0, 1, 0, 0), css(0, 0, 1, 0), css(0, 0, 0, 1)]).toEqual(['ffffff', '00aeef', 'ec008c', 'fff200', '231f20']);
    });
    it('takes a spot color through the function the file gives for it, and L*a*b*’s white as white', () => {
        const spaces = '/ColorSpace << /Spot [/Separation /Rust /DeviceRGB << /FunctionType 2 /Domain [0 1] /C0 [1 1 1] /C1 [0.6 0.2 0] /N 1 >>] /Lab [/Lab << /WhitePoint [0.9505 1 1.089] >>] >>';
        const d = draw('/Spot cs 1 scn 0 0 50 50 re f 0.5 scn 50 0 50 50 re f /Lab cs 100 0 0 scn 0 50 50 50 re f', { resources: spaces });
        expect(d.items.map(color)).toEqual(['#993300', '#cc9980', '#ffffff']);
    });
    it('shows colors by the ICC profile the file gives for them', () => {
        const profile = (num: number, n: number, stream: Uint8Array, more = '') => ({ num, value: `<< /N ${n} ${more} >>`, stream });
        const objects = [profile(10, 3, APPLE_RGB), profile(11, 4, CMYK_TABLES), profile(12, 1, GRAY_FORMULA)];
        const resources = '/ColorSpace << /A [/ICCBased 10 0 R] /C [/ICCBased 11 0 R] /G [/ICCBased 12 0 R] /I [/Indexed [/ICCBased 10 0 R] 1 <000000c83214>] >>';
        const box = '0 0 9 9 re f';
        const d = draw(`/A cs 0.7843 0.1961 0.0784 sc ${box} /C cs ${box} 0.7843 0.1176 0.3529 0.2353 sc ${box} /G cs 0.5 sc ${box} /I cs 1 sc ${box}`, { resources, objects });
        // As LittleCMS has them (src/core/icc.test.ts). Inks start as none at all, and the gray is sRGB's own.
        expect(d.items.map(color)).toEqual(['#d8491d', '#ffffff', '#33887d', '#808080', '#d8491d']);

        const image = {
            num: 13,
            value: '<< /Type /XObject /Subtype /Image /Width 2 /Height 1 /BitsPerComponent 8 /ColorSpace [/ICCBased 11 0 R] >>',
            stream: Uint8Array.of(200, 30, 90, 60, 0, 0, 0, 0),
        };
        const drawn = draw('/P Do', { resources: '/XObject << /P 13 0 R >>', objects: [...objects, image] });
        expect(Array.from(drawn.pictures[0].rgba)).toEqual([51, 136, 125, 255, 255, 255, 255, 255]);
    });
    it('takes a color as what the file gives in the profile’s place, when it can’t be used', () => {
        const spot = '[/Separation /Rust /DeviceRGB << /FunctionType 2 /Domain [0 1] /C0 [1 1 1] /C1 [0.6 0.2 0] /N 1 >>]';
        const fill = (n: number, data: Uint8Array, numbers: string, alternate = '') =>
            color(
                draw(`/A cs ${numbers} sc 0 0 9 9 re f`, {
                    resources: '/ColorSpace << /A [/ICCBased 10 0 R] >>',
                    objects: [{ num: 10, value: `<< /N ${n} ${alternate} >>`, stream: data }],
                }).items[0]
            );
        // Damaged; for other colors than the file says; and with a color of its own to use instead.
        expect(fill(3, APPLE_RGB.subarray(0, 150), '1 0.2 0')).toBe('#ff3300');
        expect(fill(3, CMYK_TABLES, '1 0.2 0')).toBe('#ff3300');
        expect(fill(4, APPLE_RGB, '0 0 0 1')).toBe('#231f20');
        expect(fill(1, Uint8Array.of(1, 2, 3), '1', `/Alternate ${spot}`)).toBe('#993300');
    });
    it('gives nothing for a space inside itself', () => {
        const { r, ref } = holding('[/Indexed 2 0 R 1 <000000ffffff>]');
        expect(readSpace(r, ref, null)).toBeNull();
    });
});

describe('PDF: fonts’ outlines', () => {
    /** eexec's and charstrings' encryption, the other way round (Adobe Type 1 Font Format, 7.1). */
    const encrypt = (plain: Uint8Array, key: number) => {
        let r = key;
        return plain.map((b) => {
            const c = b ^ (r >> 8);
            r = ((c + r) * 52845 + 22719) & 0xffff;
            return c;
        });
    };
    const number = (v: number) => (v >= -107 && v <= 107 ? [v + 139] : [255, (v >> 24) & 255, (v >> 16) & 255, (v >> 8) & 255, v & 255]);
    const font = (glyphs: Record<string, (number | string)[]>) => {
        const codes: Record<string, number[]> = { hsbw: [13], rlineto: [5], hlineto: [6], vlineto: [7], closepath: [9], rmoveto: [21], hmoveto: [22], endchar: [14], seac: [12, 6], rrcurveto: [8] };
        const charstring = (words: (number | string)[]) => encrypt(Uint8Array.from([0, 0, 0, 0, ...words.flatMap((w) => (typeof w === 'number' ? number(w) : codes[w]))]), 4330);
        let inner = '\0\0\0\0dup /Private 8 dict dup begin /lenIV 4 def 2 index /CharStrings 9 dict dup begin\n';
        for (const [name, words] of Object.entries(glyphs)) {
            const c = charstring(words);
            inner += `/${name} ${c.length} RD ${String.fromCharCode(...c)} ND\n`;
        }
        const clear = '%!PS-AdobeFont-1.0: Test\n/FontMatrix [0.001 0 0 0.001 0 0] readonly def\n/Encoding 256 array\ndup 66 /box put\nreadonly def\ncurrentfile eexec\n';
        return Uint8Array.from([...latin1(clear), ...encrypt(latin1(`${inner}end end\n`), 55665)]);
    };
    const box = (side: number) => [0, 500, 'hsbw', 0, 0, 'rmoveto', side, 'hlineto', side, 'vlineto', -side, 'hlineto', 'closepath', 'endchar'];

    it('reads a Type 1 font: its encoding, and its encrypted glyphs', () => {
        const f = readType1(font({ '.notdef': [0, 500, 'hsbw', 'endchar'], box: box(100) }), standardName)!;
        expect(f.encoding?.get(66)).toBe('box');
        expect(f.glyph('box').filter((c) => c[0] !== 'Z')).toEqual([
            ['M', 0, 0],
            ['L', 100, 0],
            ['L', 100, 100],
            ['L', 0, 100],
        ]);
    });
    it('makes an accented letter of two glyphs by their standard codes (seac), in Type 1', () => {
        const f = readType1(font({ a: box(100), acute: box(10), aacute: [0, 500, 'hsbw', 0, 40, 120, 97, 194, 'seac'] }), standardName)!;
        const xs = f.glyph('aacute').flatMap((c) => (c[0] === 'M' ? [[c[1], c[2]]] : []));
        expect(xs).toEqual([
            [0, 0],
            [40, 120],
        ]);
    });
    it('does in CFF too, by endchar’s four operands (Technical Note 5177, appendix C)', () => {
        const short = (v: number) => [28, (v >> 8) & 255, v & 255];
        // An acute accent (standard string 125), and an Á (171): the sample's A with it, moved by 30, 700.
        const acute = [...short(5), ...short(6), 21, ...short(50), 6, 14];
        const both = [...short(30), ...short(700), ...short(65), ...short(194), 14];
        const cff = readCff(cffFont({ more: [[125, acute], [171, both]] }), 0, new Fields()); // prettier-ignore
        expect(cff.glyphNames).toEqual(['.notdef', 'A', 'acute', 'Aacute']);
        expect(cff.glyph(3)).toEqual([...cff.glyph(1), ['M', 35, 706], ['L', 85, 706], ['Z']]);
        // One made of itself is nothing, rather than going round for ever.
        const itself = readCff(cffFont({ glyph: [...short(0), ...short(0), ...short(65), ...short(65), 14] }), 0, new Fields());
        expect(itself.glyph(1)).toEqual([]);
    });
    it('draws text in the file’s own font as shapes, and in one it doesn’t have as text, by the standard fonts’ widths', () => {
        const objects: PdfObject[] = [
            { num: 10, value: '<< /Type /Font /Subtype /Type1 /BaseFont /Test /FirstChar 66 /Widths [500] /FontDescriptor 11 0 R >>' },
            { num: 11, value: '<< /Type /FontDescriptor /FontName /Test /Flags 4 /FontFile 12 0 R >>' },
            { num: 12, value: '<< >>', stream: font({ '.notdef': [0, 500, 'hsbw', 'endchar'], box: box(100) }) },
            { num: 13, value: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>' },
        ];
        const d = draw('BT /F 100 Tf 10 20 Td (BB) Tj ET BT /H 10 Tf 0 0 Td (Hi) Tj ET', { resources: '/Font << /F 10 0 R /H 13 0 R >>', objects });
        expect(shapes(d)[0].path).toMatch(/^M10 80L20 80L20 70L10 70Z+M60 80L70 80/);
        // H is 722 wide and i 222.
        expect(d.items[1]).toMatchObject({ kind: 'text', text: 'Hi', face: 'Helvetica', matrix: [10, 0, -0, 10, 0, 100] });
        expect((d.items[1] as { places: number[] }).places.map((p) => Math.round(p * 1000))).toEqual([0, 722, 944]);
        expect(d.note).toBe('On this page, text in Helvetica is drawn with a similar font from this computer, because that font isn’t in the file.');
    });
});

describe('PDF: drawing pages', () => {
    it('draws paths where they are, down from the top, with what the matrix does to them', () => {
        const d = draw('q 2 0 0 2 10 10 cm 1 0 0 rg 5 5 20 10 re f Q 0 0 1 RG 3 w 0 0 m 10 0 l 20 10 30 10 40 0 c S');
        expect(d.view).toEqual([0, 0, 200, 100]);
        expect(shapes(d)).toEqual([
            { kind: 'shape', path: 'M20 80L60 80L60 60L20 60Z', fill: { kind: 'color', color: '#ff0000' } },
            { kind: 'shape', path: 'M0 100L10 100C20 90 30 90 40 100', stroke: { paint: { kind: 'color', color: '#0000ff' }, width: 3, cap: 'butt', join: 'miter', miter: 10 } },
        ]);
    });
    it('cuts to a clip, and to one inside it, until it’s undone', () => {
        const d = draw('q 0 0 50 50 re W n 10 10 90 90 re W* n 0 0 200 100 re f Q 0 0 5 5 re f');
        expect(d.clips).toEqual([
            { path: 'M0 100L50 100L50 50L0 50Z', rule: 'nonzero' },
            { path: 'M10 90L100 90L100 0L10 0Z', rule: 'evenodd', within: 0 },
        ]);
        expect(d.items.map((i) => i.clip)).toEqual([1, undefined]);
    });
    it('shows the crop box, turned as /Rotate says, a unit as big as /UserUnit says', () => {
        const at = (page: string) => {
            const d = draw('0 0 m 100 50 l S', { page });
            return [d.view.slice(2), Math.round(d.width), shapes(d)[0].path];
        };
        expect(at('/CropBox [20 10 120 90]')).toEqual([[100, 80], 133, 'M-20 90L80 40']);
        expect(at('/Rotate 90')).toEqual([[100, 200], 133, 'M0 0L50 100']);
        expect(at('/Rotate 180')).toEqual([[200, 100], 267, 'M200 0L100 50']);
        expect(at('/Rotate 270')).toEqual([[100, 200], 133, 'M100 200L50 100']);
        expect(at('/UserUnit 3')[1]).toBe(800);
    });
    it('draws a thin rectangle as a line, which never gets too thin to see', () => {
        expect(shapes(draw('10 10 100 0.4 re f'))[0]).toMatchObject({ path: 'M10 89.8L110 89.8', stroke: { width: 0.4 } });
    });
    it('keeps a pen’s shape when the space is stretched one way', () => {
        expect(shapes(draw('4 0 0 1 0 0 cm 2 w 10 0 m 10 50 l S'))[0].stroke).toMatchObject({ width: 2, pen: [4, 0, 0, -1] });
    });
    it('draws forms in their own space, cut to their box, and stops at one that draws itself', () => {
        const form = { num: 10, value: '<< /Subtype /Form /BBox [0 0 10 10] /Matrix [2 0 0 2 0 0] /Resources << /XObject << /X 10 0 R >> >> >>', stream: '0 0 100 100 re f /X Do' };
        const d = draw('1 0 0 1 50 0 cm /X Do', { resources: '/XObject << /X 10 0 R >>', objects: [form] });
        expect(d.items).toHaveLength(1);
        expect(d.clips[0].path).toBe('M50 100L70 100L70 80L50 80Z');
    });
    it('draws a see-through group as one thing, and a solid one straight on the page', () => {
        const form = { num: 10, value: '<< /Subtype /Form /BBox [0 0 100 100] /Group << /S /Transparency >> >>', stream: '0 0 50 50 re f 25 25 50 50 re f' };
        const asked = { resources: '/XObject << /X 10 0 R >> /ExtGState << /G << /ca 0.5 >> >>', objects: [form] };
        expect(draw('/X Do', asked).items.map((i) => i.kind)).toEqual(['shape', 'shape']);
        const [group] = draw('/G gs /X Do', asked).items as Inner[];
        expect(group).toMatchObject({ kind: 'drawing', group: true, opacity: 0.5 });
        expect(group.drawing.items.map((i) => i.opacity)).toEqual([undefined, undefined]);
    });
    it('cuts by a soft mask’s lightness, apart from shapes it’s on already', () => {
        const mask = { num: 10, value: '<< /Subtype /Form /BBox [0 0 200 100] /Group << /S /Transparency /CS /DeviceGray >> >>', stream: '0.5 g 0 0 100 100 re f' };
        const resources = '/ExtGState << /M << /SMask << /S /Luminosity /G 10 0 R /BC [0.2] >> >> /N << /SMask /None >> >>';
        const d = draw('/M gs 0 0 20 20 re f 50 0 20 20 re f 10 10 20 20 re f /N gs 0 0 5 5 re f', { resources, objects: [mask] });
        const [first, second, last] = d.items as Inner[];
        expect(d.items).toHaveLength(3);
        // The first two don't touch: one mask cuts both. The third lies over the first.
        expect(first.drawing.items).toHaveLength(2);
        expect(second.drawing.items).toHaveLength(1);
        expect(first.mask).toMatchObject({ by: 'luminosity', back: '#333333' });
        expect(color(first.mask!.drawing.items[0])).toBe('#808080');
        expect(last.kind).toBe('shape');
    });
    it('blends with what’s on the page, not with the paper', () => {
        const d = draw('0 0 50 50 re f /B gs 0 0 90 90 re f', { resources: '/ExtGState << /B << /BM [/Unknown /Screen] >> >>' });
        expect(d.items).toHaveLength(1);
        expect((d.items[0] as Inner).group).toBe(true);
        expect((d.items[0] as Inner).drawing.items.map((i) => i.blend)).toEqual([undefined, 'screen']);
    });
    it('fills with tiles, in their own colors or the one they’re used with', () => {
        const tile = (paint: number) => ({
            num: 9 + paint,
            value: `<< /PatternType 1 /PaintType ${paint} /TilingType 1 /BBox [0 0 4 4] /XStep 5 /YStep 6 /Resources << >> >>`,
            stream: '1 0 0 rg 0 0 4 4 re f',
        });
        const resources = '/Pattern << /A 10 0 R /B 11 0 R >> /ColorSpace << /U [/Pattern /DeviceRGB] >>';
        const d = draw('/Pattern cs /A scn 0 0 200 100 re f /U cs 0 0 1 /B scn 0 0 200 100 re f', { resources, objects: [tile(1), tile(2)] });
        const fills = shapes(d).map((s) => (s.fill?.kind === 'pattern' ? [s.fill.drawing.view, color(s.fill.drawing.items[0])] : null));
        expect(fills).toEqual([
            [[0, 0, 5, 6], '#ff0000'],
            [[0, 0, 5, 6], '#0000ff'],
        ]);
    });
    it('has a shading’s colors along its line, and nothing past an end it doesn’t go on from', () => {
        const shading = '<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 200 0] /Extend [true false] /Function << /FunctionType 2 /Domain [0 1] /C0 [1 0 0] /C1 [0 0 1] /N 1 >> >>';
        const [s] = shapes(draw('/S sh', { resources: `/Shading << /S ${shading} >>` }));
        const fill = s.fill as Extract<Shape['fill'], { kind: 'gradient' }>;
        expect(fill).toMatchObject({ kind: 'gradient', shape: 'linear', from: [0, 0], to: [200, 0] });
        expect([fill.stops[0], fill.stops.find(([at]) => at === 0.5), ...fill.stops.slice(-2)]).toEqual([
            [0, '#ff0000'],
            [0.5, '#800080'],
            [1, '#0000ff'],
            [1, 'transparent'],
        ]);
    });
    it('works out a mesh’s colors pixel by pixel: a triangle, red, green and blue at its corners', () => {
        const at = (x: number, y: number, rgb: number[]) => [0, x, y, ...rgb];
        const mesh = {
            num: 10,
            value: '<< /ShadingType 4 /ColorSpace /DeviceRGB /BitsPerCoordinate 8 /BitsPerComponent 8 /BitsPerFlag 8 /Decode [0 255 0 255 0 1 0 1 0 1] >>',
            stream: Uint8Array.from([...at(0, 0, [255, 0, 0]), ...at(90, 0, [0, 255, 0]), ...at(0, 90, [0, 0, 255])]),
        };
        const d = draw('0 0 90 90 re W n /S sh', { resources: '/Shading << /S 10 0 R >>', objects: [mesh] });
        const p = d.pictures[0];
        const pixel = (x: number, y: number) => Array.from(p.rgba.subarray((Math.floor((y / 90) * p.height) * p.width + Math.floor((x / 90) * p.width)) * 4).subarray(0, 4));
        const [r, g, b, a] = pixel(30, 60);
        for (const v of [r, g, b]) expect(Math.abs(v - 85)).toBeLessThan(3);
        expect(a).toBe(255);
        expect(pixel(80, 10)[3]).toBe(0);
    });
    it('draws a picture through its soft mask, and a stencil in the color it’s used with', () => {
        const objects = [
            { num: 10, value: '<< /Subtype /Image /Width 2 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray /Decode [1 0] /SMask 11 0 R >>', stream: Uint8Array.of(0, 255) },
            { num: 11, value: '<< /Subtype /Image /Width 2 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray >>', stream: Uint8Array.of(255, 128) },
            { num: 12, value: '<< /Subtype /Image /ImageMask true /Width 2 /Height 1 /BitsPerComponent 1 >>', stream: Uint8Array.of(0x40) },
        ];
        const d = draw('q 20 0 0 10 5 5 cm /P Do Q 0 1 0 rg 20 0 0 10 50 5 cm /S Do', { resources: '/XObject << /P 10 0 R /S 12 0 R >>', objects });
        expect(d.pictures.map((p) => Array.from(p.rgba))).toEqual([
            [255, 255, 255, 255, 0, 0, 0, 128],
            [0, 255, 0, 255, 0, 255, 0, 0],
        ]);
        expect(d.items[0]).toMatchObject({ kind: 'picture', matrix: [20, 0, 0, 10, 5, 85] });
    });
    it('reads a picture written in the page itself, and goes on after it', () => {
        const d = draw('q 10 0 0 10 0 0 cm BI /W 2 /H 1 /BPC 8 /CS /RGB /F /AHx ID FF0000 0000FF > EI Q 0 0 5 5 re f');
        expect(Array.from(d.pictures[0].rgba)).toEqual([255, 0, 0, 255, 0, 0, 255, 255]);
        expect(d.items.map((i) => i.kind)).toEqual(['picture', 'shape']);
    });
    it('finds where a picture in the page ends: EI right after its data, or in its data', () => {
        const after = ' Q 0 0 5 5 re f';
        const kinds = (d: DrawingPreview) => d.items.map((i) => i.kind);
        // No whitespace before EI, as some writers leave it: by its size, and compressed.
        const glued = draw(`q 10 0 0 10 0 0 cm BI/W 8/H 2/BPC 1/D[1 0]/IM true ID \xf0\xffEI${after}`);
        expect(kinds(glued)).toEqual(['picture', 'shape']);
        expect(Array.from(glued.pictures[0].rgba).filter((_, i) => i % 4 === 3)).toEqual([255, 255, 255, 255, 0, 0, 0, 0, ...Array<number>(8).fill(255)]);
        const hex = draw(`q 10 0 0 10 0 0 cm BI /W 1 /H 1 /BPC 8 /CS /RGB /F /AHx ID FF0000>EI${after}`);
        expect(kinds(hex)).toEqual(['picture', 'shape']);
        expect(Array.from(hex.pictures[0].rgba)).toEqual([255, 0, 0, 255]);
        // Gray pixels that spell " EI q q q q q q q".
        const spelled = ' EI q q q q q q q';
        const inside = draw(`q 10 0 0 10 0 0 cm BI /W ${spelled.length} /H 1 /BPC 8 /CS /G ID ${spelled}\nEI${after}`);
        expect(kinds(inside)).toEqual(['picture', 'shape']);
        expect(Array.from(inside.pictures[0].rgba).filter((_, i) => i % 4 === 0)).toEqual([...latin1(spelled)]);
    });
    it('goes on after a picture in the page whose entries make no sense', () => {
        expect(draw('BI /W ] 5 ID \x01\x02\nEI 0 0 5 5 re f').items.map((i) => i.kind)).toEqual(['shape']);
    });
    it('leaves an empty box for a picture it can’t draw, and says why', () => {
        const objects = [{ num: 10, value: '<< /Subtype /Image /Width 2 /Height 1 /Filter /JPXDecode >>', stream: Uint8Array.of(0, 0, 0, 12) }];
        const d = draw('20 0 0 10 5 5 cm /P Do', { resources: '/XObject << /P 10 0 R >>', objects });
        expect(color(d.items[0])).toBe('#e4e7ec');
        expect(d.note).toMatch(/^On this page, .*JPEG 2000.*so an empty box stands for one\.$/);
    });
    it('draws JPEG 2000 pictures in the PDF’s color space, or their own, and through their own opacity when it says to', () => {
        const stream = encodeCodestream(2, 1, [[200, 100]], 0);
        const two = jp2(
            encodeCodestream(
                2,
                1,
                [
                    [200, 100],
                    [255, 51],
                ],
                0
            ),
            2,
            1,
            2,
            17,
            box('cdef', [0, 2, 0, 0, 0, 0, 0, 1, 0, 1, 0, 1, 0, 0])
        );
        const rgba = (more: string, data: Uint8Array) =>
            Array.from(
                draw('20 0 0 10 5 5 cm /P Do', {
                    resources: '/XObject << /P 10 0 R >>',
                    objects: [{ num: 10, value: `<< /Subtype /Image /Width 2 /Height 1 /Filter /JPXDecode ${more} >>`, stream: data }],
                }).pictures[0].rgba
            );
        expect(rgba('', stream)).toEqual([200, 200, 200, 255, 100, 100, 100, 255]);
        expect(rgba('/ColorSpace /DeviceGray /Decode [1 0]', stream)).toEqual([55, 55, 55, 255, 155, 155, 155, 255]);
        expect(rgba('/ColorSpace [/Indexed /DeviceRGB 1 <0102030A0B0C>]', encodeCodestream(2, 1, [[1, 0]], 0))).toEqual([10, 11, 12, 255, 1, 2, 3, 255]);
        expect(rgba('', two)).toEqual([200, 200, 200, 255, 100, 100, 100, 255]);
        expect(rgba('/SMaskInData 1', two)).toEqual([200, 200, 200, 255, 100, 100, 100, 51]);
    });
    it('draws JBIG2 pictures, with the segments they share', () => {
        const shared = Uint8Array.from(
            segment(
                1,
                0,
                0,
                symbols([
                    ['#.', '##'],
                    ['.#', '..'],
                ])
            )
        );
        const own = Uint8Array.from([...segment(2, 48, 1, pageInfo(2, 2)), ...segment(3, 6, 1, text([0], [2, 2], 2, 0, 0, 1), [1])]);
        const objects = [
            { num: 10, value: '<< /Subtype /Image /Width 2 /Height 2 /BitsPerComponent 1 /ColorSpace /DeviceGray /Filter /JBIG2Decode /DecodeParms << /JBIG2Globals 11 0 R >> >>', stream: own },
            { num: 11, value: '<< >>', stream: shared },
        ];
        const d = draw('20 0 0 10 5 5 cm /P Do', { resources: '/XObject << /P 10 0 R >>', objects });
        expect(Array.from(d.pictures[0].rgba).filter((_, i) => i % 4 === 0)).toEqual([0, 255, 0, 0]);
        expect(d.note).toBeFalsy();
    });
    it('leaves out layers that start hidden, whether marked in the page or on a form', () => {
        const objects = [
            { num: 10, value: '<< /Type /OCG /Name (Off) >>' },
            { num: 11, value: '<< /Type /OCG /Name (On) >>' },
            { num: 12, value: '<< /Subtype /Form /BBox [0 0 9 9] /OC 10 0 R >>', stream: '0 0 9 9 re f' },
            { num: 13, value: '<< /Type /OCMD /OCGs [10 0 R 11 0 R] /P /AllOn >>' },
        ];
        const d = draw('/OC /A BDC 1 0 0 rg 0 0 5 5 re f /OC /B BDC 0 0 6 6 re f EMC EMC /OC /B BDC 0 1 0 rg 0 0 7 7 re f EMC /OC /C BDC 0 0 8 8 re f EMC /X Do', {
            catalog: '/OCProperties << /OCGs [10 0 R 11 0 R] /D << /OFF [10 0 R] >> >>',
            resources: '/Properties << /A 10 0 R /B 11 0 R /C 13 0 R >> /XObject << /X 12 0 R >>',
            objects,
        });
        expect(d.items.map(color)).toEqual(['#00ff00']);
    });
    it('draws what annotations look like, stretched to their place, but not hidden ones', () => {
        const look = { num: 10, value: '<< /Subtype /Form /BBox [0 0 10 10] >>', stream: '0 0 10 10 re f' };
        const annot = (more: string) => `<< /Type /Annot /Subtype /Stamp /Rect [100 50 140 70] /AP << /N 10 0 R >> ${more} >>`;
        const d = draw('', { page: `/Annots [${annot('')} ${annot('/F 2')} ${annot('/F 32')}]`, objects: [look] });
        expect(shapes(d).map((s) => s.path)).toEqual(['M100 50L140 50L140 30L100 30Z']);
    });
    it('stops at a page made to take forever, and says so', () => {
        // Each form draws the next fifty times.
        const objects = Array.from({ length: 10 }, (_, i) => ({
            num: 10 + i,
            value: `<< /Subtype /Form /BBox [0 0 9 9] /Resources << /XObject << /X ${11 + i} 0 R >> >> >>`,
            stream: i < 9 ? '/X Do '.repeat(50) : '0 0 9 9 re f',
        }));
        const d = draw('/X Do', { resources: '/XObject << /X 10 0 R >>', objects });
        expect(d.note).toMatch(/more to draw than any real page/);
        // A small program for every pixel, over and over.
        const heavy = { num: 10, value: '<< /FunctionType 4 /Domain [0 200 0 200] /Range [0 1 0 1 0 1] >>', stream: `{ ${'dup sin pop '.repeat(3000)} 0 }` };
        const shading = '/Shading << /S << /ShadingType 1 /ColorSpace /DeviceRGB /Domain [0 200 0 200] /Function 10 0 R >> >>';
        expect(draw('/S sh '.repeat(50), { resources: shading, objects: [heavy] }).note).toMatch(/more than the app draws/);
    }, 30_000);
    it('lists the pages by their first words', () => {
        const objects = [{ num: 10, value: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>' }];
        const p = pages(document('BT /F 10 Tf (Hello   there) Tj ET', { resources: '/Font << /F 10 0 R >>', objects }));
        expect(p.of).toBe('page');
        expect(p.slides).toEqual([{ title: 'Hello there' }]);
    });
});
