import { Budget, checkPixels, MAX_PIXELS, TooBig } from '../../core/limits';
import { minOf } from '../../core/math';
import { BlockDecoder, HIGH_THROUGHPUT } from './blocks';
import {
    COC,
    COD,
    indexSize,
    POC,
    PPM,
    PPT,
    QCC,
    QCD,
    readCoc,
    readCod,
    readProgressions,
    readQuantization,
    RGN,
    u16,
    u32,
    type Codestream,
    type Packing,
    type Progression,
    type Quantization,
    type Segment,
    type Size,
    type Style,
    type TilePart,
} from './codestream';
import { FastBlockDecoder } from './fast-blocks';
import { layOut, readPackets, Work, type Packet, type TileComponent } from './packets';
import { unfold } from './wavelet';

/**
 * Draws a JPEG 2000 codestream (ITU T.800): each tile's packets are taken apart, its code-blocks decoded, the
 * wavelets undone a level at a time, and the components unmixed. Written from the specification, and checked against
 * the conformance files that come with it; high-throughput blocks are T.814's.
 */

/** One component's samples, as whole numbers in the range its bits allow. */
export interface Plane {
    width: number;
    height: number;
    bits: number;
    signed: boolean;
    dx: number;
    dy: number;
    samples: Int32Array;
}

export interface Decoded {
    planes: Plane[];
    /** How many times it's been halved: a picture too large to draw whole is drawn from its lower resolutions. */
    halved: number;
    problems: string[];
}

/** What a header says about how the picture, or one tile, is coded: for all components, and for those with their own. */
interface Coding {
    packing: Packing | null;
    style: Style | null;
    styles: Map<number, Style>;
    quantization: Quantization | null;
    quantizations: Map<number, Quantization>;
    shifts: Map<number, number>;
    progressions: Progression[];
}

const n = (v: number) => v.toLocaleString('en-US');
/** More samples than this aren't drawn at full size when a smaller one is there. */
const MOST_SAMPLES = 1 << 26;
/** About half a minute's work at worst; real pictures of that many samples take a third of it. */
const MOST_WORK = 2 ** 33;

export function readCoding(d: Uint8Array, segments: Segment[], size: Size): Coding {
    const wide = indexSize(size);
    const index = (p: number) => (wide === 1 ? d[p] : u16(d, p));
    const out: Coding = { packing: null, style: null, styles: new Map(), quantization: null, quantizations: new Map(), shifts: new Map(), progressions: [] };
    for (const s of segments) {
        if (s.code === COD) ({ packing: out.packing, style: out.style } = readCod(d, s));
        else if (s.code === COC) {
            const { component, style } = readCoc(d, s, wide);
            out.styles.set(component, style);
        } else if (s.code === QCD) out.quantization = readQuantization(d, s.body, s.end);
        else if (s.code === QCC) out.quantizations.set(index(s.body), readQuantization(d, s.body + wide, s.end));
        else if (s.code === RGN && d[s.body + wide] === 0) out.shifts.set(index(s.body), d[s.body + wide + 1]);
        else if (s.code === POC) out.progressions.push(...readProgressions(d, s, wide));
    }
    return out;
}

/** The pieces of PPM or PPT segments, in the order their first byte gives. */
function ordered(d: Uint8Array, segments: Segment[], code: number): Uint8Array {
    const parts = segments
        .filter((s) => s.code === code)
        .sort((a, b) => d[a.body] - d[b.body])
        .map((s) => d.subarray(s.body + 1, s.end));
    return concat(parts);
}

function concat(parts: Uint8Array[]): Uint8Array {
    if (parts.length === 1) return parts[0];
    const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
    let at = 0;
    for (const p of parts) {
        out.set(p, at);
        at += p.length;
    }
    return out;
}

