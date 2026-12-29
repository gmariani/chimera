import { bytesLabel, field } from '../../core/bytes';
import { Budget, cutAt, FieldReader, glimpse, h, n, notBrokenDown, plural, quoted, textOf, wideText, type BitPart } from '../../core/field-reader';
import type { DrawingPaint, DrawingPreview, Entry, Field, FormatParser, Matrix, Parsed } from '../../core/types';
import { apply, bitmapFile, decodeBitmap, Drawing, Path, shownSize, times, type Picture, type Point } from './drawing';
import { Plus } from './emfplus';
import { css, Gdi, solid, stockObject, type Brush, type GdiObject, type Pen, type Region } from './gdi';
import { BACKGROUND, COLOR_USE, FILL_MODE, FLOOD, HATCHES, LAYOUT, MAP_MODE, PEN_LINES, ROP2_NAMES, ropText, STRETCH } from './names';
import { boxText, brushStyle, capOf, dibText, dibTop, fontParts, fontText, hatch, joinOf, penStyle, pointL, pointList, rectL, restOf, textAlign } from './parts';
import { explain } from './notes';
import { sniffEmf } from './sniff';
import { symbolText } from './symbols';
import wmf, { decodeText, describeObject, ESCAPES, fromTop, keepBitmap, paletteColors } from './wmf';

/**
 * Enhanced metafiles (.emf), Windows NT 3.1 and 95 on: a picture kept as the drawing calls that make it, as in a WMF but
 * with 32-bit numbers, paths, curves and transforms, and a header that says how big the picture is. Windows keeps a
 * print job this way on its way to the printer, and Office keeps pictures and charts so in documents. Every record is a
 * type, a size in bytes and its data, a multiple of 4 bytes in all; the first is the header, the last says it's the end.
 *
 * Follows [MS-EMF] (v20240423, https://learn.microsoft.com/openspecs/windows_protocols/ms-emf), whose names are the terms
 * here. A comment record can hold EMF+: the same picture as GDI+ draws it, or the only one there is (emfplus.ts).
 *
 * Many real files break the spec in small ways that every program shrugs off, accepted quietly here: bounds that are
 * backward or empty, handles counted one off, a size in the last record that's 0.
 */

/** What one record's reader is given. */
interface Context {
    r: FieldReader;
    /** Where the record starts and ends. */
    start: number;
    end: number;
    gdi: Gdi;
    plus: Plus;
    file: File;
    /** What it does to the picture, once it's known to be whole. */
    play(what: () => void): void;
}
interface File {
    problems: string[];
    entries: Entry[];
    texts: string[];
    /** Records that point outside themselves. */
    outside: number;
    /** Fields counted already, inside the record being read. */
    counted: number;
}
interface Kind {
    name: string;
    term: string;
    note: string;
    /** Notes its parts and says what it does, in a few words. */
    read?(c: Context): string | void;
}

type Box = [number, number, number, number];
const sizeText = (w: number, hgt: number) => `${n(w)} × ${n(hgt)}`;
const place = (x: number, y: number) => `${n(x)}, ${n(y)}`;
const bounds = (r: FieldReader) =>
    rectL(r, 'Bounds', 'Bounds', 'What it draws on, in the device’s pixels: enough to know whether it needs drawing again. Backward or empty when nobody worked it out.');
const extra = 'Bytes past what this record needs. Nothing reads them.';

/** A part of a record found by an offset. */
interface Part {
    at: number;
    length: number;
    read(): void;
}
/** Reads the parts a record's offsets point to, in the order they're in, noting what's between them. One outside the record isn't read. */
function parts({ r, end, file }: Context, list: Part[]): boolean {
    let whole = true;
    for (const p of list.filter((p) => p.length > 0).sort((a, b) => a.at - b.at)) {
        if (p.at < r.at || p.at + p.length > end) {
            whole = false;
            continue;
        }
        if (p.at > r.at) r.bytes('Unused', 'UndefinedSpace', p.at - r.at, 'Room between the parts. Nothing reads it.');
        p.read();
        if (r.at < p.at + p.length) restOf(r, p.at + p.length, 'Extra bytes', extra);
        r.at = p.at + p.length;
    }
    if (!whole) file.outside++;
    return whole;
}

/** A matrix of floats, as Windows writes them. */
export function xform(r: FieldReader, name: string, term: string | undefined, note: string): Matrix {
    const at = r.at;
    const m = [0, 1, 2, 3, 4, 5].map((i) => r.f32At(at + i * 4)) as Matrix;
    r.group(
        name,
        term,
        () => {
            r.f32('Across, from x', 'M11', { note: 'What x is multiplied by for the new x: the scale across, when nothing’s turned.' });
            r.f32('Down, from x', 'M12', { note: 'What x adds to the new y: 0 when nothing’s turned or slanted.' });
            r.f32('Across, from y', 'M21', { note: 'What y adds to the new x: 0 when nothing’s turned or slanted.' });
            r.f32('Down, from y', 'M22', { note: 'What y is multiplied by for the new y: the scale down.' });
            r.f32('Move across', 'Dx');
            r.f32('Move down', 'Dy');
            return matrixText(m);
        },
        note
    );
    return m;
}
const short = (v: number) => (Number.isFinite(v) ? v.toLocaleString('en-US', { maximumFractionDigits: 3 }) : 'not a number');
/** What a matrix does, in words. */
export function matrixText([a, b, c, d, e, f]: Matrix): string {
    if (a === 1 && !b && !c && d === 1 && !e && !f) return 'Changes nothing';
    const says: string[] = [];
    if (!b && !c) {
        if (a !== 1 || d !== 1) says.push(a === d ? `scale ${short(a)}` : `scale ${short(a)} across, ${short(d)} down`);
    } else {
        const turn = (Math.atan2(b, a) * 180) / Math.PI;
        says.push(Math.abs(a * c + b * d) < 1e-3 * (a * a + b * b) ? `turn ${short(turn)}°, scale ${short(Math.hypot(a, b))}` : `slant or turn (${[a, b, c, d].map(short).join(', ')})`);
    }
    if (e || f) says.push(`move ${short(e)}, ${short(f)}`);
    const s = says.join(', ');
    return s.charAt(0).toUpperCase() + s.slice(1);
}

/** A record with one number that sets something. */
function setting(name: string, term: string, note: string, part: string, partTerm: string, words: Record<number, string>, set: (g: Gdi, v: number) => void): Kind {
    return {
        name,
        term,
        note,
        read({ r, gdi, play }) {
            const v = r.pick(part, partTerm, 4, words);
            play(() => set(gdi, v));
            return words[v] ?? `Unknown (${v})`;
        },
    };
}
const pair = (name: string, term: string, note: string, size: boolean, set: (g: Gdi, x: number, y: number) => void): Kind => ({
    name,
    term,
    note,
    read({ r, gdi, play }) {
        const v = size ? pointL(r, 'Size', 'Extent', undefined, true) : pointL(r, 'Point', 'Origin');
        play(() => set(gdi, ...v));
        return size ? sizeText(...v) : place(...v);
    },
});
const plain = (name: string, term: string, note: string, act: (g: Gdi) => void): Kind => ({ name, term, note, read: ({ gdi, play }) => play(() => act(gdi)) });
const bounded = (name: string, term: string, note: string, act: (g: Gdi) => void): Kind => ({
    name,
    term,
    note,
    read({ r, gdi, play }) {
        bounds(r);
        play(() => act(gdi));
    },
});
const boxed = (name: string, term: string, note: string, partTerm: string, act: (g: Gdi, b: Box) => void): Kind => ({
    name,
    term,
    note,
    read({ r, gdi, play }) {
        const b = rectL(r, 'Box', partTerm);
        play(() => act(gdi, b));
        return boxText(b);
    },
});
const colored = (name: string, term: string, note: string, set: (g: Gdi, color: string) => void): Kind => ({
    name,
    term,
    note,
    read({ r, gdi, play }) {
        const ref = r.u32At(r.at);
        const color = r.color('Color', 'Color');
        play(() => set(gdi, gdi.color(ref)));
        return color;
    },
});
const arc = (kind: 'arc' | 'arcTo' | 'chord' | 'pie', name: string, term: string, note: string): Kind => ({
    name,
    term,
    note,
    read({ r, gdi, play }) {
        const b = rectL(r, 'Box', 'Box', 'The rectangle its ellipse fits.');
        const from = pointL(r, 'Start', 'Start', 'A point in the direction, from the ellipse’s middle, where the arc starts.');
        const to = pointL(r, 'End', 'End', 'A point in the direction where it ends.');
        play(() => gdi.arc(b, from, to, kind));
        return `In ${boxText(b)}`;
    },
});

/** The records that are a count of points, then the points. */
function points(name: string, term: string, note: string, size: 2 | 4, draw: (g: Gdi, p: number[]) => void): Kind {
    return {
        name,
        term,
        note,
        read({ r, end, gdi, play }) {
            bounds(r);
            const count = r.u32('Number of points', 'Count');
            const p = pointList(r, count, size, end);
            play(() => draw(gdi, p));
            return plural(count, 'point');
        },
    };
}
const curves = (g: Gdi, p: number[]) => {
    if (p.length >= 8)
        g.draw((path, m) => {
            path.move(m, p[0], p[1]);
            g.curves(path, m, p, 2);
        }, false);
};
/** Several shapes in one record: how many points each has, then all of them. */
function shapes(name: string, term: string, note: string, size: 2 | 4, closed: boolean): Kind {
    return {
        name,
        term,
        note,
        read({ r, end, gdi, play }) {
            bounds(r);
            const many = r.u32(closed ? 'Number of polygons' : 'Number of lines', closed ? 'NumberOfPolygons' : 'NumberOfPolylines');
            const count = r.u32('Points in all', 'Count');
            const most = Math.min(many, Math.max(0, (end - r.at) >> 2));
            const counts = Array.from({ length: most }, (_, i) => r.u32At(r.at + i * 4));
            if (most)
                r.push(field('Points in each', r.at + r.shift, most * 4, glimpse(counts.slice(0, 50).join(', ')), 'How many points each has.', closed ? 'PolygonPointCount' : 'PolylinePointCount'));
            r.at += most * 4;
            const p = pointList(r, count, size, end);
            play(() =>
                gdi.draw((path, m) => {
                    let at = 0;
                    for (const c of counts) {
                        if (at >= p.length) break;
                        path.poly(m, p, closed, at, Math.min(p.length, at + c * 2));
                        at += c * 2;
                    }
                }, closed)
            );
            return `${plural(many, closed ? 'polygon' : 'line')}, ${plural(count, 'point')}`;
        },
    };
}
/** Lines and curves mixed: a kind for every point. */
function polyDraw(term: string, size: 2 | 4): Kind {
    return {
        name: 'Lines and curves',
        term,
        note: 'Lines, curves and moves in one record: a byte for each point says which it is.',
        read({ r, end, gdi, play }) {
            bounds(r);
            const count = r.u32('Number of points', 'Count');
            const p = pointList(r, count, size, end);
            const kinds = r.data.subarray(r.at, Math.min(end, r.at + p.length / 2));
            r.bytes('Kinds', 'abTypes', kinds.length, 'A byte for each point: 2 is a line to it, 4 one of a curve’s three, 6 a move; 1 more closes the shape after it.');
            play(() => {
                gdi.draw((path, m) => {
                    let start: Point = gdi.s.at;
                    if (!path.at && kinds[0] !== 6) path.move(m, ...start);
                    for (let i = 0; i < kinds.length; i++) {
                        const [x, y] = [p[i * 2], p[i * 2 + 1]];
                        const kind = kinds[i] & 6;
                        if (kind === 6) path.move(m, ...(start = [x, y]));
                        else if (kind === 2) path.line(m, x, y);
                        else if (kind === 4 && i + 2 < kinds.length) {
                            path.curve(m, x, y, p[i * 2 + 2], p[i * 2 + 3], p[i * 2 + 4], p[i * 2 + 5]);
                            i += 2;
                        }
                        if (kinds[i] & 1) {
                            path.close();
                            path.at = start;
                        }
                    }
                }, false);
                if (p.length) gdi.s.at = [p[p.length - 2], p[p.length - 1]];
            });
            return plural(count, 'point');
        },
    };
}

