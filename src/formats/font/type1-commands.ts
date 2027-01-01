import { field } from '../../core/bytes';
import type { Field } from '../../core/types';
import { n } from './table';

/**
 * A Type 1 font's charstrings, command by command (Adobe Type 1 Font Format, chapter 6): numbers, then what to do with
 * them. Every outline is drawn with a pen that moves from where it is, in the font's units (usually 1,000 to its size).
 * Hints say where the stems are, so they stay even at small sizes. "Other" subroutines (chapter 8, and Technical Note
 * 5015) are how the format does what was thought of after it: flex, for very shallow curves; changing the hints partway;
 * and multiple master fonts' blending.
 */
export interface Command {
    at: number;
    end: number;
    /** The command's name in the specification; empty for numbers with no command after them. */
    name: string;
    args: number[];
}

const ONE: Record<number, string> = {
    1: 'hstem', 3: 'vstem', 4: 'vmoveto', 5: 'rlineto', 6: 'hlineto', 7: 'vlineto', 8: 'rrcurveto', 9: 'closepath', 10: 'callsubr', 11: 'return', 13: 'hsbw', 14: 'endchar',
    21: 'rmoveto', 22: 'hmoveto', 30: 'vhcurveto', 31: 'hvcurveto',
}; // prettier-ignore
const TWO: Record<number, string> = { 0: 'dotsection', 1: 'vstem3', 2: 'hstem3', 6: 'seac', 7: 'sbw', 12: 'div', 16: 'callothersubr', 17: 'pop', 33: 'setcurrentpoint' };
/**
 * Arithmetic, which Adobe's later multiple master fonts have in the subroutines that work out their designs. These are in
 * no Type 1 specification: the names are t1disasm's, and most have the same numbers in Type 2 charstrings.
 */
const SUMS: Record<number, string> = {
    3: 'and', 4: 'or', 5: 'not', 8: 'store', 9: 'abs', 10: 'add', 11: 'sub', 13: 'load', 14: 'neg', 15: 'eq', 18: 'drop', 20: 'put', 21: 'get', 22: 'ifelse', 23: 'random',
    24: 'mul', 26: 'sqrt', 27: 'dup', 28: 'exch', 29: 'index', 30: 'roll',
}; // prettier-ignore
const SUM_NAMES = new Set(Object.values(SUMS));
/** A command from before the specification, which the space in some of Adobe's oldest fonts has. Font programs skip it. */
export const OBSOLETE = '15';

/** How many numbers a command takes, for those that take a set count. */
const TAKES: Record<string, number> = {
    hstem: 2,
    vstem: 2,
    vmoveto: 1,
    rlineto: 2,
    hlineto: 1,
    vlineto: 1,
    rrcurveto: 6,
    hsbw: 2,
    rmoveto: 2,
    hmoveto: 1,
    vhcurveto: 4,
    hvcurveto: 4,
    vstem3: 6,
    hstem3: 6,
    seac: 5,
    sbw: 4,
    setcurrentpoint: 2,
};

/** A charstring's commands, each with the numbers before it. `data` is already decrypted. */
export function commandsOf(data: Uint8Array): Command[] {
    const out: Command[] = [];
    let args: number[] = [];
    let start = 0;
    let at = 0;
    while (at < data.length) {
        const b = data[at++];
        if (b >= 32) {
            if (b <= 246) args.push(b - 139);
            else if (b <= 250) args.push((b - 247) * 256 + (data[at++] ?? 0) + 108);
            else if (b <= 254) args.push(-(b - 251) * 256 - (data[at++] ?? 0) - 108);
            else {
                args.push((data[at] << 24) | (data[at + 1] << 16) | (data[at + 2] << 8) | data[at + 3]);
                at += 4;
            }
            continue;
        }
        let name = ONE[b] ?? String(b);
        if (b === 12) {
            const second = data[at++] ?? -1;
            name = TWO[second] ?? SUMS[second] ?? (second < 0 ? '12' : `12 ${second}`);
        }
        out.push({ at: start, end: Math.min(at, data.length), name, args });
        start = at;
        args = [];
    }
    if (args.length) out.push({ at: start, end: data.length, name: '', args });
    return out;
}

