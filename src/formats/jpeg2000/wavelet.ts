/**
 * JPEG 2000's wavelets undone (ITU T.800 Annex F): each level puts a half-size picture and three bands of detail
 * back together into one twice the size. The 5/3 transform works in whole numbers and loses nothing; the 9/7 in
 * fractions, and codes better.
 */

/** Table F.4. */
const ALPHA = -1.586134342059924;
const BETA = -0.052980118572961;
const GAMMA = 0.882911075530934;
const DELTA = 0.443506852043971;
const K = 1.230174104914001;

/** How many columns are done at once: going down one at a time would miss the cache at every step. */
const COLUMNS = 16;

/**
 * One level, in place: `samples` has the low-pass rows and columns first and the high-pass ones after, in a corner
 * `width` × `height` of rows `stride` apart. `x` and `y` are where the result starts, which says whether its first is low or high.
 */
export function unfold(samples: Int32Array | Float32Array, stride: number, width: number, height: number, x: number, y: number, reversible: boolean): void {
    const lift = reversible ? lift53 : lift97;
    const line = reversible ? new Int32Array(Math.max(width, height * COLUMNS)) : new Float32Array(Math.max(width, height * COLUMNS));
    const odd = x & 1;
    const low = (width + 1 - odd) >> 1;
    for (let r = 0; r < height; r++) {
        const row = r * stride;
        for (let i = 0, at = odd; i < low; i++, at += 2) line[at] = samples[row + i];
        for (let i = low, at = 1 - odd; i < width; i++, at += 2) line[at] = samples[row + i];
        lift(line, width, odd, 1);
        for (let i = 0; i < width; i++) samples[row + i] = line[i];
    }
    const oddRow = y & 1;
    const lowRows = (height + 1 - oddRow) >> 1;
    for (let c = 0; c < width; c += COLUMNS) {
        const many = Math.min(COLUMNS, width - c);
        for (let i = 0; i < height; i++) {
            const to = (i < lowRows ? 2 * i + oddRow : 2 * (i - lowRows) + 1 - oddRow) * many;
            const from = i * stride + c;
            for (let k = 0; k < many; k++) line[to + k] = samples[from + k];
        }
        lift(line, height, oddRow, many);
        for (let i = 0; i < height; i++) {
            const to = i * stride + c;
            for (let k = 0; k < many; k++) samples[to + k] = line[i * many + k];
        }
    }
}

/** Changes every other item by those on both sides of it; at an end, the one there counts for both. */
function step(length: number, first: number, many: number, change: (to: number, a: number, b: number) => void): void {
    for (let i = first; i < length; i += 2) change(i * many, (i > 0 ? i - 1 : i + 1) * many, (i + 1 < length ? i + 1 : i - 1) * many);
}

function lift53(line: Int32Array | Float32Array, length: number, odd: number, many: number): void {
    if (length === 1) {
        if (odd) for (let k = 0; k < many; k++) line[k] >>= 1;
        return;
    }
    step(length, odd, many, (to, a, b) => {
        for (let k = 0; k < many; k++) line[to + k] -= (line[a + k] + line[b + k] + 2) >> 2;
    });
    step(length, 1 - odd, many, (to, a, b) => {
        for (let k = 0; k < many; k++) line[to + k] += (line[a + k] + line[b + k]) >> 1;
    });
}

function lift97(line: Int32Array | Float32Array, length: number, odd: number, many: number): void {
    if (length === 1) {
        if (odd) for (let k = 0; k < many; k++) line[k] /= 2;
        return;
    }
    for (let i = 0; i < length; i++) {
        const scale = (i & 1) === odd ? K : 1 / K;
        for (let k = i * many; k < (i + 1) * many; k++) line[k] *= scale;
    }
    for (const [first, by] of [
        [odd, DELTA],
        [1 - odd, GAMMA],
        [odd, BETA],
        [1 - odd, ALPHA],
    ])
        step(length, first, many, (to, a, b) => {
            for (let k = 0; k < many; k++) line[to + k] -= by * (line[a + k] + line[b + k]);
        });
}
