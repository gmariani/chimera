import { MqDecoder } from '../../core/mq';

/**
 * JPEG 2000's code-blocks (ITU T.800 Annex D): a small rectangle of a band's numbers, coded a bit of each at a time,
 * from the highest. Each bit-plane takes three passes: those likely to start mattering (next to one that does),
 * another bit of those that already do, and the rest. What's around a number picks the context its bit is coded in.
 */

/** What a style's flags do (Table A.19). */
export const BYPASS = 1;
export const RESET = 2;
export const TERMINATE = 4;
export const CAUSAL = 8;
export const SYMBOLS = 32;
/** T.814's high-throughput coding in place of all this (see fast-blocks.ts), for some of the blocks when they're mixed. */
export const HIGH_THROUGHPUT = 64;
export const MIXED = 128;

/** Passes coded together, and the pieces of the file they're in (one from each layer they span). */
export interface Run {
    passes: number;
    /** How many passes it may have before the next run starts. */
    most: number;
    pieces: [number, number][];
    /** The data ends before it does. */
    cut?: boolean;
}

/* What's kept for each number: which of its eight neighbors matter yet, the signs of the four beside it, and where it stands itself. */
const N = 1;
const S = 2;
const E = 4;
const W = 8;
const NE = 16;
const NW = 32;
const SE = 64;
const SW = 128;
const AROUND = 255;
/** A neighbor's sign is its bit, eight up. */
const SIGNS = 8;
const MATTERS = 1 << 12;
const REFINED = 1 << 13;
const VISITED = 1 << 14;

const count = (v: number, ...bits: number[]) => bits.reduce((a, b) => a + (v & b ? 1 : 0), 0);

/** The context a number's first 1 is coded in, by the neighbors that matter (Table D.1): for LL and LH, HL, and HH bands. */
const ZERO_CODING = [0, 1, 2].map((kind) =>
    Uint8Array.from({ length: 256 }, (_, v) => {
        const across = count(v, E, W);
        const down = count(v, N, S);
        const diagonal = count(v, NE, NW, SE, SW);
        if (kind === 2) {
            const beside = across + down;
            if (diagonal >= 3) return 8;
            if (diagonal === 2) return beside ? 7 : 6;
            if (diagonal === 1) return beside >= 2 ? 5 : 3 + beside;
            return Math.min(beside, 2);
        }
        const [h, d] = kind === 1 ? [down, across] : [across, down];
        if (h === 2) return 8;
        if (h === 1) return d ? 7 : diagonal ? 6 : 5;
        if (d) return d === 2 ? 4 : 3;
        return Math.min(diagonal, 2);
    })
);

/** The context a sign is coded in, doubled, plus whether it's coded the other way around (Tables D.2 and D.3), by the four beside it and their signs. */
const SIGN_CODING = Uint8Array.from({ length: 256 }, (_, v) => {
    const side = (bit: number) => (v & bit ? (v & (bit << 4) ? -1 : 1) : 0);
    const h = Math.max(-1, Math.min(1, side(E) + side(W)));
    const d = Math.max(-1, Math.min(1, side(N) + side(S)));
    const flip = h < 0 || (h === 0 && d < 0);
    const context = h === 0 ? (d === 0 ? 9 : 10) : 12 + h * d;
    return context * 2 + (flip ? 1 : 0);
});

const RUN_LENGTH = 17;
const UNIFORM = 18;

/** Bits stored plain, as the bypass writes them: after a byte of FF, the next has only seven. */
class RawBits {
    private byte = 0;
    private left = 0;
    private at = 0;

    constructor(private readonly data: Uint8Array) {}

    bit(): number {
        if (!this.left) {
            this.left = this.byte === 0xff ? 7 : 8;
            this.byte = this.at < this.data.length ? this.data[this.at++] : 0xff;
        }
        this.left--;
        return (this.byte >> this.left) & 1;
    }
}

export class BlockDecoder {
    /** What the last block came to: each number's size, doubled, with the middle of what's not known added; and whether it's negative. */
    readonly sizes = new Int32Array(4096);
    readonly negative = new Uint8Array(4096);
    private readonly states = new Uint16Array(1026 * 6 + 66 * 66 + 4096);
    private readonly contexts = new Uint8Array(19);

    /** Decodes a block. `kind` is its band's: 0 for LL and LH, 1 for HL, 2 for HH. Returns whether the marks that check it were right. */
    decode(data: Uint8Array, width: number, height: number, kind: number, planes: number, flags: number, runs: Run[]): boolean {
        const { sizes, negative, states, contexts } = this;
        const stride = width + 2;
        sizes.fill(0, 0, width * height);
        negative.fill(0, 0, width * height);
        states.fill(0, 0, stride * (height + 2));
        this.reset();
        let plane = planes - 1;
        let type = 2;
        let pass = 0;
        let sound = true;
        for (const run of runs) {
            const bytes = join(data, run.pieces);
            const raw = flags & BYPASS && pass >= 10 && type < 2 ? new RawBits(bytes) : null;
            const mq = new MqDecoder(bytes, 0, bytes.length);
            for (let i = 0; i < run.passes && plane >= 0; i++, pass++) {
                if (type === 0) this.significance(mq, raw, width, height, plane, ZERO_CODING[kind], flags);
                else if (type === 1) this.refinement(mq, raw, width, height, plane);
                else {
                    this.cleanup(mq, width, height, plane, ZERO_CODING[kind], flags);
                    if (flags & SYMBOLS) {
                        let mark = 0;
                        for (let k = 0; k < 4; k++) mark = (mark << 1) | mq.bit(contexts, UNIFORM);
                        if (mark !== 10) sound = false;
                    }
                }
                if (flags & RESET) this.reset();
                if (++type === 3) {
                    type = 0;
                    plane--;
                }
            }
        }
        return sound;
    }

