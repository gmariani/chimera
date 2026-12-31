import { bytesLabel, field } from '../../core/bytes';
import type { Budget } from '../../core/field-reader';
import type { Field } from '../../core/types';
import { zlibFields } from '../../core/zlib-fields';
import { kindOf } from './document';
import type { IndirectObject, PdfFile, Piece, XrefEntry, XrefSection } from './file';
import { looksLikeXml } from '../text';
import { DICTS, dictKind, FILTERS, itemKinds, keyInfo, type KeyInfo } from './keys';
import { ARRAY_SPANS, Dict, Name, Ref, Str, Stream, dateString, show, stringText, textString, type Value } from './syntax';

/**
 * The structure tree: every byte of the file, as what it is, named as ISO 32000-1 names it. Objects show each key of
 * their dictionaries, in plain words and as the key, with what its value means (keys.ts has what each kind of
 * dictionary's keys are); cross-reference tables show each subsection and entry, and each entry's fields. Huge files
 * are grouped, so the tree stays usable.
 */

const MOST_DETAILED = 4000;
const GROUP = 1000;
const MAX_ENTRY_DEPTH = 5;
const MAX_ENTRIES = 200;
/** Cross-reference entries broken down into their fields, at most, in the whole file: past it, each is one field. */
const MOST_ENTRY_PARTS = 20_000;

const n = (v: number) => (Number.isInteger(v) ? v.toLocaleString('en-US') : String(v));

/** "a page", "an action": a kind's name, lowercased, with its article. */
const a = (name: string) => `${/^[AEIOU]/.test(name) && !/^U[a-z]/.test(name) ? 'an' : 'a'} ${/^[A-Z][a-z]/.test(name) ? name[0].toLowerCase() + name.slice(1) : name}`;

/** What a reference points at, in words: "30 0 R → Action (Named): does the reader’s “Print”". */
export type RefWords = (ref: Ref) => string;

export interface FieldContext {
    file: PdfFile;
    /** Which revision the bytes at an offset are in, and how many there are. */
    revisionOf: (at: number) => number;
    revisions: number;
    /** An object, in a few words: "Font (TrueType): Calibri". */
    about: (o: IndirectObject) => string;
    refWords: RefWords;
    /** What each object is, where its own /Type doesn't say (keys.ts's roles). */
    roles: Map<number, string>;
    /** The room for the codes of its compressed streams. */
    steps: Budget;
}

/** The bytes from `at` to `end`, as written, on one line and short: a value's raw form. */
function written(data: Uint8Array, at: number, end: number, room = 60): string {
    let s = '';
    for (let i = at; i < end && s.length <= room + 1; i++) s += String.fromCharCode(data[i]);
    s = s.replace(/\s+/g, ' ').trim();
    return s.length > room ? `${s.slice(0, room - 1)}…` : s;
}

const hexOf = (bytes: Uint8Array, room = 32) => `${Array.from(bytes.subarray(0, room), (b) => b.toString(16).padStart(2, '0')).join(' ')}${bytes.length > room ? ' …' : ''}`;

const PERMISSIONS: [number, string][] = [
    [3, 'print'],
    [4, 'change it'],
    [5, 'copy its text and pictures'],
    [6, 'add notes and fill in fields'],
    [9, 'fill in its form'],
    [10, 'copy for accessibility'],
    [11, 'put its pages together differently'],
    [12, 'print in full quality'],
];
const FONT_FLAGS: Record<number, string> = { 1: 'fixed pitch', 2: 'serif', 3: 'symbolic', 4: 'script', 6: 'nonsymbolic', 7: 'italic', 17: 'all capitals', 18: 'small capitals', 19: 'forced bold' };
const ANNOT_FLAGS: Record<number, string> = {
    1: 'hidden if its type isn’t known',
    2: 'hidden',
    3: 'printed',
    4: 'not zoomed',
    5: 'not turned',
    6: 'not shown on screen',
    7: 'read-only',
    8: 'locked',
    9: 'shown on screen the other way',
    10: 'contents locked',
};
const SIG_FLAGS: Record<number, string> = { 1: 'has signatures', 2: 'may only be added to' };

/** Flags as words, with any bits the specification doesn't give a meaning said so. */
function flagWords(v: number, names: Record<number, string>): string {
    const set: string[] = [];
    const other: number[] = [];
    for (let bit = 1; bit <= 32; bit++) {
        if (!((v >>> (bit - 1)) & 1)) continue;
        if (names[bit]) set.push(names[bit]);
        else other.push(bit);
    }
    const words = set.length ? `${set[0][0].toUpperCase()}${set[0].slice(1)}${set.length > 1 ? `, ${set.slice(1).join(', ')}` : ''}` : 'None';
    return other.length ? `${words}; and bit${other.length > 1 ? 's' : ''} ${other.join(', ')}, which mean nothing` : words;
}

