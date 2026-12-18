import { bytesLabel, field } from '../../core/bytes';
import type { Field } from '../../core/types';
import { BitFields, headerFields as mpegHeaderFields, mpegFrame, PastEnd, sideInfoFields, sideInfoLength } from '../mp3/frame';
import { SOUND_FORMATS, SOUND_RATES, soundRate } from './audio';
import { profileName, readSps, SLICE_TYPES, sliceHeader } from './avc';

/**
 * FLV's parts as fields, named as Adobe's "Video File Format Specification" 10.1 (annex E) names them: the header, each
 * tag's header, the sound and video headers, and what's in their data. The video packets inside follow the SWF File
 * Format Specification, version 19 (its video chapter: Sorenson Spark's H.263 header, Screen Video and Screen Video 2;
 * its sound chapter for ADPCM), with FFmpeg's flashsv.c and flashsv2enc.c for what Screen Video 2's color depths mean;
 * FFmpeg's vp6.c and vp56.c for VP6's frame header (On2 published no spec of it), facts only; ISO/IEC 14496-15 for
 * H.264's configuration record and its frames' NAL units, ITU-T H.264 for the NAL units themselves (7.3.1, 7.3.2.1.1,
 * 7.3.3, D.1), and ISO/IEC 14496-3 for AAC's configuration (1.6.2.1, 4.4.1).
 */

const n = (v: number) => v.toLocaleString('en-US');
const yesNo = (v: number) => (v ? 'Yes' : 'No');
const hex = (v: number, digits = 2) => `0x${v.toString(16).toUpperCase().padStart(digits, '0')}`;

export const TAG_TYPES: Record<number, string> = { 8: 'Sound', 9: 'Video', 18: 'Script data' };
export const VIDEO_CODECS: Record<number, string> = {
    1: 'JPEG (never used)',
    2: 'Sorenson Spark (H.263)',
    3: 'Screen Video',
    4: 'On2 VP6',
    5: 'On2 VP6 with alpha',
    6: 'Screen Video 2',
    7: 'H.264 (AVC)',
};
export const FRAME_TYPES: Record<number, string> = { 1: 'key frame', 2: 'frame', 3: 'disposable frame', 4: 'key frame made by the server', 5: 'command' };

