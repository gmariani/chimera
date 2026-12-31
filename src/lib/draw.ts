import type { DrawingMask, DrawingPaint, DrawingPreview, Matrix } from '../core/types';
import { drawWords } from './draw-words';
import { fontFamily } from './fonts';

/**
 * Draws a picture made of shapes, text and smaller pictures (a Windows metafile) on a canvas: on white paper, since that's
 * what its raster operations mix with. Lines are placed by the canvas's pixels, so a thin one stays thin at any zoom.
 */

type Item = DrawingPreview['items'][number];
type TextItem = Extract<Item, { kind: 'text' }>;
type WordsItem = Extract<Item, { kind: 'words' }>;
type ShapeItem = Extract<Item, { kind: 'shape' }>;
type InnerItem = Extract<Item, { kind: 'drawing' }>;
type PictureItem = Extract<Item, { kind: 'picture' }>;

/** A canvas's pixels, and its longer side, at most: past these, browsers give up on it. */
const MOST_PIXELS = 32_000_000;
const MOST_SIDE = 8192;
/** Hatches are drawn with their lines this far apart, in pixels, as Windows does. */
const HATCH = 8;
/** A pattern's step in pixels, and how many steps its parts may reach past it, at most. */
const MOST_TILE = 2048;
const MOST_REACH = 3;

const times = (o: Matrix, i: Matrix): Matrix => [
    o[0] * i[0] + o[2] * i[1],
    o[1] * i[0] + o[3] * i[1],
    o[0] * i[2] + o[2] * i[3],
    o[1] * i[2] + o[3] * i[3],
    o[0] * i[4] + o[2] * i[5] + o[4],
    o[1] * i[4] + o[3] * i[5] + o[5],
];
const scaleOf = (m: Matrix) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
function inverse(m: Matrix): Matrix | null {
    const d = m[0] * m[3] - m[1] * m[2];
    if (!d || !Number.isFinite(1 / d)) return null;
    return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d];
}
const dom = ([a, b, c, d, e, f]: Matrix) => new DOMMatrix([a, b, c, d, e, f]);

type Canvas = HTMLCanvasElement | OffscreenCanvas;
type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** A canvas to draw on aside: the page's, or the worker's (for thumbnails), which has no document. */
function canvasOf(width: number, height: number): [Canvas, Context] {
    const c = typeof document === 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
    c.width = width;
    c.height = height;
    return [c, c.getContext('2d') as Context];
}

/** Text that's shaped as a whole: its letters join or change with their neighbors, so they can't be placed one by one. */
const JOINED = /[\u0590-\u08ff\u0900-\u0dff\ufb1d-\ufdff\ufe70-\ufeff]/;

const PICTOGRAPH = /^\p{Extended_Pictographic}$/u;

class Painter {
    private readonly clips = new Map<number, Path2D>();
    private clip: number | undefined;
    /** The last mask used, as big as this canvas: what's drawn in a row often has the same one. */
    private masked: { mask: DrawingMask; canvas: Canvas } | null = null;
    /** Where the last text ended, on the canvas. */
    private end: [number, number] = [0, 0];

    constructor(
        private readonly ctx: Context,
        private readonly drawing: DrawingPreview,
        /** From the drawing's units to the canvas's pixels. */
        private readonly base: Matrix,
        /** The canvas's pixels for each of the picture's natural ones, and for each of the screen's. */
        private readonly zoom: number,
        private readonly density: number,
        /** The pictures made so far: drawings inside others share them. */
        private readonly pictures = new WeakMap<object, Canvas>()
    ) {}

    private picture(i: number): Canvas {
        const picture = this.drawing.pictures[i];
        let c = this.pictures.get(picture);
        if (!c) {
            const { width, height, rgba } = picture;
            const [made, ctx] = canvasOf(width, height);
            ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
            this.pictures.set(picture, (c = made));
        }
        return c;
    }

    private place(path: string, by: Matrix = this.base): Path2D {
        const p = new Path2D();
        p.addPath(new Path2D(path), dom(by));
        return p;
    }

    /** Cuts what's drawn next to a clip, and to those it's inside. Items in a row usually share one, so it's kept until it changes. */
    private cut(clip: number | undefined): void {
        if (clip === this.clip) return;
        this.ctx.restore();
        this.ctx.save();
        this.clip = clip;
        const seen = new Set<number>();
        for (let i = clip; i !== undefined && !seen.has(i); i = this.drawing.clips[i].within) {
            seen.add(i);
            let p = this.clips.get(i);
            if (!p) this.clips.set(i, (p = this.place(this.drawing.clips[i].path)));
            this.ctx.clip(p, this.drawing.clips[i].rule);
        }
    }

