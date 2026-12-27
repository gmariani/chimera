import { describe, expect, it } from 'vitest';
import type { Field, Parsed } from '../core/types';
import { allFields, expectTiled, fieldAt, says } from '../testing/fields.test-util';
import { OGG_TONE, oggFlac, samples } from '../testing/samples';
import avi from './avi';
import { FORMATS } from './index';
import midi from './midi/midi';
import ogg, { pageCrc } from './ogg/index';
import { theoraSetupPacket } from './ogg/setup.test-util';
import voc from './voc';
import wav from './wav';

/** The sound, music and animation formats with a sample that .chimera makes. */
const MEDIA = ['ail', 'ani', 'avi', 'ico', 'midi', 'ogg', 'sos', 'voc', 'wav'];
const context = (name = 'x') => ({ name, names: [] });
const le16 = (v: number) => [v & 255, (v >> 8) & 255];
const le32 = (v: number) => [...le16(v & 0xffff), ...le16(v >>> 16)];
const be32 = (v: number) => le32(v).reverse();
const text = (s: string) => Array.from(new TextEncoder().encode(s));
const zeros = (count: number) => new Array<number>(count).fill(0);
const chunk = (id: string, body: number[]) => [...text(id), ...le32(body.length), ...body, ...(body.length & 1 ? [0] : [])];
const riff = (form: string, ...chunks: number[][]) => Uint8Array.from(chunk('RIFF', [...text(form), ...chunks.flat()]));

describe('The fields of sound, music and animation', () => {
    it.each(
        samples()
            .filter((s) => MEDIA.includes(s.format))
            .map((s) => [s.name, s] as const)
    )('%s: fill it, each with a note', async (name, s) => {
        const parser = await FORMATS.find((f) => f.id === s.format)!.load();
        const r = (await parser.parse(s.data, context(name))) as Parsed;
        // An icon's PNG has bits in both bytes of its zlib header, which overlap by design, as Vorbis's setup does (ogg.test.ts checks that one): only
        // their notes are checked.
        const tiles = (fields: Field[]): Field[] => fields.map(({ children, ...f }) => (children && f.name !== 'zlib header' && f.term !== 'setup header' ? { ...f, children: tiles(children) } : f));
        expectTiled(tiles(r.fields), 0, r.end ?? s.data.length);
        expect(
            allFields(r.fields)
                .filter((f) => !f.note)
                .map((f) => f.name)
        ).toEqual([]);
    });

    it('has a sample of each', () => {
        const made = new Set(samples().map((s) => s.format));
        expect(MEDIA.filter((id) => !made.has(id))).toEqual([]);
    });
});

describe('WAV', () => {
    const parse = (...chunks: number[][]) => wav.parse(riff('WAVE', ...chunks), context('x.wav')) as Parsed;
    const format = ({ tag = 1, channels = 1, rate = 8000, perSecond = 8000, align = 1, bits = 8, more = [] as number[] } = {}) =>
        chunk('fmt ', [...le16(tag), ...le16(channels), ...le32(rate), ...le32(perSecond), ...le16(align), ...le16(bits), ...more]);
    const sound = chunk('data', [128, 129, 130, 131]);
    const warnings = (...chunks: number[][]) => parse(...chunks).warnings;

    it('says what its chunks get wrong', () => {
        expect(warnings(format(), sound)).toEqual([]);
        expect(warnings(sound).join()).toMatch(/no chunk that says how its sound is stored/);
        expect(warnings(sound, format()).join()).toMatch(/comes before the chunk that says how/);
        expect(warnings(format(), format(), sound)).toEqual(['It has a second format chunk ("fmt "): players use the first.']);
        expect(warnings(format(), sound, sound)).toEqual(['It has a second chunk of sound ("data"): players use the first.']);
        expect(warnings(format({ align: 4 }), sound).join()).toMatch(/says a sample of every channel takes 4 bytes, but 1 channel of 8 bits take 1 byte/);
        expect(warnings(format({ perSecond: 100 }), sound)).toEqual(['Its format says a second of sound takes 100 bytes, but it takes 8,000 bytes.']);
        expect(warnings(format(), chunk('cue ', le32(5)), sound)).toEqual(['It says it marks 5 places ("cue "), but there’s only room for 0.']);
        expect(warnings(format(), chunk('smpl', [...zeros(28), ...le32(2), ...le32(0)]), sound)).toEqual(['It says it has 2 loops ("smpl"), but there’s only room for 0.']);
    });

    it('says when an IMA block starts past the step table', () => {
        const block = (step: number) => chunk('data', [0, 0, step, 0, 1, 2, 3, 4]);
        const ima = format({ tag: 0x11, perSecond: 4000, align: 8, bits: 4, more: [...le16(2), ...le16(9)] });
        expect(warnings(ima, block(88))).toEqual([]);
        expect(warnings(ima, block(89)).join()).toMatch(/1 block of its sound starts at a step past the table’s last \(88\)/);
    });

    it('says when the header ends before the chunks do', () => {
        const data = riff('WAVE', format(), sound);
        new DataView(data.buffer).setUint32(4, 30, true);
        expect((wav.parse(data, context()) as Parsed).warnings.join()).toMatch(/says it ends at 38, but its last chunk runs to 48/);
    });

    it('plays an extensible format as the format in its sub-format, and names its speakers', () => {
        const guid = [1, 0, 0, 0, 0, 0, 0x10, 0, 0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71];
        const r = parse(format({ tag: 0xfffe, channels: 2, perSecond: 32000, align: 4, bits: 16, more: [...le16(22), ...le16(16), ...le32(3), ...guid] }), chunk('data', [1, 0, 2, 0, 3, 0, 4, 0]));
        expect(r.warnings).toEqual([]);
        expect(r.preview).toMatchObject({ kind: 'audio', channels: 2, bits: 16 });
        expect(fieldAt(r.fields, 'Format', 'Real format')).toMatchObject({ value: 'PCM', term: 'SubFormat' });
        expect(fieldAt(r.fields, 'Format', 'Speakers').value).toBe('Front left, Front right');
    });
});

