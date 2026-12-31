import { MAX_BYTES } from '../../core/limits';
import { decodeStream, type Decoded, type FilterSpec } from './filters';
import { Dict, Lexer, Name, PdfSyntaxError, Ref, Str, Stream, WHITE, indexOf, lastIndexOf, newNotes, type SyntaxNotes, type Value } from './syntax';

/**
 * A PDF file's layout (ISO 32000-1 section 7.5): a header ("%PDF-1.7"), a body of indirect objects, a cross-reference
 * table saying where each object starts, and a trailer pointing to the document's catalog. Each incremental update
 * (section 7.5.6) appends objects, a cross-reference section for them, and a trailer whose /Prev points back to the
 * one before; "startxref" and "%%EOF" end each. Since PDF 1.5 a cross-reference section can be a stream (an XRef
 * stream), and objects can be packed into object streams (ObjStm), compressed together where a scanner reading the
 * bytes can't see them.
 *
 * A reader goes by the cross-reference table; when it's broken, most rebuild it by scanning the file for objects. Here
 * both are done, so where they disagree is said: an object the table doesn't list, an offset that points at nothing,
 * an object defined twice in one revision. Readers that do one or the other show different documents.
 */

export interface StreamPlace {
    /** The "stream" keyword, the data, and the end of "endstream". */
    keywordAt: number;
    dataAt: number;
    dataEnd: number;
    endstreamAt: number;
    endstreamEnd: number;
    /** What /Length said, when it said a number (directly or through a reference). */
    length: number | null;
    /** What's wrong with where it ends, in words. */
    problem?: string;
    /** Where "endstream" is inside its data, when it's there: readers that look for it stop there. */
    inner?: number;
}

export interface IndirectObject {
    num: number;
    gen: number;
    value: Value;
    /** Where "12 0 obj" starts, where the value starts and ends, and where the object ends (its "endobj", and the whitespace after). */
    at: number;
    valueAt: number;
    valueEnd: number;
    end: number;
    endobj: boolean;
    stream?: StreamPlace;
    /** For an object from an object stream: which, and its place in it. */
    from?: { stream: number; index: number };
}

export interface XrefEntry {
    /** 0 free, 1 in the file at `offset`, 2 in object stream `offset` at `index`. */
    type: number;
    offset: number;
    gen: number;
    index: number;
    /** Where the entry is in the file (-1 in an XRef stream's decoded data), and its length. */
    at: number;
    length: number;
}

export interface XrefSection {
    kind: 'table' | 'stream';
    at: number;
    end: number;
    entries: Map<number, XrefEntry>;
    subsections: { start: number; count: number; at: number; end: number }[];
    trailer: Dict;
    /** For a table: where "trailer" and its dictionary are. */
    trailerAt?: number;
    trailerEnd?: number;
    /** Entries not 20 bytes long, as the spec has them. */
    oddEntries: number;
    /** The stream's object, for an XRef stream. */
    object?: IndirectObject;
}

/** Something found in the body: an object, a cross-reference section, startxref, an end marker, or bytes that are none. */
export type Piece =
    | { kind: 'object'; object: IndirectObject }
    | { kind: 'xref'; section: XrefSection }
    | { kind: 'trailer'; dict: Dict; at: number; end: number }
    | { kind: 'startxref'; at: number; end: number; offset: number }
    | { kind: 'eof'; at: number; end: number }
    | { kind: 'comment'; at: number; end: number; text: string }
    | { kind: 'junk'; at: number; end: number; problem?: string };

export interface PdfFile {
    data: Uint8Array;
    /** Where "%PDF-" is, and the version it gives. */
    headerAt: number;
    headerEnd: number;
    version: string;
    /** The comment of high bytes on the second line, which tells transfer programs it's binary. */
    binaryMark: { at: number; end: number } | null;
    pieces: Piece[];
    /** Every object in the file, in order; a number can be there more than once. */
    objects: IndirectObject[];
    /** The cross-reference sections, newest first, as the chain from the last startxref reaches them. */
    chain: XrefSection[];
    /** The trailer readers use: the newest one's, with what only older ones have filled in. */
    trailer: Dict;
    /** Where the end markers are; each ends a revision. */
    eofs: number[];
    /** The table couldn't be followed: objects come from scanning the file, as readers that rebuild it do. */
    rebuilt: boolean;
    notes: SyntaxNotes;
    warnings: string[];
    /** Object streams read, by their object number: what's in them. */
    objectStreams: Map<number, { objects: IndirectObject[]; problem?: string; decoded?: Uint8Array }>;
    resolver: Resolver;
}

const n = (v: number) => v.toLocaleString('en-US');
const isDigit = (c: number) => c >= 0x30 && c <= 0x39;
/** Cross-reference sections followed, at most: each is in the file only once, but a crafted file can have many. */
const MAX_SECTIONS = 4096;
/** All of one file's streams, decoded. */
const MAX_DECODED = MAX_BYTES;

