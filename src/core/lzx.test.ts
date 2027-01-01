import { describe, expect, it } from 'vitest';
import { Lzx } from './lzx';
import { type LzxBlockOf, type LzxStep, packLzx, translateCalls, unpackSteps } from './lzx.test-util';

const FRAME = 32768;
function random(seed: number) {
    return (most: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 8) % most;
}
const unpack = (frames: Uint8Array[], size: number, windowBits = 21) => {
    const lzx = new Lzx(windowBits);
    return Uint8Array.from(frames.flatMap((f, i) => [...lzx.frame(f, Math.min(FRAME, size - i * FRAME)).data]));
};

/** Blocks of any kind and size, of bytes and every kind of repeat, each inside its frame. */
function anyBlocks(seed: number, windowBits: number): LzxBlockOf[] {
    const next = random(seed);
    const blocks: LzxBlockOf[] = [];
    let made = 0;
    let recent = [1, 1, 1];
    for (let b = 0; b < 6; b++) {
        const kind = (['verbatim', 'aligned', 'uncompressed'] as const)[next(3)];
        const steps: LzxStep[] = [];
        if (kind === 'uncompressed') {
            const count = 1 + next(20_000);
            for (let i = 0; i < count; i++) steps.push(next(256));
            made += count;
            const back = () => 1 + next(Math.min(made, 2 ** windowBits - 3));
            const set: [number, number, number] = [back(), back(), back()];
            recent = [...set];
            blocks.push({ kind, steps, recent: set });
            continue;
        }
        for (let i = 0, count = 1 + next(600); i < count; i++) {
            const room = Math.min(257, FRAME - (made % FRAME));
            if (!made || room < 2 || !next(3)) {
                steps.push(next(4) ? 97 + next(4) : next(256));
                made++;
                continue;
            }
            const length = Math.min(room, next(3) ? 2 + next(9) : 2 + next(256));
            const r = next(6);
            if (r < 3) {
                [recent[0], recent[r]] = [recent[r], recent[0]];
                if (recent[0] > made) {
                    // Too far back yet: a plain one in its place.
                    [recent[0], recent[r]] = [recent[r], recent[0]];
                    steps.push(0);
                    made++;
                    continue;
                }
                steps.push([length, `R${r as 0 | 1 | 2}`]);
            } else {
                const far = Math.min(made, 2 ** windowBits - 3);
                const distance = 1 + next(r === 3 ? Math.min(20, far) : far);
                recent = [distance, recent[0], recent[1]];
                steps.push([length, distance]);
            }
            made += length;
        }
        blocks.push({ kind, steps });
    }
    return blocks;
}

describe('LZX', () => {
    it.each([15, 16, 17, 18, 19, 20, 21])('gives back what’s packed in a window of 2^%i bytes: every kind of block and repeat', (windowBits) => {
        for (let seed = 1; seed <= 12; seed++) {
            const blocks = anyBlocks(seed * 31 + windowBits, windowBits);
            const want = unpackSteps(blocks);
            expect(Buffer.compare(unpack(packLzx(blocks, { windowBits }), want.length, windowBits), want), `seed ${seed}`).toBe(0);
        }
    });

    it('reaches back a whole 2 MB, and drops what’s further', () => {
        const next = random(5);
        const filler = (n: number): LzxStep[] => Array.from({ length: n }, () => next(256));
        const far = 2 ** 21 - 3;
        const blocks: LzxBlockOf[] = [
            { kind: 'uncompressed', steps: filler(FRAME * 150) },
            { kind: 'verbatim', steps: [[200, far]] },
        ];
        const want = unpackSteps(blocks);
        const lzx = new Lzx(21);
        const frames = packLzx(blocks);
        const last = frames.map((f, i) => lzx.frame(f, Math.min(FRAME, want.length - i * FRAME)).data).at(-1)!;
        expect(Buffer.compare(last, want.subarray(want.length - 200))).toBe(0);
    });

    it('puts CALLs’ targets back, but for those in the last 10 bytes of a frame', () => {
        const next = random(9);
        const program = Uint8Array.from({ length: 70_000 }, () => next(256));
        const view = new DataView(program.buffer);
        for (let i = 3; i + 5 < program.length; i += 37) {
            program[i] = 0xe8;
            view.setInt32(i + 1, next(200_000) - 100_000, true);
        }
        program[FRAME - 10] = 0xe8;
        const size = 90_000;
        const packed = translateCalls(program, size);
        expect(Buffer.compare(packed, program)).not.toBe(0);
        const frames = packLzx([{ kind: 'uncompressed', steps: [...packed] }], { translation: size });
        expect(Buffer.compare(unpack(frames, program.length), program)).toBe(0);
    });

    it('says what blocks each frame starts', () => {
        const lzx = new Lzx(15);
        const [frame] = packLzx(
            [
                { kind: 'verbatim', steps: [1, 2] },
                { kind: 'uncompressed', steps: [1, 2, 3] },
            ],
            { windowBits: 15 }
        );
        expect(lzx.frame(frame, 5).blocks).toEqual([
            { kind: 'Verbatim', size: 2 },
            { kind: 'Uncompressed', size: 3 },
        ]);
    });

    it('stops at what isn’t LZX, and says why', () => {
        const words = (bits: string) => {
            const padded = bits.replace(/ /g, '').padEnd(Math.ceil(bits.replace(/ /g, '').length / 16) * 16, '0');
            return Uint8Array.from(padded.match(/.{16}/g)!.flatMap((w) => [parseInt(w.slice(8), 2), parseInt(w.slice(0, 8), 2)]));
        };
        const size = (n: number) => n.toString(2).padStart(24, '0');
        const of =
            (data: Uint8Array, n = 10) =>
            () =>
                new Lzx(15).frame(data, n);
        expect(() => new Lzx(22)).toThrow('its window would be 2 to the power of 22 bytes: LZX’s go from 15 to 21.');
        expect(of(words('0 000'))).toThrow('it has a block of kind 0, which LZX doesn’t have.');
        expect(of(words(`0 001 ${size(0)}`))).toThrow('it has a block of no size.');
        expect(of(words(`0 011 ${size(5)}`))).toThrow('its data ends too soon.');
        // All 20 lengths of the codes' own code: 1 bit each, then only one of them.
        expect(of(words(`0 001 ${size(5)} ${'0001'.repeat(20)}`))).toThrow('the code for its codes’ lengths has more codes than fit.');
        expect(of(words(`0 001 ${size(5)} 0001 ${'0000'.repeat(19)}`))).toThrow('the code for its codes’ lengths leaves bits that mean nothing.');
        expect(of(words(`0 001 ${size(5)} ${'0000'.repeat(20)}`))).toThrow('it uses a code it gives no lengths for.');
        const [early] = packLzx([{ kind: 'verbatim', steps: [1, [3, 2]] }], { windowBits: 15 });
        expect(of(early, 4)).toThrow('a repeat reaches back to before the data starts.');
        const [long] = packLzx([{ kind: 'verbatim', steps: [1, 2, [8, 2]] }], { windowBits: 15 });
        expect(of(long, 5)).toThrow('a repeat goes on past the end of its block, or of 32 KB.');
        const [whole] = packLzx([{ kind: 'verbatim', steps: Array.from({ length: 400 }, (_, i) => (i * 7) & 255) }], { windowBits: 15 });
        expect(of(whole.subarray(0, whole.length - 40), 400)).toThrow('its data ends too soon.');
    });
});
