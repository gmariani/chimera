import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Field, Parsed } from '../../core/types';
import { authenticode, cffFont, openTypeCffFont, sfnt, sfntChecksum, trueTypeFont } from '../../testing/samples';
import { detect } from '../index';
import cffFile from './cff-file';
import { trueTypeGlyph } from './glyf';
import font from './index';
import { CFF_STANDARD_STRINGS, MAC_GLYPH_NAMES } from './names';

const samples = join(__dirname, '../../../samples/fonts');
const parse = (data: Uint8Array, name = 'font.ttf') => font.parse(data, { name, names: [] }) as Parsed;

/** Every field, depth first. */
const all = (fields: Field[], out: Field[] = []) => {
    for (const f of fields) {
        out.push(f);
        all(f.children ?? [], out);
    }
    return out;
};
const table = (parsed: Parsed, tag: string) => parsed.fields.find((f) => f.term === tag)!;
const byTerm = (f: Field | undefined, term: string) => all(f?.children ?? []).find((c) => c.term === term)!;

/** The sample's tables, to rebuild it with one thing changed. */
function tablesOf(data: Uint8Array): [string, number[]][] {
    const v = new DataView(data.buffer, data.byteOffset);
    return Array.from({ length: v.getUint16(4) }, (_, k) => {
        const at = 12 + k * 16;
        const offset = v.getUint32(at + 8);
        return [String.fromCharCode(...data.subarray(at, at + 4)), Array.from(data.subarray(offset, offset + v.getUint32(at + 12)))] as [string, number[]];
    });
}
const rebuild = (change: (tables: Map<string, number[]>) => void) => {
    const tables = new Map(tablesOf(trueTypeFont()));
    change(tables);
    return sfnt([...tables]);
};
const setU16 = (bytes: number[], at: number, v: number) => bytes.splice(at, 2, (v >> 8) & 0xff, v & 0xff);
/** Where table `tag`'s record is in the file. */
const recordOf = (data: Uint8Array, tag: string) => {
    for (let at = 12; at < 12 + 16 * ((data[4] << 8) | data[5]); at += 16) if (String.fromCharCode(...data.subarray(at, at + 4)) === tag) return at;
    throw new Error(tag);
};