/** A region: a header, then its rectangles. */
function region(r: FieldReader, end: number, size: number): Region['rects'] {
    const to = Math.min(end, r.at + size);
    const rects: Region['rects'] = [];
    if (to - r.at < 32) {
        restOf(r, to, 'Region', 'Too short to be one.');
        return rects;
    }
    r.group('Region', 'RgnData', () => {
        r.u32('Header’s size', 'Size', { show: bytesLabel });
        r.u32('Kind', 'Type', { note: 'Always 1: rectangles.' });
        const count = r.u32('Rectangles', 'CountRects');
        r.u32('Rectangles’ size', 'RgnSize', { show: bytesLabel });
        rectL(r, 'Bounds', 'Bounds');
        const most = Math.min(count, Math.floor((to - r.at) / 16));
        for (let i = 0; i < most; i++) {
            if (i < 1000) rects.push(rectL(r, `Rectangle ${i + 1}`, 'RectL'));
            else rects.push([0, 4, 8, 12].map((o) => r.i32At(r.at + (i - 1000) * 16 + o)) as Box);
        }
        if (most > 1000) r.bytes('More rectangles', undefined, (most - 1000) * 16, 'Not listed one by one.');
        if (r.at < to) restOf(r, to, 'Extra bytes', extra);
        return plural(rects.length, 'rectangle');
    });
    return rects;
}
const regionRecord = (name: string, term: string, note: string, brush: boolean, frame: boolean, act: (g: Gdi, rects: Region['rects'], brush: Brush | undefined, size: Point) => void): Kind => ({
    name,
    term,
    note,
    read({ r, end, gdi, play }) {
        bounds(r);
        const size = r.u32('Region’s size', 'RgnDataSize', { show: bytesLabel });
        const i = brush ? objectNumber(r, 'Brush', 'ihBrush') : 0;
        const w = frame ? r.i32('Edge’s width', 'Width') : 0;
        const hgt = frame ? r.i32('Edge’s height', 'Height') : 0;
        const rects = region(r, end, size);
        play(() => {
            const b = objectAt(gdi, i);
            act(gdi, rects, b?.kind === 'brush' ? b : undefined, [w, hgt]);
        });
        return plural(rects.length, 'rectangle');
    },
});

const STOCK_NAMES: Record<number, string> = {
    0: 'White brush',
    1: 'Light gray brush',
    2: 'Gray brush',
    3: 'Dark gray brush',
    4: 'Black brush',
    5: 'Hollow brush',
    6: 'White pen',
    7: 'Black pen',
    8: 'No pen',
    10: 'OEM fixed font',
    11: 'Fixed font',
    12: 'Proportional font',
    13: 'System font',
    14: 'Device’s default font',
    15: 'Default palette',
    16: 'System fixed font',
    17: 'Default font for windows',
    18: 'The device’s brush',
    19: 'The device’s pen',
};
const objectText = (v: number) => (v >= 0x80000000 ? `Windows’ own: ${(STOCK_NAMES[v & 0x7fffffff] ?? 'unknown').toLowerCase()}` : `Object ${n(v)}`);
const objectNumber = (r: FieldReader, name: string, term: string, made = false) =>
    r.u32(name, term, {
        note: made ? 'The number later records name it by.' : 'By the number it was given when it was made; with the top bit set, one Windows always has.',
        show: objectText,
    });
const objectAt = (gdi: Gdi, i: number): GdiObject | undefined => (i >= 0x80000000 ? stockObject(i) : gdi.objects.get(i));

/** A record that makes an object, with its number given. */
const maker = (name: string, term: string, note: string, part: string, read: (c: Context) => { says: string; make: () => GdiObject }): Kind => ({
    name,
    term,
    note,
    read(c) {
        const i = objectNumber(c.r, 'Number', part, true);
        const { says, make } = read(c);
        // Number 0 is the metafile itself.
        c.play(() => i && i < 0x10000 && c.gdi.objects.set(i, make()));
        return `Object ${n(i)}: ${says}`;
    },
});

// Bitmaps.

/** Where a bitmap in a record is: its header and its pixels, each by an offset from the record's start and a size. */
interface Where {
    header: number;
    headerSize: number;
    bits: number;
    bitsSize: number;
}
function where(c: Context, suffix = 'Src'): Where {
    const { r, start } = c;
    const from = 'From the start of the record; 0 when there’s none.';
    return {
        header: start + r.u32('Bitmap’s header is at', `offBmi${suffix}`, { note: from }),
        headerSize: r.u32('Header’s size', `cbBmi${suffix}`, { note: 'With its colors.', show: bytesLabel }),
        bits: start + r.u32('Pixels are at', `offBits${suffix}`, { note: from }),
        bitsSize: r.u32('Pixels’ size', `cbBits${suffix}`, { show: bytesLabel }),
    };
}
/** The parts of a bitmap, and how to draw it. */
function bitmap(
    c: Context,
    w: Where,
    usage: number,
    name = 'Bitmap',
    term = 'BmiSrc',
    bitsTerm = 'BitsSrc'
): { list: Part[]; draw: (alpha?: boolean) => Picture | null; topDown: boolean; says: string } {
    const { r, end, gdi, file } = c;
    const ok = w.headerSize >= 12 && w.header + w.headerSize <= end && w.bits + w.bitsSize <= end;
    return {
        list: [
            {
                at: w.header,
                length: w.headerSize,
                read: () => {
                    const at = r.at;
                    r.group(name, term, () => {
                        dibTop(r, at + w.headerSize, usage);
                        restOf(r, at + w.headerSize, 'Extra bytes', extra);
                        return dibText(r, at);
                    });
                },
            },
            { at: w.bits, length: w.bitsSize, read: () => r.bytes('Pixels', bitsTerm, w.bitsSize, 'Row by row, the bottom row first unless the bitmap’s height is negative.') },
        ],
        draw: (alpha) => {
            if (!ok) return null;
            const p = decodeBitmap(r.data.subarray(0, w.bits + w.bitsSize), w.header, w.bits, w.bitsSize, usage, gdi.s.palette, alpha);
            if (usage !== 1) keepBitmap(file, bitmapFile(r.data, w.header, w.headerSize, w.bits, w.bitsSize), w.header);
            if ('problem' in p) {
                gdi.out.miss(`a bitmap (${p.problem})`);
                return null;
            }
            return p;
        },
        topDown: ok && r.u32At(w.header) !== 12 && r.i32At(w.header + 8) < 0,
        says: ok ? dibText(r, w.header) : 'no bitmap',
    };
}
const rop = (r: FieldReader, term = 'BitBltRasterOperation') => r.u32('Operation', term, { note: 'How it’s mixed with what’s there already.', show: ropText, hex: true });
const usageOf = (r: FieldReader, term = 'UsageSrc') => r.pick('Colors are', term, 4, COLOR_USE);

/** The records that copy a bitmap from a memory device: where to, how it's mixed, where from. */
function blt(name: string, term: string, note: string, kind: 'blt' | 'stretch' | 'mask' | 'slanted' | 'alpha' | 'keyed'): Kind {
    return {
        name,
        term,
        note,
        read(c) {
            const { r, gdi, play } = c;
            bounds(r);
            let corners: Point[] = [];
            let dest: Box = [0, 0, 0, 0];
            if (kind === 'slanted') {
                r.group('Corners', 'aptlDest', () => {
                    corners = [pointL(r, 'Top left', 'PointL'), pointL(r, 'Top right', 'PointL'), pointL(r, 'Bottom left', 'PointL')];
                }, 'Where three of its corners go; the fourth follows.'); // prettier-ignore
            } else dest = [r.i32('X', 'xDest'), r.i32('Y', 'yDest'), r.i32('Width', 'cxDest'), r.i32('Height', 'cyDest')];
            let operation = 0xcc0020;
            let opacity = 1;
            let own = false;
            let key = 0;
            let outside = 0xaa;
            if (kind === 'alpha') {
                r.group('Blending', 'BLENDFUNCTION', () => {
                    r.u8('Operation', 'BlendOperation', { note: 'Always 0: over what’s there.' });
                    r.u8('Flags', 'BlendFlags', { note: 'Always 0.' });
                    opacity = r.u8('Opacity', 'SrcConstantAlpha', { note: 'For all of it: 0 is invisible, 255 solid.' }) / 255;
                    own = r.pick('Each pixel’s own', 'AlphaFormat', 1, { 0: 'None', 1: 'Yes: the bitmap says how solid each is' }) === 1;
                });
            } else if (kind === 'keyed') key = parseInt(r.color('See-through color', 'TransparentColor', 'Pixels of this color aren’t drawn.').slice(1), 16);
            else if (kind === 'mask') {
                r.group('Operations', 'ROP4', () => {
                    r.u16('Reserved', 'Reserved', { hex: true });
                    outside = r.u8('Where the mask is black', 'BackgroundROP3', { hex: true, note: 'A raster operation’s number: 0xAA leaves what’s there.' });
                    operation = r.u8('Where it’s white', 'ForegroundROP3', { hex: true, note: 'A raster operation’s number: 0xCC draws the picture as it is.' }) << 16;
                });
            } else if (kind !== 'slanted') operation = rop(r);
            const [sx, sy] = [r.i32('Source X', 'xSrc'), r.i32('Source Y', 'ySrc')];
            let [sw, sh] = [Math.abs(dest[2]), Math.abs(dest[3])];
            if (kind === 'slanted') [sw, sh] = [r.i32('Source width', 'cxSrc'), r.i32('Source height', 'cySrc')];
            const m = xform(r, 'Source’s transform', 'XformSrc', 'How the source’s coordinates were turned into its pixels.');
            r.color('Source’s background', 'BkColorSrc', 'The source’s background color, for turning colors into black and white.');
            const usage = usageOf(r);
            const src = where(c);
            if (kind === 'stretch' || kind === 'alpha' || kind === 'keyed') [sw, sh] = [r.i32('Source width', 'cxSrc'), r.i32('Source height', 'cySrc')];
            const b = bitmap(c, src, usage);
            const list = b.list;
            let mask: ReturnType<typeof bitmap> | null = null;
            let [mx, my] = [0, 0];
            if (kind === 'mask' || kind === 'slanted') {
                [mx, my] = [r.i32('Mask’s X', 'xMask'), r.i32('Mask’s Y', 'yMask')];
                const maskUsage = usageOf(r, 'UsageMask');
                mask = bitmap(c, where(c, 'Mask'), maskUsage, 'Mask', 'BmiMask', 'BitsMask');
                list.push(...mask.list);
            }
            parts(c, list);
            const has = src.headerSize > 0 && src.bitsSize > 0;
            play(() => {
                const at = kind === 'slanted' ? corners : dest;
                if (!has) {
                    if (kind !== 'slanted') gdi.patternBlt(...dest, operation);
                    return;
                }
                let p = b.draw(own);
                if (!p) return;
                if (kind === 'keyed') {
                    const rgba = p.rgba.slice();
                    for (let i = 0; i < rgba.length; i += 4) if (((rgba[i] << 16) | (rgba[i + 1] << 8) | rgba[i + 2]) === key) rgba[i + 3] = 0;
                    p = { ...p, rgba };
                }
                const through = mask?.draw();
                if (through) {
                    if (kind === 'mask' && outside !== 0xaa) gdi.out.miss('a masked bitmap that’s drawn outside its mask too');
                    const rgba = p.rgba.slice();
                    for (let y = 0; y < p.height; y++)
                        for (let x = 0; x < p.width; x++) {
                            const [qx, qy] = [x - sx + mx, y - sy + my];
                            if (qx < 0 || qy < 0 || qx >= through.width || qy >= through.height || through.rgba[(qy * through.width + qx) * 4] < 128) rgba[(y * p.width + x) * 4 + 3] = 0;
                        }
                    p = { ...p, rgba };
                }
                // The source is measured in its own device's units, which its transform turns into pixels.
                const [px, py] = apply(m, sx, sy);
                gdi.picture(p, [px, py, sw * (m[0] || 1), sh * (m[3] || 1)], at, operation, opacity < 1 ? opacity : undefined);
            });
            const to = kind === 'slanted' ? `Corners ${corners.map((q) => place(...q)).join('; ')}` : `At ${place(dest[0], dest[1])}, ${sizeText(dest[2], dest[3])}`;
            return has ? `${to}: ${b.says}` : `${ropText(operation)}, ${to.charAt(0).toLowerCase()}${to.slice(1)}`;
        },
    };
}

// Text.

