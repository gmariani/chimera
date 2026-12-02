import { bytesLabel, field } from '../../core/bytes';
import { checkPixels } from '../../core/limits';
import type { Entry, Field, FormatParser, Preview, TableRow } from '../../core/types';
import { amfField, AmfReader, Cut, Stop, type AmfValue } from '../sol/amf';
import { SOUND_FORMATS, soundOf, soundRate, type SoundPart } from './audio';
import { profileName, readAvcConfig, type AvcConfig } from './avc';
import type { FlashVideoWasm } from './flash-video-wasm/flash-video.mjs';
import { sniffFlv } from './sniff';
import { AvcPlayer, WasmPlayer, type Frame } from './video';

/**
 * FLV, Flash Video: the movies Flash Player streamed, YouTube's until 2010, and what Flash's own tools exported. A
 * 9-byte header ("FLV", version 1, whether there's sound and video, where the tags start), then tags, each after a
 * 32-bit count of the bytes of the tag before it (0 before the first): a type (8 sound, 9 video, 18 script data, with
 * a bit for "encrypted"), a 24-bit size, a time in milliseconds (24 bits, then 8 more above them), a stream ID (always
 * 0), and the data. A sound tag's first byte says its format, rate, sample size and channels; a video tag's, whether
 * it's a key frame and its codec. Script data is AMF0: a name ("onMetaData") and what the movie is (its length, size,
 * frame rate, and often an index of its key frames by place in the file and time).
 *
 * Its video codecs: Sorenson Spark (Flash's H.263), On2 VP6 (and VP6 with an alpha channel), Screen Video 1 and 2, all
 * decoded by FFmpeg's decoders (WebAssembly, built by wasm/flash-video/build.sh); and H.264, decoded by the browser.
 *
 * See Adobe's "Video File Format Specification", version 10.1 (2010), annex E (FLV). Checked against FFmpeg (ffprobe's
 * packets and ffmpeg's decoded frames) on real files.
 */

let wasm: FlashVideoWasm | null = null;
let loading: Promise<void> | null = null;

/** Loads the decoders; the format registry waits for this before parsing. */
export function ready(): Promise<void> {
    loading ??= import('./flash-video-wasm/flash-video.mjs')
        .then((m) => m.default())
        .then((w) => {
            wasm = w;
        })
        .catch(() => {
            // Without the decoders the tags are still shown.
        });
    return loading;
}

const TAG_TYPES: Record<number, string> = { 8: 'Sound', 9: 'Video', 18: 'Script data' };
export const VIDEO_CODECS: Record<number, string> = {
    1: 'JPEG (never used)',
    2: 'Sorenson Spark (H.263)',
    3: 'Screen Video',
    4: 'On2 VP6',
    5: 'On2 VP6 with alpha',
    6: 'Screen Video 2',
    7: 'H.264 (AVC)',
};
const FRAME_TYPES: Record<number, string> = { 1: 'key frame', 2: 'frame', 3: 'disposable frame', 4: 'key frame made by the server', 5: 'command' };
/** Tags past this many aren't broken into their parts. */
const MOST_TAGS = 5000;

interface Tag {
    at: number;
    type: number;
    size: number;
    time: number;
    stream: number;
    encrypted: boolean;
    /** What the PreviousTagSize after it says, or null when the file ends first. */
    after: number | null;
}

