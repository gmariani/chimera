import { glimpse } from '../../core/field-reader';
import { MAX_PIXELS } from '../../core/limits';
import { append } from '../../core/math';
import type { DrawingItem, DrawingPaint, DrawingPreview, DrawingWords, Matrix } from '../../core/types';
import { child, descendants, elements, textIn, type XmlNode } from '../../core/xml';
import { apply, Drawing, IDENTITY, Path, times } from '../metafile/drawing';
import { MetafileDrawer } from '../metafile/inside';
import { type DrawnPicture, drawPicture } from '../pictures';
import { ChartDrawer, type ChartOptions, type ChartPen, type Usual } from './chart';
import { type Color, colorIn, css, mixed, Theme } from './colors';
import { outline, type Outline } from './geometry';
import { chartIn, translated } from './newer-chart';
import type { Package } from './package';
import { EMU, paragraphs, percent, plainText, type TextContext, textRoom, TextStyles } from './slide-text';

/**
 * A slide drawn: its background, then what its master and its layout put on every slide, then its own shapes, pictures
 * and tables, each over the ones before it. A placeholder ("the title goes here") takes what it doesn't say itself,
 * where it is and how it looks, from the same placeholder on the layout, and that from the master's.
 *
 * ECMA-376 part 1, 19.3 (slides), 20.1 (shapes, fills and lines), 21.1.3 (tables). Where it doesn't say how something
 * is drawn, the slides were compared with LibreOffice's pictures of them.
 */

/** Shapes drawn on one slide, and how deep groups go in groups. */
const MOST_SHAPES = 10_000;
const MOST_NESTED = 50;
const MOST_CELLS = 20_000;
/** Slides, layouts and masters kept read from slide to slide. */
const MOST_LAYERS = 30;
/** Diagrams drawn on one slide: each is a part of its own to read. */
const MOST_DIAGRAMS = 50;
/** Things drawn from charts on one slide: a chart can be there many times. */
const MOST_CHARTED = 60_000;
/** Formulas and lines of the shapes drawn by hand on one slide. */
const MOST_LINES = 1_000_000;
/** Pictures kept decoded from slide to slide. */
const MOST_KEPT = MAX_PIXELS;
/** The insets of a text box when it doesn't say, in EMU. */
const INSET = { l: 91_440, t: 45_720, r: 91_440, b: 45_720 };

const local = (e: XmlNode) => e.name.slice(e.name.indexOf(':') + 1);
/** A shape's own part, by its name: PowerPoint's "p:", or "dsp:" in a SmartArt diagram's drawing. */
const part = (e: XmlNode | undefined, name: string) => elements(e).find((c) => local(c) === name && !c.name.startsWith('a:'));
const num = (s: string | undefined, otherwise = 0) => {
    const v = Number(s);
    return s !== undefined && s !== '' && Number.isFinite(v) ? v : otherwise;
};
/** A length, in EMU as most are, or with its unit as strict files can have it. */
function length(s: string | undefined, otherwise = 0): number {
    const m = /^(-?[\d.]+)(mm|cm|in|pt|pc|pi)$/.exec(s ?? '');
    return m ? Number(m[1]) * { mm: 36_000, cm: 360_000, in: 914_400, pt: EMU, pc: EMU * 12, pi: EMU * 12 }[m[2] as 'mm'] : num(s, otherwise);
}
const yes = (s: string | undefined) => /^(1|true|on)$/.test(s ?? '');
const no = (s: string | undefined) => /^(0|false|off)$/.test(s ?? '');
const turned = (degrees: number): Matrix => {
    const a = (degrees * Math.PI) / 180;
    return [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0];
};
const moved = (x: number, y: number): Matrix => [1, 0, 0, 1, x, y];

/** Something in XML, with the part it's in: the pictures it names are that part's. */
interface Placed {
    node: XmlNode;
    source: string;
}
interface Box {
    x: number;
    y: number;
    w: number;
    h: number;
    /** Degrees, clockwise. */
    turn: number;
    flipH: boolean;
    flipV: boolean;
}
/** Where a group's shapes go: a rigid move, after stretching. */
interface Frame {
    matrix: Matrix;
    sx: number;
    sy: number;
    ox: number;
    oy: number;
    /** What its shapes that say so are filled with. */
    fill?: Placed;
}
/** A slide, its layout, or its master. */
interface Layer {
    name: string;
    root: XmlNode | null;
    theme: Theme;
    /** Which of the theme's colors each of its own names stands for. */
    colors: Record<string, string>;
    placeholders: { type: string; idx: string; node: XmlNode }[];
}
interface Paint {
    paint?: DrawingPaint;
    /** A picture that fills the shape, once. */
    picture?: { drawn: DrawnPicture; crop: number[]; opacity: number; fill: number[] };
}
type Pixels = DrawnPicture & { rgba: Uint8Array };
interface Line {
    paint: DrawingPaint;
    width: number;
    dash?: number[];
    cap: 'butt' | 'round' | 'square';
    join: 'miter' | 'round' | 'bevel';
    head?: Arrow;
    tail?: Arrow;
}
interface Arrow {
    kind: string;
    width: number;
    length: number;
}

const DASHES: Record<string, number[]> = {
    dot: [1, 3],
    dash: [4, 3],
    lgDash: [8, 3],
    dashDot: [4, 3, 1, 3],
    lgDashDot: [8, 3, 1, 3],
    lgDashDotDot: [8, 3, 1, 3, 1, 3],
    sysDash: [3, 1],
    sysDot: [1, 1],
    sysDashDot: [3, 1, 1, 1],
    sysDashDotDot: [3, 1, 1, 1, 1, 1],
};
const FILLS = new Set(['a:noFill', 'a:solidFill', 'a:gradFill', 'a:blipFill', 'a:pattFill', 'a:grpFill']);
const fillIn = (node: XmlNode | undefined) => elements(node).find((e) => FILLS.has(e.name));

/** What a placeholder's kind of text is on the master: its titles, its body, or the small things at the edges. */
const masterType = (type: string) => (type === 'title' || type === 'ctrTitle' ? 'title' : /^(dt|ftr|sldNum|hdr)$/.test(type) ? type : 'body');

/** Of the ways a file offers to show something, the one this can. */
function chosen(e: XmlNode): XmlNode | undefined {
    const choice = child(e, 'mc:Choice');
    const fallback = child(e, 'mc:Fallback');
    const known = elements(choice).some((c) => /^(sp|pic|grpSp|cxnSp)$/.test(local(c)) || (local(c) === 'graphicFrame' && KNOWN.test(child(c, 'a:graphic', 'a:graphicData')?.attributes.uri ?? '')));
    // An equation, or an embedded object, comes with a picture of itself for programs that can't show it.
    const pictured = fallback && [...descendants(fallback)].some((x) => x.name === 'a:blip');
    // Office 2016's kinds of chart come with one too, from PowerPoint: that's how it drew it.
    if (!pictured && chartIn(choice)) return choice;
    return pictured && (!known || [...descendants(choice)].some((x) => x.name === 'a14:m' || x.name === 'p:oleObj')) ? fallback : known ? choice : (fallback ?? choice);
}
/** Text on a chart is 11 points when nothing says, where a slide's is 18. */
const ON_CHART: XmlNode = {
    name: 'a:lstStyle',
    attributes: {},
    children: [{ name: 'a:lvl1pPr', attributes: {}, children: [{ name: 'a:defRPr', attributes: { sz: '1100' }, children: [] }] }],
};
const KNOWN = /\/(table|chart|diagram|ole)$/;

/** A shape tree's shapes, those in groups too, in the order they're drawn; a group comes before what's in it. */
export function* shapes(tree: XmlNode | undefined, depth = 0): Generator<XmlNode> {
    if (depth > MOST_NESTED) return;
    for (const e of elements(tree)) {
        if (e.name === 'mc:AlternateContent') yield* shapes(child(e, 'mc:Choice') ?? child(e, 'mc:Fallback'), depth + 1);
        else if (/^(sp|pic|graphicFrame|cxnSp|contentPart)$/.test(local(e))) yield e;
        else if (local(e) === 'grpSp') {
            yield e;
            yield* shapes(e, depth + 1);
        }
    }
}
/** A shape's name, number and the like: p:cNvPr, whatever kind of shape it's in. */
export const aboutShape = (e: XmlNode): XmlNode | undefined => elements(elements(e).find((c) => /^nv\w*Pr$/.test(local(c)))).find((c) => local(c) === 'cNvPr');
export const placeholderOf = (e: XmlNode): Record<string, string> | undefined =>
    elements(elements(elements(e).find((c) => /^nv\w*Pr$/.test(local(c)))).find((c) => local(c) === 'nvPr')).find((c) => local(c) === 'ph')?.attributes;

/** The drawing PowerPoint keeps of a SmartArt diagram, as it last looked: its part's name. */
export function diagramDrawing(pkg: Package, source: string, relIds: XmlNode): string | undefined {
    const data = pkg.relationship(source, relIds.attributes['r:dm'])?.part;
    if (!data) return undefined;
    for (const e of descendants(pkg.xml(data.name)))
        if (e.name === 'dsp:dataModelExt') {
            const found = pkg.relationship(source, e.attributes.relId)?.part?.name;
            if (found) return found;
        }
    return undefined;
}

