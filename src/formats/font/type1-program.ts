import { bytesLabel, field } from '../../core/bytes';
import { glimpse } from '../../core/field-reader';
import { Listed, type Room } from '../../core/listed';
import type { Field } from '../../core/types';
import { glyphText, standardName } from './glyph-names';
import { character, n, plural } from './table';
import { decrypt } from './type1';
import { commandField, commandsOf, commandText, isKnown, type Command } from './type1-commands';

/**
 * A Type 1 font's program read as PostScript, statement by statement, without running it. A font is a dictionary: what
 * the program does is fill it in, "/FontName /Courier def" at a time (Adobe Type 1 Font Format, chapter 2). Chapter 10
 * keeps fonts to these forms, since Adobe Type Manager and the programs after it look for them as text. What isn't in
 * one of them is code, shown as it is.
 */

export interface Glyph {
    name: string;
    /** Its charstring, decrypted. */
    code: Uint8Array;
    /** Where its entry is in the program. */
    at: number;
    length: number;
    commands: Command[];
}

export interface Program {
    fields: Field[];
    /** What the font dictionary, its FontInfo and its Private dictionary say, by key: text without its parentheses, the rest as written. */
    said: Map<string, string>;
    /** Every UniqueID it gives, but for a base font's. */
    ids: string[];
    /** What the first line says: the font's name and version. */
    header: { name: string; version: string } | null;
    /** Each code's glyph name; null when it's the standard encoding. */
    encoding: Map<number, string> | null;
    encodingName: string;
    glyphs: Glyph[];
    subrs: (Uint8Array | undefined)[];
    /** Where each charstring's bytes are in the program. */
    charstrings: { from: number; to: number }[];
    /** PostScript words it uses that have nothing to do with fonts, and what each does. */
    odd: Map<string, string>;
    /** The name of the font it's made from, when it has the whole of that in it. */
    base: string;
    problems: string[];
    /** The program as text, its charstrings written as commands, cut at `most` characters. */
    text(most: number): { text: string; cut: boolean };
}

type Kind = 'name' | 'word' | 'number' | 'string' | 'procedure' | 'array' | 'comment';
interface Token {
    kind: Kind;
    at: number;
    end: number;
}

const SPACE = new Set([0, 9, 10, 12, 13, 32]);
const DELIMITER = new Set([40, 41, 47, 60, 62, 91, 93, 123, 125, 37]);
const latin = new TextDecoder('windows-1252');

/** What's in a PostScript string, its escapes undone. */
const unescape = (s: string) =>
    s.replace(/\\(?:([0-7]{1,3})|\r\n|([^]))/g, (_, octal?: string, c?: string) => {
        if (octal) return latin.decode(Uint8Array.of(parseInt(octal, 8) & 255));
        if (c === undefined || c === '\n' || c === '\r') return '';
        return ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' } as Record<string, string>)[c] ?? c;
    });

/** Words that reach outside a font: files, other programs, the printer's settings. */
const ODD: Record<string, string> = {
    deletefile: 'deletes a file',
    renamefile: 'renames a file',
    file: 'opens a file',
    run: 'runs another PostScript file',
    filenameforall: 'lists files',
    startjob: 'changes the printer for the jobs after this one',
    exitserver: 'changes the printer for the jobs after this one',
    setdevparams: 'changes the printer’s settings',
    setsystemparams: 'changes the printer’s settings',
    setpassword: 'changes the printer’s password',
    setpagedevice: 'changes the printer’s page settings',
    getenv: 'reads the computer’s settings',
    '.forceput': 'gets past Ghostscript’s protections',
    '.libfile': 'opens a file',
    putdeviceprops: 'changes the output device',
};

