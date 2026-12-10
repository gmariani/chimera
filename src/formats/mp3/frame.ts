import { field } from '../../core/bytes';
import type { Field } from '../../core/types';

/**
 * An MPEG audio frame: a 4-byte header, a CRC when the header asks for one, and the coded sound. In layer III, side
 * information follows: where the frame's audio data starts (it can start in frames before, the "bit reservoir") and how
 * each granule of each channel is coded. Names and layouts are ISO/IEC 11172-3's (MPEG-1, 2.4.1.3 and 2.4.1.7) and
 * 13818-3's (MPEG-2's lower sample rates); MPEG-2.5 is Fraunhofer's extension of MPEG-2 to lower rates still, which
 * takes a bit from the sync word and isn't in either standard. The bit rates, sample rates and frame lengths agree with
 * FFmpeg's (libavcodec/mpegaudiotabs.h and mpegaudiodecheader.c).
 */

const BITRATES: Record<string, number[]> = {
    // MPEG-1, layers I, II, III; then MPEG-2 and 2.5, layer I, and layers II and III.
    '1-1': [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
    '1-2': [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
    '1-3': [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
    '2-1': [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
    '2-2': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const RATES: Record<number, number[]> = { 1: [44100, 48000, 32000], 2: [22050, 24000, 16000], 25: [11025, 12000, 8000] };
export const MODES = ['Stereo', 'Joint stereo', 'Dual channel', 'Single channel'];

export interface MpegFrame {
    /** 1, 2, or 25 for 2.5. */
    version: number;
    layer: number;
    /** In bits per second. */
    bitrate: number;
    rate: number;
    channels: number;
    /** The whole frame, header included, in bytes. */
    length: number;
    samples: number;
    /** Whether a 16-bit CRC follows the header. */
    crc: boolean;
    mode: number;
}

/** The frame header at `at`, if there's a valid one (free-format frames, bit rate 0, can't be measured, so aren't). */
export function mpegFrame(data: Uint8Array, at: number): MpegFrame | null {
    if (at + 4 > data.length || data[at] !== 0xff || (data[at + 1] & 0xe0) !== 0xe0) return null;
    const v = (data[at + 1] >> 3) & 3;
    const l = (data[at + 1] >> 1) & 3;
    const b = data[at + 2] >> 4;
    const r = (data[at + 2] >> 2) & 3;
    if (v === 1 || l === 0 || b === 0 || b === 15 || r === 3) return null;
    const version = v === 3 ? 1 : v === 2 ? 2 : 25;
    const layer = 4 - l;
    const bitrate = BITRATES[version === 1 ? `1-${layer}` : layer === 1 ? '2-1' : '2-2'][b] * 1000;
    const rate = RATES[version][r];
    const padding = (data[at + 2] >> 1) & 1;
    const samples = layer === 1 ? 384 : layer === 3 && version !== 1 ? 576 : 1152;
    const length = layer === 1 ? (Math.floor((12 * bitrate) / rate) + padding) * 4 : Math.floor(((samples / 8) * bitrate) / rate) + padding;
    const mode = data[at + 3] >> 6;
    return { version, layer, bitrate, rate, channels: mode === 3 ? 1 : 2, length, samples, crc: !(data[at + 1] & 1), mode };
}

/** How long layer III's side information is: 32 or 17 bytes in MPEG-1 (stereo, mono), 17 or 9 in MPEG-2 and 2.5. */
export const sideInfoLength = (f: MpegFrame) => (f.version === 1 ? (f.channels === 1 ? 17 : 32) : f.channels === 1 ? 9 : 17);

/** Thrown by BitFields given an end, for a read that would go past it. */
export class PastEnd extends Error {}

/**
 * Reads bits, high first, from `start` (a byte), and makes fields of them that cover the bytes they touch. Given `end`
 * (a byte), a read past it throws PastEnd.
 */
export class BitFields {
    private bit: number;
    constructor(
        private readonly data: Uint8Array,
        start: number,
        private readonly end = Infinity
    ) {
        this.bit = start * 8;
    }

    get position(): number {
        return this.bit;
    }

    /** Bits left before `end`. */
    get left(): number {
        return this.end * 8 - this.bit;
    }

    skip(n: number) {
        if (this.bit + n > this.end * 8) throw new PastEnd();
        this.bit += n;
    }

    read(n: number): number {
        if (this.bit + n > this.end * 8) throw new PastEnd();
        let v = 0;
        for (let i = 0; i < n; i++, this.bit++) v = v * 2 + ((this.data[this.bit >> 3] >> (7 - (this.bit & 7))) & 1);
        return v;
    }

    /** The next `n` bits as a field: `describe` gives its value in words from the number. */
    field(name: string, n: number, describe: (v: number) => string | number, note: string, term?: string): Field & { number: number } {
        const from = this.bit;
        const v = this.read(n);
        const offset = from >> 3;
        const f = field(name, offset, ((this.bit + 7) >> 3) - offset, describe(v), note, term, n === 1 ? v : v.toString(2).padStart(n, '0'));
        return Object.assign(f, { number: v });
    }
}

const n = (v: number) => v.toLocaleString('en-US');
const yesNo = (v: number) => (v ? 'Yes' : 'No');

const VERSION_NAMES = ['MPEG-2.5 (Fraunhofer’s extension, not in the standards)', 'Reserved', 'MPEG-2 (ISO/IEC 13818-3, the lower sample rates)', 'MPEG-1 (ISO/IEC 11172-3)'];
const LAYER_NAMES = ['Reserved', 'Layer III', 'Layer II', 'Layer I'];
const EMPHASES = ['None', '50/15 microseconds', 'Reserved', 'CCITT J.17'];

/** The 4-byte header's fields, bit by bit. */
export function headerFields(data: Uint8Array, at: number, f: MpegFrame): Field[] {
    const r = new BitFields(data, at);
    const out: Field[] = [
        r.field('Frame sync', 11, () => '11 bits set', 'Eleven 1 bits say a frame starts here. The standards make it 12; MPEG-2.5 takes the twelfth for its version.', 'syncword'),
        r.field('Version', 2, (v) => VERSION_NAMES[v], 'Which MPEG audio standard the frame follows: each has its own sample rates and bit rates.', 'ID'),
        r.field('Layer', 2, (v) => LAYER_NAMES[v], 'Which of the three ways of coding sound: layer III is what an MP3 is.', 'layer'),
        r.field(
            'CRC',
            1,
            (v) => (v ? 'No' : 'Yes: 16 bits after the header'),
            'Whether a CRC of the header and the side information follows the header, to find damage: 0 says one does.',
            'protection_bit'
        ),
        r.field(
            'Bit rate',
            4,
            (v) => (v ? `${n(f.bitrate / 1000)} kbit/s` : 'Free format'),
            'How many bits a second the sound takes, from the version and layer’s table. It sets how long the frame is.',
            'bitrate_index'
        ),
        r.field('Sample rate', 2, () => `${n(f.rate)} Hz`, 'How many samples a second, from the version’s table.', 'sampling_frequency'),
        r.field(
            'Padding',
            1,
            (v) => (v ? `Yes: 1 more ${f.layer === 1 ? '4-byte slot' : 'byte'}` : 'No'),
            'Whether the frame is a slot longer than its bit rate makes it, which keeps the average bit rate exact.',
            'padding_bit'
        ),
        r.field('Private', 1, yesNo, 'Free for programs to use; decoders ignore it.', 'private_bit'),
        r.field('Channel mode', 2, (v) => MODES[v], 'Joint stereo codes what the channels share once; dual channel is two separate sounds, such as two languages.', 'mode'),
        r.field(
            'Mode extension',
            2,
            (v) =>
                f.mode !== 1
                    ? 'Not used (only joint stereo has one)'
                    : f.layer === 3
                      ? `${v & 2 ? 'Middle/side stereo' : 'No middle/side stereo'}, ${v & 1 ? 'intensity stereo' : 'no intensity stereo'}`
                      : `Intensity stereo from band ${4 + v * 4} to 31`,
            'In joint stereo, which ways of sharing the channels the frame uses.',
            'mode_extension'
        ),
        r.field('Copyright', 1, yesNo, 'Whether the sound is under copyright: a flag, not enforced.', 'copyright'),
        r.field('Original', 1, (v) => (v ? 'Original' : 'Copy'), 'Whether this is the original recording or a copy: a flag, not enforced.', 'original/home'),
        r.field('Emphasis', 2, (v) => EMPHASES[v], 'A treble boost the sound was recorded with, which the player is to undo. Almost never used.', 'emphasis'),
    ];
    return out;
}

/** CRC-16 with the polynomial MPEG audio uses (x¹⁶ + x¹⁵ + x² + 1), high bit first, from 0xFFFF. */
export function mpegCrc(data: Uint8Array, from: number, to: number, crc = 0xffff): number {
    for (let i = from; i < to; i++) {
        crc ^= data[i] << 8;
        for (let k = 0; k < 8; k++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x8005) & 0xffff : (crc << 1) & 0xffff;
    }
    return crc;
}

const BLOCK_TYPES = ['Normal', 'Start: from long windows to short', 'Short: three short windows', 'End: from short windows back to long'];

/**
 * Layer III's side information: where the frame's audio data starts, and for each granule (MPEG-1 has two in a frame,
 * MPEG-2 and 2.5 one) and channel how its part of the audio data is coded. Also gives main_data_begin.
 */
export function sideInfoFields(data: Uint8Array, at: number, f: MpegFrame): { fields: Field[]; mainDataBegin: number; mainBits: number } {
    const r = new BitFields(data, at);
    const mpeg1 = f.version === 1;
    const channels = f.channels;
    const begin = r.field(
        'Audio data starts',
        mpeg1 ? 9 : 8,
        (v) => (v ? `${n(v)} bytes back, in the frames before` : 'Here, after the side information'),
        'How far before this frame’s side information ends its audio data starts: frames that need fewer bits leave room that later ones fill (the bit reservoir). 0 is right after it.',
        'main_data_begin'
    );
    const fields: Field[] = [begin, r.field('Private bits', mpeg1 ? (channels === 1 ? 5 : 3) : channels, (v) => v, 'Free for programs to use; decoders ignore them.', 'private_bits')];
    if (mpeg1)
        for (let ch = 0; ch < channels; ch++) {
            const label = channels === 1 ? '' : ch ? ', right' : ', left';
            fields.push(
                r.field(
                    `Scale factors shared${label}`,
                    4,
                    (v) => (v ? `Bands ${[8, 4, 2, 1].flatMap((b, i) => (v & b ? [['0–5', '6–10', '11–15', '16–20'][i]] : [])).join(', ')}` : 'None'),
                    'Which groups of scale-factor bands the second granule takes from the first instead of coding again.',
                    'scfsi'
                )
            );
        }
    let mainBits = 0;
    for (let gr = 0; gr < (mpeg1 ? 2 : 1); gr++)
        for (let ch = 0; ch < channels; ch++) {
            const start = r.position;
            const kids: Field[] = [];
            const part = r.field(
                'Audio data length',
                12,
                (v) => `${n(v)} bits`,
                'How many bits of the audio data this granule’s channel takes: its scale factors and Huffman-coded values.',
                'part2_3_length'
            );
            mainBits += part.number;
            kids.push(part);
            kids.push(r.field('Big values', 9, (v) => `${n(v)} pairs`, 'How many pairs of values the big-values region has: the low frequencies, coded with the tables below.', 'big_values'));
            kids.push(r.field('Global gain', 8, (v) => v, 'The quantizer’s step size, as 2^((gain − 210) / 4): how loud the granule is overall.', 'global_gain'));
            kids.push(
                r.field(
                    'Scale factor sizes',
                    mpeg1 ? 4 : 9,
                    (v) => v,
                    mpeg1 ? 'Picks how many bits each band’s scale factor takes, from a table of 16.' : 'Picks how many bits each band’s scale factor takes; MPEG-2 packs the choice in 9 bits.',
                    'scalefac_compress'
                )
            );
            const switching = r.field('Window switching', 1, yesNo, 'Whether the granule uses a window other than the normal long one: a block type follows if so.', 'window_switching_flag');
            kids.push(switching);
            if (switching.number) {
                kids.push(r.field('Block type', 2, (v) => BLOCK_TYPES[v], 'Which window the granule is transformed with: short windows follow sharp sounds more closely.', 'block_type'));
                kids.push(r.field('Mixed block', 1, yesNo, 'Whether the lowest two bands use long windows while the rest use short.', 'mixed_block_flag'));
                for (let i = 0; i < 2; i++)
                    kids.push(r.field(`Huffman table, region ${i}`, 5, (v) => (v ? `Table ${v}` : 'Table 0 (all zero)'), 'Which Huffman table codes the region’s values.', `table_select[${i}]`));
                for (let i = 0; i < 3; i++) kids.push(r.field(`Gain, short window ${i + 1}`, 3, (v) => v, 'Lowers the short window’s gain by 8 quantizer steps for each.', `subblock_gain[${i}]`));
            } else {
                for (let i = 0; i < 3; i++)
                    kids.push(r.field(`Huffman table, region ${i}`, 5, (v) => (v ? `Table ${v}` : 'Table 0 (all zero)'), 'Which Huffman table codes the region’s values.', `table_select[${i}]`));
                kids.push(r.field('Region 0 bands', 4, (v) => `${v + 1} bands`, 'How many scale-factor bands the first region of big values covers, less one.', 'region0_count'));
                kids.push(r.field('Region 1 bands', 3, (v) => `${v + 1} bands`, 'How many scale-factor bands the second region covers, less one; the third has the rest.', 'region1_count'));
            }
            if (mpeg1) kids.push(r.field('Pre-emphasis', 1, yesNo, 'Whether the high bands’ scale factors get a fixed boost added.', 'preflag'));
            kids.push(r.field('Scale factor steps', 1, (v) => (v ? 'Steps of 2' : 'Steps of √2'), 'How coarse the scale factors’ steps are.', 'scalefac_scale'));
            kids.push(r.field('Count1 table', 1, (v) => (v ? 'Table B' : 'Table A'), 'Which Huffman table codes the values past the big ones, which are each −1, 0 or 1.', 'count1table_select'));
            const offset = start >> 3;
            fields.push({
                name: `Granule ${gr + 1}${channels === 1 ? '' : ch ? ', right' : ', left'}`,
                offset,
                length: ((r.position + 7) >> 3) - offset,
                value: `${n(part.number)} bits of audio data`,
                note: `How this ${mpeg1 ? 'half of the frame (576 samples)' : 'frame (576 samples)'}${channels === 1 ? '' : ', for one channel,'} is coded.`,
                children: kids,
            });
        }
    return { fields, mainDataBegin: begin.number, mainBits };
}