/** A permissions value (table 22): what may and may not be done. Bits 1, 2, 7, 8 and 13 to 32 are reserved. */
function permissionWords(v: number): string {
    const may = PERMISSIONS.filter(([bit]) => (v >>> (bit - 1)) & 1).map(([, w]) => w);
    const not = PERMISSIONS.filter(([bit]) => !((v >>> (bit - 1)) & 1)).map(([, w]) => w);
    return [may.length ? `May ${may.join(', ')}` : '', not.length ? `${may.length ? 'may' : 'May'} not ${not.join(', ')}` : ''].filter(Boolean).join('; ');
}

const PAPER: [string, number, number][] = [
    ['Letter', 612, 792],
    ['Legal', 612, 1008],
    ['Tabloid', 792, 1224],
    ['A3', 841.89, 1190.55],
    ['A4', 595.28, 841.89],
    ['A5', 419.53, 595.28],
];

/** A box on the page (section 7.9.5): its size in points and inches, and the paper it is. */
function boxWords(v: Value[], page: boolean): string | null {
    if (v.length !== 4 || !v.every((x) => typeof x === 'number')) return null;
    const [x0, y0, x1, y1] = v as number[];
    const w = Math.abs(x1 - x0);
    const h = Math.abs(y1 - y0);
    if (!page) return `From (${n(x0)}, ${n(y0)}) to (${n(x1)}, ${n(y1)}): ${n(+w.toFixed(2))} × ${n(+h.toFixed(2))}`;
    const size = `${n(+w.toFixed(2))} × ${n(+h.toFixed(2))} points`;
    const inches = (p: number) => String(+(p / 72).toFixed(2));
    const paper = PAPER.find(([, pw, ph]) => (Math.abs(w - pw) < 1.5 && Math.abs(h - ph) < 1.5) || (Math.abs(w - ph) < 1.5 && Math.abs(h - pw) < 1.5));
    return `${size}: ${inches(w)} × ${inches(h)} inches${paper ? ` (${paper[0]}${w > h ? ', landscape' : ''})` : ''}${x0 || y0 ? `, from (${n(x0)}, ${n(y0)})` : ''}`;
}

/** How a destination shows its page (table 151). */
const FITS: Record<string, string> = {
    XYZ: 'at a point, with a zoom',
    Fit: 'the whole page',
    FitH: 'the page’s width, from a height',
    FitV: 'the page’s height, from a left edge',
    FitR: 'a rectangle of it',
    FitB: 'all of its content',
    FitBH: 'its content’s width, from a height',
    FitBV: 'its content’s height, from a left edge',
};

/** A destination (section 12.3.2.2): a page, by reference (or by number, in another file), and how to show it. */
function destWords(v: Value[], ctx: FieldContext): string | null {
    const [page, fit] = v;
    if (!(fit instanceof Name)) return null;
    const where = page instanceof Ref ? ctx.refWords(page) : typeof page === 'number' ? `page ${n(page + 1)}` : null;
    return where ? `${where}, showing ${FITS[fit.value] ?? String(fit)}` : null;
}

/** A value, as what it means where it is. */
function words(v: Value, info: KeyInfo | undefined, ctx: FieldContext): string {
    if (v instanceof Ref) return ctx.refWords(v);
    if (v === null) return 'null: as if it weren’t there';
    if (typeof v === 'boolean') return info?.values?.[String(v)] ?? (v ? 'yes' : 'no');
    if (typeof v === 'number') {
        const meant = info?.values?.[String(v)];
        if (meant) return meant;
        switch (info?.as) {
            case 'perms':
                return permissionWords(v);
            case 'fontFlags':
                return flagWords(v, FONT_FLAGS);
            case 'annotFlags':
                return flagWords(v, ANNOT_FLAGS);
            case 'sigFlags':
                return flagWords(v, SIG_FLAGS);
            case 'offset':
                return `byte ${n(v)}`;
        }
        return info?.unit ? `${n(v)} ${v === 1 && info.unit.endsWith('s') ? info.unit.slice(0, -1) : info.unit}` : n(v);
    }
    if (v instanceof Name) return info?.values?.[v.value] ?? String(v);
    if (v instanceof Str) {
        if (v.sealed !== undefined) return stringText(v);
        if (info?.as === 'date') return dateString(textString(v.bytes)) ?? stringText(v);
        if (info?.as === 'bytes') return `${n(v.bytes.length)} bytes: ${hexOf(v.bytes)}`;
        return stringText(v);
    }
    if (Array.isArray(v)) {
        if (info?.as === 'box' || info?.as === 'rect') return boxWords(v, info.as === 'box') ?? show(v);
        if (info?.as === 'dest') return destWords(v, ctx) ?? show(v);
        const values = info?.values;
        if (values && v.length && v.every((x) => x instanceof Name)) {
            const each = v.map((x) => values[(x as Name).value] ?? String(x));
            return v.length > 1 ? `${each.join(', then ')}` : each[0];
        }
        return show(v);
    }
    const d = v instanceof Stream ? v.dict : v;
    const kind = dictKind(d, v instanceof Stream, info?.leads);
    return `${(kind && DICTS[kind]?.name) ?? 'Dictionary'}: ${d.entries.length.toLocaleString('en-US')} ${d.entries.length === 1 ? 'entry' : 'entries'}`;
}