const OPTIONS: BitPart[] = [
    [1, 1, 'Fill behind it', 'ETO_OPAQUE', 'The rectangle is filled with the background color first.'],
    [2, 1, 'Cut to the rectangle', 'ETO_CLIPPED'],
    [4, 1, 'Glyphs, not characters', 'ETO_GLYPH_INDEX', 'The text is the numbers of the font’s glyphs, which only that font can say the letters of.'],
    [7, 1, 'Right to left', 'ETO_RTLREADING'],
    [8, 1, 'No rectangle', 'ETO_NO_RECT'],
    [9, 1, 'One byte per character', 'ETO_SMALL_CHARS'],
    [10, 1, 'Local digits', 'ETO_NUMERICSLOCAL'],
    [11, 1, 'Latin digits', 'ETO_NUMERICSLATIN'],
    [12, 1, 'Placed already', 'ETO_IGNORELANGUAGE', 'Right-to-left text has its characters in the order they’re drawn.'],
    [13, 1, 'Both ways', 'ETO_PDY', 'Its spacing is pairs: how far across, then how far down.'],
];
const options = (r: FieldReader, term: string) => r.bits('Options', term, 4, OPTIONS, 'What to do besides drawing the text.');
const GRAPHICS_MODE: Record<number, string> = { 1: 'Compatible (as in 16-bit Windows)', 2: 'Advanced (text turns and stretches with everything else)' };
function textTop(r: FieldReader): void {
    r.pick('Graphics mode', 'iGraphicsMode', 4, GRAPHICS_MODE, 'Whether the scale below is used.');
    r.f32('Scale across', 'exScale', { note: 'From the picture’s units to hundredths of a millimeter, in the compatible mode.' });
    r.f32('Scale down', 'eyScale', { note: 'The same, down.' });
}

/** Characters as text, in the font selected: a symbol font's codes are its own. */
function read(c: Context, at: number, count: number, wide: boolean): string {
    const { r, gdi } = c;
    const font = gdi.s.font;
    if (!wide) return decodeText(r.data.subarray(at, at + count), font.charset, font.face).text;
    const text = wideText(r.data.subarray(at, at + count * 2));
    return symbolText(text, font.face);
}
interface TextPart {
    list: Part[];
    says: string;
    draw(): void;
}
/** An EmrText: where its text and spacing are, which can be anywhere in the record. */
function textObject(c: Context, wide: boolean): TextPart {
    const { r, start, end, gdi, file } = c;
    let part: TextPart = { list: [], says: '', draw() {} };
    r.group('Text', wide ? 'wEmrText' : 'aEmrText', () => {
        const [x, y] = pointL(r, 'Point', 'Reference', 'Where it goes: what part of it is there, the text’s alignment says.');
        const count = r.u32('Length', 'Chars', { show: (v) => plural(v, 'character') });
        const at = start + r.u32('Text is at', 'offString', { note: 'From the start of the record.' });
        const flags = options(r, 'Options');
        // One without a rectangle may still have room for it: where the text starts says.
        const rect = !(flags & 0x100) || at >= r.at + 20 ? rectL(r, 'Rectangle', 'Rectangle', 'What to fill, or keep the text in.') : null;
        const dxAt = start + r.u32('Spacing is at', 'offDx', { note: 'From the start of the record; 0 for none.' });
        const size = count * (wide ? 2 : 1);
        const each = flags & 0x2000 ? 8 : 4;
        const whole = at + size <= end && at >= start;
        const text = whole ? read(c, at, count, wide) : '';
        const glyphs = !!(flags & 16);
        const spaced = dxAt > start && dxAt + count * each <= end;
        const says = glyphs ? `${plural(count, 'glyph')}, by number` : quoted(glimpse(text));
        part = {
            list: [
                {
                    at,
                    length: size,
                    read: () => {
                        r.push(
                            field(
                                glyphs ? 'Glyphs' : 'Characters',
                                r.at + r.shift,
                                size,
                                glyphs ? plural(count, 'glyph') : quoted(text),
                                wide ? 'UTF-16.' : 'In the font’s character set.',
                                'OutputString'
                            )
                        );
                        r.at += size;
                    },
                },
                {
                    at: dxAt,
                    length: dxAt > start ? count * each : 0,
                    read: () => {
                        const some = Array.from({ length: Math.min(count, 60) }, (_, i) => r.i32At(r.at + i * each));
                        r.push(field('Spacing', r.at + r.shift, count * each, glimpse(some.join(', ')), 'How far each character’s start is from the last one’s, in the picture’s units.', 'OutputDx'));
                        r.at += count * each;
                    },
                },
            ],
            says: count ? `${says} at ${place(x, y)}` : rect && flags & 2 ? `No text: fills ${boxText(rect)}` : 'No text',
            draw() {
                if (glyphs) {
                    if (count) gdi.out.miss('text given as a font’s glyph numbers');
                    gdi.text('', x, y, null, flags, rect);
                    return;
                }
                if (text && !gdi.out.muted) file.texts.push(text);
                const dx = spaced ? Array.from({ length: count }, (_, i) => r.i32At(dxAt + i * each)) : null;
                gdi.text(text, x, y, dx, flags, flags & 0x100 ? null : rect);
            },
        };
        return says;
    });
    return part;
}
function textRecord(term: string, wide: boolean, many: boolean): Kind {
    return {
        name: many ? 'Pieces of text' : 'Text',
        term,
        note: 'Text at a point, in the selected font and the text color, with how far apart its characters are.',
        read(c) {
            const { r, end, play } = c;
            bounds(r);
            textTop(r);
            const count = many ? r.u32('Pieces', 'cStrings') : 1;
            const pieces: TextPart[] = [];
            for (let i = 0; i < count && end - r.at >= 40; i++) pieces.push(textObject(c, wide));
            const whole = parts(
                c,
                pieces.flatMap((p) => p.list)
            );
            if (whole) play(() => pieces.forEach((p) => p.draw()));
            return pieces.length === 1 ? pieces[0].says : plural(count, 'piece');
        },
    };
}

// Comments.

/** A comment: EMF+, one of Windows' own, or anything a program wants to keep. */
function comment(c: Context): string {
    const { r, end, file, plus, play } = c;
    const from = r.at + 4;
    const size = r.u32('Data', 'DataSize', { note: 'How many bytes of it there are.', show: bytesLabel });
    const to = Math.min(end, from + size);
    const id = to - r.at >= 4 ? r.u32At(r.at) : 0;
    if (id === 0x2b464d45) {
        r.u32('Kind of comment', 'CommentIdentifier', { hex: true, show: () => '“EMF+”: GDI+ records', note: 'GDI+ draws with these records in place of the EMF ones around them.' });
        const { fields, says } = plus.read(r.data, r.at, to, r.quiet);
        if (!r.quiet) {
            const f: Field = { ...field('EMF+ records', r.at, to - r.at, says, 'What GDI+ draws, one record after another.', 'EMFPlusRecords'), children: fields.length ? fields : undefined };
            r.push(f);
            const b = new Budget();
            b.take(...fields);
            file.counted += new Budget().left - b.left;
        }
        r.at = to;
        return `EMF+: ${says}`;
    }
    if (id === 0) {
        if (to - r.at >= 8) {
            r.u32('Kind of comment', 'CommentIdentifier', { hex: true, show: () => 'Print spooler’s', note: 'Fonts and the like that a print job needs.' });
            r.u32('Record', 'EMFSpoolRecordIdentifier', { hex: true, note: 'Which kind of spooler record starts it.' });
            r.bytes('Spooler records', 'EMFSpoolRecords', to - r.at);
            return 'For the print spooler';
        }
    } else if (id === 0x43494447 && to - r.at >= 8) {
        r.u32('Kind of comment', 'CommentIdentifier', { hex: true, show: () => '“GDIC”: one of Windows’ own' });
        const kind = r.u32('Which', 'PublicCommentIdentifier', {
            hex: true,
            show: (v) =>
                ({
                    0x80000001: 'The same picture as a WMF',
                    2: 'Start of a group',
                    3: 'End of a group',
                    0x40000004: 'The picture in other formats',
                    0x40: 'Unicode text',
                    0x80: 'End of Unicode text',
                })[v] ?? 'Unknown',
        });
        if (kind === 0x80000001 && to - r.at >= 16) {
            r.u16('Version', 'Version', { hex: true });
            r.u16('Reserved', 'Reserved', { hex: true });
            r.u32('Checksum', 'Checksum', { hex: true, note: 'Makes the 32-bit words of the EMF add up to 0.' });
            r.u32('Flags', 'Flags', { hex: true, note: 'Always 0.' });
            const length = r.u32('WMF’s size', 'WinMetafileSize', { show: bytesLabel });
            const at = r.at;
            const data = r.data.subarray(at, Math.min(to, at + length));
            r.bytes('WMF', 'WinMetafile', data.length, 'The same picture for 16-bit Windows. It’s under Contents.');
            restOf(r, to);
            play(() => file.entries.push({ name: null, label: 'Windows metafile.wmf', offset: at, size: data.length, data }));
            return `The same picture as a WMF, ${bytesLabel(data.length)}`;
        }
        if (kind === 2 && to - r.at >= 20) {
            const b = rectL(r, 'Rectangle', 'Rectangle', 'What the group draws in.');
            const count = Math.min(r.u32('Description’s length', 'nDescription', { show: (v) => plural(v, 'character') }), (to - r.at) >> 1);
            const text = r.utf16('Description', 'Description', count).replace(/\0.*$/s, '');
            restOf(r, to);
            return `Start of a group${text ? ` ${quoted(text)}` : ''}, ${boxText(b)}`;
        }
        if (kind === 3) {
            restOf(r, to);
            return 'End of a group';
        }
        if (kind === 0x40000004 && to - r.at >= 20) {
            rectL(r, 'Rectangle', 'OutputRect', 'Where to draw it.');
            const count = r.u32('Formats', 'CountFormats');
            const list: Part[] = [];
            const found: string[] = [];
            for (let i = 0; i < count && to - r.at >= 16; i++)
                r.group(`Format ${i + 1}`, 'EmrFormat', () => {
                    const signature = r.u32At(r.at);
                    const name = { 0x464d4520: 'EMF', 0x46535045: 'EPS' }[signature] ?? 'Unknown';
                    r.u32('Format', 'Signature', { hex: true, show: () => name });
                    r.u32('Version', 'Version');
                    const length = r.u32('Size', 'SizeData', { show: bytesLabel });
                    const at = from + r.u32('Data is at', 'offData', { note: 'From the start of the comment’s data.' });
                    found.push(name);
                    list.push({
                        at,
                        length,
                        read: () => {
                            r.bytes(`${name} data`, 'FormatData', length);
                            // An EPS starts with its size, version and three corners.
                            const skip = name === 'EPS' && r.data[at] !== 0x25 && r.data[at] !== 0xc5 ? 32 : 0;
                            const data = r.data.subarray(at + skip, at + length);
                            play(() => file.entries.push({ name: null, label: name === 'EPS' ? 'PostScript.eps' : 'Another version.emf', offset: at + skip, size: data.length, data }));
                        },
                    });
                    return `${name}, ${bytesLabel(length)}`;
                });
            parts({ ...c, end: to }, list);
            restOf(r, to);
            return `The picture as ${found.join(' and ') || 'nothing'}`;
        }
    }
    const data = r.data.subarray(r.at, to);
    if (!data.length) return 'Empty';
    const head = textOf(data.subarray(0, 400)).replace(/\0+$/, '');
    const wide = data[1] === 0 && data[0] ? wideText(data.subarray(0, 400)).replace(/\0.*$/s, '') : '';
    const readable = [wide, head].find((t) => t.length > 3 && /^[\t\n\r\x20-\x7e\xa0-\uffff]+$/.test(t));
    // Often four letters say whose it is, and only that program knows the rest.
    const mark = /^[\x20-\x7e]{4}/.exec(head)?.[0];
    const says = readable ? quoted(glimpse(readable)) : mark ? `Marked ${quoted(mark)}, ${bytesLabel(data.length)}` : bytesLabel(data.length);
    r.push(
        field(
            'Comment',
            r.at + r.shift,
            data.length,
            readable ? quoted(glimpse(readable, 300)) : says,
            'Something for whoever made the file, or for a program that knows it. Windows ignores it.',
            'PrivateData'
        )
    );
    r.at = to;
    return says;
}

// Objects.

