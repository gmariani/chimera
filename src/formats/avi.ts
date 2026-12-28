import { Bytes, bytesLabel, field } from '../core/bytes';
import { FieldReader, glimpse, n, numberText, plural, quoted, textOf } from '../core/field-reader';
import { Listed, type Room } from '../core/listed';
import { checkBytes, checkPixels } from '../core/limits';
import { stepBudget, stepFields } from '../core/steps';
import type { AudioClip, Entry, Field, FormatParser, Preview } from '../core/types';
import { indexFields, mainHeader, openDmlIndex, paletteChange, screenProperties, streamHeader } from './avi-fields';
import { sniffAvi } from './avi-sniff';
import { drawIndexed, drawRle, drawTrueColor, strideOf, type Problem, type VideoFormat } from './avi-video';
import { bitmapRleSteps } from './bitmap-steps';
import { dibColors, dibHeader, dibMasks } from './dib';
import { infoList, junk, listType, riffChunks, riffHeader, type ChunkSaid, type ChunkWalk, type RiffChunk } from './riff-fields';
import { decodeImaWav, decodeMsAdpcm, MS_COEFFICIENTS } from './wav';
import { channelsText, soundFormatName, WAV_IMA_ADPCM, WAV_MP3, WAV_MS_ADPCM, WAV_PCM, waveFormat, type WaveFormat } from './wave-format';
import { wav } from './westwood/adpcm';

/**
 * AVI video (Audio Video Interleave), Microsoft's movie file from Video for Windows (1992) on: the animations in
 * Windows' own programs (copying files, searching) and installers, and most PC video of the 1990s.
 *
 * A RIFF file of the form "AVI ": chunks of a 4-letter ID, a u32 size and the data, padded to an even length, and lists
 * of more chunks ("LIST", a size, a 4-letter form). First the "hdrl" list: the main header ("avih": the time a frame
 * takes in microseconds, flags, frames, streams, the size), then a "strl" list for each stream with its header ("strh":
 * video or sound, its codec, its rate as a fraction, its length) and its format ("strf": a bitmap header and palette
 * for video, a WAVEFORMATEX for sound). Then the "movi" list: the streams' data, each chunk named for its stream's
 * number and what it holds ("00dc" a compressed frame of stream 0, "00db" an uncompressed one, "00pc" a palette change,
 * "01wb" sound), sometimes grouped in "rec " lists. Last, an index ("idx1": each chunk's ID, flags, where it is and its
 * size; flag 0x10 marks a key frame, one drawn without the frames before it). Files over 1 GB go on in "AVIX" RIFFs
 * after the first (OpenDML).
 *
 * See Microsoft's "AVI RIFF File Reference" (https://learn.microsoft.com/windows/win32/directshow/avi-riff-file-reference),
 * AVIMAINHEADER, AVISTREAMHEADER, AVIOLDINDEX and AVIPALCHANGE (https://learn.microsoft.com/windows/win32/api/aviriff/,
 * https://learn.microsoft.com/windows/win32/api/vfw/ns-vfw-avipalchange), and OpenDML's AVI File Format Extensions 1.02
 * for AVIX. The fields are in avi-fields.ts, riff-fields.ts, wave-format.ts and dib.ts.
 */

const VIDEO_CODECS: Record<string, string> = {
    cvid: 'Cinepak',
    CVID: 'Cinepak',
    msvc: 'Microsoft Video 1',
    MSVC: 'Microsoft Video 1',
    CRAM: 'Microsoft Video 1',
    cram: 'Microsoft Video 1',
    IV31: 'Indeo 3',
    IV32: 'Indeo 3',
    IV41: 'Indeo 4',
    IV50: 'Indeo 5',
    ULTI: 'IBM UltiMotion',
    MJPG: 'Motion JPEG',
    DIV3: 'DivX 3 (MPEG-4)',
    DIVX: 'DivX (MPEG-4)',
    DX50: 'DivX 5 (MPEG-4)',
    XVID: 'Xvid (MPEG-4)',
    H264: 'H.264',
    avc1: 'H.264',
    TSCC: 'TechSmith screen capture',
    smc: 'Apple Graphics',
    rpza: 'Apple Video',
};
/** How many of the movie's chunks are listed, and how many fields they may take. */
const MOVIE_ROOM = { fields: 20_000, files: 4_000 };
/** The index's flag for a key frame: one drawn on its own, not over the frames before it. */
const KEY_FLAG = 0x10;

