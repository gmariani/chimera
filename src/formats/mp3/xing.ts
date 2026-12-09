import { bytesLabel, field, hex } from '../../core/bytes';
import type { Field } from '../../core/types';
import { BitFields } from './frame';

/**
 * What encoders put in an MP3's first frame, in place of sound, so players know its length without reading it all:
 *
 * - Xing's header ("Xing", or "Info" in a file of one bit rate): how many frames and bytes, a table of where each
 *   hundredth of the sound starts, and a quality. From Xing's own SDK as it's widely described, with mutagen's reading
 *   of it (mutagen/mp3/_util.py; facts only).
 * - LAME's tag after it: the encoder, its settings, ReplayGain, how many samples of silence it added at the start and
 *   end, and CRCs of the sound and of the frame. As Gabriel Bouvigne's "Mp3 Info Tag rev 1 specifications"
 *   (http://gabriel.mp3-tech.org/mp3infotag.html) names its fields.
 * - Fraunhofer's VBRI header, 32 bytes after the frame header: much the same, with a table of its own.
 */

const n = (v: number) => v.toLocaleString('en-US');
const be = (b: Uint8Array, at: number, count: number) => {
    let v = 0;
    for (let i = 0; i < count; i++) v = v * 256 + b[at + i];
    return v;
};

/** CRC-16 as LAME computes its two (the "ARC" CRC: polynomial 0x8005 reflected, from 0). */
export function lameCrc(data: Uint8Array, from: number, to: number): number {
    let crc = 0;
    for (let i = from; i < to; i++) {
        crc ^= data[i];
        for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
    }
    return crc;
}

export interface Xing {
    fields: Field[];
    /** The frames the header counts, when it does: the sound's, this one not counted. */
    frames?: number;
    /** The bytes the header counts: this frame's and the sound's. */
    bytes?: number;
    /** Samples of silence the encoder added at the start and the end, which a player can leave out. */
    delay?: number;
    padding?: number;
    /** LAME's own count of the bytes from this frame's start to the sound's end, and its CRC of the sound after this frame. */
    musicLength?: number;
    musicCrc?: number;
    encoder?: string;
    warnings: string[];
}

const VBR_METHODS: Record<number, string> = {
    0: 'Unknown',
    1: 'Constant bit rate',
    2: 'Average bit rate',
    3: 'Variable bit rate, method 1 (--vbr-old)',
    4: 'Variable bit rate, method 2 (--vbr-mtrh)',
    5: 'Variable bit rate, method 3 (--vbr-mt)',
    6: 'Variable bit rate, method 4',
    8: 'Constant bit rate, two passes',
    9: 'Average bit rate, two passes',
    15: 'Reserved',
};
const GAIN_NAMES = ['Not set', 'Radio (track)', 'Audiophile (album)'];
const GAIN_ORIGINS = ['Not set', 'Set by the artist', 'Set by the user', 'Set by a model of loudness', 'Set by an average of the sound’s power'];
const STEREO_MODES = ['Mono', 'Stereo', 'Dual channel', 'Joint stereo', 'Forced joint stereo', 'Automatic', 'Intensity stereo', 'Not defined'];
const SOURCE_RATES = ['32 kHz or less', '44.1 kHz', '48 kHz', 'More than 48 kHz'];
const SURROUND = ['None', 'Dolby Pro Logic', 'Dolby Pro Logic II', 'Ambisonic'];
const PRESETS: Record<number, string> = {
    1000: 'r3mix',
    1001: 'standard',
    1002: 'extreme',
    1003: 'insane',
    1004: 'fast standard',
    1005: 'fast extreme',
    1006: 'medium',
    1007: 'fast medium',
};

