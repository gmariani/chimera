import { flagsField, type Flag } from '../pe-fields';
import { languageName } from '../win-resources';
import { glyphLabel, type Font, type TableReader } from './context';
import { MAC_GLYPH_NAMES } from './names';
import { h, n, notBrokenDown, plural, units, type Table } from './table';
import type { Field } from '../../core/types';
import { bytesLabel } from '../../core/bytes';
import { maxOf } from '../../core/math';

/**
 * The tables every OpenType font has, read as the OpenType specification (version 1.9.1,
 * https://learn.microsoft.com/typography/opentype/spec/) lays them out, with its names for each field as terms: head,
 * hhea and vhea, maxp, OS/2, post, name, hmtx and vmtx, and loca.
 */

/** A LONGDATETIME: seconds since 1904, signed. One past what a date can be (Comic Sans Bold's, in Internet Explorer 3) is said so, and the rest read. */
function longDateTime(t: Table, o: number, what: string, font: Font): [string, string] {
    const seconds = t.i32(o) * 2 ** 32 + t.u32(o + 4);
    const when = new Date((seconds - 2082844800) * 1000);
    if (Number.isNaN(when.getTime())) {
        font.warnings.push(`Its ${what} date isn’t a real one: ${n(seconds)} seconds from 1904 is more than 200,000 years either way.`);
        return [`not a date (${n(seconds)} seconds from 1904)`, n(seconds)];
    }
    return [`${when.toISOString().slice(0, 19).replace('T', ' ')} UTC`, n(seconds)];
}

const HEAD_FLAGS: Flag[] = [
    [0x0001, 'Baseline at y = 0', 'bit 0', 'The baseline is at y = 0.'],
    [0x0002, 'Left side bearing at x = 0', 'bit 1', 'The left side bearing point is at x = 0 (TrueType only).'],
    [0x0004, 'Instructions depend on size', 'bit 2', 'Its hinting instructions may give different results at different point sizes.'],
    [0x0008, 'Whole-pixel sizes', 'bit 3', 'Sizes are rounded to whole pixels per em when hinting.'],
    [0x0010, 'Instructions change widths', 'bit 4', 'Its hinting instructions may change advance widths, so widths don’t scale in step with size.'],
    [0x0020, 'Vertical layout (Apple)', 'bit 5', 'Laid out vertically, with the baseline at x = 0. Only Apple’s TrueType uses it; OpenType says 0.'],
    [0x0800, 'Compressed losslessly', 'bit 11', 'The font data went through a lossless transformation or compression (MicroType Express, for one), so its bytes may not match the original’s.'],
    [0x1000, 'Converted', 'bit 12', 'Converted from another format, so its metrics may be compatible with the original’s rather than its own.'],
    [0x2000, 'Optimized for ClearType', 'bit 13', 'Hinted for ClearType’s rendering.'],
    [0x4000, 'Last resort font', 'bit 14', 'Its glyphs are generic symbols for whole Unicode ranges, shown when no other font has a character.'],
];
const MAC_STYLE: Flag[] = ['Bold', 'Italic', 'Underline', 'Outline', 'Shadow', 'Condensed', 'Extended'].map((s, k) => [1 << k, s, `bit ${k}`, `The font is ${s.toLowerCase()}.`]);

export const head: TableReader = (t, font) => {
    const major = t.u16(0);
    const magic = t.u32(12);
    font.unitsPerEm = t.u16(18);
    font.indexToLocFormat = t.i16(50);
    const [created, createdRaw] = longDateTime(t, 20, 'creation', font);
    const [modified, modifiedRaw] = longDateTime(t, 28, 'last-modified', font);
    if (major !== 1) font.warnings.push(`Its head table is version ${t.version(0)}; OpenType only has 1.0.`);
    if (magic !== 0x5f0f3cf5) font.warnings.push(`Its head table’s magic number is ${h(magic, 8)}, not 0x5F0F3CF5: it may not be a font, or was damaged.`);
    if (font.unitsPerEm < 16 || font.unitsPerEm > 16384) font.warnings.push(`Its em is ${n(font.unitsPerEm)} units; OpenType allows 16 to 16,384.`);
    if (font.indexToLocFormat !== 0 && font.indexToLocFormat !== 1) font.warnings.push(`Its loca format is ${font.indexToLocFormat}; there are only 0 (16-bit) and 1 (32-bit).`);
    if (t.i16(52) !== 0) font.warnings.push(`Its glyph data format is ${t.i16(52)}; there is only 0.`);
    const style = t.u16(44);
    return {
        value: `${n(font.unitsPerEm)} units per em`,
        fields: [
            t.f('Major version', 0, 2, major, 'Always 1.', 'majorVersion'),
            t.f('Minor version', 2, 2, t.u16(2), 'Always 0.', 'minorVersion'),
            t.f('Font revision', 4, 4, t.fixed(4), 'The font’s own version number, set by its maker.', 'fontRevision', h(t.u32(4), 8)),
            t.f(
                'Checksum adjustment',
                8,
                4,
                h(t.u32(8), 8),
                'Set so the 32-bit sum of the whole file comes to 0xB1B0AFBA. It’s left out (taken as 0) when this table’s own checksum is worked out.',
                'checksumAdjustment'
            ),
            t.f('Magic number', 12, 4, h(magic, 8), 'Always 0x5F0F3CF5.', 'magicNumber'),
            flagsField('Flags', t.at + 16, 2, t.u16(16), HEAD_FLAGS, 'How the font is laid out and hinted.', 'flags', false),
            t.f(
                'Units per em',
                18,
                2,
                n(font.unitsPerEm),
                'How many font units make one em, the size the font is set at: every other measure is in these units. 16 to 16,384; TrueType fonts mostly use a power of 2 (2,048), CFF ones 1,000.',
                'unitsPerEm'
            ),
            t.f('Created', 20, 8, created, 'Seconds since midnight, January 1, 1904, in UTC.', 'created', createdRaw),
            t.f('Modified', 28, 8, modified, 'Seconds since midnight, January 1, 1904, in UTC.', 'modified', modifiedRaw),
            t.f('Left edge', 36, 2, units(t.i16(36)), 'The smallest x of any glyph’s outline: with the next three, a box every glyph fits in.', 'xMin'),
            t.f('Bottom edge', 38, 2, units(t.i16(38)), 'The smallest y of any glyph’s outline.', 'yMin'),
            t.f('Right edge', 40, 2, units(t.i16(40)), 'The largest x of any glyph’s outline.', 'xMax'),
            t.f('Top edge', 42, 2, units(t.i16(42)), 'The largest y of any glyph’s outline.', 'yMax'),
            flagsField('Mac style', t.at + 44, 2, style, MAC_STYLE, 'The style, as the Macintosh names it. It should agree with the OS/2 table’s selection flags.', 'macStyle', false),
            t.f('Smallest readable size', 46, 2, `${n(t.u16(46))} pixels per em`, 'The smallest size the font is meant to be read at.', 'lowestRecPPEM'),
            t.f('Direction hint', 48, 2, t.i16(48), 'Deprecated: should be 2 (left to right, with neutral characters too).', 'fontDirectionHint'),
            t.f(
                'Glyph location format',
                50,
                2,
                font.indexToLocFormat === 0 ? '16-bit offsets, halved' : font.indexToLocFormat === 1 ? '32-bit offsets' : 'not a format',
                'How the loca table stores where each glyph starts: 0 for 16-bit offsets that are half the real ones, 1 for 32-bit offsets.',
                'indexToLocFormat',
                font.indexToLocFormat
            ),
            t.f('Glyph data format', 52, 2, t.i16(52), 'Always 0.', 'glyphDataFormat'),
        ],
    };
};

