import { maxOf } from '../../core/math';
import type { DrawingParagraph, DrawingRun, Matrix } from '../../core/types';
import { child, descendants, elements, textIn, type XmlNode } from '../../core/xml';
import { Path } from '../metafile/drawing';
import { type Cells, ChartReader, isOn, numberOf, type Numbers, type Plot, said, type Series } from './chart-data';
import { formatted, plainNumber } from './chart-numbers';

/**
 * A chart drawn from what it says: Office works a chart's scales, its spacing and its labels' places out each time it
 * draws one, and the file only has what was changed from that. So this does the same, near enough: the numbers on an
 * axis are round ones, as many as there's room for, and what isn't given a place gets one around the plot.
 *
 * How a part of it looks when it doesn't say is up to the chart's style, 1 to 48: ECMA-376 part 1, 21.2.3.46, tables 1
 * to 6. The ends of an axis are as Jon Peltier found Excel to pick them ("How Excel Calculates Automatic Chart Axis
 * Limits", peltiertech.com). Where neither says, charts were compared with LibreOffice's pictures of them.
 *
 * What's worked out here is in points, from the chart's top left corner.
 */

/** Marks drawn in one chart: columns, slices, markers; and the labels on them. */
const MOST_MARKS = 20_000;
const MOST_LABELS = 3_000;
/** Numbers along one axis, whatever step the file asks for. */
const MOST_TICKS = 1_000;

/** How something looks when it doesn't say: one of the theme's lines or fills, in this color. */
export interface Usual {
    color: XmlNode;
    /** 1 to 3: subtle, moderate, intense. */
    theme: number;
    /** A line's width, as many times the theme's. */
    times?: number;
}
export interface PenLine {
    width: number;
}
/** What draws: the slide's, the document's or the sheet's own way with fills, lines and text. */
export interface ChartPen<L extends PenLine = PenLine> {
    /** From the chart's points to the drawing. */
    readonly m: Matrix;
    /** Fills a path as the properties (c:spPr) say, over a box: x, y, width, height. */
    fill(path: Path, properties: XmlNode | undefined, usual: Usual | null, box: [number, number, number, number]): void;
    line(properties: XmlNode | undefined, usual: Usual | null): L | null;
    stroke(path: Path, line: L): void;
    /** How text looks by these styles, the nearest last. */
    look(styles: (XmlNode | undefined)[]): DrawingRun;
    paragraphs(body: XmlNode, styles: (XmlNode | undefined)[]): DrawingParagraph[];
    words(paragraphs: DrawingParagraph[], center: [number, number], size: [number, number], turn: number, line: 'top' | 'middle' | 'bottom', wrap: boolean): void;
    miss(what: string): void;
}

interface Rect {
    x: number;
    y: number;
    w: number;
    h: number;
}

const node = (name: string, attributes: Record<string, string> = {}, ...children: XmlNode[]): XmlNode => ({ name, attributes, children });
const scheme = (val: string, step?: 'tint' | 'shade', by = 0): XmlNode => node('a:schemeClr', { val }, ...(step ? [node(`a:${step}`, { val: String(Math.round(by * 100_000)) })] : []));
const between = (v: number, least: number, most: number) => Math.max(least, Math.min(most, v));