/** What a SmartArt diagram says, a line for each of its texts. */
export function diagramText(pkg: Package, source: string, relIds: XmlNode): string[] {
    const data = pkg.relationship(source, relIds.attributes['r:dm'])?.part;
    const out: string[] = [];
    for (const pt of elements(child(data && pkg.xml(data.name), 'dgm:ptLst'))) {
        // Its lines' and gaps' texts, and copies of others' made to lay it out, say nothing of their own.
        if (/^(pres|parTrans|sibTrans)$/.test(pt.attributes.type ?? '')) continue;
        append(
            out,
            plainText(child(pt, 'dgm:t')).filter((s) => s.trim())
        );
    }
    return out;
}

const LETTER: XmlNode = {
    name: 'c:rich',
    attributes: {},
    children: [{ name: 'a:p', attributes: {}, children: [{ name: 'a:r', attributes: {}, children: [{ name: 'a:t', attributes: {}, children: ['x'] }] }] }],
};

export class SlideDrawer {
    private readonly layers = new Map<string, Layer>();
    private readonly tables = new Map<string, XmlNode>();
    private readonly pictures = new Map<string, DrawnPicture | null>();
    private pixels = 0;
    private readonly defaults: XmlNode | undefined;

    /** The slide being drawn. */
    private out = new Drawing();
    private metafiles = new MetafileDrawer();
    private room = textRoom();
    /** Formulas and lines of shapes drawn by hand. */
    private lines = { steps: MOST_LINES };
    private count = 0;
    private diagrams = 0;
    /** The slide's background, which shapes can be filled with too. */
    private behind: Paint | null = null;
    private number = 1;

    /** `width` and `height` are the slide's, in EMU. */
    constructor(
        private readonly pkg: Package,
        main: string,
        private readonly width: number,
        private readonly height: number
    ) {
        this.defaults = child(pkg.xml(main), 'p:defaultTextStyle');
        const styles = pkg.related1(main, 'tableStyles');
        for (const e of elements(styles && pkg.xml(styles.name))) if (e.name === 'a:tblStyle') this.tables.set((e.attributes.styleId ?? '').toUpperCase(), e);
    }

    /** `slide` is its part's name; `number` what it's numbered. */
    draw(slide: string, number: number): DrawingPreview {
        this.out = new Drawing();
        this.metafiles = new MetafileDrawer();
        this.room = textRoom();
        this.lines = { steps: MOST_LINES };
        this.count = 0;
        this.diagrams = 0;
        this.number = number;
        const { width, height } = this;
        const layout = this.pkg.related1(slide, 'slideLayout')?.name;
        const master = layout && this.pkg.related1(layout, 'slideMaster')?.name;
        const above = [...(master ? [this.layer(master)] : [])];
        if (layout) above.push(this.layer(layout, above[0]));
        const own = this.layer(slide, above[above.length - 1]);
        this.behind = null;
        this.background([...above, own]);
        const page: Frame = { matrix: [1 / EMU, 0, 0, 1 / EMU, 0, 0], sx: 1, sy: 1, ox: 0, oy: 0 };
        const shown = !no(own.root?.attributes.showMasterSp);
        above.forEach((layer, i) => {
            if (!shown || (i < above.length - 1 && no(above[above.length - 1].root?.attributes.showMasterSp))) return;
            this.tree(child(layer.root, 'p:cSld', 'p:spTree'), page, { layer, above: above.slice(0, i), own: false }, 0);
        });
        this.tree(child(own.root, 'p:cSld', 'p:spTree'), page, { layer: own, above, own: true }, 0);
        this.controls(own.root, page, { layer: own, above, own: true });
        const view: DrawingPreview['view'] = [0, 0, width / EMU, height / EMU];
        const size: [number, number] = [Math.max(1, Math.round(width / 9_525)), Math.max(1, Math.round(height / 9_525))];
        return this.out.preview(view, ...size) ?? { kind: 'drawing', view, width: size[0], height: size[1], items: [], pictures: [], clips: [] };
    }

    /** A slide, layout or master, read once; a slide's colors and theme are its layout's, and that's its master's, unless it has its own. */
    private layer(name: string, under?: Layer): Layer {
        const kept = this.layers.get(name);
        if (kept) return kept;
        const root = this.pkg.xml(name);
        const theme = this.pkg.related1(name, 'theme')?.name;
        const override = this.pkg.related1(name, 'themeOverride')?.name;
        const map = child(root, 'p:clrMap') ?? child(root, 'p:clrMapOvr', 'a:overrideClrMapping');
        const layer: Layer = {
            name,
            root,
            theme: override ? new Theme(this.pkg, theme ?? under?.theme.part ?? '', this.pkg.xml(override)) : theme || !under ? new Theme(this.pkg, theme ?? '') : under.theme,
            colors: map ? { ...map.attributes } : (under?.colors ?? {}),
            placeholders: [],
        };
        for (const e of shapes(child(root, 'p:cSld', 'p:spTree'))) {
            const ph = placeholderOf(e);
            if (ph && layer.placeholders.length < 1_000) layer.placeholders.push({ type: ph.type ?? 'obj', idx: ph.idx ?? '', node: e });
        }
        if (this.layers.size >= MOST_LAYERS) this.layers.clear();
        this.layers.set(name, layer);
        return layer;
    }

    private background(layers: Layer[]) {
        const top = layers[layers.length - 1];
        const all: Matrix = [1 / EMU, 0, 0, 1 / EMU, 0, 0];
        for (const layer of layers.toReversed()) {
            const bg = child(layer.root, 'p:cSld', 'p:bg');
            if (!bg) continue;
            const context: Context = { layer: { ...layer, colors: top.colors, theme: layer === top ? top.theme : layer.theme }, above: [], own: true };
            const own = fillIn(child(bg, 'p:bgPr'));
            const ref = child(bg, 'p:bgRef');
            const style = ref && this.styleFill(num(ref.attributes.idx), context);
            const fill: Placed | undefined = own ? { node: own, source: layer.name } : style;
            const paint = fill && this.fill(fill, context, this.width, this.height, all, ref ? this.color(colorIn(ref), context) : null);
            this.behind = paint ?? null;
            if (paint) this.fillPath(new Path().rect(all, 0, 0, this.width, this.height), paint, all, this.width, this.height, 'nonzero');
            return;
        }
    }

    private color(e: XmlNode | undefined, c: Context, placeholder?: Color | null): Color | null {
        return c.layer.theme.color(e, c.layer.colors, placeholder);
    }
    /** One of the theme's fills: from 1, the shapes'; from 1001, the backgrounds'. */
    private styleFill(idx: number, c: Context): Placed | undefined {
        const { styles, part: source } = c.layer.theme;
        const node = idx > 1_000 ? styles.backgrounds[idx - 1_001] : styles.fills[idx - 1];
        return node && { node, source };
    }

    private tree(tree: XmlNode | undefined, frame: Frame, c: Context, depth: number) {
        if (depth > MOST_NESTED) return;
        for (const e of elements(tree)) {
            if (this.count > MOST_SHAPES) return this.out.miss('the slide has more shapes than are drawn');
            const kind = local(e);
            if (e.name === 'mc:AlternateContent') {
                this.tree(chosen(e), frame, c, depth + 1);
                continue;
            }
            if (!/^(sp|pic|cxnSp|graphicFrame|grpSp|contentPart)$/.test(kind)) continue;
            this.count++;
            if (yes(aboutShape(e)?.attributes.hidden)) continue;
            const ph = placeholderOf(e);
            // A layout's placeholders are for slides to fill in; on their own they show nothing.
            if (ph && !c.own) continue;
            if (kind === 'grpSp') this.group(e, frame, c, depth);
            else if (kind === 'graphicFrame') this.frame(e, frame, c, ph);
            else if (kind === 'contentPart') this.out.miss('ink drawn by hand');
            else this.shape(e, frame, c, ph);
        }
    }

    private group(e: XmlNode, frame: Frame, c: Context, depth: number) {
        const properties = part(e, 'grpSpPr');
        const xfrm = child(properties, 'a:xfrm');
        const fill = fillIn(properties);
        const own = fill && fill.name !== 'a:grpFill' ? { node: fill, source: c.layer.name } : frame.fill;
        const box = this.boxOf(xfrm, frame);
        // A group that doesn't say where it is leaves its shapes where they'd be without it.
        if (!box) return this.tree(e, { ...frame, fill: own }, c, depth + 1);
        const inner = child(xfrm, 'a:chExt')?.attributes;
        const offset = child(xfrm, 'a:chOff')?.attributes;
        const [cw, ch] = [length(inner?.cx), length(inner?.cy)];
        this.tree(e, { matrix: this.placed(box, frame), sx: cw ? box.w / cw : frame.sx, sy: ch ? box.h / ch : frame.sy, ox: length(offset?.x), oy: length(offset?.y), fill: own }, c, depth + 1);
    }

