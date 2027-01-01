import { describe, expect, it } from 'vitest';
import type { Field, Parsed, Preview } from '../../core/types';
import { detect } from '../index';
import { Jbig2Decoder, type Bitmap } from './decode';
import { BitReader, readTable, standardTable } from './huffman';
import { generic, header, pageInfo, region, segment, symbols, text, type Art } from './encoders.test-util';
import parser from './index';
import { readLayout, standalone } from './segments';

const hex = (s: string) => Uint8Array.from(s.replace(/\s/g, '').match(/../g)!, (b) => parseInt(b, 16));
const read = (d: ArrayLike<number>) => parser.parse(Uint8Array.from(d), { name: 'a.jb2', names: [] }) as Parsed;
const art = ({ width, height, bits }: Bitmap): Art => Array.from({ length: height }, (_, y) => Array.from(bits.subarray(y * width, (y + 1) * width), (b) => (b ? '#' : '.')).join(''));
const pagesOf = (d: Uint8Array) => {
    const decoder = new Jbig2Decoder();
    for (const s of readLayout(d).segments) expect(decoder.run(s)).toEqual([]);
    return [...decoder.pages.keys()].map((n) => art(decoder.finished(n)!));
};
const artOf = (p: Preview | undefined): Art => {
    const one = p?.kind === 'stack' ? p.items[0].preview : p;
    if (one?.kind !== 'picture') throw new Error('No picture');
    return Array.from({ length: one.height }, (_, y) => Array.from({ length: one.width }, (_, x) => (one.rgba[(y * one.width + x) * 4] ? '.' : '#')).join(''));
};
const find = (fields: Field[] | undefined, name: string): Field | undefined => {
    for (const f of fields ?? []) {
        if (f.name === name) return f;
        const inside = find(f.children, name);
        if (inside) return inside;
    }
    return undefined;
};

/**
 * T.88 Annex H's example, whole: three pages made with every kind of segment the standard has, the first with Huffman
 * and fax coding, the second the same picture with arithmetic coding, the third by refinement.
 */
const ANNEX_H = hex(`
    974a42320d0a1a0a0100000003000000000001000000001800010000000100000001e9cbf40026af04bff0782fe000400000000130000100000013000000400000003800000000000000000100000000
    00020001010000001c00010000000200000002e5cdf80079e0841081f08210861079f000800000000307420002010000003100000025000000080000000400000001000c090010000000050110000000
    0000000000000000000000000c4007087041d0000000042700010000002c000000360000002c000000040000000b000126a071cea7fffffffffffffffffffffffffffffffffffffff8f0000000051001
    010000002d0104040000000f20d184611845f2f97c8f11c39e45f2f97d42850aaa84622feeec446222352a0a83b9dcee77800000000617200501000000570000002000000024000000100000000f0001
    0000000800000009000000000000000004000000aaaaaaaa8008008036d5556b5ad40040042ee952d2d2d28aa54a00200223e09524b4928a4a925492d24a292a49400400400000000731000100000000
    000000083000020000001300000040000000380000000000000000010000000000090001020000001b080002ff00000002000000024fe78c200e1dc7cf0111c4b26fffac0000000a0740000902000000
    1f00000025000000080000000400000001000c08000000058d6e5a124085ffac0000000b27000200000023000000360000002c000000040000000b000803fffdff02fefefe04eeed87fbcb2bffac0000
    000c1001020000001c0604040000000f90716b6d99a7aa497df2e5481fdc68bc6e40bbffac0000000d17200c020000003e0000002000000024000000100000000f000200000008000000090000000000
    0000000400000087cb821e66a414eb3c4a15faccd6f3b16f4cedbfa7bfffac0000000e310002000000000000000f30000300000013000000250000000800000000000000000100000000001000010000
    000016080002ff00000001000000014fe78d681b142f3fffac000000110021100300000020080202ffffffffff00000003000000024fe9d7d590c3b526a7fb6d14983fffac0000001207201103000000
    2500000025000000080000000000000000008c1200000004a95c8bf4c37d966a28e5768fffac00000013310003000000000000001433000000000000`);
const WORD = [
    '.####....####...####....####....####.',
    '#....#.......#..#...#.......#..#....#',
    '#........#####..#...#...#####..#.....',
    '#.......#....#..#...#..#....#..#.....',
    '#....#..#....#..####...#....#..#....#',
    '.####....#####..#.......#####...####.',
    '................#....................',
    '................#....................',
];

