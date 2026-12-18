import { bytesLabel, field } from '../../core/bytes';
import type { Field } from '../../core/types';
import type { TagContext } from '../flv/fields';
import type { Flag } from '../pe-fields';
import { append } from '../../core/math';
import { type Budget, h, n, notBrokenDown, PastEnd, pixels, plural, type Problems, px, type SwfBits, type SwfReader, yesNo } from './reader';

/**
 * The records the SWF File Format Specification (version 19) shares between tags, each read into fields named as the
 * spec names them: shapes (their fill and line styles, gradients and shape records), morph shapes' styles, filters,
 * sound info, clip actions, buttons' records and conditions, text records, and ActionScript 1 and 2 actions, whose
 * bytecode is marked and counted, not listed.
 */

/** What reading a tag needs to know of the movie and the tags before it. */
export interface Movie {
    version: number;
    budget: Budget;
    problems: Problems;
    /** Fonts by ID: how many glyphs, and each glyph's character (when a code table gives them). */
    fonts: Map<number, { glyphs: number; codes?: number[]; wide?: boolean; name?: string }>;
    /** Every character ID defined, and the tag that defined it. */
    defined: Map<number, string>;
    /** Bitmaps fill styles fill with, by ID, and where the first is. */
    bitmaps: Map<number, string>;
    /** Character IDs other movies are asked for (ImportAssets). */
    imported: Set<number>;
    /** Each video stream's codec, by its character ID. */
    videos: Map<number, number>;
    /** Each timeline's streaming sound (null: the main one's), from its SoundStreamHead: its format × 2, plus 1 for stereo. */
    streams: Map<number | null, number>;
    /** The timeline being read: null for the main one, or a sprite's ID. */
    sprite: number | null;
    /** What's being read, for saying where a problem is: "DefineShape3 #5". */
    where: string;
    /** For the sound and video data FLV shares. */
    flv: TagContext;
}

// ---- Shapes ----------------------------------------------------------------------------------------------------------

/** Which tag a shape is in: DefineShape 1 to 4, or a morph shape (1 for DefineMorphShape, 2 for DefineMorphShape2). */
export interface ShapeKind {
    shape: 1 | 2 | 3 | 4;
    morph?: 1 | 2;
}

const FILL_TYPES: Record<number, string> = {
    0x00: 'Solid color',
    0x10: 'Linear gradient',
    0x12: 'Radial gradient',
    0x13: 'Focal radial gradient',
    0x40: 'Repeating bitmap',
    0x41: 'Clipped bitmap',
    0x42: 'Repeating bitmap, not smoothed',
    0x43: 'Clipped bitmap, not smoothed',
};

const colorKind = (k: ShapeKind) => (k.morph || k.shape >= 3 ? 'RGBA' : 'RGB');

/** FILLSTYLEARRAY or MORPHFILLSTYLEARRAY. Returns how many styles it has. */
export function fillStyles(r: SwfReader, m: Movie, k: ShapeKind): number {
    const start = r.at;
    const from = r.fields.length;
    const extends_ = k.shape >= 2 || !!k.morph;
    let count = r.u8('Count', 'FillStyleCount', extends_ ? 'How many fill styles follow: 255 says the count is in the 2 bytes after.' : 'How many fill styles follow.');
    if (count === 0xff && extends_) count = r.u16('Count, extended', 'FillStyleCountExtended', 'How many fill styles follow, for 255 or more.');
    r.list(
        8,
        (i) => i < count,
        (i) => fillStyle(r, m, k, `Fill style ${i + 1}`),
        'fill style'
    );
    r.group('Fill styles', k.morph ? 'MORPHFILLSTYLEARRAY' : 'FILLSTYLEARRAY', from, start, plural(count, 'style'), 'The fills its records pick from, counting from 1 (0 is no fill).');
    return count;
}

function fillStyle(r: SwfReader, m: Movie, k: ShapeKind, name: string): void {
    const start = r.at;
    const from = r.fields.length;
    const type = r.u8('Type', 'FillStyleType', 'What it fills with: a color, a gradient or a bitmap.', (v) => FILL_TYPES[v] ?? `${h(v)}, not a fill type`);
    if (!FILL_TYPES[type]) throw new Error(`${name} is of type ${h(type)}, which isn’t one the spec has.`);
    let value: string;
    if (type === 0) {
        if (k.morph) {
            const a = r.color('Start color', 'StartColor', 'RGBA', 'Its color at the start of the morph.');
            const b = r.color('End color', 'EndColor', 'RGBA', 'Its color at the end of the morph.');
            value = a === b ? a : `${a} to ${b}`;
        } else {
            value = r.color('Color', 'Color', colorKind(k));
        }
    } else if (type < 0x40) {
        const note =
            'Where the gradient goes. It’s drawn across a square 32,768 twips (1,638.4 px) wide centered on 0, then placed by this: a linear one from left to right, a radial one from the center out.';
        if (k.morph) {
            r.matrix('Start gradient matrix', 'StartGradientMatrix', note);
            r.matrix('End gradient matrix', 'EndGradientMatrix', 'Where the gradient goes at the end of the morph.');
        } else {
            r.matrix('Gradient matrix', 'GradientMatrix', note);
        }
        const stops = gradient(r, k, type === 0x13);
        value = `${FILL_TYPES[type]}, ${plural(stops, 'stop')}`;
    } else {
        const id = r.u16('Bitmap', 'BitmapId', 'The character ID of the bitmap it fills with. 65,535 is none.', (v) => (v === 0xffff ? 'None' : `#${v}`));
        // Checked once every tag is read: some tools write a shape before the bitmap it fills with.
        if (id !== 0xffff && !m.bitmaps.has(id)) m.bitmaps.set(id, m.where);
        const note = 'How the bitmap is placed. Its pixels are a twip each until this scales them: a scale of 20 shows them at their own size.';
        if (k.morph) {
            r.matrix('Start bitmap matrix', 'StartBitmapMatrix', note);
            r.matrix('End bitmap matrix', 'EndBitmapMatrix', 'How the bitmap is placed at the end of the morph.');
        } else {
            r.matrix('Bitmap matrix', 'BitmapMatrix', note);
        }
        value = `${FILL_TYPES[type]} ${id === 0xffff ? '(none)' : `#${id}`}`;
    }
    r.group(name, k.morph ? 'MORPHFILLSTYLE' : 'FILLSTYLE', from, start, value);
}