/** About how wide text is: only what draws it has the fonts, so letters are counted by how wide most fonts have them. */
export function widthOf(text: string, size: number, bold = false): number {
    let ems = 0;
    for (const c of text.slice(0, 1_000)) ems += /[iljtfI.,:;'|!()[\] ]/.test(c) ? 0.29 : /[mwMW@%]/.test(c) ? 0.83 : /[A-Z&]/.test(c) ? 0.64 : c >= '\u2e80' ? 1 : /[0-9$#+=<>]/.test(c) ? 0.53 : 0.5;
    return ems * size * (bold ? 1.06 : 1);
}
const LINE = 1.2;

/** The look of a chart's parts, by its style's number. */
class Look {
    private readonly column: number;
    private readonly row: number;
    constructor(
        readonly style: number,
        private readonly highest: number
    ) {
        this.column = (style - 1) & 7;
        this.row = (style - 1) >> 3;
    }
    get text(): string {
        return this.row === 5 ? 'lt1' : this.row === 4 ? 'dk1' : 'tx1';
    }
    /** Table 2 has the text's color here, but Office draws them in the gray it has for the chart's edge. */
    get axis(): Usual {
        return { color: this.row === 5 ? scheme('lt1') : scheme(this.row === 4 ? 'dk1' : 'tx1', 'tint', 0.75), theme: 1 };
    }
    get minor(): Usual {
        return { color: scheme('tx1', 'tint', this.row === 5 ? 0.9 : 0.5), theme: 1 };
    }
    get other(): Usual {
        return { color: this.row === 5 ? scheme('lt1') : this.style >= 35 ? scheme('dk1', 'shade', 0.25) : scheme('tx1'), theme: 1 };
    }
    get area(): { fill: Usual; line: Usual | null } {
        return {
            fill: { color: scheme(this.row < 4 ? 'bg1' : this.row === 4 ? 'lt1' : 'dk1'), theme: 1 },
            line: this.row === 5 ? null : { color: scheme(this.row === 4 ? 'dk1' : 'tx1', 'tint', 0.75), theme: 1 },
        };
    }
    get plot(): Usual {
        return {
            color: this.row < 4 ? scheme('bg1') : this.row === 5 ? scheme('dk1', 'tint', 0.95) : this.column < 2 ? scheme('dk1', 'tint', 0.2) : scheme(`accent${this.column - 1}`, 'tint', 0.2),
            theme: 1,
        };
    }
    /** The color of the series, or the point, with this number: the six accents, or shades of one, or of gray. */
    color(index: number): XmlNode {
        /** Darker ones first, lighter last, evenly about the color itself. */
        const faded = (name: string, i: number, most: number) => {
            const by = -0.7 + (1.4 * (i + 1)) / (most + 2);
            return Math.abs(by) < 0.005 ? scheme(name) : by < 0 ? scheme(name, 'shade', 1 + by) : scheme(name, 'tint', 1 - by);
        };
        if (this.column === 0) return scheme('dk1', 'tint', [this.row === 5 ? 0.05 : 0.885, 0.55, 0.78, this.row === 5 ? 0.15 : 0.925, 0.7, 0.3][index % 6]);
        if (this.column === 1) return faded(`accent${(index % 6) + 1}`, Math.floor(index / 6), Math.floor(this.highest / 6));
        return faded(`accent${this.column - 1}`, Math.min(index, this.highest), this.highest);
    }
    fill(index: number): Usual {
        return { color: this.color(index), theme: this.row === 2 || this.row === 3 || this.row === 5 ? 3 : 1 };
    }
    edge(index: number): Usual | null {
        if (this.row === 1) return { color: scheme('lt1'), theme: 1 };
        if (this.row !== 4) return null;
        return { color: scheme(this.column === 0 ? 'dk1' : `accent${this.column === 1 ? (index % 6) + 1 : this.column - 1}`, 'shade', 0.5), theme: 1 };
    }
    stroke(index: number): Usual {
        return { color: this.color(index), theme: 1, times: this.row === 0 ? 3 : this.row === 3 ? 7 : 5 };
    }
    bar(up: boolean): Usual {
        const name = this.column < 2 ? 'dk1' : `accent${this.column - 1}`;
        const color = up
            ? this.row === 4 || this.style === 42
                ? scheme('lt1')
                : scheme(name, 'tint', this.column === 1 ? 0.05 : 0.25)
            : this.column < 2
              ? scheme('dk1', 'tint', this.column ? 0.95 : 0.85)
              : scheme(name, 'shade', 0.25);
        return { color, theme: this.row === 2 || this.row === 3 || this.row === 5 ? 3 : 1 };
    }
}

/** An axis' numbers, or its categories, and where each is along it: 0 to 1. */
interface Scale {
    least: number;
    most: number;
    step: number;
    minor: number;
    /** 10 for a scale by powers of ten. */
    log: number;
    reversed: boolean;
    /** How many categories it has, when they're what it has. */
    count: number;
    /** Categories stand between its marks, not on them. */
    between: boolean;
}
function along(s: Scale, v: number): number {
    let at: number;
    if (s.count) at = s.between ? (v + 0.5) / s.count : s.count > 1 ? v / (s.count - 1) : 0.5;
    else if (s.log) at = v > 0 ? (Math.log(v) - Math.log(s.least)) / (Math.log(s.most) - Math.log(s.least)) : 0;
    else at = (v - s.least) / (s.most - s.least);
    if (!Number.isFinite(at)) at = 0;
    return s.reversed ? 1 - at : at;
}
/** The numbers it has marks at. */
function ticks(s: Scale, step = s.step): number[] {
    const out: number[] = [];
    if (s.log) {
        for (let v = s.least; v <= s.most * 1.000001 && out.length < MOST_TICKS; v *= Math.max(1.1, s.log)) out.push(v);
        return out;
    }
    // Counted, not added up, so that errors aren't.
    for (let i = 0; i < MOST_TICKS; i++) {
        const v = s.least + i * step;
        if (v > s.most + step * 1e-6) break;
        out.push(Math.abs(v) < step * 1e-9 ? 0 : Number(v.toPrecision(12)));
    }
    return out;
}
/** The nearest round number at or above: 1, 2 or 5 of a power of ten. */
function rounded(v: number): number {
    const power = 10 ** Math.floor(Math.log10(v));
    const by = v / power;
    return (by <= 1.0001 ? 1 : by <= 2.0001 ? 2 : by <= 5.0001 ? 5 : 10) * power;
}

/** An axis' ends and step: those the file gives, and round ones for the rest. */
export function scaleFor(axis: XmlNode | undefined, least: number, most: number, room: number, whole = false): Scale {
    const scaling = child(axis, 'c:scaling');
    const reversed = said(scaling, 'c:orientation') === 'maxMin';
    const [fixedLeast, fixedMost, fixedStep, fixedMinor] = [said(scaling, 'c:min'), said(scaling, 'c:max'), said(axis, 'c:majorUnit'), said(axis, 'c:minorUnit')].map((v) => numberOf(v, NaN));
    if (!Number.isFinite(least) || !Number.isFinite(most)) [least, most] = [0, 1];
    const base = numberOf(said(scaling, 'c:logBase'), 0);
    if (base >= 2 && base <= 1000) {
        const power = (v: number, way: 'floor' | 'ceil') => base ** Math[way](Number((Math.log(v) / Math.log(base)).toFixed(9)));
        const low = fixedLeast > 0 ? fixedLeast : least > 0 ? Math.min(1, power(least, 'floor')) : 1;
        let high = fixedMost > 0 ? fixedMost : most > 0 ? power(most, 'ceil') : base;
        if (!(high > low)) high = low * base;
        return { least: low, most: high, step: base, minor: 0, log: base, reversed, count: 0, between: false };
    }
    let low = fixedLeast;
    let high = fixedMost;
    const span = most - least;
    if (Number.isNaN(low)) {
        // It starts at zero, unless its values are all far from it and near each other.
        if (least >= 0) low = !whole && most > 0 && span / most <= 1 / 6 && span > 0 ? least - span * 0.05 : 0;
        else low = most <= 0 && !whole && span / -least <= 1 / 6 && span > 0 ? least - span * 0.05 : least - (Math.max(0, most) - least) * 0.05;
    }
    if (Number.isNaN(high)) {
        if (most <= 0) high = !whole && least < 0 && span / -least <= 1 / 6 && span > 0 ? most + span * 0.05 : 0;
        else high = most + (most - Math.min(low, least)) * 0.05;
        if (whole) high = 1;
    }
    if (whole && Number.isNaN(fixedLeast)) low = least < 0 ? -1 : 0;
    if (!(high > low)) {
        if (Number.isFinite(fixedMost) && !Number.isFinite(fixedLeast)) low = high - 1;
        else high = low + 1;
    }
    const step = fixedStep > 0 ? fixedStep : rounded((high - low) / Math.max(1, Math.min(10, room)));
    if (Number.isNaN(fixedLeast)) low = Math.floor(low / step + 1e-9) * step;
    if (Number.isNaN(fixedMost)) high = Math.ceil(high / step - 1e-9) * step;
    if (!(high > low)) high = low + step;
    // A step far too small for the axis' length would be thousands of lines.
    const kept = (high - low) / step > MOST_TICKS ? rounded((high - low) / 10) : step;
    return { least: low, most: high, step: kept, minor: fixedMinor > 0 && (high - low) / fixedMinor < MOST_TICKS ? fixedMinor : kept / 5, log: 0, reversed, count: 0, between: false };
}

interface Axis {
    node: XmlNode | undefined;
    scale: Scale;
    /** What's written at each mark, or for each category. */
    texts: string[];
    marks: number[];
    /** It goes from side to side. */
    flat: boolean;
    run: DrawingRun;
    /** Its labels' turn, in degrees; as it comes out, when it doesn't say. */
    turn: number | null;
    /** One label in so many is written. */
    skip: number;
    /** Lines a label is broken in at the most. */
    lines: number;
    title: Title | null;
    /** How much its labels take, away from it. */
    depth: number;
    gone: boolean;
    above: { at: number; text: string }[][];
}
interface Title {
    paragraphs: DrawingParagraph[];
    turn: number;
    w: number;
    h: number;
    node: XmlNode;
}
/** Two axes and what's drawn between them. */
interface Pair {
    plots: Plot[];
    x: Axis;
    y: Axis;
    /** Columns lie on their side. */
    lying: boolean;
    count: number;
    /** Each axis crosses the other there: 0 to 1 along it. */
    xAt: number;
    yAt: number;
    dates: { least: number; of: Map<number, number> } | null;
}
interface Label {
    x: number;
    y: number;
    /** Where the text goes about that point. */
    align: 'center' | 'left' | 'right';
    line: 'top' | 'middle' | 'bottom';
    /** Where a line to it starts, when it's been moved away; and the pie it's of, that it isn't drawn to when it's inside. */
    from?: [number, number];
    pie?: [x: number, y: number, radius: number];
}
interface Key {
    text: string;
    /** Draws the sample beside it in a box. */
    draw(r: Rect): void;
    index: number;
    wide: boolean;
}

const MARKERS = ['diamond', 'square', 'triangle', 'x', 'star', 'circle', 'plus', 'dot', 'dash'];

export interface ChartOptions {
    cells?: Cells;
    /** Excel gives a chart a ground and an edge of its own when it doesn't say; on a page or a slide, it has none. */
    ground?: boolean;
    /** Draws what a kind of chart not known here has for a plot, where that goes. */
    inside?: (rect: Rect, fill: (index: number) => XmlNode) => void;
}

export class ChartDrawer<L extends PenLine> {
    private readonly reader: ChartReader;
    private readonly plots: Plot[];
    private readonly look: Look;
    private readonly chart: XmlNode | undefined;
    private readonly size: number;
    private readonly base: (XmlNode | undefined)[];
    private readonly later: (() => void)[] = [];
    private marks = 0;
    private labeled = 0;

    constructor(
        private readonly root: XmlNode,
        private readonly w: number,
        private readonly h: number,
        private readonly pen: ChartPen<L>,
        private readonly options: ChartOptions = {}
    ) {
        this.reader = new ChartReader(root, options.cells);
        this.plots = this.reader.plots();
        this.chart = child(root, 'c:chart');
        const own = elements(root).find((e) => e.name === 'mc:AlternateContent');
        // Office 2010's own number for it is 100 more.
        const style = Math.trunc(numberOf(said(root, 'c:style') ?? said(own, 'mc:Fallback', 'c:style'), 2));
        let highest = 0;
        for (const p of this.plots) for (const s of p.series) highest = Math.max(highest, this.varied(p) ? s.values.values.length - 1 : s.index);
        this.look = new Look(style >= 1 && style <= 48 ? style : 2, highest);
        const plain = node('a:lvl1pPr', {}, node('a:defRPr', { sz: '1000' }, node('a:solidFill', {}, scheme(this.look.text))));
        const all = styleOf(child(root, 'c:txPr'));
        this.base = [plain, all];
        this.size = pen.look(this.base).size;
    }

    draw(): void {
        const { pen, w, h, look, chart } = this;
        const all: Rect = { x: 0, y: 0, w, h };
        const ground = child(this.root, 'c:spPr');
        const own = this.options.ground ? look.area : null;
        this.box(all, ground, own?.fill ?? null, own?.line ?? null);
        if (!this.plots.length && !this.options.inside) {
            this.say('A chart with nothing in it', all);
            return;
        }
        if (this.reader.absent) pen.miss('values the chart has only the cells’ addresses of');
        if (this.plots.some((p) => p.deep)) pen.miss('depth: a 3-D chart is drawn flat');

        // Around the edge, then what's left between.
        const edge = Math.min(7, w / 30, h / 30);
        const room: Rect = { x: edge, y: edge, w: w - 2 * edge, h: h - 2 * edge };
        const title = this.titleOf();
        if (title) {
            const place = this.placed(child(title.node, 'c:layout'));
            const at: Rect = { x: place?.x ?? (w - title.w) / 2, y: place?.y ?? room.y, w: title.w, h: title.h };
            this.later.push(() => {
                this.box(at, child(title.node, 'c:spPr'), null, null);
                this.title(title, at.x + at.w / 2, at.y + at.h / 2);
            });
            if (!isOn(title.node, 'c:overlay') && !place) {
                room.y += title.h + edge;
                room.h -= title.h + edge;
            } else if (!isOn(title.node, 'c:overlay') && place?.y !== undefined && place.y < h / 3) {
                const to = Math.max(room.y, at.y + at.h);
                room.h -= to - room.y;
                room.y = to;
            }
        }
        this.legend(room);
        const area = child(chart, 'c:plotArea');
        const place = this.placed(child(area, 'c:layout'));
        const inner = said(area, 'c:layout', 'c:manualLayout', 'c:layoutTarget') === 'inner';
        const given = place && place.w && place.h ? { x: place.x ?? room.x, y: place.y ?? room.y, w: place.w, h: place.h } : null;
        const rect = given ?? room;
        if (rect.w < 4 || rect.h < 4) return;
        const round = this.plots.find((p) => /^(pie|doughnut|ofPie)$/.test(p.kind));
        if (this.options.inside) this.options.inside(rect, (i) => look.color(i));
        else if (round) this.round(round, rect, !!given);
        else if (this.plots.some((p) => p.kind === 'surface') && this.plots.length === 1) {
            pen.miss('a surface');
            this.say('A surface: not drawn here', rect);
        } else if (this.plots[0].kind === 'radar') this.radar(rect);
        else this.crossed(rect, !!given && inner);
        for (const f of this.later) f();
    }

    // ── Boxes, text and places ──────────────────────────────────────────────────────────────────────────────────────

    private box(r: Rect, properties: XmlNode | undefined, fill: Usual | null, line: Usual | null) {
        const { pen } = this;
        const path = new Path().rect(pen.m, r.x, r.y, r.x + r.w, r.y + r.h);
        pen.fill(path, properties, fill, [r.x, r.y, r.w, r.h]);
        const l = pen.line(properties, line);
        if (l) pen.stroke(path, l);
    }
    private say(text: string, r: Rect) {
        const run = { ...this.pen.look(this.base), text };
        this.pen.words([{ align: 'center', runs: [run] }], [r.x + r.w / 2, r.y + r.h / 2], [r.w, r.h], 0, 'middle', true);
    }

    /** A place given by hand, in shares of the chart. */
    private placed(layout: XmlNode | undefined): { x?: number; y?: number; w?: number; h?: number } | null {
        const l = child(layout, 'c:manualLayout');
        if (!l) return null;
        const share = (name: string) => {
            const v = numberOf(said(l, `c:${name}`), NaN);
            return Number.isFinite(v) && Math.abs(v) <= 2 ? v : undefined;
        };
        const at = (name: 'x' | 'y') => {
            const v = share(name);
            return v === undefined || said(l, `c:${name}Mode`) !== 'edge' ? undefined : v * (name === 'x' ? this.w : this.h);
        };
        const [x, y] = [at('x'), at('y')];
        const span = (name: 'w' | 'h', from: number | undefined) => {
            const v = share(name);
            if (v === undefined || v <= 0) return undefined;
            return said(l, `c:${name}Mode`) === 'edge' ? v * (name === 'w' ? this.w : this.h) - (from ?? 0) : v * (name === 'w' ? this.w : this.h);
        };
        return x === undefined && y === undefined ? null : { x, y, w: span('w', x), h: span('h', y) };
    }

    /** A title's text, and how much room it takes; `otherwise` is what it says when it doesn't say. */
    private titled(e: XmlNode | undefined, otherwise: string, times: number, turn: number, most: number): Title | null {
        if (!e) return null;
        const rich = child(e, 'c:tx', 'c:rich');
        const first = node('a:lvl1pPr', {}, node('a:defRPr', { sz: String(Math.round(this.size * times * 100)), b: '1' }));
        const styles = [...this.base, first, styleOf(child(e, 'c:txPr'))];
        const text = rich ? '' : this.reader.text(child(e, 'c:tx')) || otherwise;
        if (!rich && !text) return null;
        const paragraphs = this.pen.paragraphs(rich ?? plain(text), styles);
        if (!paragraphs.some((p) => p.runs.some((r) => r.text.trim()))) return null;
        for (const p of paragraphs) p.align ??= 'center';
        const own = turnOf(rich ?? child(e, 'c:txPr'));
        const angle = own ?? turn;
        const { w, h } = this.measured(paragraphs, Math.abs(angle) === 90 ? this.h * 0.9 : most);
        return { paragraphs, turn: angle, w, h, node: e };
    }
    /** About how much room paragraphs take, broken at `most`. */
    private measured(paragraphs: DrawingParagraph[], most: number): { w: number; h: number } {
        let [w, h] = [0, 0];
        for (const p of paragraphs.slice(0, 200)) {
            let [line, tall, lines] = [0, 0, 1];
            for (const r of p.runs.slice(0, 200)) {
                tall = Math.max(tall, r.size);
                r.text.split('\n').forEach((s, i) => {
                    if (i) [lines, line] = [lines + 1, 0];
                    line += widthOf(s, r.size, r.bold);
                    w = Math.max(w, Math.min(most, line));
                });
            }
            h += Math.max(lines, Math.ceil(line / Math.max(1, most) - 0.02)) * tall * LINE;
        }
        // A little to spare: the font itself decides, and only where it's drawn.
        return { w: Math.min(most, w * 1.08 + 4), h };
    }
    private title(t: Title, x: number, y: number) {
        this.pen.words(t.paragraphs, [x, y], [t.w, t.h], t.turn, 'middle', true);
    }

    private titleOf(): Title | null {
        const e = child(this.chart, 'c:title');
        const gone = isOn(this.chart, 'c:autoTitleDeleted');
        const series = this.plots.flatMap((p) => p.series);
        // A chart of one series is called by its name.
        const own = series.length === 1 ? series[0].name : '';
        if (!e && (gone || !own)) return null;
        return this.titled(e ?? node('c:title'), own || 'Chart Title', 1.2, 0, this.w * 0.8);
    }

    private styles(e: XmlNode | undefined): (XmlNode | undefined)[] {
        return [...this.base, styleOf(child(e, 'c:txPr'))];
    }

    // ── Colors ──────────────────────────────────────────────────────────────────────────────────────────────────────

    /** Its points are each in a color of their own. */
    private varied(p: Plot): boolean {
        return p.vary && (p.series.length === 1 || /^(pie|doughnut|ofPie)$/.test(p.kind)) && p.kind !== 'area' && p.kind !== 'radar';
    }
    private pointFill(p: Plot, s: Series, i: number): { properties: XmlNode | undefined; fill: Usual; line: Usual | null } {
        const own = child(s.points.get(i), 'c:spPr');
        const index = this.varied(p) ? i : s.index;
        // One point's own look says no more than what's different in it.
        const all = child(s.node, 'c:spPr');
        const properties =
            own && all ? { ...own, children: [...own.children, ...all.children.filter((c) => typeof c !== 'string' && !elements(own).some((o) => slot(o.name) === slot(c.name)))] } : (own ?? all);
        return { properties, fill: this.look.fill(index), line: this.look.edge(index) };
    }
    private paint(path: Path, p: Plot, s: Series, i: number, box: [number, number, number, number], v = 0) {
        const { properties, fill, line } = this.pointFill(p, s, i);
        const turned = v < 0 && said(s.node, 'c:invertIfNegative') !== undefined && isOn(s.node, 'c:invertIfNegative') && !child(s.points.get(i), 'c:spPr');
        // White, unless Excel 2010 or later has written what else.
        const other = turned && [...descendants(child(s.node, 'c:extLst'))].find((e) => e.name === 'c14:invertSolidFillFmt');
        if (turned) this.pen.fill(path, other ? child(other, 'c14:spPr') : undefined, { color: scheme('bg1'), theme: 1 }, box);
        else this.pen.fill(path, properties, fill, box);
        const l = this.pen.line(properties, line);
        if (l) this.pen.stroke(path, l);
    }

    // ── The legend ──────────────────────────────────────────────────────────────────────────────────────────────────

    private keys(): Key[] {
        const out: Key[] = [];
        for (const p of this.plots) {
            if (/^(pie|doughnut|ofPie)$/.test(p.kind) || (this.varied(p) && p.kind === 'bar')) {
                const s = p.series[0];
                const count = Math.max(0, ...p.series.map((x) => x.values.values.length));
                for (let i = 0; s && i < Math.min(count, 200); i++)
                    out.push({
                        text: s.labels?.texts[i] || String(i + 1),
                        index: out.length,
                        wide: false,
                        draw: (r) => this.paint(new Path().rect(this.pen.m, r.x, r.y, r.x + r.w, r.y + r.h), p, s, i, [r.x, r.y, r.w, r.h]),
                    });
                if (p.kind !== 'bar') return out;
                continue;
            }
            const lined = /^(line|scatter|radar|stock)$/.test(p.kind) && said(p.node, 'c:radarStyle') !== 'filled';
            for (const s of p.series) {
                if (out.length >= 200) return out;
                out.push({
                    text: called(s),
                    index: out.length,
                    wide: lined,
                    draw: (r) => {
                        if (!lined) return this.paint(new Path().rect(this.pen.m, r.x, r.y, r.x + r.w, r.y + r.h), p, s, -1, [r.x, r.y, r.w, r.h]);
                        const y = r.y + r.h / 2;
                        const line = this.lineOf(p, s, -1);
                        if (line) this.pen.stroke(new Path().move(this.pen.m, r.x, y).line(this.pen.m, r.x + r.w, y), line);
                        this.marker(p, s, -1, r.x + r.w / 2, y, r.h * 1.1);
                    },
                });
            }
            for (const s of p.series)
                for (const t of elements(s.node)) {
                    if (t.name !== 'c:trendline' || out.length >= 200) continue;
                    out.push({
                        text: child(t, 'c:name')
                            ? child(t, 'c:name')!
                                  .children.filter((c) => typeof c === 'string')
                                  .join('') || 'Trend'
                            : `${TRENDS[said(t, 'c:trendlineType') ?? 'linear'] ?? 'Trend'} (${called(s)})`,
                        index: 1e6,
                        wide: true,
                        draw: (r) => {
                            const line = this.pen.line(child(t, 'c:spPr'), this.look.other);
                            if (line) this.pen.stroke(new Path().move(this.pen.m, r.x, r.y + r.h / 2).line(this.pen.m, r.x + r.w, r.y + r.h / 2), line);
                        },
                    });
                }
        }
        return out;
    }

    /** Draws it, and takes its room from what's left for the plot. */
    private legend(room: Rect) {
        const e = child(this.chart, 'c:legend');
        if (!e) return;
        const gone = new Set(elements(e).flatMap((x) => (x.name === 'c:legendEntry' && isOn(x, 'c:delete') ? [numberOf(said(x, 'c:idx'), -1)] : [])));
        let keys = this.keys().filter((k) => !gone.has(k.index));
        if (!keys.length) return;
        const side = said(e, 'c:legendPos') ?? 'r';
        const place = this.placed(child(e, 'c:layout'));
        const run = this.pen.look(this.styles(e));
        const tall = run.size * LINE;
        const wide = keys.some((k) => k.wide);
        const sample = wide ? run.size * 2.4 : run.size * 0.6;
        const before = sample + run.size * 0.45;
        const upright = place?.w && place.h ? place.h > place.w * 0.8 || place.h > tall * keys.length * 0.95 : !/^[tb]$/.test(side);
        // Beside stacked columns, it's in the order they're piled up.
        if (upright && this.plots.length === 1 && /tacked/.test(this.plots[0].grouping) && said(this.plots[0].node, 'c:barDir') !== 'bar') keys = keys.toReversed();
        const widths = keys.map((k) => widthOf(k.text, run.size, run.bold) * 1.05 + 2);
        let r: Rect;
        /** Each one's place, from the legend's corner. */
        let at: [x: number, y: number, w: number, lines: number][] = [];
        if (upright) {
            const most = Math.max(20, place?.w ? place.w - before - 2 : this.w * 0.4 - before - run.size);
            const text = Math.min(most, Math.max(...widths));
            const gap = run.size * 0.35;
            let y = 0;
            for (const width of widths) {
                const lines = Math.min(4, Math.max(1, Math.ceil(width / text - 0.02)));
                at.push([0, y, text, lines]);
                y += lines * tall + gap;
            }
            y -= gap;
            const [w, h] = [text + before + 4, Math.min(y, this.h)];
            // Those there's no room for are left out, as Office does.
            at = at.filter((a) => a[1] + tall <= (place?.h ? this.h : room.h) + 1);
            r = { x: side === 'l' ? room.x : room.x + room.w - w, y: side === 'tr' ? room.y : Math.max(room.y, room.y + (room.h - h) / 2), w, h };
            if (place?.h && place.h > h) {
                const spare = (place.h - h) / keys.length;
                at.forEach((a, i) => (a[1] += spare * (i + 0.5)));
                r.h = place.h;
            }
        } else {
            const most = place?.w ?? room.w * 0.95;
            const gap = run.size * 1.1;
            const rows: { w: number; items: number[] }[] = [{ w: 0, items: [] }];
            widths.forEach((width, i) => {
                const need = Math.min(most, width + before);
                let row = rows[rows.length - 1];
                if (row.items.length && row.w + gap + need > most) rows.push((row = { w: 0, items: [] }));
                row.w += need + (row.items.length ? gap : 0);
                row.items.push(i);
            });
            const shown = rows.slice(0, Math.max(1, Math.floor((place?.h ?? this.h * 0.4) / tall + 0.3)));
            const w = Math.max(...shown.map((x) => x.w));
            shown.forEach((row, k) => {
                let x = (w - row.w) / 2;
                for (const i of row.items) {
                    at[i] = [x, k * tall * 1.1, Math.min(most, widths[i] + before) - before, 1];
                    x += Math.min(most, widths[i] + before) + gap;
                }
            });
            const h = shown.length * tall * 1.1;
            r = { x: room.x + (room.w - w) / 2, y: side === 't' ? room.y : room.y + room.h - h, w, h };
        }
        const natural = { ...r };
        if (place) {
            r.x = place.x ?? r.x;
            r.y = place.y ?? r.y;
        }
        const edge = run.size * 0.4;
        this.later.push(() => {
            this.box({ x: r.x - 2, y: r.y - 1, w: Math.max(r.w, place?.w ?? 0) + 4, h: Math.max(r.h, place?.h && !upright ? place.h : 0) + 2 }, child(e, 'c:spPr'), null, null);
            const [ox, oy] = [place?.w && !upright ? Math.max(0, (place.w - r.w) / 2) : 0, place?.h && !upright ? Math.max(0, (place.h - r.h) / 2) : 0];
            at.forEach((a, i) => {
                if (!a) return;
                const [x, y, w, lines] = a;
                const top = r.y + y + oy;
                const small = Math.min(sample, wide ? sample : run.size * 0.6);
                this.pen.words([{ runs: [{ ...run, text: keys[i].text.slice(0, 300) }] }], [r.x + ox + x + before + w / 2, top + (lines * tall) / 2], [w + 2, lines * tall], 0, 'middle', lines > 1);
                const high = run.size * 0.6;
                keys[i].draw({ x: r.x + ox + x + (keys[i].wide ? 0 : (sample - Math.min(small, high)) / 2), y: top + (tall - high) / 2, w: keys[i].wide ? sample : Math.min(small, high), h: high });
            });
        });
        if (isOn(e, 'c:overlay')) return;
        // One moved by hand leaves the plot where it'd have been; near its own side, it still needs the room.
        if (side === 't') {
            const by = Math.max(0, natural.h + edge);
            room.y += by;
            room.h -= by;
        } else if (side === 'b') room.h -= natural.h + edge;
        else if (side === 'l') {
            room.x += natural.w + edge * 2;
            room.w -= natural.w + edge * 2;
        } else room.w -= natural.w + edge * 2;
    }

    // ── Charts with axes ────────────────────────────────────────────────────────────────────────────────────────────

    private crossed(rect: Rect, fixed: boolean) {
        const { pen } = this;
        const area = child(this.chart, 'c:plotArea');
        const axes = new Map(elements(area).flatMap((e): [string, XmlNode][] => (/^c:(cat|val|date|ser)Ax$/.test(e.name) ? [[said(e, 'c:axId') ?? '', e]] : [])));
        const groups = new Map<string, Plot[]>();
        for (const p of this.plots) {
            if (/^(pie|doughnut|ofPie|radar|surface)$/.test(p.kind)) {
                pen.miss(`a ${p.kind} chart over another`);
                continue;
            }
            const key = p.axes.slice(0, 2).join();
            groups.set(key, [...(groups.get(key) ?? []), p]);
        }
        let inner = rect;
        let pairs: Pair[] = [];
        // How many numbers an axis has room for depends on its length, and that on how wide the numbers are.
        for (let pass = 0; pass < 3; pass++) {
            pairs = [...groups.values()].slice(0, 2).map((plots) => this.pair(plots, axes, inner));
            if (!pairs.length) return;
            const table = child(area, 'c:dTable');
            const tabled = table && !pairs[0].lying ? this.tableSize(table) : null;
            if (tabled) {
                // Its first row is the categories, in the axis' place.
                pairs[0].x.texts = [];
                pairs[0].x.above = [];
                pairs[0].x.depth = tabled.h;
            }
            if (fixed) break;
            const by = { l: 0, r: 0, t: 0, b: 0 };
            for (const p of pairs)
                for (const axis of [p.x, p.y]) {
                    const at = axis === p.x ? p.xAt : p.yAt;
                    const { side, inside } = this.sideOf(axis, at);
                    const across = axis.flat ? inner.h : inner.w;
                    const title = axis.title ? (axis.flat ? this.turnedSize(axis.title).h : this.turnedSize(axis.title).w) + 4 : 0;
                    const depth = Math.max(0, axis.depth - inside * across) + title;
                    const way = axis.flat ? (side ? 't' : 'b') : side ? 'r' : 'l';
                    by[way] = Math.max(by[way], depth);
                    // The first and last labels hang over the ends.
                    if (axis.gone || !axis.texts.length) continue;
                    if (axis.flat) {
                        const over = axis.scale.count && axis.scale.between ? 0 : Math.min(30, widthOf(axis.texts[axis.texts.length - 1] ?? '', axis.run.size) / 2);
                        by.r = Math.max(by.r, over);
                        by.l = Math.max(by.l, over);
                    } else {
                        by.t = Math.max(by.t, axis.run.size * 0.5);
                        by.b = Math.max(by.b, axis.run.size * 0.5);
                    }
                }
            if (tabled) by.l = Math.max(by.l, tabled.w);
            const most = 0.8;
            const [w, h] = [Math.max(rect.w * (1 - most), rect.w - by.l - by.r), Math.max(rect.h * (1 - most), rect.h - by.t - by.b)];
            inner = { x: rect.x + Math.min(by.l, rect.w - w), y: rect.y + Math.min(by.t, rect.h - h), w, h };
        }
        this.box(inner, child(area, 'c:spPr'), this.options.ground || this.look.style > 32 ? this.look.plot : null, null);
        const table = child(area, 'c:dTable');
        if (table) this.table(table, pairs[0], inner);
        for (const p of pairs) this.grid(p, inner);
        const order = ['area', 'bar', 'stock', 'line', 'scatter', 'bubble'];
        for (const p of pairs)
            for (const plot of p.plots.toSorted((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))) {
                if (plot.kind === 'bar') this.bars(plot, p, inner);
                else if (plot.kind === 'area') this.areas(plot, p, inner);
                else if (plot.kind === 'bubble') this.bubbles(plot, p, inner);
                else this.lines(plot, p, inner);
            }
        for (const p of pairs) for (const axis of [p.x, p.y]) this.axis(axis, axis === p.x ? p.xAt : p.yAt, inner);
    }
    /** The table of values beneath: a row for each series, a column for each category. */
    private tableSize(e: XmlNode): { w: number; h: number; run: DrawingRun; key: number; series: { p: Plot; s: Series }[] } {
        const run = this.pen.look(this.styles(e));
        const series = this.plots.flatMap((p) => p.series.map((s) => ({ p, s }))).slice(0, 50);
        const key = isOn(e, 'c:showKeys') ? run.size * 1.6 : 0;
        const names = Math.max(0, ...series.map(({ s }) => widthOf(called(s), run.size)));
        return { w: Math.min(this.w * 0.35, names * 1.1 + 6 + key), h: (series.length + 1) * run.size * LINE * 1.15, run, key, series };
    }
    private table(e: XmlNode, pair: Pair, r: Rect) {
        if (pair.lying) return this.pen.miss('the table of values beside it');
        const { pen } = this;
        const { w, run, key, series } = this.tableSize(e);
        const tall = run.size * LINE * 1.15;
        const count = pair.x.scale.count || pair.count;
        const [left, top, slot] = [r.x - w, r.y + r.h, r.w / Math.max(1, count)];
        const write = (text: string, x: number, y: number, width: number, align: 'left' | 'center') => {
            if (!text || this.labeled++ > MOST_LABELS) return;
            pen.words([{ align, runs: [{ ...run, text: text.slice(0, 200) }] }], [x + width / 2, y + tall / 2], [Math.max(1, width), tall], 0, 'middle', false);
        };
        const labels = series.find(({ s }) => s.labels)?.s.labels?.texts;
        const shown = Math.min(count, 200);
        const at = (i: number) => r.x + (pair.x.scale.reversed ? count - 1 - i : i) * slot;
        for (let i = 0; i < shown; i++) write(labels ? (labels[i] ?? '') : String(i + 1), at(i), top, slot, 'center');
        series.forEach(({ p, s }, k) => {
            const y = top + (k + 1) * tall;
            write(called(s), left + 3 + key, y, w - key - 3, 'left');
            if (key) {
                const small = run.size * 0.6;
                this.paint(new Path().rect(pen.m, left + 3, y + (tall - small) / 2, left + 3 + small, y + (tall + small) / 2), p, s, -1, [left + 3, y, small, small]);
            }
            for (let i = 0; i < shown; i++) {
                const v = s.values.values[i];
                if (typeof v === 'number') write(formatted(v, s.values.formats.get(i) ?? s.values.format, this.reader.from1904), at(i), y, slot, 'center');
            }
        });
        const line = pen.line(child(e, 'c:spPr'), this.look.axis);
        if (!line) return;
        const path = new Path();
        const foot = top + (series.length + 1) * tall;
        const { m } = pen;
        if (isOn(e, 'c:showHorzBorder')) for (let k = 1; k <= series.length; k++) path.move(m, left, top + k * tall).line(m, r.x + r.w, top + k * tall);
        if (isOn(e, 'c:showVertBorder')) for (let i = 0; i < shown; i++) path.move(m, r.x + i * slot, top).line(m, r.x + i * slot, foot);
        if (isOn(e, 'c:showOutline')) path.poly(m, [left, foot, left, top + tall, r.x, top + tall, r.x, top, r.x + r.w, top, r.x + r.w, foot], true);
        if (!path.empty) pen.stroke(path, line);
    }
    private turnedSize(t: Title): { w: number; h: number } {
        const a = (t.turn * Math.PI) / 180;
        return { w: Math.abs(Math.cos(a)) * t.w + Math.abs(Math.sin(a)) * t.h, h: Math.abs(Math.sin(a)) * t.w + Math.abs(Math.cos(a)) * t.h };
    }

    /** Which side of the plot an axis' labels are on (0: the left, or beneath), and how far into the plot they start. */
    private sideOf(axis: Axis, at: number): { side: 0 | 1; inside: number } {
        const where = said(axis.node, 'c:tickLblPos') ?? 'nextTo';
        if (where === 'low') return { side: 0, inside: 0 };
        if (where === 'high') return { side: 1, inside: 0 };
        return at >= 0.999 ? { side: 1, inside: 0 } : { side: 0, inside: at };
    }

    private pair(plots: Plot[], axes: Map<string, XmlNode>, r: Rect): Pair {
        const found = plots[0].axes.map((id) => axes.get(id)).filter((e): e is XmlNode => !!e);
        const crossed = plots.some((p) => p.kind === 'scatter' || p.kind === 'bubble');
        const values = found.filter((e) => e.name === 'c:valAx');
        const upright = (e: XmlNode) => /^[lr]$/.test(said(e, 'c:axPos') ?? '');
        const yNode = crossed ? (values.find(upright) ?? values[1]) : values[0];
        const xNode = crossed ? values.find((e) => e !== yNode) : found.find((e) => e !== yNode && e.name !== 'c:serAx');
        const lying = plots.some((p) => p.kind === 'bar' && said(p.node, 'c:barDir') === 'bar');
        const [xLong, yLong] = lying ? [r.h, r.w] : [r.w, r.h];

        // Categories, by number, or by date.
        const series = plots.flatMap((p) => p.series);
        let count = 0;
        for (const s of series) count = Math.max(count, s.values.values.length, s.labels?.texts.length ?? 0);
        const labels = series.map((s) => s.labels).find((l) => l?.texts.some(Boolean)) ?? null;
        const xRun = this.pen.look(this.styles(xNode));
        const yRun = this.pen.look(this.styles(yNode));
        let x: Axis;
        let dates: Pair['dates'] = null;
        const fits = (flat: boolean, long: number, run: DrawingRun, sample: string) => Math.floor(long / (flat ? Math.max(run.size * 2.2, widthOf(sample, run.size) * 1.3) : run.size * 1.7));
        if (crossed) {
            let [least, most] = [Infinity, -Infinity];
            for (const s of series)
                for (let i = 0; i < s.values.values.length; i++) {
                    if (s.values.values[i] === null) continue;
                    const v = s.across ? s.across.values[i] : i + 1;
                    if (v === null || v === undefined) continue;
                    least = Math.min(least, v);
                    most = Math.max(most, v);
                }
            const scale = scaleFor(xNode, least, most, fits(true, xLong, xRun, this.number(xNode, most, series[0]?.across)));
            x = this.valued(xNode, scale, true, xRun, series[0]?.across ?? null, xLong);
        } else {
            const scaling = child(xNode, 'c:scaling');
            const on = said(yNode, 'c:crossBetween') === 'midCat' && !plots.some((p) => p.kind === 'bar');
            const scale: Scale = { least: 0, most: 0, step: 1, minor: 0, log: 0, reversed: said(scaling, 'c:orientation') === 'maxMin', count: Math.max(1, count), between: !on };
            let texts = Array.from({ length: count }, (_, i) => (labels ? (labels.texts[i] ?? '') : String(i + 1)));
            const numbers = labels?.numbers;
            const format = said2(child(xNode, 'c:numFmt'));
            if (numbers && format && !isOn2(child(xNode, 'c:numFmt'), 'sourceLinked'))
                texts = texts.map((t, i) => (typeof numbers[i] === 'number' ? formatted(numbers[i], format, this.reader.from1904) : t));
            if (xNode?.name === 'c:dateAx' && numbers?.some((v) => typeof v === 'number')) dates = this.dates(xNode, numbers, scale);
            if (dates) texts = this.dateTexts(xNode!, scale, dates.least, format, xLong, xRun, !lying);
            x = this.categories(xNode, scale, texts, !lying, xRun, xLong, dates ? [] : (labels?.above ?? []), !!dates);
        }

        let [least, most] = [Infinity, -Infinity];
        const whole = plots.every((p) => p.grouping === 'percentStacked');
        for (const p of plots) {
            const [low, high] = this.span(p);
            least = Math.min(least, low);
            most = Math.max(most, high);
        }
        const first = series.find((s) => s.values.format)?.values ?? null;
        const flat = lying;
        const units = this.units(yNode);
        const scale = scaleFor(yNode, least, most, fits(flat, yLong, yRun, this.number(yNode, most / units.by, first)), whole);
        const y = this.valued(yNode, scale, flat, yRun, whole ? { values: [], format: '0%', formats: new Map() } : first, yLong, units.by);
        if (!y.title && units.text) y.title = this.titled(node('c:title'), units.text, 1, flat ? 0 : -90, r.w * 0.8);

        // Where an axis crosses the other is said by the one that does the crossing.
        const crossing = (own: XmlNode | undefined, other: Scale): number => {
            const at = numberOf(said(own, 'c:crossesAt'), NaN);
            const how = said(own, 'c:crosses') ?? 'autoZero';
            const [low, high] = other.reversed ? [1, 0] : [0, 1];
            if (Number.isFinite(at)) return between(other.count ? (other.between ? (at - 1) / other.count : along(other, at - 1)) : along(other, at), 0, 1);
            if (how === 'max') return high;
            if (how === 'min' || other.count || other.log) return low;
            return between(along(other, 0), 0, 1);
        };
        return { plots, x, y, lying, count, xAt: crossing(xNode, y.scale), yAt: crossing(yNode, x.scale), dates };
    }

    /** A date axis' ends and step, in days, months or years; categories go to their day. */
    private dates(axis: XmlNode, numbers: (number | null)[], scale: Scale): Pair['dates'] {
        const days = numbers.filter((v): v is number => typeof v === 'number');
        let [least, most] = [Infinity, -Infinity];
        for (const d of days) {
            least = Math.min(least, Math.floor(d));
            most = Math.max(most, Math.floor(d));
        }
        let near = Infinity;
        const sorted = [...new Set(days.map(Math.floor))].sort((a, b) => a - b);
        for (let i = 1; i < sorted.length; i++) near = Math.min(near, sorted[i] - sorted[i - 1]);
        const unit = said(axis, 'c:baseTimeUnit') ?? (near >= 365 ? 'years' : near >= 28 ? 'months' : 'days');
        const step = unit === 'years' ? 365.25 : unit === 'months' ? 30.4375 : 1;
        const from = numberOf(said(axis, 'c:scaling', 'c:min'), least);
        const to = numberOf(said(axis, 'c:scaling', 'c:max'), most);
        const count = Math.round((to - from) / step) + 1;
        if (!(count >= 1) || count > 1e6) return null;
        scale.count = count;
        const of = new Map<number, number>();
        numbers.forEach((v, i) => {
            if (typeof v === 'number') of.set(i, Math.round((Math.floor(v) - from) / step));
        });
        scale.step = step;
        return { least: from, of };
    }
    private dateTexts(axis: XmlNode, scale: Scale, from: number, format: string | undefined, long: number, run: DrawingRun, flat: boolean): string[] {
        const unit = scale.step;
        const code = format && !/^general$/i.test(format) ? format : 'm/d/yyyy';
        const each = numberOf(said(axis, 'c:majorUnit'), 0) * ({ days: 1, months: 30.4375, years: 365.25 }[said(axis, 'c:majorTimeUnit') ?? 'days'] ?? 1);
        const need = flat ? widthOf(formatted(from + 300, code, this.reader.from1904), run.size) * 1.2 : run.size * LINE;
        const some = Math.max(1, Math.ceil(need / (long / scale.count)));
        let step = each ? Math.max(1, Math.round(each / unit)) : some;
        if (each && (step * long) / scale.count < run.size) step = some;
        // Texts only at the marks: a year of days would otherwise be 365 of them.
        const out: string[] = [];
        for (let i = 0; i < scale.count && out.length < MOST_TICKS; i += step) {
            let day = from + i * unit;
            if (unit > 1) {
                // The same day of each month, or year.
                const d = new Date((Math.floor(from) + (this.reader.from1904 ? 1_462 : 0) - 25_569) * 86_400_000);
                const to = Date.UTC(d.getUTCFullYear() + (unit > 300 ? i : 0), d.getUTCMonth() + (unit > 300 ? 0 : i), Math.min(28, d.getUTCDate()));
                day = to / 86_400_000 + 25_569 - (this.reader.from1904 ? 1_462 : 0);
            }
            out.push(formatted(day, code, this.reader.from1904));
        }
        scale.minor = step;
        return out;
    }

    private units(axis: XmlNode | undefined): { by: number; text: string } {
        const e = child(axis, 'c:dispUnits');
        if (!e) return { by: 1, text: '' };
        const known = UNITS[said(e, 'c:builtInUnit') ?? ''];
        const by = known?.[0] ?? numberOf(said(e, 'c:custUnit'), 1);
        return { by: by > 0 ? by : 1, text: child(e, 'c:dispUnitsLbl') ? (known?.[1] ?? `× ${plainNumber(by)}`) : '' };
    }
    private number(axis: XmlNode | undefined, v: number, from: Numbers | null | undefined): string {
        const e = child(axis, 'c:numFmt');
        const own = said2(e);
        const format = own && (!isOn2(e, 'sourceLinked') || !from?.format) ? own : (from?.format ?? own);
        return formatted(Number(v.toPrecision(12)), format, this.reader.from1904);
    }

    private valued(e: XmlNode | undefined, scale: Scale, flat: boolean, run: DrawingRun, from: Numbers | null, long: number, by = 1): Axis {
        const marks = ticks(scale);
        const texts = marks.map((v) => this.number(e, v / by, from));
        const gone = isOn(e, 'c:delete') || !e;
        const shown = !gone && said(e, 'c:tickLblPos') !== 'none';
        const turn = turnOf(child(e, 'c:txPr'));
        const widest = texts.length ? maxOf(texts.map((t) => widthOf(t, run.size, run.bold))) : 0;
        const upright = turn !== null && Math.abs(turn) > 10;
        const a = ((turn ?? 0) * Math.PI) / 180;
        const [w, h] = upright
            ? [Math.abs(Math.cos(a)) * widest + Math.abs(Math.sin(a)) * run.size, Math.abs(Math.sin(a)) * widest + Math.abs(Math.cos(a)) * run.size * LINE]
            : [widest, run.size * LINE];
        const need = flat ? (upright ? run.size * LINE : widest + run.size * 0.5) : run.size * LINE * 0.9;
        const skip = Math.max(1, Math.ceil((need * (marks.length - 1)) / long - 0.05));
        return {
            node: e,
            scale,
            texts: shown ? texts : [],
            marks,
            flat,
            run,
            turn,
            skip,
            lines: 1,
            title: gone ? null : this.axisTitle(e, flat),
            depth: shown ? (flat ? h : w) + 5 : gone ? 0 : 3,
            gone,
            above: [],
        };
    }

    private categories(e: XmlNode | undefined, scale: Scale, texts: string[], flat: boolean, run: DrawingRun, long: number, above: Axis['above'], dated: boolean): Axis {
        const gone = isOn(e, 'c:delete') || !e;
        const shown = !gone && said(e, 'c:tickLblPos') !== 'none' && texts.some(Boolean);
        const slot = long / Math.max(1, dated ? texts.length : scale.count);
        const asked = Math.trunc(numberOf(said(e, 'c:tickLblSkip'), 0));
        let turn = turnOf(child(e, 'c:txPr'));
        const { size } = run;
        const widths = texts.map((t) => widthOf(t, size, run.bold));
        const widest = widths.length ? maxOf(widths) : 0;
        let [skip, lines, depth] = [Math.max(1, asked), 1, 0];
        // What a label can take of the plot at the most; it's cut short past that.
        const most = (flat ? this.h : this.w) * 0.4;
        if (!flat) {
            const wrapped = Math.min(widest, most);
            lines = Math.max(1, Math.min(4, Math.floor(slot / (size * LINE)), Math.ceil(widest / Math.max(1, wrapped))));
            if (!asked) skip = Math.max(1, Math.ceil((size * LINE * 0.85) / slot));
            depth = Math.min(most, wrapped);
            if (turn !== null && Math.abs(turn) > 60) depth = size * LINE;
        } else {
            const room = slot * skip;
            const word = texts.length ? maxOf(texts.map((t) => (t.length > 200 ? Infinity : Math.max(0, ...t.split(/[\s-]+/).map((s) => widthOf(s, size, run.bold)))))) : 0;
            if (turn === null) {
                if (widest <= room * 0.98 || texts.length === 1) lines = widest > room ? 3 : 1;
                else if (word <= room * 0.98 && !dated && !asked) lines = Math.min(6, Math.ceil((widest / room) * 1.25));
                else if (dated) skip = Math.max(1, Math.ceil((widest * 1.15) / slot));
                else turn = slot * skip > size * 1.4 ? -45 : -90;
            } else if (Math.abs(turn) < 10) {
                if (!asked && word > room) skip = Math.max(1, Math.ceil(word / slot));
                lines = Math.min(6, Math.max(1, Math.ceil((widest / (slot * skip)) * 1.2)));
            }
            if (turn !== null && Math.abs(turn) >= 10) {
                if (!asked) skip = Math.max(1, Math.ceil((size * 1.15) / slot));
                const a = (turn * Math.PI) / 180;
                depth = Math.min(most, Math.abs(Math.sin(a)) * widest + Math.abs(Math.cos(a)) * size * LINE);
            } else depth = lines * size * LINE;
        }
        const offset = (numberOf(said(e, 'c:lblOffset'), 100) / 100) * 4;
        depth = shown ? depth + offset + 1 + above.length * size * LINE * (shown ? 1 : 0) : gone ? 0 : 3;
        return { node: e, scale, texts: shown ? texts : [], marks: [], flat, run, turn, skip, lines, title: gone ? null : this.axisTitle(e, flat), depth, gone, above: shown ? above : [] };
    }
    private axisTitle(e: XmlNode | undefined, flat: boolean): Title | null {
        return this.titled(child(e, 'c:title'), 'Axis Title', 1, flat ? 0 : -90, this.w * 0.8);
    }

    /** From along the category axis and along the values', each 0 to 1, to the chart. */
    private at(p: Pair, r: Rect, u: number, v: number): [number, number] {
        return p.lying ? [r.x + v * r.w, r.y + r.h - u * r.h] : [r.x + u * r.w, r.y + r.h - v * r.h];
    }
    private place(p: Pair, i: number): number {
        return along(p.x.scale, p.dates ? (p.dates.of.get(i) ?? i) : i);
    }

    private grid(p: Pair, r: Rect) {
        const { pen } = this;
        for (const axis of [p.x, p.y])
            for (const [name, usual] of [
                ['c:minorGridlines', this.look.minor],
                ['c:majorGridlines', this.look.axis],
            ] as const) {
                const e = child(axis.node, name);
                const line = e && pen.line(child(e, 'c:spPr'), usual);
                if (!line) continue;
                const path = new Path();
                for (const at of name === 'c:minorGridlines' ? this.minorMarks(axis) : this.majorMarks(axis))
                    if (axis.flat) path.move(pen.m, r.x + at * r.w, r.y).line(pen.m, r.x + at * r.w, r.y + r.h);
                    else path.move(pen.m, r.x, r.y + r.h - at * r.h).line(pen.m, r.x + r.w, r.y + r.h - at * r.h);
                if (!path.empty) pen.stroke(path, line);
            }
    }
    /** Where its marks are, along it. */
    private majorMarks({ scale, marks, node: e }: Axis): number[] {
        if (!scale.count) return marks.map((v) => along(scale, v));
        const each = Math.max(1, Math.trunc(numberOf(said(e, 'c:tickMarkSkip'), 1)), Math.ceil(scale.count / MOST_TICKS), e?.name === 'c:dateAx' ? scale.minor : 1);
        const out: number[] = [];
        const count = scale.between ? scale.count + 1 : scale.count;
        for (let i = 0; i < count; i += each) out.push(scale.between ? i / scale.count : scale.count > 1 ? i / (scale.count - 1) : 0.5);
        return scale.reversed ? out.map((v) => 1 - v) : out;
    }
    private minorMarks(axis: Axis): number[] {
        const { scale } = axis;
        if (scale.count) return this.majorMarks(axis);
        if (!scale.log) return ticks(scale, scale.minor).map((v) => along(scale, v));
        return ticks(scale).flatMap((v) =>
            Array.from({ length: Math.max(0, Math.min(9, scale.log) - 1) }, (_, i) => v * (i + 2))
                .filter((x) => x < scale.most)
                .map((x) => along(scale, x))
        );
    }

    private axis(axis: Axis, at: number, r: Rect) {
        const { pen } = this;
        const { side, inside } = this.sideOf(axis, at);
        const outward = side ? 1 : -1;
        const { flat, run } = axis;
        // Along it, and away from it: to the chart.
        const point = (u: number, away: number, from = at): [number, number] => (flat ? [r.x + u * r.w, r.y + r.h - from * r.h - away] : [r.x + from * r.w + away, r.y + r.h - u * r.h]);
        if (!axis.gone) {
            const line = pen.line(child(axis.node, 'c:spPr'), this.look.axis);
            if (line) {
                const path = new Path().move(pen.m, ...point(0, 0)).line(pen.m, ...point(1, 0));
                const out = at >= 0.999 ? 1 : -1;
                for (const [name, marks, long] of [
                    ['c:majorTickMark', () => this.majorMarks(axis), 3.5],
                    ['c:minorTickMark', () => this.minorMarks(axis), 2.2],
                ] as const) {
                    const how = said(axis.node, name) ?? (name === 'c:majorTickMark' ? 'cross' : 'none');
                    if (how === 'none') continue;
                    for (const u of marks()) path.move(pen.m, ...point(u, how === 'out' ? 0 : -out * long)).line(pen.m, ...point(u, how === 'in' ? 0 : out * long));
                }
                pen.stroke(path, line);
            }
        }
        const from = side ? 1 : inside;
        const { scale, texts, skip, turn } = axis;
        const count = texts.length;
        const long = flat ? r.w : r.h;
        const slot = (long / Math.max(1, scale.count || count)) * skip;
        const tall = run.size * LINE;
        const gap = scale.count ? (numberOf(said(axis.node, 'c:lblOffset'), 100) / 100) * 4 : 4;
        const most = (flat ? this.h : this.w) * 0.4;
        const dated = scale.count && axis.node?.name === 'c:dateAx' && scale.count !== count;
        for (let i = 0; i < count; i += skip) {
            if (!texts[i]) continue;
            if (this.labeled++ > MOST_LABELS) return pen.miss('the rest of its labels');
            const u = scale.count ? along(scale, dated ? i * scale.minor : i) : along(scale, axis.marks[i]);
            if (u < -0.001 || u > 1.001) continue;
            const [x, y] = point(u, outward * gap, from);
            let text = texts[i].slice(0, 500);
            if (flat && turn !== null && Math.abs(turn) >= 10) {
                // Its near end is at the mark.
                while (text.length > 4 && widthOf(text, run.size, run.bold) * Math.abs(Math.sin((turn * Math.PI) / 180)) > most) text = `${text.slice(0, -Math.max(2, Math.ceil(text.length / 20)))}…`;
                const w = widthOf(text, run.size, run.bold) * 1.1 + 2;
                const a = (turn * Math.PI) / 180;
                const way = (turn > 0 ? 1 : -1) * -outward;
                const sideways = Math.abs(turn) >= 89 ? 0 : 1;
                const [cx, cy] = [x + (way * Math.cos(a) * w * sideways) / 2, y - outward * ((Math.abs(Math.sin(a)) * w) / 2 + (Math.abs(Math.cos(a)) * tall) / 2)];
                pen.words([{ align: way > 0 ? 'left' : 'right', runs: [{ ...run, text }] }], [cx, cy], [w, tall], turn, 'middle', false);
            } else if (flat) {
                const lines = axis.lines;
                const w = lines > 1 ? slot : Math.max(slot, widthOf(text, run.size) * 1.3);
                pen.words([{ align: 'center', runs: [{ ...run, text }] }], [x, y - (outward * lines * tall) / 2], [w, lines * tall], 0, side ? 'bottom' : 'top', lines > 1);
            } else {
                const w = scale.count ? Math.min(most, Math.max(20, widthOf(text, run.size, run.bold) * 1.15 + 2)) : widthOf(text, run.size) * 1.3 + 2;
                const high = Math.max(1, axis.lines) * tall;
                if (turn !== null && Math.abs(turn) > 60) pen.words([{ align: 'center', runs: [{ ...run, text }] }], [x + (outward * tall) / 2, y], [Math.max(slot, w), tall], turn, 'middle', false);
                else pen.words([{ align: side ? 'left' : 'right', runs: [{ ...run, text }] }], [x + (outward * w) / 2, y], [w, high], 0, 'middle', axis.lines > 1);
            }
        }
        if (axis.above.length) this.levels(axis, point, from, outward, tall, long);
        if (axis.title) {
            const place = this.placed(child(axis.title.node, 'c:layout'));
            const { w, h } = this.turnedSize(axis.title);
            const away = Math.max(0, axis.depth - inside * (flat ? r.h : r.w)) + (flat ? h : w) / 2 + 2;
            const [x, y] = point(0.5, outward * away, side ? 1 : 0);
            this.title(axis.title, place?.x !== undefined ? place.x + w / 2 : x, place?.y !== undefined ? place.y + h / 2 : y);
        }
    }

    /** The levels over the categories: each text in the middle of those it's for, with a line at either end. */
    private levels(axis: Axis, point: (u: number, away: number, from: number) => [number, number], from: number, outward: number, tall: number, long: number) {
        const { pen } = this;
        const count = axis.scale.count;
        const own = axis.depth - axis.above.length * tall;
        const line = pen.line(child(axis.node, 'c:spPr'), this.look.axis);
        const path = new Path();
        axis.above.forEach((level, k) => {
            const away = own + k * tall;
            level.forEach(({ at, text }, i) => {
                const to = Math.min(count, level[i + 1]?.at ?? count);
                if (at >= to || this.labeled++ > MOST_LABELS) return;
                const [a, b] = axis.scale.reversed ? [1 - at / count, 1 - to / count] : [at / count, to / count];
                const [x, y] = point((a + b) / 2, outward * (away + tall / 2), from);
                pen.words([{ align: 'center', runs: [{ ...axis.run, text: text.slice(0, 300) }] }], [x, y], [(Math.abs(b - a) * long) | 0, tall], axis.flat ? 0 : -90, 'middle', false);
                for (const u of [a, b]) path.move(pen.m, ...point(u, 0, from)).line(pen.m, ...point(u, outward * (away + tall), from));
            });
        });
        if (line && !path.empty) pen.stroke(path, line);
    }

    // ── What's plotted ──────────────────────────────────────────────────────────────────────────────────────────────

    /** Each series' values as they're drawn: one on another when they're stacked. From where, and to where. */
    private stacked(p: Plot): { from: number; to: number | null }[][] {
        const count = Math.max(0, ...p.series.map((s) => s.values.values.length));
        const piled = /tacked$/.test(p.grouping);
        if (!piled) return p.series.map((s) => s.values.values.map((v) => ({ from: 0, to: v })));
        const [up, down, sums] = [new Float64Array(count), new Float64Array(count), new Float64Array(count)];
        if (p.grouping === 'percentStacked') for (const s of p.series) s.values.values.forEach((v, i) => (sums[i] += Math.abs(v ?? 0)));
        return p.series.map((s) =>
            Array.from({ length: count }, (_, i) => {
                const raw = s.values.values[i] ?? 0;
                const v = p.grouping === 'percentStacked' ? (sums[i] ? raw / sums[i] : 0) : raw;
                // Columns below zero hang down in a pile of their own; lines and areas add up as they are.
                const pile = p.kind === 'bar' && v < 0 ? down : up;
                const from = pile[i];
                pile[i] += v;
                return { from, to: s.values.values[i] === null && p.kind === 'bar' ? null : pile[i] };
            })
        );
    }
    private readonly piles = new Map<Plot, ReturnType<ChartDrawer<L>['stacked']>>();
    private pile(p: Plot): ReturnType<ChartDrawer<L>['stacked']> {
        let v = this.piles.get(p);
        if (!v) this.piles.set(p, (v = this.stacked(p)));
        return v;
    }
    private span(p: Plot): [number, number] {
        let [least, most] = [Infinity, -Infinity];
        const blanksAreZero = this.blanks === 'zero' && p.kind !== 'bar' && p.kind !== 'scatter';
        this.pile(p).forEach((list, k) => {
            for (const { to } of list) {
                const v = to ?? (blanksAreZero ? 0 : null);
                if (v === null) continue;
                least = Math.min(least, v);
                most = Math.max(most, v);
            }
            for (const e of elements(p.series[k].node))
                if (e.name === 'c:errBars' && said(e, 'c:errDir') !== 'x')
                    list.forEach(({ to }, i) => {
                        if (to === null) return;
                        const [plus, minus] = this.error(e, p.series[k].values, i);
                        least = Math.min(least, to - minus);
                        most = Math.max(most, to + plus);
                    });
        });
        return [least, most];
    }
    private get blanks(): string {
        return said(this.chart, 'c:dispBlanksAs') ?? (child(this.chart, 'c:dispBlanksAs') ? 'zero' : 'gap');
    }

    private bars(p: Plot, pair: Pair, r: Rect) {
        const { pen } = this;
        const piled = /tacked$/.test(p.grouping);
        const count = pair.x.scale.count;
        const clusters = piled ? 1 : Math.max(1, p.series.length);
        const overlap = piled ? 0 : between(numberOf(said(p.node, 'c:overlap'), 0), -100, 100) / 100;
        const gap = between(numberOf(said(p.node, 'c:gapWidth'), 150), 0, 500) / 100;
        const slot = 1 / count;
        const wide = slot / (clusters - (clusters - 1) * overlap + gap);
        const offset = (slot - wide * (clusters - (clusters - 1) * overlap)) / 2;
        const values = this.pile(p);
        const connect = child(p.node, 'c:serLines');
        const joined = new Path();
        p.series.forEach((s, k) => {
            values[k].forEach(({ from, to }, i) => {
                if (to === null || this.full()) return;
                const middle = this.place(pair, i);
                if (middle < 0 || middle > 1) return;
                const start = middle - slot / 2 + offset + (piled ? 0 : (pair.x.scale.reversed ? clusters - 1 - k : k) * wide * (1 - overlap));
                // A column stands on the other axis, wherever that crosses.
                const foot = piled && from ? between(along(pair.y.scale, from), 0, 1) : pair.xAt;
                const top = between(along(pair.y.scale, to), 0, 1);
                const [a, b] = [this.at(pair, r, start, foot), this.at(pair, r, start + wide, top)];
                const [x, y, w, h] = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])];
                const v = s.values.values[i] ?? 0;
                this.paint(new Path().rect(pen.m, x, y, x + w, y + h), p, s, i, [x, y, w, h], v);
                const next = values[k][i + 1];
                if (connect && piled && next?.to !== null && next !== undefined) {
                    const across = this.at(pair, r, this.place(pair, i + 1) - slot / 2 + offset, between(along(pair.y.scale, next.to), 0, 1));
                    joined.move(pen.m, ...this.at(pair, r, start + wide, top)).line(pen.m, ...across);
                }
                this.label(
                    p,
                    s,
                    i,
                    (how) => {
                        const up = top >= foot ? 1 : -1;
                        const at = how === 'ctr' ? (top + foot) / 2 : how === 'inBase' ? foot : top;
                        const [lx, ly] = this.at(pair, r, start + wide / 2, at);
                        const away = how === 'ctr' ? 0 : how === 'inEnd' ? -up : up;
                        return pair.lying
                            ? { x: lx + away * 3, y: ly, align: !away ? 'center' : away > 0 ? 'left' : 'right', line: 'middle' }
                            : { x: lx, y: ly - away * 2, align: 'center', line: !away ? 'middle' : away > 0 ? 'bottom' : 'top' };
                    },
                    piled ? 'ctr' : 'outEnd'
                );
            });
            this.errors(p, s, pair, r, values[k], (i) => this.place(pair, i) - slot / 2 + offset + (piled ? 0.5 : k * (1 - overlap) + 0.5) * wide);
            this.trends(s, pair, r, (x) => along(pair.x.scale, x - 1));
        });
        const line = connect && !joined.empty ? pen.line(child(connect, 'c:spPr'), this.look.other) : null;
        if (line) pen.stroke(joined, line);
    }
    private full(): boolean {
        if (this.marks++ < MOST_MARKS) return false;
        if (this.marks === MOST_MARKS + 1) this.pen.miss('more points than are drawn here');
        return true;
    }

    private areas(p: Plot, pair: Pair, r: Rect) {
        const { pen } = this;
        const values = this.pile(p);
        const piled = /tacked$/.test(p.grouping);
        // The first is at the front when they're one behind another; when stacked they don't overlap.
        const order = p.series.map((_, k) => k);
        for (const k of order) {
            const s = p.series[k];
            const list = values[k];
            if (!list.length) continue;
            const top: number[] = [];
            const foot: number[] = [];
            list.slice(0, MOST_MARKS).forEach(({ from, to }, i) => {
                const u = this.place(pair, i);
                if (u < 0 || u > 1) return;
                top.push(...this.at(pair, r, u, between(along(pair.y.scale, to ?? 0), 0, 1)));
                foot.push(...this.at(pair, r, u, piled ? between(along(pair.y.scale, from), 0, 1) : pair.xAt));
            });
            const all = [...pairsOf(top), ...pairsOf(foot).reverse()].flat();
            this.paint(new Path().poly(pen.m, all, true), p, s, -1, [r.x, r.y, r.w, r.h]);
            list.forEach(({ from, to }, i) =>
                this.label(
                    p,
                    s,
                    i,
                    () => {
                        const [x, y] = this.at(pair, r, this.place(pair, i), between((along(pair.y.scale, to ?? 0) + (piled ? along(pair.y.scale, from) : pair.xAt)) / 2, 0, 1));
                        return { x, y, align: 'center', line: 'middle' };
                    },
                    'ctr'
                )
            );
        }
        this.drops(p, pair, r, values);
    }

    private lineOf(p: Plot, s: Series, i: number): L | null {
        const style = said(p.node, 'c:scatterStyle');
        const none = p.kind === 'stock' || (p.kind === 'scatter' && (style === 'marker' || style === 'none'));
        const { properties } = this.pointFill(p, s, i);
        return this.pen.line(properties, none ? null : this.look.stroke(this.varied(p) && i >= 0 ? i : s.index));
    }

    private lines(p: Plot, pair: Pair, r: Rect) {
        const { pen } = this;
        const values = this.pile(p);
        const range = child(p.node, 'c:hiLowLines');
        this.drops(p, pair, r, values);
        if (range) {
            const path = new Path();
            for (let i = 0; i < Math.min(pair.count, MOST_MARKS); i++) {
                const at = values.map((l) => l[i]?.to).filter((v): v is number => typeof v === 'number');
                if (at.length > 1)
                    path.move(pen.m, ...this.at(pair, r, this.place(pair, i), between(along(pair.y.scale, Math.min(...at)), 0, 1))).line(
                        pen.m,
                        ...this.at(pair, r, this.place(pair, i), between(along(pair.y.scale, Math.max(...at)), 0, 1))
                    );
            }
            const line = pen.line(child(range, 'c:spPr'), this.look.other);
            if (line && !path.empty) pen.stroke(path, line);
        }
        const bars = child(p.node, 'c:upDownBars');
        if (bars && values.length > 1) {
            const wide = 1 / pair.x.scale.count / (1 + between(numberOf(said(bars, 'c:gapWidth'), 150), 0, 500) / 100);
            values[0].slice(0, MOST_MARKS).forEach(({ to: from }, i) => {
                const to = values[values.length - 1][i]?.to;
                if (from === null || to === null || to === undefined) return;
                const u = this.place(pair, i);
                const [a, b] = [this.at(pair, r, u - wide / 2, between(along(pair.y.scale, from), 0, 1)), this.at(pair, r, u + wide / 2, between(along(pair.y.scale, to), 0, 1))];
                const up = to >= from;
                this.box(
                    { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(a[0] - b[0]), h: Math.abs(a[1] - b[1]) },
                    child(bars, up ? 'c:upBars' : 'c:downBars', 'c:spPr'),
                    this.look.bar(up),
                    this.look.axis
                );
            });
        }
        p.series.forEach((s, k) => {
            const smooth = isOn(s.node, 'c:smooth');
            const inside = (v: number) => v >= -0.0001 && v <= 1.0001;
            const at = (i: number): [number, number] | null => {
                let v = values[k][i]?.to ?? null;
                if (v === null && this.blanks === 'zero') v = 0;
                if (v === null || (pair.y.scale.log && v <= 0)) return null;
                let u: number;
                if (p.kind === 'scatter') {
                    const x = s.across ? s.across.values[i] : i + 1;
                    if (x === null || x === undefined) return null;
                    u = along(pair.x.scale, x);
                } else u = this.place(pair, i);
                // Far outside the plot, it's as good as at its edge.
                return this.at(pair, r, between(u, -5, 6), between(along(pair.y.scale, v), -5, 6));
            };
            const points = values[k].slice(0, MOST_MARKS).map((_, i) => at(i));
            // Runs of points with nothing missing between them; or all of them, when gaps are to be bridged.
            const runs: { i: number; at: [number, number] }[][] = [[]];
            points.forEach((q, i) => {
                if (q) runs[runs.length - 1].push({ i, at: q });
                else if (this.blanks !== 'span' && runs[runs.length - 1].length) runs.push([]);
            });
            const cut = points.some((q) => q && !(inside((q[0] - r.x) / r.w) && inside((q[1] - r.y) / r.h)));
            for (const run of runs) {
                if (run.length < 2) continue;
                // A piece of it with a look of its own is drawn by itself.
                let start = 0;
                for (let i = 1; i <= run.length; i++) {
                    if (i < run.length && !s.points.has(run[i].i) && !(i > 1 && s.points.has(run[i - 1].i))) continue;
                    if (i - 1 > start) this.pull(run.slice(start, i), smooth, this.lineOf(p, s, -1), cut ? r : null);
                    if (i < run.length && s.points.has(run[i].i)) {
                        this.pull(run.slice(i - 1, i + 1), false, this.lineOf(p, s, run[i].i), cut ? r : null);
                        start = i;
                    } else start = Math.max(start, i - 1);
                }
            }
            this.errors(p, s, pair, r, values[k], p.kind === 'scatter' ? (i) => along(pair.x.scale, s.across?.values[i] ?? i + 1) : (i) => this.place(pair, i));
            points.forEach((q, i) => {
                if (!q || !inside((q[0] - r.x) / r.w) || !inside((q[1] - r.y) / r.h) || values[k][i].to === null) return;
                if (this.full()) return;
                this.marker(p, s, i, q[0], q[1]);
                this.label(p, s, i, (how) => beside(q[0], q[1], how, 4), 'r');
            });
            this.trends(s, pair, r, p.kind === 'scatter' ? (x) => along(pair.x.scale, x) : (x) => along(pair.x.scale, x - 1), p.kind === 'scatter');
        });
    }

    /** A line through points: straight from one to the next, or a curve through them all. */
    private pull(run: { at: [number, number] }[], smooth: boolean, line: L | null, within: Rect | null) {
        if (!line || run.length < 2) return;
        const { m } = this.pen;
        const path = new Path().move(m, ...run[0].at);
        const cut = (v: [number, number]): [number, number] => (within ? [between(v[0], within.x, within.x + within.w), between(v[1], within.y, within.y + within.h)] : v);
        if (within) {
            // Only the part of each piece that's in the plot.
            const only = new Path();
            for (let i = 1; i < run.length; i++) {
                const q = clipped(run[i - 1].at, run[i].at, within);
                if (q) only.move(m, ...q[0]).line(m, ...q[1]);
            }
            if (!only.empty) this.pen.stroke(only, line);
            return;
        }
        for (let i = 1; i < run.length; i++) {
            const [a, b] = [run[i - 1].at, run[i].at];
            if (!smooth) {
                path.line(m, ...b);
                continue;
            }
            const [before, after] = [run[Math.max(0, i - 2)].at, run[Math.min(run.length - 1, i + 1)].at];
            path.curve(m, ...cut([a[0] + (b[0] - before[0]) / 6, a[1] + (b[1] - before[1]) / 6]), ...cut([b[0] - (after[0] - a[0]) / 6, b[1] - (after[1] - a[1]) / 6]), ...b);
        }
        this.pen.stroke(path, line);
    }

    private marker(p: Plot, s: Series, i: number, x: number, y: number, most = Infinity) {
        const own = child(s.points.get(i), 'c:marker');
        const e = own ?? child(s.node, 'c:marker');
        let kind = said(e, 'c:symbol') ?? said(child(s.node, 'c:marker'), 'c:symbol');
        const style = said(p.node, 'c:scatterStyle');
        if (kind === undefined) {
            // A line chart says once whether its lines have markers; the others have them.
            if (p.kind === 'line' && !isOn(p.node, 'c:marker')) return;
            if (p.kind === 'stock' || (p.kind === 'radar' && said(p.node, 'c:radarStyle') !== 'marker')) return;
            if (p.kind === 'scatter' && style === 'none') return;
            kind = 'auto';
        }
        if (kind === 'none') return;
        const index = this.varied(p) && i >= 0 ? i : s.index;
        if (kind === 'auto') kind = MARKERS[index % MARKERS.length];
        const size = Math.min(most, between(numberOf(said(e, 'c:size'), 5), 2, 72));
        const half = size / 2;
        const { m } = this.pen;
        const path = new Path();
        if (kind === 'circle') path.ellipse(m, x - half, y - half, x + half, y + half);
        else if (kind === 'diamond') path.poly(m, [x, y - half, x + half, y, x, y + half, x - half, y], true);
        else if (kind === 'triangle') path.poly(m, [x, y - half, x + half, y + half, x - half, y + half], true);
        else if (kind === 'dash') path.rect(m, x - half, y - size / 8, x + half, y + size / 8);
        else if (kind === 'dot') path.rect(m, x, y - size / 8, x + half, y + size / 8);
        else if (/^(x|star|plus)$/.test(kind)) {
            if (kind !== 'plus')
                path.move(m, x - half, y - half)
                    .line(m, x + half, y + half)
                    .move(m, x + half, y - half)
                    .line(m, x - half, y + half);
            if (kind !== 'x') path.move(m, x, y - half).line(m, x, y + half);
            if (kind === 'plus') path.move(m, x - half, y).line(m, x + half, y);
        } else path.rect(m, x - half, y - half, x + half, y + half);
        const properties = child(e, 'c:spPr');
        const open = /^(x|star|plus)$/.test(kind);
        if (!open) this.pen.fill(path, properties, this.look.fill(index), [x - half, y - half, size, size]);
        const line = this.pen.line(properties, { color: this.look.color(index), theme: 1 });
        if (line) this.pen.stroke(path, line);
    }

    private bubbles(p: Plot, pair: Pair, r: Rect) {
        const scale = between(numberOf(said(p.node, 'c:bubbleScale'), 100), 0, 300) / 100;
        const wide = said(p.node, 'c:sizeRepresents') === 'w';
        let most = 0;
        for (const s of p.series) for (const v of s.sizes?.values ?? []) most = Math.max(most, Math.abs(v ?? 0));
        const biggest = (Math.min(r.w, r.h) / 4) * scale;
        const less = isOn(p.node, 'c:showNegBubbles');
        for (const s of p.series)
            s.values.values.forEach((v, i) => {
                const x = s.across ? s.across.values[i] : i + 1;
                const size = s.sizes ? (s.sizes.values[i] ?? 0) : most || 1;
                if (v === null || x === null || x === undefined || !size || (size < 0 && !less) || this.full()) return;
                const share = Math.abs(size) / (most || 1);
                const half = (biggest * (wide ? share : Math.sqrt(share))) / 2;
                const [u, w] = [along(pair.x.scale, x), along(pair.y.scale, v)];
                if (u < 0 || u > 1 || w < 0 || w > 1) return;
                const [cx, cy] = this.at(pair, r, u, w);
                this.paint(new Path().ellipse(this.pen.m, cx - half, cy - half, cx + half, cy + half), p, s, i, [cx - half, cy - half, half * 2, half * 2]);
                this.label(p, s, i, (how) => beside(cx, cy, how, half + 2), 'r');
            });
    }

    private drops(p: Plot, pair: Pair, r: Rect, values: ReturnType<ChartDrawer<L>['stacked']>) {
        const e = child(p.node, 'c:dropLines');
        const line = e && this.pen.line(child(e, 'c:spPr'), this.look.other);
        if (!line) return;
        const path = new Path();
        for (let i = 0; i < Math.min(pair.count, MOST_MARKS); i++) {
            const most = Math.max(...values.map((l) => l[i]?.to ?? -Infinity));
            if (Number.isFinite(most))
                path.move(this.pen.m, ...this.at(pair, r, this.place(pair, i), pair.xAt)).line(this.pen.m, ...this.at(pair, r, this.place(pair, i), between(along(pair.y.scale, most), 0, 1)));
        }
        if (!path.empty) this.pen.stroke(path, line);
    }

    // ── Errors and trends ───────────────────────────────────────────────────────────────────────────────────────────

    /** How far an error bar goes, up and down. */
    private error(e: XmlNode, of: Numbers, i: number): [number, number] {
        const kind = said(e, 'c:errValType') ?? 'fixedVal';
        const type = said(e, 'c:errBarType') ?? 'both';
        const value = numberOf(said(e, 'c:val'), 0);
        let [plus, minus] = [0, 0];
        if (kind === 'cust') [plus, minus] = [this.custom(e, 'c:plus', i), this.custom(e, 'c:minus', i)];
        else if (kind === 'percentage') plus = minus = Math.abs(((of.values[i] ?? 0) * value) / 100);
        else if (kind === 'fixedVal') plus = minus = value;
        else {
            const list = of.values.filter((v): v is number => v !== null);
            const mean = list.reduce((a, b) => a + b, 0) / (list.length || 1);
            const spread = Math.sqrt(list.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, list.length - 1));
            plus = minus = kind === 'stdDev' ? spread * value : spread / Math.sqrt(list.length || 1);
        }
        return [type === 'minus' ? 0 : plus, type === 'plus' ? 0 : minus];
    }
    private readonly customs = new Map<XmlNode, (number | null)[]>();
    private custom(e: XmlNode, name: string, i: number): number {
        const at = child(e, name);
        if (!at) return 0;
        let list = this.customs.get(at);
        if (!list) {
            list = [];
            const cache = child(at, 'c:numRef', 'c:numCache') ?? child(at, 'c:numLit');
            for (const p of elements(cache).slice(0, MOST_MARKS)) {
                const k = numberOf(p.attributes.idx, -1);
                if (p.name === 'c:pt' && k >= 0 && k < MOST_MARKS && k % 1 === 0) list[k] = numberOf(child(p, 'c:v')?.children.join(''), 0);
            }
            this.customs.set(at, list);
        }
        // One for all of them is said once.
        return list[i] ?? (list.length === 1 ? (list[0] ?? 0) : 0);
    }
    private errors(p: Plot, s: Series, pair: Pair, r: Rect, values: { to: number | null }[], across: (i: number) => number) {
        for (const e of elements(s.node)) {
            if (e.name !== 'c:errBars') continue;
            const line = this.pen.line(child(e, 'c:spPr'), this.look.other);
            if (!line) continue;
            const sideways = said(e, 'c:errDir') === 'x' && p.kind === 'scatter';
            const path = new Path();
            const cap = isOn(e, 'c:noEndCap') ? 0 : 3;
            const { m } = this.pen;
            values.slice(0, 5_000).forEach(({ to }, i) => {
                if (to === null) return;
                const of = sideways ? (s.across ?? s.values) : s.values;
                const [plus, minus] = this.error(e, of, i);
                const own = sideways ? (s.across?.values[i] ?? i + 1) : to;
                for (const end of [own + plus, own - minus]) {
                    if (end === own) continue;
                    const v = along(pair.y.scale, sideways ? to : end);
                    const u = sideways ? along(pair.x.scale, end) : across(i);
                    const from = this.at(pair, r, across(i), between(along(pair.y.scale, to), 0, 1));
                    const [x, y] = this.at(pair, r, between(u, 0, 1), between(v, 0, 1));
                    path.move(m, ...from).line(m, x, y);
                    if (!cap) continue;
                    if (Math.abs(from[0] - x) > Math.abs(from[1] - y)) path.move(m, x, y - cap).line(m, x, y + cap);
                    else path.move(m, x - cap, y).line(m, x + cap, y);
                }
            });
            if (!path.empty) this.pen.stroke(path, line);
        }
    }

    private trends(s: Series, pair: Pair, r: Rect, across: (x: number) => number, scattered = false) {
        for (const e of elements(s.node)) {
            if (e.name !== 'c:trendline') continue;
            const line = this.pen.line(child(e, 'c:spPr'), this.look.other);
            const points: [number, number][] = [];
            s.values.values.slice(0, 10_000).forEach((v, i) => {
                const x = scattered && s.across ? s.across.values[i] : i + 1;
                if (v !== null && x !== null && x !== undefined) points.push([x, v]);
            });
            if (isOn(e, 'c:dispEq') || isOn(e, 'c:dispRSqr')) this.pen.miss('a trend’s equation');
            if (!line || points.length < 2) continue;
            const type = said(e, 'c:trendlineType') ?? 'linear';
            const out: [number, number][] = [];
            if (type === 'movingAvg') {
                const over = between(Math.trunc(numberOf(said(e, 'c:period'), 2)), 2, 255);
                let sum = 0;
                points.forEach(([x, y], i) => {
                    sum += y - (i >= over ? points[i - over][1] : 0);
                    if (i >= over - 1) out.push([x, sum / over]);
                });
            } else {
                const f = fitted(type, points, between(Math.trunc(numberOf(said(e, 'c:order'), 2)), 2, 6), numberOf(said(e, 'c:intercept'), NaN));
                if (!f) continue;
                let [least, most] = [Infinity, -Infinity];
                for (const [x] of points) [least, most] = [Math.min(least, x), Math.max(most, x)];
                least -= between(numberOf(said(e, 'c:backward'), 0), 0, 1e6);
                most += between(numberOf(said(e, 'c:forward'), 0), 0, 1e6);
                const pieces = type === 'linear' ? 1 : 60;
                for (let i = 0; i <= pieces; i++) {
                    const x = least + ((most - least) * i) / pieces;
                    const y = f(x);
                    if (Number.isFinite(y)) out.push([x, y]);
                }
            }
            this.pull(
                out.map(([x, y]) => ({ at: this.at(pair, r, between(across(x), -5, 6), between(along(pair.y.scale, y), -5, 6)) })),
                false,
                line,
                r
            );
        }
    }

    // ── Pies and rings ──────────────────────────────────────────────────────────────────────────────────────────────

    private round(p: Plot, rect: Rect, given: boolean) {
        const { pen } = this;
        const area = child(this.chart, 'c:plotArea');
        const rings = p.kind === 'doughnut' ? p.series.filter((s) => s.values.values.some((v) => v)) : p.series.slice(0, 1);
        if (!rings.length) return this.say('A chart with nothing in it', rect);
        this.box(rect, child(area, 'c:spPr'), null, null);
        const s = rings[0];
        const values = s.values.values.map((v) => Math.abs(v ?? 0));
        const total = values.reduce((a, b) => a + b, 0) || 1;
        const shows = (e: XmlNode | undefined) => ['c:showVal', 'c:showCatName', 'c:showPercent', 'c:showSerName'].some((k) => isOn(e, k));
        const labels = child(s.node, 'c:dLbls') ?? child(p.node, 'c:dLbls');
        const how = said(labels, 'c:dLblPos') ?? 'bestFit';
        let far = 0;
        for (let i = 0; i < Math.min(values.length, MOST_MARKS); i++) far = Math.max(far, this.explosion(s, i));
        const outside = p.kind !== 'doughnut' && labels && shows(labels) && how === 'outEnd';
        const run = pen.look(this.styles(labels));
        const beyond = p.kind !== 'doughnut' && labels && shows(labels) && how === 'bestFit' && values.some((v) => v && v / total < 0.06);
        const room = given ? 0 : outside ? run.size * 1.6 : beyond ? run.size * 1.2 : 0;
        const start = ((between(numberOf(said(p.node, 'c:firstSliceAng'), 0), 0, 360) - 90) * Math.PI) / 180;
        const flat = Math.min(rect.w, rect.h) / 2 - room;
        if (p.kind === 'ofPie') return this.ofPie(p, s, values, total, rect);
        const radius = Math.max(4, flat) / (1 + far);
        const [cx, cy] = [rect.x + rect.w / 2, rect.y + rect.h / 2];
        if (p.kind === 'doughnut') {
            const hole = between(numberOf(said(p.node, 'c:holeSize'), 10), 1, 90) / 100;
            const wide = (radius * (1 - hole)) / rings.length;
            rings.forEach((ring, k) => {
                const inside = radius * hole + wide * k;
                const list = ring.values.values.map((v) => Math.abs(v ?? 0));
                this.slices(p, ring, list, list.reduce((a, b) => a + b, 0) || 1, start, cx, cy, inside + wide, inside);
            });
        } else this.slices(p, s, values, total, start, cx, cy, radius, 0);
    }
    private explosion(s: Series, i: number): number {
        return between(numberOf(said(s.points.get(i), 'c:explosion') ?? said(s.node, 'c:explosion'), 0), 0, 400) / 100;
    }

    private slices(p: Plot, s: Series, values: number[], total: number, start: number, cx: number, cy: number, radius: number, hole: number, names = values.map((_, i) => i)) {
        const { m } = this.pen;
        let angle = start;
        values.forEach((v, k) => {
            const sweep = (v / total) * Math.PI * 2;
            const from = angle;
            angle += sweep;
            if (!sweep || this.full()) return;
            const i = names[k];
            const middle = from + sweep / 2;
            const out = this.explosion(s, i) * radius;
            const [x, y] = [cx + Math.cos(middle) * out, cy + Math.sin(middle) * out];
            const path = new Path();
            const whole = sweep > Math.PI * 2 - 1e-6;
            if (hole) {
                path.arc(m, x, y, radius, radius, from, sweep);
                if (whole) path.close();
                path.arc(m, x, y, hole, hole, from + sweep, -sweep, !whole).close();
            } else if (whole) path.ellipse(m, x - radius, y - radius, x + radius, y + radius);
            else path.move(m, x, y).arc(m, x, y, radius, radius, from, sweep, true).close();
            this.paint(path, p, s, i, [cx - radius, cy - radius, radius * 2, radius * 2]);
            this.label(
                p,
                s,
                i,
                (how, w, h, apart) => {
                    const line = { from: [x + Math.cos(middle) * radius, y + Math.sin(middle) * radius], pie: [x, y, radius] } satisfies Partial<Label>;
                    if (hole) return { x: x + (Math.cos(middle) * (radius + hole)) / 2, y: y + (Math.sin(middle) * (radius + hole)) / 2, align: 'center', line: 'middle', ...line };
                    // Inside when it fits its slice there, and outside when it doesn't.
                    const at = radius * 0.72;
                    const fits =
                        sweep > Math.PI || 2 * at * Math.sin(Math.min(Math.PI / 2, sweep / 2)) > Math.max(h, Math.min(w, Math.abs(Math.sin(middle)) * w + Math.abs(Math.cos(middle)) * h)) * 1.05;
                    if (how === 'ctr') return { x: x + Math.cos(middle) * radius * 0.5, y: y + Math.sin(middle) * radius * 0.5, align: 'center', line: 'middle' };
                    // One moved by hand is moved from outside, as LibreOffice has found Office to do.
                    if (how === 'inEnd' || (how === 'bestFit' && fits && !apart))
                        return {
                            x: x + Math.cos(middle) * (radius - Math.min(radius * 0.4, h / 2 + (Math.abs(Math.cos(middle)) * w) / 2 + 2)),
                            y: y + Math.sin(middle) * (radius - Math.min(radius * 0.4, h / 2 + (Math.abs(Math.cos(middle)) * w) / 2 + 2)),
                            align: 'center',
                            line: 'middle',
                        };
                    const beyond = radius + 4;
                    return { x: x + Math.cos(middle) * (beyond + w / 2), y: y + Math.sin(middle) * (beyond + h / 2), align: 'center', line: 'middle', ...line };
                },
                hole ? 'ctr' : 'bestFit',
                v / total
            );
        });
    }

    /** A pie whose small slices are drawn again beside it, as a pie or a column of their own. */
    private ofPie(p: Plot, s: Series, values: number[], total: number, rect: Rect) {
        const { pen } = this;
        const kind = said(p.node, 'c:splitType') ?? 'auto';
        const at = numberOf(said(p.node, 'c:splitPos'), 0);
        const last = kind === 'pos' ? at : Math.ceil(values.length / 3);
        const chosen = new Set(elements(child(p.node, 'c:custSplit')).map((e) => numberOf(e.attributes.val, -1)));
        const apart = values.map((v, i) => (kind === 'cust' ? chosen.has(i) : kind === 'percent' ? (v / total) * 100 < at : kind === 'val' ? v < at : i >= values.length - last));
        const [first, second] = [false, true].map((side) => values.map((_, i) => i).filter((i) => apart[i] === side));
        const rest = second.reduce((a, i) => a + values[i], 0);
        const share = between(numberOf(said(p.node, 'c:secondPieSize'), 75), 5, 200) / 100;
        const gap = between(numberOf(said(p.node, 'c:gapWidth'), 100), 0, 500) / 100;
        const radius = Math.min(rect.h / 2, rect.w / (2 + share * 2 + gap * share)) * 0.95;
        const small = radius * share;
        const cy = rect.y + rect.h / 2;
        const across = radius * 2 + gap * small + small * 2;
        const cx = rect.x + (rect.w - across) / 2 + radius;
        const x = cx + radius + gap * small;
        // What's drawn beside is one slice, facing it.
        const start = (Math.PI * rest) / total;
        this.slices(
            p,
            s,
            first.map((i) => values[i]),
            total,
            start,
            cx,
            cy,
            radius,
            0,
            first
        );
        if (!rest) return;
        const slice = new Path()
            .move(pen.m, cx, cy)
            .arc(pen.m, cx, cy, radius, radius, -start, start * 2, true)
            .close();
        const apart1 = this.pointFill(p, s, values.length);
        pen.fill(slice, s.points.get(values.length) ? apart1.properties : undefined, apart1.fill, [cx - radius, cy - radius, radius * 2, radius * 2]);
        if (said(p.node, 'c:ofPieType') === 'bar') {
            let y = cy - small;
            for (const i of second) {
                const h = (values[i] / rest) * small * 2;
                this.paint(new Path().rect(pen.m, x, y, x + small, y + h), p, s, i, [x, y, small, h]);
                const middle = y + h / 2;
                this.label(p, s, i, () => ({ x: x + small / 2, y: middle, align: 'center', line: 'middle' }), 'ctr', values[i] / total);
                y += h;
            }
        } else
            this.slices(
                p,
                s,
                second.map((i) => values[i]),
                rest,
                -Math.PI / 2,
                x + small,
                cy,
                small,
                0,
                second
            );
        const lines = child(p.node, 'c:serLines');
        const line = lines && pen.line(child(lines, 'c:spPr'), this.look.other);
        if (!line) return;
        const [ex, ey] = [cx + Math.cos(start) * radius, Math.sin(start) * radius];
        const to = said(p.node, 'c:ofPieType') === 'bar' ? x : x + small;
        pen.stroke(
            new Path()
                .move(pen.m, ex, cy - ey)
                .line(pen.m, to, cy - small)
                .move(pen.m, ex, cy + ey)
                .line(pen.m, to, cy + small),
            line
        );
    }

    private radar(rect: Rect) {
        const { pen } = this;
        const plots = this.plots.filter((p) => p.kind === 'radar');
        const axes = new Map(elements(child(this.chart, 'c:plotArea')).map((e) => [said(e, 'c:axId') ?? '', e]));
        const own = plots[0].axes.map((id) => axes.get(id));
        const [xNode, yNode] = [own.find((e) => e?.name !== 'c:valAx'), own.find((e) => e?.name === 'c:valAx')];
        const series = plots.flatMap((p) => p.series);
        const count = Math.min(1_000, Math.max(0, ...series.map((s) => s.values.values.length)));
        if (!count) return this.say('A chart with nothing in it', rect);
        let [least, most] = [Infinity, -Infinity];
        for (const s of series) for (const v of s.values.values) if (v !== null) [least, most] = [Math.min(least, v), Math.max(most, v)];
        const run = pen.look(this.styles(xNode));
        const yRun = pen.look(this.styles(yNode));
        const labels = series.map((s) => s.labels).find(Boolean)?.texts;
        const shown = !isOn(xNode, 'c:delete');
        const radius = Math.max(
            4,
            Math.min(
                rect.h / 2 - (shown ? run.size * LINE * 1.3 : 0),
                rect.w / 2 - (shown ? Math.min(rect.w / 3.5, Math.max(0, ...(labels ?? []).slice(0, 1_000).map((t) => widthOf(t, run.size) * 1.15 + 6))) : 0)
            )
        );
        const scale = scaleFor(yNode, least, most, Math.floor(radius / (yRun.size * 1.3)));
        const [cx, cy] = [rect.x + rect.w / 2, rect.y + rect.h / 2];
        const at = (i: number, v: number): [number, number] => {
            const a = (i / count) * Math.PI * 2 - Math.PI / 2;
            const d = between(along(scale, v), 0, 1) * radius;
            return [cx + Math.cos(a) * d, cy + Math.sin(a) * d];
        };
        const lines = child(yNode, 'c:majorGridlines');
        const grid = lines && pen.line(child(lines, 'c:spPr'), this.look.axis);
        if (grid) for (const v of ticks(scale)) if (v > scale.least) pen.stroke(new Path().poly(pen.m, Array.from({ length: count }, (_, i) => at(i, v)).flat(), true), grid);
        const spokes = isOn(yNode, 'c:delete') ? null : pen.line(child(yNode, 'c:spPr'), this.look.axis);
        if (spokes) {
            const path = new Path();
            for (let i = 0; i < count; i++) path.move(pen.m, cx, cy).line(pen.m, ...at(i, scale.most));
            pen.stroke(path, spokes);
        }
        for (const p of plots)
            for (const s of p.series) {
                const points = s.values.values.slice(0, count).map((v, i) => (v === null ? null : at(i, v)));
                const all = points.filter((q): q is [number, number] => !!q);
                const path = new Path().poly(pen.m, all.flat(), points.length === count);
                if (said(p.node, 'c:radarStyle') === 'filled') this.paint(path, p, s, -1, [cx - radius, cy - radius, radius * 2, radius * 2]);
                else {
                    const line = this.lineOf(p, s, -1);
                    if (line && all.length > 1) pen.stroke(path, line);
                    points.forEach((q, i) => {
                        if (q) this.marker(p, s, i, ...q);
                    });
                }
                points.forEach((q, i) => {
                    if (q) this.label(p, s, i, (how) => beside(q[0], q[1], how, 4), 'outEnd');
                });
            }
        if (!isOn(yNode, 'c:delete') && said(yNode, 'c:tickLblPos') !== 'none')
            for (const v of ticks(scale)) {
                const [x, y] = at(0, v);
                const text = this.number(yNode, v, series[0].values);
                pen.words([{ align: 'right', runs: [{ ...yRun, text }] }], [x - 24, y], [40, yRun.size * LINE], 0, 'middle', false);
            }
        if (shown)
            for (let i = 0; i < count; i++) {
                const a = (i / count) * Math.PI * 2 - Math.PI / 2;
                const text = labels ? (labels[i] ?? '') : String(i + 1);
                const w = widthOf(text, run.size) * 1.15 + 2;
                pen.words(
                    [{ align: 'center', runs: [{ ...run, text }] }],
                    [cx + Math.cos(a) * (radius + 4 + w / 2), cy + Math.sin(a) * (radius + 6 + (run.size * LINE) / 2)],
                    [w, run.size * LINE],
                    0,
                    'middle',
                    false
                );
            }
    }

    // ── Labels on the values ────────────────────────────────────────────────────────────────────────────────────────

    /** Writes what's asked for beside a point: its value, its category, its series, its share. */
    private label(p: Plot, s: Series, i: number, place: (how: string, w: number, h: number, apart: boolean) => Label, usual: string, share = 0) {
        const all = this.labelsOf(p, s);
        if (!all) return;
        const own = all.each.get(i);
        if (own && isOn(own, 'c:delete')) return;
        const from = own ?? all.all;
        if (!own && (!all.all || isOn(all.all, 'c:delete'))) return;
        const on = (name: string) => isOn(from, name, false);
        const v = s.values.values[i];
        const said1 = child(from, 'c:numFmt') ?? child(all.all, 'c:numFmt');
        const code = said2(said1);
        const linked = isOn2(said1, 'sourceLinked') || !code;
        const x = s.across?.values[i];
        const parts: Record<string, string> = {
            SERIESNAME: s.name,
            CATEGORYNAME: s.labels?.texts[i] ?? (typeof x === 'number' ? plainNumber(x) : String(i + 1)),
            VALUE:
                v === null || v === undefined ? '' : formatted(v, linked || (code?.includes('%') && on('c:showPercent')) ? (s.values.formats.get(i) ?? s.values.format) : code, this.reader.from1904),
            PERCENTAGE: formatted(share, linked || !code?.includes('%') ? '0%' : code),
            CELLRANGE: this.rangeOf(s)[i] ?? '',
            BUBBLESIZE: plainNumber(s.sizes?.values[i] ?? NaN),
        };
        parts.XVALUE = parts.CATEGORYNAME;
        parts.YVALUE = parts.VALUE;
        const rich = child(from, 'c:tx', 'c:rich');
        const styles = [...this.base, styleOf(child(all.all, 'c:txPr')), own ? styleOf(child(own, 'c:txPr')) : undefined];
        let paragraphs: DrawingParagraph[];
        if (rich) {
            paragraphs = this.pen.paragraphs(filled(rich, parts), styles);
            for (const q of paragraphs) q.align ??= 'center';
        } else {
            const text = [
                [...descendants(child(from, 'c:extLst'))].some((e) => e.name === 'c15:showDataLabelsRange' && !/^(0|false)$/.test(e.attributes.val ?? '1')) ? parts.CELLRANGE : '',
                on('c:showSerName') ? parts.SERIESNAME : '',
                on('c:showCatName') ? parts.CATEGORYNAME : '',
                on('c:showVal') ? parts.VALUE : '',
                on('c:showPercent') ? parts.PERCENTAGE : '',
                on('c:showBubbleSize') ? parts.BUBBLESIZE : '',
            ]
                .filter(Boolean)
                .join(child(from, 'c:separator')?.children.join('') || (on('c:showPercent') && /^(pie|doughnut|ofPie)$/.test(p.kind) ? '\n' : ', '));
            if (!text) return;
            let run = own ? undefined : all.run;
            if (!run) run = this.pen.look(styles);
            if (!own) all.run = run;
            paragraphs = text.split('\n').map((t) => ({ align: 'center' as const, runs: [{ ...run, text: t.slice(0, 500) }] }));
        }
        if (this.labeled++ > MOST_LABELS) {
            if (this.labeled === MOST_LABELS + 2) this.pen.miss('the rest of its labels');
            return;
        }
        const { w, h } = this.measured(paragraphs, this.w * 0.3);
        const properties = child(from, 'c:spPr') ?? child(all.all, 'c:spPr');
        const turn = turnOf(rich ?? child(from, 'c:txPr') ?? child(all.all, 'c:txPr')) ?? 0;
        // The room it takes, turned.
        const [sin, cos] = [Math.abs(Math.sin((turn * Math.PI) / 180)), Math.abs(Math.cos((turn * Math.PI) / 180))];
        const [wide, tall] = [w * cos + h * sin, w * sin + h * cos];
        // One moved by hand says how far, in shares of the chart; or where it is.
        const moved = child(own, 'c:layout', 'c:manualLayout');
        const at = place(said(from, 'c:dLblPos') ?? said(all.all, 'c:dLblPos') ?? usual, wide, tall, !!moved);
        let [cx, cy] = [at.x + (at.align === 'left' ? wide / 2 : at.align === 'right' ? -wide / 2 : 0), at.y + (at.line === 'top' ? tall / 2 : at.line === 'bottom' ? -tall / 2 : 0)];
        if (moved) {
            const [x, y] = ['x', 'y'].map((k) => between(numberOf(said(moved, `c:${k}`), 0), -1, 1));
            cx = said(moved, 'c:xMode') === 'edge' ? x * this.w + wide / 2 : cx + x * this.w;
            cy = said(moved, 'c:yMode') === 'edge' ? y * this.h + tall / 2 : cy + y * this.h;
        }
        if (wide < this.w && tall < this.h) [cx, cy] = [between(cx, wide / 2, this.w - wide / 2), between(cy, tall / 2, this.h - tall / 2)];
        if (moved) this.leader(p, s, at, cx, cy, wide, tall);
        this.later.push(() => {
            if (properties) this.box({ x: cx - wide / 2 - 2, y: cy - tall / 2 - 1, w: wide + 4, h: tall + 2 }, properties, null, null);
            this.pen.words(paragraphs, [cx, cy], [w, h], turn, 'middle', w > this.w * 0.29);
        });
    }
    /** The line from a point to its label, when that's been moved away from it. */
    private leader(p: Plot, s: Series, { x, y, from = [x, y], pie }: Label, cx: number, cy: number, w: number, h: number) {
        const all = child(s.node, 'c:dLbls') ?? child(p.node, 'c:dLbls');
        // Pies always could have them; other charts since Excel 2013, which says so in a place of its own.
        const newer = [...descendants(child(all, 'c:extLst'))];
        if (pie ? !isOn(all, 'c:showLeaderLines') : !newer.some((e) => e.name === 'c15:showLeaderLines' && !/^(0|false)$/.test(e.attributes.val ?? '1'))) return;
        const to: [number, number] = [between(from[0], cx - w / 2, cx + w / 2), between(from[1], cy - h / 2, cy + h / 2)];
        if (Math.hypot(to[0] - from[0], to[1] - from[1]) < h || (pie && Math.hypot(to[0] - pie[0], to[1] - pie[1]) < pie[2])) return;
        const look = child(all, 'c:leaderLines') ?? newer.find((e) => e.name === 'c15:leaderLines');
        const line = this.pen.line(child(look, 'c:spPr'), this.look.other);
        if (line) this.pen.stroke(new Path().move(this.pen.m, ...from).line(this.pen.m, ...to), line);
    }
    /** Words from other cells, that labels can show (Excel 2013 on). */
    private rangeOf(s: Series): string[] {
        let list = this.ranges.get(s);
        if (!list) {
            this.ranges.set(s, (list = []));
            const cache = [...descendants(child(s.node, 'c:extLst'))].find((e) => e.name === 'c15:dlblRangeCache');
            for (const e of elements(cache).slice(0, MOST_MARKS)) {
                const at = numberOf(e.attributes.idx, -1);
                if (e.name === 'c:pt' && at >= 0 && at < MOST_MARKS && at % 1 === 0) list[at] = textIn(child(e, 'c:v'));
            }
        }
        return list;
    }
    private readonly ranges = new Map<Series, string[]>();
    private readonly labels = new Map<XmlNode, { all: XmlNode | undefined; each: Map<number, XmlNode>; run?: DrawingRun } | null>();
    private labelsOf(p: Plot, s: Series) {
        let found = this.labels.get(s.node);
        if (found === undefined) {
            const all = child(s.node, 'c:dLbls') ?? child(p.node, 'c:dLbls');
            const each = new Map<number, XmlNode>();
            for (const e of elements(all)) if (e.name === 'c:dLbl') each.set(numberOf(said(e, 'c:idx'), -1), e);
            this.labels.set(s.node, (found = all ? { all, each } : null));
        }
        return found;
    }
}

