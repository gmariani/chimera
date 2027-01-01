/**
 * How a JPEG 2000 codestream is cut up (ITU T.800 Annex A): a main header of marker segments, as a JPEG has, then
 * the picture's tiles, each in one part or several with a short header of its own, and the coded data after it.
 */

/** A marker segment: a marker, and for most, a length and what it says. */
export interface Segment {
    code: number;
    at: number;
    /** After the marker and the length. */
    body: number;
    end: number;
}

export interface TilePart {
    tile: number;
    part: number;
    /** How many parts the tile has, or 0 when this one doesn't say. */
    parts: number;
    at: number;
    /** What its header says it takes: 0, all that's left. */
    length: number;
    segments: Segment[];
    /** The coded data. */
    data: number;
    end: number;
}

export interface Component {
    /** Bits per sample, the sign's included. */
    bits: number;
    signed: boolean;
    /** How many of the grid's points each sample covers, across and down. */
    dx: number;
    dy: number;
}

/** The picture's size and its tiles', on the reference grid that every component is laid on (section A.5.1). */
export interface Size {
    capabilities: number;
    x1: number;
    y1: number;
    x0: number;
    y0: number;
    tileWidth: number;
    tileHeight: number;
    tileX: number;
    tileY: number;
    components: Component[];
    across: number;
    down: number;
}

/** How a component is coded (COD and COC). */
export interface Style {
    levels: number;
    /** A code-block's size, as powers of two. */
    blockWidth: number;
    blockHeight: number;
    /** What the coding passes do besides the usual: a bit each (Table A.19). */
    flags: number;
    /** 5/3, which loses nothing, rather than 9/7. */
    reversible: boolean;
    /** Each resolution's precincts, as powers of two across and down. */
    precincts: [number, number][];
}

/** What a tile's packets have in common (COD). */
export interface Packing {
    order: number;
    layers: number;
    /** Whether the first three components were mixed, to code better. */
    mixed: boolean;
    /** Markers that may come before packets, and must come after their headers. */
    starts: boolean;
    ends: boolean;
}

/** How finely each band's numbers were rounded (QCD and QCC). */
export interface Quantization {
    /** 0 not at all, 1 by one step that gives the rest, 2 by a step for each band. */
    kind: number;
    guard: number;
    steps: { exponent: number; mantissa: number }[];
}

/** One change of the order packets come in (POC): the part of the picture it goes through, and how. */
export interface Progression {
    firstResolution: number;
    firstComponent: number;
    layers: number;
    lastResolution: number;
    lastComponent: number;
    order: number;
}

export interface Codestream {
    start: number;
    size: Size;
    /** The main header. */
    main: Segment[];
    tileParts: TilePart[];
    /** Where the end marker is, or null when there's none. */
    endMarker: number | null;
    end: number;
    problems: string[];
}

export const SOC = 0xff4f;
export const CAP = 0xff50;
export const SIZ = 0xff51;
export const COD = 0xff52;
export const COC = 0xff53;
export const TLM = 0xff55;
export const PRF = 0xff56;
export const PLM = 0xff57;
export const PLT = 0xff58;
export const CPF = 0xff59;
export const QCD = 0xff5c;
export const QCC = 0xff5d;
export const RGN = 0xff5e;
export const POC = 0xff5f;
export const PPM = 0xff60;
export const PPT = 0xff61;
export const CRG = 0xff63;
export const COM = 0xff64;
export const SOT = 0xff90;
export const SOP = 0xff91;
export const EPH = 0xff92;
export const SOD = 0xff93;
export const EOC = 0xffd9;

export const u16 = (d: Uint8Array, at: number): number => ((d[at] ?? 0) << 8) | (d[at + 1] ?? 0);
export const u32 = (d: Uint8Array, at: number): number => ((u16(d, at) << 16) | u16(d, at + 2)) >>> 0;
const n = (v: number) => v.toLocaleString('en-US');

/** Whether a marker stands alone, with no length after it. */
const alone = (code: number) => code === SOC || code === SOD || code === EOC || code === EPH || (code >= 0xff30 && code <= 0xff3f);

/** A component's number takes two bytes once there are 257 of them. */
export const indexSize = (size: Size): number => (size.components.length < 257 ? 1 : 2);

