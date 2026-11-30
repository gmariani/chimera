import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { gzipFile } from '../testing/samples';
import gzip from './gzip';
import { detect } from './index';

const text = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const parse = (data: Uint8Array, name = 'x.gz') => gzip.parse(data, { name, names: [] });

describe('gzip', () => {
    it('gives back what zlib compressed, at every level', () => {
        // Ground truth from outside: Node's zlib writes it; the reader has to give the same bytes back.
        const original = Uint8Array.from({ length: 50_000 }, (_, i) => ((i * 7919) % 251) ^ (i >> 9));
        for (const level of [0, 1, 6, 9]) {
            const r = parse(new Uint8Array(gzipSync(original, { level })), 'data.bin.gz');
            expect(r.warnings, `level ${level}`).toEqual([]);
            expect(r.entries![0].name).toBe('data.bin');
            expect(r.entries![0].data).toEqual(original);
        }
    });

    it('reads the sample: its name, time and one back-reference', () => {
        const data = gzipFile();
        expect(detect(data, 'x.gz').id).toBe('gzip');
        const r = parse(data);
        expect(r.warnings).toEqual([]);
        expect(r.entries![0].name).toBe('chimera.txt');
        expect(new TextDecoder().decode(r.entries![0].data)).toBe('CHIMERA CHIMERA');
        expect(r.fields[0].children!.find((f) => f.name === 'Modified')!.value).toBe('2001-09-09 01:46:40 UTC');
        expect(r.end).toBe(data.length);
    });

    it('joins members one after another into one file', () => {
        const both = new Uint8Array([...gzipSync(text('first, ')), ...gzipSync(text('then second'))]);
        const r = parse(both, 'two.txt.gz');
        expect(r.warnings).toEqual([]);
        expect(r.summary).toContainEqual(['Members', '2']);
        expect(new TextDecoder().decode(r.entries![0].data)).toBe('first, then second');
    });

    it('says when the CRC, size or reserved flags are wrong, or it’s cut short; refuses what isn’t gzip', () => {
        const good = new Uint8Array(gzipSync(text('hello, world')));
        const crc = good.slice();
        crc[crc.length - 8] ^= 1;
        expect(parse(crc).warnings[0]).toMatch(/^Member 1’s CRC-32 is 0x[0-9a-f]+, but what it holds has/);
        const size = good.slice();
        size[size.length - 4] += 1;
        expect(parse(size).warnings).toEqual(['Member 1 says it holds 13 bytes, but it holds 12.']);
        const reserved = good.slice();
        reserved[3] |= 0x20;
        expect(parse(reserved).warnings[0]).toMatch(/flags set that RFC 1952 reserves/);
        expect(parse(good.slice(0, good.length - 4)).warnings).toEqual(['Member 1 ends without its CRC and size: the file has been cut short.']);
        expect(parse(good.slice(0, 20)).warnings[0]).toMatch(/^Member 1’s compressed data is damaged/);
        expect(() => parse(good.slice(0, 14))).toThrow(/^This isn’t gzip/);
        expect(() => parse(text('not gzip at all, really'))).toThrow(/^This isn’t gzip: it doesn’t start with 1F 8B/);
        const method = good.slice();
        method[2] = 7;
        expect(() => parse(method)).toThrow(/its method is 7, not 8/);
    });
});
