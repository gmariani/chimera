import type { XmlNode } from '../../core/xml';
import { child, descendants, elements, textIn } from '../../core/xml';
import type { Cells } from './chart-data';
import { numberOf } from './chart-data';
import type { ChartPen, PenLine } from './chart';
import { widthOf } from './chart';
import { formatted } from './chart-numbers';
import { Path } from '../metafile/drawing';

/**
 * The kinds of chart Office 2016 added (cx:chartSpace): waterfall, funnel, histogram, Pareto, box and whisker, treemap
 * and sunburst. They're kept in a way of their own, which says little of how they look: the program works out the bars
 * of a histogram, or a box's quartiles, from the values. Here that's done first, and what comes of it is written as a
 * chart of the older kind (chart.ts): a waterfall is stacked columns on others that don't show. Treemaps and sunbursts
 * are drawn as they are. Maps of regions aren't: their outlines come from Microsoft's servers, for its own program.
 *
 * [MS-ODRAWXML] 2.24 and 5.22. A histogram's own number of bars is by Scott's rule, which Excel's help says it uses.
 */

const MOST_VALUES = 20_000;
const MOST_BARS = 1_000;
const MOST_OUTLIERS = 20;
/** Steps down from a treemap's whole. */
const MOST_LEVELS = 10;

/** A chart of the older kind that looks the same, and what draws its plot when none does. */
export interface Translated {
    root: XmlNode;
    inside?: <L extends PenLine>(rect: { x: number; y: number; w: number; h: number }, pen: ChartPen<L>, fill: (index: number) => XmlNode) => void;
    /** What isn't as Office draws it. */
    missing?: string;
}

const el = (name: string, attributes: Record<string, string> = {}, ...children: (XmlNode | string | undefined | false)[]): XmlNode => ({
    name,
    attributes,
    children: children.filter((c): c is XmlNode | string => !!c || c === ''),
});
const val = (name: string, v: string | number) => el(name, { val: String(v) });
const gray = (mod: number, off: number) => el('a:solidFill', {}, el('a:schemeClr', { val: 'tx1' }, val('a:lumMod', mod * 1_000), val('a:lumOff', off * 1_000)));
const NOTHING = el('c:spPr', {}, el('a:noFill'), el('a:ln', {}, el('a:noFill')));
const text = (size: number) => el('c:txPr', {}, el('a:bodyPr'), el('a:p', {}, el('a:pPr', {}, el('a:defRPr', { sz: String(size), b: '0' }, gray(65, 35)))));
const cached = (name: string, tag: string, values: (string | number | null)[], format?: string) =>
    el(
        name,
        {},
        el(
            tag,
            {},
            format ? el('c:formatCode', {}, format) : undefined,
            val('c:ptCount', values.length),
            ...values.flatMap((v, i) => (v === null || v === '' ? [] : [el('c:pt', { idx: String(i) }, el('c:v', {}, String(v)))]))
        )
    );

interface Data {
    values: (number | null)[];
    format?: string;
    /** The names of each, the nearest to the values first. */
    levels: string[][];
}

function dataOf(e: XmlNode | undefined, cells: Cells | undefined): Data {
    const out: Data = { values: [], levels: [] };
    for (const d of elements(e)) {
        const numbers = d.name === 'cx:numDim' && /^(val|size|y)$/.test(d.attributes.type ?? '');
        if (!numbers && !(d.name === 'cx:strDim' && d.attributes.type === 'cat')) continue;
        const levels = elements(d)
            .filter((l) => l.name === 'cx:lvl')
            .slice(0, MOST_LEVELS)
            .map((l) => {
                const points = elements(l).filter((p) => p.name === 'cx:pt');
                const list: string[] = new Array(Math.max(0, Math.min(MOST_VALUES, Math.trunc(numberOf(l.attributes.ptCount, points.length))))).fill('');
                for (const p of points) {
                    const at = numberOf(p.attributes.idx, -1);
                    if (at in list) list[at] = textIn(p);
                }
                return { list, format: l.attributes.formatCode };
            });
        const read = levels.length ? null : cells?.(textIn(child(d, 'cx:f')).trim());
        if (numbers) {
            if (levels.length) [out.values, out.format] = [levels[0].list.map((s) => (s.trim() && Number.isFinite(Number(s)) ? Number(s) : null)), levels[0].format];
            else if (read) [out.values, out.format] = [read.values.slice(0, MOST_VALUES).map((v) => (typeof v === 'number' ? v : null)), read.formats.find(Boolean)];
        } else if (levels.length) out.levels = levels.map((l) => l.list);
        else if (read) {
            // Side by side in the cells, from the widest to the nearest.
            const across = Math.max(1, read.columns ?? 1);
            const words = read.values.slice(0, MOST_VALUES * Math.min(across, MOST_LEVELS)).map((v, i) => (v === null ? '' : typeof v === 'number' ? formatted(v, read.formats[i]) : v));
            for (let c = across - 1; c >= Math.max(0, across - MOST_LEVELS); c--) out.levels.push(words.filter((_, i) => i % across === c));
        }
    }
    return out;
}

