import { Bytes, bytesLabel, field } from '../../core/bytes';
import { type Budget, h, n, notBrokenDown, plural, textOf } from '../../core/field-reader';
import type { DocumentStyle, Field } from '../../core/types';
import { flagsField, type Flag } from '../pe-fields';
import { HelpReader } from './values';

/**
 * Windows Help's |FONT file: how many face names and font descriptors, where each list is, then the face names, each
 * the same length, and the descriptors. Windows 3.1's and 95's compilers write 11-byte descriptors (attributes, the
 * size in half points, a family, the face's number, a text color and an unused background color), and measure
 * paragraphs in half points; MediaView's, with face names starting at 12 or more, write 42-byte ones, with styles, and
 * measure in twips. A color of 1, 1, 0 is no color: the window's own. As helpdeco's helpfile.txt describes it, and
 * helpdeco's source (GPL 2 or later, facts only) for the 1, 1, 0.
 */

export interface HelpFonts {
    styles: DocumentStyle[];
    /** Points to a unit of the topics' paragraph metrics: half points, or twips. */
    unit: number;
    fields: Field[];
    problems: string[];
}

const FAMILIES: Record<number, DocumentStyle['family']> = { 1: 'monospace', 2: 'serif', 3: 'sans-serif', 4: 'cursive', 5: 'fantasy' };
const FAMILY_NAMES: Record<number, string> = { 1: 'modern (fixed pitch)', 2: 'roman (serif)', 3: 'swiss (sans serif)', 4: 'script', 5: 'decorative' };
/** Windows' LOGFONT families, in a descriptor's high four bits. */
const LOGFONT_FAMILIES: Record<number, DocumentStyle['family']> = { 1: 'serif', 2: 'sans-serif', 3: 'monospace', 4: 'cursive', 5: 'fantasy' };

/** Where each thing is in MediaView's 42-byte descriptors: italic, underline, strikeout and double underline in a row. */
const MEDIAVIEW = {
    new: { face: 1, color: 3, height: 14, weight: 30, italic: 34, family: 41 },
    mvb: { face: 0, color: 6, height: 12, weight: 28, italic: 32, family: 39 },
};

const hex = (r: number, g: number, b: number) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
/** A color, or undefined for 1, 1, 0: the window's own. */
const colorAt = (data: Uint8Array, p: number) => (data[p] === 1 && data[p + 1] === 1 && data[p + 2] === 0 ? undefined : hex(data[p], data[p + 1], data[p + 2]));

/** An old descriptor's attributes. */
const ATTRIBUTES: Flag[] = [
    [0x01, 'Bold', 'Bold', 'Heavier letters.'],
    [0x02, 'Italic', 'Italic', 'Slanted letters.'],
    [0x04, 'Underlined', 'Underline', 'A line under the text.'],
    [0x08, 'Struck out', 'StrikeOut', 'A line through the text.'],
    [0x10, 'Double underlined', 'DoubleUnderline', 'Two lines under the text.'],
    [0x20, 'Small capitals', 'SmallCaps', 'Small letters drawn as smaller capitals.'],
];
const LOGFONT_NAMES = ['any', 'roman (serif)', 'swiss (sans serif)', 'modern (fixed pitch)', 'script', 'decorative'];
const PITCHES = ['any pitch', 'fixed pitch', 'variable pitch'];
const OWN = 'Red, green and blue. 1, 1, 0 says none: the text is in the window’s own color.';

