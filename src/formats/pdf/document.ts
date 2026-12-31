import { md5 } from '../../core/md5';
import { signature } from '../identify';
import type { IndirectObject, PdfFile, Resolver } from './file';
import { Dict, Name, Ref, Str, Stream, dateString, textString, type Value, SEALED } from './syntax';

/**
 * What a PDF's objects make (ISO 32000-1 sections 7.7 and 12): the catalog, the page tree, the document information,
 * and everything in it that does something. An action (section 12.6) is a dictionary with /S saying what it does
 * (run JavaScript, launch a program, open a web address, submit a form, open another file) and is set off by a
 * trigger: the document opening (/OpenAction), a page opening, a link clicked, a field changed (the /AA dictionaries
 * of the catalog, pages, annotations and fields). Document-level scripts (the /JavaScript name tree) run when it
 * opens.
 *
 * Every action is found two ways: by following what a reader follows from the catalog, which says what sets each off,
 * and by sweeping every object, which finds those nothing sets off (unused, or for a reader that runs whatever it
 * finds). Nothing is run or followed outside the file: a script's code is shown, a web address said.
 */

export interface Action {
    /** /S: JavaScript, Launch, URI and the rest. */
    type: string;
    /** What sets it off, in words, or null when nothing in the document does. */
    trigger: string | null;
    /** What it does, in words: the address, the program, the script's start. */
    detail: string;
    /** The object it's in. */
    object: number | null;
    /** It runs code, starts a program, or reaches outside the file when the document or a page opens. */
    danger: boolean;
}

export interface Script {
    label: string;
    trigger: string | null;
    code: string;
    object: number | null;
}

export interface Attachment {
    name: string;
    description: string;
    /** Where it's attached: the document's list, a note on a page. */
    where: string;
    size: number | null;
    mime: string;
    object: number | null;
    data: Uint8Array | null;
    problem?: string;
    /** What its first bytes say it is, when that's a program or script. */
    runs?: string;
}

export interface Signature {
    field: string;
    filter: string;
    subFilter: string;
    signer: string;
    reason: string;
    location: string;
    date: string;
    byteRange: number[];
    contents: Uint8Array;
    object: number | null;
    /** Where the signed bytes end: anything after it was added after signing. */
    signedTo: number;
    problem?: string;
    /** A timestamp (DocTimeStamp), not a person's signature. */
    timestamp: boolean;
}

export interface Picture {
    object: number;
    stream: Stream;
    width: number;
    height: number;
    bits: number;
    colorSpace: Value | undefined;
    mask: boolean;
    pages: Set<number>;
}

export interface Font {
    object: number | null;
    name: string;
    subtype: string;
    /** Embedded font program: which /FontFile, and the stream. */
    file: { key: string; stream: Stream; object: number | null; subtype: string } | null;
}

export interface Page {
    index: number;
    object: number;
    dict: Dict;
    resources: Dict | null;
    contents: Stream[];
    mediaBox: number[] | null;
    cropBox: number[] | null;
    rotate: number;
}

export interface PdfDocument {
    catalog: Dict | null;
    info: [string, string][];
    pages: Page[];
    /** What the page tree says the count is. */
    claimedPages: number | null;
    actions: Action[];
    scripts: Script[];
    attachments: Attachment[];
    signatures: Signature[];
    pictures: Picture[];
    fonts: Font[];
    xfa: { data: Uint8Array; scripts: number } | null;
    fields: number;
    metadata: { stream: Stream; object: number | null } | null;
    outlines: number;
    linearized: Dict | null;
    /** Every object a reader would see, and those only in older revisions or that the table doesn't list. */
    all: IndirectObject[];
    /** Each object number's current version, as a reader finds it. */
    current: Map<number, IndirectObject>;
    /**
     * Objects a reader would see that nothing refers to: no chain of references from the trailer reaches them, so no
     * reader shows or runs them (pdf-parser's "unreferenced objects"). Those found by place, not by reference, aren't
     * counted: cross-reference streams, object streams, the linearization dictionary and its hint stream.
     */
    unreferenced: IndirectObject[];
    warnings: string[];
    alerts: string[];
}

const n = (v: number) => v.toLocaleString('en-US');
/** Nodes followed through a tree (pages, names, outlines, fields), at most: each is an object of its own, but a file can be huge. */
const MAX_NODES = 200_000;
/** How deep a value is searched for actions. */
const MAX_VALUE_DEPTH = 24;
/** Decoded scripts, files and the like, at most, each. */
const STREAM_LIMIT = 1 << 27;
const first = (text: string, room = 120) => {
    const line = text.replace(/\s+/g, ' ').trim();
    return line.length > room ? `${line.slice(0, room - 1)}…` : line;
};

