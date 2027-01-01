import { Budget, TooBig } from '../../core/limits';
import type { DrawingBlend, DrawingItem, DrawingMask, DrawingPaint, DrawingPreview, Matrix } from '../../core/types';
import type { PathCommand } from '../font/raster';
import { CMYK, cssColor, GRAY, readSpace, RGB, type Space } from './colors';
import type { Page } from './document';
import type { Resolver } from './file';
import { readFunction, startWork } from './functions';
import { drawFont, type DrawFont } from './glyphs';
import { pagePicture, type Pixels } from './images';
import { gradientOf, readShading, shadingPicture, type Shading } from './shading';
import { Dict, Lexer, Name, PdfSyntaxError, Str, Stream, WHITE, type Value } from './syntax';

/**
 * Draws a page: runs its content streams (ISO 32000-1 sections 8 and 9), and gives what they paint as a drawing. Shapes
 * and pictures, text in the document's own fonts (as outlines, so it looks as it was made to), color spaces, patterns
 * and shadings, transparency (section 11: groups, soft masks, blend modes), layers that start hidden, and what
 * annotations and form fields look like (section 12.5.5).
 *
 * Taken more simply: overprinting, knockout groups, and lines drawn with a gradient, which get the color in its middle.
 */

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
/** a, then b. */
const then = (a: Matrix, b: Matrix): Matrix => [
    a[0] * b[0] + a[1] * b[2],
    a[0] * b[1] + a[1] * b[3],
    a[2] * b[0] + a[3] * b[2],
    a[2] * b[1] + a[3] * b[3],
    a[4] * b[0] + a[5] * b[2] + b[4],
    a[4] * b[1] + a[5] * b[3] + b[5],
];
const scaleOf = (m: Matrix) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));

/** What one page may take: operators run, items drawn, characters of paths, and its pictures' pixels. */
const MOST_OPERATORS = 3_000_000;
const MOST_ITEMS = 400_000;
const MOST_PATH = 60_000_000;
const MOST_PIXELS = 400 << 20;
const STREAM_LIMIT = 1 << 27;
/** Forms, patterns and masks inside each other. */
const MOST_DEPTH = 14;
const MOST_STACK = 512;

type Box = [left: number, top: number, right: number, bottom: number];

interface Ink {
    space: Space;
    css: string;
    /** A pattern in its place. */
    pattern?: Dict | Stream;
}

interface State {
    ctm: Matrix;
    clip: number | undefined;
    /** What the clip leaves, at most. */
    box: Box;
    fill: Ink;
    stroke: Ink;
    width: number;
    cap: 'butt' | 'round' | 'square';
    join: 'miter' | 'round' | 'bevel';
    miter: number;
    dash: number[];
    dashFrom: number;
    fillAlpha: number;
    strokeAlpha: number;
    blend: DrawingBlend | undefined;
    mask: DrawingMask | null;
    font: DrawFont | null;
    size: number;
    charSpace: number;
    wordSpace: number;
    across: number;
    leading: number;
    rise: number;
    render: number;
}

const BLENDS: Record<string, DrawingBlend | undefined> = {
    Normal: undefined,
    Compatible: undefined,
    Multiply: 'multiply',
    Screen: 'screen',
    Overlay: 'overlay',
    Darken: 'darken',
    Lighten: 'lighten',
    ColorDodge: 'color-dodge',
    ColorBurn: 'color-burn',
    HardLight: 'hard-light',
    SoftLight: 'soft-light',
    Difference: 'difference',
    Exclusion: 'exclusion',
    Hue: 'hue',
    Saturation: 'saturation',
    Color: 'color',
    Luminosity: 'luminosity',
};
const CAPS = ['butt', 'round', 'square'] as const;
const JOINS = ['miter', 'round', 'bevel'] as const;
/** Inline pictures' short keys (section 8.9.7, table 93). */
const SHORT_KEYS: Record<string, string> = { BPC: 'BitsPerComponent', CS: 'ColorSpace', D: 'Decode', DP: 'DecodeParms', F: 'Filter', H: 'Height', IM: 'ImageMask', I: 'Interpolate', W: 'Width' };

const fixed = (v: number) => {
    const n = Math.round(v * 1000) / 1000;
    return Number.isFinite(n) ? n : 0;
};

/** A path as it's built: its text, in the drawing's units, and how far it reaches. */
class Path {
    text = '';
    box: Box = [Infinity, Infinity, -Infinity, -Infinity];
    private plain = false;
    private whole = 0;
    private here: [number, number] = [0, 0];
    private start: [number, number] = [0, 0];

    private point(m: Matrix, x: number, y: number): string {
        const px = x * m[0] + y * m[2] + m[4];
        const py = x * m[1] + y * m[3] + m[5];
        const { box } = this;
        if (px < box[0]) box[0] = px;
        if (py < box[1]) box[1] = py;
        if (px > box[2]) box[2] = px;
        if (py > box[3]) box[3] = py;
        return `${fixed(px)} ${fixed(py)}`;
    }
    get current(): [number, number] {
        return this.here;
    }
    move(m: Matrix, x: number, y: number): void {
        this.text += `M${this.point(m, x, y)}`;
        this.here = this.start = [x, y];
    }
    line(m: Matrix, x: number, y: number): void {
        // A line with nowhere to start from starts where it ends.
        this.text += `${this.text ? 'L' : 'M'}${this.point(m, x, y)}`;
        this.here = [x, y];
    }
    curve(m: Matrix, a: number, b: number, c: number, d: number, e: number, f: number): void {
        if (!this.text) this.move(m, a, b);
        this.text += `C${this.point(m, a, b)} ${this.point(m, c, d)} ${this.point(m, e, f)}`;
        this.here = [e, f];
    }
    close(): void {
        if (this.text) this.text += 'Z';
        this.here = this.start;
    }
    rectangle(m: Matrix, x: number, y: number, w: number, h: number): void {
        this.plain = !this.text && (m[1] === 0 ? m[2] === 0 : m[0] === 0 && m[3] === 0);
        this.move(m, x, y);
        this.line(m, x + w, y);
        this.line(m, x + w, y + h);
        this.line(m, x, y + h);
        this.close();
        this.whole = this.text.length;
    }
    /** When it's one upright rectangle too thin to see well, the line down its middle, and how thick it is. */
    rule(): { path: string; width: number } | null {
        if (!this.plain || this.whole !== this.text.length) return null;
        const [left, top, right, bottom] = this.box;
        const [w, h] = [right - left, bottom - top];
        if (Math.min(w, h) >= 1 || Math.max(w, h) < 2) return null;
        const [x, y] = [fixed((left + right) / 2), fixed((top + bottom) / 2)];
        return h < w ? { path: `M${fixed(left)} ${y}L${fixed(right)} ${y}`, width: h } : { path: `M${x} ${fixed(top)}L${x} ${fixed(bottom)}`, width: w };
    }
    outline(m: Matrix, path: PathCommand[]): void {
        let [x, y] = [0, 0];
        for (const c of path) {
            if (c[0] === 'M') this.move(m, c[1], c[2]);
            else if (c[0] === 'L') this.line(m, c[1], c[2]);
            else if (c[0] === 'Q') {
                const [, a, b, e, f] = c;
                this.curve(m, x + ((a - x) * 2) / 3, y + ((b - y) * 2) / 3, e + ((a - e) * 2) / 3, f + ((b - f) * 2) / 3, e, f);
            } else if (c[0] === 'C') this.curve(m, c[1], c[2], c[3], c[4], c[5], c[6]);
            else {
                this.text += 'Z';
                continue;
            }
            [x, y] = [c[c.length - 2] as number, c[c.length - 1] as number];
        }
    }
}