/** What the specification says about a string's own bytes: how its text is encoded, when that's not PDFDocEncoding. */
function stringNote(v: Value): string | undefined {
    if (!(v instanceof Str)) return undefined;
    if (v.bytes[0] === 0xfe && v.bytes[1] === 0xff) return 'The text is in UTF-16: its first two bytes, FE FF, say so.';
    if (v.bytes[0] === 0xef && v.bytes[1] === 0xbb && v.bytes[2] === 0xbf) return 'The text is in UTF-8: its first three bytes, EF BB BF, say so (PDF 2.0).';
    return undefined;
}

/** The fields for a value's parts: a dictionary's entries, an array's items when they're dictionaries or references. */
function valueChildren(v: Value, info: KeyInfo | undefined, depth: number, ctx: FieldContext): Field[] | undefined {
    if (depth > MAX_ENTRY_DEPTH) return undefined;
    const d = v instanceof Stream ? v.dict : v instanceof Dict ? v : null;
    if (d && d.at >= 0) return dictChildren(d, dictKind(d, v instanceof Stream, info?.leads), v instanceof Stream, depth, ctx);
    if (Array.isArray(v)) {
        const spans = ARRAY_SPANS.get(v);
        if (!spans || !v.some((x) => x instanceof Dict || x instanceof Ref)) return undefined;
        const data = ctx.file.data;
        const kinds = itemKinds(v, info?.items);
        return v.slice(0, MAX_ENTRIES).flatMap((x, i) => {
            const [at, end] = spans[i];
            if (at < 0) return [];
            const named = info?.pairs && i % 2 === 0;
            const item: KeyInfo = { name: '', note: '', leads: named ? undefined : kinds(i) };
            const f = field(
                info?.pairs ? (named ? `Name ${i / 2 + 1}` : `What name ${(i + 1) / 2} names`) : `Item ${i + 1}`,
                at,
                end - at,
                words(x, item, ctx),
                info?.pairs ? (named ? 'A name, in the tree’s sorted order.' : 'What the name before it names.') : undefined,
                `[${i}]`,
                written(data, at, end)
            );
            const kids = valueChildren(x, item, depth + 1, ctx);
            if (kids?.length) f.children = kids;
            return [f];
        });
    }
    return undefined;
}

/** A dictionary's fields: its brackets, and each entry as its key, in plain words, with what its value means. */
function dictChildren(d: Dict, kind: string | undefined, isStream: boolean, depth: number, ctx: FieldContext): Field[] {
    const data = ctx.file.data;
    const out: Field[] = [field('Start of the dictionary', d.at, 2, undefined, 'A dictionary is keys and values in pairs, between << and >>. Each key is a name: a slash, then the word.', '<<')];
    for (const e of d.entries.slice(0, MAX_ENTRIES)) {
        const info = keyInfo(kind, d, e.key, isStream);
        const unknown = !info && kind && DICTS[kind] ? `Not one of the keys .chimera knows for ${a(DICTS[kind].name)}: it may be a program’s own, which readers ignore.` : '';
        const note = [
            e.escaped ? `Written with escapes (#xx for a byte), but it’s /${e.key}: a program looking for the plain name wouldn’t see it.` : '',
            info?.note ?? unknown,
            stringNote(e.value) ?? '',
        ]
            .filter(Boolean)
            .join(' ');
        // A /Type says the kind in the format's word (/Outlines); in words, it's the kind's name (Bookmarks).
        const typeName = e.key === 'Type' && kind && e.value instanceof Name && !info?.values ? DICTS[kind]?.name : undefined;
        const f = field(
            info?.name || `/${e.key}`,
            e.at,
            e.end - e.at,
            typeName ?? words(e.value, info, ctx),
            note || undefined,
            e.escaped ?? `/${e.key}`,
            e.valueAt >= 0 ? written(data, e.valueAt, e.end) : undefined
        );
        const kids = valueChildren(e.value, info, depth + 1, ctx);
        if (kids?.length) f.children = kids;
        out.push(f);
    }
    if (d.entries.length > MAX_ENTRIES) {
        const from = d.entries[MAX_ENTRIES].at;
        out.push(field('More entries', from, d.entries.at(-1)!.end - from, `${(d.entries.length - MAX_ENTRIES).toLocaleString('en-US')} more`));
    }
    if (d.repeated.length) out.push(field('Keys given twice', d.at, 0, d.repeated.map((k) => `/${k}`).join(', '), 'Readers differ on which value counts: the first is shown.'));
    if (d.end - 2 > d.at) out.push(field('End of the dictionary', d.end - 2, 2, undefined, 'Ends the dictionary that << started.', '>>'));
    return out;
}

