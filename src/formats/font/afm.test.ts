import { describe, expect, it } from 'vitest';
import type { Parsed, Preview, TableRow } from '../../core/types';
import { allFields, expectTiled } from '../../testing/fields.test-util';
import { fontMetrics, type1Font } from '../../testing/samples';
import { detect } from '../index';
import afm from './afm';
import type1 from './type1-file';

const parse = (data: Uint8Array) => afm.parse(data, { name: 'font.afm', names: [] }) as Parsed;
const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const items = (p: Preview | undefined) => (p?.kind === 'stack' ? p.items : p ? [{ title: '', preview: p }] : []);
const rows = (r: Parsed, title = ''): TableRow[] => items(r.preview).flatMap((i) => (i.preview.kind === 'table' && i.title.startsWith(title) ? i.preview.rows : []));
const named = (r: Parsed, name: string) => allFields(r.fields).find((f) => f.name === name);

// From the specification's examples (sections 11.1 to 11.5), cut to what's shown there.
const TIMES = `StartFontMetrics 3.0
FontName Times-Roman
FontBBox -170 -223 1024 896
EncodingScheme AdobeStandardEncoding
StartCharMetrics 5
C 102 ; WX 333 ; N f ; B 20 0 383 682 ; L i fi ; L l fl ;
C 105 ; WX 278 ; N i ; B 22 0 259 682 ;
C 108 ; WX 278 ; N l ; B 19 0 257 682 ;
C 174 ; WX 556 ; N fi ; B 31 0 521 678 ;
C 175 ; WX 556 ; N fl ; B 32 0 521 678 ;
EndCharMetrics
StartKernData
StartTrackKern 3
Comment Light kerning
TrackKern -1 14 0 72 -1.89
Comment Medium kerning
TrackKern -2 8 0 72 -3.2
Comment Tight kerning
TrackKern -3 6 -.1 72 -3.78
EndTrackKern
EndKernData
EndFontMetrics
`;
const MYRIAD = `StartMasterFontMetrics 4.0
FontName MyriadMM
FontBBox -55.16 -250.00 1143.86 834.91
Masters 2
Axes 1
WeightVector [0.17 0.83 ]
BlendAxisTypes [/Weight ]
StartAxis
AxisLabel Weight
AxisType Weight
EndAxis
StartMaster
FontName MyriadMM-LightCn
WeightVector [1 0 ]
EndMaster
StartMaster
FontName MyriadMM-BlackCn
WeightVector [0 1 ]
EndMaster
StartPrimaryFonts 1
PC 215 300 ; PL (LT) (CN) ; PN (Light Condensed) ;
EndPrimaryFonts
EndMasterFontMetrics
`;
const RYUMIN = `StartCompFontMetrics 3.0
MetricsSets 1
FontName Ryumin-Light-V
IsBaseFont false
FontBBox -500 -1185 500 23
MappingScheme 2
StartDirection 1
ItalicAngle 0
CharWidth 0 -1000
EndDirection
Descendents 256
StartDescendent <2100> <21FF>
FontName Ryumin-Light.r21v
IsBaseFont true
EndDescendent
EndCompFontMetrics
`;