    /** Every context as it starts (Table D.7). */
    private reset(): void {
        this.contexts.fill(0);
        this.contexts[0] = 4 * 2;
        this.contexts[RUN_LENGTH] = 3 * 2;
        this.contexts[UNIFORM] = 46 * 2;
    }

    /** A number has its first 1, and its neighbors are told. With a causal style, those in the stripe above aren't. */
    private start(at: number, i: number, stride: number, sign: number, plane: number, tellAbove: boolean): void {
        const s = this.states;
        this.sizes[at] = 3 << plane;
        this.negative[at] = sign;
        const signs = sign << SIGNS;
        s[i] |= MATTERS;
        s[i - 1] |= E | (E * signs);
        s[i + 1] |= W | (W * signs);
        s[i + stride] |= N | (N * signs);
        s[i + stride - 1] |= NE;
        s[i + stride + 1] |= NW;
        if (tellAbove) {
            s[i - stride] |= S | (S * signs);
            s[i - stride - 1] |= SE;
            s[i - stride + 1] |= SW;
        }
    }

    private sign(mq: MqDecoder, state: number): number {
        const coding = SIGN_CODING[(state & 15) | ((state >> 4) & 0xf0)];
        return mq.bit(this.contexts, coding >> 1) ^ (coding & 1);
    }

    /** Those next to one that matters, that don't yet themselves. */
    private significance(mq: MqDecoder, raw: RawBits | null, width: number, height: number, plane: number, zero: Uint8Array, flags: number): void {
        const { states, contexts } = this;
        const stride = width + 2;
        const causal = (flags & CAUSAL) !== 0;
        for (let top = 0; top < height; top += 4) {
            const bottom = Math.min(top + 4, height);
            for (let x = 0; x < width; x++) {
                let i = (top + 1) * stride + x + 1;
                for (let y = top; y < bottom; y++, i += stride) {
                    const state = states[i];
                    if (!(state & AROUND) || state & MATTERS) continue;
                    if (raw ? raw.bit() : mq.bit(contexts, zero[state & AROUND])) this.start(y * width + x, i, stride, raw ? raw.bit() : this.sign(mq, state), plane, !causal || y > top);
                    states[i] |= VISITED;
                }
            }
        }
    }

    /** Another bit of those that matter already. */
    private refinement(mq: MqDecoder, raw: RawBits | null, width: number, height: number, plane: number): void {
        const { states, contexts, sizes } = this;
        const stride = width + 2;
        const half = 1 << plane;
        for (let top = 0; top < height; top += 4) {
            const bottom = Math.min(top + 4, height);
            for (let x = 0; x < width; x++) {
                let i = (top + 1) * stride + x + 1;
                for (let y = top; y < bottom; y++, i += stride) {
                    const state = states[i];
                    if ((state & (MATTERS | VISITED)) !== MATTERS) continue;
                    const bit = raw ? raw.bit() : mq.bit(contexts, state & REFINED ? 16 : state & AROUND ? 15 : 14);
                    sizes[y * width + x] += bit ? half : -half;
                    states[i] |= REFINED;
                }
            }
        }
    }

    /** All the rest; four in a column with nothing around them are coded as one. */
    private cleanup(mq: MqDecoder, width: number, height: number, plane: number, zero: Uint8Array, flags: number): void {
        const { states, contexts } = this;
        const stride = width + 2;
        const causal = (flags & CAUSAL) !== 0;
        for (let top = 0; top < height; top += 4) {
            const bottom = Math.min(top + 4, height);
            for (let x = 0; x < width; x++) {
                let i = (top + 1) * stride + x + 1;
                let y = top;
                let known = false;
                if (bottom - top === 4 && !((states[i] | states[i + stride] | states[i + 2 * stride] | states[i + 3 * stride]) & (MATTERS | VISITED | AROUND))) {
                    if (!mq.bit(contexts, RUN_LENGTH)) continue;
                    // How many 0s come before the first 1.
                    const skip = (mq.bit(contexts, UNIFORM) << 1) | mq.bit(contexts, UNIFORM);
                    y += skip;
                    i += skip * stride;
                    known = true;
                }
                for (; y < bottom; y++, i += stride) {
                    const state = states[i];
                    if (!(state & (MATTERS | VISITED)) && (known || mq.bit(contexts, zero[state & AROUND]))) this.start(y * width + x, i, stride, this.sign(mq, state), plane, !causal || y > top);
                    known = false;
                    states[i] &= ~VISITED;
                }
            }
        }
    }
}

export function join(data: Uint8Array, pieces: [number, number][]): Uint8Array {
    if (pieces.length === 1) return data.subarray(pieces[0][0], pieces[0][1]);
    const out = new Uint8Array(pieces.reduce((a, [from, to]) => a + to - from, 0));
    let at = 0;
    for (const [from, to] of pieces) {
        out.set(data.subarray(from, to), at);
        at += to - from;
    }
    return out;
}
