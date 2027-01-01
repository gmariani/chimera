import { MqDecoder } from '../../core/mq';
import { Budget, checkPixels, TooBig } from '../../core/limits';
import { append } from '../../core/math';
import { decodeCcitt } from '../tiff/ccitt';
import { BitReader, HuffmanTable, plainTable, readTable, standardTable } from './huffman';
import type { Segment } from './segments';

/**
 * Draws JBIG2's pages (ITU T.88 sections 6 to 8). A page starts blank, and each region segment draws on it: pixels
 * coded one at a time, each guessed from those around it (a generic region); symbols from a dictionary, placed one
 * after another (a text region); patterns on a grid (a halftone region); or a change to pixels already there (a
 * refinement region). The names in the comments are the specification's.
 */

/** A picture of black and white pixels, a byte each, 1 for black. */
export interface Bitmap {
    width: number;
    height: number;
    bits: Uint8Array;
}

/** How a picture is put over what's there: OR, AND, XOR, XNOR and REPLACE. */
export type Operator = 0 | 1 | 2 | 3 | 4;

/** What a dictionary leaves of the coder's learning, for one after it to go on from (section 7.4.2.2). */
interface Learned {
    generic: Uint8Array;
    refinement: Uint8Array;
}

export interface Page {
    bitmap: Bitmap;
    /** Its height isn't given: it grows as its stripes come. */
    grows: boolean;
    fill: number;
    /** How far down its stripes and regions go. */
    reached: number;
}

/** A position of a template's adaptive pixel, from the pixel being decoded. */
export type Adaptive = [number, number];

const n = (v: number) => v.toLocaleString('en-US');
const u16 = (d: Uint8Array, at: number) => ((d[at] ?? 0) << 8) | (d[at + 1] ?? 0);
const u32 = (d: Uint8Array, at: number) => ((u16(d, at) << 16) | u16(d, at + 2)) >>> 0;
const i8 = (d: Uint8Array, at: number) => ((d[at] ?? 0) << 24) >> 24;

/** How many bytes one page's regions, or one file's symbols, may come to, a pixel each. */
const MOST_WORK = 1 << 28;
/** The most symbols a dictionary may define or export: far more than any page's characters. */
const MOST_SYMBOLS = 1 << 20;

/* ---- Bitmaps ---- */

/** Puts `src` over `dst` with its corner at x, y; what falls outside is left out. */
export function compose(dst: Bitmap, src: Bitmap, x: number, y: number, operator: Operator): void {
    const left = Math.max(0, -x);
    const right = Math.min(src.width, dst.width - x);
    const top = Math.max(0, -y);
    const bottom = Math.min(src.height, dst.height - y);
    if (right <= left) return;
    for (let row = top; row < bottom; row++) {
        const from = row * src.width;
        const to = (y + row) * dst.width + x;
        if (operator === 4) dst.bits.set(src.bits.subarray(from + left, from + right), to + left);
        else if (operator === 0) for (let i = left; i < right; i++) dst.bits[to + i] |= src.bits[from + i];
        else if (operator === 1) for (let i = left; i < right; i++) dst.bits[to + i] &= src.bits[from + i];
        else if (operator === 2) for (let i = left; i < right; i++) dst.bits[to + i] ^= src.bits[from + i];
        else for (let i = left; i < right; i++) dst.bits[to + i] ^= src.bits[from + i] ^ 1;
    }
}

/** A part of a bitmap, blank where it runs off it. */
function cut(src: Bitmap, x: number, y: number, width: number, height: number): Bitmap {
    const out = { width, height, bits: new Uint8Array(width * height) };
    compose(out, src, -x, -y, 4);
    return out;
}

/* ---- Generic regions (section 6.2) ---- */

/**
 * The pixels each template guesses from: how many on the row two up, on the row above and on this one, how far past
 * the pixel itself the first two go, and which of the bits they make are the adaptive pixels, that a file can move.
 */
const TEMPLATES = [
    { two: 5, twoAhead: 2, one: 7, oneAhead: 3, here: 4, adaptive: [4, 10, 11, 15], usual: [3, -1, -3, -1, 2, -2, -2, -2], typical: 0x9b25 },
    { two: 4, twoAhead: 2, one: 6, oneAhead: 3, here: 3, adaptive: [3], usual: [3, -1], typical: 0x0795 },
    { two: 3, twoAhead: 1, one: 5, oneAhead: 2, here: 2, adaptive: [2], usual: [2, -1], typical: 0x00e5 },
    { two: 0, twoAhead: 0, one: 6, oneAhead: 2, here: 4, adaptive: [4], usual: [2, -1], typical: 0x0195 },
];
/** How many adaptive pixels each template has. */
export const adaptiveCount = (template: number): number => TEMPLATES[template].adaptive.length;
/** Where a template's adaptive pixels usually are. */
export const usualAdaptive = (template: number): Adaptive[] => {
    const { usual } = TEMPLATES[template];
    return usual.flatMap((v, i) => (i % 2 ? [] : [[v, usual[i + 1]] as Adaptive]));
};

/** What a picture's pixels cost to decode: twice as much when their adaptive pixels aren't the usual ones, which are then looked up one by one. */
const costOf = (pixels: number, template: number, adaptive: Adaptive[]) =>
    adaptive.some(([x, y], i) => x !== TEMPLATES[template].usual[2 * i] || y !== TEMPLATES[template].usual[2 * i + 1]) ? pixels * 2 : pixels;

