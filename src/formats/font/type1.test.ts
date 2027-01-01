import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Parsed, Preview, TableRow } from '../../core/types';
import { allFields, expectTiled } from '../../testing/fields.test-util';
import { cffFont, type1Charstring, type1Encrypt, type1Font } from '../../testing/samples';
import { signature } from '../identify';
import { detect } from '../index';
import { inspect } from '../inspect';
import { standardName } from './glyph-names';
import { decrypt, outline } from './type1';
import { commandsOf, commandText } from './type1-commands';
import type1 from './type1-file';
import { readPieces } from './type1-pieces';
import { readProgram } from './type1-program';

const parse = (data: Uint8Array) => type1.parse(data, { name: 'font.pfb', names: [] }) as Parsed;
const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const named = (r: Parsed, name: string) => allFields(r.fields).find((f) => f.name === name);
const termed = (r: Parsed, term: string) => allFields(r.fields).find((f) => f.term === term);
const items = (p: Preview | undefined) => (p?.kind === 'stack' ? p.items : []);
const rows = (r: Parsed): TableRow[] => items(r.preview).flatMap((i) => (i.preview.kind === 'table' ? i.preview.rows : []));
const programOf = (data: Uint8Array) => {
    const p = readPieces(data);
    return readProgram(p.program, p.sealed);
};
const glyph = (commands: string | number[]) => type1Font({ glyphs: [['.notdef', '0 500 hsbw endchar'], ['A', commands]] }); // prettier-ignore

describe('charstrings', () => {
    it('decrypts and reads the specification’s own example: section 6.6’s, as section 7.3 encrypts it', () => {
        const sealed = Uint8Array.from('10BF31704FAB5B1F03F9B68B1F39A66521B1841F1481697F8E12B7F7DDD6E3D7248D965B1CD45E2114'.match(/../g)!, (h) => parseInt(h, 16));
        const code = decrypt(sealed, 4330, 4);
        expect(commandsOf(code).map(commandText)).toEqual([
            '50 800 hsbw',
            '0 100 vstem',
            '0 100 hstem',
            '600 100 hstem',
            '0 hmoveto',
            '700 hlineto',
            '100 vlineto',
            '-600 hlineto',
            '500 vlineto',
            '600 hlineto',
            '100 vlineto',
            '-700 hlineto',
            'closepath',
            'endchar',
        ]);
        expect(outline('C', new Map([['C', code]]), [], standardName).path).toEqual([
            ['M', 50, 0],
            ['L', 750, 0],
            ['L', 750, 100],
            ['L', 150, 100],
            ['L', 150, 600],
            ['L', 750, 600],
            ['L', 750, 700],
            ['L', 50, 700],
            ['Z'],
        ]);
    });

    it('blends a multiple master font’s designs by their weights', () => {
        // Each value in the first design, then how far the second one is from it: 100 and 300, half and half.
        const code = Uint8Array.from(type1Charstring('0 500 hsbw 100 200 2 14 callothersubr pop hmoveto 10 hlineto closepath endchar'));
        expect(outline('A', new Map([['A', code]]), [], standardName, [0.5, 0.5]).path[0]).toEqual(['M', 200, 0]);
    });
});

