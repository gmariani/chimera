import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { Field, Parsed } from '../../core/types';
import { mp3Tagged } from '../../testing/samples';
import { detect } from '../index';
import { mpegCrc } from './frame';
import mp3 from './index';
import { lameCrc } from './xing';

const parse = (data: Uint8Array) => mp3.parse(data, { name: 'sound.mp3', names: [] }) as Parsed;
const fromBase64 = (s: string) => Uint8Array.from(Buffer.from(s, 'base64'));
const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
const be = (v: number, count: number) => Array.from({ length: count }, (_, i) => (v >>> (8 * (count - 1 - i))) & 255);
const syncsafe = (v: number) => [(v >> 21) & 127, (v >> 14) & 127, (v >> 7) & 127, v & 127];
const summary = (r: Parsed) => Object.fromEntries(r.summary ?? []);

/** The field at a path of names, each a child of the one before. */
function find(fields: Field[], ...path: string[]): Field {
    let f: Field | undefined;
    for (const name of path) {
        f = fields.find((c) => c.name === name);
        if (!f) throw new Error(`No field ${name} in ${fields.map((c) => c.name).join(', ')}`);
        fields = f.children ?? [];
    }
    return f!;
}

/**
 * 0.25 seconds of a 440 Hz tone, made by FFmpeg 6.1 (`ffmpeg -f lavfi -i sine=f=440:d=0.25:r=8000 -c:a libmp3lame
 * -b:a 8k -id3v2_version 0 -write_id3v1 0`): MPEG-2.5 layer III, 8,000 Hz, one channel. A 216-byte frame with FFmpeg's
 * Info header and LAME tag, then six 72-byte frames at 8 kbit/s. ffprobe gives 8,000 Hz, 1 channel, 8 kbit/s and
 * 0.432 s (6 × 576 samples); mutagen 1.46 reads it the same.
 */
const TONE = fromBase64(
    '/+M4wAAAAAAAAAAAAEluZm8AAAAPAAAABgAAAogAcXFxcXFxcXFxcXFxcXFxcY6Ojo6Ojo6Ojo6Ojo6Ojo6OqqqqqqqqqqqqqqqqqqqqqsfHx8fHx8fHx8fHx8fHx8fH4+Pj4+Pj4+Pj4+Pj4+Pj4+P/////////////////////AAAAAExhdmM2MC4zMQAAAAAAAAAAAAAAACQDcAAAAAAAAAKIGe4WUQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/+MYxAAK8AbVuUEAAv9HcNtgBg+D4PvUCAIHIPg+fxOD4PoggcRB8H34IOu/wxwG/SGOXfznT7ulJoc4WcQ3/GVEJRyhC3+D/+MYxA8QmUKQAZRQAG8H6ge5ABlxEnAPiYDmR1gd6mHvgGgCQCorCKC6//IR6KpEPh8ab//5CgNCUJA1/4lOg0r//////////+MYxAcOaKY8Ad4AAP/////40iEYA4ASSQXAKMCsF4wfwajCHFKMQulwxvhNjDbBaMD0D4FAXiEAMDAKoSW07f///////////+MYxAgPGKY0AV4AAP//7/sAMAAA4iARMAsBEwJAJBEDOYcIkpiylCm27J+amAaAsBUYAoH5gdgGgEBsaAXqqqYK/WF6WxqZ/+MYxAYOCQKgAZk4AIj///fwuyh/4s7v739ufDcW/dIRkG2shX+vxqe+BYColA+KjQ1l7/2JAqI0f8DCyQCK1aRNaqhZ8lUK/+MYxAgL6LWwAckYARxZE0mh2LOSalKyIVCqZCGSWiIhJUOLImrQlTYT8grEFhO//6C8G4pMQU1FMy4xMDCqqqqqqqqqqqqq'
);
const LAME_AT = 133;

/**
 * Tags mutagen 1.46 wrote before TONE (ID3(); add TIT2, TPE1, TRCK, TCON, COMM, TXXX, APIC and TYER or TDRC; save with
 * v2_version 3 or 4 and 16 bytes of padding). Read back, mutagen gives TIT2 "Tune ♪", TPE1 "Somebody", TRCK "3/12",
 * TCON "Rock", COMM "Made for a test", TXXX:MOOD "calm" and the year 1999.
 */
