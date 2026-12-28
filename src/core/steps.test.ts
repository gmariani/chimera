import { describe, expect, it } from 'vitest';
import { lzw as gifLzw } from '../formats/gif/index';
import { bitmapRleSteps, packBitsSteps } from '../formats/bitmap-steps';
import { refPackSteps } from '../formats/refpack-steps';
import { runProgram } from '../formats/rtpatch/program';
import { programSteps } from '../formats/rtpatch/steps';
import { lzw as tiffLzw, unpackBits } from '../formats/tiff/decode';
import { decodeWestwood } from '../formats/westwood/adpcm';
import { format40, lcw, westwoodLzw, westwoodRle } from '../formats/westwood/compression';
import { lzw as westwoodLzwOf } from '../formats/westwood/encoders.test-util';
import { adpcmSteps, blockSteps, lcwSteps, rleSteps, rowSteps, westwoodLzwSteps, xorSteps, zeroRunSteps } from '../formats/westwood/steps';
import { allFields, expectTiled } from '../testing/fields.test-util';
import { Budget } from './field-reader';
import { lzwSteps } from './lzw-steps';
import { refPackHeader, unRefPack } from './refpack';
import { type Steps, stepBudget, stepFields } from './steps';
import type { Field } from './types';

/** A walk over data: its fields, and what it made. */
function walk(data: Uint8Array, size: number, read: (s: Steps) => void, at = 0) {
    const kept: Steps[] = [];
    const fields = stepFields(data, at, data.length, size, stepBudget(), (s) => (kept.push(s), read(s)), Infinity);
    const [s] = kept;
    const out = new Uint8Array(Math.min(size, s.made));
    out.set(s.out.subarray(0, out.length));
    return { fields, out, made: s.made };
}
/** The same numbers every run. */
function random(seed: number) {
    return () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 16;
}
const bytes = (...v: number[]) => Uint8Array.from(v);
const said = (fields: Field[]) => fields.map((f) => [f.name, f.value]);
const fact = (f: Field, name: string) => f.facts?.find(([k]) => k === name)?.[1];
describe('The steps of compressed data', () => {
    // Bytes at random are commands of every kind, sound and not: each walk has to make what its decoder does of them.
    const cases = Array.from({ length: 400 }, (_, i) => {
        const next = random(i + 1);
        const length = 1 + (next() % 300);
        return Uint8Array.from({ length }, () => (next() % 3 ? next() & 255 : [0, 0x80, 0xfe, 0xff, 1][next() % 5]));
    });
    const SIZE = 5000;
    const decoded = (decode: (out: Uint8Array) => number) => {
        const out = new Uint8Array(SIZE);
        return out.slice(0, Math.min(decode(out), SIZE));
    };

    it.each<[string, (s: Steps) => void, (data: Uint8Array, out: Uint8Array) => number]>([
        ['LCW', lcwSteps, (d, o) => lcw(d, o)],
        ['format 40', xorSteps, (d, o) => format40(d, o)],
        ['Westwood RLE', (s) => rleSteps(s, false), (d, o) => westwoodRle(d, o, false)],
        ['Westwood RLE on the Amiga', (s) => rleSteps(s, true), (d, o) => westwoodRle(d, o, true)],
        ['Westwood ADPCM', adpcmSteps, (d, o) => (d.length === SIZE ? 0 : decodeWestwood(d, o, 0, SIZE))],
    ])('%s: makes what the decoder does, and fills the data', (_name, read, decode) => {
        let compared = 0;
        for (const data of cases) {
            const w = walk(data, SIZE, read);
            expectTiled(w.fields, 0, data.length);
            // Cut short, a decoder and a walk may read past the end differently.
            if (w.fields.at(-1)?.name === 'Cut short') continue;
            expect(w.out).toEqual(decoded((o) => decode(data, o)));
            compared++;
        }
        expect(compared).toBeGreaterThan(20);
    });

    it('LZW, Westwood’s, GIF’s and TIFF’s: makes what the decoder does, a field for each code', () => {
        const next = random(7);
        const plain = Uint8Array.from({ length: 3000 }, () => next() % 5);
        for (const bits of [12, 14] as const) {
            const packed = westwoodLzwOf(plain, bits);
            const w = walk(packed, plain.length, (s) => westwoodLzwSteps(s, bits));
            expect(w.out).toEqual(plain);
            expect(w.fields.some((f) => f.name === 'End')).toBe(true);
            expectTiled(w.fields, 0, packed.length);
        }
        // At random, codes run past the table soon: both stop there.
        for (const data of cases) {
            const westwood = walk(data, SIZE, (s) => westwoodLzwSteps(s, 12));
            expect(westwood.out).toEqual(decoded((o) => westwoodLzw(data, o, 12)));
            const gif = walk(data, SIZE, (s) => lzwSteps(s, { bits: 4, highFirst: false, early: false, clear: '', end: '', value: 'Color' }));
            expect(gif.out).toEqual(decoded((o) => gifLzw(data, 4, o).written));
        }
        // Long enough for the codes to grow to 12 bits and the table to fill: no code but the first is past it.
        for (const highFirst of [false, true]) {
            const packed = growing(plain, highFirst);
            const w = walk(packed, plain.length, (s) => lzwSteps(s, { bits: 8, highFirst, early: highFirst, clear: 'Clear', end: 'End', value: 'Byte' }));
            expect(w.out).toEqual(plain);
            expect(highFirst ? tiffLzw(packed, plain.length) : decoded((o) => gifLzw(packed, 8, o.subarray(0, plain.length)).written)).toEqual(plain);
            expect([w.fields[0].term, w.fields.at(-1)!.term]).toEqual(['Clear', 'End']);
            expectTiled(w.fields, 0, packed.length);
        }
    });

    it('PackBits: Apple’s example, as TIFF’s decoder has it', () => {
        // Apple's Technical Note TN1023.
        const packed = bytes(0xfe, 0xaa, 0x02, 0x80, 0x00, 0x2a, 0xfd, 0xaa, 0x03, 0x80, 0x00, 0x2a, 0x22, 0xf7, 0xaa);
        const w = walk(packed, 24, packBitsSteps);
        expect(w.out).toEqual(unpackBits(packed, 24));
        expect(said(w.fields)).toEqual([
            ['Repeat', '3 × 0xAA'],
            ['As they are', '3 bytes'],
            ['Repeat', '4 × 0xAA'],
            ['As they are', '4 bytes'],
            ['Repeat', '10 × 0xAA'],
        ]);
        expectTiled(w.fields, 0, packed.length);
    });

    it('RefPack: makes what EA’s decoder does, every form of command', () => {
        const stream = bytes(0x10, 0xfb, 0, 0, 40, 0xe0, 1, 2, 3, 4, 0x01, 0x03, 9, 0x82, 0x40, 0x04, 7, 0xc0, 0x00, 0x00, 0x02, 0xfd, 5);
        const w = walk(stream, 40, refPackSteps, refPackHeader(stream)!.start);
        const real = unRefPack(stream)!;
        expect(real.ended && !real.badRefs).toBe(true);
        expect(w.out).toEqual(real.data);
        expect(w.fields.map((f) => [f.term, f.value])).toEqual([
            ['literal', '4 bytes'],
            ['short form', '3 bytes from 4 back, after 1 as it is'],
            ['int form', '6 bytes from 5 back, repeating, after 1 as it is'],
            ['very int form', '7 bytes from 1 back, repeating'],
            ['eof (+0..3 literal)', 'After 1 byte as it is'],
        ]);
        expectTiled(w.fields, 5, stream.length);
        for (const data of cases) {
            const packed = bytes(0x10, 0xfb, 0, 0x13, 0x88, ...data);
            const walked = walk(packed, SIZE, refPackSteps, 5);
            expectTiled(walked.fields, 5, packed.length);
            if (walked.fields.at(-1)?.name !== 'Cut short') expect(walked.out).toEqual(unRefPack(packed)!.data);
        }
    });

    it('a Windows bitmap’s RLE: Microsoft’s examples', () => {
        const eight = walk(bytes(3, 4, 5, 6, 0, 3, 0x45, 0x56, 0x67, 0, 2, 0x78, 0, 2, 5, 1, 2, 0x78, 0, 0, 9, 0x1e, 0, 1), Infinity, (s) => bitmapRleSteps(s, 8));
        expect(said(eight.fields)).toEqual([
            ['Run', '3 pixels of color 4'],
            ['Run', '5 pixels of color 6'],
            ['As they are', '3 pixels'],
            ['Run', '2 pixels of color 120'],
            ['Move', '5 right, 1 up'],
            ['Run', '2 pixels of color 120'],
            ['End of row', 'Row 2'],
            ['Run', '9 pixels of color 30'],
            ['End', '0, 1'],
        ]);
        expect(fact(eight.fields[5], 'Draws')).toBe('row 2 from the bottom, columns 19 to 20');
        expectTiled(eight.fields, 0, 24);
        const four = walk(bytes(5, 6, 0, 6, 0x45, 0x56, 0x67, 0, 4, 0x78), Infinity, (s) => bitmapRleSteps(s, 4));
        expect(said(four.fields)).toEqual([
            ['Run', '5 pixels of colors 0 and 6 in turn'],
            ['As they are', '6 pixels'],
            ['Run', '4 pixels of colors 7 and 8 in turn'],
        ]);
        for (const data of cases) expectTiled(walk(data, Infinity, (s) => bitmapRleSteps(s, 4)).fields, 0, data.length);
    });

    it('says what each LCW command does, and where a copy is from by the kind of data it is', () => {
        const w = walk(bytes(0x83, 1, 2, 3, 0x00, 0x03, 0xc1, 1, 0, 0xfe, 4, 0, 7, 0x80), 100, lcwSteps);
        expect(said(w.fields)).toEqual([
            ['As they are', '3 bytes'],
            ['Copy', '3 bytes from 3 back'],
            ['Copy', '4 bytes from byte 1'],
            ['Repeat', '4 × 0x07'],
            ['End', '0x80'],
        ]);
        expect(w.fields[2].facts).toEqual([
            ['Writes', 'bytes 6 to 9, counted from 0'],
            ['Gives', '02 03 01 02'],
        ]);
        const relative = walk(bytes(0, 0x81, 5, 0xc1, 1, 0, 0x80), 100, lcwSteps);
        expect(said(relative.fields).slice(0, 3)).toEqual([
            ['Places count back', 'Yes (0)'],
            ['As they are', '1 byte'],
            ['Copy', '4 bytes from 1 back, repeating'],
        ]);
    });

    it('sprites’ see-through runs, and rows after their lengths', () => {
        const runs = walk(bytes(0, 3, 9, 8, 0, 2), 7, zeroRunSteps);
        expect([...runs.out]).toEqual([0, 0, 0, 9, 8, 0, 0]);
        expectTiled(runs.fields, 0, 6);
        const rows = walk(bytes(5, 0, 0, 2, 7, 4, 0, 6, 6, 0, 0), 9, (s) => rowSteps(s, 3, 2, true));
        expect([...rows.out]).toEqual([0, 0, 7, 6, 6, 0]);
        expect(said(rows.fields)).toEqual([
            ['Row 1: length', '5 bytes'],
            ['See-through run', '2 pixels'],
            ['Pixels', '1 pixel'],
            ['Row 2: length', '4 bytes'],
            ['Pixels', '2 pixels'],
            ['Padding', '2 bytes'],
        ]);
        expectTiled(rows.fields, 0, 11);
        // Westwood's own rows end in a run a pixel longer than the row has left: the next row starts where it should all the same.
        const past = walk(bytes(5, 0, 7, 0, 3, 5, 0, 8, 0, 3, 5, 0, 9, 0, 3), 9, (s) => rowSteps(s, 3, 3, true));
        expect([...past.out]).toEqual([7, 0, 0, 8, 0, 0, 9, 0, 0]);
        expect(past.fields.map((f) => f.name)).not.toContain('Past the row');
        for (const data of cases) expectTiled(walk(data, 600, (s) => rowSteps(s, 30, 20, data.length % 2 > 0)).fields, 0, data.length);
    });

    it('a high-color movie’s commands', () => {
        const w = walk(bytes(0x05, 0x00, 0x07, 0x21, 0x02, 0x40, 1, 2, 0x34, 0x72, 0x01, 0xa0, 9), 100, blockSteps);
        expect(said(w.fields)).toEqual([
            ['Skip', '5 blocks'],
            ['One block, repeated', 'Block 7, 4 times'],
            ['Several blocks', '3 blocks'],
            ['One block', 'Block 4,660'],
            ['One block, repeated', 'Block 1, 9 times'],
        ]);
        expect(w.made).toBe(5 + 4 + 3 + 1 + 9);
        expectTiled(w.fields, 0, 13);
    });

    it('RTPatch’s operations: where each writes in the new file, and what it adds to', () => {
        // Copy 4 from 2; after a gap of 3, copy 5 from 1; 6 zeros; pour 3 new bytes in the gap and 2 at the end; add 1 at 0 and at 4.
        const program = bytes(0x03, 2, 4, 0x04, 3, 1, 5, 0x0b, 6, 0x05, 10, 11, 12, 13, 14, 0x07, 1, 2, 0, 4, 0x01);
        const run = runProgram(program, 10, 20, 1, new Uint8Array(10));
        expect(run.problem).toBe(null);
        const w = walk(program, Infinity, (s) => programSteps(s, 20, 1));
        expectTiled(w.fields, 0, program.length);
        expect(w.fields.map((f) => [f.term, f.value, fact(f, 'Writes')])).toEqual([
            ['COPY', '4 bytes from byte 2', 'bytes 0 to 3 of the new file'],
            ['COPY+gap', '5 bytes from byte 1, after a gap of 3', 'bytes 7 to 11 of the new file'],
            ['ZFILL', '6 bytes', 'bytes 12 to 17 of the new file'],
            ['FLUSH', '5 bytes in 2 gaps', undefined],
            ['POKE1×N', '+1 in 2 places', undefined],
            ['END', 'Nothing more', undefined],
        ]);
        expect(w.fields[4].children!.at(-1)!.value).toBe('+4, to byte 4');
        for (const data of cases) expectTiled(walk(data, Infinity, (s) => programSteps(s, 500, 1 + (data.length % 2))).fields, 0, data.length);
    });

    it('stops where the room for fields ends, and leaves none for the next part', () => {
        const data = new Uint8Array(30_000).fill(0x81);
        const budget = new Budget();
        budget.left = 500;
        const fields = stepFields(data, 0, data.length, 1e9, budget, lcwSteps);
        expectTiled(fields, 0, data.length);
        expect(fields.at(-1)!.name).toBe('Not broken down');
        expect(allFields(fields).length).toBeLessThan(510);
        expect(stepFields(data, 0, 100, 1e9, budget, lcwSteps)).toMatchObject([{ name: 'Not broken down', offset: 0, length: 100 }]);
    });
});