const COLOR_SPACE = ['Red', 'Green', 'Blue'];
/** A LogColorSpace: how colors' numbers become light. */
function colorSpace(r: FieldReader, wide: boolean, end: number): string {
    const kinds: Record<number, string> = { 0: 'By its endpoints and gamma', 0x73524742: 'sRGB', 0x57696e20: 'Windows’ default' };
    let says = '';
    const from = r.at;
    r.u32('Signature', 'Signature', { hex: true, note: 'Always “PSOC” (0x50534F43).' });
    r.u32('Version', 'Version', { hex: true });
    const size = r.u32('Size', 'Size', { show: bytesLabel });
    const kind = r.pick('Kind', 'ColorSpaceType', 4, kinds);
    r.pick(
        'Intent',
        'Intent',
        4,
        { 1: 'Keep colors vivid (saturation)', 2: 'Keep colors exact (relative)', 4: 'Look right to the eye (perceptual)', 8: 'Keep colors exact, white too (absolute)' },
        'What to give up for colors the device can’t show.'
    );
    r.group('Endpoints', 'Endpoints', () => {
        for (const c of COLOR_SPACE) for (const axis of ['X', 'Y', 'Z']) r.u32(`${c} ${axis}`, `ciexyz${axis}`, { show: (v) => short(v / 2 ** 30), note: 'In 2 bits of whole number and 30 of fraction.' });
    }, 'The CIE XYZ colors of full red, green and blue.'); // prettier-ignore
    for (const c of COLOR_SPACE) r.u32(`${c}’s gamma`, `Gamma${c}`, { show: (v) => short(v / 65536), note: 'In 16 bits of whole number and 16 of fraction.' });
    const room = Math.min(end - r.at, Math.max(0, size - (r.at - from)), wide ? 520 : 260);
    const name = (wide ? r.utf16('Profile’s file', 'Filename', room >> 1) : r.fixed('Profile’s file', 'Filename', room)).replace(/\0.*$/s, '');
    says = name ? quoted(name) : (kinds[kind] ?? 'unknown');
    return says;
}
const PANOSE = ['Family kind', 'Serifs', 'Weight', 'Proportion', 'Contrast', 'Stroke variation', 'Arm style', 'Letterform', 'Midline', 'x-height'];
const PANOSE_TERMS = ['FamilyType', 'SerifStyle', 'Weight', 'Proportion', 'Contrast', 'StrokeVariation', 'ArmStyle', 'Letterform', 'Midline', 'XHeight'];
/** What comes after a LogFont: names (LogFontEx) and, for the older kind, PANOSE numbers. */
function fontRest(r: FieldReader, end: number): void {
    const left = end - r.at;
    if (left < 192) return;
    r.utf16('Full name', 'FullName', 64, 'The font’s whole name, after its family’s.').replace(/\0.*$/s, '');
    r.utf16('Style', 'Style', 32, 'As “Bold” or “Italic”, in the font’s language.');
    if (left >= 256) {
        r.utf16('Script', 'Script', 32, 'The character set’s name.');
        if (end - r.at < 8) return;
        r.group('Design', 'DesignVector', () => {
            r.u32('Signature', 'Signature', { hex: true, note: 'Always 0x08007664.' });
            const axes = Math.min(r.u32('Axes', 'NumAxes', { note: 'How many ways a multiple master font can vary: 0 for others.' }), 16, (end - r.at) >> 2);
            for (let i = 0; i < axes; i++) r.i32(`Axis ${i + 1}`, 'Values');
            return axes ? plural(axes, 'axis', 'axes') : 'None';
        });
        return;
    }
    if (end - r.at < 36) return;
    r.u32('Version', 'Version', { note: 'Unused.' });
    r.u32('Size it’s tuned for', 'StyleSize', { note: 'In points: 0 for the height above.' });
    r.u32('Match', 'Match', { note: 'Unused.' });
    r.u32('Reserved', 'Reserved', { note: 'Always 0.' });
    r.u32('Maker', 'VendorId', { hex: true, note: 'Unused.' });
    r.u32('Culture', 'Culture', { note: 'Always 0.' });
    r.group('PANOSE', 'Panose', () => PANOSE.forEach((name, i) => r.u8(name, PANOSE_TERMS[i])), 'Ten numbers that describe its look, to find one like it. 0 is any, 1 doesn’t apply.');
    r.bytes('Padding', 'Padding', 2);
}

const PIXEL_FLAGS: BitPart[] = [
    [0, 1, 'Double-buffered', 'PFD_DOUBLEBUFFER'],
    [1, 1, 'Stereo', 'PFD_STEREO'],
    [2, 1, 'Draws to a window', 'PFD_DRAW_TO_WINDOW'],
    [3, 1, 'Draws to a bitmap', 'PFD_DRAW_TO_BITMAP'],
    [4, 1, 'GDI too', 'PFD_SUPPORT_GDI'],
    [5, 1, 'OpenGL', 'PFD_SUPPORT_OPENGL'],
    [6, 1, 'Software only', 'PFD_GENERIC_FORMAT'],
    [7, 1, 'Needs a palette', 'PFD_NEED_PALETTE'],
    [8, 1, 'Needs the system palette', 'PFD_NEED_SYSTEM_PALETTE'],
    [9, 1, 'Swaps by exchanging', 'PFD_SWAP_EXCHANGE'],
    [10, 1, 'Swaps by copying', 'PFD_SWAP_COPY'],
];
/** A PixelFormatDescriptor: how OpenGL's pixels are kept. */
function pixelFormat(r: FieldReader): void {
    r.group('Pixel format', 'PixelFormatDescriptor', () => {
        r.u16('Size', 'nSize', { show: bytesLabel });
        r.u16('Version', 'nVersion', { note: 'Always 1.' });
        r.bits('Flags', 'dwFlags', 4, PIXEL_FLAGS);
        r.pick('Pixels are', 'iPixelType', 1, { 0: 'Colors', 1: 'Numbers into a palette' });
        const bits = r.u8('Color bits', 'cColorBits');
        for (const c of ['Red', 'Green', 'Blue', 'Alpha']) {
            r.u8(`${c} bits`, `c${c}Bits`);
            r.u8(`${c} from bit`, `c${c}Shift`);
        }
        r.u8('Accumulation bits', 'cAccumBits');
        for (const c of ['Red', 'Green', 'Blue', 'Alpha']) r.u8(`Accumulated ${c.toLowerCase()} bits`, `cAccum${c}Bits`);
        r.u8('Depth bits', 'cDepthBits');
        r.u8('Stencil bits', 'cStencilBits');
        r.u8('Extra buffers', 'cAuxBuffers');
        r.u8('Layer', 'iLayerType', { note: 'Unused.' });
        r.u8('Layers over and under', 'bReserved', { hex: true });
        r.u32('Layer mask', 'dwLayerMask', { hex: true, note: 'Unused.' });
        r.u32('See-through color', 'dwVisibleMask', { hex: true });
        r.u32('Damage mask', 'dwDamageMask', { hex: true, note: 'Unused.' });
        return `${plural(bits, 'bit')} per pixel`;
    }, 'How OpenGL’s pixels are kept.'); // prettier-ignore
}

/** A color profile's name and data, or either. */
function profile(term: string, name: string, wide: boolean, note: string, first?: Record<number, string>): Kind {
    return {
        name,
        term,
        note,
        read({ r, end }) {
            if (first) r.pick('Action', 'dwAction', 4, first);
            r.u32('Flags', 'dwFlags', { hex: true });
            const nameSize = r.u32('Name’s size', 'cbName', { show: bytesLabel });
            const dataSize = r.u32('Profile’s size', 'cbData', { show: bytesLabel });
            const room = Math.min(nameSize, Math.max(0, end - r.at));
            const text = (wide ? r.utf16('Name', 'Data', room >> 1) : r.fixed('Name', 'Data', room)).replace(/\0.*$/s, '');
            r.bytes('Profile', 'Data', Math.min(dataSize, end - r.at));
            return text ? quoted(glimpse(text)) : undefined;
        },
    };
}
/** Data for a printer's driver. */
function escape(name: string, term: string, named: boolean): Kind {
    return {
        name,
        term,
        note: 'A message for a printer’s driver.',
        read({ r, end }) {
            const code = r.u32('Escape', 'iEscape', { hex: true, note: 'What it asks the printer’s driver.', show: (v) => ESCAPES[v]?.[0] ?? `Unknown (${h(v, 4)})` });
            const driver = named ? r.u32('Driver’s name takes', 'cjDriver', { show: bytesLabel }) : 0;
            const size = r.u32('Data takes', 'cjIn', { show: bytesLabel });
            const to = named ? r.utf16('Driver', 'DriverName', Math.min(driver, Math.max(0, end - r.at)) >> 1).replace(/\0.*$/s, '') : '';
            r.bytes('Data', 'Data', Math.min(size, end - r.at), ESCAPES[code]?.[2]);
            return `${ESCAPES[code]?.[0] ?? `Unknown (${h(code, 4)})`}${to ? `, for ${quoted(to)}` : ''}`;
        },
    };
}
const openGl = (term: string, box: boolean): Kind => ({
    name: 'OpenGL',
    term,
    note: 'Drawing calls for OpenGL, which aren’t drawn here.',
    read({ r, end, gdi, play }) {
        if (box) bounds(r);
        const size = r.u32('Size', 'cbData', { show: bytesLabel });
        r.bytes('Calls', 'Data', Math.min(size, end - r.at));
        play(() => gdi.out.miss('OpenGL'));
        return bytesLabel(size);
    },
});
const scaleBy = (name: string, term: string, note: string, act: (g: Gdi, xn: number, xd: number, yn: number, yd: number) => void): Kind => ({
    name,
    term,
    note,
    read({ r, gdi, play }) {
        const v = [r.i32('Across, times', 'xNum'), r.i32('Across, divided by', 'xDenom'), r.i32('Down, times', 'yNum'), r.i32('Down, divided by', 'yDenom')] as const;
        play(() => act(gdi, ...v));
        return `${n(v[0])}/${n(v[1])} across, ${n(v[2])}/${n(v[3])} down`;
    },
});
const REGION_MODE: Record<number, string> = {
    1: 'Keep only what’s in both',
    2: 'Add it',
    3: 'Keep what’s in one but not both',
    4: 'Take it away',
    5: 'Use it alone',
};
/** Colors for a palette, from an EMF's list of them: red, green, blue and a flag. */
function palette(r: FieldReader, count: number, end: number, term: string): [number, number, number][] {
    const most = Math.min(count, Math.max(0, (end - r.at) >> 2));
    const colors = Array.from({ length: most }, (_, i) => [0, 1, 2].map((k) => r.u8At(r.at + i * 4 + k)) as [number, number, number]);
    if (most) paletteColors(r, colors, term);
    return colors;
}
/** A brush made of a bitmap. */
const patterned = (term: string, mono: boolean): Kind =>
    maker(
        mono ? 'Make a black and white patterned brush' : 'Make a patterned brush',
        term,
        mono ? 'A brush that fills with a bitmap, repeated, in the text and background colors.' : 'A brush that fills with a bitmap, repeated.',
        'ihBrush',
        (c) => {
            const usage = c.r.pick('Colors are', 'Usage', 4, COLOR_USE);
            const b = bitmap(c, where(c, ''), usage);
            parts(c, b.list);
            return { says: `a pattern, ${b.says}`, make: () => ({ kind: 'brush', paint: solid('#808080'), tile: b.draw() ?? undefined, mono }) };
        }
    );