/** A part under the name it has in the older kind. */
const as = (name: string, e: XmlNode | undefined) => e && { ...e, name };

function titled(e: XmlNode | undefined, size: number, otherwise: string): XmlNode | undefined {
    if (!e) return undefined;
    const rich = child(e, 'cx:tx', 'cx:rich');
    const says = textIn(child(e, 'cx:tx', 'cx:txData', 'cx:v')) || otherwise;
    const look = child(e, 'cx:txPr');
    const of = child(look, 'a:p', 'a:pPr', 'a:defRPr') ?? child(look, 'a:p', 'a:r', 'a:rPr');
    const usual = el('a:defRPr', { sz: String(size), b: '0' }, gray(65, 35));
    // Its look is whole or not there at all: one attribute changed says the rest again.
    const run = of
        ? {
              ...usual,
              attributes: { ...usual.attributes, ...of.attributes },
              children: of.children.some((c) => typeof c !== 'string' && /Fill$/.test(c.name)) ? of.children : [...usual.children, ...of.children],
          }
        : usual;
    return el(
        'c:title',
        {},
        rich
            ? el('c:tx', {}, as('c:rich', rich))
            : el('c:tx', {}, el('c:rich', {}, child(look, 'a:bodyPr') ?? el('a:bodyPr'), el('a:p', {}, el('a:pPr', {}, { ...run, name: 'a:defRPr' }), el('a:r', {}, el('a:t', {}, says))))),
        val('c:overlay', isTrue(e.attributes.overlay) ? 1 : 0),
        as('c:spPr', child(e, 'cx:spPr'))
    );
}
const isTrue = (s: string | undefined) => /^(1|true)$/.test(s ?? '');

