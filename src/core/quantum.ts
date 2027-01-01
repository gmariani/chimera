import { Sliding } from './sliding';

/**
 * Quantum, the compression David Stafford's Cinematronics sold Microsoft, in cabinets of the mid-1990s: Windows 95's
 * floppies, Internet Explorer 4's. Repeats of earlier data and single bytes, in a window of up to 2 MB, with arithmetic
 * coding: the whole stream is one fraction, each symbol a stretch of what's left of its range, as wide as it's common.
 *
 * What's coming is said first by a "selector": one of four quarters of the 256 bytes, a repeat of 3, of 4, or of 5 or
 * more. Each has a table ("model") of how common its symbols have been, which adapts as it goes. Repeats' distances and
 * lengths are a "slot" from a model, and plain bits for where past its start.
 *
 * In a cabinet, every 32 KB unpacked is one of its data blocks: the coder starts afresh there, and the models don't.
 *
 * Written from Matthew Russotto's "Quantum compression format" (http://www.speakeasy.org/~russotto/quantumcomp.html,
 * kept by the Internet Archive). No code taken: its appendix has part of a decoder in C, which was read for how the
 * range is narrowed.
 */

const FRAME = 32768;
/** Each distance slot's first distance (less 1), and how many bits say where past it. */
const EXTRA = Array.from({ length: 42 }, (_, i) => Math.max(0, (i >> 1) - 1));
const BASE = EXTRA.reduce<number[]>((list, _, i) => [...list, i ? list[i - 1] + 2 ** EXTRA[i - 1] : 0], []);
/** And each length slot's, from 5. The last is a length of its own. */
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const LENGTH_BASE = LENGTH_EXTRA.reduce<number[]>((list, _, i) => [...list, i ? list[i - 1] + 2 ** LENGTH_EXTRA[i - 1] : 0], []);

/** How much a symbol gains each time it's met, and the total past which a model is scaled down. */
const GAIN = 8;
const MOST = 3800;

/** How common each of some symbols has been: each with the sum for all after it in the table, the whole sum first. */
class Model {
    private readonly symbols: Uint8Array;
    private readonly sums: Uint16Array;
    /** Scalings until the table is next put in order. */
    private untilSorted = 4;

    constructor(first: number, count: number) {
        this.symbols = Uint8Array.from({ length: count }, (_, i) => first + i);
        // sums[i] is for the symbols from i on, so symbol i's own share is sums[i] - sums[i + 1].
        this.sums = Uint16Array.from({ length: count + 1 }, (_, i) => count - i);
    }

    read(coder: Coder): number {
        const { sums } = this;
        const where = coder.where(sums[0]);
        let i = 0;
        while (sums[i + 1] > where) i++;
        coder.narrow(sums[i + 1], sums[i], sums[0]);
        const symbol = this.symbols[i];
        for (let k = 0; k <= i; k++) sums[k] += GAIN;
        if (sums[0] > MOST) this.scale();
        return symbol;
    }

    private scale(): void {
        const { symbols, sums } = this;
        const count = symbols.length;
        if (--this.untilSorted) {
            for (let i = count - 1; i >= 0; i--) sums[i] = Math.max(sums[i] >> 1, sums[i + 1] + 1);
            return;
        }
        this.untilSorted = 50;
        const shares = Array.from(symbols, (_, i) => (sums[i] - sums[i + 1] + 1) >> 1);
        // The order of equals matters, and comes from sorting just this way.
        for (let i = 0; i < count - 1; i++)
            for (let k = i + 1; k < count; k++)
                if (shares[i] < shares[k]) {
                    [shares[i], shares[k]] = [shares[k], shares[i]];
                    [symbols[i], symbols[k]] = [symbols[k], symbols[i]];
                }
        for (let i = count - 1; i >= 0; i--) sums[i] = sums[i + 1] + shares[i];
    }
}

/** The arithmetic decoder: a range of 16 bits, and where in it the data is. Plain bits are taken from after that. */
class Coder {
    private low = 0;
    private high = 0xffff;
    private code: number;
    /** In bits. */
    private at = 0;
    private readonly end: number;

    constructor(private readonly data: Uint8Array) {
        // The decoder reads 16 bits ahead of what it's working out, so the last ones may be past the end.
        this.end = (data.length + 4) * 8;
        this.code = this.bits(16);
    }

    bits(count: number): number {
        let v = 0;
        for (let i = 0; i < count; i++, this.at++) v = (v << 1) | (((this.data[this.at >> 3] ?? 0) >> (7 - (this.at & 7))) & 1);
        if (this.at > this.end) throw new Error('its data ends too soon.');
        return v;
    }

    /** Which of `total` parts of the range the data is in. */
    where(total: number): number {
        const range = this.high - this.low + 1;
        return Math.floor(((this.code - this.low + 1) * total - 1) / range);
    }

    /** Goes on with the parts from `from` up to `to`. */
    narrow(from: number, to: number, total: number): void {
        const range = this.high - this.low + 1;
        this.high = this.low + Math.floor((to * range) / total) - 1;
        this.low += Math.floor((from * range) / total);
        for (;;) {
            if ((this.low ^ this.high) & 0x8000) {
                // The ends are either side of the middle, but near it: the bit after the first is known to be the other one.
                if (!(this.low & 0x4000) || this.high & 0x4000) break;
                this.code ^= 0x4000;
                this.low &= 0x3fff;
                this.high |= 0x4000;
            }
            this.low = (this.low << 1) & 0xffff;
            this.high = ((this.high << 1) & 0xffff) | 1;
            this.code = ((this.code << 1) & 0xffff) | this.bits(1);
        }
    }
}

/** Unpacks one folder's data, a frame at a time. */
export class Quantum {
    private readonly out: Sliding;
    private readonly selector = new Model(0, 7);
    private readonly quarters = [0, 64, 128, 192].map((first) => new Model(first, 64));
    private readonly threes: Model;
    private readonly fours: Model;
    private readonly longer: Model;
    private readonly lengths = new Model(0, LENGTH_BASE.length);

    /** `windowBits` is the window's size as a power of 2: 10 to 21. */
    constructor(windowBits: number) {
        if (windowBits < 10 || windowBits > 21) throw new Error(`its window would be 2 to the power of ${windowBits} bytes: Quantum’s go from 10 to 21.`);
        this.out = new Sliding(2 ** windowBits);
        const slots = windowBits * 2;
        this.threes = new Model(0, Math.min(slots, 24));
        this.fours = new Model(0, Math.min(slots, 36));
        this.longer = new Model(0, slots);
    }

    /** The next frame of `size` bytes, from its data. */
    frame(data: Uint8Array, size: number): Uint8Array {
        if (size > FRAME) throw new Error('a frame is 32 KB at most.');
        const { out } = this;
        out.room(size);
        const start = out.at;
        const end = start + size;
        const coder = new Coder(data);
        while (out.at < end) {
            const kind = this.selector.read(coder);
            if (kind < 4) {
                out.buffer[out.at++] = this.quarters[kind].read(coder);
                continue;
            }
            let length = kind - 1;
            if (kind === 6) {
                const slot = this.lengths.read(coder);
                length = 5 + LENGTH_BASE[slot] + coder.bits(LENGTH_EXTRA[slot]);
            }
            const slot = (kind === 4 ? this.threes : kind === 5 ? this.fours : this.longer).read(coder);
            const distance = BASE[slot] + coder.bits(EXTRA[slot]) + 1;
            if (out.at + length > end) throw new Error('a repeat goes on past the end of its 32 KB.');
            out.repeat(distance, length);
        }
        return out.buffer.slice(start, end);
    }
}
