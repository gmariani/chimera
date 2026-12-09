import { bytesLabel, field, hex } from '../../core/bytes';
import { append } from '../../core/math';
import type { Entry, Field, FormatParser } from '../../core/types';
import { headerFields, MODES, mpegCrc, mpegFrame, sideInfoFields, sideInfoLength, type MpegFrame } from './frame';
import { readId3v1 } from './id3v1';
import { readId3v2 } from './id3v2';
import { lameCrc, readVbri, readXing, type Xing } from './xing';

/**
 * MPEG audio: MP3, and layers I and II (MP2). The sound is a run of frames, each a header and a slice of the sound
 * (1,152 samples in MPEG-1 layers II and III). Tags go around it: ID3v2 before, ID3v1 after. Encoders often put a
 * header of their own in the first frame, Xing's or Fraunhofer's, with LAME's tag. The browser plays it; this reads it.
 *
 * - The frames: ISO/IEC 11172-3 and 13818-3, and Fraunhofer's MPEG-2.5 (see frame.ts).
 * - The tags: ID3v2.2, 2.3 and 2.4 (id3v2.ts) and ID3v1 (id3v1.ts).
 * - The encoders' headers: Xing's, LAME's and Fraunhofer's VBRI (xing.ts).
 *
 * Checked against FFmpeg's ffprobe and mutagen's reading of the same files.
 */

/** At most this many frames are listed. */
const MAX_FRAMES = 2000;
/** Fields the listed frames' parts may take, in all; past it, frames are listed without their parts. */
const FRAME_FIELDS = 30_000;

const n = (v: number) => v.toLocaleString('en-US');
const time = (seconds: number) => `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(3).padStart(6, '0')}`;
const version = (f: MpegFrame) => `MPEG-${f.version === 25 ? '2.5' : f.version} layer ${'I'.repeat(f.layer)}`;
const same = (a: MpegFrame, b: MpegFrame) => a.version === b.version && a.layer === b.layer && a.rate === b.rate;

/** The first frame at or after `from` (before `to`) whose next frame, if it has one before `to`, is where it says. */
function findFrame(data: Uint8Array, from: number, to: number, like: MpegFrame | null): number {
    for (let at = data.indexOf(0xff, from); at >= 0 && at + 4 <= to; at = data.indexOf(0xff, at + 1)) {
        const f = mpegFrame(data, at);
        if (!f || (like && !same(f, like))) continue;
        const next = at + f.length;
        if (next + 4 > to) return next <= to ? at : -1;
        const g = mpegFrame(data, next);
        if (g && same(f, g)) return at;
    }
    return -1;
}

/** Whether the frame at `at` holds an encoder's header (Xing's, LAME's "Info" or Fraunhofer's VBRI) instead of sound. */
const fourCc = (data: Uint8Array, p: number, end: number) => (p + 4 <= end ? String.fromCharCode(data[p], data[p + 1], data[p + 2], data[p + 3]) : '');
const isXing = (data: Uint8Array, p: number, end: number) => ['Xing', 'Info'].includes(fourCc(data, p, end));

/**
 * Whether a header frame's protection bit is set but its CRC left out, Xing's header straight after the side
 * information as if there were none. Seen in files whose Xing header has no LAME tag: players find the header there.
 */
function crcLeftOut(data: Uint8Array, at: number, f: MpegFrame, end: number): boolean {
    return f.layer === 3 && f.crc && !isXing(data, at + 6 + sideInfoLength(f), end) && isXing(data, at + 4 + sideInfoLength(f), end);
}

function hasEncoderHeader(data: Uint8Array, at: number, f: MpegFrame, end: number): boolean {
    const xingAt = at + 4 + (f.crc ? 2 : 0) + sideInfoLength(f);
    return (f.layer === 3 && isXing(data, xingAt, end)) || crcLeftOut(data, at, f, end) || fourCc(data, at + 36, end) === 'VBRI';
}

