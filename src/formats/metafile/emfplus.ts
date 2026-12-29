import { bytesLabel, field, hex } from '../../core/bytes';
import { Budget, cutAt, FieldReader, glimpse, h, n, notBrokenDown, plural, quoted, wideText, type BitPart } from '../../core/field-reader';
import type { DrawingItem, DrawingPaint, DrawingPreview, Entry, Field, Matrix } from '../../core/types';
import { apply, IDENTITY, Path, scaleOf, times, type Drawing, type Point } from './drawing';
import {
    argb,
    between,
    colorText,
    matrixF,
    OBJECT_NAMES,
    objectTerm,
    objectText,
    plusPoints,
    readObject,
    rectF,
    rectText,
    UNITS,
    type PlusBrush,
    type PlusCap,
    type PlusObject,
    type PlusPath,
    type PlusPen,
    type Rect,
    type RegionNode,
} from './emfplus-objects';
import { combined, solid } from './gdi';
import { explain } from './notes';
import { restOf } from './parts';
import { symbolText } from './symbols';

/**
 * EMF+: the records GDI+ (Windows XP on) draws with, kept in the comments of an enhanced metafile, where programs that
 * don't know them pass them by. They have what Windows' own records don't: colors that are partly see-through, gradients,
 * smooth lines, and fractions of a pixel. A "dual" file has the same picture both ways; in any other, Windows' own records
 * draw only what comes between a GetDC record and the next of these.
 *
 * Follows [MS-EMFPLUS] (v20240423, https://learn.microsoft.com/openspecs/windows_protocols/ms-emfplus), whose names are the
 * terms here. The spec doesn't say what some ends of lines look like, or how much room text gets: those are as LibreOffice
 * draws them, and as GDI+'s own documentation of its calls says.
 */

/** A name in the middle of a sentence: “EMF+ header” keeps its capitals. */
const inside = (name: string) => (/^[A-Z]{2}/.test(name) ? name : name.charAt(0).toLowerCase() + name.slice(1));

/** Coordinates that come to nothing sensible, past which nothing's drawn. */
const FAR = 1e7;

interface State {
    world: Matrix;
    /** What a container's insides are placed by. */
    base: Matrix;
    unit: number;
    scale: number;
    clip: number | undefined;
}
interface File {
    entries: Entry[];
    problems: string[];
}
/** What one record's reader is given. */
interface Context {
    r: FieldReader;
    end: number;
    flags: number;
    p: Plus;
    /** What it does to the picture, once it's known to be whole. */
    play(what: () => void): void;
}
interface Kind {
    name: string;
    term: string;
    note: string;
    flags?: BitPart[];
    /** Notes its parts and says what it does, in a few words. */
    read?(c: Context): string | void;
}

const S: BitPart = [15, 1, 'A color, not a brush', 'S', 'The brush below is a color itself, in place of a brush’s number.'];
const C: BitPart = [14, 1, 'Whole numbers', 'C', 'Coordinates are 16-bit whole numbers instead of floats.'];
const P: BitPart = [11, 1, 'Relative points', 'P', 'Each point says how far it is from the last.'];
const L: BitPart = [13, 1, 'Closed', 'L', 'A line goes back to the start.'];
const W: BitPart = [13, 1, 'Winding', 'F', 'Every part inside is filled; without it, every other part where lines cross.'];
const A: BitPart = [13, 1, 'After', 'A', 'It’s done after the transform there is, instead of before it.'];
const number = (what: string): BitPart => [0, 8, `${what}’s number`, 'ObjectID', 'Among the objects made so far, which are numbered from 0 to 63.'];
const COMBINE: Record<number, string> = {
    0: 'Use it alone',
    1: 'Keep only what’s in both',
    2: 'Add it',
    3: 'Keep what’s in one but not both',
    4: 'Take it away',
    5: 'Keep what’s in it but not in the one before',
};
const CM: BitPart = [8, 4, 'How', 'CM', 'How it’s combined with the clipping region there is.', COMBINE];
/** CombineMode as gdi.ts numbers them. */
const MODES: Record<number, number> = { 0: 5, 1: 1, 2: 2, 3: 3, 4: 4 };

const short = (v: number) => (Number.isFinite(v) ? v.toLocaleString('en-US', { maximumFractionDigits: 2 }) : 'not a number');
const at = (x: number, y: number) => `${short(x)}, ${short(y)}`;

/** A rectangle, as the record's C flag says: 16-bit whole numbers or floats. */
function rect({ r, flags }: Context, name = 'Rectangle', term = 'RectData'): Rect {
    if (!(flags & 0x4000)) return rectF(r, name, term);
    const v = [0, 2, 4, 6].map((o) => r.i16At(r.at + o)) as Rect;
    r.group(name, term, () => {
        for (const part of ['X', 'Y', 'Width', 'Height']) r.i16(part, part);
        return rectText(v);
    });
    return v;
}
function rects(c: Context): Rect[] {
    const { r, end, flags } = c;
    const count = r.u32('Rectangles', 'Count');
    const size = flags & 0x4000 ? 8 : 16;
    const out: Rect[] = [];
    for (let i = 0; i < count && r.at + size <= end; i++) {
        if (i < 1000) out.push(rect(c, `Rectangle ${i + 1}`));
        else {
            out.push((flags & 0x4000 ? [0, 2, 4, 6].map((o) => r.i16At(r.at + o)) : [0, 4, 8, 12].map((o) => r.f32At(r.at + o))) as Rect);
            r.at += size;
        }
    }
    if (out.length > 1000) r.push(field('More rectangles', r.at + r.shift - (out.length - 1000) * size, (out.length - 1000) * size, n(out.length - 1000), 'Not listed one by one.'));
    return out;
}
function points({ r, end, flags }: Context, count: number): number[] {
    return plusPoints(r, count, end, flags & 0x800 ? 'relative' : flags & 0x4000 ? 'short' : 'float');
}
const count = (r: FieldReader) => r.u32('Number of points', 'Count');

/** The brush a record names: a color itself, or a brush by its number. */
function brush({ r, flags, p }: Context): () => PlusBrush | null {
    if (flags & 0x8000) {
        const color = argb(r, 'Color', 'BrushId');
        return () => ({ kind: 'brush', brush: 'solid', color });
    }
    const i = r.u32('Brush', 'BrushId', { note: 'By its number among the objects made so far.', show: (v) => `Object ${n(v)}` });
    return () => p.object(i, 'brush');
}

/** A curve through points, as GDI+ has it: how far each one pulls is the tension. */
function spline(path: Path, m: Matrix, v: number[], tension: number, closed: boolean, from = 0, segments = Infinity): void {
    const last = v.length / 2;
    if (last < 2) return;
    const get = (i: number): Point => {
        const k = closed ? ((i % last) + last) % last : Math.max(0, Math.min(last - 1, i));
        return [v[k * 2], v[k * 2 + 1]];
    };
    const pull = (i: number): Point => {
        const [a, b] = [get(i - 1), get(i + 1)];
        return [((b[0] - a[0]) * tension) / 3, ((b[1] - a[1]) * tension) / 3];
    };
    const stop = Math.min(closed ? last : last - 1, from + segments);
    path.move(m, ...get(from));
    for (let i = from; i < stop; i++) {
        const [a, b, ta, tb] = [get(i), get(i + 1), pull(i), pull(i + 1)];
        path.curve(m, a[0] + ta[0], a[1] + ta[1], b[0] - tb[0], b[1] - tb[1], ...b);
    }
    if (closed) path.close();
}

/** Pies and arcs: degrees clockwise from the right, on the ellipse as a circle would have them. */
function sector(path: Path, m: Matrix, [x, y, w, hgt]: Rect, start: number, sweep: number, pie: boolean): void {
    const [rx, ry] = [w / 2, hgt / 2];
    const angle = (d: number) => {
        // The angle's as seen, so a stretched ellipse's own is another.
        const a = (d * Math.PI) / 180;
        return rx && ry ? Math.atan2(Math.sin(a) * rx, Math.cos(a) * ry) + Math.round(a / (Math.PI * 2)) * Math.PI * 2 : a;
    };
    const full = Math.abs(sweep) >= 360;
    const from = angle(start);
    let turn = full ? Math.sign(sweep) * Math.PI * 2 : angle(start + sweep) - from;
    if (!full && sweep > 0) while (turn < 0) turn += Math.PI * 2;
    if (!full && sweep < 0) while (turn > 0) turn -= Math.PI * 2;
    path.arc(m, x + rx, y + ry, rx, ry, from, turn);
    if (pie) path.line(m, x + rx, y + ry).close();
}