/** hhea and vhea: the same layout, across or down. */
function metricsHeader(t: Table, font: Font, vertical: boolean) {
    const [a, d, gap, adv, min1, min2, extent, count] = vertical
        ? ['vertTypoAscender', 'vertTypoDescender', 'vertTypoLineGap', 'advanceHeightMax', 'minTopSideBearing', 'minBottomSideBearing', 'yMaxExtent', 'numOfLongVerMetrics']
        : ['ascender', 'descender', 'lineGap', 'advanceWidthMax', 'minLeftSideBearing', 'minRightSideBearing', 'xMaxExtent', 'numberOfHMetrics'];
    const metrics = t.u16(34);
    if (vertical) font.vMetrics = metrics;
    else {
        font.hMetrics = metrics;
        font.ascender = t.i16(4);
        font.descender = t.i16(6);
    }
    if (t.i16(32) !== 0) font.warnings.push(`Its ${t.tag} table’s metric data format is ${t.i16(32)}; there is only 0.`);
    const fields: Field[] = [
        vertical
            ? t.f(
                  'Version',
                  0,
                  4,
                  t.u32(0) === 0x11000 ? '1.1' : t.u32(0) === 0x10000 ? '1.0' : h(t.u32(0), 8),
                  '1.0, or 1.1, which calls the next three typographic measures.',
                  'version',
                  h(t.u32(0), 8)
              )
            : t.f('Version', 0, 4, t.version(0), 'Always 1.0.', 'majorVersion, minorVersion'),
        t.f(
            vertical ? 'Ascent' : 'Ascender',
            4,
            2,
            units(t.i16(4)),
            vertical ? 'From the vertical center line to the right edge of the design space.' : 'How far the font rises above the baseline, for spacing lines (Apple uses this; Windows uses OS/2’s).',
            a
        ),
        t.f(
            vertical ? 'Descent' : 'Descender',
            6,
            2,
            units(t.i16(6)),
            vertical ? 'From the vertical center line to the left edge of the design space.' : 'How far it falls below the baseline: negative.',
            d
        ),
        t.f('Line gap', 8, 2, units(t.i16(8)), vertical ? 'Extra space between columns.' : 'Extra space between lines.', gap),
        t.f(vertical ? 'Widest advance down' : 'Widest advance', 10, 2, units(t.u16(10)), `The largest advance ${vertical ? 'height' : 'width'} in ${vertical ? 'vmtx' : 'hmtx'}.`, adv),
        t.f(vertical ? 'Least top side bearing' : 'Least left side bearing', 12, 2, units(t.i16(12)), 'The smallest of any glyph with contours.', min1),
        t.f(vertical ? 'Least bottom side bearing' : 'Least right side bearing', 14, 2, units(t.i16(14)), 'The smallest of any glyph with contours.', min2),
        t.f('Largest extent', 16, 2, units(t.i16(16)), vertical ? 'The largest top side bearing plus height.' : 'The largest left side bearing plus width.', extent),
        t.f('Caret slope rise', 18, 2, t.i16(18), 'With the run, the slope of the text cursor: 1 and 0 for an upright font.', 'caretSlopeRise'),
        t.f('Caret slope run', 20, 2, t.i16(20), 'With the rise, the slope of the text cursor.', 'caretSlopeRun'),
        t.f('Caret offset', 22, 2, units(t.i16(22)), 'How far a slanted cursor moves to look right: 0 for an upright font.', 'caretOffset'),
        t.f('Reserved', 24, 8, [0, 2, 4, 6].every((k) => t.i16(24 + k) === 0) ? 'Zeros' : 'Not zeros', 'Should be 0.', 'reserved'),
        t.f('Metric data format', 32, 2, t.i16(32), 'Always 0.', 'metricDataFormat'),
        t.f(
            vertical ? 'Long vertical metrics' : 'Long horizontal metrics',
            34,
            2,
            n(metrics),
            `How many glyphs have their own advance ${vertical ? 'height' : 'width'} in ${vertical ? 'vmtx' : 'hmtx'}: those after them all take the last one’s, and have only a side bearing.`,
            count
        ),
    ];
    return { value: vertical ? `${n(metrics)} long metrics` : `ascender ${n(font.ascender)}, descender ${n(font.descender)}`, fields };
}

export const hhea: TableReader = (t, font) => metricsHeader(t, font, false);
export const vhea: TableReader = (t, font) => metricsHeader(t, font, true);

const MAXP_FIELDS: [string, string, string][] = [
    ['Most points', 'maxPoints', 'The most points in a glyph that isn’t made of others.'],
    ['Most contours', 'maxContours', 'The most contours in a glyph that isn’t made of others.'],
    ['Most points in a composite', 'maxCompositePoints', 'The most points in a glyph made of others.'],
    ['Most contours in a composite', 'maxCompositeContours', 'The most contours in a glyph made of others.'],
    ['Zones', 'maxZones', '2 when the instructions use the twilight zone (zone 0), 1 when they don’t.'],
    ['Twilight points', 'maxTwilightPoints', 'The most points the instructions use in the twilight zone.'],
    ['Storage', 'maxStorage', 'How many storage locations the instructions use.'],
    ['Function definitions', 'maxFunctionDefs', 'How many functions the instructions define.'],
    ['Instruction definitions', 'maxInstructionDefs', 'How many instructions the instructions define.'],
    ['Stack depth', 'maxStackElements', 'The deepest the instructions’ stack goes.'],
    ['Longest instructions', 'maxSizeOfInstructions', 'The most bytes of instructions in any glyph.'],
    ['Most parts', 'maxComponentElements', 'The most glyphs one composite glyph is made of, at its top level.'],
    ['Deepest nesting', 'maxComponentDepth', 'How many levels deep composite glyphs go: 1 when they’re made only of simple glyphs.'],
];

export const maxp: TableReader = (t, font) => {
    const version = t.u32(0);
    font.glyphCount = t.u16(4);
    if (version !== 0x5000 && version !== 0x10000) font.warnings.push(`Its maxp table is version ${h(version, 8)}; there are only 0.5 and 1.0.`);
    const fields = [
        t.f(
            'Version',
            0,
            4,
            version === 0x5000 ? '0.5 (CFF outlines)' : version === 0x10000 ? '1.0 (TrueType outlines)' : 'not a version',
            '0.5 for CFF outlines, with only the glyph count; 1.0 for TrueType, with the limits its rasterizer needs.',
            'version',
            h(version, 8)
        ),
        t.f('Glyphs', 4, 2, n(font.glyphCount), 'How many glyphs the font has, numbered from 0.', 'numGlyphs'),
    ];
    if (version === 0x10000) MAXP_FIELDS.forEach(([name, term, note], k) => fields.push(t.f(name, 6 + k * 2, 2, n(t.u16(6 + k * 2)), note, term)));
    return { value: plural(font.glyphCount, 'glyph'), fields };
};