describe('the generated TrueType font', () => {
    const data = trueTypeFont();
    const parsed = parse(data);

    // fontTools 4.69 reads this sample as: glyph order .notdef, space, A, B, A_B; cmap {32: space, 65: A, 66: B}; hmtx
    // {.notdef 500/0, space 250/0, A 600/100, B 600/0, A_B 600/100}; B's 8 points; A_B two components; kern (A, B) −50;
    // liga turning A B into A_B; gasp {65535: 15}. fc-scan finds Chimera Sans Regular with the charset 20 41-42.
    it('is taken for a font, and reads with no warnings', () => {
        expect(detect(data, 'font.ttf').id).toBe('sfnt');
        expect(parsed.warnings).toEqual([]);
        expect(parsed.title).toBe('Font (TrueType)');
        expect(parsed.summary).toEqual([
            ['Family', 'Chimera Sans'],
            ['Style', 'Regular'],
            ['Full name', 'Chimera Sans Regular'],
            ['Version', 'Version 1.000'],
            ['Glyphs', '5'],
            ['Characters', '3'],
            ['Units per em', '1000'],
            ['Outlines', 'TrueType'],
        ]);
        expect(parsed.end).toBe(data.length);
    });

    it('marks every byte, with the spec’s name on every table and field', () => {
        // The top level covers the file with no gaps; inside each table, every byte is in a field.
        let at = 0;
        for (const f of parsed.fields) {
            expect(f.offset).toBe(at);
            at = f.offset + f.length;
        }
        expect(at).toBe(data.length);
        const names = parsed.fields.map((f) => f.name);
        expect(names.filter((n) => n === 'Not pointed to' || n === 'Not used')).toEqual([]);
        for (const t of parsed.fields.filter((f) => f.term?.length === 4)) {
            let p = t.offset;
            for (const c of t.children!) {
                expect(c.offset).toBe(p);
                p = c.offset + c.length;
            }
            expect(p).toBe(t.offset + t.length);
            expect(
                t.children!.filter((c) => !c.term && !['Zeros', 'Padding', 'Strings'].includes(c.name)).map((c) => c.name),
                t.term
            ).toEqual([]);
        }
    });

    it('reads each glyph as fontTools does: names, characters, metrics and outlines', () => {
        const indexes = byTerm(table(parsed, 'post'), 'glyphNameIndex').children!;
        expect(indexes.map((f) => f.name)).toEqual(['Glyph 0 “.notdef”', 'Glyph 1 “space”', 'Glyph 2 “A”', 'Glyph 3 “B”', 'Glyph 4 “A_B”']);
        const glyphs = table(parsed, 'glyf').children!.filter((f) => f.term?.startsWith('glyph '));
        expect(glyphs.map((f) => [f.name, f.value])).toEqual([
            ['Glyph 2 “A”', '1 contour'],
            ['Glyph 3 “B”', '1 contour'],
            ['Glyph 4 “A_B”', 'composite, 2 parts'],
        ]);
        expect(glyphs[0].facts).toEqual([['Character', 'U+0041 A']]);
        expect(byTerm(glyphs[1], 'flags').value).toBe('8 points');
        expect(byTerm(glyphs[1], 'flags').facts).toEqual([
            ['On the curve', '4'],
            ['Off the curve (control points)', '4'],
        ]);
        const part = glyphs[2].children!.find((f) => f.term === 'component[1]')!;
        expect(part.children!.map((f) => [f.term, f.value])).toEqual([
            ['flags', 'Offsets are words, Offsets are x and y, One scale'],
            ['glyphIndex', 'Glyph 3 “B”'],
            ['argument1', '500 units'],
            ['argument2', '0 units'],
            ['scale', '0.5'],
        ]);
        const metrics = byTerm(table(parsed, 'hmtx'), 'hMetrics').children!.map((f) => f.value);
        expect(metrics).toEqual(['width 500, left 0', 'width 250, left 0', 'width 600, left 100']);
        expect(byTerm(table(parsed, 'hmtx'), 'leftSideBearings').children!.map((f) => [f.name, f.value])).toEqual([
            ['Glyph 3 “B”', '0 units'],
            ['Glyph 4 “A_B”', '100 units'],
        ]);
    });

    it('reads the cmap’s subtables, shared and not', () => {
        const cmap = table(parsed, 'cmap');
        expect(cmap.value).toBe('3 subtables, 3 characters');
        const records = byTerm(cmap, 'encodingRecords[0]');
        expect(records.name).toBe('Unicode, Unicode, first plane only');
        const subtables = cmap.children!.filter((f) => f.term === 'subtable');
        expect(subtables.map((f) => f.value)).toEqual(['format 4, 3 characters', 'format 12, 3 characters']);
        expect(byTerm(subtables[0], 'endCode').children!.map((f) => f.value)).toEqual(['U+0020', 'U+0042', 'U+FFFF']);
        expect(byTerm(subtables[1], 'groups[1]').value).toBe('U+0041–U+0042 → from glyph 2');
    });

    it('reads the kerning pair, the ligature and the hinting ranges', () => {
        expect(byTerm(table(parsed, 'kern'), 'pairs[0]')).toMatchObject({ name: 'Glyph 2 “A” then Glyph 3 “B”', value: '-50 units' });
        const gsub = table(parsed, 'GSUB');
        expect(gsub.value).toBe('1 feature, 1 lookup; Latin');
        expect(byTerm(gsub, 'Ligature').children!.map((f) => f.value)).toEqual(['Glyph 4 “A_B”', '2', 'B']);
        expect(byTerm(gsub, 'lookupType').value).toBe('4 (Ligature)');
        expect(byTerm(table(parsed, 'gasp'), 'rangeGaspBehavior').value).toBe('Grid-fit, Grayscale, Symmetric grid-fit, Symmetric smoothing');
    });

    it('names its head, OS/2 and name fields as OpenType does, with their values in words', () => {
        const head = table(parsed, 'head');
        expect(byTerm(head, 'unitsPerEm').value).toBe('1,000');
        expect(byTerm(head, 'created').value).toBe('2024-01-01 00:00:00 UTC');
        expect(byTerm(head, 'indexToLocFormat')).toMatchObject({ value: '16-bit offsets, halved', raw: '0' });
        const os2 = table(parsed, 'OS/2');
        expect(byTerm(os2, 'usWeightClass').value).toBe('400 (Regular)');
        expect(byTerm(os2, 'fsSelection').value).toBe('Regular, Use typographic metrics');
        expect(byTerm(os2, 'achVendID').value).toBe('“CHIM”');
        expect(byTerm(os2, 'ulUnicodeRange1').value).toBe('Basic Latin');
        expect(byTerm(os2, 'ulCodePageRange1').value).toBe('Latin 1 (1252)');
        expect(
            byTerm(os2, 'panose')
                .children!.slice(0, 4)
                .map((f) => f.value)
        ).toEqual(['2 (Latin text)', '11 (Normal sans)', '6 (Medium)', '3 (Modern)']);
        const name = table(parsed, 'name');
        expect(byTerm(name, 'nameRecord[0]')).toMatchObject({ name: 'Family', value: '“Chimera Sans”', facts: [['Where it’s for', 'Macintosh, English']] });
        expect(byTerm(name, 'nameRecord[1]').children!.map((f) => f.value)).toEqual(['Windows', 'Unicode, first plane only', 'English (US)', 'Family', '24 bytes', '12']);
    });

    it('draws its glyphs', () => {
        expect(parsed.preview?.kind).toBe('stack');
    });
});

