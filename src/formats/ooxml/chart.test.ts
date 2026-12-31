import { describe, expect, it } from 'vitest';
import type { DrawingItem, DrawingPreview, DrawingWords, Parsed, SlidesPreview } from '../../core/types';
import type { XmlNode } from '../../core/xml';
import {
    cellRows,
    chartAxes,
    chartBook,
    chartBookSample,
    chartDeck,
    chartDeckSample,
    chartIds,
    chartPart,
    type ChartSeries,
    chartSeries,
    NEWER_AXES,
    newerChartPart,
    newerLevel,
    wordDocument,
} from '../../testing/samples';
import { inspect } from '../inspect';
import zip from '../zip';
import { fitted, scaleFor } from './chart';
import { formatted, plainNumber } from './chart-numbers';
import { binned, boxOf, branches, squares } from './newer-chart';

const parse = (data: Uint8Array, name = 'deck.pptx') => zip.parse(data, { name, names: [] }) as Parsed;
const items = (r: Parsed) => (r.preview?.kind === 'stack' ? r.preview.items : []);
const slides = (r: Parsed) => items(r).find((i) => i.preview.kind === 'slides')!.preview as SlidesPreview;
/** A chart, drawn alone on a slide, 640 by 290 points. */
const drawn = (part: string) => slides(parse(chartDeck([{ part }]))).draw(0);
const words = (d: DrawingPreview) => d.items.filter((i): i is DrawingItem & DrawingWords => i.kind === 'words').map((w) => w.paragraphs.map((p) => p.runs.map((r) => r.text).join('')).join('\n'));
const shapes = (d: DrawingPreview) => d.items.flatMap((i) => (i.kind === 'shape' ? [i] : []));
/** What's filled with a color, and the box each is in. */
const filled = (d: DrawingPreview, color: string) =>
    shapes(d)
        .filter((s) => s.fill?.kind === 'color' && s.fill.color === color)
        .map((s) => {
            const v = s.path.match(/-?[\d.]+/g)!.map(Number);
            const [xs, ys] = [v.filter((_, i) => !(i % 2)), v.filter((_, i) => i % 2)];
            return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
        });
const [FIRST, SECOND, THIRD] = ['#1f6fb2', '#9df042', '#f2a33a'];
const bars = (all: ChartSeries[], { dir = 'col', grouping = 'clustered', more = '', axes = chartAxes() } = {}) =>
    `<c:barChart><c:barDir val="${dir}"/><c:grouping val="${grouping}"/><c:varyColors val="0"/>${chartSeries(all)}${more}${chartIds()}</c:barChart>${axes}`;
const labels = (...on: string[]) => `<c:dLbls>${['showVal', 'showCatName', 'showSerName', 'showPercent'].map((k) => `<c:${k} val="${on.includes(k) ? 1 : 0}"/>`).join('')}</c:dLbls>`;
const axis = (inside = ''): XmlNode => ({
    name: 'c:valAx',
    attributes: {},
    children: [{ name: 'c:scaling', attributes: {}, children: [...inside.matchAll(/(\w+)=(\S+)/g)].map((m) => ({ name: `c:${m[1]}`, attributes: { val: m[2] }, children: [] })) }],
});

describe('numbers as charts write them', () => {
    // As Excel shows them: ECMA-376 part 1, 18.8.30, and its examples.
    it.each<[number, string, string]>([
        [1234.567, '#,##0.0', '1,234.6'],
        [0.256, '0%', '26%'],
        [-5, '0.00;(0.00)', '(5.00)'],
        [0, '0;-0;"none"', 'none'],
        [1_500_000, '0.0,,"M"', '1.5M'],
        [0.00012, '0.00E+00', '1.20E-04'],
        [5, '[<10]"few";"many"', 'few'],
        [500_000, "#'##0", "500'000"],
        [3750, '"$"#\\ ##0', '$3 750'],
        [1234567, '000-00-0000', '001-23-4567'],
        [46_386, 'yyyy-mm-dd', '2026-12-30'],
        [46_386.5, 'd mmm yy h:mm AM/PM', '30 Dec 26 12:00 PM'],
        [1.5, '[h]:mm', '36:00'],
        [12, 'General', '12'],
    ])('%d as %s is %s', (v, format, says) => expect(formatted(v, format)).toBe(says));
    it('counts days from 1904 when the chart does, and writes long numbers short', () => {
        expect(formatted(37_257, 'm/d/yyyy', true)).toBe('1/2/2006');
        expect(plainNumber(1 / 3)).toBe('0.3333333333');
        expect(plainNumber(1.5e12)).toBe('1.5E+12');
    });
});

