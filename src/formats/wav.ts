import { bytesLabel } from '../core/bytes';
import { FieldReader, glimpse, h, n, numberText, plural, textOf } from '../core/field-reader';
import { Listed } from '../core/listed';
import type { AudioClip, FormatParser } from '../core/types';
import { infoList, junk, listType, riffChunks, riffHeader, type ChunkSaid, type ChunkWalk, type RiffChunk } from './riff-fields';
import { adpcmBlocks, channelsText, soundFormatName, WAV_IMA_ADPCM, WAV_MS_ADPCM, WAV_PCM, waveFormat, type WaveFormat } from './wave-format';
import { imaSample, wav } from './westwood/adpcm';

/**
 * WAV files (RIFF): chunks of a 4-letter ID and a size. "fmt " says how the
 * sound is stored; "data" holds it. TS and RA2 store theirs as IMA ADPCM
 * (format 0x11), and the C&C Remastered Collection its music as Microsoft
 * ADPCM (format 2); browsers play neither, so both are decoded to plain samples.
 *
 * The other chunks are optional: how many samples there are ("fact"), places in
 * the sound ("cue ") and their names (a "LIST" of the form "adtl"), how a
 * sampler plays it ("smpl", "inst"), texts about it (a "LIST" of the form
 * "INFO"), and what broadcasters keep with a recording ("bext").
 *
 * The chunks are as Microsoft's and IBM's "Multimedia Programming Interface and
 * Data Specifications 1.0" (1991) and Microsoft's "New Multimedia Data Types and
 * Data Techniques" (1994) have them, and "bext" as EBU Tech 3285
 * (https://tech.ebu.ch/docs/tech/tech3285.pdf); the fields' terms are the names
 * they give. See wave-format.ts for the format itself.
 */

/** Microsoft's IMA ADPCM: blocks that each start with every channel's sample and step index; stereo interleaves 4 bytes (8 samples) per channel. */
export function decodeImaWav(data: Uint8Array, channels: number, blockAlign: number): Int16Array {
    const perBlock = ((blockAlign - 4 * channels) * 8) / (4 * channels) + 1;
    const blocks = Math.floor(data.length / blockAlign);
    const out = new Int16Array(blocks * perBlock * channels);
    for (let blk = 0; blk < blocks; blk++) {
        const at = blk * blockAlign;
        const base = blk * perBlock * channels;
        for (let c = 0; c < channels; c++) {
            const h = at + c * 4;
            const state = { sample: ((data[h] | (data[h + 1] << 8)) << 16) >> 16, index: Math.min(data[h + 2], 88) };
            out[base + c] = state.sample;
            let n = 1;
            for (let group = 0; at + 4 * channels + (group * channels + c) * 4 < at + blockAlign; group++) {
                const g = at + 4 * channels + (group * channels + c) * 4;
                for (let i = 0; i < 4; i++) {
                    const byte = data[g + i];
                    out[base + n++ * channels + c] = imaSample(state, byte & 0x0f);
                    out[base + n++ * channels + c] = imaSample(state, byte >> 4);
                }
            }
        }
    }
    return out;
}

/** How much each 4-bit code scales the step (Microsoft ADPCM's adaptation table, in 256ths). */
const MS_ADAPTATION = [230, 230, 230, 230, 307, 409, 512, 614, 768, 614, 512, 409, 307, 230, 230, 230];
/** The seven predictor coefficient pairs every Microsoft ADPCM file has (in 256ths); a file can list more. */
export const MS_COEFFICIENTS: [number, number][] = [
    [256, 0],
    [512, -256],
    [0, 0],
    [192, 64],
    [240, 0],
    [460, -208],
    [392, -232],
];

/**
 * Microsoft ADPCM: blocks that each start with every channel's predictor
 * (which coefficient pair), step, and two samples (the second is the first
 * played), then 4-bit codes, high nibble first; stereo takes one nibble per channel.
 */