    private hatch(paint: Extract<DrawingPaint, { kind: 'hatch' }>): CanvasPattern | string {
        const size = Math.max(HATCH, Math.round(HATCH * Math.max(this.zoom, this.density)));
        const [c, ctx] = canvasOf(size, size);
        if (paint.back) {
            ctx.fillStyle = paint.back;
            ctx.fillRect(0, 0, size, size);
        }
        ctx.strokeStyle = paint.color;
        ctx.lineWidth = Math.max(1, size / HATCH);
        const line = (x1: number, y1: number, x2: number, y2: number) => {
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.stroke();
        };
        const middle = Math.floor(size / 2) + 0.5;
        const s = paint.style;
        if (s === 0 || s === 4) line(0, middle, size, middle);
        if (s === 1 || s === 4) line(middle, 0, middle, size);
        // Three each, so the corners of neighboring tiles meet.
        for (const d of [-size, 0, size]) {
            if (s === 2 || s === 5) line(d - 1, -1, d + size + 1, size + 1);
            if (s === 3 || s === 5) line(d - 1, size + 1, d + size + 1, -1);
        }
        return ctx.createPattern(c, 'repeat') ?? paint.color;
    }

    /** What to fill or stroke with, when it isn't a gradient: those need the canvas turned to them first. */
    private style(paint: DrawingPaint): CanvasPattern | string {
        if (paint.kind === 'color') return paint.color;
        if (paint.kind === 'hatch') return this.hatch(paint);
        if (paint.kind === 'pattern') return this.pattern(paint) ?? '#808080';
        if (paint.kind === 'gradient') return paint.stops[Math.floor(paint.stops.length / 2)]?.[1] ?? '#808080';
        const pattern = this.ctx.createPattern(this.picture(paint.picture), 'repeat');
        pattern?.setTransform(dom(times(this.base, paint.matrix)));
        return pattern ?? '#808080';
    }

    /** One step of the pattern, drawn aside at the size it shows at, then repeated. */
    private pattern(paint: Extract<DrawingPaint, { kind: 'pattern' }>): CanvasPattern | null {
        const [left, top, width, height] = paint.drawing.view;
        const m = times(this.base, paint.matrix);
        const side = (length: number, x: number, y: number) => Math.max(1, Math.min(MOST_TILE, Math.round(length * Math.hypot(x, y)) || 1));
        const [w, h] = [side(width, m[0], m[1]), side(height, m[2], m[3])];
        const [c, ctx] = canvasOf(w, h);
        const reach = Math.max(0, Math.min(MOST_REACH, Math.ceil(paint.reach ?? 0)));
        // What reaches past the step is in the ones beside it.
        for (let y = -reach; y <= reach; y++)
            for (let x = -reach; x <= reach; x++)
                new Painter(ctx, paint.drawing, [w / width, 0, 0, h / height, (x - left / width) * w, (y - top / height) * h], this.zoom, this.density, this.pictures).draw();
        const pattern = this.ctx.createPattern(c, 'repeat');
        pattern?.setTransform(dom(times(m, [width / w, 0, 0, height / h, left, top])));
        return pattern;
    }

