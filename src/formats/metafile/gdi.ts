import type { DocumentStyle, DrawingBlend, DrawingPaint, Matrix } from '../../core/types';
import { apply, IDENTITY, Path, scaleOf, times, type Drawing, type Palette, type Picture, type Point } from './drawing';

/**
 * What Windows' GDI keeps while a metafile plays, and what each drawing call does with it: the pen, brush, font and
 * colors in use, how coordinates map to the device, the clipping region and the path being made. WMF's and EMF's
 * records call the same functions, so both play through this ([MS-WMF] 3.1.5, [MS-EMF] 3.1.1.2). What's drawn goes to a
 * Drawing, in the device's units.
 */

export interface Pen {
    kind: 'pen';
    /** PS_ style, its line's kind in the low four bits; null for the one that draws nothing. */
    style: number;
    /** In logical units; in the device's for a cosmetic one. */
    width: number;
    cosmetic: boolean;
    paint: DrawingPaint;
    /** Its own dashes, in the units its width is in. */
    dashes?: number[];
    cap: 'butt' | 'round' | 'square';
    join: 'miter' | 'round' | 'bevel';
}

export interface Brush {
    kind: 'brush';
    /** Null draws nothing. A hatch's `back` is the background color when it's used, if there's one; a tile's picture is kept until then. */
    paint: DrawingPaint | null;
    tile?: Picture;
    /** Its picture is black and white, for the text color and the background's. */
    mono?: boolean;
}

export interface Font {
    kind: 'font';
    height: number;
    escapement: number;
    weight: number;
    italic: boolean;
    underline: boolean;
    strike: boolean;
    charset: number;
    face: string;
    family?: DocumentStyle['family'];
}

export interface Region {
    kind: 'region';
    /** Left, top, right, bottom of each part. */
    rects: [number, number, number, number][];
}

export interface PaletteObject {
    kind: 'palette';
    colors: Palette;
}

/** Another kind of object, which takes a place in the table and changes nothing drawn here (a color space). */
export interface OtherObject {
    kind: 'other';
}

export type GdiObject = Pen | Brush | Font | Region | PaletteObject | OtherObject;

export const css = (r: number, g: number, b: number) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
export const solid = (color: string): DrawingPaint => ({ kind: 'color', color });

/** The families a font's PitchAndFamily names, and what CSS calls the nearest. */
export function familyOf(pitchAndFamily: number): DocumentStyle['family'] {
    const family = ({ 1: 'serif', 2: 'sans-serif', 3: 'monospace', 4: 'cursive', 5: 'fantasy' } as const)[pitchAndFamily >> 4];
    return family ?? ((pitchAndFamily & 3) === 1 ? 'monospace' : undefined);
}

/** What a raster operation comes to here: how the source goes over what's there, whether it's inverted first. */
export interface Operation {
    blend?: DrawingBlend;
    invert?: boolean;
    /** Nothing's drawn, or all of one color. */
    only?: 'nothing' | 'black' | 'white' | 'inverse';
    /** The brush is drawn where the source is this. */
    mask?: 'black' | 'white';
    /** Drawn as if it only copied. */
    near?: boolean;
}

/** Ternary raster operations ([MS-WMF] 2.1.1.31) by the byte that says what each does. */
const ROP3: Record<number, Operation> = {
    0xcc: {},
    0x33: { invert: true },
    0x88: { blend: 'multiply' },
    0x22: { blend: 'multiply', invert: true },
    0xee: { blend: 'screen' },
    0xbb: { blend: 'screen', invert: true },
    0x66: { blend: 'difference' },
    0x99: { blend: 'difference', invert: true },
    0x00: { only: 'black' },
    0xff: { only: 'white' },
    0x55: { only: 'inverse' },
    0xaa: { only: 'nothing' },
    // PSDPxax and DSPDxax: a brush through a black and white mask.
    0xb8: { mask: 'black' },
    0xe2: { mask: 'white' },
};

/** What a raster operation's code does to a bitmap. */
export const operationOf = (rop: number): Operation => ROP3[(rop >>> 16) & 0xff] ?? { near: true };

