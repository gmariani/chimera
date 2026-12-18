import { maxOf, minOf } from '../../core/math';
import type { Field } from '../../core/types';
import { flagsField, type Flag } from '../pe-fields';
import { glyphLabel, type Font, type TableReader } from './context';
import { n, notBrokenDown, plural, type Table } from './table';

/**
 * OpenType's layout tables (OpenType 1.9.1, "OpenType Layout Common Table Formats", GSUB, GPOS and GDEF chapters,
 * https://learn.microsoft.com/typography/opentype/spec/chapter2): which scripts and languages the font has features for,
 * the features (kern, liga, smcp) and the lookups that do them. GSUB's lookups substitute glyphs, GPOS's move them.
 * Each lookup's subtables are named by type and format, with the glyphs they apply to (their coverage); single
 * substitutions and ligatures are read whole, the rest marked.
 */

const SCRIPTS: Record<string, string> = {
    DFLT: 'Default', latn: 'Latin', cyrl: 'Cyrillic', grek: 'Greek', arab: 'Arabic', hebr: 'Hebrew', hani: 'CJK ideographs', kana: 'Hiragana and Katakana', hang: 'Hangul', bopo: 'Bopomofo', thai: 'Thai', lao: 'Lao',
    deva: 'Devanagari', dev2: 'Devanagari', beng: 'Bengali', bng2: 'Bengali', gujr: 'Gujarati', gjr2: 'Gujarati', guru: 'Gurmukhi', gur2: 'Gurmukhi', knda: 'Kannada', knd2: 'Kannada', mlym: 'Malayalam', mlm2: 'Malayalam',
    orya: 'Oriya', ory2: 'Oriya', taml: 'Tamil', tml2: 'Tamil', telu: 'Telugu', tel2: 'Telugu', armn: 'Armenian', geor: 'Georgian', ethi: 'Ethiopic', khmr: 'Khmer', mymr: 'Myanmar', sinh: 'Sinhala', tibt: 'Tibetan', syrc: 'Syriac', thaa: 'Thaana', math: 'Math',
}; // prettier-ignore

const FEATURES: Record<string, string> = {
    aalt: 'Every alternate', abvf: 'Above-base forms', abvm: 'Above-base mark positions', abvs: 'Above-base substitutions', afrc: 'Alternative fractions', akhn: 'Akhand', blwf: 'Below-base forms', blwm: 'Below-base mark positions',
    blws: 'Below-base substitutions', c2pc: 'Petite capitals from capitals', c2sc: 'Small capitals from capitals', calt: 'Contextual alternates', case: 'Case-sensitive forms', ccmp: 'Glyph composition and decomposition',
    cjct: 'Conjunct forms', clig: 'Contextual ligatures', cpct: 'Centered CJK punctuation', cpsp: 'Capital spacing', cswh: 'Contextual swash', curs: 'Cursive positioning', dist: 'Distances', dlig: 'Discretionary ligatures',
    dnom: 'Denominators', expt: 'Expert forms', falt: 'Final glyph on line alternates', fina: 'Final forms', fin2: 'Final forms #2', fin3: 'Final forms #3', frac: 'Fractions', fwid: 'Full widths', half: 'Half forms',
    haln: 'Halant forms', halt: 'Alternate half widths', hist: 'Historical forms', hkna: 'Horizontal kana alternates', hlig: 'Historical ligatures', hngl: 'Hangul', hwid: 'Half widths', init: 'Initial forms', isol: 'Isolated forms',
    ital: 'Italics', jalt: 'Justification alternates', jp78: 'JIS78 forms', jp83: 'JIS83 forms', jp90: 'JIS90 forms', jp04: 'JIS2004 forms', kern: 'Kerning', lfbd: 'Left bounds', liga: 'Standard ligatures', ljmo: 'Leading jamo forms',
    lnum: 'Lining figures', locl: 'Localized forms', ltra: 'Left-to-right alternates', ltrm: 'Left-to-right mirrored forms', mark: 'Mark positioning', med2: 'Medial forms #2', medi: 'Medial forms', mgrk: 'Mathematical Greek',
    mkmk: 'Mark-to-mark positioning', mset: 'Mark positioning via substitution', nalt: 'Alternate annotation forms', nlck: 'NLC kanji forms', nukt: 'Nukta forms', numr: 'Numerators', onum: 'Oldstyle figures', opbd: 'Optical bounds',
    ordn: 'Ordinals', ornm: 'Ornaments', palt: 'Proportional alternate widths', pcap: 'Petite capitals', pkna: 'Proportional kana', pnum: 'Proportional figures', pref: 'Pre-base forms', pres: 'Pre-base substitutions',
    pstf: 'Post-base forms', psts: 'Post-base substitutions', pwid: 'Proportional widths', qwid: 'Quarter widths', rand: 'Randomize', rclt: 'Required contextual alternates', rkrf: 'Rakar forms', rlig: 'Required ligatures',
    rphf: 'Reph form', rtbd: 'Right bounds', rtla: 'Right-to-left alternates', rtlm: 'Right-to-left mirrored forms', ruby: 'Ruby notation forms', rvrn: 'Required variation alternates', salt: 'Stylistic alternates',
    sinf: 'Scientific inferiors', size: 'Optical size', smcp: 'Small capitals', smpl: 'Simplified forms', ssty: 'Math script style alternates', stch: 'Stretching glyph decomposition', subs: 'Subscript', sups: 'Superscript',
    swsh: 'Swash', titl: 'Titling', tjmo: 'Trailing jamo forms', tnam: 'Traditional name forms', tnum: 'Tabular figures', trad: 'Traditional forms', twid: 'Third widths', unic: 'Unicase', valt: 'Alternate vertical metrics',
    vatu: 'Vattu variants', vert: 'Vertical writing', vhal: 'Alternate vertical half metrics', vjmo: 'Vowel jamo forms', vkna: 'Vertical kana alternates', vkrn: 'Vertical kerning', vpal: 'Proportional alternate vertical metrics',
    vrt2: 'Vertical alternates and rotation', vrtr: 'Vertical alternates for rotation', zero: 'Slashed zero',
}; // prettier-ignore
const featureName = (tag: string) => FEATURES[tag] ?? (/^ss\d\d$/.test(tag) ? `Stylistic set ${+tag.slice(2)}` : /^cv\d\d$/.test(tag) ? `Character variant ${+tag.slice(2)}` : `“${tag}”`);

