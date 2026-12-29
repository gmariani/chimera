import { bytesLabel, field } from '../../core/bytes';
import { FieldReader, glimpse, n, numberText, plural, quoted, type BitPart } from '../../core/field-reader';
import { MAX_PIXELS } from '../../core/limits';
import type { Field, Matrix } from '../../core/types';
import { decodeImage, IDENTITY, imageKind, type Picture, type Point } from './drawing';
import { restOf } from './parts';

/**
 * The objects EMF+ records make and draw with: brushes, pens, paths, regions, pictures, fonts and how text is laid out
 * ([MS-EMFPLUS] 2.2, v20240423). Each is read as fields, and as what drawing with it needs. Everything's in floats, in
 * units a record sets, and colors have an alpha: how solid they are.
 */

export type Rect = [x: number, y: number, width: number, height: number];

export interface PlusPath {
    kind: 'path';
    points: number[];
    /** For each point: 0 starts a shape, 1 is a line to it, 3 one of a curve's three; 0x80 more closes the shape after it. */
    types: number[];
}
export type PlusBrush = { kind: 'brush' } & (
    | { brush: 'solid'; color: string }
    | { brush: 'hatch'; style: number; color: string; back: string }
    | { brush: 'texture'; image: PlusImage | null; matrix: Matrix }
    | { brush: 'linear'; rect: Rect; stops: [number, string][]; matrix: Matrix; /** WrapMode. */ wrap: number }
    | { brush: 'path'; center: Point; reach: Point; stops: [number, string][]; matrix: Matrix; many: boolean }
);
export interface PlusCap {
    kind: 'cap';
    /** An arrow this many pen widths wide and long, or a shape of its own. */
    arrow?: { width: number; height: number; filled: boolean };
    fill?: PlusPath | null;
    line?: PlusPath | null;
    scale: number;
}
export interface PlusPen {
    kind: 'pen';
    unit: number;
    width: number;
    brush: PlusBrush | null;
    startCap: number;
    endCap: number;
    dashCap: number;
    join: number;
    miter: number;
    /** Dash, gap, dash…, in pen widths. */
    dash?: number[];
    dashFrom: number;
    compound: boolean;
    start?: PlusCap;
    end?: PlusCap;
}
export type RegionNode = { type: number; rect?: Rect; path?: PlusPath | null; left?: RegionNode; right?: RegionNode };
export interface PlusRegion {
    kind: 'region';
    root: RegionNode | null;
}
export interface PlusImage {
    kind: 'image';
    /** Drawn the first time it's wanted. */
    picture(): Picture | null;
    /** A file in it, whole: a picture in a format of its own, or a metafile. */
    file: { type: string; data: Uint8Array } | null;
    metafile: boolean;
}
export interface PlusFont {
    kind: 'font';
    size: number;
    unit: number;
    bold: boolean;
    italic: boolean;
    underline: boolean;
    strike: boolean;
    face: string;
}
export interface PlusFormat {
    kind: 'format';
    flags: number;
    align: number;
    line: number;
    /** Room left at a line's start, in ems. */
    lead: number;
}
export type PlusObject = PlusPath | PlusBrush | PlusPen | PlusRegion | PlusImage | PlusFont | PlusFormat | PlusCap | { kind: 'attributes' };

export const UNITS: Record<number, string> = { 0: 'The picture’s own', 1: 'Display units', 2: 'Pixels', 3: 'Points', 4: 'Inches', 5: 'Three-hundredths of an inch', 6: 'Millimeters' };
export const WRAP: Record<number, string> = {
    0: 'Repeated',
    1: 'Repeated, every other one mirrored across',
    2: 'Repeated, every other one mirrored down',
    3: 'Repeated, every other one mirrored both ways',
    4: 'Drawn once',
};
const CAPS: Record<number, string> = {
    0: 'Flat',
    1: 'Square, past the end',
    2: 'Round',
    3: 'Pointed',
    0x10: 'None',
    0x11: 'A square',
    0x12: 'A circle',
    0x13: 'A diamond',
    0x14: 'An arrowhead',
    0xff: 'A shape of its own',
};
const JOINS: Record<number, string> = { 0: 'Pointed (miter)', 1: 'Cut off (bevel)', 2: 'Round', 3: 'Pointed, or cut off when it would be too long' };
const LINES: Record<number, string> = { 0: 'Solid', 1: 'Dashes', 2: 'Dots', 3: 'Dash, dot', 4: 'Dash, dot, dot', 5: 'Its own dashes' };
const HATCH_NAMES = (
    'Lines across|Lines down|Lines falling to the right|Lines rising to the right|A grid|A slanted grid|5% dots|10% dots|20% dots|25% dots|30% dots|40% dots|50% dots|60% dots|70% dots|75% dots|80% dots|90% dots|' +
    'Thin lines falling to the right|Thin lines rising to the right|Dark lines falling to the right|Dark lines rising to the right|Wide lines falling to the right|Wide lines rising to the right|' +
    'Thin lines down|Thin lines across|Narrow lines down|Narrow lines across|Dark lines down|Dark lines across|Dashes falling to the right|Dashes rising to the right|Dashes across|Dashes down|' +
    'Small confetti|Large confetti|Zigzags|Waves|Slanted bricks|Bricks|A weave|A plaid|Divots|A dotted grid|Dotted diamonds|Shingles|A trellis|Balls|A small grid|A small checkerboard|A large checkerboard|Outlined diamonds|Diamonds'
).split('|');