/** GRADIENT, FOCALGRADIENT or MORPHGRADIENT. Returns how many stops it has. */
function gradient(r: SwfReader, k: ShapeKind, focal: boolean): number {
    const start = r.at;
    const from = r.fields.length;
    const b = r.bits();
    b.ub(
        'Spread',
        'SpreadMode',
        2,
        'What’s drawn past the gradient’s ends: its end colors (pad), the gradient mirrored (reflect), or the gradient again (repeat).',
        (v) => ['Pad', 'Reflect', 'Repeat', 'Reserved'][v]
    );
    b.ub(
        'Color mixing',
        'InterpolationMode',
        2,
        'How the colors between stops are worked out: in plain RGB, or in linear RGB (lighter in the middle).',
        (v) => ['Normal RGB', 'Linear RGB', 'Reserved', 'Reserved'][v]
    );
    const count = b.ub('Stops', 'NumGradients', 4, 'How many color stops follow: up to 8 before SWF 8, up to 15 from it.');
    b.done();
    for (let i = 0; i < count; i++) {
        const s = r.at;
        const f = r.fields.length;
        if (k.morph) {
            const r0 = r.u8('Start position', 'StartRatio', 'Where the stop is at the start of the morph, from 0 (the gradient’s start) to 255 (its end).');
            const c0 = r.color('Start color', 'StartColor', 'RGBA');
            r.u8('End position', 'EndRatio', 'Where the stop is at the end of the morph.');
            r.color('End color', 'EndColor', 'RGBA');
            r.group(`Stop ${i + 1}`, 'MORPHGRADRECORD', f, s, `${c0} at ${r0}`);
        } else {
            const ratio = r.u8('Position', 'Ratio', 'Where the stop is, from 0 (the gradient’s start) to 255 (its end).');
            const color = r.color('Color', 'Color', colorKind(k));
            r.group(`Stop ${i + 1}`, 'GRADRECORD', f, s, `${color} at ${ratio}`);
        }
    }
    if (focal) {
        const note = 'Where the gradient’s focus is, from −1 (its left edge) through 0 (the center) to 1 (its right edge).';
        if (k.morph) {
            r.fixed8('Start focal point', 'StartFocalPoint', note);
            r.fixed8('End focal point', 'EndFocalPoint', 'Where the focus is at the end of the morph.');
        } else {
            r.fixed8('Focal point', 'FocalPoint', note);
        }
    }
    r.group('Gradient', k.morph ? 'MORPHGRADIENT' : focal ? 'FOCALGRADIENT' : 'GRADIENT', from, start, plural(count, 'stop'), 'Its color stops, from start to end.');
    return count;
}

/** LINESTYLEARRAY or MORPHLINESTYLEARRAY. Returns how many styles it has. */
export function lineStyles(r: SwfReader, m: Movie, k: ShapeKind): number {
    const start = r.at;
    const from = r.fields.length;
    const extends_ = k.shape >= 2 || !!k.morph;
    let count = r.u8('Count', 'LineStyleCount', extends_ ? 'How many line styles follow: 255 says the count is in the 2 bytes after.' : 'How many line styles follow.');
    if (count === 0xff && extends_) count = r.u16('Count, extended', 'LineStyleCountExtended', 'How many line styles follow, for 255 or more.');
    const two = k.shape === 4 || k.morph === 2;
    r.list(
        two ? 14 : 5,
        (i) => i < count,
        (i) => (two ? lineStyle2(r, m, k, i + 1) : lineStyle(r, k, i + 1)),
        'line style'
    );
    r.group('Line styles', k.morph ? 'MORPHLINESTYLEARRAY' : 'LINESTYLEARRAY', from, start, plural(count, 'style'), 'The lines its records pick from, counting from 1 (0 is no line).');
    return count;
}

function lineStyle(r: SwfReader, k: ShapeKind, i: number): void {
    const start = r.at;
    const from = r.fields.length;
    let value: string;
    if (k.morph) {
        const w = r.u16('Start width', 'StartWidth', 'How thick the line is at the start of the morph, in twips (a twentieth of a pixel).', pixels);
        r.u16('End width', 'EndWidth', 'How thick it is at the end of the morph, in twips.', pixels);
        const c = r.color('Start color', 'StartColor', 'RGBA');
        r.color('End color', 'EndColor', 'RGBA');
        value = `${pixels(w)}, ${c}`;
    } else {
        const w = r.u16('Width', 'Width', 'How thick the line is, in twips (a twentieth of a pixel).', pixels);
        value = `${pixels(w)}, ${r.color('Color', 'Color', colorKind(k))}`;
    }
    r.group(`Line style ${i}`, k.morph ? 'MORPHLINESTYLE' : 'LINESTYLE', from, start, value);
}

const CAPS = ['Round', 'None', 'Square', 'Reserved'];
const JOINS = ['Round', 'Bevel', 'Miter', 'Reserved'];

/** LINESTYLE2 or MORPHLINESTYLE2: a width, how ends and corners are drawn, and a color or a fill. */
function lineStyle2(r: SwfReader, m: Movie, k: ShapeKind, i: number): void {
    const start = r.at;
    const from = r.fields.length;
    let w: number;
    if (k.morph) {
        w = r.u16('Start width', 'StartWidth', 'How thick the line is at the start of the morph, in twips (a twentieth of a pixel).', pixels);
        r.u16('End width', 'EndWidth', 'How thick it is at the end of the morph, in twips.', pixels);
    } else {
        w = r.u16('Width', 'Width', 'How thick the line is, in twips (a twentieth of a pixel).', pixels);
    }
    const b = r.bits();
    b.ub('Start cap', 'StartCapStyle', 2, 'How the line’s start is drawn: rounded, cut off square at the end, or squared past it.', (v) => CAPS[v]);
    const join = b.ub('Corners', 'JoinStyle', 2, 'How corners are drawn: rounded, cut off (bevel), or pointed up to a limit (miter).', (v) => JOINS[v]);
    const fill = b.ub('Has a fill', 'HasFillFlag', 1, 'Whether the line is drawn with a fill style (a gradient or a bitmap) rather than a color.', yesNo);
    b.ub('Doesn’t scale across', 'NoHScaleFlag', 1, 'Whether the line keeps its thickness when the shape is stretched across.', yesNo);
    b.ub('Doesn’t scale down', 'NoVScaleFlag', 1, 'Whether the line keeps its thickness when the shape is stretched up and down.', yesNo);
    b.ub('Pixel hinting', 'PixelHintingFlag', 1, 'Whether the line’s edges are moved onto whole pixels, to look sharp.', yesNo);
    b.ub('Reserved', 'Reserved', 5, 'Not used: should be 0.');
    b.ub('Not closed', 'NoClose', 1, 'Whether a path that ends where it starts is left with two ends, rather than joined.', yesNo);
    b.ub('End cap', 'EndCapStyle', 2, 'How the line’s end is drawn.', (v) => CAPS[v]);
    b.done();
    if (join === 2) r.fixed8('Miter limit', 'MiterLimitFactor', 'How far a mitered corner may point, as a multiple of the line’s thickness: past it, it’s cut off. 8.8 fixed point.');
    let value = pixels(w);
    if (!fill) {
        if (k.morph) {
            value += `, ${r.color('Start color', 'StartColor', 'RGBA')}`;
            r.color('End color', 'EndColor', 'RGBA');
        } else {
            value += `, ${r.color('Color', 'Color', 'RGBA')}`;
        }
    } else {
        fillStyle(r, m, k, 'Fill');
        value += ', filled';
    }
    r.group(`Line style ${i}`, k.morph ? 'MORPHLINESTYLE2' : 'LINESTYLE2', from, start, value);
}

