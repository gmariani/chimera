import { CAUSAL, join, type Run } from './blocks';
import { QUAD_CODES } from './quad-codes';

/**
 * High-throughput JPEG 2000's code-blocks (ITU T.814, which is ISO/IEC 15444-15, clause 7): what takes the place of
 * the arithmetic coder, and decodes about ten times as fast. One pass, the cleanup, codes all of each number at once,
 * down to some bit-plane, instead of a bit at a time. Its bytes hold three streams: the numbers' own bits from the
 * front; which numbers matter, and how many bits they take, from the back; and in between, runs of quads (two by two)
 * with nothing in them. Two more passes can add one bit: to the numbers left at 0 next to one that isn't, and to the rest.
 *
 * Written from the specification.
 */

/** The codes, looked up by the next seven bits. Each entry: its length, then what matters, more bits, known and largest. */
const CODES = new Uint16Array(2 * 8 * 128);
QUAD_CODES.forEach((contexts, table) =>
    contexts.forEach((codes, context) => {
        for (const code of codes.split(' ')) {
            const [matters, more, known, largest] = Array.from(code.slice(0, 4), (c) => parseInt(c, 16));
            const length = Number(code[6]);
            for (let v = parseInt(code.slice(4, 6), 16); v < 128; v += 1 << length) CODES[table * 1024 + context * 128 + v] = length | (matters << 3) | (more << 7) | (known << 8) | (largest << 12);
        }
    })
);

/** How long a run of empty quads each state of the run coder may foretell, as a power of two (Table 2). */
const RUN_POWERS = [0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 4, 5];

/**
 * Bits from the lowest of each byte up. Going forward, a byte after FF has only seven; going backward, one whose
 * lowest seven are all 1 has only those, when the one after it in the file is over 8F. Either way, no marker can come up.
 */
class LowBits {
    private held = 0;
    private count = 0;
    /** Bits given that the data didn't have. */
    private made = 0;

    /** Backward when `step` is -1. `beyond` is what bytes past the end are taken to be, and the first `spare` of them are no fault. */
    constructor(
        private readonly data: Uint8Array,
        private at: number,
        private readonly end: number,
        private readonly step: 1 | -1,
        private last: number,
        private readonly beyond = 0,
        private spare = 0
    ) {}

    private fill(): void {
        while (this.count <= 24) {
            let byte = this.beyond;
            const there = this.at !== this.end;
            if (there) {
                byte = this.data[this.at];
                this.at += this.step;
            }
            const bits = (this.step > 0 ? this.last === 0xff : this.last > 0x8f && (byte & 0x7f) === 0x7f) ? 7 : 8;
            this.last = byte;
            this.held |= (bits === 7 ? byte & 0x7f : byte) << this.count;
            this.count += bits;
            if (!there && --this.spare < 0) this.made += bits;
        }
    }

    /** The next seven bits, left where they are. */
    peek(): number {
        if (this.count < 7) this.fill();
        return this.held & 127;
    }

    skip(bits: number): void {
        this.held >>>= bits;
        this.count -= bits;
    }

    /** Up to 24 bits. */
    read(bits: number): number {
        if (this.count < bits) this.fill();
        const v = this.held & ((1 << bits) - 1);
        this.held >>>= bits;
        this.count -= bits;
        return v;
    }

    /** Whether more was read than there is. */
    get overdrawn(): boolean {
        return this.made > this.count;
    }
}

/** The runs of empty quads (clauses 7.1.3 and 7.3.3): each symbol is 0 for one that's empty. */
class EmptyRuns {
    private byte = 0;
    private left = 0;
    private state = 0;
    private run = 0;
    private stop = false;

    constructor(
        private readonly data: Uint8Array,
        private at: number
    ) {}

    private bit(): number {
        if (!this.left) {
            this.left = this.byte === 0xff ? 7 : 8;
            this.byte = this.at < this.data.length ? this.data[this.at++] : 0xff;
        }
        this.left--;
        return (this.byte >> this.left) & 1;
    }

    symbol(): number {
        if (!this.run && !this.stop) {
            const power = RUN_POWERS[this.state];
            if (this.bit()) {
                this.run = 1 << power;
                this.state = Math.min(12, this.state + 1);
            } else {
                for (let i = 0; i < power; i++) this.run = this.run * 2 + this.bit();
                this.state = Math.max(0, this.state - 1);
                this.stop = true;
            }
        }
        if (this.run) {
            this.run--;
            return 0;
        }
        this.stop = false;
        return 1;
    }
}