describe('JBIG2', () => {
    it('draws the standard’s example, with Huffman, fax and arithmetic coding, and refinement', () => {
        const [first, second, third] = pagesOf(ANNEX_H);
        expect(third).toEqual(WORD);
        expect(first.slice(1, 9).map((row) => row.slice(4, 41))).toEqual(WORD);
        // A frame, and a halftone from white to black inside it.
        expect(first[11]).toBe(`....${'#'.repeat(54)}......`);
        expect(first[40]).toBe('....##..........###.###.###.###.###.############........##......');
        expect(second).toEqual(first);
    });
    it('explains it, every byte marked and nothing to warn about', () => {
        expect(detect(ANNEX_H, 'a.jb2').id).toBe('jbig2');
        const r = read(ANNEX_H);
        expect(r.warnings).toEqual([]);
        expect(r.end).toBe(ANNEX_H.length);
        let end = 0;
        for (const f of r.fields) {
            expect(f.offset).toBe(end);
            end += f.length;
        }
        expect(end).toBe(ANNEX_H.length);
        expect(find(r.fields, 'Text region, lossless (3)')).toMatchObject({ value: '5 symbols placed', offset: 117, length: 62 });
        expect(find(r.fields, 'Pattern dictionary (5)')!.value).toBe('16 patterns of 4 × 4');
        const preview = r.preview!;
        expect(preview.kind === 'stack' && preview.items.map((i) => i.title)).toEqual(expect.arrayContaining(['Page 1', 'Page 2', 'Page 3', 'Symbols of segment 0 (1)', 'Patterns of segment 5 (16)']));
    });
    it('reads the standard’s Huffman tables and a file’s own', () => {
        const bits = (s: string) =>
            new BitReader(
                Uint8Array.from(s.padEnd(64, '0').match(/.{8}/g)!, (b) => parseInt(b, 2)),
                0,
                8
            );
        // Table B.1: 0, then 4 bits; B.2's 111111 is no number; B.5's 1111111 counts down from -256.
        expect(standardTable(1).read(bits('00101'))).toBe(5);
        expect(standardTable(2).read(bits('111111'))).toBe(null);
        expect(standardTable(5).read(bits(`1111111${'0'.repeat(31)}1`))).toBe(-257);
        // Section B.4's example: Table B.1, written as a file would.
        const own = hex('42 00000000 00010110 49238180');
        expect(readTable(own, 0, own.length).lines).toEqual([
            { prefix: 1, range: 4, low: 0 },
            { prefix: 2, range: 8, low: 16 },
            { prefix: 3, range: 16, low: 272 },
            { prefix: 0, range: 32, low: -1, kind: 'lower' },
            { prefix: 3, range: 32, low: 65808 },
        ]);
    });
    it.each([0, 1, 2, 3])('gives back a picture coded with template %i', (template) => {
        const picture = Array.from({ length: 23 }, (_, y) => Array.from({ length: 37 }, (_, x) => ((x * y + x) % 7 < 3 || x === y ? '#' : '.')).join(''));
        const d = [...header(1), ...segment(0, 48, 1, pageInfo(40, 25)), ...segment(1, 38, 1, generic(picture, 2, 1, template)), ...segment(2, 49, 1, []), ...segment(3, 51, 0, [])];
        const r = read(d);
        expect(r.warnings).toEqual([]);
        expect(
            artOf(r.preview)
                .slice(1, 24)
                .map((row) => row.slice(2, 39))
        ).toEqual(picture);
    });
});