/** Fields made from bits since `from`, grouped under one that covers the bytes they touch. */
function bitGroup(r: SwfReader, name: string, term: string, from: number, startBit: number, endBit: number, value?: string, note?: string): void {
    if (r.quiet) return;
    const children = r.fields.splice(from);
    const offset = startBit >> 3;
    r.push({ name, offset, length: ((endBit + 7) >> 3) - offset, value, term, note, children });
}

/** The styles a shape's records may pick from (null: not checked, as in a morph's end shape). */
interface Styles {
    fills: number;
    lines: number;
}

/**
 * SHAPERECORDs to the end record: style changes (a move, new fills or lines, new styles) and edges (lines and curves),
 * bit-packed one after another. The pen's place is followed, so each edge says where it goes. Returns how many records.
 */
function shapeRecords(r: SwfReader, m: Movie, k: ShapeKind, styles: Styles | null, fillBits: number, lineBits: number): number {
    const start = r.at;
    const from = r.fields.length;
    let b: SwfBits = r.bits();
    let x = 0;
    let y = 0;
    let count = 0;
    const allowed = r.quiet ? 0 : r.budget.allow(7);
    const wasQuiet = r.quiet;
    let quietFrom = -1;
    const coordinate = () => `(${px(x)}, ${px(y)}) px`;
    try {
        for (;;) {
            if (count === allowed && !r.quiet) {
                r.quiet = true;
                quietFrom = b.position >> 3;
            }
            const recordBit = b.position;
            const recordFrom = r.fields.length;
            const edge = b.ub('Edge', 'TypeFlag', 1, '1 for an edge (a line or a curve); 0 for a change of style or place, or the end.', (v) => (v ? 'Yes' : 'No'));
            count++;
            if (!edge) {
                if (b.peek(5) === 0) {
                    b.ub('End of shape', 'EndOfShape', 5, 'Five 0 bits after the 0 above: the records end here.', () => 'End');
                    bitGroup(r, 'End', 'ENDSHAPERECORD', recordFrom, recordBit, b.position, 'End of the shape');
                    break;
                }
                const newStyles = b.ub('New styles', 'StateNewStyles', 1, 'Whether new fill and line styles follow, replacing the ones before (DefineShape2 and later).', yesNo);
                const line = b.ub('Changes the line', 'StateLineStyle', 1, 'Whether a line style follows.', yesNo);
                const fill1 = b.ub('Changes fill 1', 'StateFillStyle1', 1, 'Whether fill style 1 follows.', yesNo);
                const fill0 = b.ub('Changes fill 0', 'StateFillStyle0', 1, 'Whether fill style 0 follows.', yesNo);
                const move = b.ub('Moves', 'StateMoveTo', 1, 'Whether the pen moves (without drawing) before the next edge.', yesNo);
                const parts: string[] = [];
                if (move) {
                    const bits = b.ub('Move bits', 'MoveBits', 5, 'How many bits each of the two values after takes.');
                    x = b.sb('Move to x', 'MoveDeltaX', bits, 'Where the pen moves to across, from the shape’s origin, in twips (a twentieth of a pixel).', pixels);
                    y = b.sb('Move to y', 'MoveDeltaY', bits, 'Where the pen moves to down, from the shape’s origin, in twips.', pixels);
                    parts.push(`move to ${coordinate()}`);
                }
                const pick = (name: string, term: string, bits: number, have: number | undefined, note: string, what: string, kind: string) => {
                    const v = b.ub(name, term, bits, note, (v) => (v ? `${what} ${v}` : 'None'));
                    if (have !== undefined && v > have) m.problems.add(kind, m.where);
                    parts.push(v ? `${what.toLowerCase()} ${v}` : `no ${what.toLowerCase()}`);
                };
                if (fill0)
                    pick(
                        'Fill 0',
                        'FillStyle0',
                        fillBits,
                        styles?.fills,
                        'The fill to the left of the edges that follow, as they’re drawn: a fill style’s number, from 1 (0 is none).',
                        'Fill',
                        'fill-style'
                    );
                if (fill1) pick('Fill 1', 'FillStyle1', fillBits, styles?.fills, 'The fill to the right of the edges that follow: a fill style’s number, from 1 (0 is none).', 'Fill', 'fill-style');
                if (line) pick('Line', 'LineStyle', lineBits, styles?.lines, 'The line the edges that follow are drawn with: a line style’s number, from 1 (0 is none).', 'Line', 'line-style');
                if (newStyles) {
                    b.done();
                    const fills = fillStyles(r, m, k);
                    const lines = lineStyles(r, m, k);
                    if (styles) styles = { fills, lines };
                    const nb = r.bits();
                    fillBits = nb.ub('Fill bits', 'NumFillBits', 4, 'How many bits a fill style’s number takes in the records after.');
                    lineBits = nb.ub('Line bits', 'NumLineBits', 4, 'How many bits a line style’s number takes in the records after.');
                    nb.done();
                    b = r.bits();
                    parts.push('new styles');
                }
                bitGroup(r, move && parts.length === 1 ? 'Move' : 'Style change', 'STYLECHANGERECORD', recordFrom, recordBit, newStyles ? r.at * 8 : b.position, parts.join(', '));
                continue;
            }
            const straight = b.ub('Straight', 'StraightFlag', 1, '1 for a straight line, 0 for a curve.', (v) => (v ? 'Yes: a line' : 'No: a curve'));
            const bits = b.ub('Bits per value', 'NumBits', 4, 'How many bits each value after takes, less 2.', (v) => `${v + 2} bits`) + 2;
            if (straight) {
                const general = b.ub('Diagonal', 'GeneralLineFlag', 1, '1 for a line that goes both across and down; 0 for one that goes only one way.', yesNo);
                const vertical = general ? 0 : b.ub('Up or down', 'VertLineFlag', 1, 'For a line that goes only one way: 1 if it goes up or down, 0 if across.', yesNo);
                const dx = general || !vertical ? b.sb('Across', 'DeltaX', bits, 'How far the line goes across (left, if negative), in twips.', pixels) : 0;
                const dy = general || vertical ? b.sb('Down', 'DeltaY', bits, 'How far the line goes down (up, if negative), in twips.', pixels) : 0;
                x += dx;
                y += dy;
                bitGroup(r, 'Line', 'STRAIGHTEDGERECORD', recordFrom, recordBit, b.position, `to ${coordinate()}`);
            } else {
                const cx = b.sb('Control across', 'ControlDeltaX', bits, 'How far the curve’s control point is across from where the curve starts, in twips. The curve bends toward it.', pixels);
                const cy = b.sb('Control down', 'ControlDeltaY', bits, 'How far the control point is down from where the curve starts, in twips.', pixels);
                const ax = b.sb('End across', 'AnchorDeltaX', bits, 'How far the curve’s end is across from its control point, in twips.', pixels);
                const ay = b.sb('End down', 'AnchorDeltaY', bits, 'How far the curve’s end is down from its control point, in twips.', pixels);
                const control = `(${px(x + cx)}, ${px(y + cy)})`;
                x += cx + ax;
                y += cy + ay;
                bitGroup(r, 'Curve', 'CURVEDEDGERECORD', recordFrom, recordBit, b.position, `to ${coordinate()}, bending toward ${control}`);
            }
        }
    } catch (e) {
        r.quiet = wasQuiet;
        if (e instanceof PastEnd) throw new Error('Its shape records run past the end of the shape, with no end record.');
        throw e;
    }
    b.done();
    r.quiet = wasQuiet;
    if (quietFrom >= 0) r.push(notBrokenDown(quietFrom, r.at - quietFrom, `${plural(count - allowed, 'record')} more`));
    r.group('Shape records', 'ShapeRecords', from, start, plural(count, 'record'), 'The shape’s outline, record by record: moves and style changes, lines and curves, then an end record.');
    return count;
}

