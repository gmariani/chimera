import { bytesLabel, field } from '../../core/bytes';
import { bitsOf, FieldReader, h, n, plural, type BitPart } from '../../core/field-reader';
import type { Field } from '../../core/types';
import { decoder } from '../cfb/properties';
import { CHARSETS } from '../charsets';
import { dibColors, dibHeader, dibMasks } from '../dib';
import { familyOf, type Font } from './gdi';
import { BRUSHES, CHARSET_NAMES, FAMILIES, HATCHES, OUT_PRECISION, PEN_LINES, PITCHES, QUALITY } from './names';

/** The parts WMF's and EMF's records share, as fields: points, boxes, fonts, bitmaps, the bits of styles and options. */

/** Points of one list that get a field each, at most. */
const POINTS_LISTED = 1_000;

/** `count` points, 16 or 32 bits to a coordinate, as x, y, x, y…; as many as there's room for before `end`. */
export function pointList(r: FieldReader, count: number, size: 2 | 4, end: number, name = 'Points', term = 'aPoints'): number[] {
    const room = Math.max(0, Math.floor((end - r.at) / (size * 2)));
    const most = Math.min(count, room);
    const read = (p: number) => (size === 2 ? r.i16At(p) : r.i32At(p));
    const out: number[] = Array.from({ length: most * 2 });
    for (let i = 0; i < out.length; i++) out[i] = read(r.at + i * size);
    if (most && !r.quiet) {
        const listed = Math.min(most, POINTS_LISTED);
        const at = r.at + r.shift;
        const children: Field[] = [];
        for (let i = 0; i < listed; i++) {
            const text = `${n(out[i * 2])}, ${n(out[i * 2 + 1])}`;
            children.push(field(`Point ${i + 1}`, at + i * size * 2, size * 2, text, undefined, size === 2 ? 'PointS' : 'PointL', `${out[i * 2]} ${out[i * 2 + 1]}`));
        }
        if (most > listed) children.push(field('More points', at + listed * size * 2, (most - listed) * size * 2, n(most - listed), 'Not listed one by one.'));
        r.push({ ...field(name, at, most * size * 2, plural(most, 'point'), `Each is x, then y, ${size * 8} bits each.`, term), children });
    }
    r.at += most * size * 2;
    return out;
}

/** The boxes of a region or the like, as numbers in a list. */
export function boxText(b: number[]): string {
    return `${n(b[0])}, ${n(b[1])} to ${n(b[2])}, ${n(b[3])}`;
}

/** A RectL: left, top, right, bottom, 32 bits each. */
export function rectL(r: FieldReader, name: string, term: string | undefined, note?: string): [number, number, number, number] {
    const v = [0, 4, 8, 12].map((o) => r.i32At(r.at + o)) as [number, number, number, number];
    r.group(
        name,
        term,
        () => {
            r.i32('Left', 'Left');
            r.i32('Top', 'Top');
            r.i32('Right', 'Right');
            r.i32('Bottom', 'Bottom');
            return boxText(v);
        },
        note
    );
    return v;
}

export function pointL(r: FieldReader, name: string, term: string | undefined, note?: string, size = false): [number, number] {
    const v: [number, number] = [r.i32At(r.at), r.i32At(r.at + 4)];
    r.group(
        name,
        term,
        () => {
            r.i32(size ? 'Width' : 'X', size ? 'cx' : 'x');
            r.i32(size ? 'Height' : 'Y', size ? 'cy' : 'y');
            return size ? `${n(v[0])} × ${n(v[1])}` : `${n(v[0])}, ${n(v[1])}`;
        },
        note
    );
    return v;
}

const TEXT_ALIGN_PARTS: BitPart[] = [
    [0, 1, 'Moves on', 'TA_UPDATECP', 'Text starts at the current position and leaves it at its end, instead of being placed by its record.'],
    [1, 2, 'Across', undefined, 'Which part of the text is at its point.', { 0: 'Left', 1: 'Right', 3: 'Center' }],
    [3, 2, 'Down', undefined, 'Which height of the text is at its point.', { 0: 'Top', 1: 'Bottom', 3: 'Baseline (where the letters stand)' }],
    [8, 1, 'Right to left', 'TA_RTLREADING'],
];
/** How text is placed by its point: the TA_ flags. */
export function textAlign(r: FieldReader, size: 2 | 4): number {
    return r.bits(
        'Alignment',
        'TextAlignmentMode',
        size,
        TEXT_ALIGN_PARTS,
        'Which part of a piece of text goes at the point its record gives.',
        (v) => `${{ 0: 'Left', 1: 'Right', 3: 'Center' }[bitsOf(v, 1, 2)] ?? '?'}, ${{ 0: 'top', 1: 'bottom', 3: 'baseline' }[bitsOf(v, 3, 2)] ?? '?'}${v & 1 ? ', from the current position' : ''}`
    );
}