export function translated(root: XmlNode, cells?: Cells): Translated {
    const chart = child(root, 'cx:chart');
    const area = child(chart, 'cx:plotArea');
    const region = child(area, 'cx:plotAreaRegion');
    const all = new Map(elements(child(root, 'cx:chartData')).flatMap((e): [string, XmlNode][] => (e.name === 'cx:data' ? [[e.attributes.id ?? '', e]] : [])));
    const series = elements(region)
        .filter((e) => e.name === 'cx:series' && !isTrue(e.attributes.hidden))
        .slice(0, 50);
    const kind = series[0]?.attributes.layoutId ?? '';
    const data = (s: XmlNode) => dataOf(all.get(child(s, 'cx:dataId')?.attributes.val ?? '') ?? (all.size === 1 ? [...all.values()][0] : undefined), cells);
    const nameOf = (s: XmlNode, i: number) => textIn(child(s, 'cx:tx', 'cx:txData', 'cx:v')) || `Series${i + 1}`;
    const axes = elements(area).filter((e) => e.name === 'cx:axis');
    const [along, up] = [axes.find((e) => child(e, 'cx:catScaling')), axes.find((e) => child(e, 'cx:valScaling'))];
    const gap = Math.round(Math.max(0, Math.min(5, numberOf(child(along, 'cx:catScaling')?.attributes.gapWidth, 0.5))) * 100);

    const axis = (
        e: XmlNode | undefined,
        name: 'c:catAx' | 'c:valAx',
        id: number,
        over: number,
        at: string,
        more: { gone?: boolean; back?: boolean; far?: boolean; least?: number; most?: number; format?: string } = {}
    ) => {
        const scale = child(e, 'cx:valScaling')?.attributes;
        const limit = (k: 'min' | 'max', own: number | undefined) => {
            const v = numberOf(scale?.[k], own ?? NaN);
            return Number.isFinite(v) ? val(`c:${k}`, v) : undefined;
        };
        const format = child(e, 'cx:numFmt')?.attributes;
        const lines = child(e, 'cx:majorGridlines');
        return el(
            name,
            {},
            val('c:axId', id),
            el('c:scaling', {}, val('c:orientation', more.back ? 'maxMin' : 'minMax'), limit('max', more.most), limit('min', more.least)),
            val('c:delete', more.gone || !e || isTrue(e.attributes.hidden) ? 1 : 0),
            val('c:axPos', at),
            lines ? el('c:majorGridlines', {}, as('c:spPr', child(lines, 'cx:spPr')) ?? el('c:spPr', {}, el('a:ln', { w: '9525' }, gray(15, 85)))) : undefined,
            titled(child(e, 'cx:title'), 900, 'Axis Title'),
            format && !isTrue(format.sourceLinked)
                ? el('c:numFmt', { formatCode: format.formatCode ?? '', sourceLinked: '0' })
                : more.format
                  ? el('c:numFmt', { formatCode: more.format, sourceLinked: '0' })
                  : undefined,
            val('c:majorTickMark', 'none'),
            val('c:tickLblPos', child(e, 'cx:tickLabels') ? (more.far ? 'nextTo' : 'low') : 'none'),
            as('c:spPr', child(e, 'cx:spPr')) ?? el('c:spPr', {}, el('a:ln', { w: '9525' }, name === 'c:catAx' ? gray(15, 85) : el('a:noFill'))),
            as('c:txPr', child(e, 'cx:txPr')),
            val('c:crossAx', over),
            val('c:crosses', more.far ? 'max' : 'autoZero')
        );
    };
    const labelsOf = (s: XmlNode, usual: string, texts?: (string | null)[]) => {
        const e = child(s, 'cx:dataLabels');
        if (!e) return undefined;
        const shows = child(e, 'cx:visibility')?.attributes;
        const parts = [
            as('c:txPr', child(e, 'cx:txPr')),
            as('c:spPr', child(e, 'cx:spPr')),
            val('c:dLblPos', e.attributes.pos ?? usual),
            val('c:showSerName', isTrue(shows?.seriesName) ? 1 : 0),
            val('c:showCatName', isTrue(shows?.categoryName) ? 1 : 0),
            val('c:showVal', !shows || isTrue(shows.value) ? 1 : 0),
        ];
        const own = (texts ?? [])
            .slice(0, MOST_BARS)
            .flatMap((t, i) =>
                t === null || (shows && !isTrue(shows.value))
                    ? []
                    : [el('c:dLbl', {}, val('c:idx', i), el('c:tx', {}, el('c:rich', {}, el('a:bodyPr'), el('a:p', {}, el('a:r', {}, el('a:t', {}, t))))), ...parts)]
            );
        return el('c:dLbls', {}, ...own, ...parts);
    };
    const ser = (index: number, name: string, values: (number | null)[], labels: XmlNode | undefined, format: string | undefined, ...more: (XmlNode | undefined)[]) =>
        el('c:ser', {}, val('c:idx', index), val('c:order', index), el('c:tx', {}, el('c:v', {}, name)), ...more, labels, cached('c:val', 'c:numLit', values, format));
    const pointsOf = (s: XmlNode, at: (i: number) => number = (i) => i) =>
        elements(s).flatMap((p) => (p.name === 'cx:dataPt' && child(p, 'cx:spPr') ? [el('c:dPt', {}, val('c:idx', at(numberOf(p.attributes.idx, -1))), as('c:spPr', child(p, 'cx:spPr')))] : []));
    const names = (list: string[] | undefined, count: number) =>
        cached(
            'c:cat',
            'c:strLit',
            Array.from({ length: count }, (_, i) => list?.[i] || String(i + 1))
        );
    const ids = (a = 1, b = 2) => [val('c:axId', a), val('c:axId', b)];
    const whole = (plots: XmlNode[], hidden: number[] = [], extra: Partial<Translated> = {}): Translated => {
        const legend = child(chart, 'cx:legend');
        const surface = child(region, 'cx:plotSurface', 'cx:spPr');
        return {
            ...extra,
            root: el(
                'c:chartSpace',
                {},
                el(
                    'c:chart',
                    {},
                    titled(child(chart, 'cx:title'), 1_400, 'Chart Title'),
                    val('c:autoTitleDeleted', 1),
                    el('c:plotArea', {}, ...plots, as('c:spPr', surface) ?? NOTHING),
                    legend &&
                        el(
                            'c:legend',
                            {},
                            val('c:legendPos', legend.attributes.pos ?? 'r'),
                            ...hidden.map((i) => el('c:legendEntry', {}, val('c:idx', i), val('c:delete', 1))),
                            val('c:overlay', isTrue(legend.attributes.overlay) ? 1 : 0),
                            as('c:spPr', child(legend, 'cx:spPr')),
                            as('c:txPr', child(legend, 'cx:txPr'))
                        ),
                    val('c:dispBlanksAs', 'gap')
                ),
                as('c:spPr', child(root, 'cx:spPr')) ?? el('c:spPr', {}, el('a:solidFill', {}, el('a:schemeClr', { val: 'bg1' })), el('a:ln', { w: '9525' }, gray(15, 85))),
                as('c:txPr', child(root, 'cx:txPr')) ?? text(900)
            ),
        };
    };
    const s = series[0];
    if (!s) return whole([]);
    const look = as('c:spPr', child(s, 'cx:spPr'));

    if (kind === 'waterfall') {
        const { values, format, levels } = data(s);
        const list = values.slice(0, MOST_BARS);
        const totals = new Set(elements(child(s, 'cx:layoutPr', 'cx:subtotals')).map((e) => numberOf(e.attributes.val, -1)));
        // Those under zero are stacked down from it: a bar that crosses it is one of each.
        const rows: (number | null)[][] = Array.from({ length: 6 }, () => list.map(() => null));
        const says: (string | null)[][] = [0, 1, 2].map(() => list.map(() => null));
        let sum = 0;
        list.forEach((v, i) => {
            const by = v ?? 0;
            const total = totals.has(i);
            const [from, to] = total ? [0, by] : [sum, sum + by];
            sum = to;
            const which = total ? 2 : by < 0 ? 1 : 0;
            const [low, high] = [Math.min(from, to), Math.max(from, to)];
            if (v !== null) says[which][i] = formatted(v, format);
            if (low >= 0) [rows[0][i], rows[1 + which][i]] = [low, high - low];
            else if (high <= 0) [rows[0][i], rows[1 + which][i]] = [high, low - high];
            else [rows[1 + which][i], rows[4 + (which === 1 ? 1 : 0)][i]] = [high, low];
        });
        const cat = names(levels[0], list.length);
        const called = ['', 'Increase', 'Decrease', 'Total', 'Increase', 'Decrease'];
        const color = (i: number) => el('c:spPr', {}, el('a:solidFill', {}, el('a:schemeClr', { val: `accent${((i - 1) % 3) + 1}` })));
        const all1 = rows.flatMap((row, i) => {
            const own = i > 0 && i < 4 ? labelsOf(s, 'outEnd', says[i - 1]) : undefined;
            // Its label goes by the part above zero.
            return i > 3 && !row.some((v) => v !== null) ? [] : [ser(i, called[i], row, own, format, i ? (look ?? color(i)) : NOTHING, ...(i ? pointsOf(s) : []), cat)];
        });
        const bars = el('c:barChart', {}, val('c:barDir', 'col'), val('c:grouping', 'stacked'), val('c:varyColors', 0), ...all1, val('c:gapWidth', gap), val('c:overlap', 100), ...ids());
        return whole([bars, axis(along, 'c:catAx', 1, 2, 'b'), axis(up, 'c:valAx', 2, 1, 'l', { format })], [0, 4, 5], {
            ...(child(s, 'cx:layoutPr', 'cx:visibility')?.attributes.connectorLines === '0' ? {} : { missing: 'the thin lines between a waterfall’s bars' }),
        });
    }
    if (kind === 'funnel') {
        const { values, format, levels } = data(s);
        const list = values.slice(0, MOST_BARS).map((v) => Math.max(0, v ?? 0));
        const most = list.reduce((a, b) => Math.max(a, b), 0) || 1;
        const cat = names(levels[0], list.length);
        const shown = ser(1, nameOf(s, 0), list, labelsOf(s, 'ctr'), format, look, ...pointsOf(s), cat);
        const bars = el(
            'c:barChart',
            {},
            val('c:barDir', 'bar'),
            val('c:grouping', 'stacked'),
            val('c:varyColors', 0),
            ser(
                0,
                '',
                list.map((v) => (most - v) / 2),
                undefined,
                undefined,
                NOTHING,
                cat
            ),
            { ...shown, children: shown.children.map((c) => (typeof c !== 'string' && c.name === 'c:idx' && !look ? val('c:idx', 0) : c)) },
            val('c:gapWidth', gap),
            val('c:overlap', 100),
            ...ids()
        );
        return whole([bars, axis(along, 'c:catAx', 1, 2, 'l', { back: true }), axis(undefined, 'c:valAx', 2, 1, 't', { gone: true, least: 0, most })], [0]);
    }
    if (kind === 'clusteredColumn' || kind === 'paretoLine') {
        const main = series.find((e) => e.attributes.layoutId === 'clusteredColumn') ?? s;
        const pareto = series.find((e) => e.attributes.layoutId === 'paretoLine');
        const { values, format, levels } = data(main);
        const binning = child(main, 'cx:layoutPr', 'cx:binning');
        let bars: { name: string; v: number }[];
        if (binning)
            bars = binned(
                values.filter((v) => v !== null),
                binning
            );
        else if (child(main, 'cx:layoutPr', 'cx:aggregation')) {
            const sums = new Map<string, number>();
            values.forEach((v, i) => sums.set(levels[0]?.[i] ?? '', (sums.get(levels[0]?.[i] ?? '') ?? 0) + (v ?? 0)));
            bars = [...sums].slice(0, MOST_BARS).map(([name, v]) => ({ name, v }));
        } else bars = values.slice(0, MOST_BARS).map((v, i) => ({ name: levels[0]?.[i] || String(i + 1), v: v ?? 0 }));
        if (pareto) bars.sort((a, b) => b.v - a.v);
        const cat = cached(
            'c:cat',
            'c:strLit',
            bars.map((b) => b.name)
        );
        const lines = axes.filter((e) => child(e, 'cx:valScaling'));
        const plots = [
            el(
                'c:barChart',
                {},
                val('c:barDir', 'col'),
                val('c:grouping', 'clustered'),
                val('c:varyColors', 0),
                ser(
                    0,
                    nameOf(main, 0),
                    bars.map((b) => b.v),
                    labelsOf(main, 'outEnd'),
                    binning ? undefined : format,
                    as('c:spPr', child(main, 'cx:spPr')) ?? (binning && !gap ? el('c:spPr', {}, el('a:ln', { w: '9525' }, el('a:solidFill', {}, el('a:schemeClr', { val: 'bg1' })))) : undefined),
                    ...pointsOf(main),
                    cat
                ),
                val('c:gapWidth', gap),
                ...ids()
            ),
            axis(along, 'c:catAx', 1, 2, 'b'),
            axis(lines[0], 'c:valAx', 2, 1, 'l'),
        ];
        if (pareto) {
            const total = bars.reduce((a, b) => a + b.v, 0) || 1;
            let sum = 0;
            const shares = bars.map((b) => (sum += b.v) / total);
            plots.push(
                el(
                    'c:lineChart',
                    {},
                    val('c:grouping', 'standard'),
                    ser(1, 'Pareto', shares, undefined, '0%', as('c:spPr', child(pareto, 'cx:spPr')), el('c:marker', {}, val('c:symbol', 'none')), cat),
                    ...ids(3, 4)
                ),
                axis(undefined, 'c:catAx', 3, 4, 'b', { gone: true }),
                axis(lines[1], 'c:valAx', 4, 3, 'r', { far: true, least: 0, most: 1, format: '0%' })
            );
        }
        return whole(plots, [1]);
    }
    if (kind === 'boxWhisker') return boxes();
    if (kind === 'treemap' || kind === 'sunburst') {
        const { values, levels } = data(s);
        const tree = branches(values, levels);
        const pie = el(
            'c:pieChart',
            {},
            val('c:varyColors', 1),
            ser(
                0,
                nameOf(s, 0),
                tree.map((b) => b.size),
                undefined,
                undefined,
                cached(
                    'c:cat',
                    'c:strLit',
                    tree.map((b) => b.name)
                )
            )
        );
        const e = child(s, 'cx:dataLabels');
        const labeled = !!e && isTrue(child(e, 'cx:visibility')?.attributes.categoryName ?? '1');
        const own = child(e, 'cx:txPr', 'a:p', 'a:pPr');
        const style = [el('a:lvl1pPr', {}, el('a:defRPr', { sz: '900' }, el('a:solidFill', {}, el('a:schemeClr', { val: 'bg1' })))), own && { ...own, name: 'a:lvl1pPr' }];
        const colors = new Map(elements(s).flatMap((p): [number, XmlNode | undefined][] => (p.name === 'cx:dataPt' ? [[numberOf(p.attributes.idx, -1), child(p, 'cx:spPr')]] : [])));
        return whole([pie], [], {
            inside: (rect, pen, fill) => (kind === 'treemap' ? treemap(tree, rect, pen, fill, labeled, style, colors) : sunburst(tree, rect, pen, fill, labeled, style, colors)),
        });
    }
    return whole([], [], {
        inside: (rect, pen) => say(kind === 'regionMap' ? 'A map of regions, colored by their values: not drawn here' : `A chart of a kind not known here (${kind.slice(0, 40)})`, rect, pen),
        missing: kind === 'regionMap' ? 'a map of regions' : 'a kind of chart not known here',
    });

    /** Boxes from the first quartile to the third, on lines out to the last values that aren't outliers. */
    function boxes(): Translated {
        const groups: { series: number; name: string; category: string; list: number[] }[] = [];
        const read = series.map(data);
        const categories = [...new Set(read.flatMap((d) => (d.levels[0] ?? []).slice(0, d.values.length)))].slice(0, 200);
        for (const category of categories.length ? categories : [''])
            read.forEach(({ values, levels }, i) =>
                groups.push({
                    series: i,
                    name: nameOf(series[i], i),
                    category,
                    list: values.filter((v, k): v is number => v !== null && (!categories.length || levels[0]?.[k] === category)).toSorted((a, b) => a - b),
                })
            );
        const several = series.length > 1;
        const texts = groups.map((g) => (several ? g.name : g.category || '1'));
        const cat =
            several && categories.length
                ? el(
                      'c:cat',
                      {},
                      el(
                          'c:multiLvlStrRef',
                          {},
                          el(
                              'c:multiLvlStrCache',
                              {},
                              val('c:ptCount', groups.length),
                              el('c:lvl', {}, ...texts.map((t, i) => el('c:pt', { idx: String(i) }, el('c:v', {}, t)))),
                              el('c:lvl', {}, ...categories.map((t, i) => el('c:pt', { idx: String(i * series.length) }, el('c:v', {}, t))))
                          )
                      )
                  )
                : cached('c:cat', 'c:strLit', texts);
        const edge = el('a:ln', { w: '9525' }, gray(65, 35));
        const none = el('c:marker', {}, val('c:symbol', 'none'));
        let index = 0;
        const plots = series.flatMap((e, i) => {
            const settings = child(e, 'cx:layoutPr');
            const inclusive = child(settings, 'cx:statistics')?.attributes.quartileMethod === 'inclusive';
            const shows = child(settings, 'cx:visibility')?.attributes;
            const stats = groups.map((g) => (g.series === i && g.list.length ? boxOf(g.list, inclusive) : null));
            const line = (of: (b: NonNullable<(typeof stats)[number]>) => number | null, look1: XmlNode, marker: XmlNode) =>
                ser(
                    index++,
                    nameOf(e, i),
                    stats.map((b) => b && of(b)),
                    undefined,
                    read[i].format,
                    look1,
                    marker,
                    cat
                );
            const box = el('c:spPr', {}, ...(child(e, 'cx:spPr')?.children ?? [el('a:solidFill', {}, el('a:schemeClr', { val: `accent${(i % 6) + 1}` })), edge]));
            const bars = el('c:upDownBars', {}, val('c:gapWidth', gap), el('c:upBars', {}, box), el('c:downBars', {}, box));
            const plot = (list: XmlNode[], ...more: XmlNode[]) => el('c:lineChart', {}, val('c:grouping', 'standard'), ...list, ...more, ...ids());
            const mark = (symbol: string) => el('c:marker', {}, val('c:symbol', symbol), val('c:size', 5), el('c:spPr', {}, el('a:noFill'), edge));
            // The first and the last are what the box is between.
            const lower = [line((b) => b.q1, NOTHING, none), line((b) => b.low, NOTHING, none), line((b) => b.high, NOTHING, none), line((b) => b.median, NOTHING, none)];
            const upper = [line((b) => b.median, NOTHING, none), line((b) => b.q3, NOTHING, none)];
            const outer = isTrue(shows?.outliers ?? '1') ? Math.min(MOST_OUTLIERS, Math.max(0, ...stats.map((b) => b?.out.length ?? 0))) : 0;
            const marks = [
                ...(isTrue(shows?.meanMarker ?? '1') ? [line((b) => b.mean, NOTHING, mark('x'))] : []),
                ...Array.from({ length: outer }, (_, k) => line((b) => b.out[k] ?? null, NOTHING, mark('circle'))),
            ];
            return [plot(lower, el('c:hiLowLines', {}, el('c:spPr', {}, edge)), bars), plot(upper, bars), ...(marks.length ? [plot(marks)] : [])];
        });
        const made = whole([...plots, axis(along, 'c:catAx', 1, 2, 'b'), axis(up, 'c:valAx', 2, 1, 'l', { format: read[0]?.format })]);
        // What's in it is written along its axis.
        const inner = child(made.root, 'c:chart');
        if (inner) inner.children = inner.children.filter((c) => typeof c === 'string' || c.name !== 'c:legend');
        return made;
    }
}

