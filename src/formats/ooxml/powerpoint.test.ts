import { describe, expect, it } from 'vitest';
import type { DrawingItem, DrawingPreview, DrawingWords, Parsed, SlidesPreview } from '../../core/types';
import type { XmlNode } from '../../core/xml';
import { deckAt, deckHoverSample, deckPackage, type DeckSample, deckSample, deckShape, type DeckSlide, deckText } from '../../testing/samples';
import { inspect } from '../inspect';
import zip from '../zip';
import { hexColor, Theme } from './colors';
import { outline } from './geometry';
import { Package } from './package';
import { PRESET_SHAPES } from './preset-shapes';

const parse = (data: Uint8Array, name = 'deck.pptx') => zip.parse(data, { name, names: [] }) as Parsed;
const items = (r: Parsed) => (r.preview?.kind === 'stack' ? r.preview.items : []);
const slides = (r: Parsed) => items(r).find((i) => i.preview.kind === 'slides')!.preview as SlidesPreview;
const text = (r: Parsed) => {
    const p = items(r).find((i) => i.title === 'Slides’ text')?.preview;
    return p?.kind === 'text' ? p.text : '';
};
const rows = (r: Parsed, title: string) => {
    const p = items(r).find((i) => i.title.startsWith(title))?.preview;
    return p?.kind === 'table' ? p.rows.map((x) => x.cells) : [];
};
const summary = (r: Parsed) => Object.fromEntries(r.summary);
const deck = (slide: DeckSlide | string, more: Partial<DeckSample> = {}) => parse(deckPackage({ slides: [typeof slide === 'string' ? { shapes: slide } : slide], ...more }));
const drawn = (...args: Parameters<typeof deck>) => slides(deck(...args)).draw(0);
const words = (d: DrawingPreview) => d.items.filter((i): i is DrawingItem & DrawingWords => i.kind === 'words');
const shapesOf = (d: DrawingPreview) => d.items.flatMap((i) => (i.kind === 'shape' ? [i] : [])).slice(1);
const rect = '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>';
const red = '<a:solidFill><a:srgbClr val="FF0000"/></a:solidFill>';