/** What a pen's style bits say, in words. */
export function penStyle(r: FieldReader, size: 2 | 4): number {
    const parts: BitPart[] = [
        [0, 4, 'Line', undefined, 'What kind of line it draws.', PEN_LINES],
        [8, 4, 'Ends', undefined, 'How lines end.', { 0: 'Round', 1: 'Square, past the end', 2: 'Flat' }],
        [12, 4, 'Corners', undefined, 'How lines are joined.', { 0: 'Round', 1: 'Cut off (bevel)', 2: 'Pointed (miter)' }],
    ];
    if (size === 4) parts.push([16, 4, 'Kind', undefined, 'A geometric pen’s width is in the picture’s units; a cosmetic one is always thin, whatever the scale.', { 0: 'Cosmetic', 1: 'Geometric' }]);
    return r.bits('Style', 'PenStyle', size, parts, 'The line, its ends and its corners.', (v) => PEN_LINES[v & 15] ?? `Unknown (${v & 15})`);
}
export const capOf = (style: number) => (['round', 'square', 'butt'] as const)[(style >> 8) & 15] ?? 'round';
export const joinOf = (style: number) => (['round', 'bevel', 'miter'] as const)[(style >> 12) & 15] ?? 'round';

/** A Font Object (WMF) or LogFont (EMF): the same parts, in 16 or 32 bits, its name in bytes or UTF-16. */
export function fontParts(r: FieldReader, wide: boolean, end: number): Font {
    const number = (name: string, term: string, note: string, show?: (v: number) => string) => (wide ? r.i32(name, term, { note, show }) : r.i16(name, term, { note, show }));
    const degrees = (v: number) => (v ? `${(v / 10).toLocaleString('en-US')}°` : 'None');
    const height = number('Height', 'Height', 'How tall its characters are, in the picture’s units. Negative counts the letters alone; positive, the whole cell with the room above them.');
    number('Width', 'Width', 'The average width of its characters; 0 for the font’s own.', (v) => (v ? n(v) : 'The font’s own'));
    const escapement = number('Line’s angle', 'Escapement', 'How far a line of text is turned, counterclockwise, stored in tenths of a degree.', degrees);
    number('Characters’ angle', 'Orientation', 'How far each character is turned, in tenths of a degree. It’s the line’s own angle, usually.', degrees);
    const weight = number('Weight', 'Weight', 'How heavy it is, from 100 to 900: 400 is regular, 700 bold.', (v) => ({ 0: 'Any', 400: '400 (regular)', 700: '700 (bold)' })[v] ?? n(v));
    const italic = r.yes('Italic', 'Italic', 1);
    const underline = r.yes('Underlined', 'Underline', 1);
    const strike = r.yes('Struck out', 'StrikeOut', 1);
    const charset = r.pick('Character set', 'CharSet', 1, CHARSET_NAMES, 'Which characters it has, and so what the bytes of its text stand for.');
    r.pick('Font choice', 'OutPrecision', 1, OUT_PRECISION, 'Which kind of font to pick when the system has several by this name.');
    r.u8('Clipping', 'ClipPrecision', { hex: true, note: 'How characters partly outside the clipping region are cut.' });
    r.pick('Quality', 'Quality', 1, QUALITY, 'How carefully it’s drawn.');
    const pitch = r.bits(
        'Family and pitch',
        'PitchAndFamily',
        1,
        [
            [0, 2, 'Pitch', 'Pitch', 'Whether its characters are all as wide.', PITCHES],
            [4, 4, 'Family', 'Family', 'What it looks like, to pick another when it isn’t there.', FAMILIES],
        ],
        'What kind of font to use when this one isn’t there.',
        (v) => `${FAMILIES[v >> 4] ?? 'Any'}, ${(PITCHES[v & 3] ?? 'any').toLowerCase()}`
    );
    let face: string;
    const note = 'The font’s name.';
    if (wide) face = r.utf16('Font', 'Facename', 32, note).replace(/\0.*$/s, '');
    // In the font's own character set, when that's one for a language: a Japanese font has a Japanese name.
    else face = r.fixed('Font', 'Facename', Math.max(0, Math.min(32, end - r.at)), note, charset > 2 && CHARSETS[charset] ? (b) => decoder(CHARSETS[charset]).decode(b) : undefined);
    // A name starting with @ is the font turned on its side, for vertical text.
    return { kind: 'font', height, escapement, weight, italic, underline, strike, charset, face: face.replace(/^@/, ''), family: familyOf(pitch) };
}
export const fontText = (f: Font) => `${f.face || 'Any font'}, ${n(Math.abs(f.height))} high${f.weight >= 600 ? ', bold' : ''}${f.italic ? ', italic' : ''}`;