/** "12 0 obj" at `at`: its number, generation, and where the value starts; or null. */
function objectHeader(data: Uint8Array, at: number): { num: number; gen: number; next: number } | null {
    let p = at;
    let num = 0;
    const start = p;
    while (p < data.length && isDigit(data[p])) num = num * 10 + data[p++] - 0x30;
    if (p === start || p - start > 10 || p >= data.length || !WHITE[data[p]]) return null;
    while (p < data.length && WHITE[data[p]]) p++;
    const genAt = p;
    let gen = 0;
    while (p < data.length && isDigit(data[p])) gen = gen * 10 + data[p++] - 0x30;
    if (p === genAt || p - genAt > 5) return null;
    while (p < data.length && WHITE[data[p]]) p++;
    if (data[p] !== 0x6f || data[p + 1] !== 0x62 || data[p + 2] !== 0x6a) return null;
    p += 3;
    if (p < data.length && !WHITE[data[p]] && !'<[/(%'.includes(String.fromCharCode(data[p]))) return null;
    return { num, gen, next: p };
}

/** Where the next thing a reader could resync on is, from `from`: an object, xref, trailer, startxref or %%EOF. */
function nextLandmark(data: Uint8Array, from: number): number {
    for (let i = from; i < data.length; i++) {
        const c = data[i];
        const startOfToken = i === 0 || WHITE[data[i - 1]] || data[i - 1] === 0x3e;
        if (!startOfToken) continue;
        if (isDigit(c) && objectHeader(data, i)) return i;
        if (c === 0x78 && word(data, i, 'xref')) return i;
        if (c === 0x74 && word(data, i, 'trailer')) return i;
        if (c === 0x73 && word(data, i, 'startxref')) return i;
        if (c === 0x25 && word(data, i, '%%EOF')) return i;
    }
    return data.length;
}

function word(data: Uint8Array, at: number, w: string): boolean {
    for (let k = 0; k < w.length; k++) if (data[at + k] !== w.charCodeAt(k)) return false;
    const after = data[at + w.length];
    return after === undefined || WHITE[after] === 1 || '<[/(%'.includes(String.fromCharCode(after));
}

const skipWhite = (data: Uint8Array, p: number) => {
    while (p < data.length && WHITE[data[p]]) p++;
    return p;
};

/** Finds and resolves objects as a reader does: by the cross-reference table, then by what scanning the file found. */
export class Resolver {
    private resolving = new Set<number>();
    /** Objects a reader going by the table can't find where it says, each said once. */
    readonly misplaced = new Set<number>();
    /** Objects found only by scanning the file. */
    readonly unlisted = new Set<number>();
    /** Makes a stream's string and stream decryption work: set once the security handler is known. */
    decryptString?: (s: Str, num: number, gen: number) => void;
    decryptStream?: (raw: Uint8Array, num: number, gen: number, stream: Stream, filters: FilterSpec[]) => { data: Uint8Array; filters: FilterSpec[] } | null;
    /** Whether a stream is encrypted with no key to decrypt it: set when no password opened the file. */
    sealed?: (stream: Stream) => boolean;
    /** An object stream is, so there are objects that can't be read. */
    sealedObjects = false;

    constructor(
        readonly file: PdfFile,
        /** Each number's newest entry. */
        readonly xref: Map<number, XrefEntry>,
        /** Each number's last definition in the file, and every definition by place. */
        readonly scanned: Map<number, IndirectObject>,
        readonly byOffset: Map<number, IndirectObject>
    ) {}

    /** The object a number refers to, as a reader would find it, or undefined when there's none. */
    object(num: number, gen?: number): IndirectObject | undefined {
        const entry = this.xref.get(num);
        if (entry && !this.file.rebuilt) {
            if (entry.type === 1) {
                const found = this.byOffset.get(entry.offset) ?? this.byOffset.get(entry.offset + this.file.headerAt);
                if (found && found.num === num) return found;
                this.misplaced.add(num);
            } else if (entry.type === 2) {
                const inside = this.fromObjectStream(entry.offset, entry.index, num);
                if (inside) return inside;
                this.misplaced.add(num);
            } else if (entry.type === 0) {
                // Free: a reader goes by the table, and finds nothing.
                return undefined;
            }
        } else if (!entry && !this.file.rebuilt && this.scanned.has(num)) this.unlisted.add(num);
        // What a reader that rebuilds the table finds: the last definition in the file.
        void gen;
        return this.scanned.get(num);
    }

    /** A value with any reference followed (and the reference after that), or null for one to nothing. */
    get(v: Value | undefined): Value | undefined {
        for (let hops = 0; v instanceof Ref && hops < 32; hops++) {
            if (this.resolving.has(v.num)) return null;
            v = this.object(v.num, v.gen)?.value ?? null;
        }
        return v instanceof Ref ? null : v;
    }

