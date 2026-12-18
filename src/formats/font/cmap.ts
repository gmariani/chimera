import { bytesLabel } from '../../core/bytes';
import { maxOf } from '../../core/math';
import type { Field } from '../../core/types';
import { glyphLabel, type Font, type TableReader } from './context';
import { encodingLabel, PLATFORMS } from './required';
import { character, h, n, notBrokenDown, plural, unicode, type Table } from './table';

/**
 * The cmap table (OpenType 1.9.1, https://learn.microsoft.com/typography/opentype/spec/cmap): which glyph each
 * character shows. Encoding records say which platform and encoding each subtable is for; the subtables come in nine
 * formats, from a 256-byte array (format 0) to segments of a 16-bit range (4) and groups across all of Unicode (12).
 * Format 14 says which glyph a character takes with a variation selector after it.
 */

/** Characters a font may map, at most: more than Unicode has, so only a crafted table reaches it. */
const MOST_CHARACTERS = 1_200_000;

interface Mapping {
    /** Character to glyph. */
    map: Map<number, number>;
    /** Glyphs past the font's last. */
    beyond: number;
}

/** Which subtable is the font's own map: the fullest Unicode one there is. */
const PREFERENCE = ['3:10', '0:6', '0:4', '3:1', '0:3', '0:2', '0:1', '0:0', '3:0', '1:0'];

interface Subtable {
    fields: Field[];
    value: string;
    mapping: Mapping | null;
}