/** How many values are in each of the ranges a histogram has a bar for. */
export function binned(values: number[], e: XmlNode): { name: string; v: number }[] {
    if (!values.length) return [];
    const list = values.toSorted((a, b) => a - b);
    const [under, over] = [numberOf(e.attributes.underflow, -Infinity), numberOf(e.attributes.overflow, Infinity)];
    const [least, most] = [Math.max(list[0], under), Math.min(list[list.length - 1], over)];
    const mean = list.reduce((a, b) => a + b / list.length, 0);
    const spread = Math.sqrt(list.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, list.length - 1));
    const [size, count] = [
        numberOf(textIn(child(e, 'cx:binSize')) || child(e, 'cx:binSize')?.attributes.val, 0),
        numberOf(textIn(child(e, 'cx:binCount')) || child(e, 'cx:binCount')?.attributes.val, 0),
    ];
    const span = Math.max(0, most - least);
    const wide = size > 0 ? size : count >= 1 ? span / Math.min(MOST_BARS, count) : (3.5 * spread) / Math.cbrt(list.length);
    // Numbers near the largest there are have no range that can be counted in.
    const bins = Number.isFinite(span / wide) && span && wide > 0 ? Math.max(1, Math.min(MOST_BARS, Math.ceil(span / wide - 1e-9))) : 1;
    const left = e.attributes.intervalClosed === 'l';
    const said = (v: number) => String(Number(v.toPrecision(3)));
    const at = (i: number) => (i === bins && over < Infinity ? most : least + i * wide);
    const out = Array.from({ length: bins }, (_, i) => ({
        name: left ? `[${said(at(i))}, ${said(at(i + 1))}${i === bins - 1 ? ']' : ')'}` : `${i || under > -Infinity ? '(' : '['}${said(at(i))}, ${said(at(i + 1))}]`,
        v: 0,
    }));
    let [below, above] = [0, 0];
    for (const v of list) {
        if (v <= under) below++;
        else if (v > over) above++;
        else {
            const place = bins > 1 ? (v - least) / wide : 0;
            out[Math.max(0, Math.min(bins - 1, left ? Math.floor(place + 1e-9) : Math.ceil(place - 1e-9) - 1))].v++;
        }
    }
    return [...(under > -Infinity ? [{ name: `≤ ${said(under)}`, v: below }] : []), ...out, ...(over < Infinity ? [{ name: `> ${said(over)}`, v: above }] : [])];
}