/** Puts a path object on a path. */
function along(path: Path, m: Matrix, { points: v, types }: PlusPath): Path {
    for (let i = 0; i < types.length; i++) {
        const kind = types[i] & 7;
        if (kind === 0) path.move(m, v[i * 2], v[i * 2 + 1]);
        else if (kind === 3 && i + 2 < types.length) {
            path.curve(m, v[i * 2], v[i * 2 + 1], v[i * 2 + 2], v[i * 2 + 3], v[i * 2 + 4], v[i * 2 + 5]);
            i += 2;
        } else path.line(m, v[i * 2], v[i * 2 + 1]);
        if (types[i] & 0x80) path.close();
    }
    return path;
}
/** The ends of a path's open shapes, each with the point before it: where arrowheads go. */
function endsOf(types: number[], v: number[]): { start: [Point, Point]; stop: [Point, Point] }[] {
    const out: { start: [Point, Point]; stop: [Point, Point] }[] = [];
    const point = (i: number): Point => [v[i * 2], v[i * 2 + 1]];
    /** The nearest point that isn't the same: that's which way the line goes. */
    const other = (i: number, by: number, stop: number) => {
        let k = i + by;
        while (k !== stop && v[k * 2] === v[i * 2] && v[k * 2 + 1] === v[i * 2 + 1]) k += by;
        return point(k);
    };
    let from = 0;
    for (let i = 1; i <= types.length; i++) {
        if (i < types.length && (types[i] & 7) !== 0) continue;
        if (i - from > 1 && !(types[i - 1] & 0x80)) out.push({ start: [point(from), other(from, 1, i - 1)], stop: [point(i - 1), other(i - 1, -1, from)] });
        from = i;
    }
    return out;
}

/** How dark each of the dotted hatches is, by its number from 6 to 17. */
const DOTS = [0.05, 0.1, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.7, 0.75, 0.8, 0.9];
/** The plain hatch nearest to each of the others. */
const NEAREST: Record<number, 0 | 1 | 2 | 3 | 4 | 5> = {
    18: 2, 19: 3, 20: 2, 21: 3, 22: 2, 23: 3, 24: 1, 25: 0, 26: 1, 27: 0, 28: 1, 29: 0, 30: 2, 31: 3, 32: 0, 33: 1, 43: 4, 44: 5, 48: 4, 51: 5,
}; // prettier-ignore

export class Plus {
    /** Whether there are EMF+ records, which are what's drawn then. */
    on = false;
    /** The same picture is there in Windows' own records too. */
    dual = false;
    /** Windows' own records draw for now: after a GetDC, until the next EMF+ record. */
    letsGdi = false;
    readonly problems: string[] = [];
    readonly texts: string[] = [];
    private dpi: Point = [96, 96];
    /** A printer's display unit is a hundredth of an inch; a screen's a pixel. */
    private screen = true;
    private objects = new Map<number, PlusObject>();
    private saved = new Map<number, State>();
    /** An object split over several records: its pieces so far, and the first one's field. */
    private open: { type: number; id: number; size: number; parts: { data: Uint8Array; at: number }[]; had: number; field: Field | null } | null = null;
    private images = 0;
    private s: State = { world: IDENTITY, base: IDENTITY, unit: 1, scale: 1, clip: undefined };

    constructor(
        private readonly out: Drawing,
        private readonly budget: Budget,
        private readonly file: File,
        /** Draws a metafile that's a picture in this one, when it can be. */
        private readonly inner: (data: Uint8Array, type: string) => DrawingPreview | null
    ) {}

    /** Reads the records in a comment: their fields, and what they come to. */
    read(data: Uint8Array, from: number, end: number, quiet: boolean): { fields: Field[]; says: string } {
        const fields: Field[] = [];
        const counts = new Map<string, number>();
        let place = from;
        let unlisted: Field | null = null;
        while (place + 12 <= end) {
            const look = new FieldReader(data, place, 0, true);
            const type = look.u16At(place);
            const size = look.u32At(place + 4);
            if (size < 12 || place + size > end) {
                this.trouble(`An EMF+ record says it’s ${bytesLabel(size)}, which ${size < 12 ? 'is less than its own header' : 'doesn’t fit in its comment'}: what’s after it there isn’t read.`);
                break;
            }
            const stop = place + size;
            const kind = RECORDS[type];
            const flags = look.u16At(place + 2);
            const r = new FieldReader(data, place, 0, quiet || !this.budget.open);
            const plays: (() => void)[] = [];
            this.letsGdi = false;
            r.u16('Type', 'Type', { hex: true, show: () => kind?.name ?? 'Unknown', note: 'What it does.' });
            if (kind?.flags) r.bits('Flags', 'Flags', 2, kind.flags, 'Settings, and often the number of an object.');
            else r.u16('Flags', 'Flags', { hex: true, note: 'Unused by this one.' });
            r.u32('Size', 'Size', { note: 'Of the whole record.', show: bytesLabel });
            const taken = r.u32('Data’s size', 'DataSize', { note: 'Of what follows.', show: bytesLabel });
            let says: string | void = undefined;
            const c: Context = { r, end: Math.min(stop, place + 12 + taken), flags, p: this, play: (f) => void plays.push(f) };
            this.out.muted = false;
            if (kind?.read) says = kind.read(c);
            else if (!kind) says = `Type ${h(type, 4)}`;
            // One whose parts run past its end isn't drawn: what they'd say is another record's.
            if (r.at <= stop) for (const f of plays) f();
            else this.trouble('An EMF+ record is too short for what it has to say, and isn’t drawn.');
            this.out.muted = this.on && !this.letsGdi;
            restOf(r, stop);
            counts.set(kind?.name ?? 'Unknown', (counts.get(kind?.name ?? 'Unknown') ?? 0) + 1);
            if (r.quiet) {
                if (!quiet) {
                    if (!unlisted) fields.push((unlisted = notBrokenDown(place, 0, '')));
                    unlisted.length = stop - unlisted.offset;
                    unlisted.value = bytesLabel(unlisted.length);
                }
            } else {
                const f: Field = {
                    ...field(kind?.name ?? 'Unknown record', place, size, says ?? undefined, kind?.note ?? 'A type [MS-EMFPLUS] doesn’t list.', kind?.term, h(type, 4)),
                    children: r.at > stop ? cutAt(stop, r.fields) : r.fields,
                };
                this.budget.take(f);
                fields.push(f);
                if (type === 0x4008 && this.open?.parts.length === 1) this.open.field = f.children!.find((x) => x.name === 'Piece') ?? null;
            }
            place = stop;
        }
        if (place < end && !quiet) fields.push(field('Extra bytes', place, end - place, bytesLabel(end - place), 'What’s left of the comment, which isn’t a whole record.'));
        const total = [...counts.values()].reduce((a, b) => a + b, 0);
        const names = [...counts.keys()];
        return { fields, says: total ? `${plural(total, 'record')}: ${glimpse(names.slice(0, 6).map(inside).join(', '), 90)}${names.length > 6 ? '…' : ''}` : 'no records' };
    }

    miss(what: string): void {
        this.out.miss(what);
    }
    trouble(what: string): void {
        if (this.problems.length < 20 && !this.problems.includes(what)) this.problems.push(what);
    }
    /** Said once everything's read: an object whose last piece never came. */
    finish(): void {
        if (this.open) this.trouble(`An EMF+ object split over several records never ends: ${bytesLabel(this.open.had)} of ${bytesLabel(this.open.size)} are there.`);
        this.out.muted = false;
    }

    start(flags: number, video: boolean, dpi: Point): void {
        this.on = true;
        this.dual = !!(flags & 1);
        this.screen = video;
        this.dpi = dpi.map((v) => (v > 0 && v < 100_000 ? v : 96)) as Point;
    }

    // Objects.

    object<K extends PlusObject['kind']>(i: number, kind: K): Extract<PlusObject, { kind: K }> | null {
        const o = this.objects.get(i);
        if (!o) this.trouble(`An EMF+ record uses object ${n(i)}, which hasn’t been made: what it draws may be missing.`);
        return o?.kind === kind ? (o as Extract<PlusObject, { kind: K }>) : null;
    }
    keep(i: number, o: PlusObject | null, offset: number): void {
        if (!o) return;
        this.objects.set(i, o);
        const image = o.kind === 'image' ? o : o.kind === 'brush' && o.brush === 'texture' ? o.image : null;
        if (image?.file && this.images < 500) {
            const { type, data } = image.file;
            this.file.entries.push({ name: null, label: `EMF+ picture ${++this.images}.${type}`, offset, size: data.length, data });
        }
    }
    /** One piece of an object split over several records. Returns the object, with the last one. */
    piece(type: number, id: number, size: number, data: Uint8Array, offset: number): PlusObject | null {
        if (!this.open || this.open.type !== type || this.open.id !== id) {
            this.finishOpen();
            this.open = { type, id, size, parts: [], had: 0, field: null };
        }
        const open = this.open;
        open.parts.push({ data, at: offset });
        open.had += data.length;
        if (open.had < open.size) return null;
        const whole = new Uint8Array(open.had);
        let to = 0;
        for (const p of open.parts) {
            whole.set(p.data, to);
            to += p.data.length;
        }
        const first = open.parts[0];
        const r = new FieldReader(whole, 0, first.at, !open.field || !this.budget.open);
        const o = readObject(type, r, whole.length);
        // Its parts are shown in the first piece, as far as that goes.
        if (open.field) {
            const inside = cutAt(first.at + first.data.length, r.fields);
            explain(inside);
            if (inside.length) open.field.children = inside;
            this.budget.take(...inside);
        }
        this.open = null;
        this.keep(id, o, first.at);
        return o;
    }
    private finishOpen(): void {
        if (this.open) this.trouble('An EMF+ object split over several records is cut off by another.');
        this.open = null;
    }
    get waiting(): { type: number; id: number } | null {
        return this.open;
    }

