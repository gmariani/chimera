import { TooBig } from '../../core/limits';
import { BYPASS, HIGH_THROUGHPUT, MIXED, TERMINATE, type Run } from './blocks';
import type { Packing, Progression, Quantization, Size, Style } from './codestream';

/**
 * Takes a tile's coded data apart (ITU T.800 Annex B). It comes in packets: each is one layer of quality, for one
 * resolution of one component, in one precinct (a part of the picture's area), and holds the next few passes of every
 * code-block there. A packet's header says which blocks it has something for, and how many bytes.
 */

/** A rectangle of a band's numbers, coded on its own. */
export interface Block {
    /** From the band's own corner. */
    x: number;
    y: number;
    width: number;
    height: number;
    /** How many of the highest bit-planes are all 0, and so not coded. */
    zeros: number;
    /** How many bits a length takes, before those its passes add. */
    lengthBits: number;
    passes: number;
    runs: Run[];
    /** Whether it's coded with high throughput (T.814), once its data shows. */
    fast?: boolean;
}

/** Numbers of one kind at one resolution: what's left after low-pass and high-pass filters, across and down. */
export interface Band {
    /** 0 for LL and LH, 1 for HL, 2 for HH: how its bits are guessed. */
    kind: number;
    name: 'LL' | 'HL' | 'LH' | 'HH';
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    /** Where it goes among the component's numbers before its level is undone. */
    left: number;
    top: number;
    /** The most bit-planes its numbers have, and what a 1 in the lowest is worth. */
    planes: number;
    step: number;
    blocks: Block[];
}

interface Precinct {
    bands: { across: number; down: number; x: number; y: number; included: TagTree; zeros: TagTree; blocks: (Block | undefined)[] }[];
    /** The next layer it has a packet for. */
    layer: number;
}

export interface Resolution {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    bands: Band[];
    /** A precinct's size, as powers of two, and how many there are. */
    px: number;
    py: number;
    across: number;
    down: number;
    precincts: Map<number, Precinct>;
}

export interface TileComponent {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    style: Style;
    shift: number;
    resolutions: Resolution[];
}

/** One packet, for showing what's in a tile. */
export interface Packet {
    at: number;
    /** Where its header ends: `at`, when the headers are kept apart. */
    body: number;
    end: number;
    layer: number;
    resolution: number;
    component: number;
    precinct: number;
}

const up = (v: number, by: number) => Math.ceil(v / by);
const down = (v: number, by: number) => Math.floor(v / by);

/** The coded data ended: the picture is drawn from what came before. */
class Ended extends Error {
    constructor(readonly how: 'cut' | 'damaged') {
        super(how);
    }
}

/** How much work drawing one picture may take, in steps of about a nanosecond: a small file can ask for hours of it. */
export class Work {
    constructor(private left: number) {}

    spend(steps: number): void {
        this.left -= steps;
        if (this.left < 0) throw new TooBig('The picture takes more work to draw than any real one: it may be made to hang what opens it.');
    }
}

/**
 * A tag tree (section B.10.2): a number for each block in a rectangle, coded as the least of each four, the least of
 * each four of those, and so on up, so that blocks alike take few bits. It answers whether a block's number is under
 * some limit, reading only what that takes.
 */
class TagTree {
    private readonly levels: { across: number; from: number }[] = [];
    private readonly least: Int32Array;
    private readonly known: Uint8Array;

    constructor(across: number, downward: number) {
        let total = 0;
        for (let w = across, h = downward; ; w = (w + 1) >> 1, h = (h + 1) >> 1) {
            this.levels.push({ across: w, from: total });
            total += w * h;
            if (w * h <= 1) break;
        }
        this.least = new Int32Array(total);
        this.known = new Uint8Array(total);
    }

    under(bits: HeaderBits, x: number, y: number, limit: number): boolean {
        let low = 0;
        for (let l = this.levels.length - 1; l >= 0; l--) {
            const { across, from } = this.levels[l];
            const i = from + (y >> l) * across + (x >> l);
            if (this.least[i] < low) this.least[i] = low;
            while (!this.known[i] && this.least[i] < limit) {
                if (bits.read(1)) this.known[i] = 1;
                else this.least[i]++;
            }
            low = this.least[i];
            if (low >= limit) return false;
        }
        return true;
    }
}