const within = (a: Box, b: Box): Box => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
const empty = (b: Box) => !(b[2] > b[0]) || !(b[3] > b[1]);
/** The box round a rectangle once it's moved. */
function bounds(m: Matrix, x0: number, y0: number, x1: number, y1: number): Box {
    const path = new Path();
    for (const [x, y] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) path.line(m, x, y); // prettier-ignore
    return path.box;
}

function boxPath([left, top, right, bottom]: Box): Path {
    const path = new Path();
    path.rectangle(IDENTITY, left, top, right - left, bottom - top);
    return path;
}

/** What drawings of one page share: how much they've taken, their pictures, and what couldn't be drawn. */
class Shared {
    operators = 0;
    items = 0;
    path = 0;
    readonly pixels = new Budget('Its pictures', MOST_PIXELS);
    readonly pictures: DrawingPreview['pictures'] = [];
    readonly notes = new Set<string>();
    /** Fonts the file doesn't have. */
    readonly absent = new Set<string>();
    readonly images = new Map<Stream, { across: number; pixels: Pixels; plain?: number; colors: Map<string, number> } | null>();
    readonly cells = new Map<Stream, Map<string, DrawingPreview | null>>();
    stopped = false;

    constructor(
        readonly r: Resolver,
        readonly layers: Layers
    ) {}

    room(): boolean {
        if (this.operators <= MOST_OPERATORS && this.items <= MOST_ITEMS && this.path <= MOST_PATH) return true;
        this.stopped = true;
        this.notes.add('it has more to draw than any real page, so the rest is left out');
        return false;
    }
}

/** Layers (optional content, section 8.11): which start hidden, by the document's default configuration. */
class Layers {
    private readonly off = new Set<Dict>();
    private readonly on = new Set<Dict>();
    private readonly hidden: boolean;

    constructor(
        private readonly r: Resolver,
        catalog: Dict | null
    ) {
        const d = r.dict(r.dict(catalog?.get('OCProperties'))?.get('D'));
        const all = (key: string) => r.array(d?.get(key)).flatMap((x) => r.dict(x) ?? []);
        for (const g of all('OFF')) this.off.add(g);
        for (const g of all('ON')) this.on.add(g);
        this.hidden = d?.name('BaseState') === 'OFF';
    }

    shows(v: Value | undefined, depth = 0): boolean {
        const d = this.r.dict(v);
        if (!d || depth > 4) return true;
        if (d.name('Type') === 'OCMD') {
            const held = this.r.get(d.get('OCGs'));
            const groups = Array.isArray(held) ? held : held ? [held] : [];
            if (!groups.length) return true;
            const shown = groups.map((g) => this.shows(g, depth + 1));
            const policy = d.name('P') ?? 'AnyOn';
            if (policy === 'AllOn') return shown.every(Boolean);
            if (policy === 'AnyOff') return shown.some((s) => !s);
            if (policy === 'AllOff') return shown.every((s) => !s);
            return shown.some(Boolean);
        }
        return this.hidden ? this.on.has(d) : !this.off.has(d);
    }
}

class Drawer {
    private items: DrawingItem[] = [];
    private readonly clips: DrawingPreview['clips'] = [];
    /** The last item, when more text in the same color can go in it. */
    private joining: { item: Extract<DrawingItem, { kind: 'shape' }>; list: DrawingItem[] } | null = null;
    /** What's in the last item cut by a soft mask, by where it is. */
    private under: { last: DrawingItem; boxes: Box[] } | null = null;
    /** Marked content that's in a hidden layer, or not, one inside the other. */
    private hidden = 0;

    constructor(
        private readonly s: Shared,
        private readonly view: Box
    ) {}

    drawing(view: Box = this.view, items = this.items): DrawingPreview {
        const [w, h] = [view[2] - view[0], view[3] - view[1]];
        return { kind: 'drawing', view: [view[0], view[1], w, h], width: (w * 96) / 72, height: (h * 96) / 72, items, pictures: this.s.pictures, clips: this.clips };
    }

    /** The whole of it. A page starts see-through and is put on the paper when it's done (section 11.4.7), so what blends doesn't blend with the paper. */
    page(): DrawingPreview {
        return this.items.some((i) => i.blend) ? this.drawing(this.view, [this.group(this.view, this.items, {})]) : this.drawing();
    }

    initial(ctm: Matrix): State {
        const black: Ink = { space: GRAY, css: '#000000' };
        return {
            ctm, clip: undefined, box: this.view, fill: black, stroke: black, width: 1, cap: 'butt', join: 'miter', miter: 10, dash: [], dashFrom: 0,
            fillAlpha: 1, strokeAlpha: 1, blend: undefined, mask: null, font: null, size: 0, charSpace: 0, wordSpace: 0, across: 1, leading: 0, rise: 0, render: 0,
        }; // prettier-ignore
    }

    /** Puts an item in the drawing, cut to the clip, under the soft mask, blended. */
    private emit(gs: State, item: DrawingItem, alpha: number, clip = gs.clip, reach = gs.box): void {
        const box = within(gs.box, reach);
        if (this.hidden || empty(gs.box) || alpha <= 0) return;
        this.s.items++;
        if (clip !== undefined) item.clip = clip;
        if (alpha < 1) item.opacity = alpha;
        this.joining = null;
        if (gs.mask) {
            if (empty(box)) return;
            // Drawn aside costs more.
            this.s.items += 20;
            const last = this.items.at(-1);
            const { under } = this;
            // The same mask goes on, over nothing it's on already: they can be cut together.
            if (last?.kind === 'drawing' && under?.last === last && last.mask === gs.mask && !gs.blend && under.boxes.length < 64 && under.boxes.every((b) => empty(within(b, box)))) {
                const view = last.drawing.view;
                last.drawing.items.push(item);
                const all = this.group([Math.min(view[0], box[0]), Math.min(view[1], box[1]), Math.max(view[0] + view[2], box[2]), Math.max(view[1] + view[3], box[3])], last.drawing.items, {
                    mask: gs.mask,
                });
                this.items[this.items.length - 1] = under.last = all;
                under.boxes.push(box);
                return;
            }
            item = this.group(box, [item], { mask: gs.mask });
            this.under = gs.blend ? null : { last: item, boxes: [box] };
        }
        if (gs.blend) item.blend = gs.blend;
        this.items.push(item);
    }

    private group(box: Box, items: DrawingItem[], extra: { mask?: DrawingMask; opacity?: number; clip?: number }): DrawingItem {
        return { kind: 'drawing', drawing: this.drawing(box, items), matrix: [box[2] - box[0], 0, 0, box[3] - box[1], box[0], box[1]], group: true, ...extra };
    }

    /** Runs what `draw` paints into a list of its own. */
    private aside(draw: () => void): DrawingItem[] {
        const kept = this.items;
        this.items = [];
        try {
            draw();
            return this.items;
        } finally {
            this.items = kept;
        }
    }

    private cut(gs: State, path: Path, rule: 'nonzero' | 'evenodd'): void {
        this.s.path += path.text.length;
        this.clips.push({ path: path.text, rule, ...(gs.clip === undefined ? {} : { within: gs.clip }) });
        gs.clip = this.clips.length - 1;
        gs.box = within(gs.box, path.box);
    }