/** "12 0 obj": the number, the generation, and the keyword, each with the whitespace after it. */
function headerFields(data: Uint8Array, o: IndirectObject): Field[] {
    let p = o.at;
    while (p < o.valueAt && data[p] >= 0x30 && data[p] <= 0x39) p++;
    while (p < o.valueAt && /\s/.test(String.fromCharCode(data[p]))) p++;
    const genAt = p;
    while (p < o.valueAt && data[p] >= 0x30 && data[p] <= 0x39) p++;
    while (p < o.valueAt && /\s/.test(String.fromCharCode(data[p]))) p++;
    const objAt = p;
    if (genAt === o.at || objAt === genAt || data[objAt] !== 0x6f) return [];
    return [
        field('Object number', o.at, genAt - o.at, o.num, 'Its number: other objects refer to it by this, and the cross-reference table says where it starts.', 'Object Number', o.num),
        field('Generation', genAt, objAt - genAt, o.gen, 'How many times its number was used again after an object with it was deleted: 0 in almost every file.', 'Generation Number', o.gen),
        field('Start of the object', objAt, o.valueAt - objAt, undefined, 'Starts the object’s value; “endobj” ends it.', 'obj'),
    ];
}

/** How much of an XMP packet a stream's Data field shows, as the details panel keeps long values. */
const XML_SHOWN = 20_000;

