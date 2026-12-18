import { bytesLabel } from '../../core/bytes';
import type { Field } from '../../core/types';
import { flagsField } from '../pe-fields';
import { glyphLabel, type Font, type TableReader } from './context';
import { nameIdLabel } from './required';
import { h, n, notBrokenDown, plural, units, type Table } from './table';

/**
 * The tables a font may have, read as OpenType 1.9.1 lays them out (https://learn.microsoft.com/typography/opentype/spec/),
 * with its names as terms: hinting (cvt, fpgm, prep, gasp), kerning (kern, both Microsoft's and Apple's), the digital
 * signature (DSIG), variations (fvar, avar, STAT), color palettes (CPAL), and smaller ones (VORG, LTSH, hdmx, meta).
 * Their programs (fpgm, prep) are bytecode and are marked, not listed.
 */

/** A list of `count` records of `size` bytes at `o`, each made by `make`, within the font's field budget. */
function records(t: Table, font: Font, o: number, count: number, size: number, cost: number, make: (k: number, at: number) => Field): Field[] {
    t.need(o, count * size, 'records');
    const shown = font.budget.share(count, cost);
    const out: Field[] = [];
    for (let k = 0; k < shown; k++) out.push(make(k, o + k * size));
    if (shown < count) out.push(notBrokenDown(t.at + o + shown * size, (count - shown) * size, `${n(count - shown)} more`));
    return out;
}

export const cvt: TableReader = (t, font) => {
    const count = t.size >> 1;
    const children = records(t, font, 0, count, 2, 1, (k, at) => t.f(`Value ${n(k)}`, at, 2, units(t.i16(at)), undefined, `[${k}]`));
    return {
        value: plural(count, 'value'),
        fields: [
            { ...t.f('Control values', 0, count * 2, plural(count, 'value'), 'Measures the hinting instructions read by number, to keep stems and heights alike across glyphs.', 'cvt'), children },
        ],
    };
};

const program =
    (what: string): TableReader =>
    (t) => ({ value: bytesLabel(t.size), fields: [t.blob('Instructions', 0, t.size, `TrueType hinting instructions (not listed here): ${what}`, 'instructions')] });
export const fpgm = program('functions that the glyphs’ own instructions call, run once when the font is first used.');
export const prep = program('run whenever the size or transformation changes, before any glyph’s own instructions.');

export const gasp: TableReader = (t, font) => {
    const version = t.u16(0);
    const count = t.u16(2);
    if (version > 1) font.warnings.push(`Its gasp table is version ${version}; there are only 0 and 1.`);
    let previous = -1;
    let unordered = false;
    const children = records(t, font, 4, count, 4, 6, (k, at) => {
        const size = t.u16(at);
        if (size <= previous) unordered = true;
        previous = size;
        return {
            ...t.f(size === 0xffff ? 'Every larger size' : `Up to ${n(size)} pixels per em`, at, 4, undefined, undefined, `gaspRanges[${k}]`),
            children: [
                t.f('Up to', at, 2, size === 0xffff ? 'any size' : `${n(size)} pixels per em`, 'The largest size this range covers; the last range should be 0xFFFF.', 'rangeMaxPPEM', size),
                flagsField(
                    'Behavior',
                    t.at + at + 2,
                    2,
                    t.u16(at + 2),
                    [
                        [0x1, 'Grid-fit', 'GASP_GRIDFIT', 'Run the hinting instructions.'],
                        [0x2, 'Grayscale', 'GASP_DOGRAY', 'Smooth edges in shades of gray.'],
                        [0x4, 'Symmetric grid-fit', 'GASP_SYMMETRIC_GRIDFIT', 'Hint for ClearType (version 1 only).'],
                        [0x8, 'Symmetric smoothing', 'GASP_SYMMETRIC_SMOOTHING', 'Smooth across and up with ClearType (version 1 only).'],
                    ],
                    'How glyphs are drawn at these sizes.',
                    'rangeGaspBehavior',
                    false
                ),
            ],
        };
    });
    if (unordered) font.warnings.push('Its gasp ranges aren’t in increasing order of size.');
    return {
        value: plural(count, 'range'),
        fields: [
            t.f('Version', 0, 2, version, '0, or 1 with the ClearType flags.', 'version'),
            t.f('Ranges', 2, 2, n(count), undefined, 'numRanges'),
            { ...t.f('Ranges', 4, count * 4, plural(count, 'range'), 'How to draw the glyphs at each range of sizes.', 'gaspRanges'), children },
        ],
    };
};

