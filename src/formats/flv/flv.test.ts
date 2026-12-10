import { describe, expect, it } from 'vitest';
import type { Field, Parsed, Preview, VideoFrame } from '../../core/types';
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
const base64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
/** The first field named `name` (or with `name` as its term), anywhere under `fields`. */
const find = (fields: Field[], name: string): Field | undefined => {
    for (const f of fields) {
        if (f.name === name || f.term === name) return f;
        const inside = find(f.children ?? [], name);
        if (inside) return inside;
    }
    return undefined;
};
const tag = (r: Parsed, name: string) => r.fields.find((f) => f.name === name)!;
/** A field's children as [term, value]. */
const parts = (f: Field | undefined) => f?.children?.map((c) => [c.term ?? c.name, c.value]);

/**
 * Made by ffmpeg 6.1 (Sorenson Spark from its flv1 encoder, MP3 from LAME): a red 32 × 32 picture, and 50 ms of a
 * 440 Hz tone, mono at 22,050 Hz, 32 kbit/s. ffprobe: flv1 32 × 32, one frame, of type I (at byte 562); mp3 at
 * 22,050 Hz, four frames of 576 samples (MPEG-2 layer III).
 */
const SPARK = base64(
    'RkxWAQUAAAAJAAAAABIAASUAAAAAAAAAAgAKb25NZXRhRGF0YQgAAAANAAhkdXJhdGlvbgA/8MzMzMzMzQAFd2lkdGgAQEAAAAAAAAAABmhlaWdodABAQAAAAAAAAAANdmlkZW9kYXRhcmF0ZQBAaGoAAAAAAAAJZnJhbWVyYXRlAD/wAAAAAAAAAAx2aWRlb2NvZGVjaWQAQAAAAAAAAAAADWF1ZGlvZGF0YXJhdGUAQD9AAAAAAAAAD2F1ZGlvc2FtcGxlcmF0ZQBA1YiAAAAAAAAPYXVkaW9zYW1wbGVzaXplAEAwAAAAAAAAAAZzdGVyZW8BAAAMYXVkaW9jb2RlY2lkAEAAAAAAAAAAAAdlbmNvZGVyAgANTGF2ZjYwLjE2LjEwMAAIZmlsZXNpemUAQIqoAAAAAAAAAAkAAAEwCAAAaQAAAAAAAAAq//NAxAAUaIZwF1gYAH/koCY6Y6Y6Q6Ram8DugqQtmYTm2JzqdZm1IKGpu47uRiGH8fyMRiksO4GBgYsH3iAEAQy4f6N3L+GOA38Mcv7gxEAJg/kwQdgM/3flw+CAY0psRFDCBgMCAQAAAAB0CAAAagAAGgAAAAAq//NCxAkWyXKdn5poAgAAGBJhaT9yXiWSEUWGDSEGzAS0C0xbImtSABPoyJ6JiJb+FuBagVr8kR6j1Mv8cwwxNHqPX/zIvF4xLpdS//y8SRiXS6ZF4vHf8qEgaEoSBorVrAECgDAgEAgEAAAAdQkAACMAADIAAAAAEgAAhAAQEBEmoqKiorXhNRUVFRWvCaioqKiteE1FRUVFa8AAAAAuCAAAaQAANAAAAAAq//NAxAkWsb6lvZqgAgwANt02o8ZYsAAMJELTMFA0cwAtGilOPhYWLJKLtgaQYDeUAon+KVEpm3+Gqx1CdCDf+LIRHAWSD//5dIuonzhOGX//5cWaHTdE3Ub//yBBCaUW4ABEmVInFygAAAB0CAAAagAATgAAAAAq//NCxAkWaKpkF9gwALxMmWBABzQlK5YECBMQS0K1WxFwgCBMGQO05TlP9Lu1TiRJLmgoBAKTmkSMuBkFYNA0dBoGlgs+CoKvBU7Zg0DUGj1uCoKxK6ewaBqDT1ncqkxBTUUzLjEwMKqqAAAAdQ=='
);

/**
 * Made by ffmpeg 6.1 (x264 core 164, High profile, 4:2:0; its AAC encoder): a red 16 × 16 picture at 2 frames a second
 * for a second, and 50 ms of tone, mono at 22,050 Hz. ffprobe: h264 High, 16 × 16, frames of types I (at byte 705) and
 * P (at 1,696); aac LC at 22,050 Hz, one channel, frames of 1,024 samples.
 */
