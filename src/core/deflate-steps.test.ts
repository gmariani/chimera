import { constants, deflateRawSync, deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { allFields, expectTiled, fieldAt } from '../testing/fields.test-util';
import { deflateFields, type DeflateOptions, pieceOf } from './deflate-steps';
import { Budget } from './field-reader';
import { type Ends, inflate } from './inflate';
import { stepBudget } from './steps';
import type { Field } from './types';
import { zlibFields } from './zlib-fields';

const text = new TextEncoder();
/** The same numbers every run. */
function random(seed: number) {
    return () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 16;
}
const plenty = () => {
    const b = new Budget();
    b.left = 1e7;
    return b;
};
const walk = (data: Uint8Array, options: DeflateOptions = {}) => deflateFields(data, 0, data.length, plenty(), { most: Infinity, ...options });

/** What the fields say the data is, by their numbers alone. */
function rebuild(fields: Field[], data: Uint8Array, before: Uint8Array = new Uint8Array(0)): Uint8Array {
    const out = [...before];
    const read = (list: Field[]) => {
        for (const f of list) {
            if (f.term === 'literal byte') out.push(Number(f.raw));
            else if (f.term === 'literal data') out.push(...data.subarray(f.offset, f.offset + f.length));
            else if (f.name === 'Copy') {
                const [length, distance] = ['Length', 'Distance'].map((name) => Number(fieldAt([f], 'Copy', name).value!.replace(/,/g, '')));
                for (let i = 0; i < length; i++) out.push(out[out.length - distance]);
            } else if (f.children) read(f.children);
        }
    };
    read(fields);
    return Uint8Array.from(out.slice(before.length));
}

/** Without the header's parts, which are bits of its two bytes. */
const parts = (fields: Field[]) => fields.map((f) => (f.name === 'zlib header' ? { ...f, children: undefined } : f));
const words = ['spice', 'worm', 'harvester', 'sand', 'dune', ' ', '\n', 'é', 'ornithopter'];
const sample = (seed: number, count: number) => {
    const next = random(seed);
    return text.encode(Array.from({ length: count }, () => (next() % 5 ? words[next() % words.length] : String.fromCharCode(33 + (next() % 90)))).join(''));
};
const noise = (seed: number, length: number) => {
    const next = random(seed);
    return Uint8Array.from({ length }, () => next() & 255);
};

describe('Deflate data, code by code', () => {
    it.each<[string, Uint8Array, object]>([
        ['codes of its own', sample(1, 4000), { level: 9 }],
        ['the fixed codes', sample(2, 800), { strategy: constants.Z_FIXED }],
        ['no copies', sample(3, 2000), { strategy: constants.Z_HUFFMAN_ONLY }],
        ['stored blocks', noise(4, 100_000), { level: 0 }],
        ['noise', noise(5, 40_000), {}],
        ['copies from far back', new Uint8Array([...noise(6, 30_000), ...noise(6, 30_000)]), { windowBits: 15 }],
        ['long runs', new Uint8Array(100_000), {}],
        ['many small blocks', sample(7, 20_000), { memLevel: 1 }],
        ['one byte', Uint8Array.of(65), {}],
        ['nothing', new Uint8Array(0), {}],
    ])('says what zlib packed: %s', (_name, data, options) => {
        const packed = new Uint8Array(deflateRawSync(data, options));
        const fields = walk(packed);
        expect(Buffer.compare(rebuild(fields, packed), data)).toBe(0);
        expectTiled(fields, 0, packed.length);
        expect(allFields(fields).filter((f) => ['Not read', 'Not broken down'].includes(f.name))).toEqual([]);
        for (const f of allFields(fields)) expect(f.note, f.name).toBeTruthy();
    });

    // RFC 1951's fixed codes by hand: "a" (0x91, 8 bits), then length 4 (code 258: 0000010) from 1 back (code 0: 00000), then the end (0000000).
    it('explains a block bit by bit', () => {
        const bits = `1${'10'}${'10010001'}${'0000010'}${'00000'}${'0000000'}`;
        const data = new Uint8Array(Math.ceil(bits.length / 8));
        [...bits].forEach((b, i) => (data[i >> 3] |= Number(b) << (i & 7)));
        expect(inflate(data, 0, 100, { raw: true })).toEqual(text.encode('aaaaa'));
        const [block] = walk(data);
        expect(block).toMatchObject({ name: 'Block 1', term: 'block', value: 'The fixed codes: 5 bytes', offset: 0, length: 4 });
        expect(block.children!.map((f) => [f.name, f.term, f.value])).toEqual([
            ['Last block', 'BFINAL', 'Yes'],
            ['Kind', 'BTYPE', 'The fixed codes'],
            ['Byte', 'literal byte', '“a” (0x61)'],
            ['Copy', '<length, backward distance>', '4 bytes from 1 back, repeating'],
            ['End of block', 'end-of-block', 'Code 256'],
        ]);
        expect(block.children![2].facts).toEqual([
            ['Size', '8 bits, from bit 3 of its first byte'],
            ['Code', '10010001'],
            ['Writes', 'byte 0, counted from 0'],
        ]);
        expect(block.children![3].facts).toEqual([
            ['Size', '12 bits, from bit 3 of its first byte'],
            ['Writes', 'bytes 1 to 4, counted from 0'],
            ['Gives', '61 61 61 61'],
        ]);
    });

    it('says how long each code of a block of its own is', () => {
        const packed = new Uint8Array(deflateRawSync(sample(1, 4000), { level: 9 }));
        const codes = fieldAt(walk(packed), 'Block 1', 'Codes');
        expect(codes.children!.map((f) => f.term)).toEqual(['HLIT', 'HDIST', 'HCLEN', 'code lengths for the code length alphabet', 'code lengths']);
        const lengths = codes.children![4].children!;
        const said = lengths.map((f) => (/^([\d,]+) codes$/.exec(f.name) ? Number(/^\d+/.exec(f.name)![0]) : 1)).reduce((a, b) => a + b, 0);
        expect(said).toBe(Number(codes.children![0].value) + Number(codes.children![1].value));
        // The codes read later are as long as the table says.
        const block = walk(packed)[0];
        let checked = 0;
        for (const byte of allFields([block]).filter((f) => f.term === 'literal byte')) {
            const says = lengths.find((f) => f.name === `Byte ${byte.value}`)?.value;
            if (says && ++checked) expect(`${byte.facts!.find(([k]) => k === 'Code')![1].length} bits`).toBe(says);
        }
        expect(checked).toBeGreaterThan(50);
    });

    it('lists every block when there’s only room for the first codes', () => {
        const packed = new Uint8Array(deflateRawSync(sample(8, 200_000), { memLevel: 5 }));
        const ends: Ends = { blocks: [] };
        const out = inflate(packed, 0, undefined, { raw: true, ends });
        const budget = stepBudget();
        const before = budget.left;
        const fields = deflateFields(packed, 0, packed.length, budget, { known: { ends, out, from: 0 }, most: 3000 });
        expect(fields.map((f) => f.name)).toEqual(ends.blocks!.map((_, i) => `Block ${i + 1}`));
        expect(ends.count).toBe(fields.length);
        expect(fields.length).toBeGreaterThan(5);
        expectTiled(fields, 0, packed.length);
        expect(fields[0].children!.at(-1)!.name).toBe('Not broken down');
        expect(fields.at(-1)!.children).toBeUndefined();
        expect(before - budget.left).toBe(allFields(fields).length);
        expect(before - budget.left).toBeLessThan(3500);
    });

    it('lists the first thousand of a flood of blocks', () => {
        // An empty fixed block takes ten bits, so data can hold very many.
        const bits = '0100000000'.repeat(4000) + '1100000000';
        const data = new Uint8Array(Math.ceil(bits.length / 8));
        [...bits].forEach((b, i) => (data[i >> 3] |= Number(b) << (i & 7)));
        const fields = walk(data);
        expect(fields.length).toBe(1001);
        expect(fields.at(-1)).toMatchObject({ name: 'Not broken down', value: '3,001 blocks' });
        expectTiled(fields, 0, data.length);
    });

    it('only looks at the start of what’s big and not unpacked yet', () => {
        const packed = new Uint8Array(deflateRawSync(new Uint8Array(20_000_000)));
        const fields = deflateFields(packed, 0, packed.length, stepBudget());
        expectTiled(fields, 0, packed.length);
        expect(allFields(fields).length).toBeLessThan(2100);
    });

    it('reaches back into what came before', () => {
        const before = sample(9, 500);
        const packed = new Uint8Array(deflateRawSync(before, { dictionary: before }));
        const fields = walk(packed, { dictionary: before });
        expect(Buffer.compare(rebuild(fields, packed, before), before)).toBe(0);
    });

    it('fills damaged data, whatever it is, and stops where the decoder does', () => {
        const good = new Uint8Array(deflateRawSync(sample(10, 300)));
        let damaged = 0;
        for (let i = 0; i < 600; i++) {
            const next = random(i + 1);
            const data = i % 3 ? good.slice(0, i % 2 ? good.length : 1 + (next() % good.length)) : noise(i, 1 + (next() % 200));
            for (let k = i % 4; k > 0; k--) data[next() % data.length] ^= 1 << (next() & 7);
            const partial: { problem?: string } = {};
            const out = inflate(data, 0, undefined, { raw: true, partial });
            const fields = walk(data);
            expectTiled(fields, 0, data.length);
            const made = rebuild(fields, data);
            expect(Buffer.compare(made, out), `case ${i}: ${partial.problem}`).toBe(0);
            if (partial.problem) damaged++;
        }
        expect(damaged).toBeGreaterThan(200);
    });

    it.each<[string, string, RegExp]>([
        ['1' + '11' + '00000' + '00000000', '', /kind there isn’t/],
        // Stored, and its length isn't what its check says.
        ['1' + '00' + '00000' + '1000000000000000' + '0000000000000000' + '00000000', '', /doesn’t match its check/],
        // Length code 286 (11000110), which is never used.
        ['1' + '10' + '11000110' + '0000000', 'x', /never used/],
        // A copy from 1 back with nothing written.
        ['1' + '10' + '0000001' + '00000' + '0000000', '', /before the start/],
    ])('says what’s wrong with damaged data', (bits, _made, problem) => {
        const data = new Uint8Array(Math.ceil(bits.length / 8));
        [...bits].forEach((b, i) => (data[i >> 3] |= Number(b) << (i & 7)));
        expect(() => inflate(data, 0, 100, { raw: true })).toThrow();
        const fields = walk(data);
        expect(allFields(fields).find((f) => f.name === 'Not read')?.note).toMatch(problem);
        expectTiled(fields, 0, data.length);
    });

    it('cuts the codes where the data is in pieces', () => {
        const packed = new Uint8Array(deflateRawSync(sample(11, 600)));
        const fields = walk(packed);
        for (let from = 0; from < packed.length; from += 97) {
            const to = Math.min(from + 97, packed.length);
            const piece = pieceOf(fields, from, to, 5000);
            expect(piece[0].offset).toBe(5000);
            expect(piece.at(-1)!.offset + piece.at(-1)!.length).toBe(5000 + to - from);
            for (const f of allFields(piece)) expect(f.length > 0 && f.offset >= 5000 && f.offset + f.length <= 5000 + to - from, f.name).toBe(true);
        }
        expect(pieceOf(fields, 0, 97, 0)[0].name).toBe('Block 1 (part)');
    });
});

describe('A zlib stream', () => {
    it('is a header, blocks and a check, and says what’s after it', () => {
        const packed = new Uint8Array([9, ...deflateSync(sample(12, 100)), 1, 2]);
        const fields = zlibFields(packed, 1, packed.length - 1, stepBudget());
        expect(fields.map((f) => f.name)).toEqual(['zlib header', 'Deflate data', 'Adler-32', 'After the zlib stream']);
        expect(fields[1].children![0].name).toBe('Block 1');
        expectTiled(parts(fields), 1, packed.length);
    });
    it('fills the bytes when it’s cut short', () => {
        const packed = new Uint8Array(deflateSync(sample(13, 100)));
        for (let length = 6; length < packed.length; length++) expectTiled(parts(zlibFields(packed, 0, length, stepBudget())), 0, length);
    });
    it('is nothing when it doesn’t start as one', () => {
        expect(zlibFields(Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8), 0, 8, stepBudget())).toEqual([]);
    });
});