function objectField(o: IndirectObject, detailed: boolean, ctx: FieldContext): Field {
    const data = ctx.file.data;
    const role = ctx.roles.get(o.num);
    const d = o.value instanceof Stream ? o.value.dict : o.value instanceof Dict ? o.value : null;
    const kind = d ? dictKind(d, o.value instanceof Stream, role) : undefined;
    const f = field(
        o.gen ? `Object ${o.num}, generation ${o.gen}` : `Object ${o.num}`,
        o.at,
        o.end - o.at,
        ctx.about(o) || kindOf(o.value),
        `An indirect object: a value with a number, which other objects refer to as “${o.num} ${o.gen} R”.`,
        `${o.num} ${o.gen} obj`
    );
    if (!detailed) return f;
    // As the format names it, the header is its own term: nothing more to show beside it.
    const header = field('Header', o.at, o.valueAt - o.at, `${o.num} ${o.gen} obj`, 'Its number and generation, then the keyword obj.', `${o.num} ${o.gen} obj`, '');
    const parts = headerFields(data, o);
    if (parts.length) header.children = parts;
    const children: Field[] = [header];
    const kindNote = kind ? DICTS[kind]?.note : undefined;
    if (o.value instanceof Stream && o.stream && d) {
        const s = o.stream;
        const dict = field(
            'Stream dictionary',
            o.valueAt,
            s.keywordAt - o.valueAt,
            words(o.value, { name: '', note: '', leads: kind }, ctx),
            [kindNote, 'A stream is a dictionary, then its data between “stream” and “endstream”.'].filter(Boolean).join(' '),
            '<< >>'
        );
        dict.children = dictChildren(d, kind, true, 0, ctx);
        const filters = ctx.file.resolver.filters(d).map((x) => FILTERS[x.name] ?? x.name);
        children.push(
            dict,
            field('Start of the data', s.keywordAt, s.dataAt - s.keywordAt, undefined, 'The keyword stream, then an end of line (CR LF, or LF): the data starts right after.', 'stream')
        );
        if (s.dataEnd > s.dataAt) {
            const dataField = field(
                'Data',
                s.dataAt,
                s.dataEnd - s.dataAt,
                `${bytesLabel(s.dataEnd - s.dataAt)}${filters.length ? `, ${filters.join(', then ')}` : ''}`,
                [(kind && DICTS[kind]?.data) || 'The stream’s data, encoded as its /Filter says.', s.problem ? `Where it ends: ${s.problem}.` : ''].filter(Boolean).join(' '),
                'Stream Data'
            );
            // XMP left unfiltered (as most is, to be found by tools that don't read PDF) is the XML itself: shown as
            // it's stored. Encrypted or compressed, its bytes aren't text, and don't look like XML.
            if (kind === 'Metadata' && !filters.length) {
                const xml = new TextDecoder().decode(data.subarray(s.dataAt, Math.min(s.dataEnd, s.dataAt + XML_SHOWN)));
                if (looksLikeXml(xml)) {
                    dataField.value = s.dataEnd - s.dataAt > XML_SHOWN ? `${xml}…` : xml;
                    dataField.language = 'xml';
                }
            }
            // Encrypted, what's stored isn't the compressed data itself.
            if (/^(FlateDecode|Fl)$/.test(ctx.file.resolver.filters(d)[0]?.name ?? '') && !ctx.file.trailer.get('Encrypt')) {
                const parts = zlibFields(data, s.dataAt, s.dataEnd - s.dataAt, ctx.steps);
                if (parts.length) dataField.children = parts;
            }
            children.push(dataField);
        }
        if (s.endstreamEnd > s.dataEnd)
            children.push(
                field(
                    'End of the data',
                    s.dataEnd,
                    s.endstreamEnd - s.dataEnd,
                    undefined,
                    'The keyword endstream, after an end of line. A reader finds it by /Length; when /Length is wrong, by looking for it.',
                    'endstream'
                )
            );
    } else if (o.valueEnd > o.valueAt) {
        const leads: KeyInfo = { name: '', note: '', leads: role };
        const value = field(
            d ? 'Dictionary' : 'Value',
            o.valueAt,
            o.valueEnd - o.valueAt,
            words(o.value, leads, ctx),
            d ? kindNote : role ? DICTS[role]?.note : undefined,
            d ? '<< >>' : undefined,
            d ? undefined : written(data, o.valueAt, o.valueEnd)
        );
        value.children = d ? dictChildren(d, kind, false, 0, ctx) : valueChildren(o.value, leads, 0, ctx);
        children.push(value);
    }
    if (o.end > o.valueEnd)
        children.push(
            o.endobj
                ? field('End of the object', o.valueEnd, o.end - o.valueEnd, undefined, 'The keyword endobj, which ends the object.', 'endobj')
                : field('After it', o.valueEnd, o.end - o.valueEnd, undefined, 'No “endobj” here: what follows is the next thing.')
        );
    f.children = children;
    return f;
}

/** An entry of a cross-reference table (section 7.5.4): 10 digits, 5 digits, n or f, and a two-byte end of line. */
function entryParts(data: Uint8Array, e: XrefEntry, num: number): Field[] {
    if (e.length > 40) return [];
    let raw = '';
    for (let i = e.at; i < e.at + e.length; i++) raw += String.fromCharCode(data[i]);
    const m = /^(\d+)([ \t]+)(\d+)([ \t]+)([nf])(\s*)$/.exec(raw);
    if (!m) return [];
    const [, offset, gap1, gen, gap2, kind, eol] = m;
    const free = kind === 'f';
    let p = e.at;
    const next = (length: number) => {
        const at = p;
        p += length;
        return at;
    };
    const eolWords = Array.from(eol, (c) => ({ ' ': 'space', '\r': 'CR', '\n': 'LF', '\t': 'tab', '\f': 'form feed' })[c] ?? c).join(' ');
    const parts = [
        free
            ? field(
                  'Next free object',
                  next(offset.length + gap1.length),
                  offset.length + gap1.length,
                  `object ${Number(offset)}`,
                  'For a free entry: the number of the next free object, in a list that ends back at object 0.',
                  'nnnnnnnnnn',
                  offset
              )
            : field(
                  'Where it starts',
                  next(offset.length + gap1.length),
                  offset.length + gap1.length,
                  `byte ${n(Number(offset))}`,
                  'Where the object starts, in bytes from the start of the file: 10 digits.',
                  'nnnnnnnnnn',
                  offset
              ),
        field(
            'Generation',
            next(gen.length + gap2.length),
            gen.length + gap2.length,
            Number(gen),
            free
                ? num === 0
                    ? 'Object 0 is always free, with generation 65,535: it heads the list of free objects.'
                    : 'The generation the number gets when it’s used again: 5 digits.'
                : 'The object’s generation: 5 digits, 0 in almost every file.',
            'ggggg',
            gen
        ),
        field('In use', next(1), 1, free ? 'free' : 'in use', 'n for an object in use, f for a free one.', free ? 'f' : 'n', kind),
    ];
    if (eol.length) parts.push(field('End of line', next(eol.length), eol.length, eolWords, 'Two bytes, so every entry is 20 bytes long: a space and CR or LF, or CR LF.', 'eol'));
    return parts;
}