/** SIZ: throws when the sizes can't be. */
function readSize(d: Uint8Array, s: Segment): Size {
    const p = s.body;
    if (s.end - p < 36) throw new Error('The picture’s size (SIZ) is cut short.');
    const size: Size = {
        capabilities: u16(d, p),
        x1: u32(d, p + 2),
        y1: u32(d, p + 6),
        x0: u32(d, p + 10),
        y0: u32(d, p + 14),
        tileWidth: u32(d, p + 18),
        tileHeight: u32(d, p + 22),
        tileX: u32(d, p + 26),
        tileY: u32(d, p + 30),
        components: [],
        across: 0,
        down: 0,
    };
    const count = u16(d, p + 34);
    if (!count || count > 16384) throw new Error(`The picture has ${n(count)} components; there can be 1 to 16,384.`);
    if (p + 36 + count * 3 > s.end) throw new Error(`The picture says it has ${n(count)} components, more than its size (SIZ) describes.`);
    for (let i = 0; i < count; i++) {
        const at = p + 36 + i * 3;
        const component = { bits: (d[at] & 0x7f) + 1, signed: d[at] > 127, dx: d[at + 1], dy: d[at + 2] };
        if (!component.dx || !component.dy) throw new Error(`Component ${i} has a sample every 0 points, which can’t be.`);
        size.components.push(component);
    }
    if (size.x1 <= size.x0 || size.y1 <= size.y0) throw new Error(`The picture’s area ends at ${n(size.x1)}, ${n(size.y1)}, before it starts at ${n(size.x0)}, ${n(size.y0)}.`);
    if (!size.tileWidth || !size.tileHeight) throw new Error('The picture’s tiles have no size.');
    if (size.tileX > size.x0 || size.tileY > size.y0 || size.tileX + size.tileWidth <= size.x0 || size.tileY + size.tileHeight <= size.y0)
        throw new Error('The picture’s first tile doesn’t cover its first point.');
    size.across = Math.ceil((size.x1 - size.tileX) / size.tileWidth);
    size.down = Math.ceil((size.y1 - size.tileY) / size.tileHeight);
    return size;
}

/** The coding style from the levels on, the same in COD and COC; `own` when it gives precinct sizes. */
function readStyle(d: Uint8Array, p: number, end: number, own: boolean): Style {
    const levels = d[p] ?? 0;
    if (p + 5 + (own ? levels + 1 : 0) > end) throw new Error('A coding style (COD or COC) is cut short.');
    if (levels > 32) throw new Error(`${levels} levels of wavelets are more than the 32 there can be.`);
    const blockWidth = (d[p + 1] & 15) + 2;
    const blockHeight = (d[p + 2] & 15) + 2;
    if (blockWidth > 10 || blockHeight > 10 || blockWidth + blockHeight > 12)
        throw new Error(`Its code-blocks are ${n(2 ** blockWidth)} × ${n(2 ** blockHeight)}; they can be 1,024 across or down at most, and 4,096 in all.`);
    if (d[p + 4] > 1) throw new Error(`It uses wavelet transform ${d[p + 4]}, which isn’t one of T.800’s two.`);
    const precincts = Array.from({ length: levels + 1 }, (_, i): [number, number] => (own ? [d[p + 5 + i] & 15, d[p + 5 + i] >> 4] : [15, 15]));
    if (precincts.some(([x, y], i) => i > 0 && (!x || !y))) throw new Error('A precinct one sample across or down can only be at the lowest resolution.');
    return { levels, blockWidth, blockHeight, flags: d[p + 3], reversible: d[p + 4] === 1, precincts };
}

export function readCod(d: Uint8Array, s: Segment): { packing: Packing; style: Style } {
    const p = s.body;
    if (s.end - p < 10) throw new Error('The coding style (COD) is cut short.');
    const packing = { order: d[p + 1], layers: u16(d, p + 2), mixed: d[p + 4] === 1, starts: (d[p] & 2) !== 0, ends: (d[p] & 4) !== 0 };
    return { packing, style: readStyle(d, p + 5, s.end, (d[p] & 1) === 1) };
}

export function readCoc(d: Uint8Array, s: Segment, wide: number): { component: number; style: Style } {
    const p = s.body;
    if (s.end - p < wide + 6) throw new Error('A component’s coding style (COC) is cut short.');
    return { component: wide === 1 ? d[p] : u16(d, p), style: readStyle(d, p + wide + 1, s.end, (d[p + wide] & 1) === 1) };
}