    dict(v: Value | undefined): Dict | null {
        const r = this.get(v);
        return r instanceof Dict ? r : r instanceof Stream ? r.dict : null;
    }

    array(v: Value | undefined): Value[] {
        const r = this.get(v);
        return Array.isArray(r) ? r : [];
    }

    number(v: Value | undefined): number | null {
        const r = this.get(v);
        return typeof r === 'number' ? r : null;
    }

    stream(v: Value | undefined): Stream | null {
        const r = this.get(v);
        return r instanceof Stream ? r : null;
    }

    /** A stream's filters and their parameters, as its dictionary lists them. */
    filters(dict: Dict): FilterSpec[] {
        const f = this.get(dict.get('Filter'));
        const p = this.get(dict.get('DecodeParms') ?? dict.get('DP'));
        const names = f instanceof Name ? [f.value] : Array.isArray(f) ? f.map((x) => this.get(x)).map((x) => (x instanceof Name ? x.value : '?')) : [];
        const parms = Array.isArray(p) ? p.map((x) => this.dict(x)) : [this.dict(p)];
        return names.map((name, i) => ({ name, parms: parms[i] ?? null }));
    }

    /** Which object each stream is (only objects in the file itself can be streams), for its key when it's encrypted. */
    readonly owners = new WeakMap<Stream, IndirectObject>();
    private decoded = new WeakMap<Stream, { limit: number; result: Decoded }>();

    /** A stream's data, decrypted and decoded, each step at most `limit` bytes. */
    decode(stream: Stream, limit: number): Decoded {
        const known = this.decoded.get(stream);
        if (known && known.limit >= limit) return known.result;
        let filters = this.filters(stream.dict);
        let raw = stream.raw;
        const owner = this.owners.get(stream);
        if (owner && this.sealed?.(stream)) return { data: raw, applied: [], problem: 'it’s encrypted', sealed: true };
        if (owner && this.decryptStream) {
            const out = this.decryptStream(raw, owner.num, owner.gen, stream, filters);
            if (out) ({ data: raw, filters } = out);
        }
        // What every stream of one file decodes to, in all: past it, a file of many small bombs is stopped.
        const room = MAX_DECODED - this.used;
        const full = `the file’s streams together decode to more than the ${MAX_DECODED.toLocaleString('en-US')} bytes the app reads for one file, so this one isn’t decoded`;
        if (room <= 0) {
            this.exhausted = true;
            return { data: new Uint8Array(0), applied: [], problem: full };
        }
        const result = decodeStream(raw, filters, Math.min(limit, room));
        if (result.applied.length) this.used += result.data.length;
        // Past its own limit, a stream is a bomb; past what's left of the file's, the file is only big.
        if (result.tooBig && room < limit) {
            this.exhausted = true;
            result.problem = full;
        } else if (result.tooBig) this.overBudget = true;
        this.decoded.set(stream, { limit, result });
        return result;
    }
    private used = 0;
    /** A stream decoded to more than any stream is allowed: a decompression bomb. */
    overBudget = false;
    /** The file's streams together decoded to all a file may: the rest aren't decoded. */
    exhausted = false;

    /** Object `index` of object stream `num` (section 7.5.7). */
    fromObjectStream(num: number, index: number, want: number): IndirectObject | undefined {
        const read = this.readObjectStream(num);
        const found = read.objects[index];
        return found && found.num === want ? found : read.objects.find((o) => o.num === want);
    }