function subtable(t: Table, o: number, font: Font): Subtable {
    const format = t.u16(o);
    const mapping: Mapping = { map: new Map(), beyond: 0 };
    const set = (c: number, g: number) => {
        if (!g || mapping.map.size >= MOST_CHARACTERS) return;
        if (g >= font.glyphCount) mapping.beyond++;
        if (!mapping.map.has(c)) mapping.map.set(c, g);
    };
    const fields: Field[] = [t.f('Format', o, 2, format, 'How the subtable maps characters: 0, 2, 4, 6, 8, 10, 12, 13 or 14.', 'format')];
    const language = (at: number, size: number) =>
        t.f(
            'Language',
            at,
            size,
            t[size === 2 ? 'u16' : 'u32'](at) ? `Macintosh language ${t[size === 2 ? 'u16' : 'u32'](at) - 1}` : 'Any',
            'Only for Macintosh subtables: the Mac language number plus 1, or 0 for any.',
            'language',
            t[size === 2 ? 'u16' : 'u32'](at)
        );
    const glyphs = (at: number, count: number, size: 1 | 2, first: number, name: string, term: string, note: string) => {
        t.need(at, count * size, name.toLowerCase());
        const shown = font.budget.share(count, 1);
        const children: Field[] = [];
        for (let k = 0; k < count; k++) {
            const g = size === 1 ? t.u8(at + k) : t.u16(at + k * 2);
            if (first >= 0) set(first + k, g);
            if (k < shown) children.push(t.f(first >= 0 ? character(first + k) : `Entry ${n(k)}`, at + k * size, size, g ? glyphLabel(font, g) : 'none (glyph 0)', undefined, `${term}[${k}]`, g));
        }
        if (shown < count) children.push(notBrokenDown(t.at + at + shown * size, (count - shown) * size, `${n(count - shown)} more`));
        return { ...t.f(name, at, count * size, plural(count, 'glyph'), note, term), children };
    };
    let length = 0;
    switch (format) {
        case 0: {
            length = t.u16(o + 2);
            fields.push(t.f('Length', o + 2, 2, bytesLabel(length), 'The subtable’s length: 262 bytes.', 'length'), language(o + 4, 2));
            fields.push(glyphs(o + 6, 256, 1, 0, 'Glyphs', 'glyphIdArray', 'The glyph for each of the 256 one-byte codes, by code.'));
            break;
        }
        case 2: {
            length = t.u16(o + 2);
            fields.push(t.f('Length', o + 2, 2, bytesLabel(length), undefined, 'length'), language(o + 4, 2));
            t.need(o + 6, 512, 'high byte keys');
            const keys: Field[] = [];
            let subHeaders = 0;
            for (let k = 0; k < 256; k++) {
                const key = t.u16(o + 6 + k * 2);
                subHeaders = Math.max(subHeaders, key / 8 + 1);
                keys.push(t.f(`High byte ${h(k, 2)}`, o + 6 + k * 2, 2, key ? `two bytes, sub-header ${key / 8}` : 'one byte (sub-header 0)', undefined, `subHeaderKeys[${k}]`, key));
            }
            font.budget.take(256);
            fields.push({
                ...t.f('High byte keys', o + 6, 512, '256 keys', 'For each first byte, which sub-header maps it, times 8: 0 when the byte is a whole character on its own.', 'subHeaderKeys'),
                children: keys,
            });
            const headersAt = o + 518;
            t.need(headersAt, subHeaders * 8, 'sub-headers');
            const headers: Field[] = [];
            for (let s = 0; s < subHeaders; s++) {
                const r = headersAt + s * 8;
                const [first, count, delta, range] = [t.u16(r), t.u16(r + 2), t.i16(r + 4), t.u16(r + 6)];
                headers.push({
                    ...t.f(`Sub-header ${s}`, r, 8, `${plural(count, 'code')} from ${h(first, 2)}`, undefined, `subHeaders[${s}]`),
                    children: [
                        t.f('First code', r, 2, h(first, 2), 'The first second byte it maps.', 'firstCode', first),
                        t.f('Codes', r + 2, 2, n(count), 'How many second bytes it maps, from the first.', 'entryCount'),
                        t.f('Delta', r + 4, 2, n(delta), 'Added to each glyph found that isn’t 0.', 'idDelta'),
                        t.f('Range offset', r + 6, 2, n(range), 'Where its glyphs start in the glyph array, in bytes from this field.', 'idRangeOffset'),
                    ],
                });
            }
            fields.push({ ...t.f('Sub-headers', headersAt, subHeaders * 8, plural(subHeaders, 'sub-header')), children: headers });
            // Each code: one byte when its key is 0, two when not.
            const lookup = (s: number, low: number) => {
                const r = headersAt + s * 8;
                const [first, count, delta, range] = [t.u16(r), t.u16(r + 2), t.i16(r + 4), t.u16(r + 6)];
                if (low < first || low >= first + count) return 0;
                const at = r + 6 + range + (low - first) * 2;
                if (!t.has(at, 2)) return 0;
                const g = t.u16(at);
                return g ? (g + delta) & 0xffff : 0;
            };
            for (let high = 0; high < 256; high++) {
                const s = t.u16(o + 6 + high * 2) / 8;
                if (s === 0) set(high, lookup(0, high));
                else for (let low = 0; low < 256; low++) set((high << 8) | low, lookup(s, low));
            }
            const arrayAt = headersAt + subHeaders * 8;
            if (o + length > arrayAt) fields.push(t.blob('Glyphs', arrayAt, Math.min(o + length, t.size) - arrayAt, 'The glyphs the sub-headers’ ranges point into.', 'glyphIdArray'));
            break;
        }
        case 4: {
            length = t.u16(o + 2);
            const segX2 = t.u16(o + 6);
            const segs = segX2 >> 1;
            if (segX2 % 2) font.warnings.push(`A format 4 cmap subtable gives ${n(segX2)} as twice its segment count, an odd number.`);
            fields.push(
                t.f('Length', o + 2, 2, bytesLabel(length), 'The subtable’s length.', 'length'),
                language(o + 4, 2),
                t.f('Segments × 2', o + 6, 2, `${n(segs)} segments`, 'Twice how many segments there are: each is a run of character codes.', 'segCountX2', segX2),
                t.f('Search range', o + 8, 2, n(t.u16(o + 8)), 'For a binary search: twice the largest power of 2 not more than the segment count.', 'searchRange'),
                t.f('Entry selector', o + 10, 2, n(t.u16(o + 10)), 'For a binary search: how many times to halve the search range.', 'entrySelector'),
                t.f('Range shift', o + 12, 2, n(t.u16(o + 12)), 'For a binary search: twice the segment count, less the search range.', 'rangeShift')
            );
            const ends = o + 14;
            const starts = ends + segX2 + 2;
            const deltas = starts + segX2;
            const ranges = deltas + segX2;
            t.need(ends, segX2 * 4 + 2, 'segments');
            const shown = font.budget.share(segs, 4);
            const arrays: [string, string, number, string, (k: number) => [string, number]][] = [
                [
                    'Segment ends',
                    'endCode',
                    ends,
                    'The last character code of each segment, in increasing order: the last segment ends with 0xFFFF.',
                    (k) => [unicode(t.u16(ends + k * 2)), t.u16(ends + k * 2)],
                ],
                ['Segment starts', 'startCode', starts, 'The first character code of each segment.', (k) => [unicode(t.u16(starts + k * 2)), t.u16(starts + k * 2)]],
                [
                    'Deltas',
                    'idDelta',
                    deltas,
                    'Added to each character code (or glyph found) in the segment to get its glyph, wrapping at 65,536.',
                    (k) => [n(t.i16(deltas + k * 2)), t.i16(deltas + k * 2)],
                ],
                [
                    'Range offsets',
                    'idRangeOffset',
                    ranges,
                    'For a segment whose glyphs are listed rather than worked out: where its list starts in the glyph array, in bytes from this entry. 0 when the delta alone gives the glyph.',
                    (k) => [t.u16(ranges + k * 2) ? `${n(t.u16(ranges + k * 2))} bytes on` : '0 (delta only)', t.u16(ranges + k * 2)],
                ],
            ];
            for (const [name, term, at, note, value] of arrays) {
                const children: Field[] = [];
                for (let k = 0; k < shown; k++) {
                    const [v, raw] = value(k);
                    children.push(t.f(`Segment ${n(k)}`, at + k * 2, 2, v, undefined, `${term}[${k}]`, raw));
                }
                if (shown < segs) children.push(notBrokenDown(t.at + at + shown * 2, (segs - shown) * 2, `${n(segs - shown)} more`));
                fields.push({ ...t.f(name, at, segX2, plural(segs, 'segment'), note, term), children });
                if (term === 'endCode') fields.push(t.f('Reserved', at + segX2, 2, t.u16(at + segX2), 'Always 0.', 'reservedPad'));
            }
            let unordered = 0;
            let tooFar = 0;
            for (let k = 0; k < segs; k++) {
                const end = t.u16(ends + k * 2);
                const start = t.u16(starts + k * 2);
                const delta = t.i16(deltas + k * 2);
                const range = t.u16(ranges + k * 2);
                if (start > end || (k && end <= t.u16(ends + (k - 1) * 2))) unordered++;
                for (let c = start; c <= end && start <= end; c++) {
                    if (c === 0xffff) break;
                    if (!range) set(c, (c + delta) & 0xffff);
                    else {
                        const at = ranges + k * 2 + range + (c - start) * 2;
                        if (!t.has(at, 2)) {
                            tooFar++;
                            break;
                        }
                        const g = t.u16(at);
                        set(c, g ? (g + delta) & 0xffff : 0);
                    }
                }
            }
            if (segs && t.u16(ends + (segs - 1) * 2) !== 0xffff) font.warnings.push('A format 4 cmap subtable’s last segment doesn’t end with 0xFFFF, as it must.');
            if (unordered)
                font.warnings.push(
                    `${plural(unordered, 'segment')} of a format 4 cmap subtable ${unordered === 1 ? 'is' : 'are'} out of order, or ${unordered === 1 ? 'starts' : 'start'} after ${unordered === 1 ? 'it ends' : 'they end'}.`
                );
            if (tooFar)
                font.warnings.push(`${plural(tooFar, 'segment')} of a format 4 cmap subtable ${tooFar === 1 ? 'points' : 'point'} past the table’s end for ${tooFar === 1 ? 'its' : 'their'} glyphs.`);
            const arrayAt = ranges + segX2;
            // A format 4 subtable over 65,535 bytes can't give its length: CJK fonts write it cut to 16 bits, and readers work it out.
            let end = o + length;
            let lastNeeded = arrayAt;
            for (let k = 0; k < segs; k++) {
                const range = t.u16(ranges + k * 2);
                const start = t.u16(starts + k * 2);
                const stop = t.u16(ends + k * 2);
                if (range && stop >= start) lastNeeded = Math.max(lastNeeded, ranges + k * 2 + range + (stop - start + 1) * 2);
            }
            if (lastNeeded - o > 0xffff && (lastNeeded - o) % 0x10000 === length) end = lastNeeded;
            end = Math.min(Math.max(end, arrayAt), t.size);
            if (end > arrayAt) {
                const count = (end - arrayAt) >> 1;
                fields.push({ ...glyphs(arrayAt, count, 2, -1, 'Glyph array', 'glyphIdArray', 'The glyphs of the segments that list theirs, which their range offsets point into.') });
            }
            length = end - o;
            break;
        }
        case 6: {
            length = t.u16(o + 2);
            const first = t.u16(o + 6);
            const count = t.u16(o + 8);
            fields.push(
                t.f('Length', o + 2, 2, bytesLabel(length), undefined, 'length'),
                language(o + 4, 2),
                t.f('First code', o + 6, 2, unicode(first), 'The first character code it maps.', 'firstCode', first),
                t.f('Codes', o + 8, 2, n(count), 'How many codes follow it, one after another.', 'entryCount')
            );
            fields.push(glyphs(o + 10, count, 2, first, 'Glyphs', 'glyphIdArray', 'The glyph for each code in the range, in order.'));
            break;
        }
        case 10: {
            length = t.u32(o + 4);
            const first = t.u32(o + 12);
            const count = t.u32(o + 16);
            t.need(o + 20, count * 2, 'glyphs');
            fields.push(
                t.f('Reserved', o + 2, 2, t.u16(o + 2), 'Always 0.', 'reserved'),
                t.f('Length', o + 4, 4, bytesLabel(length), undefined, 'length'),
                language(o + 8, 4),
                t.f('First code', o + 12, 4, unicode(first), 'The first character code it maps.', 'startCharCode', first),
                t.f('Codes', o + 16, 4, n(count), 'How many codes follow it, one after another.', 'numChars')
            );
            fields.push(glyphs(o + 20, count, 2, first, 'Glyphs', 'glyphs', 'The glyph for each code in the range, in order.'));
            break;
        }
        case 8:
        case 12:
        case 13: {
            length = t.u32(o + 4);
            const groupsAt = format === 8 ? o + 8192 + 12 : o + 12;
            const count = t.u32(groupsAt);
            fields.push(t.f('Reserved', o + 2, 2, t.u16(o + 2), 'Always 0.', 'reserved'), t.f('Length', o + 4, 4, bytesLabel(length), undefined, 'length'), language(o + 8, 4));
            if (format === 8) fields.push(t.blob('16- or 32-bit', o + 12, 8192, 'A bit for each 16-bit value, set when it’s the first half of a 32-bit character code.', 'is32'));
            fields.push(t.f('Groups', groupsAt, 4, n(count), 'How many groups follow.', 'numGroups'));
            t.need(groupsAt + 4, count * 12, 'groups');
            const shown = font.budget.share(count, 4);
            const groups: Field[] = [];
            let bad = 0;
            for (let k = 0; k < count; k++) {
                const r = groupsAt + 4 + k * 12;
                const [start, end, glyph] = [t.u32(r), t.u32(r + 4), t.u32(r + 8)];
                if (start > end || end > 0x10ffff || (k && start <= t.u32(r - 8))) bad++;
                else for (let c = start; c <= end && mapping.map.size < MOST_CHARACTERS; c++) set(c, format === 13 ? glyph : glyph + (c - start));
                if (k < shown)
                    groups.push({
                        ...t.f(`Group ${n(k)}`, r, 12, `${unicode(start)}–${unicode(end)} → ${format === 13 ? glyphLabel(font, glyph) : `from glyph ${n(glyph)}`}`, undefined, `groups[${k}]`),
                        children: [
                            t.f('First code', r, 4, character(start), 'The first character code of the group.', 'startCharCode', start),
                            t.f('Last code', r + 4, 4, character(end), 'The last character code of the group.', 'endCharCode', end),
                            t.f(
                                format === 13 ? 'Glyph' : 'First glyph',
                                r + 8,
                                4,
                                glyphLabel(font, glyph),
                                format === 13 ? 'The one glyph every code in the group shows.' : 'The glyph the first code shows; each code after it, the next glyph.',
                                format === 13 ? 'glyphID' : 'startGlyphID',
                                glyph
                            ),
                        ],
                    });
            }
            if (shown < count) groups.push(notBrokenDown(t.at + groupsAt + 4 + shown * 12, (count - shown) * 12, `${n(count - shown)} more`));
            if (bad)
                font.warnings.push(`${plural(bad, 'group')} of a format ${format} cmap subtable ${bad === 1 ? 'is' : 'are'} out of order, backwards, or past the last Unicode character (U+10FFFF).`);
            fields.push({
                ...t.f(
                    'Groups',
                    groupsAt + 4,
                    count * 12,
                    plural(count, 'group'),
                    format === 13 ? 'Runs of character codes that all show one glyph.' : 'Runs of character codes that show a run of glyphs.',
                    'groups'
                ),
                children: groups,
            });
            break;
        }
        case 14: {
            length = t.u32(o + 2);
            const count = t.u32(o + 6);
            t.need(o + 10, count * 11, 'variation selector records');
            fields.push(
                t.f('Length', o + 2, 4, bytesLabel(length), undefined, 'length'),
                t.f('Selectors', o + 6, 4, n(count), 'How many variation selectors it has records for.', 'numVarSelectorRecords')
            );
            const records: Field[] = [];
            const lists: Field[] = [];
            const shown = font.budget.share(count, 6);
            for (let k = 0; k < shown; k++) {
                const r = o + 10 + k * 11;
                const [selector, def, nonDef] = [t.u24(r), t.u32(r + 3), t.u32(r + 7)];
                records.push({
                    ...t.f(unicode(selector), r, 11, 'variation selector', undefined, `varSelector[${k}]`),
                    children: [
                        t.f('Selector', r, 3, unicode(selector), 'The variation selector character.', 'varSelector', selector),
                        t.f(
                            'Default list',
                            r + 3,
                            4,
                            def ? `byte ${n(def)}` : 'none',
                            'Where the list of characters that take their usual glyph with this selector is, from the subtable’s start.',
                            'defaultUVSOffset',
                            def
                        ),
                        t.f(
                            'Own glyphs list',
                            r + 7,
                            4,
                            nonDef ? `byte ${n(nonDef)}` : 'none',
                            'Where the list of characters that take another glyph with this selector is.',
                            'nonDefaultUVSOffset',
                            nonDef
                        ),
                    ],
                });
                if (def && t.has(o + def, 4)) {
                    const ranges = t.u32(o + def);
                    t.need(o + def + 4, ranges * 4, 'default ranges');
                    lists.push({
                        ...t.f(`Default list for ${unicode(selector)}`, o + def, 4 + ranges * 4, plural(ranges, 'range')),
                        children: [
                            t.f('Ranges', o + def, 4, n(ranges), undefined, 'numUnicodeValueRanges'),
                            t.blob('Ranges', o + def + 4, ranges * 4, 'Each a first character (3 bytes) and how many follow it (1 byte).', 'ranges'),
                        ],
                    });
                }
                if (nonDef && t.has(o + nonDef, 4)) {
                    const maps = t.u32(o + nonDef);
                    t.need(o + nonDef + 4, maps * 5, 'mappings');
                    lists.push({
                        ...t.f(`Own glyphs for ${unicode(selector)}`, o + nonDef, 4 + maps * 5, plural(maps, 'mapping')),
                        children: [
                            t.f('Mappings', o + nonDef, 4, n(maps), undefined, 'numUVSMappings'),
                            t.blob('Mappings', o + nonDef + 4, maps * 5, 'Each a character (3 bytes) and the glyph it takes with the selector (2 bytes).', 'uvsMappings'),
                        ],
                    });
                }
            }
            if (shown < count) records.push(notBrokenDown(t.at + o + 10 + shown * 11, (count - shown) * 11, `${n(count - shown)} more`));
            fields.push({ ...t.f('Selector records', o + 10, count * 11, plural(count, 'record'), undefined, 'varSelector'), children: records }, ...lists);
            return { fields, value: `format 14, ${plural(count, 'variation selector')}`, mapping: null };
        }
        default:
            font.warnings.push(`A cmap subtable is format ${format}, which there isn’t.`);
            return { fields, value: `format ${format}`, mapping: null };
    }
    return { fields, value: `format ${format}, ${plural(mapping.map.size, 'character')}`, mapping };
}