/** The numbers a box is drawn by, of values in order. Outliers are half as far again out of the box as it's tall. */
export function boxOf(list: number[], inclusive: boolean) {
    const at = (share: number) => {
        const place = Math.max(0, Math.min(list.length - 1, inclusive ? share * (list.length - 1) : share * (list.length + 1) - 1));
        const [i, part] = [Math.floor(place), place % 1];
        return part ? list[i] + part * (list[i + 1] - list[i]) : list[i];
    };
    const [q1, median, q3] = [at(0.25), at(0.5), at(0.75)];
    const reach = 1.5 * (q3 - q1);
    const near = list.filter((v) => v >= q1 - reach && v <= q3 + reach);
    return {
        q1,
        median,
        q3,
        low: Math.min(q1, near[0] ?? q1),
        high: Math.max(q3, near[near.length - 1] ?? q3),
        mean: list.reduce((a, b) => a + b / list.length, 0),
        out: list.filter((v) => v < q1 - reach || v > q3 + reach),
    };
}

// ── Treemaps and sunbursts ──────────────────────────────────────────────────────────────────────────────────────────

interface Branch {
    name: string;
    size: number;
    /** The value's place, for one that is a value. */
    at: number;
    under: Branch[];
}

/** Values under their names, widest first. A name left out is the one above it, as in the cells. */
export function branches(values: (number | null)[], levels: string[][]): Branch[] {
    const top: Branch = { name: '', size: 0, at: -1, under: [] };
    const wide = levels.toReversed();
    const last: string[] = [];
    values.slice(0, 5_000).forEach((v, at) => {
        const names = wide.map((l, i) => {
            const own = l[at] ?? '';
            // Only while what it's under is the same too: a short branch ends where its names do.
            if (own) {
                last[i] = own;
                last.length = i + 1;
            } else if (wide.slice(0, i + 1).every((x) => !x[at]) && last[i]) return last[i];
            return own;
        });
        if (!v || v < 0) return;
        const path = names.filter(Boolean);
        if (!path.length) path.push(String(at + 1));
        let here = top;
        path.forEach((name, i) => {
            here.size += v;
            let next = here.under.findLast((b) => b.name === name);
            if (!next || i === path.length - 1) here.under.push((next = { name, size: 0, at: i === path.length - 1 ? at : -1, under: [] }));
            here = next;
        });
        here.size += v;
    });
    const sort = (list: Branch[]) => {
        list.sort((a, b) => b.size - a.size);
        for (const b of list) sort(b.under);
    };
    sort(top.under);
    return top.under;
}

