import type { DrawingClip, DrawingItem, DrawingPreview, Matrix, Preview } from '../../core/types';
import { plural } from '../../core/field-reader';
import { MAX_PIXELS } from '../../core/limits';
import bmp from '../bmp';
import { decodeDib, dibToBmp } from '../dib';
import gif from '../gif';
import { sniffGif } from '../gif/sniff';
import jpeg from '../jpeg';
import { sniffJpeg } from '../jpeg/sniff';
import png from '../png';
import tiff from '../tiff';
import { sniffTiff } from '../tiff/sniff';

/**
 * What a metafile's records draw, gathered as a list of shapes, text and pictures for the page: shared by the records
 * of WMF and EMF (gdi.ts) and of EMF+ (emfplus.ts). Everything is placed in the units of the device it was recorded for.
 */

export type Point = [number, number];

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
/** What `inner` does, then what `outer` does. */
export const times = (outer: Matrix, inner: Matrix): Matrix => [
    outer[0] * inner[0] + outer[2] * inner[1],
    outer[1] * inner[0] + outer[3] * inner[1],
    outer[0] * inner[2] + outer[2] * inner[3],
    outer[1] * inner[2] + outer[3] * inner[3],
    outer[0] * inner[4] + outer[2] * inner[5] + outer[4],
    outer[1] * inner[4] + outer[3] * inner[5] + outer[5],
];
export const apply = (m: Matrix, x: number, y: number): Point => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
/** How much bigger a matrix makes lengths, on the whole. */
export const scaleOf = (m: Matrix) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));

/** Things drawn in one picture, at most, and the characters of their paths. */
const MOST_ITEMS = 200_000;
const MOST_PATH = 60_000_000;

const num = (v: number) => (Number.isFinite(v) ? String(Math.round(v * 1000) / 1000) : '0');

/** A path being made, each point put through a matrix on the way in. */
export class Path {
    private parts: string[] = [];
    /** What it spans, in the drawing's units. */
    box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    /** The last point, before the matrix; none before the first move. */
    at: Point | null = null;

    get empty(): boolean {
        return !this.parts.length;
    }

    private put(m: Matrix, x: number, y: number): string {
        const [X, Y] = apply(m, x, y);
        const b = this.box;
        if (X < b[0]) b[0] = X;
        if (Y < b[1]) b[1] = Y;
        if (X > b[2]) b[2] = X;
        if (Y > b[3]) b[3] = Y;
        return `${num(X)} ${num(Y)}`;
    }
    move(m: Matrix, x: number, y: number): this {
        this.parts.push(`M${this.put(m, x, y)}`);
        this.at = [x, y];
        return this;
    }
    line(m: Matrix, x: number, y: number): this {
        if (!this.at) return this.move(m, x, y);
        this.parts.push(`L${this.put(m, x, y)}`);
        this.at = [x, y];
        return this;
    }
    curve(m: Matrix, x1: number, y1: number, x2: number, y2: number, x: number, y: number): this {
        if (!this.at) this.move(m, x1, y1);
        this.parts.push(`C${this.put(m, x1, y1)} ${this.put(m, x2, y2)} ${this.put(m, x, y)}`);
        this.at = [x, y];
        return this;
    }
    close(): this {
        if (this.parts.length) this.parts.push('Z');
        return this;
    }
    /** Lines through points, given as x, y, x, y…; closed or not. */
    poly(m: Matrix, points: ArrayLike<number>, closed: boolean, from = 0, to = points.length): this {
        for (let i = from; i + 1 < to; i += 2) {
            if (i === from) this.move(m, points[i], points[i + 1]);
            else this.line(m, points[i], points[i + 1]);
        }
        return closed && to > from ? this.close() : this;
    }
    rect(m: Matrix, left: number, top: number, right: number, bottom: number): this {
        return this.poly(m, [left, top, right, top, right, bottom, left, bottom], true);
    }
    /** An arc of the ellipse centered at cx, cy, from `start` for `sweep` radians (positive: toward y down). `join` runs a line to its start. */
    arc(m: Matrix, cx: number, cy: number, rx: number, ry: number, start: number, sweep: number, join = false): this {
        const pieces = Math.max(1, Math.ceil(Math.min(Math.abs(sweep), Math.PI * 2) / (Math.PI / 2) - 1e-9));
        const each = Math.max(-Math.PI * 2, Math.min(Math.PI * 2, sweep)) / pieces;
        const k = (4 / 3) * Math.tan(each / 4);
        const x = (a: number) => cx + rx * Math.cos(a);
        const y = (a: number) => cy + ry * Math.sin(a);
        if (join) this.line(m, x(start), y(start));
        else this.move(m, x(start), y(start));
        for (let i = 0; i < pieces; i++) {
            const a = start + i * each;
            const b = a + each;
            this.curve(m, x(a) - k * rx * Math.sin(a), y(a) + k * ry * Math.cos(a), x(b) + k * rx * Math.sin(b), y(b) - k * ry * Math.cos(b), x(b), y(b));
        }
        return this;
    }
    ellipse(m: Matrix, left: number, top: number, right: number, bottom: number): this {
        return this.arc(m, (left + right) / 2, (top + bottom) / 2, (right - left) / 2, (bottom - top) / 2, 0, Math.PI * 2).close();
    }
    /** Puts another path's shapes after this one's. */
    add(p: Path): this {
        this.parts.push(p.toString());
        const [a, b] = [this.box, p.box];
        this.box = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
        return this;
    }
    toString(): string {
        return this.parts.join('');
    }
}