/** A packet header's bits: after a byte of FF, the next has only seven, so no marker can come up by chance. */
class HeaderBits {
    private byte = 0;
    private left = 0;

    constructor(
        private readonly data: Uint8Array,
        public at: number,
        private readonly end: number
    ) {}

    read(count: number): number {
        let v = 0;
        for (let i = 0; i < count; i++) {
            if (!this.left) {
                if (this.at >= this.end) throw new Ended('cut');
                this.left = this.byte === 0xff ? 7 : 8;
                this.byte = this.data[this.at++];
            }
            this.left--;
            v = v * 2 + ((this.byte >> this.left) & 1);
        }
        return v;
    }

    /** Where the header ends: on a byte, and past the stuffed one if the last was FF. */
    finish(): number {
        if (this.byte === 0xff) this.at++;
        return Math.min(this.at, this.end);
    }
}

/** A tile's place on the grid (section B.3). */
export function tileArea(size: Size, tile: number): { x0: number; y0: number; x1: number; y1: number } {
    const p = tile % size.across;
    const q = down(tile, size.across);
    return {
        x0: Math.max(size.tileX + p * size.tileWidth, size.x0),
        y0: Math.max(size.tileY + q * size.tileHeight, size.y0),
        x1: Math.min(size.tileX + (p + 1) * size.tileWidth, size.x1),
        y1: Math.min(size.tileY + (q + 1) * size.tileHeight, size.y1),
    };
}

/** A component's part of a tile, cut into resolutions and bands (sections B.5 to B.7). `shift` is its region of interest's. */
export function layOut(size: Size, tile: number, index: number, style: Style, quantization: Quantization, shift: number): TileComponent {
    const c = size.components[index];
    const area = tileArea(size, tile);
    const [x0, y0, x1, y1] = [up(area.x0, c.dx), up(area.y0, c.dy), up(area.x1, c.dx), up(area.y1, c.dy)];
    const { levels } = style;
    const resolutions: Resolution[] = [];
    for (let r = 0; r <= levels; r++) {
        const scale = 2 ** (levels - r);
        const res = { x0: up(x0, scale), y0: up(y0, scale), x1: up(x1, scale), y1: up(y1, scale) };
        const [px, py] = style.precincts[r];
        const bands: Band[] = (r ? (['HL', 'LH', 'HH'] as const) : (['LL'] as const)).map((name, i) => {
            const level = r ? levels - r + 1 : levels;
            const whole = 2 ** level;
            const ox = name === 'HL' || name === 'HH' ? whole / 2 : 0;
            const oy = name === 'LH' || name === 'HH' ? whole / 2 : 0;
            const number = r ? 3 * (r - 1) + 1 + i : 0;
            // One step for the lowest band gives the rest (equation E-5): a power of two less for each level.
            // A band with none given has nothing in it worth drawing.
            const given = (quantization.kind === 1 ? quantization.steps[0] : quantization.steps[number]) ?? { exponent: 0, mantissa: 0 };
            const exponent = quantization.kind === 1 ? Math.max(0, given.exponent - (r ? r - 1 : 0)) : given.exponent;
            const gain = name === 'LL' ? 0 : name === 'HH' ? 2 : 1;
            const box = {
                x0: Math.max(0, up(x0 - ox, whole)),
                y0: Math.max(0, up(y0 - oy, whole)),
                x1: Math.max(0, up(x1 - ox, whole)),
                y1: Math.max(0, up(y1 - oy, whole)),
            };
            const lower = resolutions[r - 1];
            return {
                ...box,
                name,
                kind: name === 'HL' ? 1 : name === 'HH' ? 2 : 0,
                left: ox ? lower.x1 - lower.x0 : 0,
                top: oy ? lower.y1 - lower.y0 : 0,
                planes: quantization.guard + exponent - 1,
                step: style.reversible ? 1 : 2 ** (c.bits + gain - exponent) * (1 + given.mantissa / 2048),
                blocks: [],
            };
        });
        resolutions.push({
            ...res,
            bands,
            px,
            py,
            across: res.x1 > res.x0 ? up(res.x1, 2 ** px) - down(res.x0, 2 ** px) : 0,
            down: res.y1 > res.y0 ? up(res.y1, 2 ** py) - down(res.y0, 2 ** py) : 0,
            precincts: new Map(),
        });
    }
    return { x0, y0, x1, y1, style, shift, resolutions };
}