const GSUB_TYPES = ['', 'Single', 'Multiple', 'Alternate', 'Ligature', 'Contextual', 'Chained contextual', 'Extension', 'Reverse chained single'];
const GPOS_TYPES = ['', 'Single adjustment', 'Pair adjustment', 'Cursive attachment', 'Mark to base', 'Mark to ligature', 'Mark to mark', 'Contextual', 'Chained contextual', 'Extension'];
const GSUB_NOTES = [
    '',
    'Each glyph is replaced by another.',
    'Each glyph is replaced by several (decomposition).',
    'Each glyph has alternates to choose from.',
    'Runs of glyphs are replaced by one (ligatures).',
    'Other lookups run where glyphs appear in a given order.',
    'Other lookups run where glyphs appear in a given order, with what comes before and after.',
    'Points to a subtable of another type with a 32-bit offset, for tables too big for 16 bits.',
    'Glyphs are replaced, working back from the end of the line.',
];
const GPOS_NOTES = [
    '',
    'Moves glyphs, or changes their advance.',
    'Moves glyphs that meet in pairs (kerning).',
    'Joins glyphs at entry and exit points (cursive scripts).',
    'Places marks on base glyphs.',
    'Places marks on ligatures.',
    'Places marks on other marks.',
    'Other lookups run where glyphs appear in a given order.',
    'Other lookups run where glyphs appear in a given order, with what comes before and after.',
    'Points to a subtable of another type with a 32-bit offset, for tables too big for 16 bits.',
];

const LOOKUP_FLAGS: Flag[] = [
    [0x0001, 'Right to left', 'RIGHT_TO_LEFT', 'For cursive attachment: the last glyph is the one that stays put.'],
    [0x0002, 'Skip base glyphs', 'IGNORE_BASE_GLYPHS', 'Base glyphs are skipped over.'],
    [0x0004, 'Skip ligatures', 'IGNORE_LIGATURES', 'Ligatures are skipped over.'],
    [0x0008, 'Skip marks', 'IGNORE_MARKS', 'Marks are skipped over.'],
    [0x0010, 'Mark filtering set', 'USE_MARK_FILTERING_SET', 'Only the marks in the set named after the subtables are looked at.'],
];

/** Fields that span what they hold. */
const span = (name: string, children: Field[], value?: string, note?: string, term?: string): Field => {
    const start = minOf(children.map((c) => c.offset));
    const end = maxOf(children.map((c) => c.offset + c.length));
    const f: Field = { name, offset: start, length: end - start, value, note, children: children.sort((a, b) => a.offset - b.offset) };
    if (term) f.term = term;
    return f;
};