describe('a Type 1 font', () => {
    it.each(['pfb', 'pfa', 't1'] as const)('reads the same kept as .%s, every byte in a field', (form) => {
        const data = type1Font({ form });
        const r = parse(data);
        expect(detect(data, 'font.pfb')?.id).toBe('type1');
        expect(r.warnings).toEqual([]);
        expect(r.end ?? data.length).toBe(data.length);
        expectTiled(r.fields, 0, data.length);
        expect(rows(r).map((x) => [x.cells.name, x.cells.code, x.cells.width])).toEqual([
            ['space', '32', '250'],
            ['hyphen', '45', '500'],
            ['A', '65', '700'],
            ['o', '111', '520'],
            ['Aacute', '193', '700'],
            ['.notdef', '', '500'],
            ['acute', '', '340'],
        ]);
        expect(termed(r, 'FontBBox')?.value).toBe('0, -10, 650, 880');
        expect(named(r, 'Accented letter')?.value).toBe('“A” with “acute” moved 130 right');
    });

    const t1disasm = spawnSync('t1disasm', ['--version']).status === 0;
    it.skipIf(!t1disasm)('says what t1disasm says', () => {
        const file = join(__dirname, '../../../samples/generated/font.pfb');
        // (It leaves out the 512 zeros.)
        const tidy = (s: string) =>
            s
                .replace(/(0{64}\s+)+/g, '')
                .replace(/\s+/g, ' ')
                .trim();
        expect(tidy(programOf(type1Font()).text(1e6).text)).toBe(tidy(spawnSync('t1disasm', [file]).stdout.toString('latin1')));
    });

    it('draws a flex as its two curves, and an accented letter from its two parts', () => {
        const p = programOf(type1Font());
        const shapes = new Map(p.glyphs.map((g) => [g.name, g.code]));
        expect(outline('hyphen', shapes, p.subrs, standardName).path.slice(0, 3)).toEqual([
            ['M', 100, 260],
            ['C', 150, 260, 200, 270, 250, 270],
            ['C', 300, 270, 350, 260, 400, 260],
        ]);
        // The acute starts at 200, 750, and the accented letter's is 180 further on, as its .afm says.
        expect(outline('Aacute', shapes, p.subrs, standardName).path).toContainEqual(['M', 380, 750]);
    });

    it('reads charstrings with no random bytes, or not encrypted at all', () => {
        for (const lenIV of [0, -1]) expect(rows(parse(type1Font({ lenIV }))).find((x) => x.cells.name === 'A')?.cells.width).toBe('700');
    });

    it('places a part that a segment’s header falls in the middle of', () => {
        const data = type1Font();
        const size = new DataView(data.buffer).getUint32(2, true);
        const cut = 200;
        const split = Uint8Array.from([...data.subarray(0, 2), cut, 0, 0, 0, ...data.subarray(6, 6 + cut), 0x80, 1, (size - cut) & 255, (size - cut) >> 8, 0, 0, ...data.subarray(6 + cut)]);
        const r = parse(split);
        expect(r.warnings).toEqual([]);
        expectTiled(r.fields, 0, split.length);
        expect(allFields(r.fields).filter((f) => /^Segment \d’s header$/.test(f.name))).toHaveLength(4);
        expect(named(r, 'The rest of it')).toBeDefined();
    });

    it('reads a slanted font with the one it’s made from inside it (section 9.1)', () => {
        const head = `11 dict begin\n/FontName /Base def\n/FontMatrix [0.001 0 0 0.001 0 0] def\n/UniqueID 2 def\ncurrentdict end\n`;
        const data = type1Font({
            clear: (s) => s.replace('0.001 0 0 0.001', '0.001 0 0.0002 0.001').replace('/PaintType', '/UniqueID 1 def\n/PaintType'),
            sealed: (s) => {
                // Its own hints; what skips the base font when the printer has it; that font; and its glyphs taken from it.
                const own = `${s.slice(0, s.indexOf('2 index /CharStrings'))}end noaccess put\n`;
                const skip = 'FontDirectory /Base known{/Base findfont dup{save 52{currentfile fbufstr readstring{pop}{clear currentfile\nclosefile}ifelse}repeat restore}if}if\n';
                const base = s.slice(0, s.indexOf('mark currentfile'));
                return `${own}${skip}${head}${base}dup/CharStrings /Base findfont/CharStrings get put\ndup/FontName get exch definefont pop\nmark currentfile closefile\n`;
            },
        });
        const r = parse(data);
        expect(r.warnings).toEqual([]);
        expectTiled(r.fields, 0, data.length);
        expect(r.summary).toContainEqual(['Made from', 'Base, which is inside it']);
        expect(rows(r)).toHaveLength(7);
        expect(named(r, 'Take its glyphs')?.value).toBe('From “Base”');
        expect(r.alerts).toBeUndefined();
    });

    it('says when its program reaches outside the font, and doesn’t for words in text', () => {
        const r = parse(type1Font({ clear: (s) => s.replace('/PaintType', '(%pipe%calc) (r) file pop\n/PaintType') }));
        expect(r.alerts?.[0]).toMatch(/does more than a font should.*“%pipe%”, which starts a program.*“file”, which opens a file/);
        expect(parse(type1Font({ clear: (s) => s.replace('(Medium)', '(run the file)') })).alerts).toBeUndefined();
    });
});