const parser: FormatParser = {
    parse(data) {
        const fields: Field[] = [];
        const warnings: string[] = [];
        const entries: Entry[] = [];
        let at = 0;
        let texts = new Map<string, string>();
        if (data[0] === 0x49 && data[1] === 0x44 && data[2] === 0x33) {
            const tag = readId3v2(data);
            fields.push(tag.field);
            append(warnings, tag.warnings);
            entries.push(...tag.entries);
            texts = tag.texts;
            at = tag.end;
        }
        const v1At = data.length >= 128 && data[data.length - 128] === 0x54 && data[data.length - 127] === 0x41 && data[data.length - 126] === 0x47 ? data.length - 128 : data.length;

        // An encoder's header frame comes first, and its header needn't match the sound's (seen: an MPEG-1 Xing frame
        // before MPEG-2 sound), so it's looked for on its own; the sound's frames are then found after it.
        const c = data.indexOf(0xff, at);
        const h = c >= 0 && c < v1At ? mpegFrame(data, c) : null;
        const headerAt = h && hasEncoderHeader(data, c, h, Math.min(c + h.length, v1At)) ? c : -1;
        const soundStart = findFrame(data, headerAt >= 0 ? headerAt + h!.length : at, v1At, null);
        const start = headerAt >= 0 ? headerAt : soundStart;
        if (start < 0 && !fields.length) throw new Error('No MPEG audio frames.');
        if (start < 0) {
            // A tag and no sound: a file cut short, or one whose sound was never written. The tag is still worth reading.
            if (at < data.length) fields.push(field('Not a frame', at, data.length - at, bytesLabel(data.length - at), 'Bytes after the tag that aren’t frames of sound.'));
            warnings.push('No frames of sound follow the ID3v2 tag: the file was cut short, or isn’t MPEG audio.');
            const summary = (
                [
                    ['TIT2', 'Title'],
                    ['TPE1', 'Artist'],
                    ['TALB', 'Album'],
                ] as const
            ).flatMap(([key, label]): [string, string][] => (texts.get(key) ? [[label, texts.get(key)!]] : []));
            return { title: 'ID3v2 tag, with no sound', summary, fields, entries: entries.length ? entries : undefined, end: data.length, warnings };
        }
        const first = mpegFrame(data, soundStart >= 0 ? soundStart : start)!;
        if (headerAt >= 0 && !same(h!, first))
            warnings.push(
                `The encoder’s header frame says ${version(h!)} at ${n(h!.rate)} Hz, but the sound is ${version(first)} at ${n(first.rate)} Hz: a player that takes the sound’s format from that header plays it wrong.`
            );
        if (start > at) {
            const zeros = data.subarray(at, start).every((v) => v === 0);
            fields.push(
                field(zeros ? 'Zeros' : 'Not a frame', at, start - at, bytesLabel(start - at), zeros ? 'Zeros before the first frame.' : 'Bytes before the first frame that aren’t part of any.')
            );
            warnings.push(
                `${bytesLabel(start - at)}${zeros ? ' of zeros' : ''} come${start - at === 1 ? 's' : ''} before the first frame${at ? ', after the ID3v2 tag' : ''}, and aren’t part of the sound.`
            );
        }

        const frames: Field[] = [];
        let budget = FRAME_FIELDS;
        let count = 0;
        let samples = 0;
        let bits = 0;
        let pos = start;
        let xing: Xing | null = null;
        let vbri: { frames: number; bytes: number } | null = null;
        let infoEnd = 0;
        let crcWrong = 0;
        let firstCrcWrong = 0;
        // The bit reservoir: how much audio data the frames so far hold, which a frame's data can start back into.
        let reservoir = 0;
        let reachesBack = 0;
        let firstReachesBack = 0;
        const junk: number[] = [];
        let moreAt = -1;
        while (pos + 4 <= v1At) {
            const f = mpegFrame(data, pos);
            if (!f || (pos !== headerAt && !same(f, first))) {
                const next = findFrame(data, pos + 1, v1At, first);
                const stop = next < 0 ? v1At : next;
                frames.push(field('Not a frame', pos, stop - pos, bytesLabel(stop - pos), 'Bytes between frames that aren’t a frame of this sound.'));
                junk.push(pos);
                if (next < 0) {
                    pos = v1At;
                    break;
                }
                pos = next;
                continue;
            }
            count++;
            const frameEnd = Math.min(pos + f.length, v1At);
            const seconds = samples / f.rate;
            samples += f.samples;
            bits += f.bitrate;
            const listed = frames.length < MAX_FRAMES;
            const kids: Field[] = [];
            const detail = listed && budget > 0;
            let p = pos + 4;
            if (detail)
                kids.push({
                    name: 'Header',
                    offset: pos,
                    length: 4,
                    value: `${n(f.bitrate / 1000)} kbit/s, ${n(f.rate)} Hz, ${MODES[f.mode].toLowerCase()}`,
                    note: 'Says a frame starts here, and how it’s coded.',
                    term: 'header',
                    children: headerFields(data, pos, f),
                });
            let crcAt = -1;
            if (f.crc && !(pos === headerAt && crcLeftOut(data, pos, f, frameEnd))) {
                crcAt = p;
                if (detail)
                    kids.push(
                        field(
                            'CRC',
                            p,
                            2,
                            hex((data[p] << 8) | data[p + 1], 4),
                            'A CRC-16 of the header’s last two bytes and the side information, to find damage.',
                            'crc_check',
                            hex((data[p] << 8) | data[p + 1], 4)
                        )
                    );
                p += 2;
            }
            let mainDataBegin = 0;
            if (f.layer === 3 && p + sideInfoLength(f) <= frameEnd) {
                const side = sideInfoFields(data, p, f);
                mainDataBegin = side.mainDataBegin;
                if (detail)
                    kids.push({
                        name: 'Side information',
                        offset: p,
                        length: sideInfoLength(f),
                        value: `${n(side.mainBits)} bits of audio data`,
                        note: 'How the frame’s audio data is laid out and coded.',
                        term: 'side_info',
                        children: side.fields,
                    });
                // Encoders write their header frame after the sound, and don't always make its CRC right: players skip it.
                if (crcAt >= 0 && pos !== headerAt) {
                    const crc = mpegCrc(data, p, p + sideInfoLength(f), mpegCrc(data, pos + 2, pos + 4));
                    if (crc !== ((data[crcAt] << 8) | data[crcAt + 1])) {
                        crcWrong++;
                        firstCrcWrong ||= count;
                    }
                }
                p += sideInfoLength(f);
            }
            let what = '';
            if (count === 1) {
                // The encoders' headers, which take the first frame's place in the sound.
                xing = f.layer === 3 ? readXing(data, pos, p, frameEnd) : null;
                const fhg = xing ? null : readVbri(data, pos + 36, frameEnd);
                if (xing) {
                    append(warnings, xing.warnings);
                    if (detail) kids.push(...xing.fields);
                    p = xing.fields.at(-1)!.offset + xing.fields.at(-1)!.length;
                    what = xing.fields[0].name;
                    infoEnd = frameEnd;
                } else if (fhg) {
                    vbri = fhg;
                    append(warnings, fhg.warnings);
                    if (detail) kids.push(field('Unused', p, pos + 36 - p, bytesLabel(pos + 36 - p), 'Left empty before the VBRI header.'), fhg.field);
                    p = fhg.field.offset + fhg.field.length;
                    what = 'VBRI header';
                    infoEnd = frameEnd;
                }
            }
            // Frames from the encoder's header on (players skip the header's frame, so its bytes hold no audio data).
            if (f.layer === 3 && pos >= infoEnd) {
                if (mainDataBegin > reservoir) {
                    reachesBack++;
                    firstReachesBack ||= count;
                }
                reservoir = Math.min(511, reservoir + (frameEnd - p));
            }
            if (detail && p < frameEnd)
                kids.push(
                    what
                        ? field('Unused', p, frameEnd - p, bytesLabel(frameEnd - p), 'The rest of the frame, which the header doesn’t use: players skip the frame.')
                        : field(
                              'Audio data',
                              p,
                              frameEnd - p,
                              bytesLabel(frameEnd - p),
                              f.layer === 3
                                  ? 'Scale factors and Huffman-coded values: this frame’s, or frames’ after it, which can start back in it.'
                                  : 'The bit allocation, scale factors and quantized samples of the frame’s 32 subbands.'
                          )
                );
            if (frameEnd < pos + f.length) warnings.push(`The last frame is cut short: it has ${bytesLabel(frameEnd - pos)} of the ${bytesLabel(f.length)} its header gives it.`);
            if (!listed && moreAt < 0) moreAt = pos;
            if (listed) {
                const fieldsUsed = kids.reduce(function c(s: number, k: Field): number {
                    return s + 1 + (k.children ?? []).reduce(c, 0);
                }, 0);
                budget -= fieldsUsed;
                frames.push({
                    name: `Frame ${n(count)}`,
                    offset: pos,
                    length: frameEnd - pos,
                    value: what ? `${what}, ${bytesLabel(frameEnd - pos)}` : `${n(f.bitrate / 1000)} kbit/s, ${bytesLabel(f.length)}, at ${time(seconds)}`,
                    note: what ? 'A frame of no sound that holds an encoder’s header: players skip it.' : `${n(f.samples)} samples of sound, from ${time(seconds)}.`,
                    children: detail ? kids : undefined,
                });
            }
            pos += f.length;
        }
        const framesEnd = Math.min(pos, v1At);
        if (moreAt >= 0)
            frames.push(
                field('More frames', moreAt, framesEnd - moreAt, `${n(count - MAX_FRAMES)} more, ${bytesLabel(framesEnd - moreAt)}`, `Only the first ${n(MAX_FRAMES)} frames are listed one by one.`)
            );
        fields.push({ name: 'Frames', offset: start, length: framesEnd - start, value: `${n(count)} frames`, note: 'The sound, a frame at a time.', children: frames });
        if (junk.length)
            warnings.push(
                `${n(junk.length)} stretch${junk.length === 1 ? '' : 'es'} of bytes between frames ${junk.length === 1 ? 'isn’t' : 'aren’t'} part of the sound, the first at byte ${n(junk[0])}: the file was damaged, or joined from pieces.`
            );
        if (crcWrong)
            warnings.push(
                `${n(crcWrong)} frame${crcWrong === 1 ? '’s' : 's’'} CRC doesn’t match ${crcWrong === 1 ? 'its' : 'their'} header and side information, the first frame ${n(firstCrcWrong)}: ${crcWrong === 1 ? 'it was' : 'they were'} damaged.`
            );
        if (reachesBack)
            warnings.push(
                `${n(reachesBack)} frame${reachesBack === 1 ? '’s' : 's’'} audio data starts further back than the frames before ${reachesBack === 1 ? 'it' : 'them'} hold, the first frame ${n(firstReachesBack)}: the sound was cut from a longer stream there, and ${reachesBack === 1 ? 'that frame' : 'those frames'} can’t be decoded whole.`
            );

        // What the encoders' headers say, against what's there.
        const sound = count - (xing || vbri ? 1 : 0);
        if (xing?.frames !== undefined && xing.frames !== sound) warnings.push(`The ${xing.fields[0].name} says the sound has ${n(xing.frames)} frames, but ${n(sound)} follow it.`);
        if (vbri && vbri.frames !== sound) warnings.push(`The VBRI header says the sound has ${n(vbri.frames)} frames, but ${n(sound)} follow it.`);
        // Some LAME 3.9x builds give a music length 128 bytes short of the frames, while their Xing byte count covers
        // them all (seen in files of LAME 3.92 to 3.96): taken as theirs when the byte count agrees. A length and CRC of
        // 0 weren't written (seen in 471 files whose tag names LAME3.98 or LAME3.99, by a program that fills in the
        // rest), nor a CRC of 0 alone (LAME3.96r, with a length).
        const span = framesEnd - start;
        if (xing?.musicLength && xing.musicLength !== span && !(xing.musicLength === span - 128 && xing.bytes === span))
            warnings.push(`LAME’s tag says the sound takes ${bytesLabel(xing.musicLength)}, but its frames take ${bytesLabel(span)}.`);
        if (xing?.musicLength && xing.musicCrc && lameCrc(data, infoEnd, framesEnd) !== xing.musicCrc)
            warnings.push(
                `LAME’s tag gives a CRC of ${hex(xing.musicCrc, 4)} for the sound, but its frames give ${hex(lameCrc(data, infoEnd, framesEnd), 4)}: the sound was changed after it was encoded.`
            );

        if (framesEnd < v1At) {
            fields.push(field('Not a frame', framesEnd, v1At - framesEnd, bytesLabel(v1At - framesEnd), 'Bytes after the last frame that aren’t part of the sound.'));
            warnings.push(`${bytesLabel(v1At - framesEnd)} after the last frame ${v1At - framesEnd === 1 ? 'isn’t' : 'aren’t'} part of the sound.`);
        }
        if (v1At < data.length) {
            const v1 = readId3v1(data, v1At);
            fields.push(v1.field);
            for (const [k, v] of v1.texts) if (!texts.has(k)) texts.set(k, v);
        }

        const rate = first.rate;
        const seconds = samples / rate;
        const silence = xing?.delay !== undefined ? xing.delay + (xing.padding ?? 0) : 0;
        const summary: [string, string][] = [];
        for (const [key, label] of [
            ['TIT2', 'Title'],
            ['TPE1', 'Artist'],
            ['TALB', 'Album'],
            ['TRCK', 'Track'],
        ] as const)
            if (texts.get(key)) summary.push([label, texts.get(key)!]);
        const year = texts.get('TDRC') ?? texts.get('TYER');
        if (year) summary.push(['Year', year]);
        if (texts.get('TCON')) summary.push(['Genre', texts.get('TCON')!]);
        const playing = ((count - (xing || vbri ? 1 : 0)) * first.samples - silence) / rate;
        // The header's frame isn't sound, and the encoder's silence isn't heard: players that know the LAME tag leave it out.
        const length = xing || vbri ? playing : seconds;
        summary.push(['Length', silence ? `${time(length)} (${n(silence)} samples of the encoder’s silence left out)` : time(length)]);
        summary.push(['Sample rate', `${n(rate)} Hz`]);
        const average = bits / count;
        summary.push(['Bit rate', `${n(Math.round(average / 1000))} kbit/s${average !== first.bitrate ? ' (average)' : ''}`]);
        summary.push(['Channels', MODES[first.mode]]);
        const encoder = xing?.encoder || texts.get('TSSE') || texts.get('TENC');
        if (encoder) summary.push(['Encoder', encoder]);
        return {
            title: `Sound (MPEG-${first.version === 25 ? '2.5' : first.version} layer ${'I'.repeat(first.layer)})`,
            summary,
            fields,
            entries: entries.length ? entries : undefined,
            preview: { kind: 'audio', wav: data, mime: 'audio/mpeg', sampleRate: rate, channels: first.channels, bits: 16, seconds: length },
            end: data.length,
            warnings,
        };
    },
};

export default parser;
