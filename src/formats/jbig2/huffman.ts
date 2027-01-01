/**
 * JBIG2's Huffman codes (ITU T.88 Annex B): each code stands for a range of numbers, with the place in the range in
 * plain bits after it. There are fifteen standard tables, and a file can bring its own.
 */

export class BitReader {
    /** In bits. */
    position: number;
    private readonly end: number;

    constructor(
        readonly data: Uint8Array,
        start: number,
        end: number
    ) {
        this.position = start * 8;
        this.end = end * 8;
    }

    /** Up to 32 bits, the first the highest. */
    read(count: number): number {
        if (this.position + count > this.end) throw new Error('The coded data ends too soon.');
        let v = 0;
        for (let i = 0; i < count; i++, this.position++) v = v * 2 + ((this.data[this.position >> 3] >> (7 - (this.position & 7))) & 1);
        return v;
    }

    /** Skips what's left of a byte that's been started; the byte it's then at. */
    align(): number {
        this.position = Math.ceil(this.position / 8) * 8;
        return this.position / 8;
    }
}

/** One line of a table: the numbers from `low`, `range` bits of them; the lower one counts down; the out-of-band one stands for no number. */
export interface Line {
    prefix: number;
    range: number;
    low: number;
    kind?: 'lower' | 'none';
}

/** The code each line gets, from the codes' lengths alone (section B.3), by the code with a 1 before it. */
function assign(lengths: number[]): Map<number, number> {
    const longest = lengths.reduce((a, b) => Math.max(a, b), 0);
    if (longest > 40) throw new Error(`A Huffman code of ${longest} bits is longer than any table needs.`);
    const counts = new Array<number>(longest + 1).fill(0);
    for (const l of lengths) if (l) counts[l]++;
    const next = new Array<number>(longest + 1).fill(0);
    for (let l = 1, first = 0; l <= longest; l++) {
        first = (first + (l > 1 ? counts[l - 1] : 0)) * 2;
        next[l] = first;
        if (first + counts[l] > 2 ** l) throw new Error('The Huffman table has more codes than fit their lengths.');
    }
    const codes = new Map<number, number>();
    lengths.forEach((l, i) => {
        if (l) codes.set(2 ** l + next[l]++, i);
    });
    return codes;
}

export class HuffmanTable {
    private readonly codes: Map<number, number>;
    private readonly longest: number;

    constructor(readonly lines: Line[]) {
        const lengths = lines.map((l) => l.prefix);
        this.codes = assign(lengths);
        this.longest = lengths.reduce((a, b) => Math.max(a, b), 0);
    }

    /** The next number, or null for the out-of-band value. */
    read(bits: BitReader): number | null {
        for (let code = 1, i = 0; i < this.longest; i++) {
            code = code * 2 + bits.read(1);
            const at = this.codes.get(code);
            if (at === undefined) continue;
            const line = this.lines[at];
            if (line.kind === 'none') return null;
            const offset = bits.read(line.range);
            return line.kind === 'lower' ? line.low - offset : line.low + offset;
        }
        throw new Error('A Huffman code that’s in no table.');
    }
}

/** Codes for numbers from 0 up, by their lengths: a text region's symbols. */
export const plainTable = (lengths: number[]): HuffmanTable => new HuffmanTable(lengths.map((prefix, low) => ({ prefix, range: 0, low })));

/** A table a file brings (section B.2), from its segment's data: its lines, and the bit each starts at. */
export function readTableLines(data: Uint8Array, at: number, end: number): { lines: Line[]; starts: number[]; end: number } {
    if (at + 9 > end) throw new Error('The table’s header runs past its segment.');
    const flags = data[at];
    const prefixBits = ((flags >> 1) & 7) + 1;
    const rangeBits = ((flags >> 4) & 7) + 1;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const low = view.getInt32(at + 1);
    const high = view.getInt32(at + 5);
    const bits = new BitReader(data, at + 9, end);
    const lines: Line[] = [];
    const starts: number[] = [];
    const add = (line: () => Line) => {
        starts.push(bits.position);
        lines.push(line());
    };
    let current = low;
    // Each line takes at least two bits, so the segment's size bounds them.
    do {
        starts.push(bits.position);
        const prefix = bits.read(prefixBits);
        const range = bits.read(rangeBits);
        if (range > 32) throw new Error(`A table line of 2^${range} numbers is more than there are.`);
        lines.push({ prefix, range, low: current });
        current += 2 ** range;
    } while (current < high);
    add(() => ({ prefix: bits.read(prefixBits), range: 32, low: low - 1, kind: 'lower' }));
    add(() => ({ prefix: bits.read(prefixBits), range: 32, low: high }));
    if (flags & 1) add(() => ({ prefix: bits.read(prefixBits), range: 0, low: 0, kind: 'none' }));
    return { lines, starts, end: bits.position };
}

