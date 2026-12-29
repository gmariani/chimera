import { hex } from '../../core/bytes';
import { type BitPart, FieldReader, h, n, plural } from '../../core/field-reader';
import type { Deck } from './ppt-deck';
import { ALIGNMENT, FONT_ALIGNMENT, NUMBERING, SCHEME_COLORS, TAB_KINDS, TEXT_DIRECTION } from './ppt-names';
import { language } from './word-fib';

/**
 * How text looks in a PowerPoint presentation ([MS-PPT] 2.9): runs of paragraphs and characters, each a number of
 * characters and the formatting they have where it isn't as their level of the master has it. Each formatting starts with
 * a mask, whose bits say which values follow it; the values are in an order of their own.
 */

/** Lengths on a slide are in master units: 576 to the inch. */
const UNITS = 576;
export const inches = (v: number) => `${(v / UNITS).toLocaleString('en-US', { maximumFractionDigits: 3 })} in`;

/** The bits of a mask that are set, only: a list of all that aren't there would hide what is. */
const setBits = (parts: BitPart[], v: number) => parts.filter(([shift, width]) => (v >>> shift) & (2 ** width - 1));

const CHARACTER_MASK: BitPart[] = [
    [0, 1, 'Bold', 'bold', 'The style says whether it’s bold.'],
    [1, 1, 'Italic', 'italic', 'The style says whether it’s italic.'],
    [2, 1, 'Underlined', 'underline', 'The style says whether it’s underlined.'],
    [4, 1, 'Shadow', 'shadow', 'The style says whether it has a shadow.'],
    [5, 1, 'From a double-byte keyboard', 'fehint', 'The style says whether it was typed as East Asian text.'],
    [7, 1, 'Kumimoji', 'kumi', 'The style says whether vertical text has upright groups.'],
    [9, 1, 'Embossed', 'emboss', 'The style says whether it’s embossed.'],
    [10, 4, 'Has a style', 'fHasStyle', 'Other bits of the style count.'],
    [16, 1, 'Font', 'typeface', 'A font follows.'],
    [17, 1, 'Size', 'size', 'A size follows.'],
    [18, 1, 'Color', 'color', 'A color follows.'],
    [19, 1, 'Raised or lowered', 'position', 'A distance from the baseline follows.'],
    [20, 1, 'More formatting', 'pp10ext', 'It has more formatting, that PowerPoint 2002 added.'],
    [21, 1, 'East Asian font', 'oldEATypeface', 'A font for East Asian text follows.'],
    [22, 1, 'Latin font', 'ansiTypeface', 'A font for Latin text follows.'],
    [23, 1, 'Symbol font', 'symbolTypeface', 'A font for symbols follows.'],
    [24, 1, 'East Asian font (2002)', 'newEATypeface', 'A font for East Asian text follows.'],
    [25, 1, 'Complex script font', 'csTypeface', 'A font for scripts such as Arabic and Thai follows.'],
    [26, 1, 'More text properties', 'pp11ext', 'It has more properties, that PowerPoint 2003 added.'],
];
const CHARACTER_STYLE: BitPart[] = [
    [0, 1, 'Bold', 'bold', 'The letters are thicker.'],
    [1, 1, 'Italic', 'italic', 'The letters slant.'],
    [2, 1, 'Underlined', 'underline', 'A line runs under the text.'],
    [4, 1, 'Shadow', 'shadow', 'The text casts a shadow.'],
    [5, 1, 'From a double-byte keyboard', 'fehint', 'It was typed as East Asian text.'],
    [7, 1, 'Kumimoji', 'kumi', 'In vertical text, short groups stand upright.'],
    [9, 1, 'Embossed', 'emboss', 'The text looks raised.'],
    [10, 4, 'More text properties', 'pp9rt', 'Which of the additional properties in the shape’s tags goes with this run, by its place.', n],
];
const PARAGRAPH_MASK: BitPart[] = [
    [0, 1, 'Bullet, or none', 'hasBullet', 'The flags say whether it has a bullet.'],
    [1, 1, 'Bullet’s font, or none', 'bulletHasFont', 'The flags say whether the bullet has a font of its own.'],
    [2, 1, 'Bullet’s color, or none', 'bulletHasColor', 'The flags say whether the bullet has a color of its own.'],
    [3, 1, 'Bullet’s size, or none', 'bulletHasSize', 'The flags say whether the bullet has a size of its own.'],
    [4, 1, 'Bullet’s font', 'bulletFont', 'The bullet’s font follows.'],
    [5, 1, 'Bullet’s color', 'bulletColor', 'The bullet’s color follows.'],
    [6, 1, 'Bullet’s size', 'bulletSize', 'The bullet’s size follows.'],
    [7, 1, 'Bullet’s character', 'bulletChar', 'The character that’s the bullet follows.'],
    [8, 1, 'Left margin', 'leftMargin', 'A left margin follows.'],
    [10, 1, 'First line’s indent', 'indent', 'An indent for the first line follows.'],
    [11, 1, 'Alignment', 'align', 'An alignment follows.'],
    [12, 1, 'Line spacing', 'lineSpacing', 'The space between lines follows.'],
    [13, 1, 'Space before', 'spaceBefore', 'The space above the paragraph follows.'],
    [14, 1, 'Space after', 'spaceAfter', 'The space below the paragraph follows.'],
    [15, 1, 'Tab size', 'defaultTabSize', 'The usual distance between tab stops follows.'],
    [16, 1, 'Font alignment', 'fontAlign', 'How letters of different sizes line up follows.'],
    [17, 1, 'Line breaks', 'charWrap', 'The wrapping says whether East Asian rules for line breaks hold.'],
    [18, 1, 'Whole words', 'wordWrap', 'The wrapping says whether lines break only between words.'],
    [19, 1, 'Hanging punctuation', 'overflow', 'The wrapping says whether punctuation can hang past the edge.'],
    [20, 1, 'Tab stops', 'tabStops', 'A list of tab stops follows.'],
    [21, 1, 'Direction', 'textDirection', 'A reading direction follows.'],
    [23, 1, 'Picture bullet', 'bulletBlip', 'Which picture is the bullet follows.'],
    [24, 1, 'Numbering', 'bulletScheme', 'How the paragraphs are numbered follows.'],
    [25, 1, 'Numbered, or not', 'bulletHasScheme', 'Whether the paragraphs are numbered follows.'],
];
const BULLET_FLAGS: BitPart[] = [
    [0, 1, 'Has a bullet', 'fHasBullet', 'The paragraph has a bullet.'],
    [1, 1, 'Own font', 'fBulletHasFont', 'The bullet has a font of its own, not the text’s.'],
    [2, 1, 'Own color', 'fBulletHasColor', 'The bullet has a color of its own, not the text’s.'],
    [3, 1, 'Own size', 'fBulletHasSize', 'The bullet has a size of its own, not the text’s.'],
];
const WRAP_FLAGS: BitPart[] = [
    [0, 1, 'East Asian line breaks', 'charWrap', 'Lines break by the rules for East Asian text.'],
    [1, 1, 'Whole words', 'wordWrap', 'Lines break only between words.'],
    [2, 1, 'Hanging punctuation', 'overflow', 'Punctuation can hang past the edge.'],
];
const PROPERTY_MASK: BitPart[] = [
    [0, 1, 'Spelling', 'spell', 'The spelling checker’s findings follow.'],
    [1, 1, 'Language', 'lang', 'A language follows.'],
    [2, 1, 'Second language', 'altLang', 'A second language follows.'],
    [5, 1, 'More formatting', 'fPp10ext', 'A number for more formatting follows.'],
    [6, 1, 'Both directions', 'fBidi', 'Whether it has text in both directions follows.'],
    [9, 1, 'Smart tags', 'smartTag', 'A list of smart tags follows.'],
];
const SPELLING: BitPart[] = [
    [0, 1, 'Misspelled', 'error', 'The checker found a mistake.'],
    [1, 1, 'To check again', 'clean', 'It has to be checked again.'],
    [2, 1, 'Grammar', 'grammar', 'The checker found a grammar mistake.'],
];