    readObjectStream(num: number): { objects: IndirectObject[]; problem?: string; decoded?: Uint8Array } {
        const known = this.file.objectStreams.get(num);
        if (known) return known;
        const result: { objects: IndirectObject[]; problem?: string; decoded?: Uint8Array } = { objects: [] };
        this.file.objectStreams.set(num, result);
        // An object stream can't be in an object stream (section 7.5.7): it's looked for in the file itself.
        const entry = this.xref.get(num);
        const holder = (entry?.type === 1 ? this.byOffset.get(entry.offset) : undefined) ?? this.scanned.get(num);
        if (!holder || !(holder.value instanceof Stream)) {
            result.problem = `object stream ${num} isn’t in the file`;
            return result;
        }
        const stream = holder.value;
        if (stream.dict.name('Type') !== 'ObjStm') {
            result.problem = `object ${num}, which objects are said to be in, isn’t an object stream`;
            return result;
        }
        this.resolving.add(num);
        try {
            const decoded = this.decode(stream, 1 << 28);
            if (decoded.sealed) {
                this.sealedObjects = true;
                return result;
            }
            if (decoded.problem || decoded.image) {
                result.problem = `object stream ${num} can’t be decoded: ${decoded.problem ?? 'it holds a picture'}`;
                return result;
            }
            const data = decoded.data;
            result.decoded = data;
            const count = this.number(stream.dict.get('N')) ?? 0;
            const first = this.number(stream.dict.get('First')) ?? 0;
            // Each object is a pair of numbers (its number and place), at least 4 bytes, before /First, which is in the data.
            if (!Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(first) || first < 0 || count * 4 > Math.min(first, data.length)) {
                result.problem = `object stream ${num} says it holds ${n(count)} objects before byte ${n(first)}, which its ${n(data.length)} bytes can’t`;
                return result;
            }
            if (first > data.length) {
                result.problem = `object stream ${num}’s objects start at ${n(first)}, past its ${n(data.length)} bytes`;
                return result;
            }
            const lexer = new Lexer(data, 0, first, this.file.notes, -1);
            const pairs: [number, number][] = [];
            for (let i = 0; i < count; i++) {
                const a = lexer.next();
                const b = lexer.next();
                if (a.kind !== 'value' || b.kind !== 'value' || typeof a.value !== 'number' || typeof b.value !== 'number') {
                    result.problem = `object stream ${num}’s table ends after ${n(i)} of its ${n(count)} objects`;
                    break;
                }
                pairs.push([a.value, b.value]);
            }
            for (const [i, [objNum, offset]] of pairs.entries()) {
                const at = first + offset;
                const end = i + 1 < pairs.length ? first + pairs[i + 1][1] : data.length;
                if (at < first || at > data.length) {
                    result.problem = `object ${objNum} in object stream ${num} is said to be at ${n(offset)}, outside it`;
                    continue;
                }
                const inner = new Lexer(data, at, data.length, this.file.notes, -1);
                try {
                    const value = inner.value();
                    if (value instanceof Ref || (typeof value === 'object' && value instanceof Stream)) throw new PdfSyntaxError('An object stream can’t hold a stream or a bare reference.', -1);
                    result.objects.push({ num: objNum, gen: 0, value, at: holder.at, valueAt: at, valueEnd: inner.pos, end: Math.max(end, inner.pos), endobj: true, from: { stream: num, index: i } });
                } catch (e) {
                    if (!(e instanceof PdfSyntaxError)) throw e;
                    result.problem = `object ${objNum} in object stream ${num} can’t be read: ${e.message}`;
                }
            }
        } finally {
            this.resolving.delete(num);
        }
        return result;
    }
}