    /** Cut to a rectangle of the space `m` places. */
    private cutTo(gs: State, m: Matrix, box: number[]): void {
        if (box.length !== 4) return;
        const path = new Path();
        for (const [x, y] of [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]]) path.line(m, x, y); // prettier-ignore
        path.close();
        this.cut(gs, path, 'nonzero');
    }

    private fill(gs: State, path: Path, rule: 'nonzero' | 'evenodd', base: Matrix, resources: Dict | null, depth: number, text = false): void {
        if (!path.text) return;
        this.s.path += path.text.length;
        const { fill } = gs;
        if (fill.pattern) return this.patterned(gs, path, rule, base, resources, depth);
        // Rules in tables are often thin rectangles: drawn as lines, they never get thinner than a pixel.
        const thin = text ? null : path.rule();
        if (thin) {
            const [x, y] = [thin.width / 2 + 1, thin.width / 2 + 1];
            const stroke = { paint: { kind: 'color', color: fill.css } as const, width: fixed(thin.width), cap: 'butt', join: 'miter', miter: 10 } as const;
            return this.emit(gs, { kind: 'shape', path: thin.path, stroke }, gs.fillAlpha, gs.clip, [path.box[0] - x, path.box[1] - y, path.box[2] + x, path.box[3] + y]);
        }
        // Text set letter by letter would be thousands of items: what's next to it in the same color joins it.
        const last = this.joining;
        if (text && last && last.list === this.items && last.item.clip === gs.clip && !gs.mask && !gs.blend && gs.fillAlpha === 1 && !this.hidden && last.item.path.length < 20_000) {
            const paint = last.item.fill;
            if (paint?.kind === 'color' && paint.color === fill.css) {
                last.item.path += path.text;
                return;
            }
        }
        const item: Extract<DrawingItem, { kind: 'shape' }> = { kind: 'shape', path: path.text, fill: { kind: 'color', color: fill.css }, ...(rule === 'evenodd' ? { rule } : {}) };
        this.emit(gs, item, gs.fillAlpha, gs.clip, path.box);
        if (text && gs.fillAlpha === 1 && !gs.mask && !gs.blend) this.joining = { item, list: this.items };
    }

    /** A shape filled with a pattern: tiles, or a shading. */
    private patterned(gs: State, path: Path, rule: 'nonzero' | 'evenodd', base: Matrix, resources: Dict | null, depth: number): void {
        const { r } = this.s;
        const pattern = gs.fill.pattern!;
        const dict = pattern instanceof Stream ? pattern.dict : pattern;
        const own = r.array(dict.get('Matrix')).map((x) => r.number(x) ?? 0);
        const matrix = then(own.length === 6 ? (own as Matrix) : IDENTITY, base);
        const shape = (fill: DrawingPaint) => this.emit(gs, { kind: 'shape', path: path.text, fill, ...(rule === 'evenodd' ? { rule } : {}) }, gs.fillAlpha, gs.clip, path.box);
        if (r.number(dict.get('PatternType')) === 2) {
            const shading = readShading(r, dict.get('Shading'), resources);
            if (!shading) return;
            if (shading.background) shape({ kind: 'color', color: shading.background });
            const gradient = gradientOf(r, shading, matrix);
            if (gradient) return shape(gradient);
            const inside = { ...gs };
            this.cut(inside, path, rule);
            this.shade(inside, shading, matrix);
            return;
        }
        if (!(pattern instanceof Stream)) return;
        const cell = this.cell(pattern, gs.fill.css, scaleOf(matrix) || 1, resources, depth);
        if (!cell) return;
        const [x0, y0, w, h] = cell.drawing.view;
        const k = cell.scale;
        const m = then([1 / k, 0, 0, 1 / k, 0, 0], matrix);
        // Where in tiles the shape is: when it's in only a few, each is drawn as itself, which is sharper than a repeated picture.
        const area = within(gs.box, path.box);
        const d = m[0] * m[3] - m[1] * m[2];
        if (!d || !Number.isFinite(1 / d) || empty(area)) return;
        const back: Matrix = [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d];
        const need = bounds(back, area[0], area[1], area[2], area[3]);
        const [bw, bh] = [cell.box[2] - cell.box[0], cell.box[3] - cell.box[1]];
        const [i0, i1] = [Math.floor((need[0] - x0 - bw) / w + 1e-6) + 1, Math.ceil((need[2] - x0) / w - 1e-6) - 1];
        const [j0, j1] = [Math.floor((need[1] - y0 - bh) / h + 1e-6) + 1, Math.ceil((need[3] - y0) / h - 1e-6) - 1];
        const tiles = (i1 - i0 + 1) * (j1 - j0 + 1);
        if (tiles > 0 && tiles * Math.max(1, cell.drawing.items.length) <= 40) {
            const inside = { ...gs };
            this.cut(inside, path, rule);
            const whole = { ...cell.drawing, view: [x0, y0, bw, bh] as DrawingPreview['view'] };
            for (let j = j0; j <= j1; j++)
                for (let i = i0; i <= i1; i++)
                    this.emit(inside, { kind: 'drawing', drawing: whole, matrix: then([bw, 0, 0, bh, x0 + i * w, y0 + j * h], m), ...(gs.fillAlpha < 1 ? { group: true } : {}) }, gs.fillAlpha);
            return;
        }
        shape({ kind: 'pattern', drawing: cell.drawing, matrix: m, reach: Math.max(0, bw / w - 1, bh / h - 1) - 1e-3 });
    }

    /** One tile of a tiling pattern (section 8.7.3), `scale` times its own units: so its numbers are about as fine as the page's. */
    private cell(stream: Stream, css: string, scale: number, resources: Dict | null, depth: number): { drawing: DrawingPreview; scale: number; box: Box } | null {
        const { r, cells } = this.s;
        const number = (key: string) => r.number(stream.dict.get(key)) ?? 0;
        const box = r.array(stream.dict.get('BBox')).map((x) => r.number(x) ?? 0);
        if (box.length !== 4 || depth >= MOST_DEPTH) return null;
        const corners = bounds([scale, 0, 0, scale, 0, 0], box[0], box[1], box[2], box[3]);
        const [w, h] = [Math.abs(number('XStep')) * scale || corners[2] - corners[0], Math.abs(number('YStep')) * scale || corners[3] - corners[1]];
        if (!(w > 0) || !(h > 0) || empty(corners)) return null;
        // An uncolored one (paint type 2) is a stencil, in the color it's used with.
        const plain = number('PaintType') === 2;
        const key = `${scale} ${plain ? css : ''}`;
        const known = cells.get(stream) ?? new Map<string, DrawingPreview | null>();
        cells.set(stream, known);
        let drawing = known.get(key);
        if (drawing === undefined) {
            known.set(key, null);
            const child = new Drawer(this.s, corners);
            const gs = child.initial([scale, 0, 0, scale, 0, 0]);
            if (plain) gs.fill = gs.stroke = { space: RGB, css };
            child.cutTo(gs, gs.ctm, box);
            child.run(r.decode(stream, STREAM_LIMIT).data, r.dict(stream.dict.get('Resources')) ?? resources, gs, depth + 1, plain);
            drawing = { ...child.drawing(corners), view: [corners[0], corners[1], w, h] };
            known.set(key, drawing);
        }
        return drawing && { drawing, scale, box: corners };
    }

    /** Fills the clip with a shading (sh, and patterns that aren't gradients). */
    private shade(gs: State, shading: Shading, matrix: Matrix): void {
        const { r } = this.s;
        if (shading.box) {
            gs = { ...gs };
            this.cutTo(gs, matrix, shading.box);
        }
        if (empty(gs.box)) return;
        const [left, top, right, bottom] = gs.box;
        const gradient = gradientOf(r, shading, matrix);
        if (gradient)
            return this.emit(
                gs,
                { kind: 'shape', path: `M${fixed(left)} ${fixed(top)}L${fixed(right)} ${fixed(top)}L${fixed(right)} ${fixed(bottom)}L${fixed(left)} ${fixed(bottom)}Z`, fill: gradient },
                gs.fillAlpha
            );
        const picture = shadingPicture(r, shading, matrix, gs.box);
        if (!picture) return void this.s.notes.add('a shading couldn’t be read');
        this.s.pixels.take(picture.rgba.length);
        this.s.pictures.push(picture);
        const at: Matrix = [right - left, 0, 0, bottom - top, left, top];
        this.emit(gs, { kind: 'picture', picture: this.s.pictures.length - 1, source: [0, 0, picture.width, picture.height], matrix: at, smooth: true }, gs.fillAlpha);
    }

    private stroke(gs: State, path: Path, base: Matrix, resources: Dict | null): void {
        if (!path.text) return;
        this.s.path += path.text.length;
        const { r } = this.s;
        const color = gs.stroke.css;
        const pattern = gs.stroke.pattern;
        let paint: DrawingPaint = { kind: 'color', color };
        if (pattern) {
            const dict = pattern instanceof Stream ? pattern.dict : pattern;
            if (r.number(dict.get('PatternType')) === 2) {
                const shading = readShading(r, dict.get('Shading'), resources);
                const own = r.array(dict.get('Matrix')).map((x) => r.number(x) ?? 0);
                const gradient = shading && !shading.background && gradientOf(r, shading, then(own.length === 6 ? (own as Matrix) : IDENTITY, base));
                if (gradient) paint = gradient;
                else {
                    // Any other shading is painted whole, and shows through the line.
                    const black: State = { ...gs, stroke: { space: GRAY, css: '#000000' }, mask: null, blend: undefined, strokeAlpha: 1 };
                    const line = this.aside(() => this.stroke(black, path, base, resources));
                    const items = this.aside(() => this.patterned({ ...gs, fill: gs.stroke, mask: null, blend: undefined, fillAlpha: 1 }, boxPath(gs.box), 'nonzero', base, resources, 0));
                    return this.emit(gs, this.group(gs.box, items, { mask: { drawing: this.drawing(gs.box, line), by: 'alpha', back: '#000000' } }), gs.strokeAlpha);
                }
            } else if (pattern instanceof Stream) {
                const own = r.array(dict.get('Matrix')).map((x) => r.number(x) ?? 0);
                const matrix = then(own.length === 6 ? (own as Matrix) : IDENTITY, base);
                const cell = this.cell(pattern, color, scaleOf(matrix) || 1, resources, 0);
                if (cell) paint = { kind: 'pattern', drawing: cell.drawing, matrix: then([1 / cell.scale, 0, 0, 1 / cell.scale, 0, 0], matrix) };
            }
        }
        // A pen stretched more one way than the other draws lines of two widths.
        const [a, b, c, d] = gs.ctm;
        const uneven = Math.abs(a * c + b * d) > 0.01 * Math.abs(a * d - b * c) || Math.abs(Math.hypot(a, b) / Math.hypot(c, d) - 1) > 0.02;
        const pen = uneven && Math.abs(a * d - b * c) > 1e-9 ? ([a, b, c, d] as [number, number, number, number]) : undefined;
        const k = pen ? 1 : scaleOf(gs.ctm);
        const wide = Math.max(Math.hypot(a, b), Math.hypot(c, d)) * gs.width * Math.max(1, gs.miter) + 1;
        const dash = gs.dash.some((d) => d > 0) && gs.dash.every((d) => d >= 0) ? gs.dash.map((d) => fixed(d * k)) : undefined;
        this.emit(
            gs,
            {
                kind: 'shape',
                path: path.text,
                stroke: {
                    paint,
                    width: fixed(gs.width * k),
                    cap: gs.cap,
                    join: gs.join,
                    miter: gs.miter,
                    ...(dash ? { dash, dashFrom: fixed(gs.dashFrom * k), measured: true } : {}),
                    ...(pen ? { pen } : {}),
                },
            },
            gs.strokeAlpha,
            gs.clip,
            [path.box[0] - wide, path.box[1] - wide, path.box[2] + wide, path.box[3] + wide]
        );
    }

    /** A picture (section 8.9), a square of 1 by 1 in its space, its first row at the top. */
    private image(gs: State, stream: Stream, resources: Dict | null, base: Matrix, depth: number): void {
        const { s } = this;
        if (this.hidden || empty(gs.box) || empty(within(gs.box, bounds(gs.ctm, 0, 0, 1, 1)))) return;
        const across = Math.hypot(gs.ctm[0], gs.ctm[1]);
        const down = Math.hypot(gs.ctm[2], gs.ctm[3]);
        let known = s.images.get(stream);
        // Read again only when it's shown much bigger than it was read for.
        if (known === undefined || (known && across > known.across * 1.5)) {
            known = null;
            try {
                known = { across, pixels: pagePicture(s.r, stream, resources, across, down, s.pixels), colors: new Map() };
            } catch (e) {
                s.notes.add(
                    e instanceof TooBig
                        ? 'its pictures together are more than the app draws, so some are left out'
                        : `${e instanceof Error ? e.message.replace(/\.$/, '') : String(e)}, so an empty box stands for one`
                );
            }
            s.images.set(stream, known);
        }
        if (!known) {
            const path = new Path();
            for (const [x, y] of [[0, 0], [1, 0], [1, 1], [0, 1]]) path.line(gs.ctm, x, y); // prettier-ignore
            path.close();
            return this.emit(
                gs,
                { kind: 'shape', path: path.text, fill: { kind: 'color', color: '#e4e7ec' }, stroke: { paint: { kind: 'color', color: '#aab2bf' }, width: 0.5, cap: 'butt', join: 'miter', miter: 4 } },
                gs.fillAlpha
            );
        }
        const { pixels } = known;
        // Shown many times its size, a picture's own pixels show, as other readers have them, unless it asks to be smoothed.
        const smooth = s.r.get(stream.dict.get('Interpolate')) === true || (across * 4) / 3 < 4 * pixels.width || (down * 4) / 3 < 4 * pixels.height;
        const place = then([1, 0, 0, -1, 0, 1], gs.ctm);
        const put = (rgba: Uint8Array) => {
            s.pictures.push({ width: pixels.width, height: pixels.height, rgba });
            return s.pictures.length - 1;
        };
        const item = (picture: number): DrawingItem => ({ kind: 'picture', picture, source: [0, 0, pixels.width, pixels.height], matrix: place, smooth });
        if (!pixels.stencil) return this.emit(gs, item((known.plain ??= put(pixels.rgba))), gs.fillAlpha);
        if (gs.fill.pattern) {
            // The pattern shows through the stencil.
            const mask: DrawingMask = { drawing: this.drawing(gs.box, [item((known.plain ??= put(pixels.rgba)))]), by: 'alpha', back: '#000000' };
            const path = new Path();
            for (const [x, y] of [[0, 0], [1, 0], [1, 1], [0, 1]]) path.line(gs.ctm, x, y); // prettier-ignore
            path.close();
            const items = this.aside(() => this.patterned({ ...gs, mask: null, blend: undefined, fillAlpha: 1 }, path, 'nonzero', base, resources, depth));
            return this.emit(gs, this.group(gs.box, items, { mask }), gs.fillAlpha);
        }
        let colored = known.colors.get(gs.fill.css);
        if (colored === undefined) {
            const color = parseInt(gs.fill.css.slice(1), 16);
            s.pixels.take(pixels.rgba.length);
            const rgba = pixels.rgba.slice();
            for (let i = 0; i < rgba.length; i += 4) {
                rgba[i] = color >> 16;
                rgba[i + 1] = (color >> 8) & 255;
                rgba[i + 2] = color & 255;
            }
            known.colors.set(gs.fill.css, (colored = put(rgba)));
        }
        this.emit(gs, item(colored), gs.fillAlpha);
    }

    /** A form (section 8.10): a content stream of its own, drawn as one thing when it's a transparency group that has to be. */
    form(outer: State, stream: Stream, resources: Dict | null, depth: number, locked: boolean, forms: Set<Stream>): void {
        const { r } = this.s;
        if (depth >= MOST_DEPTH || forms.has(stream)) return;
        const decoded = r.decode(stream, STREAM_LIMIT);
        if (decoded.sealed || !decoded.data.length) return;
        const own = r.array(stream.dict.get('Matrix')).map((x) => r.number(x) ?? 0);
        const gs: State = { ...outer, ctm: then(own.length === 6 ? (own as Matrix) : IDENTITY, outer.ctm) };
        this.cutTo(
            gs,
            gs.ctm,
            r.array(stream.dict.get('BBox')).map((x) => r.number(x) ?? 0)
        );
        if (empty(gs.box)) return;
        const group = r.dict(stream.dict.get('Group'));
        const inner = r.dict(stream.dict.get('Resources')) ?? resources;
        forms.add(stream);
        if (group?.name('S') === 'Transparency') {
            const asOne = outer.fillAlpha < 1 || outer.blend !== undefined || outer.mask !== null;
            const inside: State = { ...gs, fillAlpha: 1, strokeAlpha: 1, blend: undefined, mask: null };
            const items = this.aside(() => this.run(decoded.data, inner, inside, depth + 1, locked, forms));
            // On its own, with nothing in it that mixes, it's the same drawn straight on the page.
            const mixes = items.some((i) => i.blend) && r.get(group.get('I')) === true;
            if ((asOne || mixes) && items.length) this.emit({ ...outer, box: gs.box }, this.group(gs.box, items, {}), outer.fillAlpha, gs.clip);
            else for (const i of items) this.items.push(i);
        } else this.run(decoded.data, inner, gs, depth + 1, locked, forms);
        this.joining = null;
        forms.delete(stream);
    }

    /** A soft mask from a graphics state dictionary (section 11.6.5.2): a group drawn aside, read by how solid or how light it is. */
    private softMask(gs: State, d: Dict, resources: Dict | null, depth: number): DrawingMask | null {
        const { r } = this.s;
        const stream = r.stream(d.get('G'));
        if (!stream || depth >= MOST_DEPTH) return null;
        const by = d.name('S') === 'Alpha' ? 'alpha' : 'luminosity';
        const items = this.aside(() => {
            const hidden = this.hidden;
            this.hidden = 0;
            this.form(this.initial(gs.ctm), stream, resources, depth + 1, false, new Set());
            this.hidden = hidden;
        });
        const space = readSpace(r, r.dict(stream.dict.get('Group'))?.get('CS'), resources);
        const back = r.array(d.get('BC')).map((x) => r.number(x) ?? 0);
        const levels = readFunction(r, d.get('TR'));
        return {
            drawing: this.drawing(this.view, items),
            by,
            back: space && !space.pattern && back.length === space.components ? cssColor(space, back) : '#000000',
            ...(levels ? { levels: Uint8Array.from({ length: 256 }, (_, i) => Math.round(Math.max(0, Math.min(1, levels([i / 255])[0] ?? 0)) * 255)) } : {}),
        };
    }

    /**
     * Runs a content stream. `locked` is for uncolored patterns and glyphs, whose colors are said by who uses them.
     * `forms` are those being drawn, so one that draws itself stops.
     */
    run(data: Uint8Array, resources: Dict | null, start: State, depth: number, locked = false, forms = new Set<Stream>()): void {
        const { s } = this;
        const { r } = s;
        const lexer = new Lexer(data, 0, data.length, undefined, -1);
        const operands: Value[] = [];
        const stack: State[] = [];
        const base = start.ctm;
        let gs: State = { ...start };
        let path = new Path();
        let clipping: 'nonzero' | 'evenodd' | null = null;
        let tm = IDENTITY;
        let line = IDENTITY;
        /** Text that's collected to clip by. */
        let letters: Path | null = null;
        /** The same, in the computer's fonts, which have no outlines here: they cut as a mask does. */
        let lettersAside: DrawingItem[] | null = null;
        const marks: boolean[] = [];
        const held = (kind: string, name: Value | undefined) => (name instanceof Name ? r.dict(resources?.get(kind))?.get(name.value) : undefined);
        const nums = (k: number): number[] | null => {
            const list = operands.slice(-k);
            return list.length === k && list.every((x) => typeof x === 'number') ? (list as number[]) : null;
        };
        const setColor = (which: 'fill' | 'stroke', space: Space, samples: number[]) => {
            if (!locked) gs[which] = { space, css: cssColor(space, samples) };
        };
        const finish = () => {
            if (clipping) this.cut(gs, path, clipping);
            clipping = null;
            path = new Path();
        };
        const paint = (fill: 'nonzero' | 'evenodd' | null, stroke: boolean) => {
            if (fill) this.fill(gs, path, fill, base, resources, depth);
            if (stroke) this.stroke(gs, path, base, resources);
            finish();
        };

        const noteFont = (font: DrawFont) => {
            if (font.absent) s.absent.add(font.absent);
            if (font.missing) s.notes.add(font.missing);
        };
        const show = (strings: Value[]) => {
            const { font } = gs;
            if (!font) return;
            const outlines = new Path();
            // Text in one of the computer's fonts: its characters, and where each goes along the line.
            let words = '';
            let places: number[] = [];
            let from: Matrix | null = null;
            let along = 0;
            /** How a character standing in its column is moved from where one in a line goes, in ems. */
            let placed: Matrix = [1, 0, 0, 1, 0, 0];
            const flush = () => {
                if (words && from && gs.render !== 3) {
                    const m = then(placed, then([gs.size * gs.across, 0, 0, gs.size, 0, gs.rise], then(from, gs.ctm)));
                    const { face, family, weight, italic } = font.substitute;
                    const mode = gs.render & 3;
                    const item = (color: string): DrawingItem => ({
                        kind: 'text',
                        text: words,
                        matrix: [m[0], m[1], -m[2], -m[3], m[4], m[5]],
                        size: 1,
                        face,
                        family,
                        weight,
                        italic,
                        paint: { kind: 'color', color },
                        places: [...places, along],
                    });
                    const black = item('#000000');
                    if (gs.fill.pattern && (mode === 0 || mode === 2)) {
                        // The pattern shows through the letters.
                        const items = this.aside(() => this.patterned({ ...gs, mask: null, blend: undefined, fillAlpha: 1 }, boxPath(gs.box), 'nonzero', base, resources, depth));
                        this.emit(gs, this.group(gs.box, items, { mask: { drawing: this.drawing(gs.box, [black]), by: 'alpha', back: '#000000' } }), gs.fillAlpha);
                    } else if (mode !== 3) {
                        const line = mode ? { stroke: { color: gs.stroke.css, width: (gs.width * scaleOf(gs.ctm)) / (scaleOf(m) || 1) } } : {};
                        this.emit(gs, { ...item(mode === 1 ? 'transparent' : gs.fill.css), ...line } as DrawingItem, gs.fillAlpha);
                    }
                    if (gs.render >= 4) (lettersAside ??= []).push(black);
                    noteFont(font);
                }
                words = '';
                places = [];
                from = null;
                along = 0;
            };
            const unit = gs.size * gs.across;
            for (const item of strings) {
                if (typeof item === 'number') {
                    const by = (-item / 1000) * gs.size;
                    tm = then(font.vertical ? [1, 0, 0, 1, 0, by] : [1, 0, 0, 1, by * gs.across, 0], tm);
                    along -= item / 1000;
                    continue;
                }
                if (!(item instanceof Str)) continue;
                for (const g of font.text.glyphs(item.bytes)) {
                    if (++s.operators > MOST_OPERATORS) return;
                    const v = font.vertical?.across(g.cid);
                    const at = then([unit, 0, 0, gs.size, v ? -v.x * unit : 0, gs.rise - (v ? v.y * gs.size : 0)], then(tm, gs.ctm));
                    if (font.type3) {
                        const proc = gs.render === 3 ? null : font.type3.glyph(g.code);
                        if (proc && depth < MOST_DEPTH && !forms.has(proc)) {
                            forms.add(proc);
                            const inside: State = { ...gs, ctm: then(font.type3.matrix as Matrix, at), width: 1, cap: 'butt', join: 'miter', miter: 10, dash: [], stroke: gs.fill };
                            this.run(r.decode(proc, STREAM_LIMIT).data, font.type3.resources ?? resources, inside, depth + 1, locked, forms);
                            forms.delete(proc);
                        }
                    } else {
                        const shape = font.outline(g.code, g.cid);
                        if (shape) outlines.outline(at, shape);
                        else if (g.text) {
                            from ??= tm;
                            const each = g.width / Math.max(1, g.text.length);
                            for (let i = 0; i < g.text.length; i++) places.push(along + each * i);
                            words += g.text;
                            if (v) {
                                // Down the page, each goes by itself.
                                placed = inColumn(g.text, g.width, v);
                                flush();
                            }
                        } else noteFont(font);
                    }
                    const extra = gs.charSpace + (g.space ? gs.wordSpace : 0);
                    if (v) tm = then([1, 0, 0, 1, 0, v.advance * gs.size + extra], tm);
                    else tm = then([1, 0, 0, 1, (g.width * gs.size + extra) * gs.across, 0], tm);
                    if (from) along += g.width + (gs.size ? extra / gs.size : 0);
                }
            }
            flush();
            if (outlines.text) {
                const mode = gs.render & 3;
                if (mode === 0 || mode === 2) this.fill(gs, outlines, 'nonzero', base, resources, depth, true);
                if (mode === 1 || mode === 2) this.stroke(gs, outlines, base, resources);
                if (gs.render >= 4) {
                    letters ??= new Path();
                    letters.text += outlines.text;
                    letters.box = [
                        Math.min(letters.box[0], outlines.box[0]),
                        Math.min(letters.box[1], outlines.box[1]),
                        Math.max(letters.box[2], outlines.box[2]),
                        Math.max(letters.box[3], outlines.box[3]),
                    ];
                }
            }
        };
        const nextLine = (x: number, y: number) => (tm = line = then([1, 0, 0, 1, x, y], line));

        const graphicsState = (d: Dict) => {
            for (const { key, value } of d.entries) {
                const n = r.number(value);
                switch (key) {
                    case 'LW': gs.width = n ?? gs.width; break;
                    case 'LC': gs.cap = CAPS[n ?? 0] ?? gs.cap; break;
                    case 'LJ': gs.join = JOINS[n ?? 0] ?? gs.join; break;
                    case 'ML': gs.miter = n ?? gs.miter; break;
                    case 'ca': gs.fillAlpha = Math.max(0, Math.min(1, n ?? 1)); break;
                    case 'CA': gs.strokeAlpha = Math.max(0, Math.min(1, n ?? 1)); break;
                    case 'D': {
                        const [list, phase] = r.array(value);
                        gs.dash = r.array(list).map((x) => r.number(x) ?? 0);
                        gs.dashFrom = r.number(phase) ?? 0;
                        break;
                    }
                    case 'BM': {
                        const v = r.get(value);
                        // A list: the first the reader knows.
                        const names = (Array.isArray(v) ? v.map((x) => r.get(x)) : [v]).flatMap((x) => (x instanceof Name && x.value in BLENDS ? [x.value] : []));
                        gs.blend = BLENDS[names[0] ?? 'Normal'];
                        break;
                    }
                    case 'SMask': {
                        const mask = r.get(value);
                        gs.mask = mask instanceof Dict ? this.softMask(gs, mask, resources, depth) : null;
                        break;
                    }
                    case 'Font': {
                        const [font, size] = r.array(value);
                        const f = r.dict(font);
                        if (f) gs.font = drawFont(r, f);
                        gs.size = r.number(size) ?? gs.size;
                        break;
                    }
                } // prettier-ignore
            }
        };

        while (!s.stopped) {
            if (++s.operators % 256 === 0 && !s.room()) break;
            let t;
            try {
                t = lexer.next();
            } catch (e) {
                if (!(e instanceof PdfSyntaxError)) throw e;
                lexer.pos++;
                operands.length = 0;
                continue;
            }
            if (t.kind === 'end') break;
            if (t.kind === 'value') {
                operands.push(t.value);
                if (operands.length > 10_000) operands.splice(0, operands.length - 64);
                continue;
            }
            if (t.kind === 'mark') {
                operands.length = 0;
                continue;
            }
            const { ctm } = gs;
            switch (t.word) {
                // The graphics state (section 8.4).
                case 'q': if (stack.length < MOST_STACK) stack.push({ ...gs }); break;
                case 'Q': gs = stack.pop() ?? gs; break;
                case 'cm': { const m = nums(6); if (m) gs.ctm = then(m as Matrix, ctm); break; }
                case 'w': gs.width = Math.max(0, nums(1)?.[0] ?? gs.width); break;
                case 'J': gs.cap = CAPS[nums(1)?.[0] ?? 0] ?? gs.cap; break;
                case 'j': gs.join = JOINS[nums(1)?.[0] ?? 0] ?? gs.join; break;
                case 'M': gs.miter = nums(1)?.[0] ?? gs.miter; break;
                case 'd': {
                    const [list, phase] = operands.slice(-2);
                    if (Array.isArray(list)) gs.dash = list.slice(0, 64).map((x) => (typeof x === 'number' ? x : 0));
                    gs.dashFrom = typeof phase === 'number' ? phase : 0;
                    break;
                }
                case 'gs': { const d = r.dict(held('ExtGState', operands.at(-1))); if (d) graphicsState(d); break; }
                // Paths (section 8.5).
                case 'm': { const p = nums(2); if (p) path.move(ctm, p[0], p[1]); break; }
                case 'l': { const p = nums(2); if (p) path.line(ctm, p[0], p[1]); break; }
                case 'c': { const p = nums(6); if (p) path.curve(ctm, p[0], p[1], p[2], p[3], p[4], p[5]); break; }
                case 'v': { const p = nums(4); if (p) path.curve(ctm, ...path.current, p[0], p[1], p[2], p[3]); break; }
                case 'y': { const p = nums(4); if (p) path.curve(ctm, p[0], p[1], p[2], p[3], p[2], p[3]); break; }
                case 'h': path.close(); break;
                case 're': {
                    const p = nums(4);
                    if (!p) break;
                    path.rectangle(ctm, p[0], p[1], p[2], p[3]);
                    break;
                }
                case 'S': paint(null, true); break;
                case 's': path.close(); paint(null, true); break;
                case 'f': case 'F': paint('nonzero', false); break;
                case 'f*': paint('evenodd', false); break;
                case 'B': paint('nonzero', true); break;
                case 'B*': paint('evenodd', true); break;
                case 'b': path.close(); paint('nonzero', true); break;
                case 'b*': path.close(); paint('evenodd', true); break;
                case 'n': finish(); break;
                case 'W': clipping = 'nonzero'; break;
                case 'W*': clipping = 'evenodd'; break;
                // Color (section 8.6.8).
                case 'g': case 'G': { const c = nums(1); if (c) setColor(t.word === 'g' ? 'fill' : 'stroke', GRAY, c); break; }
                case 'rg': case 'RG': { const c = nums(3); if (c) setColor(t.word === 'rg' ? 'fill' : 'stroke', RGB, c); break; }
                case 'k': case 'K': { const c = nums(4); if (c) setColor(t.word === 'k' ? 'fill' : 'stroke', CMYK, c); break; }
                case 'cs': case 'CS': {
                    const space = readSpace(r, operands.at(-1), resources);
                    if (space) setColor(t.word === 'cs' ? 'fill' : 'stroke', space, space.start);
                    break;
                }
                case 'sc': case 'scn': case 'SC': case 'SCN': {
                    const which = t.word.startsWith('s') ? 'fill' : 'stroke';
                    const samples = operands.filter((x) => typeof x === 'number');
                    const name = operands.at(-1);
                    if (locked) break;
                    if (name instanceof Name) {
                        const v = r.get(held('Pattern', name));
                        const under = gs[which].space.pattern?.under;
                        if (v instanceof Dict || v instanceof Stream) gs[which] = { space: gs[which].space, css: under && samples.length >= under.components ? cssColor(under, samples) : '#000000', pattern: v };
                    } else if (!gs[which].space.pattern && samples.length >= gs[which].space.components) setColor(which, gs[which].space, samples);
                    break;
                }
                case 'sh': {
                    const shading = readShading(r, held('Shading', operands.at(-1)), resources);
                    if (shading) this.shade(gs, shading, ctm);
                    break;
                }
                // Text (section 9).
                case 'BT': tm = line = IDENTITY; break;
                case 'ET':
                    if (letters) this.cut(gs, letters, 'nonzero');
                    else if (lettersAside && !gs.mask) gs.mask = { drawing: this.drawing(this.view, lettersAside), by: 'alpha', back: '#000000' };
                    letters = lettersAside = null;
                    break;
                case 'Tf': {
                    const font = r.dict(held('Font', operands.at(-2)));
                    gs.font = font && drawFont(r, font);
                    gs.size = nums(1)?.[0] ?? gs.size;
                    break;
                }
                case 'Tc': gs.charSpace = nums(1)?.[0] ?? gs.charSpace; break;
                case 'Tw': gs.wordSpace = nums(1)?.[0] ?? gs.wordSpace; break;
                case 'Tz': gs.across = (nums(1)?.[0] ?? 100) / 100; break;
                case 'TL': gs.leading = nums(1)?.[0] ?? gs.leading; break;
                case 'Ts': gs.rise = nums(1)?.[0] ?? gs.rise; break;
                case 'Tr': gs.render = Math.max(0, Math.min(7, nums(1)?.[0] ?? 0)) | 0; break;
                case 'Td': { const p = nums(2); if (p) nextLine(p[0], p[1]); break; }
                case 'TD': { const p = nums(2); if (p) { gs.leading = -p[1]; nextLine(p[0], p[1]); } break; }
                case 'Tm': { const m = nums(6); if (m) tm = line = m as Matrix; break; }
                case 'T*': nextLine(0, -gs.leading); break;
                case 'Tj': show(operands.slice(-1)); break;
                case 'TJ': { const list = operands.at(-1); if (Array.isArray(list)) show(list); break; }
                case "'": nextLine(0, -gs.leading); show(operands.slice(-1)); break;
                case '"': {
                    const [word, char] = operands.slice(-3);
                    if (typeof word === 'number') gs.wordSpace = word;
                    if (typeof char === 'number') gs.charSpace = char;
                    nextLine(0, -gs.leading);
                    show(operands.slice(-1));
                    break;
                }
                // A glyph that's a stencil: its own colors don't count (section 9.6.5).
                case 'd1': locked = true; break;
                // Pictures and forms (sections 8.8 to 8.10).
                case 'Do': {
                    const object = r.stream(held('XObject', operands.at(-1)));
                    if (!object || !s.layers.shows(object.dict.get('OC'))) break;
                    if (object.dict.name('Subtype') === 'Image') this.image(gs, object, resources, base, depth);
                    else if (object.dict.name('Subtype') === 'Form') this.form(gs, object, resources, depth, locked, forms);
                    break;
                }
                case 'BI': {
                    const picture = inlinePicture(lexer);
                    if (!picture) break;
                    this.image(gs, picture, resources, base, depth);
                    break;
                }
                // Layers (section 8.11.3).
                case 'BMC': case 'BDC': {
                    const [tag, props] = operands.slice(-2);
                    const off = t.word === 'BDC' && tag instanceof Name && tag.value === 'OC' && !s.layers.shows(props instanceof Name ? held('Properties', props) : props);
                    marks.push(off);
                    if (off) this.hidden++;
                    break;
                }
                case 'EMC': if (marks.pop()) this.hidden--; break;
            } // prettier-ignore
            operands.length = 0;
        }
        // Marks left open end with the stream they're in.
        for (const off of marks) if (off) this.hidden--;
    }

    /** What the page's notes and form fields look like, over it (section 12.5.5). */
    annotations(page: Page, base: Matrix): void {
        const { r } = this.s;
        for (const a of r.array(page.dict.get('Annots')).slice(0, 20_000)) {
            const annot = r.dict(a);
            if (!annot || annot.name('Subtype') === 'Popup') continue;
            const flags = r.number(annot.get('F')) ?? 0;
            // Hidden, or not to be shown on screen.
            if (flags & 2 || flags & 32 || !this.s.layers.shows(annot.get('OC'))) continue;
            let look = r.get(r.dict(annot.get('AP'))?.get('N'));
            // One for each state it can be in: a checkbox's on and off.
            if (look instanceof Dict) look = r.get(look.get(annot.name('AS') ?? 'Off'));
            const rect = r.array(annot.get('Rect')).map((x) => r.number(x) ?? 0);
            if (!(look instanceof Stream) || rect.length !== 4) continue;
            const box = r.array(look.dict.get('BBox')).map((x) => r.number(x) ?? 0);
            const own = r.array(look.dict.get('Matrix')).map((x) => r.number(x) ?? 0);
            if (box.length !== 4) continue;
            const from = bounds(own.length === 6 ? (own as Matrix) : IDENTITY, box[0], box[1], box[2], box[3]);
            if (empty(from)) continue;
            const to = bounds(IDENTITY, rect[0], rect[1], rect[2], rect[3]);
            const [sx, sy] = [(to[2] - to[0]) / (from[2] - from[0]), (to[3] - to[1]) / (from[3] - from[1])];
            const gs = this.initial(then([sx, 0, 0, sy, to[0] - from[0] * sx, to[1] - from[1] * sy], base));
            this.form(gs, look, page.resources, 1, false, new Set());
        }
    }
}