export const cmap: TableReader = (t, font) => {
    const version = t.u16(0);
    const count = t.u16(2);
    t.need(4, count * 8, 'encoding records');
    if (version !== 0) font.warnings.push(`Its cmap table is version ${version}; there is only 0.`);
    const fields: Field[] = [t.f('Version', 0, 2, version, 'Always 0.', 'version'), t.f('Encoding records', 2, 2, n(count), 'How many encoding records follow.', 'numTables')];
    const records: Field[] = [];
    const read = new Map<number, Subtable | null>();
    const kinds: string[] = [];
    let previous = -1;
    let unsorted = false;
    for (let k = 0; k < count; k++) {
        const r = 4 + k * 8;
        const [platform, encoding, offset] = [t.u16(r), t.u16(r + 2), t.u32(r + 4)];
        const order = platform * 65536 + encoding;
        if (order < previous) unsorted = true;
        previous = order;
        if (!read.has(offset)) {
            try {
                read.set(offset, subtable(t, offset, font));
            } catch (e) {
                font.warnings.push(`A cmap subtable (${PLATFORMS[platform] ?? platform}, ${encodingLabel(platform, encoding)}) couldn’t be read: ${(e as Error).message}`);
                read.set(offset, null);
            }
        }
        const sub = read.get(offset);
        kinds.push(`${platform}:${encoding}`);
        records.push({
            ...t.f(`${PLATFORMS[platform] ?? `Platform ${platform}`}, ${encodingLabel(platform, encoding)}`, r, 8, sub?.value ?? 'not read', undefined, `encodingRecords[${k}]`),
            children: [
                t.f('Platform', r, 2, PLATFORMS[platform] ?? 'not a platform', 'Which system the subtable is for: 0 Unicode, 1 Macintosh, 3 Windows.', 'platformID', platform),
                t.f('Encoding', r + 2, 2, encodingLabel(platform, encoding), 'Which character codes the subtable maps, for that platform.', 'encodingID', encoding),
                t.f('Offset', r + 4, 4, `byte ${n(offset)}`, 'Where the subtable is, from the table’s start. Records may share one.', 'subtableOffset', offset),
            ],
        });
    }
    if (unsorted) font.warnings.push('Its cmap encoding records aren’t sorted by platform and encoding, as OpenType requires.');
    fields.push({ ...t.f('Encoding records', 4, count * 8, plural(count, 'record'), undefined, 'encodingRecords'), children: records });
    for (const [offset, sub] of [...read].sort((a, b) => a[0] - b[0])) {
        if (!sub) continue;
        const last = maxOf(sub.fields.map((f) => f.offset + f.length));
        fields.push({ ...t.f(`Subtable at byte ${n(offset)}`, offset, last - t.at - offset, sub.value, undefined, 'subtable'), children: sub.fields });
    }
    // The font's own map, from the fullest Unicode subtable.
    const best = PREFERENCE.map((p) => kinds.indexOf(p)).find((i) => i >= 0);
    const chosen = best !== undefined ? read.get(t.u32(4 + best * 8 + 4))?.mapping : [...read.values()].find((s) => s?.mapping)?.mapping;
    if (chosen) {
        font.mapped = chosen.map.size;
        for (const [c, g] of chosen.map) if (!font.characters.has(g)) font.characters.set(g, c);
        if (chosen.beyond) font.warnings.push(`Its cmap maps ${plural(chosen.beyond, 'character')} to glyphs past its last (glyph ${n(font.glyphCount - 1)}).`);
        if (chosen.map.size >= MOST_CHARACTERS) font.warnings.push(`Its cmap maps more characters than Unicode has: only the first ${n(MOST_CHARACTERS)} were read.`);
    }
    return { value: `${plural(count, 'subtable')}${chosen ? `, ${plural(chosen.map.size, 'character')}` : ''}`, fields };
};