/** Reads a file's layout. Throws when it isn't a PDF at all. */
export function readFile(data: Uint8Array): PdfFile {
    const warnings: string[] = [];
    const notes = newNotes();
    // Acrobat finds the header anywhere in the first 1,024 bytes (Implementation note 13 of the PDF 1.7 reference).
    const headerAt = indexOf(data, '%PDF-', 0, Math.min(data.length, 1024 + 5));
    if (headerAt < 0) throw new Error('This isn’t a PDF: it has no “%PDF-” header in its first 1,024 bytes.');
    let p = headerAt + 5;
    while (p < data.length && data[p] !== 10 && data[p] !== 13) p++;
    const line = String.fromCharCode(...data.subarray(headerAt + 5, Math.min(p, headerAt + 5 + 16)));
    const version = /^\d\.\d+/.exec(line)?.[0];
    if (!version) throw new Error(`This isn’t a PDF: its header gives the version as “${line.trim()}”.`);
    if (headerAt > 0)
        warnings.push(
            `There are ${n(headerAt)} bytes before its “%PDF-” header. Acrobat looks past them, so the file can be read as something else as well (a polyglot): what they are is under Contents.`
        );
    if (!['1.0', '1.1', '1.2', '1.3', '1.4', '1.5', '1.6', '1.7', '2.0'].includes(version)) warnings.push(`Its header gives version ${version}, which isn’t a version of PDF (1.0 to 1.7, and 2.0).`);
    if (data[p] === 13 && data[p + 1] === 10) p += 2;
    else if (p < data.length) p++;
    const headerEnd = p;
    // A comment of four or more bytes over 127, so transfer programs treat it as binary (section 7.5.2).
    let binaryMark: PdfFile['binaryMark'] = null;
    if (data[p] === 0x25 && data[p + 1] >= 0x80) {
        let q = p + 1;
        while (q < data.length && data[q] !== 10 && data[q] !== 13) q++;
        binaryMark = { at: p, end: q };
    }

    const file: PdfFile = {
        data,
        headerAt,
        headerEnd,
        version,
        binaryMark,
        pieces: [],
        objects: [],
        chain: [],
        trailer: new Dict(),
        eofs: [],
        rebuilt: false,
        notes,
        warnings,
        objectStreams: new Map(),
        resolver: undefined as unknown as Resolver,
    };

    // The cross-reference chain, from the last startxref.
    const chain: XrefSection[] = [];
    const lastStart = lastIndexOf(data, 'startxref');
    let chainProblem = '';
    if (lastStart < 0) chainProblem = 'It has no “startxref”, so a reader can’t find its cross-reference table';
    else {
        const lexer = new Lexer(data, lastStart + 9);
        const t = lexer.next();
        if (t.kind !== 'value' || typeof t.value !== 'number') chainProblem = 'Its last “startxref” isn’t followed by an offset';
        else {
            const seen = new Set<number>();
            let at: number | null = t.value;
            let viaPrev = false;
            while (at !== null && chain.length < MAX_SECTIONS) {
                if (seen.has(at)) {
                    warnings.push(`Its cross-reference sections’ /Prev links go round in a loop (back to ${n(at)}): a reader following them would never stop, unless it checks.`);
                    break;
                }
                seen.add(at);
                const section: XrefSection | null = readSection(file, at) ?? readSection(file, at + headerAt);
                if (!section) {
                    chainProblem = viaPrev
                        ? `A cross-reference section’s /Prev points to ${n(at)}, where there isn’t one`
                        : `Its last “startxref” says the cross-reference table is at ${n(at)}, but it isn’t there`;
                    break;
                }
                chain.push(section);
                // A hybrid file's table also points to an XRef stream, for readers of PDF 1.5 (section 7.5.8.4).
                const stm = section.trailer.get('XRefStm');
                if (section.kind === 'table' && typeof stm === 'number' && !seen.has(stm)) {
                    seen.add(stm);
                    const extra = readSection(file, stm);
                    if (extra) chain.push(extra);
                    else warnings.push(`Its trailer’s /XRefStm points to ${n(stm)}, where there’s no cross-reference stream.`);
                }
                const prev: Value | undefined = section.trailer.get('Prev');
                at = typeof prev === 'number' ? prev : null;
                viaPrev = true;
            }
        }
    }
    file.chain = chain;

    // Each number's entry, the newest first.
    const xref = new Map<number, XrefEntry>();
    for (const section of chain) for (const [num, entry] of section.entries) if (!xref.has(num)) xref.set(num, entry);

    // The trailer: the newest, with what only older ones have.
    const trailer = new Dict();
    for (const section of chain)
        for (const e of section.trailer.entries)
            if (!trailer.map.has(e.key) && e.key !== 'Prev' && e.key !== 'XRefStm') {
                trailer.map.set(e.key, e.value);
                trailer.entries.push(e);
            }
    file.trailer = trailer;

    // The body, front to back.
    const scanned = new Map<number, IndirectObject>();
    const byOffset = new Map<number, IndirectObject>();
    const resolver = new Resolver(file, xref, scanned, byOffset);
    file.resolver = resolver;
    // Before the walk, a stream's /Length that's a reference can only be found through the table.
    const lengthOf = (v: Value | undefined): number | null => {
        if (typeof v === 'number') return v;
        if (!(v instanceof Ref)) return null;
        const entry = xref.get(v.num);
        if (entry?.type !== 1) return null;
        const found = byOffset.get(entry.offset) ?? parseObjectAt(file, entry.offset, () => null)?.object;
        return found && typeof found.value === 'number' ? found.value : null;
    };
    walk(file, lengthOf, (o) => {
        file.objects.push(o);
        if (o.value instanceof Stream) resolver.owners.set(o.value, o);
        scanned.set(o.num, o);
        byOffset.set(o.at, o);
    });
    // Sections read from the chain are the same ones the walk found: keep the walk's.
    for (const piece of file.pieces) if (piece.kind === 'xref') piece.section = chain.find((s) => s.at === piece.section.at) ?? piece.section;

    if (chainProblem) {
        file.rebuilt = true;
        warnings.push(`${chainProblem}: its objects are found by scanning the file, as most readers do when the table is broken. Readers that don’t can’t open it.`);
        // The newest trailer found in the file stands in.
        const trailers = file.pieces.filter((x) => x.kind === 'trailer' || x.kind === 'xref');
        const last = trailers.at(-1);
        const found = last?.kind === 'trailer' ? last.dict : last?.kind === 'xref' ? last.section.trailer : null;
        if (found)
            for (const e of found.entries)
                if (!trailer.map.has(e.key)) {
                    trailer.map.set(e.key, e.value);
                    trailer.entries.push(e);
                }
        if (!trailer.has('Root')) {
            const catalog = [...scanned.values()].reverse().find((o) => o.value instanceof Dict && o.value.name('Type') === 'Catalog');
            if (catalog) trailer.map.set('Root', new Ref(catalog.num, catalog.gen));
        }
    }
    if (!file.objects.length && !chain.length) throw new Error('This isn’t a PDF: after its header, there are no objects and no cross-reference table.');
    return file;
}