const ANNOTATION_TRIGGERS: Record<string, string> = {
    E: 'when the pointer moves onto',
    X: 'when the pointer leaves',
    D: 'when the mouse is pressed on',
    U: 'when the mouse is released on',
    Fo: 'when focus moves to',
    Bl: 'when focus leaves',
    PO: 'when the page opens, for',
    PC: 'when the page closes, for',
    PV: 'when the page comes into view, for',
    PI: 'when the page goes out of view, for',
};
const DOCUMENT_TRIGGERS: Record<string, string> = {
    WC: 'before it closes',
    WS: 'before it’s saved',
    DS: 'after it’s saved',
    WP: 'before it’s printed',
    DP: 'after it’s printed',
};
const FIELD_TRIGGERS: Record<string, string> = {
    K: 'as someone types in',
    F: 'before showing the value of',
    V: 'when the value changes, to check',
    C: 'when another field changes, to work out',
};
/** What each kind of action does, in words. */
export const ACTION_TYPES: Record<string, string> = {
    GoTo: 'Goes to a place in the document',
    GoToR: 'Opens another file',
    GoToE: 'Opens an attached file',
    GoToDp: 'Goes to a document part',
    Launch: 'Starts a program or opens a file',
    Thread: 'Goes to an article',
    URI: 'Opens a web address',
    Sound: 'Plays a sound',
    Movie: 'Plays a movie',
    Hide: 'Shows or hides annotations',
    Named: 'Does something the reader names (next page, print)',
    SubmitForm: 'Sends the form’s data somewhere',
    ResetForm: 'Clears the form',
    ImportData: 'Fills the form from a file',
    JavaScript: 'Runs JavaScript',
    SetOCGState: 'Shows or hides layers',
    Rendition: 'Plays media (and may run JavaScript)',
    Trans: 'Updates the display with a transition',
    GoTo3DView: 'Changes a 3D view',
    RichMediaExecute: 'Sends a command to embedded media (Flash)',
};

/** A file specification (section 7.11): a string, or a dictionary with names for each system, a URL, or the file itself. */
function fileName(r: Resolver, v: Value | undefined): string {
    const f = r.get(v);
    if (f instanceof Str) return textString(f.bytes);
    if (f instanceof Dict) {
        for (const key of ['UF', 'F', 'Unix', 'DOS', 'Mac']) {
            const s = r.get(f.get(key));
            if (s instanceof Str) return textString(s.bytes);
        }
    }
    return '';
}

/** Paths a reader on Windows would reach over the network, sending the user's sign-in hash to the server (NTLM). */
const remote = (path: string) => /^(\\\\|\/\/)[^\\/]|^(file|smb):\/\/[^/]/i.test(path.trim());