/** One color, or as many of them as there's a list: blue, green, red and how solid. */
export function argbAt(r: FieldReader, at: number): string {
    const [b, g, red, a] = [0, 1, 2, 3].map((i) => r.u8At(at + i));
    return `#${[red, g, b, ...(a < 255 ? [a] : [])].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}
export function colorText(css: string): string {
    if (css.length <= 7) return css;
    const a = parseInt(css.slice(7), 16);
    return a ? `${css.slice(0, 7)}, ${Math.round((a / 255) * 100)}% solid` : `${css.slice(0, 7)}, see-through`;
}
export function argb(r: FieldReader, name: string, term = 'EmfPlusARGB', note?: string): string {
    const css = argbAt(r, r.at);
    if (!r.quiet) r.push(field(name, r.at + r.shift, 4, colorText(css), note, term, `0x${r.u32At(r.at).toString(16).toUpperCase().padStart(8, '0')}`));
    r.at += 4;
    return css;
}
const list = (r: FieldReader, name: string, term: string, size: number, value: string, note?: string) => {
    if (size > 0 && !r.quiet) r.push(field(name, r.at + r.shift, size, value, note, term));
    r.at += size;
};
/** How many of a list's `count` there's room for. */
const room = (r: FieldReader, end: number, count: number, each: number) => Math.min(count, Math.max(0, Math.floor((end - r.at) / each)));
const short = (v: number) => numberText(Number(v.toPrecision(6)));

export function pointF(r: FieldReader, name: string, term: string, note?: string): Point {
    const p: Point = [r.f32At(r.at), r.f32At(r.at + 4)];
    list(r, name, term, 8, `${short(p[0])}, ${short(p[1])}`, note);
    return p;
}
export function rectF(r: FieldReader, name: string, term: string, note?: string): Rect {
    const v = [0, 4, 8, 12].map((o) => r.f32At(r.at + o)) as Rect;
    r.group(
        name,
        term,
        () => {
            for (const part of ['X', 'Y', 'Width', 'Height']) r.f32(part, part);
            return rectText(v);
        },
        note
    );
    return v;
}
export const rectText = ([x, y, w, h]: Rect) => `${short(w)} × ${short(h)} at ${short(x)}, ${short(y)}`;
export function matrixF(r: FieldReader, name = 'Transform', note = 'Turns, stretches or moves it.'): Matrix {
    const m = [0, 1, 2, 3, 4, 5].map((i) => r.f32At(r.at + i * 4)) as Matrix;
    list(r, name, 'TransformMatrix', 24, m.map(short).join(', '), `${note} Six floats: across from x, down from x, across from y, down from y, then the move across and down.`);
    return m;
}

/** A number of EmfPlusPointR: 7 bits in a byte, or 15 in two with the first one's top bit set. */
function relative(r: FieldReader, at: number): [value: number, size: number] {
    const b = r.u8At(at);
    if (b & 0x80) return [(((b & 0x7f) << 8) | r.u8At(at + 1)) << 17 >> 17, 2]; // prettier-ignore
    return [(b << 25) >> 25, 1];
}
const POINTS_LISTED = 1_000;
/** Points as floats, 16-bit whole numbers, or how far each is from the last one. */
export function plusPoints(r: FieldReader, count: number, end: number, how: 'float' | 'short' | 'relative', name = 'Points', term = 'PointData'): number[] {
    const from = r.at;
    const out: number[] = [];
    const children: Field[] = [];
    let at = from;
    let [x, y] = [0, 0];
    for (let i = 0; i < count; i++) {
        const start = at;
        if (how === 'relative') {
            if (at + 2 > end) break;
            const [dx, sx] = relative(r, at);
            const [dy, sy] = relative(r, at + sx);
            if (at + sx + sy > end) break;
            [x, y] = [x + dx, y + dy];
            at += sx + sy;
        } else {
            const size = how === 'float' ? 8 : 4;
            if (at + size > end) break;
            [x, y] = how === 'float' ? [r.f32At(at), r.f32At(at + 4)] : [r.i16At(at), r.i16At(at + 2)];
            at += size;
        }
        out.push(x, y);
        if (!r.quiet) {
            if (i < POINTS_LISTED)
                children.push(
                    field(`Point ${i + 1}`, start + r.shift, at - start, `${short(x)}, ${short(y)}`, undefined, how === 'float' ? 'EmfPlusPointF' : how === 'short' ? 'EmfPlusPoint' : 'EmfPlusPointR')
                );
            else if (i === POINTS_LISTED) children.push(field('More points', start + r.shift, 0, n(count - i), 'Not listed one by one.'));
        }
    }
    if (children.length > POINTS_LISTED) children[POINTS_LISTED].length = at + r.shift - children[POINTS_LISTED].offset;
    const note = { float: 'Each is x, then y, as floats.', short: 'Each is x, then y, 16 bits each.', relative: 'Each is how far it is from the one before, across then down, in one byte or two.' }[
        how
    ];
    if (at > from) r.push({ ...field(name, from + r.shift, at - from, plural(out.length / 2, 'point'), note, term), children });
    r.at = at;
    return out;
}

const VERSION = 'Which GDI+ wrote it: 0xDBC01001 is 1.0, 0xDBC01002 is 1.1.';
const version = (r: FieldReader) => r.u32('Version', 'Version', { hex: true, note: VERSION });
/** Something with its own size before it, read by `read`. */
function sized<T>(r: FieldReader, end: number, name: string, term: string, sizeTerm: string, read: (end: number) => T): T | null {
    let got: T | null = null;
    r.group(name, term, () => {
        const size = r.u32('Size', sizeTerm, { show: bytesLabel });
        const to = Math.min(end, r.at + size);
        if (to > r.at) got = read(to);
        restOf(r, to);
    });
    return got;
}

export function readPath(r: FieldReader, end: number): PlusPath {
    version(r);
    const count = r.u32('Number of points', 'PathPointCount');
    const flags = r.bits(
        'How they’re kept',
        'PathPointFlags',
        4,
        [
            [14, 1, 'Whole numbers', 'C', 'Points are 16-bit whole numbers instead of floats.'],
            [11, 1, 'Relative', 'R', 'Points say how far each is from the last, and their kinds are run-length encoded.'],
            [12, 1, 'Runs of kinds', 'R', 'The points’ kinds are kept as runs of the same one.'],
        ],
        undefined,
        (v) => (v & 0x800 ? 'Relative to the last' : v & 0x4000 ? '16-bit whole numbers' : 'Floats')
    );
    const points = plusPoints(r, count, end, flags & 0x800 ? 'relative' : flags & 0x4000 ? 'short' : 'float', 'Points', 'PathPoints');
    const types: number[] = [];
    const most = points.length / 2;
    const from = r.at;
    let at = from;
    if (flags & 0x1000)
        while (types.length < most && at + 2 <= end) {
            const run = r.u8At(at) & 0x3f;
            for (let i = 0; i < run && types.length < most; i++) types.push(r.u8At(at + 1));
            at += 2;
        }
    else while (types.length < most && at < end) types.push(r.u8At(at++));
    list(
        r,
        'Points’ kinds',
        'PathPointTypes',
        at - from,
        plural(types.length, 'point'),
        'A byte for each point: its low half is 0 for the start of a shape, 1 for a line to it, 3 for one of a curve’s three points. 0x80 closes the shape after it.'
    );
    if (end - r.at > 0 && end - r.at < 4) r.bytes('Padding', 'AlignmentPadding', end - r.at, 'Makes its size a multiple of 4.');
    return { kind: 'path', points, types };
}

/** A blend's places along the gradient, from 0 to 1, and how much of the second color, or which color, is at each. */
function blend(r: FieldReader, end: number, colors: boolean, start: string, stop: string): [number, string][] {
    const stops: [number, string][] = [];
    r.group(colors ? 'Colors along it' : 'Blend', colors ? 'EmfPlusBlendColors' : 'EmfPlusBlendFactors', () => {
        const count = room(r, end, r.u32('Places', 'PositionCount'), 8);
        const at = Array.from({ length: count }, (_, i) => r.f32At(r.at + i * 4));
        list(r, 'Where they are', 'BlendPositions', count * 4, glimpse(at.slice(0, 40).map(short).join(', ')), 'From 0, the start, to 1, the end.');
        const from = r.at;
        const mix = Array.from({ length: count }, (_, i) => (colors ? argbAt(r, from + i * 4) : between(start, stop, r.f32At(from + i * 4))));
        if (colors) list(r, 'Colors', 'BlendColors', count * 4, glimpse(mix.slice(0, 40).join(', ')));
        else list(r, 'How far along', 'BlendFactors', count * 4, glimpse(Array.from({ length: Math.min(count, 40) }, (_, i) => short(r.f32At(from + i * 4))).join(', ')), 'How much of the end color is there: 0 is all the start color, 1 all the end.'); // prettier-ignore
        at.forEach((p, i) => stops.push([Math.max(0, Math.min(1, p || 0)), mix[i]]));
        return plural(count, 'place');
    });
    return stops.sort((a, b) => a[0] - b[0]);
}
const channels = (c: string) => [1, 3, 5, 7].map((i) => (i < c.length ? parseInt(c.slice(i, i + 2), 16) : 255));
/** A color part of the way from one to another. */
export function between(a: string, b: string, by: number): string {
    const t = Math.max(0, Math.min(1, by || 0));
    const [x, y] = [channels(a), channels(b)];
    return `#${x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('')}`; // prettier-ignore
}

