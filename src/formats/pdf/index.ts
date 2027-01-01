import { NeedsFirst } from '../../core/needs';
import { stepBudget } from '../../core/steps';
import { Budget, MAX_BYTES } from '../../core/limits';
import { bytesLabel } from '../../core/bytes';
import type { Entry, FormatParser, Preview, TableRow } from '../../core/types';
import { signature } from '../identify';
import { decrypt, openSecurity, PERMISSIONS, type Security } from './crypt';
import { kindOf, readDocument } from './document';
import { fileFields } from './fields';
import { readFile, type IndirectObject, type PdfFile } from './file';
import type { FilterSpec } from './filters';
import { tablesNeeded } from './fonts';
import { pictureFile } from './images';
import { DICTS, dictKind, roles } from './keys';
import { Dict, Name, Ref, SEALED, Str, Stream, WHITE, DELIMITER, type Value } from './syntax';
import { drawPage, pageSize } from './page';
import { pageText } from './text';

/**
 * PDF documents (ISO 32000-1:2008, the PDF 1.7 standard Adobe made free to read; and ISO 32000-2:2020, PDF 2.0), from
 * Acrobat 1 (1993) on: every object and cross-reference section, each revision an update added, the document's pages
 * and their text, its fonts and pictures, and everything in it that does something when it's opened or clicked:
 * JavaScript, programs it starts, addresses it opens, forms it sends, files it carries. Encrypted files are decrypted
 * when their password is empty, as most are, or with the password the person gives.
 *
 * PDF is the document format most attacked through, and readers are forgiving, so files are often built to read one
 * way in one reader and another way in another, or in a scanner. So the file is read both ways a reader might (by its
 * cross-reference table, and by scanning for its objects), and the differences are said. Nothing in the file is run,
 * drawn with the browser's own PDF reader, or fetched.
 *
 * Specifications: ISO 32000-1:2008 and ISO 32000-2:2020 (the PDF Association's no-cost copy); Adobe's PDF Reference,
 * sixth edition (1.7), for its implementation notes; the Adobe Glyph List specification for glyph names. Which names
 * are worth counting comes from Didier Stevens's pdfid.
 */

const n = (v: number) => v.toLocaleString('en-US');
const plural = (count: number, one: string, many = `${one}s`) => `${n(count)} ${count === 1 ? one : many}`;
/** What Contents decodes, at most, across all its streams; past that, streams are offered as they're stored. */
const ENTRY_BUDGET = 256 << 20;
/** Pages whose text is read, at most. */
const TEXT_PAGES = 2000;
/** Pages listed to draw, at most. */
const DRAWN_PAGES = 5000;
/** A page's first words, for the list of pages. */
const glimpse = (text: string) => {
    const line = text.slice(0, 400).replace(/\s+/g, ' ').trim();
    return line.length > 80 ? `${line.slice(0, 79)}…` : line;
};
/** Rows in the objects table, at most. */
const TABLE_ROWS = 20_000;
/** What kindOf says of objects it can't tell more about: what refers to them can. */
const GENERIC_KINDS = new Set(['Dictionary', 'Stream', 'Array', 'Number']);

/** Names worth counting, as stored and as read, and what each means (pdfid's list, and what it's for). */
const KEYWORDS: [string, string][] = [
    ['JS', 'JavaScript code'],
    ['JavaScript', 'JavaScript: an action, or the document’s scripts'],
    ['AA', 'Actions run on events'],
    ['OpenAction', 'What happens when it opens'],
    ['Launch', 'Starts a program'],
    ['URI', 'A web address'],
    ['SubmitForm', 'Sends form data'],
    ['GoToR', 'Opens another file'],
    ['GoToE', 'Opens an attached file'],
    ['ImportData', 'Fills a form from a file'],
    ['EmbeddedFile', 'An attached file'],
    ['RichMedia', 'Flash or other media'],
    ['XFA', 'An XFA form'],
    ['AcroForm', 'A form'],
    ['JBIG2Decode', 'JBIG2 pictures'],
    ['ObjStm', 'Object streams: objects compressed together'],
    ['Encrypt', 'Encryption'],
    ['Page', 'Pages'],
];
/** Names that, spelled with escapes, are hiding something: there's no reason to escape a letter of them. */
const SENSITIVE = new Set(KEYWORDS.map(([k]) => k).filter((k) => k !== 'Page'));

/** The longest keyword's length: a name longer than that isn't one of them, and isn't read further. */
const LONGEST = Math.max(...KEYWORDS.map(([k]) => k.length));

/** How many times each keyword appears as a name in the bytes as they're stored. */
function storedNames(data: Uint8Array): Map<string, number> {
    const counts = new Map<string, number>();
    const wanted = new Set(KEYWORDS.map(([k]) => k));
    for (let i = 0; i < data.length; i++) {
        if (data[i] !== 0x2f) continue;
        let j = i + 1;
        while (j < data.length && j - i <= LONGEST + 1 && !WHITE[data[j]] && !DELIMITER[data[j]]) j++;
        if (j - i - 1 > LONGEST) continue;
        let name = '';
        for (let k = i + 1; k < j; k++) name += String.fromCharCode(data[k]);
        if (wanted.has(name)) counts.set(name, (counts.get(name) ?? 0) + 1);
        i = j - 1;
    }
    return counts;
}