describe('VOC', () => {
    it('says when a block is too short for what it holds', () => {
        const version = 0x010a;
        const header = [...text('Creative Voice File\x1a'), 26, 0, ...le16(version), ...le16((~version + 0x1234) & 0xffff)];
        const r = voc.parse(Uint8Array.from([...header, 1, 1, 0, 0, 156, 1, 4, 0, 0, 156, 0, 128, 129, 0]), context()) as Parsed;
        expect(r.warnings.join()).toMatch(/block at 26 is 1 byte, too short for the 2 it needs; it’s left out/);
        expect(r.preview).toMatchObject({ kind: 'audio' });
    });
});

describe('MIDI', () => {
    it('says when an event leaves its status out', () => {
        const track = [0, 0x90, 60, 64, 10, 60, 0, 0, 0xff, 0x2f, 0];
        const data = Uint8Array.from([...text('MThd'), ...be32(6), 0, 0, 0, 1, 0, 96, ...text('MTrk'), ...be32(track.length), ...track]);
        const r = midi.parse(data, context()) as Parsed;
        expect(r.warnings).toEqual([]);
        expectTiled(r.fields, 0, data.length);
        const told = allFields(r.fields).filter((f) => f.facts?.some(([, v]) => v.includes('running status')));
        expect(told).toHaveLength(1);
        expect(told[0].offset).toBe(26);
    });
});

describe('AVI', () => {
    it('reads OpenDML’s indexes', () => {
        const header = chunk('avih', [...le32(250000), ...zeros(20), ...le32(1), ...le32(0), ...le32(1), ...le32(0), ...le32(2), ...le32(2), ...zeros(16)].slice(0, 56));
        const superIndex = chunk('indx', [...le16(4), 0, 0, ...le32(1), ...text('00db'), ...zeros(12), ...le32(500), ...le32(0), ...le32(40), ...le32(1), ...zeros(16)]);
        const stream = chunk('LIST', [...text('strl'), ...superIndex]);
        const standard = chunk('ix00', [...le16(2), 0, 1, ...le32(2), ...text('00db'), ...le32(100), ...le32(0), ...le32(0), ...le32(8), ...le32(16), ...le32(32), ...le32(0x80000010)]);
        const data = riff('AVI ', chunk('LIST', [...text('hdrl'), ...header, ...stream]), chunk('LIST', [...text('movi'), ...standard]));
        const r = avi.parse(data, context('x.avi')) as Parsed;
        expectTiled(r.fields, 0, data.length);
        const all = allFields(r.fields);
        const outer = all.find((f) => f.term === 'indx')!;
        expect(says(outer)).toMatchObject({ 'Entry size': '16 bytes', Type: 'An index of indexes', Entries: '1', Chunks: '00db', 'Entry 1': '1 unit', 'Room for more': '16 bytes' });
        const inner = all.find((f) => f.term === 'ix00')!;
        expect(says(inner)).toMatchObject({ Type: 'An index of chunks', 'Counts from': 'byte 100', 'Entry 1': '16 bytes, key frame' });
        expect(says(inner)['Entry 2']).not.toMatch(/key frame/);
    });
});

