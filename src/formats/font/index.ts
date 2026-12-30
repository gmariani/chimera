import { bytesLabel, field, fillGaps } from '../../core/bytes';
import { checkCount } from '../../core/limits';
import { maxOf } from '../../core/math';
import type { Field, FormatParser, Preview } from '../../core/types';
import { readCff, type Cff } from './cff';
import { cmap } from './cmap';
import type { Font, TableReader } from './context';
import { glyfTable, trueTypeGlyph } from './glyf';
import { gdefTable, gposTable, gsubTable } from './layout';
import { cpal, cvt, dsig, fpgm, fvar, gasp, hdmx, kern, ltsh, meta, prep, TABLE_NOTES, vorg } from './optional';
import type { PathCommand } from './raster';
import { head, hhea, hmtx, loca, maxp, name, nameIdLabel, os2, post, vhea, vmtx } from './required';
import { glyphSheet } from './sheet';
import { Fields, h, n, plural, Table } from './table';

/**
 * TrueType and OpenType fonts: the sfnt structure, as OpenType 1.9.1 lays it out
 * (https://learn.microsoft.com/typography/opentype/spec/otff), with Apple's TrueType Reference Manual for the "true"
 * fonts and tables only Apple uses. A table directory (its version, how many tables, and binary search figures), then a
 * record for each table (its tag, checksum, offset and length), then the tables. head, hhea, maxp, name, OS/2, post and
 * cmap describe the font; the outlines are TrueType curves (glyf, found through loca) or CFF. A collection (ttcf) holds
 * several fonts, which may share tables. The spec's names for every field are the terms.
 */

const TABLE_NAMES: Record<string, string> = {
    head: 'Font header', hhea: 'Horizontal header', hmtx: 'Horizontal metrics', maxp: 'Maximum profile', name: 'Naming', 'OS/2': 'OS/2 and Windows metrics', post: 'PostScript',
    cmap: 'Character to glyph mapping', glyf: 'Glyph data', loca: 'Glyph locations', 'CFF ': 'Compact Font Format outlines', CFF2: 'Compact Font Format 2 outlines', VORG: 'Vertical origins',
    kern: 'Kerning', GSUB: 'Glyph substitution', GPOS: 'Glyph positioning', GDEF: 'Glyph definitions', BASE: 'Baselines', JSTF: 'Justification', MATH: 'Math layout',
    'cvt ': 'Control values', fpgm: 'Font program', prep: 'Control value program', gasp: 'Grid-fitting and scan-conversion', hdmx: 'Horizontal device metrics', LTSH: 'Linear threshold', VDMX: 'Vertical device metrics',
    vhea: 'Vertical header', vmtx: 'Vertical metrics', DSIG: 'Digital signature', COLR: 'Color layers', CPAL: 'Color palettes', 'SVG ': 'SVG glyphs', sbix: 'Bitmap graphics', CBDT: 'Color bitmap data', CBLC: 'Color bitmap locations',
    EBDT: 'Bitmap data', EBLC: 'Bitmap locations', EBSC: 'Bitmap scaling', fvar: 'Font variations', gvar: 'Glyph variations', avar: 'Axis variations', cvar: 'Control value variations', STAT: 'Style attributes',
    HVAR: 'Horizontal metrics variations', VVAR: 'Vertical metrics variations', MVAR: 'Metrics variations', meta: 'Metadata', PCLT: 'PCL 5',
    morx: 'Extended glyph metamorphosis', mort: 'Glyph metamorphosis', feat: 'Feature names', kerx: 'Extended kerning', prop: 'Glyph properties', bsln: 'Baselines', opbd: 'Optical bounds', trak: 'Tracking',
    lcar: 'Ligature carets', just: 'Justification', Zapf: 'Glyph information', bdat: 'Bitmap data', bloc: 'Bitmap locations', FFTM: 'FontForge timestamps', TTFA: 'ttfautohint options',
}; // prettier-ignore

