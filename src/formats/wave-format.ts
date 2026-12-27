import { bytesLabel, guid } from '../core/bytes';
import { FieldReader, h, n, plural, type BitPart } from '../core/field-reader';
import { Listed } from '../core/listed';
import type { Field } from '../core/types';

/**
 * How a WAV file's or an AVI video's sound is stored, as fields: Windows' WAVEFORMATEX and what comes after it for the
 * formats that need more (WAVEFORMATEXTENSIBLE, ADPCMWAVEFORMAT, IMAADPCMWAVEFORMAT, MPEGLAYER3WAVEFORMAT), and the
 * blocks the two ADPCMs are made of. The terms are the names in mmreg.h
 * (https://learn.microsoft.com/windows/win32/api/mmreg/ns-mmreg-waveformatex), and for the blocks' headers those in
 * Microsoft's "New Multimedia Data Types and Data Techniques" (1994).
 */

export const WAV_PCM = 1;
export const WAV_MS_ADPCM = 2;
export const WAV_FLOAT = 3;
export const WAV_IMA_ADPCM = 0x11;
export const WAV_MP3 = 0x55;
const EXTENSIBLE = 0xfffe;

const FORMATS: Record<number, string> = {
    [WAV_PCM]: 'PCM',
    [WAV_MS_ADPCM]: 'Microsoft ADPCM',
    [WAV_FLOAT]: 'IEEE float',
    6: 'A-law',
    7: 'µ-law',
    0x10: 'OKI ADPCM',
    [WAV_IMA_ADPCM]: 'IMA ADPCM',
    0x20: 'Yamaha ADPCM',
    0x22: 'TrueSpeech',
    0x31: 'GSM 6.10',
    0x50: 'MPEG audio',
    [WAV_MP3]: 'MP3',
    0x161: 'Windows Media Audio',
    0x162: 'Windows Media Audio 9 Professional',
    0xff: 'AAC',
    0x2000: 'AC-3',
};
/** The header file's names for them. */
const TAGS: Record<number, string> = {
    [WAV_PCM]: 'WAVE_FORMAT_PCM',
    [WAV_MS_ADPCM]: 'WAVE_FORMAT_ADPCM',
    [WAV_FLOAT]: 'WAVE_FORMAT_IEEE_FLOAT',
    6: 'WAVE_FORMAT_ALAW',
    7: 'WAVE_FORMAT_MULAW',
    [WAV_IMA_ADPCM]: 'WAVE_FORMAT_IMA_ADPCM',
    [WAV_MP3]: 'WAVE_FORMAT_MPEGLAYER3',
    [EXTENSIBLE]: 'WAVE_FORMAT_EXTENSIBLE',
};
export const soundFormatName = (tag: number): string | undefined => FORMATS[tag];

const SPEAKERS: BitPart[] = [
    ['Front left', 'SPEAKER_FRONT_LEFT'],
    ['Front right', 'SPEAKER_FRONT_RIGHT'],
    ['Front center', 'SPEAKER_FRONT_CENTER'],
    ['Low frequencies', 'SPEAKER_LOW_FREQUENCY'],
    ['Back left', 'SPEAKER_BACK_LEFT'],
    ['Back right', 'SPEAKER_BACK_RIGHT'],
    ['Front, left of center', 'SPEAKER_FRONT_LEFT_OF_CENTER'],
    ['Front, right of center', 'SPEAKER_FRONT_RIGHT_OF_CENTER'],
    ['Back center', 'SPEAKER_BACK_CENTER'],
    ['Side left', 'SPEAKER_SIDE_LEFT'],
    ['Side right', 'SPEAKER_SIDE_RIGHT'],
    ['Top center', 'SPEAKER_TOP_CENTER'],
    ['Top front left', 'SPEAKER_TOP_FRONT_LEFT'],
    ['Top front center', 'SPEAKER_TOP_FRONT_CENTER'],
    ['Top front right', 'SPEAKER_TOP_FRONT_RIGHT'],
    ['Top back left', 'SPEAKER_TOP_BACK_LEFT'],
    ['Top back center', 'SPEAKER_TOP_BACK_CENTER'],
    ['Top back right', 'SPEAKER_TOP_BACK_RIGHT'],
].map(([name, term], i) => [i, 1, name, term, 'Whether there’s a channel for this speaker. The channels are in this order.']);

/** The rest of the ID every sound format has as a sub-format: only its first two bytes, the format's number, differ. */
const SUBFORMAT_TAIL = '-0000-0010-8000-00aa00389b71';

export interface WaveFormat {
    /** The format's number; for an extensible format, the one its sub-format stands for. */
    tag: number;
    channels: number;
    rate: number;
    bytesPerSecond: number;
    blockAlign: number;
    bits: number;
    /** Microsoft ADPCM's predictor pairs, when it lists any. */
    coefficients: [number, number][];
}