/** A kern subtable of pairs (format 0), Microsoft's or Apple's: the same after their headers. */
function kernPairs(t: Table, font: Font, o: number, fields: Field[]): number {
    const pairs = t.u16(o);
    fields.push(
        t.f('Pairs', o, 2, n(pairs), 'How many kerning pairs follow.', 'nPairs'),
        t.f('Search range', o + 2, 2, n(t.u16(o + 2)), 'For a binary search: 6 times the largest power of 2 not more than the pair count.', 'searchRange'),
        t.f('Entry selector', o + 4, 2, n(t.u16(o + 4)), 'For a binary search: how many times to halve.', 'entrySelector'),
        t.f('Range shift', o + 6, 2, n(t.u16(o + 6)), 'For a binary search: 6 times the pairs, less the search range.', 'rangeShift')
    );
    let previous = -1;
    let unsorted = 0;
    for (let k = 0; k < pairs && t.has(o + 8 + k * 6, 6); k++) {
        const key = t.u32(o + 8 + k * 6);
        if (key <= previous) unsorted++;
        previous = key;
    }
    if (unsorted) font.warnings.push(`${plural(unsorted, 'kerning pair')} ${unsorted === 1 ? 'is' : 'are'} out of order: a binary search for ${unsorted === 1 ? 'it' : 'them'} would fail.`);
    const children = records(t, font, o + 8, pairs, 6, 4, (k, at) => {
        const [left, right, value] = [t.u16(at), t.u16(at + 2), t.i16(at + 4)];
        return {
            ...t.f(`${glyphLabel(font, left)} then ${glyphLabel(font, right)}`, at, 6, units(value), undefined, `pairs[${k}]`),
            children: [
                t.f('Left glyph', at, 2, glyphLabel(font, left), undefined, 'left', left),
                t.f('Right glyph', at + 2, 2, glyphLabel(font, right), undefined, 'right', right),
                t.f('Adjustment', at + 4, 2, units(value), 'How much closer (negative) or further apart to set them.', 'value', value),
            ],
        };
    });
    fields.push({ ...t.f('Kerning pairs', o + 8, pairs * 6, plural(pairs, 'pair'), 'Each a left glyph, a right glyph, and how much to move the right one when they meet.', 'kerningPairs'), children });
    return pairs;
}