describe('Ogg', () => {
    const parse = (data: Uint8Array) => ogg.parse(data, context('x.ogg')) as Parsed;
    /** A page of whole packets, each under 255 bytes. */
    const page = (flags: number, sequence: number, packets: number[][], granule = 0) => {
        const out = Uint8Array.from([
            ...text('OggS'),
            0,
            flags,
            ...le32(granule),
            ...le32(0),
            ...le32(7),
            ...le32(sequence),
            ...zeros(4),
            packets.length,
            ...packets.map((p) => p.length),
            ...packets.flat(),
        ]);
        new DataView(out.buffer).setUint32(22, pageCrc(out, 0, out.length), true);
        return [...out];
    };
    const file = (first: number[], ...more: number[][]) => Uint8Array.from([...page(2, 0, [first]), ...page(4, 1, more, 48000)]);
    const tags = (...list: string[]) => [...le32(2), ...text('me'), ...le32(list.length), ...list.flatMap((t) => [...le32(t.length), ...text(t)])];
    const warnings = (data: Uint8Array) => parse(data).warnings.join(' ');

    it('reads FLAC’s frames, and tags that run over two pages', () => {
        const data = oggFlac();
        const r = parse(data);
        expect(r.summary).toEqual(
            expect.arrayContaining([
                ['Length', '0.50 s'],
                ['Sample rate', '8,000 Hz'],
                ['TITLE', 'A tone'],
            ])
        );
        expect(fieldAt(r.fields, 'Page 1', 'Identification header', 'Stream information').value).toBe('8,000 Hz, 1 channel, 8-bit');
        expect(fieldAt(r.fields, 'Page 2', 'Comments (part)', 'Title').value).toBe('A tone');
        const rest = fieldAt(r.fields, 'Page 3', 'Comments (part)', 'Description (part)', 'Text (part)');
        expect(new TextDecoder().decode(data.subarray(rest.offset, rest.offset + 11))).toContain('La, la');
        const frame = fieldAt(r.fields, 'Page 5', 'Sound 2');
        expect(says(frame)).toMatchObject({ 'Samples and rate': 'Size given below, 8,000 Hz', 'Frame number': '1', Samples: '2,000 samples' });
        // The frame's checksum of its header is right, by the sample's own CRC.
        expect(says(frame)['Header checksum']).not.toMatch(/wrong/);
        const samplesAt = fieldAt(frame.children!, 'Packed samples').offset + 1;
        expect((data[samplesAt + 5] << 24) >> 24).toBe(OGG_TONE[2005]);
    });

    it('reads an Opus packet’s first byte, and its table of channels', () => {
        const head = [...text('OpusHead'), 1, 3, ...le16(312), ...le32(44100), ...le16(-256 & 0xffff), 1];
        // Configuration 13 (hybrid, super-wideband, 20 ms), stereo, any number of frames: 2, padded.
        const packet = [(13 << 3) | 4 | 3, 2 | 0x40, 9, 9];
        const r = parse(file([...head, 2, 1, 0, 2, 1], [...text('OpusTags'), ...tags('ARTIST=Me')], packet));
        expect(r.warnings).toEqual([]);
        expect(says(fieldAt(r.fields, 'Page 1', 'Identification header'))).toMatchObject({ 'Volume change': '-1.00 dB', Streams: '2', 'Stereo streams': '1', 'Channel table': '0, 2, 1' });
        const toc = fieldAt(r.fields, 'Page 2', 'Sound 1', 'How it’s packed');
        expect(says(toc)).toMatchObject({ Configuration: '20 ms of speech and music (hybrid), super-wideband, to 12 kHz', Channels: 'Stereo' });
        expect(fieldAt(r.fields, 'Page 2', 'Sound 1', 'Frame count').value).toBe('2 frames');
        expect(warnings(file([...head, 2, 1, 0, 9, 1], packet))).toMatch(/channel table names a sound that isn’t there/);
        expect(warnings(file([...head, 1, 2, 0, 1, 1], packet))).toMatch(/says 2 of its 1 stream are stereo/);
        expect(warnings(file(head.slice(0, 12), packet))).toMatch(/Opus header is cut short/);
    });

    const theora = ({ width = 60, minor = 2, format = 0 } = {}) => [
        0x80,
        ...text('theora'),
        3,
        minor,
        1,
        0,
        4,
        0,
        3,
        0,
        0,
        width,
        0,
        0,
        40,
        2,
        4,
        0,
        0,
        0,
        25,
        0,
        0,
        0,
        1,
        0,
        0,
        1,
        0,
        0,
        1,
        0,
        0,
        0,
        0,
        (32 << 2) | 0,
        (6 << 5) | (format << 3),
    ];

    it('reads Theora: the picture’s size, its rate, and which frames are key frames', () => {
        const data = file(theora(), [0x81, ...text('theora'), ...tags()], theoraSetupPacket().slice(0, 200), [0x20, 1], [0x60, 1], []);
        const r = parse(data);
        // The setup is cut short here, to fit one segment: ogg.test.ts has whole ones.
        expect(r.warnings).toEqual(['The setup header ends before its tables do: players refuse it.']);
        expect(r.summary).toEqual(expect.arrayContaining([['Video', '60 × 40, 25 frames per second']]));
        expect(says(fieldAt(r.fields, 'Page 1', 'Identification header'))).toMatchObject({ 'Frame width': '4 blocks (64 pixels)', 'Picture bottom': '4 pixels', 'Quality and pixels': 'Quality 32' });
        const at = fieldAt(r.fields, 'Page 2');
        expect(at.children!.slice(-3).map((f) => f.value)).toEqual(['Key frame, 2 bytes', 'Changes to the frame before, 2 bytes', 'The same as the one before, 0 bytes']);
        expect(warnings(file(theora({ width: 200 }), []))).toMatch(/doesn’t fit in its 64 × 48 frame/);
        expect(warnings(file(theora({ minor: 1 }), []))).toMatch(/version 3\.1 of Theora/);
        expect(warnings(file(theora({ format: 1 }), []))).toMatch(/settings that are reserved/);
    });

    it('says what a Vorbis header has that players refuse', () => {
        const vorbis = ({ version = 0, channels = 2, sizes = 0xb8, end = 1 } = {}) => [1, ...text('vorbis'), ...le32(version), channels, ...le32(44100), ...zeros(12), sizes, end];
        const said = (first: number[]) => warnings(file(first, [0]));
        expect(said(vorbis())).toBe('');
        expect(said(vorbis({ version: 2 }))).toMatch(/version 2 of Vorbis, but there’s only 0/);
        expect(said(vorbis({ channels: 0 }))).toMatch(/no channels or no sample rate/);
        expect(said(vorbis({ sizes: 0x8b }))).toMatch(/block sizes, 2,048 and 256 samples/);
        expect(said(vorbis({ end: 0 }))).toMatch(/no end mark/);
        expect(said(vorbis().slice(0, 20))).toMatch(/cut short/);
        expect(warnings(file(vorbis(), [3, ...text('vorbis'), ...le32(1000)]))).toMatch(/tags run past the end of their packet/);
    });

    it('keeps a packet’s number, and says when its start or its end is missing', () => {
        const first = [1, ...text('vorbis'), ...le32(0), 1, ...le32(8000), ...zeros(12), 0xb8, 1];
        const cont = Uint8Array.from([...page(2, 0, [first]), ...page(5, 2, [[1, 2, 3], [4]])]);
        const r = parse(cont);
        expect(r.warnings).toEqual(['Pages are missing in 1 place.']);
        expect(fieldAt(r.fields, 'Page 2').children!.map((f) => f.name)).toEqual(['Page header', 'Rest of a packet', 'Sound 1']);
        // It says it goes on from a packet that ended.
        expect(warnings(Uint8Array.from([...page(2, 0, [first]), ...page(5, 1, [[1, 2, 3]])]))).toMatch(/1 page doesn’t go on from the page before as its flags say/);
        const cut = parse(cont.subarray(0, cont.length - 2));
        expect(cut.fields.at(-1)).toMatchObject({ name: 'Cut-off page' });
        expect(cut.end).toBe(cont.length - 2);
    });

    it('lists the first 3,000 pages one by one, and the rest as one', () => {
        const first = page(2, 0, [[1, 2, 3]]);
        const data = Uint8Array.from([...first, ...Array.from({ length: 3200 }, (_, i) => page(i === 3199 ? 4 : 0, i + 1, [])).flat()]);
        const r = parse(data);
        expect(r.warnings).toEqual([]);
        expect(r.fields).toHaveLength(3001);
        expect(r.fields.at(-1)).toMatchObject({ name: 'More pages', value: '201 more' });
        expect(r.fields.at(-1)!.offset + r.fields.at(-1)!.length).toBe(data.length);
    });
});
