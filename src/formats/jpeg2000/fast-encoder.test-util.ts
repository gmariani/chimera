import { QUAD_CODES } from './quad-codes.ts';

/**
 * A small, plain encoder of high-throughput code-blocks (ITU T.814 clause 7, turned around), for tests and the
 * generated sample. It keeps its three streams apart where a real one lets them overlap by a few bits.
 */

/** Bits from the lowest of each byte up. Written `backward`, a byte's top bit is left out as clause 7.1.4 has it; forward, as 7.1.2. */
class LowWriter {
    readonly bytes: number[] = [];
    private readonly backward: boolean;
    private byte = 0;
    private used = 0;
    private last: number;

    constructor(backward: boolean) {
        this.backward = backward;
        this.last = backward ? 0xff : 0;
    }

    write(v: number, count: number): void {
        for (let i = 0; i < count; i++) {
            this.byte |= (Math.floor(v / 2 ** i) % 2) << this.used++;
            const short = this.backward ? this.last > 0x8f && this.byte === 0x7f : this.last === 0xff;
            if (this.used === (short ? 7 : 8)) this.end();
        }
    }

    private end(): void {
        this.bytes.push(this.byte);
        this.last = this.byte;
        this.byte = 0;
        this.used = 0;
    }

    /** The bytes, the last filled up with `fill`. */
    finish(fill: 0 | 1): number[] {
        while (this.used) this.write(fill, 1);
        return this.bytes;
    }
}

const RUN_POWERS = [0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 4, 5];

/** Clause 7.3.3's runs. */
class RunWriter {
    private readonly bytes: number[] = [];
    private byte = 0;
    private room = 8;
    private state = 0;
    private run = 0;

    private bit(b: number): void {
        this.byte = this.byte * 2 + b;
        if (--this.room) return;
        this.bytes.push(this.byte);
        this.room = this.byte === 0xff ? 7 : 8;
        this.byte = 0;
    }

    symbol(s: boolean): void {
        const power = RUN_POWERS[this.state];
        if (!s) {
            if (++this.run < 1 << power) return;
            this.bit(1);
            this.state = Math.min(12, this.state + 1);
        } else {
            this.bit(0);
            for (let i = power - 1; i >= 0; i--) this.bit((this.run >> i) & 1);
            this.state = Math.max(0, this.state - 1);
        }
        this.run = 0;
    }

    finish(): number[] {
        if (this.run) this.bit(1);
        while (this.room < 8 && !(this.room === 7 && this.bytes.at(-1) === 0xff)) this.bit(0);
        if (this.bytes.at(-1) === 0xff) this.bytes.push(0);
        return this.bytes;
    }
}

const ones = (v: number) => [0, 1, 2, 3].filter((i) => (v >> i) & 1).length;
const bitsIn = (v: number) => (v ? Math.floor(Math.log2(v)) + 1 : 0);

