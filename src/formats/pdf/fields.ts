import { bytesLabel, field } from '../../core/bytes';
import type { Field } from '../../core/types';
import { kindOf } from './document';
import type { IndirectObject, PdfFile, Piece, XrefSection } from './file';
import { ARRAY_SPANS, Dict, Stream, show, type Value } from './syntax';

/**
 * The structure tree: every byte of the file, as what it is. Objects show each key of their dictionaries, and what
 * the common ones mean; cross-reference tables show each subsection and entry. Huge files are grouped, so the tree
 * stays usable.
 */

/** What the keys a person meets most often mean (ISO 32000-1's tables for each kind of dictionary). */
const KEYS: Record<string, string> = {
    Type: 'What kind of object this is.',
    Subtype: 'Which kind, within its type.',
    Length: 'How many bytes of data the stream has, as stored.',
    Filter: 'How the stream’s data is encoded (compressed, or a picture format), in order.',
    DecodeParms: 'Settings for each filter.',
    DL: 'How long the data is once decoded.',
    Root: 'The document’s catalog: where reading it starts.',
    Info: 'The document information: title, author, dates.',
    ID: 'Two identifiers for the file: one from when it was made, one changed with each save.',
    Size: 'One more than the highest object number: how many entries the cross-reference table has.',
    Prev: 'Where the cross-reference section before this one is: the file was updated.',
    Encrypt: 'How the file is encrypted.',
    XRefStm: 'A cross-reference stream for readers of PDF 1.5 and later, in a file that has a table for older readers too.',
    Pages: 'The page tree’s root.',
    Kids: 'The page tree nodes or pages below this one.',
    Parent: 'The node above this one.',
    Count: 'How many pages are below this node.',
    MediaBox: 'The page’s size, in points (1/72 inch): left, bottom, right, top.',
    CropBox: 'What of the page is shown.',
    Rotate: 'How far the page is turned, in degrees.',
    Resources: 'The fonts, pictures and other things the page draws with.',
    Contents: 'What the page draws: its content stream or streams.',
    Font: 'The fonts, by the names the content uses.',
    XObject: 'Pictures and forms, by the names the content uses.',
    BaseFont: 'The font’s PostScript name.',
    Encoding: 'How the font’s codes map to its glyphs.',
    ToUnicode: 'What text each of the font’s codes is.',
    FontDescriptor: 'The font’s metrics and flags, and the font itself when it’s embedded.',
    FontFile: 'The embedded font: a Type 1 font.',
    FontFile2: 'The embedded font: a TrueType font.',
    FontFile3: 'The embedded font: CFF or OpenType.',
    Widths: 'How wide each glyph is, in thousandths of the size.',
    Width: 'Its width, in pixels.',
    Height: 'Its height, in pixels.',
    BitsPerComponent: 'Bits for each color component of a pixel.',
    ColorSpace: 'What its colors are in.',
    OpenAction: 'What happens when the document opens: a page to show, or an action to run.',
    AA: 'Actions run on events (opening, closing, clicking, typing).',
    A: 'The action run when it’s clicked.',
    S: 'What kind of action this is.',
    JS: 'The JavaScript this action runs.',
    JavaScript: 'Scripts, by name, run when the document opens.',
    Names: 'Named things: destinations, scripts, attached files.',
    EmbeddedFiles: 'Files attached to the document, by name.',
    EF: 'The attached file itself.',
    F: 'A file: its name, or (for a launch action) the program.',
    UF: 'A file’s name, in Unicode.',
    URI: 'A web address.',
    Launch: 'Starts a program or opens a file.',
    AcroForm: 'The document’s form.',
    Fields: 'The form’s fields.',
    XFA: 'An XFA form: XML that Acrobat draws instead of the pages.',
    Annots: 'The page’s annotations: links, notes, form fields.',
    Rect: 'Where it is on the page.',
    Dest: 'Where it goes in the document.',
    Outlines: 'The bookmarks.',
    Metadata: 'The document’s XMP metadata.',
    Linearized: 'The file is laid out for showing its first page before the rest arrives.',
    N: 'How many objects are in the stream (or, for an ICC profile, its color components).',
    First: 'Where the first object starts, after the table of numbers.',
    W: 'How many bytes each field of a cross-reference entry takes.',
    Index: 'The object numbers the entries are for: first and count, for each range.',
    V: 'The version of the encryption algorithm, or a form field’s value.',
    R: 'The revision of the security handler.',
    O: 'A hash of the owner’s password.',
    U: 'A hash of the user’s password.',
    P: 'What the user may do (print, copy, change), one bit each.',
    ByteRange: 'Which bytes the signature covers: start and length, twice, around the signature itself.',
    Producer: 'The program that made the PDF.',
    Creator: 'The program the document was written in.',
    CreationDate: 'When it was made.',
    ModDate: 'When it was last changed.',
    Title: 'Its title.',
    Author: 'Who wrote it.',
};

const MOST_DETAILED = 4000;
const GROUP = 1000;
const MAX_ENTRY_DEPTH = 5;
const MAX_ENTRIES = 200;

