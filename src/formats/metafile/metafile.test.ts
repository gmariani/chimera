import { describe, expect, it } from 'vitest';
import type { DrawingItem, DrawingPreview, Field, Parsed } from '../../core/types';
import { allFields, expectTiled, fieldAt, says } from '../../testing/fields.test-util';
import {
    chars,
    emfFile,
    emfFont,
    emfPicture,
    emfPlusPicture,
    emfRecord,
    emfText,
    f32,
    i16,
    i32,
    PLUS,
    plusComment,
    plusHeader,
    plusRecord,
    wmfFile,
    wmfFont,
    wmfPicture,
    wmfRecord,
} from '../../testing/metafiles';
import emf from './emf';
import { sniffEmf, sniffWmf } from './sniff';
import { symbolText } from './symbols';
import wmf from './wmf';

const read = (data: Uint8Array): Parsed => (sniffWmf(data) ? wmf : emf).parse(data, { name: null, names: [] });
const drawingOf = (p: Parsed): DrawingPreview => {
    const shown = p.preview?.kind === 'stack' ? p.preview.items[0].preview : p.preview;
    if (shown?.kind !== 'drawing') throw new Error('Nothing drawn');
    return shown;
};
const items = (data: Uint8Array) => drawingOf(read(data)).items;
type Shape = Extract<DrawingItem, { kind: 'shape' }>;
type Text = Extract<DrawingItem, { kind: 'text' }>;
const shapes = (data: Uint8Array) => items(data).filter((i): i is Shape => i.kind === 'shape');
const texts = (data: Uint8Array) => items(data).filter((i): i is Text => i.kind === 'text');
/** The numbers of a path, rounded. */
const points = (path: string) => (path.match(/-?[\d.]+(?:e-?\d+)?/g) ?? []).map((v) => Math.round(Number(v)));
const termed = (fields: Field[], term: string) => allFields(fields).filter((f) => f.term === term);

/** A WMF whose window is 100 × 100. */
const small = (...records: number[][]) => wmfFile([wmfRecord(0x0103, i16(8)), wmfRecord(0x020b, i16(0, 0)), wmfRecord(0x020c, i16(100, 100)), ...records]);
const brush = (r: number, g: number, b: number, style = 0, hatch = 0) => wmfRecord(0x02fc, [...i16(style), r, g, b, 0, ...i16(hatch)]);
const select = (i: number) => wmfRecord(0x012d, i16(i));
const box = wmfRecord(0x041b, i16(60, 50, 20, 10));
const plus = (...records: number[][]) => emfFile([plusComment([plusHeader(), ...records, plusRecord(2, 0)])]);
const object = (id: number, type: number, data: number[]) => plusRecord(8, (type << 8) | id, [...i32(PLUS), ...data]);

describe('Windows metafiles', () => {
    it('reads its samples whole, every byte named', () => {
        for (const make of [wmfPicture, emfPicture, emfPlusPicture]) {
            const data = make();
            const p = read(data);
            expect(p.warnings).toEqual([]);
            expect(p.end).toBe(data.length);
            expectTiled(p.fields, 0, data.length);
            for (const f of allFields(p.fields)) expect(f.note, f.name).toBeTruthy();
            expect(drawingOf(p).note).toBeUndefined();
        }
    });
    it('tells one by its header, and nothing else', () => {
        expect([sniffWmf(wmfPicture()), sniffWmf(small()), sniffEmf(emfPicture())]).toEqual([true, true, true]);
        expect([sniffEmf(wmfPicture()), sniffWmf(emfPicture()), sniffWmf(new Uint8Array(100)), sniffEmf(new Uint8Array(100))]).toEqual([false, false, false, false]);
        expect(() => wmf.parse(new Uint8Array(100), { name: null, names: [] })).toThrow(/isn’t a Windows metafile/);
        expect(() => emf.parse(new Uint8Array(100), { name: null, names: [] })).toThrow(/isn’t an enhanced metafile/);
    });
});