/** SHAPEWITHSTYLE: fill styles, line styles, how many bits pick them, then the shape records. */
export function shapeWithStyle(r: SwfReader, m: Movie, k: ShapeKind): void {
    const start = r.at;
    const from = r.fields.length;
    const fills = fillStyles(r, m, k);
    const lines = lineStyles(r, m, k);
    const b = r.bits();
    const fillBits = b.ub('Fill bits', 'NumFillBits', 4, 'How many bits a fill style’s number takes in the records.');
    const lineBits = b.ub('Line bits', 'NumLineBits', 4, 'How many bits a line style’s number takes in the records.');
    b.done();
    const records = shapeRecords(r, m, k, { fills, lines }, fillBits, lineBits);
    r.group('Shape', 'Shapes', from, start, `${plural(fills, 'fill')}, ${plural(lines, 'line')}, ${plural(records, 'record')}`, 'The styles it’s drawn with, then its outline.');
}

/** SHAPE (a font's glyph, a morph's start or end): how many bits pick styles, then records. No styles of its own. */
export function shape(r: SwfReader, m: Movie, k: ShapeKind, name: string, term: string, styles: Styles | null, note: string, value?: string): number {
    const start = r.at;
    const from = r.fields.length;
    const b = r.bits();
    const fillBits = b.ub('Fill bits', 'NumFillBits', 4, 'How many bits a fill style’s number takes in the records.');
    const lineBits = b.ub('Line bits', 'NumLineBits', 4, 'How many bits a line style’s number takes in the records.');
    b.done();
    const records = shapeRecords(r, m, k, styles, fillBits, lineBits);
    r.group(name, term, from, start, value ?? plural(records, 'record'), note);
    return records;
}

// ---- Filters and blend modes -----------------------------------------------------------------------------------------

export const BLEND_MODES = ['Normal', 'Normal', 'Layer', 'Multiply', 'Screen', 'Lighten', 'Darken', 'Difference', 'Add', 'Subtract', 'Invert', 'Alpha', 'Erase', 'Overlay', 'Hard light'];

export const blendMode = (r: SwfReader, term: string) =>
    r.u8('Blend mode', term, 'How it’s mixed with what’s behind it: normal, or as layers mix in a paint program (multiply, screen, lighten…).', (v) => BLEND_MODES[v] ?? `${v}, not a blend mode`);

const FILTERS: [string, string][] = [
    ['Drop shadow', 'DROPSHADOWFILTER'],
    ['Blur', 'BLURFILTER'],
    ['Glow', 'GLOWFILTER'],
    ['Bevel', 'BEVELFILTER'],
    ['Gradient glow', 'GRADIENTGLOWFILTER'],
    ['Convolution', 'CONVOLUTIONFILTER'],
    ['Color matrix', 'COLORMATRIXFILTER'],
    ['Gradient bevel', 'GRADIENTBEVELFILTER'],
];

/** FILTERLIST: how many, then each filter. */
export function filterList(r: SwfReader, term: string): void {
    const start = r.at;
    const from = r.fields.length;
    const count = r.u8('Count', 'NumberOfFilters', 'How many filters follow, applied in order.');
    const names: string[] = [];
    for (let i = 0; i < count; i++) names.push(filter(r, i + 1));
    r.group('Filters', term, from, start, names.join(', ') || 'None', 'Effects drawn over it, one after another: shadows, blurs, glows and bevels.');
}