type Area = { x: number; y: number; w: number; h: number };
const WHITE = el('c:spPr', {}, el('a:ln', { w: '9525' }, el('a:solidFill', {}, el('a:schemeClr', { val: 'bg1' }))));

function say<L extends PenLine>(text1: string, r: Area, pen: ChartPen<L>) {
    pen.words([{ align: 'center', runs: [{ ...pen.look([]), size: 10, text: text1 }] }], [r.x + r.w / 2, r.y + r.h / 2], [r.w, r.h], 0, 'middle', true);
}

/** Areas as near to square as they come, side by side along the shorter edge (Bruls, Huizing and van Wijk's "squarified" way). */
export function squares(sizes: number[], r: Area): Area[] {
    const out: Area[] = [];
    const total = sizes.reduce((a, b) => a + b, 0);
    if (!(total > 0)) return sizes.map(() => ({ ...r, w: 0, h: 0 }));
    const scale = (r.w * r.h) / total;
    let { x, y, w, h } = r;
    let i = 0;
    while (i < sizes.length) {
        const side = Math.min(w, h);
        let [sum, end, worst] = [0, i, Infinity];
        const most = sizes[i] * scale;
        while (end < sizes.length) {
            const [next, least] = [sum + sizes[end] * scale, sizes[end] * scale];
            const shape = Math.max((side * side * most) / (next * next), (next * next) / (side * side * least));
            if (shape > worst) break;
            [sum, worst] = [next, shape];
            end++;
        }
        const deep = side ? sum / side : 0;
        let at = 0;
        for (; i < end; i++) {
            const long = deep ? (sizes[i] * scale) / deep : 0;
            out.push(w >= h ? { x, y: y + at, w: deep, h: long } : { x: x + at, y, w: long, h: deep });
            at += long;
        }
        if (w >= h) [x, w] = [x + deep, Math.max(0, w - deep)];
        else [y, h] = [y + deep, Math.max(0, h - deep)];
    }
    return out;
}

