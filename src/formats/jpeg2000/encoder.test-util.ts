import { MqEncoder } from '../../core/mq.test-util.ts';
import { encodeFastBlock } from './fast-encoder.test-util.ts';

/**
 * A small, plain JPEG 2000 encoder, for tests and the generated sample: 8-bit components, one tile, the lossless 5/3
 * wavelet, one layer, and one code-block for each band, so no side may be over 64 once it's been halved.
 */

/** High-throughput coding (T.814) for the blocks, or for every other one when they're `mixed`. */
export interface Fast {
    /** 1 loses nothing. With 2 or 3, the lowest bit is left to the passes after the first. */
    passes?: 1 | 2 | 3;
    /** Groups of three passes with no data before the rest. */
    empty?: number;
    causal?: boolean;
    mixed?: boolean;
}

/** One block's passes that share a length, and their bytes. */
interface Segment {
    passes: number;
    data: number[];
}

const be16 = (v: number) => [(v >> 8) & 255, v & 255];
const be32 = (v: number) => [v >>> 24, (v >> 16) & 255, (v >> 8) & 255, v & 255];

interface Band {
    /** 0 LL, 1 HL, 2 LH, 3 HH. */
    kind: number;
    width: number;
    height: number;
    values: number[];
}

/** One step of the 5/3 wavelet along a line (section F.4.8.1): the smooth half, then the detail. */
function split(line: number[]): number[] {
    const count = line.length;
    if (count === 1) return line;
    const at = (v: number[], i: number) => v[i < 0 ? -i : i >= count ? 2 * (count - 1) - i : i];
    const v = [...line];
    for (let i = 1; i < count; i += 2) v[i] -= Math.floor((at(v, i - 1) + at(v, i + 1)) / 2);
    for (let i = 0; i < count; i += 2) v[i] += Math.floor((at(v, i - 1) + at(v, i + 1) + 2) / 4);
    return [...v.filter((_, i) => i % 2 === 0), ...v.filter((_, i) => i % 2 === 1)];
}

/** A component's bands, smallest picture first. */
function bandsOf(values: number[], width: number, height: number, levels: number): Band[][] {
    const out: Band[][] = [];
    const plane = [...values];
    let [w, h] = [width, height];
    for (let level = 0; level < levels; level++) {
        for (let x = 0; x < w; x++) split(Array.from({ length: h }, (_, y) => plane[y * width + x])).forEach((v, y) => (plane[y * width + x] = v));
        for (let y = 0; y < h; y++) split(plane.slice(y * width, y * width + w)).forEach((v, x) => (plane[y * width + x] = v));
        const [lw, lh] = [Math.ceil(w / 2), Math.ceil(h / 2)];
        const cut = (kind: number, x: number, y: number, cw: number, ch: number): Band => ({
            kind,
            width: cw,
            height: ch,
            values: Array.from({ length: cw * ch }, (_, i) => plane[(y + Math.floor(i / cw)) * width + x + (i % cw)]),
        });
        out.unshift([cut(1, lw, 0, w - lw, lh), cut(2, 0, lh, lw, h - lh), cut(3, lw, lh, w - lw, h - lh)]);
        [w, h] = [lw, lh];
    }
    out.unshift([{ kind: 0, width: w, height: h, values: Array.from({ length: w * h }, (_, i) => plane[Math.floor(i / w) * width + (i % w)]) }]);
    return out;
}