/** A cross-reference table (section 7.5.4): its keyword and subsections. The trailer after it is the file trailer's, so it's returned apart. */
function tableField(section: XrefSection, detailed: boolean, ctx: FieldContext, budget: { parts: number }): { table: Field; trailer: Field[] } {
    const data = ctx.file.data;
    const end = section.trailerAt ?? section.end;
    const table = field(
        'Cross-reference table',
        section.at,
        end - section.at,
        `${section.entries.size.toLocaleString('en-US')} ${section.entries.size === 1 ? 'entry' : 'entries'}`,
        'Where each object starts, so a reader can go straight to it: the keyword xref, then subsections of 20-byte entries (section 7.5.4).',
        'Cross-Reference Table'
    );
    const trailer: Field[] = [];
    if (section.trailerAt !== undefined && section.trailerEnd !== undefined) trailer.push(...trailerParts(section.trailerAt, section.trailer, ctx));
    if (!detailed) return { table, trailer };
    const children: Field[] = [field('Start of the table', section.at, 4, undefined, 'The keyword xref starts a cross-reference table.', 'xref')];
    for (const sub of section.subsections) {
        const entries: Field[] = [];
        for (let k = 0; k < sub.count && k < MOST_DETAILED; k++) {
            const num = sub.start + k;
            const e = section.entries.get(num);
            if (!e || e.at < 0) continue;
            const entry = field(
                `Entry for object ${num.toLocaleString('en-US')}`,
                e.at,
                e.length,
                e.type === 1 ? `at byte ${e.offset.toLocaleString('en-US')}${e.gen ? `, generation ${e.gen}` : ''}` : `free (the next free one is object ${e.offset})`,
                undefined,
                'Cross-Reference Entry',
                written(data, e.at, e.at + e.length)
            );
            if (budget.parts-- > 0) {
                const parts = entryParts(data, e, num);
                if (parts.length) entry.children = parts;
            }
            entries.push(entry);
        }
        const first = entries[0]?.offset ?? sub.end;
        const head = field(
            'Subsection',
            sub.at,
            sub.end - sub.at,
            sub.count ? `objects ${sub.start.toLocaleString('en-US')} to ${(sub.start + sub.count - 1).toLocaleString('en-US')}` : 'no objects',
            'Entries for a run of object numbers, after the first number and how many there are.',
            'Cross-Reference Subsection'
        );
        head.children = [
            field(
                'First object and count',
                sub.at,
                first - sub.at,
                `from object ${sub.start.toLocaleString('en-US')}, ${sub.count.toLocaleString('en-US')} ${sub.count === 1 ? 'entry' : 'entries'}`,
                'The number of the first object, then how many entries follow.',
                undefined,
                `${sub.start} ${sub.count}`
            ),
            ...entries,
        ];
        const last = entries.at(-1);
        if (last && sub.count > MOST_DETAILED)
            head.children.push(field('More entries', last.offset + last.length, sub.end - last.offset - last.length, `${(sub.count - MOST_DETAILED).toLocaleString('en-US')} more`));
        children.push(head);
    }
    table.children = children;
    return { table, trailer };
}

/** The keyword trailer and the trailer's dictionary, from `at`. */
function trailerParts(at: number, dict: Dict, ctx: FieldContext): Field[] {
    const out: Field[] = [];
    const dictAt = dict.at >= 0 ? dict.at : at;
    if (dictAt > at) out.push(field('Start of the trailer', at, dictAt - at, undefined, 'The keyword trailer, then the trailer’s dictionary.', 'trailer'));
    if (dict.at >= 0) {
        const d = field('Trailer dictionary', dict.at, dict.end - dict.at, words(dict, { name: '', note: '', leads: 'Trailer' }, ctx), DICTS.Trailer.note, '<< >>');
        d.children = dictChildren(dict, 'Trailer', false, 0, ctx);
        out.push(d);
    }
    return out;
}

const pieceStart = (p: Piece) => (p.kind === 'object' ? p.object.at : p.kind === 'xref' ? p.section.at : p.at);
const pieceEnd = (p: Piece) => (p.kind === 'object' ? p.object.end : p.kind === 'xref' ? p.section.end : p.end);