export const isKnown = (name: string): boolean => /^[a-z]/.test(name);

/** As t1disasm writes them: a command to a line, its numbers before it. */
export const commandText = (c: Command): string => [...c.args, c.name ? (isKnown(c.name) ? c.name : `UNKNOWN_${c.name.replace(' ', '_')}`) : ''].filter((x) => x !== '').join(' ');

const across = (v: number) => `${n(Math.abs(v))} ${v < 0 ? 'left' : 'right'}`;
const upward = (v: number) => `${n(Math.abs(v))} ${v < 0 ? 'down' : 'up'}`;
const by = (x: number, y: number) => (x && y ? `${across(x)}, ${upward(y)}` : x ? across(x) : y ? upward(y) : 'Nowhere');

/** What the "other" subroutines are for. */
const OTHER: Record<number, string> = {
    0: 'Ends a flex: two curves so shallow that they’re drawn as a straight line when the font is small',
    1: 'Starts a flex: the next seven moves are its points',
    2: 'Takes a flex’s next point',
    3: 'Changes the hints, for the part of the glyph that follows',
    12: 'Lists the spaces between stems to keep even, with more to come',
    13: 'Lists the spaces between stems to keep even',
    14: 'Blends the font’s designs into 1 number',
    15: 'Blends the font’s designs into 2 numbers',
    16: 'Blends the font’s designs into 3 numbers',
    17: 'Blends the font’s designs into 4 numbers',
    18: 'Blends the font’s designs into 6 numbers',
};

/** Each command's plain name, what it says with its numbers, and what it's for. */
const WORDS: Record<string, [name: string, says: ((a: number[]) => string) | null, note: string]> = {
    hsbw: [
        'Side and width',
        (a) => `Starts ${n(a[0])} in, ${n(a[1])} wide`,
        'How far in from the left the outline starts, and how wide the glyph is: how far on the next one goes. The pen starts there, on the baseline.',
    ],
    sbw: [
        'Side and width',
        (a) => `Starts at ${n(a[0])}, ${n(a[1])}; the next glyph goes ${by(a[2], a[3]).toLowerCase()}`,
        'Where the outline starts, and how far on the next glyph goes, across and up: for writing that doesn’t run straight across.',
    ],
    seac: ['Accented letter', null, 'Made of two other glyphs: a letter, and an accent moved over it. Both are given by their codes in Adobe’s standard encoding.'],
    endchar: ['End of the glyph', null, 'The outline is done: it’s filled.'],
    closepath: ['Close the shape', null, 'Joins the shape’s end to its start.'],
    rmoveto: ['Move', (a) => by(a[0], a[1]), 'Starts a new shape, this far from where the pen is, in the font’s units.'],
    hmoveto: ['Move across', (a) => by(a[0], 0), 'Starts a new shape, this far across from where the pen is.'],
    vmoveto: ['Move up or down', (a) => by(0, a[0]), 'Starts a new shape, this far up or down from where the pen is.'],
    rlineto: ['Line', (a) => by(a[0], a[1]), 'A straight line from where the pen is.'],
    hlineto: ['Line across', (a) => by(a[0], 0), 'A level line from where the pen is.'],
    vlineto: ['Line up or down', (a) => by(0, a[0]), 'An upright line from where the pen is.'],
    rrcurveto: [
        'Curve',
        (a) => `To ${by(a[0] + a[2] + a[4], a[1] + a[3] + a[5]).toLowerCase()}`,
        'A Bézier curve, as three steps across and up: to its first control point, from there to the second, and from there to its end.',
    ],
    vhcurveto: ['Curve, upright then level', (a) => `To ${by(a[1] + a[3], a[0] + a[2]).toLowerCase()}`, 'A Bézier curve that sets off straight up or down and arrives level.'],
    hvcurveto: ['Curve, level then upright', (a) => `To ${by(a[0] + a[1], a[2] + a[3]).toLowerCase()}`, 'A Bézier curve that sets off level and arrives straight up or down.'],
    hstem: ['Level stem', (a) => `From ${n(a[0])} up, ${n(a[1])} thick`, 'A hint: there’s a level stroke here, as in the bar of an H, to be kept as thick as the others at small sizes.'],
    vstem: [
        'Upright stem',
        (a) => `From ${n(a[0])} across, ${n(a[1])} thick`,
        'A hint: there’s an upright stroke here, as in the legs of an H, to be kept as thick as the others at small sizes. Counted from where the outline starts.',
    ],
    hstem3: [
        'Three level stems',
        (a) => [0, 2, 4].map((i) => `${n(a[i])} (${n(a[i + 1])} thick)`).join(', '),
        'A hint: three level strokes, as in an E or ≡, with the spaces between them to be kept the same.',
    ],
    vstem3: [
        'Three upright stems',
        (a) => [0, 2, 4].map((i) => `${n(a[i])} (${n(a[i + 1])} thick)`).join(', '),
        'A hint: three upright strokes, as in an m, with the spaces between them to be kept the same.',
    ],
    dotsection: ['Dot', null, 'A hint that starts and ends the dot of an i, a j or an exclamation mark.'],
    callsubr: [
        'Use a subroutine',
        (a) => `Subroutine ${n(a.at(-1)!)}`,
        'Carries out one of the font’s subroutines: a piece of outline, or a set of hints, that several glyphs share. The number is its place in the list.',
    ],
    return: ['End of the subroutine', null, 'Goes back to the glyph that used it.'],
    callothersubr: [
        'Use the printer’s own subroutine',
        (a) => OTHER[a.at(-1)!] ?? `Number ${n(a.at(-1)!)}`,
        'Carries out one of the PostScript procedures in the font’s OtherSubrs, or the printer’s own version of it: its numbers, how many of them there are, and which procedure.',
    ],
    pop: ['Take back a number', null, 'Takes a number the printer’s subroutine gave back.'],
    div: ['Divide', (a) => (a.length > 1 && a.at(-1) ? `${n(a.at(-2)!)} ÷ ${n(a.at(-1)!)} = ${n(a.at(-2)! / a.at(-1)!)}` : ''), 'Divides one number by the next, for numbers that aren’t whole.'],
    setcurrentpoint: ['Set the pen’s place', null, 'Puts the pen where a flex ended, without drawing.'],
};