class Reader {
    readonly fields: Field[] = [];
    private readonly seen = new Set<number>();
    lookups = 0;
    subtables = 0;
    problems = { offsets: 0 };

    constructor(
        readonly t: Table,
        readonly font: Font,
        readonly gsub: boolean
    ) {}

    /** Whether `at` is new: shared tables are marked where they're first reached. */
    first(at: number): boolean {
        if (this.seen.has(at)) return false;
        this.seen.add(at);
        return true;
    }

    /** An offset from `base`, or null when it's 0 or past the table's end. */
    to(base: number, offset: number): number | null {
        if (!offset) return null;
        if (!this.t.has(base + offset, 2)) {
            this.problems.offsets++;
            return null;
        }
        return base + offset;
    }

    coverage(at: number): Field[] {
        const { t, font } = this;
        if (!this.first(at)) return [];
        const format = t.u16(at);
        const count = t.u16(at + 2);
        const children: Field[] = [
            t.f('Format', at, 2, format, '1 lists the glyphs; 2 gives ranges of them.', 'coverageFormat'),
            t.f(format === 1 ? 'Glyphs' : 'Ranges', at + 2, 2, n(count), undefined, format === 1 ? 'glyphCount' : 'rangeCount'),
        ];
        const size = format === 1 ? 2 : 6;
        t.need(at + 4, count * size, 'coverage');
        const shown = this.font.budget.share(count, 1);
        const items: Field[] = [];
        for (let k = 0; k < shown; k++) {
            const r = at + 4 + k * size;
            items.push(
                format === 1
                    ? t.f(glyphLabel(font, t.u16(r)), r, 2, `coverage index ${n(k)}`, undefined, `glyphArray[${k}]`, t.u16(r))
                    : t.f(`Glyphs ${n(t.u16(r))}–${n(t.u16(r + 2))}`, r, 6, `from coverage index ${n(t.u16(r + 4))}`, undefined, `rangeRecords[${k}]`)
            );
        }
        if (shown < count) items.push(notBrokenDown(t.at + at + 4 + shown * size, (count - shown) * size, `${n(count - shown)} more`));
        if (format === 1 || format === 2)
            children.push({
                ...t.f(format === 1 ? 'Glyphs' : 'Ranges', at + 4, count * size, plural(count, format === 1 ? 'glyph' : 'range'), undefined, format === 1 ? 'glyphArray' : 'rangeRecords'),
                children: items,
            });
        else this.font.warnings.push(`A coverage table in its ${t.tag} table is format ${format}; there are only 1 and 2.`);
        return [span('Coverage', children, format === 1 ? plural(count, 'glyph') : plural(count, 'range'), 'Which glyphs the subtable applies to, in the order its other arrays follow.', 'Coverage')];
    }

    /** How many glyphs a coverage table lists, or null when it isn't one. */
    covered(at: number): number | null {
        const { t } = this;
        if (!t.has(at, 4)) return null;
        const format = t.u16(at);
        const count = t.u16(at + 2);
        if (format === 1) return count;
        if (format !== 2 || !t.has(at + 4, count * 6)) return null;
        let total = 0;
        for (let k = 0; k < count; k++) total += Math.max(0, t.u16(at + 4 + k * 6 + 2) - t.u16(at + 4 + k * 6) + 1);
        return total;
    }

