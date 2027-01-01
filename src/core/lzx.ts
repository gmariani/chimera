import { Sliding } from './sliding';

/**
 * LZX, the strongest compression Microsoft's cabinets have (DirectX's redistributables, Internet Explorer's downloads).
 * Repeats of earlier data and single bytes, in Huffman codes, with a window of up to 2 MB, and a trick for programs:
 * the targets of x86 CALL instructions are made absolute first, so calls to the same place look the same.
 *
 * The data is a stream of bits in 16-bit little-endian words, the highest bit first. It starts with whether CALLs were
 * translated, and the size used for it; then blocks, each its kind (3 bits), how much it unpacks to (24 bits) and its
 * codes: "verbatim", "aligned offset" (the low 3 bits of distances have a code of their own too) or uncompressed. The
 * main code is for a single byte, or a length of 2 to 8 and a "slot" a distance is in; longer lengths have a second
 * code. The lengths of both codes are given as their differences from the last block's. The three last distances can be
 * had again by number.
 *
 * In a cabinet, every 32 KB unpacked ("frame") starts at a new word, and is one of the cabinet's data blocks.
 *
 * Written from Microsoft's "LZX Data Compression Format" (Cabinet SDK, with "Microsoft Cabinet Format"). Real cabinets
 * differ from it in places, and are read as they are (each of their files is the same as cabextract and 7-Zip have it):
 * a 2 MB window has 50 slots, as the slots' own table says, not 42; an aligned block's own code comes before the others,
 * and it has a code for lengths as well; a code's length is the last block's less the difference, not plus it; and CALLs
 * aren't translated in the last 10 bytes of a frame, not 6. That an uncompressed block of an odd size is followed by a
 * byte of padding is as both programs take it.
 */

const FRAME = 32768;
const KINDS = ['', 'Verbatim', 'Aligned offset', 'Uncompressed'];
/** Frames after this many aren't translated. */
const TRANSLATED = 32768;
/** The bits that look a code up at once; longer ones are found by their length. */
const QUICK = 10;

/** Each distance slot's first distance (less 2), and how many bits say where past it. */
const EXTRA = Array.from({ length: 50 }, (_, i) => Math.min(17, Math.max(0, (i >> 1) - 1)));
const BASE = EXTRA.reduce<number[]>((list, _, i) => [...list, i ? list[i - 1] + 2 ** EXTRA[i - 1] : 0], []);

/** A canonical Huffman code of lengths 0 to 16, which has to use up every pattern of bits. */
class Code {
    private readonly quick = new Uint16Array(1 << QUICK);
    private readonly symbols: Uint16Array;
    /** Past the last code of each length, lined up as 16 bits; and where that length's symbols are, less its first code. */
    private readonly limit = new Uint32Array(17);
    private readonly shift = new Int32Array(17);
    readonly empty: boolean;

    constructor(lengths: Uint8Array, what: string) {
        const counts = new Uint32Array(17);
        for (const l of lengths) counts[l]++;
        this.empty = counts[0] === lengths.length;
        counts[0] = 0;
        const next = new Uint32Array(17);
        let code = 0;
        let total = 0;
        for (let l = 1; l <= 16; l++) {
            next[l] = total;
            this.shift[l] = total - code;
            code += counts[l];
            total += counts[l];
            this.limit[l] = code * 2 ** (16 - l);
            code *= 2;
        }
        if (!this.empty && this.limit[16] !== 65536) throw new Error(`the code for its ${what} ${this.limit[16] > 65536 ? 'has more codes than fit' : 'leaves bits that mean nothing'}.`);
        this.symbols = new Uint16Array(total);
        for (let s = 0; s < lengths.length; s++) if (lengths[s]) this.symbols[next[lengths[s]]++] = s;
        // Symbols and lengths fit 16 bits together: the biggest symbol is 655, and the length is 10 at most.
        let at = 0;
        for (let l = 1, i = 0; l <= QUICK; l++) for (let k = 0; k < counts[l]; k++, i++) for (const end = at + (1 << (QUICK - l)); at < end; at++) this.quick[at] = (this.symbols[i] << 4) | l;
    }

    read(bits: Words): number {
        const ahead = bits.peek16();
        const quick = this.quick[ahead >> (16 - QUICK)];
        if (quick) {
            bits.skip(quick & 15);
            return quick >> 4;
        }
        if (this.empty) throw new Error('it uses a code it gives no lengths for.');
        let l = QUICK + 1;
        while (ahead >= this.limit[l]) l++;
        bits.skip(l);
        return this.symbols[(ahead >> (16 - l)) + this.shift[l]];
    }
}