/** A command as a field: `at` is where its charstring starts. `letter` names a code of the standard encoding. */
export function commandField(c: Command, at: number, letter: (code: number) => string): Field {
    const f = (name: string, value: string | undefined, note: string) => field(name, at + c.at, c.end - c.at, value, note, c.name || undefined, commandText(c));
    if (!c.name) return { ...f('Numbers', c.args.map(n).join(', '), 'Numbers left for what comes after: the charstring that uses this one takes them.'), term: 'numbers' };
    const words = Object.hasOwn(WORDS, c.name) ? WORDS[c.name] : undefined;
    if (SUM_NAMES.has(c.name)) return f('Arithmetic', c.args.map(n).join(', ') || undefined, 'Works out numbers, as a small calculator would: for a multiple master font’s designs.');
    if (c.name === OBSOLETE) return f('Old command', c.args.map(n).join(', ') || undefined, 'From before the format was published, and not in its specification: programs skip it.');
    if (!words) return f('Not a known command', c.args.map(n).join(', '), 'The Type 1 format has no command with this number.');
    const [name, says, note] = words;
    // (Numbers worked out just before, by a division or a subroutine, aren't the command's own bytes: then it says what it has.)
    const whole = c.args.length >= (TAKES[c.name] ?? (says ? 1 : 0));
    if (c.name === 'seac' && whole) return f(name, `${letter(c.args[3])} with ${letter(c.args[4])} moved ${by(c.args[1] - c.args[0], c.args[2]).toLowerCase()}`, note);
    if (!whole) return f(name, c.args.length ? `With ${c.args.map(n).join(', ')}, and what was worked out before it` : says || TAKES[c.name] ? 'With what was worked out before it' : undefined, note);
    return f(name, says ? says(c.args) || undefined : undefined, note);
}