/** Every record of [MS-EMF] 2.1.1, by its type. */
const RECORDS: Record<number, Kind> = {
    0x01: { name: 'Header', term: 'EMR_HEADER', note: 'How big the picture is, and the device it was recorded for.' },
    0x02: points('Curves', 'EMR_POLYBEZIER', 'Bézier curves: a start, then three points for each, two that pull it and its end.', 4, curves),
    0x03: points('Polygon', 'EMR_POLYGON', 'A closed shape through its points, filled with the brush and outlined with the pen.', 4, (g, p) => g.draw((path, m) => path.poly(m, p, true), true)),
    0x04: points('Lines', 'EMR_POLYLINE', 'Lines from point to point, not filled.', 4, (g, p) => g.draw((path, m) => path.poly(m, p, false), false)),
    0x05: points('Curves on from here', 'EMR_POLYBEZIERTO', 'Bézier curves from the current position, which moves to their end.', 4, (g, p) => g.polyTo(p, true)),
    0x06: points('Lines on from here', 'EMR_POLYLINETO', 'Lines from the current position, which moves to their end.', 4, (g, p) => g.polyTo(p, false)),
    0x07: shapes('Several lines', 'EMR_POLYPOLYLINE', 'Several sets of joined lines, not filled.', 4, false),
    0x08: shapes('Polygons', 'EMR_POLYPOLYGON', 'Several closed shapes drawn as one, so one can be a hole in another.', 4, true),
    0x09: pair('Window’s size', 'EMR_SETWINDOWEXTEX', 'How big the picture is in its own units.', true, (g, x, y) => g.setWindowSize(x, y)),
    0x0a: pair('Window’s corner', 'EMR_SETWINDOWORGEX', 'The point, in the picture’s units, that goes at the viewport’s corner.', false, (g, x, y) => (g.s.window = [x, y])),
    0x0b: pair('Viewport’s size', 'EMR_SETVIEWPORTEXTEX', 'How big the window is on the device, in its pixels.', true, (g, x, y) => {
        if (x && y) g.s.viewportSize = [x, y];
    }),
    0x0c: pair('Viewport’s corner', 'EMR_SETVIEWPORTORGEX', 'Where the window’s corner goes on the device.', false, (g, x, y) => (g.s.viewport = [x, y])),
    0x0d: pair('Patterns start at', 'EMR_SETBRUSHORGEX', 'Where brushes’ patterns are lined up from, in the device’s pixels.', false, (g, x, y) => (g.s.brushAt = [x, y])),
    0x0e: {
        name: 'End',
        term: 'EMR_EOF',
        note: 'The last record, with the picture’s palette when it has one.',
        read(c) {
            const { r, start, end } = c;
            const count = r.u32('Palette’s colors', 'nPalEntries');
            const at = start + r.u32('Palette is at', 'offPalEntries', { note: 'From the start of the record.' });
            parts(c, [{ at, length: count * 4, read: () => void palette(r, count, end, 'PaletteEntries') }]);
            if (end - r.at > 4) r.bytes('Unused', 'UndefinedSpace', end - r.at - 4);
            if (end - r.at === 4) r.u32('Size, again', 'SizeLast', { note: 'The record’s size, at its end too, to be found from the file’s end.', show: bytesLabel });
            return count ? plural(count, 'color') : undefined;
        },
    },
    0x0f: {
        name: 'One pixel',
        term: 'EMR_SETPIXELV',
        note: 'Sets one pixel’s color.',
        read({ r, gdi, play }) {
            const [x, y] = pointL(r, 'Pixel', 'Pixel');
            const ref = r.u32At(r.at);
            const color = r.color('Color', 'Color');
            play(() => {
                const [X, Y] = apply(gdi.matrix, x, y);
                gdi.region([[X, Y, X + 1, Y + 1]], { kind: 'brush', paint: solid(gdi.color(ref)) }, 'fill', [1, 0, 0, 1, 0, 0]);
            });
            return `${place(x, y)}: ${color}`;
        },
    },
    0x10: {
        name: 'Font matching',
        term: 'EMR_SETMAPPERFLAGS',
        note: 'Whether a font has to match the device’s proportions.',
        read: ({ r }) => (r.u32('Flags', 'Flags', { hex: true }) & 1 ? 'Must match' : 'Needn’t match'),
    },
    0x11: setting('Units', 'EMR_SETMAPMODE', 'What the picture’s numbers measure.', 'Mode', 'MapMode', MAP_MODE, (g, v) => (g.s.mode = v)),
    0x12: setting('Background', 'EMR_SETBKMODE', 'Whether the gaps in text, dashed lines and hatches are filled.', 'Mode', 'BackgroundMode', BACKGROUND, (g, v) => (g.s.opaque = v === 2)),
    0x13: setting(
        'Filling',
        'EMR_SETPOLYFILLMODE',
        'Which parts of a shape whose lines cross are filled.',
        'Mode',
        'PolygonFillMode',
        FILL_MODE,
        (g, v) => (g.s.fillRule = v === 2 ? 'nonzero' : 'evenodd')
    ),
    0x14: setting('Mixing', 'EMR_SETROP2', 'How pens and brushes are mixed with what’s there already.', 'Mode', 'ROP2Mode', ROP2_NAMES, (g, v) => (g.s.rop2 = v)),
    0x15: setting('Shrinking bitmaps', 'EMR_SETSTRETCHBLTMODE', 'What happens to a bitmap’s rows and columns when it’s drawn smaller.', 'Mode', 'StretchMode', STRETCH, () => {}),
    0x16: {
        name: 'Place text by',
        term: 'EMR_SETTEXTALIGN',
        note: 'Which part of a text its point is.',
        read({ r, gdi, play }) {
            const v = textAlign(r, 4);
            play(() => (gdi.s.align = v));
            return r.quiet ? undefined : r.fields[r.fields.length - 1].value;
        },
    },
    0x17: {
        name: 'Adjust bitmaps’ colors',
        term: 'EMR_SETCOLORADJUSTMENT',
        note: 'Changes the colors of bitmaps drawn after it with halftones.',
        read({ r }) {
            r.group('Adjustment', 'ColorAdjustment', () => {
                r.u16('Size', 'Size', { show: bytesLabel });
                r.bits('Flags', 'Values', 2, [
                    [0, 1, 'Negative', 'CA_NEGATIVE'],
                    [1, 1, 'Logarithmic', 'CA_LOG_FILTER'],
                ]);
                r.u16('Light it was seen in', 'IlluminantIndex', { note: 'A standard light’s number: 0 is the device’s own.' });
                for (const c of COLOR_SPACE) r.u16(`${c}’s gamma`, `${c}Gamma`, { note: 'In ten-thousandths: 10,000 changes nothing.' });
                r.u16('Darkest', 'ReferenceBlack', { note: 'Anything darker is black, from 0 to 4,000.' });
                r.u16('Lightest', 'ReferenceWhite', { note: 'Anything lighter is white, from 6,000 to 10,000.' });
                for (const [name, term] of [['Contrast', 'Contrast'], ['Brightness', 'Brightness'], ['Colorfulness', 'Colorfulness'], ['Red or green tint', 'RedGreenTint']]) r.i16(name, term, { note: 'From -100 to 100: 0 changes nothing.' }); // prettier-ignore
            });
        },
    },
    0x18: colored('Text color', 'EMR_SETTEXTCOLOR', 'The color of text drawn after it.', (g, c) => (g.s.textColor = c)),
    0x19: colored('Background color', 'EMR_SETBKCOLOR', 'The color behind text, dashed lines and hatches.', (g, c) => (g.s.backColor = c)),
    0x1a: pair('Move the clipping region', 'EMR_OFFSETCLIPRGN', 'Moves the part of the picture that can be drawn on.', false, (g, x, y) => g.offsetClip(x, y)),
    0x1b: pair('Move', 'EMR_MOVETOEX', 'Moves the current position, where the next line starts.', false, (g, x, y) => g.moveTo(x, y)),
    0x1c: plain('Keep this clipping region', 'EMR_SETMETARGN', 'Keeps drawing inside the clipping region, whatever regions are chosen later.', (g) => g.keepClip()),
    0x1d: boxed('Don’t draw here', 'EMR_EXCLUDECLIPRECT', 'Takes a rectangle out of the part that can be drawn on.', 'Clip', (g, b) => g.clipRect(...b, false)),
    0x1e: boxed('Draw only here', 'EMR_INTERSECTCLIPRECT', 'Keeps drawing inside a rectangle, and what it was already kept in.', 'Clip', (g, b) => g.clipRect(...b, true)),
    0x1f: scaleBy('Scale the viewport', 'EMR_SCALEVIEWPORTEXTEX', 'Makes the viewport’s size larger or smaller.', (g, ...v) => g.scaleViewport(...v)),
    0x20: scaleBy('Scale the window', 'EMR_SCALEWINDOWEXTEX', 'Makes the window’s size larger or smaller.', (g, ...v) => g.scaleWindow(...v)),
    0x21: plain('Save settings', 'EMR_SAVEDC', 'Keeps the pen, brush, colors, units and the rest, to go back to.', (g) => g.save()),
    0x22: {
        name: 'Go back to saved settings',
        term: 'EMR_RESTOREDC',
        note: 'Puts back the pen, brush, colors, units and the rest as they were saved.',
        read({ r, gdi, play }) {
            const v = r.i32('Which', 'SavedDC', { note: 'Counts back from the last saved: -1 is the last.' });
            play(() => gdi.restore(v));
            return v === -1 ? 'The last saved' : n(v);
        },
    },
    0x23: {
        name: 'Set the transform',
        term: 'EMR_SETWORLDTRANSFORM',
        note: 'Turns, stretches or moves everything drawn after it.',
        read({ r, gdi, play }) {
            const m = xform(r, 'Matrix', 'Xform', 'What’s done to every point before the units are.');
            play(() => gdi.setWorld(m));
            return matrixText(m);
        },
    },
    0x24: {
        name: 'Change the transform',
        term: 'EMR_MODIFYWORLDTRANSFORM',
        note: 'Changes how everything drawn after it is turned, stretched or moved.',
        read({ r, gdi, play }) {
            const m = xform(r, 'Matrix', 'Xform', 'What’s done to points.');
            const mode = r.pick('How', 'ModifyWorldTransformMode', 4, { 1: 'Back to none', 2: 'Before the one there is', 3: 'After the one there is', 4: 'In its place' });
            play(() => gdi.setWorld(mode === 1 ? [1, 0, 0, 1, 0, 0] : mode === 2 ? times(gdi.s.world, m) : mode === 3 ? times(m, gdi.s.world) : m));
            return mode === 1 ? 'Back to none' : matrixText(m);
        },
    },
    0x25: {
        name: 'Select an object',
        term: 'EMR_SELECTOBJECT',
        note: 'Uses a pen, brush or font for what’s drawn after it.',
        read({ r, gdi, file, play }) {
            const i = objectNumber(r, 'Object', 'ihObject');
            const o = objectAt(gdi, i);
            play(() => {
                // Number 0 is the metafile itself: nothing happens.
                if (!o && i && i < 0x80000000) file.problems.push(`A record selects object ${n(i)}, which hasn’t been made: what’s drawn after it may look wrong.`);
                gdi.select(o);
            });
            return `${objectText(i)}${i < 0x80000000 ? describeObject(o) : ''}`;
        },
    },
    0x26: maker('Make a pen', 'EMR_CREATEPEN', 'What lines and outlines are drawn with.', 'ihPen', ({ r, gdi }) => {
        const style = penStyle(r, 4);
        const width = r.i32('Width', 'Width', { note: 'In the picture’s units: 0 is as thin as the device can draw.' });
        r.i32('Width, unused', 'Width', { note: 'The y of the point the width is stored as. Nothing reads it.' });
        const ref = r.u32At(r.at);
        const color = r.color('Color', 'ColorRef');
        const says = (style & 15) === 5 ? 'a pen that draws nothing' : `a pen, ${color}, ${(PEN_LINES[style & 15] ?? 'unknown').toLowerCase()}, ${n(width)} wide`;
        return { says, make: (): Pen => ({ kind: 'pen', style, width: Math.abs(width), cosmetic: false, paint: solid(gdi.color(ref)), cap: 'round', join: 'round' }) };
    }),
    0x27: maker('Make a brush', 'EMR_CREATEBRUSHINDIRECT', 'What shapes are filled with.', 'ihBrush', ({ r, gdi }) => {
        const style = brushStyle(r, 4);
        const ref = r.u32At(r.at);
        const color = r.color('Color', 'Color');
        const kind = hatch(r, 4, style);
        const says = style === 1 ? 'a hollow brush' : style === 2 ? `a brush, ${color}, ${(HATCHES[kind] ?? 'hatched').toLowerCase()}` : `a brush, ${color}`;
        return { says, make: (): Brush => ({ kind: 'brush', paint: style === 1 ? null : hatched(gdi, style, kind, ref) }) };
    }),
    0x28: {
        name: 'Delete an object',
        term: 'EMR_DELETEOBJECT',
        note: 'Done with it: its number can be used again.',
        read({ r, gdi, play }) {
            const i = objectNumber(r, 'Object', 'ihObject');
            const says = describeObject(gdi.objects.get(i));
            play(() => gdi.objects.delete(i));
            return `${objectText(i)}${says}`;
        },
    },
    0x29: {
        name: 'Line and arc',
        term: 'EMR_ANGLEARC',
        note: 'A line from the current position to the start of part of a circle, and that part.',
        read({ r, gdi, play }) {
            const [x, y] = pointL(r, 'Center', 'Center');
            const radius = r.u32('Radius', 'Radius');
            const degrees = { show: (v: number) => `${short(v)}°` };
            const start = r.f32('Start', 'StartAngle', { ...degrees, note: 'Counterclockwise from the right.' });
            const sweep = r.f32('Turn', 'SweepAngle', { ...degrees, note: 'How far it goes, counterclockwise.' });
            play(() => gdi.angleArc(x, y, radius, start, sweep));
            return `Around ${place(x, y)}, radius ${n(radius)}, from ${short(start)}° by ${short(sweep)}°`;
        },
    },
    0x2a: boxed('Ellipse', 'EMR_ELLIPSE', 'An ellipse that fits a rectangle.', 'Box', (g, b) => g.draw((p, m) => p.ellipse(m, ...b), true)),
    0x2b: boxed('Rectangle', 'EMR_RECTANGLE', 'A rectangle, filled with the brush and outlined with the pen.', 'Box', (g, b) => g.draw((p, m) => p.rect(m, ...b), true)),
    0x2c: {
        name: 'Rounded rectangle',
        term: 'EMR_ROUNDRECT',
        note: 'A rectangle whose corners are parts of an ellipse.',
        read({ r, gdi, play }) {
            const b = rectL(r, 'Box', 'Box');
            const c = pointL(r, 'Corners', 'Corner', 'The size of the ellipse that rounds them.', true);
            play(() => gdi.roundRect(...b, ...c));
            return boxText(b);
        },
    },
    0x2d: arc('arc', 'Arc', 'EMR_ARC', 'Part of an ellipse’s outline.'),
    0x2e: arc('chord', 'Chord', 'EMR_CHORD', 'Part of an ellipse, cut off by a straight line.'),
    0x2f: arc('pie', 'Pie slice', 'EMR_PIE', 'Part of an ellipse, with lines to its middle.'),
    0x30: {
        name: 'Select a palette',
        term: 'EMR_SELECTPALETTE',
        note: 'Uses a palette for what’s drawn after it.',
        read({ r, gdi, play }) {
            const i = objectNumber(r, 'Palette', 'ihPal');
            play(() => gdi.select(objectAt(gdi, i)));
            return objectText(i);
        },
    },
    0x31: maker('Make a palette', 'EMR_CREATEPALETTE', 'A list of colors that others name by number.', 'ihPal', ({ r, end }) => {
        r.u16('Version', 'Version', { hex: true, note: 'Always 0x0300.' });
        const colors = palette(r, r.u16('Colors', 'NumberOfEntries'), end, 'PaletteEntries');
        return { says: `a palette of ${plural(colors.length, 'color')}`, make: () => ({ kind: 'palette', colors }) };
    }),
    0x32: {
        name: 'Change palette colors',
        term: 'EMR_SETPALETTEENTRIES',
        note: 'Replaces colors of a palette.',
        read({ r, end, gdi, play }) {
            const i = objectNumber(r, 'Palette', 'ihPal');
            const from = r.u32('First entry', 'Start');
            const colors = palette(r, r.u32('Colors', 'NumberofEntries'), end, 'aPalEntries');
            play(() => {
                const p = gdi.objects.get(i);
                if (p?.kind === 'palette' && from < 0x10000) colors.forEach((c, k) => (p.colors[from + k] = c));
            });
            return plural(colors.length, 'color');
        },
    },
    0x33: {
        name: 'Resize a palette',
        term: 'EMR_RESIZEPALETTE',
        note: 'Gives a palette another number of colors.',
        read({ r }) {
            objectNumber(r, 'Palette', 'ihPal');
            return plural(r.u32('Colors', 'NumberOfEntries'), 'color');
        },
    },
    0x34: { name: 'Use the palette', term: 'EMR_REALIZEPALETTE', note: 'Puts the selected palette’s colors into the display’s, on a screen with 256 colors.' },
    0x35: {
        name: 'Flood fill',
        term: 'EMR_EXTFLOODFILL',
        note: 'Fills outward from a point with the brush.',
        read({ r, gdi, play }) {
            const at = pointL(r, 'Start', 'Start');
            r.color('Color', 'Color');
            r.pick('Fills', 'FloodFillMode', 4, FLOOD);
            play(() => gdi.out.miss('a flood fill'));
            return `From ${place(...at)}`;
        },
    },
    0x36: pair('Line', 'EMR_LINETO', 'Draws a line from the current position to here, and moves there.', false, (g, x, y) => g.lineTo(x, y)),
    0x37: arc('arcTo', 'Line and arc', 'EMR_ARCTO', 'A line from the current position to the start of part of an ellipse, and that part.'),
    0x38: polyDraw('EMR_POLYDRAW', 4),
    0x39: setting(
        'Direction of arcs',
        'EMR_SETARCDIRECTION',
        'Which way arcs, chords and pie slices go.',
        'Direction',
        'ArcDirection',
        { 1: 'Counterclockwise', 2: 'Clockwise' },
        (g, v) => (g.s.clockwise = v === 2)
    ),
    0x3a: {
        name: 'Limit of pointed corners',
        term: 'EMR_SETMITERLIMIT',
        note: 'How long a corner’s point can be before it’s cut off.',
        read({ r, gdi, play }) {
            // A whole number by the spec, but some programs write a float.
            const whole = r.u32At(r.at);
            const v = whole > 0x10000 ? r.f32At(r.at) : whole;
            r.u32('Limit', 'MiterLimit', { note: 'In widths of the line.', show: () => short(v) });
            play(() => (gdi.s.miter = v >= 1 ? v : 10));
            return short(v);
        },
    },
    0x3b: plain('Start a path', 'EMR_BEGINPATH', 'What’s drawn from here on makes a path in place of being drawn.', (g) => g.beginPath()),
    0x3c: plain('End the path', 'EMR_ENDPATH', 'The path is finished, to be filled, outlined or clipped to.', (g) => g.endPath()),
    0x3d: plain('Close the shape', 'EMR_CLOSEFIGURE', 'Draws a line back to where the path’s last part started.', (g) => g.closeFigure()),
    0x3e: bounded('Fill the path', 'EMR_FILLPATH', 'Fills the path with the brush.', (g) => g.usePath(true, false)),
    0x3f: bounded('Fill and outline the path', 'EMR_STROKEANDFILLPATH', 'Fills the path with the brush and outlines it with the pen.', (g) => g.usePath(true, true)),
    0x40: bounded('Outline the path', 'EMR_STROKEPATH', 'Draws the path’s lines with the pen.', (g) => g.usePath(false, true)),
    0x41: plain('Make the path straight', 'EMR_FLATTENPATH', 'Turns the path’s curves into short lines.', () => {}),
    0x42: plain('Outline becomes the path', 'EMR_WIDENPATH', 'The path becomes the outline of what the pen would draw along it.', (g) => g.out.miss('a path made into its outline')),
    0x43: setting('Clip to the path', 'EMR_SELECTCLIPPATH', 'Combines the path with the part of the picture that can be drawn on.', 'How', 'RegionMode', REGION_MODE, (g, v) => g.clipToPath(v)),
    0x44: plain('Drop the path', 'EMR_ABORTPATH', 'Forgets the path.', (g) => g.abortPath()),
    0x46: { name: 'Comment', term: 'EMR_COMMENT', note: 'Something other than Windows’ own drawing: EMF+ records, a copy in another format, or a program’s notes.', read: comment },
    0x47: regionRecord('Fill a region', 'EMR_FILLRGN', 'Fills a region with a brush.', true, false, (g, rects, b) => g.region(rects, b, 'fill', g.matrix)),
    0x48: regionRecord('Outline a region', 'EMR_FRAMERGN', 'Draws a region’s edge with a brush.', true, true, (g, rects, b, size) => g.region(rects, b, 'frame', g.matrix, size)),
    0x49: regionRecord('Invert a region', 'EMR_INVERTRGN', 'Inverts the colors in a region.', false, false, (g, rects) => g.region(rects, undefined, 'invert', g.matrix)),
    0x4a: regionRecord('Fill a region', 'EMR_PAINTRGN', 'Fills a region with the selected brush.', false, false, (g, rects) => g.region(rects, undefined, 'fill', g.matrix)),
    0x4b: {
        name: 'Clip to a region',
        term: 'EMR_EXTSELECTCLIPRGN',
        note: 'Combines a region with the part of the picture that can be drawn on. Its rectangles are in the device’s pixels.',
        read({ r, end, gdi, play }) {
            const size = r.u32('Region’s size', 'RgnDataSize', { show: bytesLabel });
            const mode = r.pick('How', 'RegionMode', 4, REGION_MODE);
            const rects = size ? region(r, end, size) : null;
            play(() => (rects ? gdi.clipRegion(rects, mode, [1, 0, 0, 1, 0, 0]) : mode === 5 && gdi.noClip()));
            return rects ? `${REGION_MODE[mode] ?? 'Unknown'}: ${plural(rects.length, 'rectangle')}` : 'None: the whole picture again';
        },
    },
    0x4c: blt('Bitmap', 'EMR_BITBLT', 'Draws a bitmap at its own size, or fills a rectangle when it has none.', 'blt'),
    0x4d: blt('Bitmap, stretched', 'EMR_STRETCHBLT', 'Draws a bitmap, stretched to a size.', 'stretch'),
    0x4e: blt('Bitmap through a mask', 'EMR_MASKBLT', 'Draws a bitmap where a black and white one says to.', 'mask'),
    0x4f: blt('Bitmap, slanted', 'EMR_PLGBLT', 'Draws a bitmap in a parallelogram.', 'slanted'),
    0x50: {
        name: 'Bitmap',
        term: 'EMR_SETDIBITSTODEVICE',
        note: 'Puts a bitmap’s rows straight on the device, pixel for pixel.',
        read(c) {
            const { r, gdi, play } = c;
            bounds(r);
            const [x, y] = [r.i32('X', 'xDest'), r.i32('Y', 'yDest')];
            const [sx, sy] = [r.i32('Source X', 'xSrc'), r.i32('Source Y', 'ySrc')];
            const [w, hgt] = [r.i32('Width', 'cxSrc'), r.i32('Height', 'cySrc')];
            const at = where(c);
            const b = bitmap(c, at, usageOf(r));
            r.u32('First row', 'iStartScan');
            r.u32('Rows', 'cScans', { note: 'How many of the bitmap’s rows are here.' });
            parts(c, b.list);
            play(() => {
                const p = b.draw();
                // Its size is in the device's pixels, whatever the units are.
                const m = gdi.matrix;
                if (p) gdi.picture(p, fromTop(p, sx, sy, w, hgt, b.topDown), [x, y, w / (m[0] || 1), hgt / (m[3] || 1)], 0xcc0020);
            });
            return `At ${place(x, y)}, ${sizeText(w, hgt)}`;
        },
    },
    0x51: {
        name: 'Bitmap, stretched',
        term: 'EMR_STRETCHDIBITS',
        note: 'Draws a bitmap, stretched to a size: how most pictures in an EMF are kept.',
        read(c) {
            const { r, gdi, play } = c;
            bounds(r);
            const [x, y] = [r.i32('X', 'xDest'), r.i32('Y', 'yDest')];
            const [sx, sy] = [r.i32('Source X', 'xSrc'), r.i32('Source Y', 'ySrc')];
            const [sw, sh] = [r.i32('Source width', 'cxSrc'), r.i32('Source height', 'cySrc')];
            const at = where(c);
            const b = bitmap(c, at, usageOf(r));
            const operation = rop(r);
            const [w, hgt] = [r.i32('Width', 'cxDest'), r.i32('Height', 'cyDest')];
            parts(c, b.list);
            play(() => {
                const p = at.headerSize && at.bitsSize ? b.draw() : null;
                if (p) gdi.picture(p, fromTop(p, sx, sy, sw, sh, b.topDown), [x, y, w, hgt], operation);
                else if (!at.bitsSize) gdi.patternBlt(x, y, w, hgt, operation);
            });
            return `At ${place(x, y)}, ${sizeText(w, hgt)}: ${b.says}`;
        },
    },
    0x52: maker('Make a font', 'EMR_EXTCREATEFONTINDIRECTW', 'What text is drawn with: a font by its name and size, or the nearest there is.', 'ihFonts', ({ r, end }) => {
        const font = fontParts(r, true, end);
        fontRest(r, end);
        return { says: `font ${fontText(font)}`, make: () => font };
    }),
    0x53: textRecord('EMR_EXTTEXTOUTA', false, false),
    0x54: textRecord('EMR_EXTTEXTOUTW', true, false),
    0x55: points('Curves', 'EMR_POLYBEZIER16', 'Bézier curves: a start, then three points for each, two that pull it and its end.', 2, curves),
    0x56: points('Polygon', 'EMR_POLYGON16', 'A closed shape through its points, filled with the brush and outlined with the pen.', 2, (g, p) => g.draw((path, m) => path.poly(m, p, true), true)),
    0x57: points('Lines', 'EMR_POLYLINE16', 'Lines from point to point, not filled.', 2, (g, p) => g.draw((path, m) => path.poly(m, p, false), false)),
    0x58: points('Curves on from here', 'EMR_POLYBEZIERTO16', 'Bézier curves from the current position, which moves to their end.', 2, (g, p) => g.polyTo(p, true)),
    0x59: points('Lines on from here', 'EMR_POLYLINETO16', 'Lines from the current position, which moves to their end.', 2, (g, p) => g.polyTo(p, false)),
    0x5a: shapes('Several lines', 'EMR_POLYPOLYLINE16', 'Several sets of joined lines, not filled.', 2, false),
    0x5b: shapes('Polygons', 'EMR_POLYPOLYGON16', 'Several closed shapes drawn as one, so one can be a hole in another.', 2, true),
    0x5c: polyDraw('EMR_POLYDRAW16', 2),
    0x5d: patterned('EMR_CREATEMONOBRUSH', true),
    0x5e: patterned('EMR_CREATEDIBPATTERNBRUSHPT', false),
    0x5f: maker('Make a pen', 'EMR_EXTCREATEPEN', 'What lines and outlines are drawn with: its ends, corners and own dashes too.', 'ihPen', (c) => {
        const { r, end, gdi } = c;
        const at = where(c, '');
        const style = penStyle(r, 4);
        const width = r.u32('Width', 'Width', { note: 'In the picture’s units for a geometric pen, or the device’s pixels for a cosmetic one.' });
        const kind = brushStyle(r, 4);
        const ref = r.u32At(r.at);
        const color = r.color('Color', 'ColorRef');
        const lines = hatch(r, 4, kind);
        const count = r.u32('Dashes', 'NumStyleEntries', { note: 'How many lengths its own dashes have: a dash, a gap, and so on.' });
        const most = Math.min(count, 16, Math.max(0, (end - r.at) >> 2));
        const dashes = Array.from({ length: most }, (_, i) => r.u32(i % 2 ? 'Gap' : 'Dash', 'StyleEntry'));
        const b = bitmap(c, at, kind === 6 ? 1 : 0);
        parts(c, b.list);
        const cosmetic = !((style >> 16) & 15);
        const says = (style & 15) === 5 || kind === 1 ? 'a pen that draws nothing' : `a pen, ${color}, ${(PEN_LINES[style & 15] ?? 'unknown').toLowerCase()}, ${n(width)} wide`;
        return {
            says,
            make: (): Pen => {
                const picture = at.headerSize ? b.draw() : null;
                const i = picture && gdi.out.picture(picture);
                const paint: DrawingPaint = i === null || i === undefined ? hatched(gdi, kind, lines, ref) : { kind: 'tile', picture: i, matrix: [1, 0, 0, 1, 0, 0] };
                return { kind: 'pen', style: kind === 1 ? 5 : style, width, cosmetic, paint, dashes, cap: capOf(style), join: joinOf(style) };
            },
        };
    }),
    0x60: textRecord('EMR_POLYTEXTOUTA', false, true),
    0x61: textRecord('EMR_POLYTEXTOUTW', true, true),
    0x62: setting(
        'Color matching',
        'EMR_SETICMMODE',
        'Whether colors are changed to look the same on every device.',
        'Mode',
        'ICMMode',
        { 1: 'Off', 2: 'On', 3: 'Asks which', 4: 'Done elsewhere' },
        () => {}
    ),
    0x63: maker('Make a color space', 'EMR_CREATECOLORSPACE', 'What colors’ numbers mean, for matching them between devices.', 'ihCS', ({ r, end }) => ({
        says: `a color space, ${colorSpace(r, false, end)}`,
        make: () => ({ kind: 'other' }),
    })),
    0x64: { name: 'Use a color space', term: 'EMR_SETCOLORSPACE', note: 'What colors’ numbers mean from here on.', read: ({ r }) => objectText(objectNumber(r, 'Color space', 'ihCS')) },
    0x65: {
        name: 'Delete a color space',
        term: 'EMR_DELETECOLORSPACE',
        note: 'Done with it: its number can be used again.',
        read({ r, gdi, play }) {
            const i = objectNumber(r, 'Color space', 'ihCS');
            play(() => gdi.objects.delete(i));
            return objectText(i);
        },
    },
    0x66: openGl('EMR_GLSRECORD', false),
    0x67: openGl('EMR_GLSBOUNDEDRECORD', true),
    0x68: { name: 'Pixel format', term: 'EMR_PIXELFORMAT', note: 'How OpenGL’s pixels are kept.', read: ({ r, end }) => (end - r.at >= 40 ? pixelFormat(r) : undefined) },
    0x69: escape('Escape that draws', 'EMR_DRAWESCAPE', false),
    0x6a: escape('Escape', 'EMR_EXTESCAPE', false),
    0x6c: {
        name: 'Text',
        term: 'EMR_SMALLTEXTOUT',
        note: 'Text at a point, in a shorter record: nothing says how far apart its characters are.',
        read(c) {
            const { r, end, gdi, file, play } = c;
            const [x, y] = [r.i32('X', 'x'), r.i32('Y', 'y')];
            const count = r.u32('Length', 'cChars', { show: (v) => plural(v, 'character') });
            const flags = options(r, 'fuOptions');
            textTop(r);
            const rect = flags & 0x100 ? null : rectL(r, 'Rectangle', 'Bounds', 'What to fill, or keep the text in.');
            const wide = !(flags & 0x200);
            const most = Math.min(count, Math.max(0, wide ? (end - r.at) >> 1 : end - r.at));
            const text = read(c, r.at, most, wide);
            const size = most * (wide ? 2 : 1);
            if (size) r.push(field('Characters', r.at + r.shift, size, quoted(text), wide ? 'UTF-16.' : 'The low bytes of UTF-16: the high ones are all 0.', 'TextString'));
            r.at += size;
            play(() => {
                if (text && !gdi.out.muted) file.texts.push(text);
                gdi.text(text, x, y, null, flags, rect);
            });
            return `${quoted(glimpse(text))} at ${place(x, y)}`;
        },
    },
    0x6d: {
        name: 'Use one font only',
        term: 'EMR_FORCEUFIMAPPING',
        note: 'Text is drawn with the font whose number this is, whatever’s selected.',
        read({ r }) {
            r.u32('Checksum', 'Checksum', { hex: true });
            r.u32('Index', 'Index');
        },
    },
    0x6e: escape('Escape for one driver', 'EMR_NAMEDESCAPE', true),
    0x6f: {
        name: 'Match palette colors',
        term: 'EMR_COLORCORRECTPALETTE',
        note: 'Changes colors of a palette to look the same on the device.',
        read({ r }) {
            objectNumber(r, 'Palette', 'ihPalette');
            r.u32('First entry', 'nFirstEntry');
            const count = r.u32('Colors', 'nPalEntries');
            r.u32('Reserved', 'nReserved');
            return plural(count, 'color');
        },
    },
    0x70: profile('EMR_SETICMPROFILEA', 'Color profile', false, 'Which color profile describes the device.'),
    0x71: profile('EMR_SETICMPROFILEW', 'Color profile', true, 'Which color profile describes the device.'),
    0x72: blt('Bitmap, see-through', 'EMR_ALPHABLEND', 'Draws a bitmap that’s partly see-through, stretched to a size.', 'alpha'),
    0x73: setting(
        'Reading order',
        'EMR_SETLAYOUT',
        'Mirrors the picture, for languages written right to left.',
        'Order',
        'LayoutMode',
        LAYOUT,
        (g, v) => v & 1 && g.out.miss('a right-to-left layout, which mirrors it')
    ),
    0x74: blt('Bitmap with a see-through color', 'EMR_TRANSPARENTBLT', 'Draws a bitmap except where it’s one color.', 'keyed'),
    0x76: {
        name: 'Gradients',
        term: 'EMR_GRADIENTFILL',
        note: 'Fills rectangles or triangles with colors that change from corner to corner.',
        read({ r, end, gdi, play }) {
            bounds(r);
            const vertices = r.u32('Corners', 'nVer');
            const shapes = r.u32('Shapes', 'nTri');
            const mode = r.pick('How', 'ulMode', 4, { 0: 'Rectangles, left to right', 1: 'Rectangles, top to bottom', 2: 'Triangles' });
            const corners: { at: Point; color: [number, number, number] }[] = [];
            const count = Math.min(vertices, Math.floor((end - r.at) / 16));
            for (let i = 0; i < count; i++) {
                const v = r.at;
                corners.push({ at: [r.i32At(v), r.i32At(v + 4)], color: [r.u16At(v + 8) >> 8, r.u16At(v + 10) >> 8, r.u16At(v + 12) >> 8] });
                if (i >= 1000) {
                    r.at += 16;
                    continue;
                }
                r.group(`Corner ${i}`, 'TriVertex', () => {
                    r.i32('X', 'x');
                    r.i32('Y', 'y');
                    for (const c of COLOR_SPACE) r.u16(c, c, { note: '16 bits, of which the high 8 show.', hex: true });
                    r.u16('Alpha', 'Alpha', { hex: true, note: 'Unused.' });
                    return `${place(...corners[i].at)}: ${css(...corners[i].color)}`;
                });
            }
            if (count > 1000) r.push(field('More corners', r.at + r.shift - (count - 1000) * 16, (count - 1000) * 16, n(count - 1000), 'Not listed one by one.'));
            const each = mode === 2 ? 3 : 2;
            const most = Math.min(shapes, Math.floor((end - r.at) / (each * 4)));
            const from = r.at;
            const numbers = Array.from({ length: most }, (_, i) => Array.from({ length: each }, (_, k) => r.u32At(from + (i * each + k) * 4)));
            if (most) r.push(field('Shapes’ corners', from + r.shift, most * each * 4, glimpse(numbers.slice(0, 40).map((v) => v.join('–')).join(', ')), mode === 2 ? 'Three corners, by number, for each triangle.' : 'Two corners, by number, for each rectangle.', 'VertexIndexes')); // prettier-ignore
            r.at += most * each * 4;
            play(() => {
                for (const which of numbers) {
                    const c = which.map((i) => corners[i]);
                    if (c.some((v) => !v)) continue;
                    if (mode === 2) {
                        const flat = [0, 1, 2].map((k) => Math.round((c[0].color[k] + c[1].color[k] + c[2].color[k]) / 3)) as [number, number, number];
                        if (c.some((v) => v.color.join() !== c[0].color.join())) gdi.out.miss('a triangle whose color changes');
                        gdi.shape(new Path().poly(gdi.matrix, c.flatMap((v) => v.at), true), { fill: solid(css(...flat)), operation: {} }); // prettier-ignore
                        continue;
                    }
                    const [a, b] = c;
                    const start = apply(gdi.matrix, ...a.at);
                    const stop = apply(gdi.matrix, mode ? a.at[0] : b.at[0], mode ? b.at[1] : a.at[1]);
                    const fill: DrawingPaint = { kind: 'gradient', shape: 'linear', from: start, to: stop, stops: [[0, css(...a.color)], [1, css(...b.color)]] }; // prettier-ignore
                    gdi.shape(new Path().rect(gdi.matrix, ...a.at, ...b.at), { fill, operation: {} });
                }
            });
            return `${plural(shapes, mode === 2 ? 'triangle' : 'rectangle')}`;
        },
    },
    0x77: {
        name: 'Fonts to fall back on',
        term: 'EMR_SETLINKEDUFIS',
        note: 'Which fonts to look in for characters the selected one doesn’t have.',
        read({ r, end }) {
            const count = r.u32('Fonts', 'uNumLinkedUFI');
            const most = Math.min(count, Math.max(0, (end - r.at) >> 3), 1000);
            for (let i = 0; i < most; i++)
                r.group(`Font ${i + 1}`, 'UniversalFontId', () => {
                    r.u32('Checksum', 'Checksum', { hex: true });
                    r.u32('Index', 'Index');
                });
            if (end - r.at >= 8) r.bytes('Reserved', 'Reserved', 8);
            return plural(count, 'font');
        },
    },
    0x78: {
        name: 'Justify text',
        term: 'EMR_SETTEXTJUSTIFICATION',
        note: 'Spreads a line of text by widening its spaces.',
        read({ r }) {
            const spread = r.i32('Extra', 'nBreakExtra', { note: 'How much room to share out, in the picture’s units.' });
            const count = r.i32('Spaces', 'nBreakCount', { note: 'How many spaces share it.' });
            return `${n(spread)} over ${plural(count, 'space')}`;
        },
    },
    0x79: profile('EMR_COLORMATCHTOTARGETW', 'Show as another device would', true, 'Shows colors as they’d look on another device.', { 1: 'Start', 2: 'Stop', 3: 'Forget it' }),
    0x7a: maker('Make a color space', 'EMR_CREATECOLORSPACEW', 'What colors’ numbers mean, for matching them between devices.', 'ihCS', ({ r, end }) => {
        const says = `a color space, ${colorSpace(r, true, end)}`;
        if (end - r.at >= 8) {
            r.bits('Flags', 'dwFlags', 4, [[0, 1, 'Has a profile', 'CREATECOLORSPACE_EMBEDED']]);
            const size = r.u32('Profile’s size', 'cbData', { show: bytesLabel });
            r.bytes('Profile', 'Data', Math.min(size, end - r.at));
        }
        return { says, make: () => ({ kind: 'other' }) };
    }),
};
/** What a brush of a style paints with, or a pen. */
function hatched(gdi: Gdi, style: number, kind: number, ref: number): DrawingPaint {
    return style === 2 && kind < 6 ? { kind: 'hatch', style: kind as 0, color: gdi.color(ref) } : solid(gdi.color(ref));
}

