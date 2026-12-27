import { field } from '../../core/bytes';
import type { Field } from '../../core/types';

/** VGA DACs take 6 bits per channel; this stretches 0–63 to 0–255. */
export function expandPalette(sixBit: Uint8Array): Uint8Array {
    return sixBit.map((v) => ((v & 63) << 2) | ((v & 63) >> 4));
}

/** The EGA's 16 default colors, as 8-bit RGB (the rest of the 256 black). */
const EGA = [
    [0, 0, 0],
    [0, 0, 170],
    [0, 170, 0],
    [0, 170, 170],
    [170, 0, 0],
    [170, 0, 170],
    [170, 85, 0],
    [170, 170, 170],
    [85, 85, 85],
    [85, 85, 255],
    [85, 255, 85],
    [85, 255, 255],
    [255, 85, 85],
    [255, 85, 255],
    [255, 255, 85],
    [255, 255, 255],
];
export function egaPalette(): Uint8Array {
    const out = new Uint8Array(768);
    EGA.forEach((c, i) => out.set(c, i * 3));
    return out;
}

/** A VGA palette as a field, each color with its red, green and blue. */
export function paletteField(data: Uint8Array, at: number, colors: number, name: string, term: string | undefined, note: string, eightBit = false): Field {
    const children = Array.from({ length: Math.max(0, Math.min(colors, Math.floor((data.length - at) / 3))) }, (_, i) => vgaColor(data, at, i, eightBit));
    return { ...field(name, at, colors * 3, `${colors} colors`, note, term), children };
}

/** One color of a VGA palette, `at` being where the palette starts; `eightBit` for the later ones, whose values go to 255. */
export function vgaColor(data: Uint8Array, at: number, i: number, eightBit = false): Field {
    const stored = data.subarray(at + i * 3, at + i * 3 + 3);
    const [r, g, b] = eightBit ? stored : stored.map((v) => v & 63);
    const css = `#${Array.from(eightBit ? stored : expandPalette(stored), (v) => v.toString(16).padStart(2, '0')).join('')}`;
    return field(
        `Color ${i}`,
        at + i * 3,
        3,
        `${css} (red ${r}, green ${g}, blue ${b})`,
        `What a pixel of value ${i} looks like: its red, green and blue, from 0 to ${eightBit ? 255 : 63} each.`,
        undefined,
        Array.from(stored).join(' ')
    );
}