describe('the generated OpenType font with CFF outlines', () => {
    it('reads the CFF inside it, with the note’s names as terms', () => {
        const data = openTypeCffFont();
        const parsed = parse(data, 'font.otf');
        expect(parsed.warnings).toEqual([]);
        expect(parsed.title).toBe('Font (OpenType, CFF outlines)');
        const cff = table(parsed, 'CFF ');
        expect(cff.value).toBe('“ChimeraSample”');
        expect(cff.children!.map((f) => f.term)).toEqual(['Header', 'Name INDEX', 'Top DICT INDEX', 'String INDEX', 'Global Subr INDEX', 'charset', 'CharStrings INDEX', 'Private DICT']);
        const fullName = all(cff.children!).find((f) => f.term === 'FullName')!;
        expect(fullName).toMatchObject({ name: 'Full name', value: '“Chimera Sample Square”', raw: '391' });
        expect(fullName.children!.map((f) => [f.term, f.raw])).toEqual([
            ['operand', '1D 00 00 01 87'],
            ['operator', '2'],
        ]);
        expect(
            byTerm(cff, 'CharStrings INDEX')
                .children!.at(-1)!
                .children!.map((f) => f.name)
        ).toEqual(['Glyph 0 “.notdef”', 'Glyph 1 “A”']);
    });
});

