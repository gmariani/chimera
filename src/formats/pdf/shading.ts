import type { DrawingPaint, Matrix } from '../../core/types';
import { cssColor, readSpace, type Space } from './colors';
import type { Resolver } from './file';
import { readFunction, worker, type PdfFunction } from './functions';
import { Dict, Stream, type Value } from './syntax';

/**
 * Shadings (ISO 32000-1 section 8.7.4.5): colors that change from place to place. Along a line (2) and between two
 * circles (3) they're gradients, which a canvas has too. The others are worked out here, pixel by pixel: colors by a
 * function of the place (1), triangles with a color at each corner (4 and 5), and patches with curved sides (6 and 7).
 */
export interface Shading {
    kind: number;
    space: Space;
    dict: Dict;
    stream: Stream | null;
    fn: PdfFunction | null;
    /** What's around it, when it's a pattern. */
    background: string | null;
    box: number[] | null;
}

/** Colors sampled along a gradient, and a picture's longer side. */
const STOPS = 48;
const MOST_SIDE = 700;
/** What a pixel counts as, of the work a page may take. */
const PIXEL_WORK = 4;

export function readShading(r: Resolver, v: Value | undefined, resources: Dict | null): Shading | null {
    const value = r.get(v);
    const dict = value instanceof Stream ? value.dict : value instanceof Dict ? value : null;
    const space = dict && readSpace(r, dict.get('ColorSpace'), resources);
    if (!dict || !space || space.pattern) return null;
    const numbers = (key: string) => (dict.has(key) ? r.array(dict.get(key)).map((x) => r.number(x) ?? 0) : null);
    const background = numbers('Background');
    const box = numbers('BBox');
    return {
        kind: r.number(dict.get('ShadingType')) ?? 0,
        space,
        dict,
        stream: value instanceof Stream ? value : null,
        fn: dict.has('Function') ? readFunction(r, dict.get('Function')) : null,
        background: background ? cssColor(space, background) : null,
        box: box?.length === 4 ? box : null,
    };
}

/** An axial or radial shading as a gradient, its points placed by `matrix`; null for the other kinds. */
export function gradientOf(r: Resolver, s: Shading, matrix: Matrix): DrawingPaint | null {
    if ((s.kind !== 2 && s.kind !== 3) || !s.fn) return null;
    const numbers = (key: string) => r.array(s.dict.get(key)).map((x) => r.number(x) ?? 0);
    const at = numbers('Coords');
    const [from = 0, to = 1] = numbers('Domain');
    const [before = false, after = false] = r.array(s.dict.get('Extend')).map((x) => r.get(x) === true);
    if (at.length < (s.kind === 2 ? 4 : 6)) return null;
    const stops: [number, string][] = [];
    // Where it doesn't go on past its ends, it's see-through there.
    if (!before) stops.push([0, 'transparent']);
    for (let i = 0; i <= STOPS; i++) stops.push([i / STOPS, cssColor(s.space, s.fn([from + (i / STOPS) * (to - from)]))]);
    if (!after) stops.push([1, 'transparent']);
    // A canvas has the later circles go on past the end where it's see-through, over the ones before: right only when one circle is in the other.
    if (s.kind === 3 && !after && Math.hypot(at[3] - at[0], at[4] - at[1]) > Math.abs(at[5] - at[2])) return null;
    if (s.kind === 2) return { kind: 'gradient', shape: 'linear', from: [at[0], at[1]], to: [at[2], at[3]], stops, matrix };
    return { kind: 'gradient', shape: 'radial', from: [at[0], at[1]], to: [at[3], at[4]], radii: [Math.max(0, at[2]), Math.max(0, at[5])], stops, matrix };
}

/** Any other shading as a picture of `box` (left, top, right, bottom, where `matrix` puts the shading), and how many of its pixels go to a unit. */
export function shadingPicture(r: Resolver, s: Shading, matrix: Matrix, box: number[]): { width: number; height: number; rgba: Uint8Array } | null {
    const [left, top, right, bottom] = box;
    const [w, h] = [right - left, bottom - top];
    if (!(w > 0) || !(h > 0)) return null;
    const scale = Math.min(2, MOST_SIDE / Math.max(w, h));
    const width = Math.max(1, Math.ceil(w * scale));
    const height = Math.max(1, Math.ceil(h * scale));
    const rgba = new Uint8Array(width * height * 4);
    const [sx, sy] = [width / w, height / h];
    const m: Matrix = [matrix[0] * sx, matrix[1] * sy, matrix[2] * sx, matrix[3] * sy, (matrix[4] - left) * sx, (matrix[5] - top) * sy];
    const work = worker(r);
    if (s.kind === 1 || s.kind === 3) work(width * height * PIXEL_WORK);
    if (s.kind === 1) return byPlace(r, s, m, width, height, rgba) ? { width, height, rgba } : null;
    if (s.kind === 3) return byCircles(r, s, m, width, height, rgba) ? { width, height, rgba } : null;
    if (s.kind < 4 || s.kind > 7 || !s.stream) return null;
    mesh(r, s, s.stream, m, new Triangles(width, height, rgba, work));
    return { width, height, rgba };
}