function makePrecinct(component: TileComponent, r: number, index: number): Precinct {
    const res = component.resolutions[r];
    // Above the lowest resolution, a precinct's part of each band is half its size.
    const half = r ? 1 : 0;
    const w = 2 ** (res.px - half);
    const h = 2 ** (res.py - half);
    const column = down(res.x0, 2 ** res.px) + (index % res.across);
    const row = down(res.y0, 2 ** res.py) + down(index, res.across);
    const blockWidth = Math.min(2 ** component.style.blockWidth, w);
    const blockHeight = Math.min(2 ** component.style.blockHeight, h);
    return {
        layer: 0,
        bands: res.bands.map((band) => {
            const x0 = Math.max(band.x0, column * w);
            const y0 = Math.max(band.y0, row * h);
            const x1 = Math.min(band.x1, (column + 1) * w);
            const y1 = Math.min(band.y1, (row + 1) * h);
            const x = down(x0, blockWidth);
            const y = down(y0, blockHeight);
            const across = x1 > x0 && y1 > y0 ? up(x1, blockWidth) - x : 0;
            const downward = across ? up(y1, blockHeight) - y : 0;
            return { across, down: downward, x, y, included: new TagTree(across, downward), zeros: new TagTree(across, downward), blocks: [] };
        }),
    };
}

/** A block of a precinct, as its first packet makes it. */
function makeBlock(component: TileComponent, r: number, precinct: Precinct, b: number, i: number, zeros: number): Block {
    const res = component.resolutions[r];
    const band = res.bands[b];
    const grid = precinct.bands[b];
    const half = r ? 1 : 0;
    const w = Math.min(2 ** component.style.blockWidth, 2 ** (res.px - half));
    const h = Math.min(2 ** component.style.blockHeight, 2 ** (res.py - half));
    const column = grid.x + (i % grid.across);
    const row = grid.y + down(i, grid.across);
    // A block is cut at the band's edges, and the precinct's: its size is never more than that.
    const x0 = Math.max(band.x0, column * w);
    const y0 = Math.max(band.y0, row * h);
    const block: Block = {
        x: x0 - band.x0,
        y: y0 - band.y0,
        width: Math.min(band.x1, (column + 1) * w) - x0,
        height: Math.min(band.y1, (row + 1) * h) - y0,
        zeros,
        lengthBits: 3,
        passes: 0,
        runs: [],
    };
    grid.blocks[i] = block;
    band.blocks.push(block);
    return block;
}

/** How many passes a block gets from a packet (Table B.4). */
function readPasses(bits: HeaderBits): number {
    if (!bits.read(1)) return 1;
    if (!bits.read(1)) return 2;
    const two = bits.read(2);
    if (two < 3) return 3 + two;
    const five = bits.read(5);
    return five < 31 ? 6 + five : 37 + bits.read(7);
}

/**
 * A packet's first length for a block in a picture with high-throughput coding (T.814 sections A.4 and B.3). Passes with
 * no data may come first, three at a time; then one cleanup, its length with theirs, and the rest. Where blocks of both
 * kinds are mixed, only the length tells them apart: a fast one's has a 0 first, in more bits than it had to have.
 * Returns how many passes are left.
 */
function readFirst(bits: HeaderBits, block: Block, passes: number, mixed: boolean, taken: { run: Run; length: number }[]): number {
    const power = (v: number) => 31 - Math.clz32(v);
    const run = (block.runs[0] ??= { passes: 0, most: Infinity, pieces: [] });
    const after = (run.passes + passes - 1) % 3;
    const first = passes > after ? passes - after : passes;
    const wide = block.lengthBits + power(first);
    let length = bits.read(wide);
    if (passes > after && length && (!mixed || (length > 1 && block.lengthBits > 3 && length < 2 ** (wide - 1)))) {
        block.fast = true;
        run.passes += first;
        run.most = run.passes;
        taken.push({ run, length });
        return passes - first;
    }
    // All the passes have one length, which may take more bits for it.
    const more = power(passes) - power(first);
    length = length * 2 ** more + bits.read(more);
    if (length) {
        if (!mixed) throw new Ended('damaged');
        block.fast = false;
        taken.push({ run, length });
    }
    run.passes += passes;
    return 0;
}