const BRUSH_FLAGS: BitPart[] = [
    [0, 1, 'Outline as a path', 'BrushDataPath'],
    [1, 1, 'Has a transform', 'BrushDataTransform'],
    [2, 1, 'Several colors', 'BrushDataPresetColors'],
    [3, 1, 'Blended across', 'BrushDataBlendFactorsH'],
    [4, 1, 'Blended down', 'BrushDataBlendFactorsV'],
    [6, 1, 'Has a flat middle', 'BrushDataFocusScales'],
    [7, 1, 'Corrected for gamma', 'BrushDataIsGammaCorrected'],
    [8, 1, 'Stays put', 'BrushDataDoNotTransform', 'The picture’s own transform isn’t used on it.'],
];
const BRUSHES: Record<number, string> = { 0: 'One color', 1: 'A hatch', 2: 'A picture, repeated', 3: 'A gradient out from a point', 4: 'A gradient along a line' };

export function readBrush(r: FieldReader, end: number): PlusBrush {
    version(r);
    const type = r.pick('Kind', 'Type', 4, BRUSHES, 'What it fills shapes with.');
    if (type === 0) return { kind: 'brush', brush: 'solid', color: argb(r, 'Color', 'SolidColor') };
    if (type === 1) {
        const style = r.u32('Hatch', 'HatchStyle', { show: (v) => HATCH_NAMES[v] ?? `Unknown (${n(v)})` });
        return { kind: 'brush', brush: 'hatch', style, color: argb(r, 'Lines’ color', 'ForeColor'), back: argb(r, 'Color between them', 'BackColor') };
    }
    if (type < 1 || type > 4) return { kind: 'brush', brush: 'solid', color: '#808080' };
    const flags = r.bits('Flags', 'BrushDataFlags', 4, BRUSH_FLAGS, 'Which parts it has.');
    const wrap = r.pick('Past its edges', 'WrapMode', 4, WRAP);
    if (type === 2) {
        const matrix = flags & 2 ? matrixF(r) : IDENTITY;
        let image: PlusImage | null = null;
        if (end - r.at >= 8)
            r.group('Picture', 'ImageObject', () => {
                image = readImage(r, end);
                return imageText(image);
            });
        return { kind: 'brush', brush: 'texture', image, matrix };
    }
    if (type === 4) {
        const rect = rectF(r, 'Rectangle', 'RectF', 'The gradient goes from its left side to its right, before the transform turns it.');
        const start = argb(r, 'Start color', 'StartColor');
        const stop = argb(r, 'End color', 'EndColor');
        argb(r, 'Start color, again', 'Reserved1', 'Unused.');
        argb(r, 'End color, again', 'Reserved2', 'Unused.');
        const matrix = flags & 2 ? matrixF(r) : IDENTITY;
        let stops: [number, string][] = [
            [0, start],
            [1, stop],
        ];
        if (flags & 4) stops = blend(r, end, true, start, stop);
        else {
            // One for each direction: the one down is written, and never drawn with.
            if (flags & 8) stops = blend(r, end, false, start, stop);
            if (flags & 16) blend(r, end, false, start, stop);
        }
        return { kind: 'brush', brush: 'linear', rect, stops, matrix, wrap };
    }
    const middle = argb(r, 'Color in the middle', 'CenterColor');
    const center = pointF(r, 'Middle', 'CenterPointF');
    const said = r.u32('Colors around it', 'SurroundingColorCount');
    const count = room(r, end, said, 4);
    const around = Array.from({ length: count }, (_, i) => argbAt(r, r.at + i * 4));
    list(r, 'Colors at the edge', 'SurroundingColor', count * 4, glimpse(around.slice(0, 40).map(colorText).join(', ')), 'For each point of the outline.');
    let outline: number[] = [];
    if (flags & 1) outline = sized(r, end, 'Outline', 'EmfPlusBoundaryPathData', 'BoundaryPathSize', (to) => readPath(r, to))?.points ?? [];
    else
        r.group('Outline', 'EmfPlusBoundaryPointData', () => {
            outline = plusPoints(r, r.u32('Number of points', 'BoundaryPointCount'), end, 'float', 'Points', 'BoundaryPointData');
            return plural(outline.length / 2, 'point');
        });
    const matrix = flags & 2 ? matrixF(r) : IDENTITY;
    const edge = around[0] ?? middle;
    // Its places count from the edge, 0, to the middle, 1.
    let stops: [number, string][] = [
        [0, edge],
        [1, middle],
    ];
    if (flags & 4) stops = blend(r, end, true, edge, middle);
    else if (flags & 8) stops = blend(r, end, false, edge, middle);
    if (flags & 0x40)
        r.group('Flat middle', 'EmfPlusFocusScaleData', () => {
            r.u32('Count', 'FocusScaleCount', { note: 'Always 2.' });
            r.f32('Across', 'FocusScaleX', { note: 'How much of the width is all the middle’s color.' });
            r.f32('Down', 'FocusScaleY');
        });
    const reach: Point = [1, 1];
    for (let i = 0; i < outline.length; i += 2) {
        reach[0] = Math.max(reach[0], Math.abs(outline[i] - center[0]));
        reach[1] = Math.max(reach[1], Math.abs(outline[i + 1] - center[1]));
    }
    return { kind: 'brush', brush: 'path', center, reach, stops: stops.map(([at, c]): [number, string] => [1 - at, c]).reverse(), matrix, many: new Set(around).size > 1 };
}
export function brushText(b: PlusBrush | null | undefined): string {
    if (!b) return 'a brush';
    return {
        solid: () => (b.brush === 'solid' ? colorText(b.color) : ''),
        hatch: () => (b.brush === 'hatch' ? `a hatch, ${colorText(b.color)}` : ''),
        texture: () => 'a repeated picture',
        linear: () => (b.brush === 'linear' ? `a gradient from ${b.stops[0]?.[1] ?? '?'} to ${b.stops[b.stops.length - 1]?.[1] ?? '?'}` : ''),
        path: () => 'a gradient out from a point',
    }[b.brush]();
}