describe('what it warns about', () => {
    it('a table changed after the font was made: its checksum, and the whole file’s', () => {
        const data = trueTypeFont();
        const name = recordOf(data, 'name');
        const v = new DataView(data.buffer);
        // The last byte of its last string.
        data[v.getUint32(name + 8) + v.getUint32(name + 12) - 1] ^= 1;
        expect(parse(data).warnings).toEqual([
            'Its “name” table’s checksum doesn’t match its bytes: the table was changed after the font was made, or damaged.',
            expect.stringMatching(/^Its head table’s checksum adjustment is 0x[0-9A-F]{8}, but the file’s bytes need 0x[0-9A-F]{8}: the font was changed after it was made, or damaged\.$/),
        ]);
    });

    it('tables off a 4-byte boundary, and bytes between tables', () => {
        const misaligned = sfnt(tablesOf(trueTypeFont()), 0x10000, { align: 2 });
        expect(parse(misaligned).warnings.some((w) => /tables \(.*\) start at a byte that isn’t a multiple of 4, as OpenType requires/.test(w))).toBe(true);
        const gap = parse(sfnt(tablesOf(trueTypeFont()), 0x10000, { gap: [1, 2, 3, 4] }));
        expect(gap.warnings).toEqual(['4 bytes between its tables aren’t part of any table, and aren’t padding.']);
        expect(gap.fields.find((f) => f.name === 'Not pointed to')?.length).toBe(4);
    });

    it('records out of order, a table listed twice, and tables that overlap', () => {
        const data = trueTypeFont();
        const [a, b] = [recordOf(data, 'cmap'), recordOf(data, 'glyf')];
        const swapped = data.slice();
        swapped.set(data.subarray(a, a + 16), b);
        swapped.set(data.subarray(b, b + 16), a);
        expect(parse(swapped).warnings).toEqual(['Its table records aren’t sorted by tag, as OpenType requires: a program searching them may not find a table.']);
        const twice = data.slice();
        twice.set(data.subarray(recordOf(data, 'kern'), recordOf(data, 'kern') + 16), recordOf(data, 'gasp'));
        expect(parse(twice).warnings).toContain('Its “kern” table is listed twice: a program may use either.');
        // gasp's record pointing into the kern table, 8 bytes in.
        const overlapping = data.slice();
        const v = new DataView(overlapping.buffer);
        v.setUint32(recordOf(data, 'gasp') + 8, v.getUint32(recordOf(data, 'kern') + 8) + 8);
        expect(parse(overlapping).warnings).toContain('1 table overlaps another: a font’s tables should each have bytes of their own.');
    });

    it('a table running past the end of the file', () => {
        const data = trueTypeFont();
        const v = new DataView(data.buffer);
        v.setUint32(recordOf(data, 'gasp') + 12, 1000);
        expect(parse(data).warnings).toContain('Its “gasp” table runs past the end of the file.');
    });

    it('the tables every font must have', () => {
        const tables = tablesOf(trueTypeFont()).filter(([tag]) => tag !== 'post' && tag !== 'OS/2');
        expect(parse(sfnt(tables)).warnings).toContain('It has no “post” or “OS/2” table, which every OpenType font must have.');
    });

    it('a head table with the wrong magic number', () => {
        const data = rebuild((t) => t.get('head')!.splice(12, 4, 0, 0, 0, 0));
        expect(parse(data).warnings).toEqual(['Its head table’s magic number is 0x00000000, not 0x5F0F3CF5: it may not be a font, or was damaged.']);
    });

    it('loca offsets going backwards, and glyphs past the next one’s start', () => {
        // Glyph 4 (A_B) said to start at 0, before glyph 3 (B).
        const data = rebuild((t) => setU16(t.get('loca')!, 8, 0));
        const warnings = parse(data).warnings;
        expect(warnings).toContain('1 offset in the loca table goes backwards: each glyph must start where the one before it does or after.');
    });

    it('a composite glyph made of a glyph the font doesn’t have', () => {
        const data = rebuild((t) => {
            const glyf = t.get('glyf')!;
            // A_B ends with its second part: flags, glyph 3, two 16-bit offsets and a scale.
            const at = glyf.length - 8;
            setU16(glyf, at, 9);
        });
        expect(parse(data).warnings).toContain('1 part of composite glyphs is a glyph the font doesn’t have.');
    });

    it('a cmap whose last segment doesn’t end at 0xFFFF', () => {
        const data = rebuild((t) => setU16(t.get('cmap')!, 28 + 14 + 4, 0xfffe));
        expect(parse(data).warnings).toContain('A format 4 cmap subtable’s last segment doesn’t end with 0xFFFF, as it must.');
    });

    it('names past the name table’s end', () => {
        const data = rebuild((t) => setU16(t.get('name')!, 6 + 8, 4000));
        expect(parse(data).warnings).toContain('1 name in the name table runs past the table’s end.');
    });

    it('post names it doesn’t have, and a count that isn’t maxp’s', () => {
        const names = parse(rebuild((t) => setU16(t.get('post')!, 34 + 8, 300))).warnings;
        expect(names).toContain('1 glyph in the post table points to names it doesn’t have.');
        const more = parse(rebuild((t) => setU16(t.get('hhea')!, 34, 9))).warnings;
        expect(more).toContain('Its hhea table gives 9 glyphs their own advance, but there are only 5.');
    });

    it('a ligature subtable whose coverage doesn’t go with its sets', () => {
        // The coverage (format 1) at the ligature subtable's byte 8: say 2 glyphs, where there's 1 set.
        const data = rebuild((t) => {
            const gsub = t.get('GSUB')!;
            const at = gsub.length - 16;
            setU16(gsub, at, 2);
        });
        expect(parse(data).warnings).toContain('A ligature subtable in its GSUB table has 1 ligature set, but its coverage lists 2 glyphs: there must be one for each.');
    });

    it('a CFF using strings its String INDEX doesn’t hold', () => {
        const cff = cffFont();
        // The Top DICT's FullName is string 391, as 29 0 0 1 135: make it 392.
        const at = cff.findIndex((b, i) => b === 29 && cff[i + 3] === 1 && cff[i + 4] === 135);
        cff[at + 4] = 136;
        expect(cffFile.parse(cff, { name: 'x.cff', names: [] }).warnings).toContain(
            'It uses 1 string ID (for glyph names, or in its Top DICT) past the 1 string its String INDEX holds: the index’s count may have overflowed.'
        );
    });

    it('a composite glyph that uses itself, again and again: not drawn, and quickly', () => {
        // A_B made of itself three times and A: each level triples its work, nine levels deep.
        const data = rebuild((t) => {
            // A_B is the last glyph: its 10-byte header, then 18 bytes of parts. Four parts of 6 bytes (offsets as bytes) take their place.
            const glyf = t.get('glyf')!;
            const part = (glyph: number, more: boolean) => [0, 0x02 | (more ? 0x20 : 0), 0, glyph, 0, 0];
            glyf.splice(glyf.length - 18, 18, ...part(4, true), ...part(4, true), ...part(4, true), ...part(2, false));
            const loca = t.get('loca')!;
            setU16(loca, 10, ((loca[10] << 8) | loca[11]) + 3);
        });
        const started = Date.now();
        const parsed = parse(data);
        expect(Date.now() - started).toBeLessThan(5000);
        expect(parsed.warnings).toContain("1 glyph couldn't be drawn.");
    });

    it('contour ends that go back: the glyph isn’t drawn', () => {
        // Two contours, ending at point 5 and then at point 2.
        const glyph = [0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5, 0, 2, 0, 0, 1, 1, 1, 1, 1, 1];
        expect(() => trueTypeGlyph(Uint8Array.from(glyph), 0, [0, glyph.length], 0)).toThrow('Its contour ends don’t increase.');
    });

    it('CFF subroutines that multiply their work: the glyph isn’t drawn, and quickly', () => {
        // Ten global subroutines, each calling the next eight times (subroutine k is called as k − 107, a byte of k + 32).
        const globalSubrs = Array.from({ length: 10 }, (_, k) => (k < 9 ? [...Array.from({ length: 8 }, () => [k + 1 + 32, 29]).flat(), 11] : [11]));
        const data = cffFont({ globalSubrs, glyph: [32, 29, 14] });
        const started = Date.now();
        const parsed = cffFile.parse(data, { name: 'x.cff', names: [] });
        expect(Date.now() - started).toBeLessThan(5000);
        expect(parsed.warnings).toContain("1 glyph couldn't be drawn.");
    });

    it('accepts a placeholder DSIG quietly, and offers a real signature to open', () => {
        const placeholder = parse(sfnt([...tablesOf(trueTypeFont()), ['DSIG', [0, 0, 0, 1, 0, 0, 0, 0]]]));
        expect(placeholder.warnings).toEqual([]);
        expect(table(placeholder, 'DSIG').value).toBe('no signatures (a placeholder)');
        const signature = Array.from(authenticode());
        const block = [0, 0, 0, 0, ...[24, 16, 8, 0].map((s) => (signature.length >>> s) & 0xff), ...signature];
        const dsig = [0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 1, ...[24, 16, 8, 0].map((s) => (block.length >>> s) & 0xff), 0, 0, 0, 20, ...block];
        const signed = parse(sfnt([...tablesOf(trueTypeFont()), ['DSIG', dsig]]));
        expect(signed.warnings).toEqual([]);
        expect(signed.entries).toMatchObject([{ label: 'signature-1.p7s', size: signature.length, format: 'pkcs7' }]);
        expect(signed.summary).toContainEqual(['Signed', '1 signature (not checked)']);
    });

    it('a big font: past the budget, lists end in a field that says so', () => {
        const count = 30_000;
        const tables = new Map(tablesOf(trueTypeFont()));
        setU16(tables.get('maxp')!, 4, count);
        tables.set('loca', new Array((count + 1) * 2).fill(0));
        tables.set('hmtx', [...[1, 0, 0, 0], ...new Array((count - 1) * 2).fill(0)]);
        setU16(tables.get('hhea')!, 34, 1);
        tables.set('post', [...tables.get('post')!.slice(0, 32), ...[(count >> 8) & 0xff, count & 0xff], ...new Array(count * 2).fill(0)]);
        tables.delete('glyf');
        tables.delete('kern');
        tables.delete('GSUB');
        const parsed = parse(sfnt([...tables, ['glyf', []]]));
        const fields = all(parsed.fields);
        expect(fields.length).toBeLessThan(50_000);
        for (const tag of ['post', 'loca', 'hmtx'])
            expect(
                all(table(parsed, tag).children!).some((f) => f.name === 'Not broken down'),
                tag
            ).toBe(true);
    });
});