/** Bits from 16-bit little-endian words, the highest first. */
class Words {
    private held = 0;
    private count = 0;

    constructor(
        private readonly data: Uint8Array,
        private at: number
    ) {}

    /** The next 16 bits, without moving on; zeros past the end. */
    peek16(): number {
        if (this.count < 16) {
            const word = this.at < this.data.length ? this.data[this.at] | ((this.data[this.at + 1] ?? 0) << 8) : 0;
            this.held = ((this.held & 0xffff) << 16) | word;
            this.count += 16;
            this.at += 2;
        }
        return (this.held >>> (this.count - 16)) & 0xffff;
    }

    skip(count: number): void {
        this.count -= count;
        if (this.at - (this.count >> 3) > this.data.length + 1) throw new Error('its data ends too soon.');
    }

    read(count: number): number {
        if (!count) return 0;
        if (count > 16) return this.read(count - 16) * 65536 + this.read(16);
        const v = this.peek16() >> (16 - count);
        this.skip(count);
        return v;
    }

    /** Where bytes go on, after padding of 1 to 16 bits to the next word. */
    bytes(): number {
        this.read(1);
        return this.at - (this.count >> 4) * 2;
    }
}

/** A block of LZX data, as its header has it. */
export interface LzxBlock {
    kind: string;
    /** How many bytes it unpacks to. */
    size: number;
}

/** Unpacks one folder's data, a frame at a time. */
export class Lzx {
    private readonly out: Sliding;
    private readonly mainLengths: Uint8Array;
    private readonly lengthLengths = new Uint8Array(249);
    private main: Code | null = null;
    private length: Code | null = null;
    private aligned: Code | null = null;
    private recent = [1, 1, 1];
    private kind = 0;
    private left = 0;
    /** The uncompressed block being read has an odd size, and its padding is still to come with the next frame. */
    private odd = false;
    private padded = false;
    private frames = 0;
    /** The size CALLs were translated with, 0 when they weren't; null before the first frame. */
    translation: number | null = null;

    /** `windowBits` is the window's size as a power of 2: 15 to 21. */
    constructor(windowBits: number) {
        if (windowBits < 15 || windowBits > 21) throw new Error(`its window would be 2 to the power of ${windowBits} bytes: LZX’s go from 15 to 21.`);
        this.out = new Sliding(2 ** windowBits);
        const slots = windowBits === 21 ? 50 : windowBits === 20 ? 42 : windowBits * 2;
        this.mainLengths = new Uint8Array(256 + slots * 8);
    }

    /** The next frame of `size` bytes from its data, and the blocks that start in it. */
    frame(data: Uint8Array, size: number): { data: Uint8Array; blocks: LzxBlock[] } {
        if (size > FRAME) throw new Error('a frame is 32 KB at most.');
        const blocks: LzxBlock[] = [];
        const { out } = this;
        out.room(size);
        // An odd uncompressed block that ended with the last frame, its padding in this one.
        let bits = new Words(data, this.padded ? 1 : 0);
        this.padded = false;
        /** Where an uncompressed block's bytes are, when one goes on here. */
        let raw = this.kind === 3 && this.left ? 0 : -1;
        if (this.translation === null) this.translation = bits.read(1) ? bits.read(32) : 0;
        let todo = size;
        while (todo > 0) {
            if (!this.left) {
                this.kind = bits.read(3);
                if (this.kind < 1 || this.kind > 3) throw new Error(`it has a block of kind ${this.kind}, which LZX doesn’t have.`);
                this.left = bits.read(24);
                if (!this.left) throw new Error('it has a block of no size.');
                blocks.push({ kind: KINDS[this.kind], size: this.left });
                if (this.kind === 3) {
                    this.odd = (this.left & 1) === 1;
                    raw = bits.bytes();
                    if (raw + 12 > data.length) throw new Error('its data ends too soon.');
                    this.recent = [0, 4, 8].map((i) => (data[raw + i] | (data[raw + i + 1] << 8) | (data[raw + i + 2] << 16) | (data[raw + i + 3] << 24)) >>> 0);
                    raw += 12;
                } else this.codes(bits);
            }
            const count = Math.min(todo, this.left);
            if (this.kind === 3) {
                if (raw + count > data.length) throw new Error('its data ends too soon.');
                out.buffer.set(data.subarray(raw, raw + count), out.at);
                out.at += count;
                raw += count;
                this.left -= count;
                if (!this.left) {
                    // Back to words. The block's size is odd when its bytes end inside one.
                    if (this.odd) {
                        if (raw < data.length) raw++;
                        else this.padded = true;
                    }
                    bits = new Words(data, raw);
                    raw = -1;
                }
            } else {
                this.decode(bits, count);
                this.left -= count;
            }
            todo -= count;
        }
        const made = out.buffer.slice(out.at - size, out.at);
        if (this.translation && this.frames < TRANSLATED) this.untranslate(made);
        this.frames++;
        return { data: made, blocks };
    }