    // Where things go.

    /** Pixels to one of a unit, across. */
    private pixels(unit: number, k: 0 | 1 = 0): number {
        const dpi = this.dpi[k];
        if (unit === 3) return dpi / 72;
        if (unit === 4) return dpi;
        if (unit === 5) return dpi / 300;
        if (unit === 6) return dpi / 25.4;
        return unit === 1 && !this.screen ? dpi / 100 : 1;
    }
    private get page(): Matrix {
        return [this.pixels(this.s.unit, 0) * this.s.scale, 0, 0, this.pixels(this.s.unit, 1) * this.s.scale, 0, 0];
    }
    get matrix(): Matrix {
        return times(times(this.s.base, this.page), this.s.world);
    }
    setWorld(m: Matrix): void {
        this.s.world = m;
    }
    /** Changes the transform: before the one there is, or after it. */
    change(m: Matrix, after: boolean): void {
        this.s.world = after ? times(m, this.s.world) : times(this.s.world, m);
    }
    setPage(unit: number, scale: number): void {
        this.s.unit = unit;
        this.s.scale = Number.isFinite(scale) && scale !== 0 ? scale : 1;
    }
    save(i: number): void {
        if (this.saved.size < 10_000) this.saved.set(i, { ...this.s });
    }
    restore(i: number): void {
        const s = this.saved.get(i);
        if (s) this.s = { ...s };
    }
    /** Starts a container: what's in it is drawn as if on a page of its own, `from` of which goes at `to`. */
    contain(i: number, to?: Rect, from?: Rect, unit = 2): void {
        this.save(i);
        let base = this.matrix;
        if (to && from && from[2] && from[3]) {
            const [ux, uy] = [this.pixels(unit, 0), this.pixels(unit, 1)];
            const [sx, sy] = [to[2] / (from[2] * ux), to[3] / (from[3] * uy)];
            base = times(base, [sx, 0, 0, sy, to[0] - from[0] * ux * sx, to[1] - from[1] * uy * sy]);
        }
        this.s = { world: IDENTITY, base, unit: 1, scale: 1, clip: this.s.clip };
    }

    // Clipping.

    clipPath(p: Path, rule: 'nonzero' | 'evenodd', mode: number): void {
        if (mode === 5) {
            this.out.miss('a clipping region that’s what the one before leaves out');
            return;
        }
        this.s.clip = combined(this.out, this.s.clip, p, rule, MODES[mode] ?? 5);
    }
    noClip(): void {
        this.s.clip = undefined;
    }
    offsetClip(dx: number, dy: number): void {
        const m = this.matrix;
        const [x, y] = [m[0] * dx + m[2] * dy, m[1] * dx + m[3] * dy];
        const c = this.s.clip === undefined ? null : this.out.clips[this.s.clip];
        if (c && (x || y)) this.out.miss('a clipping region that’s moved');
    }
    /** A region as one path, when that's all it takes. */
    private regionPath(node: RegionNode, m: Matrix): Path | null {
        if (node.type === 0x10000000 && node.rect) return new Path().rect(m, node.rect[0], node.rect[1], node.rect[0] + node.rect[2], node.rect[1] + node.rect[3]);
        if (node.type === 0x10000001 && node.path) return along(new Path(), m, node.path);
        if (node.type === 0x10000002) return new Path();
        if (node.type === 2 && node.left && node.right) {
            const [a, b] = [this.regionPath(node.left, m), this.regionPath(node.right, m)];
            return a && b ? a.add(b) : null;
        }
        return null;
    }
    clipRegion(node: RegionNode | null, mode: number): void {
        const m = this.matrix;
        if (!node || node.type === 0x10000003) {
            if (mode === 0 || mode === 2) this.noClip();
            return;
        }
        const path = this.regionPath(node, m);
        if (path) this.clipPath(path, 'nonzero', mode);
        else if ((mode === 0 || mode === 1) && node.left && node.right && node.type !== 5 && node.type !== 2) {
            this.clipRegion(node.left, mode);
            const second = this.regionPath(node.right, m);
            if (node.type === 1) this.clipRegion(node.right, 1);
            else if (second) this.clipPath(second, 'nonzero', node.type);
            else this.out.miss('a clipping region made of many');
        } else this.out.miss('a clipping region made of many');
    }
    fillRegion(node: RegionNode | null, b: PlusBrush | null): void {
        const now = this.s.clip;
        this.clipRegion(node, 1);
        this.shape(new Path().rect(IDENTITY, -FAR, -FAR, FAR, FAR), { fill: b }, true);
        this.s.clip = now;
    }

    // Drawing.