const time = (ms: number) => {
    const s = ms / 1000;
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = (s % 60).toFixed(3).padStart(6, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
};

const parser: FormatParser = {
    parse(data) {
        if (!sniffFlv(data)) throw new Error('This isn’t an FLV file: it doesn’t start with “FLV”, version 1, and where its tags start.');
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const warnings: string[] = [];
        const flags = data[4];
        const start = view.getUint32(5);
        const fields: Field[] = [
            {
                name: 'Header',
                offset: 0,
                length: 9,
                value: 'FLV 1',
                children: [
                    field('Signature', 0, 3, 'FLV'),
                    field('Version', 3, 1, 1),
                    field('Has', 4, 1, [flags & 4 ? 'sound' : '', flags & 1 ? 'video' : ''].filter(Boolean).join(' and ') || 'nothing', 'Bit 2: sound; bit 0: video.'),
                    field('Tags start', 5, 4, `at ${start.toLocaleString('en-US')}`, 'The header’s size: 9.'),
                ],
            },
        ];
        if (flags & 0xfa) warnings.push(`Its header’s flags (0x${flags.toString(16).padStart(2, '0')}) have bits set that are reserved, where Flash writes 0.`);
        if (start > 9) {
            fields.push(field('Between the header and the tags', 9, start - 9, bytesLabel(start - 9), 'The header says the tags start after it: what’s here isn’t part of FLV.'));
            warnings.push(`It has ${bytesLabel(start - 9)} between its header and its first tag, which version 1 has none of: a player skips them.`);
        }

        // The tags, each after the size of the one before.
        const tags: Tag[] = [];
        let p = start;
        let end = p;
        let badSizes = 0;
        /** The type of a tag cut short at the end: it's there, if not whole. */
        let cutType = -1;
        let firstBad = -1;
        if (p + 4 <= data.length) {
            if (view.getUint32(p)) warnings.push(`The size before its first tag is ${view.getUint32(p).toLocaleString('en-US')}, where there’s no tag before it and the size is 0.`);
            fields.push(field('Size of the tag before', p, 4, bytesLabel(view.getUint32(p)), 'There’s none before the first: 0.'));
            p += 4;
            end = p;
        }
        while (p + 11 <= data.length) {
            const head = data[p];
            const size = (data[p + 1] << 16) | (data[p + 2] << 8) | data[p + 3];
            if (p + 11 + size > data.length) {
                warnings.push(`Its last tag (at ${p.toLocaleString('en-US')}) says it’s ${bytesLabel(size)}, past the end of the file: it’s been cut short.`);
                cutType = head & 0x1f;
                break;
            }
            const tag: Tag = {
                at: p,
                type: head & 0x1f,
                size,
                time: ((data[p + 7] << 24) | (data[p + 4] << 16) | (data[p + 5] << 8) | data[p + 6]) >>> 0,
                stream: (data[p + 8] << 16) | (data[p + 9] << 8) | data[p + 10],
                encrypted: (head & 0x20) !== 0,
                after: p + 15 + size <= data.length ? view.getUint32(p + 11 + size) : null,
            };
            tags.push(tag);
            if (tag.after !== null && tag.after !== 11 + size) {
                badSizes++;
                if (firstBad < 0) firstBad = p;
            }
            p += 11 + size + (tag.after === null ? 0 : 4);
            end = p;
        }
        if (badSizes)
            warnings.push(
                `${badSizes.toLocaleString('en-US')} of its tags ${badSizes === 1 ? 'is' : 'are'} followed by a size that isn’t ${badSizes === 1 ? 'its' : 'theirs'} (the first at ${firstBad.toLocaleString('en-US')}): a player going backwards through it would lose its place.`
            );
        if (p < data.length && p + 11 > data.length) warnings.push(`It ends with ${bytesLabel(data.length - p)}, too few for a tag.`);

        // What's in them.
        const frames: Frame[] = [];
        const sound: SoundPart[] = [];
        let videoCodec = -1;
        let vp6Adjust: number | null = null;
        let avc: AvcConfig | null = null;
        let avcConfig: Uint8Array | null = null;
        let avcProblem = '';
        let commands = 0;
        const others = new Map<number, number>();
        let encrypted = 0;
        let streams = 0;
        let backwards = 0;
        const lastTime = new Map<number, number>();
        const metadata: { name: AmfValue; value: AmfValue | null; at: number }[] = [];
        let metadataProblem = '';
        const codecsChanged = new Set<string>();
        for (const t of tags) {
            const body = data.subarray(t.at + 11, t.at + 11 + t.size);
            if (t.encrypted) encrypted++;
            if (t.stream) streams++;
            if (t.type === 8 || t.type === 9) {
                if (t.time < (lastTime.get(t.type) ?? 0)) backwards++;
                lastTime.set(t.type, t.time);
            }
            if (!t.size || t.encrypted) continue;
            if (t.type === 8) {
                const format = body[0] >> 4;
                if (sound.length && sound[0].flags >> 4 !== format) codecsChanged.add('sound');
                if (format === 10) {
                    if (body.length >= 2) sound.push({ flags: body[0], data: body.subarray(2), aacType: body[1] });
                } else sound.push({ flags: body[0], data: body.subarray(1) });
            } else if (t.type === 9) {
                const kind = body[0] >> 4;
                const codec = body[0] & 15;
                if (kind === 5) {
                    commands++;
                    continue;
                }
                if (videoCodec < 0) videoCodec = codec;
                else if (codec !== videoCodec) {
                    codecsChanged.add('video');
                    continue;
                }
                const key = kind === 1 || kind === 4;
                if (codec === 7) {
                    if (body.length < 5) continue;
                    const packet = body[1];
                    const composition = (((body[2] << 16) | (body[3] << 8) | body[4]) << 8) >> 8;
                    if (packet === 0) {
                        avcConfig = body.subarray(5);
                        try {
                            avc = readAvcConfig(avcConfig);
                        } catch (e) {
                            avcProblem = e instanceof Error ? e.message : String(e);
                        }
                    } else if (packet === 1) frames.push({ data: body.subarray(5), key, time: t.time + composition });
                } else if (codec === 4 || codec === 5) {
                    if (body.length < 2) continue;
                    vp6Adjust ??= body[1];
                    frames.push({ data: body.subarray(2), key, time: t.time });
                } else frames.push({ data: body.subarray(1), key, time: t.time });
            } else if (t.type === 18) {
                if (metadata.length) continue;
                const reader = new AmfReader(data, t.at + 11, t.at + 11 + t.size, 'as3');
                try {
                    while (reader.pos < t.at + 11 + t.size) {
                        const at = reader.pos;
                        const name = reader.read0('', 0);
                        if (reader.pos >= t.at + 11 + t.size) {
                            metadata.push({ name, value: null, at });
                            break;
                        }
                        const value = reader.read0(name.type === 'String' ? name.text : 'value', 0);
                        metadata.push({ name, value, at });
                    }
                } catch (e) {
                    // The marker that ends an object, left over after the data: FFmpeg's and Flash's readers stop there too.
                    if (e instanceof Stop && /\(0x09\), outside one/.test(e.message) && metadata.length) metadataProblem = '';
                    else if (e instanceof Cut || e instanceof Stop) metadataProblem = e.message;
                    else throw e;
                }
            } else others.set(t.type, (others.get(t.type) ?? 0) + 1);
        }
        if (encrypted) warnings.push(`${encrypted.toLocaleString('en-US')} of its tags are marked encrypted (Flash Access’s protection): they can’t be read without its key.`);
        if (streams) warnings.push(`${streams.toLocaleString('en-US')} of its tags have a stream ID other than the 0 FLV always has.`);
        if (others.size) warnings.push(`It has tags of types FLV doesn’t have (${[...others].map(([k, n]) => `${k}, ${n.toLocaleString('en-US')} of them`).join('; ')}): a player skips them.`);
        if (backwards) warnings.push(`${backwards.toLocaleString('en-US')} of its sound or video tags are timed before the tag of their kind before them.`);
        for (const k of codecsChanged) warnings.push(`Its ${k} changes format partway through: only the first format’s is ${k === 'video' ? 'shown' : 'played'}.`);
        if (metadataProblem) warnings.push(`Its metadata can’t all be read: ${metadataProblem}`);
        const hasVideo = cutType === 9 || tags.some((t) => t.type === 9);
        const hasSound = cutType === 8 || tags.some((t) => t.type === 8);
        if (flags & 1 && !hasVideo) warnings.push('Its header says it has video, but it has no video tags.');
        if (!(flags & 1) && hasVideo) warnings.push('It has video tags, but its header says it has no video: some players won’t show them.');
        if (flags & 4 && !hasSound) warnings.push('Its header says it has sound, but it has no sound tags.');
        if (!(flags & 4) && hasSound) warnings.push('It has sound tags, but its header says it has no sound: some players won’t play them.');

        // The metadata, by name.
        const meta = metadata.find((m) => m.name.text === 'onMetaData')?.value ?? null;
        const metaValue = (name: string) => meta?.children?.find((c) => c.name === name)?.value;
        const metaNumber = (name: string) => {
            const v = metaValue(name);
            return typeof v?.raw === 'number' && Number.isFinite(v.raw) ? v.raw : null;
        };
        // How long it is: as its metadata says, or to the last sound or video tag's time.
        const lastTag = tags.reduce((m, t) => (t.type === 8 || t.type === 9 ? Math.max(m, t.time) : m), 0);
        const said = metaNumber('duration');
        const length = said !== null && said > 0 ? said * 1000 : lastTag;

        // Its index of key frames: each place should be a video tag's, and a key frame's.
        const positions = metaValue('keyframes')?.children?.find((c) => c.name === 'filepositions')?.value.children ?? [];
        if (positions.length) {
            const keyAt = new Set(tags.filter((t) => t.type === 9 && t.size && (data[t.at + 11] >> 4 === 1 || data[t.at + 11] >> 4 === 4)).map((t) => t.at));
            const tagAt = new Set(tags.map((t) => t.at));
            const wrong = positions.filter((c) => typeof c.value.raw !== 'number' || !keyAt.has(c.value.raw));
            if (wrong.length) {
                const first = wrong[0].value.raw;
                warnings.push(
                    `${wrong.length.toLocaleString('en-US')} of the ${positions.length.toLocaleString('en-US')} places its metadata gives for key frames ${wrong.length === 1 ? 'isn’t one' : 'aren’t'} (the first, ${String(first)}, ${typeof first === 'number' && tagAt.has(first) ? 'is another tag' : 'isn’t where a tag starts'}): a player seeking with the index lands in the wrong place.`
                );
            }
        }

        // The summary.
        const summary: [string, string][] = [];
        if (hasVideo && videoCodec >= 0)
            summary.push(['Video', `${VIDEO_CODECS[videoCodec] ?? `codec ${videoCodec}`}${avc ? `, ${profileName(avc.profile)} at level ${(avc.level / 10).toFixed(1)}` : ''}`]);
        const aacConfig = sound.find((p) => p.aacType === 0)?.data;
        if (aacConfig && aacConfig.length >= 2) {
            // FLV always marks AAC as 44 kHz stereo: what it is is in its own configuration.
            const rates = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
            const rate = rates[((aacConfig[0] & 7) << 1) | (aacConfig[1] >> 7)];
            const channels = (aacConfig[1] >> 3) & 15;
            summary.push(['Sound', `AAC${rate ? `, ${rate.toLocaleString('en-US')} Hz` : ''}${channels === 1 ? ', mono' : channels === 2 ? ', stereo' : channels ? `, ${channels} channels` : ''}`]);
        } else if (sound.length) {
            const f = sound[0].flags;
            const format = f >> 4;
            summary.push([
                'Sound',
                `${SOUND_FORMATS[format] ?? `format ${format}`}${format === 10 || format === 2 || format === 14 ? '' : `, ${soundRate(f).toLocaleString('en-US')} Hz, ${f & 2 ? 16 : 8}-bit`}, ${f & 1 ? 'stereo' : 'mono'}`,
            ]);
        }
        summary.push(['Length', time(length)]);
        {
            const keys = frames.filter((f) => f.key).length;
            if (frames.length) summary.push(['Frames', `${frames.length.toLocaleString('en-US')} (${keys.toLocaleString('en-US')} key frame${keys === 1 ? '' : 's'})`]);
        }
        if (commands) summary.push(['Commands', `${commands.toLocaleString('en-US')} (video tags that are a player’s instructions, not pictures)`]);
        const made = metaValue('metadatacreator') ?? metaValue('creator') ?? metaValue('encoder');
        if (made?.type === 'String') summary.push(['Made with', made.text]);
        summary.push(['Tags', tags.length.toLocaleString('en-US')]);

        // The fields: each tag, its parts, and the size after it.
        const budget = { left: 40_000 };
        for (const [i, t] of tags.entries()) {
            const body = data.subarray(t.at + 11, t.at + 11 + t.size);
            const total = 11 + t.size + (t.after === null ? 0 : 4);
            if (i === MOST_TAGS) {
                const rest = tags.slice(i);
                fields.push(
                    field(
                        `Tags ${(i + 1).toLocaleString('en-US')} to ${tags.length.toLocaleString('en-US')}`,
                        t.at,
                        end - t.at,
                        `${rest.length.toLocaleString('en-US')} tags`,
                        'Too many to list one by one.'
                    )
                );
                break;
            }
            const kind = TAG_TYPES[t.type] ?? `type ${t.type}`;
            let what = time(t.time);
            const parts: Field[] = [
                field('Type', t.at, 1, `${kind}${t.encrypted ? ', encrypted' : ''}`, 'The low 5 bits; bit 5 says it’s encrypted.'),
                field('Size', t.at + 1, 3, bytesLabel(t.size)),
                field('Time', t.at + 4, 4, `${time(t.time)} (${t.time.toLocaleString('en-US')} ms)`, '24 bits, then a byte for the 8 above them.'),
                field('Stream ID', t.at + 8, 3, t.stream, 'Always 0.'),
            ];
            const d = t.at + 11;
            if (t.type === 9 && t.size && !t.encrypted) {
                const ft = body[0] >> 4;
                const codec = body[0] & 15;
                what += `, ${FRAME_TYPES[ft] ?? `kind ${ft}`}`;
                parts.push(field('Frame type and codec', d, 1, `${FRAME_TYPES[ft] ?? ft}, ${VIDEO_CODECS[codec] ?? codec}`));
                if (codec === 7 && t.size >= 5) {
                    parts.push(
                        field('AVC packet', d + 1, 1, ['configuration', 'frame', 'end of the sequence'][body[1]] ?? body[1]),
                        field('Composition time', d + 2, 3, `${(((body[2] << 16) | (body[3] << 8) | body[4]) << 8) >> 8} ms`, 'How much later than its time it’s shown.')
                    );
                    parts.push(field(body[1] === 0 ? 'Configuration (avcC)' : 'NAL units', d + 5, t.size - 5, bytesLabel(t.size - 5)));
                } else if ((codec === 4 || codec === 5) && t.size >= 2) {
                    parts.push(field('Crop', d + 1, 1, `${body[1] >> 4} across, ${body[1] & 15} down`, 'How many pixels of the decoded picture aren’t shown, at the right and the bottom.'));
                    parts.push(field('Frame', d + 2, t.size - 2, bytesLabel(t.size - 2), codec === 5 ? 'Where the alpha starts (24 bits), the picture, then the alpha.' : undefined));
                } else if (ft === 5 && t.size >= 2) parts.push(field('Command', d + 1, 1, ['start of a seek', 'end of a seek'][body[1]] ?? body[1]));
                else if (t.size > 1) parts.push(field('Frame', d + 1, t.size - 1, bytesLabel(t.size - 1)));
            } else if (t.type === 8 && t.size && !t.encrypted) {
                const format = body[0] >> 4;
                what += `, ${SOUND_FORMATS[format] ?? `format ${format}`}`;
                parts.push(
                    field(
                        'Format',
                        d,
                        1,
                        `${SOUND_FORMATS[format] ?? format}; ${soundRate(body[0]).toLocaleString('en-US')} Hz, ${body[0] & 2 ? 16 : 8}-bit, ${body[0] & 1 ? 'stereo' : 'mono'}`,
                        'The format (4 bits), the rate (2), the sample size (1) and the channels (1).'
                    )
                );
                if (format === 10 && t.size >= 2) parts.push(field('AAC packet', d + 1, 1, body[1] === 0 ? 'configuration' : 'frame'), field('Data', d + 2, t.size - 2, bytesLabel(t.size - 2)));
                else if (t.size > 1) parts.push(field('Data', d + 1, t.size - 1, bytesLabel(t.size - 1)));
            } else if (t.type === 18 && metadata.length && metadata[0].at === d) {
                for (const m of metadata) {
                    parts.push(amfField('Name', m.name.at, m.name, [], budget));
                    if (m.value) parts.push(amfField(m.name.text || 'Value', m.value.at, m.value, [], budget));
                }
                const read = metadata.reduce((n, m) => Math.max(n, (m.value ?? m.name).at + (m.value ?? m.name).length), d);
                if (read < d + t.size) parts.push(field('Not read', read, d + t.size - read, bytesLabel(d + t.size - read)));
                what = metadata[0].name.text || what;
            } else if (t.size) parts.push(field('Data', d, t.size, bytesLabel(t.size)));
            if (t.after !== null) parts.push(field('Size of the tag', d + t.size, 4, bytesLabel(t.after), 'Of the tag before it, header and all: 11 bytes more than its data.'));
            fields.push({ name: `${kind} ${(i + 1).toLocaleString('en-US')}`, offset: t.at, length: total, value: what, children: parts });
        }

        // The metadata, as a table.
        const rows: TableRow[] = [];
        const walk = (v: AmfValue) => {
            if (rows.length >= 10_000) return;
            rows.push({ group: 'Metadata', cells: { path: v.path, type: v.type, value: v.text.length > 300 ? `${v.text.slice(0, 300)}…` : v.text } });
            if (!v.target) for (const c of v.children ?? []) walk(c.value);
        };
        for (const m of metadata) if (m.value) walk(m.value);

        // The sound, to play and to save.
        const entries: Entry[] = [];
        let clip: ReturnType<typeof soundOf> | null = null;
        if (sound.length) {
            clip = soundOf(sound, length / 1000);
            if ('why' in clip) summary.push(['Sound played', `no: ${clip.why}`]);
            else {
                const firstSound = tags.find((t) => t.type === 8)!;
                entries.push({
                    name: `sound.${clip.ext}`,
                    label: `sound.${clip.ext}`,
                    offset: firstSound.at,
                    size: clip.clip.wav.length,
                    data: clip.clip.wav,
                    ...(clip.ext === 'mp3' ? { format: 'mp3' } : {}),
                });
            }
        }
        const audio = clip && !('why' in clip) ? clip.clip : undefined;

        // The video.
        let video: Preview | null = null;
        let videoProblem = '';
        if (frames.length) {
            const fps = metaNumber('framerate') ?? metaNumber('videoframerate') ?? (length > 0 ? (frames.length * 1000) / length : 25);
            if (videoCodec === 7) {
                if (!avc) videoProblem = avcProblem ? `it can’t be decoded: ${avcProblem}` : 'it has no H.264 configuration before its frames';
                else {
                    checkPixels(avc.width, avc.height, 'Its picture');
                    const player = new AvcPlayer({ codec: avc.codec, description: avcConfig!, optimizeForLatency: false }, frames);
                    video = { kind: 'video', width: avc.width, height: avc.height, frameCount: frames.length, fps, frame: (i) => player.frame(i), ...(audio ? { audio } : {}) };
                }
            } else if (videoCodec >= 2 && videoCodec <= 6) {
                if (!wasm) videoProblem = 'the decoders couldn’t be loaded';
                else {
                    try {
                        const player = new WasmPlayer(wasm, videoCodec, vp6Adjust === null ? new Uint8Array(0) : Uint8Array.of(vp6Adjust), frames);
                        const first = player.frame(0);
                        if (!('rgba' in first)) throw new Error('its first frame gave no picture');
                        const width = first.width ?? 0;
                        const height = first.height ?? 0;
                        video = {
                            kind: 'video',
                            width,
                            height,
                            frameCount: frames.length,
                            fps,
                            frame: (i) => player.frame(i),
                            ...(videoCodec === 5 ? { transparent: true } : {}),
                            ...(audio ? { audio } : {}),
                        };
                        summary.splice(1, 0, ['Picture', `${width} × ${height}`]);
                    } catch (e) {
                        videoProblem = `it can’t be decoded: ${e instanceof Error ? e.message : String(e)}`;
                    }
                }
            } else videoProblem = `its codec (${VIDEO_CODECS[videoCodec] ?? videoCodec}) isn’t one there’s a decoder for`;
            if (avc) summary.splice(1, 0, ['Picture', `${avc.width} × ${avc.height}`]);
            if (videoProblem) warnings.push(`Its video isn’t shown: ${videoProblem}.`);
        }

        const items: { title: string; preview: Preview }[] = [];
        if (video) items.push({ title: 'Video', preview: video });
        else if (audio) items.push({ title: 'Sound', preview: { kind: 'audio', ...audio } });
        if (rows.length)
            items.push({
                title: 'Metadata',
                preview: {
                    kind: 'table',
                    columns: [
                        { key: 'path', label: 'Name' },
                        { key: 'type', label: 'Type' },
                        { key: 'value', label: 'Value' },
                    ],
                    groups: ['Metadata'],
                    rows,
                },
            });
        return {
            title: `Flash Video (FLV)${videoCodec >= 0 ? `, ${VIDEO_CODECS[videoCodec] ?? `codec ${videoCodec}`}` : sound.length ? ', sound only' : ''}`,
            summary,
            fields,
            entries,
            end,
            warnings,
            ...(items.length ? { preview: items.length === 1 ? items[0].preview : { kind: 'stack' as const, items } } : {}),
        };
    },
};

export default parser;