const num = (v: string) => (/^[+-]?\d+$/.test(v) ? n(Number(v)) : v);
const yes = (v: string) => (v === 'true' ? 'Yes' : v === 'false' ? 'No' : v);
/** A list of lists, as a multiple master font's each have one value from each design: "1, 2; 3, 4". */
const nested = (v: string) => (/[[{]\s*[[{]/.test(v) ? [...v.matchAll(/[[{]([^[\]{}]*)[\]}]/g)].map((m) => m[1].trim().split(/\s+/).join(', ')).join('; ') : null);
const listed = (v: string) => {
    const each = nested(v);
    if (each !== null) return each;
    const items = v.replace(/[[\]{}]/g, ' ').trim();
    return items ? items.split(/\s+/).join(', ') : 'None';
};
const pairs = (v: string) => {
    const each = nested(v);
    if (each !== null) return each;
    const items = v
        .replace(/[[\]{}]/g, ' ')
        .trim()
        .split(/\s+/)
        .filter(Boolean);
    return items.length ? items.flatMap((x, i) => (i % 2 ? [] : [items[i + 1] === undefined ? x : `${x} to ${items[i + 1]}`])).join(', ') : 'None';
};
const named = (v: string) => `“${v.replace(/^\//, '')}”`;

/** The keys a font's dictionaries have: what each is called in words, what it's for, and its value in words. */
const KEYS: Record<string, [name: string, note: string, show?: (v: string) => string]> = {
    // FontInfo
    version: ['Version', 'The font’s version, as its maker counts them.'],
    Notice: ['Trademark or copyright', 'Whose font it is.'],
    Copyright: ['Copyright', 'Whose font it is.'],
    FullName: ['Full name', 'The name to show people.'],
    FamilyName: ['Family', 'The typeface this font is one style of.'],
    Weight: ['Weight', 'How heavy its strokes are, in the maker’s words.'],
    BaseFontName: ['Made from', 'The font this one was made from.'],
    ItalicAngle: ['Slant', 'In degrees, counted backwards from upright: an italic that leans right is negative.', (v) => `${v}°`],
    isFixedPitch: ['All one width', 'Whether every glyph is as wide as the others, as a typewriter’s are.', yes],
    UnderlinePosition: ['Underline’s place', 'Where the middle of an underline goes, from the baseline, in the font’s units.', num],
    UnderlineThickness: ['Underline’s thickness', 'In the font’s units.', num],
    BlendDesignPositions: ['Designs’ places', 'Where each of a multiple master font’s designs is on each of its axes, from 0 to 1.'],
    BlendDesignMap: ['Axes’ scales', 'What a multiple master font’s axes are numbered in, for the person choosing: each from its number to a place from 0 to 1.'],
    BlendAxisTypes: ['Axes', 'What a multiple master font can be made more or less of.'],
    FSType: ['Embedding', 'Whether it may be embedded in documents, by the numbers OpenType’s fsType uses.', num],
    OrigFontType: ['Made from', 'What kind of font this was converted from.'],
    OrigFontName: ['Made from', 'The font this was converted from.'],
    OrigFontStyle: ['Style it was made from', 'The style of the font this was converted from.'],
    em: ['Units per em', 'How many of its units its size is: FontForge writes it down.', num],
    ascent: ['Ascent', 'How much of its size is above the baseline: FontForge writes it down.', num],
    descent: ['Descent', 'How much of its size is below the baseline: FontForge writes it down.', num],
    // The font
    FontName: ['Font’s name', 'What PostScript programs ask for it by.', named],
    PaintType: ['How it’s painted', '0 fills the outlines; 2 draws along them.', (v) => ({ 0: 'Filled', 2: 'Outlined' })[v] ?? v],
    FontType: ['Kind of font', '1 is a Type 1 font: outlines as charstrings.', (v) => (v === '1' ? 'Type 1' : v)],
    FontMatrix: ['Scale', 'Turns the font’s units into its size: 0.001 makes 1,000 of them one size high. The other numbers can slant or move it.', listed],
    FontBBox: ['Bounds', 'The box every glyph fits in when they’re all drawn from one spot: left, bottom, right and top, in the font’s units.', listed],
    UniqueID: ['Unique number', 'A number Adobe gave out, different for every font, so that a printer that has already drawn a glyph can use it again.', num],
    XUID: ['Extended unique number', 'A longer unique number: the first one says whose numbers they are.', listed],
    StrokeWidth: ['Outline’s thickness', 'For a font that’s drawn along its outlines, in the font’s units.', num],
    Metrics: ['Other widths', 'Widths to use in place of the glyphs’ own.'],
    WeightVector: ['How its designs are mixed', 'How much of each of a multiple master font’s designs it’s drawn with. They add up to 1.', listed],
    $Blend: ['How it mixes designs', 'Code that works out one number from each design’s.', () => 'PostScript code'],
    NormalizeDesignVector: ['Axes to places', 'Code that turns the numbers people choose on a multiple master font’s axes into places from 0 to 1.', () => 'PostScript code'],
    ConvertDesignVector: ['Places to a mix', 'Code that turns places on the axes into how much of each design to use.', () => 'PostScript code'],
    BuildCharArray: ['Room to work in', 'Numbers the font’s own subroutines keep while they work out a mix of designs.', () => 'A list of numbers'],
    CDV: ['Subroutine for a mix', 'The subroutine that turns places on the axes into how much of each design to use.', num],
    NDV: ['Subroutine for places', 'The subroutine that turns the numbers people choose on the axes into places from 0 to 1.', num],
    DesignVector: ['Where it is on its axes', 'The place on each axis this copy of a multiple master font is made for.', listed],
    NormDesignVector: ['Where it is on its axes, from 0 to 1', 'The place on each axis this copy of a multiple master font is made for.', listed],
    // Private
    BlueValues: [
        'Lines glyphs stand on and reach',
        'Ranges of height in pairs: the baseline first, then such as the tops of the small letters and the capitals. What falls in one is drawn level with the rest at small sizes, so a round O isn’t a pixel taller than an H.',
        pairs,
    ],
    OtherBlues: ['Lines glyphs hang down to', 'Ranges of height below those, in pairs: where a p or a g ends.', pairs],
    FamilyBlues: ['The family’s lines', 'The same ranges in the family’s main style, so that bold and italic line up with it.', pairs],
    FamilyOtherBlues: ['The family’s lower lines', 'The same ranges in the family’s main style, below the baseline.', pairs],
    BlueScale: ['Size where the lines stop mattering', 'Below this size glyphs are made level with each other. It’s given as the height of one unit in pixels.'],
    BlueShift: ['Overshoot always shown', 'How far past a line, in units, a round shape has to reach for it to be shown past that line at small sizes.', num],
    BlueFuzz: ['Lines’ slack', 'How many units outside a line’s range still count as in it.', num],
    StdHW: ['Usual level stroke', 'How thick most level strokes are, in the font’s units.', listed],
    StdVW: ['Usual upright stroke', 'How thick most upright strokes are, in the font’s units.', listed],
    StemSnapH: ['Common level strokes', 'The thicknesses level strokes often have, which are made the same when they’re nearly so.', listed],
    StemSnapV: ['Common upright strokes', 'The thicknesses upright strokes often have, which are made the same when they’re nearly so.', listed],
    ForceBold: ['Keep it bold', 'Whether to thicken strokes that would be one pixel wide, so that bold still looks bold.', yes],
    ForceBoldThreshold: ['When to keep it bold', 'For a multiple master font: how much of it must come from bold designs for that.'],
    LanguageGroup: [
        'Kind of writing',
        '0 for Latin, Greek, Cyrillic and the like; 1 for Chinese, Japanese and Korean, whose glyphs have many strokes to keep apart.',
        (v) => ({ 0: 'Latin, Greek, Cyrillic and the like', 1: 'Chinese, Japanese and Korean' })[v] ?? v,
    ],
    RndStemUp: ['Round strokes up', 'How older printers were told what the kind of writing now says.', yes],
    ExpansionFactor: ['How much glyphs may grow', 'The most a glyph may be stretched to keep its strokes apart.'],
    lenIV: ['Random bytes', 'How many random bytes each charstring starts with, from before it was encrypted. 4 when this isn’t here.', num],
    MinFeature: ['Smallest feature', 'Always 16 16: printers need it there.', listed],
    password: ['Password', 'Always 5839: printers need it there. It protects nothing.', (v) => v],
    RD: ['Word for reading bytes', 'The procedure that reads a charstring’s bytes: the font has a short word for it, as it’s used for every glyph.'],
    '-|': ['Word for reading bytes', 'The procedure that reads a charstring’s bytes: the font has a short word for it, as it’s used for every glyph.'],
    ND: ['Word for “define”', 'The procedure that puts a glyph in the dictionary and closes it to reading.'],
    '|-': ['Word for “define”', 'The procedure that puts a glyph in the dictionary and closes it to reading.'],
    NP: ['Word for “put”', 'The procedure that puts a subroutine in the list and closes it to reading.'],
    '|': ['Word for “put”', 'The procedure that puts a subroutine in the list and closes it to reading.'],
    OtherSubrs: [
        'Printer’s subroutines',
        'PostScript procedures the charstrings call on for what they can’t do themselves: flex, and changing hints. Printers and font programs have their own versions, and go by each one’s place in the list.',
        () => 'PostScript code',
    ],
    Erode: ['Stroke thinning', 'Code old printers made small glyphs’ strokes thinner with.', () => 'PostScript code'],
    FID: ['Font’s place in the printer', 'Put there by a printer.'],
    Encoding: ['Encoding', 'Which glyph each character code shows.'],
};

const GROUPS: Record<string, [name: string, note: string]> = {
    FontInfo: ['About the font', 'What people and programs are told about it: a printer doesn’t need it.'],
    Private: [
        'Hints and subroutines',
        'What a printer needs to draw it well at small sizes, and the pieces its glyphs share. Encrypted so that it couldn’t be read casually; the key has been public since 1990.',
    ],
    Blend: ['Each design’s values', 'For a multiple master font: what the other dictionaries say, for each of its designs.'],
    Metrics: ['Other widths', 'Widths to use in place of the glyphs’ own.'],
};

/** What a structuring comment ("%%Title: …") says. */
const COMMENTS: Record<string, [name: string, note: string]> = {
    Title: ['Title', 'A comment: a printer skips it.'],
    Creator: ['Made with', 'The program that made the file. A comment: a printer skips it.'],
    CreationDate: ['Made on', 'A comment: a printer skips it.'],
    VMusage: ['Memory it takes', 'How many bytes of a printer’s memory the font takes: when it’s already there, and when it isn’t.'],
    EndComments: ['End of the comments', 'The comments about the file as a whole are over.'],
    BeginResource: ['Start of the font', 'For programs that put fonts into documents.'],
    EndResource: ['End of the font', 'For programs that put fonts into documents.'],
    EOF: ['End of the file', 'A comment: a printer skips it.'],
};

const MOST_GLYPHS = 65_536;

export function readProgram(data: Uint8Array, sealed: { from: number; to: number } | null): Program {
    const str = (from: number, to: number) => latin.decode(data.subarray(from, to));
    const said = new Map<string, string>();
    const ids: string[] = [];
    const problems: string[] = [];
    const glyphs: Glyph[] = [];
    const subrs: (Uint8Array | undefined)[] = [];
    const odd = new Map<string, string>();
    /** The charstrings' bytes, and the commands to show in their place. */
    const binary: { from: number; to: number; commands: Command[]; skipped: number }[] = [];
    let encoding: Map<number, string> | null = null;
    let encodingName = '';
    let header: Program['header'] = null;
    let room: Room = { fields: 30_000, files: 2_000 };
    /** Words that end a statement: the format's own, and those the font makes for itself. */
    const enders = new Set(['def', 'put', 'ND', '|-', 'NP', '|']);

    /** Whether what's being read is the font this one is made from, kept inside it, and that font's name. */
    let inBase = false;
    let base = '';

    let at = 0;
    let limit = data.length;
    // Reading the same bytes over and over, looking for an end that isn't there, is stopped by a count of bytes read.
    let work = data.length * 12 + 1_000_000;

    const skip = () => {
        while (at < limit && SPACE.has(data[at])) at++;
    };
    /** The end of the line at `p`, its line break not counted. */
    const lineEnd = (p: number) => {
        while (p < limit && data[p] !== 10 && data[p] !== 13) p++;
        return p;
    };
    /** The end of a balanced string, procedure or array that opens at `p`; -1 when it doesn't close. */
    const closes = (p: number): number => {
        const from = p;
        let depth = 0;
        let strings = 0;
        for (; p < limit; p++) {
            const b = data[p];
            if (strings) {
                if (b === 92) p++;
                else if (b === 40) strings++;
                else if (b === 41 && !--strings && !depth) break;
            } else if (b === 40) strings = 1;
            else if (b === 37) p = lineEnd(p);
            else if (b === 123 || b === 91) depth++;
            else if ((b === 125 || b === 93) && !--depth) break;
        }
        work -= p - from;
        return p < limit ? p + 1 : -1;
    };
    const next = (): Token | null => {
        skip();
        if (at >= limit || work <= 0) return null;
        const from = at;
        const b = data[at];
        let kind: Kind = 'word';
        if (b === 37) {
            at = lineEnd(at);
            kind = 'comment';
        } else if (b === 40 || b === 123 || b === 91) {
            const end = closes(at);
            at = end < 0 ? at + 1 : end;
            if (end >= 0) kind = b === 40 ? 'string' : b === 123 ? 'procedure' : 'array';
        } else if (b === 60 && data[at + 1] !== 60) {
            const end = data.subarray(at, Math.min(limit, at + 65_536)).indexOf(62);
            at = end < 0 ? at + 1 : at + end + 1;
            if (end >= 0) kind = 'string';
        } else {
            at++;
            if (b === 47 && data[at] === 47) at++;
            if (b === 47 || !DELIMITER.has(b)) while (at < limit && !SPACE.has(data[at]) && !DELIMITER.has(data[at])) at++;
            if (b === 47) kind = 'name';
            else if (/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(str(from, Math.min(at, from + 40)))) kind = 'number';
        }
        work -= at - from + 1;
        return { kind, at: from, end: at };
    };
    const textOf = (t: Token) => str(t.at, t.end);
    /** The next tokens, without moving on. */
    const peek = (count: number): Token[] => {
        const from = at;
        const out: Token[] = [];
        for (let i = 0; i < count; i++) {
            const t = next();
            if (!t) break;
            out.push(t);
            if (t.kind === 'comment') break;
        }
        at = from;
        return out;
    };
    const words = (tokens: Token[]) => tokens.map((t) => (t.kind === 'word' || t.kind === 'number' ? textOf(t) : t.kind));
    /** Takes the words next in the file while they're among these. */
    const takeWords = (...among: string[]) => {
        for (;;) {
            const [t] = peek(1);
            if (!t || t.kind !== 'word' || !among.includes(textOf(t))) return;
            at = t.end;
        }
    };
    /** Takes one `end`, which closes one dictionary: the next closes the one around it. */
    const takeEnd = () => {
        const [t] = peek(1);
        if (t?.kind === 'word' && textOf(t) === 'end') at = t.end;
    };
    /** A field from `from` to where the next thing starts: what's between belongs to it. */
    const made = (name: string, from: number, value?: string, note?: string, term?: string, raw?: string): Field => {
        skip();
        return field(name, from, at - from, value, note, term, raw);
    };
    const code = (from: number): Field => {
        skip();
        const s = str(from, Math.min(at, from + 2000)).trim();
        return field('Code', from, at - from, glimpse(s, 120), 'PostScript a printer carries out. It isn’t run here.', 'code', s);
    };

    const comment = (from: number): Field => {
        const s = str(from, at);
        const first = /^%!(PS-AdobeFont|FontType1)-?([\d.]*):?\s*(\S*)\s*(.*)$/.exec(s);
        if (first && !header) {
            header = { name: first[3], version: first[4].trim() };
            return made(
                'First line',
                from,
                `Type 1 font${first[3] ? `, ${first[3]}${header.version ? `, version ${header.version}` : ''}` : ''}`,
                'Says what the file is: “%!” starts a PostScript program, and the rest says it’s a Type 1 font, which, and its version.',
                '%!',
                s
            );
        }
        if (/^%!/.test(s)) return made('First line', from, s.slice(2), 'Says that this is a PostScript program.', '%!', s);
        const m = /^%%([A-Za-z]+):?\s*(.*)$/.exec(s);
        const known = m && Object.hasOwn(COMMENTS, m[1]) ? COMMENTS[m[1]] : null;
        if (m && known) return made(known[0], from, m[2].trim() || undefined, known[1], `%%${m[1]}`, s);
        return made('Comment', from, s.replace(/^%+\s*/, '').trim(), 'A note for people: a printer skips it.', '%', s);
    };

    /** A charstring: its length, the word that reads it, one space, then its bytes, encrypted. `at` is at the length. */
    const charstring = (): { fields: () => Field[]; code: Uint8Array; commands: Command[] } | null => {
        const from = at;
        const size = next();
        const read = size?.kind === 'number' ? next() : null;
        const length = size ? Number(textOf(size)) : -1;
        // (Numbers aside, any word will do: RD and -| are only the usual ones.)
        if (!size || !read || read.kind !== 'word' || !Number.isInteger(length) || length < 0 || read.end + 1 + length > limit) {
            at = from;
            return null;
        }
        const body = read.end + 1;
        at = body + length;
        const said4 = Number(said.get('lenIV') ?? 4);
        const random = said4 >= 0 ? Math.min(said4, length) : 0;
        const plain = said4 >= 0 ? decrypt(data.subarray(body, at), 4330, random) : data.subarray(body, at);
        const commands = commandsOf(plain);
        binary.push({ from: body, to: at, commands, skipped: random });
        const word = textOf(read);
        return {
            code: plain,
            commands,
            fields: () => [
                field('Length', from, read.at - from, bytesLabel(length), 'How many bytes follow the space after the next word.', undefined, length),
                field('Read the bytes', read.at, body - read.at, word, 'The font’s word for reading that many bytes. One space ends it.', 'RD', word),
                ...(random
                    ? [
                          field(
                              'Random bytes',
                              body,
                              random,
                              bytesLabel(random),
                              'Put in front before it was encrypted, so that two glyphs that start alike don’t look alike encrypted. They’re skipped.',
                              'lenIV'
                          ),
                      ]
                    : []),
                ...commands.map((c) => commandField(c, body + random, (code) => `“${standardName(code) ?? `code ${code}`}”`)),
            ],
        };
    };

    /** The words after a charstring that store it. */
    const stored = (from: number): Field => made('Store it', from, str(from, at).trim(), 'Puts it in the font, and closes it to reading.', 'ND', str(from, at).trim());

    const readSubrs = (from: number): Field => {
        const [count] = peek(1);
        at = count.end;
        next(); // array
        const declared = Number(textOf(count));
        const parts: Field[] = [made('Start', from, `Room for ${n(declared)}`, 'Makes the list the subroutines go in.', '/Subrs', str(from, at).trim())];
        const list = new Listed('More subroutines', 'Subrs', { ...room, files: 1_000 });
        let found = 0;
        const given = new Set<number>();
        for (;;) {
            const start = at;
            const t = peek(2);
            if (t.length < 2 || textOf(t[0]) !== 'dup' || t[1].kind !== 'number') break;
            at = t[1].end;
            const index = Number(textOf(t[1]));
            skip();
            const numbered = at;
            const c = charstring();
            if (!c || !Number.isInteger(index) || index < 0 || index >= MOST_GLYPHS) {
                at = start;
                problems.push(`Its subroutine ${n(found)} doesn’t fit: its length is wrong, or the font is damaged.`);
                break;
            }
            const after = at;
            // "NP", or "noaccess put" in full.
            const end = next();
            if (end && textOf(end) === 'noaccess') takeWords('put');
            const last = stored(after);
            // (A base font's are the same ones over again.)
            if (given.has(index)) problems.push(`It gives subroutine ${n(index)} more than once.`);
            given.add(index);
            if (!inBase || !subrs[index]) subrs[index] = c.code;
            found++;
            list.add(field(`Subroutine ${n(index)}`, start, at - start, plural(c.commands.length, 'command'), subrNote(index, c.commands), `dup ${index}`), () => [
                field('Number', start, numbered - start, n(index), 'Its place in the list: what glyphs call it by.', 'dup', index),
                ...c.fields(),
                last,
            ]);
        }
        if (found > declared) problems.push(`It makes room for ${plural(declared, 'subroutine')}, but has ${n(found)}: a printer would stop there.`);
        room = { ...list.spare, files: room.files };
        parts.push(...list.fields);
        const end = at;
        takeWords('ND', '|-', 'noaccess', 'readonly', 'executeonly', 'def', 'put');
        if (at > end) parts.push(made('End', end, 'The list is done', 'Stores the list in the font, closed to reading.', 'ND', str(end, at).trim()));
        skip();
        return {
            ...field(
                'Subroutines',
                from,
                at - from,
                plural(found, 'subroutine'),
                'Pieces of outline, and sets of hints, that several glyphs share. The first four are always the same, for flex and for changing hints.',
                'Subrs'
            ),
            children: parts,
        };
    };

    const readGlyphs = (from: number): Field => {
        const [count] = peek(1);
        at = count.end;
        const declared = Number(textOf(count));
        takeWords('dict', 'dup', 'begin');
        const parts: Field[] = [made('Start', from, `Room for ${n(declared)}`, 'Makes the dictionary the glyphs go in.', '/CharStrings', str(from, at).trim())];
        const list = new Listed('More glyphs', 'CharStrings', { ...room, files: 3_000 });
        const before = glyphs.length;
        for (;;) {
            const start = at;
            const t = next();
            if (!t) break;
            if (t.kind === 'comment') {
                parts.push(comment(start));
                continue;
            }
            if (t.kind !== 'name') {
                at = start;
                break;
            }
            const name = str(t.at + 1, t.end);
            skip();
            const named_ = at;
            const c = charstring();
            if (!c || glyphs.length >= MOST_GLYPHS) {
                at = start;
                problems.push(`Its glyph “${name}” doesn’t fit: its length is wrong, or the font is damaged. The glyphs after it aren’t read.`);
                break;
            }
            const after = at;
            const end = next();
            if (end && textOf(end) === 'noaccess') takeWords('def');
            else if (end && textOf(end) === 'end') at = after;
            const last = after < at ? stored(after) : null;
            const text = glyphText(name);
            glyphs.push({ name, code: c.code, at: start, length: at - start, commands: c.commands });
            list.add(
                field(
                    `Glyph “${name}”`,
                    start,
                    at - start,
                    plural(c.commands.length, 'command'),
                    name === '.notdef' ? 'What’s shown for a character the font doesn’t have.' : text && [...text].length === 1 ? `Draws ${character(text.codePointAt(0)!)}.` : undefined,
                    `/${name}`
                ),
                () => [field('Name', start, named_ - start, `“${name}”`, 'What the encoding, and programs, call the glyph by.', undefined, `/${name}`), ...c.fields(), ...(last ? [last] : [])]
            );
        }
        const found = glyphs.length - before;
        if (found > declared) problems.push(`It makes room for ${plural(declared, 'glyph')}, but has ${n(found)}: a PostScript Level 1 printer would stop there.`);
        room = { ...list.spare, files: room.files };
        parts.push(...list.fields);
        const end = at;
        takeEnd();
        if (at > end) parts.push(made('End', end, 'The glyphs are done', 'Closes the dictionary.', 'end', str(end, at).trim()));
        skip();
        return {
            ...field('Glyphs', from, at - from, plural(found, 'glyph'), 'Each glyph’s outline, by its name: a charstring, encrypted again on its own.', 'CharStrings'),
            children: parts.sort((a, b) => a.offset - b.offset),
        };
    };

    const codeOf = (s: string) => (s.includes('#') ? parseInt(s.slice(s.indexOf('#') + 1), Number(s.slice(0, s.indexOf('#'))) || 10) : Number(s));

    const readEncoding = (from: number): Field | null => {
        const t = peek(3);
        if (!t.length) return null;
        const first = textOf(t[0]);
        const about: [string, string] = ['Encoding', 'Which glyph each character code shows. Programs can give the font another.'];
        if (t[0].kind === 'word' && /Encoding$/.test(first)) {
            at = t[0].end;
            encodingName = first;
            takeWords('readonly', 'def');
            if (first !== 'StandardEncoding') encoding = new Map();
            return made(about[0], from, first === 'StandardEncoding' ? 'Adobe’s standard encoding' : first, about[1], 'Encoding', first);
        }
        if (t[0].kind === 'array') {
            // The names one after another, from code 0.
            encoding = new Map();
            let code = 0;
            for (const m of first.matchAll(/\/([^\s/[\]{}()<>%]*)/g)) if (code < 256) encoding.set(code++, m[1]);
            at = t[0].end;
            takeWords('readonly', 'def');
            encodingName = 'Its own';
            return made(about[0], from, `Its own: ${plural([...encoding.values()].filter((g) => g !== '.notdef').length, 'code')}`, about[1], 'Encoding');
        }
        if (words(t)[1] !== 'array') return null;
        at = t[1].end;
        const own = (encoding = new Map<number, string>());
        encodingName = 'Its own';
        const parts: Field[] = [made('Start', from, `Room for ${textOf(t[0])}`, 'Makes the list the glyphs’ names go in.', 'array', str(from, at).trim())];
        const list = new Listed('More codes', 'Encoding', { ...room, files: 300 });
        for (;;) {
            const start = at;
            const a = next();
            if (!a) break;
            if (a.kind === 'comment') {
                list.add(comment(start), () => []);
                continue;
            }
            if (a.kind === 'number') {
                // 0 1 255 {1 index exch /.notdef put} for
                const loop = peek(4);
                if (words(loop).at(-1) !== 'for') {
                    at = start;
                    break;
                }
                at = loop.at(-1)!.end;
                parts.push(made('Fill it', start, 'Every code shows “.notdef”', 'What a code shows unless it’s given a glyph below.', 'for', str(start, at).trim()));
                continue;
            }
            const entry = peek(3);
            // (One font's "put" can run into the next "dup": putdup.)
            if (textOf(a) !== 'dup' || entry.length < 3 || entry[1].kind !== 'name' || textOf(entry[2]) !== 'put') {
                at = start;
                break;
            }
            at = entry[2].end;
            const code = codeOf(textOf(entry[0]));
            const name = str(entry[1].at + 1, entry[1].end);
            if (code >= 0 && code < 256) own.set(code, name);
            else problems.push(`Its encoding gives a glyph to code ${textOf(entry[0])}, but codes go from 0 to 255.`);
            list.add(made(`Code ${n(code)}${code > 32 && code < 127 ? ` (${String.fromCharCode(code)})` : ''}`, start, `“${name}”`, undefined, `dup ${textOf(entry[0])}`, `/${name}`), () => []);
        }
        room = { ...list.spare, files: room.files };
        parts.push(...list.fields);
        const end = at;
        takeWords('readonly', 'def', 'noaccess');
        if (at > end) parts.push(made('End', end, 'The encoding is done', 'Stores it in the font.', 'def', str(end, at).trim()));
        skip();
        return {
            ...field(about[0], from, at - from, `Its own: ${plural([...own.values()].filter((g) => g !== '.notdef').length, 'code')}`, about[1], 'Encoding'),
            children: parts.sort((a, b) => a.offset - b.offset),
        };
    };

    /** "/Key value def": `at` is after the key. Null when no word ends it. */
    const definition = (from: number, key: string): Field | null => {
        const tokens: Token[] = [];
        for (let i = 0; i < 400; i++) {
            const t = next();
            if (!t) break;
            const w = t.kind === 'word' ? textOf(t) : '';
            if (w === 'begin' || w === 'eexec' || w === 'dict') break;
            tokens.push(t);
            // (A bare word is PostScript to carry out, "/shareddict where", but for the few that stand for a value.)
            if (tokens.length === 1 && w && !enders.has(w) && !['true', 'false', 'null'].includes(w)) break;
            if (!enders.has(w)) continue;
            const v = tokens[0];
            const raw = tokens.length > 1 ? textOf(v) : '';
            const inner = v.kind === 'string' && raw.startsWith('(') ? unescape(raw.slice(1, -1)) : raw;
            // The words the font makes for storing things end its statements too.
            if (v.kind === 'procedure' && /\b(def|put)\s*\}$/.test(raw) && /^\{\s*(noaccess|readonly|executeonly|\s)*/.test(raw) && raw.length < 60) enders.add(key);
            const known = Object.hasOwn(KEYS, key) ? KEYS[key] : undefined;
            if (key === 'UniqueID' && !inBase) ids.push(inner);
            if (!said.has(key) && inner.length < 100_000) said.set(key, inner);
            // (What a printer that can't take as many as the font gives is told to do comes after the value, as URW's fonts have it.)
            const extra = tokens.length > 1 && str(v.end, t.at).trim().length > 12;
            return made(
                known?.[0] ?? `“${key}”`,
                from,
                inner === '' && v.kind === 'string' ? '(empty)' : known?.[2] && v.kind !== 'word' ? known[2](inner) : glimpse(known?.[2] ? known[2](inner) : inner, 2000),
                `${known?.[1] ?? 'Not one of the format’s own: the program that made the font put it there.'}${extra && v.kind !== 'string' ? ' The code after it changes it for some printers.' : ''}`,
                key,
                str(v.at, Math.min(t.at, v.at + 4000)).trim()
            );
        }
        return null;
    };

    /** Statements up to the `end` that closes the dictionary they're in, or the end of the program. */
    const statements = (depth: number): Field[] => {
        const out: Field[] = [];
        /** Code goes line by line, and lines of it one after another are one. */
        const addCode = (from: number) => {
            const last = out.at(-1);
            if (last?.name === 'Code' && last.offset + last.length === from) out[out.length - 1] = code(last.offset);
            else out.push(code(from));
        };
        for (;;) {
            const from = at;
            const t = next();
            if (!t) break;
            if (t.kind === 'comment') {
                out.push(comment(from));
                continue;
            }
            const word = t.kind === 'word' ? textOf(t) : '';
            const ahead = peek(4);
            const w = words(ahead);

            // (Notices can come between these and the key they're for.)
            if (w[0] === 'comment' && word === 'dup') {
                out.push(made('Take the font', from, undefined, 'Has the font’s dictionary to hand, for what comes next to go in.', 'dup', word));
                continue;
            }
            if (w[1] === 'comment' && t.kind === 'number' && w[0] === 'index') {
                at = ahead[0].end;
                out.push(made('Take the font', from, undefined, 'Has the font’s dictionary to hand, for what comes next to go in.', 'index', str(from, at).trim()));
                continue;
            }
            // FontDirectory /Base known {…} if: skips the base font inside this one when the printer already has it.
            if (word === 'FontDirectory' && ahead[0]?.kind === 'name' && w[1] === 'known' && ahead[2]?.kind === 'procedure' && w[3] === 'if') {
                base = str(ahead[0].at + 1, ahead[0].end);
                at = ahead[3].end;
                out.push(
                    made(
                        'Skip what the printer has',
                        from,
                        `Unless it has no “${base}” yet`,
                        'This font is another one changed, usually leaned over, and has all of that font in it. A printer that already has it reads past the copy.',
                        'FontDirectory',
                        str(from, at).trim()
                    )
                );
                continue;
            }
            // FontDirectory /Name known {…} {false} ifelse, and {restore} if after the font: the same for the font itself.
            if (word === 'FontDirectory' && ahead[0]?.kind === 'name' && w[1] === 'known' && ahead[2]?.kind === 'procedure' && ahead[3]?.kind === 'procedure') {
                at = ahead[3].end;
                takeWords('ifelse');
                out.push(
                    made(
                        'Check whether the printer has it',
                        from,
                        `Looks for “${str(ahead[0].at + 1, ahead[0].end)}”`,
                        'If it does, its memory is saved here and put back after the font, as if this copy was never read.',
                        'FontDirectory',
                        str(from, at).trim()
                    )
                );
                continue;
            }
            if (t.kind === 'procedure' && w[0] === 'if' && /^\{\s*restore\s*\}$/.test(textOf(t))) {
                at = ahead[0].end;
                out.push(made('Forget this copy', from, 'If the printer already had it', 'Puts the printer’s memory back to how it was before the font.', 'restore', str(from, at).trim()));
                continue;
            }
            if (base && !inBase && !depth && t.kind === 'number' && w[0] === 'dict' && w[1] === 'begin') {
                inBase = true;
                at = from;
                const inside = statements(0);
                inBase = false;
                out.push({
                    ...field(
                        `The font it’s made from, “${base}”`,
                        from,
                        at - from,
                        undefined,
                        'The whole of it: this font’s glyphs are its glyphs, drawn with this one’s scale and slant.',
                        'Basic font'
                    ),
                    children: inside,
                });
                continue;
            }
            // dup /CharStrings /Base findfont /CharStrings get put
            if (base && word === 'dup' && ahead[0]?.kind === 'name' && textOf(ahead[0]) === '/CharStrings' && ahead[1]?.kind === 'name' && w[2] === 'findfont') {
                at = ahead[2].end;
                next();
                takeWords('get', 'put');
                out.push(
                    made('Take its glyphs', from, `From “${str(ahead[1].at + 1, ahead[1].end)}”`, 'This font has no outlines of its own: it uses that one’s.', 'CharStrings', str(from, at).trim())
                );
                continue;
            }
            // 3 index /Blend get /Private get begin: each design's values, added to what's there.
            if (t.kind === 'number' && w[0] === 'index' && ahead[1]?.kind === 'name' && textOf(ahead[1]) === '/Blend' && w[2] === 'get' && depth < 6) {
                at = ahead[2].end;
                const more = peek(3);
                if (more[0]?.kind === 'name' && words(more)[1] === 'get' && words(more)[2] === 'begin') {
                    at = more[2].end;
                    const start = made('Start', from, undefined, 'Opens that dictionary again, to put more in it.', 'begin', str(from, at).trim());
                    const inside = statements(depth + 1);
                    const end = at;
                    takeEnd();
                    if (at > end) inside.push(made('End', end, 'The dictionary is done', 'Closes it.', 'end', str(end, at).trim()));
                    skip();
                    out.push({
                        ...field('Each design’s hints', from, at - from, plural(inside.length - 1, 'part'), 'The same hints as above, for each of the multiple master font’s designs.', 'Blend'),
                        children: [start, ...inside],
                    });
                    continue;
                }
                at = t.end;
            }

            // A key, after what some fonts put before one: "dup /Private", "2 index /CharStrings", "userdict /RD".
            let key: Token | null = t.kind === 'name' ? t : null;
            if (!key && ahead[0]?.kind === 'name' && ['dup', 'userdict', 'systemdict'].includes(word)) key = ahead[0];
            if (!key && t.kind === 'number' && w[0] === 'index' && ahead[1]?.kind === 'name') key = ahead[1];
            if (key) {
                const name = str(key.at + 1, key.end);
                at = key.end;
                const after = words(peek(4));
                let made_: Field | null = null;
                if (name === 'Encoding') made_ = readEncoding(from);
                else if (name === 'Subrs' && /^\d+$/.test(after[0] ?? '') && after[1] === 'array') made_ = readSubrs(from);
                else if (name === 'CharStrings' && /^\d+$/.test(after[0] ?? '') && after[1] === 'dict') made_ = readGlyphs(from);
                else if (/^\d+$/.test(after[0] ?? '') && after[1] === 'dict' && (after[2] === 'begin' || after[3] === 'begin') && depth < 6) {
                    for (let i = after[2] === 'begin' ? 3 : 4; i; i--) next();
                    const start = made('Start', from, `Room for ${n(Number(after[0]))}`, 'Makes the dictionary, and starts putting things in it.', 'dict', str(from, at).trim());
                    const inside = statements(depth + 1);
                    const end = at;
                    takeEnd();
                    takeWords('readonly', 'noaccess', 'executeonly', ...enders);
                    if (at > end) inside.push(made('End', end, 'The dictionary is done', 'Closes it, and stores it in the font.', 'end', str(end, at).trim()));
                    skip();
                    const [called, note] = Object.hasOwn(GROUPS, name) ? GROUPS[name] : [`“${name}”`, 'A dictionary of its own.'];
                    made_ = { ...field(called, from, at - from, plural(inside.length - 1, 'part'), note, name), children: [start, ...inside] };
                } else if (/^\d+$/.test(after[0] ?? '') && after[1] === 'dict' && after[2] === 'def') {
                    for (let i = 0; i < 3; i++) next();
                    const [called, note] = Object.hasOwn(GROUPS, name) ? GROUPS[name] : [`“${name}”`, 'A dictionary of its own.'];
                    made_ = made(called, from, `Empty for now, with room for ${n(Number(after[0]))}`, note, name, str(from, at).trim());
                } else if (after[0] === 'get' && /^(dup|FontDirectory)?$/.test(word) && name === 'FontName') {
                    // dup /FontName get exch definefont pop
                    takeWords('get', 'exch', 'definefont', 'pop');
                    made_ = made('Make the font known', from, 'Under its name', 'From here on, the printer has the font: a document can ask for it by its name.', 'definefont', str(from, at).trim());
                    if (inBase) {
                        out.push(made_);
                        break;
                    }
                } else {
                    const back = at;
                    made_ = definition(from, name);
                    if (!made_) at = back;
                }
                if (made_) {
                    out.push(made_);
                    continue;
                }
                at = from;
                next();
            } else if (word === 'end' && depth) {
                at = from;
                break;
            } else if (t.kind === 'number' && w[0] === 'dict' && w[1] === 'begin') {
                at = ahead[1].end;
                out.push(made('Start the font', from, `Room for ${textOf(t)} entries`, 'Makes the font’s dictionary, which everything below goes in.', 'dict', str(from, at).trim()));
                continue;
            } else if (word === 'currentdict' && w[0] === 'end') {
                at = ahead[0].end;
                out.push(made('Keep the font', from, undefined, 'Closes the dictionary, and keeps it for the encrypted part to add to.', 'currentdict end', str(from, at).trim()));
                continue;
            } else if (word === 'currentfile' && w[0] === 'eexec') {
                at = ahead[0].end;
                out.push(
                    made('Start decrypting', from, undefined, 'The rest is encrypted: a printer decrypts it as it reads, with a key that’s the same for every font.', 'eexec', str(from, at).trim())
                );
                continue;
            } else if (word === 'mark' && w[0] === 'currentfile' && w[1] === 'closefile') {
                at = ahead[1].end;
                out.push(
                    made(
                        'Stop decrypting',
                        from,
                        undefined,
                        'The encrypted part is over. The mark is for clearing away whatever the printer reads by mistake after it.',
                        'closefile',
                        str(from, at).trim()
                    )
                );
                continue;
            } else if (word === 'cleartomark') {
                out.push(made('Clear away the zeros', from, undefined, 'Throws away the zeros above, back to the mark the encrypted part left.', 'cleartomark', word));
                continue;
            } else if (word === 'end' || ['readonly', 'noaccess', 'put', 'def'].includes(word)) {
                takeWords('end', 'readonly', 'noaccess', 'put', 'def', 'executeonly');
                out.push(made('Store the dictionaries', from, undefined, 'Closes the dictionaries still open, and puts each in the one it belongs to.', 'end', str(from, at).trim()));
                continue;
            }
            // Anything else, to the end of its line.
            const end = lineEnd(at);
            while (at < end) {
                const before = at;
                const more = next();
                if (!more || more.at >= end || more.kind === 'comment' || (more.kind === 'word' && textOf(more) === 'eexec')) {
                    at = before;
                    break;
                }
            }
            if (at === from) at++;
            addCode(from);
        }
        return out;
    };

    const part = (from: number, to: number): Field[] => {
        at = from;
        limit = to;
        const fields = statements(0);
        if (fields[0] && fields[0].offset > from) fields.unshift(field('Blank', from, fields[0].offset - from));
        if (at < to) fields.push(field('Not broken down', at, to - at, bytesLabel(to - at), 'The program makes no sense from here on, or goes on for longer than a font’s would.'));
        return fields;
    };

    const fields: Field[] = [];
    const clearEnd = sealed?.from ?? data.length;
    fields.push({
        ...field('Description', 0, clearEnd, undefined, 'What anyone can read: what the font is called, how big it is, and which glyph each character shows.', 'Clear text'),
        children: part(0, clearEnd),
    });
    if (sealed) {
        const body = Math.min(sealed.from + 4, sealed.to);
        const inside = part(body, sealed.to);
        fields.push({
            ...field('Encrypted part', sealed.from, sealed.to - sealed.from, undefined, 'The hints and the glyphs, decrypted here with the key every Type 1 font uses.', 'eexec'),
            children: [
                field(
                    'Random bytes',
                    sealed.from,
                    body - sealed.from,
                    bytesLabel(body - sealed.from),
                    'Put in front before it was encrypted, so that the same font never looks the same twice. They’re skipped.',
                    'eexec'
                ),
                ...inside,
            ],
        });
        if (sealed.to < data.length)
            fields.push({ ...field('After the glyphs', sealed.to, data.length - sealed.to, undefined, 'What a printer skips, or clears away.'), children: trailer(data, sealed.to, part) });
    }
    if (work <= 0) problems.push('It’s made so that reading it takes far longer than reading a font should: the rest isn’t broken down.');

    // Words with no business in a font: looked for in the program around the charstrings, and inside its procedures.
    const gaps: [number, number][] = [];
    let from = 0;
    for (const b of binary) {
        if (b.from > from) gaps.push([from, b.from]);
        from = b.to;
    }
    if (from < data.length) gaps.push([from, data.length]);
    for (const [a, z] of gaps) {
        const s = str(a, z);
        if (/%(pipe|os|stdin|ram|rom|disk\d*)%/i.test(s)) odd.set('%pipe%', 'starts a program, or opens a file by the computer’s own name for it');
        for (const m of bare(s).matchAll(/(?<![^\s{}[\]()<>])\.?[a-z]+(?![^\s{}[\]()<>/])/g)) if (Object.hasOwn(ODD, m[0])) odd.set(m[0], ODD[m[0]]);
    }

    return {
        fields,
        said,
        ids,
        header,
        encoding,
        encodingName,
        glyphs,
        subrs,
        charstrings: binary,
        odd,
        base,
        problems,
        text: (most) => {
            const out: string[] = [];
            let length = 0;
            let p = 0;
            const add = (s: string) => {
                out.push(s);
                length += s.length;
            };
            // (The four random bytes aren't text.)
            const plain = (a: number, z: number) => {
                if (sealed && a <= sealed.from && z >= sealed.from + 4) return str(a, sealed.from) + str(sealed.from + 4, z);
                return str(a, z);
            };
            for (const b of binary) {
                if (length > most) break;
                // "12 RD " before the bytes: the commands stand in for it.
                add(plain(p, b.from).replace(/\d+\s+\S+\s$/, '{\n'));
                add(b.commands.map((c) => `\t${commandText(c)}\n`).join('') + '\t}');
                p = b.to;
            }
            if (length <= most) add(plain(p, data.length));
            const all = out.join('').replace(/\r\n?/g, '\n');
            return { text: all.slice(0, most), cut: all.length > most };
        },
    };
}

/** A program without its comments and what's in its strings, in one pass: a "%" in a string starts no comment, nor a "(" in a comment a string. */
function bare(program: string): string {
    let out = '';
    let from = 0;
    for (let at = 0; at < program.length; at++) {
        const c = program[at];
        if (c !== '(' && c !== '%') continue;
        out += `${program.slice(from, at)} `;
        if (c === '%') while (at < program.length && program[at] !== '\n' && program[at] !== '\r') at++;
        else {
            for (let depth = 0; at < program.length; at++) {
                if (program[at] === '\\') at++;
                else if (program[at] === '(') depth++;
                else if (program[at] === ')' && !--depth) break;
            }
        }
        from = at + 1;
    }
    return out + program.slice(from);
}

/** What the subroutines every font starts with are for, when they are those. */
function subrNote(index: number, commands: Command[]): string | undefined {
    const says = commands.map(commandText).join(' ');
    if (index === 0 && says.startsWith('3 0 callothersubr')) return 'Ends a flex: the same in every font.';
    if (index === 1 && says.startsWith('0 1 callothersubr')) return 'Starts a flex: the same in every font.';
    if (index === 2 && says.startsWith('0 2 callothersubr')) return 'Takes a flex’s next point: the same in every font.';
    if (index === 3 && says === 'return') return 'Does nothing: called in place of new hints by a printer that can’t change them.';
    if (commands.some((c) => c.name && !isKnown(c.name))) return 'It has commands the format doesn’t.';
    return undefined;
}

/** The 512 zeros after the encrypted part, and what clears them away. */
function trailer(data: Uint8Array, from: number, part: (from: number, to: number) => Field[]): Field[] {
    let at = from;
    let zeros = 0;
    while (at < data.length && (data[at] === 48 || data[at] === 10 || data[at] === 13 || data[at] === 32)) if (data[at++] === 48) zeros++;
    if (!zeros) return part(from, data.length);
    const out = [
        field(
            'Zeros',
            from,
            at - from,
            plural(zeros, 'zero'),
            'There because a printer may read ahead while it decrypts: what it takes too much of is only these. The format asks for 512.',
            '512 zeros'
        ),
    ];
    return at < data.length ? [...out, ...part(at, data.length)] : out;
}