const mask = (r: FieldReader, parts: BitPart[], note: string) => r.bits('What follows', 'masks', 4, setBits(parts, r.u32At(r.at)), note);

/** A ColorIndexStruct: one of the slide's 8 colors, or a color of its own. */
export function colorIndex(r: FieldReader, name: string, term: string, note: string): string {
    const [red, green, blue, index] = [0, 1, 2, 3].map((i) => r.u8At(r.at + i));
    const css = `#${hex((red << 16) | (green << 8) | blue, 6).toLowerCase()}`;
    const says = index === 0xfe ? css : index === 0xff ? 'Not set' : index < 8 ? `The slide’s ${SCHEME_COLORS[index].toLowerCase()} color` : `Unknown (${h(index, 2)})`;
    r.group(
        name,
        term,
        () => {
            r.color('Red, green and blue', 'red, green, blue', 'The color, when it isn’t one of the slide’s.', 3);
            r.u8('Which color', 'index', { note: 'One of the 8 colors of the slide’s scheme, or 0xFE for the color given here.', show: () => (index === 0xfe ? 'The one given' : says), hex: true });
            return says;
        },
        note
    );
    return says;
}

const font = (r: FieldReader, deck: Deck, name: string, term: string, note = 'Which of the presentation’s fonts, counting from 0.') =>
    deck.font(r.u16(name, term, { note, show: (v) => deck.font(v) }));

