import { checkBytes, MAX_BYTES, TooBig } from './limits';

/**
 * LZMA, the compression 7-Zip made, as its "LZMA alone" streams have it: 5 bytes of properties (lc, lp and pb in one
 * byte, then the dictionary size), then the range-coded data. The 8-byte size .lzma files put between them is the
 * caller's to read, as Flash's ByteArray and SWF's ZWS put their own sizes elsewhere.
 *
 * Ported from LzmaSpec.cpp, the reference decoder in the LZMA SDK (https://www.7-zip.org/sdk.html). This is an altered
 * version, not the original: translated to TypeScript; the output is kept whole, so it is the dictionary (no window
 * that wraps); a match may only reach back into what has been decoded (the reference lets a distance equal what's
 * decoded through, reading a byte that was never written); the input running out, a size past the app's limit and
 * every kind of corrupt data throw, with what was wrong in words; how far the stream went is returned, so what follows
 * it can be told apart. Its notice:
 *
 *   LzmaSpec.cpp -- LZMA Reference Decoder
 *   2015-06-14 : Igor Pavlov : Public domain
 */

/** What the 5 bytes of properties say. */
export interface LzmaProperties {
    /** Literal context bits: how many of the previous byte's high bits choose how a literal is coded. */
    lc: number;
    /** Literal position bits. */
    lp: number;
    /** Position bits: how many of the low bits of the position choose how a match is coded. */
    pb: number;
    /** The dictionary size: how far back a match may reach. */
    dictionary: number;
}

/** The properties, or why they can't be. */
export function lzmaProperties(bytes: Uint8Array): LzmaProperties {
    if (bytes.length < 5) throw new Error('The LZMA properties are cut short: they’re 5 bytes.');
    let d = bytes[0];
    if (d >= 9 * 5 * 5) throw new Error(`The LZMA properties byte is ${d}: it’s at most 224 (lc, lp and pb as lc + 9 × (lp + 5 × pb)).`);
    const lc = d % 9;
    d = Math.floor(d / 9);
    const lp = d % 5;
    const pb = Math.floor(d / 5);
    const dictionary = (bytes[1] | (bytes[2] << 8) | (bytes[3] << 16) | (bytes[4] << 24)) >>> 0;
    return { lc, lp, pb, dictionary };
}

export interface Unlzma {
    data: Uint8Array;
    /** How many bytes of the input the stream took. */
    read: number;
    /** Whether it ended with the end marker (rather than at its size). */
    marker: boolean;
}

const BITS = 11;
const MOVE = 5;
const HALF = (1 << BITS) / 2;
const TOP = 1 << 24;
const STATES = 12;
const POS_BITS_MAX = 4;
const LEN_TO_POS_STATES = 4;
const ALIGN_BITS = 4;
const END_POS_MODEL = 14;
const FULL_DISTANCES = 1 << (END_POS_MODEL >> 1);
const MATCH_MIN = 2;
const DICTIONARY_MIN = 1 << 12;

/**
 * Decodes `input` (the range-coded data, after the properties) to `size` bytes, or to the end marker when the size
 * isn't known (null). `limit` is the most it may make before it's refused.
 */
