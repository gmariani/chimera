import { bytesLabel, field } from '../../core/bytes';
import { glimpse, n, plural, quoted, textOf } from '../../core/field-reader';
import { Listed, type Room } from '../../core/listed';
import type { Field, FormatParser, Preview, TableRow } from '../../core/types';
import { glyphText, standardName } from './glyph-names';
import { afmProblem } from './sniff';
import { character } from './table';

/**
 * Adobe Font Metrics, from "Adobe Font Metrics File Format Specification" (Technical Note 5004, version 4.1, 1998:
 * https://adobe-type-tools.github.io/font-tech-notes/pdfs/5004.AFM_Spec.pdf): how wide each of a PostScript font's
 * characters is, which pairs go closer together, and how accented letters are put together, as text, one thing to a
 * line. A program that lays out a page needs these and not the outlines, which were often only in the printer. Read
 * here are all three kinds: a font's (.afm), a multiple master font's (.amfm), and a composite font's, for writing with
 * more characters than one font holds (.acfm).
 *
 * As real files have it, and quietly accepted: bytes past 127 in the notices, lines longer than 255 characters, keys
 * the specification doesn't have ("other keys are allowed"), a DOS end-of-file mark, and no StartDirection.
 */

/** Lines read, at most: a font of 65,535 characters with half a million pairs to kern fits. */
const MOST_LINES = 1_000_000;
/** Rows a table shows, at most. */
const MOST_ROWS = 5_000;
/** Parts of one line, and characters of it read: real ones have a dozen, and a few hundred. */
const MOST_PARTS = 200;
const MOST_TEXT = 20_000;

interface Line {
    at: number;
    /** After its line break, and the blank lines that follow. */
    end: number;
    text: string;
    key: string;
    /** What follows the key, by itself and as words. */
    rest: string;
    words: string[];
}

interface Char {
    name: string;
    code: number | null;
    /** As the file has it: hexadecimal for fonts of more than 256 characters. */
    shownCode: string;
    width: number | null;
    box: number[] | null;
    ligatures: [next: string, becomes: string][];
    at: number;
    length: number;
}

type Kind = 'text' | 'number' | 'yes' | 'box' | 'vector' | 'list';
type Key = [name: string, kind: Kind, note: string, says?: (v: string) => string];

const UNITS = 'in thousandths of the font’s size';
/** The keys that describe a font (sections 4 to 7). */
const KEYS: Record<string, Key> = {
    Comment: ['Comment', 'text', 'A note for people: programs skip it.'],
    FontName: ['Font’s name', 'text', 'What PostScript programs ask for the font by.'],
    FullName: ['Full name', 'text', 'The name to show people.'],
    FamilyName: ['Family', 'text', 'The typeface this font is one style of.'],
    Weight: ['Weight', 'text', 'How heavy its strokes are, in the maker’s words.'],
    FontBBox: ['Bounds', 'box', `The box every character fits in when they’re all drawn from one spot: left, bottom, right and top, ${UNITS}.`],
    Version: ['Version', 'text', 'The font’s version, as its maker counts them.'],
    Notice: ['Trademark or copyright', 'text', 'Whose font it is.'],
    EncodingScheme: [
        'Encoding',
        'text',
        'Which character each code shows, unless a program gives the font another.',
        (v) => ({ AdobeStandardEncoding: 'Adobe’s standard encoding', FontSpecific: 'The font’s own' })[v] ?? v,
    ],
    MappingScheme: [
        'How codes choose a font',
        'number',
        'For a composite font: how bytes of text say which of its fonts a character is in. The numbers are PostScript’s.',
        (v) => ({ 2: '2: a byte for the font, then a byte for the character', 3: '3: a byte that means “change fonts”, then which' })[v] ?? v,
    ],
    EscChar: ['Byte that changes fonts', 'number', 'For a composite font: this byte says the next one chooses a font.'],
    CharacterSet: ['Characters it has', 'text', 'The name of a set of characters, such as Adobe’s standard ones for Latin.'],
    Characters: ['Number of characters', 'number', 'How many the font has.'],
    IsBaseFont: ['A font by itself', 'yes', 'Yes for a font with outlines of its own; no for one made of other fonts.'],
    VVector: ['Way to the vertical starting point', 'vector', `From where a character starts when writing goes across, to where it starts when it goes down, ${UNITS}.`],
    IsFixedV: ['One vertical starting point', 'yes', 'Whether that’s the same for every character.'],
    IsCIDFont: ['Characters by number', 'yes', 'Whether its characters go by numbers, as in Chinese, Japanese and Korean fonts, and not by names.'],
    CapHeight: ['Capital height', 'number', `How tall the capitals are: the top of an H, ${UNITS}.`],
    XHeight: ['Small letters’ height', 'number', `The top of an x, ${UNITS}.`],
    Ascender: ['Ascender', 'number', `How far small letters reach up: the top of a d, ${UNITS}.`],
    Descender: ['Descender', 'number', `How far small letters hang down: the bottom of a p, below the baseline and so negative, ${UNITS}.`],
    StdHW: ['Usual level stroke', 'number', `How thick most level strokes are, ${UNITS}.`],
    StdVW: ['Usual upright stroke', 'number', `How thick most upright strokes are, ${UNITS}.`],
    MetricsSets: ['Directions of writing', 'number', 'Which directions it has widths for.', (v) => ({ 0: 'Across', 1: 'Down', 2: 'Across and down' })[v] ?? v],
    UnderlinePosition: ['Underline’s place', 'number', `Where the middle of an underline goes, from the baseline, ${UNITS}.`],
    UnderlineThickness: ['Underline’s thickness', 'number', `${UNITS[0].toUpperCase()}${UNITS.slice(1)}.`],
    ItalicAngle: ['Slant', 'number', 'In degrees, counted backwards from upright: an italic that leans right is negative.', (v) => `${v}°`],
    CharWidth: ['Every character’s width', 'vector', `How far on the next character goes, across and up, ${UNITS}: the same for them all.`],
    IsFixedPitch: ['All one width', 'yes', 'Whether every character is as wide as the others, as a typewriter’s are.'],
    // Composite fonts
    Descendents: ['Fonts it’s made of', 'number', 'How many places for a font it has: one font can fill several.'],
    // Multiple master fonts
    Masters: ['Designs', 'number', 'How many complete designs the font mixes. Each has an .afm file of its own.'],
    Axes: ['Axes', 'number', 'How many ways it can be made more or less of something: heavier, wider.'],
    WeightVector: ['How its designs are mixed', 'list', 'How much of each design is in it. They add up to 1.'],
    BlendDesignPositions: ['Designs’ places', 'text', 'Where each design is on each axis, from 0 to 1.'],
    BlendDesignMap: ['Axes’ scales', 'text', 'What each axis is numbered in, for the person choosing: pairs of a number there and a place from 0 to 1.'],
    BlendAxisTypes: ['Axes’ kinds', 'text', 'What each axis makes more or less of.'],
    AxisType: ['Kind of axis', 'text', 'Weight, width, or the size it’s to be read at.'],
    AxisLabel: ['Axis’s name', 'text', 'The name to show people.'],
};