/** A bitmap decoded pixel by pixel (section 6.2.5.7). `typical` rows can be said to be the same as the row above; pixels `skip` marks aren't coded, and are white. */
function decodeGeneric(mq: MqDecoder, contexts: Uint8Array, width: number, height: number, template: number, adaptive: Adaptive[], typical: boolean, skip?: Bitmap): Bitmap {
    const t = TEMPLATES[template];
    const bits = new Uint8Array(width * height);
    const moved = t.adaptive.flatMap((bit, i) => (adaptive[i][0] === t.usual[2 * i] && adaptive[i][1] === t.usual[2 * i + 1] ? [] : [{ bit, dx: adaptive[i][0], dy: adaptive[i][1] }]));
    let keep = 0xffff;
    for (const m of moved) keep &= ~(1 << m.bit);
    const twoMask = (1 << t.two) - 1;
    const oneMask = (1 << t.one) - 1;
    const hereMask = (1 << t.here) - 1;
    const twoShift = t.one + t.here;
    let same = 0;
    for (let y = 0; y < height; y++) {
        const row = y * width;
        if (typical) {
            same ^= mq.bit(contexts, t.typical);
            if (same) {
                if (y) bits.copyWithin(row, row - width, row);
                continue;
            }
        }
        const above = row - width;
        const twoUp = above - width;
        let two = 0;
        let one = 0;
        let here = 0;
        if (y > 0) for (let x = 0; x < t.oneAhead; x++) one = (one << 1) | (x < width ? bits[above + x] : 0);
        if (y > 1) for (let x = 0; x < t.twoAhead; x++) two = (two << 1) | (x < width ? bits[twoUp + x] : 0);
        for (let x = 0; x < width; x++) {
            const a = x + t.oneAhead;
            const b = x + t.twoAhead;
            one = ((one << 1) | (y > 0 && a < width ? bits[above + a] : 0)) & oneMask;
            two = ((two << 1) | (y > 1 && b < width ? bits[twoUp + b] : 0)) & twoMask;
            let pixel = 0;
            if (!skip || !skip.bits[row + x]) {
                let context = (two << twoShift) | (one << t.here) | here;
                if (moved.length) {
                    context &= keep;
                    for (const m of moved) {
                        const mx = x + m.dx;
                        const my = y + m.dy;
                        if (mx >= 0 && mx < width && my >= 0) context |= bits[my * width + mx] << m.bit;
                    }
                }
                pixel = mq.bit(contexts, context);
                bits[row + x] = pixel;
            }
            here = ((here << 1) | pixel) & hereMask;
        }
    }
    return { width, height, bits };
}

/** A bitmap stored as a fax machine would send it, T.6 (section 6.2.6); `read` is told how many bytes it took. */
function decodeMmr(data: Uint8Array, width: number, height: number, read?: (bytes: number) => void): Bitmap {
    return unpack(decodeCcitt(4, data, width, height, 0, false, read), width, height);
}

