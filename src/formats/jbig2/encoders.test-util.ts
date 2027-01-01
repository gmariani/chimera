import { MqEncoder } from '../../core/mq.test-util.ts';

/** Small, plain JBIG2 encoders, for tests and the generated sample: segments, and arithmetic-coded pictures, symbols and text. */

/** Rows of a picture, '#' for black. */
export type Art = string[];

const be16 = (v: number) => [(v >> 8) & 255, v & 255];
const be32 = (v: number) => [v >>> 24, (v >> 16) & 255, (v >> 8) & 255, v & 255];
const signed = (v: number) => v & 255;

/** A segment with its header (T.88 section 7.2). */
export const segment = (number: number, type: number, page: number, body: number[], refs: number[] = []): number[] => [
    ...be32(number),
    type,
    refs.length << 5,
    ...refs,
    page,
    ...be32(body.length),
    ...body,
];

export const header = (pages: number): number[] => [0x97, 0x4a, 0x42, 0x32, 0x0d, 0x0a, 0x1a, 0x0a, 1, ...be32(pages)];
export const pageInfo = (width: number, height: number, perMeter = 0): number[] => [...be32(width), ...be32(height), ...be32(perMeter), ...be32(perMeter), 1, 0, 0];
export const region = (width: number, height: number, x: number, y: number, operator = 0): number[] => [...be32(width), ...be32(height), ...be32(x), ...be32(y), operator];

/** Each template's pixels, from the highest bit of the context to the lowest (Figures 3 to 6), with the movable ones in their usual places. */
const TEMPLATES: [number, number][][] = [
    [
        [-2, -2],
        [-1, -2],
        [0, -2],
        [1, -2],
        [2, -2],
        [-3, -1],
        [-2, -1],
        [-1, -1],
        [0, -1],
        [1, -1],
        [2, -1],
        [3, -1],
        [-4, 0],
        [-3, 0],
        [-2, 0],
        [-1, 0],
    ],
    [
        [-1, -2],
        [0, -2],
        [1, -2],
        [2, -2],
        [-2, -1],
        [-1, -1],
        [0, -1],
        [1, -1],
        [2, -1],
        [3, -1],
        [-3, 0],
        [-2, 0],
        [-1, 0],
    ],
    [
        [-1, -2],
        [0, -2],
        [1, -2],
        [-2, -1],
        [-1, -1],
        [0, -1],
        [1, -1],
        [2, -1],
        [-2, 0],
        [-1, 0],
    ],
    [
        [-3, -1],
        [-2, -1],
        [-1, -1],
        [0, -1],
        [1, -1],
        [2, -1],
        [-4, 0],
        [-3, 0],
        [-2, 0],
        [-1, 0],
    ],
];
const USUAL = [
    [3, -1, -3, -1, 2, -2, -2, -2],
    [3, -1],
    [2, -1],
    [2, -1],
];

function codePicture(mq: MqEncoder, contexts: Uint8Array, art: Art, template: number): void {
    art.forEach((row, y) => {
        for (let x = 0; x < row.length; x++) {
            let context = 0;
            for (const [dx, dy] of TEMPLATES[template]) context = context * 2 + (art[y + dy]?.[x + dx] === '#' ? 1 : 0);
            mq.bit(contexts, context, row[x] === '#' ? 1 : 0);
        }
    });
}

/** An immediate generic region's data (section 7.4.6). */
export function generic(art: Art, x: number, y: number, template = 0): number[] {
    const mq = new MqEncoder();
    codePicture(mq, new Uint8Array(1 << 16), art, template);
    return [...region(art[0].length, art.length, x, y), template << 1, ...USUAL[template].map(signed), ...mq.finish(), 0xff, 0xac];
}

/** Numbers as Annex A codes them, each kind with contexts of its own. */
class Numbers {
    private readonly kinds = new Map<string, Uint8Array>();
    private readonly mq: MqEncoder;
    constructor(mq: MqEncoder) {
        this.mq = mq;
    }

    write(kind: string, v: number | null): void {
        const contexts = this.kinds.get(kind) ?? new Uint8Array(512);
        this.kinds.set(kind, contexts);
        let previous = 1;
        const bit = (b: number) => {
            this.mq.bit(contexts, previous, b);
            previous = previous < 256 ? previous * 2 + b : (((previous * 2 + b) & 511) | 256) >>> 0;
        };
        const size = Math.abs(v ?? 0);
        bit(v === null || v < 0 ? 1 : 0);
        const ranges = [
            [2, 0],
            [4, 4],
            [6, 20],
            [8, 84],
            [12, 340],
            [32, 4436],
        ];
        const range = ranges.findLastIndex(([, low]) => size >= low);
        for (let i = 0; i < range; i++) bit(1);
        if (range < 5) bit(0);
        const [count, low] = ranges[range];
        for (let i = count - 1; i >= 0; i--) bit(Math.floor((size - low) / 2 ** i) % 2);
    }

    /** A symbol's number (section A.3). */
    id(v: number, length: number): void {
        const contexts = this.kinds.get('IAID') ?? new Uint8Array(2 ** length);
        this.kinds.set('IAID', contexts);
        let previous = 1;
        for (let i = length - 1; i >= 0; i--) {
            const b = (v >> i) & 1;
            this.mq.bit(contexts, previous, b);
            previous = previous * 2 + b;
        }
    }
}

/** A symbol dictionary's data (section 7.4.2): symbols all of one height, every one given to others. */
export function symbols(all: Art[]): number[] {
    const mq = new MqEncoder();
    const numbers = new Numbers(mq);
    const contexts = new Uint8Array(1 << 16);
    numbers.write('IADH', all[0].length);
    let width = 0;
    for (const art of all) {
        numbers.write('IADW', art[0].length - width);
        width = art[0].length;
        codePicture(mq, contexts, art, 0);
    }
    numbers.write('IADW', null);
    numbers.write('IAEX', 0);
    numbers.write('IAEX', all.length);
    return [...be16(0), ...USUAL[0].map(signed), ...be32(all.length), ...be32(all.length), ...mq.finish(), 0xff, 0xac];
}

/** A text region's data (section 7.4.3): one line of symbols, each `gap` after the last, placed by their top left corners. */
export function text(ids: number[], widths: number[], height: number, x: number, y: number, gap: number): number[] {
    const mq = new MqEncoder();
    const numbers = new Numbers(mq);
    const length = Math.ceil(Math.log2(widths.length));
    // Strips of one row, and the line at the top of the region.
    numbers.write('IADT', 0);
    numbers.write('IADT', 0);
    numbers.write('IAFS', 0);
    ids.forEach((id, i) => {
        if (i) numbers.write('IADS', gap + 1);
        numbers.id(id, length);
    });
    numbers.write('IADS', null);
    const width = ids.reduce((a, id) => a + widths[id] + gap, -gap);
    return [...region(width, height, x, y), ...be16(1 << 4), ...be32(ids.length), ...mq.finish(), 0xff, 0xac];
}