export const channelsText = (count: number) => (count === 1 ? 'Mono' : count === 2 ? 'Stereo' : plural(count, 'channel'));

/** The format at the reader, up to `end`, its parts as fields. What it says is 0 where the file is too short for it. */
export function waveFormat(r: FieldReader, end: number): WaveFormat {
    const room = (size: number) => r.at + size <= end;
    const f: WaveFormat = { tag: 0, channels: 0, rate: 0, bytesPerSecond: 0, blockAlign: 0, bits: 0, coefficients: [] };
    if (!room(14)) return f;
    const tag = r.u16('Format', 'wFormatTag', {
        show: (v) => (v === EXTENSIBLE ? 'Said further on' : (FORMATS[v] ?? `Unknown (${h(v, 4)})`)) + (TAGS[v] ? ` (${TAGS[v]})` : ''),
        note: 'How the samples are stored. PCM is the samples as they are, and most others are compressed.',
    });
    f.tag = tag;
    f.channels = r.u16('Channels', 'nChannels', { show: (v) => (v === 1 ? '1 (mono)' : v === 2 ? '2 (stereo)' : n(v)), note: 'How many sounds play at once, one for each speaker.' });
    f.rate = r.u32('Sample rate', 'nSamplesPerSec', { show: (v) => `${n(v)} Hz`, note: 'How many samples each channel plays per second.' });
    f.bytesPerSecond = r.u32('Bytes per second', 'nAvgBytesPerSec', { show: bytesLabel, note: 'How much data a second of sound takes, so that a player knows how far ahead to read.' });
    f.blockAlign = r.u16('Block size', 'nBlockAlign', {
        show: bytesLabel,
        note: tag === WAV_MS_ADPCM || tag === WAV_IMA_ADPCM ? 'The sound is in blocks of this size, each decoded by itself.' : 'The least that can be played: for PCM, one sample of every channel.',
    });
    if (!room(2)) return f;
    f.bits = r.u16('Bits per sample', 'wBitsPerSample', { note: 'How finely each sample is measured. Compressed formats that have no fixed number say 0.' });
    if (!room(2)) return f;
    const extra = r.u16('Extra size', 'cbSize', { show: bytesLabel, note: 'How much more there is about the format after this. PCM needs none.' });
    const stop = Math.min(end, r.at + extra);
    const fits = (size: number) => r.at + size <= stop;
    if (tag === WAV_MS_ADPCM && fits(4)) {
        r.u16('Samples per block', 'wSamplesPerBlock', { note: 'How many samples of each channel a block decodes to.' });
        const count = r.u16('Predictors', 'wNumCoef', { note: 'How many pairs of numbers follow for guessing the next sample. The first seven are always the same.' });
        const pairs = Math.min(count, Math.floor((stop - r.at) / 4));
        for (let k = 0; k < pairs; k++) f.coefficients.push([r.i16At(r.at + k * 4), r.i16At(r.at + k * 4 + 2)]);
        if (pairs)
            r.group(
                'Predictor pairs',
                'aCoef',
                () => {
                    // A block names its predictor in one byte, so none past the 256th is ever used.
                    const list = new Listed('More pairs', 'ADPCMCOEFSET', { fields: 1000, files: 256 });
                    for (let k = 0; k < pairs; k++) {
                        const pair = new FieldReader(r.data, r.at + k * 4);
                        const [a, b] = f.coefficients[k];
                        list.add({ name: `Pair ${k}`, offset: pair.at + r.shift, length: 4, value: `${a}, ${b}`, note: 'A block uses one pair, by its number.', term: 'ADPCMCOEFSET' }, () => {
                            pair.i16('For the last sample', 'iCoef1', { show: (v) => `${v} (× ${v / 256})`, note: 'How much of the sample before goes into the guess, in 256ths.' });
                            pair.i16('For the one before it', 'iCoef2', { show: (v) => `${v} (× ${v / 256})`, note: 'How much of the sample before that goes into it, in 256ths.' });
                            return pair.fields;
                        });
                    }
                    r.fields.push(...list.fields);
                    r.at += pairs * 4;
                    return (
                        f.coefficients
                            .map((p) => p.join(' '))
                            .slice(0, 7)
                            .join(', ') + (pairs > 7 ? '…' : '')
                    );
                },
                'Each sample is guessed from the two before it, and only how far off the guess is gets stored. Each pair is one way to guess.'
            );
    } else if ((tag === WAV_IMA_ADPCM || tag === 0x20) && fits(2)) r.u16('Samples per block', 'wSamplesPerBlock', { note: 'How many samples of each channel a block decodes to.' });
    else if (tag === WAV_MP3 && fits(12)) {
        r.pick('Kind', 'wID', 2, { 0: 'Unknown', 1: 'MP3', 2: 'MP3 with a constant frame size' }, 'What the numbers after it describe.');
        r.pick('Padding', 'fdwFlags', 4, { 0: 'As needed, to keep the bit rate', 1: 'Always', 2: 'Never' }, 'Whether frames get a byte more now and then to keep to the bit rate.');
        r.u16('Block size', 'nBlockSize', { show: bytesLabel, note: 'How big each block of frames is.' });
        r.u16('Frames per block', 'nFramesPerBlock', { note: 'How many MP3 frames are in each block.' });
        r.u16('Delay', 'nCodecDelay', { show: (v) => plural(v, 'sample'), note: 'How much silence the encoder put at the start.' });
    } else if (tag === EXTENSIBLE && fits(22)) {
        r.u16('Bits used', 'wValidBitsPerSample', { note: 'How many of each sample’s bits hold sound. The rest are 0.' });
        r.bits('Speakers', 'dwChannelMask', 4, SPEAKERS, 'Which speaker each channel is for.');
        const id = guid(r.data, r.at).toLowerCase();
        const real = r.u16At(r.at);
        const known = id.includes(SUBFORMAT_TAIL);
        r.push({
            name: 'Real format',
            offset: r.at + r.shift,
            length: 16,
            value: known ? (FORMATS[real] ?? `Unknown (${h(real, 4)})`) : 'Unknown',
            note: 'An ID that says how the samples are stored. Its first two bytes are the same number that other files have as their format.',
            term: 'SubFormat',
            raw: id,
        });
        r.at += 16;
        if (known) f.tag = real;
    }
    if (r.at < stop) r.bytes('More about the format', undefined, stop - r.at, 'What this kind of sound needs besides, known to the program that decodes it.');
    if (r.at < end) r.bytes('Not read', undefined, end - r.at, 'More than the format says it has, so nothing reads it.');
    return f;
}

