import { bytesLabel, field, hex } from '../../core/bytes';
import type { Field } from '../../core/types';
import { CFF_STANDARD_STRINGS } from './names';
import type { PathCommand } from './raster';
import { Fields, n, notBrokenDown, plural } from './table';

/**
 * CFF (Adobe Technical Note 5176, https://adobe-type-tools.github.io/font-tech-notes/pdfs/5176.CFF.pdf) and its Type 2
 * charstrings (5177): the outlines in a CFF-flavored OpenType font, and fonts a PDF embeds. A header, then INDEXes (a
 * count, an offset size, offsets, then the objects): the font names, the Top DICT, strings, and global subroutines.
 * The Top DICT points to the charstrings and the Private DICT (local subroutines, default widths); a CID font has a
 * DICT for each group of glyphs (FDArray), and FDSelect says which a glyph uses. The note's names (count, offSize,
 * CharStrings, nLeft) are the terms. Charstrings are drawn, not listed.
 */

export interface Index {
    offset: number;
    end: number;
    items: [number, number][];
}

/** The INDEX at `at`: each object's start and end. What doesn't fit (offsets past the end, going backwards) goes in `problems`. */
export function readIndex(data: Uint8Array, at: number, problems: string[] = [], what = 'An INDEX'): Index {
    if (at + 2 > data.length) throw new Error(`${what} would start past the end of the data.`);
    const count = (data[at] << 8) | data[at + 1];
    if (count === 0) return { offset: at, end: at + 2, items: [] };
    const size = data[at + 2];
    if (size < 1 || size > 4) throw new Error(`${what} gives ${size} as the size of its offsets; CFF allows 1 to 4.`);
    const base = at + 3 + (count + 1) * size - 1;
    if (base + 1 > data.length) throw new Error(`${what}’s ${plural(count + 1, 'offset')} run past the end of the data.`);
    const off = (i: number) => {
        let v = 0;
        for (let k = 0; k < size; k++) v = v * 256 + data[at + 3 + i * size + k];
        return v;
    };
    if (off(0) !== 1) problems.push(`${what}’s first offset is ${n(off(0))}, not 1.`);
    let backwards = 0;
    let past = 0;
    const items: [number, number][] = [];
    for (let i = 0; i < count; i++) {
        let [a, b] = [base + off(i), base + off(i + 1)];
        if (b < a) {
            backwards++;
            b = a;
        }
        if (b > data.length) {
            past++;
            b = Math.max(a, data.length);
            a = Math.min(a, b);
        }
        items.push([a, b]);
    }
    if (backwards) problems.push(`${what} has ${plural(backwards, 'offset')} that ${backwards === 1 ? 'goes' : 'go'} backwards.`);
    if (past) problems.push(`${what} has ${plural(past, 'object')} running past the end of the data.`);
    return { offset: at, end: Math.min(base + off(count), data.length), items };
}

