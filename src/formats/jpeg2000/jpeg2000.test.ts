import { describe, expect, it } from 'vitest';
import { APPLE_RGB, iccFile } from '../../core/icc.test-util';
import type { Field, Parsed, Preview } from '../../core/types';
import { detect } from '../index';
import { readCodestream } from './codestream';
import { decodeCodestream } from './decode';
import { box, colorBox, encodeCodestream, type Fast, FILE_TYPE_BOX, jp2, SIGNATURE_BOX, sizeBox } from './encoder.test-util';
import parser from './index';

const read = (d: Uint8Array) => parser.parse(d, { name: 'a.jp2', names: [] }) as Parsed;
const from = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
const hex = (s: string) => Uint8Array.from(s.replace(/\s/g, '').match(/../g)!, (b) => parseInt(b, 16));
const samplesOf = (d: Uint8Array, most?: number) => decodeCodestream(d, readCodestream(d), { most }).planes;
const picture = (p: Preview | undefined) => {
    const one = p?.kind === 'stack' ? p.items[0].preview : p;
    if (one?.kind !== 'picture') throw new Error('No picture');
    return one;
};
const find = (fields: Field[] | undefined, name: string): Field | undefined => {
    for (const f of fields ?? []) {
        if (f.name === name) return f;
        const inside = find(f.children, name);
        if (inside) return inside;
    }
    return undefined;
};
/** Where a marker is. */
const at = (d: Uint8Array, code: number) => d.findIndex((b, i) => b === 0xff && d[i + 1] === code);
const changed = (d: Uint8Array, place: number, ...bytes: number[]) => {
    const out = d.slice();
    out.set(bytes, place);
    return out;
};
const be32 = (v: number) => [v >>> 24, (v >> 16) & 255, (v >> 8) & 255, v & 255];

/** T.800 section J.10's codestream: one sample across and nine down. */
const EXAMPLE = hex(`FF4F FF51 0029 0000 0000 0001 0000 0009 0000 0000 0000 0000 0000 0001 0000 0009 0000 0000 0000 0000 0001 0701 01FF 5C00 0740 4048 4850 FF52 000C 0000 0001 0001
    0404 0001 FF90 000A 0000 0000 001E 0001 FF93 C7D4 0C01 8F0D C875 5DC0 7C21 800F B176 FFD9`);