/** The fields for a value's place in the file: a dictionary's entries, an array's items with dictionaries in them. */
function valueChildren(v: Value, depth: number): Field[] | undefined {
    if (depth > MAX_ENTRY_DEPTH) return undefined;
    const d = v instanceof Stream ? v.dict : v instanceof Dict ? v : null;
    if (d && d.at >= 0) {
        const out: Field[] = [];
        for (const e of d.entries.slice(0, MAX_ENTRIES)) {
            const name = e.escaped ? `${e.escaped} (/${e.key})` : `/${e.key}`;
            const f = field(name, e.at, e.end - e.at, show(e.value), e.escaped ? `Written with escapes: it’s /${e.key}. ${KEYS[e.key] ?? ''}`.trim() : KEYS[e.key]);
            const kids = valueChildren(e.value, depth + 1);
            if (kids?.length) f.children = kids;
            out.push(f);
        }
        if (d.entries.length > MAX_ENTRIES) {
            const from = d.entries[MAX_ENTRIES].at;
            out.push(field('More entries', from, d.entries.at(-1)!.end - from, `${(d.entries.length - MAX_ENTRIES).toLocaleString('en-US')} more`));
        }
        if (d.repeated.length) out.push(field('Keys given twice', d.at, 0, d.repeated.map((k) => `/${k}`).join(', '), 'Readers differ on which value counts: the first is shown.'));
        return out;
    }
    if (Array.isArray(v)) {
        const spans = ARRAY_SPANS.get(v);
        if (!spans || !v.some((x) => x instanceof Dict)) return undefined;
        return v.slice(0, MAX_ENTRIES).flatMap((x, i) => {
            const [at, end] = spans[i];
            if (at < 0) return [];
            const f = field(`[${i}]`, at, end - at, show(x));
            const kids = valueChildren(x, depth + 1);
            if (kids?.length) f.children = kids;
            return [f];
        });
    }
    return undefined;
}

function objectField(file: PdfFile, o: IndirectObject, detailed: boolean, revision: string, about: (o: IndirectObject) => string): Field {
    const kind = kindOf(o.value);
    const f = field(`Object ${o.num} ${o.gen}`, o.at, o.end - o.at, about(o) || kind, revision);
    if (!detailed) return f;
    const children: Field[] = [field('Header', o.at, o.valueAt - o.at, `${o.num} ${o.gen} obj`, 'Its number and generation: other objects refer to it as “' + `${o.num} ${o.gen} R`.trim() + '”.')];
    if (o.value instanceof Stream && o.stream) {
        const s = o.stream;
        const d = o.value.dict;
        const dict = field('Dictionary', o.valueAt, s.keywordAt - o.valueAt, show(d));
        dict.children = valueChildren(d, 0);
        const filters = file.resolver.filters(d).map((x) => x.name);
        children.push(dict, field('stream', s.keywordAt, s.dataAt - s.keywordAt, undefined, 'The data follows, after an end of line.'));
        if (s.dataEnd > s.dataAt)
            children.push(
                field(
                    'Data',
                    s.dataAt,
                    s.dataEnd - s.dataAt,
                    `${bytesLabel(s.dataEnd - s.dataAt)}${filters.length ? `, ${filters.join(', ')}` : ''}`,
                    s.problem ? `Where it ends: ${s.problem}.` : undefined
                )
            );
        if (s.endstreamEnd > s.dataEnd) children.push(field('endstream', s.dataEnd, s.endstreamEnd - s.dataEnd));
    } else if (o.valueEnd > o.valueAt) {
        const value = field(o.value instanceof Dict ? 'Dictionary' : 'Value', o.valueAt, o.valueEnd - o.valueAt, show(o.value));
        value.children = valueChildren(o.value, 0);
        children.push(value);
    }
    if (o.end > o.valueEnd)
        children.push(field(o.endobj ? 'endobj' : 'After it', o.valueEnd, o.end - o.valueEnd, undefined, o.endobj ? undefined : 'No “endobj” here: what follows is the next thing.'));
    f.children = children;
    return f;
}