/** The low 4 bits are the shape of a plain end; from 0x10, something bigger put on it. */
const cap = (r: FieldReader, name: string, term: string) => r.pick(name, term, 4, CAPS, 'How the line ends there.');

export function readCap(r: FieldReader, end: number): PlusCap {
    version(r);
    const type = r.pick('Kind', 'Type', 4, { 0: 'A shape of its own', 1: 'An arrowhead' });
    if (type === 1) {
        const width = r.f32('Width', 'Width', { note: 'In widths of the line.' });
        const height = r.f32('Length', 'Height', { note: 'In widths of the line.' });
        r.f32('Notch', 'MiddleInset', { note: 'How far its back is cut in, in widths of the line.' });
        const filled = r.yes('Filled', 'FillState', 4);
        cap(r, 'Lines’ start', 'LineStartCap');
        cap(r, 'Lines’ end', 'LineEndCap');
        r.pick('Corners', 'LineJoin', 4, JOINS);
        r.f32('Limit of corners', 'LineMiterLimit');
        const scale = r.f32('Scale', 'WidthScale');
        pointF(r, 'Fill’s hot spot', 'FillHotSpot', 'Unused.');
        pointF(r, 'Lines’ hot spot', 'LineHotSpot', 'Unused.');
        return { kind: 'cap', arrow: { width, height, filled }, scale };
    }
    const flags = r.bits('Flags', 'CustomLineCapDataFlags', 4, [
        [0, 1, 'Has a filled shape', 'CustomLineCapDataFillPath'],
        [1, 1, 'Has lines', 'CustomLineCapDataLinePath'],
    ]);
    cap(r, 'The line under it ends', 'BaseCap');
    r.f32('The line stops short by', 'BaseInset', { note: 'In widths of the line.' });
    cap(r, 'Lines’ start', 'StrokeStartCap');
    cap(r, 'Lines’ end', 'StrokeEndCap');
    r.pick('Corners', 'StrokeJoin', 4, JOINS);
    r.f32('Limit of corners', 'StrokeMiterLimit');
    const scale = r.f32('Scale', 'WidthScale', { note: 'Of the shape, with the line’s width.' });
    pointF(r, 'Fill’s hot spot', 'FillHotSpot', 'Unused.');
    pointF(r, 'Lines’ hot spot', 'StrokeHotSpot', 'Unused.');
    const fill = flags & 1 ? sized(r, end, 'Filled shape', 'EmfPlusFillPath', 'FillPathLength', (to) => readPath(r, to)) : null;
    const line = flags & 2 ? sized(r, end, 'Lines', 'EmfPlusLinePath', 'LinePathLength', (to) => readPath(r, to)) : null;
    return { kind: 'cap', fill, line, scale };
}