const TAG_23 = fromBase64(
    'SUQzAwAAAAABQlRJVDIAAAARAAAB//5UAHUAbgBlACAAaiYAAFRQRTEAAAAKAAAAU29tZWJvZHkAVFJDSwAAAAYAAAAzLzEyAFRDT04AAAAGAAAAKDE3KQBUWUVSAAAABgAAADE5OTkAVFhYWAAAAAsAAABNT09EAGNhbG0AQVBJQwAAABUAAABpbWFnZS9wbmcAAwCJUE5HDQoaCkNPTU0AAAAVAAAAZW5nAE1hZGUgZm9yIGEgdGVzdAAAAAAAAAAAAAAAAAAAAAAA'
);
const TAG_24 = fromBase64(
    'SUQzBAAAAAABOVRJVDIAAAAKAAADVHVuZSDimaoAVFBFMQAAAAoAAABTb21lYm9keQBUUkNLAAAABgAAADMvMTIAVERSQwAAAAYAAAAxOTk5AFRDT04AAAAEAAAAMTcAVFhYWAAAAAsAAABNT09EAGNhbG0AQVBJQwAAABUAAABpbWFnZS9wbmcAAwCJUE5HDQoaCkNPTU0AAAAVAAAAZW5nAE1hZGUgZm9yIGEgdGVzdAAAAAAAAAAAAAAAAAAAAAAA'
);

/** TONE's six frames of sound with their protection bit set and a CRC in each, which FFmpeg 6.1 accepts with `-err_detect crccheck` (each frame's last two bytes dropped to make room). */
const PROTECTED = fromBase64(
    '/+IYxIuIAArwBtW5QQAC/0dw22AGD4Pg+9QIAgcg+D5/E4Pg+iCBxEHwffgg67/DHAb9IY5d/OdPu6UmhzhZxDf8ZUQlHKEL/+IYxBWADxCZQpABlFAAbwfqB7kAGXEScA+JgOZHWB3qYe+AaAJAKisIoLr/8hHoqkQ+Hxpv//kKA0JQkDX/iU6DSv///////+IYxAyUBw5opjwB3gAA//////jSIRgDgBJJBcAowKwXjB/BqMIcUoxC6XDG+E2MNsFowPQPgUBeIQAwMAqhJbTt/////////+IYxMJxCA8YpjQBXgAA///v+wAwAADiIBEwCwETAkAkEQM5hwiSmLKUKbbsn5qYBoCwFRgCgfmB2AaAQGxoBeqqpgr9YXpb/+IYxKGHBg4JAqABmTgAiP//9/C7KH/izu/vf258Nxb90hGQbayFf6/Gp74FgKiUD4qNDWXv/YkCojR/wMLJAIrVpE1qqFny/+IYxBOxCAvotbAByRgBHFkTSaHYs5JqUrIhUKpkIZJaIiElQ4siatCVNhPyCsQWE7//oLwbikxBTUUzLjEwMKqqqqqqqqqq'
);

/** TONE with the bytes at `at` replaced. */
function patched(at: number, bytes: number[], data: Uint8Array = TONE): Uint8Array {
    const out = data.slice();
    out.set(bytes, at);
    return out;
}

/** TONE with its LAME tag's CRC made right again after a change, as FFmpeg makes it (its frame is longer than 190 bytes, so both ways agree). */
function recrc(data: Uint8Array): Uint8Array {
    const out = data.slice();
    out[LAME_AT + 34] = out[LAME_AT + 35] = 0;
    const crc = lameCrc(out, 0, 190);
    out.set(be(crc, 2), LAME_AT + 34);
    return out;
}

const tag = (major: number, body: number[], flags = 0) => Uint8Array.from([...ascii('ID3'), major, 0, flags, ...syncsafe(body.length), ...body]);
const frame22 = (id: string, contents: number[]) => [...ascii(id), ...be(contents.length, 3), ...contents];
const frame23 = (id: string, contents: number[], flags = 0) => [...ascii(id), ...be(contents.length, 4), ...be(flags, 2), ...contents];
const frame24 = (id: string, contents: number[], flags = 0) => [...ascii(id), ...syncsafe(contents.length), ...be(flags, 2), ...contents];
const join = (...parts: ArrayLike<number>[]) => Uint8Array.from(parts.flatMap((p) => Array.from(p)));