describe('a chart’s scales and trends', () => {
    // The first three are Jon Peltier's examples of what Excel does: it starts at zero until the least is five sixths of the most.
    it.each<[number, number, string, number, number]>([
        [1, 3, '', 0, 3.5],
        [2.49999, 3, '', 0, 3.5],
        [2.5, 3, '', 2.4, 3.1],
        [-3, 5, '', -4, 6],
        [90, 95, 'min=0 max=100', 0, 100],
    ])('from %d to %d (%s) goes from %d to %d', (least, most, says, low, high) => {
        const s = scaleFor(axis(says), least, most, 8);
        expect([s.least, s.most].map((v) => Number(v.toFixed(6)))).toEqual([low, high]);
    });
    it('never takes a step the axis would have thousands of', () => {
        const e = axis();
        e.children.push({ name: 'c:majorUnit', attributes: { val: '0.000001' }, children: [] });
        const s = scaleFor(e, 0, 1000, 8);
        expect((s.most - s.least) / s.step).toBeLessThanOrEqual(1_000);
    });
    it('finds the curves the points are from', () => {
        const xs = [1, 2, 3, 4, 5];
        const of = (f: (x: number) => number) => xs.map((x): [number, number] => [x, f(x)]);
        for (const [type, order, f] of [
            ['linear', 0, (x: number) => 2 * x + 1],
            ['poly', 2, (x: number) => x * x - 3 * x + 2],
            ['exp', 0, (x: number) => 2 * Math.exp(0.5 * x)],
            ['log', 0, (x: number) => 3 * Math.log(x) + 1],
            ['power', 0, (x: number) => 2 * x ** 1.5],
        ] as const)
            expect(fitted(type, of(f), order, NaN)!(2.5), type).toBeCloseTo(f(2.5), 6);
        expect(fitted('linear', [[1, 1]], 0, NaN)).toBeNull();
    });
});