describe('what’s wrong with a JBIG2 file', () => {
    const A = ['.##.', '#..#', '####', '#..#'];
    const L = ['#...', '#...', '#...', '####'];
    const PAGE = segment(0, 48, 1, pageInfo(20, 8, 3937));
    const END = [...segment(8, 49, 1, []), ...segment(9, 51, 0, [])];
    const DRAWN = segment(1, 38, 1, generic(A, 1, 1));
    const file = (...parts: number[][]) => Uint8Array.from([...header(1), ...parts.flat()]);
    const warningsOf = (...parts: number[][]) => read(file(...parts)).warnings;

    it('sets symbols in lines, and shows them', () => {
        const r = read(file(segment(1, 0, 0, symbols([A, L])), segment(2, 48, 1, pageInfo(20, 8, 3937)), segment(3, 6, 1, text([1, 0, 1], [4, 4], 4, 2, 2, 1), [1]), END));
        expect(r.warnings).toEqual([]);
        expect(artOf(r.preview).slice(2, 6)).toEqual(A.map((row, y) => `..${L[y]}.${row}.${L[y]}....`));
        expect(Object.fromEntries(r.summary!)).toMatchObject({ Size: '20 × 8, black and white', Resolution: '100 pixels per inch', Symbols: '2, in 1 dictionary' });
    });
    it('refuses what isn’t one', () => {
        expect(() => read([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])).toThrow('No JBIG2 signature');
        expect(() => read(header(1).slice(0, 10))).toThrow('ends in its header');
    });
    it('says when segments don’t hang together', () => {
        expect(warningsOf(PAGE, DRAWN, END)).toEqual([]);
        expect(warningsOf(PAGE, segment(1, 9, 1, [1]), END)).toEqual(['Segment 1 is of a kind the standard doesn’t have.']);
        expect(warningsOf(PAGE, DRAWN, DRAWN, END)).toEqual(['Segment 1 has a number that’s already taken.']);
        expect(warningsOf(PAGE, segment(3, 38, 1, generic(A, 1, 1), [2]), END)).toEqual(['Segment 3 needs a segment that isn’t there before it.']);
        expect(warningsOf(PAGE, segment(3, 38, 1, generic(A, 20, 1)), END)).toEqual(['Segment 3 is drawn off the page, where it never shows.']);
        expect(warningsOf(PAGE, segment(7, 49, 1, []), segment(8, 38, 1, generic(A, 1, 1)), segment(9, 51, 0, []))).toEqual(['Segment 8 is for a page that has already ended.']);
        expect(warningsOf(PAGE, segment(8, 49, 1, [5]), segment(9, 51, 0, []))).toEqual(['Segment 8 has data, and its kind has none.']);
        expect(warningsOf(PAGE, DRAWN)).toEqual(['Page 1 has no end of page segment: the file may be cut short.']);
        expect(read(Uint8Array.from([...header(2), ...PAGE, ...END])).warnings).toEqual(['The header says there are 2 pages, but the file has 1.']);
        expect(warningsOf(PAGE, segment(1, 48, 1, pageInfo(4, 4)), END)![0]).toContain('a second time');
        expect(warningsOf(segment(0, 48, 1, [...pageInfo(4, 4).slice(0, 4), 255, 255, 255, 255, ...pageInfo(4, 4).slice(8)]), END)![0]).toContain('has to be in stripes');
    });
    it('says why a segment can’t be drawn, and draws the rest', () => {
        const r = read(file(PAGE, segment(2, 6, 1, text([0], [4, 4], 4, 0, 0, 1)), DRAWN, END));
        expect(r.warnings).toHaveLength(1);
        expect(r.warnings![0]).toMatch(/^Segment 2 \(text region\) can’t be drawn: /);
        expect(artOf(r.preview)[1]).toBe(`.${A[0]}${'.'.repeat(15)}`);
        const extended = segment(1, 38, 1, [...region(4, 4, 0, 0), 0x10, ...new Array<number>(30).fill(0)]);
        expect(warningsOf(PAGE, extended, END)![0]).toContain('twelve adaptive pixels');
        const huge = segment(0, 48, 1, pageInfo(1 << 20, 1 << 20));
        expect(warningsOf(huge, END)![0]).toMatch(/can’t be drawn: .*more than/);
        const forward = segment(1, 38, 1, [...region(4, 4, 0, 0), 0, 3, 1, 253, 255, 2, 254, 254, 254, 0, 0]);
        expect(warningsOf(PAGE, forward, END)![0]).toContain('an adaptive pixel at 3, 1 isn’t decoded yet');
    });
    it('says when the file ends in a segment’s data', () => {
        const d = file(PAGE, DRAWN);
        expect(read(d.subarray(0, -5)).warnings![0]).toMatch(/^Segment 1 says its data is \d+ bytes, but only \d+ are left\.$/);
    });
    it('reads comments', () => {
        const comment = (kind: number, bytes: number[]) => segment(1, 62, 0, [0x20, 0, 0, kind, ...bytes]);
        const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
        expect(read(file(comment(0, ascii('Title\0Teeth\0\0')), PAGE, END)).summary).toContainEqual(['Title', 'Teeth']);
        expect(
            read(
                file(
                    comment(
                        2,
                        ascii('Title\0Teeth\0\0').flatMap((b) => [0, b])
                    ),
                    PAGE,
                    END
                )
            ).summary
        ).toContainEqual(['Title', 'Teeth']);
    });
    it('puts what a PDF keeps in a file of its own', () => {
        const shared = Uint8Array.from(segment(1, 0, 0, symbols([A, L])));
        const own = Uint8Array.from([...segment(2, 48, 1, pageInfo(4, 4)), ...segment(3, 6, 1, text([0], [4, 4], 4, 0, 0, 1), [1])]);
        const r = read(standalone(shared, own));
        expect(r.warnings).toEqual([]);
        expect(artOf(r.preview)).toEqual(A);
    });
});