    private shape(item: ShapeItem): void {
        const { ctx } = this;
        const path = this.place(item.path);
        const { fill, stroke } = item;
        if (fill) {
            const turned = fill.kind === 'gradient' ? times(this.base, fill.matrix ?? [1, 0, 0, 1, 0, 0]) : null;
            const back = turned && inverse(turned);
            if (fill.kind === 'gradient' && turned && back) {
                const [x1, y1] = fill.from;
                const [x2, y2] = fill.to;
                // A radial one's ellipse is a circle of 1, stretched.
                const round = fill.shape === 'radial';
                const m: Matrix = round && !fill.radii ? times(turned, [x2 || 1, 0, 0, y2 || 1, x1, y1]) : turned;
                const g = fill.radii
                    ? ctx.createRadialGradient(x1, y1, fill.radii[0], x2, y2, fill.radii[1])
                    : round
                      ? ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
                      : ctx.createLinearGradient(x1, y1, x2, y2);
                for (const [at, color] of fill.stops) g.addColorStop(Math.max(0, Math.min(1, at || 0)), color);
                const undo = inverse(m) ?? back;
                const p = new Path2D();
                p.addPath(path, dom(undo));
                ctx.setTransform(...m);
                ctx.fillStyle = g;
                ctx.fill(p, item.rule);
                ctx.setTransform(1, 0, 0, 1, 0, 0);
            } else {
                ctx.fillStyle = this.style(fill);
                ctx.fill(path, item.rule);
            }
        }
        if (stroke) {
            const pen = stroke.pen && times(this.base, [...stroke.pen, 0, 0]);
            const flat = pen && inverse(pen);
            const scale = scaleOf(pen && flat ? pen : this.base);
            // In the pen's own space, a line is as wide everywhere.
            const width = Math.max(pen && flat ? this.density / scale : this.density, pen && flat ? stroke.width : stroke.width * scale);
            ctx.strokeStyle = (stroke.paint.kind === 'gradient' && !flat && this.along(stroke.paint)) || this.style(stroke.paint);
            ctx.lineWidth = width;
            ctx.lineCap = stroke.cap;
            ctx.lineJoin = stroke.join;
            ctx.miterLimit = Math.max(1, stroke.miter);
            const unit = pen && flat ? 1 : stroke.measured ? scale : width;
            ctx.setLineDash(stroke.dash?.map((d) => Math.max(0, d * unit)) ?? []);
            ctx.lineDashOffset = (stroke.dashFrom ?? 0) * unit;
            if (pen && flat) {
                const p = new Path2D();
                p.addPath(path, dom(flat));
                ctx.setTransform(...pen);
                ctx.stroke(p);
                ctx.setTransform(1, 0, 0, 1, 0, 0);
            } else ctx.stroke(path);
        }
    }