/** A picture as it's drawn: 8-bit RGBA, row by row. */
export interface Picture {
    width: number;
    height: number;
    rgba: Uint8Array;
}

export class Drawing {
    items: DrawingItem[] = [];
    pictures: Picture[] = [];
    clips: DrawingClip[] = [];
    /** What all of it spans. */
    box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    /** Nothing's added for now: what's drawn is also drawn another way. */
    muted = false;
    private pixels = 0;
    /** Items in the drawings inside this one. */
    private inside = 0;
    private characters = 0;
    private missed = new Map<string, number>();
    private full = false;

    add(item: DrawingItem, box?: [number, number, number, number]): boolean {
        if (this.muted) return false;
        if (item.kind === 'shape') this.characters += item.path.length;
        // One inside this is drawn again with every item it's in.
        if (item.kind === 'drawing') this.inside += item.drawing.items.length;
        if (this.items.length + this.inside >= MOST_ITEMS || this.characters > MOST_PATH) {
            this.full = true;
            return false;
        }
        if (box) this.spans(box);
        this.items.push(item);
        return true;
    }

    /** Counts these characters added to a path already in the list. Returns whether there's room. */
    grow(characters: number, box: [number, number, number, number]): boolean {
        this.characters += characters;
        if (this.characters > MOST_PATH) return !(this.full = true);
        this.spans(box);
        return true;
    }

    private spans(box: [number, number, number, number]): void {
        const b = this.box;
        b[0] = Math.min(b[0], box[0]);
        b[1] = Math.min(b[1], box[1]);
        b[2] = Math.max(b[2], box[2]);
        b[3] = Math.max(b[3], box[3]);
    }

    /** Keeps a picture for items to draw: its place in the list, or null when they've come to too much. */
    picture(p: Picture): number | null {
        if (this.muted) return null;
        const before = this.pictures.lastIndexOf(p);
        if (before >= 0) return before;
        this.pixels += p.width * p.height;
        if (this.pixels > MAX_PIXELS) {
            this.full = true;
            return null;
        }
        return this.pictures.push(p) - 1;
    }

    clip(path: Path | string, rule: 'nonzero' | 'evenodd', within?: number): number {
        const d = path.toString();
        this.characters += d.length;
        // An empty path cuts everything away.
        return this.clips.push(within === undefined ? { path: d, rule } : { path: d, rule, within }) - 1;
    }

    /** Something that isn't drawn, or only nearly: said, with how many times, beneath the picture. */
    miss(what: string): void {
        if (this.muted) return;
        this.missed.set(what, (this.missed.get(what) ?? 0) + 1);
    }

    get note(): string | undefined {
        const said = [...this.missed].map(([what, times]) => `${what}${times > 1 ? ` (${plural(times, 'time')})` : ''}`);
        if (this.full) said.push('there’s more in it than is drawn here');
        return said.length ? `Not drawn exactly: ${said.join('; ')}.` : undefined;
    }

    preview(view: [number, number, number, number], width: number, height: number): DrawingPreview | null {
        if (!this.items.length) return null;
        return { kind: 'drawing', view, width, height, items: this.items, pictures: this.pictures, clips: this.clips, note: this.note };
    }
}

/** The natural size of a picture, kept to what a page can show: a wrong header can claim miles. */
export function shownSize(width: number, height: number): [number, number] {
    const most = 4096;
    const least = 1;
    const by = Math.min(1, most / Math.max(width, height, 1));
    return [Math.max(least, Math.round(width * by)), Math.max(least, Math.round(height * by))];
}

