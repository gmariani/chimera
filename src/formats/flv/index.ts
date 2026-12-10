import { bytesLabel, field } from '../../core/bytes';
import { checkPixels } from '../../core/limits';
import type { Entry, Field, FormatParser, Preview, TableRow } from '../../core/types';
import { amfField, AmfReader, Cut, Stop, type AmfValue } from '../sol/amf';
import { SOUND_FORMATS, soundOf, soundRate, type SoundPart } from './audio';
import { profileName, readAvcConfig, type AvcConfig } from './avc';
import {
    AAC_RATES,
    annotateMetadata,
    fieldCount,
    fileHeaderFields,
    FRAME_TYPES,
    pictureSize,
    soundFields,
    TAG_TYPES,
    tagHeaderFields,
    time,
    VIDEO_CODECS,
    videoFields,
    type Problems,
    type TagContext,
} from './fields';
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
 * See Adobe's "Video File Format Specification", version 10.1 (2010), annex E (FLV); fields.ts names the parts, down
 * to what's inside the sound and video, and cites what each follows. Checked against FFmpeg (ffprobe's packets and
 * ffmpeg's decoded frames) on real files.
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

/** Tags past this many aren't listed one by one. */
const MOST_TAGS = 5000;
/** Fields the tags' data is broken into, at most: past it, each tag's sound or video is one field. */
const MOST_FIELDS = 60_000;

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

