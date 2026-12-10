/**
 * H.264 (AVC) as FLV carries it: a configuration record first ("avcC": the profile, the level, how many bytes give each
 * NAL unit's length, and the sequence and picture parameter sets), then frames of length-prefixed NAL units. Only the
 * sequence parameter set is read here, for the picture's size; the browser decodes the frames (WebCodecs).
 *
 * See ISO/IEC 14496-15 (the configuration record, 5.2.4.1) and ITU-T H.264 (the sequence parameter set, 7.3.2.1.1, and
 * its cropping, 7.4.2.1.1).
 */

export interface AvcConfig {
    profile: number;
    compatibility: number;
    level: number;
    /** How many bytes give each NAL unit's length: 1, 2 or 4. */
    lengthSize: number;
    /** The codec string WebCodecs asks for: avc1.PPCCLL. */
    codec: string;
    width: number;
    height: number;
}

const PROFILES: Record<number, string> = { 66: 'Baseline', 77: 'Main', 88: 'Extended', 100: 'High', 110: 'High 10', 122: 'High 4:2:2', 244: 'High 4:4:4' };

export const profileName = (p: number) => PROFILES[p] ?? `profile ${p}`;

/** The configuration record, and the size its first sequence parameter set gives. Throws when it isn't one. */
export function readAvcConfig(data: Uint8Array): AvcConfig {
    if (data.length < 7 || data[0] !== 1) throw new Error('its H.264 configuration doesn’t start with version 1');
    const lengthSize = (data[4] & 3) + 1;
    if (lengthSize === 3) throw new Error('its H.264 configuration says NAL units’ lengths take 3 bytes, which isn’t one of 1, 2 and 4');
    const count = data[5] & 0x1f;
    if (!count) throw new Error('its H.264 configuration has no sequence parameter set');
    const size = (data[6] << 8) | data[7];
    if (8 + size > data.length) throw new Error('its H.264 sequence parameter set runs past the end of its configuration');
    const { width, height } = readSps(data.subarray(8, 8 + size));
    const hex = (v: number) => v.toString(16).padStart(2, '0');
    return { profile: data[1], compatibility: data[2], level: data[3], lengthSize, codec: `avc1.${hex(data[1])}${hex(data[2])}${hex(data[3])}`, width, height };
}

/**
 * Reads a NAL unit's payload bit by bit, after its header byte, with the emulation prevention bytes taken out (00 00 03
 * is 00 00: the 03 keeps the payload from looking like a start code). `what` names it in errors.
 */
export class Rbsp {
    private readonly bytes: number[] = [];
    private bit = 0;

    constructor(
        nal: Uint8Array,
        private readonly what: string
    ) {
        for (let i = 1; i < nal.length; i++) {
            if (i + 2 < nal.length && nal[i] === 0 && nal[i + 1] === 0 && nal[i + 2] === 3) {
                this.bytes.push(0, 0);
                i += 2;
                continue;
            }
            this.bytes.push(nal[i]);
        }
    }

    u(n: number): number {
        let v = 0;
        for (let i = 0; i < n; i++, this.bit++) {
            if (this.bit >> 3 >= this.bytes.length) throw new Error(`its H.264 ${this.what} ends too soon`);
            v = v * 2 + ((this.bytes[this.bit >> 3] >> (7 - (this.bit & 7))) & 1);
        }
        return v;
    }

    /** An unsigned exp-Golomb number: n zeros, a 1, then n bits. */
    ue(): number {
        let zeros = 0;
        while (this.u(1) === 0) if (++zeros > 31) throw new Error(`its H.264 ${this.what} has a number too long to be one`);
        return 2 ** zeros - 1 + this.u(zeros);
    }

    se(): number {
        const k = this.ue();
        return k & 1 ? (k + 1) / 2 : -k / 2;
    }
}

/** What a sequence parameter set says (its NAL unit, header byte and all): the picture's size, and how it's coded. */
export interface Sps {
    id: number;
    /** chroma_format_idc: 0 monochrome, 1 4:2:0, 2 4:2:2, 3 4:4:4. */
    chroma: number;
    /** Whether every picture is a frame (frame_mbs_only_flag), not fields. */
    framesOnly: boolean;
    referenceFrames: number;
    width: number;
    height: number;
}

export function readSps(nal: Uint8Array): Sps {
    const r = new Rbsp(nal, 'sequence parameter set');
    const u = (n: number) => r.u(n);
    const ue = () => r.ue();
    const se = () => r.se();
    const profile = u(8);
    u(16); // constraint flags, level
    const id = ue();
    let chroma = 1;
    if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(profile)) {
        chroma = ue();
        if (chroma === 3) u(1);
        ue();
        ue();
        u(1);
        if (u(1))
            for (let i = 0; i < (chroma === 3 ? 12 : 8); i++)
                if (u(1)) {
                    let last = 8;
                    let next = 8;
                    for (let j = 0; j < (i < 6 ? 16 : 64) && next; j++) {
                        next = (last + se() + 256) % 256;
                        if (next) last = next;
                    }
                }
    }
    ue(); // log2 of the most frame numbers
    const order = ue();
    if (order === 0) ue();
    else if (order === 1) {
        u(1);
        se();
        se();
        const n = ue();
        if (n > 255) throw new Error('its H.264 sequence parameter set says it has more than 255 reference frames in a cycle');
        for (let i = 0; i < n; i++) se();
    }
    const referenceFrames = ue();
    u(1);
    const widthMbs = ue() + 1;
    const heightUnits = ue() + 1;
    const frames = u(1);
    if (!frames) u(1);
    u(1);
    let [left, right, top, bottom] = [0, 0, 0, 0];
    if (u(1)) [left, right, top, bottom] = [ue(), ue(), ue(), ue()];
    const cropX = chroma === 0 || chroma === 3 ? 1 : 2;
    const cropY = (chroma === 1 ? 2 : 1) * (2 - frames);
    return {
        id,
        chroma,
        framesOnly: frames === 1,
        referenceFrames,
        width: widthMbs * 16 - cropX * (left + right),
        height: (2 - frames) * heightUnits * 16 - cropY * (top + bottom),
    };
}

/** H.264's slice types (slice_type; 5 to 9 are the same, saying every slice of the picture is of that type). */
export const SLICE_TYPES = ['P (predicted from earlier pictures)', 'B (predicted from pictures before and after)', 'I (a picture on its own)', 'SP (switching P)', 'SI (switching I)'];

/** A slice's first fields (7.3.3): where it starts, its type, and its picture parameter set. Null when it's too short. */
export function sliceHeader(nal: Uint8Array): { firstMb: number; type: number; pps: number } | null {
    try {
        const r = new Rbsp(nal.subarray(0, 64), 'slice header');
        return { firstMb: r.ue(), type: r.ue(), pps: r.ue() };
    } catch {
        return null;
    }
}