/** The same operations with a brush in the bitmap's place: PATCOPY, PATINVERT and the like. */
const PATTERN_ROP: Record<number, Operation> = {
    0xf0: {},
    0x0f: { invert: true },
    0xa0: { blend: 'multiply' },
    0x0a: { blend: 'multiply', invert: true },
    0xfa: { blend: 'screen' },
    0xaf: { blend: 'screen', invert: true },
    0x5a: { blend: 'difference' },
    0xa5: { blend: 'difference', invert: true },
    0x00: { only: 'black' },
    0xff: { only: 'white' },
    0x55: { only: 'inverse' },
    0xaa: { only: 'nothing' },
};

/** Binary raster operations ([MS-WMF] 2.1.1.2), by number: how pens and brushes go over what's there. */
const ROP2: Record<number, Operation> = {
    1: { only: 'black' },
    3: { blend: 'multiply', invert: true },
    4: { invert: true },
    6: { only: 'inverse' },
    7: { blend: 'difference' },
    9: { blend: 'multiply' },
    10: { blend: 'difference', invert: true },
    11: { only: 'nothing' },
    12: { blend: 'screen', invert: true },
    13: {},
    15: { blend: 'screen' },
    16: { only: 'white' },
};

const inverted = (color: string) => css(...(rgbOf(color).map((v) => 255 - v) as [number, number, number]));
const rgbOf = (color: string) => [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16) || 0) as [number, number, number];

/** A paint as an operation has it, and how it's put over what's there; null when nothing is. */
function operate(paint: DrawingPaint, o: Operation): { paint: DrawingPaint; blend?: DrawingBlend } | null {
    if (o.only === 'nothing') return null;
    if (o.only === 'inverse') return { paint: solid('#ffffff'), blend: 'difference' };
    if (o.only) return { paint: solid(o.only === 'black' ? '#000000' : '#ffffff') };
    if (o.invert) {
        if (paint.kind === 'color') paint = solid(inverted(paint.color));
        else if (paint.kind === 'hatch') paint = { ...paint, color: inverted(paint.color), back: paint.back && inverted(paint.back) };
    }
    return { paint, blend: o.blend };
}

const BLACK_PEN: Pen = { kind: 'pen', style: 0, width: 0, cosmetic: true, paint: solid('#000000'), cap: 'round', join: 'round' };
const NULL_PEN: Pen = { ...BLACK_PEN, style: 5 };
const brushOf = (color: string): Brush => ({ kind: 'brush', paint: solid(color) });
const stockFont = (face: string, family: Font['family'], height: number): Font => ({
    kind: 'font',
    height,
    escapement: 0,
    weight: 400,
    italic: false,
    underline: false,
    strike: false,
    charset: 0,
    face,
    family,
});

/** The objects Windows always has, by number ([MS-EMF] 2.1.31), the top bit off. */
const STOCK: Record<number, GdiObject> = {
    0: brushOf('#ffffff'),
    1: brushOf('#c0c0c0'),
    2: brushOf('#808080'),
    3: brushOf('#404040'),
    4: brushOf('#000000'),
    5: { kind: 'brush', paint: null },
    6: { ...BLACK_PEN, paint: solid('#ffffff') },
    7: BLACK_PEN,
    8: NULL_PEN,
    10: stockFont('Terminal', 'monospace', 0),
    11: stockFont('Courier', 'monospace', 0),
    12: stockFont('MS Sans Serif', 'sans-serif', 0),
    13: stockFont('System', 'sans-serif', 0),
    14: stockFont('System', 'sans-serif', 0),
    15: { kind: 'other' },
    16: stockFont('Fixedsys', 'monospace', 0),
    17: stockFont('MS Shell Dlg', 'sans-serif', 0),
    18: brushOf('#ffffff'),
    19: BLACK_PEN,
};
export const stockObject = (n: number): GdiObject | undefined => STOCK[n & 0x7fffffff];

interface State {
    pen: Pen;
    brush: Brush;
    font: Font;
    palette: Palette | null;
    textColor: string;
    backColor: string;
    opaque: boolean;
    fillRule: 'nonzero' | 'evenodd';
    rop2: number;
    align: number;
    /** Extra space after each character. */
    extra: number;
    mode: number;
    window: Point;
    windowSize: Point;
    viewport: Point;
    viewportSize: Point | null;
    world: Matrix;
    clip: number | undefined;
    /** A clip that choosing another doesn't undo. */
    kept: number | undefined;
    /** Where patterns are lined up from, in the device's pixels. */
    brushAt: Point;
    at: Point;
    clockwise: boolean;
    miter: number;
}