/** What's found wrong inside tags, said once for all the tags it's found in: what it is, and what it does. */
const PROBLEMS: Record<string, [string, string]> = {
    mp3: ['have bytes where an MP3 frame should start that aren’t one', 'a player skips them, or plays a click'],
    nal: ['have an H.264 NAL unit that says it’s longer than what’s left of its tag', 'the browser can’t decode the frame'],
    block: ['have a Screen Video block that says it’s longer than what’s left of its tag', 'the picture is left part drawn'],
    cut: ['have a video frame whose header runs past the end of its tag', 'the frame can’t be decoded'],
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
                value: `FLV 1, ${[flags & 4 ? 'sound' : '', flags & 1 ? 'video' : ''].filter(Boolean).join(' and ') || 'nothing'}`,
                note: 'Says the file is FLV, and what it has.',
                term: 'FLV header',
                children: fileHeaderFields(data, start),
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
            fields.push(field('Size of the tag before', p, 4, bytesLabel(view.getUint32(p)), 'There’s no tag before the first: 0.', 'PreviousTagSize0', view.getUint32(p)));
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
        type Script = { name: AmfValue; value: AmfValue | null; at: number }[];
        /** Each script-data tag's names and values, by where the tag starts. */
        const scripts = new Map<number, Script>();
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
                if (scripts.size >= MOST_TAGS) continue;
                const script: Script = [];
                scripts.set(t.at, script);
                const reader = new AmfReader(data, t.at + 11, t.at + 11 + t.size, 'as3');
                try {
                    while (reader.pos < t.at + 11 + t.size) {
                        const at = reader.pos;
                        const name = reader.read0('', 0);
                        if (reader.pos >= t.at + 11 + t.size) {
                            script.push({ name, value: null, at });
                            break;
                        }
                        const value = reader.read0(name.type === 'String' ? name.text : 'value', 0);
                        script.push({ name, value, at });
                    }
                } catch (e) {
                    // The marker that ends an object, left over after the data: FFmpeg's and Flash's readers stop there too.
                    if (e instanceof Stop && /\(0x09\), outside one/.test(e.message) && script.length) {
                        // Read as far as players read.
                    } else if (e instanceof Cut || e instanceof Stop)
                        metadataProblem ||=
                            scripts.size === 1
                                ? `Its metadata can’t all be read: ${e.message}`
                                : `Its script data (tag ${(tags.indexOf(t) + 1).toLocaleString('en-US')}) can’t all be read: ${e.message}`;
                    else throw e;
                }
            } else others.set(t.type, (others.get(t.type) ?? 0) + 1);
        }
        if (encrypted) warnings.push(`${encrypted.toLocaleString('en-US')} of its tags are marked encrypted (Flash Access’s protection): they can’t be read without its key.`);
        if (streams) warnings.push(`${streams.toLocaleString('en-US')} of its tags have a stream ID other than the 0 FLV always has.`);
        if (others.size) warnings.push(`It has tags of types FLV doesn’t have (${[...others].map(([k, n]) => `${k}, ${n.toLocaleString('en-US')} of them`).join('; ')}): a player skips them.`);
        if (backwards) warnings.push(`${backwards.toLocaleString('en-US')} of its sound or video tags are timed before the tag of their kind before them.`);
        for (const k of codecsChanged) warnings.push(`Its ${k} changes format partway through: only the first format’s is ${k === 'video' ? 'shown' : 'played'}.`);
        if (metadataProblem) warnings.push(metadataProblem);
        const hasVideo = cutType === 9 || tags.some((t) => t.type === 9);
        const hasSound = cutType === 8 || tags.some((t) => t.type === 8);
        if (flags & 1 && !hasVideo) warnings.push('Its header says it has video, but it has no video tags.');
        if (!(flags & 1) && hasVideo) warnings.push('It has video tags, but its header says it has no video: some players won’t show them.');
        if (flags & 4 && !hasSound) warnings.push('Its header says it has sound, but it has no sound tags.');
        if (!(flags & 4) && hasSound) warnings.push('It has sound tags, but its header says it has no sound: some players won’t play them.');

        // The metadata, by name: the first script data's.
        const metadata = scripts.values().next().value ?? [];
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
            const rate = AAC_RATES[((aacConfig[0] & 7) << 1) | (aacConfig[1] >> 7)];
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
        const problems: Problems = new Map();
        const ctx: TagContext = { number: 0, detail: true, mp3Carry: 0, nalLength: 4, problems };
        let detailLeft = MOST_FIELDS;
        const first = (type: number) => tags.find((t) => t.type === type && t.size && !t.encrypted);
        const soundFormat = first(8) ? data[first(8)!.at + 11] >> 4 : -1;
        let listedScripts = 0;
        const keyTag = tags.find((t) => t.type === 9 && t.size && !t.encrypted && data[t.at + 11] >> 4 === 1);
        const picture = keyTag ? pictureSize(data, keyTag.at + 11, keyTag.size) : null;
        for (const [i, t] of tags.entries()) {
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
            ctx.number = i + 1;
            ctx.detail = detailLeft > 0;
            const kind = TAG_TYPES[t.type] ?? `type ${t.type}`;
            let what = time(t.time);
            const parts: Field[] = tagHeaderFields(data, t.at);
            const d = t.at + 11;
            const body = data.subarray(d, d + t.size);
            if (t.type === 9) {
                const inside = videoFields(data, d, t.size, t.encrypted, ctx);
                if (t.size) what += `, ${FRAME_TYPES[body[0] >> 4] ?? `kind ${body[0] >> 4}`}`;
                parts.push(...inside);
            } else if (t.type === 8) {
                if (t.size) what += `, ${SOUND_FORMATS[body[0] >> 4] ?? `format ${body[0] >> 4}`}`;
                parts.push(...soundFields(data, d, t.size, t.encrypted, ctx));
            } else if (t.type === 18 && scripts.has(t.at) && !t.encrypted) {
                const script = scripts.get(t.at)!;
                const notes = listedScripts++ === 0;
                for (const m of script) {
                    const name = amfField('Name', m.name.at, m.name, [], budget);
                    name.note = 'What the data is: onMetaData describes the movie, and is read before it plays; onCuePoint marks a time in it.';
                    parts.push(name);
                    if (m.value) {
                        const value = amfField(m.name.text || 'Value', m.value.at, m.value, [], budget);
                        if (notes && m.name.text === 'onMetaData') {
                            value.note = 'The movie’s properties, by name.';
                            const [width, height] = avc ? [avc.width, avc.height] : (picture ?? [0, 0]);
                            annotateMetadata(value, { fileSize: data.length, lastTag, videoCodec, soundFormat, width, height });
                        }
                        parts.push(value);
                    }
                }
                const read = script.reduce((n, m) => Math.max(n, (m.value ?? m.name).at + (m.value ?? m.name).length), d);
                if (read < d + t.size) parts.push(field('Not read', read, d + t.size - read, bytesLabel(d + t.size - read), 'After the script data’s last value: players stop before it.'));
                what = script[0]?.name.text || what;
            } else if (t.size) parts.push(field('Data', d, t.size, bytesLabel(t.size), t.encrypted ? 'Encrypted: it can’t be read without the key.' : 'Data of a type FLV doesn’t have.'));
            if (t.after !== null)
                parts.push(field('Size of the tag', d + t.size, 4, bytesLabel(t.after), 'Of the tag before it, header and all: 11 bytes more than its data.', `PreviousTagSize${i + 1}`, t.after));
            if (ctx.detail) detailLeft -= fieldCount(parts);
            fields.push({ name: `${kind} ${(i + 1).toLocaleString('en-US')}`, offset: t.at, length: total, value: what, term: `Tag${i + 1}`, children: parts });
        }
        for (const [kind, p] of problems) {
            const [what, why] = PROBLEMS[kind];
            warnings.push(`${p.count.toLocaleString('en-US')} of its tags ${p.count === 1 ? what.replace(/^have /, 'has ') : what} (the first is tag ${p.first.toLocaleString('en-US')}): ${why}.`);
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
                        videoProblem = `it can’t be decoded: ${(e instanceof Error ? e.message : String(e)).replace(/\.$/, '')}`;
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