/** Each table's reader. The order is the order they're read in: what later tables need (counts, names) comes first. */
const READERS: [string, TableReader][] = [
    ['head', head],
    ['maxp', maxp],
    ['hhea', hhea],
    ['vhea', vhea],
    ['name', name],
    ['OS/2', os2],
    ['post', post],
    ['CFF ', () => ({ fields: [] })], // read on its own below, for its glyph names
    ['cmap', cmap],
    ['loca', loca],
    ['hmtx', hmtx],
    ['vmtx', vmtx],
    ['GDEF', gdefTable],
    ['GSUB', gsubTable],
    ['GPOS', gposTable],
    ['kern', kern],
    ['gasp', gasp],
    ['cvt ', cvt],
    ['fpgm', fpgm],
    ['prep', prep],
    ['fvar', fvar],
    ['CPAL', cpal],
    ['VORG', vorg],
    ['LTSH', ltsh],
    ['hdmx', hdmx],
    ['meta', meta],
    ['DSIG', dsig],
    ['glyf', glyfTable],
];
const ORDER = new Map(READERS.map(([tag], k) => [tag, k]));
/** Tables whose unmarked bytes are data not broken down, rather than bytes nothing points to. */
const PARTLY_READ = new Set(['GSUB', 'GPOS', 'GDEF', 'cmap', 'kern']);

interface Record_ {
    tag: string;
    checksum: number;
    offset: number;
    length: number;
}

/** The 32-bit sum of a table's bytes as big-endian numbers, padded with zeros to a multiple of 4. */
function checksum(data: Uint8Array, offset: number, length: number, skip = -1): number {
    let sum = 0;
    const end = Math.min(offset + length, data.length);
    for (let o = offset; o < end; o += 4) {
        if (o === skip) continue;
        const v = ((data[o] << 24) | ((data[o + 1] ?? 0) << 16) | ((data[o + 2] ?? 0) << 8) | (data[o + 3] ?? 0)) >>> 0;
        // Past the table's end inside the last word, the padding counts as 0.
        const keep = end - o >= 4 ? v : (v >>> ((4 - (end - o)) * 8)) << ((4 - (end - o)) * 8);
        sum = (sum + (keep >>> 0)) >>> 0;
    }
    return sum;
}

const newFont = (budget: Fields, warnings: string[], entries: Font['entries']): Font => ({
    budget,
    warnings,
    entries,
    glyphCount: 0,
    unitsPerEm: 1000,
    indexToLocFormat: 0,
    hMetrics: 0,
    vMetrics: 0,
    ascender: 800,
    descender: -200,
    names: new Map(),
    glyphNames: [],
    characters: new Map(),
    mapped: 0,
    loca: null,
});

