import { describe, expect, it } from 'vitest';
import type { Parsed, Preview, VideoFrame } from '../../core/types';
import { amf0, flashVideo, flvPicture, flvTag } from '../../testing/samples';
import { detect } from '../index';
import { inspect } from '../inspect';
import { isKeyFrame } from '../swf/assets';
import { alaw, ulaw } from './audio';
import { readAvcConfig } from './avc';
import flv, { ready } from './index';

const parse = async (data: Uint8Array) => (await ready(), flv.parse(data, { name: 'movie.flv', names: [] }) as Parsed);
const hex = (s: string) => Uint8Array.from(s.match(/../g)!, (h) => parseInt(h, 16));
const summary = (r: Parsed, key: string) => r.summary.find(([k]) => k === key)?.[1];
const videoOf = (r: Parsed) => {
    const p = r.preview?.kind === 'stack' ? r.preview.items[0].preview : r.preview;
    if (p?.kind !== 'video') throw new Error('no video');
    return p as Extract<Preview, { kind: 'video' }>;
};
const rgbaOf = (rgb: Uint8Array) => Uint8Array.from({ length: (rgb.length / 3) * 4 }, (_, i) => ((i & 3) === 3 ? 255 : rgb[(i >> 2) * 3 + (i & 3)]));
/** An FLV of `tags` (type, time, data), its header saying `flags` (4 sound, 1 video): sound only unless it says. */
const movie = (tags: [number, number, number[]][], flags = 4) => Uint8Array.from([0x46, 0x4c, 0x56, 1, flags, 0, 0, 0, 9, 0, 0, 0, 0, ...tags.flatMap(([t, ms, body]) => flvTag(t, ms, body))]);
/**
 * A Sorenson Spark frame's start: its start code (17 bits), version 0 (5), time 0 (8), picture size 2 (3: 352 × 288),
 * and its type (2: 0 a whole picture, 1 changes, 2 changes nothing refers to).
 */
const spark = (type: number) => Uint8Array.from([0x00, 0x00, 0x80, 0x01, type << 5, 0, 0, 0]);