function filter(r: SwfReader, i: number): string {
    const start = r.at;
    const from = r.fields.length;
    const id = r.u8('Filter', 'FilterID', 'Which filter: its parameters follow.', (v) => FILTERS[v]?.[0] ?? `${v}, not a filter`);
    const kind = FILTERS[id];
    if (!kind) throw new Error(`Filter ${i} is number ${id}, which isn’t one the spec has.`);
    const blur = () => {
        r.fixed('Blur across', 'BlurX', 'How far it’s blurred across, in pixels. 16.16 fixed point.');
        r.fixed('Blur down', 'BlurY', 'How far it’s blurred up and down, in pixels.');
    };
    const angle = () => {
        r.fixed('Angle', 'Angle', 'Which way the shadow or light falls, in radians.', (v) => `${+((v * 180) / Math.PI).toFixed(2)}°`);
        r.fixed('Distance', 'Distance', 'How far the shadow or light is from it, in pixels.');
    };
    const strength = () => r.fixed8('Strength', 'Strength', 'How strong it is: 1 as it is, more to make it stronger. 8.8 fixed point.');
    const flags = (inner: string, innerTerm: string, onTop: boolean) => {
        const b = r.bits();
        b.ub(inner, innerTerm, 1, 'Whether it’s drawn inside the shape rather than outside.', yesNo);
        b.ub('Knockout', 'Knockout', 1, 'Whether the shape itself is left out, leaving only the effect.', yesNo);
        b.ub('Composite source', 'CompositeSource', 1, 'Whether the shape is drawn with the effect: always 1.', yesNo);
        if (onTop) b.ub('On top', 'OnTop', 1, 'Whether the bevel is drawn over the shape.', yesNo);
        b.ub('Passes', 'Passes', onTop ? 4 : 5, 'How many times the blur is applied: more is smoother.');
        b.done();
    };
    switch (id) {
        case 0:
            r.color('Shadow color', 'DropShadowColor', 'RGBA');
            blur();
            angle();
            strength();
            flags('Inner shadow', 'InnerShadow', false);
            break;
        case 1: {
            blur();
            const b = r.bits();
            b.ub('Passes', 'Passes', 5, 'How many times the blur is applied: more is smoother.');
            b.ub('Reserved', 'Reserved', 3, 'Not used: should be 0.');
            b.done();
            break;
        }
        case 2:
            r.color('Glow color', 'GlowColor', 'RGBA');
            blur();
            strength();
            flags('Inner glow', 'InnerGlow', false);
            break;
        case 3:
            r.color('Shadow color', 'ShadowColor', 'RGBA');
            r.color('Highlight color', 'HighlightColor', 'RGBA');
            blur();
            angle();
            strength();
            flags('Inner shadow', 'InnerShadow', true);
            break;
        case 4:
        case 7: {
            const colors = r.u8('Colors', 'NumColors', 'How many colors the gradient has.');
            for (let c = 0; c < colors; c++) r.color(`Color ${c + 1}`, 'GradientColors', 'RGBA');
            for (let c = 0; c < colors; c++) r.u8(`Position ${c + 1}`, 'GradientRatio', 'Where the color is in the gradient, from 0 to 255.');
            blur();
            angle();
            strength();
            flags('Inner shadow', 'InnerShadow', true);
            break;
        }
        case 5: {
            const w = r.u8('Columns', 'MatrixX', 'How many columns the matrix has.');
            const hgt = r.u8('Rows', 'MatrixY', 'How many rows the matrix has.');
            r.f32('Divisor', 'Divisor', 'What each sum is divided by.');
            r.f32('Bias', 'Bias', 'What’s added to each sum after it’s divided.');
            for (let c = 0; c < w * hgt; c++) r.f32(`Matrix value ${c + 1}`, 'Matrix', 'How much the pixel at this place around each pixel counts, row by row.');
            r.color('Default color', 'DefaultColor', 'RGBA', 'The color of pixels past the edges, unless they’re clamped.');
            const b = r.bits();
            b.ub('Reserved', 'Reserved', 6, 'Not used: should be 0.');
            b.ub('Clamp', 'Clamp', 1, 'Whether pixels past the edges are taken as the edge’s.', yesNo);
            b.ub('Keeps alpha', 'PreserveAlpha', 1, 'Whether transparency is left as it is.', yesNo);
            b.done();
            break;
        }
        case 6:
            for (let c = 0; c < 20; c++) r.f32(`Matrix value ${c + 1}`, 'Matrix', 'Four rows of five: each row makes red, green, blue or alpha from the four channels and a constant.');
            break;
    }
    r.group(`Filter ${i}`, kind[1], from, start, kind[0]);
    return kind[0];
}

// ---- Sounds ------------------------------------------------------------------------------------------------------------

const SOUND_INFO_FLAGS: Flag[] = [
    [0x20, 'Stops it', 'SyncStop', 'Whether this stops the sound rather than starting it.'],
    [0x10, 'Not again if playing', 'SyncNoMultiple', 'Whether the sound is left alone if it’s already playing.'],
    [0x08, 'Has an envelope', 'HasEnvelope', 'Whether points that change its volume over time follow.'],
    [0x04, 'Loops', 'HasLoops', 'Whether a count of times to play it follows.'],
    [0x02, 'Has an end point', 'HasOutPoint', 'Whether the sample to stop at follows.'],
    [0x01, 'Has a start point', 'HasInPoint', 'Whether the sample to start from follows.'],
];

/** SOUNDINFO: whether to stop or start it, from and to where, how many times, and its volume over time. */
export function soundInfo(r: SwfReader, name = 'Sound info', term = 'SoundInfo'): string {
    const start = r.at;
    const from = r.fields.length;
    const f = r.flags('Flags', 'SoundInfo', 1, SOUND_INFO_FLAGS, 'What follows, and whether this starts or stops the sound. The top 2 bits are reserved.');
    const parts: string[] = [f & 0x20 ? 'Stop' : 'Start'];
    if (f & 0x01) parts.push(`from sample ${n(r.u32('Start point', 'InPoint', 'The sample to start from, counted at 44 kHz.'))}`);
    if (f & 0x02) parts.push(`to sample ${n(r.u32('End point', 'OutPoint', 'The sample to stop at, counted at 44 kHz.'))}`);
    if (f & 0x04) parts.push(`${plural(r.u16('Times played', 'LoopCount', 'How many times the sound plays.'), 'time')}`);
    if (f & 0x08) {
        const points = r.u8('Envelope points', 'EnvPoints', 'How many volume points follow.');
        for (let i = 0; i < points; i++) {
            const s = r.at;
            const g = r.fields.length;
            const at = r.u32('Position', 'Pos44', 'Where the point is, as a sample counted at 44 kHz.');
            const left = r.u16('Left volume', 'LeftLevel', 'The left channel’s volume, from 0 to 32,768 (full).');
            const right = r.u16('Right volume', 'RightLevel', 'The right channel’s volume, from 0 to 32,768 (full).');
            r.group(`Point ${i + 1}`, 'SOUNDENVELOPE', g, s, `${n(at)}: left ${Math.round((left / 32768) * 100)}%, right ${Math.round((right / 32768) * 100)}%`);
        }
        parts.push(`${plural(points, 'volume point')}`);
    }
    const value = parts.join(', ');
    r.group(name, term, from, start, value, 'How to play it.');
    return value;
}

// ---- Clip actions --------------------------------------------------------------------------------------------------------