/** What a run of characters has that its level of the master doesn't: a TextCFException. */
export function characterFormat(r: FieldReader, deck: Deck): string {
    const says: string[] = [];
    const m = mask(r, CHARACTER_MASK, 'Which of the values below are there. What isn’t is as the master has it.');
    if (m & 0x3eb7) {
        const style = r.bits('Style', 'fontStyle', 2, CHARACTER_STYLE, 'How the letters look. Only the bits the mask names count.');
        if (m & style & 1) says.push('bold');
        if (m & style & 2) says.push('italic');
        if (m & style & 4) says.push('underlined');
        if (m & style & 0x10) says.push('with a shadow');
    }
    const on = (bit: number) => (m >>> bit) & 1;
    if (on(16)) says.push(font(r, deck, 'Font', 'fontRef'));
    if (on(21)) font(r, deck, 'East Asian font', 'oldEAFontRef');
    if (on(22)) font(r, deck, 'Latin font', 'ansiFontRef');
    if (on(23)) font(r, deck, 'Symbol font', 'symbolFontRef');
    if (on(17)) says.push(plural(r.i16('Size', 'fontSize', { note: 'In points: 72 to the inch.', show: (v) => plural(v, 'point') }), 'point'));
    if (on(18)) says.push(colorIndex(r, 'Color', 'color', 'The letters’ color.'));
    if (on(19)) r.i16('Raised by', 'position', { note: 'How far above the baseline, as a percentage: below 0 for lowered.', show: (v) => `${n(v)}%` });
    return says.length ? says.join(', ') : 'As the master has it';
}

const margin = (r: FieldReader, name: string, term: string, note: string) => r.i16(name, term, { note, show: inches });
const spacing = (v: number) => (v < 0 ? inches(-v) : `${n(v)}% of a line`);

function tabStops(r: FieldReader, end: number): void {
    r.group(
        'Tab stops',
        'TabStops',
        () => {
            const count = r.u16('Tab stops', 'count', { note: 'How many follow.' });
            for (let i = 1; i <= count && r.at + 4 <= end; i++)
                r.group(
                    `Tab stop ${n(i)}`,
                    'TabStop',
                    () => {
                        const at = r.i16('Place', 'position', { note: 'How far it is from the left, in 576ths of an inch.', show: inches });
                        r.pick('Alignment', 'type', 2, TAB_KINDS, 'How text lines up at it.');
                        return inches(at);
                    },
                    'One tab stop.'
                );
            return plural(count, 'tab stop');
        },
        'Where the tab key takes the text.'
    );
}