export function readDocument(file: PdfFile): PdfDocument {
    const r = file.resolver;
    const warnings: string[] = [];
    const alerts: string[] = [];
    const actions: Action[] = [];
    const scripts: Script[] = [];
    const attachments: Attachment[] = [];
    const signatures: Signature[] = [];
    const pictures = new Map<number, Picture>();
    const fonts = new Map<Dict, Font>();
    /** Where each action dictionary was set off from, when a reader would reach it. */
    const triggers = new Map<Dict, string>();
    const actionObject = new Map<Dict, number>();
    const attached = new Set<Dict>();
    /** Each RichMedia annotation: where it is, when it plays, and what. */
    const richMedia: { where: string; when: string; plays: string[] }[] = [];

    const catalog = r.dict(file.trailer.get('Root'));
    // A catalog in an object stream that's still encrypted isn't missing.
    if (!catalog && r.sealedObjects) {
        if (!file.trailer.has('Root')) warnings.push('Its trailer has no /Root: a reader has no document to show.');
    } else if (!catalog)
        warnings.push(file.trailer.has('Root') ? 'Its trailer’s /Root doesn’t lead to a catalog: a reader has no document to show.' : 'Its trailer has no /Root: a reader has no document to show.');
    else if (catalog.name('Type') !== 'Catalog') warnings.push(`Its /Root is a ${catalog.name('Type') ?? 'dictionary with no /Type'}, not a catalog.`);

    // Every object: the file's own, and those in object streams, each one's current version found as a reader would.
    const all: IndirectObject[] = [];
    for (const o of file.objects) {
        all.push(o);
        if (o.value instanceof Stream && o.value.dict.name('Type') === 'ObjStm') {
            const read = r.readObjectStream(o.num);
            for (const inner of read.objects) all.push(inner);
            if (read.problem) warnings.push(`${read.problem[0].toUpperCase()}${read.problem.slice(1)}.`);
        }
    }
    const numberOf = new Map<Value, number>();
    const current = new Map<number, IndirectObject>();
    for (const o of all) {
        numberOf.set(o.value, o.num);
        if (o.value instanceof Stream) numberOf.set(o.value.dict, o.num);
    }
    for (const num of new Set(all.map((o) => o.num))) {
        const o = r.object(num);
        if (o) current.set(num, o);
    }
    const ownerOf = (v: Value | undefined): number | null => (v instanceof Ref ? v.num : v !== undefined ? (numberOf.get(v) ?? null) : null);

    // Actions, as a reader reaches them: each, and the ones after it (/Next).
    const actionAt = (v: Value | undefined, trigger: string, seen = new Set<Dict>()) => {
        const d = r.dict(v);
        if (!d || seen.has(d) || seen.size > 1000) return;
        seen.add(d);
        if (!triggers.has(d)) triggers.set(d, trigger);
        const owner = ownerOf(v);
        if (owner !== null) actionObject.set(d, owner);
        const next = r.get(d.get('Next'));
        if (Array.isArray(next)) for (const x of next) actionAt(x, `${trigger}, after another action`, seen);
        else if (next !== undefined) actionAt(d.get('Next'), `${trigger}, after another action`, seen);
    };
    const additional = (aa: Value | undefined, names: Record<string, string>, what: (verb: string) => string) => {
        const d = r.dict(aa);
        if (!d) return;
        for (const e of d.entries) actionAt(e.value, names[e.key] ? what(names[e.key]) : `on its /${e.key} trigger, which PDF doesn’t define`);
    };

    let linearized: Dict | null = null;
    const firstObject = file.objects[0];
    if (firstObject?.value instanceof Dict && firstObject.value.has('Linearized')) linearized = firstObject.value;

    // Found by their place in the file, not by reference: the hint stream is where the linearization dictionary's /H says.
    const hintAt = linearized ? r.number(r.array(linearized.get('H'))[0]) : null;
    const byPlace = (o: IndirectObject) => {
        const type = o.value instanceof Stream ? o.value.dict.name('Type') : null;
        if (type === 'XRef' || type === 'ObjStm') return true;
        if (o.value instanceof Dict && o.value.has('Linearized')) return true;
        return hintAt !== null && !o.from && (o.at === hintAt || o.at === hintAt + file.headerAt);
    };
    // What the references reach, from the trailer (the catalog, the document information, the encryption dictionary)
    // and from the objects found by place (a hint stream's /Length), through every object they lead to. Each object is
    // followed once, so a loop of references ends.
    const reached = new Set<number>();
    {
        const pending: Value[] = [file.trailer, ...[...current.values()].filter(byPlace).map((o) => o.value)];
        for (let steps = 0; pending.length && steps < 20_000_000; steps++) {
            const v = pending.pop()!;
            if (v instanceof Ref) {
                if (reached.has(v.num)) continue;
                reached.add(v.num);
                const o = current.get(v.num);
                if (o) pending.push(o.value);
            } else if (Array.isArray(v)) {
                for (const x of v) if (x instanceof Ref || x instanceof Dict || x instanceof Stream || Array.isArray(x)) pending.push(x);
            } else if (v instanceof Stream) pending.push(v.dict);
            else if (v instanceof Dict) for (const e of v.entries) if (e.value instanceof Ref || e.value instanceof Dict || e.value instanceof Stream || Array.isArray(e.value)) pending.push(e.value);
        }
    }
    // While some objects are encrypted, nobody can say what they refer to.
    const unreferenced = r.sealedObjects ? [] : [...current.values()].filter((o) => !reached.has(o.num) && !byPlace(o)).sort((a, b) => a.num - b.num);

    // The document.
    if (catalog) {
        const open = r.get(catalog.get('OpenAction'));
        if (open instanceof Dict) actionAt(catalog.get('OpenAction'), 'when it opens');
        additional(catalog.get('AA'), DOCUMENT_TRIGGERS, (verb) => verb);
    }

    // Name trees (section 7.9.6): /Names [key value …] at the leaves, /Kids below.
    const nameTree = (root: Value | undefined, each: (key: string, value: Value) => void) => {
        const seen = new Set<Dict>();
        const stack = [root];
        while (stack.length && seen.size < MAX_NODES) {
            const node = r.dict(stack.pop());
            if (!node || seen.has(node)) continue;
            seen.add(node);
            const names = r.array(node.get('Names'));
            for (let i = 0; i + 1 < names.length; i += 2) {
                const k = r.get(names[i]);
                each(k instanceof Str ? textString(k.bytes) : String(k), names[i + 1]);
            }
            for (const kid of r.array(node.get('Kids'))) stack.push(kid);
        }
    };
    const names = r.dict(catalog?.get('Names'));
    if (names) {
        nameTree(names.get('JavaScript'), (key, value) => actionAt(value, `when it opens (the document-level script “${key}”)`));
        nameTree(names.get('EmbeddedFiles'), (key, value) => attach(value, key, 'the document’s attachments'));
    }

    // The pages (section 7.7.3): a tree of /Pages nodes with /Kids, /Page objects at the leaves. Resources, the media
    // box and the rotation are inherited from the nodes above.
    const pages: Page[] = [];
    let claimedPages: number | null = null;
    {
        const root = r.dict(catalog?.get('Pages'));
        claimedPages = root ? r.number(root.get('Count')) : null;
        const seen = new Set<Dict>();
        const walk = (v: Value | undefined, inherited: { resources: Dict | null; mediaBox: number[] | null; cropBox: number[] | null; rotate: number }, depth: number) => {
            const node = r.dict(v);
            if (!node || seen.size >= MAX_NODES) return;
            if (seen.has(node)) {
                warnings.push('Its page tree goes round in a loop: a page tree node is its own ancestor, or a page is in it twice. A reader that doesn’t check never stops.');
                return;
            }
            seen.add(node);
            const box = (key: string) => {
                const b = r.array(node.get(key)).map((x) => r.number(x));
                return b.length === 4 && b.every((x) => x !== null) ? (b as number[]) : null;
            };
            const here = {
                resources: r.dict(node.get('Resources')) ?? inherited.resources,
                mediaBox: box('MediaBox') ?? inherited.mediaBox,
                cropBox: box('CropBox') ?? inherited.cropBox,
                rotate: r.number(node.get('Rotate')) ?? inherited.rotate,
            };
            const type = node.name('Type');
            const kids = node.get('Kids');
            if (type === 'Pages' || (type !== 'Page' && kids !== undefined)) {
                if (depth > 256) {
                    warnings.push('Its page tree is more than 256 levels deep: no real file needs that.');
                    return;
                }
                for (const kid of r.array(kids)) walk(kid, here, depth + 1);
                return;
            }
            const contents = r.get(node.get('Contents'));
            const streams = (contents instanceof Stream ? [contents] : Array.isArray(contents) ? contents.map((c) => r.stream(c)) : []).filter((s): s is Stream => s !== null);
            pages.push({
                index: pages.length,
                object: ownerOf(v) ?? -1,
                dict: node,
                resources: here.resources,
                contents: streams,
                mediaBox: here.mediaBox,
                cropBox: here.cropBox,
                rotate: here.rotate,
            });
        };
        if (root) walk(catalog!.get('Pages'), { resources: null, mediaBox: null, cropBox: null, rotate: 0 }, 0);
        if (claimedPages !== null && claimedPages !== pages.length && !r.sealedObjects)
            warnings.push(`Its page tree says it has ${n(claimedPages)} ${claimedPages === 1 ? 'page' : 'pages'}, but ${n(pages.length)} ${pages.length === 1 ? 'is' : 'are'} in it.`);
    }

    // Each page's actions, notes and what it draws.
    for (const page of pages) {
        const where = `page ${page.index + 1}`;
        additional(page.dict.get('AA'), { O: 'opens', C: 'closes' }, (verb) => `when ${where} ${verb}`);
        for (const a of r.array(page.dict.get('Annots'))) {
            const annot = r.dict(a);
            if (!annot) continue;
            const subtype = annot.name('Subtype') ?? 'annotation';
            const what = subtype === 'Link' ? 'a link' : subtype === 'Widget' ? 'a form field' : `a ${subtype} note`;
            if (annot.has('A')) actionAt(annot.get('A'), `when ${what} on ${where} is clicked`);
            additional(annot.get('AA'), ANNOTATION_TRIGGERS, (verb) => `${verb} ${what} on ${where}`);
            if (subtype === 'FileAttachment') attach(annot.get('FS'), '', `a note on ${where}`);
            if (subtype === 'RichMedia') richMediaAt(annot, where);
        }
        collectResources(page.resources, page.index, new Set());
    }

    // Rich media (Adobe's Extension Level 3 to ISO 32000, as Acrobat 9 to 11 played it): a RichMedia annotation's
    // /RichMediaContent has its files in /Assets, a name tree of file specifications, and /Configurations whose
    // /Instances each name the /Asset they play (a Flash movie, mostly); /RichMediaSettings /Activation /Condition says
    // when it starts: when the page opens (PO), comes into view (PV), or when it's clicked (XA, the default).
    function richMediaAt(annot: Dict, where: string) {
        const content = r.dict(annot.get('RichMediaContent'));
        const condition = r.dict(r.dict(annot.get('RichMediaSettings'))?.get('Activation'))?.name('Condition') ?? 'XA';
        const when =
            { PO: `when ${where} opens`, PV: `when ${where} comes into view`, XA: `when it’s clicked, on ${where}` }[condition] ??
            `on ${where}, on /${condition}, which isn’t a condition the extension defines`;
        const names = new Map<Dict, string>();
        nameTree(content?.get('Assets'), (key, value) => {
            const spec = r.dict(value);
            if (spec) names.set(spec, key);
        });
        const plays: string[] = [];
        for (const c of r.array(content?.get('Configurations')))
            for (const i of r.array(r.dict(c)?.get('Instances'))) {
                const instance = r.dict(i);
                const spec = r.dict(instance?.get('Asset'));
                if (!instance || !spec) continue;
                const kind = instance.name('Subtype') ?? r.dict(c)?.name('Subtype') ?? 'media';
                const name = names.get(spec) ?? fileName(r, spec);
                attach(instance.get('Asset'), name, `the ${kind === 'Flash' ? 'Flash movie' : `${kind} file`} a RichMedia annotation plays ${when}`);
                plays.push(`“${name || '?'}” (${kind})`);
            }
        for (const [spec, key] of names) attach(spec, key, `a file a RichMedia annotation on ${where} uses`);
        richMedia.push({ where, when, plays });
    }

    // Pictures and fonts, through resources (and the forms inside them).
    function collectResources(resources: Dict | null, page: number, seen: Set<Dict>) {
        if (!resources || seen.has(resources) || seen.size > 2000) return;
        seen.add(resources);
        const xobjects = r.dict(resources.get('XObject'));
        for (const e of xobjects?.entries ?? []) {
            const s = r.stream(e.value);
            const num = ownerOf(e.value);
            if (!s || num === null) continue;
            const subtype = s.dict.name('Subtype');
            if (subtype === 'Image') {
                const known = pictures.get(num);
                if (known) known.pages.add(page);
                else
                    pictures.set(num, {
                        object: num,
                        stream: s,
                        width: r.number(s.dict.get('Width')) ?? 0,
                        height: r.number(s.dict.get('Height')) ?? 0,
                        bits: r.number(s.dict.get('BitsPerComponent')) ?? 8,
                        colorSpace: r.get(s.dict.get('ColorSpace')),
                        mask: r.get(s.dict.get('ImageMask')) === true,
                        pages: new Set([page]),
                    });
            } else if (subtype === 'Form') collectResources(r.dict(s.dict.get('Resources')), page, seen);
        }
        const fontDict = r.dict(resources.get('Font'));
        for (const e of fontDict?.entries ?? []) {
            const f = r.dict(e.value);
            if (!f || fonts.has(f)) continue;
            const subtype = f.name('Subtype') ?? '';
            // A composite font's glyphs are in its descendant.
            const descendant = subtype === 'Type0' ? r.dict(r.array(f.get('DescendantFonts'))[0]) : null;
            const descriptor = r.dict((descendant ?? f).get('FontDescriptor'));
            let embedded: Font['file'] = null;
            for (const key of ['FontFile', 'FontFile2', 'FontFile3']) {
                const s = r.stream(descriptor?.get(key));
                if (s) embedded = { key, stream: s, object: ownerOf(descriptor?.get(key)), subtype: s.dict.name('Subtype') ?? '' };
            }
            fonts.set(f, { object: ownerOf(e.value), name: f.name('BaseFont') ?? e.key, subtype, file: embedded });
            if (subtype === 'Type3') collectResources(r.dict(f.get('Resources')), page, seen);
        }
    }

    // Bookmarks (section 12.3.3): a list of items, each with /First, /Next and an action or destination.
    let outlines = 0;
    {
        const root = r.dict(catalog?.get('Outlines'));
        const seen = new Set<Dict>();
        const stack: (Value | undefined)[] = root ? [root.get('First')] : [];
        while (stack.length && seen.size < MAX_NODES) {
            const item = r.dict(stack.pop());
            if (!item || seen.has(item)) continue;
            seen.add(item);
            outlines++;
            const title = r.get(item.get('Title'));
            if (item.has('A')) actionAt(item.get('A'), `when the bookmark “${title instanceof Str ? first(textString(title.bytes), 60) : '?'}” is clicked`);
            stack.push(item.get('Next'), item.get('First'));
        }
    }

    // The form (section 12.7): its fields, each field's actions, signatures, and an XFA form.
    let fieldCount = 0;
    let xfa: PdfDocument['xfa'] = null;
    const acroForm = r.dict(catalog?.get('AcroForm'));
    if (acroForm) {
        const seen = new Set<Dict>();
        const visit = (v: Value | undefined, parentName: string, depth: number) => {
            const field = r.dict(v);
            if (!field || seen.has(field) || seen.size >= MAX_NODES || depth > 64) return;
            seen.add(field);
            const t = r.get(field.get('T'));
            const name = [parentName, t instanceof Str ? textString(t.bytes) : ''].filter(Boolean).join('.');
            if (field.has('T')) fieldCount++;
            additional(field.get('AA'), FIELD_TRIGGERS, (verb) => `${verb} the field “${name || '?'}”`);
            if (field.has('A')) actionAt(field.get('A'), `when the field “${name || '?'}” is clicked`);
            if ((field.name('FT') ?? '') === 'Sig') readSignature(field.get('V'), name);
            for (const kid of r.array(field.get('Kids'))) visit(kid, name, depth + 1);
        };
        for (const f of r.array(acroForm.get('Fields'))) visit(f, '', 0);
        const x = r.get(acroForm.get('XFA'));
        const parts = x instanceof Stream ? [x] : Array.isArray(x) ? x.filter((_, i) => i % 2 === 1).map((p) => r.stream(p)) : [];
        const decoded = parts
            .filter((s): s is Stream => s !== null)
            .map((s) => r.decode(s, STREAM_LIMIT))
            .filter((d) => !d.sealed)
            .map((d) => d.data);
        if (decoded.length) {
            const data = new Uint8Array(decoded.reduce((sum, d) => sum + d.length, 0));
            let at = 0;
            for (const d of decoded) {
                data.set(d, at);
                at += d.length;
            }
            const text = new TextDecoder('latin1').decode(data);
            xfa = { data, scripts: (text.match(/<script\b/gi) ?? []).length };
        }
    }

    function readSignature(v: Value | undefined, field: string) {
        const sig = r.dict(v);
        if (!sig) return;
        const str = (key: string) => {
            const s = r.get(sig.get(key));
            return s instanceof Str ? textString(s.bytes) : '';
        };
        const byteRange = r.array(sig.get('ByteRange')).map((x) => r.number(x) ?? -1);
        const contentsValue = r.get(sig.get('Contents'));
        const contents = contentsValue instanceof Str ? contentsValue.bytes : new Uint8Array(0);
        const s: Signature = {
            field,
            filter: sig.name('Filter') ?? '',
            subFilter: sig.name('SubFilter') ?? '',
            signer: str('Name'),
            reason: str('Reason'),
            location: str('Location'),
            date: dateString(str('M')) ?? str('M'),
            byteRange,
            contents: derLength(contents),
            object: ownerOf(v),
            signedTo: -1,
            timestamp: sig.name('Type') === 'DocTimeStamp',
        };
        // /ByteRange: [start length start length], the bytes signed, around the /Contents string that holds the signature.
        const [a, b, c, d] = byteRange;
        if (byteRange.length !== 4 || byteRange.some((x) => !Number.isSafeInteger(x) || x < 0)) s.problem = 'its /ByteRange isn’t four numbers, so what it signs can’t be told';
        else if (a !== 0) s.problem = `its signed bytes start at ${n(a)}, not at the file’s start: the bytes before aren’t signed`;
        else if (c + d > file.data.length) s.problem = `its /ByteRange runs to ${n(c + d)}, past the file’s end at ${n(file.data.length)}`;
        else {
            s.signedTo = c + d;
            if (contentsValue instanceof Str && contentsValue.at >= 0 && (contentsValue.at !== a + b || contentsValue.end !== c))
                s.problem = `the gap its /ByteRange leaves (${n(a + b)} to ${n(c)}) isn’t where its /Contents is (${n(contentsValue.at)} to ${n(contentsValue.end)}): other bytes are left out of what’s signed`;
        }
        signatures.push(s);
    }

    // Attachments (section 7.11.4): a file specification whose /EF holds the file, with its size and checksum in /Params.
    function attach(v: Value | undefined, key: string, where: string) {
        const spec = r.dict(v);
        if (!spec || attached.has(spec)) return;
        attached.add(spec);
        const ef = r.dict(spec.get('EF'));
        const streamValue = ef?.get('UF') ?? ef?.get('F');
        const stream = r.stream(streamValue);
        const description = r.get(spec.get('Desc'));
        const name = fileName(r, spec) || key || 'attachment';
        const a: Attachment = {
            name,
            description: description instanceof Str ? textString(description.bytes) : '',
            where,
            size: null,
            mime: stream?.dict.name('Subtype') ?? '',
            object: ownerOf(streamValue),
            data: null,
        };
        if (!stream) {
            a.problem = spec.has('EF') ? 'its file isn’t in it' : 'it names a file outside this one, not one inside it';
        } else {
            const decoded = r.decode(stream, STREAM_LIMIT);
            if (decoded.problem) a.problem = decoded.problem;
            a.data = decoded.sealed ? null : decoded.data;
            const params = r.dict(stream.dict.get('Params'));
            const size = r.number(params?.get('Size'));
            a.size = size;
            if (size !== null && size !== decoded.data.length && !decoded.problem) a.problem = `it’s ${n(decoded.data.length)} bytes, not the ${n(size)} its /Params say`;
            const sum = r.get(params?.get('CheckSum'));
            if (sum instanceof Str && sum.sealed === undefined && sum.bytes.length === 16 && !decoded.problem) {
                const actual = md5(decoded.data);
                if (!actual.every((b, i) => b === sum.bytes[i])) a.problem = 'its MD5 isn’t the checksum its /Params give: it was changed after it was attached, or is damaged';
            }
            const sig = decoded.sealed ? null : signature(decoded.data);
            if (sig?.runs) a.runs = sig.name;
        }
        attachments.push(a);
    }

    // The sweep: every object a reader sees, for actions and attachments wherever they are.
    const visitValue = (v: Value, owner: number, depth: number, seen: Set<Value>) => {
        if (depth > MAX_VALUE_DEPTH || v === null || typeof v !== 'object' || seen.has(v)) return;
        seen.add(v);
        if (Array.isArray(v)) {
            for (const x of v) if (x !== null && typeof x === 'object' && !(x instanceof Ref)) visitValue(x, owner, depth + 1, seen);
            return;
        }
        const d = v instanceof Stream ? v.dict : v instanceof Dict ? v : null;
        if (!d) return;
        const s = d.name('S');
        if ((s && ACTION_TYPES[s]) || d.has('JS')) {
            if (!actionObject.has(d)) actionObject.set(d, owner);
            sweptActions.add(d);
        }
        if (d.name('Type') === 'Filespec' && d.has('EF')) attach(d, '', 'not attached to anything a reader shows');
        for (const e of d.entries) if (e.value !== null && typeof e.value === 'object' && !(e.value instanceof Ref)) visitValue(e.value, owner, depth + 1, seen);
    };
    const sweptActions = new Set<Dict>();
    for (const o of current.values()) visitValue(o.value, o.num, 0, new Set());
    for (const d of triggers.keys()) sweptActions.add(d);

    // Each action, in words.
    for (const d of sweptActions) {
        const type = d.name('S') ?? (d.has('JS') ? 'JavaScript' : '?');
        const trigger = triggers.get(d) ?? null;
        const object = actionObject.get(d) ?? null;
        let detail = ACTION_TYPES[type] ?? `/S /${type}, which isn’t an action PDF defines`;
        let danger = false;
        const opening = trigger !== null && /^when (it|page \d+) opens|^when the page opens/.test(trigger);
        switch (type) {
            case 'JavaScript':
            case 'Rendition': {
                const js = r.get(d.get('JS'));
                if (js === undefined && type === 'Rendition') break;
                let code = '';
                if (js instanceof Str) code = textString(js.bytes);
                else if (js instanceof Stream) {
                    const decoded = r.decode(js, STREAM_LIMIT);
                    code = decoded.sealed ? SEALED : textString(decoded.data);
                }
                scripts.push({ label: trigger ?? 'not run by anything in the document', trigger, code, object });
                detail = code ? `JavaScript: ${first(code)}` : 'JavaScript, with no code';
                danger = trigger !== null && code.trim().length > 0;
                break;
            }
            case 'Launch': {
                const win = r.dict(d.get('Win'));
                const program = win ? fileName(r, win.get('F')) : fileName(r, d.get('F'));
                const params = win ? r.get(win.get('P')) : undefined;
                detail = `Starts “${program || '?'}”${params instanceof Str ? ` with “${first(textString(params.bytes), 200)}”` : ''}`;
                // Acrobat's own documents opened each other this way (SimCity 2000's manual opens MAIN.PDF): a PDF
                // opened with nothing passed to it is a link to another document, not a program run.
                danger = !(/\.pdf$/i.test(program) && !(params instanceof Str && textString(params.bytes).trim())) || remote(program);
                break;
            }
            case 'URI': {
                const uri = r.get(d.get('URI'));
                const address = uri instanceof Str ? textString(uri.bytes) : '';
                detail = `Opens ${address ? `“${first(address, 200)}”` : 'a web address it doesn’t give'}`;
                danger = opening || remote(address);
                break;
            }
            case 'SubmitForm': {
                const to = fileName(r, d.get('F'));
                detail = `Sends the form’s data to “${to || '?'}”`;
                danger = opening || remote(to);
                break;
            }
            case 'GoToR':
            case 'GoToE':
            case 'ImportData': {
                const target = fileName(r, d.get('F'));
                detail = `${ACTION_TYPES[type]}: “${target || (type === 'GoToE' ? 'an attached file' : '?')}”`;
                danger = opening || remote(target);
                break;
            }
            case 'Named':
                detail = `Does the reader’s “${d.name('N') ?? '?'}”`;
                break;
        }
        actions.push({ type, trigger, detail, object, danger });
    }
    actions.sort((x, y) => Number(y.danger) - Number(x.danger) || Number(y.trigger !== null) - Number(x.trigger !== null));

    // What to say about them.
    const run = scripts.filter((s) => s.trigger !== null && s.code.trim());
    if (run.length) {
        const onOpen = run.filter((s) => /^when it opens/.test(s.trigger!)).length;
        alerts.push(
            `It has JavaScript a reader would run: ${n(run.length)} ${run.length === 1 ? 'script' : 'scripts'}${onOpen ? `, ${onOpen === run.length ? (run.length === 1 ? 'which runs' : 'all run') : `${n(onOpen)} of them`} as soon as it opens` : ''}. Acrobat and other readers run a PDF’s JavaScript; it’s how most malicious PDFs attack. The code is under Preview, and Contents.`
        );
    }
    const launches = actions.filter((a) => a.type === 'Launch');
    const where = (list: Action[]) => list.map((a) => `${a.detail.replace(/^Starts /, '')}, ${a.trigger ?? 'though nothing sets it off'}`).join('; ');
    const programs = launches.filter((a) => a.danger);
    if (programs.length) alerts.push(`It starts a program or opens a file outside it (a Launch action): ${where(programs)}.`);
    const documents = launches.filter((a) => !a.danger);
    if (documents.length)
        warnings.push(`It opens other PDFs outside it with Launch actions: ${where(documents)}. Readers ask before following one, since a Launch action can as well start a program.`);
    const reaching = actions.filter((a) => a.danger && ['URI', 'SubmitForm', 'GoToR', 'GoToE', 'ImportData'].includes(a.type));
    for (const a of reaching.slice(0, 5)) {
        const path = /“(.*)”/.exec(a.detail)?.[1] ?? '';
        alerts.push(
            remote(path)
                ? `${a.detail}, ${a.trigger ?? 'though nothing sets it off'}: that’s a network path, and Windows sends the user’s sign-in hash to a server it opens a file from.`
                : `${a.detail} ${a.trigger}: it reaches outside the file without anyone clicking anything (to tell someone it’s been opened, or to fetch more).`
        );
    }
    const idle = scripts.filter((s) => s.trigger === null && s.code.trim());
    if (idle.length)
        warnings.push(`It holds ${n(idle.length)} ${idle.length === 1 ? 'script' : 'scripts'} nothing in the document runs: left over, or there for a reader that runs whatever it finds.`);
    for (const a of attachments)
        if (a.runs) alerts.push(`Its attachment “${a.name}” is a ${a.runs}: opening it from the reader would run it.`);
        else if (/\.(exe|scr|com|pif|bat|cmd|vbs|vbe|js|jse|wsf|wsh|hta|ps1|msi|lnk|dll|cpl|jar|docm|xlsm|pptm)$/i.test(a.name))
            alerts.push(`Its attachment is named “${a.name}”: a kind of file that runs when it’s opened.`);
    for (const a of attachments) if (a.problem && a.data) warnings.push(`The attachment “${a.name}”: ${a.problem}.`);
    if (xfa?.scripts) alerts.push(`Its XFA form has ${n(xfa.scripts)} ${xfa.scripts === 1 ? 'script' : 'scripts'} in it, which Acrobat runs as the form is shown.`);
    if (xfa) warnings.push('It has an XFA form (XML inside the PDF, which only Acrobat draws): other readers show the PDF’s own pages, which can be different.');
    const movies = richMedia.filter((m) => m.plays.length);
    if (movies.length)
        warnings.push(
            `It has Flash or other rich media (RichMedia): ${movies
                .slice(0, 3)
                .map((m) => `${m.plays.join(', ')}, played ${m.when}`)
                .join('; ')}. Flash players were a common way in, and readers no longer play it; its files are under Contents, where a Flash movie can be played in Ruffle.`
        );
    else if (richMedia.length || actions.some((a) => a.type === 'RichMediaExecute') || [...current.values()].some((o) => o.value instanceof Dict && o.value.name('Subtype') === 'RichMedia'))
        warnings.push('It has Flash or other rich media (RichMedia): Flash players were a common way in, and readers no longer play it.');

    // Signatures: anything added after the bytes they sign.
    for (const s of signatures) {
        if (s.problem) warnings.push(`Its ${s.timestamp ? 'timestamp' : 'signature'} in “${s.field}”: ${s.problem}.`);
        else if (s.signedTo < file.data.length) {
            const after = file.objects.filter((o) => o.at >= s.signedTo);
            const kinds = [...new Set(after.map((o) => kindOf(o.value)).filter((k) => !['Signature', 'Timestamp', 'XRef stream', 'Object stream', 'DSS'].includes(k)))];
            if (after.length && kinds.length)
                warnings.push(
                    `${n(after.length)} ${after.length === 1 ? 'object was' : 'objects were'} added after it was signed in “${s.field}” (${kinds.slice(0, 6).join(', ')}): what it shows now may not be what was signed. Changing a signed file this way is how “shadow attacks” fool readers.`
                );
        }
    }

    // The document information (section 14.3.3).
    const info: [string, string][] = [];
    const infoDict = r.dict(file.trailer.get('Info'));
    for (const e of infoDict?.entries ?? []) {
        const v = r.get(e.value);
        if (v instanceof Str && v.sealed !== undefined) continue;
        const text = v instanceof Str ? textString(v.bytes) : v instanceof Name ? v.value : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';
        if (!text) continue;
        info.push([e.key, /Date$/.test(e.key) ? (dateString(text) ?? text) : text]);
    }

    const metaValue = catalog?.get('Metadata');
    const metaStream = r.stream(metaValue);
    return {
        catalog,
        info,
        pages,
        claimedPages,
        actions,
        scripts,
        attachments,
        signatures,
        pictures: [...pictures.values()],
        fonts: [...fonts.values()],
        xfa,
        fields: fieldCount,
        metadata: metaStream ? { stream: metaStream, object: ownerOf(metaValue) } : null,
        outlines,
        linearized,
        all,
        current,
        unreferenced,
        warnings,
        alerts,
    };
}