/** A clip combined with a path: 1 what's in both, 2 either, 3 one but not both, 4 the clip less the path, 5 the path alone (in `within`). */
export function combined(out: Drawing, now: number | undefined, p: Path | string, rule: 'nonzero' | 'evenodd', mode: number, within?: number): number | undefined {
    if (mode === 5) return out.clip(p, rule, within);
    if (mode === 1) return out.clip(p, rule, now);
    if (mode === 4) {
        const all = new Path().rect(IDENTITY, -1e7, -1e7, 1e7, 1e7);
        return out.clip(`${all.toString()}${p.toString()}`, 'evenodd', now);
    }
    if (now === undefined) return undefined;
    // Either, or one but not both: one path of the two, when what's there is a single one.
    const c = out.clips[now];
    if (c.within !== undefined) out.miss('a clipping region joined to one made of several');
    return out.clip(`${c.path}${p.toString()}`, mode === 3 ? 'evenodd' : 'nonzero');
}

export class Gdi {
    /** Where records put the objects they make. */
    objects = new Map<number, GdiObject>();
    /** The matrix when the first thing was drawn: where the frame a header gives in logical units is. */
    first: Matrix | null = null;
    /** The window when the first thing was drawn. */
    firstWindow: { at: Point; size: Point } | null = null;
    private saved: State[] = [];
    private path: Path | null = null;
    private making = false;
    /** The line being drawn, while records only move and draw lines: they join into one shape. */
    private run: { item: { path: string }; at: Point } | null = null;
    /** The current position, when text left it where only the page can know. */
    private flow: Point | null = null;
    /** Coordinates go through a world matrix: Windows' "advanced" way of drawing. */
    private advanced = false;
    s: State = {
        pen: BLACK_PEN,
        brush: STOCK[0] as Brush,
        font: STOCK[13] as Font,
        palette: null,
        textColor: '#000000',
        backColor: '#ffffff',
        opaque: true,
        fillRule: 'evenodd',
        rop2: 13,
        align: 0,
        extra: 0,
        mode: 1,
        window: [0, 0],
        windowSize: [1, 1],
        viewport: [0, 0],
        viewportSize: [1, 1],
        world: IDENTITY,
        clip: undefined,
        kept: undefined,
        brushAt: [0, 0],
        at: [0, 0],
        clockwise: false,
        miter: 10,
    };

    constructor(
        readonly out: Drawing,
        /** The device's pixels per millimeter, across and down. */
        private readonly perMm: Point,
        /** A WMF, which is stretched to whatever it's shown in: its window's first size is the device's. */
        readonly stretched = false
    ) {
        if (stretched) Object.assign(this.s, { mode: 8, viewportSize: null });
    }

    /** Anything that isn't a line or a move ends a run of them. */
    settle(): void {
        this.run = null;
    }

    private started(): void {
        if (this.first) return;
        this.first = this.matrix;
        this.firstWindow = { at: this.s.window, size: this.s.windowSize };
    }

    // How coordinates map to the device.

    get page(): Matrix {
        const s = this.s;
        let sx = 1;
        let sy = 1;
        // Tenths and hundredths of a millimeter, hundredths and thousandths of an inch, twentieths of a point: y goes up.
        const unit = ({ 2: 0.1, 3: 0.01, 4: 0.254, 5: 0.0254, 6: 25.4 / 1440 } as Record<number, number>)[s.mode];
        if (unit) [sx, sy] = [unit * this.perMm[0], -unit * this.perMm[1]];
        else if (s.mode === 7 || s.mode === 8) {
            const v = s.viewportSize ?? [Math.abs(s.windowSize[0]), Math.abs(s.windowSize[1])];
            sx = v[0] / (s.windowSize[0] || 1);
            sy = v[1] / (s.windowSize[1] || 1);
            if (s.mode === 7) {
                const by = Math.min(Math.abs(sx), Math.abs(sy));
                [sx, sy] = [by * Math.sign(sx), by * Math.sign(sy)];
            }
        }
        return [sx, 0, 0, sy, s.viewport[0] - s.window[0] * sx, s.viewport[1] - s.window[1] * sy];
    }
    get matrix(): Matrix {
        return this.advanced ? times(this.page, this.s.world) : this.page;
    }