/** The main header's packed packet headers (PPM), for each tile part in turn: a length, and that many bytes. */
function packedHeaders(d: Uint8Array, main: Segment[]): Uint8Array[] | null {
    if (!main.some((s) => s.code === PPM)) return null;
    const all = ordered(d, main, PPM);
    const out: Uint8Array[] = [];
    for (let p = 0; p + 4 <= all.length;) {
        const length = u32(all, p);
        out.push(all.subarray(p + 4, p + 4 + length));
        p += 4 + length;
    }
    return out;
}

/** How many samples the picture has at a resolution `halved` times smaller. */
function samplesAt(size: Size, halved: number): number {
    const by = 2 ** halved;
    return size.components.reduce((a, c) => a + planeSize(size, c, by).width * planeSize(size, c, by).height, 0);
}

function planeSize(size: Size, c: { dx: number; dy: number }, by: number) {
    const x0 = Math.ceil(Math.ceil(size.x0 / c.dx) / by);
    const y0 = Math.ceil(Math.ceil(size.y0 / c.dy) / by);
    return { x0, y0, width: Math.ceil(Math.ceil(size.x1 / c.dx) / by) - x0, height: Math.ceil(Math.ceil(size.y1 / c.dy) / by) - y0 };
}

export interface Options {
    /** Told of each packet, and the tile it's in: its places are in the tile's data, its parts' end to end. */
    seen?: (tile: number, p: Packet) => void;
    /** The most samples to draw at full size. */
    most?: number;
}