    subtable(at: number, type: number, k: number): Field[] {
        const { t } = this;
        if (!this.first(at)) return [];
        this.subtables++;
        const extension = this.gsub ? 7 : 9;
        const format = t.u16(at);
        const head: Field[] = [t.f('Format', at, 2, format, undefined, 'format')];
        const out: Field[] = [];
        if (type === extension) {
            const inner = t.u16(at + 2);
            const offset = t.u32(at + 4);
            head.push(
                t.f('Lookup type', at + 2, 2, `${inner} (${(this.gsub ? GSUB_TYPES : GPOS_TYPES)[inner] ?? 'not a type'})`, 'The type of the subtable it points to.', 'extensionLookupType', inner)
            );
            head.push(t.f('Offset', at + 4, 4, `byte ${n(offset)}`, 'Where that subtable is, from this one’s start.', 'extensionOffset', offset));
            out.push(span(`Subtable ${k + 1} (extension)`, head, `to a ${(this.gsub ? GSUB_TYPES : GPOS_TYPES)[inner]?.toLowerCase() ?? ''} subtable`, undefined, 'ExtensionFormat1'));
            if (t.has(at + offset, 2) && inner !== extension) out.push(...this.subtable(at + offset, inner, k));
            return out;
        }
        const coverage = this.to(at, t.u16(at + 2));
        // Context and chained context format 3 put their coverage elsewhere; reverse chained (GSUB 8) has it here too.
        const hasCoverage = !(((this.gsub && (type === 5 || type === 6)) || (!this.gsub && (type === 7 || type === 8))) && format === 3);
        if (hasCoverage)
            head.push(t.f('Coverage offset', at + 2, 2, coverage ? `byte ${n(t.u16(at + 2))}` : 'none', 'Where its coverage table is, from the subtable’s start.', 'coverageOffset', t.u16(at + 2)));
        if (this.gsub && type === 1 && format === 1)
            head.push(t.f('Glyph delta', at + 4, 2, n(t.i16(at + 4)), 'Added to each covered glyph’s number to get the glyph that replaces it.', 'deltaGlyphID', t.i16(at + 4)));
        if (this.gsub && type === 1 && format === 2) {
            const count = t.u16(at + 4);
            head.push(t.f('Glyphs', at + 4, 2, n(count), undefined, 'glyphCount'));
            t.need(at + 6, count * 2, 'substitutes');
            const shown = this.font.budget.share(count, 1);
            const subs: Field[] = [];
            for (let s = 0; s < shown; s++)
                subs.push(t.f(`Substitute ${n(s)}`, at + 6 + s * 2, 2, glyphLabel(this.font, t.u16(at + 6 + s * 2)), undefined, `substituteGlyphIDs[${s}]`, t.u16(at + 6 + s * 2)));
            if (shown < count) subs.push(notBrokenDown(t.at + at + 6 + shown * 2, (count - shown) * 2, `${n(count - shown)} more`));
            head.push({ ...t.f('Substitutes', at + 6, count * 2, plural(count, 'glyph'), 'The glyph that replaces each covered glyph, in coverage order.', 'substituteGlyphIDs'), children: subs });
        }
        if (this.gsub && type === 4 && format === 1) out.push(...this.ligatures(at, head));
        // A single substitution's list and a ligature subtable's sets go with the coverage's glyphs, one for each.
        const listed = this.gsub && ((type === 1 && format === 2) || (type === 4 && format === 1)) ? t.u16(at + 4) : null;
        const glyphs = coverage !== null ? this.covered(coverage) : null;
        if (listed !== null && glyphs !== null && listed !== glyphs)
            this.font.warnings.push(
                `A ${type === 1 ? 'single substitution' : 'ligature'} subtable in its GSUB table has ${plural(listed, type === 1 ? 'substitute' : 'ligature set')}, but its coverage lists ${plural(glyphs, 'glyph')}: there must be one for each.`
            );
        const types = this.gsub ? GSUB_TYPES : GPOS_TYPES;
        out.unshift(span(`Subtable ${k + 1}`, head, `${types[type] ?? `type ${type}`}, format ${format}`, undefined, `${this.gsub ? 'Subst' : 'Pos'}Format${format}`));
        if (coverage && hasCoverage) out.push(...this.coverage(coverage));
        return out;
    }

    /** A ligature subtable: for each covered first glyph, the ligatures that start with it. */
    ligatures(at: number, head: Field[]): Field[] {
        const { t, font } = this;
        const sets = t.u16(at + 4);
        head.push(t.f('Ligature sets', at + 4, 2, n(sets), 'One for each covered glyph: the ligatures that start with it.', 'ligatureSetCount'));
        t.need(at + 6, sets * 2, 'ligature sets');
        head.push(t.blob('Set offsets', at + 6, sets * 2, 'Where each ligature set is, from the subtable’s start.', 'ligatureSetOffsets'));
        const out: Field[] = [];
        for (let s = 0; s < sets && font.budget.left > 20; s++) {
            const set = this.to(at, t.u16(at + 6 + s * 2));
            if (set === null || !this.first(set)) continue;
            const count = t.u16(set);
            t.need(set + 2, count * 2, 'ligatures');
            const children: Field[] = [
                t.f('Ligatures', set, 2, n(count), undefined, 'ligatureCount'),
                t.blob('Offsets', set + 2, count * 2, 'Where each ligature is, from the set’s start.', 'ligatureOffsets'),
            ];
            for (let l = 0; l < count; l++) {
                const lig = this.to(set, t.u16(set + 2 + l * 2));
                if (lig === null || !this.first(lig)) continue;
                const glyph = t.u16(lig);
                const parts = t.u16(lig + 2);
                t.need(lig + 4, Math.max(0, parts - 1) * 2, 'ligature parts');
                const rest = Array.from({ length: Math.max(0, parts - 1) }, (_, p) => t.u16(lig + 4 + p * 2));
                children.push({
                    ...t.f(glyphLabel(font, glyph), lig, 4 + rest.length * 2, `from ${plural(parts, 'glyph')}`, undefined, 'Ligature'),
                    children: [
                        t.f('Ligature', lig, 2, glyphLabel(font, glyph), 'The glyph the run becomes.', 'ligatureGlyph', glyph),
                        t.f('Parts', lig + 2, 2, n(parts), 'How many glyphs it replaces, the covered one first.', 'componentCount'),
                        t.f('The rest', lig + 4, rest.length * 2, rest.map((g) => font.glyphNames[g] || n(g)).join(' '), 'The glyphs after the first, in order.', 'componentGlyphIDs'),
                    ],
                });
                font.budget.take(4);
            }
            out.push(span(`Ligature set ${n(s)}`, children, plural(count, 'ligature'), undefined, 'LigatureSet'));
        }
        return out;
    }