    /** Where a shape is, with its group's stretching done. */
    private boxOf(xfrm: XmlNode | undefined, frame: Frame): Box | null {
        const off = child(xfrm, 'a:off')?.attributes;
        const ext = child(xfrm, 'a:ext')?.attributes;
        if (!xfrm || !off || !ext) return null;
        const turn = num(xfrm.attributes.rot) / 60_000;
        let [x, y, w, h] = [length(off.x), length(off.y), Math.max(0, length(ext.cx)), Math.max(0, length(ext.cy))];
        // One lying on its side is stretched the other way about its middle.
        const side = Math.abs((((turn % 180) + 180) % 180) - 90) < 45;
        const [cx, cy] = [(x + w / 2 - frame.ox) * frame.sx, (y + h / 2 - frame.oy) * frame.sy];
        w *= side ? frame.sy : frame.sx;
        h *= side ? frame.sx : frame.sy;
        x = cx - w / 2;
        y = cy - h / 2;
        return [x, y, w, h].every((v) => Math.abs(v) < 1e10) ? { x, y, w, h, turn, flipH: yes(xfrm.attributes.flipH), flipV: yes(xfrm.attributes.flipV) } : null;
    }
    /** From a shape's own space, its corner at 0, 0, to the slide. */
    private placed(b: Box, frame: Frame): Matrix {
        const flip: Matrix = [b.flipH ? -1 : 1, 0, 0, b.flipV ? -1 : 1, 0, 0];
        return times(frame.matrix, times(moved(b.x + b.w / 2, b.y + b.h / 2), times(turned(b.turn), times(flip, moved(-b.w / 2, -b.h / 2)))));
    }

    /** The same placeholder on the layout and the master, the nearest first. */
    private inherited(ph: Record<string, string> | undefined, c: Context): Placed[] {
        if (!ph) return [];
        const out: Placed[] = [];
        const type = ph.type ?? 'obj';
        let wanted = masterType(type);
        for (const layer of c.above.toReversed()) {
            const list = layer.placeholders;
            const isMaster = layer === c.above[0] && c.above.length > 1;
            const found = isMaster
                ? list.find((p) => masterType(p.type) === wanted)
                : ((ph.idx !== undefined ? list.find((p) => p.idx === ph.idx && (wanted === masterType(p.type) || wanted === 'body')) : undefined) ??
                  list.find((p) => p.type === type) ??
                  list.find((p) => masterType(p.type) === wanted && wanted !== 'body'));
            if (!found) continue;
            if (!isMaster && found.type !== 'obj') wanted = masterType(found.type);
            out.push({ node: found.node, source: layer.name });
        }
        return out;
    }