/** Xing's header at `at` (right after the side information), and LAME's tag after it if there is one. */
export function readXing(data: Uint8Array, frameStart: number, at: number, frameEnd: number): Xing | null {
    const id = String.fromCharCode(...data.subarray(at, at + 4));
    if ((id !== 'Xing' && id !== 'Info') || at + 8 > frameEnd) return null;
    const warnings: string[] = [];
    const flags = be(data, at + 4, 4);
    const out: Xing = { fields: [], warnings };
    const kids: Field[] = [
        field('Identifier', at, 4, id, id === 'Info' ? '“Info”: the header of a file of one bit rate, as LAME names it there.' : '“Xing”: the header of a file whose bit rate varies.', 'Xing ID', id),
        {
            ...field(
                'Flags',
                at + 4,
                4,
                [flags & 1 && 'frames', flags & 2 && 'bytes', flags & 4 && 'table of contents', flags & 8 && 'quality'].filter(Boolean).join(', ') || 'None',
                'Which of the four fields follow: bit 0 frames, 1 bytes, 2 the table of contents, 3 the quality.',
                'Flags',
                flags.toString(2).padStart(4, '0')
            ),
        },
    ];
    let p = at + 8;
    if (flags & 1 && p + 4 <= frameEnd) {
        out.frames = be(data, p, 4);
        kids.push(field('Frames', p, 4, n(out.frames), 'How many frames of sound follow this one.', 'Frames', out.frames));
        p += 4;
    }
    if (flags & 2 && p + 4 <= frameEnd) {
        out.bytes = be(data, p, 4);
        kids.push(field('Bytes', p, 4, bytesLabel(out.bytes), 'How long the sound is in bytes, this frame included.', 'Bytes', out.bytes));
        p += 4;
    }
    if (flags & 4 && p + 100 <= frameEnd) {
        const toc: Field[] = [];
        for (let i = 0; i < 100; i++)
            toc.push(
                field(
                    `At ${i}%`,
                    p + i,
                    1,
                    `${n(Math.round((data[p + i] / 256) * 100))}% of the way in`,
                    'Where this point of the sound’s time starts, in 256ths of its bytes.',
                    `TOC[${i}]`,
                    data[p + i]
                )
            );
        kids.push({
            name: 'Table of contents',
            offset: p,
            length: 100,
            value: '100 entries',
            note: 'Where each hundredth of the sound’s time starts, as a fraction of its bytes: how players seek in it.',
            term: 'TOC',
            children: toc,
        });
        p += 100;
    }
    if (flags & 8 && p + 4 <= frameEnd) {
        const scale = be(data, p, 4);
        kids.push(
            field(
                'Quality',
                p,
                4,
                `${scale} of 100`,
                'How good the encoder was told to make it, 0 to 100; LAME writes 100 less ten times its -V setting and its -q setting.',
                'Quality indicator',
                scale
            )
        );
        p += 4;
    }
    out.fields.push({
        name: `${id} header`,
        offset: at,
        length: p - at,
        value: [out.frames !== undefined && `${n(out.frames)} frames`, out.bytes !== undefined && bytesLabel(out.bytes)].filter(Boolean).join(', ') || id,
        note: 'The file’s length, so players needn’t read it all to know, and a table to seek with.',
        children: kids,
    });

    // LAME's tag: 9 bytes of the encoder's name and version, then 27 of what it did. Encoders built on LAME (FFmpeg's
    // "Lavc") write it too.
    // LAME before 3.90 wrote only its version there, as text ("LAME3.87 (beta 1, ..."), which the tag's revision
    // byte can't be: revision 0 keeps that byte below 16 (seen in files of LAME 3.87).
    const text = String.fromCharCode(...data.subarray(p, Math.min(p + 36, frameEnd))).replace(/\0.*$/s, '');
    if (text.length > 9 && /^[\x20-\x7e]+$/.test(text) && data[p + 9] >= 0x20) {
        out.encoder = text.slice(0, 9).trim();
        out.fields.push(field('Encoder', p, text.length, text, 'The encoder’s name and version, as text: LAME wrote this before version 3.90 added its tag.', 'Version string', text));
        return out;
    }
    if (p + 36 <= frameEnd && /^[\x20-\x7e]{4}/.test(String.fromCharCode(...data.subarray(p, p + 4)))) {
        const lame = readLame(data, frameStart, p, frameEnd);
        Object.assign(out, { delay: lame.delay, padding: lame.padding, musicLength: lame.musicLength, musicCrc: lame.musicCrc, encoder: lame.encoder });
        out.fields.push(lame.field);
        warnings.push(...lame.warnings);
        p += 36;
    }
    return out;
}