const TRENDS: Record<string, string> = { linear: 'Linear', log: 'Log.', exp: 'Expon.', power: 'Power', poly: 'Poly.', movingAvg: 'Moving average' };
const UNITS: Record<string, [number, string]> = {
    hundreds: [1e2, 'Hundreds'],
    thousands: [1e3, 'Thousands'],
    tenThousands: [1e4, 'x 10000'],
    hundredThousands: [1e5, 'x 100000'],
    millions: [1e6, 'Millions'],
    tenMillions: [1e7, 'x 10000000'],
    hundredMillions: [1e8, 'x 100000000'],
    billions: [1e9, 'Billions'],
    trillions: [1e12, 'Trillions'],
};

/** A series' name, or the one Excel gives those without. */
const called = (s: Series) => s.name || `Series${s.index + 1}`;
const said2 = (e: XmlNode | undefined) => e?.attributes.formatCode || undefined;
const isOn2 = (e: XmlNode | undefined, name: string) => /^(1|true|on)$/.test(e?.attributes[name] ?? '');
const slot = (name: string) => (/Fill$/.test(name) ? 'fill' : name);
const pairsOf = (list: number[]): [number, number][] => Array.from({ length: list.length / 2 }, (_, i) => [list[i * 2], list[i * 2 + 1]]);