describe('font metrics', () => {
    it('reads the sample, every byte in a field', () => {
        const data = fontMetrics();
        const r = parse(data);
        expect(detect(data, 'font.afm')?.id).toBe('afm');
        expect(r.warnings).toEqual([]);
        expectTiled(r.fields, 0, data.length);
        expect(rows(r, 'Kerning pairs').map((x) => x.cells)).toEqual([
            { first: 'A', second: 'o', pair: 'Ao', x: '-25' },
            { first: 'o', second: 'A', pair: 'oA', x: '-25' },
        ]);
        expect(rows(r, 'Accented')[0].cells.parts).toBe('A; acute, 180 right');
    });

    it('has the widths the font itself has', () => {
        const font = type1.parse(type1Font(), { name: 'font.pfb', names: [] }) as Parsed;
        const widths = new Map(items(font.preview).flatMap((i) => (i.preview.kind === 'table' ? i.preview.rows : [])).map((x) => [x.cells.name, x.cells.width])); // prettier-ignore
        const mine = rows(parse(fontMetrics()), 'Characters');
        expect(mine).toHaveLength(6);
        for (const x of mine) expect([x.cells.name, x.cells.width]).toEqual([x.cells.name, widths.get(x.cells.name)]);
    });

    it('reads the specification’s example of a font', () => {
        const r = parse(ascii(TIMES));
        expect(r.warnings).toEqual([]);
        expectTiled(r.fields, 0, TIMES.length);
        expect(rows(r, 'Characters')[0].cells).toMatchObject({ name: 'f', code: '102', width: '333', left: '20', top: '682', ligatures: 'i, as fi; l, as fl' });
        expect(named(r, 'Track -3')?.value).toBe('At 6 points, 0.1 points closer; at 72 points, 3.78 points closer');
        expect(named(r, 'Ligature')?.raw).toBe('L i fi');
    });

    it('reads the specification’s example of a multiple master font', () => {
        const r = parse(ascii(MYRIAD));
        expect(r.warnings).toEqual([]);
        expectTiled(r.fields, 0, MYRIAD.length);
        expect(r.title).toMatch(/multiple master/);
        expect(r.summary).toContainEqual(['Font', 'MyriadMM']);
        expect(rows(r).map((x) => [x.group, x.cells.name])).toEqual([['Axis', 'Weight'], ['Design', 'MyriadMM-LightCn'], ['Design', 'MyriadMM-BlackCn']]); // prettier-ignore
        expect(named(r, 'Ready-made font')?.value).toBe('Light Condensed');
    });

    it('reads the specification’s example of a composite font, and its characters by hexadecimal codes', () => {
        const r = parse(ascii(RYUMIN));
        expect(r.warnings).toEqual([]);
        expectTiled(r.fields, 0, RYUMIN.length);
        expect(rows(r)[0].cells).toEqual({ name: 'Ryumin-Light.r21v', says: '<2100> <21FF>' });
        const chars = 'StartFontMetrics 3.0\nFontName R\nFontBBox 0 0 1 1\nStartCharMetrics 1\nCH <2122> ; W0X 1000 ; B 80 -75 329 170 ;\nEndCharMetrics\nEndFontMetrics\n';
        expect(rows(parse(ascii(chars)))[0].cells).toMatchObject({ code: '2122', width: '1,000' });
    });

    it('takes Mac line ends, blank lines, a DOS end mark and its maker’s own keys as they come', () => {
        const text = TIMES.replace('FontName', '\n  \nmyKey 5\nFontName').replace(/\n/g, '\r') + '\x1a';
        const r = parse(ascii(text));
        expect(r.warnings).toEqual([]);
        expectTiled(r.fields, 0, text.length);
        expect(named(r, '“myKey”')?.value).toBe('5');
        expect(named(r, 'End-of-file mark')).toBeDefined();
    });
});

describe('what font metrics get wrong', () => {
    it.each<[string, Uint8Array, RegExp]>([
        ['its end missing', ascii(TIMES.slice(0, TIMES.indexOf('EndFontMetrics'))), /no “EndFontMetrics” line/],
        ['a section that never ends', ascii(TIMES.replace('EndKernData\n', '')), /kerning section has no “EndKernData” line/],
        ['a wrong count', ascii(TIMES.replace('StartCharMetrics 5', 'StartCharMetrics 7')), /says it has 7 characters, but has 5/],
        ['no count', ascii(TIMES.replace('StartCharMetrics 5', 'StartCharMetrics')), /characters section doesn’t say how many lines/],
        ['no bounds', ascii(TIMES.replace(/FontBBox.*\n/, '')), /doesn’t give the font’s bounds \(FontBBox\)/],
        ['a width that isn’t a number', ascii(TIMES.replace('WX 333', 'WX wide')), /A line doesn’t say what its key should: “C 102 ; WX wide/],
        ['a section’s end with no start', ascii(TIMES.replace('EndFontMetrics', 'EndAxis\nEndFontMetrics')), /“EndAxis”/],
        ['a ligature it has no width for', ascii(TIMES.replace('L l fl', 'L l ffl')), /ligatures name 1 character it has no width for: “ffl”/],
        ['a kerning pair it has no width for', fontMetrics((s) => s.replace('KPX A o', 'KPX A V')), /kerning pairs name 1 character it has no width for: “V”/],
        ['two widths for one character', ascii(TIMES.replace('C 105 ; WX 278 ; N i', 'C 105 ; WX 278 ; N l').replace('N l ; B 19', 'N l ; B 19').replace('C 108 ; WX 278', 'C 108 ; WX 300')), /gives 1 character two different widths: “l”/], // prettier-ignore
        ['codes that aren’t the encoding’s', ascii(TIMES.replace('C 174', 'C 222')), /says its codes are Adobe’s standard encoding, but 1 character has another: “fi” has 222/],
        ['a code twice', ascii(TIMES.replace('EncodingScheme AdobeStandardEncoding\n', '').replace('C 108', 'C 105')), /1 code to more than one character: “105”/],
    ])('warns about %s', (_, data, message) => {
        const r = parse(data);
        expect(r.warnings.join('\n')).toMatch(message);
        expectTiled(r.fields, 0, r.end ?? data.length);
    });

    it('refuses other text', () => {
        expect(() => parse(ascii('FontName Times\n'))).toThrow(/don’t start with “StartFontMetrics”/);
    });
});