const WEIGHTS: Record<number, string> = { 100: 'Thin', 200: 'Extra-light', 300: 'Light', 400: 'Regular', 500: 'Medium', 600: 'Semi-bold', 700: 'Bold', 800: 'Extra-bold', 900: 'Black' };
const WIDTHS = ['', 'Ultra-condensed', 'Extra-condensed', 'Condensed', 'Semi-condensed', 'Normal', 'Semi-expanded', 'Expanded', 'Extra-expanded', 'Ultra-expanded'];
const FS_SELECTION: Flag[] = [
    [0x001, 'Italic', 'ITALIC', 'The font is italic.'],
    [0x002, 'Underscored', 'UNDERSCORE', 'Its characters are underscored.'],
    [0x004, 'Negative', 'NEGATIVE', 'Its characters have their foreground and background reversed.'],
    [0x008, 'Outlined', 'OUTLINED', 'Its characters are hollow outlines.'],
    [0x010, 'Struck out', 'STRIKEOUT', 'Its characters are struck through.'],
    [0x020, 'Bold', 'BOLD', 'The font is bold.'],
    [0x040, 'Regular', 'REGULAR', 'The font is the family’s regular style: neither bold nor italic.'],
    [0x080, 'Use typographic metrics', 'USE_TYPO_METRICS', 'Lines should be spaced by the typographic ascender, descender and line gap, rather than the Windows ascent and descent.'],
    [0x100, 'Named by weight, width and slope', 'WWS', 'Its names follow the weight, width and slope model: name IDs 1 and 2 say all there is.'],
    [0x200, 'Oblique', 'OBLIQUE', 'The font is oblique: slanted, rather than a true italic.'],
];
const FAMILY_CLASSES = [
    'No classification',
    'Oldstyle serifs',
    'Transitional serifs',
    'Modern serifs',
    'Clarendon serifs',
    'Slab serifs',
    '',
    'Freeform serifs',
    'Sans serif',
    'Ornamentals',
    'Scripts',
    '',
    'Symbolic',
];

/** OS/2's ulUnicodeRange bits: the Unicode blocks the font says it covers. */
const UNICODE_RANGES =
    `Basic Latin|Latin-1 Supplement|Latin Extended-A|Latin Extended-B|IPA Extensions|Spacing Modifier Letters|Combining Diacritical Marks|Greek and Coptic|Coptic|Cyrillic|Armenian|Hebrew|Vai|Arabic|NKo|Devanagari|Bengali|Gurmukhi|Gujarati|Oriya|Tamil|Telugu|Kannada|Malayalam|Thai|Lao|Georgian|Balinese|Hangul Jamo|Latin Extended Additional|Greek Extended|General Punctuation|Superscripts and Subscripts|Currency Symbols|Combining Diacritical Marks for Symbols|Letterlike Symbols|Number Forms|Arrows|Mathematical Operators|Miscellaneous Technical|Control Pictures|Optical Character Recognition|Enclosed Alphanumerics|Box Drawing|Block Elements|Geometric Shapes|Miscellaneous Symbols|Dingbats|CJK Symbols and Punctuation|Hiragana|Katakana|Bopomofo|Hangul Compatibility Jamo|Phags-pa|Enclosed CJK Letters and Months|CJK Compatibility|Hangul Syllables|Characters past the Basic Multilingual Plane|Phoenician|CJK Unified Ideographs|Private Use Area|CJK Strokes|Alphabetic Presentation Forms|Arabic Presentation Forms-A|Combining Half Marks|Vertical Forms|Small Form Variants|Arabic Presentation Forms-B|Halfwidth and Fullwidth Forms|Specials|Tibetan|Syriac|Thaana|Sinhala|Myanmar|Ethiopic|Cherokee|Unified Canadian Aboriginal Syllabics|Ogham|Runic|Khmer|Mongolian|Braille Patterns|Yi Syllables|Tagalog|Old Italic|Gothic|Deseret|Byzantine Musical Symbols|Mathematical Alphanumeric Symbols|Private Use (plane 15)|Variation Selectors|Tags|Limbu|Tai Le|New Tai Lue|Buginese|Glagolitic|Tifinagh|Yijing Hexagram Symbols|Syloti Nagri|Linear B Syllabary|Ancient Greek Numbers|Ugaritic|Old Persian|Shavian|Osmanya|Cypriot Syllabary|Kharoshthi|Tai Xuan Jing Symbols|Cuneiform|Counting Rod Numerals|Sundanese|Lepcha|Ol Chiki|Saurashtra|Kayah Li|Rejang|Cham|Ancient Symbols|Phaistos Disc|Carian|Domino Tiles`.split(
        '|'
    );
/** OS/2's ulCodePageRange bits: the code pages the font is good for. */
const CODE_PAGE_RANGES: Record<number, string> = {
    0: 'Latin 1 (1252)', 1: 'Latin 2, Eastern Europe (1250)', 2: 'Cyrillic (1251)', 3: 'Greek (1253)', 4: 'Turkish (1254)', 5: 'Hebrew (1255)', 6: 'Arabic (1256)', 7: 'Windows Baltic (1257)', 8: 'Vietnamese (1258)',
    16: 'Thai (874)', 17: 'Japanese (932)', 18: 'Chinese, Simplified (936)', 19: 'Korean Wansung (949)', 20: 'Chinese, Traditional (950)', 21: 'Korean Johab (1361)',
    29: 'Macintosh character set (US Roman)', 30: 'OEM character set', 31: 'Symbol character set',
    48: 'IBM Greek (869)', 49: 'MS-DOS Russian (866)', 50: 'MS-DOS Nordic (865)', 51: 'Arabic (864)', 52: 'MS-DOS Canadian French (863)', 53: 'Hebrew (862)', 54: 'MS-DOS Icelandic (861)', 55: 'MS-DOS Portuguese (860)',
    56: 'IBM Turkish (857)', 57: 'IBM Cyrillic (855)', 58: 'Latin 2 (852)', 59: 'MS-DOS Baltic (775)', 60: 'Greek (737)', 61: 'Arabic, ASMO 708 (708)', 62: 'Western Europe, Latin 1 (850)', 63: 'US (437)',
}; // prettier-ignore

/** The four PANOSE numbers worth naming for a Latin text face (family 2): the rest are shown as numbers. */
const PANOSE: [string, string, string[] | null][] = [
    ['Family kind', 'bFamilyType', ['Any', 'No fit', 'Latin text', 'Latin hand written', 'Latin decorative', 'Latin symbol']],
    [
        'Serif style',
        'bSerifStyle',
        [
            'Any',
            'No fit',
            'Cove',
            'Obtuse cove',
            'Square cove',
            'Obtuse square cove',
            'Square',
            'Thin',
            'Oval',
            'Exaggerated',
            'Triangle',
            'Normal sans',
            'Obtuse sans',
            'Perpendicular sans',
            'Flared',
            'Rounded',
        ],
    ],
    ['Weight', 'bWeight', ['Any', 'No fit', 'Very light', 'Light', 'Thin', 'Book', 'Medium', 'Demi', 'Bold', 'Heavy', 'Black', 'Extra black']],
    ['Proportion', 'bProportion', ['Any', 'No fit', 'Old style', 'Modern', 'Even width', 'Extended', 'Condensed', 'Very extended', 'Very condensed', 'Monospaced']],
    ['Contrast', 'bContrast', null],
    ['Stroke variation', 'bStrokeVariation', null],
    ['Arm style', 'bArmStyle', null],
    ['Letterform', 'bLetterform', null],
    ['Midline', 'bMidline', null],
    ['x-height', 'bXHeight', null],
];