const PEN_FLAGS: BitPart[] = [
    [0, 1, 'Transform', 'PenDataTransform'],
    [1, 1, 'Start’s shape', 'PenDataStartCap'],
    [2, 1, 'End’s shape', 'PenDataEndCap'],
    [3, 1, 'Corners', 'PenDataJoin'],
    [4, 1, 'Limit of corners', 'PenDataMiterLimit'],
    [5, 1, 'Kind of line', 'PenDataLineStyle'],
    [6, 1, 'Dashes’ ends', 'PenDataDashedLineCap'],
    [7, 1, 'Where dashes start', 'PenDataDashedLineOffset'],
    [8, 1, 'Dashes of its own', 'PenDataDashedLine'],
    [9, 1, 'Beside the path', 'PenDataNonCenter'],
    [10, 1, 'Several lines', 'PenDataCompoundLine'],
    [11, 1, 'Start of its own', 'PenDataCustomStartCap'],
    [12, 1, 'End of its own', 'PenDataCustomEndCap'],
];
const floats = (r: FieldReader, end: number, name: string, term: string, countTerm: string, note: string): number[] => {
    let v: number[] = [];
    r.group(name, term, () => {
        const count = room(r, end, r.u32('Count', countTerm), 4);
        v = Array.from({ length: count }, (_, i) => r.f32At(r.at + i * 4));
        list(r, 'Lengths', countTerm.replace('Size', ''), count * 4, glimpse(v.slice(0, 40).map(short).join(', ')), note);
        return glimpse(v.slice(0, 20).map(short).join(', '));
    });
    return v;
};
export function readPen(r: FieldReader, end: number): PlusPen {
    version(r);
    r.u32('Kind', 'Type', { note: 'Always 0.' });
    const flags = r.bits('Has', 'PenDataFlags', 4, PEN_FLAGS, 'Which of a pen’s settings follow: the others are as usual.');
    const unit = r.pick('Unit', 'PenUnit', 4, UNITS, 'What its width is in.');
    const width = r.f32('Width', 'PenWidth', { note: '0 is as thin as can be drawn.' });
    const has = (bit: number) => !!(flags & (1 << bit));
    if (has(0)) matrixF(r);
    const startCap = has(1) ? cap(r, 'Start', 'StartCap') : 0;
    const endCap = has(2) ? cap(r, 'End', 'EndCap') : 0;
    const join = has(3) ? r.pick('Corners', 'Join', 4, JOINS) : 0;
    const miter = has(4) ? r.f32('Limit of corners', 'MiterLimit', { note: 'How long a corner’s point can be, in widths of the line.' }) : 10;
    const style = has(5) ? r.pick('Line', 'LineStyle', 4, LINES) : 0;
    const dashCap = has(6) ? r.pick('Dashes’ ends', 'DashedLineCapType', 4, { 0: 'Flat', 2: 'Round', 3: 'Pointed' }) : 0;
    const dashFrom = has(7) ? r.f32('Dashes start at', 'DashOffset', { note: 'How far into the pattern the line starts, in its widths.' }) : 0;
    const own = has(8) ? floats(r, end, 'Dashes', 'EmfPlusDashedLineData', 'DashedLineDataSize', 'A dash, a gap, and so on, in widths of the line.') : null;
    if (has(9)) r.pick('Goes', 'PenAlignment', 4, { 0: 'Along the middle of the path', 1: 'Inside it', 2: 'To its left', 3: 'Outside it', 4: 'To its right' });
    if (has(10)) floats(r, end, 'Lines in it', 'EmfPlusCompoundLineData', 'CompoundLineDataSize', 'Where each starts and stops, across the pen’s width from 0 to 1.');
    const start = has(11) ? sized(r, end, 'Start’s own shape', 'EmfPlusCustomStartCapData', 'CustomStartCapSize', (to) => readCap(r, to)) : null;
    const stop = has(12) ? sized(r, end, 'End’s own shape', 'EmfPlusCustomEndCapData', 'CustomEndCapSize', (to) => readCap(r, to)) : null;
    let brush: PlusBrush | null = null;
    if (end - r.at >= 8)
        r.group(
            'Brush',
            'BrushObject',
            () => {
                brush = readBrush(r, end);
                return brushText(brush);
            },
            'What its line is filled with.'
        );
    const dash = own?.length ? own : ({ 1: [3, 1], 2: [1, 1], 3: [3, 1, 1, 1], 4: [3, 1, 1, 1, 1, 1] } as Record<number, number[]>)[style];
    return { kind: 'pen', unit, width, brush, startCap, endCap, dashCap, join, miter, dash, dashFrom, compound: has(10), start: start ?? undefined, end: stop ?? undefined };
}