interface Group {
    end: string;
    name: string;
    note: string;
    /** What its first line counts, when it does: one of them. */
    counts?: string;
}

const GROUPS: Record<string, Group> = {
    StartDirection: { end: 'EndDirection', name: 'Direction of writing', note: 'What’s different for writing that goes this way.' },
    StartCharMetrics: {
        end: 'EndCharMetrics',
        name: 'Characters',
        note: 'Each character’s width and bounds, a line for each: those with a code first, in order, then those without.',
        counts: 'character',
    },
    StartKernData: { end: 'EndKernData', name: 'Kerning', note: 'What to add or take away between characters, so that the spaces between them look even.' },
    StartTrackKern: { end: 'EndTrackKern', name: 'Track kerning', note: 'The same change between all characters, by how big the text is: big text can be set tighter.', counts: 'track' },
    StartKernPairs: { end: 'EndKernPairs', name: 'Kerning pairs', note: 'Pairs of characters that look too far apart, or too close, at their usual widths: an A and a V.', counts: 'pair' },
    StartKernPairs0: { end: 'EndKernPairs', name: 'Kerning pairs, writing across', note: 'Pairs of characters that look too far apart, or too close, at their usual widths.', counts: 'pair' },
    StartKernPairs1: { end: 'EndKernPairs', name: 'Kerning pairs, writing down', note: 'Pairs of characters that look too far apart, or too close, when writing goes down.', counts: 'pair' },
    StartComposites: {
        end: 'EndComposites',
        name: 'Accented letters',
        note: 'How to put characters together from others, for programs that make their own: a letter, and where its accent goes.',
        counts: 'character',
    },
    StartDescendent: { end: 'EndDescendent', name: 'Font', note: 'One of the fonts this one is made of.' },
    StartAxis: { end: 'EndAxis', name: 'Axis', note: 'One of the ways the font can be changed.' },
    StartMaster: { end: 'EndMaster', name: 'Design', note: 'One of the designs the font mixes. Its characters’ widths are in an .afm file of its own, named after it.' },
    StartPrimaryFonts: { end: 'EndPrimaryFonts', name: 'Ready-made fonts', note: 'Mixes that come with the font, each set to match one of the family’s usual styles.', counts: 'font' },
};

const MAINS: Record<string, { end: string; title: string; what: string }> = {
    StartFontMetrics: { end: 'EndFontMetrics', title: 'Font metrics (AFM)', what: 'A font’s' },
    StartMasterFontMetrics: { end: 'EndMasterFontMetrics', title: 'Font metrics (AMFM, multiple master)', what: 'A multiple master font’s' },
    StartCompFontMetrics: { end: 'EndCompFontMetrics', title: 'Font metrics (ACFM, composite font)', what: 'A composite font’s' },
};
const ENDS = new Set(['EndFontMetrics', 'EndMasterFontMetrics', 'EndCompFontMetrics', ...Object.values(GROUPS).map((g) => g.end)]);