/** A field for 32 range bits, with one for each that's set. */
const rangeBits = (t: Table, o: number, name: string, term: string, first: number, names: (bit: number) => string | undefined, note: string) => {
    const flags: Flag[] = [];
    for (let k = 0; k < 32; k++) flags.push([2 ** k, names(first + k) ?? `Bit ${first + k} (reserved)`, `bit ${first + k}`, names(first + k) ? '' : 'Reserved: should be 0.']);
    return flagsField(name, t.at + o, 4, t.u32(o), flags, note, term, false);
};

export const os2: TableReader = (t, font) => {
    const v = t.u16(0);
    // Apple's first OS/2 tables stopped after usLastCharIndex, at 68 bytes; version 0 is 78 bytes in OpenType.
    const sizes = [78, 86, 96, 96, 96, 100];
    const size = sizes[Math.min(v, 5)];
    const appleShort = v === 0 && t.size === 68;
    if (v > 5) font.warnings.push(`Its OS/2 table is version ${v}; the latest is 5.`);
    if (t.size < size && !appleShort) font.warnings.push(`Its OS/2 table is ${bytesLabel(t.size)}, too short for version ${v}’s ${size}.`);
    const weight = t.u16(4);
    const width = t.u16(6);
    const fsType = t.u16(8);
    const usage = fsType & 0xf;
    const usages: Record<number, string> = { 0: 'Installable', 2: 'Restricted: not to be embedded', 4: 'Preview and print', 8: 'Editable' };
    if (weight < 1 || weight > 1000) font.warnings.push(`Its weight class is ${n(weight)}; OpenType allows 1 to 1,000.`);
    if (width < 1 || width > 9) font.warnings.push(`Its width class is ${width}; OpenType has 1 to 9.`);
    const fields: Field[] = [
        t.f('Version', 0, 2, v, 'Which fields follow: version 0 ends with the Windows ascent and descent, 1 adds code page ranges, 2 to 4 the x-height and more, 5 the optical sizes.', 'version'),
        t.f('Average width', 2, 2, units(t.i16(2)), 'The average advance width of its glyphs (since version 3, of every glyph that isn’t empty).', 'xAvgCharWidth'),
        t.f('Weight class', 4, 2, `${n(weight)}${WEIGHTS[weight] ? ` (${WEIGHTS[weight]})` : ''}`, 'How heavy the strokes are, 1 to 1,000: 400 is regular, 700 bold.', 'usWeightClass', weight),
        t.f('Width class', 6, 2, `${width}${WIDTHS[width] ? ` (${WIDTHS[width]})` : ''}`, 'How wide the glyphs are next to the family’s normal ones, 1 to 9: 5 is normal.', 'usWidthClass', width),
        flagsField(
            'Embedding',
            t.at + 8,
            2,
            fsType,
            [
                [0x0002, 'Restricted', 'bit 1', 'It must not be embedded in a document, or shared, without the owner’s permission.'],
                [0x0004, 'Preview and print', 'bit 2', 'It can be embedded in a document, but only to view and print it.'],
                [0x0008, 'Editable', 'bit 3', 'It can be embedded in a document that’s then edited.'],
                [0x0100, 'No subsetting', 'bit 8', 'It must be embedded whole, never only the glyphs a document uses.'],
                [0x0200, 'Bitmaps only', 'bit 9', 'Only its bitmaps can be embedded, not its outlines.'],
            ],
            `What its license lets programs do when embedding it in a document: ${usages[usage] ?? 'more than one permission, which OpenType doesn’t allow'}, when the low 4 bits ${usage ? `are ${usage}` : 'are 0'}.`,
            'fsType',
            false
        ),
    ];
    const metric = (name: string, o: number, term: string, note: string) => fields.push(t.f(name, o, 2, units(t.i16(o)), note, term));
    metric('Subscript width', 10, 'ySubscriptXSize', 'How wide subscripts are drawn.');
    metric('Subscript height', 12, 'ySubscriptYSize', 'How tall subscripts are drawn.');
    metric('Subscript shift across', 14, 'ySubscriptXOffset', 'How far subscripts move to the right.');
    metric('Subscript drop', 16, 'ySubscriptYOffset', 'How far below the baseline subscripts sit.');
    metric('Superscript width', 18, 'ySuperscriptXSize', 'How wide superscripts are drawn.');
    metric('Superscript height', 20, 'ySuperscriptYSize', 'How tall superscripts are drawn.');
    metric('Superscript shift across', 22, 'ySuperscriptXOffset', 'How far superscripts move to the right.');
    metric('Superscript rise', 24, 'ySuperscriptYOffset', 'How far above the baseline superscripts sit.');
    metric('Strikeout thickness', 26, 'yStrikeoutSize', 'How thick a strikeout line is.');
    metric('Strikeout height', 28, 'yStrikeoutPosition', 'How far above the baseline a strikeout line’s top is.');
    const familyClass = t.u8(30);
    fields.push(
        t.f(
            'Family class',
            30,
            2,
            `${FAMILY_CLASSES[familyClass] || `class ${familyClass}`}, subclass ${t.u8(31)}`,
            'The IBM font family class the design belongs to, and its subclass: a class first, then a kind within it.',
            'sFamilyClass',
            h(t.u16(30), 4)
        )
    );
    const familyKind = t.u8(32);
    fields.push({
        ...t.f(
            'PANOSE',
            32,
            10,
            Array.from(t.bytes(32, 10)).join(' '),
            'Ten numbers describing what the typeface looks like, for finding a similar one. What they mean past the first depends on its family kind.',
            'panose'
        ),
        children: PANOSE.map(([name, term, words], k) => {
            const value = t.u8(32 + k);
            const word = words && (k === 0 || familyKind === 2) ? words[value] : undefined;
            return t.f(name, 32 + k, 1, word ? `${value} (${word})` : value, undefined, term, value);
        }),
    });
    fields.push(rangeBits(t, 42, 'Unicode ranges 0–31', 'ulUnicodeRange1', 0, (b) => UNICODE_RANGES[b], 'The Unicode blocks the font has characters for, bit by bit.'));
    fields.push(rangeBits(t, 46, 'Unicode ranges 32–63', 'ulUnicodeRange2', 32, (b) => UNICODE_RANGES[b], 'The Unicode blocks the font has characters for, bit by bit.'));
    fields.push(rangeBits(t, 50, 'Unicode ranges 64–95', 'ulUnicodeRange3', 64, (b) => UNICODE_RANGES[b], 'The Unicode blocks the font has characters for, bit by bit.'));
    fields.push(rangeBits(t, 54, 'Unicode ranges 96–127', 'ulUnicodeRange4', 96, (b) => UNICODE_RANGES[b], 'The Unicode blocks the font has characters for, bit by bit.'));
    const vendor = t.tag4(58);
    fields.push(t.f('Vendor', 58, 4, `“${vendor}”`, 'Four letters naming who made the font, registered with Microsoft.', 'achVendID'));
    fields.push(flagsField('Selection flags', t.at + 62, 2, t.u16(62), FS_SELECTION, 'The font’s style, and how lines should be spaced.', 'fsSelection', false));
    fields.push(t.f('First character', 64, 2, `U+${t.u16(64).toString(16).toUpperCase().padStart(4, '0')}`, 'The lowest character code it maps (0xFFFF past the first plane).', 'usFirstCharIndex'));
    fields.push(t.f('Last character', 66, 2, `U+${t.u16(66).toString(16).toUpperCase().padStart(4, '0')}`, 'The highest character code it maps (0xFFFF past the first plane).', 'usLastCharIndex'));
    if (appleShort) return { value: 'version 0 (Apple’s 68 bytes)', fields };
    metric('Typographic ascender', 68, 'sTypoAscender', 'How far the font rises above the baseline, by design: with the descender and line gap, how lines are spaced when the selection flags say to.');
    metric('Typographic descender', 70, 'sTypoDescender', 'How far the font falls below the baseline, by design: negative.');
    metric('Typographic line gap', 72, 'sTypoLineGap', 'Extra space between lines, by design.');
    fields.push(t.f('Windows ascent', 74, 2, units(t.u16(74)), 'How far above the baseline Windows clips glyphs, and (unless told otherwise) spaces lines.', 'usWinAscent'));
    fields.push(t.f('Windows descent', 76, 2, units(t.u16(76)), 'How far below the baseline Windows clips glyphs: positive, unlike the descender.', 'usWinDescent'));
    if (v >= 1 && t.has(78, 8)) {
        fields.push(rangeBits(t, 78, 'Code pages 0–31', 'ulCodePageRange1', 0, (b) => CODE_PAGE_RANGES[b], 'The code pages the font has enough characters for, bit by bit.'));
        fields.push(rangeBits(t, 82, 'Code pages 32–63', 'ulCodePageRange2', 32, (b) => CODE_PAGE_RANGES[b], 'The code pages the font has enough characters for, bit by bit.'));
    }
    if (v >= 2 && t.has(86, 10)) {
        metric('x-height', 86, 'sxHeight', 'How tall a lowercase x is.');
        metric('Cap height', 88, 'sCapHeight', 'How tall a capital H is.');
        fields.push(
            t.f(
                'Default character',
                90,
                2,
                `U+${t.u16(90).toString(16).toUpperCase().padStart(4, '0')}`,
                'The character shown for one the font doesn’t have: 0 for glyph 0 (.notdef).',
                'usDefaultChar'
            )
        );
        fields.push(t.f('Break character', 92, 2, `U+${t.u16(92).toString(16).toUpperCase().padStart(4, '0')}`, 'The character that breaks words: usually the space.', 'usBreakChar'));
        fields.push(t.f('Longest context', 94, 2, n(t.u16(94)), 'The most characters any substitution or positioning looks at together: 2 for pair kerning, 3 for an ffi ligature.', 'usMaxContext'));
    }
    if (v >= 5 && t.has(96, 4)) {
        fields.push(t.f('Smallest optical size', 96, 2, `${t.u16(96) / 20} points`, 'The smallest size the design is meant for, in twentieths of a point.', 'usLowerOpticalPointSize', t.u16(96)));
        fields.push(
            t.f(
                'Largest optical size',
                98,
                2,
                `${t.u16(98) / 20} points`,
                'The largest size the design is meant for (just under, as it stops before it), in twentieths of a point.',
                'usUpperOpticalPointSize',
                t.u16(98)
            )
        );
    }
    return { value: `version ${v}, ${WEIGHTS[weight]?.toLowerCase() ?? `weight ${weight}`}, vendor “${vendor.trim()}”`, fields };
};