/** A signature's /Contents is padded with zeros to the room left for it: the DER value, without them. */
function derLength(bytes: Uint8Array): Uint8Array {
    if (bytes[0] !== 0x30) return bytes;
    const l = bytes[1];
    if (l < 0x80) return bytes.subarray(0, Math.min(bytes.length, 2 + l));
    const count = l & 0x7f;
    if (count < 1 || count > 4) return bytes;
    let length = 0;
    for (let i = 0; i < count; i++) length = length * 256 + bytes[2 + i];
    return bytes.subarray(0, Math.min(bytes.length, 2 + count + length));
}

/** What an object is, in a few words: its /Type, or what it looks like. */
export function kindOf(v: Value): string {
    const d = v instanceof Stream ? v.dict : v instanceof Dict ? v : null;
    if (!d)
        return v === null
            ? 'null'
            : Array.isArray(v)
              ? 'Array'
              : typeof v === 'number'
                ? 'Number'
                : v instanceof Str
                  ? 'String'
                  : v instanceof Name
                    ? 'Name'
                    : typeof v === 'boolean'
                      ? 'Boolean'
                      : 'Value';
    const type = d.name('Type');
    const subtype = d.name('Subtype') ?? d.name('S');
    switch (type) {
        case 'XRef':
            return 'XRef stream';
        case 'ObjStm':
            return 'Object stream';
        case 'Sig':
            return 'Signature';
        case 'DocTimeStamp':
            return 'Timestamp';
        case 'XObject':
            return subtype === 'Image' ? 'Picture' : subtype === 'Form' ? 'Form XObject' : 'XObject';
        case 'Font':
            return `Font${subtype ? ` (${subtype})` : ''}`;
        case 'Annot':
            return `Annotation${subtype ? ` (${subtype})` : ''}`;
        case 'Action':
            return `Action${subtype ? ` (${subtype})` : ''}`;
        case 'EmbeddedFile':
            return 'Attached file';
    }
    if (type) return type;
    if (d.has('Linearized')) return 'Linearization';
    if (subtype === 'Image') return 'Picture';
    if (subtype === 'Form') return 'Form XObject';
    if (d.has('S') && ACTION_TYPES[d.name('S') ?? '']) return `Action (${d.name('S')})`;
    if (d.has('JS')) return 'Action (JavaScript)';
    if (d.has('FontFile') || d.has('FontFile2') || d.has('FontFile3')) return 'Font descriptor';
    if (d.has('Length1') || d.has('Length2')) return 'Font program';
    if (v instanceof Stream) return d.has('Subtype') ? `Stream (${subtype})` : 'Stream';
    return 'Dictionary';
}
