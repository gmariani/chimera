/**
 * What's drawn over maps: the palette color nearest to one wanted, and labels in a tiny 3 × 5 font. Shared by the C&C
 * and Dune 2000 map readers.
 */

/** The palette's color nearest to this one. */
export function nearest(palette: Uint8Array, [r, g, b]: [number, number, number]): number {
    let best = 0;
    let bestDistance = Infinity;
    for (let i = 1; i < 256; i++) {
        const d = (palette[i * 3] - r) ** 2 + (palette[i * 3 + 1] - g) ** 2 + (palette[i * 3 + 2] - b) ** 2;
        if (d < bestDistance) [best, bestDistance] = [i, d];
    }
    return best;
}

/** Letters and digits, 3 × 5, for labels drawn on the map (trigger names, waypoints). */
const GLYPHS: Record<string, string[]> = {
    A: ['.#.', '#.#', '###', '#.#', '#.#'],
    B: ['##.', '#.#', '##.', '#.#', '##.'],
    C: ['.##', '#..', '#..', '#..', '.##'],
    D: ['##.', '#.#', '#.#', '#.#', '##.'],
    E: ['###', '#..', '##.', '#..', '###'],
    F: ['###', '#..', '##.', '#..', '#..'],
    G: ['.##', '#..', '#.#', '#.#', '.##'],
    H: ['#.#', '#.#', '###', '#.#', '#.#'],
    I: ['###', '.#.', '.#.', '.#.', '###'],
    J: ['..#', '..#', '..#', '#.#', '.#.'],
    K: ['#.#', '#.#', '##.', '#.#', '#.#'],
    L: ['#..', '#..', '#..', '#..', '###'],
    M: ['#.#', '###', '###', '#.#', '#.#'],
    N: ['##.', '#.#', '#.#', '#.#', '#.#'],
    O: ['.#.', '#.#', '#.#', '#.#', '.#.'],
    P: ['##.', '#.#', '##.', '#..', '#..'],
    Q: ['.#.', '#.#', '#.#', '##.', '.##'],
    R: ['##.', '#.#', '##.', '#.#', '#.#'],
    S: ['.##', '#..', '.#.', '..#', '##.'],
    T: ['###', '.#.', '.#.', '.#.', '.#.'],
    U: ['#.#', '#.#', '#.#', '#.#', '###'],
    V: ['#.#', '#.#', '#.#', '#.#', '.#.'],
    W: ['#.#', '#.#', '###', '###', '#.#'],
    X: ['#.#', '#.#', '.#.', '#.#', '#.#'],
    Y: ['#.#', '#.#', '.#.', '.#.', '.#.'],
    Z: ['###', '..#', '.#.', '#..', '###'],
    '0': ['###', '#.#', '#.#', '#.#', '###'],
    '1': ['.#.', '##.', '.#.', '.#.', '###'],
    '2': ['##.', '..#', '.#.', '#..', '###'],
    '3': ['##.', '..#', '.#.', '..#', '##.'],
    '4': ['#.#', '#.#', '###', '..#', '..#'],
    '5': ['###', '#..', '##.', '..#', '##.'],
    '6': ['.##', '#..', '###', '#.#', '###'],
    '7': ['###', '..#', '.#.', '.#.', '.#.'],
    '8': ['###', '#.#', '###', '#.#', '###'],
    '9': ['###', '#.#', '###', '..#', '##.'],
    '-': ['...', '...', '###', '...', '...'],
};

/**
 * Draws a label on a dark box, 4 pixels to a character (times `scale`), with its top left at (x, y); characters it has
 * no glyph for are a box.
 */
export function drawLabel(pixels: Uint8Array, width: number, height: number, text: string, x: number, y: number, color: number, back: number, scale = 1) {
    const chars = [...text.toUpperCase()];
    const put = (px: number, py: number, c: number) => {
        for (let j = 0; j < scale; j++)
            for (let i = 0; i < scale; i++) {
                const [qx, qy] = [x + px * scale + i, y + py * scale + j];
                if (qx >= 0 && qy >= 0 && qx < width && qy < height) pixels[qy * width + qx] = c;
            }
    };
    for (let j = -1; j <= 5; j++) for (let i = -1; i < chars.length * 4; i++) put(i, j, back);
    chars.forEach((ch, k) => {
        const glyph = GLYPHS[ch] ?? ['###', '#.#', '#.#', '#.#', '###'];
        glyph.forEach((row, gy) => [...row].forEach((c, gx) => c === '#' && put(k * 4 + gx, gy, color)));
    });
}