export const post: TableReader = (t, font) => {
    const version = t.u32(0);
    const versionText: Record<number, string> = { 0x10000: '1.0', 0x20000: '2.0', 0x25000: '2.5', 0x30000: '3.0', 0x40000: '4.0' };
    const fields: Field[] = [
        t.f(
            'Version',
            0,
            4,
            versionText[version] ?? 'not a version',
            '1.0: its glyphs are the 258 standard Macintosh ones, in order; 2.0: it names each glyph; 2.5: the standard names, reordered (deprecated); 3.0: no names; 4.0: Apple’s character codes.',
            'version',
            h(version, 8)
        ),
        t.f('Italic angle', 4, 4, `${t.fixed(4)}°`, 'Degrees counterclockwise from vertical: negative for a font that leans right, 0 for an upright one.', 'italicAngle', h(t.u32(4), 8)),
        t.f('Underline position', 8, 2, units(t.i16(8)), 'Where an underline’s top is, from the baseline: negative, below it.', 'underlinePosition'),
        t.f('Underline thickness', 10, 2, units(t.i16(10)), 'How thick an underline is.', 'underlineThickness'),
        t.f('Fixed pitch', 12, 4, t.u32(12) ? 'Yes' : 'No', 'Whether every glyph has the same advance width (monospaced).', 'isFixedPitch', t.u32(12)),
        t.f('Least memory as Type 42', 16, 4, bytesLabel(t.u32(16)), 'A printer’s memory hint, when the font is sent as a Type 42 font: 0 when unknown.', 'minMemType42'),
        t.f('Most memory as Type 42', 20, 4, bytesLabel(t.u32(20)), 'A printer’s memory hint: 0 when unknown.', 'maxMemType42'),
        t.f('Least memory as Type 1', 24, 4, bytesLabel(t.u32(24)), 'A printer’s memory hint, when the font is turned into a Type 1 font: 0 when unknown.', 'minMemType1'),
        t.f('Most memory as Type 1', 28, 4, bytesLabel(t.u32(28)), 'A printer’s memory hint: 0 when unknown.', 'maxMemType1'),
    ];
    if (!versionText[version]) font.warnings.push(`Its post table is version ${h(version, 8)}, which isn’t one (1.0, 2.0, 2.5, 3.0 or 4.0).`);
    if (version === 0x10000) font.glyphNames = MAC_GLYPH_NAMES.slice(0, font.glyphCount);
    if (version === 0x20000) {
        const count = t.u16(32);
        t.need(34, count * 2, 'glyph name indexes');
        if (count !== font.glyphCount) font.warnings.push(`Its post table names ${plural(count, 'glyph')}, but maxp says the font has ${n(font.glyphCount)}.`);
        // The names: Pascal strings, one after another, numbered from 258.
        const strings: { at: number; text: string }[] = [];
        for (let o = 34 + count * 2; o < t.size;) {
            const len = t.u8(o);
            if (!t.has(o + 1, len)) {
                font.warnings.push(`Its post table’s last glyph name runs past the table’s end.`);
                break;
            }
            strings.push({ at: o, text: String.fromCharCode(...t.bytes(o + 1, len)) });
            o += 1 + len;
        }
        const names: string[] = [];
        let missing = 0;
        for (let g = 0; g < count; g++) {
            const index = t.u16(34 + g * 2);
            const name = index < 258 ? MAC_GLYPH_NAMES[index] : strings[index - 258]?.text;
            if (name === undefined) missing++;
            names.push(name ?? '');
        }
        if (missing) font.warnings.push(`${plural(missing, 'glyph')} in the post table ${missing === 1 ? 'points' : 'point'} to names it doesn’t have.`);
        font.glyphNames = names;
        fields.push(t.f('Glyphs', 32, 2, n(count), 'How many glyphs it names: should be maxp’s count.', 'numGlyphs'));
        const shown = font.budget.share(count, 1);
        const indexes: Field[] = [];
        for (let g = 0; g < shown; g++) {
            const index = t.u16(34 + g * 2);
            indexes.push(t.f(glyphLabel(font, g), 34 + g * 2, 2, index < 258 ? `standard name ${index}` : `name ${n(index - 258)} of its own`, undefined, `glyphNameIndex[${g}]`, index));
        }
        if (shown < count) indexes.push(notBrokenDown(t.at + 34 + shown * 2, (count - shown) * 2, `${n(count - shown)} more`));
        fields.push({
            ...t.f(
                'Glyph name indexes',
                34,
                count * 2,
                plural(count, 'index'),
                'For each glyph, its name: below 258, one of the standard Macintosh names; from 258, one of the names that follow, counting from 0.',
                'glyphNameIndex'
            ),
            children: indexes,
        });
        const listed = font.budget.share(strings.length, 3);
        const items: Field[] = strings.slice(0, listed).map(({ at, text }, k) => ({
            ...t.f(`Name ${n(k)}`, at, 1 + text.length, `“${text}”`, undefined, undefined, `index ${n(258 + k)}`),
            children: [t.f('Length', at, 1, text.length, 'Its length in bytes.'), t.f('Text', at + 1, text.length, text)],
        }));
        const namesAt = 34 + count * 2;
        const namesEnd = strings.length ? strings[strings.length - 1].at + 1 + strings[strings.length - 1].text.length : namesAt;
        if (listed < strings.length) items.push(notBrokenDown(t.at + strings[listed].at, namesEnd - strings[listed].at, `${n(strings.length - listed)} more names`));
        if (namesEnd > namesAt)
            fields.push({
                ...t.f('Glyph names', namesAt, namesEnd - namesAt, plural(strings.length, 'name'), 'The names that aren’t standard ones, each a length byte and that many letters.', 'stringData'),
                children: items,
            });
    }
    if (version === 0x25000) {
        const count = t.u16(32);
        fields.push(t.f('Glyphs', 32, 2, n(count), undefined, 'numGlyphs'));
        fields.push(t.blob('Offsets', 34, Math.min(count, t.size - 34), 'For each glyph, how far its standard name is from its own number.', 'offset'));
        font.glyphNames = Array.from({ length: count }, (_, g) => (t.has(34 + g, 1) ? (MAC_GLYPH_NAMES[g + t.i8(34 + g)] ?? '') : ''));
    }
    return { value: `version ${versionText[version] ?? h(version, 8)}${version === 0x20000 ? `, ${plural(font.glyphNames.length, 'glyph name')}` : ''}`, fields };
};