export const readTable = (data: Uint8Array, at: number, end: number): HuffmanTable => new HuffmanTable(readTableLines(data, at, end).lines);

/**
 * The standard tables, B.1 to B.15 (section B.5): each line's first number, code length and range bits; then the
 * lengths of the codes for anything lower (and the number it counts down from), and for the out-of-band value.
 */
const STANDARD: { lines: string; lower?: [number, number]; none?: number }[] = [
    { lines: '0,1,4 16,2,8 272,3,16 65808,3,32' },
    { lines: '0,1,0 1,2,0 2,3,0 3,4,3 11,5,6 75,6,32', none: 6 },
    { lines: '-256,8,8 0,1,0 1,2,0 2,3,0 3,4,3 11,5,6 lower 75,7,32', lower: [-257, 8], none: 6 },
    { lines: '1,1,0 2,2,0 3,3,0 4,4,3 12,5,6 76,5,32' },
    { lines: '-255,7,8 1,1,0 2,2,0 3,3,0 4,4,3 12,5,6 lower 76,6,32', lower: [-256, 7] },
    { lines: '-2048,5,10 -1024,4,9 -512,4,8 -256,4,7 -128,5,6 -64,5,5 -32,4,5 0,2,7 128,3,7 256,3,8 512,4,9 1024,4,10 lower 2048,6,32', lower: [-2049, 6] },
    { lines: '-1024,4,9 -512,3,8 -256,4,7 -128,5,6 -64,5,5 -32,4,5 0,4,5 32,5,5 64,5,6 128,4,7 256,3,8 512,3,9 1024,3,10 lower 2048,5,32', lower: [-1025, 5] },
    {
        lines: '-15,8,3 -7,9,1 -5,8,1 -3,9,0 -2,7,0 -1,4,0 0,2,1 2,5,0 3,6,0 4,3,4 20,6,1 22,4,4 38,4,5 70,5,6 134,5,7 262,6,7 390,7,8 646,6,10 lower 1670,9,32',
        lower: [-16, 9],
        none: 2,
    },
    {
        lines: '-31,8,4 -15,9,2 -11,8,2 -7,9,1 -5,7,1 -3,4,1 -1,3,1 1,3,1 3,5,1 5,6,1 7,3,5 39,6,2 43,4,5 75,4,6 139,5,7 267,5,8 523,6,8 779,7,9 1291,6,11 lower 3339,9,32',
        lower: [-32, 9],
        none: 2,
    },
    {
        lines: '-21,7,4 -5,8,0 -4,7,0 -3,5,0 -2,2,2 2,5,0 3,6,0 4,7,0 5,8,0 6,2,6 70,5,5 102,6,5 134,6,6 198,6,7 326,6,8 582,6,9 1094,6,10 2118,7,11 lower 4166,8,32',
        lower: [-22, 8],
        none: 2,
    },
    { lines: '1,1,0 2,2,1 4,4,0 5,4,1 7,5,1 9,5,2 13,6,2 17,7,2 21,7,3 29,7,4 45,7,5 77,7,6 141,7,32' },
    { lines: '1,1,0 2,2,0 3,3,1 5,5,0 6,5,1 8,6,1 10,7,0 11,7,1 13,7,2 17,7,3 25,7,4 41,8,5 73,8,32' },
    { lines: '1,1,0 2,3,0 3,4,0 4,5,0 5,4,1 7,3,3 15,6,1 17,6,2 21,6,3 29,6,4 45,6,5 77,7,6 141,7,32' },
    { lines: '-2,3,0 -1,3,0 0,1,0 1,3,0 2,3,0' },
    { lines: '-24,7,4 -8,6,2 -4,5,1 -2,4,0 -1,3,0 0,1,0 1,3,0 2,4,0 3,5,1 5,6,2 9,7,4 lower 25,7,32', lower: [-25, 7] },
];

const made: (HuffmanTable | undefined)[] = [];

/** Standard table B.`number`. */
export function standardTable(number: number): HuffmanTable {
    return (made[number] ??= (() => {
        const { lines, lower, none } = STANDARD[number - 1];
        const all: Line[] = lines.split(' ').map((l) => {
            if (l === 'lower') return { prefix: lower![1], range: 32, low: lower![0], kind: 'lower' };
            const [low, prefix, range] = l.split(',').map(Number);
            return { prefix, range, low };
        });
        if (none) all.push({ prefix: none, range: 0, low: 0, kind: 'none' });
        return new HuffmanTable(all);
    })());
}