/** How many more bits a quad takes than foretold is coded in three parts, each quad's first before either's second (clause 7.3.6). */
function startOfMore(bits: LowBits): number {
    const v = bits.peek();
    bits.skip(v & 1 ? 1 : v & 2 ? 2 : 3);
    return v & 1 ? 1 : v & 2 ? 2 : v & 4 ? 3 : 5;
}
const restOfMore = (bits: LowBits, start: number) => (start < 3 ? 0 : bits.read(start === 3 ? 1 : 5));

export interface Target {
    sizes: Int32Array;
    negative: Uint8Array;
}

export class FastBlockDecoder {
    /** For this row of quads and the one above, from 1: which of each quad's numbers matter, and how many bits those on its lower line take. */
    private above = new Uint8Array(514);
    private here = new Uint8Array(514);
    private bitsAbove = new Uint8Array(1028);
    private bitsHere = new Uint8Array(1028);
    /** What's read of each quad in a row before its numbers: its code, and how many more bits. */
    private readonly codes = new Uint16Array(512);
    private readonly more = new Uint8Array(512);
    private readonly marks = new Uint8Array(1026 * 6 + 66 * 66 + 4096);

    /**
     * Decodes a block into `out`, as `BlockDecoder` leaves its own. `planes` is how many bit-planes are left after the
     * zeros its first packet gave, and `all` how many the band has. Returns whether it made sense.
     */
    decode(data: Uint8Array, width: number, height: number, planes: number, all: number, flags: number, runs: Run[], out: Target): boolean {
        out.sizes.fill(0, 0, width * height);
        out.negative.fill(0, 0, width * height);
        // Each set is a cleanup and its refinement, and starts a bit-plane lower. The last that's there has everything the ones before do.
        let set = (runs.length - 1) >> 1;
        while (set >= 0 && (runs[set * 2].cut || !sizeOf(runs[set * 2]))) set--;
        if (set < 0) return true;
        // Passes with no data can come first, three to a bit-plane, to keep the layers of a picture coded the other way.
        const plane = planes - 1 - (runs[0].passes - 1) / 3 - set;
        if (plane < 0) return false;
        const sound = this.cleanup(join(data, runs[set * 2].pieces).slice(), width, height, plane, all - plane, out);
        const refinement = runs[set * 2 + 1];
        if (!sound || !refinement || refinement.cut || !sizeOf(refinement)) return sound;
        if (!plane) return false;
        this.refine(join(data, refinement.pieces), width, height, plane - 1, (flags & CAUSAL) !== 0, refinement.passes > 1, out);
        return true;
    }

