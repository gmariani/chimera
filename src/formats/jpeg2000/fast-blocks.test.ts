import { describe, expect, it } from 'vitest';
import { CAUSAL, type Run } from './blocks';
import { FastBlockDecoder } from './fast-blocks';
import { encodeFastBlock } from './fast-encoder.test-util';
import { QUAD_CODES } from './quad-codes';

const out = { sizes: new Int32Array(4096), negative: new Uint8Array(4096) };
const decoder = new FastBlockDecoder();

/** Runs end to end, as a file has them: each segment's bytes, and how many passes they're for. */
function laidOut(...segments: [number[], number][]): { data: Uint8Array; runs: Run[] } {
    let at = 0;
    const runs = segments.map(([bytes, passes]): Run => ({ passes, most: passes, pieces: [[at, (at += bytes.length)]] }));
    return { data: Uint8Array.from(segments.flatMap(([bytes]) => bytes)), runs };
}
/** What a block comes to, without the middle of what isn't known, which is `half` a step. */
const valuesOf = (count: number, half: number) => Array.from({ length: count }, (_, i) => (out.sizes[i] ? (out.negative[i] ? -1 : 1) * (out.sizes[i] / 2 - half) : 0));

let seed = 1;
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const BLOCKS: Record<string, (i: number, width: number) => number> = {
    nothing: () => 0,
    noise: () => Math.floor(random() * 2001) - 1000,
    sparse: () => (random() < 0.03 ? Math.floor(random() * 300) - 150 : 0),
    // Neighbors far apart in size, which take the longest codes.
    steep: (i, width) => ((i % width) % 7 === 3 ? (i % 2 ? -1 : 1) * 2 ** (i % 27) : i % 5),
    smooth: (i, width) => (i % width) * 9 - Math.floor(i / width) * 4,
};
const SHAPES = [
    [1, 1],
    [2, 2],
    [5, 3],
    [64, 64],
    [4, 1024],
    [1024, 4],
    [31, 45],
];

describe('high-throughput code-blocks', () => {
    it('has a whole set of codes for every context: no bits stand for none, or for two', () => {
        for (const contexts of QUAD_CODES) for (const codes of contexts) expect(codes.split(' ').reduce((a, c) => a + 2 ** -Number(c[6]), 0)).toBe(1);
    });
    // The encoder's files were decoded with OpenJPEG 2.5 too, to the same numbers.
    it.each(Object.entries(BLOCKS))('gives back what a plain encoder takes: %s', (_, value) => {
        for (const [width, height] of SHAPES) {
            const values = Array.from({ length: width * height }, (_, i) => value(i, width));
            const one = laidOut([encodeFastBlock(width, height, values, 0, 1).segments[0], 1]);
            expect(decoder.decode(one.data, width, height, 1, 29, 0, one.runs, out)).toBe(true);
            expect(valuesOf(values.length, 0.5)).toEqual(values.map((v) => v + 0));
            for (const causal of [false, true]) {
                const { segments, known } = encodeFastBlock(width, height, values, 3, 3, causal);
                const three = laidOut([segments[0], 1], [segments[1], 2]);
                expect(decoder.decode(three.data, width, height, 4, 29, causal ? CAUSAL : 0, three.runs, out)).toBe(true);
                expect(valuesOf(values.length, 2)).toEqual(known.map((v) => v + 0));
            }
        }
    });

    const values = Array.from({ length: 64 }, (_, i) => (i * 37) % 200);
    const coarse = encodeFastBlock(8, 8, values, 4, 3);
    const fine = encodeFastBlock(8, 8, values, 3, 1);
    const decode = ({ data, runs }: ReturnType<typeof laidOut>, planes = 5, all = 29) => decoder.decode(data, 8, 8, planes, all, 0, runs, out);

    it('takes the finest version of a block that’s whole', () => {
        const both = laidOut([coarse.segments[0], 1], [coarse.segments[1], 2], [fine.segments[0], 1]);
        expect(decode(both)).toBe(true);
        expect(valuesOf(64, 4)).toEqual(fine.known);
        both.runs[2].cut = true;
        expect(decode(both)).toBe(true);
        expect(valuesOf(64, 4)).toEqual(coarse.known);
        // One with no data only says the next starts a bit-plane lower.
        const skipped = laidOut([coarse.segments[0], 1], [[], 2], [[], 1], [[], 2], [encodeFastBlock(8, 8, values, 2, 1).segments[0], 1]);
        expect(decode(skipped)).toBe(true);
        expect(valuesOf(64, 2)).toEqual(values.map((v) => v & ~3));
    });
    it('goes by the empty passes before the first', () => {
        const late = laidOut([fine.segments[0], 7]);
        expect(decode(late, 6)).toBe(true);
        expect(valuesOf(64, 4)).toEqual(fine.known);
        // More of them than there are bit-planes.
        expect(decode(late, 2)).toBe(false);
    });
    it('says when a block doesn’t make sense', () => {
        const [bytes] = fine.segments;
        // The back is said to be longer than the block, or too short to say so.
        expect(decode(laidOut([[...bytes.slice(0, -1), 255], 1]))).toBe(false);
        expect(decode(laidOut([[...bytes.slice(0, -2), 0, 0], 1]))).toBe(false);
        expect(decode(laidOut([[7], 1]))).toBe(false);
        // Cut, with its end put back: the numbers run out.
        expect(decode(laidOut([bytes.slice(20), 1]))).toBe(false);
        // Numbers larger than the band has.
        expect(decode(laidOut([bytes, 1]), 4, 5)).toBe(false);
        // A bit below the lowest.
        expect(decode(laidOut([coarse.segments[0], 1], [coarse.segments[1], 2]), 1)).toBe(false);
        // Something in the row that only fills out the last quads.
        expect(decoder.decode(laidOut([bytes, 1]).data, 8, 7, 4, 29, 0, laidOut([bytes, 1]).runs, out)).toBe(false);
    });
});