/** A block's cleanup: every number down to `plane`. */
function cleanup(width: number, height: number, values: number[], plane: number): number[] {
    const numbers = new LowWriter(false);
    const runs = new RunWriter();
    const shapes = new LowWriter(true);
    // The last byte and half the one before are for how long the back is.
    shapes.write(15, 4);
    const size = (x: number, y: number) => (x >= 0 && x < width && y >= 0 && y < height ? Math.floor(Math.abs(values[y * width + x]) / 2 ** plane) : 0);
    const matters = (x: number, y: number) => (size(x, y) ? 1 : 0);
    /** Table 1. */
    const exponent = (x: number, y: number) => (size(x, y) ? bitsIn(2 * size(x, y) - 1) : 0);
    for (let y = 0; y < height; y += 2) {
        for (let x = 0; x < width; x += 4) {
            const pair = [x, x + 2]
                .filter((q) => q < width)
                .map((q) => {
                    const four = [
                        [q, y],
                        [q, y + 1],
                        [q + 1, y],
                        [q + 1, y + 1],
                    ];
                    const shape = four.reduce((a, [i, j], k) => a | (matters(i, j) << k), 0);
                    const context = y
                        ? (matters(q - 1, y - 1) | matters(q, y - 1)) + 2 * (matters(q - 1, y) | matters(q - 1, y + 1)) + 4 * (matters(q + 1, y - 1) | matters(q + 2, y - 1))
                        : (matters(q - 2, y) | matters(q - 2, y + 1)) + 2 * matters(q - 1, y) + 4 * matters(q - 1, y + 1);
                    const above = y && ones(shape) > 1 ? Math.max(...[-1, 0, 1, 2].map((i) => exponent(q + i, y - 1))) - 1 : 1;
                    const foretold = Math.max(1, above);
                    const bound = Math.max(foretold, ...four.map(([i, j]) => exponent(i, j)));
                    const more = shape ? bound - foretold : 0;
                    const largest = four.reduce((a, [i, j], k) => a | (exponent(i, j) === bound ? 1 << k : 0), 0);
                    const code = QUAD_CODES[y ? 1 : 0][context]
                        .split(' ')
                        .map((c) => ({ digits: Array.from(c.slice(0, 4), (d) => parseInt(d, 16)), word: parseInt(c.slice(4, 6), 16), length: Number(c[6]) }))
                        .filter(({ digits: [s, u, known, top] }) => s === shape && u === (more ? 1 : 0) && (!more || (largest & known) === top))
                        // The one that says most about the numbers.
                        .sort((a, b) => ones(b.digits[2]) - ones(a.digits[2]))[0];
                    // With nothing around it, an empty quad has no code, only its part of a run.
                    if (!context) runs.symbol(shape > 0);
                    if (!context && !shape) return { four, shape, more, bound, known: 0 };
                    shapes.write(code.word, code.length);
                    return { four, shape, more, bound, known: code.digits[2] };
                });
            // How many more bits, in parts that take turns (Table 3).
            const more = pair.map((q) => q.more);
            let second = 0;
            if (!y && more[0] && more[1]) {
                const both = Math.min(...more) > 2;
                runs.symbol(both);
                if (both) more.forEach((_, i) => (more[i] -= 2));
                else if (more[0] > 2) second = more[1];
            }
            const coded = more.map((u, i) => (i === 1 && second ? 0 : u));
            coded.forEach((u, i) => {
                if (i === 1 && second) shapes.write(second - 1, 1);
                else if (u) shapes.write(u === 1 ? 1 : u === 2 ? 2 : u < 5 ? 4 : 0, Math.min(u, 3));
            });
            const late = (u: number) => (u > 32 ? 28 + ((u - 33) % 4) : u - 5);
            for (const u of coded) if (u > 2) shapes.write(u < 5 ? u - 3 : late(u), u < 5 ? 1 : 5);
            for (const u of coded) if (u > 32) shapes.write(Math.floor((u - 33) / 4), 4);
            for (const { four, shape, bound, known } of pair)
                four.forEach(([i, j], k) => {
                    if ((shape >> k) & 1) numbers.write(2 * (size(i, j) - 1) + (values[j * width + i] < 0 ? 1 : 0), bound - ((known >> k) & 1));
                });
        }
    }
    const front = numbers.finish(1);
    if (front.at(-1) === 0xff) front.pop();
    const back = [...runs.finish(), ...shapes.finish(0).reverse()];
    const length = back.length + 1;
    back[back.length - 1] = (back[back.length - 1] & 0xf0) | (length & 15);
    return [...front, ...back, length >> 4];
}

/** One more bit below `plane`: the first pass of the refinement, and with `both`, the second. Notes in `known` what's then known of each number. */
function refine(width: number, height: number, values: number[], plane: number, both: boolean, causal: boolean, known: number[]): number[] {
    const found = new LowWriter(false);
    const rest = new LowWriter(true);
    const started = values.map((v) => Math.abs(v) >= 2 ** plane);
    const marked = [...started];
    const half = 2 ** (plane - 1);
    const bit = (i: number) => Math.floor(Math.abs(values[i]) / half) % 2;
    for (let top = 0; top < height; top += 4)
        for (let left = 0; left < width; left += 4) {
            const group: number[] = [];
            for (let x = left; x < Math.min(left + 4, width); x++) for (let y = top; y < Math.min(top + 4, height); y++) group.push(y * width + x);
            const fresh = group.filter((i) => {
                const [x, y] = [i % width, Math.floor(i / width)];
                const near = [-1, 0, 1].some((dy) =>
                    [-1, 0, 1].some((dx) => {
                        const inside = x + dx >= 0 && x + dx < width && y + dy >= 0 && y + dy < height && !(causal && y + dy >= top + 4);
                        return inside && marked[i + dy * width + dx];
                    })
                );
                if (marked[i] || !near) return false;
                found.write(bit(i), 1);
                return (marked[i] = bit(i) === 1);
            });
            for (const i of fresh) {
                found.write(values[i] < 0 ? 1 : 0, 1);
                known[i] = Math.sign(values[i]) * half;
            }
            if (both)
                for (const i of group)
                    if (started[i]) {
                        rest.write(bit(i), 1);
                        known[i] += Math.sign(values[i]) * bit(i) * half;
                    }
        }
    const front = found.finish(0);
    if (front.at(-1) === 0xff) front.push(0);
    return [...front, ...rest.finish(0).reverse()];
}

/** A block coded down to `plane`, and with two or three passes, the one below for what those reach. `known` is what its numbers come to, without what's not coded. */
export function encodeFastBlock(width: number, height: number, values: number[], plane: number, passes: number, causal = false): { segments: number[][]; known: number[] } {
    const known = values.map((v) => Math.sign(v) * Math.floor(Math.abs(v) / 2 ** plane) * 2 ** plane);
    const segments = [cleanup(width, height, values, plane)];
    if (passes > 1) segments.push(refine(width, height, values, plane, passes > 2, causal, known));
    return { segments, known };
}