export function readFonts(data: Uint8Array, at: number, end: number, budget: Budget): HelpFonts {
    const b = new Bytes(data);
    const problems: string[] = [];
    const styles: DocumentStyle[] = [];
    if (at + 8 > end) return { styles, unit: 0.5, fields: [], problems: ['Its |FONT file is too short for its header.'] };
    const faceCount = b.u16(at);
    const count = b.u16(at + 2);
    const facesAt = b.u16(at + 4);
    const descriptorsAt = b.u16(at + 6);
    const kind = facesAt >= 16 ? 'mvb' : facesAt >= 12 ? 'new' : 'old';
    const size = kind === 'old' ? 11 : 42;
    const unit = kind === 'old' ? 0.5 : 0.05;
    const r = new HelpReader(data, at);
    const from = 'Counted from the start of this file.';
    r.group(
        'Header',
        'FONTHEADER',
        () => {
            r.u16('Face names', 'NumFacenames', { note: 'How many typefaces are named.' });
            r.u16('Fonts', 'NumDescriptors', { note: 'How many fonts there are: a typeface at a size, in a style and a color.' });
            r.u16('Face names at', 'FacenamesOffset', { note: `${from} It also says which layout the fonts have: 12 or more is MediaView’s, longer, and measured in twips rather than half points.` });
            r.u16('Fonts at', 'DescriptorsOffset', { note: from });
            if (facesAt >= 12 && at + 12 <= end) {
                r.u16('Styles', 'NumStyles', { note: 'How many named character styles there are.' });
                r.u16('Styles at', 'StyleOffset', { note: from });
            }
            if (facesAt >= 16 && at + 16 <= end) {
                r.u16('Character maps', 'NumCharMapTables', { note: 'How many tables there are that turn the text’s characters into a font’s.' });
                r.u16('Character maps at', 'CharMapTableOffset', { note: from });
            }
        },
        undefined
    );
    const fields = r.fields;

    // The face names: as many as it says, sharing the space before the descriptors evenly.
    const faces: string[] = [];
    const nameSize = faceCount ? Math.floor((descriptorsAt - facesAt) / faceCount) : 0;
    if (faceCount && (nameSize < 1 || at + facesAt + faceCount * nameSize > end)) problems.push(`Its |FONT file’s ${faceCount} face names don’t fit where it says they are.`);
    else if (faceCount) {
        const f = new HelpReader(data, at + facesAt);
        for (let i = 0; i < faceCount; i++) {
            const name = textOf(data.subarray(f.at, f.at + nameSize)).replace(/\0.*$/s, '');
            // A multimedia file's face name has its character map's number after a comma.
            faces.push(name.replace(/,.*$/, ''));
            f.fixed(`Face ${i}`, `FaceName[${i}]`, nameSize);
        }
        fields.push({
            ...field(
                'Face names',
                at + facesAt,
                faceCount * nameSize,
                faces.join(', '),
                `The typefaces the fonts are in, by Windows’ names for them, ${bytesLabel(nameSize)} to each. A name that fills its bytes has no 0 after it.`,
                'FaceName[]'
            ),
            children: f.fields,
        });
    }

    // The fonts the topics pick by number.
    const descriptorsEnd = at + descriptorsAt + count * size;
    if (descriptorsEnd > end) problems.push(`Its |FONT file says it has ${count} fonts, more than fit in it: those past its end aren’t read.`);
    const children: Field[] = [];
    let i = 0;
    const faceShown = (v: number) => faces[v] ?? `${v}, which it doesn’t have`;
    for (; i < count && at + descriptorsAt + (i + 1) * size <= end; i++) {
        const p = at + descriptorsAt + i * size;
        const d = new HelpReader(data, p, 0, !budget.open);
        let s: DocumentStyle;
        let face: number;
        if (kind === 'old') {
            const a = data[p];
            face = b.u16(p + 3);
            s = {
                face: faces[face],
                family: FAMILIES[data[p + 2]],
                size: data[p + 1] ? data[p + 1] / 2 : undefined,
                bold: !!(a & 1),
                italic: !!(a & 2),
                underline: a & 0x10 ? 'double' : a & 4 ? 'single' : undefined,
                strike: !!(a & 8),
                color: colorAt(data, p + 5),
            };
            d.push(flagsField('Attributes', p, 1, a, ATTRIBUTES, 'How the letters are drawn.', 'Attributes'));
            d.at++;
            d.u8('Size', 'HalfPoints', { show: (v) => `${v / 2} points`, note: 'In half points.' });
            d.u8('Family', 'FontFamily', { show: (v) => FAMILY_NAMES[v] ?? v, note: 'What kind of typeface it is, to pick one like it where it isn’t installed.' });
            d.u16('Face', 'FacenameIndex', { show: faceShown, note: 'Its typeface’s place in the face names, counting from 0.' });
            ownColor(d, 'Color', 'FGRGB', OWN);
            ownColor(d, 'Background', 'BGRGB', 'Not used.');
        } else {
            // MediaView's two kinds hold the same things in different places; its height is in points, negative.
            const o = MEDIAVIEW[kind];
            face = b.u16(p + o.face);
            const height = b.i32(p + o.height);
            s = {
                face: faces[face],
                family: LOGFONT_FAMILIES[data[p + o.family] >> 4],
                size: height ? Math.abs(height) : undefined,
                bold: b.i16(p + o.weight) > 500,
                italic: !!data[p + o.italic],
                underline: data[p + o.italic + 3] ? 'double' : data[p + o.italic + 1] ? 'single' : undefined,
                strike: !!data[p + o.italic + 2],
                color: colorAt(data, p + o.color),
            };
            mediaViewFont(d, kind, faceShown);
        }
        if (!d.quiet) {
            const f: Field = { ...field(`Font ${n(i)}`, p, size, describe(s), `Topics call it font ${n(i)}: its place in this list, counting from 0.`, `FontDescriptor[${i}]`), children: d.fields };
            children.push(f);
            budget.take(f);
        }
        if (s.face === undefined && faceCount) problems.push(`Font ${i} of its |FONT file names face ${face}, which it doesn’t have.`);
        styles.push(s);
    }
    if (i) {
        if (children.length < i) children.push(notBrokenDown(at + descriptorsAt + children.length * size, (i - children.length) * size, plural(i - children.length, 'more font')));
        fields.push({ ...field('Fonts', at + descriptorsAt, i * size, n(i), 'Each font the topics’ text is in.', 'FontDescriptor[]'), children });
    }

    // MediaView's named styles, each a font and 100 bytes more, and the names of its character maps.
    if (kind !== 'old') {
        const STYLE = 4 + 42 + 35 + 65;
        const [styleCount, stylesAt] = [b.u16(at + 8), b.u16(at + 10)];
        for (let k = 0; k < styleCount && stylesAt >= 12 && at + stylesAt + (k + 1) * STYLE <= end && budget.open; k++) {
            const d = new HelpReader(data, at + stylesAt + k * STYLE);
            const g = d.group(`Style ${n(k)}`, `Style[${k}]`, () => {
                d.u16('Number', 'StyleNum', { note: 'What fonts call it: a font’s style number less 1 is its place in this list.' });
                d.u16('Based on', 'BasedOnStyleNum', { show: (v) => v || 'none', note: 'The style this one starts from.' });
                d.group('Font', 'Font', () => mediaViewFont(d, kind, faceShown));
                d.bytes('Not known', 'unknown', 35);
                return d.fixed('Name', 'StyleName', 65);
            });
            fields.push(g!);
            budget.take(g!);
        }
        const [mapCount, mapsAt] = [b.u16(at + 12), b.u16(at + 14)];
        for (let k = 0; kind === 'mvb' && k < mapCount && mapsAt >= 16 && at + mapsAt + (k + 1) * 32 <= end && budget.open; k++) {
            const d = new HelpReader(data, at + mapsAt + k * 32);
            d.fixed(`Character map ${n(k)}`, `CharMapTableName[${k}]`, 32, 'The internal file with the table, and after a comma its number, which face names use.');
            fields.push(...d.fields);
            budget.take(...d.fields);
        }
    }
    return { styles, unit, fields, problems };
}