    lookupList(at: number): void {
        const { t, font } = this;
        const count = t.u16(at);
        t.need(at + 2, count * 2, 'lookups');
        this.lookups = count;
        const types = this.gsub ? GSUB_TYPES : GPOS_TYPES;
        const notes = this.gsub ? GSUB_NOTES : GPOS_NOTES;
        const children: Field[] = [t.f('Lookups', at, 2, n(count), undefined, 'lookupCount'), t.blob('Offsets', at + 2, count * 2, 'Where each lookup is, from the list’s start.', 'lookupOffsets')];
        // Lookups may share one table (fonts point several numbers at one lookup): each table is named by every number it has.
        const users = new Map<number, number[]>();
        for (let k = 0; k < count; k++) {
            const lookup = this.to(at, t.u16(at + 2 + k * 2));
            if (lookup !== null) users.set(lookup, [...(users.get(lookup) ?? []), k]);
        }
        for (const [lookup, numbers] of users) {
            const k = numbers[0];
            if (!this.first(lookup)) continue;
            const type = t.u16(lookup);
            const flag = t.u16(lookup + 2);
            const subs = t.u16(lookup + 4);
            t.need(lookup + 6, subs * 2, 'subtable offsets');
            const parts: Field[] = [
                t.f('Type', lookup, 2, `${type} (${types[type] ?? 'not a type'})`, notes[type] || undefined, 'lookupType', type),
                flagsField(
                    'Flags',
                    t.at + lookup + 2,
                    2,
                    flag,
                    LOOKUP_FLAGS,
                    `Which glyphs it skips over. The high byte, ${flag >> 8}, picks a class of marks to keep when it isn’t 0.`,
                    'lookupFlag',
                    false,
                    0xff00
                ),
                t.f('Subtables', lookup + 4, 2, n(subs), undefined, 'subTableCount'),
                t.blob('Subtable offsets', lookup + 6, subs * 2, 'Where each subtable is, from the lookup’s start.', 'subtableOffsets'),
            ];
            if (!types[type]) font.warnings.push(`Lookup ${k} in its ${t.tag} table is type ${type}, which there isn’t.`);
            if (flag & 0x10) parts.push(t.f('Mark filtering set', lookup + 6 + subs * 2, 2, n(t.u16(lookup + 6 + subs * 2)), 'Which of GDEF’s mark sets it looks at.', 'markFilteringSet'));
            const subtables: Field[] = [];
            for (let s = 0; s < subs && font.budget.left > 20; s++) {
                const sub = this.to(lookup, t.u16(lookup + 6 + s * 2));
                if (sub !== null) subtables.push(...this.subtable(sub, type, s));
            }
            font.budget.take(6);
            const table = span(
                numbers.length === 1 ? `Lookup ${k}` : `Lookups ${numbers.slice(0, 8).join(', ')}${numbers.length > 8 ? '…' : ''}`,
                parts,
                `${types[type] ?? `type ${type}`}, ${plural(subs, 'subtable')}`,
                undefined,
                `Lookup`
            );
            if (numbers.length > 1) table.facts = [['Its numbers in the list', numbers.join(', ')]];
            children.push(table);
            this.fields.push(...subtables);
        }
        this.fields.push(
            span('Lookup list', children, plural(count, 'lookup'), `The lookups the features use, by number: each does one kind of ${this.gsub ? 'substitution' : 'positioning'}.`, 'LookupList')
        );
    }