/** How many times each keyword is a key or a name value in the objects, once read. */
function readNames(objects: IndirectObject[]): Map<string, number> {
    const counts = new Map<string, number>();
    const wanted = new Set(KEYWORDS.map(([k]) => k));
    const count = (k: string) => wanted.has(k) && counts.set(k, (counts.get(k) ?? 0) + 1);
    const visit = (v: Value, depth: number) => {
        if (depth > 24 || v === null || typeof v !== 'object') return;
        if (v instanceof Name) count(v.value);
        else if (Array.isArray(v)) for (const x of v) visit(x, depth + 1);
        else if (v instanceof Dict || v instanceof Stream) {
            const d = v instanceof Stream ? v.dict : v;
            for (const e of d.entries) {
                count(e.key);
                visit(e.value, depth + 1);
            }
        }
    };
    for (const o of objects) visit(o.value, 0);
    return counts;
}

/** Decrypts every string in the file's own objects (those in object streams were decrypted with their stream), or with no key, marks them as encrypted. */
function decryptStrings(file: PdfFile, security: Security, exempt: number | null): number {
    let failures = 0;
    const seen = new WeakSet<object>();
    const visit = (v: Value, num: number, gen: number, depth: number) => {
        if (depth > 32 || v === null || typeof v !== 'object' || seen.has(v)) return;
        seen.add(v);
        if (v instanceof Str) {
            if (!security.key && security.stringMethod !== 'None') {
                v.sealed = v.bytes.length;
                v.bytes = new TextEncoder().encode(SEALED);
                return;
            }
            const out = decrypt(security, security.stringMethod, num, gen, v.bytes);
            if (out) {
                v.bytes = out.data;
                if (out.problem) failures++;
            }
        } else if (Array.isArray(v)) for (const x of v) visit(x, num, gen, depth + 1);
        else if (v instanceof Dict || v instanceof Stream) {
            const d = v instanceof Stream ? v.dict : v;
            // A signature's /Contents isn't encrypted (section 7.6.2): it's the signature of the encrypted file.
            const isSignature = d.name('Type') === 'Sig' || d.name('Type') === 'DocTimeStamp' || (d.has('ByteRange') && d.has('Contents'));
            for (const e of d.entries) if (!(isSignature && e.key === 'Contents')) visit(e.value, num, gen, depth + 1);
        }
    };
    for (const o of file.objects) {
        if (o.num === exempt) continue;
        if (o.value instanceof Stream && o.value.dict.name('Type') === 'XRef') continue;
        visit(o.value, o.num, o.gen, 0);
    }
    return failures;
}