/** A color, or for 1, 1, 0 the window's own. */
function ownColor(d: HelpReader, name: string, term: string, note?: string): void {
    const own = colorAt(d.data, d.at) === undefined;
    d.color(name, term, note, 3);
    if (own && !d.quiet) d.fields.at(-1)!.value = 'the window’s own';
}

/** One of MediaView's 42-byte font descriptors, its two kinds as helpfile.txt has them (newfont, mvbfont). */
function mediaViewFont(d: HelpReader, kind: 'new' | 'mvb', face: (v: number) => string): void {
    const mvb = kind === 'mvb';
    const yes = { show: (v: number) => (v ? 'Yes' : 'No') };
    if (!mvb) d.bytes('Not known', 'unknown1', 1);
    d.u16('Face', 'FacenameIndex', { show: face, note: 'Its typeface’s place in the face names, counting from 0.' });
    if (mvb) {
        // helpfile.txt has the style's number here and 2 unknown bytes; helpdeco's source, later, the spacing and then the style.
        d.i16('Letter spacing', 'expndtw', {
            show: (v) => (v ? `${v} twips` : 'as usual'),
            note: 'Space added between letters, in twips (twentieths of a point). Named as helpdeco’s source names it.',
        });
        d.u16('Style', 'style', { show: (v) => v || 'none', note: 'The named style it’s from: its place in the styles, counting from 1.' });
    }
    ownColor(d, 'Color', 'FGRGB', OWN);
    ownColor(d, 'Background', 'BGRGB');
    if (!mvb) d.bytes('Not known', 'unknown5 to unknown9', 5);
    d.i32('Height', 'Height', { show: (v) => `${Math.abs(v)} points`, note: 'Negative, as Windows writes the height of letters rather than of lines.' });
    d.bytes('Mostly zeros', 'mostlyzero', 12);
    d.i16('Weight', 'Weight', { show: (v) => (v > 500 ? `${v}: bold` : v), note: 'How heavy the letters are: 400 for regular, 700 for bold.' });
    d.bytes('Not known', 'unknown10, unknown11', 2);
    d.u8('Italic', 'Italic', yes);
    d.u8('Underlined', 'Underline', yes);
    d.u8('Struck out', 'StrikeOut', yes);
    d.u8('Double underlined', 'DoubleUnderline', yes);
    d.u8('Small capitals', 'SmallCaps', yes);
    d.bytes('Not known', 'unknown17, unknown18', 2);
    d.u8('Pitch and family', 'PitchAndFamily', {
        show: (v) => `${LOGFONT_NAMES[v >> 4] ?? h(v, 2)}, ${PITCHES[v & 3] ?? 'pitch 3'}`,
        note: 'As in Windows’ LOGFONT: the family in the high four bits, the pitch in the low two.',
    });
    if (mvb) {
        d.bytes('Not known', 'unknown20', 1);
        d.push(
            field(
                'Raised',
                d.at,
                1,
                d.data[d.at] ? `by ${(d.data[d.at] << 24) >> 24}` : 'No',
                'How far above the line the text is, or below it when negative: superscript and subscript. Named as helpdeco’s source names it.',
                'up'
            )
        );
        d.at++;
    }
}

/** A style in words: "Arial, 10 points, bold, #008000". */
export function describe(s: DocumentStyle): string {
    return [s.face ?? 'no face', s.size ? `${s.size} points` : '', s.bold && 'bold', s.italic && 'italic', s.underline && `${s.underline} underline`, s.strike && 'struck out', s.color]
        .filter(Boolean)
        .join(', ');
}