/** A code-block's bits (Annex D), written straight from its tables: how many bit-planes it has, and its coded passes. */
function codeBlock({ kind, width, height, values }: Band): { planes: number; segments: Segment[] } {
    const planes = Math.max(0, ...values.map((v) => 32 - Math.clz32(Math.abs(v))));
    if (!planes) return { planes, segments: [] };
    const mq = new MqEncoder();
    const contexts = new Uint8Array(19);
    contexts[0] = 8;
    contexts[17] = 6;
    contexts[18] = 92;
    const matters = new Set<number>();
    const refined = new Set<number>();
    const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height;
    const there = (x: number, y: number) => (inside(x, y) && matters.has(y * width + x) ? 1 : 0);
    const around = (x: number, y: number) => {
        const across = there(x - 1, y) + there(x + 1, y);
        const down = there(x, y - 1) + there(x, y + 1);
        const diagonal = there(x - 1, y - 1) + there(x + 1, y - 1) + there(x - 1, y + 1) + there(x + 1, y + 1);
        return { across, down, diagonal };
    };
    /** Table D.1. */
    const zero = (x: number, y: number) => {
        const { across, down, diagonal: d } = around(x, y);
        if (kind === 3) {
            const beside = across + down;
            return d >= 3 ? 8 : d === 2 ? (beside ? 7 : 6) : d === 1 ? 3 + Math.min(beside, 2) : Math.min(beside, 2);
        }
        const [h, v] = kind === 1 ? [down, across] : [across, down];
        return h === 2 ? 8 : h === 1 ? (v ? 7 : d ? 6 : 5) : v === 2 ? 4 : v === 1 ? 3 : Math.min(d, 2);
    };
    /** Tables D.2 and D.3. */
    const sign = (x: number, y: number) => {
        const side = (sx: number, sy: number) => (there(sx, sy) ? (values[sy * width + sx] < 0 ? -1 : 1) : 0);
        const h = Math.max(-1, Math.min(1, side(x - 1, y) + side(x + 1, y)));
        const v = Math.max(-1, Math.min(1, side(x, y - 1) + side(x, y + 1)));
        const flip = h < 0 || (h === 0 && v < 0) ? 1 : 0;
        mq.bit(contexts, h === 0 ? (v === 0 ? 9 : 10) : 12 + h * v, (values[y * width + x] < 0 ? 1 : 0) ^ flip);
        matters.add(y * width + x);
    };
    const each = (visit: (x: number, y: number) => void) => {
        for (let top = 0; top < height; top += 4) for (let x = 0; x < width; x++) for (let y = top; y < Math.min(top + 4, height); y++) visit(x, y);
    };
    for (let plane = planes - 1; plane >= 0; plane--) {
        const bit = (x: number, y: number) => (Math.abs(values[y * width + x]) >> plane) & 1;
        const seen = new Set<number>();
        if (plane < planes - 1) {
            each((x, y) => {
                const { across, down, diagonal } = around(x, y);
                if (there(x, y) || !(across + down + diagonal)) return;
                seen.add(y * width + x);
                mq.bit(contexts, zero(x, y), bit(x, y));
                if (bit(x, y)) sign(x, y);
            });
            each((x, y) => {
                const i = y * width + x;
                if (!matters.has(i) || seen.has(i)) return;
                const { across, down, diagonal } = around(x, y);
                mq.bit(contexts, refined.has(i) ? 16 : across + down + diagonal ? 15 : 14, bit(x, y));
                refined.add(i);
            });
        }
        for (let top = 0; top < height; top += 4)
            for (let x = 0; x < width; x++) {
                const column = [0, 1, 2, 3].map((k) => top + k).filter((y) => y < height);
                const quiet = (y: number) => {
                    const { across, down, diagonal } = around(x, y);
                    return !there(x, y) && !seen.has(y * width + x) && !(across + down + diagonal);
                };
                let first = 0;
                if (column.length === 4 && column.every(quiet)) {
                    first = column.findIndex((y) => bit(x, y));
                    mq.bit(contexts, 17, first < 0 ? 0 : 1);
                    if (first < 0) continue;
                    mq.bit(contexts, 18, first >> 1);
                    mq.bit(contexts, 18, first & 1);
                    sign(x, top + first);
                    first++;
                }
                for (const y of column.slice(first)) {
                    if (there(x, y) || seen.has(y * width + x)) continue;
                    mq.bit(contexts, zero(x, y), bit(x, y));
                    if (bit(x, y)) sign(x, y);
                }
            }
    }
    return { planes, segments: [{ passes: planes * 3 - 2, data: mq.finish() }] };
}

/** The same with high throughput: its first pass is in the lowest bit-plane, or with more passes, the one above. */
function fastBlock({ width, height, values }: Band, { passes = 1, empty = 0, causal }: Fast): { planes: number; segments: Segment[] } {
    if (values.every((v) => !v)) return { planes: 0, segments: [] };
    const plane = passes > 1 ? 1 : 0;
    const { segments } = encodeFastBlock(width, height, values, plane, passes, causal);
    return { planes: plane + 1 + empty, segments: segments.map((data, i) => ({ passes: i ? passes - 1 : 1 + empty * 3, data })) };
}

/** A packet: a header of bits (section B.10), then its code-blocks' data. */
function packet(bands: Band[], exponents: number[], fast?: Fast): number[] {
    const out: number[] = [];
    let byte = 0;
    let room = 8;
    const bit = (b: number) => {
        byte = byte * 2 + b;
        if (--room) return;
        out.push(byte);
        // After an FF, a 0 first, so there's never a marker.
        room = byte === 0xff ? 7 : 8;
        byte = 0;
    };
    const number = (v: number, count: number) => {
        for (let i = count - 1; i >= 0; i--) bit((v >> i) & 1);
    };
    const bodies: number[][] = [];
    bit(1);
    bands.forEach((band, b) => {
        if (!band.width || !band.height) return;
        const quick = fast && !(fast.mixed && b % 2);
        const { planes, segments } = quick ? fastBlock(band, fast) : codeBlock(band);
        const passes = segments.reduce((a, s) => a + s.passes, 0);
        bit(passes ? 1 : 0);
        if (!passes) return;
        // Bit-planes of nothing but 0, of those the band could have: 2 guard bits are given.
        for (let i = 0; i < exponents[b] + 1 - planes; i++) bit(0);
        bit(1);
        // How many passes (Table B.4).
        if (passes === 1) bit(0);
        else if (passes === 2) number(2, 2);
        else if (passes <= 5) number(0xc + passes - 3, 4);
        else if (passes <= 36) number(0x1e0 + passes - 6, 9);
        else number(0xff80 + passes - 37, 16);
        // The lengths, in 3 bits and as many more as they take, and as the passes give. Among others, a fast block's has one it doesn't need.
        const extra = (v: number) => Math.floor(Math.log2(v));
        const more = Math.max(0, ...segments.map(({ passes: p, data }) => 32 - Math.clz32(data.length) - 3 - extra(p))) + (quick && fast.mixed ? 1 : 0);
        for (let i = 0; i < more; i++) bit(1);
        bit(0);
        for (const { passes: p, data } of segments) {
            number(data.length, 3 + more + extra(p));
            bodies.push(data);
        }
    });
    if (room < 8) {
        byte *= 2 ** room;
        out.push(byte);
        if (byte === 0xff) out.push(0);
    }
    return [...out, ...bodies.flat()];
}