interface Header {
    bounds: Box;
    frame: Box;
    device: Point;
    millimeters: Point;
    bytes: number;
    records: number;
    description: string;
}
function header(c: Context): Header {
    const { r, start, end } = c;
    const box = rectL(r, 'Bounds', 'Bounds', 'The smallest rectangle around what’s drawn, in the device’s pixels.');
    const frame = rectL(r, 'Frame', 'Frame', 'The picture’s size, in hundredths of a millimeter: what’s shown.');
    r.u32('Signature', 'RecordSignature', { hex: true, show: () => '“ EMF”', note: 'What marks an enhanced metafile: 0x464D4520.' });
    r.u32('Version', 'Version', { hex: true, note: 'Always 1.0 (0x00010000).' });
    const bytes = r.u32('File’s size', 'Bytes', { show: bytesLabel });
    const records = r.u32('Records', 'Records');
    r.u16('Objects', 'Handles', { note: 'How many pens, brushes, fonts and the like exist at once, at most, with one more for the metafile itself.' });
    r.u16('Reserved', 'Reserved');
    const length = r.u32('Description’s length', 'nDescription', { show: (v) => plural(v, 'character') });
    const at = start + r.u32('Description is at', 'offDescription', { note: 'From the start of the record; 0 for none.' });
    r.u32('Palette’s colors', 'nPalEntries', { note: 'In the palette the last record has.' });
    const device = pointL(r, 'Device, in pixels', 'Device', 'The size of the screen or page it was recorded for.', true);
    const millimeters = pointL(r, 'Device, in millimeters', 'Millimeters', 'The same, as measured: with the pixels, how big one is.', true);
    let description = '';
    const list: Part[] = [];
    if (length && at > start)
        list.push({
            at,
            length: Math.min(length * 2, 0x20000),
            read: () => {
                description = r
                    .utf16('Description', 'EmfDescription', Math.min(length, 0x10000), 'The program that made it, then the picture’s title, each ended by a 0.')
                    .replace(/\0+$/, '')
                    .replace(/\0+/g, ', ');
            },
        });
    // Later versions of Windows added to it, twice: a header without them ends here, or where the description starts.
    const top = Math.min(end, length && at > start ? at : end);
    if (top - r.at >= 12) {
        const size = r.u32('Pixel format’s size', 'cbPixelFormat', { show: bytesLabel });
        const format = start + r.u32('Pixel format is at', 'offPixelFormat', { note: 'From the start of the record; 0 for none.' });
        r.yes('Has OpenGL', 'bOpenGL', 4);
        if (size >= 40 && format > start) list.push({ at: format, length: size, read: () => pixelFormat(r) });
    }
    if (top - r.at >= 8) pointL(r, 'Device, in micrometers', undefined, 'The same size again, a thousand times finer.', true);
    parts(c, list);
    return { bounds: box, frame, device, millimeters, bytes, records, description };
}

