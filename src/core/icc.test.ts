import { describe, expect, it } from 'vitest';
import { iccToSrgb, readIcc } from './icc';
import { APPLE_RGB, curve, formula, GRAY_FORMULA, iccFile, place } from './icc.test-util';

const shown = (data: Uint8Array, ...colors: number[][]) => {
    const profile = readIcc(data)!;
    return colors.map((c) => {
        const out = new Uint8Array(3);
        iccToSrgb(
            profile,
            Uint16Array.from(c, (v) => v * 257),
            0,
            out,
            0
        );
        return Array.from(out);
    });
};
const grays = (data: Uint8Array) => shown(data, [200], [10], [64], [255]).map(([r]) => r);
const gray = (kTRC: number[]) => iccFile('GRAY', { kTRC });

describe('ICC profiles', () => {
    // What LittleCMS 2.17 makes of the same profiles.
    it('turns red, green and blue to sRGB', () => {
        expect(shown(APPLE_RGB, [200, 50, 20], [10, 128, 255], [64, 64, 64], [255, 255, 255])).toEqual([
            [216, 73, 29],
            [0, 147, 252],
            [81, 81, 81],
            [255, 255, 255],
        ]);
    });
    it('takes every kind of curve', () => {
        expect(grays(gray(curve()))).toEqual([229, 56, 137, 255]);
        expect(grays(gray(curve(0, 10000, 65535)))).toEqual([209, 29, 78, 255]);
        expect(grays(gray(formula(0, 2.2)))).toEqual([201, 3, 62, 255]);
        expect(grays(gray(formula(1, 2, 1.25, -0.25)))).toEqual([193, 0, 13, 255]);
        expect(grays(gray(formula(2, 2, 1, -0.25, 0.25)))).toEqual([193, 137, 137, 233]);
        expect(grays(GRAY_FORMULA)).toEqual([200, 10, 64, 255]);
        expect(grays(gray(formula(4, 2, 1, 0, 0.5, 0.5, 0, 0)))).toEqual([206, 38, 99, 255]);
    });
    it('leaves those it can’t read', () => {
        const whole = { rXYZ: place(1, 1, 1), gXYZ: place(1, 1, 1), bXYZ: place(1, 1, 1), rTRC: curve(), gTRC: curve(), bTRC: curve() };
        expect(readIcc(iccFile('RGB ', whole))).not.toBeNull();
        expect(readIcc(iccFile('RGB ', { ...whole, bTRC: place(1, 1, 1) }))).toBeNull();
        expect(readIcc(iccFile('RGB ', { ...whole, gXYZ: curve() }))).toBeNull();
        expect(readIcc(iccFile('RGB ', whole, 'Lab '))).toBeNull();
        expect(readIcc(iccFile('CMYK', {}))).toBeNull();
        expect(readIcc(gray(formula(5, 1)))).toBeNull();
        // A table that says it has more than it does, and tags that say they're past the end.
        expect(readIcc(gray([...curve(1, 2, 3).slice(0, 11), 200, 0, 0]))).toBeNull();
        expect(readIcc(APPLE_RGB.subarray(0, 200))).toBeNull();
        expect(readIcc(APPLE_RGB.subarray(0, 100))).toBeNull();
    });
});