/** "N G obj" at `at`, read whole, or null if there isn't one. `lengthOf` finds a stream's /Length. */
export function parseObjectAt(file: PdfFile, at: number, lengthOf: (v: Value | undefined) => number | null): { object: IndirectObject; problem?: string } | null {
    const { data } = file;
    if (at < 0 || at >= data.length) return null;
    const header = objectHeader(data, at);
    if (!header) return null;
    const lexer = new Lexer(data, header.next, data.length, file.notes);
    lexer.skip();
    const valueAt = lexer.pos;
    let value: Value;
    try {
        value = lexer.value();
    } catch (e) {
        if (!(e instanceof PdfSyntaxError)) throw e;
        return {
            object: { num: header.num, gen: header.gen, value: null, at, valueAt, valueEnd: valueAt, end: valueAt, endobj: false },
            problem: `object ${header.num} (at ${n(at)}) can’t be read: ${e.message}`,
        };
    }
    const valueEnd = lexer.pos;
    const object: IndirectObject = { num: header.num, gen: header.gen, value, at, valueAt, valueEnd, end: valueEnd, endobj: false };
    let problem: string | undefined;
    if (value instanceof Dict && lexer.at('stream')) {
        const keywordAt = lexer.pos;
        let dataAt = keywordAt + 6;
        // "stream" is followed by CR LF or LF (section 7.3.8.1); a lone CR is wrong, but some writers do it.
        if (data[dataAt] === 13 && data[dataAt + 1] === 10) dataAt += 2;
        else if (data[dataAt] === 10 || data[dataAt] === 13) dataAt += 1;
        const length = lengthOf(value.get('Length'));
        let dataEnd = -1;
        let streamProblem: string | undefined;
        let inner: number | undefined;
        const endstreamAfter = (p: number) => {
            const q = skipWhite(data, p);
            return word(data, q, 'endstream') ? q : -1;
        };
        let endstreamAt = -1;
        if (length !== null && Number.isSafeInteger(length) && length >= 0 && dataAt + length <= data.length) {
            endstreamAt = endstreamAfter(dataAt + length);
            if (endstreamAt >= 0) {
                dataEnd = dataAt + length;
                // The data has "endstream" in it: readers that look for that, rather than going by /Length, stop early.
                const found = indexOf(data, 'endstream', dataAt, dataEnd);
                if (found >= 0) {
                    inner = found - dataAt;
                    streamProblem = `its data has “endstream” in it, ${n(inner)} bytes in: readers that look for that rather than going by /Length see only the start of it`;
                }
            }
        }
        if (dataEnd < 0) {
            const found = indexOf(data, 'endstream', dataAt);
            if (found < 0) {
                dataEnd = length !== null && Number.isSafeInteger(length) && length >= 0 ? Math.min(data.length, dataAt + length) : data.length;
                endstreamAt = -1;
                streamProblem = 'it has no “endstream”';
            } else {
                endstreamAt = found;
                dataEnd = found;
                if (data[dataEnd - 1] === 10) dataEnd--;
                if (data[dataEnd - 1] === 13) dataEnd--;
                const actual = dataEnd - dataAt;
                streamProblem =
                    length === null
                        ? `its /Length isn’t a number a reader can find; “endstream” comes after ${n(actual)} bytes`
                        : `its /Length says ${n(length)} bytes, but “endstream” comes after ${n(actual)}: readers that go by /Length and those that look for “endstream” read different data`;
            }
        }
        const endstreamEnd = endstreamAt >= 0 ? endstreamAt + 9 : dataEnd;
        object.stream = { keywordAt, dataAt, dataEnd, endstreamAt, endstreamEnd, length, problem: streamProblem, inner };
        object.value = new Stream(value, data.subarray(dataAt, dataEnd), dataAt);
        object.valueEnd = endstreamEnd;
        lexer.pos = endstreamEnd;
    }
    if (lexer.at('endobj')) {
        lexer.pos += 6;
        object.endobj = true;
    } else problem = `object ${header.num} (at ${n(at)}) has no “endobj”`;
    object.end = lexer.pos;
    return { object, problem };
}