/** LZW as GIF (lowest bits first) and TIFF (highest first, growing one code early) have it, with a clear code first and an end code last. */
function growing(data: Uint8Array, highFirst: boolean): Uint8Array {
    const table = new Map<string, number>();
    const bits: number[] = [];
    let width = 9;
    let next = 258;
    const put = (code: number) => {
        for (let i = 0; i < width; i++) bits.push((code >> (highFirst ? width - 1 - i : i)) & 1);
    };
    const codeOf = (s: string) => (s.length === 1 ? s.charCodeAt(0) : table.get(s)!);
    put(256);
    let s = '';
    for (const v of data) {
        const c = String.fromCharCode(v);
        if (!s || table.has(s + c)) {
            s += c;
            continue;
        }
        put(codeOf(s));
        table.set(s + c, next++);
        // The decoder is one string behind.
        if (next - 1 + (highFirst ? 1 : 0) >= 1 << width && width < 12) width++;
        s = c;
    }
    put(codeOf(s));
    if (next + (highFirst ? 1 : 0) >= 1 << width && width < 12) width++;
    put(257);
    const out = new Uint8Array(Math.ceil(bits.length / 8));
    bits.forEach((b, i) => (out[i >> 3] |= b << (highFirst ? 7 - (i & 7) : i & 7)));
    return out;
}