describe('what it refuses', () => {
    it('what isn’t an sfnt font at all', () => {
        expect(() => parse(Uint8Array.from([0x41, 0x42, 0x43, 0x44, 0, 1, 0, 0, 0, 0, 0, 0, ...new Array(16).fill(0x41)]))).toThrow(
            'This isn’t a font: its version is 0x41424344, not one sfnt fonts have.'
        );
        expect(() => parse(Uint8Array.from([0, 1, 0, 0, 0, 9, 0, 0, 0, 0, 0, 0]))).toThrow('This isn’t a font: its 9 table records would run past the end of the file.');
        expect(() => parse(new Uint8Array(4))).toThrow('This isn’t a font: it’s too short for a table directory.');
        expect(() => parse(Uint8Array.from([0x74, 0x74, 0x63, 0x66, 0, 1, 0, 0, 0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0]))).toThrow(/Fonts in the collection: the header says 4,294,967,295/);
    });
});

describe('the names fonts don’t spell out', () => {
    it('has the 258 Macintosh glyph names and the 391 CFF standard strings, as fontTools has them', () => {
        expect(MAC_GLYPH_NAMES.length).toBe(258);
        expect([MAC_GLYPH_NAMES[3], MAC_GLYPH_NAMES[36], MAC_GLYPH_NAMES[257]]).toEqual(['space', 'A', 'dcroat']);
        expect(CFF_STANDARD_STRINGS.length).toBe(391);
        expect([CFF_STANDARD_STRINGS[34], CFF_STANDARD_STRINGS[229], CFF_STANDARD_STRINGS[390]]).toEqual(['A', 'exclamsmall', 'Semibold']);
    });

    it('checks the generated sample’s checksums the way the spec does', () => {
        // The sum over a whole font with its adjustment in place is 0xB1B0AFBA.
        expect(sfntChecksum(trueTypeFont())).toBe(0xb1b0afba);
    });
});