    setWindowSize(x: number, y: number): void {
        if (!x || !y) return;
        this.s.windowSize = [x, y];
        if (this.stretched) this.s.viewportSize ??= [Math.abs(x), Math.abs(y)];
    }
    /** The window size, once a record has given one. */
    get windowed(): boolean {
        return !this.stretched || this.s.viewportSize !== null;
    }
    scaleWindow(xn: number, xd: number, yn: number, yd: number): void {
        if (xd && yd) this.setWindowSize((this.s.windowSize[0] * xn) / xd, (this.s.windowSize[1] * yn) / yd);
    }
    scaleViewport(xn: number, xd: number, yn: number, yd: number): void {
        const v = this.s.viewportSize;
        if (v && xn && xd && yn && yd) this.s.viewportSize = [(v[0] * xn) / xd, (v[1] * yn) / yd];
    }
    setWorld(m: Matrix): void {
        this.s.world = m;
        this.advanced = true;
    }

    save(): void {
        // A file could save its state in every record: only so many are kept.
        if (this.saved.length < 10_000) this.saved.push({ ...this.s });
    }
    /** Back to a saved state: the last few by a negative number, or one by its place. Returns whether there's such a one. */
    restore(n: number): boolean {
        const to = n < 0 ? this.saved.length + n : n - 1;
        if (n === 0 || to < 0 || to >= this.saved.length) return false;
        this.s = this.saved[to];
        this.saved.length = to;
        return true;
    }

    // Objects and colors.

    select(o: GdiObject | undefined): void {
        if (!o) return;
        if (o.kind === 'pen') this.s.pen = o;
        else if (o.kind === 'brush') this.s.brush = o;
        else if (o.kind === 'font') this.s.font = o;
        else if (o.kind === 'palette') this.s.palette = o.colors;
        else if (o.kind === 'region') this.clipRegion(o.rects, 5, this.matrix);
    }

    /** A COLORREF as CSS: red, green and blue, or a number into the palette. */
    color(ref: number): string {
        if (ref >>> 24 === 1) {
            const c = this.s.palette?.[ref & 0xffff];
            return c ? css(...c) : '#000000';
        }
        return css(ref & 0xff, (ref >> 8) & 0xff, (ref >> 16) & 0xff);
    }

    /** Black and white patterns in the colors in use, each pair made once. */
    private readonly monos = new Map<Picture, Map<string, Picture>>();
    private colored(p: Picture): Picture {
        const key = `${this.s.textColor}${this.s.backColor}`;
        if (key === '#000000#ffffff') return p;
        let made = this.monos.get(p);
        if (!made) this.monos.set(p, (made = new Map()));
        let c = made.get(key);
        if (!c) {
            const [text, back] = [rgbOf(this.s.textColor), rgbOf(this.s.backColor)];
            const rgba = new Uint8Array(p.rgba.length);
            for (let i = 0; i < rgba.length; i += 4) rgba.set([...(p.rgba[i] < 128 ? text : back), 255], i);
            made.set(key, (c = { ...p, rgba }));
        }
        return c;
    }

    private fillPaint(brush = this.s.brush): DrawingPaint | null {
        const p = brush.paint;
        if (brush.tile) {
            const picture = this.out.picture(brush.mono ? this.colored(brush.tile) : brush.tile);
            return picture === null ? null : { kind: 'tile', picture, matrix: [1, 0, 0, 1, ...this.s.brushAt] };
        }
        return p?.kind === 'hatch' && this.s.opaque ? { ...p, back: this.s.backColor } : p;
    }

    private stroke(pen = this.s.pen) {
        const kind = pen.style & 15;
        if (kind === 5) return undefined;
        const width = pen.cosmetic ? Math.min(pen.width, 1) : pen.width * scaleOf(this.matrix);
        // Windows' own dashes are 3 device pixels to a unit for a thin line, and lines' widths for a wide one.
        const thin = width <= 1 || pen.cosmetic;
        const unit = thin ? 3 : 1;
        const own = pen.dashes?.length && pen.dashes.some((d) => d > 0) ? pen.dashes.map((d) => d / (pen.cosmetic ? 1 : pen.width || 1)) : undefined;
        const dash =
            kind === 7 ? own : ({ 1: thin ? [6, 2] : [3, 1], 2: [1, 1], 3: [3, 1, 1, 1], 4: [3, 1, 1, 1, 1, 1], 8: [1 / unit, 1 / unit] } as Record<number, number[]>)[kind]?.map((d) => d * unit);
        return { paint: pen.paint, width, dash, cap: pen.cap, join: pen.join, miter: this.s.miter };
    }