export function decodeMsAdpcm(data: Uint8Array, channels: number, blockAlign: number, coefficients: [number, number][]): Int16Array {
    const header = 7 * channels;
    const perBlock = ((blockAlign - header) * 2) / channels + 2;
    const blocks = Math.floor(data.length / blockAlign);
    const out = new Int16Array(blocks * perBlock * channels);
    const s16 = (at: number) => ((data[at] | (data[at + 1] << 8)) << 16) >> 16;
    const clamp = (v: number) => (v < -32768 ? -32768 : v > 32767 ? 32767 : v);
    const c1 = new Int32Array(channels);
    const c2 = new Int32Array(channels);
    const delta = new Int32Array(channels);
    const s1 = new Int32Array(channels);
    const s2 = new Int32Array(channels);
    let o = 0;
    for (let b = 0; b < blocks; b++) {
        const at = b * blockAlign;
        for (let c = 0; c < channels; c++) {
            [c1[c], c2[c]] = coefficients[data[at + c]] ?? coefficients[0];
            delta[c] = s16(at + channels + c * 2);
            s1[c] = s16(at + channels * 3 + c * 2);
            s2[c] = s16(at + channels * 5 + c * 2);
        }
        for (let c = 0; c < channels; c++) out[o++] = s2[c];
        for (let c = 0; c < channels; c++) out[o++] = s1[c];
        const nibble = (c: number, code: number) => {
            // The prediction divides by 256 as C does, toward zero (a shift would round negative ones down).
            const predicted = clamp(Math.trunc((s1[c] * c1[c] + s2[c] * c2[c]) / 256) + ((code << 28) >> 28) * delta[c]);
            s2[c] = s1[c];
            s1[c] = predicted;
            delta[c] = Math.max(16, (MS_ADAPTATION[code] * delta[c]) >> 8);
            out[o++] = predicted;
        };
        // Codes run channel by channel in turn: mono, high nibble then low; stereo, left then right in each byte.
        let channel = 0;
        for (let k = at + header; k < at + blockAlign; k++) {
            nibble(channel, data[k] >> 4);
            channel = (channel + 1) % channels;
            nibble(channel, data[k] & 15);
            channel = (channel + 1) % channels;
        }
    }
    return out;
}

/** Up to this many cue points, labels and loops are broken down. */
const listOf = (rest: string, term?: string) => new Listed(rest, term, { fields: 6_000, files: 1_000 });

const LOOPS: Record<number, string> = { 0: 'Forward', 1: 'Back and forth', 2: 'Backward' };
const loudness = (unit: string) => ({ show: (v: number) => (v === 0x7fff ? 'Not given' : `${(v / 100).toFixed(2)} ${unit}`) });
const PEAK_NOTE = 'The loudest sample of the channel, where 1 is as loud as can be.';
const samplesText = (v: number) => plural(v, 'sample');