/** Between two circles: each place has the color of the last circle through it, of all those from the one to the other. */
function byCircles(r: Resolver, s: Shading, m: Matrix, width: number, height: number, rgba: Uint8Array): boolean {
    const numbers = (key: string) => r.array(s.dict.get(key)).map((x) => r.number(x) ?? 0);
    const [x0, y0, r0, x1, y1, r1] = numbers('Coords');
    const [from = 0, to = 1] = numbers('Domain');
    const [before = false, after = false] = r.array(s.dict.get('Extend')).map((x) => r.get(x) === true);
    const d = m[0] * m[3] - m[1] * m[2];
    if (!s.fn || !d || !Number.isFinite(1 / d) || !Number.isFinite(r1)) return false;
    const colors = new Uint8Array(256 * 3);
    for (let i = 0; i < 256; i++) s.space.rgb(s.fn([from + (i / 255) * (to - from)]), colors, i * 3);
    const [dx, dy, dr] = [x1 - x0, y1 - y0, r1 - r0];
    const a = dx * dx + dy * dy - dr * dr;
    for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
            const [px, py] = [x + 0.5 - m[4], y + 0.5 - m[5]];
            const u = (m[3] * px - m[2] * py) / d - x0;
            const v = (m[0] * py - m[1] * px) / d - y0;
            // Where the circle with its center and radius that far along passes: |p - t(c1 - c0)| = r0 + t(r1 - r0).
            const b = u * dx + v * dy + r0 * dr;
            const c = u * u + v * v - r0 * r0;
            const root = Math.sqrt(b * b - a * c);
            const all = Math.abs(a) < 1e-9 ? [c / (2 * b)] : [Math.max((b + root) / a, (b - root) / a), Math.min((b + root) / a, (b - root) / a)];
            const t = all.find((t) => r0 + t * dr >= 0 && (t >= 0 || before) && (t <= 1 || after));
            if (t === undefined) continue;
            const from = Math.round(Math.max(0, Math.min(1, t)) * 255) * 3;
            const at = (y * width + x) * 4;
            rgba.set(colors.subarray(from, from + 3), at);
            rgba[at + 3] = 255;
        }
    return true;
}

function byPlace(r: Resolver, s: Shading, m: Matrix, width: number, height: number, rgba: Uint8Array): boolean {
    if (!s.fn) return false;
    const numbers = (key: string) => r.array(s.dict.get(key)).map((x) => r.number(x) ?? 0);
    const domain = numbers('Domain');
    const [x0, x1, y0, y1] = domain.length === 4 ? domain : [0, 1, 0, 1];
    const own = numbers('Matrix');
    const o = own.length === 6 ? own : [1, 0, 0, 1, 0, 0];
    const t = [m[0] * o[0] + m[2] * o[1], m[1] * o[0] + m[3] * o[1], m[0] * o[2] + m[2] * o[3], m[1] * o[2] + m[3] * o[3], m[0] * o[4] + m[2] * o[5] + m[4], m[1] * o[4] + m[3] * o[5] + m[5]];
    const d = t[0] * t[3] - t[1] * t[2];
    if (!d || !Number.isFinite(1 / d)) return false;
    for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
            const [px, py] = [x + 0.5 - t[4], y + 0.5 - t[5]];
            const u = (t[3] * px - t[2] * py) / d;
            const v = (t[0] * py - t[1] * px) / d;
            if (u < x0 || u > x1 || v < y0 || v > y1) continue;
            const at = (y * width + x) * 4;
            s.space.rgb(s.fn([u, v]), rgba, at);
            rgba[at + 3] = 255;
        }
    return true;
}

interface Corner {
    x: number;
    y: number;
    color: number[];
}

class Triangles {
    constructor(
        readonly width: number,
        readonly height: number,
        readonly rgba: Uint8Array,
        readonly work: (work: number) => void
    ) {}

