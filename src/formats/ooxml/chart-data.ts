import { child, descendants, elements, textIn, type XmlNode } from '../../core/xml';
import { formatted, plainNumber } from './chart-numbers';

/**
 * What a chart shows: its series, each with its values and what they're for. A chart's values are cells of a workbook;
 * the chart has their addresses, and a copy of what was in them when it was last drawn. The copy is what's shown here.
 * Programs that don't write one leave it to Excel to read the cells: `cells` does that, for a workbook's own charts.
 *
 * ECMA-376 part 1, 21.2, "DrawingML - Charts".
 */

/** Values read of one chart, over all its series: more than there's room to draw. */
export const MOST_POINTS = 100_000;
/** Series drawn in one chart; Excel allows 255. */
export const MOST_SERIES = 500;

/** What's in a range of cells, one after another; null when there's no such range here. */
export type Cells = (formula: string) => { values: (number | string | null)[]; formats: (string | undefined)[]; columns?: number } | null;

export interface Numbers {
    values: (number | null)[];
    /** Its number format, and those of the values with one of their own. */
    format?: string;
    formats: Map<number, string>;
}
export interface Labels {
    texts: string[];
    /** The levels above it, nearest first: each text, and the first of the labels it's over. */
    above: { at: number; text: string }[][];
    /** As numbers, when that's what they are: dates, mostly. */
    numbers?: (number | null)[];
}
export type PlotKind = 'bar' | 'line' | 'area' | 'pie' | 'doughnut' | 'ofPie' | 'scatter' | 'bubble' | 'radar' | 'stock' | 'surface';
export interface Series {
    node: XmlNode;
    /** Which of the style's colors it takes, and which of the legend's entries it is. */
    index: number;
    order: number;
    name: string;
    labels: Labels | null;
    /** Along the axis, in a scatter chart. */
    across: Numbers | null;
    values: Numbers;
    sizes: Numbers | null;
    points: Map<number, XmlNode>;
}
export interface Plot {
    kind: PlotKind;
    node: XmlNode;
    /** Drawn with depth by Office. */
    deep: boolean;
    grouping: 'standard' | 'clustered' | 'stacked' | 'percentStacked';
    series: Series[];
    axes: string[];
    vary: boolean;
}

/** An element's "val". */
export const said = (node: XmlNode | undefined, ...names: string[]): string | undefined => child(node, ...names)?.attributes.val;
/** Whether an element that's a switch is on: there without a value, it is. */
export const isOn = (node: XmlNode | undefined, name: string, otherwise = false): boolean => {
    const e = child(node, name);
    return e ? !/^(0|false|off)$/.test(e.attributes.val ?? '1') : otherwise;
};
export const numberOf = (s: string | undefined, otherwise: number): number => {
    const v = s === undefined || s.trim() === '' ? NaN : Number(s.replace(/%$/, ''));
    return Number.isFinite(v) ? v : otherwise;
};

const KINDS: Record<string, PlotKind> = {
    barChart: 'bar',
    bar3DChart: 'bar',
    lineChart: 'line',
    line3DChart: 'line',
    areaChart: 'area',
    area3DChart: 'area',
    pieChart: 'pie',
    pie3DChart: 'pie',
    doughnutChart: 'doughnut',
    ofPieChart: 'ofPie',
    scatterChart: 'scatter',
    bubbleChart: 'bubble',
    radarChart: 'radar',
    stockChart: 'stock',
    surfaceChart: 'surface',
    surface3DChart: 'surface',
};

export class ChartReader {
    private room = MOST_POINTS;
    readonly from1904: boolean;
    /** Series without a copy of their values, and no cells here to read them from. */
    absent = 0;

    constructor(
        readonly root: XmlNode | null,
        private readonly cells?: Cells
    ) {
        this.from1904 = isOn(root ?? undefined, 'c:date1904');
    }