    // Shapes.

    /** Puts a path on the drawing, filled and outlined as asked, or adds it to the path being made. */
    shape(path: Path, how: { fill?: boolean | DrawingPaint | null; stroke?: boolean; rule?: 'nonzero' | 'evenodd'; operation?: Operation; region?: boolean }): void {
        this.run = null;
        if (path.empty) return;
        this.started();
        const operation = how.operation ?? ROP2[this.s.rop2] ?? { near: true };
        if (operation.near) this.out.miss('a raster operation that needs the picture under it');
        const fill = how.fill === true ? this.fillPaint() : how.fill || null;
        const stroke = how.stroke ? this.stroke() : undefined;
        const filled = fill && operate(fill, operation);
        const lined = stroke && operate(stroke.paint, operation);
        if (!filled && !lined) return;
        const blend = filled ? filled.blend : lined ? lined.blend : undefined;
        this.out.add(
            {
                kind: 'shape',
                path: path.toString(),
                rule: how.rule ?? this.s.fillRule,
                fill: filled?.paint,
                stroke: lined && stroke ? { ...stroke, paint: lined.paint } : undefined,
                clip: this.s.clip,
                blend,
            },
            path.box
        );
    }

    /** Makes a shape with `make`: in the path being made, when there's one, or on its own. */
    draw(make: (p: Path, m: Matrix) => void, fill: boolean, stroke = true): void {
        if (this.making && this.path) {
            make(this.path, this.matrix);
            return;
        }
        const p = new Path();
        make(p, this.matrix);
        this.shape(p, { fill, stroke });
    }

    moveTo(x: number, y: number): void {
        this.s.at = [x, y];
        if (this.making && this.path) this.path.move(this.matrix, x, y);
    }
    lineTo(x: number, y: number): void {
        const from = this.s.at;
        this.s.at = [x, y];
        if (this.making && this.path) {
            if (!this.path.at) this.path.move(this.matrix, ...from);
            this.path.line(this.matrix, x, y);
            return;
        }
        const run = this.run;
        const p = new Path();
        const joined = run && run.at[0] === from[0] && run.at[1] === from[1];
        p.move(this.matrix, ...from).line(this.matrix, x, y);
        if (run) {
            const d = p.toString();
            const more = joined ? d.slice(d.indexOf('L')) : d;
            if (this.out.grow(more.length, p.box)) run.item.path += more;
            run.at = [x, y];
            return;
        }
        const before = this.out.items.length;
        this.shape(p, { stroke: true });
        const item = this.out.items[before];
        // Lines crossing themselves would undo each other as one shape, with an operation that inverts.
        if (item?.kind === 'shape' && !item.blend) this.run = { item, at: [x, y] };
    }

    /** Joins lines (or curves, three points each) to the current position, and leaves it at their end. */
    polyTo(points: ArrayLike<number>, curves: boolean): void {
        if (points.length < 2) return;
        const from = this.s.at;
        this.draw((p, m) => {
            if (!(this.making && this.path?.at)) p.move(m, ...from);
            if (curves) this.curves(p, m, points, 0);
            else for (let i = 0; i + 1 < points.length; i += 2) p.line(m, points[i], points[i + 1]);
        }, false);
        this.s.at = [points[points.length - 2], points[points.length - 1]];
    }
    curves(p: Path, m: Matrix, points: ArrayLike<number>, from: number): void {
        for (let i = from; i + 5 < points.length; i += 6) p.curve(m, points[i], points[i + 1], points[i + 2], points[i + 3], points[i + 4], points[i + 5]);
    }