    /** Fills the pixels whose middles are in it, their colors between its corners'. */
    fill(a: Corner, b: Corner, c: Corner): void {
        this.work(PIXEL_WORK * 4);
        const { width, height, rgba } = this;
        const area = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
        if (!area || !Number.isFinite(area)) return;
        const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x, c.x)));
        const x1 = Math.min(width - 1, Math.ceil(Math.max(a.x, b.x, c.x)));
        const y0 = Math.max(0, Math.floor(Math.min(a.y, b.y, c.y)));
        const y1 = Math.min(height - 1, Math.ceil(Math.max(a.y, b.y, c.y)));
        if (x1 < x0 || y1 < y0) return;
        this.work((x1 - x0 + 1) * (y1 - y0 + 1) * PIXEL_WORK);
        // A hair past each side, so no line of the page shows between neighbors.
        const e = -1e-6;
        for (let y = y0; y <= y1; y++)
            for (let x = x0; x <= x1; x++) {
                const [px, py] = [x + 0.5, y + 0.5];
                const wa = ((b.x - px) * (c.y - py) - (c.x - px) * (b.y - py)) / area;
                const wb = ((c.x - px) * (a.y - py) - (a.x - px) * (c.y - py)) / area;
                const wc = 1 - wa - wb;
                if (wa < e || wb < e || wc < e) continue;
                const at = (y * width + x) * 4;
                for (let k = 0; k < 3; k++) rgba[at + k] = wa * a.color[k] + wb * b.color[k] + wc * c.color[k];
                rgba[at + 3] = 255;
            }
    }
}

/** The points and colors of a mesh are packed in bits, each value between the two its /Decode gives. */
function mesh(r: Resolver, s: Shading, stream: Stream, m: Matrix, out: Triangles): void {
    const data = r.decode(stream, 1 << 26).data;
    const number = (key: string) => r.number(s.dict.get(key)) ?? 0;
    const decode = r.array(s.dict.get('Decode')).map((x) => r.number(x) ?? 0);
    const [placeBits, colorBits, flagBits] = [number('BitsPerCoordinate'), number('BitsPerComponent'), s.kind === 5 ? 0 : number('BitsPerFlag')];
    const colors = s.fn ? 1 : s.space.components;
    if (placeBits < 1 || placeBits > 32 || colorBits < 1 || colorBits > 16 || flagBits < 0 || flagBits > 8 || decode.length < 4 + colors * 2) return;
    let pos = 0;
    const total = data.length * 8;
    const bits = (count: number) => {
        let v = 0;
        for (let left = count; left > 0;) {
            const room = 8 - (pos & 7);
            const take = Math.min(room, left);
            v = v * 2 ** take + (((data[pos >> 3] ?? 0) >> (room - take)) & ((1 << take) - 1));
            pos += take;
            left -= take;
        }
        return v;
    };
    const between = (v: number, count: number, i: number) => decode[2 * i] + (v / (2 ** count - 1)) * (decode[2 * i + 1] - decode[2 * i]);
    const point = (): [number, number] => {
        const x = between(bits(placeBits), placeBits, 0);
        const y = between(bits(placeBits), placeBits, 1);
        return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
    };
    const rgb = new Uint8Array(3);
    const color = () => {
        const samples = Array.from({ length: colors }, (_, i) => between(bits(colorBits), colorBits, 2 + i));
        s.space.rgb(s.fn ? s.fn(samples) : samples, rgb, 0);
        return [rgb[0], rgb[1], rgb[2]];
    };
    const align = () => (pos = Math.ceil(pos / 8) * 8);

    if (s.kind === 4) {
        let [a, b, c]: (Corner | null)[] = [null, null, null];
        const corner = (): Corner => {
            const [x, y] = point();
            const made = { x, y, color: color() };
            align();
            return made;
        };
        const size = flagBits + 2 * placeBits + colors * colorBits;
        while (pos + size <= total) {
            const flag = bits(flagBits) & 3;
            const next = corner();
            if (flag === 0 || !a || !b || !c) {
                a = next;
                bits(flagBits);
                b = corner();
                bits(flagBits);
                c = corner();
            } else {
                // It shares a side with the one before: its last two corners, or its first and last.
                [a, b, c] = [flag === 1 ? b : a, c, next];
            }
            if (pos > total + 7) return;
            out.fill(a, b, c);
        }
    } else if (s.kind === 5) {
        const across = number('VerticesPerRow');
        const size = across * (2 * placeBits + colors * colorBits);
        if (!Number.isSafeInteger(across) || across < 2) return;
        let last: Corner[] | null = null;
        while (pos + size <= total) {
            const row = Array.from({ length: across }, (): Corner => {
                const [x, y] = point();
                const made = { x, y, color: color() };
                align();
                return made;
            });
            if (last)
                for (let i = 0; i + 1 < across; i++) {
                    out.fill(last[i], last[i + 1], row[i]);
                    out.fill(last[i + 1], row[i], row[i + 1]);
                }
            last = row;
        }
    } else patches(s.kind === 7 ? 16 : 12, { bits, point, color, align, more: (points, tints) => pos + points * 2 * placeBits + tints * colors * colorBits <= total, flagBits }, out);
}

