/** A small Quantum encoder for the tests and samples: what's packed how is said step by step. */

/** A byte as it is, or a repeat: its length (3 and up) and its distance. */
export type QuantumStep = number | [length: number, distance: number];

/** How common each symbol is, kept the plain way: the symbols in their order, and each one's own count. */
class Model {
    private table: { symbol: number; count: number }[];
    private untilSorted = 4;
    constructor(first: number, count: number) {
        this.table = Array.from({ length: count }, (_, i) => ({ symbol: first + i, count: 1 }));
    }
    /** The symbol's stretch of the whole: after it, with it, all. Then it's counted. */
    take(symbol: number): [number, number, number] {
        const t = this.table;
        const i = t.findIndex((e) => e.symbol === symbol);
        const sum = (from: number) => t.slice(from).reduce((n, e) => n + e.count, 0);
        const found: [number, number, number] = [sum(i + 1), sum(i), sum(0)];
        t[i].count += 8;
        if (sum(0) > 3800) {
            if (--this.untilSorted) {
                // The sums are halved, not the counts: each at least 1 more than the one after.
                const sums = t.map((_, k) => sum(k));
                for (let k = t.length - 1, after = 0; k >= 0; k--) {
                    const now = Math.max(sums[k] >> 1, after + 1);
                    t[k].count = now - after;
                    after = now;
                }
            } else {
                this.untilSorted = 50;
                for (const e of t) e.count = (e.count + 1) >> 1;
                for (let a = 0; a < t.length - 1; a++) for (let b = a + 1; b < t.length; b++) if (t[a].count < t[b].count) [t[a], t[b]] = [t[b], t[a]];
            }
        }
        return found;
    }
}

/** An arithmetic encoder of the kind Quantum has: 16 bits, and bits still unsure kept back until the next that isn't. */
class Encoder {
    private low = 0;
    private high = 0xffff;
    private unsure = 0;
    /** The bits out, and where plain ones go: a decoder reads them past the 16 it has in hand. */
    readonly bits: number[] = [];
    private readonly plain: { at: number; bit: number }[] = [];
    private shifts = 0;

    private bit(b: number): void {
        this.bits.push(b);
        for (; this.unsure; this.unsure--) this.bits.push(1 - b);
    }
    symbol(from: number, to: number, total: number): void {
        const range = this.high - this.low + 1;
        this.high = this.low + Math.floor((to * range) / total) - 1;
        this.low += Math.floor((from * range) / total);
        for (;;) {
            if (this.high < 0x8000) this.bit(0);
            else if (this.low >= 0x8000) {
                this.bit(1);
                this.low -= 0x8000;
                this.high -= 0x8000;
            } else if (this.low >= 0x4000 && this.high < 0xc000) {
                this.unsure++;
                this.low -= 0x4000;
                this.high -= 0x4000;
            } else break;
            this.low *= 2;
            this.high = this.high * 2 + 1;
            this.shifts++;
        }
    }
    raw(value: number, count: number): void {
        for (let i = count - 1; i >= 0; i--) this.plain.push({ at: this.shifts + 16, bit: (value >> i) & 1 });
    }
    done(): Uint8Array {
        // 0x8000, which is always inside what's left, and ends in the most zeros; then the plain bits are put where the
        // decoder will be when it wants them.
        this.bit(1);
        const coded = this.bits;
        const out: number[] = [];
        let next = 0;
        for (let i = 0; i <= this.shifts + 16; i++) {
            while (next < this.plain.length && this.plain[next].at === i) out.push(this.plain[next++].bit);
            if (i < this.shifts + 16) out.push(coded[i] ?? 0);
        }
        // Real cabinets' blocks all have 2 bits more, and 7-Zip goes by them.
        out.push(0, 0);
        while (out.length % 8) out.push(0);
        return Uint8Array.from({ length: out.length / 8 }, (_, i) => out.slice(i * 8, i * 8 + 8).reduce((v, b) => v * 2 + b, 0));
    }
}

const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];

/** Packs the steps in a window of 2 to the power of `windowBits`; one piece for each 32 KB unpacked. */
export function packQuantum(steps: QuantumStep[], windowBits = 21): Uint8Array[] {
    const slots = windowBits * 2;
    const selector = new Model(0, 7);
    const quarters = [0, 64, 128, 192].map((f) => new Model(f, 64));
    const distances = [new Model(0, Math.min(24, slots)), new Model(0, Math.min(36, slots)), new Model(0, slots)];
    const lengths = new Model(0, 27);
    /** Which slot a value is in, and how far into it. */
    const slotOf = (v: number, extra: (i: number) => number): [number, number, number] => {
        let slot = 0;
        let base = 0;
        while (base + 2 ** extra(slot) <= v) base += 2 ** extra(slot++);
        return [slot, v - base, extra(slot)];
    };
    const frames: Uint8Array[] = [];
    let e = new Encoder();
    let made = 0;
    for (const s of steps) {
        if (typeof s === 'number') {
            e.symbol(...selector.take(s >> 6));
            e.symbol(...quarters[s >> 6].take(s));
            made++;
        } else {
            const [length, distance] = s;
            const kind = Math.min(length, 5) + 1;
            e.symbol(...selector.take(kind));
            if (kind === 6) {
                const [slot, past, bits] = slotOf(length - 5, (i) => LENGTH_EXTRA[i]);
                e.symbol(...lengths.take(slot));
                e.raw(past, bits);
            }
            const [slot, past, bits] = slotOf(distance - 1, (i) => Math.max(0, (i >> 1) - 1));
            e.symbol(...distances[kind - 4].take(slot));
            e.raw(past, bits);
            made += length;
        }
        if (made % 32768 === 0) {
            frames.push(e.done());
            e = new Encoder();
        }
    }
    if (made % 32768) frames.push(e.done());
    return frames;
}