    featureList(at: number): string[] {
        const { t, font } = this;
        const count = t.u16(at);
        t.need(at + 2, count * 6, 'feature records');
        const tags: string[] = [];
        const records: Field[] = [];
        const children: Field[] = [t.f('Features', at, 2, n(count), undefined, 'featureCount')];
        for (let k = 0; k < count; k++) {
            const r = at + 2 + k * 6;
            const tag = t.tag4(r);
            tags.push(tag);
            const feature = this.to(at, t.u16(r + 4));
            records.push({
                ...t.f(`${featureName(tag)} (${tag})`, r, 6, feature ? `byte ${n(t.u16(r + 4))}` : 'none', undefined, `featureRecords[${k}]`),
                children: [t.f('Tag', r, 4, tag, undefined, 'featureTag'), t.f('Offset', r + 4, 2, n(t.u16(r + 4)), 'From the list’s start.', 'featureOffset')],
            });
            if (feature === null || !this.first(feature)) continue;
            const lookups = t.u16(feature + 2);
            t.need(feature + 4, lookups * 2, 'lookup indexes');
            const list = Array.from({ length: lookups }, (_, l) => t.u16(feature + 4 + l * 2));
            const bad = list.filter((l) => this.lookups && l >= this.lookups).length;
            if (bad) font.warnings.push(`The “${tag}” feature in its ${t.tag} table uses ${plural(bad, 'lookup')} it doesn’t have.`);
            children.push(
                span(
                    `Feature “${tag}”`,
                    [
                        t.f(
                            'Parameters offset',
                            feature,
                            2,
                            t.u16(feature) ? `byte ${n(t.u16(feature))}` : 'none',
                            'Where the feature’s parameters are (only a few features have them).',
                            'featureParamsOffset',
                            t.u16(feature)
                        ),
                        t.f('Lookups', feature + 2, 2, n(lookups), undefined, 'lookupIndexCount'),
                        t.f('Lookup numbers', feature + 4, lookups * 2, list.map(n).join(', '), 'The lookups it runs, by their number in the lookup list.', 'lookupListIndices'),
                    ],
                    featureName(tag),
                    undefined,
                    'Feature'
                )
            );
            font.budget.take(4);
        }
        children.push({ ...t.f('Feature records', at + 2, count * 6, plural(count, 'feature')), children: records });
        font.budget.take(count * 3);
        this.fields.push(
            span(
                'Feature list',
                children,
                `${plural(count, 'feature')}: ${[...new Set(tags)].slice(0, 12).join(', ')}${new Set(tags).size > 12 ? '…' : ''}`,
                'The features: each a tag saying what it does, and the lookups that do it.',
                'FeatureList'
            )
        );
        return tags;
    }

    langSys(at: number, name: string, features: string[]): Field {
        const { t } = this;
        const required = t.u16(at + 2);
        const count = t.u16(at + 4);
        t.need(at + 6, count * 2, 'feature indexes');
        const list = Array.from({ length: count }, (_, k) => t.u16(at + 6 + k * 2));
        return span(
            name,
            [
                t.f('Lookup order', at, 2, t.u16(at), 'Reserved: 0.', 'lookupOrderOffset'),
                t.f(
                    'Required feature',
                    at + 2,
                    2,
                    required === 0xffff ? 'none' : `${features[required] ?? `feature ${required}`}`,
                    'A feature always on for this language, or 0xFFFF for none.',
                    'requiredFeatureIndex',
                    required
                ),
                t.f('Features', at + 4, 2, n(count), undefined, 'featureIndexCount'),
                t.f('Feature numbers', at + 6, count * 2, list.map((f) => features[f] ?? `#${f}`).join(', '), 'The features it has, by their number in the feature list.', 'featureIndices'),
            ],
            plural(count, 'feature'),
            undefined,
            'LangSys'
        );
    }