/** What a paragraph has that its level of the master doesn't: a TextPFException. */
export function paragraphFormat(r: FieldReader, deck: Deck, end: number): string {
    const says: string[] = [];
    const m = mask(r, PARAGRAPH_MASK, 'Which of the values below are there. What isn’t is as the master has it.');
    const on = (bit: number) => (m >>> bit) & 1;
    if (m & 15) {
        const flags = r.bits('Bullet', 'bulletFlags', 2, BULLET_FLAGS, 'Whether there’s a bullet, and what it has of its own. Only the bits the mask names count.');
        if (m & 1) says.push(flags & 1 ? 'with a bullet' : 'no bullet');
    }
    if (on(7))
        r.u16('Bullet’s character', 'bulletChar', {
            note: 'The character drawn as the bullet, by its Unicode number.',
            show: (v) => (v >= 32 ? `${String.fromCharCode(v)} (U+${hex(v, 4)})` : h(v, 4)),
        });
    if (on(4)) font(r, deck, 'Bullet’s font', 'bulletFontRef');
    if (on(6))
        r.i16('Bullet’s size', 'bulletSize', {
            note: 'From 25 to 400, a percentage of the text’s size; below 0, a number of points.',
            show: (v) => (v < 0 ? plural(-v, 'point') : `${n(v)}% of the text’s`),
        });
    if (on(5)) colorIndex(r, 'Bullet’s color', 'bulletColor', 'The bullet’s color.');
    if (on(11)) says.push((ALIGNMENT[r.pick('Alignment', 'textAlignment', 2, ALIGNMENT, 'How the lines are lined up.')] ?? '').toLowerCase());
    const space = (name: string, term: string, note: string) => r.i16(name, term, { note: `${note} A percentage of a line’s height, or below 0, 576ths of an inch.`, show: spacing });
    if (on(12)) space('Line spacing', 'lineSpacing', 'From one line to the next.');
    if (on(13)) space('Space before', 'spaceBefore', 'Above the paragraph.');
    if (on(14)) space('Space after', 'spaceAfter', 'Below the paragraph.');
    if (on(8)) margin(r, 'Left margin', 'leftMargin', 'Where its lines start, in 576ths of an inch.');
    if (on(10)) margin(r, 'First line’s indent', 'indent', 'Where its first line starts, or its bullet, in 576ths of an inch.');
    if (on(15)) margin(r, 'Tab size', 'defaultTabSize', 'The distance between tab stops, in 576ths of an inch.');
    if (on(20)) tabStops(r, end);
    if (on(16)) r.pick('Font alignment', 'fontAlign', 2, FONT_ALIGNMENT, 'How letters of different sizes line up.');
    if (m & 0xe0000) r.bits('Wrapping', 'wrapFlags', 2, WRAP_FLAGS, 'How lines are broken. Only the bits the mask names count.');
    if (on(21)) r.pick('Direction', 'textDirection', 2, TEXT_DIRECTION, 'Which way the text reads.');
    return says.length ? says.filter(Boolean).join(', ') : 'As the master has it';
}

/** The language and the spelling of a run: a TextSIException. */
export function textProperties(r: FieldReader, end: number): string {
    let says = '';
    const m = mask(r, PROPERTY_MASK, 'Which of the values below are there.');
    const on = (bit: number) => (m >>> bit) & 1;
    if (on(0)) r.bits('Spelling', 'spellInfo', 2, SPELLING, 'What the spelling checker found.');
    if (on(1)) says = language(r.u16('Language', 'lid', { note: 'The text’s language, by its Windows number.', show: language }));
    if (on(2)) r.u16('Second language', 'altLid', { note: 'The language of its East Asian text, or of its Latin text when that’s East Asian.', show: language });
    if (on(6)) r.yes('Both directions', 'bidi', 2, 'Whether it has text that reads from right to left.');
    if (on(5))
        r.bits(
            'More formatting',
            'pp10runid',
            4,
            [
                [0, 4, 'Run', 'pp10runid', 'Which of the additional properties in the shape’s tags goes with this run, by its place.'],
                [31, 1, 'Grammar', 'grammarError', 'The checker found a grammar mistake.'],
            ],
            'Ties the run to properties later versions added.',
            (v) => `Run ${v & 15}`
        );
    if (on(9))
        r.group(
            'Smart tags',
            'SmartTags',
            () => {
                const count = r.u32('Smart tags', 'count', { note: 'How many follow.' });
                for (let i = 1; i <= count && r.at + 4 <= end; i++)
                    r.u32(`Smart tag ${n(i)}`, `rgSmartTagIndex[${i - 1}]`, { note: 'Which of the presentation’s smart tags it is, by its place among them.' });
                return plural(count, 'smart tag');
            },
            'Words Office recognized, such as names and dates.'
        );
    return says || 'Nothing said';
}