const parser: FormatParser = {
    parse(data, context) {
        const file = readFile(data);
        const r = file.resolver;
        const warnings = [...file.warnings];
        const alerts: string[] = [];

        // Encryption.
        let security: Security | null = null;
        const encryptValue = file.trailer.get('Encrypt');
        if (encryptValue !== undefined && encryptValue !== null) {
            const encrypt = r.dict(encryptValue);
            if (!encrypt) warnings.push('Its trailer says it’s encrypted, but its /Encrypt doesn’t lead to a dictionary: readers can’t open it.');
            else {
                const id = r.get(r.array(file.trailer.get('ID'))[0]);
                security = openSecurity(encrypt, id instanceof Str ? id.bytes : new Uint8Array(0), (v) => r.get(v), context.password);
                if (security.problem) warnings.push(security.problem);
                const sec = security;
                /** How a stream is encrypted, and the filters left once it's decrypted. */
                const methodOf = (stream: Stream, filters: FilterSpec[]): { method: string; rest: FilterSpec[] } => {
                    const type = stream.dict.name('Type');
                    if (type === 'XRef' || (type === 'Metadata' && !sec.encryptMetadata)) return { method: 'None', rest: filters };
                    // A Crypt filter first in the list picks the crypt filter itself (section 7.4.10).
                    if (filters[0]?.name === 'Crypt') {
                        const which = filters[0].parms?.name('Name') ?? 'Identity';
                        return { method: which === 'Identity' ? 'None' : (sec.filters.get(which) ?? which), rest: filters.slice(1) };
                    }
                    return { method: type === 'EmbeddedFile' ? sec.fileMethod : sec.streamMethod, rest: filters };
                };
                if (!sec.key) r.sealed = (stream) => methodOf(stream, r.filters(stream.dict)).method !== 'None';
                r.decryptStream = (raw, num, gen, stream, filters) => {
                    const { method, rest } = methodOf(stream, filters);
                    const out = decrypt(sec, method, num, gen, raw);
                    return out ? { data: out.data, filters: rest } : null;
                };
                const failures = decryptStrings(file, security, encryptValue instanceof Ref ? encryptValue.num : null);
                if (failures) warnings.push(`${plural(failures, 'string')} ${failures === 1 ? 'doesn’t' : 'don’t'} decrypt cleanly: damaged, or encrypted with another key.`);
            }
        }
        /** Streams still encrypted are listed as they're stored, never as a font or a picture. */
        const sealed = (stream: Stream) => r.sealed?.(stream) ?? false;

        const doc = readDocument(file);
        const load = tablesNeeded(file.resolver, doc.all);
        if (load) throw new NeedsFirst('Adobe’s tables of Chinese, Japanese and Korean characters', load);
        warnings.push(...doc.warnings);
        alerts.push(...doc.alerts);

        // Revisions: each ends with %%EOF; a linearized file's first part (the first page's table) is part of the first.
        const eofs = file.eofs;
        const merge = doc.linearized && eofs.length >= 2 ? 1 : 0;
        const band = (at: number) => {
            let k = 0;
            while (k < eofs.length && eofs[k] < at) k++;
            return k;
        };
        const revisionOf = (at: number) => Math.max(0, band(at) - merge);
        const tail = file.pieces.some((p) => p.kind === 'object' && p.object.at > (eofs.at(-1) ?? -1));
        const revisions = Math.max(1, eofs.length - merge + (tail ? 1 : 0));

        // The table against the walk.
        const listed = new Set<number>();
        for (const s of file.chain) for (const [num, e] of s.entries) if (e.type !== 0) listed.add(num);
        const byOffset = new Map(file.objects.map((o) => [o.at, o]));
        const notes = new Map<IndirectObject, string[]>();
        const note = (o: IndirectObject, text: string) => notes.set(o, [...(notes.get(o) ?? []), text]);
        if (!file.rebuilt) {
            const wrong: string[] = [];
            // Each number's newest entry, as a reader goes by.
            for (const [num, e] of r.xref) {
                if (e.type !== 1) continue;
                const there = byOffset.get(e.offset) ?? byOffset.get(e.offset + file.headerAt);
                if (!there || there.num !== num) wrong.push(`${num} (at ${n(e.offset)})`);
            }
            if (wrong.length)
                warnings.push(
                    `Its cross-reference table puts ${plural(wrong.length, 'object')} where ${wrong.length === 1 ? 'it isn’t' : 'they aren’t'}: ${wrong.slice(0, 5).join(', ')}${wrong.length > 5 ? ', …' : ''}. Readers that go by the table find nothing there (or something else); those that rebuild it find ${wrong.length === 1 ? 'it' : 'them'} where ${wrong.length === 1 ? 'it is' : 'they are'}.`
                );
            const unlisted = file.objects.filter((o) => !listed.has(o.num));
            for (const o of unlisted) note(o, 'not in any cross-reference section');
            if (unlisted.length)
                warnings.push(
                    `${plural(unlisted.length, 'object')} in the file ${unlisted.length === 1 ? 'isn’t' : 'aren’t'} in any cross-reference section (${unlisted
                        .slice(0, 5)
                        .map((o) => o.num)
                        .join(', ')}${unlisted.length > 5 ? ', …' : ''}): readers going by the table never see ${unlisted.length === 1 ? 'it' : 'them'}, and those that rebuild it do.`
                );
        }
        // The same number twice in one revision: which one a reader takes depends on how it reads.
        const twice = new Map<string, IndirectObject[]>();
        for (const o of file.objects) {
            const key = `${revisionOf(o.at)} ${o.num}`;
            twice.set(key, [...(twice.get(key) ?? []), o]);
        }
        const doubled = [...twice.values()].filter((list) => list.length > 1);
        if (doubled.length)
            warnings.push(
                `${plural(doubled.length, 'object number')} ${doubled.length === 1 ? 'is' : 'are'} defined more than once in the same revision (${doubled
                    .slice(0, 5)
                    .map((list) => `${list[0].num}, at ${list.map((o) => n(o.at)).join(' and ')}`)
                    .join('; ')}): readers going by the table take one, and those that rebuild it take the last.`
            );
        // What each update changed.
        const defined = new Map<number, number>();
        const updates: { changed: number; added: number }[] = [];
        for (const o of file.objects) {
            const k = revisionOf(o.at);
            while (updates.length <= k) updates.push({ changed: 0, added: 0 });
            const before = defined.get(o.num);
            if (before !== undefined && before < k) {
                updates[k].changed++;
                note(o, `replaces the one in ${before === 0 ? 'the original' : `update ${before}`}`);
            } else if (before === undefined) updates[k].added++;
            if (before === undefined || before < k) defined.set(o.num, k);
        }
        const latest = new Map<number, IndirectObject>();
        for (const o of file.objects) latest.set(o.num, o);
        for (const o of file.objects) if (latest.get(o.num) !== o && revisionOf(o.at) < revisionOf(latest.get(o.num)!.at)) note(o, 'replaced by a later update');

        // Objects nothing refers to (pdf-parser's "unreferenced objects"). A third of real PDFs have some, left over from
        // editing (graphics states, pictures, fonts no page uses any more), so only pages are called out: a page taken
        // out of the document but not out of the file is still there for anyone to read, the way redactions fail.
        for (const o of doc.unreferenced) note(o, 'nothing refers to it, so no reader shows it');
        // With content of its own: a page with none holds nothing (the Generals World Builder manual has one, a bare
        // /MediaBox Acrobat left behind).
        const hasContent = (v: Value) => {
            const contents = r.get(v instanceof Dict ? v.get('Contents') : undefined);
            const streams = contents instanceof Stream ? [contents] : Array.isArray(contents) ? contents.map((c) => r.stream(c)) : [];
            return streams.some((s) => s !== null && s.raw.length > 0);
        };
        const leftPages = doc.unreferenced.filter((o) => kindOf(o.value) === 'Page' && hasContent(o.value));
        if (leftPages.length)
            warnings.push(
                `${plural(leftPages.length, 'page')} nothing in the document refers to ${leftPages.length === 1 ? 'is' : 'are'} still in the file (object ${leftPages
                    .slice(0, 5)
                    .map((o) => o.num)
                    .join(
                        ', '
                    )}${leftPages.length > 5 ? ', …' : ''}): taken out of the document, but not out of the file. No reader shows ${leftPages.length === 1 ? 'it' : 'them'}, but what ${leftPages.length === 1 ? 'it' : 'they'} held is still there to read; the content is under Contents.`
            );

        // Names spelled with escapes where nothing needs them.
        const hidden = [...file.notes.escaped].filter(([, written]) => /#(3[0-9]|[46][1-9a-fA-F]|[57][0-9aA])/.test(written));
        const hiding = hidden.filter(([name]) => SENSITIVE.has(name));
        if (hiding.length)
            alerts.push(
                `It spells ${hiding.length === 1 ? 'a name' : 'names'} with #xx escapes: ${hiding.map(([name, written]) => `${written} is /${name}`).join(', ')}. Nothing needs a letter escaped; it’s how malicious PDFs get past scanners that look for the words.`
            );
        else if (hidden.length)
            warnings.push(
                `It spells ${plural(hidden.length, 'name')} with #xx escapes where nothing needs them (${hidden
                    .slice(0, 4)
                    .map(([, written]) => written)
                    .join(', ')}): scanners looking for names as they’re written miss them.`
            );
        if (file.notes.repeated.length)
            warnings.push(
                `${plural(file.notes.repeated.length, 'dictionary', 'dictionaries')} ${file.notes.repeated.length === 1 ? 'gives a key' : 'give keys'} twice (${[...new Set(file.notes.repeated)]
                    .slice(0, 5)
                    .map((k) => `/${k}`)
                    .join(', ')}): readers differ on which value counts.`
            );

        // Where the active content is hidden from a scanner reading the bytes: in object streams, or encrypted.
        const stored = storedNames(data);
        const read = readNames(doc.all);
        const scriptsRun = doc.scripts.filter((s) => s.trigger !== null).length;
        if (scriptsRun && !(stored.get('JS') || stored.get('JavaScript')))
            warnings.push(
                `None of its JavaScript can be seen in its bytes as they’re stored: it’s ${security?.key ? 'encrypted' : 'compressed in object streams'}${hidden.length ? ', or spelled with escapes' : ''}, so a scanner that doesn’t read the objects misses it.`
            );

        // Text.
        const texts: string[] = [];
        const unmapped = new Set<string>();
        const textProblems: string[] = [];
        for (const page of doc.pages.slice(0, TEXT_PAGES)) {
            const t = pageText(r, page);
            texts.push(t.text.trim());
            for (const f of t.unmapped) unmapped.add(f);
            if (t.problem) textProblems.push(`page ${page.index + 1}: ${t.problem}`);
        }
        if (textProblems.length) warnings.push(`Some text can’t be read: ${textProblems.slice(0, 3).join('; ')}${textProblems.length > 3 ? '; …' : ''}.`);

        // What it holds, to open and save.
        const entries: Entry[] = [];
        const budget = new Budget('Its decoded streams', ENTRY_BUDGET);
        const pictureBudget = new Budget('Its pictures', MAX_BYTES);
        const taken = new Set<Stream>();
        const add = (label: string, bytes: Uint8Array, meta: Record<string, string>, format?: string, name: string | null = null, at = 0) =>
            entries.push({ name, label, offset: at, size: bytes.length, data: bytes, meta, ...(format ? { format } : {}) });
        if (file.headerAt > 0) {
            const before = data.subarray(0, file.headerAt);
            add(`before the header.${signature(before)?.ext ?? 'bin'}`, before, { Kind: 'Before the PDF' });
        }
        for (const a of doc.attachments) {
            if (!a.data) continue;
            const base = a.name.replace(/\\/g, '/');
            const safe = base.replace(/^.*\//, '') || 'attachment';
            if (/(^|\/)\.\.(\/|$)|^\/|^[A-Za-z]:/.test(base))
                alerts.push(`Its attachment’s name “${a.name}” climbs out of the folder it’s saved to: a reader saving it without care would write elsewhere.`);
            const s = a.object !== null ? r.stream(file.resolver.object(a.object)?.value) : null;
            add(
                safe,
                a.data,
                { Kind: 'Attachment', Object: a.object !== null ? String(a.object) : '', Note: [a.where, a.mime, a.problem].filter(Boolean).join('; ') },
                undefined,
                safe,
                Math.max(0, s?.dataAt ?? 0)
            );
            if (s) taken.add(s);
        }
        doc.scripts.forEach((s, i) =>
            add(`script ${i + 1}.js`, new TextEncoder().encode(s.code), { Kind: 'JavaScript', Object: s.object !== null ? String(s.object) : '', Note: s.trigger ?? 'nothing runs it' }, 'text')
        );
        if (doc.xfa) add('xfa.xml', doc.xfa.data, { Kind: 'XFA form', Note: doc.xfa.scripts ? plural(doc.xfa.scripts, 'script') : '' });
        let metadata: Uint8Array | null = null;
        if (doc.metadata && !sealed(doc.metadata.stream)) {
            const m = r.decode(doc.metadata.stream, 1 << 26);
            metadata = m.data;
            taken.add(doc.metadata.stream);
            add('metadata.xml', m.data, { Kind: 'XMP metadata', Object: String(doc.metadata.object ?? '') }, undefined, null, Math.max(0, doc.metadata.stream.dataAt));
        }
        doc.signatures.forEach((s, i) => {
            if (s.contents.length) add(`signature ${i + 1}.p7s`, s.contents, { Kind: s.timestamp ? 'Timestamp' : 'Signature', Object: String(s.object ?? ''), Note: s.field }, 'pkcs7');
        });
        for (const f of doc.fonts) {
            if (!f.file || taken.has(f.file.stream) || sealed(f.file.stream)) continue;
            taken.add(f.file.stream);
            const decoded = r.decode(f.file.stream, 1 << 26);
            const ext = f.file.key === 'FontFile2' ? 'ttf' : f.file.key === 'FontFile' ? 'pfa' : f.file.subtype === 'OpenType' ? 'otf' : 'cff';
            add(
                `${f.name.replace(/^[A-Z]{6}\+/, '').replace(/[^\w.-]+/g, '_')}.${ext}`,
                decoded.data,
                {
                    Kind: 'Font',
                    Object: String(f.file.object ?? ''),
                    Note: [`${f.subtype} font`, decoded.problem].filter(Boolean).join('; '),
                },
                ext === 'cff' ? 'cff' : undefined,
                null,
                Math.max(0, f.file.stream.dataAt)
            );
        }
        for (const p of doc.pictures) {
            if (taken.has(p.stream) || sealed(p.stream)) continue;
            taken.add(p.stream);
            const out = pictureFile(r, p, pictureBudget);
            if (!out) continue;
            add(
                `picture ${p.object}.${out.ext}`,
                out.data,
                {
                    Kind: 'Picture',
                    Object: String(p.object),
                    Note: [out.note, `page ${[...p.pages].map((x) => x + 1).join(', ')}`, out.problem].filter(Boolean).join('; '),
                },
                undefined,
                null,
                Math.max(0, p.stream.dataAt)
            );
        }
        // Every other stream, decoded while there's room; after that, as stored.
        const pageOf = new Map<Stream, (typeof doc.pages)[number]>();
        for (const p of doc.pages) for (const c of p.contents) if (!pageOf.has(c)) pageOf.set(c, p);
        let overBudget = false;
        for (const o of file.objects) {
            if (!(o.value instanceof Stream) || taken.has(o.value)) continue;
            const kind = kindOf(o.value);
            const filters = r.filters(o.value.dict).map((f) => f.name);
            let bytes = o.value.raw;
            let as = 'as stored';
            if (!overBudget) {
                const decoded = r.decode(o.value, 1 << 27);
                try {
                    budget.take(decoded.data.length);
                    bytes = decoded.data;
                    as = decoded.sealed ? 'encrypted, as stored' : decoded.problem ? `decoded as far as it goes: ${decoded.problem}` : decoded.applied.length ? 'decoded' : 'as stored';
                } catch {
                    overBudget = true;
                }
            }
            const page = pageOf.get(o.value);
            const ext = !sealed(o.value) && (page || kind === 'Form XObject' || kind === 'Stream (Type1C)') ? 'txt' : 'bin';
            add(
                `object ${o.num} ${kind.toLowerCase()}.${ext}`,
                bytes,
                { Kind: page ? `Page ${page.index + 1}’s content` : kind, Object: String(o.num), Filters: filters.join(', '), Note: as },
                undefined,
                null,
                o.value.dataAt
            );
        }
        if (r.overBudget)
            alerts.push(
                'A stream in it decodes to more than the app allows for one: it isn’t read past that. Real documents’ streams don’t, but files made to exhaust a reader’s memory (decompression bombs) do.'
            );
        if (r.exhausted) warnings.push(`Its streams decode to more than ${bytesLabel(MAX_BYTES)} in all, what the app reads for one file: past that, they aren’t decoded.`);
        if (overBudget) warnings.push(`Its streams decode to more than ${bytesLabel(ENTRY_BUDGET)}: past that, Contents has them as they’re stored.`);

        // The previews.
        const items: { title: string; preview: Preview }[] = [];
        if (doc.pages.length && !security?.locked && !security?.problem) {
            const [width, height] = pageSize(r, doc.pages[0]);
            items.push({
                title: `Pages${doc.pages.length > DRAWN_PAGES ? ` (the first ${n(DRAWN_PAGES)} of ${n(doc.pages.length)})` : ''}`,
                preview: {
                    kind: 'slides',
                    of: 'page',
                    width: Math.round(width),
                    height: Math.round(height),
                    slides: doc.pages.slice(0, DRAWN_PAGES).map((_, i) => ({ title: i < texts.length ? glimpse(texts[i]) : `Page ${n(i + 1)}` })),
                    draw(index: number) {
                        const page = doc.pages[index];
                        if (!page) throw new Error('This page isn’t in the file.');
                        return drawPage(r, doc.catalog, page);
                    },
                    note: 'Drawn from the file here, not by a PDF program: nothing in it is run. Colors made for print (CMYK) are shown by the color profile the file gives for them; without one, they’re close, not exact.',
                },
            });
        }
        const textPages = texts.map((t, i) => `Page ${i + 1}\n\n${t || '(no text)'}`);
        if (texts.some(Boolean))
            items.push({
                title: 'Text',
                preview: {
                    kind: 'text',
                    text: `${textPages.join('\n\n\n')}${doc.pages.length > TEXT_PAGES ? `\n\n\n(The text of the first ${n(TEXT_PAGES)} pages only.)` : ''}${unmapped.size ? `\n\n\n(Fonts with no map from their codes to text, whose text isn’t shown: ${[...unmapped].join(', ')}.)` : ''}`,
                    maxLines: 40,
                },
            });
        /** Where an object is, for the Structure view: its own bytes, or the object stream it's in. */
        const placeOf = (num: number | null): TableRow['places'] => {
            const o = num === null ? undefined : doc.current.get(num);
            const at = o?.from ? doc.current.get(o.from.stream) : o;
            return at && !at.from ? { object: { offset: at.at, length: at.end - at.at } } : undefined;
        };
        const activeRows: TableRow[] = [];
        for (const a of doc.actions)
            activeRows.push({
                group:
                    a.type === 'JavaScript' || a.type === 'Launch' || a.type === 'Rendition'
                        ? 'Runs code or programs'
                        : ['URI', 'SubmitForm', 'GoToR', 'GoToE', 'ImportData'].includes(a.type)
                          ? 'Reaches outside the file'
                          : 'Other actions',
                cells: { what: a.type, trigger: a.trigger ?? 'nothing sets it off', detail: a.detail, object: a.object !== null ? String(a.object) : '' },
                places: placeOf(a.object),
            });
        for (const a of doc.attachments)
            activeRows.push({
                group: 'Attached files',
                cells: {
                    what: a.name,
                    trigger: a.where,
                    detail: [a.size !== null ? bytesLabel(a.size) : a.data ? bytesLabel(a.data.length) : '', a.mime, a.runs, a.description, a.problem].filter(Boolean).join('; '),
                    object: a.object !== null ? String(a.object) : '',
                },
                places: placeOf(a.object),
            });
        for (const s of doc.signatures)
            activeRows.push({
                group: 'Signatures',
                cells: {
                    what: s.timestamp ? 'Timestamp' : 'Signature',
                    trigger: s.field,
                    detail: [
                        s.subFilter,
                        s.signer && `by ${s.signer}`,
                        s.reason,
                        s.location,
                        s.date,
                        s.signedTo >= 0 && s.signedTo < data.length ? `signs the first ${bytesLabel(s.signedTo)}` : '',
                        s.problem,
                    ]
                        .filter(Boolean)
                        .join('; '),
                    object: s.object !== null ? String(s.object) : '',
                },
                places: placeOf(s.object),
            });
        if (activeRows.length)
            items.push({
                title: 'Active content, attachments and signatures',
                preview: {
                    kind: 'table',
                    columns: [
                        { key: 'what', label: 'What' },
                        { key: 'trigger', label: 'When, or where' },
                        { key: 'detail', label: 'What it does' },
                        { key: 'object', label: 'Object', numeric: true },
                    ],
                    groups: ['Runs code or programs', 'Reaches outside the file', 'Attached files', 'Signatures', 'Other actions'].filter((g) => activeRows.some((x) => x.group === g)),
                    rows: activeRows,
                },
            });
        if (metadata) items.push({ title: 'XMP metadata', preview: { kind: 'text', text: new TextDecoder().decode(metadata), language: 'xml', maxLines: 30 } });
        if (doc.scripts.length)
            items.push({
                title: 'JavaScript (shown, never run)',
                preview: {
                    kind: 'text',
                    text: doc.scripts
                        .map((s, i) => `// Script ${i + 1}: ${s.trigger ?? 'nothing in the document runs it'}${s.object !== null ? ` (object ${s.object})` : ''}\n\n${s.code}`)
                        .join('\n\n\n'),
                    maxLines: 40,
                },
            });
        const keywordRows: TableRow[] = KEYWORDS.filter(([k]) => stored.get(k) || read.get(k)).map(([k, about]) => ({
            group: 'Names',
            cells: { name: `/${k}`, stored: String(stored.get(k) ?? 0), read: String(read.get(k) ?? 0), about },
        }));
        if (keywordRows.length)
            items.push({
                title: 'Names, as stored and as read',
                preview: {
                    kind: 'table',
                    columns: [
                        { key: 'name', label: 'Name' },
                        { key: 'stored', label: 'In the bytes as stored', numeric: true },
                        { key: 'read', label: 'In the objects, read', numeric: true },
                        { key: 'about', label: 'What it is' },
                    ],
                    groups: ['Names'],
                    rows: keywordRows,
                },
            });
        const objectRows: TableRow[] = [];
        const label = (k: number) => (revisions <= 1 ? '' : k === 0 ? 'original' : `update ${k}`);
        for (const o of doc.all.slice(0, TABLE_ROWS)) {
            const s = o.value instanceof Stream ? o.value : null;
            objectRows.push({
                group: o.from ? 'In object streams' : 'In the file',
                cells: {
                    num: String(o.num),
                    kind: kindOf(o.value),
                    revision: o.from ? '' : label(revisionOf(o.at)),
                    at: o.from ? `object stream ${o.from.stream}` : n(o.at),
                    size: s ? n(s.raw.length) : '',
                    filters: s
                        ? r
                              .filters(s.dict)
                              .map((f) => f.name)
                              .join(', ')
                        : '',
                    note: [...(notes.get(o) ?? []), o.stream?.problem ?? ''].filter(Boolean).join('; '),
                },
                ...(o.from ? {} : { places: { num: { offset: o.at, length: o.end - o.at } } }),
            });
        }
        items.push({
            title: 'Objects',
            preview: {
                kind: 'table',
                columns: [
                    { key: 'num', label: 'Number', numeric: true },
                    { key: 'kind', label: 'Kind' },
                    ...(revisions > 1 ? [{ key: 'revision', label: 'Revision' }] : []),
                    { key: 'at', label: 'Where' },
                    { key: 'size', label: 'Stream bytes', numeric: true },
                    { key: 'filters', label: 'Filters' },
                    { key: 'note', label: 'Note' },
                ],
                groups: ['In the file', 'In object streams'].filter((g) => objectRows.some((x) => x.group === g)),
                rows: objectRows,
            },
        });

        // The facts.
        const summary: [string, string][] = [];
        const catalogVersion = doc.catalog?.name('Version');
        summary.push(['Version', catalogVersion && catalogVersion !== file.version ? `PDF ${file.version}, raised to ${catalogVersion} by its catalog` : `PDF ${file.version}`]);
        summary.push(['Pages', !r.sealedObjects ? n(doc.pages.length) : doc.claimedPages !== null ? `${n(doc.claimedPages)}, by its page tree’s count` : 'not known until it’s decrypted']);
        for (const [key, label] of [
            ['Title', 'Title'],
            ['Author', 'Author'],
            ['Creator', 'Written in'],
            ['Producer', 'Made by'],
            ['CreationDate', 'Created'],
            ['ModDate', 'Changed'],
        ]) {
            const v = doc.info.find(([k]) => k === key)?.[1];
            if (v) summary.push([label, v]);
        }
        if (security) {
            const method = security.r >= 5 ? 'AES-256' : security.streamMethod === 'AESV2' ? 'AES-128' : security.filter === 'Standard' ? `RC4, ${security.keyLength * 8}-bit` : security.filter;
            const allowed = PERMISSIONS.filter(([bit]) => security!.p & (1 << (bit - 1))).map(([, what]) => what);
            summary.push([
                'Encrypted',
                `${method} (revision ${security.r})${security.opened ? `, opened with ${security.empty ? 'the empty' : 'the'} ${security.opened === 'user' ? 'user' : 'owner'} password` : ', not opened'}${security.filter === 'Standard' ? `; the user may ${allowed.length ? allowed.join(', ') : 'do nothing but read it'}` : ''}`,
            ]);
            if (security.permsMismatch) warnings.push('Its /P (what the user may do) isn’t what its encrypted copy in /Perms says: the permissions were changed after it was encrypted.');
        }
        if (revisions > 1) {
            const changes = updates.slice(1).reduce((t, u) => ({ changed: t.changed + u.changed, added: t.added + u.added }), { changed: 0, added: 0 });
            summary.push(['Updates', `${n(revisions - 1)} after the original: ${plural(changes.changed, 'object')} changed, ${n(changes.added)} added`]);
        }
        const inStreams = doc.all.filter((o) => o.from).length;
        summary.push([
            'Objects',
            `${n(file.objects.length)}${inStreams ? `, and ${n(inStreams)} in object streams` : ''}${doc.unreferenced.length ? `; ${n(doc.unreferenced.length)} nothing refers to` : ''}`,
        ]);
        const layout = [
            doc.linearized ? (r.number(doc.linearized.get('L')) === data.length ? 'linearized (for showing a page before the rest arrives)' : 'linearized, then changed') : '',
            file.chain.some((s) => s.kind === 'stream') ? 'cross-reference streams' : file.chain.length ? 'cross-reference tables' : 'no cross-reference table it can follow',
        ].filter(Boolean);
        summary.push(['Layout', layout.join('; ')]);
        const active = [
            doc.scripts.length ? plural(doc.scripts.length, 'script') : '',
            ...['Launch', 'URI', 'SubmitForm', 'GoToR', 'ImportData'].map((t) => {
                const k = doc.actions.filter((a) => a.type === t).length;
                return k
                    ? `${n(k)} ${{ Launch: 'to start a program', URI: k === 1 ? 'web address' : 'web addresses', SubmitForm: 'to send a form', GoToR: 'to open another file', ImportData: 'to import data' }[t]}`
                    : '';
            }),
        ].filter(Boolean);
        if (active.length) summary.push(['Actions', active.join(', ')]);
        if (doc.attachments.length) summary.push(['Attachments', doc.attachments.map((a) => a.name).join(', ')]);
        if (doc.fields || doc.xfa) summary.push(['Form', [doc.fields ? plural(doc.fields, 'field') : '', doc.xfa ? 'an XFA form' : ''].filter(Boolean).join(', ')]);
        if (doc.signatures.length) summary.push(['Signed', doc.signatures.map((s) => [s.timestamp ? 'timestamp' : s.signer || 'signed', s.date].filter(Boolean).join(', ')).join('; ')]);
        // A Type 3 font has no font file: its glyphs are drawn by the document's own content.
        const embedded = doc.fonts.filter((f) => f.file || f.subtype === 'Type3').length;
        if (doc.fonts.length) summary.push(['Fonts', `${n(doc.fonts.length)}, ${n(embedded)} embedded`]);
        if (doc.pictures.length) summary.push(['Pictures', n(doc.pictures.length)]);
        if (doc.outlines) summary.push(['Bookmarks', n(doc.outlines)]);

        const last = file.pieces.findLast((p) => p.kind !== 'junk');
        const end = last ? (last.kind === 'object' ? last.object.end : last.kind === 'xref' ? last.section.end : last.end) : file.headerEnd;
        // What an action does, by the object it's in, for the object's line in the structure ("Does" made "does", "JavaScript" kept).
        const doing = new Map<number, string>();
        for (const a of doc.actions) if (a.object !== null && !doing.has(a.object)) doing.set(a.object, a.detail);
        // What objects with no /Type of their own are, by what refers to them: "Document information", not "Dictionary".
        const objectRoles = roles(file.trailer, doc.current);
        const about = (o: IndirectObject) => {
            const own = kindOf(o.value);
            const role = objectRoles.get(o.num);
            const d = o.value instanceof Stream ? o.value.dict : o.value instanceof Dict ? o.value : null;
            // Its kind in words: "Bookmarks" for /Type /Outlines, "Document information" for the dictionary /Info leads to.
            const known = d ? dictKind(d, o.value instanceof Stream, role) : role;
            const kind = known && DICTS[known] && (GENERIC_KINDS.has(own) || own === d?.name('Type')) ? DICTS[known].name : own;
            const does = doing.get(o.num);
            const extra = d?.name('BaseFont') ?? (does && doc.current.get(o.num) === o ? (/^[A-Z][a-z]/.test(does) ? `${does[0].toLowerCase()}${does.slice(1)}` : does) : '');
            return extra ? `${kind}: ${extra}` : kind;
        };
        const refWords = (ref: Ref) => {
            const o = doc.current.get(ref.num);
            return o ? `${ref} → ${about(o)}` : `${ref} → nothing: there’s no object ${ref.num}`;
        };
        const fields = fileFields({ file, revisionOf, revisions, about, refWords, roles: objectRoles, steps: stepBudget() });

        const attachmentsOnly = security?.streamMethod === 'None' && security.stringMethod === 'None' && security.fileMethod !== 'None';

        return {
            title: `PDF document${security ? ', encrypted' : ''}`,
            summary,
            fields,
            entries,
            preview: items.length === 1 ? items[0].preview : { kind: 'stack', items },
            end,
            alsoNamed: ['ai'],
            warnings: [...new Set(warnings)],
            alerts: [...new Set(alerts)],
            ...(security?.locked
                ? {
                      locked: {
                          why: `${attachmentsOnly ? 'Its attached files are encrypted, and the rest isn’t. With its password (the user’s or the owner’s), they’re' : 'It’s encrypted. With its password (the user’s or the owner’s), it’s'} decrypted here, in your browser, and shown.`,
                          ...(context.password !== undefined ? { wrong: true } : {}),
                      },
                  }
                : {}),
        };
    },
};

export default parser;