    private shape(e: XmlNode, frame: Frame, c: Context, ph: Record<string, string> | undefined) {
        const above = this.inherited(ph, c);
        const own: Placed = { node: e, source: c.layer.name };
        const all = [own, ...above];
        const properties = all.map((x) => part(x.node, 'spPr'));
        const xfrm = properties.map((p) => child(p, 'a:xfrm')).find((x) => child(x, 'a:off') && child(x, 'a:ext'));
        const box = this.boxOf(xfrm, frame);
        if (!box) return;
        const m = this.placed(box, frame);
        const styles = all.map((x) => part(x.node, 'style'));
        const style = styles.find(Boolean);
        const shape = properties.map((p) => child(p, 'a:custGeom') ?? child(p, 'a:prstGeom')).find(Boolean);
        const shapeOutline: Outline =
            outline(shape, box.w, box.h, m, this.lines) ?? ({ paths: [{ path: new Path().rect(m, 0, 0, box.w, box.h), fill: 'norm', stroke: true }], text: [0, 0, box.w, box.h] } satisfies Outline);
        const isPicture = local(e) === 'pic';

        // The nearest that says: a shape's style comes after what it says itself, and before what it's based on.
        let fill: Placed | undefined;
        let fillColor: Color | null = null;
        for (const [i, p] of properties.entries()) {
            const said = fillIn(p);
            // A gradient with no colors in it says nothing.
            if (said && !(said.name === 'a:gradFill' && !child(said, 'a:gsLst'))) fill = { node: said, source: all[i].source };
            else {
                const ref = child(styles[i], 'a:fillRef');
                if (!ref) continue;
                fill = this.styleFill(num(ref.attributes.idx), c);
                fillColor = this.color(colorIn(ref), c);
            }
            break;
        }
        if (fill?.node.name === 'a:grpFill') fill = frame.fill;
        const paint = fill && this.fill(fill, c, box.w, box.h, m, fillColor);
        // With no outline at all, there's nothing to fill: only its text shows.
        const hollow = !shape && !ph && !isPicture;
        const line = hollow ? null : this.line(properties, styles, c, box.w, box.h, m);
        for (const p of shapeOutline.paths) {
            // A line's ends, and shapes with no room in them, have nothing to fill.
            if (hollow || p.fill === 'none' || local(e) === 'cxnSp') continue;
            if (yes(e.attributes.useBgFill)) {
                if (this.behind) this.fillPath(p.path, this.behind, [1 / EMU, 0, 0, 1 / EMU, 0, 0], this.width, this.height, 'nonzero');
            } else if (paint) this.fillPath(p.path, shaded(paint, p.fill), m, box.w, box.h, 'nonzero');
        }
        if (isPicture) {
            const blip = this.blip(part(e, 'blipFill'), c.layer.name, c);
            const says = aboutShape(e)?.attributes;
            if (blip) {
                const plain = child(properties[0], 'a:custGeom') || (shape?.name === 'a:prstGeom' && shape.attributes.prst !== 'rect');
                this.picture(blip, m, box.w, box.h, plain ? this.out.clip(shapeOutline.paths[0]?.path ?? new Path(), 'nonzero') : undefined);
            } else this.missing(`${says?.descr || says?.name || 'Picture'}`, m, box);
        }
        if (line) for (const p of shapeOutline.paths) if (p.stroke) this.stroke(p, line);

        const body = part(e, 'txBody');
        // A diagram's style says light text for every shape; over one with nothing in it, PowerPoint has it dark.
        if (e.name === 'dsp:sp' && (!paint || (paint.paint?.kind === 'color' && /, 0\)$/.test(paint.paint.color)))) styles[0] = undefined;
        if (body) this.text(body, all, e, c, ph, e.name === 'dsp:sp' ? styles[0] : style, box, shapeOutline.text, m, frame);
    }

    private text(body: XmlNode, all: Placed[], e: XmlNode, c: Context, ph: Record<string, string> | undefined, style: XmlNode | undefined, box: Box, rect: Outline['text'], m: Matrix, frame: Frame) {
        const bodies = [body, ...all.slice(1).map((x) => part(x.node, 'txBody'))];
        const settings = bodies.map((b) => child(b, 'a:bodyPr')).filter((b): b is XmlNode => !!b);
        const attributes: Record<string, string> = Object.assign({}, ...settings.toReversed().map((s) => s.attributes));
        const master = child((c.above[0] ?? c.layer).root, 'p:txStyles');
        const kind = ph ? masterType(ph.type ?? 'obj') : 'other';
        const masterStyle = kind === 'title' ? child(master, 'p:titleStyle') : kind === 'body' ? child(master, 'p:bodyStyle') : child(master, 'p:otherStyle');
        const lists = [masterStyle, ...(ph ? [] : [c.chart ? ON_CHART : this.defaults]), ...bodies.toReversed().map((b) => child(b, 'a:lstStyle'))];
        const fontRef = child(style, 'a:fontRef');
        const refColor = colorIn(fontRef);
        const styles = new TextStyles(
            lists,
            fontRef && {
                after: ph ? 1 : 2,
                attributes: {},
                parts: {
                    ...(refColor ? { fill: { name: 'a:solidFill', attributes: {}, children: [refColor] } } : {}),
                    ...(fontRef.attributes.idx !== 'none' ? { 'a:latin': { name: 'a:latin', attributes: { typeface: fontRef.attributes.idx === 'major' ? '+mj-lt' : '+mn-lt' }, children: [] } } : {}),
                },
            }
        );
        const fit = settings.map((s) => child(s, 'a:normAutofit') ?? child(s, 'a:noAutofit') ?? child(s, 'a:spAutoFit')).find(Boolean);
        const shrunk = fit?.name === 'a:normAutofit' ? fit.attributes : {};
        const said = paragraphs(body, styles, this.textContext(c), Math.max(0.05, percent(shrunk.fontScale, 1)), percent(shrunk.lnSpcReduction, 0));
        if (!said.some((p) => p.runs.some((r) => r.text.trim()))) return;
        if (child(settings[0], 'a:prstTxWarp') && !/^text(No|Plain)/.test(child(settings[0], 'a:prstTxWarp')!.attributes.prst ?? '')) this.out.miss('text bent into a shape');

        // A diagram says itself where its text goes.
        const placed = this.boxOf(part(e, 'txXfrm'), frame);
        let to = m;
        let [l, t, r, b] = rect;
        let [w, h] = [box.w, box.h];
        if (placed) {
            to = this.placed(placed, frame);
            [w, h] = [placed.w, placed.h];
            [l, t, r, b] = [0, 0, w, h];
        }
        // Text is never mirrored: what's left of a shape flipped both ways, or top to bottom, is half a turn.
        if (to[0] * to[3] - to[1] * to[2] < 0) {
            to = times(to, [-1, 0, 0, 1, w, 0]);
            [l, r] = [w - r, w - l];
        }
        const inset = (['l', 't', 'r', 'b'] as const).map((k) => length(attributes[`${k}Ins`], INSET[k]));
        const spin = num(attributes.rot) / 60_000;
        const vertical = attributes.vert ?? 'horz';
        const quarter = vertical === 'horz' ? 0 : vertical === 'vert270' ? -90 : 90;
        if (/^(wordArtVert|wordArtVertRtl|eaVert|mongolianVert)$/.test(vertical)) this.out.miss('text set upright from top to bottom');
        const [cx, cy] = [(l + r) / 2, (t + b) / 2];
        let [width, height] = [r - l, b - t];
        if (quarter) [width, height] = [height, width];
        const [il, it, ir, ib] = quarter === 90 ? [inset[1], inset[2], inset[3], inset[0]] : quarter === -90 ? [inset[3], inset[0], inset[1], inset[2]] : inset;
        to = times(to, times(moved(cx, cy), times(turned(spin + quarter), moved(-width / 2 + il, -height / 2 + it))));
        const words: DrawingWords = {
            kind: 'words',
            matrix: [to[0] * EMU, to[1] * EMU, to[2] * EMU, to[3] * EMU, to[4], to[5]],
            width: Math.max(0, width - il - ir) / EMU,
            height: Math.max(0, height - it - ib) / EMU,
            line: attributes.anchor === 'ctr' ? 'middle' : attributes.anchor === 'b' ? 'bottom' : 'top',
            wrap: attributes.wrap !== 'none',
            paragraphs: said,
        };
        const count = Math.trunc(num(attributes.numCol, 1));
        if (count > 1) words.columns = { count: Math.min(16, count), gap: Math.max(0, length(attributes.spcCol)) / EMU };
        this.out.add(words);
    }

    private textContext(c: Context): TextContext {
        const { theme, colors } = c.layer;
        const of = (name: string) => css(theme.color({ name: 'a:schemeClr', attributes: { val: name }, children: [] }, colors) ?? [0, 0, 0, 1]);
        return { color: (e) => theme.color(e, colors), font: (f) => theme.font(f), link: of('hlink'), plain: of('tx1'), slideNumber: this.number, room: this.room };
    }

    /** What something's filled with; null for nothing. `m` goes from the shape's own space to the slide. */
    private fill({ node, source }: Placed, c: Context, w: number, h: number, m: Matrix, ph?: Color | null): Paint | null {
        switch (node.name) {
            case 'a:solidFill': {
                const color = this.color(colorIn(node), c, ph);
                return color && { paint: { kind: 'color', color: css(color) } };
            }
            case 'a:gradFill': {
                const stops = elements(child(node, 'a:gsLst'))
                    .slice(0, 100)
                    .flatMap((g): [number, Color][] => {
                        const color = this.color(colorIn(g), c, ph);
                        return color ? [[percent(g.attributes.pos, 0), color]] : [];
                    })
                    .sort((a, b) => a[0] - b[0]);
                if (!stops.length) return null;
                const way = child(node, 'a:path');
                if (way) {
                    // From a point, or a rectangle, out to the corners.
                    const to = child(way, 'a:fillToRect')?.attributes ?? {};
                    const x = ((percent(to.l, 0) + 1 - percent(to.r, 0)) / 2) * w;
                    const y = ((percent(to.t, 0) + 1 - percent(to.b, 0)) / 2) * h;
                    const reach = way.attributes.path === 'circle' ? Math.SQRT2 : 1.15;
                    return {
                        paint: {
                            kind: 'gradient',
                            shape: 'radial',
                            from: [x, y],
                            to: [Math.max(x, w - x, 1) * reach, Math.max(y, h - y, 1) * reach],
                            stops: stops.map(([at, color]) => [at, css(color)]),
                            matrix: m,
                        },
                    };
                }
                const lin = child(node, 'a:lin')?.attributes ?? {};
                let a = (num(lin.ang) / 60_000) * (Math.PI / 180);
                if (yes(lin.scaled)) a = Math.atan2(Math.sin(a) * h, Math.cos(a) * w);
                const [dx, dy] = [Math.cos(a), Math.sin(a)];
                const half = (Math.abs(w * dx) + Math.abs(h * dy)) / 2 || 1;
                return {
                    paint: {
                        kind: 'gradient',
                        shape: 'linear',
                        from: [w / 2 - dx * half, h / 2 - dy * half],
                        to: [w / 2 + dx * half, h / 2 + dy * half],
                        stops: stops.map(([at, color]) => [at, css(color)]),
                        matrix: m,
                    },
                };
            }
            case 'a:pattFill': {
                const [front, back] = ['a:fgClr', 'a:bgClr'].map((k) => this.color(colorIn(child(node, k)), c, ph));
                return front || back ? { paint: pattern(node.attributes.prst ?? '', front ?? [0, 0, 0, 1], back ?? [1, 1, 1, 1]) } : null;
            }
            case 'a:blipFill': {
                const picture = this.blip(node, source, c, ph);
                if (!picture) return null;
                // Neither stretched nor tiled is tiled.
                const tile = child(node, 'a:tile')?.attributes ?? (child(node, 'a:stretch') ? undefined : {});
                if (tile && picture.drawn.rgba) {
                    const at = this.out.picture(picture.opacity < 1 ? faded(picture.drawn as Pixels, picture.opacity) : (picture.drawn as Pixels));
                    if (at === null) return null;
                    // Its own size, at 96 pixels to the inch, from the corner.
                    const [sx, sy] = [percent(tile.sx, 1) * 0.75, percent(tile.sy, 1) * 0.75];
                    const [x, y] = apply(m, length(tile.tx), length(tile.ty));
                    return { paint: { kind: 'tile', picture: at, matrix: [sx || 0.75, 0, 0, sy || 0.75, x, y] } };
                }
                return { picture };
            }
        }
        return null;
    }

    private fillPath(path: Path, paint: Paint, m: Matrix, w: number, h: number, rule: 'nonzero' | 'evenodd') {
        if (paint.paint) this.out.add({ kind: 'shape', path: path.toString(), rule, fill: paint.paint }, path.box);
        if (paint.picture) this.picture(paint.picture, m, w, h, this.out.clip(path, rule));
    }

    /** The picture an a:blipFill (or p:blipFill) names, and how it's cut and placed. */
    private blip(node: XmlNode | undefined, source: string, c: Context, ph?: Color | null): NonNullable<Paint['picture']> | null {
        const blip = child(node, 'a:blip');
        let drawn = blip && this.decoded(source, blip.attributes['r:embed']);
        if (!drawn) return null;
        const changes = elements(blip).filter((e) => /^a:(duotone|biLevel|clrChange|lum|grayscl)$/.test(e.name));
        if (changes.length && drawn.rgba) drawn = this.recolored(drawn as Pixels, changes.slice(0, 5), c, ph);
        else if (changes.length) this.out.miss('changes to a picture’s colors');
        const sides = (e: XmlNode | undefined) => ['l', 't', 'r', 'b'].map((k) => percent(e?.attributes[k], 0));
        return { drawn, crop: sides(child(node, 'a:srcRect')), fill: sides(child(node, 'a:stretch', 'a:fillRect')), opacity: percent(child(blip, 'a:alphaModFix')?.attributes.amt, 1) };
    }

    /** A picture with its colors changed: made gray, washed out, one of them see-through. */
    private recolored(picture: Pixels, changes: XmlNode[], c: Context, ph?: Color | null): Pixels {
        const steps: ((p: Uint8Array, i: number) => void)[] = [];
        const light = (p: Uint8Array, i: number) => (p[i] * 0.2126 + p[i + 1] * 0.7152 + p[i + 2] * 0.0722) / 255;
        for (const e of changes) {
            if (e.name === 'a:grayscl') steps.push((p, i) => (p[i] = p[i + 1] = p[i + 2] = light(p, i) * 255));
            else if (e.name === 'a:biLevel') {
                const least = percent(e.attributes.thresh, 0.5);
                steps.push((p, i) => (p[i] = p[i + 1] = p[i + 2] = light(p, i) >= least ? 255 : 0));
            } else if (e.name === 'a:lum') {
                const [bright, contrast] = [percent(e.attributes.bright, 0), percent(e.attributes.contrast, 0)];
                const by = contrast >= 1 ? 255 : contrast > 0 ? 1 / (1 - contrast) : 1 + contrast;
                const table = Uint8Array.from({ length: 256 }, (_, v) => Math.max(0, Math.min(255, ((v / 255 - 0.5) * by + 0.5 + bright) * 255)));
                steps.push((p, i) => {
                    for (let k = i; k < i + 3; k++) p[k] = table[p[k]];
                });
            } else if (e.name === 'a:duotone') {
                const [dark, bright] = elements(e).map((x) => this.color(x, c, ph));
                if (dark && bright)
                    steps.push((p, i) => {
                        const at = light(p, i);
                        for (let k = 0; k < 3; k++) p[i + k] = (dark[k] + (bright[k] - dark[k]) * at) * 255;
                    });
            } else {
                const [from, to] = ['a:clrFrom', 'a:clrTo'].map((k) => this.color(colorIn(child(e, k)), c, ph)?.map((v) => Math.round(v * 255)));
                if (from && to)
                    steps.push((p, i) => {
                        if (p[i] === from[0] && p[i + 1] === from[1] && p[i + 2] === from[2]) p.set([to[0], to[1], to[2], Math.min(p[i + 3], to[3])], i);
                    });
            }
        }
        // Each is a copy of the picture, so a slide can only have so many.
        if (!steps.length || !this.metafiles.spend(picture.width * picture.height)) return picture;
        const rgba = picture.rgba.slice();
        for (let i = 0; i < rgba.length; i += 4) for (const step of steps) step(rgba, i);
        return { width: picture.width, height: picture.height, rgba };
    }

    private decoded(source: string, id: string | undefined): DrawnPicture | null {
        const file = this.pkg.relationship(source, id)?.part;
        if (!file) return null;
        const kept = this.pictures.get(file.name);
        if (kept !== undefined) return kept;
        const drawn = drawPicture(file.data, this.metafiles);
        this.pixels += drawn ? drawn.width * drawn.height : 0;
        // Those of the slides before make way: they're read again if they come back.
        if (this.pixels > MOST_KEPT) {
            this.pictures.clear();
            this.pixels = drawn ? drawn.width * drawn.height : 0;
        }
        this.pictures.set(file.name, drawn);
        return drawn;
    }

    private picture({ drawn, crop, fill, opacity }: NonNullable<Paint['picture']>, m: Matrix, w: number, h: number, clip?: number) {
        const [l, t, r, b] = crop;
        const [fl, ft, fr, fb] = fill;
        const x = fl * w;
        const y = ft * h;
        const [dw, dh] = [w - x - fr * w, h - y - fb * h];
        const own: DrawingItem['clip'] = clip;
        const limits = own === undefined ? {} : { clip: own };
        if (drawn.rgba) {
            const at = this.out.picture(drawn as Pixels);
            if (at === null) return;
            const source: [number, number, number, number] = [l * drawn.width, t * drawn.height, (1 - l - r) * drawn.width, (1 - t - b) * drawn.height];
            if (source[2] <= 0 || source[3] <= 0) return;
            this.out.add({ kind: 'picture', picture: at, source, matrix: times(m, [dw, 0, 0, dh, x, y]), smooth: true, ...(opacity < 1 ? { opacity: Math.max(0, opacity) } : {}), ...limits });
        } else if (drawn.drawing) {
            const [cw, ch] = [1 - l - r, 1 - t - b];
            if (cw <= 0 || ch <= 0) return;
            // Cut by the shape it's in; without one, by the part that's left of it.
            const cut = crop.some(Boolean) && own === undefined ? { clip: this.out.clip(new Path().rect(m, 0, 0, w, h), 'nonzero') } : limits;
            this.out.add({ kind: 'drawing', drawing: drawn.drawing, matrix: times(m, [dw / cw, 0, 0, dh / ch, x - (l * dw) / cw, y - (t * dh) / ch]), ...cut });
        }
    }

    /** Something that can't be drawn, as a dashed box that says what it is. */
    private missing(what: string, m: Matrix, box: Box) {
        const path = new Path().rect(m, 0, 0, box.w, box.h);
        this.out.add({
            kind: 'shape',
            path: path.toString(),
            fill: { kind: 'color', color: 'rgba(128, 128, 128, 0.12)' },
            stroke: { paint: { kind: 'color', color: '#808080' }, width: 0.75, dash: [4, 3], cap: 'butt', join: 'miter', miter: 4 },
        });
        const flat = m[0] * m[3] - m[1] * m[2] < 0 ? times(m, [-1, 0, 0, 1, box.w, 0]) : m;
        this.out.add({
            kind: 'words',
            matrix: [flat[0] * EMU, flat[1] * EMU, flat[2] * EMU, flat[3] * EMU, flat[4], flat[5]],
            width: box.w / EMU,
            height: box.h / EMU,
            line: 'middle',
            wrap: true,
            paragraphs: [{ align: 'center', runs: [{ text: glimpse(what, 200), size: 12, color: '#707070' }] }],
        });
    }

    /** The line around a shape, or the line it is. */
    private line(properties: (XmlNode | undefined)[], styles: (XmlNode | undefined)[], c: Context, w: number, h: number, m: Matrix): Line | null {
        const piled: XmlNode[] = [];
        let color: Color | null = null;
        for (let i = properties.length - 1; i >= 0; i--) {
            const ref = child(styles[i], 'a:lnRef');
            if (ref) {
                // It says all there is to say of a line, so nothing's left of those further off.
                piled.length = 0;
                const own = c.layer.theme.styles.lines[num(ref.attributes.idx) - 1];
                if (own) piled.push(own);
                color = this.color(colorIn(ref), c);
            }
            const own = child(properties[i], 'a:ln');
            if (own) piled.push(own);
        }
        return this.lineOf(piled, c, w, h, m, color);
    }
    private lineOf(piled: XmlNode[], c: Context, w: number, h: number, m: Matrix, ph?: Color | null): Line | null {
        if (!piled.length) return null;
        const attributes: Record<string, string> = Object.assign({}, ...piled.map((p) => p.attributes));
        const last = (find: (p: XmlNode) => XmlNode | undefined) => piled.toReversed().map(find).find(Boolean);
        const fill = last(fillIn);
        const paint = fill && this.fill({ node: fill, source: c.layer.name }, c, w, h, m, ph)?.paint;
        if (!paint) return null;
        const width = Math.max(0, length(attributes.w, 9_525)) / EMU;
        const dash = last((p) => child(p, 'a:prstDash') ?? child(p, 'a:custDash'));
        const dashes =
            dash?.name === 'a:custDash'
                ? elements(dash)
                      .slice(0, 50)
                      .flatMap((d) => [percent(d.attributes.d, 1), percent(d.attributes.sp, 1)])
                : DASHES[dash?.attributes.val ?? ''];
        // A dash's round ends are part of its length: a dot is nothing but its ends.
        const round = attributes.cap === 'rnd' && dashes?.map((v, i) => (i % 2 ? v + 1 : Math.max(0.01, v - 1)));
        const join = last((p) => child(p, 'a:round') ?? child(p, 'a:bevel') ?? child(p, 'a:miter'))?.name;
        const end = (name: string): Arrow | undefined => {
            const e = last((p) => child(p, name))?.attributes;
            const size = (s: string | undefined) => ({ sm: 2, lg: 5 })[s ?? ''] ?? 3;
            return e?.type && e.type !== 'none' ? { kind: e.type, width: size(e.w), length: size(e.len) } : undefined;
        };
        return {
            paint,
            width: Math.min(width, 2_000),
            ...(dashes?.length ? { dash: round || dashes } : {}),
            cap: attributes.cap === 'rnd' ? 'round' : attributes.cap === 'sq' ? 'square' : 'butt',
            join: join === 'a:bevel' ? 'bevel' : join === 'a:miter' ? 'miter' : 'round',
            head: end('a:headEnd'),
            tail: end('a:tailEnd'),
        };
    }

    private stroke({ path, ends }: Outline['paths'][number], line: Line) {
        const { paint, width, dash, cap, join, head, tail } = line;
        this.out.add({ kind: 'shape', path: path.toString(), stroke: { paint, width, ...(dash ? { dash } : {}), cap, join, miter: 8 } }, path.box);
        if (!ends) return;
        for (const [arrow, { at, from }] of [
            [head, ends[0]],
            [tail, ends[1]],
        ] as const) {
            if (!arrow) continue;
            const d = Math.hypot(at[0] - from[0], at[1] - from[1]);
            if (!d) continue;
            // A thin line's arrowheads are as big as a 2-point one's.
            const unit = Math.max(2, width);
            const [ux, uy] = [(at[0] - from[0]) / d, (at[1] - from[1]) / d];
            // Its point at the line's end, x running back along the line.
            const place: Matrix = [-ux * unit, -uy * unit, -uy * unit, ux * unit, at[0], at[1]];
            const [l, w] = [arrow.length, arrow.width / 2];
            const p = new Path();
            if (arrow.kind === 'oval') p.ellipse(place, -l / 2, -w, l / 2, w);
            else if (arrow.kind === 'diamond') p.poly(place, [-l / 2, 0, 0, -w, l / 2, 0, 0, w], true);
            else if (arrow.kind === 'stealth') p.poly(place, [0, 0, l, -w, l * 0.6, 0, l, w], true);
            else if (arrow.kind === 'arrow') {
                p.poly(place, [l, -w, 0, 0, l, w], false);
                this.out.add({ kind: 'shape', path: p.toString(), stroke: { paint, width, cap: 'round', join: 'round', miter: 8 } });
                continue;
            } else p.poly(place, [0, 0, l, -w, l, w], true);
            this.out.add({ kind: 'shape', path: p.toString(), fill: paint });
        }
    }

    /** A chart by itself, for a document or a sheet: `width` and `height` in EMU, `theme` the part with its colors. */
    chartAlone(file: string, width: number, height: number, theme: string, options: ChartOptions): DrawingPreview | null {
        this.out = new Drawing();
        this.room = textRoom();
        this.lines = { steps: MOST_LINES };
        this.count = 0;
        const layer: Layer = { name: file, root: null, theme: (this.alone ??= new Theme(this.pkg, theme)), colors: {}, placeholders: [] };
        if (!this.chart(file, [1 / EMU, 0, 0, 1 / EMU, 0, 0], width, height, { layer, above: [], own: true }, options)) return null;
        return this.out.preview([0, 0, width / EMU, height / EMU], Math.max(1, Math.round(width / 9_525)), Math.max(1, Math.round(height / 9_525)));
    }
    private alone?: Theme;

    /** Draws a chart's part in a box; false when it isn't one. */
    private chart(name: string, m: Matrix, w: number, h: number, c: Context, options: ChartOptions): boolean {
        const own1 = this.pkg.xml(name);
        const newer = own1?.name === 'cx:chartSpace' ? translated(own1, options.cells) : undefined;
        const root = newer?.root ?? own1;
        if (root?.name !== 'c:chartSpace') return false;
        if (this.out.items.length > MOST_CHARTED) {
            this.out.miss('more charts than are drawn here');
            return true;
        }
        const override = this.pkg.related1(name, 'themeOverride')?.name;
        const map = child(root, 'c:clrMapOvr')?.attributes;
        const { theme, colors } = c.layer;
        const layer: Layer = {
            name,
            root,
            theme: override ? new Theme(this.pkg, theme.part, this.pkg.xml(override)) : theme,
            colors: map && Object.keys(map).length ? { ...map } : colors,
            placeholders: [],
        };
        const own: Context = { layer, above: [], own: true };
        const at = times(m, [EMU, 0, 0, EMU, 0, 0]);
        // Text is never mirrored.
        const flipped = at[0] * at[3] - at[1] * at[2] < 0;
        const text = this.textContext(own);
        const themed = (list: XmlNode[], { theme: n }: Usual) => list[n - 1];
        const lists = (styles: (XmlNode | undefined)[]) => new TextStyles(styles.map((s) => s && { name: 'a:lstStyle', attributes: {}, children: [s] }));
        const pen: ChartPen<Line> = {
            m: at,
            fill: (path, properties, usual, [x, y, width, height]) => {
                const said = fillIn(properties);
                const style = !said && usual ? themed(layer.theme.styles.fills, usual) : undefined;
                const place = times(at, moved(x, y));
                const fill = said ? { node: said, source: name } : style && { node: style, source: layer.theme.part };
                const color = usual && !said ? this.color(usual.color, own) : null;
                // With no theme, its color alone.
                const paint = fill ? this.fill(fill, own, width, height, place, color) : color && { paint: { kind: 'color' as const, color: css(color) } };
                if (paint) this.fillPath(path, paint, place, width, height, 'nonzero');
            },
            line: (properties, usual) => {
                const piled: XmlNode[] = [];
                let color: Color | null = null;
                if (usual) {
                    const own1 = themed(layer.theme.styles.lines, usual) ?? {
                        name: 'a:ln',
                        attributes: { w: '9525' },
                        children: [{ name: 'a:solidFill', attributes: {}, children: [{ name: 'a:schemeClr', attributes: { val: 'phClr' }, children: [] }] }],
                    };
                    piled.push(usual.times ? { ...own1, attributes: { ...own1.attributes, w: String(length(own1.attributes.w, 9_525) * usual.times) } } : own1);
                    color = this.color(usual.color, own);
                }
                const said = child(properties, 'a:ln');
                if (said) piled.push(said);
                return this.lineOf(piled, own, w / EMU, h / EMU, at, color);
            },
            stroke: (path, line) => {
                const { paint, width, dash, cap, join } = line;
                this.out.add({ kind: 'shape', path: path.toString(), stroke: { paint, width, ...(dash ? { dash } : {}), cap, join, miter: 8 } }, path.box);
            },
            // One letter, to see how it's written.
            look: (styles) => paragraphs(LETTER, lists(styles), { ...text, room: textRoom() })[0].runs[0],
            paragraphs: (body, styles) => paragraphs(body, lists(styles), text),
            words: (said, [x, y], [width, height], turn, line, wrap) => {
                let place = times(at, times(moved(x, y), turned(turn)));
                if (flipped) place = times(place, [-1, 0, 0, 1, 0, 0]);
                this.out.add({ kind: 'words', matrix: times(place, moved(-width / 2, -height / 2)), width, height, line, wrap, paragraphs: said });
            },
            miss: (what) => this.out.miss(what),
        };
        if (newer?.missing) this.out.miss(newer.missing);
        const inside = newer?.inside;
        new ChartDrawer(root, w / EMU, h / EMU, pen, inside ? { ...options, inside: (rect, fill) => inside(rect, pen, fill) } : options).draw();
        const over = this.pkg.relationship(name, child(root, 'c:userShapes')?.attributes['r:id'])?.part?.name;
        if (over) this.overChart(over, m, w, h, own);
        return true;
    }

    /** Shapes drawn by hand on a chart, each placed by its corners' shares of it. */
    private overChart(name: string, m: Matrix, w: number, h: number, c: Context) {
        const own: Context = { ...c, layer: { ...c.layer, name }, chart: true };
        for (const anchor of elements(this.pkg.xml(name))) {
            const [from, to, ext] = ['cdr:from', 'cdr:to', 'cdr:ext'].map((k) => child(anchor, k));
            const share = (e: XmlNode | undefined, k: string) => Math.max(-1, Math.min(2, num(textIn(child(e, `cdr:${k}`)).trim())));
            if (!from) continue;
            const [x, y] = [share(from, 'x') * w, share(from, 'y') * h];
            const [width, height] = to ? [share(to, 'x') * w - x, share(to, 'y') * h - y] : [length(ext?.attributes.cx), length(ext?.attributes.cy)];
            for (const e of elements(anchor)) {
                if (!/^(sp|pic|cxnSp|grpSp|graphicFrame)$/.test(local(e)) || this.count++ > MOST_SHAPES) continue;
                // It says where it is as well, in sizes the chart may have had once.
                const xfrm = child(part(e, 'spPr') ?? part(e, 'grpSpPr'), 'a:xfrm') ?? part(e, 'xfrm');
                const [off, size] = [child(xfrm, 'a:off')?.attributes, child(xfrm, 'a:ext')?.attributes];
                const [cx, cy] = [length(size?.cx), length(size?.cy)];
                // The corners of one that's nearer lying than standing are those it has after a quarter turn.
                const turn = (((num(xfrm?.attributes.rot) / 60_000) % 180) + 180) % 180;
                const lying = turn >= 45 && turn < 135;
                const [across, down] = lying ? [height, width] : [width, height];
                const [left, top] = [x + (width - across) / 2, y + (height - down) / 2];
                this.tree(
                    { name: 'cdr:tree', attributes: {}, children: [e] },
                    { matrix: times(m, moved(left, top)), sx: cx ? across / cx : 1, sy: cy ? down / cy : 1, ox: length(off?.x), oy: length(off?.y) },
                    own,
                    1
                );
            }
        }
    }

    /** What a frame holds: a table, a chart, a diagram, or an object of another program's. */
    private frame(e: XmlNode, frame: Frame, c: Context, ph: Record<string, string> | undefined) {
        const own = part(e, 'xfrm');
        const xfrm = child(own, 'a:off')
            ? own
            : this.inherited(ph, c)
                  .map((x) => child(part(x.node, 'spPr'), 'a:xfrm'))
                  .find(Boolean);
        const box = this.boxOf(xfrm, frame);
        if (!box) return;
        const m = this.placed(box, frame);
        const says = aboutShape(e)?.attributes;
        const data = child(e, 'a:graphic', 'a:graphicData');
        for (const x of elements(data)) {
            if (x.name === 'a:tbl') return this.table(x, m, frame, box, c);
            if (x.name === 'c:chart' || x.name === 'cx:chart') {
                const file = this.pkg.relationship(c.layer.name, x.attributes['r:id'])?.part;
                if (file && this.chart(file.name, m, box.w, box.h, c, {})) return;
                this.out.miss('a chart that can’t be read');
                return this.missing(`Chart${says?.name ? ` (${says.name})` : ''}`, m, box);
            }
            if (x.name === 'dgm:relIds' && this.diagrams++ < MOST_DIAGRAMS) {
                const drawing = diagramDrawing(this.pkg, c.layer.name, x);
                const tree = drawing && child(this.pkg.xml(drawing), 'dsp:spTree');
                const data = this.pkg.relationship(c.layer.name, x.attributes['r:dm'])?.part;
                const behind = drawing && data ? fillIn(child(this.pkg.xml(data.name), 'dgm:bg')) : undefined;
                const back = behind && this.fill({ node: behind, source: data!.name }, c, box.w, box.h, m);
                if (back) this.fillPath(new Path().rect(m, 0, 0, box.w, box.h), back, m, box.w, box.h, 'nonzero');
                if (tree && elements(tree).some((s) => local(s) === 'sp'))
                    return this.tree(tree, { matrix: m, sx: 1, sy: 1, ox: 0, oy: 0 }, { layer: { ...c.layer, name: drawing! }, above: c.above, own: true }, 1);
                this.out.miss('a SmartArt diagram the file has no drawing of');
                return this.missing(diagramText(this.pkg, c.layer.name, x).join(' • ') || 'SmartArt diagram', m, box);
            }
            const object = x.name === 'mc:AlternateContent' ? child(chosen(x), 'p:oleObj') : x.name === 'p:oleObj' ? x : undefined;
            const picture = child(object, 'p:pic');
            if (picture) {
                const blip = this.blip(child(picture, 'p:blipFill'), c.layer.name, c);
                if (blip) return this.picture(blip, m, box.w, box.h);
            }
            const old = object && this.oldPicture(c.layer.name, object.attributes.spid);
            if (old) return this.picture({ drawn: old, crop: [0, 0, 0, 0], fill: [0, 0, 0, 0], opacity: 1 }, m, box.w, box.h);
            if (object) return this.missing(`Embedded object${object.attributes.progId ? ` (${object.attributes.progId})` : ''}`, m, box);
        }
        this.missing(says?.descr || says?.name || 'Something not drawn here', m, box);
    }

    /** The picture PowerPoint 2007 keeps of an object or a control: in a drawing of Office 2003's kind (VML), by its shape's name there. */
    private oldPicture(source: string, spid: string | undefined): DrawnPicture | null {
        const drawing = spid && this.pkg.related1(source, 'vmlDrawing');
        if (!drawing || this.diagrams++ > MOST_DIAGRAMS) return null;
        for (const e of descendants(this.pkg.xml(drawing.name)))
            if (e.name === 'v:shape' && (e.attributes.id === spid || e.attributes['o:spid'] === spid)) {
                const picture = child(e, 'v:imagedata')?.attributes;
                return picture ? this.decoded(drawing.name, picture['o:relid'] ?? picture['r:id']) : null;
            }
        return null;
    }

    /** The ActiveX controls, over everything else: each as the picture of it the file has. */
    private controls(root: XmlNode | null, frame: Frame, c: Context) {
        for (const e of elements(child(root, 'p:cSld', 'p:controls'))) {
            const control = e.name === 'mc:AlternateContent' ? (child(e, 'mc:Fallback', 'p:control') ?? child(e, 'mc:Choice', 'p:control')) : e;
            const picture = child(control, 'p:pic');
            if (picture && this.count++ <= MOST_SHAPES) this.shape(picture, frame, c, undefined);
        }
    }

    private table(tbl: XmlNode, m: Matrix, frame: Frame, box: Box, c: Context) {
        const settings = child(tbl, 'a:tblPr');
        const id = textIn(child(settings, 'a:tableStyleId')).trim().toUpperCase();
        const style = child(settings, 'a:tableStyle') ?? this.tables.get(id) ?? builtIn(id);
        const a = settings?.attributes ?? {};
        const columns = elements(child(tbl, 'a:tblGrid'))
            .filter((g) => g.name === 'a:gridCol')
            .slice(0, 1_000)
            .map((g) => Math.max(0, length(g.attributes.w)));
        const rows = elements(tbl)
            .filter((r) => r.name === 'a:tr')
            .slice(0, 5_000);
        const xs = [0];
        for (const w of columns) xs.push(xs[xs.length - 1] + w);
        // The columns are in the file's own sizes; a group can have stretched the frame.
        const stretch: Matrix = xs[xs.length - 1] && frame.sx !== 1 ? [frame.sx, 0, 0, frame.sy, 0, 0] : IDENTITY;
        const to = times(m, stretch);
        const cells = rows.map((r) => elements(r).filter((x) => x.name === 'a:tc'));
        const heights = rows.map((r, i) => {
            const says = Math.max(0, length(r.attributes.h));
            // A row grows with its text: PowerPoint keeps its height as it came to be, other programs the least it can be.
            const needs = Math.max(
                0,
                ...cells[i]
                    .slice(0, columns.length)
                    .map((t, x) => (num(t.attributes.rowSpan, 1) > 1 || yes(t.attributes.hMerge) ? 0 : needed(t, xs[Math.min(columns.length, x + Math.max(1, num(t.attributes.gridSpan, 1)))] - xs[x])))
            );
            return needs > says * 1.3 ? needs : says;
        });
        const ys = [0];
        for (const height of heights) ys.push(ys[ys.length - 1] + height);
        const parts = (row: number, column: number): XmlNode[] => {
            const at = (name: string) => child(style, `a:${name}`);
            const [last, right] = [rows.length - 1, columns.length - 1];
            const [first, end, left, far] = [yes(a.firstRow) && row === 0, yes(a.lastRow) && row === last, yes(a.firstCol) && column === 0, yes(a.lastCol) && column === right];
            return [
                at('wholeTbl'),
                yes(a.bandCol) && !left && !far ? at((column - (yes(a.firstCol) ? 1 : 0)) % 2 ? 'band2V' : 'band1V') : undefined,
                yes(a.bandRow) && !first && !end ? at((row - (yes(a.firstRow) ? 1 : 0)) % 2 ? 'band2H' : 'band1H') : undefined,
                far ? at('lastCol') : undefined,
                left ? at('firstCol') : undefined,
                end ? at('lastRow') : undefined,
                first ? at('firstRow') : undefined,
                (first || end) && (column === 0 || column === right) ? at(`${first ? 'n' : 's'}${column === 0 ? 'w' : 'e'}Cell`) : undefined,
            ].filter((x): x is XmlNode => !!x);
        };
        const lines: [Line, number, number, number, number][] = [];
        const texts: (() => void)[] = [];
        // The table's own fill, behind its cells', or its style's.
        const own = fillIn(settings);
        const back = own
            ? this.fill({ node: own, source: c.layer.name }, c, xs[xs.length - 1], ys[ys.length - 1], to)
            : this.styled(child(style, 'a:tblBg'), c, xs[xs.length - 1], ys[ys.length - 1], to);
        if (back) this.fillPath(new Path().rect(to, 0, 0, xs[xs.length - 1], ys[ys.length - 1]), back, to, xs[xs.length - 1], ys[ys.length - 1], 'nonzero');
        let count = 0;
        for (const [r, row] of cells.entries())
            for (const [i, cell] of row.slice(0, columns.length).entries()) {
                if (++count > MOST_CELLS) return this.out.miss('the rest of a long table');
                if (yes(cell.attributes.hMerge) || yes(cell.attributes.vMerge)) continue;
                const right = Math.min(columns.length, i + Math.max(1, Math.trunc(num(cell.attributes.gridSpan, 1))));
                const bottom = Math.min(rows.length, r + Math.max(1, Math.trunc(num(cell.attributes.rowSpan, 1))));
                const [x, y, w, h] = [xs[i], ys[r], xs[right] - xs[i], ys[bottom] - ys[r]];
                const at = times(to, moved(x, y));
                const properties = child(cell, 'a:tcPr');
                const looks = parts(r, i);
                const own = fillIn(properties);
                const fill = own
                    ? this.fill({ node: own, source: c.layer.name }, c, w, h, at)
                    : looks
                          .toReversed()
                          .map((l) => this.styled(child(l, 'a:tcStyle'), c, w, h, at))
                          .find((f) => f !== undefined);
                if (fill) this.fillPath(new Path().rect(at, 0, 0, w, h), fill, at, w, h, 'nonzero');
                const sides = [
                    ['a:lnL', 'left', i === 0, x, y, x, y + h],
                    ['a:lnR', 'right', right === columns.length, x + w, y, x + w, y + h],
                    ['a:lnT', 'top', r === 0, x, y, x + w, y],
                    ['a:lnB', 'bottom', bottom === rows.length, x, y + h, x + w, y + h],
                ] as const;
                for (const [name, side, edge, x1, y1, x2, y2] of sides) {
                    const said = child(properties, name);
                    let line: Line | null = null;
                    if (said) line = this.lineOf([said], c, w, h, at);
                    else {
                        const inside = side === 'left' || side === 'right' ? 'insideV' : 'insideH';
                        // What the whole table has between its cells; what a row or column has at its edges is its own.
                        const e = looks
                            .toReversed()
                            .map((l, k) => child(l, 'a:tcStyle', 'a:tcBdr', `a:${k === looks.length - 1 && !edge ? inside : side}`))
                            .find(Boolean);
                        const ref = child(e, 'a:lnRef');
                        const pile = ref ? [c.layer.theme.styles.lines[num(ref.attributes.idx) - 1]].filter(Boolean) : [child(e, 'a:ln')].filter((l): l is XmlNode => !!l);
                        line = this.lineOf(pile, c, w, h, at, this.color(colorIn(ref), c));
                    }
                    if (line) lines.push([line, x1, y1, x2, y2]);
                }
                const body = child(cell, 'a:txBody');
                if (body)
                    texts.push(() => {
                        const attributes: Record<string, string> = {};
                        const parts: Record<string, XmlNode> = {};
                        for (const look of looks) {
                            const text = child(look, 'a:tcTxStyle');
                            if (text?.attributes.b) attributes.b = text.attributes.b;
                            if (text?.attributes.i) attributes.i = text.attributes.i;
                            const color = colorIn(text);
                            if (color) parts.fill = { name: 'a:solidFill', attributes: {}, children: [color] };
                        }
                        const p = properties?.attributes ?? {};
                        const [ml, mt, mr, mb] = [length(p.marL, INSET.l), length(p.marT, INSET.t), length(p.marR, INSET.r), length(p.marB, INSET.b)];
                        const said = paragraphs(body, new TextStyles([this.defaults, child(body, 'a:lstStyle')], { after: 1, attributes, parts }), this.textContext(c));
                        if (!said.some((q) => q.runs.some((t) => t.text.trim()))) return;
                        const quarter = p.vert === 'vert' || p.vert === 'eaVert' ? 90 : p.vert === 'vert270' ? -90 : 0;
                        const [iw, ih] = [Math.max(0, w - ml - mr), Math.max(0, h - mt - mb)];
                        const [tw, th] = quarter ? [ih, iw] : [iw, ih];
                        const place = times(at, times(moved(ml + iw / 2, mt + ih / 2), times(turned(quarter), moved(-tw / 2, -th / 2))));
                        this.out.add({
                            kind: 'words',
                            matrix: [place[0] * EMU, place[1] * EMU, place[2] * EMU, place[3] * EMU, place[4], place[5]],
                            width: tw / EMU,
                            height: th / EMU,
                            line: p.anchor === 'ctr' ? 'middle' : p.anchor === 'b' ? 'bottom' : 'top',
                            wrap: true,
                            paragraphs: said,
                        });
                    });
            }
        for (const [line, x1, y1, x2, y2] of lines) {
            const { paint, width, dash, cap, join } = line;
            const path = new Path().move(to, x1, y1).line(to, x2, y2);
            this.out.add({ kind: 'shape', path: path.toString(), stroke: { paint, width, ...(dash ? { dash } : {}), cap: dash ? cap : 'square', join, miter: 8 } });
        }
        for (const text of texts) text();
        if (!count) this.missing('An empty table', m, box);
    }

    /** A fill in a table's style: the fill itself, or one of the theme's; undefined when it says nothing. */
    private styled(node: XmlNode | undefined, c: Context, w: number, h: number, m: Matrix): Paint | null | undefined {
        const own = fillIn(child(node, 'a:fill'));
        if (own) return this.fill({ node: own, source: c.layer.name }, c, w, h, m);
        const ref = child(node, 'a:fillRef');
        const fill = ref && this.styleFill(num(ref.attributes.idx), c);
        return fill && this.fill(fill, c, w, h, m, this.color(colorIn(ref), c));
    }
}