describe('charts in Office files', () => {
    it('draws the sample presentation’s, a slide each', async () => {
        const { parsed: r, checks } = await inspect(chartDeckSample(), { name: 'charts.pptx', names: [] });
        expect(checks).toEqual([]);
        expect(r.warnings).toEqual([]);
        expect(Object.fromEntries(r.summary).Charts).toBe('4');
        const d = [0, 1, 2, 3].map((i) => slides(r).draw(i));
        expect(words(d[0])).toEqual(expect.arrayContaining(['Sold in a year', 'Spring', 'Winter', 'Kites', 'Wind', '80%']));
        expect(words(d[1])).toEqual(expect.arrayContaining(['Spring\n23%', 'Summer\n37%', 'Fall\n30%', 'Winter\n10%']));
        expect(words(d[2])).toContain('Linear (Measured)');
        expect(words(d[3])).toEqual(expect.arrayContaining(['Where the money went', '100', '-35', '75']));
        expect(d[0].note).toBeUndefined();
    });
    it('draws columns as high as their values, side by side', () => {
        const d = drawn(
            chartPart(
                bars([
                    { name: 'a', values: [2, 4], labels: ['x', 'y'] },
                    { name: 'b', values: [1, null], labels: ['x', 'y'] },
                ])
            )
        );
        const [a, b] = [filled(d, FIRST), filled(d, SECOND)];
        expect([a.length, b.length]).toEqual([2, 1]);
        expect(a[1].h / a[0].h).toBeCloseTo(2, 3);
        expect(b[0].h / a[0].h).toBeCloseTo(0.5, 3);
        expect(b[0].x).toBeCloseTo(a[0].x + a[0].w, 3);
    });
    it('piles stacked ones up, those under zero down from it', () => {
        const d = drawn(
            chartPart(
                bars(
                    [
                        { name: 'a', values: [2, -1] },
                        { name: 'b', values: [3, -2] },
                    ],
                    { grouping: 'stacked', more: '<c:overlap val="100"/>' }
                )
            )
        );
        const [a, b] = [filled(d, FIRST), filled(d, SECOND)];
        expect(b[0].y + b[0].h).toBeCloseTo(a[0].y, 3);
        expect(b[1].y).toBeCloseTo(a[1].y + a[1].h, 3);
        expect(a[1].y).toBeCloseTo(a[0].y + a[0].h, 3);
    });
    it('lays bars on their side, the first at the bottom', () => {
        const d = drawn(chartPart(bars([{ name: 'a', values: [2, 4] }], { dir: 'bar', axes: chartAxes({ at: ['l', 'b'] }) })));
        const a = filled(d, FIRST);
        expect(a[1].w / a[0].w).toBeCloseTo(2, 3);
        expect(a[0].y).toBeGreaterThan(a[1].y);
    });
    it('writes labels as they’re asked for, with their fields filled in', () => {
        const own = `<c:dLbls><c:dLbl><c:idx val="1"/><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:t>Now </a:t></a:r><a:fld id="{1}" type="VALUE"><a:t>[VALUE]</a:t></a:fld></a:p></c:rich></c:tx><c:showVal val="1"/></c:dLbl><c:dLbl><c:idx val="2"/><c:delete val="1"/></c:dLbl><c:numFmt formatCode="0.0" sourceLinked="0"/><c:showVal val="1"/><c:showCatName val="1"/></c:dLbls>`;
        const said = words(drawn(chartPart(bars([{ name: 'a', values: [2, 4, 9], labels: ['x', 'y', 'z'], more: own }]))));
        expect(said).toContain('x, 2.0');
        expect(said).toContain('Now 4.0');
        expect(said.some((s) => s.includes('9.0'))).toBe(false);
    });
    it('cuts a pie by its values, turned as it says', () => {
        const d = drawn(
            chartPart(
                `<c:pieChart><c:varyColors val="1"/>${chartSeries([{ values: [1, 1, 2], labels: ['a', 'b', 'c'], more: labels('showCatName', 'showPercent') }])}<c:firstSliceAng val="0"/></c:pieChart>`
            )
        );
        expect(words(d)).toEqual(['a\n25%', 'b\n25%', 'c\n50%']);
        const [a, b, c] = [FIRST, SECOND, THIRD].map((k) => filled(d, k)[0]);
        expect(a.y + a.h).toBeCloseTo(b.y, 1);
        expect(c.x + c.w).toBeCloseTo(a.x, 1);
    });
    it('writes the table of values beneath', () => {
        const table = '<c:dTable><c:showHorzBorder val="1"/><c:showVertBorder val="1"/><c:showOutline val="1"/><c:showKeys val="1"/></c:dTable>';
        expect(words(drawn(chartPart(bars([{ values: [2, 4], labels: ['x', 'y'] }], { axes: chartAxes() + table }))))).toEqual(expect.arrayContaining(['Series1', 'x', 'y', '2', '4']));
    });
    it('says what isn’t drawn as Office does', () => {
        const deep = drawn(chartPart(`<c:bar3DChart><c:barDir val="col"/>${chartSeries([{ values: [1] }])}${chartIds()}</c:bar3DChart>${chartAxes()}`));
        expect(deep.note).toBe('Not drawn exactly: depth: a 3-D chart is drawn flat.');
        const cells = drawn(chartPart(bars([{ cells: { values: 'Sheet1!$A$1:$A$3' } }])));
        expect(cells.note).toBe('Not drawn exactly: values the chart has only the cells’ addresses of.');
    });

    it('reads a workbook’s cells when a chart has no copy of them', async () => {
        const { parsed: r, checks } = await inspect(chartBookSample(), { name: 'charts.xlsx', names: [] });
        expect(checks).toEqual([]);
        expect(r.warnings).toEqual([]);
        const over = items(r).find((i) => i.title.startsWith('Pictures'))!.preview;
        const picture = over.kind === 'document' ? over.pictures[0] : null;
        expect(picture).toMatchObject({ about: 'A chart: Sold in a year', width: 480, height: 288 });
        expect(words(picture!.drawing!)).toEqual(expect.arrayContaining(['Spring', 'Winter', 'Kites', 'Balloons']));
        expect(picture!.drawing!.note).toBeUndefined();
    });
    it('draws a document’s, and says of the workbook that’s in it', () => {
        const body = `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="4572000" cy="2743200"/><a:graphic><a:graphicData><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId1"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
        const part = chartPart(bars([{ values: [1, 2] }]), { title: 'Sales', outer: '<c:externalData xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId1"/>' });
        const r = parse(
            wordDocument({
                body,
                parts: [
                    { rel: 'chart', name: 'charts/chart1.xml', data: part },
                    { rel: 'package', name: 'embeddings/book.xlsx', data: chartBookSample() },
                ],
                more: { 'word/charts/chart1.xml': [{ type: 'package', target: '../embeddings/book.xlsx' }] },
            }),
            'document.docx'
        );
        expect(Object.fromEntries(r.summary).Charts).toBe('1; the workbook one was made from is in the file, whole: there can be more in it than the chart shows');
        const p = items(r)[0].preview;
        expect(p.kind === 'document' && p.pictures[0]).toMatchObject({ about: 'A chart: Sales', width: 480 });
    });

    it('stays quick and small, whatever a chart claims', () => {
        const start = performance.now();
        const huge = '<c:numLit><c:ptCount val="4294967295"/><c:pt idx="4294967294"><c:v>1e308</c:v></c:pt><c:pt idx="0"><c:v>-1e308</c:v></c:pt></c:numLit>';
        const ser = `<c:ser><c:idx val="0"/><c:order val="0"/><c:val>${huge}</c:val></c:ser>`;
        for (const kind of ['bar', 'line', 'area', 'pie', 'doughnut', 'ofPie', 'scatter', 'bubble', 'radar', 'stock', 'surface']) {
            const d = drawn(chartPart(`<c:${kind}Chart>${ser.repeat(300)}${chartIds()}</c:${kind}Chart>${chartAxes()}`));
            expect(d.items.length, kind).toBeLessThan(60_000);
            expect(
                shapes(d).some((s) => /NaN|Infinity/.test(s.path)),
                kind
            ).toBe(false);
        }
        const wide = chartBook(chartPart(bars(Array.from({ length: 300 }, () => ({ cells: { values: 'Data!$A$1:$XFD$1048576' } })))), cellRows([[1]]));
        parse(wide, 'book.xlsx');
        expect(performance.now() - start).toBeLessThan(15_000);
    });
});

describe('the kinds of chart Office 2016 added', () => {
    const numbers = (list: (string | number)[], type = 'val') => `<cx:numDim type="${type}">${newerLevel(list)}</cx:numDim>`;

    it('floats a waterfall’s bars from sum to sum', () => {
        const d = drawn(newerChartPart('waterfall', numbers([4, 3, -5]), { axes: NEWER_AXES }));
        const [[a, b], [c]] = [filled(d, FIRST), filled(d, SECOND)];
        expect(b.y + b.h).toBeCloseTo(a.y, 3);
        expect(c.y).toBeCloseTo(b.y, 3);
        expect(c.h / a.h).toBeCloseTo(5 / 4, 3);
        expect(words(d)).toContain('-5');
    });
    it('centers a funnel’s', () => {
        const [a, b] = filled(drawn(newerChartPart('funnel', numbers([10, 4]), { axes: NEWER_AXES })), FIRST);
        expect(b.w / a.w).toBeCloseTo(0.4, 3);
        expect(b.x + b.w / 2).toBeCloseTo(a.x + a.w / 2, 3);
    });
    it('counts a histogram’s values into its ranges', () => {
        const e = (inside: string, attributes: Record<string, string> = {}): XmlNode => ({
            name: 'cx:binning',
            attributes: { intervalClosed: 'r', ...attributes },
            children: inside ? [{ name: inside.split('=')[0], attributes: { val: inside.split('=')[1] }, children: [] }] : [],
        });
        expect(binned([10, 11, 12, 13, 15], e('cx:binSize=2', { underflow: '11', overflow: '14' }))).toEqual([
            { name: '≤ 11', v: 2 },
            { name: '(11, 13]', v: 2 },
            { name: '(13, 14]', v: 0 },
            { name: '> 14', v: 1 },
        ]);
        expect(binned([1, 2, 3, 4], e('cx:binCount=2')).map((b) => b.v)).toEqual([2, 2]);
        expect(binned([5, 5, 5], e(''))).toHaveLength(1);
        expect(binned([0, 1e300], e('cx:binSize=1e-300')).length).toBeLessThanOrEqual(1_000);
    });
    it('finds a box’s quartiles both ways, and what’s far out', () => {
        const list = [1, 2, 3, 4, 5, 6, 7, 8, 40];
        // QUARTILE.EXC and QUARTILE.INC of the same.
        expect(boxOf(list, false)).toMatchObject({ q1: 2.5, median: 5, q3: 7.5, low: 1, high: 8, out: [40] });
        expect(boxOf(list, true)).toMatchObject({ q1: 3, median: 5, q3: 7 });
        const d = drawn(newerChartPart('boxWhisker', numbers(list), { axes: NEWER_AXES }));
        const boxes = filled(d, FIRST);
        expect(boxes).toHaveLength(2);
        expect(boxes[1].h).toBeCloseTo(boxes[0].h, 1);
    });
    it('puts values under their names, those left out as above', () => {
        const tree = branches(
            [1, 2, 3, 4],
            [
                ['a', 'b', '', 'c'],
                ['X', '', 'Y', 'Z'],
            ]
        );
        expect(tree.map((b) => [b.name, b.size, b.under.map((u) => u.name)])).toEqual([
            ['Z', 4, ['c']],
            ['X', 3, ['b', 'a']],
            ['Y', 3, []],
        ]);
    });
    it('shares a treemap’s room by size, with nothing left over', () => {
        // The example in Bruls, Huizing and van Wijk's paper: a 6 by 4 rectangle.
        const all = squares([6, 6, 4, 3, 2, 2, 1], { x: 0, y: 0, w: 6, h: 4 });
        expect(all.map((r) => Number((r.w * r.h).toFixed(6)))).toEqual([6, 6, 4, 3, 2, 2, 1]);
        expect(all[0]).toEqual({ x: 0, y: 0, w: 3, h: 2 });
        const cat = `<cx:strDim type="cat">${newerLevel(['a', 'b'])}${newerLevel(['X', 'Y'])}</cx:strDim>`;
        for (const kind of ['treemap', 'sunburst']) expect(words(drawn(newerChartPart(kind, cat + numbers([3, 2], 'size')))), kind).toEqual(expect.arrayContaining(['a', 'b']));
    });
    it('reads them from a workbook’s cells, by the name Excel gives those', () => {
        const part = newerChartPart('funnel', '<cx:numDim type="val"><cx:f>_xlchart.v1.0</cx:f></cx:numDim>', { axes: NEWER_AXES });
        const book = chartBook(part, cellRows([[7], [3]]), { book: '<definedNames><definedName name="_xlchart.v1.0" hidden="1">Data!$A$1:$A$2</definedName></definedNames>' });
        const over = items(parse(book, 'book.xlsx')).find((i) => i.title.startsWith('Pictures'))!.preview;
        expect(over.kind === 'document' && words(over.pictures[0].drawing!)).toEqual(['1', '2', 'Chart', '7', '3']);
    });
    it('says when it can’t: a map of regions', () => {
        const d = drawn(newerChartPart('regionMap', numbers([1], 'colorVal')));
        expect(words(d)).toContain('A map of regions, colored by their values: not drawn here');
        expect(d.note).toBe('Not drawn exactly: a map of regions.');
    });
    it('keeps to its limits', () => {
        const start = performance.now();
        const claim = '<cx:lvl ptCount="4294967295"><cx:pt idx="0">1e308</cx:pt><cx:pt idx="1">-1e308</cx:pt><cx:pt idx="2">5</cx:pt></cx:lvl>';
        for (const kind of ['waterfall', 'funnel', 'clusteredColumn', 'boxWhisker', 'treemap', 'sunburst', 'nothing'])
            expect(
                shapes(
                    drawn(
                        newerChartPart(kind, `<cx:strDim type="cat">${claim.repeat(20)}</cx:strDim><cx:numDim type="val">${claim}</cx:numDim>`, {
                            axes: NEWER_AXES,
                            layout: kind === 'clusteredColumn' ? '<cx:binning/>' : '',
                        })
                    )
                ).some((s) => /NaN|Infinity/.test(s.path)),
                kind
            ).toBe(false);
        expect(performance.now() - start).toBeLessThan(10_000);
    });
});