/** How many passes the next run may have, by the style: one each, or ten, then two and one by turns, or all. With high throughput, one and two by turns. */
function nextRun(flags: number, runs: Run[], fast: boolean): number {
    if (fast) return runs.length % 2 ? 2 : 1;
    if (flags & TERMINATE) return 1;
    if (!(flags & BYPASS)) return Infinity;
    return !runs.length ? 10 : runs[runs.length - 1].most === 2 ? 1 : 2;
}

export interface TileData {
    /** The tile's parts' data, end to end. */
    data: Uint8Array;
    /** The packet headers, when they're kept apart (PPM and PPT). */
    headers: Uint8Array | null;
}

/** Reads packets until the data or the picture runs out. Returns whether every packet was there and made sense. `seen` is told of each. */
export function readPackets(
    size: Size,
    tile: number,
    components: TileComponent[],
    packing: Packing,
    changes: Progression[],
    source: TileData,
    work: Work,
    seen: (p: Packet) => void
): 'whole' | 'cut' | 'damaged' {
    const { data, headers } = source;
    let at = 0;
    let headerAt = 0;

    const packet = (c: number, r: number, k: number, layer: number): void => {
        const component = components[c];
        const res = component.resolutions[r];
        let precinct = res.precincts.get(k);
        if (!precinct) res.precincts.set(k, (precinct = makePrecinct(component, r, k)));
        // One that came already, in an earlier run through the picture (section B.12.2).
        work.spend(20);
        if (layer < precinct.layer) return;
        if (at >= data.length && (!headers || headerAt >= headers.length)) throw new Ended('cut');
        const start = at;
        // The mark before a packet, which its bytes can't look like by chance: no header or coded data has an FF with a byte over 8F after it.
        if (data[at] === 0xff && data[at + 1] === 0x91) at += 6;
        const bits = headers ? new HeaderBits(headers, headerAt, headers.length) : new HeaderBits(data, at, data.length);
        const taken: { run: Run; length: number }[] = [];
        if (bits.read(1)) {
            const { flags } = component.style;
            precinct.bands.forEach((grid, b) => {
                const count = grid.across * grid.down;
                work.spend(count * 20);
                for (let i = 0; i < count; i++) {
                    const x = i % grid.across;
                    const y = down(i, grid.across);
                    let block = grid.blocks[i];
                    if (block ? !bits.read(1) : !grid.included.under(bits, x, y, layer + 1)) continue;
                    if (!block) {
                        let zeros = 0;
                        while (!grid.zeros.under(bits, x, y, zeros + 1)) if (++zeros > 80) throw new Ended('damaged');
                        block = makeBlock(component, r, precinct, b, i, zeros);
                    }
                    let passes = readPasses(bits);
                    while (bits.read(1)) if (++block.lengthBits > 32) throw new Ended('damaged');
                    block.passes += passes;
                    if (flags & HIGH_THROUGHPUT && block.fast === undefined) passes = readFirst(bits, block, passes, (flags & MIXED) !== 0, taken);
                    while (passes > 0) {
                        let run = block.runs[block.runs.length - 1];
                        if (!run || run.passes >= run.most) block.runs.push((run = { passes: 0, most: nextRun(flags, block.runs, block.fast === true), pieces: [] }));
                        const some = Math.min(passes, run.most - run.passes);
                        taken.push({ run, length: bits.read(block.lengthBits + 31 - Math.clz32(some)) });
                        run.passes += some;
                        passes -= some;
                    }
                }
            });
        }
        let end = bits.finish();
        const from = headers ?? data;
        if (from[end] === 0xff && from[end + 1] === 0x92) end += 2;
        if (headers) headerAt = end;
        else at = end;
        const body = at;
        for (const { run, length } of taken) {
            const to = Math.min(at + length, data.length);
            if (to > at) run.pieces.push([at, to]);
            if (at + length > data.length) {
                at = to;
                run.cut = true;
                throw new Ended('cut');
            }
            at = to;
        }
        precinct.layer = layer + 1;
        seen({ at: start, body: headers ? start : body, end: at, layer, resolution: r, component: c, precinct: k });
    };

    const most = components.reduce((a, c) => Math.max(a, c.style.levels), 0) + 1;
    const whole: Progression = { firstResolution: 0, firstComponent: 0, layers: packing.layers, lastResolution: most, lastComponent: components.length, order: packing.order };
    try {
        for (const p of changes.length ? changes : [whole])
            progress(
                size,
                tile,
                components,
                { ...p, layers: Math.min(p.layers, packing.layers), lastResolution: Math.min(p.lastResolution, most), lastComponent: Math.min(p.lastComponent, components.length) },
                packet
            );
    } catch (e) {
        if (e instanceof Ended) return e.how;
        throw e;
    }
    return 'whole';
}

