import { bytesLabel } from '../../core/bytes';
import { minOf } from '../../core/math';
import type { FormatParser, Overlay, Preview, TableRow } from '../../core/types';
import { glyphText, standardName } from './glyph-names';
import type { PathCommand } from './raster';
import { glyphSheet } from './sheet';
import { type1Problem } from './sniff';
import { character, n, plural } from './table';
import { decrypt, outline } from './type1';
import { isKnown, OBSOLETE } from './type1-commands';
import { readPieces } from './type1-pieces';
import { type Glyph, readProgram } from './type1-program';

/**
 * Type 1 fonts, PostScript's own, from Adobe's "Adobe Type 1 Font Format" (version 1.1, 1990:
 * https://adobe-type-tools.github.io/font-tech-notes/pdfs/T1_SPEC.pdf): every laser printer's and Adobe Type Manager's
 * fonts from the 1980s on, TeX's, and the ones PDFs embed as /FontFile. A font is a PostScript program in two parts:
 * one anyone can read (its name, its encoding), and one encrypted with a key that's the same for all (its hints, and its
 * glyphs as charstrings, each encrypted again). .pfb files have it in segments (Technical Note 5040); multiple master
 * fonts and the newer hints are from Technical Note 5015.
 *
 * The program is never run. Fonts keep to a few forms, as chapter 10 asks, and those are what's read.
 *
 * As real fonts have it, and quietly accepted: bytes past 127 in the notices, no 512 zeros (PDFs leave them out),
 * names and values in any order, numbers with fractions in BlueValues.
 */

/** The text of the program shown, at most. */
const MOST_TEXT = 300_000;