describe.skipIf(!existsSync(samples))('sample fonts', () => {
    const open = (name: string) => {
        const data = new Uint8Array(readFileSync(join(samples, name)));
        expect(detect(data, name).id).toBe('sfnt');
        return parse(data, name);
    };
    /** The glyph sheet's share of dark pixels: glyphs drawn, not a blank or a solid fill. */
    const ink = (parsed: Parsed) => {
        const sheet = parsed.preview?.kind === 'stack' ? parsed.preview.items[0].preview : parsed.preview;
        if (sheet?.kind !== 'picture') throw new Error('expected a glyph sheet');
        return sheet.rgba.filter((v, i) => i % 4 === 0 && v < 128).length / (sheet.width * sheet.height);
    };
    const features = (parsed: Parsed, tag: string) =>
        [
            ...new Set(
                all(table(parsed, tag).children!)
                    .filter((f) => f.term === 'featureTag')
                    .map((f) => f.value)
            ),
        ].sort();

    // What fontTools 4.69 reads from each: glyph and character counts, the layout features, the first metrics.
    it('reads an OpenType font with CFF outlines', () => {
        const parsed = open('otf-cff.otf');
        expect(parsed.summary).toEqual(
            expect.arrayContaining([
                ['Family', 'C059'],
                ['Style', 'Bold Italic'],
                ['Glyphs', '855'],
                ['Characters', '854'],
                ['Outlines', 'CFF'],
            ])
        );
        expect(parsed.warnings).toEqual([]);
        expect(features(parsed, 'GSUB')).toEqual(['aalt', 'dnom', 'fina', 'frac', 'hist', 'liga', 'numr', 'ordn', 'sups']);
        expect(features(parsed, 'GPOS')).toEqual(['kern']);
        expect(byTerm(table(parsed, 'hmtx'), 'hMetrics[2]').value).toBe('width 333, left 3');
        expect(byTerm(table(parsed, 'CFF '), 'CharStrings INDEX').value).toBe('855 objects');
        expect(ink(parsed)).toBeGreaterThan(0.02);
        expect(ink(parsed)).toBeLessThan(0.3);
    });

    it('reads a TrueType font', () => {
        const parsed = open('ttf-truetype.ttf');
        expect(parsed.summary).toEqual(
            expect.arrayContaining([
                ['Family', 'Droid Sans Fallback'],
                ['Glyphs', '49,382'],
                ['Characters', '28,601'],
                ['Units per em', '256'],
                ['Outlines', 'TrueType'],
            ])
        );
        expect(parsed.warnings).toEqual([]);
        const glyph4 = table(parsed, 'glyf').children!.find((f) => f.term === 'glyph 4')!;
        expect([byTerm(glyph4, 'numberOfContours').raw, byTerm(glyph4, 'flags').value]).toEqual(['1', '6 points']);
        expect(ink(parsed)).toBeGreaterThan(0.02);
    });

    it('says when a date in the head table isn’t one, and reads the rest of the table', () => {
        const data = new Uint8Array(readFileSync(join(samples, 'ttf-truetype.ttf')));
        const v = new DataView(data.buffer);
        const at = v.getUint32(recordOf(data, 'head') + 8);
        // Comic Sans Bold's creation date, as Internet Explorer 3 ships it: millions of years from 1904.
        v.setUint32(at + 20, 40902, false);
        v.setUint32(at + 24, 0x1c99_3e5a, false);
        const parsed = parse(data, 'ttf-truetype.ttf');
        const seconds = (40902 * 2 ** 32 + 0x1c99_3e5a).toLocaleString('en-US');
        // Changing the date changes head's checksum too, and the file's.
        expect(parsed.warnings[0]).toBe(`Its creation date isn’t a real one: ${seconds} seconds from 1904 is more than 200,000 years either way.`);
        expect(parsed.warnings.slice(1).map((w) => w.slice(0, 30))).toEqual(['Its “head” table’s checksum do', 'Its head table’s checksum adju']);
        const head = table(parsed, 'head');
        expect(byTerm(head, 'created').value).toBe(`not a date (${seconds} seconds from 1904)`);
        expect(byTerm(head, 'unitsPerEm').value).toBe('256');
    });

    it('reads every font of a collection, a CID-keyed CFF one', () => {
        const parsed = open('ttc-cid-cff.ttc');
        expect(parsed.title).toBe('Font (OpenType, CFF outlines, collection)');
        expect(parsed.summary).toEqual(
            expect.arrayContaining([
                ['Family', 'Noto Sans CJK JP'],
                ['Glyphs', '65,535'],
                ['Characters', '44,810'],
            ])
        );
        expect(parsed.summary.find(([k]) => k === 'Fonts')![1].split(', ')).toHaveLength(10);
        expect(features(parsed, 'GPOS')).toEqual(['halt', 'kern', 'mark', 'palt', 'vert', 'vhal', 'vkrn', 'vpal']);
        expect(table(parsed, 'CFF ').children!.some((c) => c.term === 'FDArray INDEX')).toBe(true);
        expect(parsed.warnings).toEqual([]);
        expect(ink(parsed)).toBeGreaterThan(0.02);
    });
});