describe('WMF', () => {
    it('is as big as its placeable header says', () => {
        // 4,320 × 2,880 units at 1,440 to the inch: 3 × 2 inches.
        const p = read(wmfPicture());
        expect(drawingOf(p)).toMatchObject({ width: 288, height: 192 });
        expect(p.summary).toContainEqual(['Size', '3 × 2 in']);
        expect(says(fieldAt(p.fields, 'Placeable header'))).toMatchObject({ 'Units per inch': '1,440' });
    });
    it('draws with the pen and brush selected, bounded by the window', () => {
        const data = small(brush(255, 0, 0), wmfRecord(0x02fa, [...i16(0, 4, 0), 0, 0, 255, 0]), select(0), select(1), box);
        const { view } = drawingOf(read(data));
        const drawn = shapes(data);
        const filled = drawn.find((s) => s.fill)!;
        expect(filled.fill).toEqual({ kind: 'color', color: '#ff0000' });
        expect(drawn.find((s) => s.stroke)!.stroke!.paint).toEqual({ kind: 'color', color: '#0000ff' });
        // From 10, 20 to 50, 60 of a window 100 units each way.
        const [xs, ys] = [0, 1].map((k) => points(filled.path).filter((_, i) => i % 2 === k));
        expect([(Math.min(...xs) - view[0]) / view[2], (Math.min(...ys) - view[1]) / view[3]].map((v) => Math.round(v * 10))).toEqual([1, 2]);
        expect(read(data).fields.map((f) => f.value)).toContain('Object 0: a brush, #ff0000');
    });
    it('gives an object the lowest number that’s free', () => {
        const data = small(brush(255, 0, 0), brush(0, 255, 0), wmfRecord(0x01f0, i16(0)), brush(0, 0, 255), select(0), box);
        expect(shapes(data).find((s) => s.fill)!.fill).toEqual({ kind: 'color', color: '#0000ff' });
    });
    it('fills with a one-bit pattern in the text and background colors', () => {
        const rows = Array.from({ length: 8 }, (_, y) => i32(y % 2 ? 0 : 0xff)).flat();
        const dib = [...i32(40, 8, 8), ...i16(1, 1), ...i32(0, 32, 0, 0, 0, 0), ...i32(0, 0xffffff), ...rows];
        const data = small(wmfRecord(0x0142, [...i16(3, 0), ...dib]), select(0), wmfRecord(0x0209, [10, 20, 30, 0]), wmfRecord(0x0201, [200, 210, 220, 0]), box);
        const { pictures } = drawingOf(read(data));
        // The bottom row is first: its bits are 1, the background's color.
        const row = (y: number) => Array.from(pictures[0].rgba.subarray(y * 32, y * 32 + 3));
        expect([row(7), row(6)]).toEqual([
            [200, 210, 220],
            [10, 20, 30],
        ]);
        expect(read(data).fields.map((f) => f.value)).toContain('Object 0: a patterned brush');
    });
    it('reads text in its font’s character set, and symbol fonts’ as what they show', () => {
        const say = (charset: number, face: string, bytes: number[]) =>
            texts(small(wmfFont(-10, face, { charset }), select(0), wmfRecord(0x0521, [...i16(bytes.length), ...(bytes.length % 2 ? [...bytes, 0] : bytes), ...i16(50, 10)])))[0].text;
        expect(say(204, 'Arial', [0xcf, 0xf0, 0xe8])).toBe('При');
        expect(say(128, 'MS Gothic', [0x93, 0xfa, 0x96, 0x7b])).toBe('日本');
        expect(say(2, 'Symbol', [0x61, 0xe6, 0xf6])).toBe('α⎛⎞');
        expect(say(2, 'Wingdings', [0x6e, 0xd8])).toBe('■➢');
        // Codes Windows moved to its private area, and a font it knows nothing of.
        expect([symbolText('\uf0b7', 'Symbol'), symbolText('\uf041', 'Arial')]).toEqual(['•', '\uf041']);
    });
    it('names a font in its own language', () => {
        const data = small(wmfFont(-10, '\x82\x6c\x82\x72', { charset: 128 }));
        expect(termed(read(data).fields, 'Facename')[0].value).toBe('ＭＳ');
    });
    it('puts text where the last ended when it’s told to', () => {
        const out = (s: string, x: number) => wmfRecord(0x0521, [...i16(s.length), ...chars(s), ...i16(50, x)]);
        const flowing = texts(small(wmfRecord(0x012e, i16(1)), wmfRecord(0x0214, i16(5, 5)), out('ab', 0), out('cd', 0)));
        expect(flowing.map((t) => !!t.follows)).toEqual([false, true]);
    });
    it('puts the EMF in its comments back together', () => {
        const whole = Array.from(emfPicture());
        const cut = 200;
        const piece = (part: number[], left: number, count: number) =>
            wmfRecord(0x0626, [...i16(15, 34 + part.length), ...i32(0x43464d57, 1, 0x10000), ...i16(0), ...i32(0, count, part.length, left, whole.length), ...part]);
        const build = (...pieces: number[][]) => small(...pieces, brush(255, 0, 0), select(0), box);
        const p = read(build(piece(whole.slice(0, cut), whole.length - cut, 2), piece(whole.slice(cut), 0, 2)));
        expect(Array.from(p.entries![0].data)).toEqual(whole);
        expect(p.warnings).toEqual([]);
        expect(read(build(piece(whole.slice(0, cut), whole.length - cut, 2))).warnings!.join()).toMatch(/its pieces come to 200 bytes/);
    });
    it('says a picture that runs code is one', () => {
        const p = read(small(wmfRecord(0x0626, [...i16(9, 4), 0xcc, 0xcc, 0xcc, 0xcc])));
        expect(p.alerts!.join()).toMatch(/SETABORTPROC.*CVE-2005-4560/);
    });
    it('warns of what doesn’t fit', () => {
        const warned = (data: Uint8Array) => read(data).warnings!.join();
        const checksum = wmfPicture();
        checksum[20] ^= 1;
        expect(warned(checksum)).toMatch(/placeable header’s checksum/);
        expect(warned(small(select(5)))).toMatch(/selects object 5, which hasn’t been made/);
        expect(warned(small(wmfRecord(0x0777)))).toMatch(/1 record has a function no version of Windows defines/);
        expect(warned(small(wmfRecord(0x041b, i16(1))))).toMatch(/1 record is too short for what it has to say/);
        expect(warned(small(box).slice(0, -6))).toMatch(/no end record/);
        expect(warned(small([...i32(1), ...i16(0x041b)]))).toMatch(/says it’s 2 bytes, less than its own size/);
        expect(warned(small([...i32(5000), ...i16(0x041b)]))).toMatch(/but only .* are left/);
        expect(warned(small(wmfRecord(0x0a32, i16(0, 0, -1, 0))))).toMatch(/length is less than nothing/);
        const size = small(box);
        size[6 + 1] = 9;
        expect(warned(size)).toMatch(/header says the metafile is/);
    });
});