const NAME_IDS: Record<number, [string, string]> = {
    0: ['Copyright', 'The copyright notice.'],
    1: ['Family', 'The family name, for up to four styles (regular, italic, bold, bold italic): wider families give each weight its own here, and the typographic family in name 16.'],
    2: ['Style', 'The style within the family name 1 gives: Regular, Italic, Bold or Bold Italic.'],
    3: ['Unique ID', 'A name only this font has, for telling it from others.'],
    4: ['Full name', 'The whole name: family and style, as a menu shows it.'],
    5: ['Version', 'The version, written “Version 1.234”.'],
    6: ['PostScript name', 'The name a printer knows it by: no spaces, at most 63 characters.'],
    7: ['Trademark', 'The trademark notice.'],
    8: ['Manufacturer', 'The company that made it.'],
    9: ['Designer', 'Who designed it.'],
    10: ['Description', 'What the font is, its history, or how to use it.'],
    11: ['Vendor URL', 'The maker’s web site.'],
    12: ['Designer URL', 'The designer’s web site.'],
    13: ['License', 'The license, in words.'],
    14: ['License URL', 'Where the license is.'],
    16: ['Typographic family', 'The family name across every weight and width, when name 1 can’t hold them all.'],
    17: ['Typographic style', 'The style within the typographic family: Light, Semibold Condensed.'],
    18: ['Mac full name', 'The full name the Macintosh shows, if not name 4.'],
    19: ['Sample text', 'Text to show the font with.'],
    20: ['PostScript CID name', 'The font’s name as a CID-keyed PostScript font.'],
    21: ['WWS family', 'The family name under the weight, width and slope model.'],
    22: ['WWS style', 'The style under the weight, width and slope model.'],
    23: ['Light background palette', 'The name of the color palette for light backgrounds.'],
    24: ['Dark background palette', 'The name of the color palette for dark backgrounds.'],
    25: ['Variations PostScript name prefix', 'What starts the PostScript names of a variable font’s instances.'],
};
export const nameIdLabel = (id: number) => NAME_IDS[id]?.[0] ?? (id >= 256 ? `Name ${id} (the font’s own)` : `Name ${id} (reserved)`);

export const PLATFORMS = ['Unicode', 'Macintosh', 'ISO (deprecated)', 'Windows', 'Custom'];
const ENCODINGS: Record<number, Record<number, string>> = {
    0: { 0: 'Unicode 1.0', 1: 'Unicode 1.1', 2: 'ISO/IEC 10646', 3: 'Unicode, first plane only', 4: 'Unicode, every plane', 5: 'Unicode variation sequences', 6: 'Unicode, every plane (format 13)' },
    1: { 0: 'Roman', 1: 'Japanese', 2: 'Chinese (Traditional)', 3: 'Korean', 4: 'Arabic', 5: 'Hebrew', 6: 'Greek', 7: 'Russian', 8: 'RSymbol', 9: 'Devanagari', 10: 'Gurmukhi', 11: 'Gujarati', 21: 'Thai', 25: 'Chinese (Simplified)', 29: 'Central European', 32: 'Uninterpreted' },
    2: { 0: '7-bit ASCII', 1: 'ISO 10646', 2: 'ISO 8859-1' },
    3: { 0: 'Symbol', 1: 'Unicode, first plane only', 2: 'Shift JIS', 3: 'PRC (GB 2312)', 4: 'Big5', 5: 'Wansung', 6: 'Johab', 10: 'Unicode, every plane' },
}; // prettier-ignore
export const encodingLabel = (platform: number, encoding: number) => ENCODINGS[platform]?.[encoding] ?? `encoding ${encoding}`;
const MAC_LANGUAGES =
    `English|French|German|Italian|Dutch|Swedish|Spanish|Danish|Portuguese|Norwegian|Hebrew|Japanese|Arabic|Finnish|Greek|Icelandic|Maltese|Turkish|Croatian|Chinese (Traditional)|Urdu|Hindi|Thai|Korean|Lithuanian|Polish|Hungarian|Estonian|Latvian|Sami|Faroese|Farsi|Russian|Chinese (Simplified)`.split(
        '|'
    );