/** DICT operators: the note's name, then in words, and what it's for. */
const DICT_OPS: Record<string, [string, string, string]> = {
    '0': ['version', 'Version', 'The font’s version, as a string.'],
    '1': ['Notice', 'Notice', 'The trademark notice, as a string.'],
    '2': ['FullName', 'Full name', 'The font’s full name, as a string.'],
    '3': ['FamilyName', 'Family', 'The family name, as a string.'],
    '4': ['Weight', 'Weight', 'The weight, in words, as a string.'],
    '5': ['FontBBox', 'Bounding box', 'The box every glyph fits in: left, bottom, right, top, in font units.'],
    '6': [
        'BlueValues',
        'Alignment zones',
        'Pairs of heights (the baseline, x-height, cap height and the overshoots past them) that hinting lines stems up to, each written as the difference from the one before.',
    ],
    '7': ['OtherBlues', 'Alignment zones below', 'Pairs of depths below the baseline (descenders), for hinting.'],
    '8': ['FamilyBlues', 'Family alignment zones', 'The family’s regular style’s alignment zones, so its styles hint alike.'],
    '9': ['FamilyOtherBlues', 'Family alignment zones below', 'The family’s regular style’s zones below the baseline.'],
    '10': ['StdHW', 'Standard horizontal stem', 'The usual thickness of horizontal stems, for hinting.'],
    '11': ['StdVW', 'Standard vertical stem', 'The usual thickness of vertical stems, for hinting.'],
    '13': ['UniqueID', 'Unique ID', 'A number naming the font, for printers’ caches (obsolete).'],
    '14': ['XUID', 'Extended unique ID', 'Numbers naming the font, for printers’ caches (obsolete).'],
    '15': ['charset', 'Charset', 'Where the charset is, from the CFF’s start: 0, 1 and 2 are the predefined ISOAdobe, Expert and Expert Subset charsets.'],
    '16': ['Encoding', 'Encoding', 'Where the encoding is, from the CFF’s start: 0 is Standard Encoding, 1 Expert Encoding.'],
    '17': ['CharStrings', 'Glyphs', 'Where the CharStrings INDEX is, from the CFF’s start: a charstring for each glyph.'],
    '18': ['Private', 'Private DICT', 'The Private DICT’s size, then where it is from the CFF’s start.'],
    '19': ['Subrs', 'Local subroutines', 'Where the local subroutines are, from the Private DICT’s start.'],
    '20': ['defaultWidthX', 'Default width', 'The advance width of a glyph whose charstring gives none.'],
    '21': ['nominalWidthX', 'Nominal width', 'Added to the width a charstring gives, to make its advance width.'],
    '12 0': ['Copyright', 'Copyright', 'The copyright notice, as a string.'],
    '12 1': ['isFixedPitch', 'Fixed pitch', 'Whether every glyph has the same width (1) or not (0).'],
    '12 2': ['ItalicAngle', 'Italic angle', 'Degrees counterclockwise from vertical.'],
    '12 3': ['UnderlinePosition', 'Underline position', 'Where an underline’s center is, from the baseline.'],
    '12 4': ['UnderlineThickness', 'Underline thickness', 'How thick an underline is.'],
    '12 5': ['PaintType', 'Paint type', '0 when glyphs are filled, 2 when stroked.'],
    '12 6': ['CharstringType', 'Charstring type', 'Which charstring language the glyphs are in: 2, Type 2.'],
    '12 7': ['FontMatrix', 'Font matrix', 'Maps font units to the em: 0.001 0 0 0.001 0 0 for 1,000 units per em.'],
    '12 8': ['StrokeWidth', 'Stroke width', 'How thick strokes are, for a stroked font.'],
    '12 9': ['BlueScale', 'Blue scale', 'Up to which size overshoots are flattened when hinting.'],
    '12 10': ['BlueShift', 'Blue shift', 'How far past an alignment zone a feature must go to keep its overshoot.'],
    '12 11': ['BlueFuzz', 'Blue fuzz', 'How far outside an alignment zone still counts as in it.'],
    '12 12': ['StemSnapH', 'Horizontal stem widths', 'The common thicknesses of horizontal stems.'],
    '12 13': ['StemSnapV', 'Vertical stem widths', 'The common thicknesses of vertical stems.'],
    '12 14': ['ForceBold', 'Force bold', 'Whether to thicken thin stems at small sizes (1) or not.'],
    '12 17': ['LanguageGroup', 'Language group', '1 for CJK glyphs, which hint differently; 0 otherwise.'],
    '12 18': ['ExpansionFactor', 'Expansion factor', 'How far counters may grow when hinting CJK glyphs.'],
    '12 19': ['initialRandomSeed', 'Random seed', 'The seed for the charstring random operator.'],
    '12 20': ['SyntheticBase', 'Synthetic base', 'The font this one is made from, by its number in the Name INDEX.'],
    '12 21': ['PostScript', 'PostScript', 'PostScript code for the font, as a string.'],
    '12 22': ['BaseFontName', 'Base font name', 'The name of the font a multiple master instance is from.'],
    '12 23': ['BaseFontBlend', 'Base font blend', 'The blend of a multiple master instance.'],
    '12 30': ['ROS', 'Character collection', 'A CID-keyed font’s registry, ordering and supplement: which character collection its CIDs number.'],
    '12 31': ['CIDFontVersion', 'CID font version', 'The CID font’s version.'],
    '12 32': ['CIDFontRevision', 'CID font revision', 'The CID font’s revision.'],
    '12 33': ['CIDFontType', 'CID font type', 'The CID font’s type: 0.'],
    '12 34': ['CIDCount', 'CID count', 'How many CIDs the collection has.'],
    '12 35': ['UIDBase', 'UID base', 'The first unique ID of the CID font’s DICTs (obsolete).'],
    '12 36': ['FDArray', 'Font DICTs', 'Where the FDArray INDEX is, from the CFF’s start: a Font DICT for each group of glyphs.'],
    '12 37': ['FDSelect', 'Font DICT choice', 'Where FDSelect is, from the CFF’s start: which Font DICT each glyph uses.'],
    '12 38': ['FontName', 'Font name', 'The name of a Font DICT, as a string.'],
};
/** Operators whose operands are string IDs. */
const STRING_OPS = new Set(['version', 'Notice', 'FullName', 'FamilyName', 'Weight', 'Copyright', 'PostScript', 'BaseFontName', 'FontName']);
/** Operators whose operands are offsets from the CFF's start. */
const OFFSET_OPS = new Set(['charset', 'Encoding', 'CharStrings', 'FDArray', 'FDSelect']);
/** Operators whose operands are deltas: each from the one before. */
const DELTA_OPS = new Set(['BlueValues', 'OtherBlues', 'FamilyBlues', 'FamilyOtherBlues', 'StemSnapH', 'StemSnapV']);

const STANDARD_STRINGS_COUNT = 391;

export interface DictEntry {
    /** The operator's name in the note (CharStrings), or `op 12 40` for one it doesn't have. */
    op: string;
    operands: number[];
    offset: number;
    length: number;
    /** Where each operand is, and how long. */
    spans: [number, number][];
    /** Where the operator is: 1 byte, or 2 for an escaped one (12 n). */
    opAt: number;
    /** The operator as stored: "17", "12 7". */
    code: string;
}

/** A DICT: operands (numbers in several encodings) then an operator. Bytes CFF doesn't use go in `problems`. */
export function readDict(data: Uint8Array, start: number, end: number, problems: string[] = [], what = 'A DICT'): DictEntry[] {
    // The end comes from the file: no further than the data goes.
    end = Math.min(end, data.length);
    const out: DictEntry[] = [];
    let operands: number[] = [];
    let spans: [number, number][] = [];
    let entryStart = start;
    let reserved = 0;
    let unknown = 0;
    for (let at = start; at < end;) {
        const b = data[at];
        const from = at;
        if (b <= 21) {
            const code = b === 12 ? `12 ${data[at + 1]}` : String(b);
            at += b === 12 ? 2 : 1;
            if (!DICT_OPS[code]) unknown++;
            out.push({ op: DICT_OPS[code]?.[0] ?? `op ${code}`, operands, offset: entryStart, length: at - entryStart, spans, opAt: from, code });
            operands = [];
            spans = [];
            entryStart = at;
            continue;
        }
        if (b === 28) {
            operands.push(((data[at + 1] << 24) | (data[at + 2] << 16)) >> 16);
            at += 3;
        } else if (b === 29) {
            operands.push((data[at + 1] << 24) | (data[at + 2] << 16) | (data[at + 3] << 8) | data[at + 4]);
            at += 5;
        } else if (b === 30) {
            // A real number, as nibbles: digits, a point, E, E-, a minus sign, and an end.
            let text = '';
            // It ends at a nibble of 15, or (damaged) where the dictionary does.
            for (at++; at < end; at++) {
                const nibbles = [data[at] >> 4, data[at] & 15];
                const stop = nibbles.some((v) => v === 15);
                for (const v of nibbles) {
                    if (v === 15) break;
                    text += v <= 9 ? String(v) : ['.', 'E', 'E-', '', '-'][v - 10];
                }
                if (stop) break;
            }
            at++;
            operands.push(Number(text));
        } else if (b >= 32 && b <= 246) {
            operands.push(b - 139);
            at++;
        } else if (b >= 247 && b <= 250) {
            operands.push((b - 247) * 256 + data[at + 1] + 108);
            at += 2;
        } else if (b >= 251 && b <= 254) {
            operands.push(-(b - 251) * 256 - data[at + 1] - 108);
            at += 2;
        } else {
            reserved++;
            at++;
            continue;
        }
        spans.push([from, Math.min(at, end) - from]);
        if (operands.length > 48) {
            problems.push(`${what} has more than 48 operands before an operator, the most CFF allows.`);
            return out;
        }
    }
    if (operands.length) problems.push(`${what} ends with ${plural(operands.length, 'operand')} and no operator.`);
    if (reserved) problems.push(`${what} has ${plural(reserved, 'byte')} that CFF reserves (22 to 27, 31, 255), which mean nothing in a DICT.`);
    if (unknown) problems.push(`${what} has ${plural(unknown, 'operator')} CFF doesn’t define.`);
    return out;
}