function tableField(section: XrefSection, detailed: boolean): Field {
    const f = field(
        'Cross-reference table',
        section.at,
        section.end - section.at,
        `${section.entries.size.toLocaleString('en-US')} entries`,
        'Where each object starts: 10 digits of offset, 5 of generation, and n (in use) or f (free).'
    );
    if (!detailed) return f;
    const children: Field[] = [field('xref', section.at, 4)];
    for (const sub of section.subsections) {
        const entries: Field[] = [];
        for (let k = 0; k < sub.count && k < MOST_DETAILED; k++) {
            const e = section.entries.get(sub.start + k);
            if (!e || e.at < 0) continue;
            entries.push(
                field(`Object ${sub.start + k}`, e.at, e.length, e.type === 1 ? `at ${e.offset.toLocaleString('en-US')}, generation ${e.gen}` : `free (next free: ${e.offset}, generation ${e.gen})`)
            );
        }
        const first = entries[0]?.offset ?? sub.end;
        const head = field('Subsection', sub.at, sub.end - sub.at, `objects ${sub.start.toLocaleString('en-US')} to ${(sub.start + sub.count - 1).toLocaleString('en-US')}`);
        head.children = [field('First and count', sub.at, first - sub.at, `${sub.start} ${sub.count}`), ...entries];
        const last = entries.at(-1);
        if (last && sub.count > MOST_DETAILED)
            head.children.push(field('More entries', last.offset + last.length, sub.end - last.offset - last.length, `${(sub.count - MOST_DETAILED).toLocaleString('en-US')} more`));
        children.push(head);
    }
    if (section.trailerAt !== undefined && section.trailerEnd !== undefined) {
        const t = field('Trailer', section.trailerAt, section.end - section.trailerAt, show(section.trailer), 'Where a reader finds the catalog, the document information, and the section before.');
        t.children = [field('trailer', section.trailerAt, 7), ...(valueChildren(section.trailer, 0) ?? [])];
        children.push(t);
    }
    f.children = children;
    return f;
}

/** The fields for every piece of the file, by revision when it was updated. */
export function fileFields(file: PdfFile, revisionOf: (at: number) => number, revisions: number, about: (o: IndirectObject) => string): Field[] {
    const out: Field[] = [];
    if (file.headerAt > 0) out.push(field('Before the header', 0, file.headerAt, bytesLabel(file.headerAt), 'Not part of the PDF: something put in front of it. Under Contents.'));
    out.push(field('Header', file.headerAt, file.headerEnd - file.headerAt, `%PDF-${file.version}`, 'The PDF version it follows.'));
    if (file.binaryMark)
        out.push(field('Binary marker', file.binaryMark.at, file.binaryMark.end - file.binaryMark.at, undefined, 'A comment of bytes over 127, so programs moving the file treat it as binary.'));
    let detailed = 0;
    const label = (k: number) => (revisions <= 1 ? '' : k === 0 ? 'Original' : `Update ${k}`);
    const pieceField = (piece: Piece): Field => {
        const rich = detailed++ < MOST_DETAILED;
        switch (piece.kind) {
            case 'object':
                return objectField(file, piece.object, rich, label(revisionOf(piece.object.at)), about);
            case 'xref':
                return tableField(piece.section, rich);
            case 'trailer': {
                const t = field('Trailer', piece.at, piece.end - piece.at, show(piece.dict), 'A trailer with no cross-reference table before it.');
                t.children = valueChildren(piece.dict, 0);
                return t;
            }
            case 'startxref':
                return field('startxref', piece.at, piece.end - piece.at, piece.offset, 'Where the newest cross-reference section is.');
            case 'eof':
                return field('%%EOF', piece.at, piece.end - piece.at, undefined, 'The end of a revision.');
            case 'comment':
                return field('Comment', piece.at, piece.end - piece.at, JSON.stringify(piece.text.slice(0, 80)));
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
    const group = (pieces: Piece[]): Field[] => {
        if (pieces.length <= GROUP * 2) return pieces.map(pieceField);
        const groups: Field[] = [];
        for (let i = 0; i < pieces.length; i += GROUP) {
            const chunk = pieces.slice(i, i + GROUP);
            const at = chunk[0].kind === 'object' ? chunk[0].object.at : chunk[0].kind === 'xref' ? chunk[0].section.at : chunk[0].at;
            const lastPiece = chunk.at(-1)!;
            const end = lastPiece.kind === 'object' ? lastPiece.object.end : lastPiece.kind === 'xref' ? lastPiece.section.end : lastPiece.end;
            const g = field(`Pieces ${(i + 1).toLocaleString('en-US')} to ${(i + chunk.length).toLocaleString('en-US')}`, at, end - at, bytesLabel(end - at));
            g.children = chunk.map(pieceField);
            groups.push(g);
        }
        return groups;
    };
    if (revisions <= 1) return [...out, ...group(file.pieces)];
    const start = (p: Piece) => (p.kind === 'object' ? p.object.at : p.kind === 'xref' ? p.section.at : p.at);
    const finish = (p: Piece) => (p.kind === 'object' ? p.object.end : p.kind === 'xref' ? p.section.end : p.end);
    for (let k = 0; k < revisions; k++) {
        const pieces = file.pieces.filter((p) => Math.min(revisionOf(start(p)), revisions - 1) === k);
        if (!pieces.length) continue;
        const at = start(pieces[0]);
        const end = finish(pieces.at(-1)!);
        const objects = pieces.filter((p) => p.kind === 'object').length;
        const f = field(
            k === 0 ? 'Original' : `Update ${k}`,
            at,
            end - at,
            `${objects.toLocaleString('en-US')} ${objects === 1 ? 'object' : 'objects'}`,
            k === 0 ? 'The file as first saved.' : 'Saved after: objects added or changed, and a cross-reference section for them.'
        );
        f.children = group(pieces);
        out.push(f);
    }
    return out;
}