/** Reads the body front to back: every object, cross-reference section, trailer and end marker, and what's between. */
function walk(file: PdfFile, lengthOf: (v: Value | undefined) => number | null, found: (o: IndirectObject) => void) {
    const { data, pieces, warnings } = file;
    let p = file.binaryMark ? file.binaryMark.end : file.headerEnd;
    const problems: string[] = [];
    let endobjs = 0;
    let streamProblems = 0;
    const streamExamples: string[] = [];
    let hiddenEnds = 0;
    const hiddenExamples: string[] = [];
    const trailingWhite = (q: number) => skipWhite(data, q);
    while (p < data.length) {
        p = skipWhite(data, p);
        if (p >= data.length) break;
        const c = data[p];
        if (c === 0x25) {
            let q = p;
            while (q < data.length && data[q] !== 10 && data[q] !== 13) q++;
            const text = String.fromCharCode(...data.subarray(p, Math.min(q, p + 200)));
            if (text.startsWith('%%EOF')) {
                pieces.push({ kind: 'eof', at: p, end: trailingWhite(p + 5) });
                file.eofs.push(p);
                p = Math.max(p + 5, trailingWhite(p + 5));
            } else {
                pieces.push({ kind: 'comment', at: p, end: trailingWhite(q), text });
                p = trailingWhite(q);
            }
            continue;
        }
        if (isDigit(c) && objectHeader(data, p)) {
            const read = parseObjectAt(file, p, lengthOf);
            if (read) {
                const { object, problem } = read;
                if (problem) {
                    if (problem.includes('no “endobj”')) endobjs++;
                    else problems.push(problem);
                }
                const inner = object.stream?.inner;
                if (inner !== undefined) {
                    hiddenEnds++;
                    if (hiddenExamples.length < 3) hiddenExamples.push(`object ${object.num}, ${n(inner)} bytes in`);
                } else if (object.stream?.problem) {
                    streamProblems++;
                    if (streamExamples.length < 3) streamExamples.push(`object ${object.num}: ${object.stream.problem}`);
                }
                const end = Math.min(data.length, Math.max(object.end, object.valueAt + 1));
                object.end = trailingWhite(end);
                found(object);
                pieces.push({ kind: 'object', object });
                p = object.end;
                continue;
            }
        }
        if (word(data, p, 'xref')) {
            const section = readTable(file, p);
            if (section) {
                section.end = trailingWhite(section.end);
                pieces.push({ kind: 'xref', section });
                p = section.end;
                continue;
            }
        }
        if (word(data, p, 'trailer')) {
            const lexer = new Lexer(data, p + 7, data.length, file.notes);
            try {
                const dict = lexer.value();
                if (dict instanceof Dict) {
                    pieces.push({ kind: 'trailer', dict, at: p, end: trailingWhite(lexer.pos) });
                    p = trailingWhite(lexer.pos);
                    continue;
                }
            } catch (e) {
                if (!(e instanceof PdfSyntaxError)) throw e;
            }
        }
        if (word(data, p, 'startxref')) {
            const lexer = new Lexer(data, p + 9);
            const t = lexer.next();
            const offset = t.kind === 'value' && typeof t.value === 'number' ? t.value : -1;
            const end = offset >= 0 ? lexer.pos : p + 9;
            pieces.push({ kind: 'startxref', at: p, end: trailingWhite(end), offset });
            p = trailingWhite(end);
            continue;
        }
        // Bytes that are none of those: up to the next thing a reader could pick up from.
        const next = Math.max(p + 1, nextLandmark(data, p + 1));
        pieces.push({ kind: 'junk', at: p, end: next });
        p = next;
    }
    for (const problem of problems.slice(0, 5)) warnings.push(`${problem[0].toUpperCase()}${problem.slice(1)}.`);
    if (problems.length > 5) warnings.push(`And ${n(problems.length - 5)} more objects can’t be read.`);
    if (endobjs) warnings.push(`${endobjs === 1 ? 'An object has' : `${n(endobjs)} objects have`} no “endobj” after ${endobjs === 1 ? 'it' : 'them'}.`);
    if (hiddenEnds)
        warnings.push(
            `${hiddenEnds === 1 ? 'A stream has' : `${n(hiddenEnds)} streams have`} “endstream” in ${hiddenEnds === 1 ? 'its' : 'their'} data: ${hiddenExamples.join('; ')}${hiddenEnds > 3 ? '; …' : ''}. Readers that look for that, rather than going by /Length, see only the start of ${hiddenEnds === 1 ? 'it' : 'them'}.`
        );
    if (streamProblems)
        warnings.push(
            `${streamProblems === 1 ? 'A stream doesn’t end' : `${n(streamProblems)} streams don’t end`} where ${streamProblems === 1 ? 'its' : 'their'} /Length says: ${streamExamples.join('; ')}${streamProblems > 3 ? '; …' : ''}.`
        );
}

/** A cross-reference section at `at`: a table ("xref") or a stream. */
function readSection(file: PdfFile, at: number): XrefSection | null {
    if (at < 0 || at >= file.data.length) return null;
    if (word(file.data, at, 'xref')) return readTable(file, at);
    const read = parseObjectAt(file, at, (v) => (typeof v === 'number' ? v : null));
    if (!read || !(read.object.value instanceof Stream) || read.object.value.dict.name('Type') !== 'XRef') return null;
    return readXrefStream(read.object);
}

