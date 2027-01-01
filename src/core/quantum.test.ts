import { describe, expect, it } from 'vitest';
import { unpackSteps } from './lzx.test-util';
import { Quantum } from './quantum';
import { packQuantum, type QuantumStep } from './quantum.test-util';

const FRAME = 32768;
function random(seed: number) {
    return (most: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 8) % most;
}

/** Bytes and repeats of every kind, each inside its frame: enough for the models to be halved and put in order. */
function anySteps(seed: number, windowBits: number, count: number): QuantumStep[] {
    const next = random(seed);
    const steps: QuantumStep[] = [];
    let made = 0;
    for (let i = 0; i < count; i++) {
        const room = FRAME - (made % FRAME);
        if (!made || room < 3 || next(3)) {
            steps.push(next(3) ? 97 + next(6) : next(256));
            made++;
            continue;
        }
        const length = Math.min(room, next(2) ? 3 + next(6) : 3 + next(257));
        // Repeats of 3 and 4 have fewer slots: 4 KB and 256 KB.
        const far = Math.min(made, 2 ** windowBits, length === 3 ? 4096 : length === 4 ? 1 << 18 : Infinity);
        steps.push([length, 1 + next(next(2) ? Math.min(40, far) : far)]);
        made += length;
    }
    return steps;
}

describe('Quantum', () => {
    it.each([10, 13, 16, 19, 21])('gives back what’s packed in a window of 2^%i bytes', (windowBits) => {
        for (let seed = 1; seed <= 3; seed++) {
            const steps = anySteps(seed * 17 + windowBits, windowBits, 9000);
            const want = unpackSteps([{ steps }]);
            const quantum = new Quantum(windowBits);
            const got = packQuantum(steps, windowBits).flatMap((f, i) => [...quantum.frame(f, Math.min(FRAME, want.length - i * FRAME))]);
            expect(Buffer.compare(Uint8Array.from(got), want), `seed ${seed}`).toBe(0);
        }
    });

    it('stops at what isn’t Quantum, and says why', () => {
        expect(() => new Quantum(22)).toThrow('its window would be 2 to the power of 22 bytes: Quantum’s go from 10 to 21.');
        const [early] = packQuantum([1, [5, 2]]);
        expect(() => new Quantum(21).frame(early, 6)).toThrow('a repeat reaches back to before the data starts.');
        const [long] = packQuantum([1, 2, [9, 2]]);
        expect(() => new Quantum(21).frame(long, 5)).toThrow('a repeat goes on past the end of its 32 KB.');
        const [cut] = packQuantum(Array.from({ length: 500 }, (_, i) => (i * 7) & 255));
        expect(() => new Quantum(21).frame(cut.subarray(0, 200), 500)).toThrow('its data ends too soon.');
    });
});