/**
 * The tag's CRC of its frame, which the spec gives as of the frame's first 190 bytes: where the CRC itself ends when the
 * frame is MPEG-1 stereo. Elsewhere the two encoders that write it differ, and either is right:
 *
 * - LAME (VbrTag.c) runs the CRC up to the CRC field, wherever the field is.
 * - FFmpeg's MP3 writer (libavformat/mp3enc.c) runs it over 190 bytes of the frame as it held it, the field still zero
 *   and zeros past the frame's end when the frame is shorter. Checked on files FFmpeg 6.1 and 8 wrote.
 */
function tagCrcs(data: Uint8Array, frameStart: number, fieldAt: number, frameEnd: number): [lame: number, ffmpeg: number] {
    const frame = new Uint8Array(190);
    frame.set(data.subarray(frameStart, Math.min(frameEnd, frameStart + 190)));
    const field = fieldAt - frameStart;
    if (field < 190) frame[field] = 0;
    if (field + 1 < 190) frame[field + 1] = 0;
    return [lameCrc(data, frameStart, fieldAt), lameCrc(frame, 0, 190)];
}

function readLame(data: Uint8Array, frameStart: number, p: number, frameEnd: number) {
    const warnings: string[] = [];
    const encoder = String.fromCharCode(...data.subarray(p, p + 9))
        .replace(/[^\x20-\x7e]/g, '')
        .trim();
    const r = new BitFields(data, p + 9);
    const kids: Field[] = [field('Encoder', p, 9, encoder, 'The encoder’s name and version, such as LAME3.99r.', 'Encoder', encoder)];
    const revision = r.field('Tag revision', 4, (v) => v, 'Which revision of the tag: 0 is the first, the only one so far; 15 is reserved.', 'Info Tag revision');
    const method = r.field('Bit-rate method', 4, (v) => VBR_METHODS[v] ?? `${v} (not defined)`, 'How the encoder chose each frame’s bit rate.', 'VBR method');
    kids.push(revision, method);
    kids.push(r.field('Lowpass filter', 8, (v) => (v ? `${n(v * 100)} Hz` : 'Unknown'), 'The frequency above which the encoder cut the sound, in hundreds of hertz.', 'Lowpass filter value'));
    const peakRaw = be(data, p + 11, 4);
    r.read(32);
    kids.push(
        field(
            'Peak amplitude',
            p + 11,
            4,
            peakRaw ? `${(peakRaw / 2 ** 23).toFixed(6)} (1 is full scale)` : 'Not set',
            'The loudest sample, as a fraction of the loudest there can be, with 23 bits after the point.',
            'Peak signal amplitude',
            peakRaw
        )
    );
    for (const [label, term] of [
        ['Track gain', 'Radio Replay Gain'],
        ['Album gain', 'Audiophile Replay Gain'],
    ]) {
        const from = r.position;
        const name = r.read(3);
        const origin = r.read(3);
        const sign = r.read(1);
        const value = r.read(9);
        const dB = (sign ? -value : value) / 10;
        const at = from >> 3;
        kids.push({
            name: label,
            offset: at,
            length: 2,
            value: name ? `${dB >= 0 ? '+' : ''}${dB.toFixed(1)} dB` : 'Not set',
            note: 'How much to change the volume so the sound plays at ReplayGain’s 89 dB, in tenths of a decibel.',
            term,
            raw: hex(be(data, at, 2), 4),
            children: [
                field('Name', at, 1, GAIN_NAMES[name] ?? `${name} (not defined)`, 'Which gain this is: 1 the track’s, 2 the album’s.', 'Name code', name),
                field('Originator', at, 1, GAIN_ORIGINS[origin] ?? `${origin} (not defined)`, 'Who or what worked the gain out.', 'Originator code', origin),
                field('Sign', at + 1, 1, sign ? 'Negative' : 'Positive', 'Whether the gain turns the sound down.', 'Sign bit', sign),
                field('Gain', at, 2, `${(value / 10).toFixed(1)} dB`, 'The gain’s size, in tenths of a decibel.', 'Replay Gain Adjustment', value),
            ],
        });
    }
    const flagsAt = r.position >> 3;
    const encFlags = r.read(4);
    const ath = r.read(4);
    kids.push({
        name: 'Encoding flags',
        offset: flagsAt,
        length: 1,
        value:
            [encFlags & 1 && '--nspsytune', encFlags & 2 && '--nssafejoint', encFlags & 4 && '--nogap (a track follows)', encFlags & 8 && '--nogap (a track came before)'].filter(Boolean).join(', ') ||
            'None',
        note: 'Switches the encoder was run with, and its ATH type: how it modeled the quietest sounds people hear.',
        term: 'Encoding flags + ATH Type',
        raw: hex(data[flagsAt], 2),
        children: [
            field('Flags', flagsAt, 1, encFlags.toString(2).padStart(4, '0'), 'Bit 0 --nspsytune, 1 --nssafejoint, 2 and 3 --nogap with a track after or before.', 'Encoding flags', encFlags),
            field('ATH type', flagsAt, 1, ath, 'Which model of the threshold of hearing it used.', 'ATH Type', ath),
        ],
    });
    kids.push(
        r.field(
            method.number === 2 || method.number === 9 ? 'Target bit rate' : method.number === 1 || method.number === 8 ? 'Bit rate' : 'Lowest bit rate',
            8,
            (v) => (v === 255 ? '255 kbit/s or more' : `${v} kbit/s`),
            'The bit rate it was asked for (average or constant), or for variable bit rates, the lowest it was allowed.',
            'Bitrate'
        )
    );
    const delayAt = r.position >> 3;
    const delay = r.read(12);
    const padding = r.read(12);
    kids.push({
        name: 'Encoder delay and padding',
        offset: delayAt,
        length: 3,
        value: `${n(delay)} samples at the start, ${n(padding)} at the end`,
        note: 'How many samples of silence the encoder added before and after the sound: a player that leaves them out plays tracks without gaps.',
        term: 'Encoder delays',
        raw: hex(be(data, delayAt, 3), 6),
        children: [
            field('Delay', delayAt, 2, `${n(delay)} samples`, 'Silence added at the start, 12 bits.', 'Encoder delay', delay),
            field('Padding', delayAt + 1, 2, `${n(padding)} samples`, 'Silence added at the end, 12 bits.', 'Padding', padding),
        ],
    });
    const miscAt = r.position >> 3;
    const source = r.read(2);
    const unwise = r.read(1);
    const stereo = r.read(3);
    const shaping = r.read(2);
    kids.push({
        name: 'Settings',
        offset: miscAt,
        length: 1,
        value: `${STEREO_MODES[stereo]}, source ${SOURCE_RATES[source]}`,
        note: 'More of the encoder’s settings, packed in one byte.',
        term: 'Misc',
        raw: data[miscAt].toString(2).padStart(8, '0'),
        children: [
            field('Source sample rate', miscAt, 1, SOURCE_RATES[source], 'The sample rate of the sound it was given.', 'Source frequency', source),
            field('Unwise settings', miscAt, 1, unwise ? 'Yes' : 'No', 'Whether settings LAME advises against were used.', 'Unwise settings used', unwise),
            field('Stereo mode', miscAt, 1, STEREO_MODES[stereo], 'The stereo mode it was asked for.', 'Stereo mode', stereo),
            field('Noise shaping', miscAt, 1, shaping, 'Which noise shaping it used, 0 to 3.', 'Noise shaping', shaping),
        ],
    });
    const gainAt = r.position >> 3;
    const gainSign = r.read(1);
    const gain = r.read(7);
    const steps = gainSign ? -gain : gain;
    kids.push(
        field(
            'MP3 gain',
            gainAt,
            1,
            steps ? `${steps > 0 ? '+' : ''}${(steps * 1.5).toFixed(1)} dB` : 'None',
            'A change to the sound’s volume made after encoding, by MP3Gain, in steps of 1.5 dB.',
            'MP3 Gain',
            data[gainAt]
        )
    );
    const presetAt = r.position >> 3;
    r.read(2);
    const surround = r.read(3);
    const preset = r.read(11);
    kids.push({
        name: 'Preset and surround',
        offset: presetAt,
        length: 2,
        value: `${preset ? (PRESETS[preset] ? `--preset ${PRESETS[preset]}` : preset >= 8 && preset <= 320 ? `--preset ${preset} (an average of ${preset} kbit/s)` : `Preset ${preset}`) : 'No preset'}, ${SURROUND[surround] ?? 'surround not defined'}`,
        note: 'The preset the encoder was run with, and any surround sound coded in the stereo.',
        term: 'Preset and surround info',
        raw: hex(be(data, presetAt, 2), 4),
        children: [
            field('Surround', presetAt, 1, SURROUND[surround] ?? `${surround} (not defined)`, 'Surround sound coded into the stereo, if any.', 'Surround info', surround),
            field('Preset', presetAt, 2, preset ? (PRESETS[preset] ?? n(preset)) : 'None', 'The preset used: a bit rate for an average one, or a number for a named one.', 'Preset', preset),
        ],
    });
    const lengthAt = presetAt + 2;
    const musicLength = be(data, lengthAt, 4);
    const musicCrc = be(data, lengthAt + 4, 2);
    const tagCrc = be(data, lengthAt + 6, 2);
    kids.push(
        field(
            'Music length',
            lengthAt,
            4,
            musicLength ? bytesLabel(musicLength) : 'Not written',
            'How long the sound is in bytes, from the start of this frame to the end of the last.',
            'MusicLength',
            musicLength
        )
    );
    kids.push(
        field(
            'Music CRC',
            lengthAt + 4,
            2,
            musicLength && musicCrc ? hex(musicCrc, 4) : 'Not written',
            'A CRC-16 of the sound after this frame, as the encoder wrote it: a change to any of it changes the CRC.',
            'MusicCRC',
            hex(musicCrc, 4)
        )
    );
    const [computed, ffmpegWay] = tagCrcs(data, frameStart, lengthAt + 6, frameEnd);
    const right = tagCrc === computed || tagCrc === ffmpegWay;
    kids.push(
        field(
            'Tag CRC',
            lengthAt + 6,
            2,
            tagCrc === 0 ? 'Not written' : right ? `${hex(tagCrc, 4)} (right)` : `${hex(tagCrc, 4)} (the frame gives ${hex(computed, 4)})`,
            'A CRC-16 of the frame up to this field (190 bytes in MPEG-1 stereo), this tag included: it says the tag is whole.',
            'CRC-16 of Info Tag',
            hex(tagCrc, 4)
        )
    );
    // 0 wasn't written: seen with a music length and CRC of 0 too, in tags a program other than LAME filled in.
    if (tagCrc !== 0 && !right)
        warnings.push(`LAME’s tag gives a CRC of ${hex(tagCrc, 4)} for the first frame, but the frame’s bytes give ${hex(computed, 4)}: the tag or the frame was changed after encoding.`);
    if (revision.number !== 0) warnings.push(`LAME’s tag is revision ${revision.number}; only revision 0 is defined, so the rest may be read wrong.`);
    return {
        field: {
            name: 'LAME tag',
            offset: p,
            length: 36,
            value: encoder,
            note: 'What the encoder did: its settings, ReplayGain, the silence it added, and CRCs to check the sound with.',
            term: 'LAME extension',
            children: kids,
        },
        delay,
        padding,
        musicLength,
        musicCrc,
        encoder,
        warnings,
    };
}