/** The picture a reader's preview shows. */
function drawn(preview: Preview | undefined): Picture | null {
    if (preview?.kind === 'picture') return preview;
    if (preview?.kind === 'images' && preview.palette && preview.frames[0]) {
        const { width, height, pixels } = preview.frames[0];
        const rgba = new Uint8Array(width * height * 4);
        for (let i = 0; i < pixels.length; i++) {
            const c = pixels[i] * 3;
            rgba.set([preview.palette[c], preview.palette[c + 1], preview.palette[c + 2], pixels[i] === preview.transparentIndex ? 0 : 255], i * 4);
        }
        return { width, height, rgba };
    }
    if (preview?.kind === 'stack')
        for (const i of preview.items) {
            const p = drawn(i.preview);
            if (p) return p;
        }
    return null;
}

const isPng = (d: Uint8Array) => d[0] === 0x89 && d[1] === 0x50 && d[2] === 0x4e && d[3] === 0x47;

/** A picture file inside a metafile (PNG, JPEG, GIF, TIFF, BMP): what kind it is, by its first bytes. */
export function imageKind(d: Uint8Array): 'png' | 'jpg' | 'gif' | 'tif' | 'bmp' | null {
    return isPng(d) ? 'png' : sniffJpeg(d) ? 'jpg' : sniffGif(d) ? 'gif' : sniffTiff(d) ? 'tif' : d[0] === 0x42 && d[1] === 0x4d ? 'bmp' : null;
}

/** A picture file drawn by the reader for its kind, or null when it can't be. */
export function decodeImage(d: Uint8Array): Picture | null {
    const kind = imageKind(d);
    const reader = kind && { png, jpg: jpeg, gif, tif: tiff, bmp }[kind];
    if (!reader) return null;
    try {
        return drawn(reader.parse(d, { name: null, names: [] }).preview);
    } catch {
        return null;
    }
}

/** Colors by number, as a palette record gives them: red, green, blue. */
export type Palette = [number, number, number][];

/**
 * A bitmap in a record: its header and colors at `at`, its pixels at `bits`. `usage` 1 has 16-bit numbers into the
 * palette where the colors would be. Its alpha is taken only when `alpha` says so, since GDI ignores it otherwise.
 */
export function decodeBitmap(data: Uint8Array, at: number, bits: number, bitsLength: number, usage: number, palette: Palette | null, alpha = false): Picture | { problem: string } {
    const u32 = (p: number) => (p + 4 <= data.length ? (data[p] | (data[p + 1] << 8) | (data[p + 2] << 16) | (data[p + 3] << 24)) >>> 0 : 0);
    const size = u32(at);
    const depth = size === 12 ? data[at + 10] : data[at + 14];
    const compression = size === 12 ? 0 : u32(at + 16);
    // A JPEG or PNG for a printer that takes them.
    if (compression === 4 || compression === 5) return decodeImage(data.subarray(bits, bits + bitsLength)) ?? { problem: 'the picture file in it can’t be read' };
    let from = data;
    let start = at;
    let pixels = bits;
    if (usage === 1 && depth <= 8 && size >= 40) {
        const used = u32(at + 32);
        const count = used && used <= 1 << depth ? used : 1 << depth;
        from = new Uint8Array(size + count * 4 + bitsLength);
        from.set(data.subarray(at, at + size));
        for (let i = 0; i < count; i++) {
            const c = palette?.[data[at + size + i * 2] | (data[at + size + i * 2 + 1] << 8)] ?? [0, 0, 0];
            from.set([c[2], c[1], c[0], 0], size + i * 4);
        }
        from.set(data.subarray(bits, bits + bitsLength), size + count * 4);
        start = 0;
        pixels = size + count * 4;
    }
    if (pixels < start) return { problem: 'its pixels are before its header' };
    const d = decodeDib(from, start, from.length - start, false, pixels - start);
    if ('problem' in d) return d;
    const { rgba } = d;
    if (alpha) {
        // AlphaBlend's pixels are already multiplied by their alpha.
        for (let i = 0; i < rgba.length; i += 4) {
            const a = from.length > pixels && d.info.bits === 32 ? rgba[i + 3] : 255;
            if (a && a < 255) for (let k = 0; k < 3; k++) rgba[i + k] = Math.min(255, Math.round((rgba[i + k] * 255) / a));
        }
    } else if (!d.info.skipped) for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
    return { width: d.info.width, height: d.info.height, rgba };
}

/** A record's bitmap as a .bmp file: its header and colors, then its pixels. */
export function bitmapFile(data: Uint8Array, at: number, header: number, bits: number, bitsLength: number): Uint8Array {
    const dib = new Uint8Array(header + bitsLength);
    dib.set(data.subarray(at, at + header));
    dib.set(data.subarray(bits, bits + bitsLength), header);
    return dibToBmp(dib);
}