export const languageLabel = (platform: number, language: number) =>
    platform === 3
        ? languageName(language)
        : platform === 1
          ? (MAC_LANGUAGES[language] ?? `Macintosh language ${language}`)
          : platform === 0 && language === 0
            ? 'any language'
            : `language ${language}`;

/** A name's text: UTF-16 (big-endian) for Unicode and Windows, the Mac's own encodings for Macintosh. */
function nameText(platform: number, encoding: number, bytes: Uint8Array): string {
    if (platform === 0 || platform === 3 || (platform === 2 && encoding === 1)) return new TextDecoder('utf-16be').decode(bytes);
    const mac: Record<number, string> = { 0: 'macintosh', 1: 'shift_jis', 2: 'big5', 3: 'euc-kr', 25: 'gbk', 7: 'x-mac-cyrillic' };
    const label = platform === 1 ? (mac[encoding] ?? 'macintosh') : 'latin1';
    return new TextDecoder(label).decode(bytes);
}

export const name: TableReader = (t, font) => {
    const format = t.u16(0);
    const count = t.u16(2);
    const storage = t.u16(4);
    if (format > 1) font.warnings.push(`Its name table is format ${format}; there are only 0 and 1.`);
    t.need(6, count * 12, 'name records');
    const fields: Field[] = [
        t.f('Format', 0, 2, format, '0, or 1 with language tags for names in languages given by tag.', 'version'),
        t.f('Names', 2, 2, n(count), 'How many name records follow.', 'count'),
        t.f('Strings offset', 4, 2, n(storage), 'Where the names’ text starts, from the table’s start: every record’s offset counts from here.', 'storageOffset'),
    ];
    const records: Field[] = [];
    const texts: Field[] = [];
    const seen = new Set<string>();
    let previous = -1;
    let unsorted = false;
    let outside = 0;
    let odd = 0;
    const shown = font.budget.share(count, 9);
    for (let k = 0; k < count; k++) {
        const r = 6 + k * 12;
        const [platform, encoding, language, id, len, off] = [t.u16(r), t.u16(r + 2), t.u16(r + 4), t.u16(r + 6), t.u16(r + 8), t.u16(r + 10)];
        const order = ((platform * 65536 + encoding) * 65536 + language) * 65536 + id;
        if (order < previous) unsorted = true;
        previous = order;
        const fits = t.has(storage + off, len);
        if (!fits) outside++;
        const utf16 = platform === 0 || platform === 3;
        if (utf16 && len % 2) odd++;
        const text = fits ? nameText(platform, encoding, t.bytes(storage + off, len)) : '';
        if (fits && (platform === 3 || !font.names.has(id)) && !(platform === 3 && encoding === 0 && font.names.has(id))) font.names.set(id, text);
        if (k >= shown) continue;
        const where = `${PLATFORMS[platform] ?? `platform ${platform}`}, ${languageLabel(platform, language)}`;
        records.push({
            ...t.f(nameIdLabel(id), r, 12, fits ? `“${text.length > 80 ? `${text.slice(0, 80)}…` : text}”` : 'past the table’s end', NAME_IDS[id]?.[1], `nameRecord[${k}]`),
            facts: [['Where it’s for', where]],
            children: [
                t.f('Platform', r, 2, PLATFORMS[platform] ?? `not a platform`, 'Which system the name is for: 0 Unicode, 1 Macintosh, 3 Windows.', 'platformID', platform),
                t.f('Encoding', r + 2, 2, encodingLabel(platform, encoding), 'How its text is encoded, for that platform.', 'encodingID', encoding),
                t.f('Language', r + 4, 2, languageLabel(platform, language), platform === 3 ? 'A Windows language ID (LCID).' : 'The language, for that platform.', 'languageID', h(language, 4)),
                t.f('Name ID', r + 6, 2, nameIdLabel(id), 'What the name is: 1 the family, 4 the full name; 256 and up are the font’s own, used by its other tables.', 'nameID', id),
                t.f('Length', r + 8, 2, bytesLabel(len), 'Its text’s length, in bytes.', 'length', len),
                t.f('Offset', r + 10, 2, n(off), 'Where its text is, from the start of the strings.', 'stringOffset', off),
            ],
        });
        // Records may share text: each piece is marked once.
        const key = `${off}:${len}`;
        if (fits && len && !seen.has(key)) {
            seen.add(key);
            texts.push(
                t.f(`${nameIdLabel(id)} (${PLATFORMS[platform] ?? platform})`, storage + off, len, text.length > 20000 ? `${text.slice(0, 20000)}…` : text, utf16 ? 'UTF-16, big-endian.' : undefined)
            );
        }
    }
    if (shown < count) {
        records.push(notBrokenDown(t.at + 6 + shown * 12, (count - shown) * 12, `${n(count - shown)} more records`));
        // The text of the records not broken down: from the first byte none of the shown ones mark, to the last any record has.
        let last = 0;
        for (let k = 0; k < count; k++) {
            const r = 6 + k * 12;
            if (t.has(storage + t.u16(r + 10), t.u16(r + 8))) last = Math.max(last, storage + t.u16(r + 10) + t.u16(r + 8));
        }
        const covered = Math.max(storage, maxOf(texts.map((f) => f.offset + f.length - t.at)));
        if (last > covered) texts.push(notBrokenDown(t.at + covered, last - covered, 'the other records’ text'));
    }
    fields.push({ ...t.f('Name records', 6, count * 12, plural(count, 'record'), undefined, 'nameRecord'), children: records });
    let end = 6 + count * 12;
    if (format === 1 && t.has(end, 2)) {
        const tags = t.u16(end);
        t.need(end + 2, tags * 4, 'language tag records');
        const tagFields: Field[] = [];
        for (let k = 0; k < tags; k++) {
            const r = end + 2 + k * 4;
            const len = t.u16(r);
            const off = t.u16(r + 2);
            const tag = t.has(storage + off, len) ? new TextDecoder('utf-16be').decode(t.bytes(storage + off, len)) : '';
            tagFields.push({
                ...t.f(`Language ${0x8000 + k}`, r, 4, `“${tag}”`, 'A language tag (IETF BCP 47), for names whose language ID is this number.', `langTagRecord[${k}]`),
                children: [t.f('Length', r, 2, bytesLabel(len), undefined, 'length', len), t.f('Offset', r + 2, 2, n(off), undefined, 'langTagOffset', off)],
            });
            if (tag && !seen.has(`${off}:${len}`)) texts.push(t.f(`Language tag ${0x8000 + k}`, storage + off, len, tag, 'UTF-16, big-endian.'));
        }
        fields.push(t.f('Language tags', end, 2, n(tags), 'How many language tag records follow.', 'langTagCount'));
        fields.push({ ...t.f('Language tag records', end + 2, tags * 4, plural(tags, 'record'), undefined, 'langTagRecord'), children: tagFields });
        end += 2 + tags * 4;
    }
    if (storage < end) font.warnings.push(`Its name table’s strings start at byte ${n(storage)}, inside its own records (which end at ${n(end)}).`);
    if (texts.length) {
        const last = maxOf(texts.map((f) => f.offset + f.length));
        fields.push({ ...t.f('Strings', storage, last - t.at - storage, plural(texts.length, 'string')), children: texts.sort((a, b) => a.offset - b.offset) });
    }
    if (unsorted) font.warnings.push('Its name records aren’t sorted by platform, encoding, language and name ID, as OpenType requires: a program searching them may not find a name.');
    if (outside) font.warnings.push(`${plural(outside, 'name')} in the name table ${outside === 1 ? 'runs' : 'run'} past the table’s end.`);
    if (odd) font.warnings.push(`${plural(odd, 'name')} in UTF-16 ${odd === 1 ? 'has' : 'have'} an odd number of bytes: the last byte is half a character.`);
    const family = font.names.get(16) || font.names.get(1);
    return { value: family ? `“${family}”, ${plural(count, 'name')}` : plural(count, 'name'), fields };
};