interface Context {
    layer: Layer;
    /** The master, then the layout. */
    above: Layer[];
    /** The slide itself, rather than what's under it. */
    own: boolean;
    /** Drawn on a chart. */
    chart?: boolean;
}

/** About how tall a cell must be for its text, in EMU: only its characters are counted, so it's only for heights that can't be. */
function needed(cell: XmlNode, width: number): number {
    const p = child(cell, 'a:tcPr')?.attributes ?? {};
    const room = Math.max(EMU, width - length(p.marL, INSET.l) - length(p.marR, INSET.r)) / EMU;
    let height = 0;
    if (p.vert && p.vert !== 'horz') return 0;
    for (const e of elements(child(cell, 'a:txBody'))) {
        if (e.name !== 'a:p') continue;
        const runs = elements(e).filter((r) => r.name === 'a:r' || r.name === 'a:fld');
        const size = num((child(runs[0], 'a:rPr') ?? child(e, 'a:endParaRPr'))?.attributes.sz, 1_800) / 100;
        let characters = 0;
        for (const r of runs) characters += textIn(child(r, 'a:t')).length;
        height += Math.max(1, Math.ceil((characters * size * 0.42) / room)) * Math.min(400, Math.max(1, size)) * 1.2;
    }
    return Math.min(5_000, height) * EMU + length(p.marT, INSET.t) + length(p.marB, INSET.b);
}