    private paint(b: PlusBrush | null): DrawingPaint | null {
        if (!b) return null;
        const m = this.matrix;
        if (b.brush === 'solid') return /^#.{6}00$/.test(b.color) ? null : solid(b.color);
        if (b.brush === 'hatch') {
            if (b.style < 6) return { kind: 'hatch', style: b.style as 0, color: b.color, back: b.back };
            const style = NEAREST[b.style];
            if (b.style > 17) this.out.miss('a hatch drawn as one like it');
            if (style !== undefined) return { kind: 'hatch', style, color: b.color, back: b.back };
            return solid(between(b.back, b.color, DOTS[b.style - 6] ?? 0.5));
        }
        if (b.brush === 'texture') {
            const p = b.image?.picture();
            const i = p ? this.out.picture(p) : null;
            if (i === null) {
                this.out.miss('a fill made of a picture that can’t be read');
                return solid('#808080');
            }
            return { kind: 'tile', picture: i, matrix: times(m, b.matrix) };
        }
        if (b.brush === 'linear') {
            const [x, y, w] = b.rect;
            return { kind: 'gradient', shape: 'linear', from: [x, y], to: [x + w, y], stops: b.stops, matrix: times(m, b.matrix) };
        }
        this.out.miss('a gradient that follows a shape, drawn as a round one');
        // Out to the corners of the shape: a circle's own edge would leave them out.
        return { kind: 'gradient', shape: 'radial', from: b.center, to: b.reach, stops: b.stops, matrix: times(m, b.matrix) };
    }
    /** A gradient along a line, over and over as far as a shape goes: past its ends it starts again, or goes back. */
    private covering(paint: DrawingPaint | null, b: PlusBrush, box: Path['box']): DrawingPaint | null {
        if (paint?.kind !== 'gradient' || b.brush !== 'linear' || b.wrap === 4 || !paint.matrix) return paint;
        const m = paint.matrix;
        const d = m[0] * m[3] - m[1] * m[2];
        const w = b.rect[2];
        if (!d || !w || !Number.isFinite(1 / d)) return paint;
        // How far along it each corner of the shape is, in lengths of it.
        const far = [0, 1, 2, 3].map((i) => {
            const [x, y] = [box[i & 1 ? 2 : 0] - m[4], box[i & 2 ? 3 : 1] - m[5]];
            return ((m[3] * x - m[2] * y) / d - b.rect[0]) / w;
        });
        const from = Math.floor(Math.min(...far) + 1e-3);
        const to = Math.ceil(Math.max(...far) - 1e-3);
        if (!(to - from > 1 || from !== 0) || to <= from || to - from > 500 || (to - from) * b.stops.length > 2000) return paint;
        const stops: [number, string][] = [];
        for (let k = from; k < to; k++) {
            const back = (b.wrap === 1 || b.wrap === 3) && k % 2 !== 0;
            const one = back ? b.stops.map(([at, c]): [number, string] => [1 - at, c]).reverse() : b.stops;
            for (const [at, c] of one) stops.push([(k - from + at) / (to - from), c]);
        }
        return { ...paint, from: [b.rect[0] + from * w, b.rect[1]], to: [b.rect[0] + to * w, b.rect[1]], stops };
    }
    private width(pen: PlusPen): number {
        const w = pen.width || 0;
        return pen.unit === 0 ? w * scaleOf(this.matrix) : w * this.pixels(pen.unit) * (pen.unit === 1 ? scaleOf(this.matrix) : 1);
    }
    private stroke(pen: PlusPen): Extract<DrawingItem, { kind: 'shape' }>['stroke'] {
        const paint = this.paint(pen.brush);
        if (!paint) return undefined;
        if (pen.compound) this.out.miss('a line made of several side by side');
        const cap = pen.dash ? pen.dashCap : pen.startCap;
        return {
            paint,
            width: this.width(pen),
            dash: pen.dash,
            dashFrom: pen.dashFrom || undefined,
            cap: cap === 1 && !pen.dash ? 'square' : cap === 2 ? 'round' : 'butt',
            join: pen.join === 1 ? 'bevel' : pen.join === 2 ? 'round' : 'miter',
            miter: pen.miter >= 1 ? pen.miter : 10,
        };
    }
    shape(path: Path, how: { fill?: PlusBrush | null; pen?: PlusPen | null; rule?: 'nonzero' | 'evenodd'; ends?: { types: number[]; points: number[] } }, unbounded = false): void {
        if (path.empty || (!unbounded && path.box.some((v) => !Number.isFinite(v) || Math.abs(v) > FAR))) return;
        const fill = how.fill && this.covering(this.paint(how.fill), how.fill, path.box);
        const stroke = how.pen && this.stroke(how.pen);
        if (fill || stroke)
            this.out.add(
                { kind: 'shape', path: path.toString(), rule: how.rule ?? 'evenodd', fill: fill ?? undefined, stroke: stroke || undefined, clip: this.s.clip },
                unbounded ? undefined : path.box
            );
        if (how.pen && stroke && how.ends) this.caps(how.pen, stroke, how.ends);
    }
    /** Arrowheads and other shapes at the ends of lines. */
    private caps(pen: PlusPen, stroke: NonNullable<ReturnType<Plus['stroke']>>, ends: { types: number[]; points: number[] }): void {
        const bigger = (cap: number) => (cap >= 0x11 && cap <= 0x14) || cap === 0xff;
        if (!bigger(pen.startCap) && !bigger(pen.endCap)) return;
        const m = this.matrix;
        const width = Math.max(1, stroke.width);
        for (const e of endsOf(ends.types, ends.points).slice(0, 1000)) {
            if (bigger(pen.startCap)) this.cap(pen.startCap, pen.start, stroke.paint, width, apply(m, ...e.start[0]), apply(m, ...e.start[1]));
            if (bigger(pen.endCap)) this.cap(pen.endCap, pen.end, stroke.paint, width, apply(m, ...e.stop[0]), apply(m, ...e.stop[1]));
        }
    }
    private cap(kind: number, own: PlusCap | undefined, paint: DrawingPaint, width: number, tip: Point, before: Point): void {
        const length = Math.hypot(tip[0] - before[0], tip[1] - before[1]);
        if (!length || !Number.isFinite(length)) return;
        // Its own space: y along the line, 0 at its end, in widths of the line.
        const [dx, dy] = [(tip[0] - before[0]) / length, (tip[1] - before[1]) / length];
        const by = width * (own && own.scale > 0 ? own.scale : 1);
        const m: Matrix = [dy * by, -dx * by, dx * by, dy * by, tip[0], tip[1]];
        const put = (p: Path, line = false) =>
            this.out.add(
                {
                    kind: 'shape',
                    path: p.toString(),
                    rule: 'nonzero',
                    fill: line ? undefined : paint,
                    stroke: line ? { paint, width: by, cap: 'butt', join: 'miter', miter: 10 } : undefined,
                    clip: this.s.clip,
                },
                p.box
            );
        const p = new Path();
        if (kind === 0x11) put(p.rect(m, -0.75, -0.75, 0.75, 0.75));
        else if (kind === 0x12) put(p.ellipse(m, -1, -1, 1, 1));
        else if (kind === 0x13) put(p.poly(m, [0, -1, 1, 0, 0, 1, -1, 0], true));
        else if (kind === 0x14) put(p.poly(m, [0, 0, 1, -1.732, -1, -1.732], true));
        else if (own?.arrow) {
            const { width: w, height, filled } = own.arrow;
            put(p.poly(m, [-w / 2, -height, 0, 0, w / 2, -height], filled), !filled);
        } else {
            if (own?.fill) put(along(p, m, own.fill));
            if (own?.line) put(along(new Path(), m, own.line), true);
        }
    }
    image(i: number, source: Rect, corners: Point[]): void {
        const image = this.object(i, 'image');
        if (!image) return;
        const [a, b, c] = corners.map((q) => apply(this.matrix, ...q));
        const m: Matrix = [b[0] - a[0], b[1] - a[1], c[0] - a[0], c[1] - a[1], ...a];
        const box = new Path().rect(m, 0, 0, 1, 1).box;
        if (box.some((v) => !Number.isFinite(v) || Math.abs(v) > FAR) || source.some((v) => !Number.isFinite(v))) return;
        if (image.metafile) {
            const drawing = image.file && this.inner(image.file.data, image.file.type);
            if (drawing) this.out.add({ kind: 'drawing', drawing, matrix: m, clip: this.s.clip }, box);
            else this.out.miss('a metafile inside it');
            return;
        }
        const p = image.picture();
        const k = p && this.out.picture(p);
        if (!p) this.out.miss('a picture that can’t be read');
        if (k !== null) this.out.add({ kind: 'picture', picture: k, source, matrix: m, clip: this.s.clip }, box);
    }

    private font(i: number) {
        const f = this.object(i, 'font');
        if (!f) return null;
        const m = this.matrix;
        // A size in a unit of its own is still turned and stretched with the rest, by the page's scale too.
        const by = f.unit === 0 ? 1 : this.pixels(f.unit) / this.pixels(this.s.unit);
        return { m, size: f.size * by, face: f.face, weight: f.bold ? 700 : 400, italic: f.italic || undefined, underline: f.underline || undefined, strike: f.strike || undefined };
    }
    text(i: number, b: PlusBrush | null, format: number, [x, y, w, hgt]: Rect, text: string): void {
        const f = this.font(i);
        const paint = this.paint(b);
        if (!f || !paint || !text.trim()) return;
        text = symbolText(text, f.face);
        this.texts.push(text);
        const { m, ...font } = f;
        const saved = this.objects.get(format);
        const layout = saved?.kind === 'format' ? saved : { flags: 0, align: 0, line: 0, lead: 1 / 6 };
        // GDI+ leaves a sixth of an em at either side, unless the layout says otherwise.
        const lead = (layout.lead >= 0 && layout.lead < 10 ? layout.lead : 1 / 6) * font.size;
        const down = !!(layout.flags & 2);
        const [width, height] = down ? [hgt, w] : [w, hgt];
        const matrix = down ? times(m, [0, 1, -1, 0, x + w, y + lead]) : times(m, [1, 0, 0, 1, x + (width > 0 ? lead : layout.align === 2 ? -lead : layout.align === 0 ? lead : 0), y]);
        const right = !!(layout.flags & 1);
        const [X, Y] = [matrix[4], matrix[5]];
        if (![X, Y, font.size].every((v) => Number.isFinite(v) && Math.abs(v) < FAR)) return;
        this.out.add(
            {
                kind: 'text',
                text,
                matrix,
                ...font,
                paint,
                rtl: right || undefined,
                align: layout.align === 1 ? 'center' : (layout.align === 2) !== right ? 'right' : 'left',
                box: { width: width > 0 ? Math.max(0, width - lead * 2) : 0, height, line: layout.line === 1 ? 'middle' : layout.line === 2 ? 'bottom' : 'top', wrap: !(layout.flags & 0x1000) },
                clip: this.s.clip,
            },
            [X, Y, X, Y]
        );
    }
    /** Characters each at a place of its own. */
    placed(i: number, b: PlusBrush | null, text: string, places: number[], matrix: Matrix | null): void {
        const f = this.font(i);
        const paint = this.paint(b);
        if (!f || !paint || !text.trim()) return;
        text = symbolText(text, f.face);
        this.texts.push(text);
        const { m, ...font } = f;
        const all = matrix ? times(m, matrix) : m;
        const flat = places.length === text.length * 2 && places.every((v, k) => k % 2 === 0 || v === places[1]);
        const put = (t: string, x: number, y: number, xs?: number[]) => {
            const at = times(all, [1, 0, 0, 1, x, y]);
            if (at.every((v) => Number.isFinite(v) && Math.abs(v) < FAR))
                this.out.add({ kind: 'text', text: t, matrix: at, ...font, paint, baseline: 'baseline', places: xs, clip: this.s.clip }, [at[4], at[5], at[4], at[5]]);
        };
        if (flat && text.length > 1) {
            const xs = Array.from({ length: text.length }, (_, k) => places[k * 2] - places[0]);
            put(text, places[0], places[1], [...xs, xs[xs.length - 1] + font.size * 0.5]);
        } else if (places.length < text.length * 2) put(text, places[0] ?? 0, places[1] ?? 0);
        else for (let k = 0; k < text.length; k++) if (text[k].trim()) put(text[k], places[k * 2], places[k * 2 + 1]);
    }
}