describe('EMF', () => {
    it('is as big as its frame says', () => {
        const p = read(emfPicture());
        const { width, height, view } = drawingOf(p);
        expect([width, height]).toEqual([320, 200]);
        expect(view.map(Math.round)).toEqual([0, 0, 320, 200]);
    });
    it('draws a path’s curves as one line', () => {
        const curve = shapes(emfPicture()).find((s) => s.path.includes('C'))!;
        expect(points(curve.path)).toEqual([20, 150, 80, 40, 120, 160, 160, 90, 200, 20, 240, 60, 300, 30]);
        expect(curve.stroke).toMatchObject({ width: 3, paint: { color: '#ffffff' } });
    });
    it('places text by the spacing it’s given', () => {
        const [t] = texts(emfPicture());
        expect([t.text, t.weight, t.face]).toEqual(['Bars and a curve', 700, 'Arial']);
        expect(t.places!.slice(0, 4).map(Math.round)).toEqual([0, 11, 22, 33]);
    });
    it('turns and moves what’s drawn by its transforms, and gives them back', () => {
        const rect = emfRecord(43, i32(0, 0, 10, 10));
        const turned = emfRecord(35, f32(0, 1, -1, 0, 100, 50));
        const drawn = shapes(emfFile([emfRecord(33), turned, rect, emfRecord(34, i32(-1)), rect])).filter((s) => s.fill);
        const spans = drawn.map((s) => {
            const p = points(s.path);
            return [Math.min(...p.filter((_, i) => !(i % 2))), Math.min(...p.filter((_, i) => i % 2))];
        });
        expect(spans[0][0]).toBeGreaterThanOrEqual(89);
        expect(spans[0][1]).toBe(50);
        expect(spans[1]).toEqual([0, 0]);
    });
    it('cuts what’s drawn to its clipping region', () => {
        const data = emfFile([emfRecord(30, i32(10, 10, 50, 50)), emfRecord(43, i32(0, 0, 100, 100))]);
        const { items: drawn, clips } = drawingOf(read(data));
        expect(points(clips[drawn[0].clip!].path)).toEqual(expect.arrayContaining([10, 50]));
    });
    it('warns of what doesn’t fit', () => {
        const warned = (data: Uint8Array) => read(data).warnings!.join();
        const rect = emfRecord(43, i32(0, 0, 10, 10));
        const changed = (at: number, v: number) => {
            const data = emfFile([rect]);
            data[at] += v;
            return data;
        };
        expect(warned(changed(48, 4))).toMatch(/header says the metafile is/);
        expect(warned(changed(52, 4))).toMatch(/header says it has 7 records, but it has 3/);
        // The end record left out of the count, as some programs do.
        expect(warned(changed(52, -1))).toBe('');
        expect(warned(emfFile([emfRecord(37, i32(3))]))).toMatch(/selects object 3, which hasn’t been made/);
        expect(warned(emfFile([emfRecord(250)]))).toMatch(/type no version of Windows defines/);
        expect(warned(emfFile([emfRecord(43, i32(0))]))).toMatch(/too short/);
        expect(warned(emfFile([rect]).slice(0, -20))).toMatch(/no end record/);
        expect(warned(emfFile([i32(43, 4)]))).toMatch(/less than its own type and size/);
        expect(warned(emfFile([i32(43, 4000)]))).toMatch(/but only .* are left/);
        const text = emfText(0, 0, 'abc', 5);
        text[8 + 16 + 12 + 12] = 0xff;
        text[8 + 16 + 12 + 13] = 0xff;
        expect(warned(emfFile([emfFont(1, -10, 'Arial'), text]))).toMatch(/outside it/);
    });
});