function treemap<L extends PenLine>(
    tree: Branch[],
    r: Area,
    pen: ChartPen<L>,
    fill: (i: number) => XmlNode,
    labeled: boolean,
    style: (XmlNode | undefined)[],
    colors: Map<number, XmlNode | undefined>
) {
    if (!tree.length) return say('A chart with nothing in it', r, pen);
    const run = pen.look(style);
    const line = pen.line(WHITE, null);
    const draw = (list: Branch[], within: Area, color: number, depth: number) => {
        const places = squares(
            list.map((b) => b.size),
            within
        );
        list.forEach((b, i) => {
            const own = depth ? color : i;
            const at = places[i];
            if (b.under.length) return draw(b.under, at, own, depth + 1);
            if (at.w < 0.2 || at.h < 0.2) return;
            const path = new Path().rect(pen.m, at.x, at.y, at.x + at.w, at.y + at.h);
            pen.fill(path, colors.get(b.at), { color: fill(own), theme: 1 }, [at.x, at.y, at.w, at.h]);
            if (line) pen.stroke(path, line);
            if (labeled && at.h > run.size * 1.4 && at.w > Math.min(run.size * 3, widthOf(b.name, run.size)))
                pen.words([{ align: 'left', runs: [{ ...run, text: b.name.slice(0, 200) }] }], [at.x + at.w / 2, at.y + at.h / 2], [at.w - 6, at.h - 4], 0, 'top', true);
        });
    };
    draw(tree, r, 0, 0);
}