/** The same 24 × 18 picture, as OpenJPEG 2.5.4 (by Pillow) codes it in several ways. */
const PICTURE = Array.from({ length: 24 * 18 }, (_, i) => [((i % 24) * 10) & 255, (Math.floor(i / 24) * 14) & 255, ((Math.floor((i % 24) / 5) + Math.floor(i / 24 / 5)) % 2) * 200]);
const OPENJPEG = {
    tiles: '/0//UQAvAAAAAAAYAAAAEgAAAAAAAAAAAAAACgAAAAoAAAAAAAAAAAADBwEBBwEBBwEB/1IADAACAAEAAgQEAAH/XAAKQEBISFBISFD/ZAAlAAFDcmVhdGVkIGJ5IE9wZW5KUEVHIHZlcnNpb24gMi41LjT/kAAKAAAAAACIAAH/k9+ASAlG3usQcY8ufd+AQAd8XFVX2oQb/xhoGxfUGG2vfBa/qp+RX8ARABAfoB0IDBbPwCJ+ARD7QUAUtVDR9z9hZxS1OLGEnjXtEG/ZfxfA+QIAJz7yKaB8gQArV5gzx9oPH2g8PtBAHO45u+TErwnFkn6Dvjkd1oh//5AACgABAAAAgQAB/5PH1AwPLCuQMR/fgDAHQ4OuG4ffgDgFcKUtP6dTwfOFAAk3Xp/+oB0IDBfPwCZ+AND7QYATcgOqWSbHJrQLfkRJLk8P1t9wXe3A+QIAJz7yKaB8gQArV5gzx9oPH2g8PtBAHO45u+TErwnFkn6Dvjkd1oh//5AACgACAAAATAAB/5PPtBAChht/34AgBk3FH9+AIAVqJ9nB84IAAo+gHQgMP6PtAwALCBTA+QIAF9t9X6B8gMAbz3Oj7QQACcct3/+QAAoAAwAAAH0AAf+T34A4CQj43uhLj8+0GAtBfr9n+d+ASAdklCSvGRZu38AQgA2g+cKABpRHAifPwBp+AND7QQANlU2l9B8UCThsDt8Pr+5vwPkCACc6yd+gfIEAA4E9P8faDR9oPD7QQBzu3f1SDwnFkNWANUsd0tJ//5AACgAEAAAAeAAB/5PH1AoM+93nj8+0FAsm6Bw134AoB2TklszB84QACPNLbaD5wgAGbsAXx9oNH2gkPtBQDeKkWSEVC/5NwxCiwUJ/wPkCACc6yd+gfIEAA4E9P8faDR9oPD7QQBzu3f1SDwnFkNWANUsd0tJ//5AACgAFAAAASAAB/5PPtAwCRXvPtAwKowffgBgG5/LB84IAAl+g+cEABqCj7QIADD3A+QIAF9e336B8gMADcIej7QMACccv/9k=',
    layers: '/0//UQAvAAAAAAAYAAAAEgAAAAAAAAAAAAAAGAAAABIAAAAAAAAAAAADBwEBBwEBBwEB/1IADAAAAAMAAgAAAAH/XAAKQEBISFBISFD/ZAAlAAFDcmVhdGVkIGJ5IE9wZW5KUEVHIHZlcnNpb24gMi41LjT/kAAKAAAAAAIfAAH/k+8IABFiNSuA7j8MEYnuebeXjQWfkYCAgICAgPA2F+AO4IA/F9EGkJ8K3O/GG/GFor4AgBKBZGIfehJavAuYAmgBzfBdD/EE/AEAkGbTbEkOMk6hBxOAgOej+iGejcMAGEUs/GdebgWhqigbATNkAmMMoWmAgOjkBlHI5AAT7DxCFDhf5xGIL8v9QN9YN9QD9QCA0cAQ/x4D/w6tQfh/Byf84T5wX2AXzgQnVBPz6lcg+T/9YX9QL9AL6gJoDKWk0SOfVZQUHxctt8edwymzf9B+cG/OCBfXxwtvsA9C9CAAzwDH/YG/YD32gt9oH9gb9wNh+0R/aFCffYCEiAmJtDhps9JfOLpFXuzufwunjuIiBt2HRtQHU6yBUc/NKG75TxXdgxO+1hWRta2G8xsmqGv/MIQphYejCwc1U2tuNYNyL9gfyBPyBH+QECIZyl8iGcpfD6umB/ID/ID/ZAYCV9cCV9cCV9f+0G+wH/2g37Qb9oV+0G/2gf7QP/aB/tB/2g37Qb7Ab9oX9gMcP7QP9oJ/tA/2gv7Qb9oKABzu4RDsxYH+DlKNhX8Xzd3R7MUcCx2eWwAQX6aVVMrt90XvFuob/tsADk9fBdTrDDDfCcVxHi45fwbhC7M3sQcN5o7VT8Qno6zQbxGG1qUeygAvKAZ/yNasn1OrHdZsByOFPxixaxxWJehXEYuXKcvMFzUlxQ//2Q==',
    precincts:
        '/0//UQAvAAAAAAAYAAAAEgAAAAAAAAAAAAAAGAAAABIAAAAAAAAAAAADBwEBBwEBBwEB/1IADwEDAAEBAgAAAAERIjP/XAAKQEBISFBISFD/ZAAlAAFDcmVhdGVkIGJ5IE9wZW5KUEVHIHZlcnNpb24gMi41LjT/kAAKAAAAAAPxAAH/k9+AMAeBbfvM38HzhIPnCQPnBg2XfdYLf8EBEGrrwfOFg+cLA+cGHO7hEPcJxXEeMB3WZ8fUCg2cJs6vx9oLH2gsPtBQDZd9CLcLf8CJ8xBq7CK/x9oNH2g8PtAwHO7hEOzFCcVxHi45fx3WbMfUCgupdkkPgIDPtBQN86Tb4cHzhIfUCQPnCAZxR5UMAiHBCzxM8cHziIPnCwPnCBPsPEKB/g8fBuELsy8HI4U/34AwBNRWhUoPx9oLPwBYfaCgBnGDhL8MAiHBJws8TPGKx9oXH2g0PtBAE+w8QoH+DlKNhX8G4QuzN7EHI4U/z7QUA34FdV+AgM+0FA5e/NeHwfOEh9QLA+cIBOcDfww3eWhfDDK4B8Hzh4PnCwPnBhfN3dHEpt8HDeaO4xixZ9+AMATV2Kvaf8faCz8AWH2goATh3WUvDDd5aGIMMrich8faDR9oND7QMBfN3dHsxQcN5o7VTxixa9+AMAN58roF38HzggANAMD5AgAiGcpfx9QIDCRUvcPqBIPnCQPnCg3fPYMI94HGDP9JYh/B84WD5xED5wgcCx2eVxQ4X+fEJ6R/HFYl59+AMAwIRxbMV8/AFj7QWH2gwA3fPYEfCPfQrS8M/0nK1H/H2g0faFQ+0FAcCx2eWwAUOF/nxCejrNBvHFYl6FffgDAMYZ7Lms+gHQgLO4DPtBQHb6MHI8HzhIfUCwPnCABxij8P3+0nfwiPnr/B84iD5xED5wwQX6aVVMsCfxGG1qUeygA7EYuXKct//xgwEDDl82Yfx9oJH2gsPtBQAHGKTgFd+5Y/CI+enh/H2hUfaFw+0GAQX6aVVMrt90XvEYbWpR7KAC8oBn8Ri5cpy8zPtBQMUy0ow6AdCAs7gM+0FAtU61hXw+oEg+cJA+cICfTNHQI4TjMCiC7PwfOHg+cRA+cIFuob/qYebxGIL8vI1qzPFzUlxN+AMAbyDCEVf8/AFj7QaH2goAn3g06jAjhLA2N/AohJOX/H2g0faFQ+0FAW6hv+2wARiC/LyNasn1OrFzUlxQ/PtBQNSW2Un8HzgoB0IA0ACzvA+QIAIhnKX8fUBAJ7wfODDDUPwfOCgPhCAA5PAlfPtBAL4qp/x9oGDDUzx9oHA+QGDk9fCQ/v34AYCBdsgKB8gMAJD+/PtAwLeuPB84ICZMHzgoD4QgAF1AJX34AYBqTex9oGAnNXx9oHA+QGBdTrCQ/v34AYBebPgKB8gMAJD+/PtAwLXEHB84IFksHzg4D4QgAML7MCV9+AGAW3CsfaBgbdh8faBwPkBgww3wkP78+0DAcG38HzggtvwPkBQPkBgA+rCQ/v/9k=',
    lossy: '/0//UQAvAAAAAAAYAAAAEgAAAAAAAAAAAAAAGAAAABIAAAAAAAAAAAADBwEBBwEBBwEB/1IADAAEAAEAAwQEAAD/XAAXQmc4Z1BnUGdoUAVQBVBHV9NX01di/2QAJQABQ3JlYXRlZCBieSBPcGVuSlBFRyB2ZXJzaW9uIDIuNS40/5AACgAAAAAB3QAB/5PH7BwJRooUk5XnHzXeksv/f8H4BIAVkRCXOKxr0h/B9QYALF+IpEYfUJKK/f9/wHyBwEsltTMfL5PH7BoFalLg7MQUKd4NyVu7oD6gUAB9aHF7oHzhwADSEw5ZJEugPkFghAOZMQklMc9pgDHH7BoFjcQOUSYqt/VrfmCfx+wbH7BMfsEgEGek90SCgYrAEDAI7ww8zYHT2/MwQRBP1Fj6WVPQJ8fgRR+A7D7RgBfcCwwc+Dpf7HMl8F0QRDz5x7o8HnNrYwxaZJPWw4I3oj8NtkLDovUXnin/SL2EQC2QtS71aCO3eOgTuTbDfxXxalVOC+x7FBA/8h1aYlHVPGBzr6zlY8PtQofalQ+02BztuvpVL17bO0T3MtwXGdAYdbjTt9h7/Da1/Ty+W3GgCmh6oMa181HuUVpYc+zST6FUO4LDzCwFD1KSEMYW0YAlnwnFfu36bpBaV/FExXqOyjP1z1qRXOchsSS6PN9staXCRN9d1wVsUKE5nbJgFupxc6o7xKDIn8uiCAxU+Xzgf+/EpJLu/GSIP6syHcEdiKJINLE5Ty3PI5Z2dUdEfDSZgMw39m/o2yjOPZ//IE5nmtqBzjyChXU1tvuNeIAqYYl8/9k=',
};