export function unlzma(props: LzmaProperties, input: Uint8Array, size: number | null, limit = MAX_BYTES): Unlzma {
    const { lc, lp, pb } = props;
    if (size !== null) checkBytes(size, 'The LZMA data', limit);
    const dictionary = Math.max(props.dictionary, DICTIONARY_MIN);
    let out = new Uint8Array(size ?? Math.min(limit, Math.max(1024, input.length * 4)));
    let total = 0;

    let pos = 0;
    const byte = (): number => {
        if (pos >= input.length) throw new Error('The LZMA data ends early.');
        return input[pos++];
    };

    // The range decoder.
    let range = 0xffffffff;
    let code = 0;
    let corrupt = false;
    const first = byte();
    for (let i = 0; i < 4; i++) code = ((code << 8) | byte()) >>> 0;
    if (first !== 0) throw new Error(`The LZMA data starts with ${first}, not the 0 its range coder always does: it isn’t LZMA, or it’s damaged.`);
    if (code === range) corrupt = true;
    const normalize = () => {
        if (range < TOP) {
            range = (range << 8) >>> 0;
            code = ((code << 8) | byte()) >>> 0;
        }
    };
    const direct = (n: number): number => {
        let res = 0;
        do {
            range >>>= 1;
            let bit = 0;
            if (code >= range) {
                code -= range;
                bit = 1;
            }
            if (code === range) corrupt = true;
            normalize();
            res = res * 2 + bit;
        } while (--n);
        return res;
    };
    const bit = (probs: Uint16Array, i: number): number => {
        const v = probs[i];
        const bound = (range >>> BITS) * v;
        let symbol: number;
        if (code < bound) {
            probs[i] = v + (((1 << BITS) - v) >> MOVE);
            range = bound;
            symbol = 0;
        } else {
            probs[i] = v - (v >> MOVE);
            code -= bound;
            range -= bound;
            symbol = 1;
        }
        normalize();
        return symbol;
    };
    const probs = (n: number) => new Uint16Array(n).fill(HALF);
    const tree = (p: Uint16Array, base: number, n: number): number => {
        let m = 1;
        for (let i = 0; i < n; i++) m = (m << 1) + bit(p, base + m);
        return m - (1 << n);
    };
    const reverse = (p: Uint16Array, base: number, n: number): number => {
        let m = 1;
        let symbol = 0;
        for (let i = 0; i < n; i++) {
            const b = bit(p, base + m);
            m = (m << 1) + b;
            symbol |= b << i;
        }
        return symbol;
    };

    // A length coder: a choice, then 3 bits (by position state), 3 more, or 8.
    const lengthCoder = () => ({ choice: probs(2), low: probs((1 << POS_BITS_MAX) << 3), mid: probs((1 << POS_BITS_MAX) << 3), high: probs(1 << 8) });
    const length = (c: ReturnType<typeof lengthCoder>, posState: number): number => {
        if (!bit(c.choice, 0)) return tree(c.low, posState << 3, 3);
        if (!bit(c.choice, 1)) return 8 + tree(c.mid, posState << 3, 3);
        return 16 + tree(c.high, 0, 8);
    };

    const literals = probs(0x300 << (lc + lp));
    const posSlot = probs(LEN_TO_POS_STATES << 6);
    const align = probs(1 << ALIGN_BITS);
    const posDecoders = probs(1 + FULL_DISTANCES - END_POS_MODEL);
    const isMatch = probs(STATES << POS_BITS_MAX);
    const isRep = probs(STATES);
    const isRepG0 = probs(STATES);
    const isRepG1 = probs(STATES);
    const isRepG2 = probs(STATES);
    const isRep0Long = probs(STATES << POS_BITS_MAX);
    const lengths = lengthCoder();
    const repLengths = lengthCoder();

    const put = (b: number) => {
        if (total === out.length) {
            if (size !== null || total >= limit) throw new TooBig(`The LZMA data would come to more than the ${limit.toLocaleString('en-US')} bytes the app allows.`);
            const grown = new Uint8Array(Math.min(limit, out.length * 2));
            grown.set(out);
            out = grown;
        }
        out[total++] = b;
    };
    const distance = (len: number): number => {
        const lenState = Math.min(len, LEN_TO_POS_STATES - 1);
        const slot = tree(posSlot, lenState << 6, 6);
        if (slot < 4) return slot;
        const directBits = (slot >> 1) - 1;
        let dist = (2 | (slot & 1)) * 2 ** directBits;
        if (slot < END_POS_MODEL) dist += reverse(posDecoders, dist - slot, directBits);
        else {
            dist += direct(directBits - ALIGN_BITS) * 2 ** ALIGN_BITS;
            dist += reverse(align, 0, ALIGN_BITS);
        }
        return dist;
    };

    let rep0 = 0;
    let rep1 = 0;
    let rep2 = 0;
    let rep3 = 0;
    let state = 0;
    const done = (marker: boolean): Unlzma => {
        if (corrupt) throw new Error('The LZMA data is damaged: its range coder reached a value it never can.');
        return { data: out.subarray(0, total), read: pos, marker };
    };
    for (;;) {
        const left = size === null ? Infinity : size - total;
        // At its size, the stream may end there (its range coder's code at 0), or go on to an end marker.
        if (left === 0 && code === 0) return done(false);
        const posState = total & ((1 << pb) - 1);
        if (!bit(isMatch, (state << POS_BITS_MAX) + posState)) {
            if (left === 0) throw new Error('The LZMA data goes on past the size it was given.');
            const prev = total ? out[total - 1] : 0;
            const litState = ((total & ((1 << lp) - 1)) << lc) + (prev >> (8 - lc));
            const base = 0x300 * litState;
            let symbol = 1;
            if (state >= 7) {
                let match = out[total - rep0 - 1];
                do {
                    const matchBit = (match >> 7) & 1;
                    match <<= 1;
                    const b = bit(literals, base + ((1 + matchBit) << 8) + symbol);
                    symbol = (symbol << 1) | b;
                    if (matchBit !== b) break;
                } while (symbol < 0x100);
            }
            while (symbol < 0x100) symbol = (symbol << 1) | bit(literals, base + symbol);
            put(symbol - 0x100);
            state = state < 4 ? 0 : state < 10 ? state - 3 : state - 6;
            continue;
        }
        let len: number;
        if (bit(isRep, state)) {
            if (left === 0) throw new Error('The LZMA data goes on past the size it was given.');
            if (total === 0) throw new Error('The LZMA data repeats a match before anything has been decoded.');
            if (!bit(isRepG0, state)) {
                if (!bit(isRep0Long, (state << POS_BITS_MAX) + posState)) {
                    state = state < 7 ? 9 : 11;
                    put(out[total - rep0 - 1]);
                    continue;
                }
            } else {
                let dist: number;
                if (!bit(isRepG1, state)) dist = rep1;
                else {
                    if (!bit(isRepG2, state)) dist = rep2;
                    else {
                        dist = rep3;
                        rep3 = rep2;
                    }
                    rep2 = rep1;
                }
                rep1 = rep0;
                rep0 = dist;
            }
            len = length(repLengths, posState);
            state = state < 7 ? 8 : 11;
        } else {
            rep3 = rep2;
            rep2 = rep1;
            rep1 = rep0;
            len = length(lengths, posState);
            state = state < 7 ? 7 : 10;
            rep0 = distance(len);
            if (rep0 === 0xffffffff) {
                if (code !== 0) throw new Error('The LZMA data’s end marker is damaged: its range coder doesn’t end at 0.');
                if (size !== null && left !== 0) throw new Error(`The LZMA data ends after ${total.toLocaleString('en-US')} bytes, short of the ${size.toLocaleString('en-US')} it was given.`);
                return done(true);
            }
            if (left === 0) throw new Error('The LZMA data goes on past the size it was given.');
            if (rep0 >= dictionary) throw new Error(`The LZMA data reaches back ${(rep0 + 1).toLocaleString('en-US')} bytes, past its ${dictionary.toLocaleString('en-US')}-byte dictionary.`);
        }
        if (rep0 >= total) throw new Error(`The LZMA data reaches back ${(rep0 + 1).toLocaleString('en-US')} bytes, before the start of what’s been decoded (${total.toLocaleString('en-US')} bytes).`);
        len += MATCH_MIN;
        if (len > left) throw new Error('The LZMA data goes on past the size it was given.');
        for (; len > 0; len--) put(out[total - rep0 - 1]);
    }
}