const setting = (name: string, term: string, note: string, part: string, partTerm: string, words: Record<number, string>, shift = 0, width = 8): Kind => ({
    name,
    term,
    note,
    flags: [[shift, width, part, partTerm, undefined, words]],
    read: ({ flags }) => words[(flags >> shift) & ((1 << width) - 1)] ?? 'Unknown',
});
const SMOOTHING: Record<number, string> = { 0: 'As usual', 1: 'Fast: jagged', 2: 'Smooth', 3: 'None: jagged', 4: 'Smooth (8 × 4)', 5: 'Smooth (8 × 8)' };
const HINTS: Record<number, string> = {
    0: 'As the system has it',
    1: 'Black and white, fitted to pixels',
    2: 'Black and white',
    3: 'Smooth, fitted to pixels',
    4: 'Smooth',
    5: 'ClearType, fitted to pixels',
};
const COMPOSITING: Record<number, string> = { 0: 'Over what’s there', 1: 'In place of what’s there' };
const COMPOSITING_QUALITY: Record<number, string> = { 0: 'As usual', 1: 'As usual', 2: 'Fast', 3: 'High', 4: 'Gamma corrected', 5: 'Without gamma' };
const INTERPOLATION: Record<number, string> = {
    0: 'As usual',
    1: 'Low quality',
    2: 'High quality',
    3: 'Bilinear',
    4: 'Bicubic',
    5: 'Nearest pixel',
    6: 'Bilinear, high quality',
    7: 'Bicubic, high quality',
};
const OFFSETS: Record<number, string> = { 0: 'As usual', 1: 'Fast', 2: 'High quality', 3: 'None: pixels’ corners', 4: 'Half: pixels’ middles' };

/** Shapes in a rectangle: filled with a brush, or drawn with a pen. */
function inRect(name: string, term: string, note: string, fill: boolean, angles: boolean, make: (path: Path, m: Matrix, r: Rect, start: number, sweep: number) => void): Kind {
    return {
        name,
        term,
        note,
        flags: fill ? [S, C] : [C, number('Pen')],
        read(c) {
            const { r, p, flags, play } = c;
            const b = fill ? brush(c) : null;
            const degrees = { show: (v: number) => `${short(v)}°` };
            const start = angles ? r.f32('Start', 'StartAngle', { ...degrees, note: 'Clockwise from the right.' }) : 0;
            const sweep = angles ? r.f32('Turn', 'SweepAngle', { ...degrees, note: 'How far it goes, clockwise.' }) : 0;
            const box = rect(c);
            play(() => {
                const path = new Path();
                make(path, p.matrix, box, start, sweep);
                const pen = fill ? null : p.object(flags & 0xff, 'pen');
                p.shape(path, { fill: b?.(), pen });
            });
            return `${rectText(box)}${angles ? `, from ${short(start)}° by ${short(sweep)}°` : ''}`;
        },
    };
}
const world = (name: string, term: string, note: string, flags: BitPart[] | undefined, read: (c: Context) => { m: Matrix; says: string }): Kind => ({
    name,
    term,
    note,
    flags,
    read(c) {
        const { m, says } = read(c);
        c.play(() => c.p.change(m, !!(c.flags & 0x2000)));
        return says;
    },
});
const matrixSays = (m: Matrix) => (m[1] || m[2] ? `(${m.map(short).join(', ')})` : `Scale ${short(m[0])}${m[0] === m[3] ? '' : `, ${short(m[3])}`}, move ${at(m[4], m[5])}`);
const stack = (name: string, term: string, note: string, act: (p: Plus, i: number) => void): Kind => ({
    name,
    term,
    note,
    read({ r, p, play }) {
        const i = r.u32('Place', 'StackIndex', { note: 'The number its settings are saved by.' });
        play(() => act(p, i));
        return n(i);
    },
});

/** Effects for pictures ([MS-EMFPLUS] 2.1.3.1), by their GUID: the name, and its numbers. */
const EFFECTS: Record<string, [string, [string, string, 'f' | 'i'][]]> = {
    '{633C80A4-1843-482B-9EF2-BE2834C5FDD4}': ['Blur', [['Radius', 'BlurRadius', 'f'], ['Makes it bigger', 'ExpandEdge', 'i']]],
    '{D3A1DBE1-8EC4-4C17-9F4C-EA97AD1C343D}': ['Brightness and contrast', [['Brightness', 'BrightnessLevel', 'i'], ['Contrast', 'ContrastLevel', 'i']]],
    '{537E597D-251E-48DA-9664-29CA496B70F8}': ['Color balance', [['Cyan to red', 'CyanRed', 'i'], ['Magenta to green', 'MagentaGreen', 'i'], ['Yellow to blue', 'YellowBlue', 'i']]],
    '{DD6A0022-58E4-4A67-9D9B-D48EB881A53D}': ['Color curve', [['Adjustment', 'CurveAdjustment', 'i'], ['Channel', 'CurveChannel', 'i'], ['Amount', 'AdjustmentIntensity', 'i']]],
    '{A7CE72A9-0F7F-40D7-B3CC-D0C02D5C3212}': ['Color lookup tables', []],
    '{718F2615-7933-40E3-A511-5F68FE14DD74}': ['Color matrix', Array.from({ length: 25 }, (_, i) => [`Row ${Math.floor(i / 5) + 1}, column ${(i % 5) + 1}`, `Matrix_${Math.floor(i / 5)}_${i % 5}`, 'f'])],
    '{8B2DD6C3-EB07-4D87-A5F0-7108E26A9C5F}': ['Hue, saturation and lightness', [['Hue', 'HueLevel', 'i'], ['Saturation', 'SaturationLevel', 'i'], ['Lightness', 'LightnessLevel', 'i']]],
    '{99C354EC-2A31-4F3A-8C34-17A803B33A25}': ['Levels', [['Highlight', 'Highlight', 'i'], ['Middle', 'MidTone', 'i'], ['Shadow', 'Shadow', 'i']]],
    '{74D29D05-69A4-4266-9549-3CC52836B632}': ['Red-eye correction', [['Areas', 'NumberOfAreas', 'i']]],
    '{63CBF3EE-C526-402C-8F71-62C540BF5142}': ['Sharpen', [['Radius', 'Radius', 'f'], ['Amount', 'Amount', 'f']]],
    '{1077AF00-2848-4441-9489-44AD4C2D7A2C}': ['Tint', [['Hue', 'Hue', 'i'], ['Amount', 'Amount', 'i']]],
}; // prettier-ignore