/** A table (section 7.5.4): "xref", subsections of a start and count, 20-byte entries, then "trailer" and its dictionary. */
function readTable(file: PdfFile, at: number): XrefSection | null {
    const { data } = file;
    const lexer = new Lexer(data, at + 4);
    const entries = new Map<number, XrefEntry>();
    const subsections: XrefSection['subsections'] = [];
    let oddEntries = 0;
    for (let guard = 0; guard < 1 << 20; guard++) {
        lexer.skip();
        if (lexer.at('trailer')) break;
        const subAt = lexer.pos;
        const a = lexer.next();
        const b = lexer.next();
        if (a.kind !== 'value' || b.kind !== 'value' || typeof a.value !== 'number' || typeof b.value !== 'number' || !Number.isSafeInteger(a.value) || a.value < 0) return null;
        let start = a.value;
        // Each entry is at least 18 bytes ("0000000000 00000 n" and an end of line), so the count must fit in what's left.
        // Each entry is at least 18 bytes, so a count that can't fit is a broken table, as readers take it: they rebuild it.
        if (!Number.isSafeInteger(b.value) || b.value < 0 || b.value * 18 > data.length - lexer.pos) return null;
        const count = b.value;
        let p = skipWhite(data, lexer.pos);
        for (let k = 0; k < count; k++) {
            const m = /^(\d{1,10})[ ]+(\d{1,5})[ ]+([nf])/.exec(String.fromCharCode(...data.subarray(p, Math.min(p + 24, data.length))));
            if (!m) return null;
            let q = p + m[0].length;
            const e0 = q;
            while (q < data.length && (data[q] === 32 || data[q] === 13 || data[q] === 10)) q++;
            if (q - p !== 20) oddEntries++;
            // Some writers start a table at 1 when it starts at 0: the first entry is then object 0's (free, generation 65535).
            if (k === 0 && start === 1 && subsections.length === 0 && m[3] === 'f' && Number(m[2]) === 65535) start = 0;
            entries.set(start + k, { type: m[3] === 'n' ? 1 : 0, offset: Number(m[1]), gen: Number(m[2]), index: 0, at: p, length: Math.max(e0, q) - p });
            p = q;
        }
        subsections.push({ start, count, at: subAt, end: p });
        lexer.pos = p;
    }
    lexer.skip();
    if (!lexer.at('trailer')) return null;
    const trailerAt = lexer.pos;
    lexer.pos += 7;
    let trailer: Value;
    try {
        trailer = lexer.value();
    } catch (e) {
        if (e instanceof PdfSyntaxError) return null;
        throw e;
    }
    if (!(trailer instanceof Dict)) return null;
    return { kind: 'table', at, end: lexer.pos, entries, subsections, trailer, trailerAt, trailerEnd: lexer.pos, oddEntries };
}

/** An XRef stream (section 7.5.8): its /W says how many bytes each of an entry's three fields takes. */
function readXrefStream(object: IndirectObject): XrefSection | null {
    const stream = object.value as Stream;
    const dict = stream.dict;
    const w = dict.get('W');
    if (!Array.isArray(w) || w.length < 3 || !w.every((x) => typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= 8)) return null;
    const [w0, w1, w2] = w as number[];
    const width = w0 + w1 + w2;
    if (!width) return null;
    // Never encrypted (section 7.6.1), so it's decoded as it is; its filters' parameters are direct.
    const filters = (() => {
        const f = dict.get('Filter');
        const p = dict.get('DecodeParms');
        const names = f instanceof Name ? [f.value] : Array.isArray(f) ? f.map((x) => (x instanceof Name ? x.value : '?')) : [];
        const parms = Array.isArray(p) ? p : [p];
        return names.map((name, i) => ({ name, parms: parms[i] instanceof Dict ? (parms[i] as Dict) : null }));
    })();
    const decoded = decodeStream(stream.raw, filters, 1 << 27);
    if (decoded.problem && !decoded.data.length) return null;
    const data = decoded.data;
    const size = typeof dict.get('Size') === 'number' ? (dict.get('Size') as number) : 0;
    const index = dict.get('Index');
    const ranges: [number, number][] = [];
    if (Array.isArray(index)) {
        for (let i = 0; i + 1 < index.length; i += 2) if (typeof index[i] === 'number' && typeof index[i + 1] === 'number') ranges.push([index[i] as number, index[i + 1] as number]);
    } else ranges.push([0, size]);
    const entries = new Map<number, XrefEntry>();
    const subsections: XrefSection['subsections'] = [];
    let p = 0;
    const field = (at: number, bytes: number) => {
        let v = 0;
        for (let k = 0; k < bytes; k++) v = v * 256 + data[at + k];
        return v;
    };
    for (const [start, rawCount] of ranges) {
        if (!Number.isSafeInteger(rawCount) || rawCount < 0 || rawCount * width > data.length - p) return null;
        const count = rawCount;
        for (let k = 0; k < count; k++, p += width) {
            const type = w0 ? field(p, w0) : 1;
            entries.set(start + k, { type, offset: field(p + w0, w1), gen: w2 ? field(p + w0 + w1, w2) : 0, index: type === 2 && w2 ? field(p + w0 + w1, w2) : 0, at: -1, length: width });
        }
        subsections.push({ start, count, at: -1, end: -1 });
    }
    return { kind: 'stream', at: object.at, end: object.end, entries, subsections, trailer: dict, oddEntries: 0, object };
}