    /** The angles two points make from the middle of a box, and how far it is from one to the other the way arcs go. */
    private angles(box: [number, number, number, number], from: Point, to: Point): { cx: number; cy: number; rx: number; ry: number; start: number; sweep: number } {
        const [l, t, r, b] = box;
        const [cx, cy, rx, ry] = [(l + r) / 2, (t + b) / 2, Math.abs(r - l) / 2, Math.abs(b - t) / 2];
        const angle = ([x, y]: Point) => Math.atan2((y - cy) * (rx || 1), (x - cx) * (ry || 1));
        const start = angle(from);
        const end = angle(to);
        // Counterclockwise as seen: with y going down that's toward smaller angles, and the other way when it's shown flipped.
        const m = this.matrix;
        const flipped = !this.advanced && m[0] * m[3] - m[1] * m[2] < 0;
        const down = this.s.clockwise !== flipped;
        let sweep = down ? end - start : start - end;
        while (sweep <= 0) sweep += Math.PI * 2;
        while (sweep > Math.PI * 2) sweep -= Math.PI * 2;
        return { cx, cy, rx, ry, start, sweep: down ? sweep : -sweep };
    }
    arc(box: [number, number, number, number], from: Point, to: Point, kind: 'arc' | 'arcTo' | 'chord' | 'pie'): void {
        const a = this.angles(box, from, to);
        const at = this.s.at;
        this.draw(
            (p, m) => {
                if (kind === 'arcTo' && !(this.making && this.path?.at)) p.move(m, ...at);
                p.arc(m, a.cx, a.cy, a.rx, a.ry, a.start, a.sweep, kind === 'arcTo');
                if (kind === 'pie') p.line(m, a.cx, a.cy);
                if (kind === 'pie' || kind === 'chord') p.close();
            },
            kind === 'pie' || kind === 'chord'
        );
        if (kind === 'arcTo') this.s.at = [a.cx + a.rx * Math.cos(a.start + a.sweep), a.cy + a.ry * Math.sin(a.start + a.sweep)];
    }
    /** A line from the current position to a circle's arc, and the arc: angles in degrees, counterclockwise from the right. */
    angleArc(cx: number, cy: number, r: number, start: number, sweep: number): void {
        const at = this.s.at;
        const [a, b] = [(-start * Math.PI) / 180, (-sweep * Math.PI) / 180];
        this.draw((p, m) => {
            if (!p.at) p.move(m, ...at);
            p.arc(m, cx, cy, r, r, a, b, true);
        }, false);
        this.s.at = [cx + r * Math.cos(a + b), cy + r * Math.sin(a + b)];
    }
    roundRect(l: number, t: number, r: number, b: number, w: number, h: number): void {
        [l, r] = [Math.min(l, r), Math.max(l, r)];
        [t, b] = [Math.min(t, b), Math.max(t, b)];
        const rx = Math.min(Math.abs(w), r - l) / 2;
        const ry = Math.min(Math.abs(h), b - t) / 2;
        const q = Math.PI / 2;
        this.draw((p, m) => {
            p.arc(m, l + rx, t + ry, rx, ry, 2 * q, q);
            p.arc(m, r - rx, t + ry, rx, ry, 3 * q, q, true);
            p.arc(m, r - rx, b - ry, rx, ry, 0, q, true);
            p.arc(m, l + rx, b - ry, rx, ry, q, q, true).close();
        }, true);
    }

    /** Fills a rectangle with the brush, by a raster operation (PATCOPY and the like). */
    patternBlt(x: number, y: number, w: number, h: number, rop: number): void {
        const p = new Path().rect(this.matrix, x, y, x + w, y + h);
        this.shape(p, { fill: this.fillPaint() ?? (PATTERN_ROP[(rop >>> 16) & 0xff]?.only ? solid('#000000') : null), operation: PATTERN_ROP[(rop >>> 16) & 0xff] ?? { near: true } });
    }