export interface Cff {
    fields: Field[];
    /** The Top DICT, for what a reader of the CFF alone needs (FontBBox, FontMatrix, ROS). */
    top: DictEntry[];
    /** What doesn't fit, in words. */
    problems: string[];
    /** A string by its ID (SID): standard, or the font's own. */
    string(sid: number): string;
    name: string;
    strings: Map<string, string>;
    glyphCount: number;
    /** Each glyph's name (or for a CID font, "cid" and its CID), from the charset. */
    glyphNames: string[];
    /** The outline of a glyph, in font units. */
    glyph(index: number): PathCommand[];
}

const empty: Index = { offset: 0, end: 0, items: [] };

export function readCff(data: Uint8Array, base: number, budget = new Fields(), size = data.length - base): Cff {
    const problems: string[] = [];
    const limit = Math.min(data.length, base + size);
    const view = data.subarray(0, limit);
    const at = (o: number) => base + o;
    const hdrSize = view[base + 2];
    if (view[base] !== 1) problems.push(`Its CFF is version ${view[base]}.${view[base + 1]}; this is CFF 1, and CFF 2 is laid out differently.`);
    const fields: Field[] = [
        {
            ...field('Header', base, hdrSize, `version ${view[base]}.${view[base + 1]}`, undefined, 'Header'),
            children: [
                field('Major version', base, 1, view[base], 'Always 1.', 'major'),
                field('Minor version', base + 1, 1, view[base + 1], 'Always 0.', 'minor'),
                field('Header size', base + 2, 1, bytesLabel(hdrSize), 'Where the Name INDEX starts, from the CFF’s start: 4, unless a later version adds to the header.', 'hdrSize', hdrSize),
                field(
                    'Offset size',
                    base + 3,
                    1,
                    bytesLabel(view[base + 3]),
                    'The size of offsets from the CFF’s start in the INDEXes. It goes unused: each INDEX gives its own.',
                    'offSize',
                    view[base + 3]
                ),
            ],
        },
    ];
    const text = (from: number, to: number) => new TextDecoder('latin1').decode(view.subarray(from, to));

    /** An INDEX's fields: its count, offset size, offsets, and each object, named by `describe`. */
    const indexField = (name: string, index: Index, term: string, note: string, describe?: (i: number, item: [number, number]) => Partial<Field> & { name: string }): Field => {
        const count = index.items.length;
        const children: Field[] = [field('Count', index.offset, 2, n(count), 'How many objects it holds.', 'count')];
        if (count) {
            const size = view[index.offset + 2];
            children.push(field('Offset size', index.offset + 2, 1, bytesLabel(size), 'The size of each offset, 1 to 4 bytes.', 'offSize', size));
            const shown = budget.share(count + 1, 1);
            const offsets: Field[] = [];
            const dataStart = index.offset + 3 + (count + 1) * size - 1;
            for (let k = 0; k < shown; k++) {
                const value = k < count ? index.items[k][0] - dataStart : index.end - dataStart;
                offsets.push(field(k < count ? `Object ${n(k)}` : 'End', index.offset + 3 + k * size, size, `byte ${n(value)}`, undefined, `offset[${k}]`, value));
            }
            if (shown < count + 1) offsets.push(notBrokenDown(index.offset + 3 + shown * size, (count + 1 - shown) * size, `${n(count + 1 - shown)} more`));
            children.push({
                ...field(
                    'Offsets',
                    index.offset + 3,
                    (count + 1) * size,
                    plural(count + 1, 'offset'),
                    'Where each object starts, counting from 1 at the byte before the first, and one more for where the last ends.',
                    'offset'
                ),
                children: offsets,
            });
            const objects: Field[] = [];
            const listed = describe ? budget.share(count, 2) : 0;
            for (let k = 0; k < listed; k++) {
                const [a, b] = index.items[k];
                const d = describe!(k, index.items[k]);
                objects.push({ offset: a, length: b - a, ...d });
            }
            if (listed < count && index.items[listed]) objects.push(notBrokenDown(index.items[listed][0], index.end - index.items[listed][0], `${n(count - listed)} more`));
            if (index.end > dataStart + 1)
                children.push({ ...field('Objects', dataStart + 1, index.end - dataStart - 1, plural(count, 'object'), undefined, 'data'), children: describe ? objects : undefined });
        }
        return { ...field(name, index.offset, index.end - index.offset, plural(count, 'object'), note, term), children };
    };

    const safeIndex = (o: number, what: string): Index => {
        try {
            return readIndex(view, o, problems, what);
        } catch (e) {
            problems.push((e as Error).message);
            return { offset: o, end: o, items: [] };
        }
    };

    const names = safeIndex(at(hdrSize), 'Its Name INDEX');
    fields.push(
        indexField('Name INDEX', names, 'Name INDEX', 'The PostScript name of each font the CFF holds: an OpenType font’s holds one.', (k, [a, b]) => ({
            name: `Font ${k}`,
            value: text(a, b),
            term: `Name[${k}]`,
        }))
    );
    const topIndex = safeIndex(names.end, 'Its Top DICT INDEX');
    if (topIndex.items.length !== names.items.length) problems.push(`It names ${plural(names.items.length, 'font')} but has ${plural(topIndex.items.length, 'Top DICT')}: there must be one for each.`);
    const top = topIndex.items.length ? readDict(view, topIndex.items[0][0], topIndex.items[0][1], problems, 'Its Top DICT') : [];
    const stringIndex = safeIndex(topIndex.end, 'Its String INDEX');
    const missing = new Set<number>();
    const string = (sid: number) => {
        if (sid < STANDARD_STRINGS_COUNT) return CFF_STANDARD_STRINGS[sid];
        const item = stringIndex.items[sid - STANDARD_STRINGS_COUNT];
        if (item) return text(...item);
        missing.add(sid);
        return `(string ${sid}, which it doesn’t have)`;
    };

    /** A DICT entry's fields: its operands and its operator. */
    const dictFields = (entries: DictEntry[], from: number): Field[] =>
        entries
            .map((e) => {
                const def = DICT_OPS[e.code];
                const value =
                    STRING_OPS.has(e.op) && e.operands.length
                        ? `“${string(e.operands[0])}”`
                        : OFFSET_OPS.has(e.op) && e.operands.length === 1 && !(e.op === 'charset' && e.operands[0] <= 2) && !(e.op === 'Encoding' && e.operands[0] <= 1)
                          ? `byte ${n(e.operands[0])}`
                          : e.op === 'charset' && e.operands[0] <= 2
                            ? ['ISOAdobe (predefined)', 'Expert (predefined)', 'Expert Subset (predefined)'][e.operands[0]]
                            : e.op === 'Encoding' && e.operands[0] <= 1
                              ? ['Standard Encoding (predefined)', 'Expert Encoding (predefined)'][e.operands[0]]
                              : e.op === 'Private' && e.operands.length === 2
                                ? `${bytesLabel(e.operands[0])} at byte ${n(e.operands[1])}`
                                : e.op === 'Subrs' && e.operands.length
                                  ? `byte ${n(e.operands[0])} of the Private DICT`
                                  : e.op === 'ROS' && e.operands.length === 3
                                    ? `${string(e.operands[0])}-${string(e.operands[1])}-${e.operands[2]}`
                                    : DELTA_OPS.has(e.op)
                                      ? e.operands.reduce<number[]>((all, v) => [...all, (all.at(-1) ?? 0) + v], []).join(' ')
                                      : e.operands.join(' ');
                const operandFields = e.spans.map(([o, len], k) =>
                    field(
                        `Operand ${k + 1}`,
                        o,
                        len,
                        e.operands[k],
                        k === 0 ? 'A number: one byte for −107 to 107, two for up to ±1,131, 28 or 29 then 2 or 4 bytes, or 30 then a real number in half-bytes.' : undefined,
                        'operand',
                        Array.from(view.subarray(o, o + len), (b) => hex(b, 2)).join(' ')
                    )
                );
                return {
                    ...field(def?.[1] ?? `Operator ${e.code}`, e.offset, e.length, value, def?.[2] ?? 'An operator CFF doesn’t define.', e.op, e.operands.join(' ')),
                    children: [
                        ...operandFields,
                        field(
                            'Operator',
                            e.opAt,
                            e.code.startsWith('12 ') ? 2 : 1,
                            e.op,
                            e.code.startsWith('12 ') ? 'An escaped operator: 12, then its number.' : 'One byte, 0 to 21.',
                            'operator',
                            e.code
                        ),
                    ],
                };
            })
            .filter((f) => f.offset >= from);

    budget.take(top.length * 3);
    const topField = indexField('Top DICT INDEX', topIndex, 'Top DICT INDEX', 'Each font’s Top DICT: its names and measures, and where its other parts are.');
    if (topIndex.items[0]) {
        const [a, b] = topIndex.items[0];
        topField.children = [
            ...topField.children!.filter((c) => c.term !== 'data'),
            { ...field('Top DICT', a, b - a, plural(top.length, 'entry'), undefined, 'Top DICT'), children: dictFields(top, 0) },
        ];
    }
    fields.push(topField);
    fields.push(
        indexField('String INDEX', stringIndex, 'String INDEX', 'The strings its DICTs and charset use, from string ID 391 on: those below are CFF’s standard strings.', (k, [a, b]) => ({
            name: `String ${n(STANDARD_STRINGS_COUNT + k)}`,
            value: `“${text(a, b)}”`,
            term: `SID ${STANDARD_STRINGS_COUNT + k}`,
        }))
    );
    const globalSubrs = safeIndex(stringIndex.end, 'Its Global Subr INDEX');
    const subrNote = (index: Index) => `Called from a charstring as its number less ${n(bias(index))} (the bias for ${plural(index.items.length, 'subroutine')}).`;
    fields.push(
        indexField('Global Subr INDEX', globalSubrs, 'Global Subr INDEX', 'Pieces of charstrings any glyph can call.', (k, [a, b]) => ({
            name: `Subroutine ${n(k)}`,
            value: bytesLabel(b - a),
            note: subrNote(globalSubrs),
            term: `gsubr ${k - bias(globalSubrs)}`,
        }))
    );

    const get = (dict: DictEntry[], op: string) => dict.find((e) => e.op === op)?.operands;
    const strings = new Map<string, string>();
    for (const e of top) if (STRING_OPS.has(e.op) && e.operands.length) strings.set(e.op, string(e.operands[0]));
    if (get(top, 'CharstringType') && get(top, 'CharstringType')![0] !== 2) problems.push(`Its charstrings are type ${get(top, 'CharstringType')![0]}; CFF fonts use type 2.`);

    const charStringsAt = get(top, 'CharStrings')?.[0];
    const charStrings = charStringsAt !== undefined ? safeIndex(at(charStringsAt), 'Its CharStrings INDEX') : empty;
    const glyphs = charStrings.items.length;

    // The charset (each glyph's name, or a CID font's CIDs): its size follows from its format and the glyph count (section 13).
    const cid = cidFont(top);
    const glyphNames: string[] = glyphs ? ['.notdef'] : [];
    const charsetAt = get(top, 'charset')?.[0] ?? 0;
    const nameOf = (sid: number) => (cid ? `cid${String(sid).padStart(5, '0')}` : string(sid));
    if (charsetAt > 2 && glyphs > 1 && at(charsetAt) < limit) {
        const c = at(charsetAt);
        const format = view[c];
        const parts: Field[] = [field('Format', c, 1, format, '0 lists every glyph; 1 and 2 give ranges, with 1- or 2-byte counts.', 'format')];
        let p = c + 1;
        const read16 = (o: number) => (view[o] << 8) | view[o + 1];
        if (format === 0) {
            const shown = budget.share(glyphs - 1, 1);
            const items: Field[] = [];
            for (let g = 1; g < glyphs && p + 2 <= limit; g++, p += 2) {
                glyphNames.push(nameOf(read16(p)));
                if (g <= shown) items.push(field(`Glyph ${n(g)}`, p, 2, cid ? `CID ${n(read16(p))}` : `“${string(read16(p))}”`, undefined, `glyph[${g - 1}]`, read16(p)));
            }
            if (shown < glyphs - 1) items.push(notBrokenDown(c + 1 + shown * 2, (glyphs - 1 - shown) * 2, `${n(glyphs - 1 - shown)} more`));
            parts.push({
                ...field(
                    cid ? 'CIDs' : 'Names',
                    c + 1,
                    p - c - 1,
                    plural(glyphs - 1, 'glyph'),
                    cid ? 'The CID of each glyph after .notdef.' : 'The name of each glyph after .notdef, as a string ID.',
                    'glyph'
                ),
                children: items,
            });
        } else if (format === 1 || format === 2) {
            // Ranges: a first SID and how many follow it, until every glyph but .notdef has one.
            const size = format === 1 ? 3 : 4;
            const items: Field[] = [];
            let k = 0;
            for (let covered = 1; covered < glyphs && p + size <= limit; p += size, k++) {
                const first = read16(p);
                const left = format === 1 ? view[p + 2] : read16(p + 2);
                for (let i = 0; i <= left && glyphNames.length < glyphs; i++) glyphNames.push(nameOf(first + i));
                covered += left + 1;
                if (budget.left > 40) {
                    items.push({
                        ...field(`Range ${n(k)}`, p, size, cid ? `CIDs ${n(first)}–${n(first + left)}` : `“${string(first)}” and ${n(left)} after it`, undefined, `Range${format}[${k}]`),
                        children: [
                            field('First', p, 2, cid ? `CID ${n(first)}` : `“${string(first)}”`, undefined, 'first', first),
                            field('Left', p + 2, size - 2, n(left), 'How many more glyphs follow the first, numbered one after another.', 'nLeft', left),
                        ],
                    });
                    budget.take(3);
                }
            }
            parts.push({ ...field('Ranges', c + 1, p - c - 1, plural(k, 'range'), 'Runs of glyphs whose names (or CIDs) number one after another.', 'Range'), children: items });
        } else problems.push(`Its charset is format ${format}, which CFF doesn’t have (0 to 2).`);
        fields.push({
            ...field('Charset', c, Math.min(p, limit) - c, `format ${format}`, cid ? 'The CID of each glyph, by its place.' : 'The name of each glyph, by its place.', 'charset'),
            children: parts,
        });
    } else if (glyphs && charsetAt <= 2 && !cid) {
        // A predefined charset: ISOAdobe's is the standard strings from 1 on.
        for (let g = 1; g < glyphs; g++) glyphNames.push(charsetAt === 0 && g < 229 ? CFF_STANDARD_STRINGS[g] : '');
    } else if (glyphs && charsetAt > 2) problems.push('Its charset is past the end of the data.');

    const encodingAt = get(top, 'Encoding')?.[0] ?? 0;
    if (encodingAt > 1 && at(encodingAt) < limit) {
        const e = at(encodingAt);
        const format = view[e] & 0x7f;
        const supplements = view[e] & 0x80;
        const parts: Field[] = [
            field('Format', e, 1, `${format}${supplements ? ', with supplements' : ''}`, '0 lists codes, 1 gives ranges of them; the top bit says supplements follow.', 'format', view[e]),
        ];
        let p = e + 1;
        if (format === 0) {
            const count = view[p];
            parts.push(field('Codes', p, 1, n(count), undefined, 'nCodes'));
            parts.push(
                field(
                    'Codes',
                    p + 1,
                    count,
                    Array.from(view.subarray(p + 1, p + 1 + count), (c) => `0x${hex(c, 2)}`)
                        .slice(0, 64)
                        .join(' ') + (count > 64 ? ' …' : ''),
                    'The character code of each glyph after .notdef, in order.',
                    'code'
                )
            );
            p += 1 + count;
        } else if (format === 1) {
            const count = view[p];
            parts.push(field('Ranges', p, 1, n(count), undefined, 'nRanges'));
            parts.push(field('Ranges', p + 1, count * 2, plural(count, 'range'), 'Each a first code and how many follow it, for the glyphs in order.', 'Range1'));
            p += 1 + 2 * count;
        } else problems.push(`Its encoding is format ${format}, which CFF doesn’t have (0 or 1).`);
        // Codes for glyphs beyond the format's own: a count, then a code and a SID each.
        if (supplements) {
            const count = view[p];
            parts.push(
                field('Supplements', p, 1, n(count), 'More codes for glyphs that already have one.', 'nSups'),
                field('Supplements', p + 1, count * 3, plural(count, 'supplement'), 'Each a code and the name (string ID) of the glyph it shows.', 'Supplement')
            );
            p += 1 + 3 * count;
        }
        fields.push({
            ...field(
                'Encoding',
                e,
                Math.min(p, limit) - e,
                `format ${format}${supplements ? ', with supplements' : ''}`,
                'Which glyph each character code shows, when the font is used as a Type 1 font.',
                'Encoding'
            ),
            children: parts,
        });
    }

    if (charStringsAt !== undefined) {
        fields.push(
            indexField(
                'CharStrings INDEX',
                charStrings,
                'CharStrings INDEX',
                'Each glyph’s outline, as a Type 2 charstring: a program of drawing operators (drawn in the Preview tab, not listed here).',
                (k, [a, b]) => ({
                    name: glyphNames[k] ? `Glyph ${n(k)} “${glyphNames[k]}”` : `Glyph ${n(k)}`,
                    value: bytesLabel(b - a),
                    term: `CharString ${k}`,
                })
            )
        );
    } else if (top.length) problems.push('Its Top DICT doesn’t say where its glyphs are (no CharStrings).');

    /** A Private DICT's local subroutines and widths. */
    const readPrivate = (entry: number[] | undefined, label: string) => {
        if (!entry || entry.length < 2) return { subrs: empty, defaultWidth: 0, nominalWidth: 0 };
        const [privSize, offset] = entry;
        if (privSize < 0 || offset < 0 || at(offset) + privSize > limit) {
            problems.push(`${label} would run past the end of the data.`);
            return { subrs: empty, defaultWidth: 0, nominalWidth: 0 };
        }
        const dict = readDict(view, at(offset), at(offset) + privSize, problems, `Its ${label}`);
        budget.take(dict.length * 3);
        fields.push({
            ...field(label, at(offset), privSize, plural(dict.length, 'entry'), 'Hinting values and widths for its glyphs, and where their local subroutines are.', 'Private DICT'),
            children: dictFields(dict, 0),
        });
        const subrsAt = get(dict, 'Subrs')?.[0];
        const subrs = subrsAt !== undefined ? safeIndex(at(offset + subrsAt), `Its ${label}’s Subrs INDEX`) : empty;
        if (subrsAt !== undefined)
            fields.push(
                indexField(`${label}: Subrs INDEX`, subrs, 'Local Subr INDEX', 'Pieces of charstrings the glyphs using this Private DICT can call.', (k, [a, b]) => ({
                    name: `Subroutine ${n(k)}`,
                    value: bytesLabel(b - a),
                    note: subrNote(subrs),
                    term: `subr ${k - bias(subrs)}`,
                }))
            );
        return { subrs, defaultWidth: get(dict, 'defaultWidthX')?.[0] ?? 0, nominalWidth: get(dict, 'nominalWidthX')?.[0] ?? 0 };
    };

    // A CID font's DICTs per group of glyphs, and which group each glyph is in.
    const fdArrayAt = get(top, 'FDArray')?.[0];
    const privates: ReturnType<typeof readPrivate>[] = [];
    let fdSelect: (glyph: number) => number = () => 0;
    if (fdArrayAt !== undefined) {
        const fdArray = safeIndex(at(fdArrayAt), 'Its FDArray INDEX');
        const dicts = fdArray.items.map(([a, b], i) => readDict(view, a, b, problems, `Its Font DICT ${i}`));
        budget.take(dicts.reduce((s, d) => s + d.length * 3, 0));
        fields.push(
            indexField('FDArray INDEX', fdArray, 'FDArray INDEX', 'A Font DICT for each group of glyphs: each with its own Private DICT.', (k) => ({
                name: `Font DICT ${k}`,
                value: dicts[k].find((e) => e.op === 'FontName') ? `“${string(dicts[k].find((e) => e.op === 'FontName')!.operands[0])}”` : plural(dicts[k].length, 'entry'),
                term: `Font DICT ${k}`,
                children: dictFields(dicts[k], 0),
            }))
        );
        dicts.forEach((d, i) => privates.push(readPrivate(get(d, 'Private'), `Private DICT ${i}`)));
        const selectAt = at(get(top, 'FDSelect')?.[0] ?? 0);
        const format = view[selectAt];
        const read16 = (o: number) => (view[o] << 8) | view[o + 1];
        const parts: Field[] = [field('Format', selectAt, 1, format, '0 gives each glyph’s Font DICT; 3 gives ranges of glyphs.', 'format')];
        let length = 1;
        let beyond = 0;
        if (format === 0) {
            length = 1 + glyphs;
            for (let g = 0; g < glyphs; g++) if (view[selectAt + 1 + g] >= fdArray.items.length) beyond++;
            fdSelect = (g) => view[selectAt + 1 + g];
            parts.push(field('Font DICTs', selectAt + 1, glyphs, plural(glyphs, 'glyph'), 'The Font DICT of each glyph, by number.', 'fds'));
        } else if (format === 3) {
            const ranges = read16(selectAt + 1);
            length = 3 + 3 * ranges + 2;
            const items: Field[] = [];
            const shown = budget.share(ranges, 3);
            for (let r = 0; r < ranges; r++) {
                const o = selectAt + 3 + r * 3;
                if (view[o + 2] >= fdArray.items.length) beyond++;
                if (r < shown)
                    items.push({
                        ...field(`Range ${n(r)}`, o, 3, `from glyph ${n(read16(o))}: Font DICT ${view[o + 2]}`, undefined, `Range3[${r}]`),
                        children: [field('First glyph', o, 2, n(read16(o)), undefined, 'first', read16(o)), field('Font DICT', o + 2, 1, view[o + 2], undefined, 'fd')],
                    });
            }
            if (shown < ranges) items.push(notBrokenDown(selectAt + 3 + shown * 3, (ranges - shown) * 3, `${n(ranges - shown)} more`));
            parts.push(field('Ranges', selectAt + 1, 2, n(ranges), undefined, 'nRanges'), {
                ...field('Ranges', selectAt + 3, ranges * 3, plural(ranges, 'range'), 'Each a first glyph and the Font DICT it and the glyphs after it use, until the next range.', 'Range3'),
                children: items,
            });
            parts.push(field('End', selectAt + 3 + ranges * 3, 2, `glyph ${n(read16(selectAt + 3 + ranges * 3))}`, 'One past the last glyph: should be the glyph count.', 'sentinel'));
            if (read16(selectAt + 3 + ranges * 3) !== glyphs) problems.push(`Its FDSelect ends at glyph ${n(read16(selectAt + 3 + ranges * 3))}, but it has ${plural(glyphs, 'glyph')}.`);
            fdSelect = (g) => {
                for (let r = 0; r < ranges; r++) {
                    const o = selectAt + 3 + r * 3;
                    if (g >= read16(o) && g < read16(o + 3)) return view[o + 2];
                }
                return 0;
            };
        } else problems.push(`Its FDSelect is format ${format}, which CFF doesn’t have (0 or 3).`);
        if (beyond) problems.push(`Its FDSelect gives ${plural(beyond, 'glyph')} (or range) a Font DICT it doesn’t have.`);
        fields.push({ ...field('FDSelect', selectAt, Math.min(length, limit - selectAt), `format ${format}`, 'Which of the FDArray’s Font DICTs each glyph uses.', 'FDSelect'), children: parts });
    } else {
        privates.push(readPrivate(get(top, 'Private'), 'Private DICT'));
    }

    // A String INDEX of more than 65,535 strings can't say how many it has: converters that make one write the count cut to 16 bits.
    if (missing.size)
        problems.push(
            `It uses ${plural(missing.size, 'string ID')} (for glyph names, or in its Top DICT) past the ${plural(stringIndex.items.length, 'string')} its String INDEX holds: the index’s count may have overflowed.`
        );
    return {
        fields,
        top,
        problems,
        string,
        name: names.items[0] ? text(...names.items[0]) : '',
        strings,
        glyphCount: glyphs,
        glyphNames,
        glyph: (index) => {
            const draw = (g: number, part: (code: number) => PathCommand[]) => {
                const item = charStrings.items[g];
                return item ? charstring(view, item, globalSubrs, (privates[fdSelect(g)] ?? privates[0]).subrs, part) : [];
            };
            // A glyph made of two others, a letter and its accent, by their names: those can't be made of others again.
            return draw(index, (code) => {
                const id = standardId(code);
                const g = id ? glyphNames.indexOf(CFF_STANDARD_STRINGS[id]) : -1;
                return g < 0 ? [] : draw(g, () => []);
            });
        },
    };
}