export const kern: TableReader = (t, font) => {
    const apple = t.u16(0) === 1;
    const fields: Field[] = [];
    const count = apple ? t.u32(4) : t.u16(2);
    fields.push(
        apple
            ? t.f('Version', 0, 4, '1.0 (Apple)', 'Apple’s kern table, whose subtables have 32-bit lengths.', 'version', h(t.u32(0), 8))
            : t.f('Version', 0, 2, t.u16(0), 'Microsoft’s kern table, version 0.', 'version'),
        apple ? t.f('Subtables', 4, 4, n(count), undefined, 'nTables') : t.f('Subtables', 2, 2, n(count), undefined, 'nTables')
    );
    if (!apple && t.u16(0) !== 0) font.warnings.push(`Its kern table is version ${t.u16(0)}; there are 0 (Microsoft’s) and 1.0 (Apple’s).`);
    let o = apple ? 8 : 4;
    let total = 0;
    for (let k = 0; k < count && o < t.size; k++) {
        const start = o;
        const children: Field[] = [];
        let length: number;
        let format: number;
        if (apple) {
            length = t.u32(o);
            const coverage = t.u16(o + 4);
            format = coverage & 0xff;
            children.push(
                t.f('Length', o, 4, bytesLabel(length), undefined, 'length'),
                flagsField(
                    'Coverage',
                    t.at + o + 4,
                    2,
                    coverage,
                    [
                        [0x8000, 'Vertical', 'kernVertical', 'For vertical text.'],
                        [0x4000, 'Across the line', 'kernCrossStream', 'Moves glyphs across the line rather than along it.'],
                        [0x2000, 'Varies', 'kernVariation', 'Has variation values.'],
                    ],
                    `Which way it kerns; its format is ${format}, in the low byte.`,
                    'coverage',
                    false,
                    0xff
                ),
                t.f('Tuple index', o + 6, 2, t.u16(o + 6), 'For variations: which tuple it’s for.', 'tupleIndex')
            );
            o += 8;
        } else {
            length = t.u16(o + 2);
            const coverage = t.u16(o + 4);
            format = coverage >> 8;
            children.push(
                t.f('Version', o, 2, t.u16(o), 'Always 0.', 'version'),
                t.f('Length', o + 2, 2, bytesLabel(length), 'The subtable’s length, header and all.', 'length'),
                flagsField(
                    'Coverage',
                    t.at + o + 4,
                    2,
                    coverage,
                    [
                        [0x1, 'Horizontal', 'bit 0', 'For horizontal text.'],
                        [0x2, 'Least values', 'bit 1', 'Its values are the least distances between glyphs, not adjustments.'],
                        [0x4, 'Across the line', 'bit 2', 'Moves glyphs across the line rather than along it.'],
                        [0x8, 'Replaces', 'bit 3', 'Its values replace what the subtables before it added up to.'],
                    ],
                    `Which way it kerns; its format is ${format}, in the high byte.`,
                    'coverage',
                    false,
                    0xff00
                )
            );
            o += 6;
        }
        if (format === 0) total += kernPairs(t, font, o, children);
        // A Microsoft subtable's 16-bit length can't hold a big format 0 one: fonts with over 10,920 pairs write it cut short, and Windows works it out from the pair count.
        const end = format === 0 ? o + 8 + t.u16(o) * 6 : start + length;
        if (format !== 0)
            children.push(
                t.blob(
                    format === 2 ? 'Class tables and values' : 'Data',
                    o,
                    Math.min(end, t.size) - o,
                    format === 2 ? 'Glyphs sorted into left and right classes, and an array of adjustments for each pair of classes.' : `A format ${format} subtable, not broken down here.`
                )
            );
        fields.push({
            ...t.f(`Subtable ${k + 1}`, start, Math.min(end, t.size) - start, `format ${format}${format === 0 ? `, ${plural(t.u16(o), 'pair')}` : ''}`, undefined, `subtable[${k}]`),
            children,
        });
        if (end <= start) break;
        o = end;
    }
    return { value: `${plural(count, 'subtable')}${total ? `, ${plural(total, 'pair')}` : ''}`, fields };
};