function sunburst<L extends PenLine>(
    tree: Branch[],
    r: Area,
    pen: ChartPen<L>,
    fill: (i: number) => XmlNode,
    labeled: boolean,
    style: (XmlNode | undefined)[],
    colors: Map<number, XmlNode | undefined>
) {
    if (!tree.length) return say('A chart with nothing in it', r, pen);
    const run = pen.look(style);
    const line = pen.line(WHITE, null);
    const deep = (list: Branch[]): number => list.reduce((most, b) => Math.max(most, 1 + deep(b.under)), 0);
    const [cx, cy, radius] = [r.x + r.w / 2, r.y + r.h / 2, Math.min(r.w, r.h) / 2];
    const ring = radius / (deep(tree) + 0.6);
    const total = tree.reduce((a, b) => a + b.size, 0);
    const draw = (list: Branch[], from: number, color: number, depth: number) => {
        let angle = from;
        list.forEach((b, i) => {
            const sweep = (b.size / total) * Math.PI * 2;
            const [start, own] = [angle, depth ? color : i];
            angle += sweep;
            const inside = ring * (0.6 + depth);
            const whole = sweep > Math.PI * 2 - 1e-6;
            const path = new Path().arc(pen.m, cx, cy, inside + ring, inside + ring, start, sweep);
            if (whole) path.close();
            path.arc(pen.m, cx, cy, inside, inside, start + sweep, -sweep, !whole).close();
            pen.fill(path, colors.get(b.at), { color: fill(own), theme: 1 }, [cx - radius, cy - radius, radius * 2, radius * 2]);
            if (line) pen.stroke(path, line);
            const middle = start + sweep / 2;
            const at = inside + ring / 2;
            // Along the way out, read from the left.
            if (labeled && sweep * at > run.size * 1.1 && widthOf(b.name, run.size) < ring * 1.05) {
                const turn = (middle * 180) / Math.PI;
                pen.words(
                    [{ align: 'center', runs: [{ ...run, text: b.name.slice(0, 200) }] }],
                    [cx + Math.cos(middle) * at, cy + Math.sin(middle) * at],
                    [ring, run.size * 1.2],
                    Math.cos(middle) < -1e-9 ? turn + 180 : turn,
                    'middle',
                    false
                );
            }
            draw(b.under, start, own, depth + 1);
        });
    };
    draw(tree, -Math.PI / 2, 0, 0);
}

/** The workbook a chart of either kind was made from, by its relationship. */
export const madeFrom = (root: XmlNode | null): string | undefined => (child(root, 'c:externalData') ?? child(root, 'cx:chartData', 'cx:externalData'))?.attributes['r:id'];

/** A chart of either kind, as one of the older. */
export const olderChart = (root: XmlNode | null, cells?: Cells): XmlNode | null => (root?.name === 'cx:chartSpace' ? translated(root, cells).root : root);

/** The chart in something, of either kind. */
export function chartIn(e: XmlNode | undefined): XmlNode | undefined {
    for (const x of e ? descendants(e) : []) if (x.name === 'c:chart' || x.name === 'cx:chart') return x;
    return undefined;
}