/** An inline picture (section 8.9.7), after BI: its entries, ID, one space, its data, and EI. */
function inlinePicture(lexer: Lexer): Stream | null {
    const dict = new Dict();
    const { data } = lexer;
    for (;;) {
        let t;
        try {
            t = lexer.next();
        } catch (e) {
            if (!(e instanceof PdfSyntaxError)) throw e;
            return null;
        }
        if (t.kind === 'word' && t.word === 'ID') break;
        if (t.kind !== 'value' || !(t.value instanceof Name)) return null;
        const key = SHORT_KEYS[t.value.value] ?? t.value.value;
        try {
            t = lexer.next();
        } catch {
            return null;
        }
        if (t.kind !== 'value') return null;
        dict.map.set(key, t.value);
    }
    const from = lexer.pos + (WHITE[data[lexer.pos]] ? 1 : 0);
    // "EI" on its own ends it, with what looks like operators after: the data can have those two letters in it.
    for (let p = from; p + 2 <= data.length; p++) {
        if (data[p] !== 0x45 || data[p + 1] !== 0x49 || (p > from && !WHITE[data[p - 1]]) || (p + 2 < data.length && !WHITE[data[p + 2]])) continue;
        const after = data.subarray(p + 2, p + 14);
        if (!after.every((b) => (b >= 0x20 && b < 0x7f) || WHITE[b])) continue;
        lexer.pos = p + 2;
        return new Stream(dict, data.subarray(from, Math.max(from, p - 1)), -1);
    }
    lexer.pos = data.length;
    return null;
}

