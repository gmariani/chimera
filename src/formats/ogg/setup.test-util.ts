/** Plain writers of Vorbis's and Theora's setup headers, for the tests: the smallest valid ones, with what a test changes. */

/** Numbers packed one after another, each from its lowest bit up (Vorbis) or from its highest down (Theora). */
function pack(values: [value: number, bits: number][], lowFirst: boolean): number[] {
    const bits: number[] = [];
    for (const [value, count] of values) {
        const own = Array.from({ length: count }, (_, i) => Math.floor(value / 2 ** i) % 2);
        bits.push(...(lowFirst ? own : own.reverse()));
    }
    const out = new Array<number>(Math.ceil(bits.length / 8)).fill(0);
    bits.forEach((v, i) => (out[i >> 3] |= v << (lowFirst ? i & 7 : 7 - (i & 7))));
    return out;
}
const text = (s: string) => [...new TextEncoder().encode(s)];
type Bits = [value: number, bits: number][];

/** The lengths of a book's codes, by entry; 0 is unused. */
const plainBook = (lengths: number[], dimensions = 1): Bits => [
    [0x564342, 24],
    [dimensions, 16],
    [lengths.length, 24],
    [0, 1],
    [1, 1],
    ...lengths.flatMap((v): Bits =>
        v
            ? [
                  [1, 1],
                  [v - 1, 5],
              ]
            : [[0, 1]]
    ),
];
/** 1.5 and -0.5 as Vorbis stores them: 3 and -1, times 2 to the -1st. */
export const ONE_AND_A_HALF = 787 * 2 ** 21 + 3;
export const MINUS_A_HALF = 2 ** 31 + 787 * 2 ** 21 + 1;

export interface VorbisChange {
    lengths?: number[];
    mark?: number;
    lookup?: number;
    placeholder?: number;
    floorType?: number;
    floorBook?: number;
    places?: number[];
    residueType?: number;
    classbook?: number;
    /** The codebook the residue's values are packed with. */
    valueBook?: number;
    mappingType?: number;
    pair?: [number, number];
    floor?: number;
    window?: number;
    mapping?: number;
    end?: number;
}

/**
 * Two codebooks (four plain codes, one of them unused; nine pairs of values, in order of length), a floor of four points,
 * a residue of two classes, a mapping that pairs two channels, and a mode for short and one for long blocks.
 */
export function vorbisSetupPacket(change: VorbisChange = {}): number[] {
    const c = { lengths: [1, 2, 0, 2], mark: 0x564342, lookup: 1, placeholder: 0, floorType: 1, floorBook: 0, places: [4, 9], residueType: 2, classbook: 0, valueBook: 1, ...change };
    const m = { mappingType: 0, pair: [0, 1], floor: 0, window: 0, mapping: 0, end: 1, ...change };
    const values: Bits = [
        [1, 8],
        ...plainBook(c.lengths),
        [0, 4],
        // Seven codes of 3 bits and two of 4, for nine lists of two values from three: -0.5, 1 and 2.5.
        [c.mark, 24],
        [2, 16],
        [9, 24],
        [1, 1],
        [2, 5],
        [7, 4],
        [2, 2],
        [c.lookup, 4],
        [MINUS_A_HALF, 32],
        [ONE_AND_A_HALF, 32],
        [1, 4],
        [0, 1],
        ...([0, 1, 2].map((v) => [v, 2]) as Bits),
        // Time transforms.
        [0, 6],
        [c.placeholder, 16],
        // Floors: one, of one part, whose class has as many points as there are places.
        [0, 6],
        [c.floorType, 16],
        [1, 5],
        [0, 4],
        [c.places.length - 1, 3],
        [0, 2],
        [c.floorBook + 1, 8],
        [1, 2],
        [4, 4],
        ...(c.places.map((v) => [v, 4]) as Bits),
        // Residues: one, its second class with one pass.
        [0, 6],
        [c.residueType, 16],
        [0, 24],
        [128, 24],
        [15, 24],
        [1, 6],
        [c.classbook, 8],
        [0, 3],
        [0, 1],
        [1, 3],
        [0, 1],
        [c.valueBook, 8],
        // Mappings: one.
        [0, 6],
        [m.mappingType, 16],
        [0, 1],
        [1, 1],
        [0, 8],
        [m.pair[0], 1],
        [m.pair[1], 1],
        [0, 2],
        [0, 8],
        [m.floor, 8],
        [0, 8],
        // Modes: short, long.
        [1, 6],
        ...[0, 1].flatMap((long): Bits => [
            [long, 1],
            [m.window, 16],
            [0, 16],
            [m.mapping, 8],
        ]),
        [m.end, 1],
    ];
    return [5, ...text('vorbis'), ...pack(values, true)];
}

/** Two matrices, the second from quality 40 on for key frames' brightness; and 80 tables, each `tree` (leaves are tokens, other nodes -1). */
export function theoraSetupPacket({ second = 1, step = 39, tree = [-1, 9, -1, 10, 0] }: { second?: number; step?: number; tree?: number[] } = {}): number[] {
    const quality = Array.from({ length: 64 }, (_, i) => 63 - i);
    const codes: Bits = tree.flatMap((v): Bits =>
        v < 0
            ? [[0, 1]]
            : [
                  [1, 1],
                  [v, 5],
              ]
    );
    const values: Bits = [
        [6, 3],
        ...(quality.map((v) => [v, 6]) as Bits),
        [7, 4],
        ...(quality.map((v) => [v * 4, 8]) as Bits),
        [7, 4],
        ...(quality.map((v) => [v * 3, 8]) as Bits),
        [1, 9],
        ...(new Array(64).fill([16, 8]) as Bits),
        ...(new Array(64).fill([32, 8]) as Bits),
        // Key frames' brightness: matrix 0, 40 qualities on the second, and 23 on matrix 0 again.
        [0, 1],
        [step, 6],
        [second, 1],
        [22, 5],
        [0, 1],
        // The two others as the one before; changes' brightness as key frames', and the rest as the one before.
        [0, 1],
        [0, 1],
        [0, 1],
        [1, 1],
        [0, 1],
        [0, 1],
        [0, 1],
        [0, 1],
        ...new Array<Bits>(80).fill(codes).flat(),
    ];
    return [0x82, ...text('theora'), ...pack(values, false)];
}