/** A codestream of 8-bit components; three are mixed the reversible way (section G.2). */
export function encodeCodestream(width: number, height: number, components: number[][], levels = 2, comment = '', fast?: Fast): Uint8Array {
    const mixed = components.length === 3;
    let planes = components.map((c) => c.map((v) => v - 128));
    if (mixed) {
        const [r, g, b] = planes;
        planes = [r.map((_, i) => Math.floor((r[i] + 2 * g[i] + b[i]) / 4)), r.map((_, i) => b[i] - g[i]), r.map((_, i) => r[i] - g[i])];
    }
    // Bits each band can take (Equation E-5's ε): one more for color differences, and one or two for detail.
    const exponentsOf = (r: number) => (r ? [10, 10, 11] : [9]);
    const all = planes.map((p) => bandsOf(p, width, height, levels));
    const packets: number[] = [];
    for (let r = 0; r <= levels; r++) for (const bands of all) packets.push(...packet(bands[r], exponentsOf(r), fast));
    const marker = (code: number, body: number[]) => [0xff, code, ...be16(body.length + 2), ...body];
    const exponents = Array.from({ length: levels + 1 }, (_, r) => exponentsOf(r)).flat();
    return Uint8Array.from([
        ...[0xff, 0x4f],
        ...marker(0x51, [fast ? 0x40 : 0, 0, ...[width, height, 0, 0, width, height, 0, 0].flatMap(be32), ...be16(components.length), ...components.flatMap(() => [7, 1, 1])]),
        // Part 15 is needed, and its numbers take 12 bits at most.
        ...(fast ? marker(0x50, [0, 2, 0, 0, fast.mixed ? 0xc0 : 0, 4]) : []),
        ...marker(0x52, [0, 0, 0, 1, mixed ? 1 : 0, levels, 4, 4, fast ? 0x40 | (fast.mixed ? 0x80 : 0) | (fast.causal ? 8 : 0) : 0, 1]),
        ...marker(0x5c, [2 << 5, ...exponents.map((e) => e << 3)]),
        ...(comment ? marker(0x64, [0, 1, ...Array.from(comment, (c) => c.charCodeAt(0))]) : []),
        ...marker(0x90, [0, 0, ...be32(packets.length + 14), 0, 1]),
        ...[0xff, 0x93],
        ...packets,
        ...[0xff, 0xd9],
    ]);
}

/** A box: its length, its four letters, and what's in it. */
export const box = (type: string, ...body: ArrayLike<number>[]): number[] => {
    const inside = body.flatMap((b) => Array.from(b));
    return [...be32(inside.length + 8), ...Array.from(type, (c) => c.charCodeAt(0)), ...inside];
};
export const SIGNATURE_BOX = box('jP  ', [0x0d, 0x0a, 0x87, 0x0a]);
const fileTypeBox = (brand: string) =>
    box(
        'ftyp',
        Array.from(`${brand}\0\0\0\0${brand}`, (c) => c.charCodeAt(0))
    );
export const FILE_TYPE_BOX = fileTypeBox('jp2 ');
export const sizeBox = (width: number, height: number, components: number): number[] => box('ihdr', be32(height), be32(width), be16(components), [7, 7, 0, 0]);
/** A color space by its number: 16 is sRGB, 17 gray. */
export const colorBox = (space: number): number[] => box('colr', [1, 0, 0], be32(space));

/** A codestream in a JP2 file, with more boxes for its header. */
export const jp2 = (codestream: Uint8Array, width: number, height: number, components: number, space: number, more: number[] = [], brand = 'jp2 '): Uint8Array =>
    Uint8Array.from([...SIGNATURE_BOX, ...fileTypeBox(brand), ...box('jp2h', sizeBox(width, height, components), colorBox(space), more), ...box('jp2c', codestream)]);
