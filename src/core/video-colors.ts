/** The numbers ITU-T H.273 gives the parts of a color space, as PNG (cICP) and JPH (colr) use them too. */

/** Which red, green, blue and white. */
export const PRIMARIES: Record<number, string> = {
    1: 'BT.709 (the same as sRGB)',
    4: 'BT.470 System M',
    5: 'BT.601, 625 lines (PAL)',
    6: 'BT.601, 525 lines (NTSC)',
    7: 'SMPTE 240M',
    8: 'Generic film',
    9: 'BT.2020 and BT.2100 (wide gamut)',
    10: 'SMPTE ST 428 (CIE XYZ)',
    11: 'SMPTE RP 431 (DCI-P3, cinema)',
    12: 'SMPTE EG 432 (Display P3)',
    22: 'EBU Tech 3213',
};
/** How sample values map to light. */
export const TRANSFERS: Record<number, string> = {
    1: 'BT.709',
    4: 'Gamma 2.2',
    5: 'Gamma 2.8',
    6: 'BT.601',
    7: 'SMPTE 240M',
    8: 'Linear',
    9: 'Logarithmic, 100:1',
    10: 'Logarithmic, 316:1',
    11: 'IEC 61966-2-4 (xvYCC)',
    12: 'BT.1361',
    13: 'sRGB',
    14: 'BT.2020, 10-bit',
    15: 'BT.2020, 12-bit',
    16: 'PQ (SMPTE ST 2084): HDR',
    17: 'SMPTE ST 428',
    18: 'HLG (ARIB STD-B67): HDR',
};

/** How brightness and color differences are made from red, green and blue: how much of brightness is red, and how much blue, where it's that simple. */
export const MATRICES: Record<number, { name: string; parts?: [number, number] }> = {
    0: { name: 'None: RGB' },
    1: { name: 'BT.709', parts: [0.2126, 0.0722] },
    4: { name: 'FCC', parts: [0.3, 0.11] },
    5: { name: 'BT.601, 625 lines (PAL)', parts: [0.299, 0.114] },
    6: { name: 'BT.601, 525 lines (NTSC)', parts: [0.299, 0.114] },
    7: { name: 'SMPTE 240M', parts: [0.212, 0.087] },
    8: { name: 'YCgCo' },
    9: { name: 'BT.2020', parts: [0.2627, 0.0593] },
    10: { name: 'BT.2020, constant brightness' },
    11: { name: 'SMPTE ST 2085 (YDzDx)' },
    12: { name: 'From the primaries' },
    13: { name: 'From the primaries, constant brightness' },
    14: { name: 'BT.2100 (ICtCp)' },
};