export function readQuantization(d: Uint8Array, p: number, end: number): Quantization {
    const kind = d[p] & 31;
    const steps: Quantization['steps'] = [];
    if (kind > 2) throw new Error(`Quantization of kind ${kind} isn’t one of T.800’s three.`);
    if (kind === 0) for (let at = p + 1; at < end; at++) steps.push({ exponent: d[at] >> 3, mantissa: 0 });
    else for (let at = p + 1; at + 1 < end; at += 2) steps.push({ exponent: d[at] >> 3, mantissa: u16(d, at) & 0x7ff });
    return { kind, guard: d[p] >> 5, steps };
}

export function readProgressions(d: Uint8Array, s: Segment, wide: number): Progression[] {
    const out: Progression[] = [];
    const index = (at: number) => (wide === 1 ? d[at] : u16(d, at));
    for (let p = s.body; p + 5 + 2 * wide <= s.end; p += 5 + 2 * wide) {
        out.push({
            firstResolution: d[p],
            firstComponent: index(p + 1),
            layers: u16(d, p + 1 + wide),
            lastResolution: d[p + 3 + wide],
            // 0 stands for 256: a byte can't hold it.
            lastComponent: index(p + 4 + wide) || (wide === 1 ? 256 : 16384),
            order: d[p + 4 + 2 * wide],
        });
    }
    return out;
}

/** A codestream's parts, from its start-of-codestream marker. Throws when it isn't one. */
export function readCodestream(d: Uint8Array, start = 0, limit = d.length): Codestream {
    if (u16(d, start) !== SOC || u16(d, start + 2) !== SIZ) throw new Error('No JPEG 2000 codestream: it should start FF 4F FF 51.');
    const problems: string[] = [];
    const segmentAt = (at: number): Segment | null => {
        if (at + 2 > limit) return null;
        const code = u16(d, at);
        if (code < 0xff00) return null;
        if (alone(code)) return { code, at, body: at + 2, end: at + 2 };
        const length = u16(d, at + 2);
        if (length < 2 || at + 2 + length > limit) return null;
        return { code, at, body: at + 4, end: at + 2 + length };
    };

    const main: Segment[] = [];
    let at = start;
    let size: Size | null = null;
    for (;;) {
        const s = segmentAt(at);
        if (!s) {
            if (!size) throw new Error('The codestream’s header is damaged before the picture’s size.');
            problems.push(at + 2 > limit ? 'The codestream ends in its main header.' : `There’s no marker at byte ${n(at)}, where the main header should go on.`);
            return { start, size, main, tileParts: [], endMarker: null, end: at, problems };
        }
        if (s.code === SOT || s.code === EOC) break;
        if (s.code === SIZ && !size) size = readSize(d, s);
        main.push(s);
        at = s.end;
    }

    const tileParts: TilePart[] = [];
    let endMarker: number | null = null;
    while (at < limit) {
        const s = segmentAt(at);
        if (s?.code === EOC) {
            endMarker = at;
            at += 2;
            break;
        }
        if (s?.code !== SOT || s.end - s.body < 8) {
            problems.push(`There’s no tile part at byte ${n(at)}, where the next should be.`);
            break;
        }
        const length = u32(d, s.body + 2);
        const part: TilePart = { tile: u16(d, s.body), part: d[s.body + 6], parts: d[s.body + 7], at, length, segments: [s], data: 0, end: 0 };
        const where = `Tile ${n(part.tile)}’s part ${part.part}`;
        let p = s.end;
        for (;;) {
            const next = segmentAt(p);
            if (!next || next.code === SOT || next.code === EOC) {
                problems.push(`${where} has no start-of-data marker.`);
                part.data = p;
                break;
            }
            part.segments.push(next);
            p = next.end;
            if (next.code === SOD) {
                part.data = p;
                break;
            }
        }
        if (length === 0) {
            // Everything to the end of the codestream, but for its end marker.
            part.end = limit - part.data >= 2 && u16(d, limit - 2) === EOC ? limit - 2 : limit;
        } else if (at + length > limit) {
            problems.push(`${where} says it takes ${n(length)} bytes, but only ${n(limit - at)} are left.`);
            part.end = limit;
        } else if (at + length < part.data) {
            problems.push(`${where} says it takes ${n(length)} bytes, fewer than its own header’s ${n(part.data - at)}.`);
            part.end = part.data;
        } else part.end = at + length;
        tileParts.push(part);
        at = part.end;
    }
    if (endMarker === null) problems.push('The codestream has no end marker (FF D9): it may be cut short.');
    return { start, size: size!, main, tileParts, endMarker, end: at, problems };
}