/** CLIPEVENTFLAGS, as a 32-bit number of its bytes in order: the first 16 in every version, the rest from SWF 6. */
const CLIP_EVENTS: Flag[] = [
    [0x80000000, 'Key up', 'ClipEventKeyUp', 'A key is let go.'],
    [0x40000000, 'Key down', 'ClipEventKeyDown', 'A key is pressed.'],
    [0x20000000, 'Mouse up', 'ClipEventMouseUp', 'The mouse button is let go.'],
    [0x10000000, 'Mouse down', 'ClipEventMouseDown', 'The mouse button is pressed.'],
    [0x08000000, 'Mouse move', 'ClipEventMouseMove', 'The mouse moves.'],
    [0x04000000, 'Unload', 'ClipEventUnload', 'The clip is taken off the stage.'],
    [0x02000000, 'Enter frame', 'ClipEventEnterFrame', 'Each frame.'],
    [0x01000000, 'Load', 'ClipEventLoad', 'The clip is loaded.'],
    [0x00800000, 'Drag over', 'ClipEventDragOver', 'The mouse is dragged over it with the button down.'],
    [0x00400000, 'Roll out', 'ClipEventRollOut', 'The mouse leaves it.'],
    [0x00200000, 'Roll over', 'ClipEventRollOver', 'The mouse comes over it.'],
    [0x00100000, 'Release outside', 'ClipEventReleaseOutside', 'The mouse button is pressed on it and let go off it.'],
    [0x00080000, 'Release', 'ClipEventRelease', 'The mouse button is let go over it.'],
    [0x00040000, 'Press', 'ClipEventPress', 'The mouse button is pressed over it.'],
    [0x00020000, 'Initialize', 'ClipEventInitialize', 'The clip is set up, before its first frame.'],
    [0x00010000, 'Data', 'ClipEventData', 'Data it asked for has come.'],
    [0x00000400, 'Construct', 'ClipEventConstruct', 'The clip is made (SWF 7 and later).'],
    [0x00000200, 'Key press', 'ClipEventKeyPress', 'A given key is pressed: its code follows.'],
    [0x00000100, 'Drag out', 'ClipEventDragOut', 'The mouse is dragged off it with the button down.'],
];

function clipEvents(r: SwfReader, name: string, term: string, note: string): number {
    const size = r.version >= 6 ? 4 : 2;
    const flags = size === 4 ? CLIP_EVENTS : CLIP_EVENTS.filter(([bit]) => bit >= 0x10000).map(([bit, a, b, c]): Flag => [bit >>> 16, a, b, c]);
    const v = r.flags(name, term, size, flags, note, (at) =>
        size === 4 ? ((r.data[at] << 24) | (r.data[at + 1] << 16) | (r.data[at + 2] << 8) | r.data[at + 3]) >>> 0 : (r.data[at] << 8) | r.data[at + 1]
    );
    return size === 4 ? v : v << 16;
}

const eventWords = (v: number) =>
    CLIP_EVENTS.filter(([bit]) => (v & bit) >>> 0 === bit)
        .map(([, w]) => w.toLowerCase())
        .join(', ') || 'no events';

/** CLIPACTIONS: every event it has actions for, then each event's actions, to an end flag. */
export function clipActions(r: SwfReader, m: Movie): void {
    const start = r.at;
    const from = r.fields.length;
    r.u16('Reserved', 'Reserved', 'Not used: should be 0.');
    clipEvents(r, 'All events', 'AllEventFlags', 'Every event the actions after are for.');
    const size = r.version >= 6 ? 4 : 2;
    let count = 0;
    for (; r.left; count++) {
        const end = size === 4 ? r.view.getUint32(r.at, true) : r.view.getUint16(r.at, true);
        if (r.left >= size && end === 0) break;
        const s = r.at;
        const g = r.fields.length;
        const events = clipEvents(r, 'Events', 'EventFlags', 'The events these actions run on.');
        const length = r.u32('Size', 'ActionRecordSize', 'How many bytes follow in this record: the key code (if any), then the actions.', bytesLabel);
        if (length > r.left) throw new Error(`Its clip action ${count + 1} says it’s ${bytesLabel(length)}, more than the tag has left.`);
        const sub = r.sub(length);
        if (events & 0x200) sub.u8('Key', 'KeyCode', 'The key the actions run on.', keyName);
        actions(sub, m, 'Actions', 'Actions');
        if (sub.left) sub.bytes('Unused', undefined, sub.left, 'After the actions’ end, inside the record’s size.');
        append(r.fields, sub.fields);
        r.at = sub.end;
        r.group(`Clip action ${count + 1}`, 'CLIPACTIONRECORD', g, s, eventWords(events));
    }
    if (r.left) r.bytes('End of clip actions', 'ClipActionEndFlag', size, `${size === 4 ? 'Four' : 'Two'} 0 bytes: the clip actions end here.`, 'End');
    else m.problems.add('clip-actions-unended', m.where);
    r.group('Clip actions', 'ClipActions', from, start, plural(count, 'event handler'), 'ActionScript 1 or 2 run when things happen to the clip: it’s loaded, a key is pressed, the mouse moves…');
}

const KEYS: Record<number, string> = {
    1: 'Left',
    2: 'Right',
    3: 'Home',
    4: 'End',
    5: 'Insert',
    6: 'Delete',
    8: 'Backspace',
    13: 'Enter',
    14: 'Up',
    15: 'Down',
    16: 'Page up',
    17: 'Page down',
    18: 'Tab',
    19: 'Escape',
};
export const keyName = (v: number) => KEYS[v] ?? (v === 32 ? 'Space' : v > 32 && v < 127 ? `“${String.fromCharCode(v)}”` : String(v));

// ---- Actions ---------------------------------------------------------------------------------------------------------------

/**
 * ACTIONRECORDs to the 0 that ends them: ActionScript 1 or 2 bytecode for AVM1. Each is a code (and from 0x80, a
 * 16-bit length and data); they're counted, and the constant pool's strings read, but not listed.
 */
export function actions(r: SwfReader, m: Movie, name: string, term: string): void {
    const start = r.at;
    let at = r.at;
    let count = 0;
    let ended = false;
    const strings: string[] = [];
    let pooled = 0;
    while (at < r.end) {
        const code = r.data[at];
        if (code === 0) {
            ended = true;
            break;
        }
        count++;
        if (code < 0x80) {
            at++;
            continue;
        }
        if (at + 3 > r.end) {
            at = r.end;
            break;
        }
        const length = r.data[at + 1] | (r.data[at + 2] << 8);
        const body = at + 3;
        const next = Math.min(body + length, r.end);
        if (body + length > r.end) m.problems.add('action-past', m.where);
        if (code === 0x88 && length >= 2) {
            // ActionConstantPool: how many strings, then each, ending with a 0.
            const total = r.data[body] | (r.data[body + 1] << 8);
            let p = body + 2;
            for (let i = 0; i < total && p < next; i++) {
                let stop = p;
                while (stop < next && r.data[stop]) stop++;
                if (strings.length < 200) strings.push(r.text(r.data.subarray(p, stop)));
                pooled++;
                p = stop + 1;
            }
        }
        at = next;
    }
    if (at > start || !ended) {
        const f = field(
            name,
            start,
            at - start,
            `${plural(count, 'action')}${pooled ? `, ${plural(pooled, 'string')} in its constant pool` : ''}`,
            'ActionScript 1 or 2, as bytecode for Flash Player’s first virtual machine (AVM1): each action a code, and from 0x80 its length and data. Counted, not listed: .chimera doesn’t decompile.',
            term
        );
        if (strings.length) f.facts = [['Constant pool', strings.map((s) => JSON.stringify(s)).join(', ') + (pooled > strings.length ? `, and ${n(pooled - strings.length)} more` : '')]];
        r.at = at;
        r.push(f);
    }
    if (ended) r.u8('End of actions', 'ActionEndFlag', 'A 0 byte: the actions end here.', () => 'End');
    else m.problems.add('actions-unended', m.where);
}