describe('Flash Video', () => {
    it('reads the sample: its tags, metadata, sound, and every frame decoded as it was made, in any order', async () => {
        const data = flashVideo();
        expect(detect(data, 'video.flv').id).toBe('flv');
        expect(detect(data, null).id).toBe('flv');
        await ready();
        const inspected = await inspect(data, { name: 'video.flv', names: [] });
        expect(inspected.checks).toEqual([]);
        const r = inspected.parsed;
        expect(r.warnings).toEqual([]);
        expect(r.title).toBe('Flash Video (FLV), Screen Video');
        expect(r.summary).toEqual([
            ['Video', 'Screen Video'],
            ['Picture', '64 × 48'],
            ['Sound', 'PCM (little-endian), 11,025 Hz, 16-bit, mono'],
            ['Length', '0:00.300'],
            ['Frames', '3 (2 key frames)'],
            ['Made with', '.chimera sample'],
            ['Tags', '6'],
        ]);
        expect(r.fields.reduce((n, f) => n + f.length, 0)).toBe(data.length);
        expect(r.fields.map((f) => f.name)).toEqual(['Header', 'Size of the tag before', 'Script data 1', 'Video 2', 'Sound 3', 'Video 4', 'Sound 5', 'Video 6']);
        expect(r.entries!.map((e) => [e.name, e.size])).toEqual([['sound.wav', 44 + 2204 * 2]]);
        // Screen Video is lossless: FFmpeg's decoder gives back the pictures exactly. Jumping back starts at the key frame.
        const v = videoOf(r);
        expect([v.width, v.height, v.frameCount, v.fps]).toEqual([64, 48, 3, 10]);
        const pictures = [flvPicture(64, 48, 0), flvPicture(64, 48, 0, [1, 1]), flvPicture(64, 48, 40)].map(rgbaOf);
        for (const i of [2, 1, 0, 1]) expect(((await v.frame(i)) as Extract<VideoFrame, { rgba: Uint8Array }>).rgba).toEqual(pictures[i]);
        // The metadata, as a table.
        const table = r.preview?.kind === 'stack' ? r.preview.items[1].preview : null;
        expect(table?.kind === 'table' && table.rows.map((x) => [x.cells.path, x.cells.value]).slice(0, 3)).toEqual([
            ['onMetaData', '8 members'],
            ['onMetaData.duration', '0.3'],
            ['onMetaData.width', '64'],
        ]);
    });

    it('reads H.264’s configuration as x264 writes it: the profile, the level, and the picture’s size after cropping', () => {
        // From x264 (by way of ffmpeg's FLV writer): 160 × 120, High; 1920 × 1080 (1,088 lines coded, 8 cropped), Main.
        expect(readAvcConfig(hex('0164000affe100196764000aacd942847e5c0440000003004000000503c489658001000668ebe3cb22c0fdf8f800'))).toEqual({
            profile: 100,
            compatibility: 0,
            level: 10,
            lengthSize: 4,
            codec: 'avc1.64000a',
            width: 160,
            height: 120,
        });
        expect(readAvcConfig(hex('014d4028ffe1001a674d4028eca03c0113f2e022000003000200000300041e30632c01000568ebe3cb20'))).toMatchObject({ codec: 'avc1.4d4028', width: 1920, height: 1080 });
        expect(() => readAvcConfig(hex('0264000aff'))).toThrow('its H.264 configuration doesn’t start with version 1');
    });

    it('tells key frames by their own headers, for video taken out of a SWF', () => {
        expect([isKeyFrame(2, spark(0), false), isKeyFrame(2, spark(1), true), isKeyFrame(2, spark(2), false)]).toEqual([true, false, false]);
        expect([isKeyFrame(4, Uint8Array.of(0x00), false), isKeyFrame(4, Uint8Array.of(0x80), true)]).toEqual([true, false]);
        // VP6 with alpha: after the 3 bytes that say where the alpha starts.
        expect([isKeyFrame(5, Uint8Array.of(0, 0, 9, 0x00), false), isKeyFrame(5, Uint8Array.of(0, 0, 9, 0x80), true)]).toEqual([true, false]);
        expect([isKeyFrame(3, Uint8Array.of(0x00), true), isKeyFrame(3, Uint8Array.of(0x00), false)]).toEqual([true, false]);
    });

    it('decodes G.711 as ITU-T G.711 gives it', () => {
        expect([alaw(0xd5), alaw(0x55), alaw(0xaa), alaw(0x2a)]).toEqual([8, -8, 32256, -32256]);
        expect([ulaw(0xff), ulaw(0x80), ulaw(0x00), ulaw(0x7f)]).toEqual([0, 32124, -32124, -0]);
    });

    it('refuses what isn’t an FLV', async () => {
        const data = flashVideo();
        data[3] = 2;
        expect(detect(data, null).id).not.toBe('flv');
        await expect(parse(data)).rejects.toThrow('This isn’t an FLV file: it doesn’t start with “FLV”, version 1, and where its tags start.');
    });

    it('says when tags and what they’re said to be disagree', async () => {
        const pcm = [0x36, 0, 0, 0, 0];
        const warn = async (data: Uint8Array) => (await parse(data)).warnings;
        // The size after a tag that isn't its own.
        const sizes = movie([[8, 0, pcm]]);
        sizes[sizes.length - 1] ^= 1;
        expect(await warn(sizes)).toEqual(['1 of its tags is followed by a size that isn’t its (the first at 13): a player going backwards through it would lose its place.']);
        expect(await warn(movie([[8, 0, pcm]]).slice(0, -6))).toEqual(['Its last tag (at 13) says it’s 5 bytes, past the end of the file: it’s been cut short.']);
        const reserved = movie([[8, 0, pcm]], 4 | 8);
        expect(await warn(reserved)).toEqual(['Its header’s flags (0x0c) have bits set that are reserved, where Flash writes 0.']);
        expect(await warn(movie([[8, 0, pcm]], 1))).toEqual([
            'Its header says it has video, but it has no video tags.',
            'It has sound tags, but its header says it has no sound: some players won’t play them.',
        ]);
        expect(await warn(movie([[0x20 | 8, 0, pcm]]))).toEqual(['1 of its tags are marked encrypted (Flash Access’s protection): they can’t be read without its key.']);
        const stream = movie([[8, 0, pcm]]);
        stream[13 + 10] = 1;
        expect(await warn(stream)).toEqual(['1 of its tags have a stream ID other than the 0 FLV always has.']);
        expect(
            await warn(
                movie([
                    [8, 0, pcm],
                    [15, 0, [1]],
                ])
            )
        ).toEqual(['It has tags of types FLV doesn’t have (15, 1 of them): a player skips them.']);
        expect(
            await warn(
                movie([
                    [8, 100, pcm],
                    [8, 50, pcm],
                ])
            )
        ).toEqual(['1 of its sound or video tags are timed before the tag of their kind before them.']);
        expect(
            await warn(
                movie([
                    [8, 0, pcm],
                    [8, 0, [0x26, 0xff, 0xfb, 0, 0]],
                ])
            )
        ).toEqual(['Its sound changes format partway through: only the first format’s is played.']);
        // Bytes between the header and the first tag.
        const gap = movie([[8, 0, pcm]]);
        const spaced = Uint8Array.from([...gap.subarray(0, 9), 0xee, 0xee, 0xee, ...gap.subarray(9)]);
        spaced[8] = 12;
        expect(await warn(spaced)).toEqual(['It has 3 bytes between its header and its first tag, which version 1 has none of: a player skips them.']);
    });

    it('says when its index of key frames points elsewhere', async () => {
        const meta = [...amf0.string('onMetaData'), ...amf0.ecmaArray(1, [['keyframes', amf0.object([['filepositions', amf0.array([amf0.number(13), amf0.number(7)])]])]])];
        const r = await parse(movie([[18, 0, meta]], 0));
        expect(r.warnings).toEqual(['2 of the 2 places its metadata gives for key frames aren’t (the first, 13, is another tag): a player seeking with the index lands in the wrong place.']);
    });

    it('says when the video or the sound can’t be shown, and why', async () => {
        // H.264 without its configuration first.
        const avc = await parse(movie([[9, 0, [0x17, 1, 0, 0, 0, 0, 0, 0, 1, 0x65]]], 1));
        expect(avc.warnings).toEqual(['Its video isn’t shown: it has no H.264 configuration before its frames.']);
        const speex = await parse(movie([[8, 0, [0xb2, 1, 2, 3]]], 4));
        expect(summary(speex, 'Sound played')).toBe('no: its sound is Speex, which isn’t played here');
    });
});