    /** A gradient with its points on the canvas itself, for a line, whose width a turned canvas would turn too. */
    private along(paint: Extract<DrawingPaint, { kind: 'gradient' }>): CanvasGradient | null {
        const m = times(this.base, paint.matrix ?? [1, 0, 0, 1, 0, 0]);
        const back = inverse(m);
        const at = ([x, y]: [number, number]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
        const [x1, y1] = at(paint.from);
        let g: CanvasGradient;
        if (paint.shape === 'linear') {
            const [dx, dy] = [paint.to[0] - paint.from[0], paint.to[1] - paint.from[1]];
            if (!back || !(dx || dy)) return null;
            // Its colors change across lines at right angles to it, which a slanted space slants: the line that has them at right angles again.
            const [hx, hy] = [back[0] * dx + back[1] * dy, back[2] * dx + back[3] * dy];
            const k = (dx * dx + dy * dy) / (hx * hx + hy * hy);
            g = this.ctx.createLinearGradient(x1, y1, x1 + hx * k, y1 + hy * k);
        } else if (paint.radii) {
            const [x2, y2] = at(paint.to);
            g = this.ctx.createRadialGradient(x1, y1, paint.radii[0] * scaleOf(m), x2, y2, paint.radii[1] * scaleOf(m));
        } else return null;
        for (const [stop, color] of paint.stops) g.addColorStop(Math.max(0, Math.min(1, stop || 0)), color);
        return g;
    }

    private image(item: PictureItem): void {
        const { ctx } = this;
        let [x, y, w, h] = item.source;
        if (!w || !h) return;
        // Drawn backward when a side is negative: a canvas would only draw it as it is.
        let m = times(this.base, item.matrix);
        if (w < 0) {
            m = times(m, [-1, 0, 0, 1, 1, 0]);
            x += w;
            w = -w;
        }
        if (h < 0) {
            m = times(m, [1, 0, 0, -1, 0, 1]);
            y += h;
            h = -h;
        }
        ctx.setTransform(...m);
        // Smoothed when it's made smaller; its own pixels when it's made larger, as Windows shows them, unless it says.
        ctx.imageSmoothingEnabled = item.smooth || scaleOf(m) < Math.sqrt(w * h);
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(this.picture(item.picture), x, y, w, h, 0, 0, 1, 1);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
    }

    /** A drawing inside this one: cut to its own view, on what's there instead of paper. */
    private inside(item: InnerItem): void {
        const [left, top, width, height] = item.drawing.view;
        if (!width || !height) return;
        const m = times(times(this.base, item.matrix), [1 / width, 0, 0, 1 / height, -left / width, -top / height]);
        const { ctx } = this;
        if (item.group || item.mask) return this.aside(item, m);
        ctx.save();
        const box = new Path2D();
        box.rect(left, top, width, height);
        const p = new Path2D();
        p.addPath(box, dom(m));
        ctx.clip(p);
        new Painter(ctx, item.drawing, m, this.zoom, this.density, this.pictures).draw();
        ctx.restore();
    }

    /** Drawn on a canvas of its own, as big as the part of it that shows, then cut by its mask and put on this one. */
    private aside(item: InnerItem, m: Matrix): void {
        const { ctx } = this;
        const [left, top, width, height] = item.drawing.view;
        const corners = [
            [left, top],
            [left + width, top],
            [left, top + height],
            [left + width, top + height],
        ].map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]);
        const [xs, ys] = [corners.map((c) => c[0]), corners.map((c) => c[1])];
        const x = Math.max(0, Math.floor(Math.min(...xs)) - 1);
        const y = Math.max(0, Math.floor(Math.min(...ys)) - 1);
        const w = Math.min(ctx.canvas.width, Math.ceil(Math.max(...xs)) + 1) - x;
        const h = Math.min(ctx.canvas.height, Math.ceil(Math.max(...ys)) + 1) - y;
        if (!(w > 0) || !(h > 0)) return;
        const moved = times([1, 0, 0, 1, -x, -y], m);
        const [c, own] = canvasOf(w, h);
        new Painter(own, item.drawing, moved, this.zoom, this.density, this.pictures).draw();
        if (item.mask) {
            own.globalCompositeOperation = 'destination-in';
            if (this.masked?.mask !== item.mask) this.masked = { mask: item.mask, canvas: this.mask(item.mask) };
            own.drawImage(this.masked.canvas, -x, -y);
        }
        ctx.drawImage(c, x, y);
    }

    /** A mask as a canvas whose alpha is how much shows. */
    private mask(mask: DrawingMask): Canvas {
        const { width: w, height: h } = this.ctx.canvas;
        const [c, ctx] = canvasOf(w, h);
        if (mask.by === 'luminosity') {
            ctx.fillStyle = mask.back;
            ctx.fillRect(0, 0, w, h);
        }
        new Painter(ctx, mask.drawing, this.base, this.zoom, this.density, this.pictures).draw();
        if (mask.by === 'alpha' && !mask.levels) return c;
        const pixels = ctx.getImageData(0, 0, w, h);
        const d = pixels.data;
        for (let i = 0; i < d.length; i += 4) {
            const v = mask.by === 'alpha' ? d[i + 3] : Math.round(d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11);
            d[i + 3] = mask.levels ? (mask.levels[v] ?? v) : v;
        }
        ctx.putImageData(pixels, 0, 0);
        return c;
    }

    /** Text is set at its size on the canvas, so its letters are as sharp as they can be. */
    private words(item: WordsItem): void {
        const m = times(this.base, item.matrix);
        const scale = scaleOf(m);
        if (!(scale > 0.001) || !Number.isFinite(scale)) return;
        this.ctx.setTransform(m[0] / scale, m[1] / scale, m[2] / scale, m[3] / scale, m[4], m[5]);
        drawWords(this.ctx, item, scale);
        this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    }

    private text(item: TextItem): void {
        const { ctx } = this;
        const m = times(this.base, item.matrix);
        if (item.follows) [m[4], m[5]] = this.end;
        const pixels = item.size * scaleOf(m);
        if (!(pixels > 0.2) || !Number.isFinite(pixels)) return;
        // The font is set at its size on the canvas, where the browser's own limits and rounding do least.
        const size = Math.min(1000, Math.max(1, pixels));
        const k = item.size / size;
        ctx.setTransform(...times(m, [k, 0, 0, k, 0, 0]));
        ctx.font = `${item.italic ? 'italic ' : ''}${Math.min(1000, Math.max(1, Math.round(item.weight)))} ${size}px ${fontFamily(item.face, item.family)}`;
        ctx.textBaseline = 'alphabetic';
        ctx.textAlign = 'left';
        ctx.direction = item.rtl ? 'rtl' : 'ltr';
        const measured = ctx.measureText('Hg');
        const ascent = measured.fontBoundingBoxAscent;
        const descent = measured.fontBoundingBoxDescent;
        const paint = this.style(item.paint);

        const line = (text: string, y: number, room: number | null, places?: number[]) => {
            const chars = [...text];
            const width = places ? places[places.length - 1] : ctx.measureText(text).width;
            const align = item.align ?? 'left';
            const x = room === null ? (align === 'center' ? -width / 2 : align === 'right' ? -width : 0) : align === 'center' ? (room - width) / 2 : align === 'right' ? room - width : 0;
            if (item.back) {
                ctx.fillStyle = item.back;
                ctx.fillRect(x, y - ascent, width, ascent + descent);
            }
            ctx.fillStyle = paint;
            if (item.stroke) {
                ctx.strokeStyle = item.stroke.color;
                ctx.lineWidth = Math.max(this.density / (scaleOf(m) * k), item.stroke.width / k);
                ctx.lineJoin = 'miter';
                ctx.miterLimit = 10;
                ctx.setLineDash([]);
            }
            const put = (words: string, at: number, most?: number) => {
                ctx.fillText(words, at, y, most);
                if (item.stroke) ctx.strokeText(words, at, y, most);
            };
            if (places && !JOINED.test(text)) {
                let unit = 0;
                for (const c of chars) {
                    // Signs that are also emoji (a hand, a telephone) are the plain ones here.
                    if (c.trim()) put(PICTOGRAPH.test(c) ? `${c}\ufe0e` : c, x + (places[unit] ?? width));
                    unit += c.length;
                }
            } else if (places && width > 0) put(text, x, width);
            else put(text, x);
            const along = (x + width) * k;
            this.end = [m[0] * along + m[4], m[1] * along + m[5]];
            const thick = Math.max(size / 16, 0.75);
            if (item.underline) ctx.fillRect(x, y + size * 0.1, width, thick);
            if (item.strike) ctx.fillRect(x, y - size * 0.28, width, thick);
        };

        if (item.box) {
            const room = item.box.width / k;
            const lines = item.text.split(/\r\n|\r|\n/).flatMap((l) => (item.box!.wrap && room > 0 ? this.wrap(l, room) : [l]));
            const step = ascent + descent;
            const spare = item.box.height / k - step * lines.length;
            const top = item.box.line === 'middle' ? spare / 2 : item.box.line === 'bottom' ? spare : 0;
            lines.forEach((l, i) => line(l, top + i * step + ascent, room > 0 ? room : null));
        } else {
            const places = item.places?.map((p) => p / k);
            line(item.text, item.baseline === 'top' ? ascent : item.baseline === 'bottom' ? -descent : 0, null, places);
        }
        ctx.setTransform(1, 0, 0, 1, 0, 0);
    }

    /** A line of text broken between words to fit a width. */
    private wrap(text: string, room: number): string[] {
        const lines: string[] = [];
        let line = '';
        for (const word of text.split(/(?<=\s)/)) {
            if (line && this.ctx.measureText((line + word).trimEnd()).width > room) {
                lines.push(line.trimEnd());
                line = '';
            }
            line += word;
        }
        return [...lines, line.trimEnd()];
    }

    draw(): void {
        const { ctx, drawing } = this;
        ctx.save();
        for (const item of drawing.items) {
            this.cut(item.clip);
            ctx.globalCompositeOperation = item.blend ?? 'source-over';
            ctx.globalAlpha = item.opacity ?? 1;
            if (item.kind === 'shape') this.shape(item);
            else if (item.kind === 'picture') this.image(item);
            else if (item.kind === 'drawing') this.inside(item);
            else if (item.kind === 'words') this.words(item);
            else this.text(item);
        }
        ctx.restore();
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
    }
}

/** The zoom a drawing can be drawn at, at most, before its canvas is too big. */
export const mostZoom = (drawing: DrawingPreview) => Math.min(MOST_SIDE / Math.max(drawing.width, drawing.height), Math.sqrt(MOST_PIXELS / (drawing.width * drawing.height)));

/** Draws it at `zoom` times its natural size; `density` is how many of the canvas's pixels make one of the screen's. */
export function drawDrawing(canvas: Canvas, drawing: DrawingPreview, zoom: number, density = 1): void {
    zoom = Math.min(zoom, mostZoom(drawing));
    canvas.width = Math.max(1, Math.round(drawing.width * zoom));
    canvas.height = Math.max(1, Math.round(drawing.height * zoom));
    const ctx = canvas.getContext('2d') as Context;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const [left, top, width, height] = drawing.view;
    const [sx, sy] = [canvas.width / (width || 1), canvas.height / (height || 1)];
    new Painter(ctx, drawing, [sx, 0, 0, sy, -left * sx, -top * sy], zoom, density).draw();
}