/** The part of a page that shows: its crop box, inside its media box; US Letter when it doesn't say. */
export function pageBox(page: Page): Box {
    const tidy = (b: number[] | null): Box | null => (b?.length === 4 ? [Math.min(b[0], b[2]), Math.min(b[1], b[3]), Math.max(b[0], b[2]), Math.max(b[1], b[3])] : null);
    const media = tidy(page.mediaBox);
    const whole = media && !empty(media) ? media : ([0, 0, 612, 792] as Box);
    const crop = tidy(page.cropBox);
    const shown = crop ? within(crop, whole) : whole;
    return empty(shown) ? whole : shown;
}

/** A page's size as it's shown, turned if it is, in pixels at 96 to the inch. */
export function pageSize(r: Resolver, page: Page): [width: number, height: number] {
    const box = pageBox(page);
    const unit = Math.max(0.01, Math.min(1000, r.number(page.dict.get('UserUnit')) ?? 1));
    const [w, h] = [box[2] - box[0], box[3] - box[1]].map((v) => Math.max(1, (v * unit * 96) / 72));
    return page.rotate % 180 ? [h, w] : [w, h];
}

/**
 * Characters that are turned a quarter clockwise in a column: brackets, dashes, the long vowel mark and the like (Tr in
 * Unicode's UAX #50, and the dashes and dots the -V encodings have vertical forms of).
 */
