/** A small LZX encoder for the tests and samples: what's packed how is said step by step, and the codes are worked out from it. */

/** A byte as it is, or a repeat: its length, and its distance or which of the last three it is (R0, R1, R2). */
export type LzxStep = number | [length: number, distance: number | 'R0' | 'R1' | 'R2'];
export interface LzxBlockOf {
    kind: 'verbatim' | 'aligned' | 'uncompressed';
    /** Each step's bytes stay inside one frame. For an uncompressed block, the bytes. */
    steps: LzxStep[];
    /** For an uncompressed block: the last three distances it sets. */
    recent?: [number, number, number];
}

class Writer {
    readonly words: number[] = [];
    private word = 0;
    private used = 0;

    put(value: number, count: number): void {
        for (let i = count - 1; i >= 0; i--) {
            this.word = (this.word << 1) | (Math.floor(value / 2 ** i) & 1);
            if (++this.used === 16) this.flush();
        }
    }
    align(): void {
        while (this.used) this.put(0, 1);
    }
    private flush(): void {
        this.words.push(this.word & 255, this.word >> 8);
        [this.word, this.used] = [0, 0];
    }
}

/** Lengths for a code of these symbols that uses up every pattern of bits: two lengths at most, one apart. */
function lengthsFor(used: Set<number>, count: number): Uint8Array {
    const lengths = new Uint8Array(count);
    if (!used.size) return lengths;
    const symbols = new Set(used);
    for (let s = 0; symbols.size < 2; s++) symbols.add(s);
    const long = Math.ceil(Math.log2(symbols.size));
    let short = 2 ** long - symbols.size;
    for (const s of [...symbols].sort((a, b) => a - b)) lengths[s] = short-- > 0 ? long - 1 : long;
    return lengths;
}

/** Each symbol's code, from the lengths. */
function codesFor(lengths: Uint8Array): number[] {
    const codes: number[] = [];
    let code = 0;
    for (let l = 1; l <= 16; l++, code *= 2) for (let s = 0; s < lengths.length; s++) if (lengths[s] === l) codes[s] = code++;
    return codes;
}

const EXTRA = Array.from({ length: 50 }, (_, i) => Math.min(17, Math.max(0, (i >> 1) - 1)));