// ---- Buttons ---------------------------------------------------------------------------------------------------------------

const BUTTON_STATES: Flag[] = [
    [0x08, 'Hit area', 'ButtonStateHitTest', 'Part of the area the mouse is tested against: not drawn.'],
    [0x04, 'Down', 'ButtonStateDown', 'Shown while the button is pressed.'],
    [0x02, 'Over', 'ButtonStateOver', 'Shown while the mouse is over it.'],
    [0x01, 'Up', 'ButtonStateUp', 'Shown when nothing’s happening to it.'],
];
const BUTTON2_FLAGS: Flag[] = [
    [0x20, 'Has a blend mode', 'ButtonHasBlendMode', 'Whether a blend mode follows.'],
    [0x10, 'Has filters', 'ButtonHasFilterList', 'Whether a list of filters follows.'],
    ...BUTTON_STATES,
];

/** BUTTONRECORDs to the 0 that ends them: which character each state of the button shows, and where. */
export function buttonRecords(r: SwfReader, m: Movie, two: boolean): void {
    const start = r.at;
    const from = r.fields.length;
    const count = r.list(
        two ? 26 : 22,
        () => r.left > 0 && r.data[r.at] !== 0,
        (i) => {
            const s = r.at;
            const g = r.fields.length;
            const f = r.flags('States', 'ButtonRecordFlags', 1, two ? BUTTON2_FLAGS : BUTTON_STATES, 'Which of the button’s states show this character.');
            const id = r.u16('Character', 'CharacterID', 'The character ID of what’s shown.', (v) => `#${v}`);
            if (!m.defined.has(id) && !m.imported.has(id)) m.problems.add('character', m.where);
            const depth = r.u16('Depth', 'PlaceDepth', 'Which layer it’s drawn on, within the button: higher is in front.');
            r.matrix('Matrix', 'PlaceMatrix');
            if (two) {
                r.cxform('Color transform', 'ColorTransform', true);
                if (f & 0x10) filterList(r, 'FilterList');
                if (f & 0x20) blendMode(r, 'BlendMode');
            }
            const states = BUTTON_STATES.filter(([bit]) => f & bit)
                .map(([, w]) => w.toLowerCase())
                .join(', ');
            r.group(`Record ${i + 1}`, 'BUTTONRECORD', g, s, `#${id} at depth ${depth}: ${states || 'no state'}`);
        },
        'record'
    );
    if (r.left) r.u8('End of records', 'CharacterEndFlag', 'A 0 byte: the records end here.', () => 'End');
    else m.problems.add('button-unended', m.where);
    r.group('Characters', 'Characters', from, start, plural(count, 'record'), 'What the button shows in each of its states, and the area that takes the mouse.');
}

const CONDITIONS: [string, string, string][] = [
    ['Idle to over down', 'CondIdleToOverDown', 'The mouse is dragged onto it with the button down (for buttons tracked as menus).'],
    ['Out down to idle', 'CondOutDownToIdle', 'The mouse button is let go off it, after being pressed on it.'],
    ['Out down to over down', 'CondOutDownToOverDown', 'The mouse comes back over it with the button still down.'],
    ['Over down to out down', 'CondOverDownToOutDown', 'The mouse leaves it with the button down.'],
    ['Over down to over up', 'CondOverDownToOverUp', 'The mouse button is let go over it: a click.'],
    ['Over up to over down', 'CondOverUpToOverDown', 'The mouse button is pressed over it.'],
    ['Over up to idle', 'CondOverUpToIdle', 'The mouse leaves it.'],
    ['Idle to over up', 'CondIdleToOverUp', 'The mouse comes over it.'],
];

/** BUTTONCONDACTIONs: each a size, the state changes (or key) it's for, then actions. */
export function condActions(r: SwfReader, m: Movie): void {
    const start = r.at;
    const from = r.fields.length;
    let i = 0;
    for (; r.left; i++) {
        const s = r.at;
        const g = r.fields.length;
        const size = r.u16('Size', 'CondActionSize', 'How many bytes this record takes, from here to the next one: 0 for the last.', (v) => (v ? bytesLabel(v) : 'The last'));
        if (size && (size < 4 || size - 2 > r.left))
            throw new Error(`Its condition ${i + 1} says it’s ${bytesLabel(size)}, which ${size < 4 ? 'is too small to hold one' : 'runs past the end of the tag'}.`);
        const b = r.bits();
        const on: string[] = [];
        for (const [w, t, note] of CONDITIONS) if (b.ub(w, t, 1, note, yesNo)) on.push(w.toLowerCase());
        const key = b.ub('Key', 'CondKeyPress', 7, 'A key that runs the actions when it’s pressed: 0 for none.', (v) => (v ? keyName(v) : 'None'));
        if (b.ub('Over down to idle', 'CondOverDownToIdle', 1, 'The mouse is dragged off it with the button down (for buttons tracked as menus).', yesNo)) on.push('over down to idle');
        b.done();
        if (key) on.push(`key ${keyName(key)}`);
        const sub = r.sub(size ? size - 4 : r.left);
        actions(sub, m, 'Actions', 'Actions');
        if (sub.left) sub.bytes('Unused', undefined, sub.left, 'After the actions’ end, inside the record’s size.');
        append(r.fields, sub.fields);
        r.at = sub.end;
        r.group(`Condition ${i + 1}`, 'BUTTONCONDACTION', g, s, on.join(', ') || 'None');
        if (!size) {
            i++;
            break;
        }
    }
    r.group('Actions', 'Actions', from, start, plural(i, 'condition'), 'What runs when the button changes state, or a key is pressed.');
}

// ---- Text ------------------------------------------------------------------------------------------------------------------

/** The character a glyph stands for in a font, when its code table says. */
export const glyphCharacter = (m: Movie, font: number | undefined, glyph: number): string | undefined => {
    const code = font === undefined ? undefined : m.fonts.get(font)?.codes?.[glyph];
    return code === undefined ? undefined : String.fromCodePoint(code);
};