    private regionPath(rects: Region['rects'], m: Matrix): Path {
        const p = new Path();
        for (const [l, t, r, b] of rects) p.rect(m, l, t, r, b);
        return p;
    }
    /** Fills a region with a brush, outlines it `frame` wide, or inverts it. */
    region(rects: Region['rects'], brush: Brush | undefined, how: 'fill' | 'invert' | 'frame', m: Matrix, frame: Point = [0, 0]): void {
        const p = this.regionPath(rects, m);
        const fill = this.fillPaint(brush);
        if (how === 'invert') this.shape(p, { fill: solid('#ffffff'), rule: 'nonzero', operation: { only: 'inverse' } });
        else if (how === 'fill') this.shape(p, { fill, rule: 'nonzero' });
        else if (rects.length === 1) {
            // Its edge: the rectangle, less one as much smaller as the frame is wide.
            const [l, t, r, b] = rects[0];
            p.rect(m, l + frame[0], t + frame[1], r - frame[0], b - frame[1]);
            this.shape(p, { fill, rule: 'evenodd' });
        } else this.out.miss('the frame of a region of many parts');
    }

    // The path being made.

    beginPath(): void {
        this.path = new Path();
        this.making = true;
    }
    endPath(): void {
        this.making = false;
    }
    abortPath(): void {
        this.path = null;
        this.making = false;
    }
    closeFigure(): void {
        if (!this.making || !this.path) return;
        this.path.close();
        this.path.at = null;
    }
    usePath(fill: boolean, stroke: boolean): void {
        const p = this.path;
        this.abortPath();
        if (p) this.shape(p, { fill, stroke });
    }
    clipToPath(mode: number): void {
        const p = this.path;
        this.abortPath();
        if (p) this.combineClip(p, this.s.fillRule, mode);
    }

    // The clipping region.

    /** Combines a path with the clipping region, by a RegionMode ([MS-EMF] 2.1.29). */
    combineClip(p: Path, rule: 'nonzero' | 'evenodd', mode: number): void {
        this.s.clip = combined(this.out, this.s.clip, p, rule, mode, this.s.kept);
    }
    clipRegion(rects: Region['rects'], mode: number, m: Matrix): void {
        this.combineClip(this.regionPath(rects, m), 'nonzero', mode);
    }
    clipRect(l: number, t: number, r: number, b: number, keep: boolean): void {
        this.combineClip(new Path().rect(this.matrix, l, t, r, b), 'nonzero', keep ? 1 : 4);
    }
    noClip(): void {
        this.s.clip = this.s.kept;
    }
    keepClip(): void {
        this.s.kept = this.s.clip;
    }
    offsetClip(x: number, y: number): void {
        const m = this.matrix;
        const dx = m[0] * x + m[2] * y;
        const dy = m[1] * x + m[3] * y;
        if (this.s.clip === undefined || (!dx && !dy)) return;
        // The whole chain moves; each is a new one, since others may still use the old.
        const chain: number[] = [];
        for (let c: number | undefined = this.s.clip; c !== undefined && chain.length < 100; c = this.out.clips[c].within) chain.push(c);
        let within: number | undefined;
        for (const c of chain.reverse()) {
            const { path, rule } = this.out.clips[c];
            const moved = path.replace(/(-?[\d.]+(?:e[+-]?\d+)?) (-?[\d.]+(?:e[+-]?\d+)?)/g, (_, a: string, b: string) => `${Number(a) + dx} ${Number(b) + dy}`);
            within = this.out.clip(moved, rule, within);
        }
        this.s.clip = within;
    }

    // Pictures.

    /** Draws part of a picture in a box (or, by three corners, a slanted one), by a raster operation. */
    picture(p: Picture, source: [number, number, number, number], dest: [number, number, number, number] | Point[], rop: number, opacity?: number): void {
        this.run = null;
        const o = operationOf(rop);
        const m = this.matrix;
        this.started();
        let place: Matrix;
        if (typeof dest[0] === 'number') {
            const [x, y, w, h] = dest as [number, number, number, number];
            if (!w || !h) return;
            const [X, Y] = apply(m, x, y);
            place = [m[0] * w, m[1] * w, m[2] * h, m[3] * h, X, Y];
        } else {
            const [a, b, c] = (dest as Point[]).map(([x, y]) => apply(m, x, y));
            place = [b[0] - a[0], b[1] - a[1], c[0] - a[0], c[1] - a[1], a[0], a[1]];
        }
        const box = new Path().rect(place, 0, 0, 1, 1).box;
        if (o.only) {
            this.shape(new Path().rect(place, 0, 0, 1, 1), { fill: solid('#000000'), operation: o });
            return;
        }
        if (o.near) this.out.miss('a raster operation that needs the picture under it');
        let shown = p;
        if (o.mask) {
            const paint = this.fillPaint();
            if (paint?.kind !== 'color') this.out.miss('a pattern drawn through a mask');
            const [r, g, b] = paint?.kind === 'color' ? rgbOf(paint.color) : [0, 0, 0];
            const rgba = new Uint8Array(p.rgba.length);
            for (let i = 0; i < rgba.length; i += 4) {
                const light = p.rgba[i] + p.rgba[i + 1] + p.rgba[i + 2] > 382;
                if (light === (o.mask === 'white')) rgba.set([r, g, b, 255], i);
            }
            shown = { ...p, rgba };
        } else if (o.invert) {
            const rgba = p.rgba.slice();
            for (let i = 0; i < rgba.length; i++) if ((i & 3) !== 3) rgba[i] = 255 - rgba[i];
            shown = { ...p, rgba };
        }
        const picture = this.out.picture(shown);
        if (picture !== null) this.out.add({ kind: 'picture', picture, source, matrix: place, opacity, clip: this.s.clip, blend: o.blend }, box);
    }