const parser: FormatParser = {
    parse(data) {
        const problem = type1Problem(data);
        if (problem) throw new Error(`This isn’t a Type 1 font: ${problem}.`);
        const pieces = readPieces(data);
        const program = readProgram(pieces.program, pieces.sealed);
        const { said, glyphs, subrs, encoding } = program;
        if (!glyphs.length && !said.has('FontName')) {
            throw new Error(
                pieces.sealed ? 'This isn’t a Type 1 font: what should be its encrypted part doesn’t decrypt to one.' : 'This isn’t a Type 1 font: it has no encrypted part, and no glyphs.'
            );
        }
        const warnings = [...pieces.problems, ...program.problems];
        if (!pieces.sealed) warnings.push('It has no encrypted part, where a Type 1 font’s glyphs are.');
        else if (!glyphs.length) warnings.push('It has no glyphs: its encrypted part is damaged, or doesn’t hold what a font’s does.');

        const byName = new Map<string, Glyph>();
        const repeated = new Set<string>();
        for (const g of glyphs) {
            if (byName.has(g.name)) repeated.add(g.name);
            byName.set(g.name, g);
        }
        const shapes = new Map([...byName].map(([name, g]) => [name, g.code]));
        const numbers = (key: string) =>
            (said.get(key) ?? '')
                .replace(/[[\]{}]/g, ' ')
                .trim()
                .split(/\s+/)
                .map(Number)
                .filter(Number.isFinite);
        const weights = numbers('WeightVector').slice(0, 16);
        const widths = widthsOf([...byName.keys()], shapes, subrs, weights);
        if (glyphs.length) {
            if (!byName.has('.notdef')) warnings.push('It has no “.notdef” glyph, which every font must have for the characters it doesn’t.');
            if (repeated.size) warnings.push(`It gives ${repeated.size === 1 ? `the glyph “${[...repeated][0]}”` : plural(repeated.size, 'glyph')} more than once: the last is the one used.`);
            checkGlyphs(glyphs, subrs, byName, widths, warnings);
        }
        const ids = [...new Set(program.ids.map(Number).filter(Number.isFinite))];
        if (ids.length > 1) warnings.push(`It gives two unique numbers, ${ids.map((v) => String(v)).join(' and ')}, which should be the same: a printer could mix it up with another font.`);

        // Each code's glyph, then the glyphs with no code.
        const codes = new Map<string, number[]>();
        for (let code = 0; code < 256; code++) {
            const name = encoding ? encoding.get(code) : standardName(code);
            if (!name || name === '.notdef' || !byName.has(name)) continue;
            codes.set(name, [...(codes.get(name) ?? []), code]);
        }
        const first = (name: string) => minOf(codes.get(name) ?? [256]);
        const order = [...byName.values()].sort((a, b) => first(a.name) - first(b.name));

        const [, bottom = -200, , top = 800] = numbers('FontBBox');
        const [ascender, descender] = top > bottom ? [top, bottom] : [800, -200];
        const matrix = numbers('FontMatrix');
        const items: { title: string; preview: Preview }[] = [];
        if (glyphs.length) items.push(glyphSheet((i) => slanted(outline(order[i].name, shapes, subrs, standardName, weights).path, matrix), order.length, ascender, descender, warnings));

        const fields = pieces.place(program.fields);
        if (glyphs.length) items.push({ title: 'Glyph list', preview: glyphTable(order, codes, widths, pieces.place) });
        const shown = program.text(MOST_TEXT);
        items.push({ title: `The program, decrypted${shown.cut ? ` (its first ${n(MOST_TEXT)} characters)` : ''}`, preview: { kind: 'text', text: shown.text, maxLines: 30 } });

        const alerts = program.odd.size
            ? [
                  `It does more than a font should: its program uses ${[...program.odd].map(([word, does]) => `“${word}”, which ${does}`).join('; ')}. A font is a PostScript program, which a printer or Ghostscript carries out. It isn’t run here.`,
              ]
            : undefined;
        const master = weights.length > 1;
        return {
            title: `Font (Type 1${master ? ', multiple master' : ''})`,
            summary: (
                [
                    ['Name', said.get('FontName')?.replace(/^\//, '') ?? program.header?.name ?? ''],
                    ['Full name', said.get('FullName') ?? ''],
                    ['Family', said.get('FamilyName') ?? ''],
                    ['Weight', said.get('Weight') ?? ''],
                    ['Version', said.get('version') ?? program.header?.version ?? ''],
                    ['Made from', program.base ? `${program.base}, which is inside it` : ''],
                    ['Glyphs', n(byName.size)],
                    [
                        'Encoding',
                        encoding
                            ? `${program.encodingName === 'Its own' ? 'Its own' : program.encodingName}, ${plural(codes.size, 'glyph')} with a code`
                            : program.encodingName
                              ? 'Adobe’s standard encoding'
                              : '',
                    ],
                    ['Designs', master ? `${weights.length}, mixed ${weights.join(', ')}` : ''],
                    ['Kept as', pieces.segmented ? 'Segments, as PCs have it (.pfb)' : pieces.sealed?.hex ? 'Text, its encrypted part in hexadecimal (.pfa)' : 'The program as it is'],
                    ['Notice', said.get('Notice') || said.get('Copyright') || ''],
                    ['Size', bytesLabel(data.length)],
                ] as [string, string][]
            ).filter(([, v]) => v),
            fields,
            preview: items.length === 1 ? items[0].preview : { kind: 'stack', items },
            overlays: pieces.sealed && !pieces.sealed.hex ? decrypted(pieces, program.charstrings, Number(said.get('lenIV') ?? 4)) : undefined,
            end: pieces.end,
            warnings: [...new Set(warnings)],
            alerts,
        };
    },
};

/** Steps taken to find every glyph's width, at most: a real font's take about a hundredth of this. */
const MOST_STEPS = 20_000_000;

/** Each glyph's width: null when it never gives one, and left out when finding it would take too long. */
function widthsOf(names: string[], shapes: Map<string, Uint8Array>, subrs: (Uint8Array | undefined)[], weights: number[]): Map<string, number | null> {
    const out = new Map<string, number | null>();
    let left = MOST_STEPS;
    for (const name of names) {
        if (left <= 0) break;
        const given = Math.min(left, 100_000);
        const budget = { steps: given };
        try {
            out.set(name, outline(name, shapes, subrs, standardName, weights, 0, budget).width);
        } catch {
            // Said when it's drawn.
        }
        left -= given - Math.max(0, budget.steps);
    }
    return out;
}

/** What the glyphs' commands get wrong. */
function checkGlyphs(glyphs: Glyph[], subrs: (Uint8Array | undefined)[], byName: Map<string, Glyph>, widths: Map<string, number | null>, warnings: string[]): void {
    const say = (names: string[], one: (name: string) => string, many: (count: string) => string) => {
        if (names.length === 1) warnings.push(one(`“${names[0]}”`));
        else if (names.length) warnings.push(many(`${n(names.length)} glyphs (${names.slice(0, 4).map((x) => `“${x}”`).join(', ')}${names.length > 4 ? '…' : ''})`)); // prettier-ignore
    };
    const unknown: string[] = [];
    const missing: string[] = [];
    const widthless: string[] = [];
    const parts: string[] = [];
    for (const g of glyphs) {
        if (g.commands.some((c) => c.name && !isKnown(c.name) && c.name !== OBSOLETE)) unknown.push(g.name);
        if (g.commands.some((c) => c.name === 'callsubr' && c.args.length && !subrs[c.args.at(-1)!])) missing.push(g.name);
        if (widths.get(g.name) === null) widthless.push(g.name);
        const accent = g.commands.find((c) => c.name === 'seac' && c.args.length >= 5);
        if (accent && accent.args.slice(-2).some((code) => !byName.has(standardName(code) ?? ''))) parts.push(g.name);
    }
    say(unknown, (x) => `The glyph ${x} has a command the format doesn’t: it’s damaged, or not a Type 1 outline.`, (x) => `${x} have commands the format doesn’t: they’re damaged, or not Type 1 outlines.`); // prettier-ignore
    say(missing, (x) => `The glyph ${x} uses a subroutine the font doesn’t have: part of it can’t be drawn.`, (x) => `${x} use subroutines the font doesn’t have: parts of them can’t be drawn.`); // prettier-ignore
    say(widthless, (x) => `The glyph ${x} never says how wide it is, as every glyph must.`, (x) => `${x} never say how wide they are, as every glyph must.`); // prettier-ignore
    say(parts, (x) => `The glyph ${x} is made of two others, and the font doesn’t have both.`, (x) => `${x} are each made of two others, and the font doesn’t have them all.`); // prettier-ignore
}

/** An outline slanted or stretched as the font's matrix has it: some fonts are another one, leaned over. */
function slanted(path: PathCommand[], matrix: number[]): PathCommand[] {
    const [a, b, c, d] = matrix;
    if (matrix.length !== 6 || !(d > 0) || (b === 0 && c === 0 && Math.abs(a - d) < 1e-9)) return path;
    return path.map((p) => {
        const out: (string | number)[] = [p[0]];
        for (let i = 1; i < p.length; i += 2) {
            const [x, y] = [p[i] as number, p[i + 1] as number];
            out.push((a * x + c * y) / d, (b * x + d * y) / d);
        }
        return out as PathCommand;
    });
}

function glyphTable(order: Glyph[], codes: Map<string, number[]>, widths: Map<string, number | null>, place: ReturnType<typeof readPieces>['place']): Preview {
    const rows: TableRow[] = order.map((g) => {
        const text = glyphText(g.name);
        const width = widths.get(g.name) ?? null;
        const [at] = place([{ name: '', offset: g.at, length: g.length }]).filter((f) => f.name === '');
        return {
            group: codes.has(g.name) ? 'With a code' : 'With no code',
            cells: {
                name: g.name,
                code: codes.get(g.name)?.join(', ') ?? '',
                character: text && [...text].length === 1 ? character(text.codePointAt(0)!) : '',
                width: width === null ? '' : n(Math.round(width * 100) / 100),
                commands: n(g.commands.length),
            },
            ...(at ? { places: { name: { offset: at.offset, length: at.length } } } : {}),
        };
    });
    return {
        kind: 'table',
        note: 'Widths are in the font’s units, usually 1,000 to its size. A glyph with no code can be used by a program that gives the font another encoding.',
        columns: [
            { key: 'name', label: 'Glyph' },
            { key: 'code', label: 'Code', numeric: true },
            { key: 'character', label: 'Character' },
            { key: 'width', label: 'Width', numeric: true },
            { key: 'commands', label: 'Commands', numeric: true },
        ],
        groups: ['With a code', 'With no code'].filter((g) => rows.some((r) => r.group === g)),
        rows,
    };
}

/** The encrypted part's bytes decrypted, the charstrings' too, to show in place of the file's. */
function decrypted(pieces: ReturnType<typeof readPieces>, charstrings: { from: number; to: number }[], random: number): Overlay[] {
    const { from, to } = pieces.sealed!;
    const plain = pieces.program.slice(from, to);
    if (random >= 0) for (const c of charstrings) if (c.from >= from) plain.set(decrypt(pieces.program.subarray(c.from, c.to), 4330, 0), c.from - from);
    const out: Overlay[] = [];
    for (const f of pieces.place([{ name: 'whole', offset: from, length: to - from }])) {
        if (f.name !== 'whole') continue;
        const runs = f.children?.length ? f.children.filter((c) => c.name !== 'Segment header' && c.term !== 'Segment header') : [f];
        let used = 0;
        for (const r of runs) {
            out.push({ offset: r.offset, bytes: plain.subarray(used, used + r.length), label: 'decrypted' });
            used += r.length;
        }
    }
    return out;
}

export default parser;