const gradient = (width: number, height: number) =>
    [0, 1, 2].map((c) => Array.from({ length: width * height }, (_, i) => (c === 0 ? (i % width) * 5 : c === 1 ? Math.floor(i / width) * 7 : (i * 31) % 97) & 255));

describe('JPEG 2000 codestreams', () => {
    it('decodes the standard’s worked example', () => {
        expect(Array.from(samplesOf(EXAMPLE)[0].samples)).toEqual([101, 103, 104, 105, 96, 97, 96, 102, 109]);
        const r = read(EXAMPLE);
        expect(r.warnings).toEqual([]);
        expect(find(r.fields, 'Packet 0')).toMatchObject({ length: 9, value: 'Resolution 0, layer 0, component 0' });
        expect(find(r.fields, 'Packet 1')!.children!.map((f) => f.length)).toEqual([4, 3]);
    });
    it.each(Object.entries(OPENJPEG))('decodes what OpenJPEG makes: %s', (name, data) => {
        const planes = samplesOf(from(data));
        const off = PICTURE.flatMap((rgb, i) => rgb.map((v, c) => Math.abs(planes[c].samples[i] - v)));
        // OpenJPEG's own decoder is off by as much on the lossy one.
        expect(Math.max(...off)).toBeLessThanOrEqual(name === 'lossy' ? 1 : 0);
        expect(read(from(data)).warnings).toEqual([]);
    });
    it('gives back what a plain encoder takes, whatever the size', () => {
        for (const [width, height, levels] of [
            [1, 1, 0],
            [7, 5, 2],
            [64, 64, 0],
            [61, 47, 3],
        ]) {
            const components = gradient(width, height);
            expect(samplesOf(encodeCodestream(width, height, components, levels)).map((p) => Array.from(p.samples))).toEqual(components);
            expect(Array.from(samplesOf(encodeCodestream(width, height, [components[2]], levels))[0].samples)).toEqual(components[2]);
        }
    });
    it('draws at a smaller size when the whole is too much', () => {
        const d = encodeCodestream(64, 48, [Array.from({ length: 64 * 48 }, () => 77)], 3);
        const [p] = samplesOf(d, 1000);
        expect([p.width, p.height]).toEqual([32, 24]);
        expect(p.samples.every((v) => v === 77)).toBe(true);
    });
    it('marks every byte, one part after another', () => {
        for (const d of [EXAMPLE, from(OPENJPEG.tiles), from(OPENJPEG.layers)]) {
            const { fields } = read(d);
            let end = 0;
            for (const f of fields) {
                expect(f.offset).toBe(end);
                end += f.length;
            }
            expect(end).toBe(d.length);
        }
    });
});