describe('PowerPoint presentations (.pptx)', () => {
    it('reads the sample: slides, notes, a comment, links, sections', async () => {
        const { parsed: r, checks } = await inspect(deckSample(), { name: 'presentation.pptx', names: [] });
        expect(checks).toEqual([]);
        expect(r.warnings).toEqual([]);
        expect(r.title).toBe('PowerPoint presentation (.pptx)');
        expect(summary(r)).toMatchObject({
            Slides: '3, 1 of them hidden in the show; 1 with notes',
            'Slide size': '10 × 5.63 in (widescreen, 16:9)',
            Sections: 'Shapes, Spare',
            Pictures: '1',
            'Comments by readers': '1',
        });
        expect(items(r).map((i) => i.title)).toEqual(['Slides', 'Slides’ text', 'Links and actions', 'Comments', 'How its parts connect', 'Files']);
        expect(slides(r).slides).toEqual([
            { title: 'How a slide is made', notes: 'Say hello.\nThen ask who has seen inside one before.' },
            { title: 'Shapes, a table and a picture' },
            { title: 'Kept back', hidden: true },
        ]);
        expect(text(r)).toContain('Triangle\t3\t3\nBoth agree, for every polygon\nComment by Chimera: Is a circle a polygon?');
        expect(rows(r, 'Links')).toEqual([
            { where: 'Slide 1', on: 'the standard says', does: 'Opens https://example.com/slides', tip: 'An example' },
            { where: 'Slide 2', on: '(Rounded)', does: 'Goes to the next slide', tip: '' },
        ]);
        expect(rows(r, 'Comments')).toEqual([{ where: 'Slide 2', who: 'Chimera', when: '2026-12-30 09:30:00', text: 'Is a circle a polygon?' }]);
    });

    it('places a slide’s text where its layout’s placeholder is, looking as the master says', () => {
        const d = slides(parse(deckSample())).draw(0);
        const [title, body] = words(d);
        expect(d.view).toEqual([0, 0, 720, 405]);
        // The master's place, less the insets a text box has.
        expect(title.matrix.slice(4).map((v) => Math.round(v * 10) / 10)).toEqual([47.2, 27.6]);
        expect(title).toMatchObject({ line: 'middle', paragraphs: [{ runs: [{ text: 'How a slide is made', size: 32, bold: true, face: 'Arial', color: '#1f4e79' }] }] });
        expect(body.paragraphs.map((p) => p.bullet?.text)).toEqual(['•', '–', '1.', '2.', '•']);
        expect(body.paragraphs[1]).toMatchObject({ left: 45, first: -22.5, before: 6, runs: [{ size: 16 }] });
        expect(body.paragraphs[4].runs.map((x) => [x.text, x.color, !!x.underline])).toEqual([
            ['What it doesn’t say comes from ', '#10233c', false],
            ['its layout', '#c8455a', false],
            [', as ', '#10233c', false],
            ['the standard says', '#1f6fb2', true],
        ]);
    });

    it('draws groups stretched to their place, arrows, a table and a picture cut to its outline', () => {
        const d = slides(parse(deckSample())).draw(1);
        const colors = shapesOf(d).flatMap((s) => (s.fill?.kind === 'color' ? [s.fill.color] : []));
        // The rounded one, the arrow's head, the star and the heart, then the table's cells.
        expect(colors.slice(0, 5)).toEqual(['#1f6fb2', '#c8455a', '#f2a33a', '#c8455a', '#1f6fb2']);
        const star = shapesOf(d).filter((s) => s.fill)[2].path;
        const xs = [...star.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => Number(m[1]));
        expect(Math.min(...xs)).toBeGreaterThanOrEqual(290);
        expect(Math.max(...xs)).toBeLessThanOrEqual(390);
        const picture = d.items.find((i) => i.kind === 'picture')!;
        expect(picture).toMatchObject({ source: [0, 0, 64, 64], smooth: true });
        expect(d.clips[picture.clip!].path).toContain('C');
        expect(d.note).toBeUndefined();
    });

    it('turns, flips and fills shapes as they say', () => {
        const [turnedShape] = shapesOf(drawn(deckShape('a', `${deckAt(100, 100, 100, 50, ' rot="5400000"')}${rect}${red}`)));
        // A quarter turn about its middle: 50 wide, 100 tall.
        expect(turnedShape.path).toBe('M175 75L175 175L125 175L125 75Z');
        // Upside down, its text is half turned; mirrored, it isn't.
        const flipped = (how: string) =>
            words(drawn(deckShape('a', `${deckAt(100, 100, 100, 50, how)}${rect}`, deckText('Up'))))[0]
                .matrix.slice(0, 4)
                .map((v) => Math.round(v) + 0);
        expect(flipped(' flipV="1"')).toEqual([-1, 0, 0, -1]);
        expect(flipped(' flipH="1"')).toEqual([1, 0, 0, 1]);
        const gradient = '<a:gradFill><a:gsLst><a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs></a:gsLst><a:lin ang="5400000"/></a:gradFill>';
        expect(shapesOf(drawn(deckShape('a', `${deckAt(0, 0, 100, 50)}${rect}${gradient}`)))[0].fill).toMatchObject({
            shape: 'linear',
            stops: [
                [0, '#ff0000'],
                [1, '#0000ff'],
            ],
        });
        // A shape can be filled with the slide's background; one with no outline has nothing to fill.
        const behind = deckShape('a', `${deckAt(0, 0, 100, 50)}${rect}`).replace('<p:sp>', '<p:sp useBgFill="1">');
        expect(shapesOf(drawn({ shapes: behind, background: red }))[0].fill).toEqual({ kind: 'color', color: '#ff0000' });
        expect(shapesOf(drawn(deckShape('a', `${deckAt(0, 0, 100, 50)}${red}`)))).toEqual([]);
    });

    it('leaves out a layout’s placeholders, hidden shapes, and the master’s shapes when the slide says to', () => {
        const box = (x: number, about = '') => deckShape('a', `${deckAt(x, 0, 10, 10)}${rect}${red}`).replace('id="2"', `id="2"${about}`);
        const master = box(1) + deckShape('Title', deckAt(0, 0, 100, 50), deckText('Click to edit'), { ph: '<p:ph type="title"/>' });
        expect(shapesOf(drawn(box(2) + box(3, ' hidden="1"'), { master })).map((s) => s.path.slice(0, 4))).toEqual(['M1 0', 'M2 0']);
        expect(words(drawn(box(2), { master }))).toEqual([]);
        expect(shapesOf(drawn({ shapes: box(2), attributes: 'showMasterSp="0"' }, { master }))).toHaveLength(1);
    });

    it('shrinks text as the file says it was shrunk, and numbers it on past other levels', () => {
        const number = (level: number) => `<a:pPr lvl="${level}"><a:buAutoNum type="${level ? 'alphaLcParenR' : 'romanUcPeriod'}"/></a:pPr>`;
        const [w] = words(
            drawn(
                deckShape('a', `${deckAt(0, 0, 100, 50)}${rect}`, [0, 1, 1, 0, 1].map((l) => deckText('x', '', number(l))).join(''), {
                    body: '<a:bodyPr lIns="0" numCol="2" spcCol="127000" wrap="none" vert="vert"><a:normAutofit fontScale="50000" lnSpcReduction="20000"/></a:bodyPr>',
                })
            )
        );
        expect(w.paragraphs.map((p) => p.bullet?.text)).toEqual(['I.', 'a)', 'b)', 'II.', 'a)']);
        expect(w.paragraphs[0]).toMatchObject({ lines: { times: 0.8 }, runs: [{ size: 9 }] });
        // On its side, the box is as wide as the shape is tall.
        expect(w).toMatchObject({ wrap: false, columns: { count: 2, gap: 10 } });
        expect(w.matrix.slice(0, 4).map((v) => Math.round(v) + 0)).toEqual([0, 1, -1, 0]);
        expect(w.width).toBeCloseTo(50 - 7.2);
    });

    it('draws a diagram as PowerPoint last did, and says what a chart is', () => {
        const diagram = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="Diagram"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="1270000" y="1270000"/><a:ext cx="1270000" cy="1270000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram"><dgm:relIds r:dm="rId2"/></a:graphicData></a:graphic></p:graphicFrame>`;
        const dgm =
            'xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:dsp="http://schemas.microsoft.com/office/drawing/2008/diagram"';
        const parts = [
            {
                name: 'ppt/diagrams/data1.xml',
                data: `<dgm:dataModel ${dgm}><dgm:ptLst><dgm:pt type="pres"><dgm:t>${deckText('Not this')}</dgm:t></dgm:pt><dgm:pt><dgm:t>${deckText('Step one')}</dgm:t></dgm:pt></dgm:ptLst><dgm:extLst><a:ext uri="x"><dsp:dataModelExt relId="rId3"/></a:ext></dgm:extLst></dgm:dataModel>`,
            },
            {
                name: 'ppt/diagrams/drawing1.xml',
                data: `<dsp:drawing ${dgm}><dsp:spTree><dsp:sp><dsp:nvSpPr><dsp:cNvPr id="0" name=""/><dsp:cNvSpPr/></dsp:nvSpPr><dsp:spPr>${deckAt(10, 0, 50, 50)}${rect}${red}</dsp:spPr></dsp:sp></dsp:spTree></dsp:drawing>`,
            },
        ];
        const uses = [
            { rel: 'diagramData', target: '../diagrams/data1.xml' },
            { rel: 'diagramDrawing', target: '../diagrams/drawing1.xml' },
        ];
        const r = deck({ shapes: diagram, uses }, { parts });
        expect(text(r)).toBe('Slide 1\nStep one');
        expect(shapesOf(slides(r).draw(0))[0].path).toBe('M110 100L160 100L160 150L110 150Z');
        const chart = diagram.replace('/diagram">', '/chart">').replace('<dgm:relIds r:dm="rId2"/>', '<c:chart r:id="rId2"/>');
        const title = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:title><c:tx><c:rich>${deckText('Sales')}</c:rich></c:tx></c:title></c:chart></c:chartSpace>`;
        const d = drawn({ shapes: chart, uses: [{ rel: 'chart', target: '../charts/chart1.xml' }] }, { parts: [{ name: 'ppt/charts/chart1.xml', data: title }] });
        expect(words(d).map((w) => w.paragraphs[0].runs[0].text)).toEqual(['A chart with nothing in it']);
        expect(d.note).toBeUndefined();
    });

    it('says what starts without a click, and what runs with one', async () => {
        const { parsed: r, checks } = await inspect(deckHoverSample(), { name: 'hover.ppsx', names: [] });
        expect(checks.some((c) => c.level === 'danger')).toBe(true);
        expect(r.alerts).toEqual([
            'Moving the mouse over something on slide 1 runs a program: “notepad.exe”. Nobody has to click: presentations have used this to run commands (the Zusy downloader did, in 2017).',
        ]);
        const link = (tag: string, action: string, id = 'rId2') => deckShape('a', '', deckText('x', `<a:${tag} r:id="${id}" action="ppaction://${action}"/>`));
        const uses = [{ rel: 'hyperlink', target: 'calc.exe', external: true }];
        expect(deck({ shapes: link('hlinkClick', 'program'), uses }).alerts).toEqual(['Clicking something on slide 1 runs a program: “calc.exe”.']);
        expect(deck(link('hlinkMouseOver', 'macro?name=Go', '')).warnings).toEqual(['Moving the mouse over something on slide 1 runs a macro (Go), without a click.']);
        // On the master, it's under every slide.
        expect(deck('', { master: link('hlinkClick', 'program', '') }).alerts).toEqual(['Clicking something on a master slide it uses runs a program.']);
        const verb = '<p:timing><p:tnLst><p:par><p:cTn><p:childTnLst><p:cmd type="verb" cmd="3"/></p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>';
        expect(deck({ shapes: '', after: verb }).warnings[0]).toMatch(/^An animation on slide 1 opens an embedded object.*\(its action number 3\).*CVE-2014-4114/);
    });

    it('reads today’s comments, with their answers', () => {
        const p188 = 'xmlns:p188="http://schemas.microsoft.com/office/powerpoint/2018/8/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
        const body = (t: string) => `<p188:txBody><a:bodyPr/>${deckText(t)}</p188:txBody>`;
        const r = deck(
            { shapes: '', uses: [{ rel: 'http://schemas.microsoft.com/office/2018/10/relationships/comments', target: '../comments/modern.xml' }] },
            {
                uses: [{ rel: 'http://schemas.microsoft.com/office/2018/10/relationships/authors', target: 'authors.xml' }],
                parts: [
                    { name: 'ppt/authors.xml', data: `<p188:authorLst ${p188}><p188:author id="{A}" name="Ann"/><p188:author id="{B}" name="Bo"/></p188:authorLst>` },
                    {
                        name: 'ppt/comments/modern.xml',
                        data: `<p188:cmLst ${p188}><p188:cm id="{1}" authorId="{A}" status="resolved" created="2026-01-02T03:04:05.678"><p188:replyLst><p188:reply id="{2}" authorId="{B}" created="2026-01-03T00:00:00">${body('Yes')}</p188:reply></p188:replyLst>${body('Right?')}</p188:cm></p188:cmLst>`,
                    },
                ],
            }
        );
        expect(rows(r, 'Comments')).toEqual([
            { where: 'Slide 1', who: 'Ann', when: '2026-01-02 03:04:05', text: '(settled) Right?' },
            { where: 'Slide 1', who: 'Bo', when: '2026-01-03 00:00:00', text: '(answer) Yes' },
        ]);
    });

    it('says a slide it lists isn’t there, and carries on with the rest', () => {
        const data = deckPackage({ slides: [{ shapes: deckShape('a', '', deckText('Here')) }], deck: '<p:modifyVerifier/>' });
        const r = parse(data);
        expect(summary(r).Protected).toBe('a password is needed to change it. Only PowerPoint holds to that: nothing is encrypted');
        const lost = deck('', { deck: '<p:sldIdLst><p:sldId id="1" r:id="rId99"/></p:sldIdLst>' });
        // The first list is the one read.
        expect(lost.warnings).toEqual([]);
        const missing = parse(deckPackage({ slides: [{ shapes: '' }], more: { 'ppt/presentation.xml': [{ type: 'slideMaster', target: 'slideMasters/slideMaster1.xml' }] } }));
        expect(missing.warnings).toContain('1 slide the presentation lists isn’t in the file.');
        expect(() => slides(missing).draw(0)).toThrow('This slide’s part isn’t in the file.');
    });
});