/** The chunks of a WAV besides its format and its sound; null for one it doesn't have. */
function otherChunk(walk: ChunkWalk, c: RiffChunk, r: FieldReader, channels: number): ChunkSaid | null {
    const { data } = walk;
    switch (c.id) {
        case 'fact': {
            if (c.size < 4) return null;
            const count = r.u32('Samples', 'dwFileSize', { note: 'How many samples each channel has, which a compressed sound’s size alone doesn’t say.' });
            return { name: 'Length', value: samplesText(count), note: 'How long the sound is.' };
        }
        case 'cue ': {
            if (c.size < 4) return null;
            const count = r.u32('Count', 'dwCuePoints', { note: 'How many places are marked.' });
            const fit = Math.min(count, Math.floor((c.end - r.at) / 24));
            if (fit < count) walk.warn(`It says it marks ${plural(count, 'place')} ("cue "), but there’s only room for ${n(fit)}.`);
            const list = listOf('More places', 'cue-point');
            for (let i = 0; i < fit; i++) {
                const p = new FieldReader(data, r.at + i * 24);
                list.add(
                    { name: `Place ${n(i + 1)}`, offset: p.at, length: 24, value: `sample ${n(p.u32At(p.at + 20))}`, note: 'A place in the sound that a program can jump to.', term: 'cue-point' },
                    () => {
                        p.u32('Number', 'dwName', { note: 'What the names in the list of labels call this place by.' });
                        p.u32('Position', 'dwPosition', { show: (v) => `sample ${n(v)}`, note: 'Where it comes in the order of play.' });
                        p.fixed('Chunk', 'fccChunk', 4, 'Which chunk the place is in: “data”, the sound.');
                        p.u32('Chunk’s place', 'dwChunkStart', { note: 'Where that chunk starts, when the sound is in several. Otherwise 0.' });
                        p.u32('Block', 'dwBlockStart', { note: 'Where the block it’s in starts, for a compressed sound.' });
                        p.u32('Sample', 'dwSampleOffset', { show: (v) => `sample ${n(v)}`, note: 'Where it is, counted from the start of the block.' });
                        return p.fields;
                    }
                );
            }
            r.fields.push(...list.fields);
            r.at += fit * 24;
            return { name: 'Places', value: plural(count, 'place'), note: 'Places marked in the sound.' };
        }
        case 'smpl': {
            if (c.size < 36) return null;
            r.u32('Maker', 'dwManufacturer', { note: 'Whose sampler this is for, by its MIDI number. 0 is any.' });
            r.u32('Model', 'dwProduct', { note: 'Which of the maker’s samplers. 0 is any.' });
            r.u32('Time per sample', 'dwSamplePeriod', { show: (v) => `${n(v)} billionths of a second`, note: 'How long each sample lasts when it’s played at its own pitch.' });
            r.u32('Note', 'dwMIDIUnityNote', { note: 'The MIDI note that plays it at its own pitch. 60 is middle C.' });
            r.u32('Tuning', 'dwMIDIPitchFraction', { show: (v) => `${((v / 2 ** 32) * 100).toFixed(1)} cents up`, note: 'How far above that note it really is, as a fraction of a semitone.' });
            r.pick(
                'Time code',
                'dwSMPTEFormat',
                4,
                { 0: 'None', 24: '24 frames per second', 25: '25 frames per second', 29: '30 frames per second, dropping some', 30: '30 frames per second' },
                'How the time below counts.'
            );
            r.u32('Start time', 'dwSMPTEOffset', { hex: true, note: 'The time at which it starts: a byte each for hours, minutes, seconds and frames, from the top.' });
            const count = r.u32('Loops', 'cSampleLoops', { note: 'How many loops follow.' });
            r.u32('Extra size', 'cbSamplerData', { show: bytesLabel, note: 'How much the sampler’s maker added after the loops.' });
            const fit = Math.min(count, Math.floor((c.end - r.at) / 24));
            if (fit < count) walk.warn(`It says it has ${plural(count, 'loop')} ("smpl"), but there’s only room for ${n(fit)}.`);
            const list = listOf('More loops', 'sample-loop');
            for (let i = 0; i < fit; i++) {
                const p = new FieldReader(data, r.at + i * 24);
                list.add(
                    {
                        name: `Loop ${n(i + 1)}`,
                        offset: p.at,
                        length: 24,
                        value: `samples ${n(p.u32At(p.at + 8))} to ${n(p.u32At(p.at + 12))}`,
                        note: 'A part that repeats while the note is held.',
                        term: 'sample-loop',
                    },
                    () => {
                        p.u32('Number', 'dwIdentifier', { note: 'What the names in the list of labels call it by.' });
                        p.pick('Direction', 'dwType', 4, LOOPS, 'How it repeats.');
                        p.u32('Start', 'dwStart', { show: (v) => `sample ${n(v)}`, note: 'The first sample of the loop.' });
                        p.u32('End', 'dwEnd', { show: (v) => `sample ${n(v)}`, note: 'The last sample of the loop, which is played too.' });
                        p.u32('Fraction', 'dwFraction', { show: (v) => `${((v / 2 ** 32) * 100).toFixed(1)}% of a sample`, note: 'How far between two samples it loops, for fine tuning.' });
                        p.u32('Times', 'dwPlayCount', { show: (v) => (v ? n(v) : 'Forever'), note: 'How many times it plays.' });
                        return p.fields;
                    }
                );
            }
            r.fields.push(...list.fields);
            r.at += fit * 24;
            return { name: 'For a sampler', value: plural(count, 'loop'), note: 'How a sampler plays the sound as an instrument.', rest: ['For the sampler', 'What its maker added.'] };
        }
        case 'inst': {
            if (c.size < 7) return null;
            const signed = (v: number) => (v << 24) >> 24;
            r.u8('Note', 'bUnshiftedNote', { note: 'The MIDI note that plays it at its own pitch. 60 is middle C.' });
            r.u8('Tuning', 'chFineTune', { show: (v) => `${signed(v)} cents`, note: 'How far to shift its pitch, in hundredths of a semitone.' });
            r.u8('Volume', 'chGain', { show: (v) => `${signed(v)} dB`, note: 'How much louder or softer to play it.' });
            r.u8('Lowest note', 'bLowNote', { note: 'It’s used from this note up.' });
            r.u8('Highest note', 'bHighNote', { note: 'It’s used up to this note.' });
            r.u8('Softest', 'bLowVelocity', { note: 'It’s used for notes struck at least this hard, from 1.' });
            r.u8('Hardest', 'bHighVelocity', { note: 'It’s used for notes struck at most this hard, up to 127.' });
            return { name: 'As an instrument', note: 'Which notes play this sound.' };
        }
        case 'bext': {
            if (c.size < 602) return null;
            const what = r.fixed('Description', 'Description', 256, 'What the recording is.');
            r.fixed('Made by', 'Originator', 32, 'Who recorded it.');
            r.fixed('Reference', 'OriginatorReference', 32, 'What they call the recording.');
            r.fixed('Date', 'OriginationDate', 10, 'When it was recorded.');
            r.fixed('Time', 'OriginationTime', 8, 'At what time it was recorded.');
            r.u32('Start, low part', 'TimeReferenceLow', { note: 'How many samples after midnight the recording starts: the low 32 bits.' });
            r.u32('Start, high part', 'TimeReferenceHigh', { note: 'The high 32 bits.' });
            const version = r.u16('Version', 'Version', { note: 'Which version of this chunk’s layout it follows. Version 1 added the ID, and version 2 the loudness.' });
            r.bytes('ID', 'UMID', 64, 'A number that no other recording has, in SMPTE’s form. Zeros when there’s none.');
            if (version >= 2) {
                r.i16('Loudness', 'LoudnessValue', { ...loudness('LUFS'), note: 'How loud the whole is, as people hear it.' });
                r.i16('Loudness range', 'LoudnessRange', { ...loudness('LU'), note: 'How much the loudness varies.' });
                r.i16('Highest peak', 'MaxTruePeakLevel', { ...loudness('dBTP'), note: 'The loudest the wave ever gets, between samples too.' });
                r.i16('Loudest moment', 'MaxMomentaryLoudness', { ...loudness('LUFS'), note: 'The loudest 0.4 seconds.' });
                r.i16('Loudest stretch', 'MaxShortTermLoudness', { ...loudness('LUFS'), note: 'The loudest 3 seconds.' });
                r.bytes('Reserved', 'Reserved', 180, 'Room for later versions: zeros.');
            } else r.bytes('Reserved', 'Reserved', 190, 'Room for later versions: zeros.');
            if (r.at < c.end) r.fixed('History', 'CodingHistory', c.end - r.at, 'Every step from the first recording to this file, a line each.');
            return { name: 'For broadcasting', value: glimpse(what), note: 'What a broadcaster keeps with a recording (the Broadcast Wave Format).' };
        }
        case 'PEAK': {
            if (c.size < 8 + channels * 8) return null;
            r.u32('Version', 'version', { note: 'Always 1.' });
            r.u32('Written', 'timeStamp', {
                show: (v) => new Date(v * 1000).toISOString().slice(0, 19).replace('T', ' ') + ' UTC',
                note: 'When the peaks were measured. If the file is newer, they may be out of date.',
            });
            const shown = Math.min(channels, 256);
            for (let i = 0; i < shown; i++) {
                r.f32(`Peak, channel ${i + 1}`, 'value', { show: (v) => numberText(Number(Math.abs(v).toPrecision(4))), note: PEAK_NOTE });
                r.u32(`Where, channel ${i + 1}`, 'position', { show: (v) => `sample ${n(v)}`, note: 'Where that sample is.' });
            }
            return { name: 'Peaks', value: plural(channels, 'channel'), note: 'How loud each channel gets, which float samples can’t say without reading them all.' };
        }
        case 'LIST': {
            const form = listType(r, c);
            if (form === 'INFO') return infoList(walk, c, r);
            if (form !== 'adtl') return { name: `List ${JSON.stringify(form)}`, value: bytesLabel(c.size), note: walk.unknown, term: `LIST ${form}` };
            r.fields.push(
                ...riffChunks(
                    walk,
                    r.at,
                    c.end,
                    'in the list of labels ',
                    (t, tr) => {
                        if (t.size < 4) return null;
                        const place = tr.u32('Place', 'dwName', { note: 'Which of the marked places or loops this is about, by its number.' });
                        if (t.id === 'labl' || t.id === 'note') {
                            const text = textOf(data.subarray(tr.at, t.end)).replace(/\0.*$/s, '');
                            if (tr.at < t.end) tr.fixed('Text', 'data', t.end - tr.at, 'The text, which ends in a 0.');
                            return {
                                name: t.id === 'labl' ? 'Name' : 'Comment',
                                value: glimpse(text) || '(empty)',
                                note: `${t.id === 'labl' ? 'What place' : 'A comment on place'} ${n(place)}${t.id === 'labl' ? ' is called.' : '.'}`,
                            };
                        }
                        if (t.id === 'ltxt' && t.size >= 20) {
                            const length = tr.u32('Length', 'dwSampleLength', { show: samplesText, note: 'How much of the sound it covers, from the place on.' });
                            tr.fixed('Purpose', 'dwPurpose', 4, 'What it’s for: “rgn ” is a region, and “scrp” a script.');
                            tr.u16('Country', 'wCountry', { note: 'Which country the text is for. 0 is any.' });
                            tr.u16('Language', 'wLanguage', { note: 'The text’s language. 0 is any.' });
                            tr.u16('Dialect', 'wDialect', { note: 'The text’s dialect.' });
                            tr.u16('Code page', 'wCodePage', { note: 'The character set the text is in.' });
                            if (tr.at < t.end) tr.fixed('Text', 'data', t.end - tr.at, 'The text.');
                            return { name: 'Region', value: samplesText(length), note: `A stretch of the sound that starts at place ${n(place)}.` };
                        }
                        return null;
                    },
                    listOf('More labels')
                )
            );
            r.at = c.end;
            return { name: 'Labels', note: 'What the marked places are called.', term: 'LIST adtl' };
        }
        case 'id3 ':
        case 'ID3 ':
            return {
                name: 'MP3 tags',
                value: bytesLabel(c.size),
                note: 'Title, artist and so on, in the form MP3 files have them (ID3v2). WAV has no such chunk of its own, but many players read it.',
            };
        case '_PMX':
            return { name: 'Adobe’s properties', value: bytesLabel(c.size), note: 'What Adobe’s programs keep about the file, as XML (XMP).' };
        case 'iXML':
            return { name: 'Production notes', value: bytesLabel(c.size), note: 'What a field recorder notes about the take, as XML.' };
        default:
            return junk(c);
    }
}