const isNumber = (s: string | undefined): s is string => s !== undefined && /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s);
const num = (s: string) => n(Number(s));
const across = (v: number) => `${n(Math.abs(v))} ${v < 0 ? 'left' : 'right'}`;
const upward = (v: number) => `${n(Math.abs(v))} ${v < 0 ? 'down' : 'up'}`;
const by = (x: number, y: number) => (x && y ? `${across(x)}, ${upward(y)}` : x ? across(x) : y ? upward(y) : 'nowhere');
const closer = (v: number) => (v ? `${n(Math.abs(v))} ${v < 0 ? 'closer' : 'farther apart'}` : 'No change');
const letter = (name: string) => {
    const text = glyphText(name);
    return text && [...text].length === 1 ? text.codePointAt(0)! : null;
};

/** One thing a character's line says: how many words it takes, what it's called, what it says, and what it's for. */
type Part = [takes: number, name: string, says: (w: string[]) => string, note: string];
const width = (way: string): Part => [1, 'Width', (w) => num(w[0]), `How far on the next character goes${way}, ${UNITS}.`];
const widths = (way: string): Part => [2, 'Width', (w) => by(Number(w[0]), Number(w[1])), `How far on the next character goes${way}, across and up, ${UNITS}.`];
const CHAR_PARTS: Record<string, Part> = {
    C: [1, 'Code', (w) => (Number(w[0]) < 0 ? 'None' : w[0]), 'The code that shows it, in the font’s own encoding. -1 when it has none: a program can give it one.'],
    CH: [1, 'Code', (w) => w[0].replace(/[<>]/g, ''), 'The code that shows it, in the font’s own encoding, in hexadecimal.'],
    WX: width(''),
    W0X: width(', when writing goes across'),
    W1X: width(' across, when writing goes down'),
    WY: width(', up or down'),
    W0Y: width(' up or down, when writing goes across'),
    W1Y: width(', when writing goes down'),
    W: widths(''),
    W0: widths(', when writing goes across'),
    W1: widths(', when writing goes down'),
    VV: [2, 'Way to the vertical starting point', (w) => by(Number(w[0]), Number(w[1])), 'From where it starts when writing goes across, to where it starts when it goes down.'],
    N: [1, 'Name', (w) => quoted(w[0]), 'What PostScript calls it.'],
    B: [
        4,
        'Bounds',
        (w) => (w.every((v) => Number(v) === 0) ? 'None: it makes no mark' : `From ${num(w[0])}, ${num(w[1])} to ${num(w[2])}, ${num(w[3])}`),
        `The box it fits in: its left and bottom edges, then its right and top, ${UNITS}.`,
    ],
    L: [2, 'Ligature', (w) => `With ${quoted(w[0])} after it, becomes ${quoted(w[1])}`, 'Two characters that are joined into one.'],
};