const REGION_NODES: Record<number, string> = {
    1: 'What’s in both',
    2: 'What’s in either',
    3: 'What’s in one but not both',
    4: 'The first without the second',
    5: 'The second without the first',
    0x10000000: 'A rectangle',
    0x10000001: 'A path',
    0x10000002: 'Nothing',
    0x10000003: 'Everything',
};
export function readRegion(r: FieldReader, end: number): PlusRegion {
    version(r);
    r.u32('Parts under the first', 'RegionNodeCount');
    let left = 5_000;
    const node = (name: string, depth: number): RegionNode => {
        const made: RegionNode = { type: 0x10000002 };
        r.group(name, 'EmfPlusRegionNode', () => {
            left--;
            const type = (made.type = r.pick('Kind', 'Type', 4, REGION_NODES));
            if (type === 0x10000000) {
                made.rect = rectF(r, 'Rectangle', 'RegionNodeData');
                return rectText(made.rect);
            }
            if (type === 0x10000001) made.path = sized(r, end, 'Path', 'EmfPlusRegionNodePath', 'RegionNodePathLength', (to) => readPath(r, to));
            // Two more parts, each of which can be two more: only so deep, and so many.
            else if (type >= 1 && type <= 5 && depth < 100 && left > 0 && end - r.at >= 4) {
                made.left = node('First', depth + 1);
                if (end - r.at >= 4) made.right = node('Second', depth + 1);
            }
            return REGION_NODES[type] ?? 'Unknown';
        });
        return made;
    };
    return { kind: 'region', root: end - r.at >= 4 ? node('Region', 0) : null };
}