/** A picture's pixels, all of them more see-through. */
function faded({ width, height, rgba }: Pixels, opacity: number): Pixels {
    const out = rgba.slice();
    for (let i = 3; i < out.length; i += 4) out[i] *= Math.max(0, opacity);
    return { width, height, rgba: out };
}

/** A pattern, as the nearest of the hatches there are, or for dots as the color they come to. */
function pattern(name: string, front: Color, back: Color): DrawingPaint {
    const share = /^pct(\d+)$/.exec(name);
    if (share) return { kind: 'color', color: css(mixed(back, front, Number(share[1]) / 100)) };
    const style = /cross|grid|check|weave|plaid|trellis|sphere/i.test(name)
        ? /diag|diamond|trellis|weave|check|sphere/i.test(name) || name === 'openDmnd' || name === 'solidDmnd'
            ? 5
            : 4
        : /upDiag/i.test(name)
          ? 3
          : /dnDiag|shingle|zigZag|wave/i.test(name)
            ? 2
            : /vert/i.test(name)
              ? 1
              : /dmnd/i.test(name)
                ? 5
                : /horz|brick/i.test(name)
                  ? 0
                  : null;
    return style === null ? { kind: 'color', color: css(mixed(back, front, 0.5)) } : { kind: 'hatch', style, color: css(front), back: css(back) };
}