/** What PowerPoint 2000 added to a paragraph: pictures as bullets, and numbering. */
export function paragraphFormat9(r: FieldReader): string {
    const m = mask(r, PARAGRAPH_MASK, 'Which of the values below are there.');
    const says: string[] = [];
    if (m & 0x800000) says.push(`Picture ${n(r.u16('Picture', 'bulletBlipRef', { note: 'Which of the presentation’s bullet pictures, counting from 0. 65,535 for none.' }))}`);
    let numbered = !!(m & 0x1000000);
    if (m & 0x2000000) numbered = r.yes('Numbered', 'fBulletHasAutoNumber', 2, 'Whether the paragraphs are numbered.');
    if (m & 0x1000000)
        r.group(
            'Numbering',
            'TextAutoNumberScheme',
            () => {
                const scheme = NUMBERING[r.pick('Kind', 'scheme', 2, NUMBERING, 'What the numbers look like.')] ?? 'Unknown';
                const first = r.i16('Starts at', 'startNum', { note: 'The first paragraph’s number.' });
                if (numbered) says.push(`${scheme}, from ${n(first)}`);
                return scheme;
            },
            'How the paragraphs are numbered.'
        );
    return says.join(', ') || 'Nothing added';
}

export function characterFormat9(r: FieldReader): string {
    const m = mask(r, CHARACTER_MASK, 'Which of the values below are there.');
    if (!(m & 0x100000)) return 'Nothing added';
    r.bits(
        'More formatting',
        'pp10runid',
        4,
        [[0, 4, 'Run', 'pp10runid', 'Which of the properties PowerPoint 2002 added goes with this run, by its place.']],
        'Ties the run to properties later versions added.',
        (v) => `Run ${v & 15}`
    );
    return 'Tied to later properties';
}

/** What PowerPoint 2002 added to characters: fonts for more kinds of script. */
export function characterFormat10(r: FieldReader): string {
    const m = mask(r, CHARACTER_MASK, 'Which of the values below are there.');
    const note = 'Which of the fonts in PowerPoint 2002’s own list, counting from 0.';
    if (m & 0x1000000) r.u16('East Asian font', 'newEAFontRef', { note });
    if (m & 0x2000000) r.u16('Complex script font', 'csFontRef', { note });
    if (m & 0x4000000)
        r.bits(
            'More text properties',
            'pp11ext',
            4,
            [[0, 4, 'Run', 'pp11ext', 'Which of the properties PowerPoint 2003 added goes with this run, by its place.']],
            'Ties the run to properties later versions added.',
            (v) => `Run ${v & 15}`
        );
    return m ? 'Adds to the text' : 'Nothing added';
}

/** A TextRuler: tab stops and indents for a text box, for each level of its text. */
export function textRuler(r: FieldReader, end: number): string {
    const v = r.u32At(r.at);
    const LEVELS = [1, 2, 3, 4, 5];
    const parts: BitPart[] = [
        [0, 1, 'Tab size', 'fDefaultTabSize', 'The distance between tab stops follows.'],
        [1, 1, 'Levels', 'fCLevels', 'The number of levels follows.'],
        [2, 1, 'Tab stops', 'fTabStops', 'A list of tab stops follows.'],
        ...LEVELS.map((l): BitPart => [2 + l, 1, `Level ${l}’s margin`, `fLeftMargin${l}`, 'It follows.']),
        ...LEVELS.map((l): BitPart => [7 + l, 1, `Level ${l}’s first line`, `fIndent${l}`, 'It follows.']),
    ];
    const m = r.bits('What follows', 'fDefaultTabSize to fIndent5', 4, setBits(parts, v), 'Which of the values below are there.');
    if (m & 2) r.i16('Levels', 'cLevels', { note: 'How many levels of text the ruler has.' });
    if (m & 1) margin(r, 'Tab size', 'defaultTabSize', 'The distance between tab stops, in 576ths of an inch.');
    if (m & 4) tabStops(r, end);
    for (const l of LEVELS) {
        if (m & (1 << (2 + l))) margin(r, `Level ${l}’s margin`, `leftMargin${l}`, 'Where the level’s lines start, in 576ths of an inch.');
        if (m & (1 << (7 + l))) margin(r, `Level ${l}’s first line`, `indent${l}`, 'Where the level’s first lines start, or their bullets, in 576ths of an inch.');
    }
    return m ? 'Its own' : 'As the master has it';
}