const parser: FormatParser = {
    parse(data) {
        const problem = afmProblem(data);
        if (problem) throw new Error(`These aren’t a font’s metrics: ${problem}.`);
        const warnings: string[] = [];
        const said = new Map<string, string>();
        const chars: Char[] = [];
        const pairs: { first: string; second: string; x: number; y: number; at: number; length: number }[] = [];
        const tracks: { words: number[]; at: number; length: number }[] = [];
        const composites: { name: string; parts: string[][]; at: number; length: number }[] = [];
        const sections: { kind: string; name: string; says: string; at: number; length: number }[] = [];
        /** Lines that don't read as what their key says they are. */
        const broken: string[] = [];
        let count = 0;
        let room: Room = { fields: 40_000, files: 2_000 };

        let at = 0;
        const blankAt = (p: number) => data[p] === 32 || data[p] === 9 || data[p] === 13 || data[p] === 10;
        const peekLine = (): Line | null => {
            if (at >= data.length || count >= MOST_LINES) return null;
            let end = at;
            while (end < data.length && data[end] !== 10 && data[end] !== 13) end++;
            const text = textOf(data.subarray(at, Math.min(end, at + MOST_TEXT)));
            while (end < data.length && blankAt(end)) end++;
            // (The spaces before a line's key are that line's.)
            while (end < data.length && end > at && (data[end - 1] === 32 || data[end - 1] === 9)) end--;
            const m = /^\s*(\S*)\s*(.*?)\s*$/.exec(text)!;
            return { at, end, text, key: m[1], rest: m[2], words: m[2] ? m[2].split(/\s+/, MOST_PARTS) : [] };
        };
        const take = (line: Line) => {
            at = line.end;
            count++;
        };
        const lineField = (line: Line, name: string, value: string | undefined, note: string | undefined) => field(name, line.at, line.end - line.at, value, note, line.key, line.text.trim());
        const wrong = (line: Line) => broken.push(glimpse(line.text, 60));

        /** "Key value": what it says, checked to be of the kind the key takes. `whole` when it's about the font, not a part of it. */
        const keyed = (line: Line, whole: boolean): Field => {
            const known = Object.hasOwn(KEYS, line.key) ? KEYS[line.key] : undefined;
            if (!known) {
                // Its maker's own.
                return lineField(line, quoted(glimpse(line.key, 40)), glimpse(line.rest, 200) || undefined, 'Not one of the format’s own keys: programs that don’t know it skip it.');
            }
            const [name, kind, note, says] = known;
            const { rest, words } = line;
            if (whole && line.key !== 'Comment' && !said.has(line.key)) said.set(line.key, rest);
            let value = glimpse(rest, 2000);
            let fits = true;
            if (kind === 'number') {
                fits = isNumber(words[0]);
                if (fits) value = says ? says(words[0]) : num(words[0]);
            } else if (kind === 'yes') {
                fits = /^(true|false)$/i.test(rest);
                if (fits) value = /^t/i.test(rest) ? 'Yes' : 'No';
            } else if (kind === 'box') {
                fits = words.length >= 4 && words.slice(0, 4).every(isNumber);
                if (fits) value = words.slice(0, 4).map(num).join(', ');
            } else if (kind === 'vector') {
                fits = words.length >= 2 && words.slice(0, 2).every(isNumber);
                if (fits) value = by(Number(words[0]), Number(words[1]));
            } else if (kind === 'list') {
                const items = rest
                    .replace(/[[\]{}]/g, ' ')
                    .trim()
                    .split(/\s+/);
                fits = items.every(isNumber);
                if (fits) value = items.join(', ');
            } else if (says) value = says(rest);
            if (!fits) wrong(line);
            return lineField(line, name, value || '(empty)', note);
        };

        /** A line of parts between semicolons, each with a key of its own, and where each is. */
        const partsOf = (line: Line) => {
            const out: { key: string; words: string[]; at: number; end: number; raw: string }[] = [];
            // (A byte is a character in this character set, so places in the text are places in the file.)
            let from = 0;
            const { text } = line;
            while (from < text.length && out.length < MOST_PARTS) {
                let to = text.indexOf(';', from);
                to = to < 0 ? text.length : to + 1;
                while (to < text.length && (text[to] === ' ' || text[to] === '\t')) to++;
                const raw = text.slice(from, to).replace(/;\s*$/, '').trim();
                const words = raw.split(/\s+/, MOST_PARTS);
                out.push({ key: words[0], words: words.slice(1), at: line.at + from, end: line.at + to, raw });
                from = to;
            }
            // The line break, and a last empty part, are the last one's.
            while (out.length > 1 && !out.at(-1)!.key) out.pop();
            if (out.length) out.at(-1)!.end = line.end;
            return out;
        };

        const charLine = (line: Line, list: Listed) => {
            const c: Char = { name: '', code: null, shownCode: '', width: null, box: null, ligatures: [], at: line.at, length: line.end - line.at };
            const parts = partsOf(line);
            let fits = true;
            for (const p of parts) {
                const known = Object.hasOwn(CHAR_PARTS, p.key) ? CHAR_PARTS[p.key] : undefined;
                if (!known) continue;
                const words = p.words;
                if (words.length < known[0] || (!['N', 'L', 'CH'].includes(p.key) && !words.slice(0, known[0]).every(isNumber))) {
                    fits = false;
                    continue;
                }
                if (p.key === 'C') c.code = Number(words[0]);
                else if (p.key === 'CH') c.code = parseInt(words[0].replace(/[<>]/g, ''), 16);
                else if (['WX', 'W0X', 'W', 'W0'].includes(p.key)) c.width = Number(words[0]);
                if (p.key === 'C' || p.key === 'CH') c.shownCode = p.key === 'CH' ? words[0].replace(/[<>]/g, '') : words[0];
                if (p.key === 'N') c.name = words[0];
                else if (p.key === 'B') c.box = words.slice(0, 4).map(Number);
                else if (p.key === 'L') c.ligatures.push([words[0], words[1]]);
            }
            if (!fits) wrong(line);
            chars.push(c);
            const shown = letter(c.name);
            list.add(
                field(
                    c.name ? `Character ${quoted(c.name)}` : `Character ${c.shownCode}`.trim(),
                    line.at,
                    line.end - line.at,
                    [c.width === null ? '' : `${n(c.width)} wide`, c.code !== null && c.code >= 0 ? `code ${c.shownCode}` : ''].filter(Boolean).join(', ') || undefined,
                    shown === null ? undefined : `This is ${character(shown)}.`,
                    line.key,
                    line.text.trim()
                ),
                () =>
                    parts.map((p) => {
                        const known = Object.hasOwn(CHAR_PARTS, p.key) ? CHAR_PARTS[p.key] : undefined;
                        const good = known && p.words.length >= known[0];
                        return field(
                            known?.[1] ?? (p.key ? quoted(p.key) : 'Nothing'),
                            p.at,
                            p.end - p.at,
                            good ? known[2](p.words) : p.words.join(' ') || undefined,
                            known?.[3] ?? 'Not one of the format’s own keys: programs that don’t know it skip it.',
                            p.key || undefined,
                            p.raw
                        );
                    })
            );
        };

        const pairLine = (line: Line): Field => {
            const { key, words } = line;
            const values = words.slice(2).map(Number);
            const fits = words.length >= (key === 'KP' || key === 'KPH' ? 4 : 3) && values.slice(0, key === 'KP' || key === 'KPH' ? 2 : 1).every(Number.isFinite);
            if (!fits) {
                wrong(line);
                return lineField(line, 'Pair', line.rest, 'It doesn’t have two characters and how far to move.');
            }
            const [first, second] = words;
            const [x, y] = key === 'KPY' ? [0, values[0]] : key === 'KPX' ? [values[0], 0] : values;
            pairs.push({ first, second, x, y, at: line.at, length: line.end - line.at });
            return lineField(
                line,
                `${quoted(first)} then ${quoted(second)}`,
                key === 'KPX' ? closer(x) : `The second moves ${by(x, y)}`,
                `How far to move the second one when it follows the first, ${UNITS}.`
            );
        };

        const trackLine = (line: Line): Field => {
            const v = line.words.map(Number);
            if (v.length < 5 || !v.slice(0, 5).every(Number.isFinite)) {
                wrong(line);
                return lineField(line, 'Track', line.rest, 'It doesn’t have the five numbers it should.');
            }
            tracks.push({ words: v, at: line.at, length: line.end - line.at });
            const points = (k: number) => (k ? `${n(Math.abs(k))} ${Math.abs(k) === 1 ? 'point' : 'points'} ${k < 0 ? 'closer' : 'farther apart'}` : 'no change');
            return lineField(
                line,
                `Track ${n(v[0])}`,
                `At ${n(v[1])} points, ${points(v[2])}; at ${n(v[3])} points, ${points(v[4])}`,
                'Which track, negative for tighter and positive for looser; then a size of text and what to add between characters there, twice. Sizes in between are in proportion.'
            );
        };

        const compositeLine = (line: Line, list: Listed) => {
            const parts = partsOf(line);
            const [head] = parts;
            const pieces = parts.filter((p) => p.key === 'PCC');
            const declared = Number(head?.words[1]);
            if (!head || head.words.length < 2 || !Number.isInteger(declared) || pieces.length !== declared || pieces.some((p) => p.words.length < 3 || !p.words.slice(1, 3).every(isNumber)))
                wrong(line);
            composites.push({ name: head?.words[0] ?? '', parts: pieces.map((p) => p.words), at: line.at, length: line.end - line.at });
            list.add(
                field(`Character ${quoted(head?.words[0] ?? '')}`, line.at, line.end - line.at, pieces.map((p) => p.words[0]).join(' with ') || undefined, undefined, 'CC', line.text.trim()),
                () =>
                    parts.map((p) =>
                        p.key === 'PCC'
                            ? field(
                                  'Part',
                                  p.at,
                                  p.end - p.at,
                                  `${quoted(p.words[0] ?? '')}, moved ${by(Number(p.words[1]) || 0, Number(p.words[2]) || 0)}`,
                                  'A character it’s made of, and how far from the start to put it.',
                                  'PCC',
                                  p.raw
                              )
                            : field(
                                  p.key === 'CC' ? 'Name' : quoted(p.key),
                                  p.at,
                                  p.end - p.at,
                                  p.key === 'CC' ? `${quoted(p.words[0] ?? '')}, of ${plural(Number(p.words[1]) || 0, 'part')}` : p.words.join(' ') || undefined,
                                  p.key === 'CC' ? 'The character to make, and how many parts follow.' : undefined,
                                  p.key || undefined,
                                  p.raw
                              )
                    )
            );
        };

        const primaryLine = (line: Line): Field => {
            const PARTS: Record<string, [string, string]> = {
                PC: ['Places on the axes', 'One number for each axis, as the person choosing sees them.'],
                PL: ['Labels', 'A short name for each of those places.'],
                PN: ['Name', 'What the style is usually called.'],
            };
            const parts = partsOf(line);
            const clean = (p: { words: string[] } | undefined) => p?.words.join(' ').replace(/^\(|\)$/g, '') ?? '';
            return {
                ...lineField(line, 'Ready-made font', clean(parts.find((p) => p.key === 'PN')) || clean(parts[0]), undefined),
                children: parts.map((p) => field(PARTS[p.key]?.[0] ?? quoted(p.key), p.at, p.end - p.at, p.words.join(' ') || undefined, PARTS[p.key]?.[1], p.key || undefined, p.raw)),
            };
        };

        /** From a Start… line to the End… that closes it. `open` is what the groups around it end with. */
        const group = (start: Line, kind: Group, open: string[]): Field => {
            take(start);
            const ends = [...open, kind.end];
            const declared = Number(start.words[0]);
            const counted = kind.counts;
            let found = 0;
            let value: string | undefined;
            let startValue = start.rest || undefined;
            if (counted && start.words.length) startValue = plural(declared, counted);
            if (start.key === 'StartDirection') value = startValue = ({ 0: 'Across', 1: 'Down', 2: 'Across and down, both the same' } as Record<string, string>)[start.rest] ?? start.rest;
            if (start.key === 'StartDescendent') value = `For codes ${start.words.map((w) => w.replace(/[<>]/g, '')).join(' to ')}`;
            const parts: Field[] = [lineField(start, 'Start', startValue, counted ? `Starts the section, and says how many lines it has.` : 'Starts the section.')];
            const list = new Listed(`More ${counted ?? 'line'}s`, kind.end.slice(3), { ...room, files: 2_000 });
            const own = new Map<string, string>();
            let closed: Field | null = null;
            for (;;) {
                const line = peekLine();
                if (!line) break;
                if (line.key === kind.end) {
                    take(line);
                    closed = lineField(line, 'End', undefined, 'Ends the section.');
                    break;
                }
                // (One that ends what's around this one: this one never ended.)
                if (open.includes(line.key)) break;
                const inner = Object.hasOwn(GROUPS, line.key) && ends.length < 8 ? GROUPS[line.key] : undefined;
                if (inner) {
                    const made = group(line, inner, ends);
                    list.add(made, () => made.children ?? []);
                    continue;
                }
                take(line);
                if (counted && line.key !== 'Comment') found++;
                if (kind.end === 'EndCharMetrics' && (line.key === 'C' || line.key === 'CH')) charLine(line, list);
                else if (kind.end === 'EndKernPairs' && /^KP[HXY]?$/.test(line.key)) {
                    const f = pairLine(line);
                    list.add(f, () => []);
                } else if (kind.end === 'EndTrackKern' && line.key === 'TrackKern') {
                    const f = trackLine(line);
                    list.add(f, () => []);
                } else if (kind.end === 'EndComposites' && line.key === 'CC') compositeLine(line, list);
                else if (kind.end === 'EndPrimaryFonts' && line.key === 'PC') {
                    const f = primaryLine(line);
                    list.add(f, () => f.children ?? []);
                } else {
                    if (counted && line.key !== 'Comment') {
                        found--;
                        wrong(line);
                    }
                    if (!own.has(line.key)) own.set(line.key, line.rest);
                    const f = keyed(line, start.key === 'StartDirection');
                    list.add(f, () => []);
                }
            }
            room = { ...list.spare, files: room.files };
            if (!closed) warnings.push(`Its ${kind.name.toLowerCase()} section has no “${kind.end}” line to end it.`);
            if (counted) {
                value = plural(found, counted);
                if (!Number.isInteger(declared) || declared < 0) warnings.push(`Its ${kind.name.toLowerCase()} section doesn’t say how many lines it has.`);
                else if (declared !== found && closed) warnings.push(`Its ${kind.name.toLowerCase()} section says it has ${plural(declared, counted)}, but has ${n(found)}.`);
            }
            const called = own.get('FontName') ?? own.get('AxisLabel') ?? own.get('AxisType');
            if (called) value = value ? `${called}, ${value[0].toLowerCase()}${value.slice(1)}` : called;
            if (['StartDescendent', 'StartMaster', 'StartAxis'].includes(start.key))
                sections.push({ kind: kind.name, name: called ?? '', says: start.rest || own.get('WeightVector') || '', at: start.at, length: at - start.at });
            return { ...field(kind.name, start.at, at - start.at, value, kind.note, kind.end.slice(3)), children: [...parts, ...list.fields, ...(closed ? [closed] : [])] };
        };

        const first = peekLine()!;
        const main = MAINS[first.key];
        take(first);
        const fields: Field[] = [lineField(first, 'Start', `Version ${first.rest}`, `${main.what} metrics start here. The number is the version of the format.`)];
        let ended = false;
        for (let line = peekLine(); line; line = peekLine()) {
            if (line.key === main.end) {
                take(line);
                fields.push(lineField(line, 'End', undefined, 'The font’s metrics are over.'));
                ended = true;
                break;
            }
            const inner = Object.hasOwn(GROUPS, line.key) ? GROUPS[line.key] : undefined;
            if (inner) {
                fields.push(group(line, inner, [main.end]));
                continue;
            }
            // (Without an end, what follows isn't the font's any more.)
            if (line.key.startsWith('\x1a')) break;
            take(line);
            if (ENDS.has(line.key)) {
                wrong(line);
                fields.push(lineField(line, 'End of nothing', undefined, 'Ends a section that never started.'));
            } else if (fields.length < 5_000) fields.push(keyed(line, true));
            else {
                const last = fields.at(-1)!;
                if (last.name === 'More lines') last.length = line.end - last.offset;
                else fields.push(field('More lines', line.at, line.end - line.at, undefined, 'More of the same: there are too many to show one by one.'));
            }
        }
        let end = at;
        if (!ended && count >= MOST_LINES) {
            fields.push(field('Not broken down', at, data.length - at, bytesLabel(data.length - at), 'There are more lines than any font’s metrics have: the rest isn’t read.'));
            end = data.length;
        }
        if (data[end] === 0x1a) {
            const from = end;
            while (end < data.length && (data[end] === 0x1a || blankAt(end))) end++;
            fields.push(field('End-of-file mark', from, end - from, undefined, 'DOS programs stopped reading text here.', 'Ctrl-Z', '0x1A'));
        }

        // What doesn't fit.
        if (!ended) warnings.push(`It has no “${main.end}” line, which every such file ends with: its end may be missing.`);
        const required =
            first.key === 'StartMasterFontMetrics'
                ? ['FontName', 'FontBBox', 'Masters', 'Axes', 'WeightVector']
                : first.key === 'StartCompFontMetrics'
                  ? ['FontName', 'FontBBox', 'Descendents']
                  : ['FontName', 'FontBBox'];
        const missing = required.filter((k) => !said.has(k));
        if (missing.length)
            warnings.push(`It doesn’t give the font’s ${missing.map((k) => `${KEYS[k][0].toLowerCase().replace('font’s ', '')} (${k})`).join(', or its ')}, which the format requires.`);
        if (broken.length) {
            warnings.push(
                `${broken.length === 1 ? 'A line doesn’t' : `${n(broken.length)} lines don’t`} say what ${broken.length === 1 ? 'its key' : 'their keys'} should: ${broken.slice(0, 3).map(quoted).join(', ')}${broken.length > 3 ? '…' : ''}. Programs may stop there, or skip ${broken.length === 1 ? 'it' : 'them'}.`
            );
        }
        checkNames(chars, pairs, composites, warnings);
        if (said.get('EncodingScheme') === 'AdobeStandardEncoding') {
            const odd = chars.filter((c) => c.name && c.code !== null && c.code >= 0 && standardName(c.code) !== c.name);
            if (odd.length) {
                const [c] = odd;
                warnings.push(
                    `It says its codes are Adobe’s standard encoding, but ${plural(odd.length, 'character')} ${odd.length === 1 ? 'has another' : 'have others'}: “${c.name}” has ${c.shownCode}. A program could show the wrong character.`
                );
            }
        }

        const rowsOf = (title: string, note: string, columns: { key: string; label: string; numeric?: boolean }[], rows: TableRow[], all: number): { title: string; preview: Preview } => ({
            title: all > rows.length ? `${title} (the first ${n(rows.length)} of ${n(all)})` : title,
            preview: { kind: 'table', note, columns, groups: [...new Set(rows.map((r) => r.group))], rows },
        });
        const items: { title: string; preview: Preview }[] = [];
        if (sections.length) {
            items.push(
                rowsOf(
                    first.key === 'StartCompFontMetrics' ? 'The fonts it’s made of' : 'Designs and axes',
                    first.key === 'StartCompFontMetrics' ? 'Each has an .afm file of its own. The codes are in hexadecimal.' : 'Each design has an .afm file of its own, with its characters’ widths.',
                    [
                        { key: 'name', label: 'Name' },
                        { key: 'says', label: first.key === 'StartCompFontMetrics' ? 'Codes' : 'Mix' },
                    ],
                    sections.slice(0, MOST_ROWS).map((s) => ({ group: s.kind, cells: { name: s.name, says: s.says }, places: { name: { offset: s.at, length: s.length } } })),
                    sections.length
                )
            );
        }
        if (chars.length) {
            const box = (c: Char, i: number) => (c.box && c.box.some(Boolean) ? n(c.box[i]) : '');
            const ligatures = chars.some((c) => c.ligatures.length);
            items.push(
                rowsOf(
                    'Characters',
                    'Widths and bounds are in thousandths of the font’s size: at 10 points, 500 is 5 points.',
                    [
                        { key: 'name', label: 'Name' },
                        { key: 'code', label: 'Code', numeric: true },
                        { key: 'character', label: 'Character' },
                        { key: 'width', label: 'Width', numeric: true },
                        { key: 'left', label: 'Left', numeric: true },
                        { key: 'bottom', label: 'Bottom', numeric: true },
                        { key: 'right', label: 'Right', numeric: true },
                        { key: 'top', label: 'Top', numeric: true },
                        ...(ligatures ? [{ key: 'ligatures', label: 'Joins with' }] : []),
                    ],
                    chars.slice(0, MOST_ROWS).map((c) => {
                        const shown = letter(c.name);
                        return {
                            group: c.code !== null && c.code >= 0 ? 'With a code' : 'With no code',
                            cells: {
                                name: c.name,
                                code: c.code !== null && c.code >= 0 ? c.shownCode : '',
                                character: shown === null ? '' : character(shown),
                                width: c.width === null ? '' : n(c.width),
                                left: box(c, 0),
                                bottom: box(c, 1),
                                right: box(c, 2),
                                top: box(c, 3),
                                ...(ligatures ? { ligatures: c.ligatures.map(([next, becomes]) => `${next}, as ${becomes}`).join('; ') } : {}),
                            },
                            places: { name: { offset: c.at, length: c.length } },
                        };
                    }),
                    chars.length
                )
            );
        }
        if (pairs.length) {
            const up = pairs.some((p) => p.y);
            const show = (name: string) => {
                const shown = letter(name);
                return shown !== null && shown > 32 ? String.fromCodePoint(shown) : '';
            };
            items.push(
                rowsOf(
                    'Kerning pairs',
                    'How much farther apart than usual the two go, in thousandths of the font’s size: less than nothing is closer together.',
                    [
                        { key: 'first', label: 'First' },
                        { key: 'second', label: 'Second' },
                        { key: 'pair', label: 'Pair' },
                        { key: 'x', label: 'Across', numeric: true },
                        ...(up ? [{ key: 'y', label: 'Up', numeric: true }] : []),
                    ],
                    pairs.slice(0, MOST_ROWS).map((p) => {
                        const [a, b] = [show(p.first), show(p.second)];
                        return {
                            group: '',
                            cells: { first: p.first, second: p.second, pair: a && b ? a + b : '', x: n(p.x), ...(up ? { y: n(p.y) } : {}) },
                            places: { first: { offset: p.at, length: p.length } },
                        };
                    }),
                    pairs.length
                )
            );
        }
        if (tracks.length) {
            items.push(
                rowsOf(
                    'Track kerning',
                    'What to add between all characters, in points, by the size of the text. Sizes in between are in proportion.',
                    [
                        { key: 'track', label: 'Track', numeric: true },
                        { key: 'small', label: 'Small size', numeric: true },
                        { key: 'smallBy', label: 'Added there', numeric: true },
                        { key: 'big', label: 'Big size', numeric: true },
                        { key: 'bigBy', label: 'Added there', numeric: true },
                    ],
                    tracks.slice(0, MOST_ROWS).map(({ words: v, at, length }) => ({
                        group: '',
                        cells: { track: n(v[0]), small: n(v[1]), smallBy: n(v[2]), big: n(v[3]), bigBy: n(v[4]) },
                        places: { track: { offset: at, length } },
                    })),
                    tracks.length
                )
            );
        }
        if (composites.length) {
            items.push(
                rowsOf(
                    'Accented letters',
                    'Each part is put this far from where the character starts, in thousandths of the font’s size.',
                    [
                        { key: 'name', label: 'Name' },
                        { key: 'character', label: 'Character' },
                        { key: 'parts', label: 'Made of' },
                    ],
                    composites.slice(0, MOST_ROWS).map((c) => {
                        const shown = letter(c.name);
                        return {
                            group: '',
                            cells: {
                                name: c.name,
                                character: shown === null ? '' : character(shown),
                                parts: c.parts.map(([name = '', x, y]) => (Number(x) || Number(y) ? `${name}, ${by(Number(x) || 0, Number(y) || 0)}` : name)).join('; '),
                            },
                            places: { name: { offset: c.at, length: c.length } },
                        };
                    }),
                    composites.length
                )
            );
        }

        return {
            title: main.title,
            summary: (
                [
                    ['Font', said.get('FontName') ?? ''],
                    ['Full name', said.get('FullName') ?? ''],
                    ['Family', said.get('FamilyName') ?? ''],
                    ['Weight', said.get('Weight') ?? ''],
                    ['Font’s version', said.get('Version') ?? ''],
                    ['Characters', chars.length ? n(chars.length) : ''],
                    ['Kerning pairs', pairs.length ? n(pairs.length) : ''],
                    ['Encoding', said.has('EncodingScheme') ? KEYS.EncodingScheme[3]!(said.get('EncodingScheme')!) : ''],
                    ['Notice', said.get('Notice') ?? ''],
                    ['Version of the format', glimpse(first.rest, 20)],
                    ['Size', bytesLabel(data.length)],
                ] as [string, string][]
            ).filter(([, v]) => v),
            fields,
            preview: items.length === 1 ? items[0].preview : items.length ? { kind: 'stack', items } : undefined,
            end,
            warnings: [...new Set(warnings)],
        };
    },
};