/** Some of a ready-made shape's faces are lighter or darker than the rest, by set amounts. */
function shaded(paint: Paint, how: Outline['paths'][number]['fill']): Paint {
    const by = { norm: 0, none: 0, lighten: 0.4, lightenLess: 0.2, darken: -0.4, darkenLess: -0.2 }[how] ?? 0;
    if (!by || !paint.paint) return paint;
    const change = (color: string): string => {
        const m =
            /^#(..)(..)(..)$/
                .exec(color)
                ?.slice(1)
                .map((x) => parseInt(x, 16)) ?? /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(color)?.slice(1).map(Number);
        if (!m) return color;
        const to = by > 0 ? 1 : 0;
        return css([...m.slice(0, 3).map((v) => v / 255 + (to - v / 255) * Math.abs(by)), m[3] ?? 1] as Color);
    };
    const p = paint.paint;
    if (p.kind === 'color') return { paint: { ...p, color: change(p.color) } };
    if (p.kind === 'gradient') return { paint: { ...p, stops: p.stops.map(([at, color]) => [at, change(color)]) } };
    return paint;
}

const scheme = (val: string, ...steps: [string, number][]): XmlNode => ({
    name: 'a:schemeClr',
    attributes: { val },
    children: steps.map(([name, v]) => ({ name: `a:${name}`, attributes: { val: String(v) }, children: [] })),
});
const node = (name: string, ...children: XmlNode[]): XmlNode => ({ name: `a:${name}`, attributes: {}, children });
const lineAround = (sides: string[], color: string, w: number): XmlNode =>
    node('tcBdr', ...sides.map((s) => node(s, { name: 'a:ln', attributes: { w: String(w) }, children: [node('solidFill', scheme(color))] })));