/** A text's default look (c:txPr) as a list style's first level. */
export function styleOf(e: XmlNode | undefined): XmlNode | undefined {
    const p = child(e, 'a:p', 'a:pPr');
    return p && { ...p, name: 'a:lvl1pPr' };
}
/** The turn a text is given, in degrees; null when it's left to the program (which files write as -1000 degrees). */
function turnOf(e: XmlNode | undefined): number | null {
    const a = child(e, 'a:bodyPr')?.attributes;
    if (a?.vert === 'vert270') return -90;
    if (a?.vert === 'vert') return 90;
    const v = numberOf(a?.rot, NaN) / 60_000;
    return Number.isFinite(v) && Math.abs(v) <= 360 ? v : null;
}
const plain = (text: string): XmlNode => node('c:rich', {}, ...text.split('\n').map((t) => node('a:p', {}, node('a:r', {}, { name: 'a:t', attributes: {}, children: [t] }))));

/** A label's own text with its fields filled in: “[VALUE]” is what programs too old for them show. */
function filled(rich: XmlNode, parts: Record<string, string>): XmlNode {
    const change = (e: XmlNode): XmlNode => {
        if (e.name === 'a:fld' && Object.hasOwn(parts, e.attributes.type ?? ''))
            return { ...e, name: 'a:r', children: [...elements(e).filter((c) => c.name !== 'a:t'), { name: 'a:t', attributes: {}, children: [parts[e.attributes.type]] }] };
        return { ...e, children: e.children.map((c) => (typeof c === 'string' ? c : change(c))) };
    };
    return {
        ...rich,
        children: elements(rich)
            .slice(0, 100)
            .map((p) => (p.name === 'a:p' ? { ...p, children: elements(p).map((c) => (c.name === 'a:fld' ? change(c) : c)) } : p)),
    };
}