/** Packs the blocks in a window of 2 to the power of `windowBits`; one piece for each 32 KB unpacked. */
export function packLzx(blocks: LzxBlockOf[], { windowBits = 21, translation = 0 } = {}): Uint8Array[] {
    const FRAME = 32768;
    const slots = windowBits === 21 ? 50 : windowBits === 20 ? 42 : windowBits * 2;
    const frames: Uint8Array[] = [];
    let w = new Writer();
    let made = 0;
    const frameDone = () => {
        w.align();
        frames.push(Uint8Array.from(w.words));
        w = new Writer();
    };
    /** After `count` more bytes: the frame's end, when it's reached. */
    const count = (n: number) => {
        made += n;
        if (made % FRAME === 0) frameDone();
    };
    w.put(translation ? 1 : 0, 1);
    if (translation) w.put(translation, 32);
    const before = { main: new Uint8Array(256 + slots * 8), length: new Uint8Array(249) };
    let recent = [1, 1, 1];
    const putLengths = (lengths: Uint8Array, old: Uint8Array, from: number, to: number) => {
        const items: [symbol: number, extra?: number, bits?: number, then?: number][] = [];
        for (let i = from; i < to;) {
            let run = 1;
            while (i + run < to && lengths[i + run] === lengths[i]) run++;
            const delta = (old[i] - lengths[i] + 17) % 17;
            if (!lengths[i] && run >= 20) items.push([18, Math.min(run, 51) - 20, 5]);
            else if (!lengths[i] && run >= 4) items.push([17, Math.min(run, 19) - 4, 4]);
            else if (run >= 4) items.push([19, Math.min(run, 5) - 4, 1, delta]);
            else items.push([delta]);
            const last = items.at(-1)!;
            i += last[0] === 18 ? last[1]! + 20 : last[0] >= 17 ? last[1]! + 4 : 1;
        }
        const pre = lengthsFor(new Set(items.flatMap(([s, , , then]) => (then === undefined ? [s] : [s, then]))), 20);
        const codes = codesFor(pre);
        for (const l of pre) w.put(l, 4);
        for (const [s, extra, bits, then] of items) {
            w.put(codes[s], pre[s]);
            if (bits) w.put(extra!, bits);
            if (then !== undefined) w.put(codes[then], pre[then]);
        }
        old.set(lengths.subarray(from, to), from);
    };
    for (const b of blocks) {
        const size = b.steps.reduce<number>((n, s) => n + (typeof s === 'number' ? 1 : s[0]), 0);
        w.put(b.kind === 'verbatim' ? 1 : b.kind === 'aligned' ? 2 : 3, 3);
        w.put(size, 24);
        if (b.kind === 'uncompressed') {
            w.put(0, 1);
            w.align();
            recent = [...(b.recent ?? [1, 1, 1])];
            for (const r of recent) w.words.push(r & 255, (r >> 8) & 255, (r >> 16) & 255, r >>> 24);
            for (const s of b.steps) {
                w.words.push(s as number);
                count(1);
            }
            if (size & 1) w.words.push(0);
            continue;
        }
        // What each step takes, first, for the codes.
        const parts = b.steps.map((s): { main: number; made: number; foot?: number; past?: number; bits?: number } => {
            if (typeof s === 'number') return { main: s, made: 1 };
            const [length, where] = s;
            let slot: number;
            let past = 0;
            if (typeof where === 'string') {
                slot = Number(where[1]);
                [recent[0], recent[slot]] = [recent[slot], recent[0]];
            } else {
                slot = 3;
                let base = 3;
                while (base + 2 ** EXTRA[slot] <= where + 2) base += 2 ** EXTRA[slot++];
                past = where + 2 - base;
                recent = [where, recent[0], recent[1]];
            }
            const head = Math.min(7, length - 2);
            return { main: 256 + slot * 8 + head, made: length, ...(head === 7 ? { foot: length - 9 } : {}), past, bits: EXTRA[slot] };
        });
        const isAligned = b.kind === 'aligned';
        const main = lengthsFor(new Set(parts.map((p) => p.main)), before.main.length);
        const length = lengthsFor(new Set(parts.flatMap((p) => (p.foot === undefined ? [] : [p.foot]))), 249);
        const aligned = lengthsFor(new Set(parts.flatMap((p) => ((p.bits ?? 0) >= 3 ? [p.past! & 7] : []))), 8);
        if (isAligned) for (const l of aligned) w.put(l, 3);
        putLengths(main, before.main, 0, 256);
        putLengths(main, before.main, 256, main.length);
        putLengths(length, before.length, 0, 249);
        const codes = { main: codesFor(main), length: codesFor(length), aligned: codesFor(aligned) };
        for (const p of parts) {
            w.put(codes.main[p.main], main[p.main]);
            if (p.foot !== undefined) w.put(codes.length[p.foot], length[p.foot]);
            if (p.bits) {
                if (isAligned && p.bits >= 3) {
                    w.put(p.past! >> 3, p.bits - 3);
                    w.put(codes.aligned[p.past! & 7], aligned[p.past! & 7]);
                } else w.put(p.past!, p.bits);
            }
            count(p.made);
        }
    }
    if (made % FRAME) frameDone();
    return frames;
}

/** What LZX does to a program's CALLs before packing: their targets made absolute, a frame at a time. */
export function translateCalls(data: Uint8Array, size: number): Uint8Array {
    const out = data.slice();
    const view = new DataView(out.buffer);
    for (let frame = 0; frame < out.length; frame += 32768)
        for (let i = frame; i < Math.min(frame + 32768, out.length) - 10; i++) {
            if (out[i] !== 0xe8) continue;
            const away = view.getInt32(i + 1, true);
            if (away >= -i && away < size) view.setInt32(i + 1, away < size - i ? away + i : away - size, true);
            i += 4;
        }
    return out;
}

/** What the steps make: the plain way, to check the decoder against. */
export function unpackSteps(blocks: { steps: LzxStep[]; recent?: [number, number, number] }[]): Uint8Array {
    const out: number[] = [];
    let recent = [1, 1, 1];
    for (const b of blocks) {
        if (b.recent) recent = [...b.recent];
        for (const s of b.steps) {
            if (typeof s === 'number') out.push(s);
            else {
                let distance = s[1];
                if (typeof distance === 'string') {
                    const i = Number(distance[1]);
                    [recent[0], recent[i]] = [recent[i], recent[0]];
                    distance = recent[0];
                } else recent = [distance, recent[0], recent[1]];
                for (let i = 0; i < s[0]; i++) out.push(out[out.length - distance]);
            }
        }
    }
    return Uint8Array.from(out);
}