describe('what a Type 1 font gets wrong', () => {
    const warns = (data: Uint8Array, message: RegExp) => expect(parse(data).warnings.join('\n')).toMatch(message);

    it.each<[string, Uint8Array, RegExp]>([
        ['an unknown command', glyph([...type1Charstring('0 500 hsbw'), 2, 14]), /“A” has a command the format doesn’t/],
        ['no width', glyph('100 hmoveto endchar'), /“A” never says how wide it is/],
        ['a missing subroutine', glyph('0 500 hsbw 50 callsubr endchar'), /“A” uses a subroutine the font doesn’t have/],
        ['an accent that isn’t there', glyph('0 500 hsbw 0 0 0 65 194 seac'), /“A” is made of two others, and the font doesn’t have both/],
        ['no .notdef', type1Font({ glyphs: [['A', '0 500 hsbw endchar']] }), /no “.notdef” glyph/],
        ['a glyph twice', type1Font({ glyphs: [['.notdef', '0 500 hsbw endchar'], ['A', '0 500 hsbw endchar'], ['A', '0 600 hsbw endchar']] }), /gives the glyph “A” more than once/], // prettier-ignore
        ['two unique numbers', type1Font({ clear: (s) => s.replace('/PaintType', '/UniqueID 1 def\n/PaintType'), hints: '/UniqueID 2 def\n' }), /two unique numbers, 1 and 2/],
        ['more glyphs than it has room for', type1Font({ sealed: (s) => s.replace('/CharStrings 7', '/CharStrings 3') }), /makes room for 3 glyphs, but has 7/],
        ['more subroutines than it has room for', type1Font({ sealed: (s) => s.replace('/Subrs 6', '/Subrs 2') }), /makes room for 2 subroutines, but has 6/],
        ['a glyph longer than the font', type1Font({ sealed: (s) => s.replace(/\/o \d+ RD/, '/o 60000 RD') }), /glyph “o” doesn’t fit/],
        ['a code past 255', type1Font({ clear: (s) => s.replace('dup 32', 'dup 300') }), /gives a glyph to code 300/],
        ['no closefile', type1Font({ sealed: (s) => s.replace('closefile', 'nothing!!') }), /no “closefile”/],
        ['no encrypted part', ascii('%!PS-AdobeFont-1.0: X\n/FontName /X def\n'), /no encrypted part/],
        ['its end missing', type1Font().subarray(0, 1500), /been cut short/],
        ['no end marker', type1Font().subarray(0, type1Font().length - 2), /doesn’t end with the marker/],
    ])('warns about %s', (_, data, message) => {
        warns(data, message);
        const r = parse(data);
        expectTiled(r.fields, 0, r.end!);
    });

    it('refuses other PostScript, and what doesn’t decrypt to a font', () => {
        expect(() => parse(ascii('%!PS-Adobe-3.0\nshowpage\n'))).toThrow(/not one with a Type 1 font’s encrypted part/);
        expect(() => parse(ascii('hello'))).toThrow(/doesn’t start with “%!”/);
        expect(() => parse(Uint8Array.from([...ascii('%!FontType1\ncurrentfile eexec\n'), ...type1Encrypt(Array<number>(200).fill(65), 1)]))).toThrow(/doesn’t decrypt to one/);
    });

    it('stops at a program made to take forever', () => {
        // Brackets that never close, each looked for to the end.
        const data = type1Font({ clear: (s) => s + '{'.repeat(200_000) });
        const start = performance.now();
        expect(parse(data).warnings.join()).toMatch(/far longer than reading a font should/);
        expect(performance.now() - start).toBeLessThan(4000);
    });
});

describe('files named as Type 1 fonts', () => {
    it('leaves alone a CFF font named .pfb, as pdf.js’s are, and says what one of PostScript is', async () => {
        const r = await inspect(cffFont(), { name: 'font.pfb', names: [] });
        expect(r.format?.id).toBe('cff');
        expect(r.parsed?.warnings ?? []).toEqual([]);
        expect(signature(ascii('%!PS-Adobe-3.0 Resource-Font\n'))?.name).toBe('PostScript program');
        expect(signature(type1Font())?.format).toBe('type1');
    });
});