    /** All of each number down to `plane`, which leaves room for `room` bits. */
    private cleanup(data: Uint8Array, width: number, height: number, plane: number, room: number, { sizes, negative }: Target): boolean {
        const length = data.length;
        // The last 12 bits say how long the two streams at the back are, and count as 1s.
        const back = length < 2 ? 0 : data[length - 1] * 16 + (data[length - 2] & 15);
        if (back < 2 || back > length || back > 4079) return false;
        data[length - 1] = 0xff;
        data[length - 2] |= 15;
        const front = length - back;
        // An FF at the end of the numbers' bits is left out, as a segment can't end with one.
        const numbers = new LowBits(data, 0, front, 1, 0, 0xff, 1);
        const empty = new EmptyRuns(data, front);
        const shapes = new LowBits(data, length - 2, front - 1, -1, 0xff);
        shapes.read(4);
        const across = (width + 1) >> 1;
        const { codes, more } = this;
        this.above.fill(0, 0, across + 2);
        this.here.fill(0, 0, across + 2);
        this.bitsAbove.fill(0, 0, across * 2 + 2);
        this.bitsHere.fill(0, 0, across * 2 + 2);
        const most = Math.min(room + 1, 31 - plane);
        const limit = 2 ** Math.min(room, 30 - plane);
        for (let top = 0; top < height; top += 2) {
            const { above, here, bitsAbove, bitsHere } = this;
            const table = top ? 1024 : 0;
            // Which numbers matter, in pairs of quads.
            for (let q = 0; q < across; q += 2) {
                const pair = Math.min(2, across - q);
                for (let i = q; i < q + pair; i++) {
                    const left = here[i];
                    const context = top
                        ? (((above[i] >> 3) | (above[i + 1] >> 1)) & 1) | ((((left >> 2) | (left >> 3)) & 1) << 1) | ((((above[i + 1] >> 3) | (above[i + 2] >> 1)) & 1) << 2)
                        : ((left | (left >> 1)) & 1) | ((left >> 1) & 6);
                    let code = 0;
                    if (context || empty.symbol()) {
                        code = CODES[table + context * 128 + shapes.peek()];
                        shapes.skip(code & 7);
                    }
                    codes[i] = code;
                    here[i + 1] = (code >> 3) & 15;
                }
                const first = codes[q] & 128;
                const second = pair > 1 ? codes[q + 1] & 128 : 0;
                // On the first row nothing is foretold, so both quads of a pair taking many bits has a symbol of its own.
                const extra = !top && first && second ? empty.symbol() * 2 : 0;
                const both = !top && first && second && !extra;
                const a = first ? startOfMore(shapes) : 0;
                const b = !second ? 0 : both && a > 2 ? shapes.read(1) + 1 : startOfMore(shapes);
                const restA = restOfMore(shapes, a);
                const restB = restOfMore(shapes, b);
                more[q] = a + restA + extra + (restA >= 28 ? shapes.read(4) * 4 : 0);
                more[q + 1] = b + restB + extra + (restB >= 28 ? shapes.read(4) * 4 : 0);
            }
            if (shapes.overdrawn) return false;
            // The numbers themselves: each quad's four down, then across.
            for (let q = 0; q < across; q++) {
                const code = codes[q];
                const matters = (code >> 3) & 15;
                bitsHere[q * 2 + 1] = 0;
                bitsHere[q * 2 + 2] = 0;
                if (!matters) continue;
                // With more than one that matters, they're likely to take as many bits as those above.
                const foretold = matters & (matters - 1) ? Math.max(1, Math.max(bitsAbove[q * 2], bitsAbove[q * 2 + 1], bitsAbove[q * 2 + 2], bitsAbove[q * 2 + 3]) - 1) : 1;
                const bound = foretold + more[q];
                if (bound > most) return false;
                for (let j = 0; j < 4; j++) {
                    if (!((matters >> j) & 1)) continue;
                    const known = (code >> (8 + j)) & 1;
                    const bits = bound - known;
                    let v = bits > 24 ? numbers.read(24) | (numbers.read(bits - 24) << 24) : numbers.read(bits);
                    v |= ((code >> (12 + j)) & 1) << bits;
                    const size = (v >>> 1) + 1;
                    const x = q * 2 + (j >> 1);
                    const y = top + (j & 1);
                    // None can matter in the row or column that fills out the last quads.
                    if (size >= limit || x >= width || y >= height) return false;
                    sizes[y * width + x] = (size * 2 + 1) << plane;
                    negative[y * width + x] = v & 1;
                    if (j & 1) bitsHere[x + 1] = 32 - Math.clz32(v | 1);
                }
            }
            if (numbers.overdrawn) return false;
            [this.above, this.here] = [here, above];
            [this.bitsAbove, this.bitsHere] = [bitsHere, bitsAbove];
        }
        return true;
    }

    /** One more bit, in `plane`: for numbers next to one that matters (clause 7.4), and if `both`, for those that did already (7.5). */
    private refine(data: Uint8Array, width: number, height: number, plane: number, causal: boolean, both: boolean, { sizes, negative }: Target): void {
        const { marks } = this;
        const stride = width + 2;
        marks.fill(0, 0, stride * (height + 2));
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (sizes[y * width + x]) marks[(y + 1) * stride + x + 1] = 1;
        const half = 1 << plane;
        if (both) {
            const bits = new LowBits(data, data.length - 1, -1, -1, 0xff);
            for (let top = 0; top < height; top += 4)
                for (let x = 0; x < width; x++) for (let y = top; y < Math.min(top + 4, height); y++) if (sizes[y * width + x]) sizes[y * width + x] += bits.read(1) ? half : -half;
        }
        const bits = new LowBits(data, 0, data.length, 1, 0);
        for (let top = 0; top < height; top += 4) {
            const bottom = Math.min(top + 4, height);
            for (let left = 0; left < width; left += 4) {
                const right = Math.min(left + 4, width);
                let found = false;
                for (let x = left; x < right; x++)
                    for (let y = top, i = (top + 1) * stride + x + 1; y < bottom; y++, i += stride) {
                        if (marks[i]) continue;
                        let near = marks[i - stride - 1] | marks[i - stride] | marks[i - stride + 1] | marks[i - 1] | marks[i + 1];
                        // With a causal style, the stripe below doesn't count.
                        if (!causal || y < top + 3) near |= marks[i + stride - 1] | marks[i + stride] | marks[i + stride + 1];
                        if (!near || !bits.read(1)) continue;
                        marks[i] = 2;
                        sizes[y * width + x] = 3 * half;
                        found = true;
                    }
                if (!found) continue;
                // Their signs come after, for four columns at a time.
                for (let x = left; x < right; x++) for (let y = top; y < bottom; y++) if (marks[(y + 1) * stride + x + 1] === 2) negative[y * width + x] = bits.read(1);
            }
        }
    }
}

const sizeOf = (run: Run) => run.pieces.reduce((a, [from, to]) => a + to - from, 0);