function beside(x: number, y: number, how: string, by: number): Label {
    if (how === 't' || how === 'outEnd') return { x, y: y - by, align: 'center', line: 'bottom' };
    if (how === 'b') return { x, y: y + by, align: 'center', line: 'top' };
    if (how === 'l') return { x: x - by, y, align: 'right', line: 'middle' };
    if (how === 'ctr') return { x, y, align: 'center', line: 'middle' };
    return { x: x + by, y, align: 'left', line: 'middle' };
}

/** The part of a line that's in a box. */
function clipped(a: [number, number], b: [number, number], r: Rect): [[number, number], [number, number]] | null {
    let [from, to] = [0, 1];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    for (const [p, q] of [
        [-dx, a[0] - r.x],
        [dx, r.x + r.w - a[0]],
        [-dy, a[1] - r.y],
        [dy, r.y + r.h - a[1]],
    ]) {
        if (!p) {
            if (q < -1e-6) return null;
            continue;
        }
        const t = q / p;
        if (p < 0) from = Math.max(from, t);
        else to = Math.min(to, t);
    }
    return from > to
        ? null
        : [
              [a[0] + from * dx, a[1] + from * dy],
              [a[0] + to * dx, a[1] + to * dy],
          ];
}

/** The curve of a kind that's nearest the points, by least squares; as Excel does, exponents and powers by their logarithms. */
export function fitted(type: string, points: [number, number][], order: number, intercept: number): ((x: number) => number) | null {
    const line = (list: [number, number][], through = NaN): [number, number] | null => {
        const count = list.length;
        if (count < 2) return null;
        let [sx, sy, sxx, sxy] = [0, 0, 0, 0];
        for (const [x, y] of list) {
            sx += x;
            sy += y;
            sxx += x * x;
            sxy += x * y;
        }
        if (Number.isFinite(through)) return sxx ? [(sxy - through * sx) / sxx, through] : null;
        const d = count * sxx - sx * sx;
        return d ? [(count * sxy - sx * sy) / d, (sy * sxx - sx * sxy) / d] : null;
    };
    if (type === 'poly') {
        // About the middle, and in units of the spread, so that high powers stay in reach.
        let [least, most] = [Infinity, -Infinity];
        for (const [x] of points) [least, most] = [Math.min(least, x), Math.max(most, x)];
        const [middle, by] = [(least + most) / 2, (most - least) / 2 || 1];
        const size = Math.min(order, points.length - 1) + 1;
        const rows = Array.from({ length: size }, () => new Array<number>(size + 1).fill(0));
        for (const [x, y] of points) {
            const powers = Array.from({ length: size }, (_, i) => ((x - middle) / by) ** i);
            for (let i = 0; i < size; i++) {
                for (let j = 0; j < size; j++) rows[i][j] += powers[i] * powers[j];
                rows[i][size] += powers[i] * y;
            }
        }
        for (let i = 0; i < size; i++) {
            let best = i;
            for (let j = i + 1; j < size; j++) if (Math.abs(rows[j][i]) > Math.abs(rows[best][i])) best = j;
            [rows[i], rows[best]] = [rows[best], rows[i]];
            if (Math.abs(rows[i][i]) < 1e-12) return null;
            for (let j = 0; j < size; j++) {
                if (j === i) continue;
                const f = rows[j][i] / rows[i][i];
                for (let k = i; k <= size; k++) rows[j][k] -= f * rows[i][k];
            }
        }
        const of = rows.map((row, i) => row[size] / row[i]);
        return (x) => of.reduce((sum, a, i) => sum + a * ((x - middle) / by) ** i, 0);
    }
    if (type === 'exp') {
        const f = line(
            points.filter(([, y]) => y > 0).map(([x, y]) => [x, Math.log(y)]),
            intercept > 0 ? Math.log(intercept) : NaN
        );
        return f && ((x) => Math.exp(f[0] * x + f[1]));
    }
    if (type === 'log' || type === 'power') {
        const list = points.filter(([x, y]) => x > 0 && (type === 'log' || y > 0));
        const f = line(list.map(([x, y]) => [Math.log(x), type === 'log' ? y : Math.log(y)]));
        return f && ((x) => (x > 0 ? (type === 'log' ? f[0] * Math.log(x) + f[1] : Math.exp(f[0] * Math.log(x) + f[1])) : NaN));
    }
    const f = line(points, intercept);
    return f && ((x) => f[0] * x + f[1]);
}