const PIXEL_FORMATS: Record<number, string> = {
    0: 'Not said',
    0x00030101: '1 bit, by palette',
    0x00030402: '4 bits, by palette',
    0x00030803: '8 bits, by palette',
    0x00101004: '16 bits of gray',
    0x00021005: '16 bits (5 of each color)',
    0x00021006: '16 bits (5, 6 and 5)',
    0x00061007: '16 bits (5 of each color, 1 of alpha)',
    0x00021808: '24 bits',
    0x00022009: '32 bits, 8 of them unused',
    0x0026200a: '32 bits, 8 of them alpha',
    0x000e200b: '32 bits, already multiplied by their alpha',
    0x0010300c: '48 bits',
    0x0034400d: '64 bits, 16 of them alpha',
    0x001a400e: '64 bits, already multiplied by their alpha',
};
export function readImage(r: FieldReader, end: number): PlusImage {
    version(r);
    const type = r.pick('Kind', 'Type', 4, { 0: 'Unknown', 1: 'A bitmap', 2: 'A metafile' });
    if (type === 2) {
        const kind = r.pick('Metafile', 'Type', 4, { 1: 'WMF', 2: 'WMF, placeable', 3: 'EMF', 4: 'EMF+', 5: 'EMF and EMF+' });
        const size = r.u32('Size', 'MetafileDataSize', { show: bytesLabel });
        // Real files keep a placeable header in 24 bytes, as a C structure is padded, and leave it out of the size. The specification says neither.
        const at = r.at;
        const apart = kind === 2 && at + 26 <= end && r.data[at + 22] + r.data[at + 23] === 0 && [1, 2].includes(r.data[at + 24]) && r.data[at + 26] === 9;
        const body = at + (apart ? 24 : 0);
        const wmf = r.data.subarray(body, Math.min(end, body + size));
        if (apart) r.bytes('Placeable header', 'META_PLACEABLE', 24, 'The WMF’s placeable header: the size and units to draw it in. Its last 2 bytes are padding, and aren’t in the size above.');
        r.bytes('Metafile’s data', 'MetafileData', wmf.length);
        const data = apart ? new Uint8Array(22 + wmf.length) : wmf;
        if (apart) {
            data.set(r.data.subarray(at, at + 22));
            data.set(wmf, 22);
        }
        return { kind: 'image', picture: () => null, file: data.length ? { type: kind < 3 ? 'wmf' : 'emf', data } : null, metafile: true };
    }
    if (type !== 1) return { kind: 'image', picture: () => null, file: null, metafile: false };
    const width = r.i32('Width', 'Width', { show: (v) => plural(v, 'pixel') });
    const height = r.i32('Height', 'Height', { show: (v) => plural(v, 'pixel') });
    const stride = r.i32('Bytes per row', 'Stride');
    const format = r.pick('Pixels', 'PixelFormat', 4, PIXEL_FORMATS);
    const packed = r.pick('Kept as', 'Type', 4, { 0: 'Pixels', 1: 'A picture file' }) === 1;
    let palette: number[][] = [];
    if (!packed && format & 0x10000 && end - r.at >= 8)
        r.group('Palette', 'EmfPlusPalette', () => {
            r.bits('Flags', 'PaletteStyleFlags', 4, [
                [0, 1, 'Has alpha', 'PaletteStyleHasAlpha'],
                [1, 1, 'Grays', 'PaletteStyleGrayScale'],
                [2, 1, 'Halftone', 'PaletteStyleHalftone'],
            ]);
            const count = room(r, end, r.u32('Colors', 'PaletteCount'), 4);
            palette = Array.from({ length: Math.min(count, 256) }, (_, i) => [2, 1, 0, 3].map((k) => r.u8At(r.at + i * 4 + k)));
            list(r, 'Entries', 'PaletteEntries', count * 4, plural(count, 'color'), 'Each is blue, green, red and alpha.');
            return plural(count, 'color');
        });
    const at = r.at;
    const data = r.data.subarray(at, Math.max(at, end));
    const kind = packed ? imageKind(data) : null;
    if (data.length)
        r.push(
            field(
                packed ? 'Picture file' : 'Pixels',
                at + r.shift,
                data.length,
                packed ? `${kind?.toUpperCase() ?? 'Unknown'}, ${bytesLabel(data.length)}` : bytesLabel(data.length),
                packed ? 'A whole file, as it would be on its own. It’s under Contents.' : 'Row by row, the top row first.',
                packed ? 'CompressedImageData' : 'PixelData'
            )
        );
    r.at = Math.max(at, end);
    let drawn: Picture | null | undefined;
    return {
        kind: 'image',
        picture: () => (drawn === undefined ? (drawn = packed ? decodeImage(data) : pixels(data, width, height, stride, format, palette)) : drawn),
        file: packed && data.length ? { type: kind ?? 'bin', data } : null,
        metafile: false,
    };
}
/** Pixels as they are in memory, by their format's number. */
function pixels(d: Uint8Array, width: number, height: number, stride: number, format: number, palette: number[][]): Picture | null {
    const bits = (format >> 8) & 0xff;
    const row = Math.abs(stride);
    if (width <= 0 || height <= 0 || width * height > MAX_PIXELS || !bits || row * 8 < width * bits || row * (height - 1) + Math.ceil((width * bits) / 8) > d.length) return null;
    const rgba = new Uint8Array(width * height * 4);
    const five = (v: number) => (v << 3) | (v >> 2);
    const pre = format === 0x000e200b || format === 0x001a400e;
    for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
            const start = (stride < 0 ? height - 1 - y : y) * row;
            const p = start + (x * bits) / 8;
            let c: number[];
            if (bits <= 8) c = palette[(d[start + ((x * bits) >> 3)] >> (8 - bits - ((x * bits) & 7))) & ((1 << bits) - 1)] ?? [0, 0, 0, 255];
            else if (bits === 16) {
                const v = d[p] | (d[p + 1] << 8);
                if (format === 0x00101004) c = [v >> 8, v >> 8, v >> 8, 255];
                else if (format === 0x00021006) c = [five(v >> 11), ((v >> 5) & 63) << 2, five(v & 31), 255];
                else c = [five((v >> 10) & 31), five((v >> 5) & 31), five(v & 31), format === 0x00061007 && !(v >> 15) ? 0 : 255];
            } else if (bits >= 48) {
                // Linear light in 13 bits, so 0x2000 is full.
                const high = (o: number) => Math.min(255, Math.round(Math.pow(Math.min(1, (d[p + o] | (d[p + o + 1] << 8)) / 0x2000), 1 / 2.2) * 255));
                c = [high(4), high(2), high(0), bits === 64 ? Math.min(255, (d[p + 6] | (d[p + 7] << 8)) >> 5) : 255];
            } else c = [d[p + 2], d[p + 1], d[p], bits === 32 && format !== 0x00022009 ? d[p + 3] : 255];
            const o = (y * width + x) * 4;
            const by = pre && c[3] ? 255 / c[3] : 1;
            for (let k = 0; k < 3; k++) rgba[o + k] = Math.min(255, c[k] * by);
            rgba[o + 3] = c[3];
        }
    return { width, height, rgba };
}
const imageText = (i: PlusImage | null) => (i?.file ? `${i.file.type.toUpperCase()}, ${bytesLabel(i.file.data.length)}` : 'a bitmap');

export function readFont(r: FieldReader, end: number): PlusFont {
    version(r);
    const size = r.f32('Size', 'EmSize', { note: 'Its em: about a capital letter’s height and a half.' });
    const unit = r.pick('Unit', 'SizeUnit', 4, UNITS, 'What its size is in.');
    const flags = r.bits('Style', 'FontStyleFlags', 4, [
        [0, 1, 'Bold', 'FontStyleBold'],
        [1, 1, 'Italic', 'FontStyleItalic'],
        [2, 1, 'Underlined', 'FontStyleUnderline'],
        [3, 1, 'Struck out', 'FontStyleStrikeout'],
    ]);
    r.u32('Reserved', 'Reserved', { note: 'Unused.' });
    const length = r.u32('Name’s length', 'Length', { show: (v) => plural(v, 'character') });
    const face = r.utf16('Font', 'FamilyName', room(r, end, length, 2), 'The font’s name.').replace(/\0.*$/s, '');
    return { kind: 'font', size, unit, bold: !!(flags & 1), italic: !!(flags & 2), underline: !!(flags & 4), strike: !!(flags & 8), face };
}