/** Pixels packed eight to a byte, each row starting on one. */
function unpack(rows: Uint8Array, width: number, height: number): Bitmap {
    const bits = new Uint8Array(width * height);
    const rowBytes = Math.ceil(width / 8);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) bits[y * width + x] = (rows[y * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1;
    return { width, height, bits };
}

/* ---- Refinement (section 6.3) ---- */

/** A bitmap decoded as changes to another, `reference`, which lies dx, dy from it. */
function decodeRefinement(
    mq: MqDecoder,
    contexts: Uint8Array,
    width: number,
    height: number,
    template: number,
    reference: Bitmap,
    dx: number,
    dy: number,
    adaptive: Adaptive[],
    typical: boolean
): Bitmap {
    const bits = new Uint8Array(width * height);
    const old = (x: number, y: number) => (x >= 0 && x < reference.width && y >= 0 && y < reference.height ? reference.bits[y * reference.width + x] : 0);
    const now = (x: number, y: number) => (x >= 0 && x < width && y >= 0 ? bits[y * width + x] : 0);
    const [[ax, ay], [bx, by]] = template ? [[0, 0] as Adaptive, [0, 0] as Adaptive] : adaptive;
    let same = 0;
    for (let y = 0; y < height; y++) {
        // The context for this has only the pixel being refined black (Figures 14 and 15).
        if (typical) same ^= mq.bit(contexts, template ? 0x80 : 0x100);
        const ry = y - dy;
        for (let x = 0; x < width; x++) {
            const rx = x - dx;
            const nw = old(rx - 1, ry - 1);
            const north = old(rx, ry - 1);
            const ne = old(rx + 1, ry - 1);
            const west = old(rx - 1, ry);
            const center = old(rx, ry);
            const east = old(rx + 1, ry);
            const sw = old(rx - 1, ry + 1);
            const south = old(rx, ry + 1);
            const se = old(rx + 1, ry + 1);
            if (same) {
                // Nine pixels alike in the old picture: this one is left as they are.
                const sum = nw + north + ne + west + center + east + sw + south + se;
                if (sum === 0 || sum === 9) {
                    bits[y * width + x] = center;
                    continue;
                }
            }
            const context = template
                ? now(x - 1, y) | (now(x + 1, y - 1) << 1) | (now(x, y - 1) << 2) | (now(x - 1, y - 1) << 3) | (se << 4) | (south << 5) | (east << 6) | (center << 7) | (west << 8) | (north << 9)
                : now(x - 1, y) |
                  (now(x + 1, y - 1) << 1) |
                  (now(x, y - 1) << 2) |
                  (now(x + ax, y + ay) << 3) |
                  (se << 4) |
                  (south << 5) |
                  (sw << 6) |
                  (east << 7) |
                  (center << 8) |
                  (west << 9) |
                  (ne << 10) |
                  (north << 11) |
                  (old(rx + bx, ry + by) << 12);
            bits[y * width + x] = mq.bit(contexts, context);
        }
    }
    return { width, height, bits };
}

/* ---- Numbers (Annex A) ---- */

/** How each range of numbers is coded (Table A.1): the bits of it, and what they're counted from. */
const INTEGERS: [number, number][] = [
    [2, 0],
    [4, 4],
    [6, 20],
    [8, 84],
    [12, 340],
    [32, 4436],
];

/** A number from the arithmetic coder, or null for the out-of-band value. */
function readInteger(mq: MqDecoder, contexts: Uint8Array): number | null {
    let previous = 1;
    const bit = () => {
        const b = mq.bit(contexts, previous);
        previous = previous < 256 ? (previous << 1) | b : (((previous << 1) | b) & 511) | 256;
        return b;
    };
    const negative = bit();
    let range = 0;
    while (range < 5 && bit()) range++;
    const [count, base] = INTEGERS[range];
    let v = 0;
    for (let i = 0; i < count; i++) v = v * 2 + bit();
    v += base;
    return !negative ? v : v ? -v : null;
}

/** The arithmetic coder's contexts for each kind of number a segment reads, by the specification's names for them (IADT, IAFS…). */
class Integers {
    private readonly kinds = new Map<string, Uint8Array>();
    private ids: Uint8Array | null = null;

    read(mq: MqDecoder, kind: string): number | null {
        let contexts = this.kinds.get(kind);
        if (!contexts) this.kinds.set(kind, (contexts = new Uint8Array(512)));
        return readInteger(mq, contexts);
    }

    /** A symbol's number, `length` bits (section A.3). */
    id(mq: MqDecoder, length: number): number {
        this.ids ??= new Uint8Array(2 ** length);
        let v = 1;
        for (let i = 0; i < length; i++) v = (v << 1) | mq.bit(this.ids, v);
        return v - (1 << length);
    }
}

/** How many bits it takes to tell `count` things apart. */
const bitsFor = (count: number) => (count > 1 ? 32 - Math.clz32(count - 1) : 0);

const sure = (v: number | null, what: string): number => {
    if (v === null) throw new Error(`The out-of-band value, where ${what} should be.`);
    return v;
};

/* ---- Text regions (section 6.4) ---- */

/** Where a text region's numbers come from: the arithmetic coder, or Huffman codes. */
interface TextSource {
    /** DT, FS and DS (which can be out of band), IT. */
    strip(): number;
    first(): number;
    next(): number | null;
    within(): number;
    symbol(): number;
    refined(): boolean;
    /** A symbol with changes: how much wider and higher, and how far off, then the bitmap itself. */
    refine(old: Bitmap): Bitmap;
}

interface TextShape {
    width: number;
    height: number;
    instances: number;
    stripSize: number;
    fill: number;
    operator: Operator;
    transposed: boolean;
    /** 0 bottom left, 1 top left, 2 bottom right, 3 top right. */
    corner: number;
    gap: number;
    refines: boolean;
}

function decodeText(shape: TextShape, symbols: Bitmap[], source: TextSource, budget: Budget, problems: string[]): Bitmap {
    const { width, height, instances, transposed, corner } = shape;
    const region: Bitmap = { width, height, bits: new Uint8Array(width * height).fill(shape.fill) };
    let t = -source.strip() * shape.stripSize;
    let firstS = 0;
    let done = 0;
    while (done < instances) {
        t += source.strip() * shape.stripSize;
        firstS += source.first();
        let s = firstS;
        for (let start = true; ; start = false) {
            if (!start) {
                const more = source.next();
                if (more === null) break;
                if (done >= instances) {
                    problems.push(`has more symbols in its last strip than the ${n(instances)} it says there are`);
                    return region;
                }
                s += more + shape.gap;
            }
            const at = t + (shape.stripSize > 1 ? source.within() : 0);
            const id = source.symbol();
            const refined = shape.refines && source.refined();
            const known = symbols[id];
            if (!known) throw new Error(`it draws symbol ${n(id)}, but there are only ${n(symbols.length)}`);
            const symbol = refined ? source.refine(known) : known;
            const extent = (transposed ? symbol.height : symbol.width) - 1;
            const before = transposed ? corner === 0 || corner === 2 : corner >= 2;
            if (before) s += extent;
            // Where the symbol's top left corner goes, from the corner it's placed by.
            const x = (transposed ? at : s) - (corner >= 2 ? symbol.width - 1 : 0);
            const y = (transposed ? s : at) - (corner === 0 || corner === 2 ? symbol.height - 1 : 0);
            budget.take(16 + symbol.width * symbol.height);
            compose(region, symbol, x, y, shape.operator);
            if (!before) s += extent;
            done++;
        }
    }
    return region;
}

/** Numbers from the arithmetic coder. */
function arithmeticText(mq: MqDecoder, integers: Integers, idLength: number, refinement: Uint8Array, template: number, adaptive: Adaptive[], budget: Budget): TextSource {
    const read = (kind: string, what: string) => sure(integers.read(mq, kind), what);
    return {
        strip: () => read('IADT', 'a strip’s place'),
        first: () => read('IAFS', 'a strip’s first symbol’s place'),
        next: () => integers.read(mq, 'IADS'),
        within: () => read('IAIT', 'a symbol’s place in its strip'),
        symbol: () => integers.id(mq, idLength),
        refined: () => read('IARI', 'whether a symbol is refined') !== 0,
        refine: (old) => {
            const dw = read('IARDW', 'a refined symbol’s width');
            const dh = read('IARDH', 'a refined symbol’s height');
            const dx = read('IARDX', 'a refined symbol’s place');
            const dy = read('IARDY', 'a refined symbol’s place');
            const [w, h] = refinedSize(old, dw, dh, budget);
            return decodeRefinement(mq, refinement, w, h, template, old, (dw >> 1) + dx, (dh >> 1) + dy, adaptive, false);
        },
    };
}

function refinedSize(old: Bitmap, dw: number, dh: number, budget: Budget): [number, number] {
    const w = old.width + dw;
    const h = old.height + dh;
    checkPixels(w, h, 'A refined symbol');
    budget.take(w * h + 64);
    return [w, h];
}

interface TextTables {
    first: HuffmanTable;
    next: HuffmanTable;
    strip: HuffmanTable;
    dw: HuffmanTable;
    dh: HuffmanTable;
    dx: HuffmanTable;
    dy: HuffmanTable;
    size: HuffmanTable;
}

/** Numbers from Huffman codes; what's refined is still coded arithmetically, a run of bytes for each. */
function huffmanText(
    bits: BitReader,
    end: number,
    tables: TextTables,
    symbol: () => number,
    stripBits: number,
    refinement: Uint8Array,
    template: number,
    adaptive: Adaptive[],
    budget: Budget
): TextSource {
    const read = (table: HuffmanTable, what: string) => sure(table.read(bits), what);
    return {
        strip: () => read(tables.strip, 'a strip’s place'),
        first: () => read(tables.first, 'a strip’s first symbol’s place'),
        next: () => tables.next.read(bits),
        within: () => bits.read(stripBits),
        symbol,
        refined: () => bits.read(1) === 1,
        refine: (old) => {
            const dw = read(tables.dw, 'a refined symbol’s width');
            const dh = read(tables.dh, 'a refined symbol’s height');
            const dx = read(tables.dx, 'a refined symbol’s place');
            const dy = read(tables.dy, 'a refined symbol’s place');
            const size = read(tables.size, 'a refined symbol’s size');
            const [w, h] = refinedSize(old, dw, dh, budget);
            return embedded(bits, end, size, (mq) => decodeRefinement(mq, refinement, w, h, template, old, (dw >> 1) + dx, (dh >> 1) + dy, adaptive, false));
        },
    };
}

/** `size` bytes of arithmetic coding among Huffman codes, starting on a byte. */
function embedded(bits: BitReader, end: number, size: number, decode: (mq: MqDecoder) => Bitmap): Bitmap {
    const at = bits.align();
    if (size < 0 || at + size > end) throw new Error(`a refined symbol’s ${n(size)} bytes run past the segment’s end`);
    const out = decode(new MqDecoder(bits.data, at, at + size));
    bits.position = (at + size) * 8;
    return out;
}

/* ---- What each segment's header says ---- */

export interface Region {
    width: number;
    height: number;
    x: number;
    y: number;
    operator: number;
}

/** A region segment's first 17 bytes (section 7.4.1). */
export function readRegion(d: Uint8Array, at: number): Region {
    return { width: u32(d, at), height: u32(d, at + 4), x: u32(d, at + 8) | 0, y: u32(d, at + 12) | 0, operator: (d[at + 16] ?? 0) & 7 };
}

const pairs = (d: Uint8Array, at: number, count: number): Adaptive[] => Array.from({ length: count }, (_, i) => [i8(d, at + 2 * i), i8(d, at + 2 * i + 1)]);

/** An adaptive pixel can only be one that's decoded already (Figure 7). */
function checkAdaptive(list: Adaptive[]): void {
    for (const [x, y] of list) if (y > 0 || (y === 0 && x >= 0)) throw new Error(`an adaptive pixel at ${x}, ${y} isn’t decoded yet when it’s needed`);
}
/** Of a refinement's two, only the first is in the picture being decoded; the other is in the old one, anywhere. */
const checkRefinement = (list: Adaptive[]) => checkAdaptive(list.slice(0, 1));

export function readSymbolHeader(d: Uint8Array, start: number) {
    const flags = u16(d, start);
    const huffman = (flags & 1) === 1;
    const aggregate = (flags & 2) !== 0;
    const template = (flags >> 10) & 3;
    const refinementTemplate = (flags >> 12) & 1;
    const adaptiveAt = start + 2;
    const adaptive = huffman ? [] : pairs(d, adaptiveAt, adaptiveCount(template));
    const refinementAt = adaptiveAt + adaptive.length * 2;
    const refinement = aggregate && !refinementTemplate ? pairs(d, refinementAt, 2) : [];
    const countsAt = refinementAt + refinement.length * 2;
    return {
        flags,
        huffman,
        aggregate,
        template,
        refinementTemplate,
        adaptiveAt,
        adaptive,
        refinementAt,
        refinement,
        countsAt,
        exported: u32(d, countsAt),
        defined: u32(d, countsAt + 4),
        dataAt: countsAt + 8,
    };
}

export function readTextHeader(d: Uint8Array, start: number) {
    const flags = u16(d, start);
    const huffman = (flags & 1) === 1;
    const refines = (flags & 2) !== 0;
    const template = (flags >> 15) & 1;
    const huffmanAt = start + 2;
    const huffmanFlags = huffman ? u16(d, huffmanAt) : 0;
    const refinementAt = huffmanAt + (huffman ? 2 : 0);
    const refinement = refines && !template ? pairs(d, refinementAt, 2) : [];
    const countAt = refinementAt + refinement.length * 2;
    return {
        flags,
        huffman,
        refines,
        template,
        stripSize: 1 << ((flags >> 2) & 3),
        corner: (flags >> 4) & 3,
        transposed: (flags & 0x40) !== 0,
        operator: ((flags >> 7) & 3) as Operator,
        fill: (flags >> 9) & 1,
        gap: ((flags >> 10) << 27) >> 27,
        huffmanAt,
        huffmanFlags,
        refinementAt,
        refinement,
        countAt,
        instances: u32(d, countAt),
        dataAt: countAt + 4,
    };
}

export function readHalftoneHeader(d: Uint8Array, at: number) {
    const flags = d[at] ?? 0;
    return {
        flags,
        mmr: (flags & 1) === 1,
        template: (flags >> 1) & 3,
        skips: (flags & 8) !== 0,
        operator: ((flags >> 4) & 7) as Operator,
        fill: flags >> 7,
        across: u32(d, at + 1),
        down: u32(d, at + 5),
        x: u32(d, at + 9) | 0,
        y: u32(d, at + 13) | 0,
        stepX: u16(d, at + 17),
        stepY: u16(d, at + 19),
        dataAt: at + 21,
    };
}

export function readGenericHeader(d: Uint8Array, at: number) {
    const flags = d[at] ?? 0;
    const mmr = (flags & 1) === 1;
    const template = (flags >> 1) & 3;
    const adaptive = mmr ? [] : pairs(d, at + 1, adaptiveCount(template));
    return { flags, mmr, template, typical: (flags & 8) !== 0, extended: (flags & 16) !== 0, adaptive, dataAt: at + 1 + adaptive.length * 2 };
}

export function readRefinementHeader(d: Uint8Array, at: number) {
    const flags = d[at] ?? 0;
    const template = flags & 1;
    const adaptive = template ? [] : pairs(d, at + 1, 2);
    return { flags, template, typical: (flags & 2) !== 0, adaptive, dataAt: at + 1 + adaptive.length * 2 };
}

/* ---- The decoder ---- */

const isRegion = (type: number) => [4, 6, 7, 20, 22, 23, 36, 38, 39, 40, 42, 43].includes(type);
/** Regions kept aside, for a refinement to work on, rather than drawn. */
const isIntermediate = (type: number) => type === 4 || type === 20 || type === 36 || type === 40;

/** Takes a file's segments in order, and draws its pages. */
export class Jbig2Decoder {
    readonly pages = new Map<number, Page>();
    /** What dictionaries hold, by their segment's number. */
    readonly symbols = new Map<number, Bitmap[]>();
    readonly patterns = new Map<number, Bitmap[]>();
    private readonly tables = new Map<number, HuffmanTable>();
    private readonly aside = new Map<number, Bitmap>();
    private readonly learned = new Map<number, Learned & { header: ReturnType<typeof readSymbolHeader> }>();
    private readonly budget = new Budget('Its pages, regions and symbols', MOST_WORK);

    /** Does what a segment says. Returns what's wrong with it that could be lived with; throws at what couldn't, with words to follow "Segment 3 can't be drawn: ". */
    run(s: Segment): string[] {
        const problems: string[] = [];
        if (s.type === 0) this.symbolDictionary(s, problems);
        else if (s.type === 16) this.patternDictionary(s);
        else if (s.type === 48) this.page(s);
        else if (s.type === 50) this.stripe(s);
        else if (s.type === 53) this.tables.set(s.number, readTable(s.source, s.bodyAt, s.bodyAt + s.bodyLength));
        else if (isRegion(s.type)) this.region(s, problems);
        return problems;
    }

    private page(s: Segment): void {
        const d = s.source;
        if (s.bodyLength < 19) throw new Error('its page information is cut short');
        const width = u32(d, s.bodyAt);
        const height = u32(d, s.bodyAt + 4);
        const flags = d[s.bodyAt + 16];
        const fill = (flags >> 2) & 1;
        const grows = height === 0xffffffff;
        // A page of unknown height starts with one stripe's worth.
        const rows = grows ? u16(d, s.bodyAt + 17) & 0x7fff : height;
        this.budget.take(checkPixels(width, rows, `Page ${n(s.page)}`));
        this.pages.set(s.page, { bitmap: { width, height: rows, bits: new Uint8Array(width * rows).fill(fill) }, grows, fill, reached: 0 });
    }

    /** Makes a page whose height isn't known reach down to `height`. */
    private grow(page: Page, height: number): void {
        const { bitmap } = page;
        page.reached = Math.max(page.reached, height);
        if (height <= bitmap.height) return;
        // Twice as far each time, so a page of many small stripes isn't copied for each.
        const room = Math.max(height, Math.min(bitmap.height * 2, height + 4096));
        this.budget.take(checkPixels(bitmap.width, room, 'The page'));
        const bits = new Uint8Array(bitmap.width * room).fill(page.fill);
        bits.set(bitmap.bits);
        page.bitmap = { width: bitmap.width, height: room, bits };
    }

    private stripe(s: Segment): void {
        const page = this.pages.get(s.page);
        if (!page || s.bodyLength < 4) return;
        if (page.grows) this.grow(page, u32(s.source, s.bodyAt) + 1);
    }

    /** A page as it stands, down to its last stripe if its height was never given. */
    finished(number: number): Bitmap | null {
        const page = this.pages.get(number);
        if (!page) return null;
        if (page.grows && page.reached && page.reached < page.bitmap.height) return cut(page.bitmap, 0, 0, page.bitmap.width, page.reached);
        return page.bitmap;
    }

    /** The symbols a segment draws or builds on: those of every dictionary it refers to, in order. */
    private inputSymbols(s: Segment): Bitmap[] {
        const out: Bitmap[] = [];
        for (const ref of s.refs) {
            const symbols = this.symbols.get(ref);
            if (symbols) append(out, symbols);
            if (out.length > MOST_SYMBOLS) throw new TooBig(`It uses more than ${n(MOST_SYMBOLS)} symbols.`);
        }
        return out;
    }

    /** Picks a segment's Huffman tables: standard ones, or the next of those it refers to. */
    private chooser(s: Segment) {
        const own = s.refs.flatMap((r) => this.tables.get(r) ?? []);
        let used = 0;
        return (choice: number, standard: number[]): HuffmanTable => {
            if (standard[choice]) return standardTable(standard[choice]);
            if (choice !== 3 && standard.length > 1) throw new Error(`it picks Huffman table ${choice}, which means nothing there`);
            const table = own[used++];
            if (!table) throw new Error('it uses a Huffman table of its own, but refers to none');
            return table;
        };
    }

    /* ---- Symbol dictionaries (section 6.5) ---- */

    private symbolDictionary(s: Segment, problems: string[]): void {
        const d = s.source;
        const end = s.bodyAt + s.bodyLength;
        const h = readSymbolHeader(d, s.bodyAt);
        if (h.dataAt > end) throw new Error('its header runs past its data');
        checkAdaptive(h.adaptive);
        checkRefinement(h.refinement);
        const input = this.inputSymbols(s);
        if (h.defined > MOST_SYMBOLS || h.exported > MOST_SYMBOLS) throw new TooBig(`It says it has ${n(Math.max(h.defined, h.exported))} symbols, more than the ${n(MOST_SYMBOLS)} the app allows.`);
        const total = input.length + h.defined;

        const choose = this.chooser(s);
        const heights = h.huffman ? choose((h.flags >> 2) & 3, [4, 5]) : null;
        const widths = h.huffman ? choose((h.flags >> 4) & 3, [2, 3]) : null;
        const sizes = h.huffman ? choose((h.flags >> 6) & 1, [1]) : null;
        const counts = h.huffman ? choose((h.flags >> 7) & 1, [1]) : null;

        let generic = new Uint8Array(1 << 16);
        let refinement = new Uint8Array(1 << 13);
        if (h.flags & 0x100) {
            const last = [...s.refs].reverse().find((r) => this.symbols.has(r));
            const before = last === undefined ? undefined : this.learned.get(last);
            if (!before) throw new Error('it goes on from what the coder learned in the dictionary before it, which wasn’t kept');
            const own = (x: typeof h) => JSON.stringify([x.huffman, x.aggregate, x.template, x.refinementTemplate, x.adaptive, x.refinement]);
            if (own(before.header) !== own(h)) problems.push('goes on from what the coder learned in a dictionary coded another way');
            generic = before.generic.slice();
            refinement = before.refinement.slice();
        }

        const bits = new BitReader(d, h.dataAt, end);
        const mq = h.huffman ? null : new MqDecoder(d, h.dataAt, end);
        const integers = new Integers();
        const idLength = h.huffman ? Math.max(1, bitsFor(total)) : bitsFor(total);
        const number = (kind: string, table: HuffmanTable | null) => (mq ? integers.read(mq, kind) : table!.read(bits));
        const known = input.slice();
        const source: TextSource = mq
            ? arithmeticText(mq, integers, idLength, refinement, h.refinementTemplate, h.refinement, this.budget)
            : huffmanText(
                  bits,
                  end,
                  {
                      first: standardTable(6),
                      next: standardTable(8),
                      strip: standardTable(11),
                      dw: standardTable(15),
                      dh: standardTable(15),
                      dx: standardTable(15),
                      dy: standardTable(15),
                      size: standardTable(1),
                  },
                  () => bits.read(idLength),
                  0,
                  refinement,
                  h.refinementTemplate,
                  h.refinement,
                  this.budget
              );

        /** One symbol made from others: several placed together, or one with changes (section 6.5.8.2). */
        const aggregate = (width: number, height: number): Bitmap => {
            const instances = sure(number('IAAI', counts), 'how many symbols make up another');
            if (instances !== 1)
                return decodeText({ width, height, instances, stripSize: 1, fill: 0, operator: 0, transposed: false, corner: 1, gap: 0, refines: true }, known, source, this.budget, problems);
            const id = source.symbol();
            const dx = sure(number('IARDX', standardTable(15)), 'a refined symbol’s place');
            const dy = sure(number('IARDY', standardTable(15)), 'a refined symbol’s place');
            const old = known[id];
            if (!old) throw new Error(`it changes symbol ${n(id)}, but there are only ${n(known.length)} so far`);
            const decode = (coder: MqDecoder) => decodeRefinement(coder, refinement, width, height, h.refinementTemplate, old, dx, dy, h.refinement, false);
            return mq ? decode(mq) : embedded(bits, end, sure(standardTable(1).read(bits), 'a refined symbol’s size'), decode);
        };

        let height = 0;
        while (known.length < total) {
            height += sure(number('IADH', heights), 'a height');
            let width = 0;
            let across = 0;
            const row: number[] = [];
            for (;;) {
                const dw = number('IADW', widths);
                if (dw === null) break;
                if (known.length + row.length >= total) throw new Error(`it has more symbols than the ${n(h.defined)} it says it defines`);
                width += dw;
                across += width;
                checkPixels(width, height, 'A symbol');
                this.budget.take(costOf(width * height, h.template, h.adaptive) + 64);
                if (h.huffman && !h.aggregate) row.push(width);
                else if (h.aggregate) known.push(aggregate(width, height));
                else known.push(decodeGeneric(mq!, generic, width, height, h.template, h.adaptive, false));
            }
            // Every symbol of a height in one bitmap, side by side (section 6.5.9).
            if (row.length) {
                const size = sure(sizes!.read(bits), 'a bitmap’s size');
                const at = bits.align();
                const plain = height * Math.ceil(across / 8);
                const length = size || plain;
                if (at + length > end) throw new Error('its symbols’ bitmap runs past the segment’s end');
                const data = d.subarray(at, at + length);
                const all = size ? decodeMmr(data, across, height) : unpack(data, across, height);
                bits.position = (at + length) * 8;
                let x = 0;
                for (const w of row) {
                    known.push(cut(all, x, 0, w, height));
                    x += w;
                }
            } else if (known.length < total) this.budget.take(64);
        }

        // Which of them others can use: runs of those that aren't and those that are (section 6.5.10).
        const out: Bitmap[] = [];
        for (let i = 0, keep = false, empty = 0; i < total; keep = !keep) {
            const run = sure(number('IAEX', standardTable(1)), 'a run of exported symbols');
            if (run < 0 || i + run > total) throw new Error('its list of exported symbols runs past the symbols there are');
            // Two empty runs in a row get nowhere.
            empty = run ? 0 : empty + 1;
            if (empty > 4) throw new Error('its list of exported symbols never ends');
            if (keep) for (let k = i; k < i + run; k++) out.push(known[k]);
            i += run;
        }
        if (out.length !== h.exported) problems.push(`says it exports ${n(h.exported)} symbols, but exports ${n(out.length)}`);
        this.symbols.set(s.number, out);
        if (h.flags & 0x200) this.learned.set(s.number, { generic, refinement, header: h });
    }

    /* ---- Pattern dictionaries (section 6.7) ---- */

    private patternDictionary(s: Segment): void {
        const d = s.source;
        const at = s.bodyAt;
        const end = at + s.bodyLength;
        if (s.bodyLength < 7) throw new Error('its header is cut short');
        const mmr = d[at] & 1;
        const template = (d[at] >> 1) & 3;
        const width = d[at + 1];
        const height = d[at + 2];
        const count = u32(d, at + 3) + 1;
        if (!width || !height) throw new Error(`its patterns are ${width} × ${height} pixels, which can’t be`);
        this.budget.take(checkPixels(count * width, height, 'All its patterns together') + count * 64);
        const adaptive = usualAdaptive(template);
        adaptive[0] = [-width, 0];
        const all = mmr
            ? decodeMmr(d.subarray(at + 7, end), count * width, height)
            : decodeGeneric(new MqDecoder(d, at + 7, end), new Uint8Array(1 << 16), count * width, height, template, adaptive, false);
        this.patterns.set(
            s.number,
            Array.from({ length: count }, (_, i) => cut(all, i * width, 0, width, height))
        );
    }

    /* ---- Regions ---- */

    private region(s: Segment, problems: string[]): void {
        const d = s.source;
        if (s.bodyLength < 18) throw new Error('its header is cut short');
        const r = readRegion(d, s.bodyAt);
        // Data whose length the header didn't give ends with how many rows it really has.
        const rows = s.unmeasured && !s.cut ? u32(d, s.bodyAt + s.bodyLength - 4) : null;
        const end = s.bodyAt + s.bodyLength - (rows === null ? 0 : 4);
        if (rows !== null && rows > r.height) problems.push(`says it has ${n(rows)} rows, more than its height of ${n(r.height)}`);
        const height = rows === null ? r.height : Math.min(rows, r.height);
        this.budget.take(checkPixels(r.width, height, 'A region'));
        const page = this.pages.get(s.page);
        const sized = { ...r, height };
        const at = s.bodyAt + 17;
        const kind = s.type & 0x3c;
        const bitmap =
            kind === 4
                ? this.text(s, sized, at, end, problems)
                : kind === 20
                  ? this.halftone(s, sized, at, end)
                  : kind === 36
                    ? this.generic(sized, at, end, d)
                    : this.refinement(s, sized, at, end, page, problems);
        if (isIntermediate(s.type)) {
            this.aside.set(s.number, bitmap);
            return;
        }
        if (!page) throw new Error(`it’s for page ${n(s.page)}, which has no page information before it`);
        if (r.operator > 4) throw new Error(`it combines with the page by operator ${r.operator}, which there isn’t`);
        if (page.grows) this.grow(page, Math.min(r.y + height, 0x7fffffff));
        compose(page.bitmap, bitmap, r.x, r.y, r.operator as Operator);
    }

    private generic(r: Region, at: number, end: number, d: Uint8Array): Bitmap {
        const h = readGenericHeader(d, at);
        if (h.extended) throw new Error('it uses the extended template, with twelve adaptive pixels, which isn’t drawn here');
        checkAdaptive(h.adaptive);
        this.budget.take(costOf(r.width * r.height, h.template, h.adaptive) - r.width * r.height);
        if (h.dataAt > end) throw new Error('its header runs past its data');
        if (h.mmr) return decodeMmr(d.subarray(h.dataAt, end), r.width, r.height);
        return decodeGeneric(new MqDecoder(d, h.dataAt, end), new Uint8Array(1 << 16), r.width, r.height, h.template, h.adaptive, h.typical);
    }

    private refinement(s: Segment, r: Region, at: number, end: number, page: Page | undefined, problems: string[]): Bitmap {
        const d = s.source;
        const h = readRefinementHeader(d, at);
        checkRefinement(h.adaptive);
        let old: Bitmap | undefined;
        const from = s.refs.find((x) => this.aside.has(x));
        if (from !== undefined) {
            old = this.aside.get(from)!;
            if (old.width !== r.width || old.height !== r.height)
                problems.push(`is ${n(r.width)} × ${n(r.height)}, but the region it refines is ${n(old.width)} × ${n(old.height)}: they should be the same size`);
        } else if (s.refs.length) throw new Error('the region it refines isn’t there');
        else if (page) old = cut(page.bitmap, r.x, r.y, r.width, r.height);
        if (!old) throw new Error('there’s nothing for it to refine');
        return decodeRefinement(new MqDecoder(d, h.dataAt, end), new Uint8Array(1 << 13), r.width, r.height, h.template, old, 0, 0, h.adaptive, h.typical);
    }

    private text(s: Segment, r: Region, at: number, end: number, problems: string[]): Bitmap {
        const d = s.source;
        const h = readTextHeader(d, at);
        if (h.dataAt > end) throw new Error('its header runs past its data');
        checkRefinement(h.refinement);
        const symbols = this.inputSymbols(s);
        const shape: TextShape = { ...h, width: r.width, height: r.height };
        const refinement = new Uint8Array(1 << 13);
        if (!h.huffman) {
            const mq = new MqDecoder(d, h.dataAt, end);
            return decodeText(shape, symbols, arithmeticText(mq, new Integers(), bitsFor(symbols.length), refinement, h.template, h.refinement, this.budget), this.budget, problems);
        }
        const choose = this.chooser(s);
        const f = h.huffmanFlags;
        const tables: TextTables = {
            first: choose(f & 3, [6, 7]),
            next: choose((f >> 2) & 3, [8, 9, 10]),
            strip: choose((f >> 4) & 3, [11, 12, 13]),
            dw: choose((f >> 6) & 3, [14, 15]),
            dh: choose((f >> 8) & 3, [14, 15]),
            dx: choose((f >> 10) & 3, [14, 15]),
            dy: choose((f >> 12) & 3, [14, 15]),
            size: choose((f >> 14) & 1, [1]),
        };
        const bits = new BitReader(d, h.dataAt, end);
        const codes = readSymbolCodes(bits, symbols.length);
        bits.align();
        const source = huffmanText(bits, end, tables, () => sure(codes.read(bits), 'a symbol'), (h.flags >> 2) & 3, refinement, h.template, h.refinement, this.budget);
        return decodeText(shape, symbols, source, this.budget, problems);
    }

    /** Patterns on a grid, each picked by a number: how dark the picture is there (section 6.6 and Annex C). */
    private halftone(s: Segment, r: Region, at: number, end: number): Bitmap {
        const d = s.source;
        const h = readHalftoneHeader(d, at);
        if (h.dataAt > end) throw new Error('its header runs past its data');
        const patterns = s.refs.map((x) => this.patterns.get(x)).find((x) => x);
        if (!patterns) throw new Error('the patterns it uses aren’t there');
        if (h.operator > 4) throw new Error(`it combines its patterns by operator ${h.operator}, which there isn’t`);
        const { width: pw, height: ph } = patterns[0];
        const cells = checkPixels(h.across, h.down, 'Its grid');
        const planes = bitsFor(patterns.length);
        this.budget.take(cells * (planes + 5));
        const place = (across: number, down: number): [number, number] => [Math.floor((h.x + down * h.stepY + across * h.stepX) / 256), Math.floor((h.y + down * h.stepX - across * h.stepY) / 256)];
        let skip: Bitmap | undefined;
        if (h.skips) {
            skip = { width: h.across, height: h.down, bits: new Uint8Array(cells) };
            for (let y = 0; y < h.down; y++)
                for (let x = 0; x < h.across; x++) {
                    const [px, py] = place(x, y);
                    if (px + pw <= 0 || px >= r.width || py + ph <= 0 || py >= r.height) skip.bits[y * h.across + x] = 1;
                }
        }

        // The numbers, a bit of each at a time from the highest, each plane but the first as its difference from the one before (a Gray code).
        const values = new Uint32Array(cells);
        const mq = h.mmr ? null : new MqDecoder(d, h.dataAt, end);
        const contexts = new Uint8Array(1 << 16);
        let from = h.dataAt;
        let before: Bitmap | null = null;
        for (let plane = 0; plane < planes; plane++) {
            const bitmap: Bitmap = mq
                ? decodeGeneric(mq, contexts, h.across, h.down, h.template, usualAdaptive(h.template), false, skip)
                : decodeMmr(d.subarray(from, end), h.across, h.down, (bytes) => (from += bytes));
            if (before) for (let i = 0; i < cells; i++) bitmap.bits[i] ^= before.bits[i];
            for (let i = 0; i < cells; i++) values[i] = values[i] * 2 + bitmap.bits[i];
            before = bitmap;
        }

        const region: Bitmap = { width: r.width, height: r.height, bits: new Uint8Array(r.width * r.height).fill(h.fill) };
        for (let y = 0; y < h.down; y++)
            for (let x = 0; x < h.across; x++) {
                const [px, py] = place(x, y);
                if (px + pw <= 0 || px >= r.width || py + ph <= 0 || py >= r.height) continue;
                const pattern = patterns[Math.min(values[y * h.across + x], patterns.length - 1)];
                this.budget.take(pw * ph);
                compose(region, pattern, px, py, h.operator);
            }
        return region;
    }
}

/** The codes for a text region's symbols: their lengths, in codes of their own, with runs for the same one again and for none (section 7.4.3.1.7). */
function readSymbolCodes(bits: BitReader, count: number): HuffmanTable {
    const runs = plainTable(Array.from({ length: 35 }, () => bits.read(4)));
    const lengths: number[] = [];
    while (lengths.length < count) {
        const code = sure(runs.read(bits), 'a code’s length');
        if (code < 32) lengths.push(code);
        else {
            if (code === 32 && !lengths.length) throw new Error('its symbols’ codes start by repeating one that isn’t there');
            const same = code === 32 ? lengths[lengths.length - 1] : 0;
            const times = code === 32 ? 3 + bits.read(2) : code === 33 ? 3 + bits.read(3) : 11 + bits.read(7);
            for (let i = 0; i < times && lengths.length < count; i++) lengths.push(same);
        }
    }
    return plainTable(lengths);
}