    /** A cache's points, each by its place, and how many places there are, the empty ones too: those take room as well. */
    private points(cache: XmlNode | undefined): { count: number; points: [at: number, node: XmlNode][] } {
        const found: [number, XmlNode][] = [];
        let last = -1;
        for (const e of elements(cache)) {
            const at = e.name === 'c:pt' ? numberOf(e.attributes.idx, -1) : -1;
            if (at < 0 || at % 1) continue;
            found.push([at, e]);
            last = Math.max(last, at);
        }
        const count = Math.max(0, Math.min(this.room, Math.trunc(numberOf(said(cache, 'c:ptCount'), last + 1))));
        this.room -= count;
        return { count, points: found.filter(([at]) => at < count) };
    }

    private numbers(node: XmlNode | undefined): Numbers | null {
        const ref = child(node, 'c:numRef') ?? child(node, 'c:strRef');
        const cache = child(ref, 'c:numCache') ?? child(ref, 'c:strCache') ?? child(node, 'c:numLit');
        // A copy with nothing in it is as good as none, when the cells are at hand.
        if (cache && !(this.cells && child(ref, 'c:f') && !elements(cache).some((e) => e.name === 'c:pt'))) {
            const { count, points } = this.points(cache);
            const values: (number | null)[] = new Array(count).fill(null);
            const formats = new Map<number, string>();
            for (const [at, e] of points) {
                const v = Number(textIn(child(e, 'c:v')).trim() || NaN);
                values[at] = Number.isFinite(v) ? v : null;
                if (e.attributes.formatCode) formats.set(at, e.attributes.formatCode);
            }
            return { values, format: textIn(child(cache, 'c:formatCode')) || undefined, formats };
        }
        const read = this.read(ref);
        if (!read) return null;
        return { values: read.values.map((v) => (typeof v === 'number' ? v : null)), format: read.formats.find(Boolean), formats: new Map() };
    }

    private read(ref: XmlNode | undefined): ReturnType<Cells> {
        const formula = textIn(child(ref, 'c:f')).trim();
        const found = formula && this.cells ? this.cells(formula) : null;
        if (!found) return null;
        const most = Math.max(0, this.room);
        this.room -= found.values.length;
        return { values: found.values.slice(0, most), formats: found.formats.slice(0, most) };
    }

    private labels(node: XmlNode | undefined): Labels | null {
        if (!node) return null;
        const levels = elements(child(node, 'c:multiLvlStrRef', 'c:multiLvlStrCache')).filter((e) => e.name === 'c:lvl');
        if (levels.length) {
            const all = child(node, 'c:multiLvlStrRef', 'c:multiLvlStrCache');
            const nearest = this.points(levels[0]);
            const texts: string[] = new Array(Math.max(nearest.count, Math.min(this.room, Math.max(0, Math.trunc(numberOf(said(all, 'c:ptCount'), 0)))))).fill('');
            this.room -= texts.length;
            for (const [at, e] of nearest.points) texts[at] = textIn(child(e, 'c:v'));
            const above = levels.slice(1, 5).map((level) =>
                this.points(level)
                    .points.map(([at, e]) => ({ at, text: textIn(child(e, 'c:v')) }))
                    .sort((a, b) => a.at - b.at)
            );
            return { texts, above };
        }
        const strings = child(node, 'c:strRef', 'c:strCache') ?? child(node, 'c:strLit');
        if (strings) {
            const { count, points } = this.points(strings);
            const texts: string[] = new Array(count).fill('');
            for (const [at, e] of points) texts[at] = textIn(child(e, 'c:v'));
            return { texts, above: [] };
        }
        if (child(node, 'c:numRef', 'c:numCache') || child(node, 'c:numLit')) {
            const v = this.numbers(node)!;
            return { texts: v.values.map((x, i) => (x === null ? '' : formatted(x, v.formats.get(i) ?? v.format, this.from1904))), above: [], numbers: v.values };
        }
        const read = this.read(child(node, 'c:strRef') ?? child(node, 'c:numRef') ?? child(node, 'c:multiLvlStrRef'));
        if (!read) return null;
        const texts = read.values.map((v, i) => (v === null ? '' : typeof v === 'number' ? formatted(v, read.formats[i], this.from1904) : v));
        return { texts, above: [], ...(read.values.some((v) => typeof v === 'number') ? { numbers: read.values.map((v) => (typeof v === 'number' ? v : null)) } : {}) };
    }