describe('CFF on its own', () => {
    const sheetInk = (parsed: ReturnType<typeof cffFile.parse>, cell: number) => {
        if (parsed.preview?.kind !== 'picture') throw new Error('expected a glyph sheet');
        const { rgba, width } = parsed.preview;
        let dark = 0;
        for (let y = 0; y < 48; y++) for (let x = cell * 48 + 1; x < cell * 48 + 48; x++) if (rgba[(y * width + x) * 4] < 128) dark++;
        return dark;
    };

    it('reads the sample: its names, its two glyphs, the square drawn and .notdef empty', () => {
        const data = cffFont();
        expect(detect(data, 'font.cff').id).toBe('cff');
        const parsed = cffFile.parse(data, { name: 'font.cff', names: [] });
        expect(parsed.warnings).toEqual([]);
        expect(parsed.summary).toEqual(
            expect.arrayContaining([
                ['Name', 'ChimeraSample'],
                ['Full name', 'Chimera Sample Square'],
                ['Glyphs', '2'],
                ['Kind', 'Name-keyed, as a Type 1 font is'],
            ])
        );
        expect(sheetInk(parsed, 0)).toBe(0);
        expect(sheetInk(parsed, 1)).toBeGreaterThan(200);
        expect(parsed.fields.map((f) => f.name)).toEqual(['Header', 'Name INDEX', 'Top DICT INDEX', 'String INDEX', 'Global Subr INDEX', 'Charset', 'CharStrings INDEX', 'Private DICT']);
        expect(all(parsed.fields).find((f) => f.term === 'glyph[0]')).toMatchObject({ name: 'Glyph 1', value: '“A”', raw: '34' });
    });

    it('refuses what isn’t one, and says what doesn’t fit', () => {
        expect(() => cffFile.parse(Uint8Array.from([1, 0, 4, 1, ...new Array(20).fill(0)]), { name: 'x.cff', names: [] })).toThrow(
            'This isn’t a CFF font: it has no Name INDEX of fonts where its header ends.'
        );
        const bad = cffFont();
        const charsetAt = bad.indexOf(34) - 2;
        bad[charsetAt] = 7;
        expect(cffFile.parse(bad, { name: 'x.cff', names: [] }).warnings).toContain('Its charset is format 7, which CFF doesn’t have (0 to 2).');
    });

    it('takes the end of line a PDF stream leaves after it as just that', () => {
        const parsed = cffFile.parse(Uint8Array.from([...cffFont(), 13]), { name: 'x.cff', names: [] });
        expect(parsed.fields.at(-1)).toMatchObject({ name: 'End of line', length: 1 });
        expect(parsed.end).toBe(cffFont().length + 1);
    });
});