describe('damaged codestreams', () => {
    const whole = encodeCodestream(20, 10, [gradient(20, 10)[2]], 1);
    const warningsOf = (d: Uint8Array) => read(d).warnings!.join('\n');
    const [size, style, steps, tile] = [0x51, 0x52, 0x5c, 0x90].map((code) => at(whole, code));

    it('refuses what has no picture size, or one that can’t be', () => {
        expect(() => read(whole.subarray(0, 20))).toThrow(/header/);
        expect(() => read(changed(whole, size + 6, ...be32(0)))).toThrow(/ends at 0, 10, before it starts/);
        expect(() => read(changed(whole, size + 22, ...be32(0)))).toThrow('The picture’s tiles have no size.');
        expect(() => read(changed(whole, size + 41, 0))).toThrow('has a sample every 0 points');
    });
    it('says why it can’t be drawn', () => {
        expect(warningsOf(changed(whole, style + 1, 0x64))).toContain('There’s no coding style (COD) in its main header.');
        expect(warningsOf(changed(whole, steps + 1, 0x64))).toContain('There’s no quantization (QCD) in its main header.');
        expect(warningsOf(changed(whole, style + 13, 9))).toContain('wavelet transform 9');
        expect(warningsOf(changed(whole, size + 6, ...be32(1 << 30), ...be32(1 << 30), 0, 0, 0, 0, 0, 0, 0, 0, ...be32(1 << 30), ...be32(1 << 30)))).toContain('more than the app will draw');
    });
    it('draws what’s there of a file cut short, and says so', () => {
        const r = read(whole.subarray(0, -30));
        expect(r.warnings!.join('\n')).toMatch(/says it takes .* but only .* are left/);
        expect(r.warnings!.join('\n')).toContain('no end marker');
        expect(r.warnings!.join('\n')).toContain('Its data ends before the last packet');
        expect(picture(r.preview).width).toBe(20);
    });
    it('says when a tile isn’t the picture’s, or isn’t there', () => {
        expect(warningsOf(changed(whole, tile + 4, 0, 7))).toContain('None of its tiles are there');
        expect(warningsOf(changed(whole, size + 22, ...be32(10)))).toContain('1 of its 2 tiles isn’t there.');
    });
    it('checks the list of tile parts’ lengths against their own', () => {
        const listed = (length: number) => Uint8Array.from([...whole.subarray(0, tile), 0xff, 0x55, 0, 8, 0, 0x40, ...be32(length), ...whole.subarray(tile)]);
        expect(read(listed(whole.length - tile - 2)).warnings).toEqual([]);
        expect(warningsOf(listed(9))).toMatch(/\(TLM\) says part 1 takes 9 bytes, but it says itself it takes/);
    });
    it('keeps a segment’s fields inside it when it’s shorter than they are', () => {
        const short = Uint8Array.from([...whole.subarray(0, style + 2), 0, 6, ...whole.subarray(style + 4, style + 8), ...whole.subarray(style + 14)]);
        const segment = find(read(short).fields, 'Coding style')!;
        expect(segment.length).toBe(8);
        for (const f of segment.children!) expect(f.offset + f.length).toBeLessThanOrEqual(segment.offset + segment.length);
    });
    it('leaves what follows the end for the checks every file gets', () => {
        expect(read(Uint8Array.from([...whole, 1, 2, 3])).end).toBe(whole.length);
    });
});