export const dsig: TableReader = (t, font) => {
    const version = t.u32(0);
    const count = t.u16(4);
    const flags = t.u16(6);
    if (version !== 1) font.warnings.push(`Its DSIG table is version ${version}; there is only 1.`);
    const fields: Field[] = [
        t.f('Version', 0, 4, version, 'Always 1.', 'version'),
        t.f('Signatures', 4, 2, n(count), 'How many signatures follow: 0 in the placeholder table many fonts carry so older Office versions treat them as OpenType.', 'numSignatures'),
        flagsField('Flags', t.at + 6, 2, flags, [[0x1, 'Can’t be signed again', 'bit 0', 'Its signatures must not be replaced.']], 'What may be done with its signatures.', 'flags', false),
    ];
    const blocks: Field[] = [];
    const children = records(t, font, 8, count, 12, 4, (k, at) => {
        const [format, length, offset] = [t.u32(at), t.u32(at + 4), t.u32(at + 8)];
        if (format === 1 && t.has(offset, 8)) {
            const size = t.u32(offset + 4);
            const fits = t.has(offset + 8, size);
            if (fits) {
                font.entries.push({ name: null, label: `signature-${k + 1}.p7s`, offset: t.at + offset + 8, size, data: t.bytes(offset + 8, size), format: 'pkcs7' });
            } else font.warnings.push(`Signature ${k + 1} in its DSIG table runs past the table’s end.`);
            blocks.push({
                ...t.f(`Signature ${k + 1}`, offset, Math.min(8 + size, t.size - offset), 'PKCS #7', undefined, 'SignatureBlockFormat1'),
                children: [
                    t.f('Reserved', offset, 2, t.u16(offset), 'Always 0.', 'reserved1'),
                    t.f('Reserved', offset + 2, 2, t.u16(offset + 2), 'Always 0.', 'reserved2'),
                    t.f('Length', offset + 4, 4, bytesLabel(size), undefined, 'signatureLength'),
                    t.blob(
                        'Signature',
                        offset + 8,
                        Math.min(size, t.size - offset - 8),
                        'A PKCS #7 signature over the font’s tables (all but DSIG), opened from the Contents tab. It isn’t checked here.',
                        'signature'
                    ),
                ],
            });
        } else if (!t.has(offset, Math.max(length, 1))) font.warnings.push(`Signature ${k + 1} in its DSIG table is past the table’s end.`);
        return {
            ...t.f(`Signature ${k + 1}`, at, 12, `format ${format}, ${bytesLabel(length)}`, undefined, `signatureRecords[${k}]`),
            children: [
                t.f('Format', at, 4, format, 'Always 1: a PKCS #7 signature.', 'format'),
                t.f('Length', at + 4, 4, bytesLabel(length), undefined, 'length'),
                t.f('Offset', at + 8, 4, `byte ${n(offset)}`, 'Where the signature is, from the table’s start.', 'signatureBlockOffset', offset),
            ],
        };
    });
    fields.push({ ...t.f('Signature records', 8, count * 12, plural(count, 'record'), undefined, 'signatureRecords'), children }, ...blocks);
    return { value: count ? `${plural(count, 'signature')} (not checked)` : 'no signatures (a placeholder)', fields };
};

const AXES: Record<string, string> = { wght: 'Weight', wdth: 'Width', ital: 'Italic', slnt: 'Slant', opsz: 'Optical size' };