describe('MPEG audio frames', () => {
    it('checks its CRCs as the CRC catalogue gives them', () => {
        // The check value of each is its CRC of "123456789" (Greg Cook's catalogue of parametrised CRC algorithms):
        // CRC-16/CMS for the frames' CRC (polynomial 8005 from FFFF), CRC-16/ARC for LAME's.
        const digits = Uint8Array.from(ascii('123456789'));
        expect(mpegCrc(digits, 0, 9).toString(16)).toBe('aee7');
        expect(lameCrc(digits, 0, 9).toString(16)).toBe('bb3d');
    });

    it('reads FFmpeg’s file as ffprobe and mutagen do', () => {
        expect(detect(TONE, 'sound.mp3').id).toBe('mp3');
        const r = parse(TONE);
        expect(r.warnings).toEqual([]);
        expect(r.fields.reduce((n, f) => n + f.length, 0)).toBe(TONE.length);
        // 6 frames × 576 samples less 576 and 880 of FFmpeg's silence: the 2,000 samples of 0.25 s at 8,000 Hz.
        expect(summary(r)).toMatchObject({ Length: '0:00.250 (1,456 samples of the encoder’s silence left out)', 'Sample rate': '8,000 Hz', Channels: 'Single channel', Encoder: 'Lavc60.31' });
        expect(find(r.fields, 'Frames').value).toBe('7 frames');
        const header = find(r.fields, 'Frames', 'Frame 2', 'Header');
        expect(header.children!.map((f) => [f.name, f.value])).toEqual([
            ['Frame sync', '11 bits set'],
            ['Version', 'MPEG-2.5 (Fraunhofer’s extension, not in the standards)'],
            ['Layer', 'Layer III'],
            ['CRC', 'No'],
            ['Bit rate', '8 kbit/s'],
            ['Sample rate', '8,000 Hz'],
            ['Padding', 'No'],
            ['Private', 'No'],
            ['Channel mode', 'Single channel'],
            ['Mode extension', 'Not used (only joint stereo has one)'],
            ['Copyright', 'No'],
            ['Original', 'Original'],
            ['Emphasis', 'None'],
        ]);
    });

    it('reads Xing’s header and LAME’s tag', () => {
        const frame = find(parse(TONE).fields, 'Frames', 'Frame 1');
        expect(frame.value).toBe('Info header, 216 bytes');
        expect(find(frame.children!, 'Info header', 'Frames').value).toBe('6');
        expect(find(frame.children!, 'Info header', 'Bytes').value).toBe('648 bytes');
        const lame = find(frame.children!, 'LAME tag');
        expect(lame.offset).toBe(LAME_AT);
        expect(find([lame], 'LAME tag', 'Encoder delay and padding').value).toBe('576 samples at the start, 880 at the end');
        expect(find([lame], 'LAME tag', 'Music length').value).toBe('648 bytes');
        // FFmpeg's way: 190 bytes with the field itself still zero.
        expect(find([lame], 'LAME tag', 'Tag CRC').value).toBe('1651 (right)');
    });

    it('takes the frames’ CRCs FFmpeg accepts, and says when one is wrong', () => {
        const r = parse(PROTECTED);
        expect(r.warnings).toEqual([]);
        expect(find(r.fields, 'Frames', 'Frame 1', 'CRC').value).toBe('8B88');
        expect(parse(patched(77, [PROTECTED[77] ^ 1], PROTECTED)).warnings).toEqual(['1 frame’s CRC doesn’t match its header and side information, the first frame 2: it was damaged.']);
    });

    it('refuses bytes with no frames', () => {
        expect(() => parse(new Uint8Array(1000))).toThrow('No MPEG audio frames.');
    });

    it('says what comes before the first frame and after the last', () => {
        expect(parse(join(new Uint8Array(5), TONE)).warnings).toEqual(['5 bytes of zeros come before the first frame, and aren’t part of the sound.']);
        const r = parse(join(TONE, [1]));
        expect(r.warnings).toEqual(['1 byte after the last frame isn’t part of the sound.']);
        expect(r.fields.at(-1)!.name).toBe('Not a frame');
    });

    it('says when bytes come between frames', () => {
        const r = parse(join(TONE.subarray(0, 360), ascii('junk'), TONE.subarray(360)));
        expect(r.warnings).toContain('1 stretch of bytes between frames isn’t part of the sound, the first at byte 360: the file was damaged, or joined from pieces.');
    });

    it('says when the last frame is cut short', () => {
        expect(parse(TONE.subarray(0, TONE.length - 10)).warnings).toContain('The last frame is cut short: it has 62 bytes of the 72 bytes its header gives it.');
    });

    it('says when a frame’s audio data starts before the stream does', () => {
        // Frame 3's starts 15 bytes back, in frame 2, which is gone.
        expect(parse(TONE.subarray(288)).warnings).toEqual([
            '1 frame’s audio data starts further back than the frames before it hold, the first frame 1: the sound was cut from a longer stream there, and that frame can’t be decoded whole.',
        ]);
    });

    it('checks Xing’s count of frames against the frames', () => {
        expect(parse(recrc(patched(21, be(9, 4)))).warnings).toEqual(['The Info header says the sound has 9 frames, but 6 follow it.']);
    });

    it('checks LAME’s music length and CRCs', () => {
        expect(parse(recrc(patched(LAME_AT + 28, be(700, 4)))).warnings).toEqual(['LAME’s tag says the sound takes 700 bytes, but its frames take 648 bytes.']);
        expect(parse(recrc(patched(LAME_AT + 32, [0x12, 0x34]))).warnings).toEqual([
            `LAME’s tag gives a CRC of 1234 for the sound, but its frames give 19EE: the sound was changed after it was encoded.`,
        ]);
        expect(parse(patched(LAME_AT + 10, [0x50])).warnings).toEqual([
            'LAME’s tag gives a CRC of 1651 for the first frame, but the frame’s bytes give F690: the tag or the frame was changed after encoding.',
        ]);
        expect(parse(recrc(patched(LAME_AT + 9, [0x10]))).warnings).toEqual(['LAME’s tag is revision 1; only revision 0 is defined, so the rest may be read wrong.']);
    });

    it('takes the quirks of real encoders quietly', () => {
        // LAME 3.9x's music length 128 bytes short, when Xing's byte count covers the frames.
        expect(parse(recrc(patched(LAME_AT + 28, be(648 - 128, 4)))).warnings).toEqual([]);
        // A music CRC of 0, not written.
        const unwritten = parse(recrc(patched(LAME_AT + 32, [0, 0])));
        expect(unwritten.warnings).toEqual([]);
        expect(find(unwritten.fields, 'Frames', 'Frame 1', 'LAME tag', 'Music CRC').value).toBe('Not written');
        // The header frame's protection bit set, with no CRC after it.
        const noCrc = parse(recrc(patched(1, [0xe2])));
        expect(noCrc.warnings).toEqual([]);
        expect(find(noCrc.fields, 'Frames', 'Frame 1').children!.map((f) => f.name)).toEqual(['Header', 'Side information', 'Info header', 'LAME tag', 'Unused']);
        // LAME before 3.90: its version as text where the tag would be.
        const old = parse(patched(LAME_AT, [...ascii('LAME3.87 (beta 1, Feb'), ...new Array<number>(15).fill(0)]));
        expect(old.warnings).toEqual([]);
        expect(find(old.fields, 'Frames', 'Frame 1', 'Encoder').value).toBe('LAME3.87 (beta 1, Feb');
        expect(summary(old).Encoder).toBe('LAME3.87');
    });

    it('says when the header frame differs from the sound', () => {
        // MPEG-2 at 48 kbit/s and 16,000 Hz: 216 bytes, as MPEG-2.5's 24 kbit/s at 8,000 Hz.
        expect(parse(recrc(patched(0, [0xff, 0xf3, 0x68, 0xc0]))).warnings).toEqual([
            'The encoder’s header frame says MPEG-2 layer III at 16,000 Hz, but the sound is MPEG-2.5 layer III at 8,000 Hz: a player that takes the sound’s format from that header plays it wrong.',
        ]);
    });

    it('reads a VBRI header', () => {
        const vbri = [...ascii('VBRI'), 0, 1, 0, 0, 0, 75, ...be(648, 4), ...be(6, 4), 0, 1, 0, 1, 0, 2, 0, 6, ...be(432, 2)];
        const data = patched(4, [...new Array<number>(32).fill(0), ...vbri, ...new Array<number>(216 - 36 - vbri.length).fill(0)]);
        const r = parse(data);
        expect(r.warnings).toEqual([]);
        expect(find(r.fields, 'Frames', 'Frame 1', 'VBRI header').value).toBe('6 frames, 648 bytes');
        expect(parse(patched(36 + 14, be(5, 4), data)).warnings).toEqual(['The VBRI header says the sound has 5 frames, but 6 follow it.']);
    });
});