    scriptList(at: number, features: string[]): string[] {
        const { t, font } = this;
        const count = t.u16(at);
        t.need(at + 2, count * 6, 'script records');
        const scripts: string[] = [];
        const records: Field[] = [];
        const children: Field[] = [t.f('Scripts', at, 2, n(count), undefined, 'scriptCount')];
        for (let k = 0; k < count; k++) {
            const r = at + 2 + k * 6;
            const tag = t.tag4(r);
            scripts.push(SCRIPTS[tag] ?? tag);
            records.push({
                ...t.f(`${SCRIPTS[tag] ?? `“${tag}”`} (${tag})`, r, 6, undefined, undefined, `scriptRecords[${k}]`),
                children: [t.f('Tag', r, 4, tag, undefined, 'scriptTag'), t.f('Offset', r + 4, 2, n(t.u16(r + 4)), 'From the list’s start.', 'scriptOffset')],
            });
            const script = this.to(at, t.u16(r + 4));
            if (script === null || !this.first(script)) continue;
            const langs = t.u16(script + 2);
            t.need(script + 4, langs * 6, 'language records');
            const parts: Field[] = [
                t.f('Default offset', script, 2, t.u16(script) ? `byte ${n(t.u16(script))}` : 'none', 'Where the features for any language not listed are.', 'defaultLangSysOffset', t.u16(script)),
                t.f('Languages', script + 2, 2, n(langs), undefined, 'langSysCount'),
            ];
            const def = this.to(script, t.u16(script));
            if (def !== null && this.first(def)) parts.push(this.langSys(def, 'Default language', features));
            for (let l = 0; l < langs; l++) {
                const lr = script + 4 + l * 6;
                const lang = t.tag4(lr);
                parts.push({
                    ...t.f(`Language “${lang.trim()}”`, lr, 6, undefined, undefined, `langSysRecords[${l}]`),
                    children: [t.f('Tag', lr, 4, lang, undefined, 'langSysTag'), t.f('Offset', lr + 4, 2, n(t.u16(lr + 4)), 'From the script’s start.', 'langSysOffset')],
                });
                const sys = this.to(script, t.u16(lr + 4));
                if (sys !== null && this.first(sys)) parts.push(this.langSys(sys, `Features for “${lang.trim()}”`, features));
            }
            font.budget.take(parts.length * 4);
            children.push(span(`Script ${SCRIPTS[tag] ?? `“${tag}”`}`, parts, plural(langs, 'language'), undefined, 'Script'));
        }
        children.push({ ...t.f('Script records', at + 2, count * 6, plural(count, 'script')), children: records });
        this.fields.push(span('Script list', children, [...new Set(scripts)].join(', '), 'The scripts the font has features for, and their languages.', 'ScriptList'));
        return scripts;
    }
}

/** GSUB and GPOS: the same header and lists, different lookups. */
const layout =
    (gsub: boolean): TableReader =>
    (t, font) => {
        const minor = t.u16(2);
        const r = new Reader(t, font, gsub);
        const head: Field[] = [
            t.f('Major version', 0, 2, t.u16(0), 'Always 1.', 'majorVersion'),
            t.f('Minor version', 2, 2, minor, '0, or 1 with feature variations.', 'minorVersion'),
            t.f('Script list offset', 4, 2, `byte ${n(t.u16(4))}`, 'From the table’s start.', 'scriptListOffset', t.u16(4)),
            t.f('Feature list offset', 6, 2, `byte ${n(t.u16(6))}`, 'From the table’s start.', 'featureListOffset', t.u16(6)),
            t.f('Lookup list offset', 8, 2, `byte ${n(t.u16(8))}`, 'From the table’s start.', 'lookupListOffset', t.u16(8)),
        ];
        if (t.u16(0) !== 1) font.warnings.push(`Its ${t.tag} table is version ${t.version(0)}; there is only 1.`);
        if (minor >= 1)
            head.push(
                t.f(
                    'Feature variations offset',
                    10,
                    4,
                    t.u32(10) ? `byte ${n(t.u32(10))}` : 'none',
                    'Where the features that change along a variable font’s axes are.',
                    'featureVariationsOffset',
                    t.u32(10)
                )
            );
        r.fields.push(span('Header', head, undefined, undefined, `${t.tag}Header`));
        // The lookups first, so features can be checked against how many there are.
        const lookups = r.to(0, t.u16(8));
        if (lookups !== null) r.lookupList(lookups);
        const featuresAt = r.to(0, t.u16(6));
        const features = featuresAt !== null ? r.featureList(featuresAt) : [];
        const scriptsAt = r.to(0, t.u16(4));
        const scripts = scriptsAt !== null ? r.scriptList(scriptsAt, features) : [];
        if (r.problems.offsets) font.warnings.push(`${plural(r.problems.offsets, 'offset')} in its ${t.tag} table ${r.problems.offsets === 1 ? 'points' : 'point'} past the table’s end.`);
        return { value: `${plural(new Set(features).size, 'feature')}, ${plural(r.lookups, 'lookup')}${scripts.length ? `; ${[...new Set(scripts)].slice(0, 6).join(', ')}` : ''}`, fields: r.fields };
    };