/** The blocks of a sound in either ADPCM, from `from` to `to`; the `bad` ones start at a step that doesn't exist. */
export function adpcmBlocks(data: Uint8Array, from: number, to: number, f: WaveFormat): { fields: Field[]; bad: number } {
    const microsoft = f.tag === WAV_MS_ADPCM;
    const { channels, blockAlign } = f;
    const header = (microsoft ? 7 : 4) * channels;
    const side = (c: number) => (channels === 1 ? '' : channels === 2 ? (c ? ', right' : ', left') : `, channel ${c + 1}`);
    const list = new Listed('More blocks', undefined, { fields: 12_000, files: 1_000 });
    let bad = 0;
    let at = from;
    for (let k = 1; at + blockAlign <= to; k++, at += blockAlign) {
        const start = at;
        if (!microsoft) for (let c = 0; c < channels; c++) if (data[start + c * 4 + 2] > 88) bad++;
        list.add(
            {
                name: `Block ${n(k)}`,
                offset: start,
                length: blockAlign,
                value: bytesLabel(blockAlign),
                note: 'Decoded by itself: it starts with samples as they are, and the rest say how each differs from the last.',
            },
            () => {
                const r = new FieldReader(data, start);
                if (microsoft) {
                    for (let c = 0; c < channels; c++) r.u8(`Predictor${side(c)}`, 'bPredictor', { note: 'Which of the predictor pairs guesses this block’s samples, by its number.' });
                    for (let c = 0; c < channels; c++) r.i16(`Step${side(c)}`, 'iDelta', { note: 'How much one step of the first code changes the guess. It grows and shrinks from there.' });
                    for (let c = 0; c < channels; c++) r.i16(`Second sample${side(c)}`, 'iSamp1', { note: 'Stored as it is, to guess the third from.' });
                    for (let c = 0; c < channels; c++) r.i16(`First sample${side(c)}`, 'iSamp2', { note: 'Stored as it is, though it comes after the second here.' });
                } else
                    for (let c = 0; c < channels; c++) {
                        r.i16(`First sample${side(c)}`, 'iSamp0', { note: 'Stored as it is, for the next to be told from.' });
                        r.u8(`Step${side(c)}`, 'bStepTableIndex', { note: 'Where in the table of 89 step sizes, counted from 0, the first code starts.' });
                        r.u8(`Reserved${side(c)}`, 'bReserved', { note: 'Always 0.' });
                    }
                r.bytes(
                    'Codes',
                    undefined,
                    blockAlign - header,
                    `Four bits per sample: how far it is from ${microsoft ? 'the guess' : 'the one before'}, in steps.${channels > 1 ? (microsoft ? ' The channels take turns.' : ' The channels take turns, four bytes each.') : ''}`
                );
                return r.fields;
            }
        );
    }
    const fields = list.fields;
    if (at < to) fields.push({ name: 'Part of a block', offset: at, length: to - at, value: bytesLabel(to - at), note: 'Too short for a whole block, so it isn’t played.' });
    return { fields, bad };
}