/** A time in milliseconds, as m:ss.mmm (h:mm:ss.mmm past an hour). */
export const time = (ms: number) => {
    const s = ms / 1000;
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = (s % 60).toFixed(3).padStart(6, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
};

/** How many fields, counting every one inside. */
export const fieldCount = (list: Field[]): number => list.reduce((s, f) => s + 1 + fieldCount(f.children ?? []), 0);

/** What's found wrong inside tags, by kind: how many tags, and the first's number. */
export type Problems = Map<string, { first: number; count: number }>;

/** What reading one tag's data needs from the tags before it. */
export interface TagContext {
    /** The tag's number, from 1. */
    number: number;
    /** Whether to break its data into its parts (false past the budget for fields). */
    detail: boolean;
    /** Bytes of an MP3 frame begun in an earlier sound tag that are still to come. */
    mp3Carry: number;
    /** How many bytes give each H.264 NAL unit's length, from the configuration (4 until it's read). */
    nalLength: number;
    problems: Problems;
}

function problem(ctx: TagContext, kind: string) {
    const p = ctx.problems.get(kind);
    if (p) p.count++;
    else ctx.problems.set(kind, { first: ctx.number, count: 1 });
}

/** The file's header: the signature, the version, what it has, and where the tags start. */
export function fileHeaderFields(data: Uint8Array, start: number): Field[] {
    const r = new BitFields(data, 4);
    return [
        field('Signature', 0, 3, '“FLV”', 'Says the file is Flash Video.', 'Signature', '46 4C 56'),
        field('Version', 3, 1, data[3], 'The format’s version: always 1.', 'Version', data[3]),
        r.field('Reserved', 5, (v) => (v ? `${v} (should be 0)` : 0), 'Unused, and 0.', 'TypeFlagsReserved'),
        r.field('Has sound', 1, yesNo, 'Whether the file has sound tags.', 'TypeFlagsAudio'),
        r.field('Reserved', 1, (v) => (v ? `${v} (should be 0)` : 0), 'Unused, and 0.', 'TypeFlagsReserved'),
        r.field('Has video', 1, yesNo, 'Whether the file has video tags.', 'TypeFlagsVideo'),
        field('Header size', 5, 4, bytesLabel(start), 'Where the tags start: the size of this header, 9 bytes in version 1.', 'DataOffset', start),
    ];
}

/** A tag's 11-byte header. */
export function tagHeaderFields(data: Uint8Array, at: number): Field[] {
    const r = new BitFields(data, at);
    const size = (data[at + 1] << 16) | (data[at + 2] << 8) | data[at + 3];
    const low = (data[at + 4] << 16) | (data[at + 5] << 8) | data[at + 6];
    const high = data[at + 7];
    const stream = (data[at + 8] << 16) | (data[at + 9] << 8) | data[at + 10];
    return [
        r.field('Reserved', 2, (v) => (v ? `${v} (should be 0)` : 0), 'Kept for Flash Media Server; 0 in a file.', 'Reserved'),
        r.field(
            'Filtered',
            1,
            (v) => (v ? 'Yes: encrypted' : 'No'),
            'Whether the data has to go through a filter before it can be read: in practice, that it’s encrypted (Flash Access), with the encryption’s header and parameters before the data.',
            'Filter'
        ),
        r.field('Tag type', 5, (v) => TAG_TYPES[v] ?? `${v}, not one FLV has`, '8 is sound, 9 video, 18 script data.', 'TagType'),
        field('Data size', at + 1, 3, bytesLabel(size), 'How long the tag’s data is, after this 11-byte header.', 'DataSize', size),
        field(
            'Timestamp',
            at + 4,
            3,
            high ? `${n(low)} ms (the low 24 bits)` : `${time(low)} (${n(low)} ms)`,
            'When the tag’s data plays, in milliseconds from the start: its low 24 bits.',
            'Timestamp',
            low
        ),
        field(
            'Timestamp, high bits',
            at + 7,
            1,
            high ? `${high}: the whole time is ${time(high * 2 ** 24 + low)}` : 0,
            'The 8 bits above the timestamp’s 24, for movies longer than 4 hours 39 minutes.',
            'TimestampExtended',
            high
        ),
        field('Stream ID', at + 8, 3, stream, 'Always 0.', 'StreamID', stream),
    ];
}

/** Each NAL unit's type (nal_unit_type), in H.264's terms made plain. */
const NAL_TYPES: Record<number, string> = {
    1: 'Slice',
    2: 'Slice data, partition A',
    3: 'Slice data, partition B',
    4: 'Slice data, partition C',
    5: 'Slice of an IDR picture',
    6: 'SEI (supplemental enhancement information)',
    7: 'Sequence parameter set',
    8: 'Picture parameter set',
    9: 'Access unit delimiter',
    10: 'End of sequence',
    11: 'End of stream',
    12: 'Filler data',
    13: 'Sequence parameter set extension',
    14: 'Prefix NAL unit',
    15: 'Subset sequence parameter set',
    19: 'Slice of an auxiliary picture',
    20: 'Slice extension',
};
const nalType = (t: number) => NAL_TYPES[t] ?? (t === 0 || t >= 24 ? `Type ${t} (unspecified)` : `Type ${t} (reserved)`);

const CHROMA = ['Monochrome (no color)', '4:2:0 (color at half the width and height)', '4:2:2 (color at half the width)', '4:4:4 (color at full size)'];

/** The bytes from `from` to `to`, or what's left of them, as one field. */
const rest = (name: string, from: number, to: number, note: string, term?: string) => field(name, from, to - from, bytesLabel(to - from), note, term);

/** A NAL unit's header byte and its payload, as far as is read here. */
function nalFields(data: Uint8Array, at: number, length: number): { fields: Field[]; value: string } {
    const r = new BitFields(data, at, at + length);
    const type = data[at] & 31;
    const out: Field[] = [
        r.field('Forbidden zero', 1, (v) => (v ? '1 (should be 0: the unit is damaged)' : 0), 'Always 0; a 1 marks a unit known to be damaged.', 'forbidden_zero_bit'),
        r.field(
            'Reference importance',
            2,
            (v) => (v ? `${v} (other pictures can refer to it)` : '0 (nothing refers to it)'),
            'Whether pictures after it can refer to this unit; 0 says it can be dropped without harming the rest.',
            'nal_ref_idc'
        ),
        r.field('Type', 5, nalType, 'What the unit holds.', 'nal_unit_type'),
    ];
    const end = at + length;
    let value = nalType(type);
    if (length <= 1) return { fields: out, value };
    const nal = data.subarray(at, end);
    if (type === 7 && length >= 4) {
        out.push(field('Profile', at + 1, 1, profileName(data[at + 1]), 'Which tools of H.264 the stream may use: Baseline, Main and High are the common ones.', 'profile_idc', data[at + 1]));
        const flags = new BitFields(data, at + 2);
        for (let i = 0; i < 6; i++)
            out.push(
                flags.field(
                    `Constraint ${i}`,
                    1,
                    yesNo,
                    i === 3 && data[at + 1] === 66
                        ? 'With Baseline at level 1.1, says it’s level 1b.'
                        : 'Says the stream also keeps to the limits of another profile, so decoders of that one can play it.',
                    `constraint_set${i}_flag`
                )
            );
        out.push(flags.field('Reserved', 2, (v) => v, 'Always 0.', 'reserved_zero_2bits'));
        out.push(
            field(
                'Level',
                at + 3,
                1,
                (data[at + 3] / 10).toFixed(1),
                'How much decoding the stream needs at most: its picture size, frame rate and bit rate, by level’s table.',
                'level_idc',
                data[at + 3]
            )
        );
        const f = field(
            'The rest',
            at + 4,
            length - 4,
            bytesLabel(length - 4),
            'Exp-Golomb-coded numbers: the picture’s size in macroblocks, how it’s cropped, and how frames are numbered and ordered.'
        );
        try {
            const sps = readSps(nal);
            f.value = `${sps.width} × ${sps.height}`;
            f.facts = [
                ['Picture', `${sps.width} × ${sps.height}`],
                ['Color', CHROMA[sps.chroma] ?? String(sps.chroma)],
                ['Pictures are', sps.framesOnly ? 'Frames' : 'Frames or fields (interlaced)'],
                ['Reference frames', n(sps.referenceFrames)],
                ['Its number', String(sps.id)],
            ];
            value = `Sequence parameter set, ${profileName(data[at + 1])} at level ${(data[at + 3] / 10).toFixed(1)}, ${sps.width} × ${sps.height}`;
        } catch (e) {
            f.facts = [['Can’t be read', e instanceof Error ? e.message : String(e)]];
        }
        out.push(f);
    } else if (type === 1 || type === 5) {
        const s = sliceHeader(nal);
        const f = field(
            'Slice',
            at + 1,
            length - 1,
            bytesLabel(length - 1),
            type === 5
                ? 'The slice header, then the slice’s macroblocks. An IDR picture is a key frame: nothing after it refers to anything before.'
                : 'The slice header, then the slice’s macroblocks.'
        );
        if (s) {
            const kind = SLICE_TYPES[s.type % 5];
            f.facts = [
                ['Slice type', kind ? `${kind}${s.type >= 5 ? ', as is every slice of the picture' : ''}` : `${s.type} (not one H.264 has)`],
                ['First macroblock', n(s.firstMb)],
                ['Picture parameter set', String(s.pps)],
            ];
            if (kind) value = `${type === 5 ? 'IDR slice' : 'Slice'} (${kind.split(' ')[0]})`;
        }
        out.push(f);
    } else if (type === 6) out.push(...seiFields(data, at + 1, end));
    else out.push(rest('Payload', at + 1, end, `What the ${nalType(type).toLowerCase()} holds.`));
    return { fields: out, value };
}

const SEI_TYPES: Record<number, string> = {
    0: 'Buffering period',
    1: 'Picture timing',
    2: 'Pan-scan rectangle',
    3: 'Filler',
    4: 'User data, registered (ITU-T T.35)',
    5: 'User data, unregistered',
    6: 'Recovery point',
};

/** SEI messages, each a type and a size (both in bytes of 255 and a last one under), then its payload; then the stop bit. */
function seiFields(data: Uint8Array, from: number, end: number): Field[] {
    const out: Field[] = [];
    // Emulation prevention bytes would move the payload's bytes from where they're counted: read those as a whole.
    for (let i = from; i + 2 < end; i++)
        if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 3) return [rest('Messages', from, end, 'SEI messages: information about the pictures that decoding doesn’t need.')];
    let p = from;
    const number = () => {
        let v = 0;
        const at = p;
        while (p < end && data[p] === 0xff) v += data[p++];
        if (p >= end) return null;
        v += data[p++];
        return { v, at, length: p - at };
    };
    while (p < end && !(p === end - 1 && data[p] === 0x80)) {
        const start = p;
        const type = number();
        const size = type && number();
        if (!type || !size || p + size.v > end) {
            out.push(rest('Cut short', start, end, 'An SEI message that runs past the end of its NAL unit.'));
            return out;
        }
        const kids = [
            field('Payload type', type.at, type.length, SEI_TYPES[type.v] ?? String(type.v), 'What the message is: each 255 byte adds 255, and the last byte adds itself.', 'payloadType', type.v),
            field('Payload size', size.at, size.length, bytesLabel(size.v), 'How long the payload is, counted the same way.', 'payloadSize', size.v),
        ];
        let value = SEI_TYPES[type.v] ?? `Type ${type.v}`;
        if (type.v === 5 && size.v >= 16) {
            const id = [...data.subarray(p, p + 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
            kids.push(
                field('UUID', p, 16, `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`, 'Who the data is from, and what it is.', 'uuid_iso_iec_11578')
            );
            const bytes = data.subarray(p + 16, p + size.v);
            const text = new TextDecoder('latin1').decode(bytes).replace(/\0+$/, '');
            const printable = /^[\x20-\x7e\t\r\n]*$/.test(text);
            kids.push(
                field(
                    'Data',
                    p + 16,
                    size.v - 16,
                    printable && text ? text.slice(0, 20_000) : bytesLabel(size.v - 16),
                    'Whatever its writer puts there: x264 writes its version and settings.',
                    'user_data_payload_byte'
                )
            );
            if (printable && /^x264 /.test(text)) value = `${value}: ${text.split(' - ')[0]}${text.match(/ - (core \d+)/) ? `, ${text.match(/ - (core \d+)/)![1]}` : ''}`;
        } else if (size.v) kids.push(field('Payload', p, size.v, bytesLabel(size.v), undefined, 'sei_payload'));
        p += size.v;
        out.push({ name: 'Message', offset: start, length: p - start, value, term: 'sei_message', children: kids });
    }
    if (p < end) out.push(field('Stop bit', p, 1, hex(data[p]), 'A 1 bit, then 0s to the end of the byte: the payload ends here.', 'rbsp_trailing_bits'));
    return out;
}

/** H.264's configuration record (AVCDecoderConfigurationRecord), as an AVC video tag with packet type 0 holds it. */
function avcConfigFields(data: Uint8Array, from: number, to: number, ctx: TagContext): Field[] {
    const out: Field[] = [];
    let p = from;
    const cut = () => out.push(rest('Cut short', p, to, 'More of the configuration, which ends before all it says it has.'));
    if (to - p < 6) {
        cut();
        return out;
    }
    out.push(
        field('Version', p, 1, data[p], 'Always 1.', 'configurationVersion'),
        field('Profile', p + 1, 1, profileName(data[p + 1]), 'The sequence parameter set’s profile, repeated here.', 'AVCProfileIndication', data[p + 1]),
        field('Profile compatibility', p + 2, 1, hex(data[p + 2]), 'The sequence parameter set’s constraint flags, repeated here.', 'profile_compatibility', hex(data[p + 2])),
        field('Level', p + 3, 1, (data[p + 3] / 10).toFixed(1), 'The sequence parameter set’s level, repeated here.', 'AVCLevelIndication', data[p + 3])
    );
    const r = new BitFields(data, p + 4);
    out.push(r.field('Reserved', 6, (v) => (v === 63 ? 'All 1s' : `${v.toString(2)} (should be all 1s)`), 'Six 1 bits.', 'reserved'));
    const size = r.field('NAL unit length size', 2, (v) => `${v + 1} byte${v ? 's' : ''}`, 'How many bytes give each NAL unit’s length in the frames, less 1.', 'lengthSizeMinusOne');
    out.push(size);
    if (size.number !== 2) ctx.nalLength = size.number + 1;
    out.push(r.field('Reserved', 3, (v) => (v === 7 ? 'All 1s' : `${v.toString(2)} (should be all 1s)`), 'Three 1 bits.', 'reserved'));
    const count = r.field('Sequence parameter sets', 5, n, 'How many follow: nearly always 1.', 'numOfSequenceParameterSets');
    out.push(count);
    p += 6;
    const sets = (howMany: number, name: string, lengthTerm: string, unitTerm: string): boolean => {
        for (let i = 0; i < howMany; i++) {
            if (p + 2 > to) return false;
            const length = (data[p] << 8) | data[p + 1];
            if (p + 2 + length > to) return false;
            const nal = nalFields(data, p + 2, length);
            out.push({
                name,
                offset: p,
                length: 2 + length,
                value: nal.value,
                children: [
                    field('Length', p, 2, bytesLabel(length), 'How long the NAL unit after it is.', lengthTerm, length),
                    { name: 'NAL unit', offset: p + 2, length, value: nal.value, term: unitTerm, children: nal.fields },
                ],
            });
            p += 2 + length;
        }
        return true;
    };
    if (!sets(count.number, 'Sequence parameter set', 'sequenceParameterSetLength', 'sequenceParameterSetNALUnit') || p >= to) {
        cut();
        return out;
    }
    const pps = data[p];
    out.push(field('Picture parameter sets', p, 1, n(pps), 'How many follow.', 'numOfPictureParameterSets'));
    p++;
    if (!sets(pps, 'Picture parameter set', 'pictureParameterSetLength', 'pictureParameterSetNALUnit')) {
        cut();
        return out;
    }
    // The extension every profile but Baseline, Main and Extended has (the High profiles' in the first edition, all but
    // those three's since): how color is sampled, and the bit depths.
    if (![66, 77, 88].includes(data[from + 1]) && p + 4 <= to) {
        const x = new BitFields(data, p);
        out.push(
            x.field('Reserved', 6, (v) => (v === 63 ? 'All 1s' : v.toString(2)), 'Six 1 bits.', 'reserved'),
            x.field('Color sampling', 2, (v) => CHROMA[v], 'The sequence parameter set’s chroma_format_idc, repeated here.', 'chroma_format'),
            x.field('Reserved', 5, (v) => (v === 31 ? 'All 1s' : v.toString(2)), 'Five 1 bits.', 'reserved'),
            x.field('Bit depth, brightness', 3, (v) => `${v + 8} bits`, 'Bits per brightness sample, less 8.', 'bit_depth_luma_minus8'),
            x.field('Reserved', 5, (v) => (v === 31 ? 'All 1s' : v.toString(2)), 'Five 1 bits.', 'reserved'),
            x.field('Bit depth, color', 3, (v) => `${v + 8} bits`, 'Bits per color sample, less 8.', 'bit_depth_chroma_minus8')
        );
        const ext = data[p + 3];
        out.push(field('Sequence parameter set extensions', p + 3, 1, n(ext), 'How many follow: nearly always 0.', 'numOfSequenceParameterSetExt'));
        p += 4;
        if (!sets(ext, 'Sequence parameter set extension', 'sequenceParameterSetExtLength', 'sequenceParameterSetExtNALUnit')) {
            cut();
            return out;
        }
    }
    if (p < to) out.push(rest('Unused', p, to, 'After everything the record has.'));
    return out;
}

/** An AVC frame: NAL units, each after its length. */
function avcFrameFields(data: Uint8Array, from: number, to: number, ctx: TagContext): Field[] {
    const out: Field[] = [];
    const size = ctx.nalLength;
    let p = from;
    while (p + size <= to) {
        let length = 0;
        for (let i = 0; i < size; i++) length = length * 256 + data[p + i];
        if (p + size + length > to) {
            problem(ctx, 'nal');
            out.push(rest('NAL unit, cut short', p, to, `Its length says ${bytesLabel(length)}, more than is left of the tag.`));
            return out;
        }
        const nal = length ? nalFields(data, p + size, length) : { fields: [], value: 'Empty' };
        out.push({
            name: 'NAL unit',
            offset: p,
            length: size + length,
            value: nal.value,
            children: [
                field('Length', p, size, bytesLabel(length), 'How long the NAL unit after it is.', 'NALUnitLength', length),
                ...(length ? [{ name: 'NAL unit', offset: p + size, length, value: nal.value, term: 'NALUnit', children: nal.fields }] : []),
            ],
        });
        p += size + length;
    }
    if (p < to) out.push(rest('Unused', p, to, 'Too few bytes for another NAL unit’s length.'));
    return out;
}

const PICTURE_SIZES: Record<number, string> = { 2: '352 × 288 (CIF)', 3: '176 × 144 (QCIF)', 4: '128 × 96 (SQCIF)', 5: '320 × 240', 6: '160 × 120' };
const PICTURE_TYPES = ['Intra: a picture on its own', 'Inter: changes from the picture before', 'Disposable inter: changes nothing later refers to', 'Reserved'];

/** Sorenson Spark's picture header (H263VIDEOPACKET), then its macroblocks. */
export function h263Fields(data: Uint8Array, from: number, to: number): Field[] {
    const r = new BitFields(data, from, to);
    const out: Field[] = [
        r.field(
            'Picture start code',
            17,
            (v) => (v === 1 ? '16 zeros and a 1' : `${v.toString(2).padStart(17, '0')} (should be 16 zeros and a 1)`),
            'Sixteen 0 bits and a 1: a picture starts here.',
            'PictureStartCode'
        ),
        r.field(
            'Version',
            5,
            (v) => (v === 0 ? '0' : v === 1 ? '1: Sorenson’s escape codes' : `${v} (not one Flash Player reads)`),
            '0 or 1: version 1 codes coefficients too large for H.263’s escape codes its own way.',
            'Version'
        ),
        r.field('Picture number', 8, n, 'Counts the pictures, from 0 to 255 and round again.', 'TemporalReference'),
    ];
    const size = r.field(
        'Picture size',
        3,
        (v) => PICTURE_SIZES[v] ?? (v === 0 ? 'Given in the next 16 bits' : v === 1 ? 'Given in the next 32 bits' : 'Reserved'),
        'One of five sizes, or 0 and 1 for a size given after it in 8 or 16 bits per side.',
        'PictureSize'
    );
    out.push(size);
    if (size.number < 2) {
        const bits = size.number ? 16 : 8;
        out.push(
            r.field('Width', bits, (v) => `${n(v)} pixels`, 'The picture’s width.', 'CustomWidth'),
            r.field('Height', bits, (v) => `${n(v)} pixels`, 'The picture’s height.', 'CustomHeight')
        );
    }
    out.push(
        r.field('Picture type', 2, (v) => PICTURE_TYPES[v], 'A disposable picture can be dropped to catch up: nothing after it needs it.', 'PictureType'),
        r.field('Deblocking', 1, yesNo, 'Whether the player should smooth the edges between blocks.', 'DeblockingFlag'),
        r.field('Quantizer', 5, n, 'How coarsely the picture is coded, from 1 to 31: higher is smaller, and blurrier.', 'Quantizer')
    );
    for (let i = 0; ; i++) {
        const more = r.field('More information follows', 1, yesNo, 'Whether 8 bits of extra information follow. Flash Player has none to read.', 'ExtraInformationFlag');
        out.push(more);
        if (!more.number || i > 64) break;
        out.push(r.field('Extra information', 8, (v) => hex(v), 'Not used.', 'ExtraInformation'));
    }
    const at = r.position >> 3;
    if (at < to) out.push(rest('Macroblocks', at, to, 'The picture in blocks of 16 × 16 pixels: each coded as H.263 codes them.', 'Macroblocks'));
    return out;
}

/** VP6's frame header, as FFmpeg's vp6.c reads it (On2 published no spec), then its range-coded data. */
export function vp6Fields(data: Uint8Array, from: number, to: number): { fields: Field[]; value: string } {
    const r = new BitFields(data, from, to);
    const out: Field[] = [];
    const type = r.field('Frame type', 1, (v) => (v ? 'Inter: changes from the frames before' : 'Key frame: a picture on its own'), '0 for a key frame.');
    const quantizer = r.field('Quantizer', 6, n, 'How coarsely the frame is coded, from 0 to 63: higher is smaller, and blurrier.');
    const separate = r.field(
        'Two partitions',
        1,
        (v) => (v ? 'Yes' : 'No'),
        'Whether the coefficients are coded in a second partition of their own, after the macroblocks’ modes: the 16 bits after the header say where.'
    );
    out.push(type, quantizer, separate);
    let profile = 3;
    let value = type.number ? 'Inter frame' : 'Key frame';
    if (!type.number) {
        const version = r.field('Version', 5, (v) => (v >= 6 && v <= 8 ? `${v} (VP6.${v - 6})` : String(v)), '6, 7 or 8, for VP6.0, VP6.1 and VP6.2.');
        const prof = r.field('Profile', 2, (v) => (v === 0 ? 'Simple' : v === 3 ? 'Advanced' : String(v)), 'The advanced profile adds a loop filter and better motion prediction.');
        profile = prof.number;
        out.push(version, prof, r.field('Interlaced', 1, yesNo, 'Whether the frame is two fields, as from interlaced video.'));
    }
    if (separate.number || !profile) out.push(r.field('Second partition at', 16, (v) => `byte ${n(v)}`, 'Where the coefficients start, counted from the frame’s first byte.'));
    if (!type.number) {
        const mbs = (name: string, note: string) => r.field(name, 8, (v) => `${n(v)} (${n(v * 16)} pixels)`, note);
        const rows = mbs('Macroblock rows', 'How many rows of 16 × 16 blocks are coded.');
        const cols = mbs('Macroblock columns', 'How many columns of 16 × 16 blocks are coded.');
        out.push(rows, cols, mbs('Rows shown', 'How many rows of blocks are shown.'), mbs('Columns shown', 'How many columns of blocks are shown.'));
        value = `Key frame, ${cols.number * 16} × ${rows.number * 16}`;
    }
    const at = r.position >> 3;
    if (at < to) out.push(rest('Range-coded data', at, to, 'The rest of the header, each macroblock’s mode and motion, and the coefficients, packed by a range coder.'));
    return { fields: out, value };
}

/** A Screen Video or Screen Video 2 frame (SCREENVIDEOPACKET, SCREENV2VIDEOPACKET): its size, then its blocks. */
export function screenFields(data: Uint8Array, from: number, to: number, two: boolean, ctx: TagContext): Field[] {
    const r = new BitFields(data, from, to);
    const side = (name: string, term: string) => r.field(name, 4, (v) => `${(v + 1) * 16} pixels`, 'How big the blocks the picture is cut into are, in 16s less 1: 16 to 256.', term);
    const pixels = (name: string, term: string) => r.field(name, 12, (v) => `${n(v)} pixels`, `The picture’s ${name.toLowerCase().replace('picture ', '')}.`, term);
    const bw = side('Block width', 'BlockWidth');
    const w = pixels('Picture width', 'ImageWidth');
    const bh = side('Block height', 'BlockHeight');
    const h = pixels('Picture height', 'ImageHeight');
    const out: Field[] = [bw, w, bh, h];
    if (two) {
        out.push(r.field('Reserved', 6, (v) => v, 'Always 0.', 'Reserved'));
        const iframe = r.field('Has a key frame image', 1, yesNo, 'Whether a whole picture comes first, which the blocks then change. Nothing that writes it is known.', 'HasIFrameImage');
        const palette = r.field('Has a palette', 1, yesNo, 'Whether a palette of its own comes first, for blocks in 15/7-bit color; without it, a standard palette.', 'HasPaletteInfo');
        out.push(iframe, palette);
        if (iframe.number || palette.number) {
            out.push(rest('Image or palette, and blocks', from + 5, to, 'Not broken down: FFmpeg doesn’t read these either, as nothing is known to write them.'));
            return out;
        }
    }
    const blockW = (bw.number + 1) * 16;
    const blockH = (bh.number + 1) * 16;
    const cols = Math.ceil(w.number / blockW);
    const rows = Math.ceil(h.number / blockH);
    let p = r.position >> 3;
    const blocks: Field[] = [];
    // From the bottom row of blocks up, each left to right.
    for (let j = 0; j < rows && p < to; j++)
        for (let i = 0; i < cols && p < to; i++) {
            const row = rows - j;
            const name = `Block, row ${row}, column ${i + 1}`;
            if (p + 2 > to) break;
            const size = (data[p] << 8) | data[p + 1];
            const kids: Field[] = [field('Size', p, 2, size ? bytesLabel(size) : '0: unchanged', 'How long the block’s data is; 0 leaves the block as the frame before had it.', 'DataSize', size)];
            if (p + 2 + size > to) {
                problem(ctx, 'block');
                blocks.push({
                    name,
                    offset: p,
                    length: to - p,
                    value: 'Cut short',
                    children: [...kids, rest('Data, cut short', p + 2, to, `Its size says ${bytesLabel(size)}, more than is left of the tag.`)],
                });
                p = to;
                break;
            }
            let q = p + 2;
            if (two && size) {
                const depth = (data[q] >> 3) & 3;
                const diff = (data[q] >> 2) & 1;
                const primeCurrent = (data[q] >> 1) & 1;
                const fmt = new BitFields(data, q);
                kids.push({
                    name: 'Format',
                    offset: q,
                    length: 1,
                    value: depth === 2 ? '15/7-bit color' : depth === 0 ? '24-bit color' : `Color depth ${depth}`,
                    term: 'Format',
                    children: [
                        fmt.field('Reserved', 3, (v) => v, 'Always 0.', 'Reserved'),
                        fmt.field(
                            'Color depth',
                            2,
                            (v) => (v === 0 ? '24-bit color (blue, green, red)' : v === 2 ? '15/7-bit: palette indexes, and 15-bit colors' : `${v} (not one FFmpeg reads)`),
                            '0 is 24-bit color; 2 mixes a byte per pixel from a palette of 128 with 15-bit colors for the rest.',
                            'ColorDepth'
                        ),
                        fmt.field('Changes only some rows', 1, yesNo, 'Whether only some of the block’s rows are given, the two bytes after saying which.', 'HasDiffBlocks'),
                        fmt.field('Primed from another block', 1, yesNo, 'Whether zlib starts from another block’s data, the two bytes after saying which.', 'ZlibPrimeCompressCurrent'),
                        fmt.field('Primed from the frame before', 1, yesNo, 'Whether zlib starts from this block’s data in the frame before.', 'ZlibPrimeCompressPrevious'),
                    ],
                });
                q++;
                if (diff && q + 2 <= p + 2 + size) {
                    kids.push(
                        field('First row', q, 1, n(data[q]), 'The first of the rows given, from the block’s bottom.', 'RowStart'),
                        field('Rows', q + 1, 1, n(data[q + 1]), 'How many rows are given.', 'Height')
                    );
                    q += 2;
                }
                if (primeCurrent && q + 2 <= p + 2 + size) {
                    kids.push(
                        field('Primed from column', q, 1, n(data[q]), 'The column of the block zlib starts from.', 'Block column'),
                        field('Primed from row', q + 1, 1, n(data[q + 1]), 'The row of the block zlib starts from, from the bottom.', 'Block row')
                    );
                    q += 2;
                }
            }
            if (q < p + 2 + size)
                kids.push(
                    rest(
                        'Pixels',
                        q,
                        p + 2 + size,
                        two ? 'The block’s pixels, from its bottom row up, compressed with zlib.' : 'The block’s pixels, blue, green and red, from its bottom row up, compressed with zlib.',
                        'Data'
                    )
                );
            blocks.push({ name, offset: p, length: 2 + size, value: size ? bytesLabel(size) : 'Unchanged', term: two ? 'IMAGEBLOCKV2' : 'IMAGEBLOCK', children: kids });
            p += 2 + size;
        }
    out.push(...blocks);
    if (p < to) out.push(rest('Unused', p, to, 'After the last block.'));
    return out;
}

/** SWF's ADPCM (ADPCMSOUNDDATA): the code size, then packets of 4,096 samples each, a channel's first sample whole. */
export function adpcmFields(data: Uint8Array, from: number, to: number, stereo: boolean): Field[] {
    const r = new BitFields(data, from, to);
    const code = r.field('Code size', 2, (v) => `${v + 2} bits per sample`, 'How many bits each sample’s code takes, from 2 to 5.', 'AdpcmCodeSize');
    const out: Field[] = [code];
    const bits = code.number + 2;
    const channels = stereo ? 2 : 1;
    const sides = stereo ? ['Left', 'Right'] : [''];
    for (let k = 1; r.left >= 22 * channels; k++) {
        const start = r.position;
        const kids: Field[] = [];
        for (const side of sides) {
            const s = side ? `, ${side.toLowerCase()}` : '';
            kids.push(
                r.field(
                    `First sample${s}`,
                    16,
                    (v) => n(v >= 0x8000 ? v - 0x10000 : v),
                    'The packet’s first sample, whole: the codes after it are each a step from the one before.',
                    `InitialSample${side}`
                ),
                r.field(`First step${s}`, 6, n, 'Which of the 89 step sizes the first step is: it grows after big changes and shrinks after small ones.', `InitialIndex${side}`)
            );
        }
        const codes = Math.min(4095, Math.floor(r.left / (bits * channels)));
        const codesAt = r.position;
        r.skip(codes * bits * channels);
        if (codes) {
            const a = codesAt >> 3;
            kids.push(
                field(
                    'Codes',
                    a,
                    ((r.position + 7) >> 3) - a,
                    `${n(codes)} × ${channels === 2 ? '2 × ' : ''}${bits} bits`,
                    'Each sample as a step up or down from the one before: a sign bit, then how far.',
                    'AdpcmCodeData'
                )
            );
        }
        const a = start >> 3;
        out.push({ name: `Packet ${k}`, offset: a, length: ((r.position + 7) >> 3) - a, value: `${n(codes + 1)} samples`, term: stereo ? 'ADPCMSTEREOPACKET' : 'ADPCMMONOPACKET', children: kids });
        if (codes < 4095) break;
    }
    const at = (r.position + 7) >> 3;
    if (at < to) out.push(rest('Unused', at, to, 'Too few bits for another packet.'));
    return out;
}

/** MP3 frames, as many as start in the tag; one may run on into the next sound tag. */
export function mp3Fields(data: Uint8Array, from: number, to: number, ctx: TagContext): Field[] {
    const out: Field[] = [];
    let p = from;
    if (ctx.mp3Carry > 0) {
        const left = Math.min(ctx.mp3Carry, to - from);
        out.push(rest('Rest of a frame', p, p + left, 'The end of an MP3 frame begun in a sound tag before this one.'));
        p += left;
        ctx.mp3Carry -= left;
    }
    while (p + 4 <= to) {
        const f = mpegFrame(data, p);
        if (!f) {
            problem(ctx, 'mp3');
            out.push(rest('Not a frame', p, to, 'Bytes where an MP3 frame should start, that aren’t one.'));
            return out;
        }
        const end = Math.min(p + f.length, to);
        const kids: Field[] = [{ name: 'Header', offset: p, length: 4, value: `${n(f.bitrate / 1000)} kbit/s, ${n(f.rate)} Hz`, term: 'header', children: mpegHeaderFields(data, p, f) }];
        let q = p + 4;
        if (f.crc && q + 2 <= end) {
            kids.push(field('CRC', q, 2, hex((data[q] << 8) | data[q + 1], 4), 'A CRC-16 of the header’s last two bytes and the side information, to find damage.', 'crc_check'));
            q += 2;
        }
        if (f.layer === 3 && q + sideInfoLength(f) <= end) {
            const side = sideInfoFields(data, q, f);
            kids.push({ name: 'Side information', offset: q, length: sideInfoLength(f), value: `${n(side.mainBits)} bits of audio data`, term: 'side_info', children: side.fields });
            q += sideInfoLength(f);
        }
        if (q < end) kids.push(rest('Audio data', q, end, 'Scale factors and Huffman-coded values: this frame’s, or frames’ after it, which can start back in it.'));
        const runsOn = p + f.length > to;
        out.push({
            name: 'Frame',
            offset: p,
            length: end - p,
            value: `${n(f.bitrate / 1000)} kbit/s, ${n(f.rate)} Hz${runsOn ? ', continued in the next sound tag' : ''}`,
            term: 'frame',
            children: kids,
        });
        if (runsOn) ctx.mp3Carry = p + f.length - to;
        p = end;
    }
    // Too few for a header: what a player would make of them depends on the next sound tag, which is read on its own.
    if (p < to) out.push(rest('Start of a frame', p, to, 'Too few bytes for a frame’s header: the frame goes on in the next sound tag.'));
    return out;
}

const AAC_TYPES: Record<number, string> = {
    1: 'AAC Main',
    2: 'AAC LC (low complexity)',
    3: 'AAC SSR (scalable sample rate)',
    4: 'AAC LTP (long-term prediction)',
    5: 'SBR (HE-AAC)',
    6: 'AAC Scalable',
    29: 'PS (HE-AAC v2)',
};
export const AAC_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
const AAC_CHANNELS = ['Given in the stream', 'Mono', 'Stereo', '3 (front left, center, right)', '4 (and a back center)', '5 (and two back)', '5.1', '7.1'];

/** AAC's AudioSpecificConfig: its object type, sample rate and channels, and GASpecificConfig's three flags. */
function aacConfigFields(data: Uint8Array, from: number, to: number): Field[] {
    const r = new BitFields(data, from, to);
    const out: Field[] = [];
    try {
        const type = r.field('Object type', 5, (v) => AAC_TYPES[v] ?? (v === 31 ? 'Given in the next 6 bits' : String(v)), 'Which kind of AAC: nearly every FLV has LC.', 'audioObjectType');
        out.push(type);
        let object = type.number;
        if (object === 31) {
            const ext = r.field('Object type', 6, (v) => String(32 + v), 'The object type, less 32.', 'audioObjectTypeExt');
            out.push(ext);
            object = 32 + ext.number;
        }
        const rate = r.field(
            'Sample rate',
            4,
            (v) => (v < 13 ? `${n(AAC_RATES[v])} Hz` : v === 15 ? 'Given in the next 24 bits' : 'Reserved'),
            'One of 13 rates, by its place in the table from 96,000 Hz down; 15 gives the rate in full.',
            'samplingFrequencyIndex'
        );
        out.push(rate);
        if (rate.number === 15) out.push(r.field('Sample rate', 24, (v) => `${n(v)} Hz`, 'Samples a second.', 'samplingFrequency'));
        out.push(r.field('Channels', 4, (v) => AAC_CHANNELS[v] ?? `${v} (reserved)`, 'Which speakers: FLV’s own header says stereo for every AAC, so this is what counts.', 'channelConfiguration'));
        if ([1, 2, 3, 4, 6, 7, 17, 19, 20, 21, 22, 23].includes(object)) {
            out.push(r.field('Frame length', 1, (v) => (v ? '960 samples' : '1,024 samples'), 'How many samples each frame gives.', 'frameLengthFlag'));
            const core = r.field('Depends on a core coder', 1, yesNo, 'Whether the AAC adds to another codec’s sound.', 'dependsOnCoreCoder');
            out.push(core);
            if (core.number) out.push(r.field('Core coder delay', 14, (v) => `${n(v)} samples`, 'How far the core codec’s sound is behind.', 'coreCoderDelay'));
            out.push(r.field('Extension', 1, yesNo, 'Whether the AAC has the extensions of its later versions.', 'extensionFlag'));
        }
    } catch (e) {
        if (!(e instanceof PastEnd)) throw e;
    }
    const at = (r.position + 7) >> 3;
    if (at < to) out.push(rest('More configuration', at, to, 'Extensions, such as SBR’s sync extension (0x2B7), which tells decoders that look for it that the sound is HE-AAC.'));
    return out;
}

/** A sound tag's AudioTagHeader, and its data: nothing when the tag is empty. */
export function soundFields(data: Uint8Array, d: number, size: number, filtered: boolean, ctx: TagContext): Field[] {
    if (!size) return [];
    const flags = data[d];
    const format = flags >> 4;
    const r = new BitFields(data, d);
    const fixed = soundRate(flags) !== SOUND_RATES[(flags >> 2) & 3] || format === 10;
    const head: Field[] = [
        r.field('Sound format', 4, (v) => SOUND_FORMATS[v] ?? `${v}, not one FLV has`, 'How the sound is coded.', 'SoundFormat'),
        r.field(
            'Sample rate',
            2,
            (v) => `${n(SOUND_RATES[v])} Hz${fixed ? ` (${format === 10 ? 'AAC gives its own' : `the format is always ${n(soundRate(flags))} Hz`})` : ''}`,
            'One of 5.5, 11, 22 and 44 kHz. AAC always says 44 kHz and gives its own rate; Nellymoser at 8 and 16 kHz, G.711 and Speex have rates of their own.',
            'SoundRate'
        ),
        r.field('Sample size', 1, (v) => (v ? '16-bit' : '8-bit'), 'For uncompressed sound only: compressed formats decode to 16 bits.', 'SoundSize'),
        r.field('Channels', 1, (v) => (v ? 'Stereo' : 'Mono'), 'Nellymoser and Speex are always mono; AAC always says stereo, and gives its own channels.', 'SoundType'),
    ];
    let p = d + 1;
    if (format === 10 && size >= 2) {
        const t = data[p];
        head.push(
            field(
                'AAC packet type',
                p,
                1,
                t === 0 ? 'Configuration' : t === 1 ? 'Frame' : `${t}, not one FLV has`,
                'The first AAC tag holds the decoder’s configuration; the rest, a frame each.',
                'AACPacketType',
                t
            )
        );
        p++;
    }
    const out: Field[] = [
        {
            name: 'Sound header',
            offset: d,
            length: p - d,
            value: `${SOUND_FORMATS[format] ?? `Format ${format}`}`,
            note: 'How the sound in the tag is coded.',
            term: 'AudioTagHeader',
            children: head,
        },
    ];
    const end = d + size;
    if (p >= end) return out;
    if (filtered) {
        out.push(rest('Encrypted', p, end, 'The encryption’s header and parameters, then the sound, encrypted: it can’t be read without the key.', 'EncryptionHeader'));
        return out;
    }
    let kids: Field[] = [];
    let value = bytesLabel(end - p);
    let note = 'The coded sound.';
    if (format === 2 || format === 14) {
        kids = mp3Fields(data, p, end, ctx);
        const frames = kids.filter((k) => k.name === 'Frame').length;
        if (frames) value = `${n(frames)} MP3 frame${frames === 1 ? '' : 's'}`;
        note = 'MP3 frames, as an MP3 file has them.';
    } else if (format === 10) {
        if (data[d + 1] === 0) {
            kids = aacConfigFields(data, p, end);
            value = 'AudioSpecificConfig';
            note = 'What the decoder needs to know first: the kind of AAC, the sample rate and the channels (ISO/IEC 14496-3).';
        } else note = 'A raw AAC frame (raw_data_block), with no ADTS header: the configuration says how to decode it.';
    } else if (format === 1) {
        kids = adpcmFields(data, p, end, (flags & 1) === 1);
        note = 'Flash’s ADPCM: the sound in steps from each packet’s first sample. Each tag starts its own.';
    } else if (format >= 4 && format <= 6) {
        const blocks = Math.floor((end - p) / 64);
        for (let i = 0; i < blocks; i++) kids.push(field(`Block ${i + 1}`, p + i * 64, 64, '256 samples', 'A gain for each of 23 bands, then the bits that shape the sound within each.'));
        if (p + blocks * 64 < end) kids.push(rest('Unused', p + blocks * 64, end, 'Too few bytes for another block of 64.'));
        value = `${n(blocks)} block${blocks === 1 ? '' : 's'} of 64 bytes`;
        note = 'Nellymoser: blocks of 64 bytes, 256 samples each.';
    } else if (format === 0 || format === 3 || format === 7 || format === 8) {
        const bytes = format === 7 || format === 8 ? 1 : flags & 2 ? 2 : 1;
        const channels = flags & 1 ? 2 : 1;
        const samples = Math.floor((end - p) / bytes / channels);
        value = `${n(samples)} sample${samples === 1 ? '' : 's'}${channels === 2 ? ' per channel' : ''}, ${time((samples * 1000) / soundRate(flags))}`;
        note =
            format === 7 || format === 8
                ? 'A byte per sample, on G.711’s curve: finer steps for quiet sounds.'
                : `${bytes === 2 ? '16-bit samples, low byte first' : '8-bit samples, 128 for silence'}${channels === 2 ? ', left and right in turn' : ''}.`;
    } else if (format === 11) note = 'Speex frames: wideband, 16,000 Hz, mono.';
    out.push({ name: 'Sound data', offset: p, length: end - p, value, note, term: 'SoundData', ...(ctx.detail && kids.length ? { children: kids } : {}) });
    return out;
}

/** A video tag's VideoTagHeader, and its data. */
export function videoFields(data: Uint8Array, d: number, size: number, filtered: boolean, ctx: TagContext): Field[] {
    if (!size) return [];
    const kind = data[d] >> 4;
    const codec = data[d] & 15;
    const r = new BitFields(data, d);
    const head: Field[] = [
        r.field(
            'Frame type',
            4,
            (v) => FRAME_TYPES[v] ?? `${v}, not one FLV has`,
            'A key frame is a picture on its own, where playing can start; a disposable frame is one nothing after needs. A command is an instruction to the player, not a picture.',
            'FrameType'
        ),
        r.field('Codec', 4, (v) => VIDEO_CODECS[v] ?? `${v}, not one FLV has`, 'How the picture is coded.', 'CodecID'),
    ];
    let p = d + 1;
    const end = d + size;
    if (codec === 7 && kind !== 5 && size >= 5) {
        const t = data[p];
        const composition = (((data[p + 1] << 16) | (data[p + 2] << 8) | data[p + 3]) << 8) >> 8;
        head.push(
            field(
                'AVC packet type',
                p,
                1,
                ['Configuration', 'Frame', 'End of the sequence'][t] ?? `${t}, not one FLV has`,
                'The first holds the decoder’s configuration; then frames; last, an end that has nothing in it.',
                'AVCPacketType',
                t
            ),
            field(
                'Composition time',
                p + 1,
                3,
                `${n(composition)} ms`,
                'How much later than its timestamp the frame is shown: with B-frames, frames are stored before they’re shown.',
                'CompositionTime',
                composition
            )
        );
        p += 4;
    }
    const out: Field[] = [
        {
            name: 'Video header',
            offset: d,
            length: p - d,
            value: `${FRAME_TYPES[kind] ?? `kind ${kind}`}, ${VIDEO_CODECS[codec] ?? `codec ${codec}`}`,
            note: 'What kind of frame the tag holds, and how it’s coded.',
            term: 'VideoTagHeader',
            children: head,
        },
    ];
    if (p >= end) return out;
    if (filtered) {
        out.push(rest('Encrypted', p, end, 'The encryption’s header and parameters, then the frame, encrypted: it can’t be read without the key.', 'EncryptionHeader'));
        return out;
    }
    if (kind === 5) {
        const c = data[p];
        out.push(field('Command', p, 1, ['Start of seeking', 'End of seeking'][c] ?? `${c}, not one FLV has`, 'Tells the player where frames sent while seeking start and end.', 'VideoTagBody', c));
        if (p + 1 < end) out.push(rest('Unused', p + 1, end, 'After the command.'));
        return out;
    }
    let kids: Field[] = [];
    let value = bytesLabel(end - p);
    let term = 'VideoTagBody';
    let note = 'The coded picture.';
    try {
        if (codec === 2) {
            kids = h263Fields(data, p, end);
            term = 'H263VIDEOPACKET';
            note = 'An H.263 picture, as Sorenson Spark codes it: a picture header, then its macroblocks.';
            const type = kids.find((k) => k.term === 'PictureType');
            if (type) value = type.value!.split(':')[0];
        } else if (codec === 3 || codec === 6) {
            kids = screenFields(data, p, end, codec === 6, ctx);
            term = codec === 6 ? 'SCREENV2VIDEOPACKET' : 'SCREENVIDEOPACKET';
            note = 'The picture cut into blocks, each compressed with zlib, from the bottom row up: a block that didn’t change has no data.';
            const blocks = kids.filter((k) => k.term?.startsWith('IMAGEBLOCK'));
            const changed = blocks.filter((b) => b.value !== 'Unchanged').length;
            value = `${n(changed)} of ${n(blocks.length)} block${blocks.length === 1 ? '' : 's'} changed`;
        } else if (codec === 4 || codec === 5) {
            term = codec === 5 ? 'VP6FLVALPHAVIDEOPACKET' : 'VP6FLVVIDEOPACKET';
            note = codec === 5 ? 'A VP6 frame for the picture, then one for its transparency.' : 'A VP6 frame.';
            const a = new BitFields(data, p);
            kids.push(
                a.field('Crop right', 4, (v) => `${v} pixels`, 'How many pixels at the right of the decoded picture aren’t shown: VP6 codes a multiple of 16.', 'HorizontalAdjustment'),
                a.field('Crop bottom', 4, (v) => `${v} pixels`, 'How many pixels at the bottom aren’t shown.', 'VerticalAdjustment')
            );
            let q = p + 1;
            let alpha = end;
            if (codec === 5 && q + 3 <= end) {
                const offset = (data[q] << 16) | (data[q + 1] << 8) | data[q + 2];
                kids.push(field('Alpha at', q, 3, `${n(offset)} bytes on`, 'Where the transparency’s frame starts, counted from the picture’s.', 'OffsetToAlpha', offset));
                q += 3;
                alpha = Math.min(end, q + offset);
                if (q + offset > end) problem(ctx, 'cut');
            }
            if (q < alpha) {
                const v = vp6Fields(data, q, alpha);
                kids.push({ name: 'Picture', offset: q, length: alpha - q, value: v.value, term: 'Data', children: v.fields });
                value = v.value;
            }
            if (alpha < end) {
                const v = vp6Fields(data, alpha, end);
                kids.push({
                    name: 'Alpha',
                    offset: alpha,
                    length: end - alpha,
                    value: v.value,
                    term: 'AlphaData',
                    children: v.fields,
                    note: 'The transparency, as a VP6 frame of its own: brightness only.',
                });
            }
        } else if (codec === 7) {
            const t = data[d + 1];
            term = 'AVCVIDEOPACKET';
            if (t === 0) {
                kids = avcConfigFields(data, p, end, ctx);
                value = 'AVCDecoderConfigurationRecord';
                note = 'What the decoder needs first: the profile and level, how long NAL units’ lengths are, and the parameter sets (ISO/IEC 14496-15).';
            } else if (t === 1) {
                kids = avcFrameFields(data, p, end, ctx);
                const units = kids.filter((k) => k.name === 'NAL unit');
                const slice = units.find((u) => /slice/i.test(u.value ?? ''));
                value = `${n(units.length)} NAL unit${units.length === 1 ? '' : 's'}${slice ? `: ${slice.value}` : ''}`;
                note = 'NAL units, each after its length.';
            }
        }
    } catch (e) {
        if (!(e instanceof PastEnd)) throw e;
        problem(ctx, 'cut');
        // What was read before the end, then the rest as it is.
        const last = kids.reduce((m, k) => Math.max(m, k.offset + k.length), p);
        kids = [...kids, rest('Cut short', last, end, 'The header goes on past the end of the tag.')];
    }
    out.push({ name: 'Video data', offset: p, length: end - p, value, note, term, ...(ctx.detail && kids.length ? { children: kids } : {}) });
    return out;
}

/** The picture's size as a key frame's own header gives it (after VP6's cropping): null when it can't be read. */
export function pictureSize(data: Uint8Array, d: number, size: number): [number, number] | null {
    const codec = data[d] & 15;
    try {
        if (codec === 3 || codec === 6) return size >= 5 ? [((data[d + 1] & 15) << 8) | data[d + 2], ((data[d + 3] & 15) << 8) | data[d + 4]] : null;
        if (codec === 2) {
            const r = new BitFields(data, d + 1, d + size);
            r.skip(30);
            const kind = r.read(3);
            if (kind < 2) {
                const bits = kind ? 16 : 8;
                return [r.read(bits), r.read(bits)];
            }
            const fixed = PICTURE_SIZES[kind]?.match(/^(\d+) × (\d+)/);
            return fixed ? [Number(fixed[1]), Number(fixed[2])] : null;
        }
        if (codec === 4 || codec === 5) {
            const adjust = data[d + 1];
            const p = d + (codec === 5 ? 5 : 2);
            if (p + 2 > d + size || data[p] & 0x80) return null;
            const offset = data[p] & 1 || !(data[p + 1] & 6) ? 2 : 0;
            if (p + offset + 6 > d + size) return null;
            return [data[p + offset + 3] * 16 - (adjust >> 4), data[p + offset + 2] * 16 - (adjust & 15)];
        }
    } catch (e) {
        if (!(e instanceof PastEnd)) throw e;
    }
    return null;
}

/** What the spec says of each onMetaData property it lists (E.5), and of those writers add that players read. */
export const METADATA_NOTES: Record<string, string> = {
    audiocodecid: 'The sound format, by FLV’s number for it.',
    audiodatarate: 'The sound’s bit rate, in kilobits a second.',
    audiodelay: 'How much silence the sound codec added at the start, in seconds.',
    audiosamplerate: 'Samples a second.',
    audiosamplesize: 'Bits per sample.',
    canSeekToEnd: 'Whether the last video frame is a key frame, so a player can jump to the end.',
    creationdate: 'When the file was made.',
    duration: 'How long the movie is, in seconds.',
    filesize: 'How big the file is, in bytes.',
    framerate: 'Frames a second.',
    height: 'The picture’s height, in pixels.',
    stereo: 'Whether the sound is stereo.',
    videocodecid: 'The video codec, by FLV’s number for it.',
    videodatarate: 'The video’s bit rate, in kilobits a second.',
    width: 'The picture’s width, in pixels.',
    keyframes: 'Not in the spec: an index of the key frames, added by tools such as flvtool2 and yamdi so players can seek.',
    filepositions: 'Where each key frame’s tag starts in the file.',
    times: 'When each key frame plays, in seconds.',
    metadatacreator: 'Not in the spec: the program that wrote this metadata.',
    encoder: 'Not in the spec: the program that made the file.',
    lasttimestamp: 'Not in the spec: the last tag’s time, in seconds.',
    lastkeyframetimestamp: 'Not in the spec: the last key frame’s time, in seconds.',
    hasVideo: 'Not in the spec: whether the file has video.',
    hasAudio: 'Not in the spec: whether the file has sound.',
    hasKeyframes: 'Not in the spec: whether the index of key frames is there.',
    hasMetadata: 'Not in the spec: whether there’s metadata (as there is).',
    hasCuePoints: 'Not in the spec: whether the file has cue points.',
    datasize: 'Not in the spec: how many bytes the tags’ data take, sound and video.',
    videosize: 'Not in the spec: how many bytes the video tags take.',
    audiosize: 'Not in the spec: how many bytes the sound tags take.',
};

/** Notes on onMetaData's properties, and facts checked against the file: the codecs by name, the size the file is. */
export function annotateMetadata(value: Field, facts: { fileSize: number; lastTag: number; videoCodec: number; soundFormat: number; width: number; height: number }) {
    for (const c of value.children ?? []) {
        const note = METADATA_NOTES[c.name];
        if (note) c.note = note;
        const number = Number(c.value);
        const add = (name: string, v: string) => (c.facts = [...(c.facts ?? []), [name, v]]);
        if (c.name === 'videocodecid' && Number.isFinite(number)) {
            add('Codec', VIDEO_CODECS[number] ?? 'Not one FLV has');
            if (facts.videoCodec >= 0 && facts.videoCodec !== number) add('The video tags say', VIDEO_CODECS[facts.videoCodec] ?? String(facts.videoCodec));
        } else if (c.name === 'audiocodecid' && Number.isFinite(number)) {
            add('Format', SOUND_FORMATS[number] ?? 'Not one FLV has');
            if (facts.soundFormat >= 0 && facts.soundFormat !== number) add('The sound tags say', SOUND_FORMATS[facts.soundFormat] ?? String(facts.soundFormat));
        } else if (c.name === 'filesize' && Number.isFinite(number)) add('The file is', bytesLabel(facts.fileSize));
        else if (c.name === 'duration' && Number.isFinite(number)) add('The last tag plays at', time(facts.lastTag));
        else if ((c.name === 'width' || c.name === 'height') && facts.width) add('The video is', `${facts.width} × ${facts.height}`);
        if (c.children && c.name === 'keyframes') for (const k of c.children) if (METADATA_NOTES[k.name]) k.note = METADATA_NOTES[k.name];
    }
}