    /** What a title, or a series' name, says when it's a cell's text. */
    text(node: XmlNode | undefined): string {
        const own = child(node, 'c:v');
        if (own) return textIn(own);
        const cache = child(node, 'c:strRef', 'c:strCache');
        const out: string[] = [];
        if (cache) for (const [, e] of this.points(cache).points) out.push(textIn(child(e, 'c:v')));
        else for (const v of this.read(child(node, 'c:strRef'))?.values ?? []) if (v !== null) out.push(typeof v === 'number' ? plainNumber(v) : v);
        return out.join(' ').slice(0, 2_000);
    }

    /** The kinds of chart in it, each with its series: a chart can have lines over columns. */
    plots(): Plot[] {
        const out: Plot[] = [];
        let total = 0;
        for (const e of elements(child(this.root, 'c:chart', 'c:plotArea'))) {
            const kind = e.name.startsWith('c:') && Object.hasOwn(KINDS, e.name.slice(2)) ? KINDS[e.name.slice(2)] : undefined;
            if (!kind) continue;
            const series: Series[] = [];
            for (const s of elements(e)) {
                if (s.name !== 'c:ser' || ++total > MOST_SERIES) continue;
                const values = this.numbers(child(s, 'c:val') ?? child(s, 'c:yVal'));
                if (!values) this.absent++;
                const index = numberOf(said(s, 'c:idx'), series.length);
                const points = new Map<number, XmlNode>();
                for (const p of elements(s)) if (p.name === 'c:dPt') points.set(numberOf(said(p, 'c:idx'), -1), p);
                const xs = child(s, 'c:xVal');
                const across = this.numbers(xs);
                series.push({
                    node: s,
                    index: index >= 0 && index < 1e6 ? index : series.length,
                    order: numberOf(said(s, 'c:order'), series.length),
                    name: this.text(child(s, 'c:tx')),
                    labels: this.labels(child(s, 'c:cat') ?? (across?.values.some((v) => v !== null) ? undefined : xs)),
                    // Words along it, or nothing, count as 1, 2, 3.
                    across: across?.values.some((v) => v !== null) ? across : null,
                    values: values ?? { values: [], formats: new Map() },
                    sizes: this.numbers(child(s, 'c:bubbleSize')),
                    points,
                });
            }
            series.sort((a, b) => a.order - b.order);
            const grouping = said(e, 'c:grouping');
            out.push({
                kind,
                node: e,
                deep: e.name.includes('3D'),
                grouping: grouping === 'stacked' || grouping === 'percentStacked' || grouping === 'clustered' ? grouping : 'standard',
                series,
                axes: elements(e).flatMap((a) => (a.name === 'c:axId' ? [a.attributes.val ?? ''] : [])),
                vary: isOn(e, 'c:varyColors', /^(pie|doughnut|ofPie)$/.test(kind)),
            });
        }
        return out;
    }
}

/** What a chart says, line by line: its titles, its series and what their values are for. */
export function chartText(root: XmlNode | null, cells?: Cells): string[] {
    const r = new ChartReader(root, cells);
    const out = new Set<string>();
    const add = (s: string) => {
        if (s.trim() && out.size < 2_000) out.add(s.trim().slice(0, 2_000));
    };
    const chart = child(root, 'c:chart');
    const title = (e: XmlNode | undefined) => {
        const rich = child(e, 'c:tx', 'c:rich');
        for (const p of elements(rich)) {
            let line = '';
            if (p.name === 'a:p') for (const t of descendants(p)) if (t.name === 'a:t') line += textIn(t);
            add(line);
        }
        if (!rich) add(r.text(child(e, 'c:tx')));
    };
    title(child(chart, 'c:title'));
    for (const e of elements(child(chart, 'c:plotArea'))) if (/^c:(cat|val|date|ser)Ax$/.test(e.name)) title(child(e, 'c:title'));
    for (const p of r.plots())
        for (const s of p.series) {
            add(s.name);
            for (const level of s.labels?.above ?? []) for (const { text } of level) add(text);
            // Numbers along an axis aren't words.
            if (!s.labels?.numbers) for (const t of s.labels?.texts ?? []) add(t);
        }
    return [...out];
}