describe.skipIf(!existsSync(join(samples, 'otf-cff.otf')))('CFF taken from an OpenType font', () => {
    it('reads the same as the OpenType font it came from', () => {
        const otf = new Uint8Array(readFileSync(join(samples, 'otf-cff.otf')));
        const view = new DataView(otf.buffer, otf.byteOffset);
        const at = recordOf(otf, 'CFF ');
        const cff = otf.slice(view.getUint32(at + 8), view.getUint32(at + 8) + view.getUint32(at + 12));
        const parsed = cffFile.parse(cff, { name: 'x.cff', names: [] });
        expect(parsed.warnings).toEqual([]);
        const whole = parse(otf, 'x.otf');
        expect(parsed.summary.find(([k]) => k === 'Glyphs')).toEqual(whole.summary.find(([k]) => k === 'Glyphs'));
    });
});

describe('a table directory’s binary search figures', () => {
    const withFigures = (range: number, selector: number, shift: number) => {
        const data = trueTypeFont();
        const v = new DataView(data.buffer, data.byteOffset);
        [range, selector, shift].forEach((x, i) => v.setUint16(6 + i * 2, x));
        const r = parse(data);
        return { warnings: r.warnings.filter((w) => w.includes('binary search')), note: all(r.fields).find((f) => f.term === 'searchRange')!.note };
    };

    it('may be right for more tables than it has, as in Windows 3.1’s own fonts', () => {
        // Arial's, for 22 tables; it has 17.
        const { warnings, note } = withFigures(256, 4, 96);
        expect(warnings).toEqual([]);
        expect(note).toContain('right for 22 tables');
    });

    it('are warned about when they’re right for no number of tables, or for fewer', () => {
        for (const figures of [
            [256, 4, 272],
            [256, 3, 96],
            [256, 4, 97],
            [32, 1, 0],
            [0, 0, 0],
        ] as [number, number, number][])
            expect(withFigures(...figures).warnings, figures.join()).toHaveLength(1);
    });
});
