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
    const { width, height } = spsSize(data.subarray(8, 8 + size));
    const hex = (v: number) => v.toString(16).padStart(2, '0');
    return { profile: data[1], compatibility: data[2], level: data[3], lengthSize, codec: `avc1.${hex(data[1])}${hex(data[2])}${hex(data[3])}`, width, height };
}

/** The picture's size from a sequence parameter set (its NAL unit, header byte and all). */
export function spsSize(nal: Uint8Array): { width: number; height: number } {
    // Take out the emulation prevention bytes: 00 00 03 is 00 00.
    const rbsp: number[] = [];
    for (let i = 1; i < nal.length; i++) {
        if (i + 2 < nal.length && nal[i] === 0 && nal[i + 1] === 0 && nal[i + 2] === 3) {
            rbsp.push(0, 0);
            i += 2;
            continue;
        }
        rbsp.push(nal[i]);
    }
    let bit = 0;
    const u = (n: number) => {
        let v = 0;
        for (let i = 0; i < n; i++, bit++) {
            if (bit >> 3 >= rbsp.length) throw new Error('its H.264 sequence parameter set ends too soon');
            v = v * 2 + ((rbsp[bit >> 3] >> (7 - (bit & 7))) & 1);
        }
        return v;
    };
    const ue = () => {
        let zeros = 0;
        while (u(1) === 0) if (++zeros > 31) throw new Error('its H.264 sequence parameter set has a number too long to be one');
        return 2 ** zeros - 1 + u(zeros);
    };
    const se = () => {
        const k = ue();
        return k & 1 ? (k + 1) / 2 : -k / 2;
    };
    const profile = u(8);
    u(16); // constraint flags, level
    ue(); // its ID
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
    ue(); // reference frames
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
    return { width: widthMbs * 16 - cropX * (left + right), height: (2 - frames) * heightUnits * 16 - cropY * (top + bottom) };
}