    // Text.

    /**
     * Draws text at a point (or the current position, when the alignment says so). `advances` are how far each character
     * goes, in logical units. `rect` is filled with the background color, or cuts the text, as `options` says.
     */
    text(text: string, x: number, y: number, advances: number[] | null, options: number, rect: [number, number, number, number] | null): void {
        this.run = null;
        const s = this.s;
        const m = this.matrix;
        this.started();
        if (options & 2 && rect && !(this.making && this.path)) this.shape(new Path().rect(m, ...rect), { fill: solid(s.backColor), operation: {} });
        if (!text) return;
        if (this.making) {
            this.out.miss('text made into a path');
            return;
        }
        const update = !!(s.align & 1);
        if (update) [x, y] = s.at;
        const f = s.font;
        const turn = (-f.escapement / 10) * (Math.PI / 180);
        const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
        const page = this.page;
        const [X, Y] = apply(m, x, y);
        // A cell's height, when it's positive, has room above and below the letters' own size: about an eighth of it, for most fonts.
        const em = f.height < 0 ? -f.height : f.height * 0.88;
        let place: Matrix;
        let size: number;
        let across: number;
        if (this.advanced) {
            // Turned and stretched with everything else, but never drawn as in a mirror.
            const up = m[0] * m[3] - m[1] * m[2] < 0 ? -1 : 1;
            place = times([m[0], m[1], m[2] * up, m[3] * up, X, Y], [cos, sin, -sin, cos, 0, 0]);
            size = em || 16 / (scaleOf(m) || 1);
            across = 1;
        } else {
            place = [cos, sin, -sin, cos, X, Y];
            size = em * Math.abs(page[3]) || 16;
            across = Math.abs(page[0]);
        }
        let places: number[] | undefined;
        if (advances?.length) {
            let sum = 0;
            places = [0, ...advances.map((a) => (sum += a * across))];
        }
        // Where it ends is where the next text starts. Without its characters' own places, only the page can measure that.
        const follows = update && this.flow === s.at;
        if (update) {
            const end = places ? places[places.length - 1] / (across || 1) : text.length * em * 0.5;
            s.at = [x + end * cos, y + end * sin];
            this.flow = places && !follows ? null : s.at;
        }
        const clip = options & 4 && rect ? this.out.clip(new Path().rect(m, ...rect), 'nonzero', s.clip) : s.clip;
        const horizontal = s.align & 6;
        const vertical = s.align & 24;
        this.out.add(
            {
                kind: 'text',
                text,
                matrix: place,
                size,
                face: f.face,
                family: f.family,
                weight: f.weight || 400,
                italic: f.italic || undefined,
                underline: f.underline || undefined,
                strike: f.strike || undefined,
                paint: solid(s.textColor),
                back: s.opaque && (options & 6) !== 6 ? s.backColor : undefined,
                align: horizontal === 6 ? 'center' : horizontal === 2 ? 'right' : 'left',
                baseline: vertical === 24 ? 'baseline' : vertical === 8 ? 'bottom' : 'top',
                places,
                follows: follows || undefined,
                rtl: !!(options & 0x80 || s.align & 0x100) || undefined,
                clip,
            },
            [X, Y, X, Y]
        );
    }
}