/** Characters that are named twice, and names of characters that aren't there. */
function checkNames(chars: Char[], pairs: { first: string; second: string }[], composites: { parts: string[][] }[], warnings: string[]): void {
    if (!chars.length) return;
    // (One character can have two codes, as a space does, and a line for each: that they give the same width is what matters.)
    const names = new Map<string, number | null>();
    const twice = new Set<string>();
    const codes = new Set<number>();
    const shared = new Set<number>();
    for (const c of chars) {
        if (c.name && names.has(c.name) && names.get(c.name) !== c.width) twice.add(c.name);
        else names.set(c.name, c.width);
        if (c.code === null || c.code < 0) continue;
        if (codes.has(c.code)) shared.add(c.code);
        codes.add(c.code);
    }
    const some = (s: Iterable<string>) => {
        const all = [...s];
        return `${all.slice(0, 4).map(quoted).join(', ')}${all.length > 4 ? '…' : ''}`;
    };
    if (twice.size) warnings.push(`It gives ${plural(twice.size, 'character')} two different widths: ${some(twice)}. Programs may take either.`);
    if (shared.size) warnings.push(`It gives ${plural(shared.size, 'code')} to more than one character: ${some([...shared].map(String))}.`);
    const unknown = (list: Iterable<string>, what: string) => {
        const out = new Set<string>();
        for (const name of list) if (name && !names.has(name) && !name.startsWith('<')) out.add(name);
        if (out.size) warnings.push(`Its ${what} name ${plural(out.size, 'character')} it has no width for: ${some(out)}.`);
    };
    unknown(
        (function* () {
            for (const p of pairs) yield* [p.first, p.second];
        })(),
        'kerning pairs'
    );
    unknown(
        (function* () {
            for (const c of chars) for (const l of c.ligatures) yield* l;
        })(),
        'ligatures'
    );
    unknown(
        (function* () {
            for (const c of composites) for (const p of c.parts) yield p[0];
        })(),
        'accented letters'
    );
}

export default parser;