/** Draws the picture. Throws when it can't be drawn at all; what's damaged or missing is left as it is, and said in `problems`. */
export function decodeCodestream(d: Uint8Array, cs: Codestream, options: Options = {}): Decoded {
    const { size } = cs;
    const problems: string[] = [];
    const main = readCoding(d, cs.main, size);
    if (!main.packing || !main.style) throw new Error('There’s no coding style (COD) in its main header.');
    if (!main.quantization) throw new Error('There’s no quantization (QCD) in its main header.');

    // Every tile has to have a level less for the whole picture to do without it.
    const tiles = new Map<number, TilePart[]>();
    for (const part of cs.tileParts) {
        if (part.tile >= size.across * size.down) {
            problems.push(`Tile ${n(part.tile)} is past the last of the picture’s ${n(size.across * size.down)}.`);
            continue;
        }
        const parts = tiles.get(part.tile);
        if (parts) parts.push(part);
        else tiles.set(part.tile, [part]);
    }
    const codings = new Map(
        [...tiles].map(([tile, parts]) => [
            tile,
            readCoding(
                d,
                parts.flatMap((p) => p.segments),
                size
            ),
        ])
    );
    const fewest = minOf([main, ...codings.values()].flatMap((c) => [c.style, ...c.styles.values()]).map((s) => s?.levels ?? 32));
    let halved = 0;
    while (halved < fewest && samplesAt(size, halved) > (options.most ?? MOST_SAMPLES)) halved++;
    const by = 2 ** halved;
    if (samplesAt(size, halved) > MAX_PIXELS * 2)
        throw new TooBig(`The picture is ${n(size.x1 - size.x0)} × ${n(size.y1 - size.y0)}, with ${n(size.components.length)} components: more than the app will draw.`);
    const budget = new Budget('The picture’s samples');
    const planes = size.components.map((c): Plane & { x0: number; y0: number } => {
        const { width, height, x0, y0 } = planeSize(size, c, by);
        budget.take(checkPixels(Math.max(0, width), Math.max(0, height)) * 4);
        return { width, height, x0, y0, bits: c.bits, signed: c.signed, dx: c.dx, dy: c.dy, samples: new Int32Array(Math.max(0, width) * Math.max(0, height)) };
    });
    if (size.components.some((c) => c.bits > 31)) throw new Error('Its samples have more than 31 bits, more than are drawn here.');

    const packed = packedHeaders(d, cs.main);
    const work = new Work(MOST_WORK);
    const blocks: Decoders = { usual: new BlockDecoder(), fast: new FastBlockDecoder() };
    const missing = size.across * size.down - tiles.size;
    if (!tiles.size) throw new Error('None of its tiles are there.');
    if (missing) problems.push(`${n(missing)} of its ${n(size.across * size.down)} tiles ${missing === 1 ? 'isn’t' : 'aren’t'} there.`);
    let cut = 0;
    let unsound = 0;
    let unmixed = false;
    for (const [tile, parts] of tiles) {
        try {
            const own = codings.get(tile)!;
            const packing = own.packing ?? main.packing;
            const progressions = own.progressions.length ? own.progressions : own.packing && !main.progressions.length ? [] : main.progressions;
            work.spend(size.components.length * 2000);
            const components = size.components.map((_, c) => {
                // A tile's own say comes before the main header's, and a component's before everyone's.
                const style = own.styles.get(c) ?? own.style ?? main.styles.get(c) ?? main.style!;
                const quantization = own.quantizations.get(c) ?? own.quantization ?? main.quantizations.get(c) ?? main.quantization!;
                return layOut(size, tile, c, style, quantization, own.shifts.get(c) ?? main.shifts.get(c) ?? 0);
            });
            const data = concat(parts.map((p) => d.subarray(p.data, p.end)));
            const inTile = parts.flatMap((p) => p.segments);
            const headers = inTile.some((s) => s.code === PPT)
                ? concat(parts.map((p) => ordered(d, p.segments, PPT)))
                : packed
                  ? concat(parts.map((p) => packed[cs.tileParts.indexOf(p)] ?? new Uint8Array(0)))
                  : null;
            const whole = readPackets(size, tile, components, packing, progressions, { data, headers }, work, (p) => options.seen?.(tile, p));
            if (whole === 'damaged') problems.push(`Tile ${n(tile)}’s packets stop making sense part of the way: it’s drawn from those before.`);
            else if (whole === 'cut') cut++;
            drawTile(
                components,
                packing.mixed,
                data,
                planes,
                halved,
                blocks,
                work,
                () => unsound++,
                () => (unmixed = true)
            );
        } catch (e) {
            if (e instanceof TooBig) throw e;
            problems.push(`Tile ${n(tile)} can’t be drawn: ${(e as Error).message}.`);
        }
    }
    if (cut)
        problems.push(
            tiles.size === 1
                ? 'Its data ends before the last packet: what’s missing is detail, or the end of the picture.'
                : `${n(cut)} of its tiles ${cut === 1 ? 'ends before its' : 'end before their'} last packet.`
        );
    if (unmixed) problems.push('It says its first three components are mixed, but there aren’t three of the same size: they’re drawn as they are.');
    if (unsound)
        problems.push(
            unsound === 1
                ? 'One of its code-blocks is damaged: it leaves out more bits than it has, or doesn’t have the marks that show it decoded right.'
                : `${n(unsound)} of its code-blocks are damaged: they leave out more bits than they have, or don’t have the marks that show they decoded right.`
        );
    return { planes, halved, problems };
}

interface Decoders {
    usual: BlockDecoder;
    fast: FastBlockDecoder;
}

function drawTile(
    components: TileComponent[],
    mixed: boolean,
    data: Uint8Array,
    planes: (Plane & { x0: number; y0: number })[],
    halved: number,
    blocks: Decoders,
    work: Work,
    unsound: () => void,
    unmixable: () => void
): void {
    const drawn = components.map((c) => drawComponent(c, data, halved, blocks, work, unsound));
    if (mixed) {
        const [a, b, c] = drawn;
        if (!c || a.samples.length !== b.samples.length || a.samples.length !== c.samples.length) unmixable();
        else if (components[0].style.reversible) unmixWhole(a.samples, b.samples, c.samples);
        else unmix(a.samples, b.samples, c.samples);
    }
    drawn.forEach(({ x0, y0, width, height, samples }, i) => {
        const plane = planes[i];
        // Samples with no sign were coded less half their range.
        const middle = plane.signed ? 0 : 2 ** (plane.bits - 1);
        const least = plane.signed ? -(2 ** (plane.bits - 1)) : 0;
        const most = least + 2 ** plane.bits - 1;
        for (let y = 0; y < height; y++) {
            const to = (y + y0 - plane.y0) * plane.width + x0 - plane.x0;
            for (let x = 0; x < width; x++) {
                const v = Math.round(samples[y * width + x]) + middle;
                plane.samples[to + x] = v < least ? least : v > most ? most : v;
            }
        }
    });
}