const ALL_SIDES = ['left', 'right', 'top', 'bottom', 'insideH', 'insideV'];

/** Styles PowerPoint has built in, which a file can name without having them. Other names get lines and no color. */
const MEDIUM_2: Record<string, string> = {
    '{073A0DAA-6AF3-43AB-8588-CEC1D06C72B9}': 'dk1',
    '{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}': 'accent1',
    '{21E4AEA4-8DFA-4A89-87EB-49C32662AFE0}': 'accent2',
    '{F5AB1C69-6EDB-4FF4-983F-18BD219EF322}': 'accent3',
    '{00A15C55-8517-42AA-B614-E9B94910E393}': 'accent4',
    '{7DF18680-E054-41AD-8BC1-D1AEF772440D}': 'accent5',
    '{93296810-A885-4BE3-A3E7-6D5BEEA58F35}': 'accent6',
};
function builtIn(id: string): XmlNode | undefined {
    if (!id || id === '{2D5ABB26-0587-4C30-8999-92F81FD0307C}') return undefined;
    const accent = Object.hasOwn(MEDIUM_2, id) ? MEDIUM_2[id] : null;
    const filled = (...color: Parameters<typeof scheme>) => node('fill', node('solidFill', scheme(...color)));
    if (!accent) return node('tblStyle', node('wholeTbl', node('tcTxStyle', scheme('tx1')), node('tcStyle', lineAround(ALL_SIDES, 'tx1', 12_700))));
    const strong = (side?: string): XmlNode =>
        node('x', { name: 'a:tcTxStyle', attributes: { b: 'on' }, children: [scheme('lt1')] }, node('tcStyle', ...(side ? [lineAround([side], 'lt1', 38_100)] : []), filled(accent)));
    return node(
        'tblStyle',
        node('wholeTbl', node('tcTxStyle', scheme('dk1')), node('tcStyle', lineAround(ALL_SIDES, 'lt1', 12_700), filled(accent, ['tint', 20_000]))),
        node('band1H', node('tcStyle', filled(accent, ['tint', 40_000]))),
        node('band1V', node('tcStyle', filled(accent, ['tint', 40_000]))),
        ...(
            [
                ['firstRow', 'bottom'],
                ['lastRow', 'top'],
                ['firstCol', undefined],
                ['lastCol', undefined],
            ] as const
        ).map(([name, side]) => ({ ...strong(side), name: `a:${name}` }))
    );
}