/** Goes through a tile's packets in one of the five orders (section B.12.1). */
function progress(size: Size, tile: number, components: TileComponent[], p: Progression, packet: (c: number, r: number, k: number, layer: number) => void): void {
    const resolutions = range(p.firstResolution, p.lastResolution);
    // Only what has precincts has packets: going through the rest would take long in a picture made for it.
    const having = range(p.firstComponent, p.lastComponent).map((c) => ({
        c,
        r: resolutions.filter((r) => (components[c].resolutions[r]?.across ?? 0) * (components[c].resolutions[r]?.down ?? 0) > 0),
    }));
    const pairs = resolutions.flatMap((r) => having.filter((h) => h.r.includes(r)).map((h) => ({ c: h.c, r })));
    const everywhere = (c: number, r: number, layer: number) => {
        const res = components[c].resolutions[r];
        for (let k = 0; k < res.across * res.down; k++) packet(c, r, k, layer);
    };
    /** Each place where a precinct of these starts, in rows, and there, each of them with one. */
    const places = (list: { c: number; r: number }[]) => {
        const area = tileArea(size, tile);
        const grids = list.map(({ c, r }) => {
            const { dx, dy } = size.components[c];
            const res = components[c].resolutions[r];
            const scale = 2 ** (components[c].style.levels - r);
            // The first precinct starts where the tile does, unless it's on the grid itself.
            const starts = (count: number, from: number, power: number, each: number, edge: number) =>
                new Map(Array.from({ length: count }, (_, i) => [Math.max(edge, (down(from, 2 ** power) + i) * 2 ** power * scale * each), i]));
            return { c, r, res, xs: starts(res.across, res.x0, res.px, dx, area.x0), ys: starts(res.down, res.y0, res.py, dy, area.y0) };
        });
        const sorted = (of: (g: (typeof grids)[number]) => Map<number, number>) => [...new Set(grids.flatMap((g) => [...of(g).keys()]))].sort((a, b) => a - b);
        const xs = sorted((g) => g.xs);
        for (const y of sorted((g) => g.ys)) {
            const here = grids.filter((g) => g.ys.has(y));
            for (const x of xs)
                for (const g of here) {
                    const i = g.xs.get(x);
                    if (i === undefined) continue;
                    for (let layer = 0; layer < p.layers; layer++) packet(g.c, g.r, g.ys.get(y)! * g.res.across + i, layer);
                }
        }
    };
    if (p.order === 0) for (let layer = 0; layer < p.layers; layer++) for (const { c, r } of pairs) everywhere(c, r, layer);
    else if (p.order === 1) for (const r of resolutions) for (let layer = 0; layer < p.layers; layer++) for (const x of pairs) if (x.r === r) everywhere(x.c, r, layer);
    if (p.order === 2) for (const r of resolutions) places(pairs.filter((x) => x.r === r));
    else if (p.order === 3) places(having.flatMap(({ c, r }) => r.map((one) => ({ c, r: one }))));
    else if (p.order === 4) for (const { c, r } of having) places(r.map((one) => ({ c, r: one })));
    else if (p.order > 4) throw new Error(`its packets come in order ${p.order}, which isn’t one of the five there are`);
}

const range = (from: number, to: number): number[] => Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i);
