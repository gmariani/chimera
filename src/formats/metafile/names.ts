/**
 * What the numbers in Windows metafiles stand for, in words: the enumerations of [MS-WMF] 2.1.1 and [MS-EMF] 2.1 that
 * both WMF and EMF records use.
 */

export const BACKGROUND: Record<number, string> = { 1: 'See-through (what’s under it shows)', 2: 'Filled with the background color' };
export const FILL_MODE: Record<number, string> = { 1: 'Alternate (every other part of overlapping lines is filled)', 2: 'Winding (every part inside is filled)' };
export const MAP_MODE: Record<number, string> = {
    1: 'Pixels, y down',
    2: 'Tenths of a millimeter, y up',
    3: 'Hundredths of a millimeter, y up',
    4: 'Hundredths of an inch, y up',
    5: 'Thousandths of an inch, y up',
    6: 'Twips (1/1440 inch), y up',
    7: 'Its own units, the same across and down',
    8: 'Its own units, stretched to fit',
};
export const ROP2_NAMES: Record<number, string> = {
    1: 'Always black',
    2: 'The inverse of either',
    3: 'What’s there and the pen’s inverse',
    4: 'The pen’s inverse',
    5: 'The pen, where what’s there is dark',
    6: 'What’s there, inverted',
    7: 'XOR (drawing twice removes it)',
    8: 'The inverse of both',
    9: 'Both (AND)',
    10: 'The inverse of XOR',
    11: 'Nothing',
    12: 'What’s there or the pen’s inverse',
    13: 'The pen (as usual)',
    14: 'The pen or the inverse of what’s there',
    15: 'Either (OR)',
    16: 'Always white',
};
export const STRETCH: Record<number, string> = {
    1: 'AND the rows left out (keeps black)',
    2: 'OR the rows left out (keeps white)',
    3: 'Drop the rows left out',
    4: 'Average them (halftone)',
};
export const HATCHES: Record<number, string> = { 0: 'Lines across', 1: 'Lines down', 2: 'Lines falling to the right', 3: 'Lines rising to the right', 4: 'A grid', 5: 'A slanted grid' };
export const BRUSHES: Record<number, string> = {
    0: 'One color',
    1: 'Nothing (hollow)',
    2: 'Hatched',
    3: 'A bitmap’s pattern',
    4: 'Indexed',
    5: 'A DIB’s pattern',
    6: 'A DIB’s pattern',
    7: 'An 8 × 8 pattern',
    8: 'An 8 × 8 DIB pattern',
    9: 'A black and white pattern',
};
export const PEN_LINES: Record<number, string> = {
    0: 'Solid',
    1: 'Dashes',
    2: 'Dots',
    3: 'Dash, dot',
    4: 'Dash, dot, dot',
    5: 'Nothing (no line)',
    6: 'Solid, kept inside shapes',
    7: 'Its own dashes',
    8: 'Every other pixel',
};
export const COLOR_USE: Record<number, string> = { 0: 'Colors', 1: 'Numbers into the palette', 2: 'None: the pixels are numbers into the palette' };
export const CHARSET_NAMES: Record<number, string> = {
    0: 'Western (Windows-1252)',
    1: 'The system’s',
    2: 'Symbols',
    77: 'Mac',
    128: 'Japanese (Shift-JIS)',
    129: 'Korean',
    130: 'Korean (Johab)',
    134: 'Simplified Chinese (GB2312)',
    136: 'Traditional Chinese (Big5)',
    161: 'Greek',
    162: 'Turkish',
    163: 'Vietnamese',
    177: 'Hebrew',
    178: 'Arabic',
    186: 'Baltic',
    204: 'Cyrillic',
    222: 'Thai',
    238: 'Central European',
    255: 'DOS (OEM)',
};
export const OUT_PRECISION: Record<number, string> = {
    0: 'Any',
    1: 'Raster fonts (string)',
    3: 'Outlines and vectors (stroke)',
    4: 'TrueType, when there are several',
    5: 'The device’s own, when there are several',
    6: 'Raster, when there are several',
    7: 'Only TrueType',
    8: 'TrueType and other outlines',
    9: 'Outlines, for the screen',
    10: 'Only PostScript',
};
export const QUALITY: Record<number, string> = {
    0: 'Any',
    1: 'Draft',
    2: 'Proof (looks matter more than the exact size)',
    3: 'Not smoothed',
    4: 'Smoothed',
    5: 'ClearType',
    6: 'ClearType, natural spacing',
};
export const FAMILIES: Record<number, string> = { 0: 'Any', 1: 'Roman (serifs)', 2: 'Swiss (no serifs)', 3: 'Modern (typewriter)', 4: 'Script', 5: 'Decorative' };
export const PITCHES: Record<number, string> = { 0: 'Any', 1: 'Fixed width', 2: 'Varying width' };
export const LAYOUT: Record<number, string> = { 0: 'Left to right', 1: 'Right to left', 8: 'Left to right, bitmaps as they are', 9: 'Right to left, bitmaps not mirrored' };
export const FLOOD: Record<number, string> = { 0: 'Up to a border of this color', 1: 'Over an area of this color' };

/** Ternary raster operations with a name, by their code ([MS-WMF] 2.1.1.31), and what they do. S is the source, P the brush, D what's there. */
const ROPS: Record<number, [string, string]> = {
    0x00000042: ['BLACKNESS', 'All black'],
    0x001100a6: ['NOTSRCERASE', 'The inverse of either (NOR)'],
    0x00330008: ['NOTSRCCOPY', 'The picture, inverted'],
    0x00440328: ['SRCERASE', 'The picture, where what’s there is dark'],
    0x00550009: ['DSTINVERT', 'What’s there, inverted'],
    0x005a0049: ['PATINVERT', 'The brush XORed with what’s there'],
    0x00660046: ['SRCINVERT', 'The picture XORed with what’s there'],
    0x008800c6: ['SRCAND', 'Both (AND): white leaves what’s there'],
    0x00b8074a: ['PSDPxax', 'The brush, where the picture is black'],
    0x00bb0226: ['MERGEPAINT', 'The picture inverted, or what’s there (OR)'],
    0x00c000ca: ['MERGECOPY', 'The picture and the brush (AND)'],
    0x00cc0020: ['SRCCOPY', 'The picture as it is'],
    0x00e20746: ['DSPDxax', 'The brush, where the picture is white'],
    0x00ee0086: ['SRCPAINT', 'Either (OR): black leaves what’s there'],
    0x00f00021: ['PATCOPY', 'The brush as it is'],
    0x00fb0a09: ['PATPAINT', 'The brush, the picture inverted, or what’s there'],
    0x00ff0062: ['WHITENESS', 'All white'],
    0x00a000c9: ['PATAND', 'The brush and what’s there (AND)'],
    0x00aa0029: ['NOP', 'Leaves what’s there'],
};
export const ropText = (v: number): string => ROPS[v]?.[1] ?? `Mixes the picture, the brush and what’s there (operation 0x${((v >>> 16) & 0xff).toString(16).toUpperCase().padStart(2, '0')})`;