    /** A block's codes, from its header. */
    private codes(bits: Words): void {
        if (this.kind === 2)
            this.aligned = new Code(
                Uint8Array.from({ length: 8 }, () => bits.read(3)),
                'distances’ low bits'
            );
        this.lengths(bits, this.mainLengths, 0, 256);
        this.lengths(bits, this.mainLengths, 256, this.mainLengths.length);
        this.main = new Code(this.mainLengths, 'bytes and repeats');
        this.lengths(bits, this.lengthLengths, 0, this.lengthLengths.length);
        this.length = new Code(this.lengthLengths, 'longer lengths');
    }

    /** The lengths of some of a code's symbols, as differences from those of the block before, in a code of their own. */
    private lengths(bits: Words, lengths: Uint8Array, from: number, to: number): void {
        const code = new Code(
            Uint8Array.from({ length: 20 }, () => bits.read(4)),
            'codes’ lengths'
        );
        for (let i = from; i < to;) {
            let symbol = code.read(bits);
            let count = 1;
            let value = 0;
            if (symbol === 17) count = 4 + bits.read(4);
            else if (symbol === 18) count = 20 + bits.read(5);
            else {
                if (symbol === 19) {
                    count = 4 + bits.read(1);
                    symbol = code.read(bits);
                    if (symbol > 16) throw new Error('its codes’ lengths repeat something that isn’t a length.');
                }
                value = (lengths[i] - symbol + 17) % 17;
            }
            if (i + count > to) throw new Error('its codes’ lengths go on past the last symbol.');
            lengths.fill(value, i, (i += count));
        }
    }

    private decode(bits: Words, count: number): void {
        const { out, recent } = this;
        const [main, length, aligned] = [this.main!, this.length!, this.kind === 2 ? this.aligned! : null];
        const end = out.at + count;
        while (out.at < end) {
            const symbol = main.read(bits);
            if (symbol < 256) {
                out.buffer[out.at++] = symbol;
                continue;
            }
            const run = ((symbol - 256) & 7) === 7 ? length.read(bits) + 9 : ((symbol - 256) & 7) + 2;
            const slot = (symbol - 256) >> 3;
            let distance;
            if (slot < 3) {
                distance = recent[slot];
                recent[slot] = recent[0];
                recent[0] = distance;
            } else {
                const extra = EXTRA[slot];
                const past = aligned && extra >= 3 ? bits.read(extra - 3) * 8 + aligned.read(bits) : bits.read(extra);
                distance = BASE[slot] + past - 2;
                recent[2] = recent[1];
                recent[1] = recent[0];
                recent[0] = distance;
            }
            if (out.at + run > end) throw new Error('a repeat goes on past the end of its block, or of 32 KB.');
            out.repeat(distance, run);
        }
    }

    /** Puts the targets of x86 CALLs (E8 and 4 bytes) back to how far away they are, in a frame that's been unpacked. */
    private untranslate(made: Uint8Array): void {
        const size = this.translation! | 0;
        const start = this.frames * FRAME;
        for (let i = 0; i < made.length - 10; i++) {
            if (made[i] !== 0xe8) continue;
            const at = start + i;
            const target = made[i + 1] | (made[i + 2] << 8) | (made[i + 3] << 16) | (made[i + 4] << 24);
            if (target >= -at && target < size) {
                const away = target >= 0 ? target - at : target + size;
                made[i + 1] = away;
                made[i + 2] = away >> 8;
                made[i + 3] = away >> 16;
                made[i + 4] = away >> 24;
            }
            i += 4;
        }
    }
}
