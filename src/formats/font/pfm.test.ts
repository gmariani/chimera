import { describe, expect, it } from 'vitest';
import type { Parsed, Preview, TableRow } from '../../core/types';
import { allFields, expectTiled, fieldAt, says } from '../../testing/fields.test-util';
import { fontMetrics, windowsFontMetrics } from '../../testing/samples';
import { detect } from '../index';
import afm from './afm';
import pfm from './pfm';

const parse = (data: Uint8Array) => pfm.parse(data, { name: 'font.pfm', names: [] }) as Parsed;
const items = (p: Preview | undefined) => (p?.kind === 'stack' ? p.items : p ? [{ title: 'Characters', preview: p }] : []);
const rows = (r: Parsed, title: string): TableRow[] => items(r.preview).flatMap((i) => (i.preview.kind === 'table' && i.title.startsWith(title) ? i.preview.rows : []));

describe('Windows’ printer font metrics', () => {
    it('reads the sample, every byte in a field', () => {
        const data = windowsFontMetrics();
        const r = parse(data);
        // (It's told by its bytes: the name isn't given.)
        expect(detect(data, null)?.id).toBe('pfm');
        expect(r.warnings).toEqual([]);
        expectTiled(r.fields, 0, data.length);
        expect(r.summary).toContainEqual(['PostScript name', 'ChimeraSample']);
        expect(says(fieldAt(r.fields, 'Header'))).toMatchObject({
            Version: '1.0',
            'Kind of font': 'Outlines, in the printer',
            'Last character': '255 (“ÿ”)',
            'Shown for what it doesn’t have': '79 after the first: “o”',
            'Character between words': '0 after the first: space',
        });
        expect(says(fieldAt(r.fields, 'Finer measurements'))).toMatchObject({ 'Size it’s called': '12 points', 'Size the widths are for': '1,000 dots, 240 points', 'Capital height': '700' });
    });

    it('has the widths, pairs and track the font’s .afm has', () => {
        const mine = parse(windowsFontMetrics());
        const theirs = afm.parse(fontMetrics(), { name: 'font.afm', names: [] }) as Parsed;
        const widths = new Map(rows(mine, 'Characters').map((x) => [x.cells.code, x.cells.width]));
        for (const x of rows(theirs, 'Characters').filter((c) => c.cells.code)) expect([x.cells.name, widths.get(x.cells.code)]).toEqual([x.cells.name, x.cells.width]);
        expect(rows(mine, 'Kerning').map((x) => [x.cells.pair, x.cells.by])).toEqual(rows(theirs, 'Kerning').map((x) => [x.cells.pair, x.cells.x]));
        expect(rows(mine, 'Track').map((x) => x.cells)).toEqual(rows(theirs, 'Track').map((x) => x.cells));
    });

    it('reads what fonts for HP’s printers have: widths in dots, and the command that chooses the font', () => {
        const data = windowsFontMetrics({ dots: true, pcl: true });
        const r = parse(data);
        expect(detect(data, null)?.id).toBe('pfm');
        expect(r.warnings).toEqual([]);
        expect(fieldAt(r.fields, 'Driver’s own part').value).toBe('Chosen with “Esc (s3T”');
        expect(rows(r, 'Characters')[0].cells).toMatchObject({ code: '32', width: '250', dots: '13' });
        expectTiled(r.fields, 0, data.length);
    });

    it('takes a spare zero after the widths that the size leaves out', () => {
        // As House Industries' files have it, with no pairs or tracks after.
        const data = windowsFontMetrics({
            edit: (_, v, at) => {
                v.setUint32(2, at.pairs, true);
                v.setUint32(at.extension + 14, 0, true);
                v.setUint32(at.extension + 18, 0, true);
                v.setUint32(at.metrics + 48, 0, true);
                v.setUint16(at.pairs, 0, true);
            },
        }).subarray(0, -20);
        const r = parse(data);
        expect(r.warnings).toEqual([]);
        expect(allFields(r.fields).some((f) => f.name === 'Spare')).toBe(true);
        expect(r.end).toBe(data.length);
        expectTiled(r.fields, 0, data.length);
    });
});

describe('what printer font metrics get wrong', () => {
    it.each<[string, Parameters<typeof windowsFontMetrics>[0], RegExp]>([
        ['a size that’s too big', { edit: (_, v) => v.setUint32(2, 5000, true) }, /says it’s 5,000 bytes.*its end is missing/],
        ['a size that’s too small', { edit: (_, v) => v.setUint32(2, 200, true) }, /says it’s 200 bytes, but what it holds goes on/],
        ['widths past the end', { edit: (_, v, at) => v.setUint32(at.extension + 6, 60_000, true) }, /widths should be at byte 60,000, past the end/],
        ['a name past the end', { edit: (_, v) => v.setUint32(105, 60_000, true) }, /font’s name should be at byte 60,000/],
        ['parts that overlap', { edit: (_, v, at) => v.setUint32(at.extension + 14, at.extents + 2, true) }, /kerning pairs and its widths overlap/],
        ['more pairs than fit', { edit: (_, v, at) => v.setUint16(at.pairs, 9000, true) }, /says it has 9,000 kerning pairs, but only \d+ fit/],
        ['two counts of pairs', { edit: (_, v, at) => v.setUint16(at.metrics + 48, 7, true) }, /counts 2 kerning pairs where they start, but 7/],
        ['two counts of tracks', { edit: (_, v, at) => v.setUint16(at.metrics + 50, 0, true) }, /counts 1 track where they start, but 0/],
        ['something in the reserved number', { edit: (_, v, at) => v.setUint32(at.extension + 26, 1, true) }, /must be 0/],
        ['no font name', { edit: (_, v) => v.setUint32(105, 0, true) }, /doesn’t name the font/],
        ['no widths', { edit: (_, v, at) => v.setUint32(at.extension + 6, 0, true) }, /no widths for its characters/],
    ])('warns about %s', (_, options, message) => {
        const r = parse(windowsFontMetrics(options));
        expect(r.warnings.join('\n')).toMatch(message);
        expectTiled(r.fields, 0, r.end!);
    });

    it('warns when it’s cut short, and refuses what isn’t one', () => {
        expect(parse(windowsFontMetrics().subarray(0, 400)).warnings.join()).toMatch(/cut short/);
        expect(() => parse(new Uint8Array(200))).toThrow(/don’t start with version 1.0/);
        expect(() => parse(windowsFontMetrics().subarray(0, 100))).toThrow(/too short/);
        expect(() => parse(windowsFontMetrics({ edit: (d) => d.fill(9, 117, 119) }))).toThrow(/second part isn’t where the first one ends/);
        expect(() => parse(windowsFontMetrics({ edit: (d) => (d[96] = 3) }))).toThrow(/last character comes before/);
    });
});