/** hmtx and vmtx: an advance and side bearing for the first glyphs, then only side bearings. */
function metrics(t: Table, font: Font, vertical: boolean) {
    const long = vertical ? font.vMetrics : font.hMetrics;
    const [rec, adv, bearing, rest] = vertical ? ['vMetrics', 'advanceHeight', 'topSideBearing', 'topSideBearings'] : ['hMetrics', 'advanceWidth', 'lsb', 'leftSideBearings'];
    if (long > font.glyphCount) font.warnings.push(`Its ${vertical ? 'vhea' : 'hhea'} table gives ${plural(long, 'glyph')} their own advance, but there are only ${n(font.glyphCount)}.`);
    if (long === 0 && font.glyphCount) font.warnings.push(`Its ${vertical ? 'vhea' : 'hhea'} table gives no glyph an advance: there must be at least one.`);
    const shortCount = Math.max(0, font.glyphCount - long);
    const size = long * 4 + shortCount * 2;
    if (t.size < size) font.warnings.push(`Its ${t.tag} table is ${bytesLabel(t.size)}, too short for the ${plural(font.glyphCount, 'glyph')} it should hold (${bytesLabel(size)}).`);
    const longFit = Math.min(long, Math.floor(t.size / 4));
    const shortFit = Math.min(shortCount, Math.floor((t.size - longFit * 4) / 2));
    const fields: Field[] = [];
    const longShown = font.budget.share(longFit, 3);
    const longFields: Field[] = [];
    for (let g = 0; g < longShown; g++) {
        const a = t.u16(g * 4);
        const b = t.i16(g * 4 + 2);
        longFields.push({
            ...t.f(glyphLabel(font, g), g * 4, 4, `${vertical ? 'height' : 'width'} ${n(a)}, ${vertical ? 'top' : 'left'} ${n(b)}`, undefined, `${rec}[${g}]`),
            children: [
                t.f(vertical ? 'Advance height' : 'Advance width', g * 4, 2, units(a), `How far the pen moves ${vertical ? 'down' : 'across'} after the glyph.`, adv),
                t.f(
                    vertical ? 'Top side bearing' : 'Left side bearing',
                    g * 4 + 2,
                    2,
                    units(b),
                    vertical ? 'From the top of the line to the top of the glyph.' : 'From where the pen is to the glyph’s left edge.',
                    bearing
                ),
            ],
        });
    }
    if (longShown < longFit) longFields.push(notBrokenDown(t.at + longShown * 4, (longFit - longShown) * 4, `${n(longFit - longShown)} more`));
    fields.push({
        ...t.f(
            vertical ? 'Long vertical metrics' : 'Long horizontal metrics',
            0,
            longFit * 4,
            plural(longFit, 'glyph'),
            `Each glyph’s advance and side bearing, for the first ${n(long)} (the ${vertical ? 'vhea' : 'hhea'} table says how many).`,
            rec
        ),
        children: longFields,
    });
    if (shortFit) {
        const shortShown = font.budget.share(shortFit, 1);
        const shortFields: Field[] = [];
        for (let k = 0; k < shortShown; k++) shortFields.push(t.f(glyphLabel(font, long + k), longFit * 4 + k * 2, 2, units(t.i16(longFit * 4 + k * 2)), undefined, `${rest}[${k}]`));
        if (shortShown < shortFit) shortFields.push(notBrokenDown(t.at + longFit * 4 + shortShown * 2, (shortFit - shortShown) * 2, `${n(shortFit - shortShown)} more`));
        fields.push({
            ...t.f(
                vertical ? 'Top side bearings' : 'Left side bearings',
                longFit * 4,
                shortFit * 2,
                plural(shortFit, 'glyph'),
                'The side bearings of the glyphs after those: they all advance as far as the last one above.',
                rest
            ),
            children: shortFields,
        });
    }
    return { value: `${plural(long, 'advance')}, ${plural(shortCount, 'bearing')} more`, fields };
}

export const hmtx: TableReader = (t, font) => metrics(t, font, false);
export const vmtx: TableReader = (t, font) => metrics(t, font, true);

export const loca: TableReader = (t, font) => {
    const long = font.indexToLocFormat === 1;
    const size = long ? 4 : 2;
    const count = font.glyphCount + 1;
    if (t.size < count * size)
        font.warnings.push(`Its loca table is ${bytesLabel(t.size)}, too short for the ${n(count)} offsets ${plural(font.glyphCount, 'glyph')} need (${bytesLabel(count * size)}).`);
    const fit = Math.min(count, Math.floor(t.size / size));
    const offsets: number[] = [];
    for (let k = 0; k < fit; k++) offsets.push(long ? t.u32(k * 4) : t.u16(k * 2) * 2);
    font.loca = offsets;
    let backwards = 0;
    for (let k = 1; k < fit; k++) if (offsets[k] < offsets[k - 1]) backwards++;
    if (backwards) font.warnings.push(`${plural(backwards, 'offset')} in the loca table ${backwards === 1 ? 'goes' : 'go'} backwards: each glyph must start where the one before it does or after.`);
    const shown = font.budget.share(fit, 1);
    const children: Field[] = [];
    for (let k = 0; k < shown; k++) {
        const len = k + 1 < fit ? offsets[k + 1] - offsets[k] : 0;
        children.push(
            t.f(
                k < font.glyphCount ? glyphLabel(font, k) : 'End of the last glyph',
                k * size,
                size,
                k < font.glyphCount ? `byte ${n(offsets[k])}${len === 0 ? ' (empty)' : `, ${bytesLabel(len)}`}` : `byte ${n(offsets[k])}`,
                undefined,
                `offsets[${k}]`,
                long ? offsets[k] : offsets[k] / 2
            )
        );
    }
    if (shown < fit) children.push(notBrokenDown(t.at + shown * size, (fit - shown) * size, `${n(fit - shown)} more`));
    return {
        value: `${plural(fit, 'offset')}, ${long ? '32-bit' : '16-bit'}`,
        fields: [
            {
                ...t.f(
                    'Offsets',
                    0,
                    fit * size,
                    plural(fit, 'offset'),
                    `Where each glyph starts in the glyf table, and one more for where the last one ends: a glyph is empty when the next starts where it does.${long ? '' : ' Stored halved, as head’s location format says.'}`,
                    'offsets'
                ),
                children,
            },
        ],
    };
};
