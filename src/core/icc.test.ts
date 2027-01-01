import { describe, expect, it } from 'vitest';
import { readIcc } from './icc';
import { APPLE_RGB, CMYK_BYTES, CMYK_NEW, CMYK_TABLES, curve, curves, formula, GRAY_FORMULA, gridPart, iccFile, newTable, oldTable, place, RGB_TABLES } from './icc.test-util';

const shown = (data: Uint8Array, ...colors: number[][]) => {
    const profile = readIcc(data)!;
    return colors.map((c) => {
        const out = new Uint8Array(3);
        profile.toSrgb(
            c.map((v) => v * 257),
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
    it('turns inks to sRGB by a table of every kind, the darkest they print being black', () => {
        const inks = [
            [0, 0, 0, 0],
            [0, 0, 0, 255],
            [255, 255, 255, 255],
            [200, 30, 90, 60],
            [10, 128, 250, 0],
        ];
        // Also LittleCMS's, for the media-relative colorimetric intent with black point compensation.
        const list = [
            [CMYK_TABLES, [255, 255, 255], [2, 2, 2], [0, 0, 0], [51, 136, 125], [229, 145, 25]],
            [CMYK_BYTES, [255, 255, 255], [0, 0, 0], [0, 0, 0], [54, 137, 126], [231, 146, 23]],
            [CMYK_NEW, [203, 238, 255], [0, 14, 40], [0, 0, 5], [0, 100, 116], [173, 129, 24]],
        ] as const;
        for (const [file, ...expected] of list) expect(shown(file, ...inks)).toEqual(expected);
        expect(shown(RGB_TABLES, [0, 0, 0], [255, 255, 255], [200, 30, 90], [10, 128, 250])).toEqual([
            [4, 0, 26],
            [254, 255, 254],
            [219, 96, 161],
            [73, 190, 250],
        ]);
    });
    it('knows when a profile makes no difference', () => {
        expect(readIcc(GRAY_FORMULA)?.plain).toBe(true);
        expect([APPLE_RGB, CMYK_TABLES, gray(curve())].map((d) => readIcc(d)?.plain)).toEqual([false, false, false]);
    });
    it('leaves tables that are damaged', () => {
        const table = (A2B0: number[]) => readIcc(iccFile('CMYK', { A2B0 }, 'Lab '));
        const color = () => [1, 0.5, 0.5];
        const four = curves(curve(), curve(), curve(), curve());
        const three = curves(curve(), curve(), curve());
        expect(table(newTable('mAB ', 4, 3, [three, [], [], gridPart(4, 2, color), four]))).not.toBeNull();
        // Cut short, for three channels, a grid with no points, no grid at all for four inks, curves cut short, numbers of three bytes.
        expect(table(oldTable(4, 3, 3, color).slice(0, 300))).toBeNull();
        expect(table(oldTable(3, 3, 2, color))).toBeNull();
        expect(table(newTable('mAB ', 4, 3, [three, [], [], gridPart(4, 2, color).fill(0, 0, 1), four]))).toBeNull();
        expect(table(newTable('mAB ', 4, 3, [three, [], [], [], four]))).toBeNull();
        expect(table(newTable('mAB ', 4, 3, [three, [], [], gridPart(4, 2, color), four.slice(0, 40)]))).toBeNull();
        expect(table(newTable('mAB ', 4, 3, [three, [], [], gridPart(4, 2, color).fill(3, 16, 17), four]))).toBeNull();
        // A grid of 255 points for each of four inks, in a file of a few hundred bytes.
        expect(table(oldTable(4, 3, 2, color).fill(255, 10, 11))).toBeNull();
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