export const fvar: TableReader = (t, font) => {
    const axesAt = t.u16(4);
    const axisCount = t.u16(8);
    const axisSize = t.u16(10);
    const instanceCount = t.u16(12);
    const instanceSize = t.u16(14);
    if (axisSize !== 20) font.warnings.push(`Its fvar table gives ${n(axisSize)} bytes for each axis; OpenType says 20.`);
    if (instanceSize !== axisCount * 4 + 4 && instanceSize !== axisCount * 4 + 6)
        font.warnings.push(`Its fvar table gives ${n(instanceSize)} bytes for each instance, which isn’t ${axisCount * 4 + 4} or ${axisCount * 4 + 6}.`);
    const name = (id: number) => font.names.get(id) ?? nameIdLabel(id);
    const axes: string[] = [];
    const axisFields = records(t, font, axesAt, axisCount, axisSize, 7, (k, at) => {
        const tag = t.tag4(at);
        axes.push(tag);
        return {
            ...t.f(`${AXES[tag] ?? `“${tag}”`} axis`, at, axisSize, `${t.fixed(at + 4)} to ${t.fixed(at + 12)}, ${t.fixed(at + 8)} by default`, undefined, `axes[${k}]`),
            children: [
                t.f('Tag', at, 4, `“${tag}”${AXES[tag] ? ` (${AXES[tag]})` : ''}`, 'Which way the design varies: lowercase tags are registered ones, capitals the font’s own.', 'axisTag', tag),
                t.f('Least', at + 4, 4, t.fixed(at + 4), undefined, 'minValue', h(t.u32(at + 4), 8)),
                t.f('Default', at + 8, 4, t.fixed(at + 8), 'The value the font’s own outlines are drawn at.', 'defaultValue', h(t.u32(at + 8), 8)),
                t.f('Most', at + 12, 4, t.fixed(at + 12), undefined, 'maxValue', h(t.u32(at + 12), 8)),
                flagsField('Flags', t.at + at + 16, 2, t.u16(at + 16), [[0x1, 'Hidden', 'HIDDEN_AXIS', 'Not to be shown in menus.']], 'Whether the axis is shown to people.', 'flags', false),
                t.f('Name', at + 18, 2, `“${name(t.u16(at + 18))}”`, 'The axis’s name, in the name table.', 'axisNameID', t.u16(at + 18)),
            ],
        };
    });
    const instancesAt = axesAt + axisCount * axisSize;
    const instanceFields = records(t, font, instancesAt, instanceCount, instanceSize, axisCount + 4, (k, at) => {
        const children: Field[] = [
            t.f('Style name', at, 2, `“${name(t.u16(at))}”`, 'Its style’s name, in the name table.', 'subfamilyNameID', t.u16(at)),
            t.f('Flags', at + 2, 2, t.u16(at + 2), 'Reserved: 0.', 'flags'),
        ];
        for (let a = 0; a < axisCount; a++)
            children.push(t.f(AXES[axes[a]] ?? `“${axes[a] ?? a}”`, at + 4 + a * 4, 4, t.fixed(at + 4 + a * 4), undefined, `coordinates[${a}]`, h(t.u32(at + 4 + a * 4), 8)));
        if (instanceSize >= axisCount * 4 + 6)
            children.push(
                t.f(
                    'PostScript name',
                    at + 4 + axisCount * 4,
                    2,
                    t.u16(at + 4 + axisCount * 4) === 0xffff ? 'none' : `“${name(t.u16(at + 4 + axisCount * 4))}”`,
                    undefined,
                    'postScriptNameID',
                    t.u16(at + 4 + axisCount * 4)
                )
            );
        return { ...t.f(`“${name(t.u16(at))}”`, at, instanceSize, 'named instance', undefined, `instances[${k}]`), children };
    });
    return {
        value: `${plural(axisCount, 'axis')}, ${plural(instanceCount, 'named instance')}`,
        fields: [
            t.f('Version', 0, 4, t.version(0), 'Always 1.0.', 'majorVersion, minorVersion'),
            t.f('Axes offset', 4, 2, `byte ${n(axesAt)}`, 'Where the axes start, from the table’s start.', 'axesArrayOffset', axesAt),
            t.f('Reserved', 6, 2, t.u16(6), 'Always 2.', 'reserved'),
            t.f('Axes', 8, 2, n(axisCount), 'How many ways the design can vary.', 'axisCount'),
            t.f('Axis size', 10, 2, bytesLabel(axisSize), 'Always 20.', 'axisSize'),
            t.f('Named instances', 12, 2, n(instanceCount), 'How many named styles it offers along its axes.', 'instanceCount'),
            t.f('Instance size', 14, 2, bytesLabel(instanceSize), undefined, 'instanceSize'),
            { ...t.f('Axes', axesAt, axisCount * axisSize, plural(axisCount, 'axis'), 'Each way the design varies, and how far.', 'axes'), children: axisFields },
            {
                ...t.f('Named instances', instancesAt, instanceCount * instanceSize, plural(instanceCount, 'instance'), 'Named styles: a point along each axis.', 'instances'),
                children: instanceFields,
            },
        ],
    };
};