describe('high-throughput pictures', () => {
    const encode = (fast: Fast, width = 61, height = 47) => encodeCodestream(width, height, gradient(width, height), 3, '', fast);
    const off = (d: Uint8Array, width = 61, height = 47) => {
        const want = gradient(width, height);
        return samplesOf(d).reduce((most, p, c) => p.samples.reduce((a, v, i) => Math.max(a, Math.abs(v - want[c][i])), most), 0);
    };

    // OpenJPEG 2.5 decodes each of these to the same, but for those with empty passes and mixed blocks, which it doesn't take.
    it.each([
        ['one pass', {}],
        ['empty passes first', { empty: 2 }],
        ['mixed with blocks coded the original way', { mixed: true }],
        ['both', { mixed: true, empty: 1 }],
    ] as [string, Fast][])('loses nothing: %s', (_, fast) => {
        const d = encode(fast);
        expect(read(d).warnings).toEqual([]);
        expect(off(d)).toBe(0);
    });
    it('comes close with the lowest bit left to the later passes', () => {
        for (const causal of [false, true]) {
            const d = encode({ passes: 3, causal });
            expect(read(d).warnings).toEqual([]);
            expect(off(d)).toBeLessThanOrEqual(8);
            expect(off(d)).toBeGreaterThan(0);
        }
    });
    it('explains what a reader has to be ready for', () => {
        const r = read(encode({ mixed: true }));
        expect(Object.fromEntries(r.summary!)).toMatchObject({ Blocks: 'High throughput (HTJ2K) and the original way, mixed' });
        expect(find(r.fields, 'Largest numbers')).toMatchObject({ value: '12 bits', term: 'MAGB' });
        expect(find(r.fields, 'Which blocks are fast')!.value).toBe('Any of them');
        const plain = encode({});
        const cod = at(plain, 0x52);
        // Profile 1's number is 2, kept as one more.
        const profile = Uint8Array.from([...plain.subarray(0, cod), 0xff, 0x59, 0, 4, 0, 3, ...plain.subarray(cod)]);
        expect(read(profile).warnings).toEqual([]);
        expect(find(read(profile).fields, 'Corresponding profile')!.value).toBe('Profile 1');
    });
    it('says when the header doesn’t say so, or blocks are damaged', () => {
        const d = encode({});
        const warnings = (x: Uint8Array) => read(x).warnings!.join('\n');
        expect(warnings(changed(d, at(d, 0x50) + 5, 0))).toContain('no extended capabilities segment (CAP) says so');
        const original = encodeCodestream(20, 10, [gradient(20, 10)[2]], 1);
        const cod = at(original, 0x52);
        const style = [0xff, 0x53, 0, 9, 0, 0, 1, 4, 4, 0x40, 1];
        const capable = Uint8Array.from([...original.subarray(0, cod), 0xff, 0x50, 0, 8, 0, 2, 0, 0, 0, 4, ...original.subarray(cod, cod + 14), ...style, ...original.subarray(cod + 14)]);
        expect(warnings(capable)).toContain('say all its blocks are coded with high throughput, but its coding style says some aren’t');
        // The last bytes of its data, which say how long the last block's parts are.
        expect(warnings(changed(d, d.length - 4, 0, 0))).toContain('One of its code-blocks is damaged');
    });
    it('draws what’s there of one cut short', () => {
        const r = read(encode({}).subarray(0, -400));
        expect(r.warnings!.join('\n')).toContain('Its data ends before the last packet');
        expect(r.warnings!.join('\n')).not.toContain('damaged');
        expect(picture(r.preview).width).toBe(61);
    });
});