/** TEXTRECORDs to the 0 that ends them: style changes (font, color, place, size), each with a run of glyphs. */
export function textRecords(r: SwfReader, m: Movie, two: boolean, glyphBits: number, advanceBits: number): string {
    const start = r.at;
    const from = r.fields.length;
    let font: number | undefined;
    let text = '';
    const count = r.list(
        30,
        () => r.left > 0 && r.data[r.at] !== 0,
        (i) => {
            const s = r.at;
            const g = r.fields.length;
            const b = r.bits();
            b.ub('Text record', 'TextRecordType', 1, 'Always 1 for a text record (a 0 byte ends them).', (v) => v);
            b.ub('Reserved', 'StyleFlagsReserved', 3, 'Not used: should be 0.');
            const hasFont = b.ub('Has a font', 'StyleFlagsHasFont', 1, 'Whether a font and size follow.', yesNo);
            const hasColor = b.ub('Has a color', 'StyleFlagsHasColor', 1, 'Whether a color follows.', yesNo);
            const hasY = b.ub('Has a y', 'StyleFlagsHasYOffset', 1, 'Whether where it goes down follows.', yesNo);
            const hasX = b.ub('Has an x', 'StyleFlagsHasXOffset', 1, 'Whether where it goes across follows.', yesNo);
            b.done();
            if (hasFont) {
                font = r.u16('Font', 'FontID', 'The font ID of the font it’s set in.', (v) => `#${v}`);
                if (!m.fonts.has(font) && !m.imported.has(font)) m.problems.add('font', m.where);
            }
            if (hasColor) r.color('Color', 'TextColor', two ? 'RGBA' : 'RGB');
            if (hasX) r.s16('X', 'XOffset', 'Where the text starts across, in twips (a twentieth of a pixel), within the text’s own space.', pixels);
            if (hasY) r.s16('Y', 'YOffset', 'Where the text’s baseline is, down, in twips.', pixels);
            if (hasFont) r.u16('Size', 'TextHeight', 'How tall the font is drawn, in twips (its em square).', pixels);
            const glyphs = r.u8('Glyphs', 'GlyphCount', 'How many glyphs follow.');
            const gb = r.bits();
            const gStart = r.at;
            const gFrom = r.fields.length;
            let run = '';
            const known = font === undefined ? undefined : m.fonts.get(font)?.glyphs;
            for (let j = 0; j < glyphs; j++) {
                const bit = gb.position;
                const eFrom = r.fields.length;
                const index = gb.ub('Glyph', 'GlyphIndex', glyphBits, 'Which of the font’s glyphs, from 0.', (v) => {
                    const c = glyphCharacter(m, font, v);
                    return c === undefined ? n(v) : `${n(v)} “${c}”`;
                });
                if (known !== undefined && index >= known) m.problems.add('glyph', m.where);
                gb.sb('Advance', 'GlyphAdvance', advanceBits, 'How far along the next glyph goes, in twips.', pixels);
                const c = glyphCharacter(m, font, index);
                run += c ?? '�';
                bitGroup(r, c === undefined ? `Glyph ${j + 1}` : `Glyph ${j + 1} “${c}”`, 'GLYPHENTRY', eFrom, bit, gb.position);
            }
            gb.done();
            if (glyphs)
                r.group(
                    'Glyph entries',
                    'GlyphEntries',
                    gFrom,
                    gStart,
                    font !== undefined && m.fonts.get(font)?.codes ? JSON.stringify(run) : plural(glyphs, 'glyph'),
                    'Each glyph’s number in the font, and how far along the next one goes.'
                );
            text += run;
            r.group(`Record ${i + 1}`, 'TEXTRECORD', g, s, m.fonts.get(font ?? -1)?.codes ? JSON.stringify(run) : plural(glyphs, 'glyph'));
        },
        'record'
    );
    if (r.left) r.u8('End of records', 'EndOfRecordsFlag', 'A 0 byte: the records end here.', () => 'End');
    else m.problems.add('text-unended', m.where);
    r.group('Text records', 'TextRecords', from, start, plural(count, 'record'), 'The text, in runs: each says what changes (font, color, place, size), then gives its glyphs.');
    return text;
}

/** A zlib stream (RFC 1950): its two-byte header, the deflate data, and the Adler-32 check of what it inflates to. */
export function zlibFields(data: Uint8Array, at: number, length: number, name: string, term: string | undefined, note: string, ends?: number): Field {
    const children: Field[] = [];
    if (length >= 6 && (data[at] & 15) === 8 && ((data[at] << 8) | data[at + 1]) % 31 === 0) {
        const cmf = data[at];
        const flg = data[at + 1];
        const levels = ['Fastest', 'Fast', 'Default', 'Best'];
        children.push({
            ...field(
                'zlib header',
                at,
                2,
                `Deflate, ${levels[flg >> 6].toLowerCase()} compression`,
                'Two bytes that start every zlib stream (RFC 1950): how it’s compressed, and a check that this is one.',
                'CMF, FLG'
            ),
            children: [
                field('Compression method', at, 1, 'Deflate', 'The low 4 bits of the first byte: 8 is deflate.', 'CM', cmf & 15),
                field(
                    'Window size',
                    at,
                    1,
                    bytesLabel(2 ** ((cmf >> 4) + 8)),
                    'The high 4 bits of the first byte: how far back the compressor could refer, as 2 to the power of (this + 8).',
                    'CINFO',
                    cmf >> 4
                ),
                field('Check bits', at + 1, 1, n(flg & 31), 'The low 5 bits of the second byte, which make the two bytes a multiple of 31.', 'FCHECK', flg & 31),
                field('Preset dictionary', at + 1, 1, yesNo((flg >> 5) & 1), 'Bit 5 of the second byte: whether a dictionary must be loaded before inflating.', 'FDICT', (flg >> 5) & 1),
                field('Compression level', at + 1, 1, levels[flg >> 6], 'The top 2 bits of the second byte: how hard the compressor tried. Only for information.', 'FLEVEL', flg >> 6),
            ],
        });
        const stop = ends !== undefined && ends >= 2 && ends + 4 <= length ? ends : length - 4;
        children.push(field('Deflate data', at + 2, stop - 2, bytesLabel(stop - 2), 'The data, compressed with deflate (RFC 1951).', 'compressed data'));
        const adler = ((data[at + stop] << 24) | (data[at + stop + 1] << 16) | (data[at + stop + 2] << 8) | data[at + stop + 3]) >>> 0;
        children.push(field('Adler-32', at + stop, 4, h(adler, 8), 'A check of the inflated data, big-endian: inflating it must give the same.', 'ADLER32'));
        if (stop + 4 < length) children.push(field('After the zlib stream', at + stop + 4, length - stop - 4, bytesLabel(length - stop - 4), 'Bytes after the stream’s end.'));
    }
    return { ...field(name, at, length, bytesLabel(length), note, term), children: children.length ? children : undefined };
}