describe('DrawingML', () => {
    const node = (name: string, attributes: Record<string, string> = {}, ...children: XmlNode[]): XmlNode => ({ name, attributes, children });

    it('draws every ready-made shape', () => {
        for (const prst of Object.keys(PRESET_SHAPES)) {
            const o = outline(node('a:prstGeom', { prst }), 200, 100, [1, 0, 0, 1, 0, 0])!;
            expect(o.paths.length, prst).toBeGreaterThan(0);
            for (const p of o.paths) expect(p.path.toString(), prst).toMatch(/^M[-\d. MLCZ]+$/);
            expect(o.text.every(Number.isFinite), prst).toBe(true);
        }
    });

    it('works out a shape’s corners from its adjustments, and arcs by the angle that’s seen', () => {
        const triangle = outline(node('a:prstGeom', { prst: 'triangle' }, node('a:avLst', {}, node('a:gd', { name: 'adj', fmla: 'val 25000' }))), 200, 100, [1, 0, 0, 1, 0, 0])!;
        expect(triangle.paths[0].path.toString()).toBe('M0 100L50 0L200 100Z');
        // A pie from 0 to 45 degrees on an ellipse twice as wide as it's tall: 45 degrees as seen is where x and y are equal.
        const pie = outline(
            node('a:prstGeom', { prst: 'pie' }, node('a:avLst', {}, node('a:gd', { name: 'adj1', fmla: 'val 0' }), node('a:gd', { name: 'adj2', fmla: 'val 2700000' }))),
            200,
            100,
            [1, 0, 0, 1, 0, 0]
        )!;
        const [, x, y] = /([\d.]+) ([\d.]+)L100 50/.exec(pie.paths[0].path.toString())!.map(Number);
        expect(x - 100).toBeCloseTo(y - 50, 1);
    });

    it('changes colors step by step, as LibreOffice shows them', () => {
        const theme = new Theme(new Package([]), '');
        const color = (val: string, ...steps: [string, number][]) =>
            theme
                .color(node('a:srgbClr', { val }, ...steps.map(([k, v]) => node(`a:${k}`, { val: String(v) }))), {})!
                .slice(0, 3)
                .map((v) => Math.round(v * 255));
        // PowerPoint's "Lighter 40%" and "Darker 25%" of Office's blue, as its color picker has them.
        expect(color('4472C4', ['lumMod', 60_000], ['lumOff', 40_000])).toEqual([143, 170, 220]);
        expect(color('4472C4', ['lumMod', 75_000])).toEqual([47, 85, 151]);
        // In light, not in numbers: a half shade of white is 188, not 128.
        expect(color('FFFFFF', ['shade', 50_000])).toEqual([188, 188, 188]);
        expect(color('000000', ['tint', 50_000])).toEqual([188, 188, 188]);
        expect(hexColor('12345')).toBeNull();
    });
});