const parser: FormatParser = {
    parse(data): Parsed {
        if (!sniffEmf(data)) throw new Error('This isn’t an enhanced metafile: its first record isn’t a header (type 1, 88 bytes or more) with “ EMF” 40 bytes in.');
        const warnings: string[] = [];
        const file: File = { problems: [], entries: [], texts: [], outside: 0, counted: 0 };
        const drawing = new Drawing();
        const [dw, dh, mw, mh] = [72, 76, 80, 84].map((at) => new DataView(data.buffer, data.byteOffset).getInt32(at, true));
        // The device's size may be missing: a screen at 96 pixels to the inch, then.
        const perMm: Point = [dw > 0 && mw > 0 ? dw / mw : 96 / 25.4, dh > 0 && mh > 0 ? dh / mh : 96 / 25.4];
        const gdi = new Gdi(drawing, perMm);
        const budget = new Budget();
        const plus = new Plus(drawing, budget, file, innerDrawing);
        const fields: Field[] = [];
        let top: Header | null = null;
        let at = 0;
        let records = 0;
        let unknown = 0;
        let small = 0;
        let ended = false;
        let unlisted: Field | null = null;
        while (at + 8 <= data.length) {
            const type = u32(data, at);
            const size = u32(data, at + 4);
            if (size < 8 || at + size > data.length) {
                // The end's own size matters to nobody.
                if (type === 14 && at + 20 >= data.length - 3) {
                    fields.push(field('End', at, data.length - at, undefined, 'The last record.', 'EMR_EOF'));
                    at = data.length;
                    ended = true;
                } else
                    warnings.push(
                        size < 8
                            ? `Record ${n(records + 1)} says it’s ${bytesLabel(size)}, less than its own type and size take: what’s after it can’t be read.`
                            : `Record ${n(records + 1)} says it’s ${bytesLabel(size)}, but only ${bytesLabel(data.length - at)} are left: the file is cut short, or damaged.`
                    );
                break;
            }
            records++;
            const end = at + size;
            const kind = RECORDS[type];
            const r = new FieldReader(data, at, 0, !budget.open);
            const plays: (() => void)[] = [];
            const c: Context = { r, start: at, end, gdi, plus, file, play: (f) => void plays.push(f) };
            file.counted = 0;
            // While GDI+'s records are what's drawn, Windows' own only keep their settings up to date.
            drawing.muted = plus.on && !plus.letsGdi;
            if (type !== 0x1b && type !== 0x36) gdi.settle();
            r.u32('Type', 'Type', { hex: true, show: () => kind?.name ?? 'Unknown', note: 'What it does.' });
            r.u32('Size', 'Size', { note: 'Of the whole record.', show: bytesLabel });
            let says: string | void = undefined;
            if (at === 0) {
                top = header(c);
                says = `${sizeText(...sizeOf(top.frame))} mm`;
            } else if (kind?.read) says = kind.read(c);
            else if (!kind) {
                unknown++;
                says = `Type ${h(type, 2)}`;
            }
            if (r.at > end) small++;
            else for (const f of plays) f();
            restOf(r, end, 'Extra bytes', extra);
            if (r.quiet) {
                if (!unlisted) fields.push((unlisted = notBrokenDown(at, 0, '')));
                unlisted.length = end - unlisted.offset;
                unlisted.value = bytesLabel(unlisted.length);
            } else {
                const f: Field = {
                    ...field(kind?.name ?? 'Unknown record', at, size, says ?? undefined, kind?.note ?? 'A type [MS-EMF] doesn’t list.', kind?.term ?? undefined, h(type, 8)),
                    children: r.at > end ? cutAt(end, r.fields) : r.fields,
                };
                explain([f]);
                budget.take(f);
                // Those inside a comment's EMF+ records took theirs as they were read.
                budget.left += file.counted;
                fields.push(f);
            }
            at = end;
            if (type === 14) {
                ended = true;
                break;
            }
        }
        plus.finish();
        if (!top) throw new Error('This isn’t an enhanced metafile: its header record doesn’t fit in it.');
        if (!ended) warnings.push('It has no end record: it may be cut short.');
        if (small) warnings.push(`${plural(small, 'record is', 'records are')} too short for what ${small === 1 ? 'it has' : 'they have'} to say, and ${small === 1 ? 'isn’t' : 'aren’t'} drawn.`);
        if (file.outside)
            warnings.push(
                `${plural(file.outside, 'record says', 'records say')} part of ${file.outside === 1 ? 'its' : 'their'} data is outside ${file.outside === 1 ? 'it' : 'them'}: that part isn’t read.`
            );
        if (unknown) warnings.push(`${plural(unknown, 'record has', 'records have')} a type no version of Windows defines.`);
        if (ended && top.bytes !== at) warnings.push(`The header says the metafile is ${bytesLabel(top.bytes)}, but its records take ${bytesLabel(at)}.`);
        // Some programs leave the end record out of the count.
        if (ended && top.records !== records && top.records !== records - 1) warnings.push(`The header says it has ${plural(top.records, 'record')}, but it has ${n(records)}.`);
        warnings.push(...new Set([...file.problems, ...plus.problems]));

        // The frame is what's shown: hundredths of a millimeter, put in the device's pixels. Bounds, when it's empty.
        const [l, t, right, b] = top.frame;
        let view: [number, number, number, number] = [(l / 100) * perMm[0], (t / 100) * perMm[1], ((right - l) / 100) * perMm[0], ((b - t) / 100) * perMm[1]];
        let [width, height] = shownSize(((right - l) / 2540) * 96, ((b - t) / 2540) * 96);
        const framed = right > l && b > t;
        if (!framed) {
            const [x1, y1, x2, y2] = top.bounds;
            const drawn = drawing.box;
            view = x2 > x1 && y2 > y1 ? [x1, y1, x2 - x1, y2 - y1] : drawn[2] > drawn[0] && drawn[3] > drawn[1] ? [drawn[0], drawn[1], drawn[2] - drawn[0], drawn[3] - drawn[1]] : [0, 0, 1, 1];
            [width, height] = shownSize((view[2] / perMm[0] / 25.4) * 96, (view[3] / perMm[1] / 25.4) * 96);
        }
        const summary: [string, string][] = [['Size', framed ? `${short((right - l) / 100)} × ${short((b - t) / 100)} mm` : 'Not said']];
        if (top.description) summary.push(['Description', top.description]);
        summary.push(['Records', `${n(records)}, drawing ${plural(drawing.items.length, 'thing')}`]);
        summary.push(['Recorded for', `a device of ${sizeText(...top.device)} pixels, ${sizeText(...top.millimeters)} mm`]);
        if (plus.on) summary.push(['Drawn by', plus.dual ? 'GDI+ (EMF+), or by Windows’ own records for programs without it' : 'GDI+ (EMF+)']);
        const text = [...file.texts, ...plus.texts].join('\n');
        const shown = drawing.preview(view, width, height);
        return {
            title: `Enhanced metafile (${plus.on ? (plus.dual ? 'EMF and EMF+' : 'EMF+') : 'EMF'})`,
            summary,
            fields,
            entries: file.entries.length ? file.entries : undefined,
            preview:
                shown && text.trim()
                    ? {
                          kind: 'stack',
                          items: [
                              { title: 'Picture', preview: shown },
                              { title: 'Its text', preview: { kind: 'text', text, maxLines: 20 } },
                          ],
                      }
                    : (shown ?? undefined),
            end: at,
            warnings,
        };
    },
};

/** How deep in metafiles inside metafiles this one is. */
let depth = 0;
/** A metafile that's a picture in another, drawn; only so deep. */
function innerDrawing(data: Uint8Array, type: string): DrawingPreview | null {
    if (depth >= 3) return null;
    depth++;
    try {
        const { preview } = (type === 'wmf' ? wmf : parser).parse(data, { name: null, names: [] });
        const found = preview?.kind === 'stack' ? preview.items[0].preview : preview;
        return found?.kind === 'drawing' ? found : null;
    } catch {
        return null;
    } finally {
        depth--;
    }
}

const u32 = (d: Uint8Array, at: number) => (d[at] | (d[at + 1] << 8) | (d[at + 2] << 16) | (d[at + 3] << 24)) >>> 0;
const sizeOf = ([l, t, r, b]: Box): Point => [Math.round(r - l) / 100, Math.round(b - t) / 100];

export default parser;