/** The string ID of the standard encoding's glyph for a code (appendix B): they're numbered in the order of their codes, so it's how many codes before it have one. */
function standardId(code: number): number {
    if (code >= 32 && code <= 126) return code - 31;
    let id = 96;
    for (const [from, to] of [[161, 175], [177, 180], [182, 189], [191, 191], [193, 200], [202, 203], [205, 208], [225, 225], [227, 227], [232, 235], [241, 241], [245, 245], [248, 251]]) {
        if (code >= from && code <= to) return id + code - from;
        id += to - from + 1;
    } // prettier-ignore
    return 0;
}

/** A CID-keyed font: its Top DICT starts with ROS (registry, ordering, supplement). */
const cidFont = (top: DictEntry[]) => top.some((e) => e.op === 'ROS');

const bias = (index: Index) => (index.items.length < 1240 ? 107 : index.items.length < 33900 ? 1131 : 32768);

/** Runs a Type 2 charstring, collecting its outline. */
function charstring(data: Uint8Array, item: [number, number], globals: Index, locals: Index, part: (code: number) => PathCommand[]): PathCommand[] {
    const path: PathCommand[] = [];
    const stack: number[] = [];
    let x = 0;
    let y = 0;
    let stems = 0;
    let widthDone = false;
    let open = false;
    let depth = 0;
    const moveTo = (dx: number, dy: number) => {
        if (open) path.push(['Z']);
        x += dx;
        y += dy;
        path.push(['M', x, y]);
        open = true;
    };
    const lineTo = (dx: number, dy: number) => {
        x += dx;
        y += dy;
        path.push(['L', x, y]);
    };
    const curveTo = (dx1: number, dy1: number, dx2: number, dy2: number, dx3: number, dy3: number) => {
        const x1 = x + dx1;
        const y1 = y + dy1;
        const x2 = x1 + dx2;
        const y2 = y1 + dy2;
        x = x2 + dx3;
        y = y2 + dy3;
        path.push(['C', x1, y1, x2, y2, x, y]);
    };
    /** The first operator may have the glyph's width before its operands. */
    const width = (expected: (n: number) => boolean) => {
        if (!widthDone && !expected(stack.length)) stack.shift();
        widthDone = true;
    };

    // Subroutines can call several others, ten deep: a charstring made to multiply its work is stopped by a count of operators run.
    let steps = 0;
    const run = (start: number, stop: number): boolean => {
        if (++depth > 10) throw new Error('Subroutines nest too deep.');
        for (let at = start; at < stop;) {
            if (++steps > 200_000) throw new Error('Its charstring runs more than 200,000 operators, more than any real glyph.');
            const b = data[at];
            if (b >= 32 || b === 28) {
                if (b === 28) {
                    stack.push(((data[at + 1] << 24) | (data[at + 2] << 16)) >> 16);
                    at += 3;
                } else if (b <= 246) {
                    stack.push(b - 139);
                    at++;
                } else if (b <= 250) {
                    stack.push((b - 247) * 256 + data[at + 1] + 108);
                    at += 2;
                } else if (b <= 254) {
                    stack.push(-(b - 251) * 256 - data[at + 1] - 108);
                    at += 2;
                } else {
                    stack.push(((data[at + 1] << 24) | (data[at + 2] << 16) | (data[at + 3] << 8) | data[at + 4]) / 65536);
                    at += 5;
                }
                continue;
            }
            at++;
            switch (b) {
                case 1: // hstem
                case 3: // vstem
                case 18: // hstemhm
                case 23: // vstemhm
                    width((n) => n % 2 === 0);
                    stems += stack.length >> 1;
                    stack.length = 0;
                    break;
                case 19: // hintmask
                case 20: // cntrmask
                    width((n) => n % 2 === 0);
                    stems += stack.length >> 1;
                    stack.length = 0;
                    at += (stems + 7) >> 3;
                    break;
                case 21: // rmoveto
                    width((n) => n === 2);
                    moveTo(stack[0], stack[1]);
                    stack.length = 0;
                    break;
                case 22: // hmoveto
                    width((n) => n === 1);
                    moveTo(stack[0], 0);
                    stack.length = 0;
                    break;
                case 4: // vmoveto
                    width((n) => n === 1);
                    moveTo(0, stack[0]);
                    stack.length = 0;
                    break;
                case 5: // rlineto
                    for (let i = 0; i + 1 < stack.length; i += 2) lineTo(stack[i], stack[i + 1]);
                    stack.length = 0;
                    break;
                case 6: // hlineto
                case 7: // vlineto
                    for (let i = 0; i < stack.length; i++) {
                        if ((i % 2 === 0) === (b === 6)) lineTo(stack[i], 0);
                        else lineTo(0, stack[i]);
                    }
                    stack.length = 0;
                    break;
                case 8: // rrcurveto
                    for (let i = 0; i + 5 < stack.length; i += 6) curveTo(stack[i], stack[i + 1], stack[i + 2], stack[i + 3], stack[i + 4], stack[i + 5]);
                    stack.length = 0;
                    break;
                case 24: {
                    // rcurveline: curves, then a line
                    let i = 0;
                    for (; i + 7 < stack.length; i += 6) curveTo(stack[i], stack[i + 1], stack[i + 2], stack[i + 3], stack[i + 4], stack[i + 5]);
                    lineTo(stack[i], stack[i + 1]);
                    stack.length = 0;
                    break;
                }
                case 25: {
                    // rlinecurve: lines, then a curve
                    let i = 0;
                    for (; i + 7 < stack.length; i += 2) lineTo(stack[i], stack[i + 1]);
                    curveTo(stack[i], stack[i + 1], stack[i + 2], stack[i + 3], stack[i + 4], stack[i + 5]);
                    stack.length = 0;
                    break;
                }
                case 26: {
                    // vvcurveto
                    let i = 0;
                    let dx1 = 0;
                    if (stack.length % 2) dx1 = stack[i++];
                    for (; i + 3 < stack.length; i += 4, dx1 = 0) curveTo(dx1, stack[i], stack[i + 1], stack[i + 2], 0, stack[i + 3]);
                    stack.length = 0;
                    break;
                }
                case 27: {
                    // hhcurveto
                    let i = 0;
                    let dy1 = 0;
                    if (stack.length % 2) dy1 = stack[i++];
                    for (; i + 3 < stack.length; i += 4, dy1 = 0) curveTo(stack[i], dy1, stack[i + 1], stack[i + 2], stack[i + 3], 0);
                    stack.length = 0;
                    break;
                }
                case 30: // vhcurveto
                case 31: {
                    // hvcurveto: alternating, the last curve taking an extra final operand
                    let horizontal = b === 31;
                    for (let i = 0; i + 3 < stack.length; i += 4) {
                        const last = i + 5 === stack.length ? stack[i + 4] : 0;
                        if (horizontal) curveTo(stack[i], 0, stack[i + 1], stack[i + 2], last, stack[i + 3]);
                        else curveTo(0, stack[i], stack[i + 1], stack[i + 2], stack[i + 3], last);
                        horizontal = !horizontal;
                    }
                    stack.length = 0;
                    break;
                }
                case 10: // callsubr
                case 29: {
                    // callgsubr
                    const subrs = b === 10 ? locals : globals;
                    const sub = subrs.items[stack.pop()! + bias(subrs)];
                    if (sub && run(sub[0], sub[1])) return true;
                    break;
                }
                case 11: // return
                    depth--;
                    return false;
                case 14: // endchar
                    width((n) => n === 0 || n === 4);
                    if (open) path.push(['Z']);
                    open = false;
                    if (stack.length >= 4) {
                        // The old way to accent a letter (appendix C): where the accent goes, then both glyphs, by code.
                        const [dx, dy, letter, accent] = stack;
                        path.push(...part(letter));
                        for (const c of part(accent)) path.push(c.map((v, i) => (i === 0 ? v : (v as number) + (i % 2 ? dx : dy))) as PathCommand);
                    }
                    return true;
                case 12: {
                    const op = data[at++];
                    const s = stack;
                    if (op === 35) {
                        // flex
                        curveTo(s[0], s[1], s[2], s[3], s[4], s[5]);
                        curveTo(s[6], s[7], s[8], s[9], s[10], s[11]);
                    } else if (op === 34) {
                        // hflex
                        const y0 = y;
                        curveTo(s[0], 0, s[1], s[2], s[3], 0);
                        curveTo(s[4], 0, s[5], y0 - y, s[6], 0);
                    } else if (op === 36) {
                        // hflex1
                        const y0 = y;
                        curveTo(s[0], s[1], s[2], s[3], s[4], 0);
                        curveTo(s[5], 0, s[6], s[7], s[8], y0 - y - s[7]);
                    } else if (op === 37) {
                        // flex1: the last point moves along whichever axis the flex moved more on, and returns on the other
                        const dx = s[0] + s[2] + s[4] + s[6] + s[8];
                        const dy = s[1] + s[3] + s[5] + s[7] + s[9];
                        curveTo(s[0], s[1], s[2], s[3], s[4], s[5]);
                        if (Math.abs(dx) > Math.abs(dy)) curveTo(s[6], s[7], s[8], s[9], s[10], -dy);
                        else curveTo(s[6], s[7], s[8], s[9], -dx, s[10]);
                    }
                    stack.length = 0;
                    break;
                }
                default:
                    stack.length = 0;
            }
        }
        depth--;
        return false;
    };
    run(item[0], item[1]);
    if (open) path.push(['Z']);
    return path;
}