const parser: FormatParser = {
    parse(data) {
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const u16 = (at: number) => view.getUint16(at);
        const u32 = (at: number) => view.getUint32(at);
        const tag = (at: number) => String.fromCharCode(...data.subarray(at, at + 4));
        const fields: Field[] = [];
        const warnings: string[] = [];
        const entries: Font['entries'] = [];
        const budget = new Fields();
        if (data.length < 12) throw new Error('This isn’t a font: it’s too short for a table directory.');

        // A collection: its header, then each font's table directory.
        let directories = [0];
        const collection = tag(0) === 'ttcf';
        if (collection) {
            const major = u16(4);
            const count = checkCount(u32(8), 4, data.length - 12, 'Fonts in the collection');
            directories = Array.from({ length: count }, (_, k) => u32(12 + k * 4));
            const children = [
                field('Tag', 0, 4, '“ttcf”', 'Says it’s a collection of fonts.', 'ttcTag'),
                field('Major version', 4, 2, major, '1, or 2 with a digital signature.', 'majorVersion'),
                field('Minor version', 6, 2, u16(6), 'Always 0.', 'minorVersion'),
                field('Fonts', 8, 4, n(count), 'How many fonts it holds.', 'numFonts'),
                {
                    ...field('Font offsets', 12, count * 4, plural(count, 'offset'), 'Where each font’s table directory is, from the file’s start.', 'tableDirectoryOffsets'),
                    children: directories.map((d, k) => field(`Font ${k + 1}`, 12 + k * 4, 4, `byte ${n(d)}`, undefined, `tableDirectoryOffsets[${k}]`, d)),
                },
            ];
            if (major === 2 && data.length >= 24 + count * 4) {
                const at = 12 + count * 4;
                const dsigTag = u32(at);
                children.push(
                    field('Signature tag', at, 4, dsigTag ? `“${tag(at)}”` : 'none', '“DSIG” when the collection is signed, otherwise 0.', 'dsigTag'),
                    field('Signature length', at + 4, 4, bytesLabel(u32(at + 4)), undefined, 'dsigLength'),
                    field('Signature offset', at + 8, 4, u32(at + 8) ? `byte ${n(u32(at + 8))}` : 'none', undefined, 'dsigOffset', u32(at + 8))
                );
            }
            if (major !== 1 && major !== 2) warnings.push(`Its collection header is version ${major}; there are 1 and 2.`);
            const last = children[children.length - 1];
            fields.push({
                ...field('Collection header', 0, last.offset + last.length, plural(count, 'font'), 'A collection: several fonts in one file, which may share tables.', 'TTCHeader'),
                children,
            });
            if (!count) throw new Error('This isn’t a font: the collection holds no fonts.');
        }

        const read = new Map<string, Field>();
        const fonts: { font: Font; records: Record_[]; flavor: string; cff: Cff | null }[] = [];
        directories.forEach((base, f) => {
            const label = collection ? `, font ${f + 1}` : '';
            const where = collection ? ` in font ${f + 1}` : '';
            if (base + 12 > data.length) {
                if (!f) throw new Error('This isn’t a font: its table directory is past the end of the file.');
                warnings.push(`Font ${f + 1}’s table directory is past the end of the file.`);
                return;
            }
            const version = u32(base);
            const numTables = u16(base + 4);
            if (base + 12 + numTables * 16 > data.length) {
                if (!f) throw new Error(`This isn’t a font: its ${plural(numTables, 'table record')} would run past the end of the file.`);
                warnings.push(`Font ${f + 1}’s table records run past the end of the file.`);
                return;
            }
            const flavor = version === 0x4f54544f ? 'CFF' : version === 0x00010000 || version === 0x74727565 ? 'TrueType' : version === 0x74797031 ? 'PostScript (typ1)' : 'unknown';
            if (flavor === 'unknown') {
                if (!f) throw new Error(`This isn’t a font: its version is ${h(version, 8)}, not one sfnt fonts have.`);
                warnings.push(`Font ${f + 1}’s version is ${h(version, 8)}, which isn’t one sfnt fonts have.`);
            }
            // The binary search figures: 16 × the largest power of 2 not more than the table count, and so on.
            const power = numTables ? 2 ** Math.floor(Math.log2(numTables)) : 0;
            const [range, selector, shift] = [power * 16, numTables ? Math.log2(power) : 0, numTables * 16 - power * 16];
            const searchOk = u16(base + 6) === range && u16(base + 8) === selector && u16(base + 10) === shift;
            // Windows 3.1's own TrueType fonts (Arial, Courier New, Times New Roman, Symbol, Wingdings) have the figures of a
            // font with 19 to 22 tables, but hold 14 to 17: some seem to have been taken out without redoing them. No program
            // is misled, as the records are found by their count.
            const tablesBefore = (u16(base + 6) + u16(base + 10)) / 16;
            const fromMore =
                !searchOk &&
                Number.isInteger(tablesBefore) &&
                tablesBefore > numTables &&
                u16(base + 6) === 16 * 2 ** Math.floor(Math.log2(tablesBefore)) &&
                u16(base + 8) === Math.floor(Math.log2(tablesBefore));
            const directory: Field = {
                ...field(`Table directory${label}`, base, 12, plural(numTables, 'table'), 'Says what outlines the font has, and how many tables follow.', 'TableDirectory'),
                children: [
                    field(
                        'Version',
                        base,
                        4,
                        version === 0x4f54544f
                            ? '“OTTO” (CFF outlines)'
                            : version === 0x74727565
                              ? '“true” (Apple TrueType)'
                              : version === 0x00010000
                                ? '1.0 (TrueType outlines)'
                                : version === 0x74797031
                                  ? '“typ1” (Apple PostScript)'
                                  : 'not a version',
                        '0x00010000 for TrueType outlines, “OTTO” for CFF. Apple’s fonts may say “true” (TrueType) or “typ1”.',
                        'sfntVersion',
                        h(version, 8)
                    ),
                    field('Tables', base + 4, 2, n(numTables), 'How many table records follow.', 'numTables'),
                    field(
                        'Search range',
                        base + 6,
                        2,
                        n(u16(base + 6)),
                        `For a binary search of the records: 16 times the largest power of 2 not more than the table count${searchOk ? '' : `, which here would be ${n(range)}`}.${fromMore ? ` These figures are right for ${n(tablesBefore)} tables, so some were probably taken out later; Windows 3.1’s own fonts are like this.` : ''}`,
                        'searchRange'
                    ),
                    field('Entry selector', base + 8, 2, n(u16(base + 8)), 'For a binary search: how many times to halve the search range (log₂ of that power of 2).', 'entrySelector'),
                    field('Range shift', base + 10, 2, n(u16(base + 10)), 'For a binary search: 16 times the table count, less the search range.', 'rangeShift'),
                ],
            };
            fields.push(directory);
            // Fonts made with old tools often get these wrong, and no program uses them for more than a hint.
            if (!searchOk && !fromMore && !f)
                warnings.push(`Its table directory’s binary search figures aren’t the ones ${plural(numTables, 'table')} give (${n(range)}, ${selector} and ${n(shift)}).`);

            const records: Record_[] = [];
            const recordFields: Field[] = [];
            let unsorted = false;
            const tags = new Set<string>();
            const misaligned: string[] = [];
            for (let k = 0; k < numTables; k++) {
                const at = base + 12 + k * 16;
                const r = { tag: tag(at), checksum: u32(at + 4), offset: u32(at + 8), length: u32(at + 12) };
                if (k && r.tag < records[k - 1].tag) unsorted = true;
                if (tags.has(r.tag)) warnings.push(`Its “${r.tag}” table is listed twice${where}: a program may use either.`);
                tags.add(r.tag);
                records.push(r);
                const printable = /^[\x20-\x7e]{4}$/.test(r.tag);
                recordFields.push({
                    ...field(
                        `“${r.tag}”`,
                        at,
                        16,
                        `${bytesLabel(r.length)} at byte ${n(r.offset)}`,
                        TABLE_NAMES[r.tag] ? `The ${TABLE_NAMES[r.tag].toLowerCase()} table.` : undefined,
                        `tableRecords[${k}]`
                    ),
                    children: [
                        field(
                            'Tag',
                            at,
                            4,
                            printable ? `“${r.tag}”` : 'not letters',
                            'Four letters naming the table: lowercase for those every font may have, capitals for the rest.',
                            'tableTag',
                            h(u32(at), 8)
                        ),
                        field('Checksum', at + 4, 4, h(r.checksum, 8), 'The 32-bit sum of the table’s bytes as big-endian numbers, padded to a multiple of 4.', 'checksum'),
                        field('Offset', at + 8, 4, `byte ${n(r.offset)}`, 'Where the table starts, from the file’s start: a multiple of 4.', 'offset', r.offset),
                        field('Length', at + 12, 4, bytesLabel(r.length), 'The table’s length, not counting the padding after it.', 'length', r.length),
                    ],
                });
                if (!printable) warnings.push(`Table record ${k + 1}${where} has a tag that isn’t four letters.`);
                if (r.offset + r.length > data.length) warnings.push(`Its “${r.tag}” table${where} runs past the end of the file.`);
                else if (r.offset % 4) misaligned.push(`“${r.tag}”`);
            }
            if (misaligned.length)
                warnings.push(
                    `${misaligned.length === 1 ? `Its ${misaligned[0]} table` : `${misaligned.length} of its tables (${misaligned.slice(0, 6).join(', ')}${misaligned.length > 6 ? '…' : ''})`}${where} ${misaligned.length === 1 ? 'starts' : 'start'} at a byte that isn’t a multiple of 4, as OpenType requires: a tool moved ${misaligned.length === 1 ? 'it' : 'them'} without padding.`
                );
            if (unsorted) warnings.push(`Its table records${where} aren’t sorted by tag, as OpenType requires: a program searching them may not find a table.`);
            fields.push({ ...field(`Table records${label}`, base + 12, numTables * 16, plural(numTables, 'record'), undefined, 'tableRecords'), children: recordFields });

            // Each table, in the order that lets later ones use what earlier ones say.
            const font = newFont(budget, warnings, entries);
            const byTag = new Map(records.map((r) => [r.tag, r]));
            let cff: Cff | null = null;
            const sorted = [...records].sort((a, b) => (ORDER.get(a.tag) ?? 99) - (ORDER.get(b.tag) ?? 99));
            for (const r of sorted) {
                const key = `${r.offset}:${r.length}:${r.tag}`;
                if (r.offset >= data.length) continue;
                const t = new Table(data, r.tag.trim() || r.tag, r.offset, r.length);
                let reading: { value?: string; fields: Field[] } = { fields: [] };
                const reader = READERS.find(([x]) => x === r.tag)?.[1];
                const already = read.has(key);
                try {
                    if (r.tag === 'CFF ') {
                        cff = readCff(data, r.offset, budget, Math.min(r.length, data.length - r.offset));
                        for (const p of cff.problems) warnings.push(`In its CFF table: ${p}`);
                        if (!font.glyphNames.length || font.glyphNames.every((g) => !g)) font.glyphNames = cff.glyphNames;
                        reading = { value: cff.name ? `“${cff.name}”` : undefined, fields: cff.fields };
                    } else if (reader) {
                        // A table another font of the collection shares is read again for what it tells this font, without its fields.
                        const before = budget.left;
                        reading = reader(t, font);
                        if (already) budget.left = before;
                    } else reading = { fields: [t.blob('Data', 0, t.size, TABLE_NOTES[r.tag] ?? 'A table this doesn’t read.')] };
                } catch (e) {
                    warnings.push(`Its “${r.tag}” table${where} couldn’t be read: ${(e as Error).message}`);
                }
                if (already) continue;
                const end = Math.min(r.offset + r.length, data.length);
                const inside = fillGaps(data, reading.fields, r.offset, end, PARTLY_READ.has(r.tag) ? 'Data not broken down' : 'Not used');
                const table: Field = {
                    ...field(`${r.tag.trim()} (${TABLE_NAMES[r.tag] ?? 'not an OpenType table'})${label}`, r.offset, end - r.offset, reading.value, TABLE_NOTES[r.tag], r.tag),
                    children: inside,
                };
                read.set(key, table);
                fields.push(table);
            }

            // Checksums: each table's, and the whole font's (head's adjustment makes it 0xB1B0AFBA).
            const bad: string[] = [];
            for (const r of records) {
                if (r.offset + r.length > data.length) continue;
                const sum = checksum(data, r.offset, r.length, r.tag === 'head' ? r.offset + 8 : -1);
                // DSIG's own checksum is often left 0 by signing tools: Microsoft's fonts have it so.
                if (sum !== r.checksum && !(r.tag === 'DSIG' && r.checksum === 0)) bad.push(`“${r.tag}”`);
            }
            if (bad.length)
                warnings.push(
                    bad.length === 1
                        ? `Its ${bad[0]} table’s checksum${where} doesn’t match its bytes: the table was changed after the font was made, or damaged.`
                        : `The checksums of ${bad.length} of its tables (${bad.slice(0, 6).join(', ')}${bad.length > 6 ? '…' : ''})${where} don’t match their bytes: they were changed after the font was made, or damaged.`
                );
            const headRecord = byTag.get('head');
            if (!collection && headRecord && headRecord.offset + 12 <= data.length) {
                const adjustment = u32(headRecord.offset + 8);
                const whole = (0xb1b0afba - checksum(data, 0, data.length, headRecord.offset + 8)) >>> 0;
                if (whole !== adjustment)
                    warnings.push(`Its head table’s checksum adjustment is ${h(adjustment, 8)}, but the file’s bytes need ${h(whole, 8)}: the font was changed after it was made, or damaged.`);
            }

            // What every font must have, for its outlines.
            const required = ['cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'post'];
            if (version !== 0x74727565 && version !== 0x74797031) required.push('OS/2');
            const missing = required.filter((x) => !byTag.has(x));
            if (missing.length) {
                const list = missing.map((x) => `“${x}”`);
                warnings.push(`It has no ${list.length > 1 ? `${list.slice(0, -1).join(', ')} or ${list.at(-1)}` : list[0]} table${where}, which every OpenType font must have.`);
            }
            if (flavor === 'CFF' && !byTag.has('CFF ') && !byTag.has('CFF2')) warnings.push(`It says it has CFF outlines${where}, but has no CFF table.`);
            if (flavor === 'TrueType' && byTag.has('glyf') !== byTag.has('loca'))
                warnings.push(`It has a ${byTag.has('glyf') ? 'glyf table but no loca' : 'loca table but no glyf'} table${where}: each needs the other.`);
            const cffNow = cff as Cff | null;
            if (cffNow && font.glyphCount && cffNow.glyphCount !== font.glyphCount)
                warnings.push(`Its CFF table has ${plural(cffNow.glyphCount, 'glyph')}, but maxp says ${n(font.glyphCount)}${where}.`);
            fonts.push({ font, records, flavor, cff: cffNow });
        });

        // Tables that overlap: in one font that's no font a tool makes. A collection's fonts share theirs whole.
        const spans = [...read.values()].filter((t) => t.length).sort((a, b) => a.offset - b.offset);
        let overlaps = 0;
        for (let k = 1; k < spans.length; k++) if (spans[k].offset < spans[k - 1].offset + spans[k - 1].length) overlaps++;
        if (overlaps) warnings.push(`${plural(overlaps, 'table')} overlap${overlaps === 1 ? 's' : ''} another: a font’s tables should each have bytes of their own.`);

        const end = maxOf(fields.map((f) => f.offset + f.length));
        const all = fillGaps(data, fields, 0, end, 'Not pointed to');
        const unmarked = all.filter((f) => f.name === 'Not pointed to').reduce((s, f) => s + f.length, 0);
        if (unmarked) warnings.push(`${bytesLabel(unmarked)} between its tables ${unmarked === 1 ? 'isn’t' : 'aren’t'} part of any table, and aren’t padding.`);

        // The first font: its outlines, names and summary.
        const first = fonts[0];
        const font = first.font;
        let outline: ((g: number) => PathCommand[]) | null = null;
        const byTag = new Map(first.records.map((r) => [r.tag, r]));
        const glyf = byTag.get('glyf');
        let glyphCount = font.glyphCount;
        if (first.cff) {
            const c = first.cff;
            outline = (g) => c.glyph(g);
            glyphCount ||= c.glyphCount;
        } else if (glyf && font.loca) {
            const offsets = font.loca;
            outline = (g) => trueTypeGlyph(data, glyf.offset, offsets, g);
        } else if (byTag.has('CFF2')) warnings.push('Its outlines are CFF2 (a variable font’s), which aren’t drawn here.');
        else if (!byTag.has('EBDT') && !byTag.has('CBDT') && !byTag.has('sbix') && !byTag.has('bdat')) warnings.push('It has no outlines, and no bitmaps: there’s nothing to draw.');

        const items: { title: string; preview: Preview }[] = [];
        if (outline && glyphCount) items.push(glyphSheet(outline, glyphCount, font.ascender, font.descender, warnings));
        if (font.names.size)
            items.push({
                title: 'Names',
                preview: {
                    kind: 'text',
                    text: [...font.names]
                        .sort((a, b) => a[0] - b[0])
                        .map(([id, text]) => `${nameIdLabel(id)}: ${text}`)
                        .join('\n'),
                },
            });

        const nameOf = (id: number) => font.names.get(id) ?? '';
        const signatures = entries.length;
        const flavor = first.flavor;
        return {
            title: `Font (${flavor === 'CFF' ? 'OpenType, CFF outlines' : flavor === 'TrueType' ? 'TrueType' : 'sfnt'}${collection ? ', collection' : ''})`,
            summary: [
                ['Family', nameOf(16) || nameOf(1) || first.cff?.strings.get('FamilyName') || ''],
                ['Style', nameOf(17) || nameOf(2)],
                ['Full name', nameOf(4) || first.cff?.strings.get('FullName') || ''],
                ['Version', nameOf(5)],
                ['Glyphs', glyphCount.toLocaleString('en-US')],
                ['Characters', font.mapped ? font.mapped.toLocaleString('en-US') : ''],
                ['Units per em', String(font.unitsPerEm)],
                ['Outlines', flavor],
                ['Fonts', collection ? fonts.map((x, k) => x.font.names.get(4) || `font ${k + 1}`).join(', ') : ''],
                ['Signed', signatures ? `${plural(signatures, 'signature')} (not checked)` : ''],
            ].filter(([, v]) => v) as [string, string][],
            fields: all,
            entries: entries.length ? entries : undefined,
            preview: items.length === 1 ? items[0].preview : items.length ? { kind: 'stack', items } : undefined,
            end,
            warnings: [...new Set(warnings)],
        };
    },
};

export default parser;