const AVC = base64(
    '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'
);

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

    it('names every part as the spec does: the header’s flags, each tag’s header, and the size after it', async () => {
        const r = await parse(flashVideo());
        expect(parts(tag(r, 'Header'))).toEqual([
            ['Signature', '“FLV”'],
            ['Version', '1'],
            ['TypeFlagsReserved', '0'],
            ['TypeFlagsAudio', 'Yes'],
            ['TypeFlagsReserved', '0'],
            ['TypeFlagsVideo', 'Yes'],
            ['DataOffset', '9 bytes'],
        ]);
        const video = tag(r, 'Video 2');
        expect(video.term).toBe('Tag2');
        expect(parts(video)!.slice(0, 7)).toEqual([
            ['Reserved', '0'],
            ['Filter', 'No'],
            ['TagType', 'Video'],
            ['DataSize', expect.stringMatching(/ bytes$/)],
            ['Timestamp', '0:00.000 (0 ms)'],
            ['TimestampExtended', '0'],
            ['StreamID', '0'],
        ]);
        expect(video.children!.at(-1)!.term).toBe('PreviousTagSize2');
        expect(r.fields[1].term).toBe('PreviousTagSize0');
        // Screen Video’s 64 × 48 in blocks of 16: 4 across, 3 down, from the bottom row up. The second frame changes one.
        const blocks = find(video.children!, 'SCREENVIDEOPACKET')!;
        expect(blocks.value).toBe('12 of 12 blocks changed');
        expect(blocks.children!.slice(0, 4).map((c) => [c.term, c.value])).toEqual([
            ['BlockWidth', '16 pixels'],
            ['ImageWidth', '64 pixels'],
            ['BlockHeight', '16 pixels'],
            ['ImageHeight', '48 pixels'],
        ]);
        expect(blocks.children!.slice(4, 6).map((c) => c.name)).toEqual(['Block, row 3, column 1', 'Block, row 3, column 2']);
        expect(find(tag(r, 'Video 4').children!, 'SCREENVIDEOPACKET')!.value).toBe('1 of 12 blocks changed');
        // The metadata’s properties, said in words and checked against the file.
        const meta = find(tag(r, 'Script data 1').children!, 'onMetaData')!;
        expect(meta.children!.find((c) => c.name === 'videocodecid')!.facts).toEqual([['Codec', 'Screen Video']]);
        expect(meta.children!.find((c) => c.name === 'width')!.facts).toEqual([['The video is', '64 × 48']]);
    });

    it('reads Sorenson Spark’s picture header and the MP3 frames in sound tags as ffprobe does', async () => {
        const r = await parse(SPARK);
        expect(r.warnings).toEqual([]);
        expect(r.fields.reduce((n, f) => n + f.length, 0)).toBe(SPARK.length);
        const video = r.fields.find((f) => f.offset === 562)!;
        const picture = find(video.children!, 'H263VIDEOPACKET')!;
        expect(parts(picture)).toEqual([
            ['PictureStartCode', '16 zeros and a 1'],
            ['Version', '1: Sorenson’s escape codes'],
            ['TemporalReference', '0'],
            ['PictureSize', 'Given in the next 16 bits'],
            ['CustomWidth', '32 pixels'],
            ['CustomHeight', '32 pixels'],
            ['PictureType', 'Intra: a picture on its own'],
            ['DeblockingFlag', 'Yes'],
            ['Quantizer', '2'],
            ['ExtraInformationFlag', 'No'],
            ['Macroblocks', '27 bytes'],
        ]);
        const sound = find(tag(r, 'Sound 2').children!, 'SoundData')!;
        expect(sound.value).toBe('1 MP3 frame');
        const header = find(sound.children!, 'header')!;
        expect(header.value).toBe('32 kbit/s, 22,050 Hz');
        expect(find(header.children!, 'ID')!.value).toBe('MPEG-2 (ISO/IEC 13818-3, the lower sample rates)');
        expect(r.fields.filter((f) => f.name.startsWith('Sound ')).map((f) => find(f.children!, 'SoundData')!.value)).toEqual(Array(4).fill('1 MP3 frame'));
    });

    it('reads H.264’s configuration and its frames’ NAL units, and AAC’s configuration, as ffprobe does', async () => {
        const r = await parse(AVC);
        expect(r.warnings).toEqual([]);
        expect(r.fields.reduce((n, f) => n + f.length, 0)).toBe(AVC.length);
        const config = find(tag(r, 'Video 2').children!, 'AVCVIDEOPACKET')!;
        expect(config.value).toBe('AVCDecoderConfigurationRecord');
        expect(find(config.children!, 'AVCProfileIndication')!.value).toBe('High');
        expect(find(config.children!, 'lengthSizeMinusOne')!.value).toBe('4 bytes');
        const sps = find(config.children!, 'sequenceParameterSetNALUnit')!;
        expect(sps.value).toBe('Sequence parameter set, High at level 1.0, 16 × 16');
        expect(find(sps.children!, 'The rest')!.facts!.slice(0, 2)).toEqual([
            ['Picture', '16 × 16'],
            ['Color', '4:2:0 (color at half the width and height)'],
        ]);
        // The High profile’s extension, after the parameter sets.
        expect(find(config.children!, 'chroma_format')!.value).toBe('4:2:0 (color at half the width and height)');
        expect(config.children!.at(-1)!.term).toBe('numOfSequenceParameterSetExt');
        // The two frames: x264’s SEI and an IDR slice, then a P slice.
        const units = (at: number) => find(r.fields.find((f) => f.offset === at)!.children!, 'AVCVIDEOPACKET')!.children!.map((u) => u.value);
        expect(units(705)).toEqual(['SEI (supplemental enhancement information)', 'IDR slice (I)']);
        expect(units(1696)).toEqual(['Slice (P)']);
        const sei = find(r.fields.find((f) => f.offset === 705)!.children!, 'sei_message')!;
        expect(sei.value).toBe('User data, unregistered: x264, core 164');
        expect(find(sei.children!, 'user_data_payload_byte')!.value).toMatch(/^x264 - core 164 .* - H\.264\/MPEG-4 AVC codec/);
        // AAC: FLV’s header says 44 kHz stereo, as it always does; the configuration says what it is.
        const aac = find(tag(r, 'Sound 3').children!, 'SoundData')!;
        expect(parts(aac)!.slice(0, 3)).toEqual([
            ['audioObjectType', 'AAC LC (low complexity)'],
            ['samplingFrequencyIndex', '22,050 Hz'],
            ['channelConfiguration', 'Mono'],
        ]);
        expect(summary(r, 'Sound')).toBe('AAC, 22,050 Hz, mono');
    });

    it('reads VP6’s frame header as FFmpeg does, and the size VP6 with alpha crops it to', async () => {
        // A key frame as a real Flash 8 movie has it: quantizer 50, VP6.2, advanced, 27 × 30 macroblocks, cropped 2 and 2.
        const header = [0x64, 0x46, 0x1b, 0x1e, 0x1b, 0x1e, 0, 0];
        const r = await parse(movie([[9, 0, [0x15, 0x22, 0, 0, header.length, ...header, ...header]]], 1));
        const packet = find(r.fields, 'VP6FLVALPHAVIDEOPACKET')!;
        expect(packet.value).toBe('Key frame, 480 × 432');
        expect(parts(packet)!.slice(0, 3)).toEqual([
            ['HorizontalAdjustment', '2 pixels'],
            ['VerticalAdjustment', '2 pixels'],
            ['OffsetToAlpha', '8 bytes on'],
        ]);
        expect(parts(find(packet.children!, 'Data'))).toEqual([
            ['Frame type', 'Key frame: a picture on its own'],
            ['Quantizer', '50'],
            ['Two partitions', 'No'],
            ['Version', '8 (VP6.2)'],
            ['Profile', 'Advanced'],
            ['Interlaced', 'No'],
            ['Macroblock rows', '27 (432 pixels)'],
            ['Macroblock columns', '30 (480 pixels)'],
            ['Rows shown', '27 (432 pixels)'],
            ['Columns shown', '30 (480 pixels)'],
            ['Range-coded data', '2 bytes'],
        ]);
        expect(find(packet.children!, 'AlphaData')!.value).toBe('Key frame, 480 × 432');
    });

    it('says when what’s inside a tag runs past it', async () => {
        const warn = async (data: Uint8Array) => (await parse(data)).warnings.filter((w) => !w.startsWith('Its video isn’t shown'));
        // An MP3 sound tag whose bytes aren't a frame.
        expect(await warn(movie([[8, 0, [0x2e, 1, 2, 3, 4]]]))).toEqual([
            '1 of its tags has bytes where an MP3 frame should start that aren’t one (the first is tag 1): a player skips them, or plays a click.',
        ]);
        // A NAL unit's length past the end of its tag, in two tags.
        const nal = [0x27, 1, 0, 0, 0, 0, 0, 0, 9, 0x65];
        expect(
            await warn(
                movie(
                    [
                        [9, 0, nal],
                        [9, 40, nal],
                    ],
                    1
                )
            )
        ).toEqual(['2 of its tags have an H.264 NAL unit that says it’s longer than what’s left of its tag (the first is tag 1): the browser can’t decode the frame.']);
        // A Screen Video block's size past the end.
        expect(await warn(movie([[9, 0, [0x13, 0x00, 0x10, 0x00, 0x10, 0x01, 0x00, 1, 2]]], 1))).toEqual([
            '1 of its tags has a Screen Video block that says it’s longer than what’s left of its tag (the first is tag 1): the picture is left part drawn.',
        ]);
        // A Sorenson Spark picture header cut short.
        expect(await warn(movie([[9, 0, [0x12, 0x00, 0x00, 0x84]]], 1))).toEqual([
            '1 of its tags has a video frame whose header runs past the end of its tag (the first is tag 1): the frame can’t be decoded.',
        ]);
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
                    [8, 0, [0x56, 0, 0]],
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