const TURNED = /^[‐–—―‥…〈-】〔-〟゠ー（）：；＜-＞［］＿｛-｠￣]$/;
/** And those that go to the upper right of their square in place of the lower left. */
const RAISED = /^[、。，．]$/;

/**
 * Where a character in a font from the computer goes in a column, in ems: its vertical origin (`v`) on the line. A
 * font in the file has glyphs made for columns; the computer's are for lines, so some have to be turned or moved.
 */
function inColumn(character: string, width: number, v: { x: number; y: number }): Matrix {
    const origin: Matrix = [1, 0, 0, 1, -v.x, -v.y];
    if (RAISED.test(character)) return then([1, 0, 0, 1, 0.6 * width, 0.6], origin);
    if (!TURNED.test(character)) return origin;
    // About the middle of its square, which goes from 0.12 under the baseline to 0.88 over it.
    return then([0, -1, 1, 0, width / 2 - 0.38, 0.38 + width / 2], origin);
}

export function drawPage(r: Resolver, catalog: Dict | null, page: Page): DrawingPreview {
    const [x0, y0, x1, y1] = pageBox(page);
    const [w, h] = [x1 - x0, y1 - y0];
    // Its corner at 0, 0, y down, and turned clockwise as /Rotate says.
    const turn = (((Math.round(page.rotate / 90) * 90) % 360) + 360) % 360;
    const base: Matrix = turn === 90 ? [0, 1, 1, 0, -y0, -x0] : turn === 180 ? [-1, 0, 0, 1, x1, -y0] : turn === 270 ? [0, -1, -1, 0, y1, x1] : [1, 0, 0, -1, -x0, y1];
    const view: Box = turn % 180 ? [0, 0, h, w] : [0, 0, w, h];
    startWork(r);
    const shared = new Shared(r, new Layers(r, catalog));
    const drawer = new Drawer(shared, view);

    // The content streams are read as one, joined by whitespace (section 7.8.2).
    const parts: Uint8Array[] = [];
    let total = 0;
    for (const stream of page.contents) {
        const decoded = r.decode(stream, STREAM_LIMIT);
        if (decoded.sealed) throw new Error('It’s encrypted, and needs its password first.');
        if (decoded.problem) shared.notes.add('its content can’t all be decoded, so some of it is missing');
        if (total + decoded.data.length > STREAM_LIMIT) break;
        parts.push(decoded.data);
        total += decoded.data.length + 1;
    }
    const joined = new Uint8Array(total).fill(10);
    let at = 0;
    for (const part of parts) {
        joined.set(part, at);
        at += part.length + 1;
    }
    try {
        drawer.run(joined, page.resources, drawer.initial(base), 0);
        drawer.annotations(page, base);
    } catch (e) {
        if (!(e instanceof TooBig)) throw e;
        shared.notes.add('its pictures and shadings are more than the app draws, so the rest is left out');
    }
    const [width, height] = pageSize(r, page);
    const notes = [...shared.notes];
    const fonts = [...shared.absent];
    if (fonts.length) {
        const some = fonts.slice(0, 4);
        const named = fonts.length > 4 ? `${some.join(', ')} and ${fonts.length - 4} more` : some.length > 1 ? `${some.slice(0, -1).join(', ')} and ${some.at(-1)}` : some[0];
        notes.unshift(`text in ${named} is drawn with a similar font from this computer, because ${fonts.length > 1 ? 'those fonts aren’t' : 'that font isn’t'} in the file`);
    }
    return { ...drawer.page(), width, height, ...(notes.length ? { note: `On this page, ${notes.slice(0, 6).join('; ')}.` } : {}) };
}