/** Every record of [MS-EMFPLUS] 2.1.1.1, by its type. */
const RECORDS: Record<number, Kind> = {
    0x4001: {
        name: 'EMF+ header',
        term: 'EmfPlusHeader',
        note: 'Starts the EMF+ records, and says what they were recorded for.',
        flags: [[0, 1, 'Dual', 'D', 'The same picture is there in Windows’ own records too, for programs that don’t know EMF+.']],
        read({ r, flags, p, play }) {
            r.u32('Version', 'Version', { hex: true, note: 'Which GDI+ wrote it: 0xDBC01001 is 1.0, 0xDBC01002 is 1.1.' });
            const video = r.bits('Recorded for', 'EmfPlusFlags', 4, [[0, 1, 'A screen', 'V']], undefined, (v) => (v & 1 ? 'A screen' : 'A printer'));
            const dpi: Point = [r.u32('Pixels per inch across', 'LogicalDpiX'), r.u32('Pixels per inch down', 'LogicalDpiY')];
            play(() => p.start(flags, !!(video & 1), dpi));
            return `${video & 1 ? 'For a screen' : 'For a printer'}, ${n(dpi[0])} pixels per inch${flags & 1 ? ', dual' : ''}`;
        },
    },
    0x4002: { name: 'End of EMF+', term: 'EmfPlusEndOfFile', note: 'The last of the EMF+ records.' },
    0x4003: {
        name: 'EMF+ comment',
        term: 'EmfPlusComment',
        note: 'Something for whoever made the file.',
        read({ r, end }) {
            const size = Math.max(0, end - r.at);
            r.bytes('Comment', 'PrivateData', size);
            return bytesLabel(size);
        },
    },
    0x4004: { name: 'Let Windows draw', term: 'EmfPlusGetDC', note: 'The EMF records from here to the next EMF+ one are part of the picture.', read: ({ p, play }) => play(() => (p.letsGdi = true)) },
    0x4005: { name: 'Reserved', term: 'EmfPlusMultiFormatStart', note: 'Reserved: never used.' },
    0x4006: { name: 'Reserved', term: 'EmfPlusMultiFormatSection', note: 'Reserved: never used.' },
    0x4007: { name: 'Reserved', term: 'EmfPlusMultiFormatEnd', note: 'Reserved: never used.' },
    0x4008: {
        name: 'Make an object',
        term: 'EmfPlusObject',
        note: 'A brush, pen, path, picture, font or the like for later records to use by its number.',
        flags: [[15, 1, 'Goes on', 'C', 'There’s more of it in the next record.'], [8, 7, 'Kind', 'ObjectType', undefined, (v) => OBJECT_NAMES[v] ?? `Unknown (${v})`], number('Object')], // prettier-ignore
        read({ r, end, flags, p, play }) {
            const type = (flags >> 8) & 0x7f;
            const id = flags & 0xff;
            const name = OBJECT_NAMES[type] ?? 'unknown';
            const open = p.waiting;
            const goesOn = !!(flags & 0x8000);
            if (goesOn || (open && open.type === type && open.id === id)) {
                // The last piece doesn't have the flag, nor the size.
                const size = goesOn ? r.u32('Object’s size', 'TotalObjectSize', { show: bytesLabel, note: 'Of all its pieces.' }) : 0;
                const data = r.data.subarray(r.at, Math.max(r.at, end));
                const from = r.at;
                r.bytes('Piece', 'ObjectData', data.length, 'Put together, the pieces are the object.');
                play(() => p.piece(type, id, size, data, from));
                return `Object ${n(id)}: a piece of a ${name.toLowerCase()}, ${bytesLabel(data.length)}`;
            }
            const from = r.at;
            let o: PlusObject | null = null;
            r.group(name.charAt(0).toUpperCase() + name.slice(1), objectTerm(type), () => {
                o = readObject(type, r, end);
                if (r.at < end) restOf(r, end);
            });
            play(() => p.keep(id, o, from));
            const says = o ? objectText(o) : '';
            return `Object ${n(id)}: ${name.toLowerCase()}${says ? `, ${says}` : ''}`;
        },
    },
    0x4009: {
        name: 'Clear',
        term: 'EmfPlusClear',
        note: 'Fills the whole picture with a color.',
        read({ r, p, play }) {
            const color = argb(r, 'Color', 'Color');
            play(() => p.shape(new Path().rect(IDENTITY, -FAR, -FAR, FAR, FAR), { fill: { kind: 'brush', brush: 'solid', color } }, true));
            return colorText(color);
        },
    },
    0x400a: {
        name: 'Fill rectangles',
        term: 'EmfPlusFillRects',
        note: 'Fills rectangles with a brush.',
        flags: [S, C],
        read(c) {
            const b = brush(c);
            const all = rects(c);
            c.play(() => all.forEach(([x, y, w, hgt]) => c.p.shape(new Path().rect(c.p.matrix, x, y, x + w, y + hgt), { fill: b() })));
            return all.length === 1 ? rectText(all[0]) : plural(all.length, 'rectangle');
        },
    },
    0x400b: {
        name: 'Outline rectangles',
        term: 'EmfPlusDrawRects',
        note: 'Outlines rectangles with a pen.',
        flags: [C, number('Pen')],
        read(c) {
            const all = rects(c);
            c.play(() => all.forEach(([x, y, w, hgt]) => c.p.shape(new Path().rect(c.p.matrix, x, y, x + w, y + hgt), { pen: c.p.object(c.flags & 0xff, 'pen') })));
            return all.length === 1 ? rectText(all[0]) : plural(all.length, 'rectangle');
        },
    },
    0x400c: {
        name: 'Fill a polygon',
        term: 'EmfPlusFillPolygon',
        note: 'Fills a closed shape through its points.',
        flags: [S, C, P],
        read(c) {
            const b = brush(c);
            const v = points(c, count(c.r));
            c.play(() => c.p.shape(new Path().poly(c.p.matrix, v, true), { fill: b() }));
            return plural(v.length / 2, 'point');
        },
    },
    0x400d: {
        name: 'Lines',
        term: 'EmfPlusDrawLines',
        note: 'Lines from point to point.',
        flags: [C, L, P, number('Pen')],
        read(c) {
            const v = points(c, count(c.r));
            const closed = !!(c.flags & 0x2000);
            c.play(() =>
                c.p.shape(new Path().poly(c.p.matrix, v, closed), {
                    pen: c.p.object(c.flags & 0xff, 'pen'),
                    ends: closed ? undefined : { types: Array.from({ length: v.length / 2 }, (_, i) => (i ? 1 : 0)), points: v },
                })
            );
            return plural(v.length / 2, 'point');
        },
    },
    0x400e: inRect('Fill an ellipse', 'EmfPlusFillEllipse', 'Fills an ellipse that fits a rectangle.', true, false, (path, m, [x, y, w, hgt]) => path.ellipse(m, x, y, x + w, y + hgt)),
    0x400f: inRect('Ellipse', 'EmfPlusDrawEllipse', 'Outlines an ellipse that fits a rectangle.', false, false, (path, m, [x, y, w, hgt]) => path.ellipse(m, x, y, x + w, y + hgt)),
    0x4010: inRect('Fill a pie slice', 'EmfPlusFillPie', 'Fills part of an ellipse, with lines to its middle.', true, true, (path, m, box, a, b) => sector(path, m, box, a, b, true)),
    0x4011: inRect('Pie slice', 'EmfPlusDrawPie', 'Outlines part of an ellipse, with lines to its middle.', false, true, (path, m, box, a, b) => sector(path, m, box, a, b, true)),
    0x4012: inRect('Arc', 'EmfPlusDrawArc', 'Part of an ellipse’s outline.', false, true, (path, m, box, a, b) => sector(path, m, box, a, b, false)),
    0x4013: {
        name: 'Fill a region',
        term: 'EmfPlusFillRegion',
        note: 'Fills a region with a brush.',
        flags: [S, number('Region')],
        read(c) {
            const b = brush(c);
            c.play(() => {
                const o = c.p.object(c.flags & 0xff, 'region');
                if (o) c.p.fillRegion(o.root, b());
            });
            return `Object ${n(c.flags & 0xff)}`;
        },
    },
    0x4014: {
        name: 'Fill a path',
        term: 'EmfPlusFillPath',
        note: 'Fills a path with a brush.',
        flags: [S, number('Path')],
        read(c) {
            const b = brush(c);
            c.play(() => {
                const o = c.p.object(c.flags & 0xff, 'path');
                if (o) c.p.shape(along(new Path(), c.p.matrix, o), { fill: b() });
            });
            return `Object ${n(c.flags & 0xff)}`;
        },
    },
    0x4015: {
        name: 'Outline a path',
        term: 'EmfPlusDrawPath',
        note: 'Draws a path’s lines with a pen.',
        flags: [number('Path')],
        read({ r, p, flags, play }) {
            const pen = r.u32('Pen', 'PenId', { note: 'By its number among the objects made so far.', show: (v) => `Object ${n(v)}` });
            play(() => {
                const o = p.object(flags & 0xff, 'path');
                if (o) p.shape(along(new Path(), p.matrix, o), { pen: p.object(pen, 'pen'), ends: { types: o.types, points: o.points } });
            });
            return `Object ${n(flags & 0xff)}, with pen ${n(pen)}`;
        },
    },
    0x4016: {
        name: 'Fill a closed curve',
        term: 'EmfPlusFillClosedCurve',
        note: 'Fills a smooth shape through its points.',
        flags: [S, C, W, P],
        read(c) {
            const b = brush(c);
            const tension = c.r.f32('Tension', 'Tension', { note: 'How far curves swing: 0 makes them straight.' });
            const v = points(c, count(c.r));
            c.play(() => {
                const path = new Path();
                spline(path, c.p.matrix, v, tension, true);
                c.p.shape(path, { fill: b(), rule: c.flags & 0x2000 ? 'nonzero' : 'evenodd' });
            });
            return plural(v.length / 2, 'point');
        },
    },
    0x4017: {
        name: 'Closed curve',
        term: 'EmfPlusDrawClosedCurve',
        note: 'Outlines a smooth shape through its points.',
        flags: [C, P, number('Pen')],
        read(c) {
            const tension = c.r.f32('Tension', 'Tension', { note: 'How far curves swing: 0 makes them straight.' });
            const v = points(c, count(c.r));
            c.play(() => {
                const path = new Path();
                spline(path, c.p.matrix, v, tension, true);
                c.p.shape(path, { pen: c.p.object(c.flags & 0xff, 'pen') });
            });
            return plural(v.length / 2, 'point');
        },
    },
    0x4018: {
        name: 'Curve through points',
        term: 'EmfPlusDrawCurve',
        note: 'A smooth line through its points.',
        flags: [C, number('Pen')],
        read(c) {
            const tension = c.r.f32('Tension', 'Tension', { note: 'How far curves swing: 0 makes them straight.' });
            const from = c.r.u32('First point drawn', 'Offset', { note: 'The points before it only pull the curve.' });
            const pieces = c.r.u32('Pieces', 'NumSegments', { note: 'How many of the stretches between points are drawn.' });
            const v = points(c, count(c.r));
            c.play(() => {
                if (from >= v.length / 2) return;
                const path = new Path();
                spline(path, c.p.matrix, v, tension, false, from, pieces);
                c.p.shape(path, { pen: c.p.object(c.flags & 0xff, 'pen'), ends: { types: Array.from({ length: v.length / 2 }, (_, i) => (i ? 1 : 0)), points: v } });
            });
            return plural(v.length / 2, 'point');
        },
    },
    0x4019: {
        name: 'Curves',
        term: 'EmfPlusDrawBeziers',
        note: 'Bézier curves: a start, then three points for each, two that pull it and its end.',
        flags: [C, P, number('Pen')],
        read(c) {
            const v = points(c, count(c.r));
            c.play(() => {
                const types = Array.from({ length: v.length / 2 }, (_, i) => (i ? 3 : 0));
                c.p.shape(along(new Path(), c.p.matrix, { kind: 'path', points: v, types }), { pen: c.p.object(c.flags & 0xff, 'pen'), ends: { types, points: v } });
            });
            return plural(v.length / 2, 'point');
        },
    },
    0x401a: {
        name: 'Picture',
        term: 'EmfPlusDrawImage',
        note: 'Draws part of a picture in a rectangle.',
        flags: [C, number('Picture')],
        read(c) {
            const { r, p, flags, play } = c;
            r.i32('Settings', 'ImageAttributesID', { note: 'The number of the picture’s settings, when there are any.' });
            r.pick('Source’s unit', 'SrcUnit', 4, UNITS);
            const source = rectF(r, 'Source', 'SrcRect', 'The part of the picture to draw.');
            const to = rect(c);
            play(() =>
                p.image(flags & 0xff, source, [
                    [to[0], to[1]],
                    [to[0] + to[2], to[1]],
                    [to[0], to[1] + to[3]],
                ])
            );
            return `Object ${n(flags & 0xff)}: ${rectText(to)}`;
        },
    },
    0x401b: {
        name: 'Picture, slanted',
        term: 'EmfPlusDrawImagePoints',
        note: 'Draws part of a picture in a parallelogram.',
        flags: [C, [13, 1, 'With an effect', 'E', 'The effect of the last effect record is used on it.'], P, number('Picture')],
        read(c) {
            const { r, p, flags, play } = c;
            r.i32('Settings', 'ImageAttributesID', { note: 'The number of the picture’s settings, when there are any.' });
            r.pick('Source’s unit', 'SrcUnit', 4, UNITS);
            const source = rectF(r, 'Source', 'SrcRect', 'The part of the picture to draw.');
            const v = points(c, r.u32('Number of points', 'Count', { note: 'Always 3: where its top left, top right and bottom left go.' }));
            play(() => {
                if (v.length < 6) return;
                if (flags & 0x2000) p.miss('an effect on a picture');
                p.image(flags & 0xff, source, [
                    [v[0], v[1]],
                    [v[2], v[3]],
                    [v[4], v[5]],
                ]);
            });
            return `Object ${n(flags & 0xff)}${v.length >= 2 ? `, from ${at(v[0], v[1])}` : ''}`;
        },
    },
    0x401c: {
        name: 'Text',
        term: 'EmfPlusDrawString',
        note: 'Text laid out in a rectangle, or from a point.',
        flags: [S, number('Font')],
        read(c) {
            const { r, end, p, flags, play } = c;
            const b = brush(c);
            const format = r.u32('Layout', 'FormatID', { note: 'The number of the text layout it uses.' });
            const length = r.u32('Length', 'Length', { show: (v) => plural(v, 'character') });
            const box = rectF(r, 'Rectangle', 'LayoutRect', 'Where to lay it out: with no width or height, it’s only a point.');
            const text = r.utf16('Text', 'StringData', Math.min(length, Math.max(0, (end - r.at) >> 1)), 'UTF-16.').replace(/\0+$/, '');
            if (end - r.at > 0 && end - r.at < 4) r.bytes('Padding', 'AlignmentPadding', end - r.at, 'Makes its size a multiple of 4.');
            play(() => p.text(flags & 0xff, b(), format, box, text));
            return `${quoted(glimpse(text))} at ${at(box[0], box[1])}`;
        },
    },
    0x401d: {
        name: 'Patterns start at',
        term: 'EmfPlusSetRenderingOrigin',
        note: 'Where hatches are lined up from.',
        read: ({ r }) => at(r.i32('X', 'x'), r.i32('Y', 'y')),
    },
    0x401e: {
        name: 'Smoothing of lines',
        term: 'EmfPlusSetAntiAliasMode',
        note: 'Whether edges are smoothed. Here they always are.',
        flags: [
            [1, 7, 'Mode', 'SmoothingMode', undefined, SMOOTHING],
            [0, 1, 'On', 'A'],
        ],
        read: ({ flags }) => SMOOTHING[(flags >> 1) & 0x7f] ?? 'Unknown',
    },
    0x401f: setting('Smoothing of text', 'EmfPlusSetTextRenderingHint', 'How letters’ edges are drawn.', 'Mode', 'TextRenderingHint', HINTS),
    0x4020: {
        name: 'Contrast of text',
        term: 'EmfPlusSetTextContrast',
        note: 'How strong smoothed letters are.',
        flags: [[0, 12, 'Gamma', 'TextContrast', 'In thousandths, from 1,000 to 2,200.']],
        read: ({ flags }) => n(flags & 0xfff),
    },
    0x4021: setting('Stretching of pictures', 'EmfPlusSetInterpolationMode', 'How a picture’s pixels are mixed when it’s drawn at another size.', 'Mode', 'InterpolationMode', INTERPOLATION),
    0x4022: setting('Pixels’ places', 'EmfPlusSetPixelOffsetMode', 'Whether a pixel’s coordinates are its corner’s or its middle’s.', 'Mode', 'PixelOffsetMode', OFFSETS),
    0x4023: setting('Mixing', 'EmfPlusSetCompositingMode', 'Whether see-through colors let what’s there show.', 'Mode', 'CompositingMode', COMPOSITING),
    0x4024: setting('Quality of mixing', 'EmfPlusSetCompositingQuality', 'How carefully colors are mixed.', 'Mode', 'CompositingQuality', COMPOSITING_QUALITY),
    0x4025: stack('Save settings', 'EmfPlusSave', 'Keeps the transform, clipping region and the rest, to go back to.', (p, i) => p.save(i)),
    0x4026: stack('Go back to saved settings', 'EmfPlusRestore', 'Puts back the settings saved by this number.', (p, i) => p.restore(i)),
    0x4027: {
        name: 'Start a container',
        term: 'EmfPlusBeginContainer',
        note: 'What’s drawn from here on is a picture of its own, part of which is put in a rectangle of this one.',
        flags: [[8, 8, 'Unit', 'PageUnit', undefined, UNITS]],
        read({ r, flags, p, play }) {
            const to = rectF(r, 'Goes in', 'DestRect');
            const from = rectF(r, 'Part of it', 'SrcRect');
            const i = r.u32('Place', 'StackIndex', { note: 'The number its settings are saved by.' });
            play(() => p.contain(i, to, from, flags >> 8 || flags & 0xff));
            return `${rectText(from)}, in ${rectText(to)}`;
        },
    },
    0x4028: stack('Start a container', 'EmfPlusBeginContainerNoParams', 'What’s drawn from here on has settings of its own, on top of the ones there are.', (p, i) => p.contain(i)),
    0x4029: stack('End the container', 'EmfPlusEndContainer', 'Goes back to the settings from before it.', (p, i) => p.restore(i)),
    0x402a: {
        name: 'Set the transform',
        term: 'EmfPlusSetWorldTransform',
        note: 'Turns, stretches or moves everything drawn after it.',
        read({ r, p, play }) {
            const m = matrixF(r, 'Matrix', 'What’s done to every point.');
            play(() => p.setWorld(m));
            return matrixSays(m);
        },
    },
    0x402b: { name: 'Clear the transform', term: 'EmfPlusResetWorldTransform', note: 'Nothing’s turned, stretched or moved after it.', read: ({ p, play }) => play(() => p.setWorld(IDENTITY)) },
    0x402c: world('Change the transform', 'EmfPlusMultiplyWorldTransform', 'Adds to how what’s drawn after it is turned, stretched or moved.', [A], ({ r }) => {
        const m = matrixF(r, 'Matrix', 'What’s done to points.');
        return { m, says: matrixSays(m) };
    }),
    0x402d: world('Move', 'EmfPlusTranslateWorldTransform', 'Moves what’s drawn after it.', [A], ({ r }) => {
        const [x, y] = [r.f32('Across', 'dx'), r.f32('Down', 'dy')];
        return { m: [1, 0, 0, 1, x, y], says: `By ${at(x, y)}` };
    }),
    0x402e: world('Scale', 'EmfPlusScaleWorldTransform', 'Stretches what’s drawn after it.', [A], ({ r }) => {
        const [x, y] = [r.f32('Across', 'Sx'), r.f32('Down', 'Sy')];
        return { m: [x, 0, 0, y, 0, 0], says: `By ${at(x, y)}` };
    }),
    0x402f: world('Turn', 'EmfPlusRotateWorldTransform', 'Turns what’s drawn after it.', [A], ({ r }) => {
        const v = r.f32('Angle', 'Angle', { note: 'Clockwise.', show: (d) => `${short(d)}°` });
        const [cos, sin] = [Math.cos((v * Math.PI) / 180), Math.sin((v * Math.PI) / 180)];
        return { m: [cos, sin, -sin, cos, 0, 0], says: `${short(v)}°` };
    }),
    0x4030: {
        name: 'Units',
        term: 'EmfPlusSetPageTransform',
        note: 'What coordinates measure, after the transform.',
        flags: [[0, 8, 'Unit', 'PageUnit', undefined, UNITS]],
        read({ r, end, flags, p, play }) {
            // Some programs leave it out, for 1.
            const scale = end - r.at >= 4 ? r.f32('Scale', 'PageScale', { note: 'How many of the unit one is.' }) : 1;
            play(() => p.setPage(flags & 0xff, scale));
            return `${UNITS[flags & 0xff] ?? 'Unknown'}, times ${short(scale)}`;
        },
    },
    0x4031: { name: 'Draw anywhere', term: 'EmfPlusResetClip', note: 'The whole picture can be drawn on again.', read: ({ p, play }) => play(() => p.noClip()) },
    0x4032: {
        name: 'Draw only in a rectangle',
        term: 'EmfPlusSetClipRect',
        note: 'Combines a rectangle with the part of the picture that can be drawn on.',
        flags: [CM],
        read({ r, p, flags, play }) {
            const box = rectF(r, 'Rectangle', 'ClipRect');
            play(() => p.clipPath(new Path().rect(p.matrix, box[0], box[1], box[0] + box[2], box[1] + box[3]), 'nonzero', (flags >> 8) & 15));
            return rectText(box);
        },
    },
    0x4033: {
        name: 'Draw only in a path',
        term: 'EmfPlusSetClipPath',
        note: 'Combines a path with the part of the picture that can be drawn on.',
        flags: [CM, number('Path')],
        read({ p, flags, play }) {
            play(() => {
                const o = p.object(flags & 0xff, 'path');
                if (o) p.clipPath(along(new Path(), p.matrix, o), 'evenodd', (flags >> 8) & 15);
            });
            return `Object ${n(flags & 0xff)}`;
        },
    },
    0x4034: {
        name: 'Draw only in a region',
        term: 'EmfPlusSetClipRegion',
        note: 'Combines a region with the part of the picture that can be drawn on.',
        flags: [CM, number('Region')],
        read({ p, flags, play }) {
            play(() => {
                const o = p.object(flags & 0xff, 'region');
                if (o) p.clipRegion(o.root, (flags >> 8) & 15);
            });
            return `Object ${n(flags & 0xff)}`;
        },
    },
    0x4035: {
        name: 'Move the clipping region',
        term: 'EmfPlusOffsetClip',
        note: 'Moves the part of the picture that can be drawn on.',
        read({ r, p, play }) {
            const [x, y] = [r.f32('Across', 'dx'), r.f32('Down', 'dy')];
            play(() => p.offsetClip(x, y));
            return `By ${at(x, y)}`;
        },
    },
    0x4036: {
        name: 'Text, each letter placed',
        term: 'EmfPlusDrawDriverString',
        note: 'Text with a place for each character.',
        flags: [S, number('Font')],
        read(c) {
            const { r, end, p, flags, play } = c;
            const b = brush(c);
            const options = r.bits('Options', 'DriverStringOptionsFlags', 4, [
                [0, 1, 'Characters, not glyphs', 'DriverStringOptionsCmapLookup', 'Without it, the text is the numbers of the font’s glyphs.'],
                [1, 1, 'Down the page', 'DriverStringOptionsVertical'],
                [2, 1, 'Placed from the first', 'DriverStringOptionsRealizedAdvance', 'Only the first one’s place counts.'],
                [3, 1, 'Small', 'DriverStringOptionsLimitSubpixel', 'Uses less memory, for a coarser look.'],
            ]);
            const has = r.yes('Has a transform', 'MatrixPresent', 4);
            const count = r.u32('Length', 'GlyphCount', { show: (v) => plural(v, 'character') });
            const most = Math.min(count, Math.max(0, (end - r.at) >> 1));
            const letters = !!(options & 1);
            const text = letters ? wideText(r.data.subarray(r.at, r.at + most * 2)) : '';
            if (most)
                r.push(
                    field(
                        letters ? 'Text' : 'Glyphs',
                        r.at + r.shift,
                        most * 2,
                        letters ? quoted(glimpse(text)) : plural(most, 'glyph'),
                        letters ? 'UTF-16.' : 'By their numbers in the font.',
                        'Glyphs'
                    )
                );
            r.at += most * 2;
            // The places start right after, on whatever byte that is.
            const places = plusPoints(r, most, end, 'float', 'Places', 'GlyphPos');
            const m = has && end - r.at >= 24 ? matrixF(r) : null;
            play(() => {
                if (letters) p.placed(flags & 0xff, b(), text, options & 4 ? places.slice(0, 2) : places, m);
                else p.miss('text given as a font’s glyph numbers');
            });
            return letters ? `${quoted(glimpse(text))}${places.length ? ` at ${at(places[0], places[1])}` : ''}` : plural(count, 'glyph');
        },
    },
    0x4037: { name: 'Reserved', term: 'EmfPlusStrokeFillPath', note: 'Reserved: never used.' },
    0x4038: {
        name: 'Effect for a picture',
        term: 'EmfPlusSerializableObject',
        note: 'Changes how the next picture that asks for it looks: a blur, a tint and the like.',
        read({ r, end }) {
            const id = [r.u32At(r.at), r.u16At(r.at + 4), r.u16At(r.at + 6)].map((v, i) => hex(v, i ? 4 : 8));
            const rest = Array.from({ length: 8 }, (_, i) => hex(r.u8At(r.at + 8 + i), 2)).join('');
            const guid = `{${id.join('-')}-${rest.slice(0, 4)}-${rest.slice(4)}}`.toUpperCase();
            const [name, parts] = EFFECTS[guid] ?? ['Unknown', []];
            if (end - r.at >= 16) r.push(field('Effect', r.at + r.shift, 16, name, 'By the GUID for it.', 'ObjectGUID', guid));
            r.at += 16;
            const size = r.u32('Settings’ size', 'BufferSize', { show: bytesLabel });
            const to = Math.min(end, r.at + size);
            r.group('Settings', 'Buffer', () => {
                for (const [part, term, kind] of parts) {
                    if (r.at + 4 > to) break;
                    r[kind === 'f' ? 'f32' : 'i32'](part, term);
                }
                restOf(r, to, 'Rest', 'The effect’s tables.');
            });
            return name;
        },
    },
    0x4039: {
        name: 'Settings, all at once',
        term: 'EmfPlusSetTSGraphics',
        note: 'Everything a Remote Desktop session needs to go on drawing.',
        flags: [
            [1, 1, 'Basic colors only', 'V'],
            [0, 1, 'Has a palette', 'T'],
        ],
        read({ r, end, p, play }) {
            r.pick('Smoothing of lines', 'AntiAliasMode', 1, SMOOTHING);
            r.pick('Smoothing of text', 'TextRenderHint', 1, HINTS);
            r.pick('Mixing', 'CompositingMode', 1, COMPOSITING);
            r.pick('Quality of mixing', 'CompositingQuality', 1, COMPOSITING_QUALITY);
            r.i16('Patterns start at, across', 'RenderOriginX');
            r.i16('Patterns start at, down', 'RenderOriginY');
            r.u16('Contrast of text', 'TextContrast');
            r.u8('Stretching of pictures', 'FilterType');
            r.pick('Pixels’ places', 'PixelOffset', 1, OFFSETS);
            const m = matrixF(r, 'Transform', 'From the picture’s units to pixels.');
            if (end > r.at) r.bytes('Palette', 'Palette', end - r.at);
            play(() => {
                p.setPage(2, 1);
                p.setWorld(m);
            });
            return matrixSays(m);
        },
    },
    0x403a: {
        name: 'Clipping rectangles',
        term: 'EmfPlusSetTSClip',
        note: 'Which parts of a Remote Desktop screen can be drawn on.',
        flags: [
            [15, 1, 'Packed', 'C', 'Each rectangle takes 4 bytes instead of 8.'],
            [0, 15, 'Rectangles', 'NumRects'],
        ],
        read({ r, end, flags, p, play }) {
            const count = flags & 0x7fff;
            const packed = !!(flags & 0x8000);
            const from = r.at;
            r.bytes('Rectangles', 'Rects', Math.min(end - r.at, count * (packed ? 4 : 8)));
            play(() => {
                if (packed) return p.miss('a packed clipping region');
                const path = new Path();
                for (let i = 0; i < count && from + i * 8 + 8 <= end; i++) {
                    const [l, t, w, hgt] = [0, 2, 4, 6].map((o) => r.i16At(from + i * 8 + o));
                    path.rect(IDENTITY, l, t, l + w, t + hgt);
                }
                p.clipPath(path, 'nonzero', 0);
            });
            return plural(count, 'rectangle');
        },
    },
};