describe('ID3v2', () => {
    it('reads mutagen’s 2.3 and 2.4 tags as mutagen does', () => {
        for (const t of [TAG_23, TAG_24]) {
            const r = parse(join(t, TONE));
            expect(r.warnings).toEqual([]);
            expect(summary(r)).toMatchObject({ Title: 'Tune ♪', Artist: 'Somebody', Track: '3 of 12', Year: '1999', Genre: 'Rock' });
            const tagField = find(r.fields, 'ID3v2 tag');
            expect(tagField.length).toBe(t.length);
            expect(find(tagField.children!, 'User text').value).toBe('MOOD: calm');
            expect(find(tagField.children!, 'Comment').value).toBe('Made for a test');
            expect(find(tagField.children!, 'Padding').length).toBe(16);
            expect(r.entries?.map((e) => [e.label, e.size])).toEqual([['Front cover.png', 8]]);
        }
        expect(find(parse(join(TAG_23, TONE)).fields, 'ID3v2 tag', 'Title', 'Text encoding').value).toBe('UTF-16, with a byte order mark');
        expect(find(parse(join(TAG_24, TONE)).fields, 'ID3v2 tag', 'Title', 'Text encoding').value).toBe('UTF-8');
    });

    it('reads 2.2’s three-letter frames', () => {
        const r = parse(join(tag(2, [...frame22('TT2', [0, ...ascii('Old')]), ...frame22('TCO', [0, ...ascii('(17)')])]), TONE));
        expect(r.warnings).toEqual([]);
        expect(summary(r)).toMatchObject({ Title: 'Old', Genre: 'Rock' });
        expect(find(r.fields, 'ID3v2 tag', 'Title', 'Frame header', 'Size').value).toBe('4 bytes');
    });

    it('undoes 2.3’s unsynchronization, and marks the bytes as they are in the file', () => {
        // "ÿa" is FF 61, which unsynchronization writes FF 00 61; the frame's size is of the bytes before.
        const r = parse(join(tag(3, [...frame23('TIT2', [0, 0xff, 0x00, 0x61]).slice(0, 4), 0, 0, 0, 3, 0, 0, 0, 0xff, 0x00, 0x61], 0x80), TONE));
        expect(r.warnings).toEqual([]);
        expect(summary(r).Title).toBe('ÿa');
        const title = find(r.fields, 'ID3v2 tag', 'Title');
        expect([title.offset, title.length]).toEqual([10, 14]);
        expect(find(title.children!, 'Text').length).toBe(3);
    });

    it('undoes a 2.4 frame’s own unsynchronization, after its data length', () => {
        const r = parse(join(tag(4, frame24('TIT2', [...syncsafe(3), 0, 0xff, 0x00, 0x61], 0x0003)), TONE));
        expect(r.warnings).toEqual([]);
        expect(summary(r).Title).toBe('ÿa');
        expect(find(r.fields, 'ID3v2 tag', 'Title', 'Frame header', 'Data length').value).toBe('3');
    });

    it('reads iTunes’ 2.4 sizes, written as plain numbers', () => {
        const long = 'x'.repeat(199);
        const contents = [0, ...ascii(long)];
        const r = parse(join(tag(4, [...ascii('TIT2'), ...be(contents.length, 4), 0, 0, ...contents, ...frame24('TPE1', [0, ...ascii('Me')])]), TONE));
        expect(r.warnings).toEqual([]);
        expect(summary(r)).toMatchObject({ Title: long, Artist: 'Me' });
        expect(find(r.fields, 'ID3v2 tag', 'Title', 'Frame header', 'Size').note).toContain('iTunes');
    });

    it('decompresses a 2.3 frame', () => {
        const contents = [0, ...ascii('Squeezed title')];
        const packed = Array.from(deflateSync(Uint8Array.from(contents)));
        const r = parse(join(tag(3, frame23('TIT2', [...be(contents.length, 4), ...packed], 0x0080)), TONE));
        expect(r.warnings).toEqual([]);
        expect(summary(r).Title).toBe('Squeezed title');
    });

    it('steps over a 2.4 tag’s footer to the first frame', () => {
        const data = mp3Tagged(20);
        expect(detect(data, 'sound.mp3').id).toBe('mp3');
        const r = parse(data);
        expect(r.warnings).toEqual([]);
        const t = find(r.fields, 'ID3v2 tag');
        expect(t.length).toBe(10 + 20 + 10);
        expect(t.children!.map((f) => f.name)).toEqual(['Header', 'Padding', 'Footer']);
        expect(r.fields.reduce((n, f) => n + f.length, 0)).toBe(data.length);
    });

    it('says when the footer a tag promises isn’t there', () => {
        expect(parse(mp3Tagged(20, 'XYZ')).warnings).toContain(`The ID3v2 tag says it has a footer, but the 10 bytes after it don't start with "3DI".`);
    });

    it('says what breaks the specification', () => {
        const warns = (t: Uint8Array) => parse(join(t, TONE)).warnings;
        expect(warns(tag(3, [...frame23('TIT2', [0, 0x41]), 0, 0, 7]))).toEqual(['The ID3v2 tag’s padding, from byte 22, isn’t all zeros, as padding must be.']);
        expect(warns(tag(3, [...frame23('TIT2', [0, 0x41]), ...ascii('nope')]))).toEqual([
            'The ID3v2 tag has 4 bytes at byte 22 that aren’t a frame: a frame starts with a 4-character ID of capital letters and digits.',
        ]);
        expect(warns(tag(3, frame23('TIT2', [0, 0x41]).slice(0, 11)))).toEqual(['The ID3v2 tag’s TIT2 frame says it takes 2 bytes, more than the tag has left.']);
        expect(warns(tag(3, frame23('TIT2', [0, 0x41]), 0x10))).toEqual(['The ID3v2 tag sets flags version 2.3 doesn’t define (10).']);
        expect(warns(tag(3, frame23('TIT2', [0, 0x41], 0x0100)))).toEqual(['The ID3v2 tag’s TIT2 frame sets flags its version doesn’t define.']);
        expect(warns(tag(3, frame23('TIT2', [7, 0x41])))).toEqual(['The ID3v2 tag’s TIT2 frame gives text encoding 7, which version 2.3 doesn’t have: it’s read as ISO-8859-1.']);
        expect(warns(tag(5, [0, 0]))).toEqual(['The ID3v2 tag is version 2.5, which this doesn’t read: there are only 2.2, 2.3 and 2.4.']);
        expect(warns(tag(3, [...be(8, 4), 0, 0, 0, 0, 0, 0, 0, 0, ...frame23('TIT2', [0, 0x41])], 0x40))).toEqual(['The ID3v2.3 extended header says it’s 8 bytes long; it’s 6, or 10 with a CRC.']);
        expect(warns(tag(3, frame23('TIT2', [...be(9, 4), 1, 2, 3], 0x0080)))[0]).toMatch(/^The ID3v2 tag’s TIT2 frame couldn’t be decompressed: /);
        const short = tag(3, frame23('TIT2', [0, 0x41]));
        short[9] += 50;
        expect(parse(short).warnings).toEqual([
            'The ID3v2 tag says it takes 72 bytes, more than the file has.',
            'No frames of sound follow the ID3v2 tag: the file was cut short, or isn’t MPEG audio.',
        ]);
        expect(summary(parse(short)).Title).toBe('A');
        const topBit = tag(3, [...frame23('TIT2', [0, 0x41]), ...new Array<number>(128).fill(0)]);
        topBit[8] |= 0x80;
        expect(warns(topBit)[0]).toBe('The ID3v2 tag’s size has a byte with its top bit set, which the size’s seven bits a byte never have: it may be read wrong.');
    });
});

describe('ID3v1', () => {
    it('reads ID3v1.1’s track number and the genre’s name', () => {
        const v1 = new Uint8Array(128);
        v1.set(ascii('TAG'));
        v1.set(ascii('Song'), 3);
        v1.set(ascii('Band'), 33);
        v1.set(ascii('2001'), 93);
        v1.set(ascii('Hello'), 97);
        v1[126] = 7;
        v1[127] = 17;
        const r = parse(join(TONE, v1));
        expect(r.warnings).toEqual([]);
        expect(summary(r)).toMatchObject({ Title: 'Song', Artist: 'Band', Track: '7', Year: '2001', Genre: 'Rock' });
        const t = find(r.fields, 'ID3v1 tag');
        expect(t.offset).toBe(TONE.length);
        expect(t.children!.map((f) => f.name)).toEqual(['Identifier', 'Title', 'Artist', 'Album', 'Year', 'Comment', 'Zero', 'Track', 'Genre']);
    });
});