/** Fraunhofer's VBRI header, 32 bytes after the frame header. */
export function readVbri(data: Uint8Array, at: number, frameEnd: number): { field: Field; frames: number; bytes: number; warnings: string[] } | null {
    if (at + 26 > frameEnd || String.fromCharCode(...data.subarray(at, at + 4)) !== 'VBRI') return null;
    const warnings: string[] = [];
    const version = be(data, at + 4, 2);
    const bytes = be(data, at + 10, 4);
    const frames = be(data, at + 14, 4);
    const entries = be(data, at + 18, 2);
    const scale = be(data, at + 20, 2);
    const entrySize = be(data, at + 22, 2);
    const perEntry = be(data, at + 24, 2);
    const kids: Field[] = [
        field('Identifier', at, 4, 'VBRI', 'Says Fraunhofer’s header starts here.', 'VBRI', 'VBRI'),
        field('Version', at + 4, 2, version, 'The header’s version: 1.', 'Version', version),
        field('Delay', at + 6, 2, hex(be(data, at + 6, 2), 4), 'The encoder’s delay, as a 16-bit floating-point number.', 'Delay'),
        field('Quality', at + 8, 2, be(data, at + 8, 2), 'How good the encoder was told to make it.', 'Quality', be(data, at + 8, 2)),
        field('Bytes', at + 10, 4, bytesLabel(bytes), 'How long the sound is in bytes.', 'Bytes', bytes),
        field('Frames', at + 14, 4, n(frames), 'How many frames the sound has.', 'Frames', frames),
        field('Table entries', at + 18, 2, n(entries), 'How many entries the table of contents has.', 'TOC entries', entries),
        field('Table scale', at + 20, 2, n(scale), 'What each entry is multiplied by to give bytes.', 'Scale factor of TOC entries', scale),
        field('Entry size', at + 22, 2, bytesLabel(entrySize), 'How long each entry is: 1 to 4 bytes.', 'Size per table entry', entrySize),
        field('Frames per entry', at + 24, 2, n(perEntry), 'How many frames each entry covers.', 'Frames per table entry', perEntry),
    ];
    let length = 26;
    if (version !== 1) warnings.push(`The VBRI header is version ${version}; only version 1 is known.`);
    if (entrySize >= 1 && entrySize <= 4 && at + 26 + entries * entrySize <= frameEnd) {
        const toc: Field[] = [];
        for (let i = 0; i < Math.min(entries, 1000); i++) {
            const v = be(data, at + 26 + i * entrySize, entrySize);
            toc.push(
                field(
                    `Entry ${i + 1}`,
                    at + 26 + i * entrySize,
                    entrySize,
                    `${bytesLabel(v * scale)} for frames ${n(i * perEntry + 1)} to ${n((i + 1) * perEntry)}`,
                    'How many bytes this stretch of frames takes, divided by the scale.',
                    `TOC[${i}]`,
                    v
                )
            );
        }
        kids.push({
            name: 'Table of contents',
            offset: at + 26,
            length: entries * entrySize,
            value: `${n(entries)} entries`,
            note: 'How many bytes each stretch of frames takes: how players seek in it.',
            term: 'TOC',
            children: toc,
        });
        length += entries * entrySize;
    } else if (entries) {
        warnings.push('The VBRI header’s table of contents doesn’t fit in its frame, or its entries aren’t 1 to 4 bytes.');
    }
    return {
        field: {
            name: 'VBRI header',
            offset: at,
            length,
            value: `${n(frames)} frames, ${bytesLabel(bytes)}`,
            note: 'Fraunhofer’s header: the file’s length, so players needn’t read it all to know, and a table to seek with.',
            children: kids,
        },
        frames,
        bytes,
        warnings,
    };
}