const ALIGN: Record<number, string> = { 0: 'Near (left, or top)', 1: 'Center', 2: 'Far (right, or bottom)' };
export function readFormat(r: FieldReader, end: number): PlusFormat {
    version(r);
    const flags = r.bits('Flags', 'StringFormatFlags', 4, [
        [0, 1, 'Right to left', 'StringFormatDirectionRightToLeft'],
        [1, 1, 'Down the page', 'StringFormatDirectionVertical'],
        [2, 1, 'Parts can stick out', 'StringFormatNoFitBlackBox'],
        [5, 1, 'Show control characters', 'StringFormatDisplayFormatControl'],
        [10, 1, 'This font only', 'StringFormatNoFontFallback'],
        [11, 1, 'Count spaces at the end', 'StringFormatMeasureTrailingSpaces'],
        [12, 1, 'One line', 'StringFormatNoWrap', 'Lines aren’t broken to fit.'],
        [13, 1, 'Whole lines only', 'StringFormatLineLimit'],
        [14, 1, 'Not cut to the box', 'StringFormatNoClip'],
        [31, 1, 'Skips layout', 'StringFormatBypassGDI'],
    ]);
    r.u32('Language', 'Language', { hex: true, note: 'By Windows’ number for it.' });
    const align = r.pick('Across', 'StringAlignment', 4, ALIGN);
    const line = r.pick('Down', 'LineAlign', 4, ALIGN);
    r.pick('Digits', 'DigitSubstitution', 4, { 0: 'As the user has them', 1: 'As written', 2: 'The language’s own', 3: 'The language’s traditional ones' });
    r.u32('Digits’ language', 'DigitLanguage', { hex: true });
    r.f32('First tab', 'FirstTabOffset', { note: 'From the start of the line.' });
    r.pick('Shortcut letters', 'HotkeyPrefix', 4, { 0: '& is an &', 1: '& underlines the next letter', 2: '& is left out' });
    const lead = r.f32('Room before', 'LeadingMargin', { note: 'Before a line’s text, in ems.' });
    r.f32('Room after', 'TrailingMargin', { note: 'In ems.' });
    r.f32('Letters’ spacing', 'Tracking', { note: 'How much of a letter’s width it takes: 1 is as usual.' });
    r.pick(
        'Too long',
        'Trimming',
        4,
        { 0: 'Shown anyway', 1: 'Cut at a letter', 2: 'Cut at a word', 3: 'Cut at a letter, with …', 4: 'Cut at a word, with …', 5: 'Cut in the middle, with …' },
        'What’s done with text that doesn’t fit.'
    );
    const tabs = r.u32('Tab stops', 'TabStopCount');
    const ranges = r.u32('Ranges', 'RangeCount', { note: 'Stretches of the text a program measures on their own.' });
    const most = room(r, end, tabs, 4);
    const stops = Array.from({ length: Math.min(most, 40) }, (_, i) => short(r.f32At(r.at + i * 4)));
    list(r, 'Tabs', 'TabStops', most * 4, glimpse(stops.join(', ')), 'How far each is from the last.');
    const some = room(r, end, ranges, 8);
    list(r, 'Ranges’ places', 'CharRange', some * 8, plural(some, 'range'), 'Each is its first character and how many.');
    return { kind: 'format', flags, align, line, lead };
}

const TYPES: Record<number, [string, string]> = {
    1: ['Brush', 'EmfPlusBrush'],
    2: ['Pen', 'EmfPlusPen'],
    3: ['Path', 'EmfPlusPath'],
    4: ['Region', 'EmfPlusRegion'],
    5: ['Picture', 'EmfPlusImage'],
    6: ['Font', 'EmfPlusFont'],
    7: ['Text layout', 'EmfPlusStringFormat'],
    8: ['Picture’s settings', 'EmfPlusImageAttributes'],
    9: ['Line’s end', 'EmfPlusCustomLineCap'],
};
export const OBJECT_NAMES: Record<number, string> = Object.fromEntries(Object.entries(TYPES).map(([k, v]) => [k, v[0]]));
export const objectTerm = (type: number) => TYPES[type]?.[1];

export function readObject(type: number, r: FieldReader, end: number): PlusObject | null {
    if (type === 1) return readBrush(r, end);
    if (type === 2) return readPen(r, end);
    if (type === 3) return readPath(r, end);
    if (type === 4) return readRegion(r, end);
    if (type === 5) return readImage(r, end);
    if (type === 6) return readFont(r, end);
    if (type === 7) return readFormat(r, end);
    if (type === 9) return readCap(r, end);
    if (type !== 8) return null;
    version(r);
    r.u32('Reserved', 'Reserved1', { note: 'Unused.' });
    r.pick('Past its edges', 'WrapMode', 4, WRAP);
    argb(r, 'Color past its edges', 'ClampColor', 'When it’s drawn once.');
    r.pick('Cut', 'ObjectClamp', 4, { 0: 'To a rectangle', 1: 'To the picture' });
    r.u32('Reserved', 'Reserved2', { note: 'Unused.' });
    return { kind: 'attributes' };
}
export function objectText(o: PlusObject): string {
    if (o.kind === 'brush') return brushText(o);
    if (o.kind === 'pen') return `${o.width ? `${short(o.width)} wide` : 'as thin as can be'}, ${brushText(o.brush)}`;
    if (o.kind === 'path') return plural(o.points.length / 2, 'point');
    if (o.kind === 'image') return imageText(o);
    if (o.kind === 'font')
        return `${quoted(o.face || 'any')}, ${short(o.size)} ${({ 2: 'px', 3: 'pt' } as Record<number, string>)[o.unit] ?? 'high'}${o.bold ? ', bold' : ''}${o.italic ? ', italic' : ''}`;
    if (o.kind === 'cap') return o.arrow ? 'an arrowhead' : 'a shape';
    return '';
}