export const cpal: TableReader = (t, font) => {
    const version = t.u16(0);
    const entries = t.u16(2);
    const palettes = t.u16(4);
    const colors = t.u16(6);
    const colorsAt = t.u32(8);
    const fields: Field[] = [
        t.f('Version', 0, 2, version, '0, or 1 with palette names and kinds.', 'version'),
        t.f('Colors in a palette', 2, 2, n(entries), undefined, 'numPaletteEntries'),
        t.f('Palettes', 4, 2, n(palettes), undefined, 'numPalettes'),
        t.f('Colors', 6, 2, n(colors), 'How many colors the color records hold, across every palette.', 'numColorRecords'),
        t.f('Colors offset', 8, 4, `byte ${n(colorsAt)}`, 'Where the colors start, from the table’s start.', 'colorRecordsArrayOffset', colorsAt),
    ];
    let bad = 0;
    fields.push({
        ...t.f('Palette starts', 12, palettes * 2, plural(palettes, 'palette'), 'For each palette, the number of its first color in the color records.', 'colorRecordIndices'),
        children: records(t, font, 12, palettes, 2, 1, (k, at) => {
            if (t.u16(at) + entries > colors) bad++;
            return t.f(`Palette ${k}`, at, 2, `from color ${n(t.u16(at))}`, undefined, `colorRecordIndices[${k}]`, t.u16(at));
        }),
    });
    if (bad) font.warnings.push(`${plural(bad, 'palette')} in its CPAL table ${bad === 1 ? 'runs' : 'run'} past its colors.`);
    const hexColor = (at: number) => `#${[t.u8(at + 2), t.u8(at + 1), t.u8(at)].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    fields.push({
        ...t.f('Colors', colorsAt, colors * 4, plural(colors, 'color'), 'Each color as blue, green, red and alpha bytes.', 'colorRecords'),
        children: records(t, font, colorsAt, colors, 4, 1, (k, at) =>
            t.f(`Color ${n(k)}`, at, 4, `${hexColor(at)}${t.u8(at + 3) === 255 ? '' : `, ${Math.round((t.u8(at + 3) / 255) * 100)}% opaque`}`, undefined, `colorRecords[${k}]`, h(t.u32(at), 8))
        ),
    });
    if (version >= 1 && t.has(12 + palettes * 2, 12)) {
        const o = 12 + palettes * 2;
        fields.push(
            t.f('Palette kinds offset', o, 4, t.u32(o) ? `byte ${n(t.u32(o))}` : 'none', 'Where each palette says what background it’s for.', 'paletteTypesArrayOffset', t.u32(o)),
            t.f('Palette names offset', o + 4, 4, t.u32(o + 4) ? `byte ${n(t.u32(o + 4))}` : 'none', 'Where each palette’s name ID is.', 'paletteLabelsArrayOffset', t.u32(o + 4)),
            t.f('Color names offset', o + 8, 4, t.u32(o + 8) ? `byte ${n(t.u32(o + 8))}` : 'none', 'Where each color’s name ID is.', 'paletteEntryLabelsArrayOffset', t.u32(o + 8))
        );
        const lists: [number, number, string, string][] = [
            [t.u32(o), palettes * 4, 'Palette kinds', 'paletteTypes'],
            [t.u32(o + 4), palettes * 2, 'Palette names', 'paletteLabels'],
            [t.u32(o + 8), entries * 2, 'Color names', 'paletteEntryLabels'],
        ];
        for (const [at, size, label, term] of lists) if (at && t.has(at, size)) fields.push(t.blob(label, at, size, undefined, term));
    }
    return { value: `${plural(palettes, 'palette')} of ${plural(entries, 'color')}`, fields };
};

export const vorg: TableReader = (t, font) => {
    const count = t.u16(6);
    return {
        value: plural(count, 'glyph'),
        fields: [
            t.f('Version', 0, 4, t.version(0), 'Always 1.0.', 'majorVersion, minorVersion'),
            t.f('Default origin', 4, 2, units(t.i16(4)), 'Where vertical text puts the top of a glyph not listed below.', 'defaultVertOriginY'),
            t.f('Glyphs', 6, 2, n(count), undefined, 'numVertOriginYMetrics'),
            {
                ...t.f('Origins', 8, count * 4, plural(count, 'glyph'), 'Glyphs whose vertical origin isn’t the default.', 'vertOriginYMetrics'),
                children: records(t, font, 8, count, 4, 1, (k, at) => t.f(glyphLabel(font, t.u16(at)), at, 4, units(t.i16(at + 2)), undefined, `vertOriginYMetrics[${k}]`)),
            },
        ],
    };
};

export const ltsh: TableReader = (t, font) => {
    const count = t.u16(2);
    if (count !== font.glyphCount) font.warnings.push(`Its LTSH table is for ${plural(count, 'glyph')}, but maxp says the font has ${n(font.glyphCount)}.`);
    return {
        value: plural(count, 'glyph'),
        fields: [
            t.f('Version', 0, 2, t.u16(0), 'Always 0.', 'version'),
            t.f('Glyphs', 2, 2, n(count), undefined, 'numGlyphs'),
            {
                ...t.f(
                    'Sizes',
                    4,
                    count,
                    plural(count, 'glyph'),
                    'For each glyph, the size in pixels per em from which its hinted width scales in step with the size: 1 when it always does.',
                    'yPels'
                ),
                children: records(t, font, 4, count, 1, 1, (k, at) => t.f(glyphLabel(font, k), at, 1, t.u8(at), undefined, `yPels[${k}]`)),
            },
        ],
    };
};

export const hdmx: TableReader = (t, font) => {
    const count = t.i16(2);
    const size = t.i32(4);
    if (size < font.glyphCount + 2 || size % 4) font.warnings.push(`Its hdmx records are ${bytesLabel(size)} each, which isn’t ${plural(font.glyphCount, 'glyph')} plus 2, padded to 4.`);
    const children = records(t, font, 8, Math.max(0, count), Math.max(size, 1), 3, (k, at) => ({
        ...t.f(`${t.u8(at)} pixels per em`, at, size, `widest ${t.u8(at + 1)} pixels`, undefined, `records[${k}]`),
        children: [
            t.f('Size', at, 1, `${t.u8(at)} pixels per em`, undefined, 'pixelSize'),
            t.f('Widest', at + 1, 1, `${t.u8(at + 1)} pixels`, undefined, 'maxWidth'),
            t.blob('Widths', at + 2, size - 2, 'Each glyph’s advance width in whole pixels at this size, once hinted (and padding).', 'widths'),
        ],
    }));
    return {
        value: plural(count, 'size'),
        fields: [
            t.f('Version', 0, 2, t.u16(0), 'Always 0.', 'version'),
            t.f('Sizes', 2, 2, n(count), undefined, 'numRecords'),
            t.f('Record size', 4, 4, bytesLabel(size), undefined, 'sizeDeviceRecord'),
            { ...t.f('Records', 8, Math.max(0, count) * size, plural(count, 'size'), 'Hinted widths at sizes where they don’t scale in step.', 'records'), children },
        ],
    };
};

export const meta: TableReader = (t, font) => {
    const count = t.u32(12);
    const texts: Field[] = [];
    const maps = records(t, font, 16, count, 12, 4, (k, at) => {
        const [tag, offset, length] = [t.tag4(at), t.u32(at + 4), t.u32(at + 8)];
        if (t.has(offset, length)) {
            const text = new TextDecoder().decode(t.bytes(offset, length));
            texts.push(
                t.f(
                    `“${tag}”`,
                    offset,
                    length,
                    tag === 'dlng' || tag === 'slng' ? text : bytesLabel(length),
                    tag === 'dlng' ? 'The scripts and languages the font is designed for.' : tag === 'slng' ? 'The scripts and languages the font can show.' : undefined
                )
            );
        } else font.warnings.push(`Its meta table’s “${tag}” data is past the table’s end.`);
        return {
            ...t.f(`“${tag}”`, at, 12, bytesLabel(length), undefined, `dataMaps[${k}]`),
            children: [
                t.f('Tag', at, 4, tag, undefined, 'tag'),
                t.f('Offset', at + 4, 4, `byte ${n(offset)}`, 'From the table’s start.', 'dataOffset', offset),
                t.f('Length', at + 8, 4, bytesLabel(length), undefined, 'dataLength'),
            ],
        };
    });
    return {
        value: plural(count, 'entry'),
        fields: [
            t.f('Version', 0, 4, t.u32(0), 'Always 1.', 'version'),
            t.f('Flags', 4, 4, t.u32(4), 'Reserved: 0.', 'flags'),
            t.f('Reserved', 8, 4, t.u32(8), undefined, 'reserved'),
            t.f('Entries', 12, 4, n(count), undefined, 'dataMapsCount'),
            { ...t.f('Entries', 16, count * 12, plural(count, 'entry'), undefined, 'dataMaps'), children: maps },
            ...texts,
        ],
    };
};

/** What the tables that aren't broken down are for, in words. */
export const TABLE_NOTES: Record<string, string> = {
    avar: 'How a variable font’s axes map onto its design, piece by piece (not broken down here).',
    gvar: 'How each TrueType glyph’s points move along a variable font’s axes (not broken down here).',
    cvar: 'How the control values change along a variable font’s axes (not broken down here).',
    HVAR: 'How advance widths change along a variable font’s axes (not broken down here).',
    VVAR: 'How advance heights change along a variable font’s axes (not broken down here).',
    MVAR: 'How the font’s other measures change along its axes (not broken down here).',
    STAT: 'How each style along the axes is named, for menus (not broken down here).',
    CFF2: 'Outlines in the Compact Font Format version 2, used by variable fonts (not read here).',
    EBDT: 'Bitmaps of the glyphs, at set sizes (not broken down here).',
    EBLC: 'Where the bitmaps in EBDT are (not broken down here).',
    EBSC: 'Which bitmap sizes to scale for sizes that don’t have their own (not broken down here).',
    CBDT: 'Color bitmaps of the glyphs, as PNG pictures (not broken down here).',
    CBLC: 'Where the color bitmaps in CBDT are (not broken down here).',
    sbix: 'Apple’s bitmaps of the glyphs, as PNG or JPEG pictures (not broken down here).',
    'SVG ': 'Glyphs drawn as SVG documents (not broken down here).',
    COLR: 'Color glyphs, as layers of other glyphs in the CPAL colors (not broken down here).',
    BASE: 'Where each script’s baselines are (not broken down here).',
    JSTF: 'How to stretch or shrink lines for justified text (not broken down here).',
    MATH: 'Measures and glyph variants for setting math (not broken down here).',
    VDMX: 'The tallest and deepest any glyph is at each size, for clipping (not broken down here).',
    PCLT: 'Measures for HP’s PCL 5 printers (not broken down here).',
    morx: 'Apple’s extended glyph metamorphosis: its substitutions and ligatures (not broken down here).',
    mort: 'Apple’s glyph metamorphosis: its substitutions and ligatures (not broken down here).',
    feat: 'Apple’s list of the font’s typographic features (not broken down here).',
    kerx: 'Apple’s extended kerning (not broken down here).',
    prop: 'Apple’s glyph properties (not broken down here).',
    bsln: 'Apple’s baselines (not broken down here).',
    opbd: 'Apple’s optical bounds (not broken down here).',
    trak: 'Apple’s tracking: spacing that changes with size (not broken down here).',
    lcar: 'Apple’s ligature caret positions (not broken down here).',
    just: 'Apple’s justification (not broken down here).',
    Zapf: 'Apple’s glyph information (not broken down here).',
    bdat: 'Apple’s bitmaps of the glyphs (not broken down here).',
    bloc: 'Where Apple’s bitmaps are (not broken down here).',
    FFTM: 'When FontForge made the font (not broken down here).',
    TTFA: 'The options ttfautohint hinted the font with (not broken down here).',
};