export const gsubTable = layout(true);
export const gposTable = layout(false);

const GLYPH_CLASSES = ['none', 'Base', 'Ligature', 'Mark', 'Component'];

/** A class definition table: which class each glyph is in. */
function classDef(t: Table, font: Font, at: number, name: string, classes: string[] | null, term: string): Field {
    const format = t.u16(at);
    const parts: Field[] = [t.f('Format', at, 2, format, '1 gives a class for each glyph of a run; 2 gives ranges of glyphs a class each.', 'classFormat')];
    const word = (c: number) => (classes ? `${classes[c] ?? 'not a class'} (${c})` : `class ${c}`);
    if (format === 1) {
        const count = t.u16(at + 4);
        parts.push(t.f('First glyph', at + 2, 2, glyphLabel(font, t.u16(at + 2)), undefined, 'startGlyphID', t.u16(at + 2)), t.f('Glyphs', at + 4, 2, n(count), undefined, 'glyphCount'));
        t.need(at + 6, count * 2, 'classes');
        const shown = font.budget.share(count, 1);
        const items: Field[] = [];
        for (let k = 0; k < shown; k++) items.push(t.f(glyphLabel(font, t.u16(at + 2) + k), at + 6 + k * 2, 2, word(t.u16(at + 6 + k * 2)), undefined, `classValueArray[${k}]`, t.u16(at + 6 + k * 2)));
        if (shown < count) items.push(notBrokenDown(t.at + at + 6 + shown * 2, (count - shown) * 2, `${n(count - shown)} more`));
        parts.push({ ...t.f('Classes', at + 6, count * 2, plural(count, 'glyph'), undefined, 'classValueArray'), children: items });
    } else if (format === 2) {
        const count = t.u16(at + 2);
        parts.push(t.f('Ranges', at + 2, 2, n(count), undefined, 'classRangeCount'));
        t.need(at + 4, count * 6, 'class ranges');
        const shown = font.budget.share(count, 1);
        const items: Field[] = [];
        for (let k = 0; k < shown; k++) {
            const r = at + 4 + k * 6;
            items.push(t.f(t.u16(r) === t.u16(r + 2) ? glyphLabel(font, t.u16(r)) : `Glyphs ${n(t.u16(r))}–${n(t.u16(r + 2))}`, r, 6, word(t.u16(r + 4)), undefined, `classRangeRecords[${k}]`));
        }
        if (shown < count) items.push(notBrokenDown(t.at + at + 4 + shown * 6, (count - shown) * 6, `${n(count - shown)} more`));
        parts.push({ ...t.f('Ranges', at + 4, count * 6, plural(count, 'range'), undefined, 'classRangeRecords'), children: items });
    } else font.warnings.push(`A class definition in its ${t.tag} table is format ${format}; there are only 1 and 2.`);
    return span(name, parts, `format ${format}`, undefined, term);
}

export const gdefTable: TableReader = (t, font) => {
    const minor = t.u16(2);
    const offsets: [string, string, number, number][] = [
        ['Glyph classes offset', 'glyphClassDefOffset', 4, 2],
        ['Attachment points offset', 'attachListOffset', 6, 2],
        ['Ligature carets offset', 'ligCaretListOffset', 8, 2],
        ['Mark classes offset', 'markAttachClassDefOffset', 10, 2],
    ];
    if (minor >= 2) offsets.push(['Mark sets offset', 'markGlyphSetsDefOffset', 12, 2]);
    if (minor >= 3) offsets.push(['Variation store offset', 'itemVarStoreOffset', 14, 4]);
    const fields: Field[] = [t.f('Major version', 0, 2, t.u16(0), 'Always 1.', 'majorVersion'), t.f('Minor version', 2, 2, minor, '0, 2 with mark sets, or 3 with a variation store.', 'minorVersion')];
    for (const [name, term, o, size] of offsets) {
        const v = size === 2 ? t.u16(o) : t.u32(o);
        fields.push(t.f(name, o, size, v ? `byte ${n(v)}` : 'none', 'From the table’s start.', term, v));
    }
    if (t.u16(4) && t.has(t.u16(4), 4)) fields.push(classDef(t, font, t.u16(4), 'Glyph classes', GLYPH_CLASSES, 'GlyphClassDef'));
    if (t.u16(10) && t.has(t.u16(10), 4)) fields.push(classDef(t, font, t.u16(10), 'Mark classes', null, 'MarkAttachClassDef'));
    return { value: `version ${t.version(0)}`, fields };
};