/** One component of a tile: its blocks decoded into their bands, and the bands put together a level at a time. */
function drawComponent(component: TileComponent, data: Uint8Array, halved: number, blocks: Decoders, work: Work, unsound: () => void) {
    const { style, shift, resolutions } = component;
    const used = resolutions.slice(0, resolutions.length - halved);
    const last = used[used.length - 1];
    const width = last.x1 - last.x0;
    const height = last.y1 - last.y0;
    const area = Math.max(0, width) * Math.max(0, height);
    work.spend(area * 20);
    const samples = style.reversible ? new Int32Array(area) : new Float32Array(area);
    for (const res of used) {
        for (const band of res.bands) {
            for (const block of band.blocks) {
                // Where blocks may be fast, one that never showed which it is has nothing in it.
                if (style.flags & HIGH_THROUGHPUT && block.fast === undefined) continue;
                const planes = band.planes + shift - block.zeros;
                // More left out than the band has is damage; more than 30, real pictures don't have.
                if (planes < 0 || planes > 30) {
                    unsound();
                    continue;
                }
                const { usual, fast } = blocks;
                // A pass goes over every number of the block, even with nothing to read; a fast block has three at most.
                work.spend(500 + block.width * block.height * (block.fast ? 20 : block.passes * 2));
                const sound = block.fast
                    ? fast.decode(data, block.width, block.height, planes, band.planes + shift, style.flags, block.runs, usual)
                    : usual.decode(data, block.width, block.height, band.kind, planes, style.flags, block.runs);
                if (!sound) unsound();
                const { sizes, negative } = usual;
                for (let y = 0, from = 0; y < block.height; y++) {
                    let to = (band.top + block.y + y) * width + band.left + block.x;
                    for (let x = 0; x < block.width; x++, from++, to++) {
                        let v = sizes[from];
                        if (!v) continue;
                        // The region of interest's numbers were all raised above the rest (section H.1).
                        if (shift && v >>> 1 >= 2 ** shift) v >>>= shift;
                        const value = style.reversible ? v >> 1 : (v / 2) * band.step;
                        samples[to] = negative[from] ? -value : value;
                    }
                }
            }
        }
        if (res !== used[0] && res.x1 > res.x0 && res.y1 > res.y0) unfold(samples, width, res.x1 - res.x0, res.y1 - res.y0, res.x0, res.y0, style.reversible);
    }
    return { x0: last.x0, y0: last.y0, width: Math.max(0, width), height: Math.max(0, height), samples };
}

/** The reversible transform undone (section G.2): green, and the differences of blue and red from it. */
function unmixWhole(a: Int32Array | Float32Array, b: Int32Array | Float32Array, c: Int32Array | Float32Array): void {
    for (let i = 0; i < a.length; i++) {
        const green = a[i] - ((b[i] + c[i]) >> 2);
        const red = c[i] + green;
        const blue = b[i] + green;
        a[i] = red;
        b[i] = green;
        c[i] = blue;
    }
}

/** The irreversible one (section G.3): YCbCr. */
function unmix(a: Int32Array | Float32Array, b: Int32Array | Float32Array, c: Int32Array | Float32Array): void {
    for (let i = 0; i < a.length; i++) {
        const y = a[i];
        const cb = b[i];
        const cr = c[i];
        a[i] = y + 1.402 * cr;
        b[i] = y - 0.344136 * cb - 0.714136 * cr;
        c[i] = y + 1.772 * cb;
    }
}