describe('EMF+', () => {
    const fill = (color: number, x: number) => plusRecord(0x0e, 0x8000, [...i32(color), ...f32(x, 0, 10, 10)]);
    it('is drawn instead of the Windows records beside it, but for those between', () => {
        const rect = (x: number) => emfRecord(43, i32(x, 0, x + 10, 10));
        const data = emfFile([plusComment([plusHeader(true), fill(0xff112233, 0)]), rect(100), plusComment([plusRecord(4, 0)]), rect(200), plusComment([fill(0xff445566, 50), plusRecord(2, 0)])]);
        const p = read(data);
        expect(p.warnings).toEqual([]);
        const starts = shapes(data).map((s) => Math.min(...points(s.path).filter((_, i) => !(i % 2))));
        expect([...new Set(starts)]).toEqual([0, 200, 50]);
        expect(p.title).toBe('Enhanced metafile (EMF and EMF+)');
    });
    it('draws see-through colors, gradients and a metafile inside it', () => {
        const drawn = items(emfPlusPicture());
        const fills = drawn.filter((i): i is Shape => i.kind === 'shape').map((s) => s.fill);
        expect(fills[0]).toMatchObject({ kind: 'gradient' });
        expect(fills[1]).toEqual({ kind: 'color', color: '#d1495b80' });
        const inside = drawn.find((i) => i.kind === 'drawing')!;
        expect(inside).toMatchObject({ drawing: { width: 288, height: 192 } });
        expect(inside.matrix.map(Math.round)).toEqual([126, 0, 0, 84, 180, 30]);
    });
    it('puts an object split over several records back together', () => {
        const path = [...i32(PLUS, 3, 0), ...f32(0, 0, 30, 0, 30, 40), 0, 1, 0x81, 0];
        const split = (cut: number[]) => cut.map((at, i) => plusRecord(8, 0x8300, [...i32(path.length), ...path.slice(at, cut[i + 1])]));
        const draw = plusRecord(0x14, 0x8000, i32(0xff00ff00));
        const whole = shapes(plus(plusRecord(8, 0x300, path), draw))[0].path;
        expect(points(whole)).toEqual([0, 0, 30, 0, 30, 40]);
        expect(shapes(plus(...split([0, 16]), draw))[0].path).toBe(whole);
        expect(read(plus(split([0, 16])[0], draw)).warnings!.join()).toMatch(/split over several records/);
    });
    it('warns of what doesn’t fit', () => {
        const warned = (data: Uint8Array) => read(data).warnings!.join();
        expect(warned(plus(plusRecord(0x14, 0x8007, i32(0xff00ff00))))).toMatch(/uses object 7, which hasn’t been made/);
        expect(warned(plus(plusRecord(0x0e, 0x8000, i32(1))))).toMatch(/too short/);
        expect(warned(plus([...i16(0x400e, 0), ...i32(4, 0)]))).toMatch(/less than its own header/);
        expect(warned(plus([...i16(0x400e, 0), ...i32(4000, 0)]))).toMatch(/doesn’t fit in its comment/);
    });
    it('stops at metafiles inside metafiles inside metafiles', () => {
        const around = (data: Uint8Array) => plus(object(1, 5, [...i32(2, 3, data.length), ...data]), plusRecord(0x1a, 1, [...i32(0, 2), ...f32(0, 0, 320, 200), ...f32(0, 0, 320, 200)]));
        let data = emfPicture();
        for (let i = 0; i < 3; i++) data = around(data);
        let deep = 0;
        for (let d: DrawingPreview | undefined = drawingOf(read(data)); d; deep++) d = d.items.find((i) => i.kind === 'drawing')?.drawing;
        expect(deep).toBe(4);
        // One more, and the innermost isn’t drawn: there’s nothing left to see.
        expect(read(around(data)).preview).toBeUndefined();
    });
});

describe('a metafile made to be slow', () => {
    it('is read in a moment, and says what’s left out', () => {
        const rect = emfRecord(43, i32(0, 0, 10, 10));
        const p = read(emfFile(Array.from({ length: 60_000 }, () => rect)));
        const count = (fields: Field[]): number => fields.reduce((a, f) => a + 1 + count(f.children ?? []), 0);
        expect(count(p.fields)).toBeLessThan(60_000);
        expect(p.warnings).toEqual([]);
        expectTiled(p.fields, 0, p.end!);
    });
});