/**
 * The fields for every piece of the file, laid out as section 7.5.1 has it: a header, a body of objects, a
 * cross-reference table, and a trailer. Each update (section 7.5.6) adds a body, a cross-reference section and a
 * trailer of its own, so an updated file has those for each revision.
 */
export function fileFields(ctx: FieldContext): Field[] {
    const { file, revisionOf, revisions } = ctx;
    const data = file.data;
    const out: Field[] = [];
    if (file.headerAt > 0) out.push(field('Before the header', 0, file.headerAt, bytesLabel(file.headerAt), 'Not part of the PDF: something put in front of it. Under Contents.'));
    const headerEnd = file.binaryMark?.end ?? file.headerEnd;
    const header = field(
        'Header',
        file.headerAt,
        headerEnd - file.headerAt,
        `PDF ${file.version}`,
        'The first line says which version of PDF the file follows; a line of binary characters often follows it (section 7.5.2).',
        'File Header'
    );
    header.children = [
        field(
            'Version',
            file.headerAt,
            file.headerEnd - file.headerAt,
            `PDF ${file.version}`,
            'The header line: %PDF- and the version of PDF the file follows.',
            'Header Line',
            `%PDF-${file.version}`
        ),
    ];
    if (file.binaryMark)
        header.children.push(
            field(
                'Binary marker',
                file.binaryMark.at,
                file.binaryMark.end - file.binaryMark.at,
                undefined,
                'A comment line of at least four characters of 128 or more, saying the file holds binary data, so programs that move files treat it as binary and leave its bytes alone (section 7.5.2).',
                'Binary Marker',
                written(data, file.binaryMark.at, file.binaryMark.end)
            )
        );
    out.push(header);

    let detailed = 0;
    const budget = { parts: MOST_ENTRY_PARTS };
    const pieceField = (piece: Piece): Field => {
        const rich = detailed++ < MOST_DETAILED;
        switch (piece.kind) {
            case 'object':
                return objectField(piece.object, rich, ctx);
            case 'xref':
                return tableField(piece.section, rich, ctx, budget).table;
            case 'trailer':
                return field('Trailer', piece.at, piece.end - piece.at, undefined, undefined, 'trailer');
            case 'startxref':
                return field(
                    'Where the cross-reference is',
                    piece.at,
                    piece.end - piece.at,
                    `byte ${piece.offset.toLocaleString('en-US')}`,
                    'The keyword startxref, then where the newest cross-reference section starts: a reader starts here, at the end of the file, and goes there.',
                    'startxref',
                    piece.offset
                );
            case 'eof':
                return field('End of file marker', piece.at, piece.end - piece.at, undefined, 'The last line of the file: %%EOF. An updated file has one for each revision.', '%%EOF');
            case 'comment':
                return field('Comment', piece.at, piece.end - piece.at, JSON.stringify(piece.text.slice(0, 80)), 'A comment: from % to the end of the line. Readers skip it.', '%');
            case 'junk':
                return field(
                    'Not part of any object',
                    piece.at,
                    piece.end - piece.at,
                    bytesLabel(piece.end - piece.at),
                    'Bytes no reader reads: neither an object nor a table. Data can be hidden like this.'
                );
        }
    };

    /** A body: its objects, in groups when there are very many. */
    const bodyField = (pieces: Piece[]): Field => {
        const at = pieceStart(pieces[0]);
        const end = pieceEnd(pieces.at(-1)!);
        const objects = pieces.filter((p) => p.kind === 'object').length;
        const body = field(
            'Body',
            at,
            end - at,
            `${objects.toLocaleString('en-US')} ${objects === 1 ? 'object' : 'objects'}`,
            'The objects that make up the document, one after another. Each has a number, and the cross-reference table says where each starts (section 7.5.3).',
            'File Body'
        );
        if (pieces.length <= GROUP * 2) body.children = pieces.map(pieceField);
        else {
            body.children = [];
            for (let i = 0; i < pieces.length; i += GROUP) {
                const chunk = pieces.slice(i, i + GROUP);
                const from = pieceStart(chunk[0]);
                const to = pieceEnd(chunk.at(-1)!);
                const g = field(`Pieces ${(i + 1).toLocaleString('en-US')} to ${(i + chunk.length).toLocaleString('en-US')}`, from, to - from, bytesLabel(to - from));
                g.children = chunk.map(pieceField);
                body.children.push(g);
            }
        }
        return body;
    };

    /** A file trailer: the keyword trailer and its dictionary (unless a cross-reference stream does their work), startxref and %%EOF. */
    const trailerField = (parts: Field[], dict: Dict | null): Field => {
        const at = parts[0].offset;
        const last = parts.at(-1)!;
        const where = parts.find((f) => f.term === 'startxref');
        const t = field(
            'Trailer',
            at,
            last.offset + last.length - at,
            where ? `cross-reference at ${where.value}` : dict ? words(dict, { name: '', note: '', leads: 'Trailer' }, ctx) : undefined,
            dict
                ? 'Where a reader starts, at the end of the file: startxref says where the cross-reference is, and the trailer’s dictionary where the catalog and the document information are (section 7.5.5).'
                : 'Where a reader starts, at the end of the file: startxref says where the cross-reference is. With a cross-reference stream (PDF 1.5), the stream’s dictionary does the trailer dictionary’s work, so only startxref and %%EOF are here (sections 7.5.5 and 7.5.8).',
            'File Trailer'
        );
        t.children = parts;
        return t;
    };

    /** A run of pieces as the parts of a file: bodies, cross-reference tables and streams, and trailers. */
    const layout = (pieces: Piece[]): Field[] => {
        const fields: Field[] = [];
        let body: Piece[] = [];
        let trailer: { parts: Field[]; dict: Dict | null } | null = null;
        const closeBody = () => {
            if (body.length) fields.push(bodyField(body));
            body = [];
        };
        const closeTrailer = () => {
            if (trailer?.parts.length) fields.push(trailerField(trailer.parts, trailer.dict));
            trailer = null;
        };
        for (const piece of pieces) {
            switch (piece.kind) {
                case 'object':
                    // A cross-reference stream is an object too (section 7.5.8), so it's in the body with the rest.
                    closeTrailer();
                    body.push(piece);
                    break;
                case 'comment':
                case 'junk':
                    if (body.length) body.push(piece);
                    else if (trailer) trailer.parts.push(pieceField(piece));
                    else fields.push(pieceField(piece));
                    break;
                case 'xref': {
                    closeTrailer();
                    closeBody();
                    const rich = detailed++ < MOST_DETAILED;
                    const { table, trailer: parts } = tableField(piece.section, rich, ctx, budget);
                    fields.push(table);
                    if (piece.section.trailerAt !== undefined) trailer = { parts, dict: piece.section.trailer };
                    break;
                }
                case 'trailer':
                    closeTrailer();
                    closeBody();
                    trailer = { parts: trailerParts(piece.at, piece.dict, ctx), dict: piece.dict };
                    break;
                case 'startxref':
                case 'eof':
                    closeBody();
                    trailer ??= { parts: [], dict: null };
                    trailer.parts.push(pieceField(piece));
                    if (piece.kind === 'eof') closeTrailer();
                    break;
            }
        }
        closeBody();
        closeTrailer();
        return fields;
    };

    if (revisions <= 1) return [...out, ...layout(file.pieces)];
    // An updated file is laid out as section 7.5.6's figure 3 has it: the original body, cross-reference section and
    // trailer, then a body, cross-reference section and trailer for each update, one after another.
    const UPDATED: Record<string, (k: number) => [string, string, string]> = {
        'File Body': (k) =>
            k === 0
                ? ['Original body', 'Original Body', 'The objects of the file as first saved (sections 7.5.3 and 7.5.6).']
                : [
                      `Body, update ${k}`,
                      `Body Update ${k}`,
                      `The objects update ${k} added or changed, appended to the file: an object with a number already used replaces the one before (section 7.5.6).`,
                  ],
        'Cross-Reference Table': (k) =>
            k === 0
                ? ['Original cross-reference section', 'Original Cross-Reference Section', 'Where each object of the file as first saved starts (sections 7.5.4 and 7.5.6).']
                : [
                      `Cross-reference section, update ${k}`,
                      `Cross-Reference Section ${k}`,
                      `Where each object update ${k} added or changed starts; the objects it doesn’t list are found through the section before (section 7.5.6).`,
                  ],
        'File Trailer': (k) =>
            k === 0
                ? ['Original trailer', 'Original Trailer', 'The trailer of the file as first saved (sections 7.5.5 and 7.5.6).']
                : [
                      `Updated trailer ${k}`,
                      `Updated Trailer ${k}`,
                      `Update ${k}’s trailer: it has the whole trailer dictionary again, with /Prev saying where the cross-reference section before starts (section 7.5.6).`,
                  ],
    };
    for (let k = 0; k < revisions; k++) {
        const pieces = file.pieces.filter((p) => Math.min(revisionOf(pieceStart(p)), revisions - 1) === k);
        for (const f of layout(pieces)) {
            const renamed = f.term ? UPDATED[f.term]?.(k) : undefined;
            if (renamed) [f.name, f.term, f.note] = renamed;
            out.push(f);
        }
    }
    return out;
}