interface PatchReader {
    bits(count: number): number;
    point(): [number, number];
    color(): number[];
    align(): void;
    more(points: number, colors: number): boolean;
    flagBits: number;
}

/** Where the stream's points go in a patch's 4 by 4: round its edge, then (a tensor patch's) inside it. */
const PLACES = [[0, 0], [0, 1], [0, 2], [0, 3], [1, 3], [2, 3], [3, 3], [3, 2], [3, 1], [3, 0], [2, 0], [1, 0], [1, 1], [1, 2], [2, 2], [2, 1]]; // prettier-ignore

/** Coons and tensor-product patches (section 8.7.4.5.7 and 8): a sheet of rubber with curved sides, a color at each corner. */
function patches(count: number, read: PatchReader, out: Triangles): void {
    let points: [number, number][] = [];
    let colors: number[][] = [];
    for (;;) {
        if (!read.more(0, 0)) return;
        const flag = read.bits(read.flagBits) & 3;
        if (flag && points.length) {
            // One side of the patch before is its first: four points and two colors aren't given again.
            const k = flag * 3;
            points = [points[k], points[k + 1], points[k + 2], points[(k + 3) % 12]];
            colors = [colors[flag], colors[(flag + 1) % 4]];
            if (!read.more(count - 4, 2)) return;
        } else {
            points = [];
            colors = [];
            if (!read.more(count, 4)) return;
        }
        while (points.length < count) points.push(read.point());
        while (colors.length < 4) colors.push(read.color());
        read.align();
        const p: [number, number][][] = Array.from({ length: 4 }, () => new Array<[number, number]>(4));
        points.forEach((q, i) => (p[PLACES[i][0]][PLACES[i][1]] = q));
        if (count === 12) {
            // A Coons patch is a tensor one whose inner points follow from its sides.
            const inner = (f: (a: number, b: number) => number): [number, number] => [f(0, 0), f(1, 0)];
            const at = (i: number, j: number, k: number) => p[i][j][k];
            const made = (a: number[][], w: number[]) => inner((k) => a.reduce((sum, [i, j], n) => sum + w[n] * at(i, j, k), 0) / 9);
            const w = [-4, 6, 6, -2, -2, 3, 3, -1];
            p[1][1] = made([[0, 0], [0, 1], [1, 0], [0, 3], [3, 0], [3, 1], [1, 3], [3, 3]], w); // prettier-ignore
            p[1][2] = made([[0, 3], [0, 2], [1, 3], [0, 0], [3, 3], [3, 2], [1, 0], [3, 0]], w); // prettier-ignore
            p[2][1] = made([[3, 0], [3, 1], [2, 0], [3, 3], [0, 0], [0, 1], [2, 3], [0, 3]], w); // prettier-ignore
            p[2][2] = made([[3, 3], [3, 2], [2, 3], [3, 0], [0, 3], [0, 2], [2, 0], [0, 0]], w); // prettier-ignore
        }
        const xs = points.map((q) => q[0]);
        const ys = points.map((q) => q[1]);
        const size = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
        const steps = Math.max(2, Math.min(24, Math.ceil(size / 12) || 2));
        const curve = (t: number) => [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
        let last: Corner[] = [];
        for (let i = 0; i <= steps; i++) {
            const u = curve(i / steps);
            const row: Corner[] = [];
            for (let j = 0; j <= steps; j++) {
                const v = curve(j / steps);
                let [x, y] = [0, 0];
                for (let a = 0; a < 4; a++)
                    for (let b = 0; b < 4; b++) {
                        x += u[a] * v[b] * p[a][b][0];
                        y += u[a] * v[b] * p[a][b][1];
                    }
                const [s, t] = [i / steps, j / steps];
                // The corners' colors in the order the points go round: (0,0), (0,3), (3,3), (3,0).
                row.push({ x, y, color: [0, 1, 2].map((k) => (1 - s) * ((1 - t) * colors[0][k] + t * colors[1][k]) + s * ((1 - t) * colors[3][k] + t * colors[2][k])) });
            }
            if (i)
                for (let j = 0; j < steps; j++) {
                    out.fill(last[j], last[j + 1], row[j]);
                    out.fill(last[j + 1], row[j], row[j + 1]);
                }
            last = row;
        }
    }
}