describe('JP2 files', () => {
    const [red, green, blue] = gradient(16, 12);
    const rgb = encodeCodestream(16, 12, [red, green, blue], 1, 'Made by hand');
    const gray = encodeCodestream(16, 12, [blue], 1);
    const index = encodeCodestream(2, 1, [[0, 1]], 0);
    const file = (...boxes: ArrayLike<number>[]) => Uint8Array.from([SIGNATURE_BOX, FILE_TYPE_BOX, ...boxes].flatMap((b) => Array.from(b)));
    const warningsOf = (d: Uint8Array) => read(d).warnings!.join('\n');

    it('reads the boxes and draws the picture in its colors', () => {
        const d = jp2(rgb, 16, 12, 3, 16, box('res ', box('resc', [0x0b, 0x8a, 0, 100, 0x0b, 0x8a, 0, 100, 2, 2])));
        expect(detect(d, 'a.jp2').id).toBe('jpeg2000');
        const r = read(d);
        expect(r.warnings).toEqual([]);
        expect(r.end).toBe(d.length);
        const summary = Object.fromEntries(r.summary!);
        expect(summary).toMatchObject({ File: 'JP2 (Part 1)', Size: '16 × 12', Color: 'sRGB', Resolution: '75.03 points per inch', Comment: 'Made by hand' });
        const p = picture(r.preview);
        expect(Array.from(p.rgba.subarray(17 * 4, 18 * 4))).toEqual([red[17], green[17], blue[17], 255]);
        expect(r.entries!.map((e) => e.label)).toEqual(['codestream.j2c']);
        expect(Array.from(r.entries![0].data!)).toEqual(Array.from(rgb));
    });
    it('draws through a palette, with its channels put in order', () => {
        const palette = box('pclr', [0, 2, 3, 7, 7, 7, 10, 20, 30, 40, 50, 60]);
        const map = box('cmap', [0, 0, 1, 0, 0, 0, 1, 1, 0, 0, 1, 2]);
        const shown = (d: Uint8Array) => Array.from(picture(read(d).preview).rgba);
        expect(shown(jp2(index, 2, 1, 1, 16, [...palette, ...map]))).toEqual([10, 20, 30, 255, 40, 50, 60, 255]);
        // Blue, green, red.
        const swapped = box('cdef', [0, 3, 0, 0, 0, 0, 0, 3, 0, 1, 0, 0, 0, 2, 0, 2, 0, 0, 0, 1]);
        expect(shown(jp2(index, 2, 1, 1, 16, [...palette, ...map, ...swapped]))).toEqual([30, 20, 10, 255, 60, 50, 40, 255]);
        expect(warningsOf(jp2(index, 2, 1, 1, 16, palette))).toContain('There’s a palette, but no box (cmap)');
        expect(warningsOf(jp2(index, 2, 1, 1, 16, box('pclr', [0, 9, 3, 7, 7, 7, 1, 2, 3])))).toContain('which its box has no room for');
    });
    it('takes a channel for how opaque it is, though OpenJPEG calls gray the whole picture’s', () => {
        const two = encodeCodestream(
            2,
            1,
            [
                [200, 100],
                [255, 128],
            ],
            0
        );
        const r = read(jp2(two, 2, 1, 2, 17, box('cdef', [0, 2, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0])));
        expect(r.warnings).toEqual([]);
        expect(Array.from(picture(r.preview).rgba)).toEqual([200, 200, 200, 255, 100, 100, 100, 128]);
    });
    it('applies an ICC profile made of curves and colors, and says when one isn’t applied', () => {
        const color = encodeCodestream(1, 1, [[200], [50], [20]], 0);
        const withProfile = (profile: Uint8Array) => read(file(box('jp2h', sizeBox(1, 1, 3), box('colr', [2, 0, 0], profile)), box('jp2c', color)));
        const r = withProfile(APPLE_RGB);
        // As LittleCMS has it.
        expect(Array.from(picture(r.preview).rgba)).toEqual([216, 73, 29, 255]);
        expect(Object.fromEntries(r.summary!).Color).toBe('ICC profile for RGB');
        const tables = withProfile(iccFile('RGB ', {}, 'Lab '));
        expect(Array.from(picture(tables.preview).rgba)).toEqual([200, 50, 20, 255]);
        expect(Object.fromEntries(tables.summary!).Color).toBe('ICC profile for RGB (not applied, so its colors are close, not exact)');
    });
    it('reads JPH’s own ways of giving colors', () => {
        const color = encodeCodestream(1, 1, [[81], [90], [240]], 0);
        const jph = (boxes: number[], n = 3) => read(file(box('jp2h', sizeBox(1, 1, n), boxes), box('jp2c', color)));
        const video = (matrix: number, full: number) => jph(box('colr', [5, 0, 0, 0, 1, 0, 1, 0, matrix, full]));
        // Red in BT.601's video range: R'G'B' 255, 0, 0 is 81, 90, 240.
        const red = picture(video(6, 0).preview).rgba;
        expect([red[0], red[1], red[2]].map((v) => Math.round(v / 4))).toEqual([64, 0, 0]);
        expect(Array.from(picture(video(0, 128).preview).rgba)).toEqual([81, 90, 240, 255]);
        expect(video(0, 128).warnings).toEqual([]);
        expect(find(video(6, 0).fields, 'Matrix')!.value).toBe('BT.601, 525 lines (NTSC)');
        expect(video(8, 128).warnings!.join()).toContain('isn’t one drawn here');
        const own = jph(box('cdef', [0, 3, 0, 0, 0, 3, 0x47, 0x6c, 0, 1, 0, 3, 0x52, 0x6c, 0, 2, 0, 1, 0, 0]));
        expect(Array.from(picture(own.preview).rgba)).toEqual([81, 81, 81, 240]);
        expect(own.warnings!.join()).toContain('known only to the program that made it');
    });
    it('offers XML and extra data', () => {
        const xmp = box('uuid', hex('BE7ACFCB97A942E89C71999491E3AFAC'), new TextEncoder().encode('<x:xmpmeta/>'));
        const r = read(file(box('jp2h', sizeBox(16, 12, 1), colorBox(17)), box('xml ', new TextEncoder().encode('<a/>')), xmp, box('jp2c', gray)));
        expect(r.warnings).toEqual([]);
        expect(r.preview).toMatchObject({ kind: 'stack', items: [{ title: 'Picture' }, { title: 'XML', preview: { text: '<a/>' } }, { title: 'XMP', preview: { text: '<x:xmpmeta/>' } }] });
    });
    it('says when the header and the picture disagree', () => {
        const header = (...more: number[][]) => warningsOf(file(box('jp2h', ...more), box('jp2c', gray)));
        expect(header(sizeBox(99, 12, 1), colorBox(17))).toBe('The file’s header says the picture is 99 × 12, but the codestream is 16 × 12.');
        expect(header(sizeBox(16, 12, 3), colorBox(17))).toBe('The file’s header says there are 3 components, but the codestream has 1.');
        expect(header(changed(Uint8Array.from(sizeBox(16, 12, 1)), 18, 15) as unknown as number[], colorBox(17))).toBe(
            'The file’s header says component 0 has 16 bits, but the codestream has 8 bits.'
        );
        expect(header(changed(Uint8Array.from(sizeBox(16, 12, 1)), 18, 255) as unknown as number[], colorBox(17))).toContain('no box (bpcc)');
        expect(header(changed(Uint8Array.from(sizeBox(16, 12, 1)), 19, 3) as unknown as number[], colorBox(17))).toBe('The file’s header says its compression is 3; JPEG 2000 is 7.');
        expect(header(colorBox(17))).toBe('The header has no picture size box (ihdr).');
        expect(header(sizeBox(16, 12, 1))).toContain('Nothing says what the picture’s colors are');
        expect(header(sizeBox(16, 12, 1), colorBox(16))).toContain('Its color space needs 3 channels, and it has 1: it’s drawn as gray.');
        expect(header(sizeBox(16, 12, 1), colorBox(99))).toContain('Its color space isn’t one drawn here: it’s drawn as gray.');
    });
    it('says when boxes are missing, out of order, or run on', () => {
        const header = box('jp2h', sizeBox(16, 12, 1), colorBox(17));
        expect(warningsOf(file(header))).toBe('There’s no codestream box (jp2c), so no picture.');
        expect(warningsOf(file(box('jp2c', gray)))).toBe('There’s no header box (jp2h), which says what the colors are.');
        expect(warningsOf(file(box('jp2c', gray), header))).toBe('The header box (jp2h) comes after the picture, and should come before.');
        expect(warningsOf(Uint8Array.from([...SIGNATURE_BOX, ...header, ...FILE_TYPE_BOX, ...box('jp2c', gray)]))).toBe('The second box should say the file’s type (ftyp).');
        expect(warningsOf(file(header, box('jp2c', gray, [1, 2, 3])))).toBe('3 bytes after the codestream’s end are in its box but aren’t part of it.');
        expect(warningsOf(file(header, box('jp2c', gray), [0, 0, 1, 0, ...Array.from('free', (c) => c.charCodeAt(0))]))).toBe(
            'The “free” box at byte 411 says it runs past the end of the file.'.replace('411', String(file(header, box('jp2c', gray)).length))
        );
        expect(warningsOf(file(box('jp2h', sizeBox(16, 12, 1), colorBox(17), [1, 2, 3]), box('jp2c', gray)))).toMatch(/^The header box \(jp2h\) has 3 bytes at byte \d+ that aren’t a box\.$/);
        expect(warningsOf(file(header, box('jp2c', [0xff, 0x4f, 1, 2])))).toMatch(/^The codestream at byte \d+ can’t be read/);
    });
});