export const brushStyle = (r: FieldReader, size: 2 | 4) => r.pick('Kind', 'BrushStyle', size, BRUSHES, 'What it fills shapes with.');
export const hatch = (r: FieldReader, size: 2 | 4, style: number) => {
    if (style === 2) return r.pick('Hatch', 'BrushHatch', size, HATCHES, 'Which way its lines go.');
    return size === 2 ? r.u16('Hatch', 'BrushHatch', { note: 'Unused: only a hatched brush has one.' }) : r.u32('Hatch', 'BrushHatch', { note: 'Unused: only a hatched brush has one.' });
};

/** How many colors a DIB's color table has, for its depth and what its header says it uses. */
export function dibColorCount(r: FieldReader, at: number): number {
    const size = r.u32At(at);
    const core = size === 12;
    const bits = core ? r.u16At(at + 10) : r.u16At(at + 14);
    const used = core ? 0 : r.u32At(at + 32);
    return bits > 8 ? used : used && used <= 1 << bits ? used : 1 << bits;
}

/** A DIB's header, masks and colors as fields, from r.at to `end` at most. Returns where they end. */
export function dibTop(r: FieldReader, end: number, usage: number): number {
    const at = r.at;
    const size = r.u32At(at);
    if (end - at < 12) {
        r.bytes('Bitmap header', undefined, end - at, 'Cut short.');
        return r.at;
    }
    const header = dibHeader(r.data, at, end);
    r.push(header);
    r.at += header.length;
    if (header.length < 12) return r.at;
    const masks = dibMasks(r.data, at, end);
    if (masks && masks.offset + masks.length <= end) {
        r.push(masks);
        r.at += masks.length;
    }
    const core = size === 12;
    const each = usage === 1 ? 2 : core ? 3 : 4;
    const count = usage === 2 ? 0 : Math.min(dibColorCount(r, at), Math.max(0, Math.floor((end - r.at) / each)));
    if (!count) return r.at;
    if (usage === 1) r.bytes('Color table', 'Colors', count * 2, 'Numbers into the palette in use, 16 bits each, where a bitmap’s colors would be.');
    else {
        if (!r.quiet) r.push(dibColors(r.data, r.at, count, core));
        r.at += count * each;
    }
    return r.at;
}

/** What a DIB in a record is, in a few words. */
export function dibText(r: FieldReader, at: number): string {
    const core = r.u32At(at) === 12;
    const w = core ? r.u16At(at + 4) : r.i32At(at + 4);
    const hgt = core ? r.u16At(at + 6) : r.i32At(at + 8);
    const bits = core ? r.u16At(at + 10) : r.u16At(at + 14);
    return `${n(Math.abs(w))} × ${n(Math.abs(hgt))}, ${plural(bits, 'bit')} per pixel`;
}

/** A field for bytes nothing explains, up to `end`. */
export function restOf(r: FieldReader, end: number, name = 'Extra bytes', note = 'Bytes past what this record needs. Nothing reads them.'): void {
    if (r.at < end) r.push(field(name, r.at + r.shift, end - r.at, bytesLabel(end - r.at), note));
    r.at = Math.max(r.at, end);
}
export const hexText = (v: number) => h(v, 8);