const parser: FormatParser = {
    parse(data) {
        const look = new FieldReader(data, 0, 0, true);
        if (textOf(data.subarray(0, 4)) !== 'RIFF' || textOf(data.subarray(8, 12)) !== 'WAVE') throw new Error('No RIFF/WAVE header.');
        const warnings: string[] = [];
        const walk: ChunkWalk = {
            data,
            warn: (text) => {
                if (!warnings.includes(text)) warnings.push(text);
            },
            unknown: 'Not one the WAV format has, so players skip it.',
        };

        // Where the file ends: what the header says, unless its chunks go on past that. A size of 0 or 0xFFFFFFFF is
        // one a program writing to a pipe couldn't go back to fill in; some count the header's own 8 bytes too.
        const said = look.u32At(4);
        const streamed = said === 0 || said === 0xffffffff;
        const whole = said === data.length;
        const claimed = streamed || whole ? data.length : 8 + said;
        if (claimed > data.length) walk.warn(`It says it runs to ${bytesLabel(claimed)}, but the file ends at ${bytesLabel(data.length)}: it’s been cut short.`);
        let end = 12;
        while (end + 8 <= data.length && end < claimed) {
            const size = look.u32At(end + 4);
            end += 8 + size + (size & 1);
        }
        if (end < claimed || end > data.length) end = Math.min(claimed, data.length);
        else if (end > claimed + 1) walk.warn(`Its header says it ends at ${n(claimed)}, but its last chunk runs to ${n(end)}: a player that believes the header would cut the sound short.`);

        let format = null as WaveFormat | null;
        let sound = null as { at: number; end: number } | null;
        const fields = [
            riffHeader(data, 0, 'A sound.', whole),
            ...riffChunks(walk, 12, end, '', (c, r) => {
                if (c.id === 'fmt ') {
                    if (format) walk.warn('It has a second format chunk ("fmt "): players use the first.');
                    if (c.size < 14) walk.warn(`Its format chunk ("fmt ") is ${bytesLabel(c.size)}, too short for the 14 it needs.`);
                    const read = waveFormat(r, c.end);
                    format ??= read;
                    return {
                        name: 'Format',
                        value: `${soundFormatName(read.tag) ?? `format ${h(read.tag, 4)}`}, ${channelsText(read.channels).toLowerCase()}, ${n(read.rate)} Hz${read.bits ? `, ${read.bits}-bit` : ''}`,
                        note: 'How the sound is stored, which a player needs to know before it plays any.',
                    };
                }
                if (c.id !== 'data') return otherChunk(walk, c, r, format?.channels ?? 0);
                if (sound) walk.warn('It has a second chunk of sound ("data"): players use the first.');
                else {
                    if (!format) walk.warn('Its sound comes before the chunk that says how it’s stored ("fmt "): many players won’t play it.');
                    sound = { at: c.start, end: c.end };
                }
                const f = format;
                if (f && f.channels > 0 && ((f.tag === WAV_MS_ADPCM && f.blockAlign > 7 * f.channels) || (f.tag === WAV_IMA_ADPCM && f.blockAlign > 4 * f.channels))) {
                    const { fields: blocks, bad } = adpcmBlocks(data, c.start, c.end, f);
                    if (bad) walk.warn(`${plural(bad, 'block')} of its sound ${bad === 1 ? 'starts' : 'start'} at a step past the table’s last (88), where a careless player reads outside its table.`);
                    r.fields.push(...blocks);
                    r.at = c.end;
                }
                return {
                    name: 'Sound',
                    value: bytesLabel(c.size),
                    note: 'The sound itself.',
                    rest: [
                        'Samples',
                        f?.tag === WAV_PCM
                            ? `Each is ${f.bits <= 8 ? 'from 0 to 255, with silence at 128' : `a signed ${f.bits}-bit number, with silence at 0`}.${f.channels > 1 ? ' The channels take turns.' : ''}`
                            : 'The samples, stored as the format chunk says.',
                    ],
                };
            }),
        ];
        const f = format as WaveFormat | null;
        const data_ = sound as { at: number; end: number } | null;
        if (!f) walk.warn('It has no chunk that says how its sound is stored ("fmt "): it can’t be played.');
        if (!data_) warnings.push("There's no data chunk.");
        if (f && f.tag === WAV_PCM) {
            const block = f.channels * Math.ceil(f.bits / 8);
            if (f.blockAlign !== block)
                walk.warn(`Its format says a sample of every channel takes ${bytesLabel(f.blockAlign)}, but ${plural(f.channels, 'channel')} of ${f.bits} bits take ${bytesLabel(block)}.`);
            else if (f.bytesPerSecond !== f.rate * f.blockAlign)
                walk.warn(`Its format says a second of sound takes ${bytesLabel(f.bytesPerSecond)}, but it takes ${bytesLabel(f.rate * f.blockAlign)}.`);
        }

        let clip: AudioClip | undefined;
        if (f && data_ && f.channels > 0 && f.rate > 0) {
            const bytes = data.subarray(data_.at, data_.end);
            const { tag, channels, rate, blockAlign, bits } = f;
            const decoded = (samples: Int16Array): AudioClip => ({ wav: wav(samples, rate, channels), sampleRate: rate, channels, bits: 16, seconds: samples.length / channels / rate });
            if (tag === WAV_PCM && bits > 0) clip = { wav: data, sampleRate: rate, channels, bits, seconds: bytes.length / (rate * channels * (bits / 8)) };
            else if (tag === WAV_MS_ADPCM && blockAlign > 7 * channels) clip = decoded(decodeMsAdpcm(bytes, channels, blockAlign, f.coefficients.length ? f.coefficients : MS_COEFFICIENTS));
            else if (tag === WAV_IMA_ADPCM && blockAlign > 4 * channels) clip = decoded(decodeImaWav(bytes, channels, blockAlign));
            else warnings.push(`Sound in format ${soundFormatName(tag) ?? tag} can't be played here.`);
        }

        const kind = f ? (soundFormatName(f.tag) ?? `format ${f.tag}`) : 'no format';
        return {
            title: `Sound (WAV, ${kind})`,
            summary: [
                ['Format', f ? (soundFormatName(f.tag) ?? String(f.tag)) : 'None'],
                ['Channels', channelsText(f?.channels ?? 0)],
                ['Sample rate', `${n(f?.rate ?? 0)} Hz`],
                ...(clip ? [['Length', `${clip.seconds.toFixed(2)} s`] as [string, string]] : []),
            ],
            fields,
            preview: clip ? { kind: 'audio', ...clip } : undefined,
            end,
            warnings,
        };
    },
};

export default parser;