interface Stream {
    number: number;
    type: string;
    handler: string;
    scale: number;
    rate: number;
    length: number;
    name?: string;
    video?: VideoFormat & { colors: Uint8Array; codec: string; drawn: boolean };
    sound?: WaveFormat;
    /** Its chunks in the movie data, in order: where the data is, its size, and what it holds ("db", "dc", "pc", "wb"). */
    chunks: { at: number; size: number; kind: string }[];
}

const STREAM_TYPES: Record<string, string> = { vids: 'video', auds: 'sound', txts: 'subtitles', mids: 'MIDI' };
/** What a chunk of the movie holds, by its ID's last two letters. */
const MOVIE_CHUNKS: Record<string, [name: string, note: string, rest: string]> = {
    dc: ['compressed frame', 'One picture, compressed.', 'The picture, in the form its codec has.'],
    db: ['frame', 'One picture, not compressed.', 'The picture’s pixels, a row at a time.'],
    wb: ['sound', 'The sound to play next.', 'The sound, stored as the stream’s format says.'],
    tx: ['subtitle', 'Text to show.', 'The text.'],
};

const parser: FormatParser = {
    parse(data, context) {
        if (!sniffAvi(data)) throw new Error('This isn’t an AVI video: it doesn’t start with RIFF and the form "AVI ".');
        const b = new Bytes(data);
        const warnings: string[] = [];
        const said = new Set<string>();
        const once = (text: string) => {
            if (!said.has(text)) warnings.push(text);
            said.add(text);
        };
        const streams: Stream[] = [];
        let main: { frames: number; streams: number; width: number; height: number; microseconds: number } | null = null;
        let movi = 0;
        let moviCount = 0;
        let index: { at: number; size: number } | null = null;
        let extended = 0;

        const walk: ChunkWalk = { data, warn: once, unknown: 'Not one the AVI format has, so players skip it.' };

        // A stream's list: its header, its format, its name.
        const readStream = (c: RiffChunk, r: FieldReader): ChunkSaid => {
            const s: Stream = { number: streams.length, type: '', handler: '', scale: 0, rate: 0, length: 0, chunks: [] };
            streams.push(s);
            let sawFormat = false;
            const inside = riffChunks(walk, r.at, c.end, 'in a stream’s list ', (k, kr) => {
                if (k.id === 'strh' && k.size >= 48) {
                    const t = k.start;
                    s.type = b.ascii(t, 4);
                    s.handler = b.ascii(t + 4, 4).replace(/\0/g, '');
                    s.scale = b.u32(t + 20);
                    s.rate = b.u32(t + 24);
                    s.length = b.u32(t + 32);
                    streamHeader(kr, k.end);
                    return {
                        name: 'Stream header',
                        value: `${STREAM_TYPES[s.type] ?? s.type}${/^[ -~]+$/.test(s.handler) ? `, ${quoted(VIDEO_CODECS[s.handler] ?? s.handler)}` : ''}`,
                        note: 'What the stream holds, and how fast it plays.',
                        rest: ['After the header', 'More than the header has, so players skip it.'],
                    };
                }
                if (k.id === 'strf') {
                    sawFormat = true;
                    if (s.type === 'vids' && k.size >= 40) return videoFormat(s, k, kr);
                    if (s.type === 'auds' && k.size >= 14) {
                        s.sound = waveFormat(kr, k.end);
                        const f = s.sound;
                        return {
                            name: 'Sound format',
                            value: `${soundFormatName(f.tag) ?? `format ${f.tag}`}, ${channelsText(f.channels).toLowerCase()}, ${n(f.rate)} Hz`,
                            note: 'How the sound is stored, the same way as in a WAV file.',
                        };
                    }
                    return { name: 'Format', value: bytesLabel(k.size), note: 'How the stream’s data is stored, known to the program that plays it.' };
                }
                if (k.id === 'strn') {
                    s.name = textOf(data.subarray(k.start, k.end)).replace(/\0.*$/s, '');
                    if (k.size) kr.fixed('Text', undefined, k.size, 'The name, which ends in a 0.');
                    return { name: 'Stream name', value: quoted(glimpse(s.name)), note: 'What the stream is called.' };
                }
                if (k.id === 'strd') return { name: 'For the codec', value: bytesLabel(k.size), note: 'What the program that plays the stream needs besides, in its own form.' };
                if (k.id === 'indx') return openDmlIndex(k, kr);
                if (k.id === 'vprp') return screenProperties(k, kr);
                return junk(k);
            });
            if (!s.type) once(`Stream ${s.number} has no header ("strh"): what it holds can’t be told.`);
            else if (!sawFormat) once(`Stream ${s.number} has no format ("strf"): it can’t be played.`);
            r.fields.push(...inside);
            r.at = c.end;
            return { name: `Stream ${s.number}`, value: STREAM_TYPES[s.type] ?? s.type, note: 'One of the things that play together: the video, or a sound to go with it.', term: 'LIST strl' };
        };

        /** A video stream's format: a bitmap's header, and its colors. */
        const videoFormat = (s: Stream, c: RiffChunk, r: FieldReader): ChunkSaid => {
            const t = c.start;
            const size = c.size;
            const headerSize = b.u32(t);
            const width = b.i32(t + 4);
            const rawHeight = b.i32(t + 8);
            const bits = b.u16(t + 14);
            const compression = b.u32(t + 16);
            const codec = compression > 3 ? b.ascii(t + 16, 4).replace(/\0/g, '') : '';
            const used = b.u32(t + 32);
            const colorCount = bits <= 8 ? Math.min(used || 2 ** bits, 256) : 0;
            const colorsAt = t + Math.max(40, Math.min(headerSize, size));
            const masksAt = t + 40;
            const masks: [number, number, number] =
                compression === 3 && size >= 52 ? [b.u32(masksAt), b.u32(masksAt + 4), b.u32(masksAt + 8)] : bits === 16 ? [0x7c00, 0x3e0, 0x1f] : [0xff0000, 0xff00, 0xff];
            const colors = new Uint8Array(768);
            const fit = Math.min(colorCount, Math.max(0, Math.floor((t + size - colorsAt) / 4)));
            for (let i = 0; i < fit; i++) colors.set([data[colorsAt + i * 4 + 2], data[colorsAt + i * 4 + 1], data[colorsAt + i * 4]], i * 3);
            if (fit < colorCount) once(`Stream ${s.number}’s format says it has ${colorCount} colors, but only ${fit} fit in it.`);
            const drawn =
                width > 0 &&
                rawHeight !== 0 &&
                ((compression === 0 && [1, 4, 8, 16, 24, 32].includes(bits)) ||
                    (compression === 1 && bits === 8) ||
                    (compression === 2 && bits === 4) ||
                    (compression === 3 && (bits === 16 || bits === 32)));
            s.video = { width, height: Math.abs(rawHeight), topDown: rawHeight < 0, bits, compression, masks, colors, codec, drawn };
            const method =
                ['uncompressed', 'RLE, 8 bits per pixel', 'RLE, 4 bits per pixel', 'uncompressed, with masks'][compression] ??
                `${quoted(codec)}${VIDEO_CODECS[codec] ? ` (${VIDEO_CODECS[codec]})` : ''}`;
            r.push(dibHeader(data, t, c.end));
            if (compression === 3 && headerSize === 40 && size >= 52) r.push(dibMasks(data, t, c.end)!);
            if (fit) r.push(dibColors(data, colorsAt, fit, false));
            r.at = t;
            for (const f of r.fields) r.at = Math.max(r.at, f.offset + f.length);
            return {
                name: 'Video format',
                value: `${n(width)} × ${n(Math.abs(rawHeight))}, ${bits} bits per pixel, ${method}`,
                note: 'How the pictures are stored: the same header that a Windows bitmap has, and the colors when there are 256 or fewer.',
                rest: ['Not read', 'More than the header and its colors take. Some codecs keep their own settings here.'],
            };
        };

        const steps = stepBudget();
        /** The movie data: each chunk to its stream. A "rec " list groups chunks that are read together. */
        const movieChunks = (from: number, to: number, listed: Listed, grouped: boolean): Field[] =>
            riffChunks(
                walk,
                from,
                to,
                'in the movie data ',
                (c, r) => {
                    if (c.id === 'LIST' && c.size >= 4) {
                        const form = listType(r, c);
                        if (form !== 'rec ' || grouped) return { name: `List ${JSON.stringify(form)}`, value: bytesLabel(c.size), note: walk.unknown, term: `LIST ${form}` };
                        r.fields.push(...movieChunks(r.at, c.end, new Listed('More chunks', undefined, listed.spare), true));
                        r.at = c.end;
                        return { name: 'Group of chunks', value: bytesLabel(c.size), note: 'Chunks to read from the disc in one go, as they play together.', term: 'LIST rec' };
                    }
                    if (/^ix/.test(c.id)) return openDmlIndex(c, r);
                    if (!/^\d\d$/.test(c.id.slice(0, 2))) return junk(c);
                    const number = Number(c.id.slice(0, 2));
                    const kind = c.id.slice(2);
                    const s = streams[number];
                    if (!s) {
                        once(`The movie data has chunks for stream ${number}, which its header doesn’t have.`);
                        return null;
                    }
                    s.chunks.push({ at: c.start, size: c.size, kind });
                    if (kind === 'pc') return paletteChange(c, r, number);
                    const packed = s.video?.compression;
                    if ((packed === 1 || packed === 2) && s.video?.drawn && kind !== 'wb' && c.size) {
                        r.push({
                            ...field(
                                'Data',
                                c.start,
                                Math.max(0, Math.min(c.end, data.length) - c.start),
                                bytesLabel(c.size),
                                'The picture, run-length compressed: runs of a color, colors as they are, and moves over what doesn’t change.'
                            ),
                            children: stepFields(data, c.start, c.end, Infinity, steps, (st) => bitmapRleSteps(st, packed === 1 ? 8 : 4, s.video!.topDown)),
                        });
                        r.at = c.end;
                    }
                    const [what, note, rest] = MOVIE_CHUNKS[kind] ?? [kind, 'Data of a kind the format doesn’t name.', 'What it holds.'];
                    return {
                        name: `Stream ${number}: ${what}`,
                        value: c.size ? bytesLabel(c.size) : 'Empty',
                        note: c.size || kind === 'wb' ? note : 'An empty frame: the one before it stays on the screen.',
                        rest: ['Data', rest],
                    };
                },
                listed
            );

        // The RIFF, and any AVIX RIFFs after it.
        const said4 = b.u32(4);
        let end = 8 + said4;
        if (end > data.length) {
            warnings.push(`It says it runs to ${bytesLabel(end)}, but the file ends at ${bytesLabel(data.length)}: it’s been cut short.`);
            end = data.length;
        }
        let sawHeaders = false;
        let room: Room = { ...MOVIE_ROOM, steps };
        const top = (c: RiffChunk, r: FieldReader): ChunkSaid | null => {
            if (c.id === 'idx1') {
                index = { at: c.start, size: c.size };
                r.fields.push(...indexFields(data, c));
                r.at = c.end;
                return { name: 'Index', value: plural(Math.floor(c.size / 16), 'entry'), note: 'Where every chunk of the movie is, so that a player can jump to any moment.' };
            }
            if (c.id !== 'LIST' || c.size < 4) return junk(c);
            const form = listType(r, c);
            const inner = r.at;
            r.at = c.end;
            if (form === 'hdrl') {
                sawHeaders = true;
                r.fields.push(
                    ...riffChunks(walk, inner, c.end, 'in the headers ', (h, hr) => {
                        if (h.id === 'avih' && h.size >= 40) {
                            main = mainHeader(hr, h.end);
                            return {
                                name: 'Main header',
                                value: `${plural(main.frames, 'frame')}, ${plural(main.streams, 'stream')}`,
                                note: 'What the whole movie is.',
                                rest: ['Not read', 'More than the header has.'],
                            };
                        }
                        if (h.id !== 'LIST' || h.size < 4) return junk(h);
                        const f = listType(hr, h);
                        if (f === 'strl') return readStream(h, hr);
                        if (f !== 'odml') return { name: `List ${JSON.stringify(f)}`, value: bytesLabel(h.size), note: walk.unknown, term: `LIST ${f}` };
                        hr.fields.push(
                            ...riffChunks(walk, hr.at, h.end, 'in the extended headers ', (o, or) => {
                                if (o.id !== 'dmlh' || o.size < 4) return junk(o);
                                const frames = or.u32('Frames', 'dwGrandFrames', { note: 'How many frames the whole movie has. The main header’s count stops at the first part.' });
                                return {
                                    name: 'Whole length',
                                    value: plural(frames, 'frame'),
                                    note: 'How long the movie is, over all its parts.',
                                    rest: ['Reserved', 'Room for later versions: zeros.'],
                                };
                            })
                        );
                        hr.at = h.end;
                        return { name: 'Extended headers', note: 'What OpenDML adds, for movies over 1 GB.', term: 'LIST odml' };
                    })
                );
                return { name: 'Headers', value: plural(streams.length, 'stream'), note: 'What the movie is made of, before any of it.', term: 'LIST hdrl' };
            }
            if (form === 'movi') {
                moviCount++;
                if (!movi) movi = c.start;
                const listed = new Listed('More chunks', undefined, room);
                r.fields.push(...movieChunks(inner, c.end, listed, false));
                room = listed.spare;
                return { name: 'Movie data', value: bytesLabel(c.size), note: 'The pictures and the sound, in turns, so that both arrive in time as the file is read.', term: 'LIST movi' };
            }
            if (form === 'INFO') {
                r.at = inner;
                return infoList(walk, c, r);
            }
            r.at = inner;
            return { name: `List ${JSON.stringify(form)}`, value: bytesLabel(c.size), note: walk.unknown, term: `LIST ${form}` };
        };
        const fields: Field[] = [riffHeader(data, 0, 'A video.'), ...riffChunks(walk, 12, end, '', top)];
        if (!sawHeaders) throw new Error('This isn’t an AVI video: it has no headers ("hdrl" list).');
        if (!main) throw new Error('This isn’t an AVI video: its headers have no main header ("avih").');
        const header = main as { frames: number; streams: number; width: number; height: number; microseconds: number };
        // OpenDML: the movie goes on in RIFFs of the form AVIX.
        while (end + 12 <= data.length && b.ascii(end, 4) === 'RIFF' && b.ascii(end + 8, 4) === 'AVIX') {
            const at = end;
            const size = b.u32(at + 4);
            const stop = Math.min(data.length, at + 8 + size);
            if (at + 8 + size > data.length) once(`The AVIX RIFF at ${at.toLocaleString('en-US')} says it’s ${bytesLabel(size)}, past the end of the file: it’s been cut short.`);
            extended++;
            const inside = riffChunks(walk, at + 12, stop, '', top);
            fields.push({
                name: `More of the movie (AVIX ${extended})`,
                offset: at,
                length: stop - at,
                value: bytesLabel(stop - at),
                note: 'Where the movie goes on: OpenDML keeps each part of a big file under 1 GB or so, for programs that can’t count further.',
                term: 'RIFF AVIX',
                children: [riffHeader(data, at, 'More of a video.'), ...inside],
            });
            end = stop;
        }

        if (header.streams !== streams.length)
            warnings.push(`Its main header says it has ${plural(header.streams, 'stream')}, but ${streams.length.toLocaleString('en-US')} ${streams.length === 1 ? 'is' : 'are'} described.`);
        if (!moviCount) warnings.push('It has no movie data ("movi" list): there’s nothing to play.');

        // The index: key frames, and whether it points where the chunks are. Its offsets count from the "movi" list's
        // form, as the spec has it, or (some writers) from the file's start.
        const keys = new Set<number>();
        if (index) {
            const { at, size } = index;
            const count = Math.floor(size / 16);
            const fits = (base: number, k: number) => {
                const p = base + b.u32(at + k * 16 + 8);
                return p + 8 <= data.length && b.ascii(p, 4) === b.ascii(at + k * 16, 4);
            };
            const base = count && fits(movi, 0) ? movi : count && fits(0, 0) ? 0 : movi;
            let wrong = 0;
            for (let k = 0; k < count; k++) {
                const e = at + k * 16;
                if (!fits(base, k)) {
                    if (b.ascii(e, 4) !== 'rec ') wrong++;
                    continue;
                }
                if (b.u32(e + 4) & KEY_FLAG) keys.add(base + b.u32(e + 8) + 8);
            }
            if (wrong) warnings.push(`${plural(wrong, 'entry')} of its index ${wrong === 1 ? 'points' : 'point'} where no such chunk is: a player that goes by the index would play the wrong data.`);
        }

        // The video: the first stream of it, drawn when it's a kind drawn here.
        const video = streams.find((s) => s.type === 'vids');
        const frames = video ? video.chunks.filter((c) => c.kind === 'db' || c.kind === 'dc') : [];
        if (video && !extended && header.frames !== frames.length)
            warnings.push(`Its main header says it has ${plural(header.frames, 'frame')}, but its video has ${frames.length.toLocaleString('en-US')}.`);
        if (video && video.length !== frames.length)
            warnings.push(`Stream ${video.number}’s header says it’s ${plural(video.length, 'frame')} long, but it has ${frames.length.toLocaleString('en-US')}.`);
        const fps = video && video.rate && video.scale ? video.rate / video.scale : header.microseconds ? 1e6 / header.microseconds : 0;

        let preview: Preview | undefined;
        const v = video?.video;
        if (video && v && v.drawn && frames.length && fps > 0) {
            checkPixels(v.width, v.height, 'Each frame');
            const indexed = v.bits <= 8;
            // The palette each frame is drawn with: the format's, then each palette change from where it comes.
            const palettes: Uint8Array[] = [v.colors];
            const paletteOf: number[] = [];
            let current = v.colors;
            for (const c of video.chunks) {
                if (c.kind === 'pc') {
                    const first = data[c.at];
                    const count = data[c.at + 1] || 256;
                    if (c.size < 4 + count * 4 || first + count > 256) {
                        once(
                            `A palette change in stream ${video.number} says it sets ${count} colors from ${first}, which ${first + count > 256 ? 'runs past the 256 a palette has' : 'is more than it holds'}.`
                        );
                    }
                    const next = current.slice();
                    for (let i = 0; i < count && first + i < 256 && 4 + i * 4 + 3 <= c.size; i++) next.set([data[c.at + 4 + i * 4], data[c.at + 5 + i * 4], data[c.at + 6 + i * 4]], (first + i) * 3);
                    palettes.push(next);
                    current = next;
                } else if (c.kind === 'db' || c.kind === 'dc') paletteOf.push(palettes.length - 1);
            }
            const rle = v.compression === 1 || v.compression === 2;
            const need = strideOf(v) * v.height;
            const problems = new Set<Problem>();
            let short = 0;
            if (!rle) for (const f of frames) if (f.size && f.size < need) short++;
            if (short) warnings.push(`${plural(short, 'frame')} ${short === 1 ? 'is' : 'are'} shorter than the ${bytesLabel(need)} an uncompressed frame takes: what’s missing is drawn black.`);

            // RLE frames are drawn over the one before, so the frames from a key frame (or the first) to the one asked for.
            const pixels = new Uint8Array(v.width * v.height);
            let drawnUpTo = -1;
            const keyBefore = (i: number) => {
                for (let k = i; k > 0; k--) if (keys.has(frames[k].at)) return k;
                return 0;
            };
            const lastWithData = (i: number) => {
                let k = i;
                while (k > 0 && !frames[k].size) k--;
                return k;
            };
            const draw = (i: number) => {
                const f = frames[i];
                if (rle) drawRle(data.subarray(f.at, f.at + f.size), pixels, v, problems);
                else drawIndexed(data.subarray(f.at, f.at + f.size), pixels, v);
            };
            const frameAt = (i: number) => {
                if (rle) {
                    if (i < drawnUpTo || drawnUpTo < 0) {
                        pixels.fill(0);
                        drawnUpTo = keyBefore(i) - 1;
                    }
                    for (let k = drawnUpTo + 1; k <= i; k++) draw(k);
                    drawnUpTo = i;
                } else if (indexed) {
                    pixels.fill(0);
                    draw(lastWithData(i));
                }
            };
            // Draw them all once now, to say what's wrong with any; playing draws them again as asked.
            if (rle) for (let i = 0; i < frames.length; i++) frameAt(i);
            const told: Record<Problem, string> = {
                'past-edge': 'Some RLE frames draw past the right edge of the picture: what’s past it isn’t drawn.',
                'past-end': 'Some RLE frames draw past the top of the picture: what’s past it isn’t drawn.',
                'no-end': 'Some RLE frames stop in the middle of a row, without the code that ends a picture: they’ve been cut short.',
                short: 'Some RLE frames end in the middle of a run of colors: they’ve been cut short.',
            };
            for (const p of problems) warnings.push(told[p]);

            const audio = soundOf(streams.find((s) => s.type === 'auds'));
            preview = {
                kind: 'video',
                width: v.width,
                height: v.height,
                frameCount: frames.length,
                fps,
                frame(i) {
                    if (!indexed) return { rgba: drawTrueColor(data.subarray(frames[lastWithData(i)].at, frames[lastWithData(i)].at + frames[lastWithData(i)].size), v) };
                    frameAt(i);
                    // Copies: what goes to the page is handed over, and gone from here after.
                    return { pixels: pixels.slice(), palette: palettes[paletteOf[i]].slice() };
                },
                ...(audio ? { audio } : {}),
            };
        }

        /** A sound stream's chunks, decoded, when it's a kind played here. */
        function soundOf(s: Stream | undefined): AudioClip | undefined {
            const f = s?.sound;
            if (!s || !f || !f.channels || !f.rate) return undefined;
            const parts = s.chunks.filter((c) => c.kind === 'wb');
            const total = checkBytes(
                parts.reduce((sum, c) => sum + c.size, 0),
                'Its sound'
            );
            const bytes = new Uint8Array(total);
            let p = 0;
            for (const c of parts) {
                bytes.set(data.subarray(c.at, c.at + c.size), p);
                p += c.size;
            }
            const { tag, channels, rate, blockAlign, bits } = f;
            if (tag === WAV_PCM && (bits === 8 || bits === 16)) {
                const samples = bits === 8 ? bytes : new Int16Array(bytes.buffer, 0, bytes.length >> 1);
                return { wav: wav(samples, rate, channels), sampleRate: rate, channels, bits, seconds: samples.length / channels / rate };
            }
            if (tag === WAV_MS_ADPCM && blockAlign > 7 * channels) {
                const samples = decodeMsAdpcm(bytes, channels, blockAlign, f.coefficients.length ? f.coefficients : MS_COEFFICIENTS);
                return { wav: wav(samples, rate, channels), sampleRate: rate, channels, bits: 16, seconds: samples.length / channels / rate };
            }
            if (tag === WAV_IMA_ADPCM && blockAlign > 4 * channels) {
                const samples = decodeImaWav(bytes, channels, blockAlign);
                return { wav: wav(samples, rate, channels), sampleRate: rate, channels, bits: 16, seconds: samples.length / channels / rate };
            }
            if (tag === WAV_MP3 && f.bytesPerSecond) return { wav: bytes, mime: 'audio/mpeg', sampleRate: rate, channels, bits: 16, seconds: total / f.bytesPerSecond };
            return undefined;
        }
        const sounds = streams.filter((s) => s.type === 'auds').map((s) => ({ s, clip: soundOf(s) }));
        if (!preview && sounds[0]?.clip) preview = { kind: 'audio', ...sounds[0].clip };

        const stem = (context.name ?? context.label ?? 'video').replace(/^.*[\\/]/, '').replace(/\.[^.]*$/, '');
        const entries: Entry[] = sounds
            .filter((x) => x.clip)
            .map(({ s, clip }) => ({ name: null, label: `${stem}-sound-${s.number}.${clip!.mime === 'audio/mpeg' ? 'mp3' : 'wav'}`, offset: 0, size: clip!.wav.length, data: clip!.wav }));

        const summary: [string, string][] = [];
        if (video) {
            const vf = video.video;
            const kind = !vf
                ? 'no format'
                : vf.compression === 1 || vf.compression === 2
                  ? `Microsoft RLE, ${vf.bits} bits per pixel`
                  : vf.compression === 0 || vf.compression === 3
                    ? `uncompressed, ${vf.bits} bits per pixel`
                    : `${VIDEO_CODECS[vf.codec] ?? JSON.stringify(vf.codec)}${vf.drawn ? '' : ', not drawn here'}`;
            summary.push(['Video', `${vf ? `${vf.width} × ${vf.height}, ` : ''}${kind}`]);
            summary.push(['Frames', `${frames.length.toLocaleString('en-US')} at ${numberText(Number(fps.toFixed(3)))} per second, ${fps ? (frames.length / fps).toFixed(2) : '?'} s`]);
        }
        for (const { s, clip } of sounds) {
            const f = s.sound;
            summary.push([
                sounds.length > 1 ? `Sound ${s.number}` : 'Sound',
                f
                    ? `${soundFormatName(f.tag) ?? `format ${f.tag}`}, ${channelsText(f.channels).toLowerCase()}, ${n(f.rate)} Hz${clip ? `, ${clip.seconds.toFixed(2)} s` : ', not played here'}`
                    : 'no format',
            ]);
        }
        const others = streams.filter((s) => s.type !== 'vids' && s.type !== 'auds');
        if (others.length) summary.push(['Other streams', others.map((s) => STREAM_TYPES[s.type] ?? JSON.stringify(s.type)).join(', ')]);

        return {
            title: 'Video (AVI)',
            summary,
            fields,
            preview,
            entries,
            end,
            warnings,
        };
    },
};

export default parser;
