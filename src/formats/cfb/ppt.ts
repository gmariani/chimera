import { bytesLabel, field } from '../../core/bytes';
import { Budget, FieldReader, glimpse, h, n, notBrokenDown, plural, quoted, textOf } from '../../core/field-reader';
import { inflate } from '../../core/inflate';
import { placeable } from '../metafile/inside';
import type { StreamLayout } from './msg';
import { type ArtPicture, isOfficeArt, readOfficeArt, unpackPicture } from './office-art';
import { Deck, type Page, type Rec, recordAt, recordsIn, type Text, u16, u32 } from './ppt-deck';
import { SLIDE_SIZES } from './ppt-names';
import { readRecord, recordHeader, RECORDS, TOP } from './ppt-records';
import { inches } from './ppt-text';

/**
 * PowerPoint presentations up to 2003 (.ppt, and .pps and .pot, the same). The PowerPoint Document stream is a row of
 * objects: the document, each master, slide and page of notes, embedded data. Each is a record that holds records. A save
 * may only add the objects that changed at the end, then a directory of where they are and a record of the save, which
 * points to the one before: what the older saves wrote stays in the file until it's saved whole. The Current User stream
 * says where the last save's record is; the Pictures stream has the pictures, one after another.
 *
 * PowerPoint 95 has a stream of the same name with a row of records too, whose 16-byte headers and many of whose numbers
 * differ. PowerPoint 4.0's stream, PP40, is something else again, and isn't read.
 *
 * See [MS-PPT], "PowerPoint (.ppt) Binary File Format" (https://learn.microsoft.com/openspecs/office_file_formats/ms-ppt);
 * [MS-ODRAW] for the drawings, [MS-OFFCRYPTO] for the encryption header. PowerPoint 95's records were worked out from a
 * file.
 */

export interface PresentationEntry {
    name: string;
    /** The stream it's in, and where. */
    stream: 'PowerPoint Document' | 'Pictures';
    at: number;
    data: Uint8Array;
    format?: string;
}
export interface Presentation {
    /** The streams explained, by name. */
    layouts: [name: string, layout: StreamLayout][];
    version: string;
    summary: [string, string][];
    /** What the slides say; null when it can't be read. */
    text: string | null;
    entries: PresentationEntry[];
    /** The macro project, a compound file of its own. */
    macros: PresentationEntry | null;
    problems: string[];
    alerts: string[];
    /** It's encrypted, and only how is read. */
    encrypted?: boolean;
}

const DOCUMENT = 'PowerPoint Document';
const USER = 'Current User';
const PICTURES = 'Pictures';
const ENCRYPTED = 0xf3d1c4df;
const PLAIN = 0xe391c05f;

/** The most entries of a kind, and the most bytes all compressed objects may unpack to together. */
const MOST_ENTRIES = 500;
const MOST_UNPACKED = 1 << 28;
const LOCKED = 'Can’t be read without the password.';

/** How an encrypted presentation's objects are found, which isn't encrypted: where each is, and which one says how. Null when it isn't one. */
export function encryptedDeck(main: Uint8Array, user: Uint8Array | null): { objects: ReadonlyMap<number, number>; session: number } | null {
    const deck = new Deck(main, new Budget());
    const current = user ? recordAt(user, 0) : null;
    const known = current?.type === 0x0ff6 && current.to - current.from >= 20;
    if (known) deck.readEdits(u32(user!, current.from + 8));
    if (!deck.edits.length) {
        const last = lastSave(main);
        if (last >= 0) deck.readEdits(last);
    }
    const session = deck.edits[0]?.encryption ?? 0;
    return session || (known && u32(user!, current.from + 4) === ENCRYPTED) ? { objects: deck.persist, session } : null;
}

/** Reads the streams of a presentation; null when the main one isn't one. `unlocked` is for one that was encrypted, and is decrypted. */
export function readPresentation(main: Uint8Array, user: Uint8Array | null, pictures: Uint8Array | null, plainText: Uint8Array | null, budget: Budget, unlocked = false): Presentation | null {
    if (main.length >= 24 && u32(main, 0) === 3 && u32(main, 4) === 0xffff && u32(main, 16) === 0x03e8) return presentation95(main, user, plainText, budget);
    const deck = new Deck(main, budget);
    const problems: string[] = [];
    const out: Presentation = { layouts: [], version: 'PowerPoint 97–2003', summary: [], text: null, entries: [], macros: null, problems, alerts: [] };
    const current = user ? recordAt(user, 0) : null;
    const known = current?.type === 0x0ff6 && current.to - current.from >= 20;
    // PowerPoint 2002 leaves the first number even on encrypted files: a save with an encryption record says so too.
    let last = known ? u32(user!, current.from + 8) : -1;
    if (known) problems.push(...deck.readEdits(last));
    else
        problems.push(
            user
                ? 'Its Current User stream doesn’t hold the record that says where the last save is: the last one found is used.'
                : 'It has no Current User stream, which says where the last save is: the last one found is used.'
        );
    if (!deck.edits.length) {
        last = lastSave(main);
        if (last >= 0) deck.readEdits(last);
    }
    const locked = (known && u32(user!, current.from + 4) === ENCRYPTED) || !!deck.edits[0]?.encryption;
    if (user) out.layouts.push([USER, currentUserLayout(user, deck)]);
    if (locked && !unlocked) return encrypted(out, deck, pictures);

    const at = deck.persist.get(deck.edits[0]?.document || 1);
    let document = at === undefined ? null : recordAt(main, at);
    if (document?.type !== 0x03e8) {
        document = null;
        for (const r of recordsIn(main, 0, main.length)) if (r.type === 0x03e8) document = r;
        if (!document && !deck.edits.length) return null;
        if (deck.edits.length)
            problems.push(
                `Its directory of objects ${at === undefined ? 'doesn’t have the document' : `puts the document at ${n(at)}, but it isn’t there`}${document ? `: the one at ${n(document.at)} is used` : ''}.`
            );
    }
    if (document) deck.readDocument(document);
    const lost = [...deck.slides].filter((s) => s.at === undefined || recordAt(main, s.at)?.type !== 0x03ee).length;
    if (lost) problems.push(`${lost === 1 ? 'A slide it lists isn’t' : `${n(lost)} of the slides it lists aren’t`} where its directory of objects says.`);

    // The pictures' stream is read first: how many it has is known even when there's no room left to show the rest.
    const found: ArtPicture[] = [];
    if (pictures?.length) out.layouts.push([PICTURES, picturesLayout(pictures, deck, found, problems)]);
    out.layouts.unshift([DOCUMENT, documentLayout(deck)]);
    if (deck.short.size) problems.push(`Some of its records are shorter than what they hold: ${[...deck.short].slice(0, 5).join(', ')}.`);

    const notes = new Map<number, Page>();
    for (const page of deck.notes) if (page.at !== undefined) notes.set(notesFor(main, page), page);
    const first = document ? firstNumber(main, document) : 1;
    const slides = document ? slidesText(deck, notes, first) : null;
    out.text = slides?.text ?? null;
    out.summary = summary(deck, slides?.noted ?? 0, document);
    out.alerts = alerts(deck);
    collect(out, deck, pictures, found);
    return out;
}

/** The last record of a save in the stream: they're 28 or 32 bytes and their directory is before them. */
function lastSave(data: Uint8Array): number {
    for (let at = data.length - 36; at >= 0; at--)
        if (data[at + 2] === 0xf5 && data[at + 3] === 0x0f && u16(data, at) === 0 && (u32(data, at + 4) === 28 || u32(data, at + 4) === 32) && u32(data, at + 20) < data.length) return at;
    return -1;
}

/** Which slide some notes are for, by its ID. */
const notesFor = (data: Uint8Array, page: Page) => {
    const r = recordAt(data, page.at!);
    const atom = r && [...recordsIn(data, r.from, r.to)].find((x) => x.type === 0x03f1);
    return atom ? u32(data, atom.from) : 0;
};
const firstNumber = (data: Uint8Array, document: Rec) => {
    const atom = recordAt(data, document.from, document.to);
    return atom?.type === 0x03e9 && atom.to - atom.from >= 40 ? u16(data, atom.from + 32) : 1;
};

function currentUserLayout(data: Uint8Array, deck: Deck): StreamLayout {
    const r = new FieldReader(data, 0);
    const rec = recordAt(data, 0);
    let name = '';
    if (rec?.type === 0x0ff6 && rec.to - rec.from >= 20)
        r.group(
            'Current user',
            'CurrentUserAtom',
            () => {
                recordHeader(r);
                r.u32('Size of these numbers', 'size', { note: 'How many bytes from here to the user’s name: always 20.', show: bytesLabel });
                r.pick('Encrypted', 'headerToken', 4, { [PLAIN]: 'No', [ENCRYPTED]: 'Yes' }, 'One of two numbers that say whether the file is encrypted.');
                r.u32('Last save', 'offsetToCurrentEdit', { note: 'Where in the PowerPoint Document stream the record of the last save is.', show: (v) => `At ${n(v)}` });
                const length = r.u16('Name’s length', 'lenUserName', { note: 'How many characters the user’s name has.' });
                r.u16('File’s version', 'docFileVersion', { note: 'Always 0x03F4, 1012.', hex: true });
                r.u8('Major version', 'majorVersion', { note: 'The format’s version: always 3.' });
                r.u8('Minor version', 'minorVersion', { note: 'The format’s version: always 0.' });
                r.u16('Unused', 'unused', { note: 'Ignored.' });
                const room = (size: number) => r.at + size <= data.length;
                if (length && room(length)) {
                    name = textOf(data.subarray(r.at, r.at + length));
                    r.fixed('User, as ANSI', 'ansiUserName', length, 'Who saved the file last, in the code page of the computer it was saved on.');
                }
                if (room(4)) r.pick('Masters', 'relVersion', 4, { 8: 'One or more', 9: 'More than one' }, 'How many masters the file can have: 8 for a file PowerPoint 97 can read whole.');
                // The specification has it inside the record. PowerPoint leaves it out of the record's size.
                if (length && room(length * 2)) name = r.utf16('User', 'unicodeUserName', length, 'Who saved the file last, in UTF-16. It’s the one that counts.');
                return name ? quoted(name) : undefined;
            },
            'Where the last save is, and who made it.'
        );
    if (r.at < data.length) {
        const zeros = data.subarray(r.at).every((v) => v === 0);
        r.bytes(zeros ? 'Zeros' : 'Left over', undefined, data.length - r.at, zeros ? 'Padding.' : 'Bytes after the record. Nothing says what they are.');
    }
    deck.path = [];
    return {
        name: 'Current user',
        term: 'Current User Stream',
        value: name ? quoted(name) : undefined,
        note: 'Where the last save’s record is in the main stream, and who saved it.',
        fields: r.fields,
    };
}

/** Fields that fill `data` between those there: what's between them named. */
function gap(r: FieldReader, to: number, what: string): void {
    if (to <= r.at) return;
    const zeros = r.data.subarray(r.at, to).every((v) => v === 0);
    r.bytes(zeros ? 'Zeros' : 'Not part of any object', undefined, to - r.at, zeros ? 'Padding.' : what);
}

/** What an object is, by what refers to it, and whether a later save replaced it. */
function objectNames(deck: Deck): Map<number, string> {
    const names = new Map<number, string>();
    const name = (persist: number, says: string) => {
        const at = deck.persist.get(persist);
        if (at !== undefined && !names.has(at)) names.set(at, says);
    };
    const settings = deck.document && recordAt(deck.data, deck.document.from, deck.document.to);
    if (settings?.type === 0x03e9 && settings.to - settings.from >= 40) {
        const ref = u32(deck.data, settings.from + 24);
        if (ref) name(ref, 'Notes master');
    }
    deck.slides.forEach((s, i) => name(s.persist, `Slide ${n(i + 1)}`));
    deck.masters.forEach((s, i) => name(s.persist, `Master ${n(i + 1)}`));
    for (const page of deck.notes) {
        const id = page.at === undefined ? 0 : notesFor(deck.data, page);
        name(page.persist, id ? `Notes for ${deck.slide(id)[0].toLowerCase()}${deck.slide(id).slice(1)}` : 'Notes master');
    }
    if (deck.macros) name(deck.macros, 'Macros');
    for (const [id, o] of deck.objects) name(o.persist, deck.object(id));
    return names;
}

/** The main stream: its objects and saves, one after another, and what's between them. */
function documentLayout(deck: Deck): StreamLayout {
    const { data } = deck;
    const r = new FieldReader(data, 0);
    const names = objectNames(deck);
    const starts = [...new Set([...deck.objectAt.keys(), ...deck.edits.flatMap((e) => [e.at, e.directory])])].filter((x) => TOP.has(recordAt(data, x)?.type ?? 0)).sort((a, b) => a - b);
    const saves = deck.edits.length;
    let next = 0;
    while (r.at + 8 <= data.length) {
        const rec = recordAt(data, r.at)!;
        while (next < starts.length && starts[next] <= r.at) next++;
        const following = starts[next] ?? data.length;
        if (!TOP.has(rec.type) || r.at + 8 + rec.size > data.length) {
            gap(r, following, 'Bytes no save refers to: often left from earlier ones, which can still hold old text.');
            continue;
        }
        if (!deck.budget.open) {
            r.push(notBrokenDown(r.at, data.length - r.at, bytesLabel(data.length - r.at)));
            r.at = data.length;
            break;
        }
        const id = deck.objectAt.get(r.at);
        const save = deck.edits.findIndex((e) => e.at === rec.at);
        const directory = deck.edits.findIndex((e) => e.directory === rec.at);
        const which = saves > 1 && save >= 0 ? `Save ${n(saves - save)}` : saves > 1 && directory >= 0 ? `Directory of save ${n(saves - directory)}` : undefined;
        const old = save < 0 && directory < 0 && (id === undefined || deck.persist.get(id) !== rec.at);
        const kind = RECORDS[rec.type];
        const about = names.get(rec.at) ?? which;
        deck.path = [];
        deck.tag = '';
        readRecord(r, data.length, deck, old ? { name: `${kind[1]} (older version)`, note: `${kind[2]} A later save replaced it or left it out, but it’s still in the file.` } : { name: about });
    }
    gap(r, data.length, 'Too short to be a record.');
    return {
        name: 'Presentation',
        term: 'PowerPoint Document Stream',
        value: plural(deck.slides.length, 'slide'),
        note: 'The document, its masters, slides, notes and embedded data, each an object that’s a tree of records, then a directory of where they are.',
        fields: r.fields,
    };
}

/** The pictures' stream: pictures one after another. */
function picturesLayout(data: Uint8Array, deck: Deck, found: ArtPicture[], problems: string[]): StreamLayout {
    const r = new FieldReader(data, 0);
    const starts = [...deck.pictureAt.keys()].sort((a, b) => a - b);
    const past = starts.filter((at) => at + 8 > data.length).length;
    if (past) problems.push(`${past === 1 ? 'A picture its slides use is' : `${n(past)} pictures its slides use are`} said to be past the end of its Pictures stream.`);
    const room = deck.budget.list();
    const given = room.left;
    let next = 0;
    let count = 0;
    while (r.at + 8 <= data.length) {
        while (next < starts.length && starts[next] <= r.at) next++;
        const type = u16(data, r.at + 2);
        const size = u32(data, r.at + 4);
        if (!isOfficeArt(data, r.at) || type < 0xf01a || r.at + 8 + size > data.length) {
            gap(r, Math.min(starts[next] ?? data.length, data.length), 'Bytes no picture’s entry leads to.');
            continue;
        }
        count++;
        const end = r.at + 8 + size;
        const at = r.at;
        const before = found.length;
        const number = deck.pictureAt.get(at);
        const name = number ? `Picture ${n(number)}` : 'Picture no slide lists';
        // Every picture is an entry, even when there's no more room to show its parts.
        const [f] = readOfficeArt(data, at, end, room.open ? room : new Budget(), 0, found);
        r.push(room.open ? { ...f, name } : { ...f, name, children: undefined });
        for (const p of found.slice(before)) numbers.set(p, number ?? 0);
        r.at = end;
    }
    gap(r, data.length, 'Too short to be a picture.');
    deck.budget.left -= given - room.left;
    return {
        name: 'Pictures',
        term: 'Pictures Stream',
        value: plural(count, 'picture'),
        note: 'The pictures the slides use, one after another. The document’s list of pictures says where each starts.',
        fields: r.fields,
    };
}
/** Which number shapes name a picture by. */
const numbers = new WeakMap<ArtPicture, number>();

/** A presentation whose contents need a password: its saves, its directory, and how it's encrypted. */
function encrypted(out: Presentation, deck: Deck, pictures: Uint8Array | null): Presentation {
    const { data, budget } = deck;
    const r = new FieldReader(data, 0);
    const session = deck.persist.get(deck.edits[0]?.encryption ?? 0);
    const clear = new Map<number, number>();
    for (const at of [...deck.edits.flatMap((e) => [e.directory, e.at]), session ?? -1]) {
        const x = recordAt(data, at);
        if (x && [0x1772, 0x0ff5, 0x2f14].includes(x.type)) clear.set(at, x.to);
    }
    let how = '';
    for (const at of [...new Set([...clear.keys(), ...deck.persist.values()])].filter((x) => x < data.length).sort((a, b) => a - b)) {
        if (at < r.at) continue;
        locked(r, at, deck);
        if (!clear.has(at)) continue;
        if (!budget.open) break;
        deck.path = [];
        const f = readRecord(r, data.length, deck);
        if (at === session) how = f.value ?? '';
    }
    locked(r, data.length, deck);
    out.layouts.unshift([
        DOCUMENT,
        {
            name: 'Presentation, encrypted',
            term: 'PowerPoint Document Stream',
            note: 'The document, its masters, slides and notes, each encrypted by itself, then a directory of where they are, which isn’t.',
            fields: r.fields,
        },
    ]);
    if (pictures?.length)
        out.layouts.push([
            PICTURES,
            { name: 'Pictures, encrypted', term: 'Pictures Stream', note: 'The pictures the slides use.', fields: [field('Encrypted', 0, pictures.length, bytesLabel(pictures.length), LOCKED)] },
        ]);
    out.encrypted = true;
    out.summary = [['Encrypted', how || 'yes']];
    return out;
}
function locked(r: FieldReader, to: number, deck: Deck): void {
    if (to <= r.at) return;
    const id = deck.objectAt.get(r.at);
    r.bytes(id === undefined ? 'Encrypted' : `Object ${n(id)}, encrypted`, undefined, to - r.at, LOCKED);
}

const clean = (s: string) =>
    s
        .replace(/\r\n?/g, '\n')
        .replace(/\v/g, '\n')
        .replace(/[^\P{Cc}\n\t]/gu, '')
        .trim();

/** What the slides say, in order: their titles, their texts, their notes and comments; and how many have notes. */
function slidesText(deck: Deck, notes: Map<number, Page>, first: number): { text: string; noted: number } {
    const out: string[] = [];
    let noted = 0;
    deck.slides.forEach((slide, i) => {
        const says = (page: Page, instance: number) => {
            const footers = deck.footers(page, instance);
            return deck.pageTexts(page).map((t) => ({ type: t.type, own: t.text.length > t.marks.length, text: clean(filled(t, first + i, footers)) }));
        };
        const texts = says(slide, 3).filter((t) => t.text);
        const title = texts.find((t) => t.type === 0 || t.type === 6);
        out.push(`Slide ${n(i + 1)}${title ? `: ${title.text.replace(/\n/g, ' ')}` : ''}${deck.hidden(slide) ? ' (hidden)' : ''}`);
        out.push(...texts.filter((t) => t !== title).map((t) => t.text));
        const page = notes.get(slide.id);
        // A notes page's date, header, footer and number, which stand by themselves, aren't notes.
        const under = page ? says(page, 4).filter((t) => t.own && t.text) : [];
        if (under.length) noted++;
        if (under.length) out.push(`Notes: ${under.map((t) => t.text).join('\n')}`);
        for (const c of deck.comments(slide)) out.push(`Comment${c.author ? ` by ${clean(c.author)}` : ''}: ${clean(c.text)}`);
        out.push('');
    });
    return { text: out.join('\n').trim(), noted };
}

/** A text with the characters that stand for something replaced by what they stand for. */
function filled(t: Text, number: number, footers: { date: string; header: string; footer: string }): string {
    if (!t.marks.length) return t.text;
    let s = '';
    let from = 0;
    for (const m of [...t.marks].sort((a, b) => a.at - b.at)) {
        if (m.at < from || m.at >= t.text.length) continue;
        s += t.text.slice(from, m.at) + (m.type === 0x0fd8 ? String(number) : m.type === 0x0ff9 ? footers.header : m.type === 0x0ffa ? footers.footer : m.type === 0x0ff8 ? footers.date : '');
        from = m.at + 1;
    }
    return s + t.text.slice(from);
}

const listed = (names: string[], most = 8) => `${names.slice(0, most).join(', ')}${names.length > most ? '…' : ''}`;

function summary(deck: Deck, noted: number, document: Rec | null): [string, string][] {
    const out: [string, string][] = [];
    const { data } = deck;
    const atom = document && recordAt(data, document.from, document.to);
    const hidden = deck.slides.filter((s) => deck.hidden(s)).length;
    const comments = deck.slides.reduce((c, s) => c + deck.comments(s).length, 0);
    out.push(['Slides', [n(deck.slides.length), hidden && `${n(hidden)} hidden`, noted && `${n(noted)} with notes`, comments && plural(comments, 'comment')].filter(Boolean).join(', ')]);
    if (atom?.type === 0x03e9 && atom.to - atom.from >= 40) {
        const size = [0, 4].map((x) => inches(u32(data, atom.from + x) | 0).replace(' in', ''));
        out.push(['Slide size', `${size.join(' × ')} in (${(SLIDE_SIZES[u16(data, atom.from + 34)] ?? 'unknown').toLowerCase()})`]);
    }
    const fonts = deck.fonts.filter(Boolean);
    if (fonts.length) out.push(['Fonts', listed([...new Set(fonts)])]);
    if (deck.shows.length) out.push(['Custom shows', listed(deck.shows.map((s) => quoted(glimpse(s))))]);
    const targets = [...new Set([...deck.links.values()].map((l) => l.target).filter(Boolean))];
    if (targets.length) out.push(['Links to', listed(targets.map((t) => glimpse(t, 200)))]);
    const objects = [...deck.objects.values()];
    if (objects.length) {
        const kinds = new Map<string, number>();
        for (const o of objects) kinds.set(o.program || o.name || 'unknown', (kinds.get(o.program || o.name || 'unknown') ?? 0) + 1);
        out.push(['Embedded objects', `${n(objects.length)} (${listed([...kinds].map(([k, c]) => `${glimpse(k)}${c > 1 ? ` × ${n(c)}` : ''}`))})`]);
    }
    if (deck.sounds.size) out.push(['Sounds', listed([...deck.sounds.values()].map((s) => glimpse(s.name)))]);
    if (deck.edits.length > 1) {
        const old = [...deck.objectAt].filter(([at, id]) => deck.persist.get(id) !== at && TOP.has(recordAt(data, at)?.type ?? 0)).length;
        out.push(['Saves', `${n(deck.edits.length)}${old ? `: older versions of ${plural(old, 'object')} are still in it` : ''}`]);
    }
    return out;
}

/** What the slides would start: programs run by a click, or by the mouse being over something. */
function alerts(deck: Deck): string[] {
    const out: string[] = [];
    deck.slides.forEach((s, i) => {
        for (const a of deck.actions(s)) {
            if (a.action !== 2 || out.length >= 20) continue;
            const link = deck.links.get(a.link);
            const program = link ? link.target || link.name || link.location : a.macro;
            out.push(`${a.over ? 'Moving the mouse over' : 'Clicking'} something on slide ${n(i + 1)} runs a program${program ? `: “${glimpse(program, 160)}”` : ''}.`);
        }
    });
    return [...new Set(out)];
}

/** What an object made by a program is as a file. */
const EXTENSIONS: [RegExp, string][] = [
    [/^Excel\.(Sheet|Chart)\.(5|8)/i, 'xls'],
    [/^Word\.Document\.(6|8)/i, 'doc'],
    [/^PowerPoint\.(Show|Slide)\.(7|8)/i, 'ppt'],
    [/^Visio\.Drawing/i, 'vsd'],
];
/** The records that hold a part of a .pptx, and what each is. */
const PACKAGES: Record<number, string> = { 0x040e: 'theme', 0x041e: 'layout', 0x0423: 'text styles', 0x0427: 'notes text styles', 0x0428: 'table styles', 0x2b0b: 'animations' };

/** The files in the presentation: its pictures, sounds, embedded objects, macros, and parts kept for PowerPoint 2007. */
function collect(out: Presentation, deck: Deck, pictures: Uint8Array | null, found: ArtPicture[]): void {
    const { data } = deck;
    const { entries, problems } = out;
    let room = MOST_UNPACKED;
    const picture = (bytes: Uint8Array, stream: PresentationEntry['stream'], p: ArtPicture, name: string) => {
        if ((p.packed ?? 0) > room) return;
        const file = unpackPicture(bytes, p);
        room -= p.packed === undefined ? 0 : (file?.length ?? 0);
        if (file?.length) entries.push({ name: `${name}.${p.ext}`, stream, at: p.from, data: file });
    };
    let unlisted = 0;
    for (const p of found.slice(0, MOST_ENTRIES * 4)) picture(pictures!, PICTURES, p, numbers.get(p) ? `Picture ${n(numbers.get(p)!)}` : `Unlisted picture ${n(++unlisted)}`);
    deck.art.slice(0, MOST_ENTRIES).forEach((p, i) => picture(data, DOCUMENT, p, `Picture in the document ${n(i + 1)}`));
    for (const [id, s] of [...deck.sounds].slice(0, MOST_ENTRIES)) {
        const type = /^\.?(wav|aif)/i.exec(s.extension)?.[1].toLowerCase() ?? 'wav';
        const name = s.name || `Sound ${n(id)}`;
        entries.push({ name: new RegExp(`\\.${type}`, 'i').test(name) ? name : `${name}.${type}`, stream: DOCUMENT, at: s.from, data: data.subarray(s.from, s.to) });
    }

    // Embedded objects: those in use by what refers to them, then those later saves replaced.
    const users = new Map<number, string>();
    for (const [id, o] of deck.objects) users.set(deck.persist.get(o.persist) ?? -1, `Object ${n(id)}${o.program ? ` (${glimpse(o.program)})` : ''}`);
    for (const [id, { icon, program }] of [...deck.objects].slice(0, MOST_ENTRIES)) {
        if (!icon) continue;
        // Three 16-bit numbers first: a mapping mode, then its size in hundredths of a millimeter.
        const [width, height] = [2, 4].map((o) => data[icon.from + o] | (data[icon.from + o + 1] << 8));
        entries.push({
            name: `Object ${n(id)}${program ? ` (${glimpse(program)})` : ''}’s picture.wmf`,
            stream: DOCUMENT,
            at: icon.from + 6,
            data: placeable(data.subarray(icon.from + 6, icon.to), width, height),
        });
    }
    let older = 0;
    let spoiled = 0;
    for (const at of [...deck.objectAt.keys()].sort((a, b) => a - b)) {
        const r = recordAt(data, at);
        if (r?.type !== 0x1011 || entries.length > MOST_ENTRIES * 8) continue;
        let file: Uint8Array | null = r.instance === 1 ? null : data.subarray(r.from, r.to);
        if (!file) {
            const size = u32(data, r.from);
            if (r.to - r.from > 4 && size <= room)
                try {
                    const partial: { problem?: string } = {};
                    file = inflate(data.subarray(r.from + 4, r.to), size, room, { partial });
                    if (partial.problem) spoiled++;
                } catch {
                    spoiled++;
                }
            room -= file?.length ?? 0;
        }
        if (!file?.length) continue;
        const macros = deck.macros && deck.persist.get(deck.macros) === at;
        const user = users.get(at);
        const program = [...deck.objects.values()].find((o) => deck.persist.get(o.persist) === at)?.program ?? '';
        const extension = EXTENSIONS.find(([re]) => re.test(program))?.[1] ?? 'ole';
        const entry: PresentationEntry = { name: macros ? 'Macros.ole' : user ? `${user}.${extension}` : `Older or unused object ${n(++older)}.ole`, stream: DOCUMENT, at: r.from, data: file };
        entries.push(entry);
        if (macros) out.macros = entry;
    }
    if (spoiled) problems.push(`${spoiled === 1 ? 'An embedded object’s' : `${n(spoiled)} embedded objects’`} compressed data is damaged: what could be unpacked is shown.`);

    // Parts of a .pptx, on the pages in use.
    const counts = new Map<string, number>();
    const pages = [deck.document, ...[...deck.persist.values()].map((at) => recordAt(data, at))].filter((r) => !!r && [0x03e8, 0x03ee, 0x03f0, 0x03f8, 0x0fc9].includes(r.type));
    let packages = 0;
    for (const page of new Map(pages.map((p) => [p!.at, p!])).values())
        for (const r of recordsIn(data, page.from, page.to)) {
            const kind = PACKAGES[r.type];
            if (!kind || u32(data, r.from) !== 0x04034b50 || ++packages > MOST_ENTRIES) continue;
            const i = (counts.get(kind) ?? 0) + 1;
            counts.set(kind, i);
            entries.push({ name: `For PowerPoint 2007: ${kind} ${n(i)}.zip`, stream: DOCUMENT, at: r.from, data: data.subarray(r.from, r.to) });
        }
}

/** The kinds of PowerPoint 95's records that a file shows to be the same as later ones'. */
const NAMES_95: Record<number, string> = {
    0x0003: 'Presentation',
    0x03e8: 'Document',
    0x03e9: 'Document’s settings',
    0x03ee: 'Slide',
    0x03ef: 'Slide’s settings',
    0x03f0: 'Notes',
    0x03f1: 'Notes’ settings',
    0x03f2: 'Text’s settings',
    0x03f8: 'Master',
    0x07d0: 'List',
    0x07d5: 'Fonts',
    0x0fc1: 'Metafile',
};

const LISTS_95: Record<number, string> = { 10: 'Slides', 11: 'Masters' };

/** How many slides a PowerPoint 95 presentation has: records of their kind in the list that's number 10. Number 11 is the masters. */
function slides95(data: Uint8Array): number {
    let count = 0;
    const look = (from: number, to: number, depth: number, slides: boolean) => {
        for (let at = from; at + 16 <= to;) {
            const end = at + 16 + u32(data, at + 8);
            if (end > to) return;
            if (u32(data, at) === 0x03ee) count += slides ? 1 : 0;
            else if (u32(data, at + 4) === 0xffff && depth < 6) look(at + 16, end, depth + 1, u32(data, at) === 0x07d0 && u32(data, at + 12) === 10);
            at = end;
        }
    };
    look(0, data.length, 0, false);
    return count;
}

/** PowerPoint 95: records with 16-byte headers, whose numbers no specification explains. */
function presentation95(data: Uint8Array, user: Uint8Array | null, plainText: Uint8Array | null, budget: Budget): Presentation {
    const r = new FieldReader(data, 0);
    const slides = slides95(data);
    const read = (to: number, depth: number) => {
        while (r.at + 16 <= to) {
            const size = u32(data, r.at + 8);
            // Some that hold others hold values, not records.
            if (size > to - r.at - 16) break;
            if (!budget.open) {
                r.push(notBrokenDown(r.at, to - r.at, bytesLabel(to - r.at)));
                r.at = to;
                return;
            }
            budget.left -= 5;
            const type = u32(data, r.at);
            const end = r.at + 16 + size;
            r.group(
                (type === 0x07d0 && LISTS_95[u32(data, r.at + 12)]) || (NAMES_95[type] ?? `Record ${h(type, 4)}`),
                undefined,
                () => {
                    r.u32('Record type', undefined, { note: 'What the record is. Many of the numbers are later versions’ too.', hex: true });
                    const holds = r.u32('Holds records', undefined, { note: '65,535 when the record holds others.', show: (v) => (v === 0xffff ? 'Yes' : `No (${n(v)})`) });
                    r.u32('Size', undefined, { note: 'How many bytes of the record follow these 16.', show: bytesLabel });
                    r.u32('Instance', undefined, { note: 'What this one is, among others of its kind.' });
                    if (holds === 0xffff && depth < 30) read(end, depth + 1);
                    if (r.at === end) return bytesLabel(size);
                    const words = textOf(data.subarray(r.at, end)).replace(/[\r\n\t\v\0]/g, ' ');
                    // Four letters or more are taken to be text.
                    const says = words.trim().length > 3 && !/[^ -~]/.test(words) ? quoted(glimpse(words)) : undefined;
                    if (says) r.fixed('Text', undefined, end - r.at, 'What the record holds: it can be read as text.');
                    else r.bytes('Contents', undefined, end - r.at, 'What the record holds. No specification says how it’s laid out.');
                    return says ?? bytesLabel(size);
                },
                'One of PowerPoint 95’s records.'
            );
        }
    };
    read(data.length, 0);
    if (r.at < data.length) r.bytes('Left over', undefined, data.length - r.at, 'Not a record.');
    const layouts: Presentation['layouts'] = [
        [DOCUMENT, { name: 'Presentation', term: DOCUMENT, note: 'PowerPoint 95’s records, one inside another. No specification of them was published.', fields: r.fields }],
    ];
    if (user && user.length > 4) {
        const u = new FieldReader(user, 0);
        const size = Math.min(u.u32('Name’s length', undefined, { note: 'How many characters the user’s name has.' }), user.length - 4);
        const name = u.fixed('User', undefined, size, 'Who saved the file last.');
        if (u.at < user.length) u.bytes('Left over', undefined, user.length - u.at, 'Bytes after the name.');
        layouts.push([USER, { name: 'Current user', value: quoted(name), note: 'Who saved the file last.', fields: u.fields }]);
    }
    const text = plainText ? clean(textOf(plainText)) : null;
    return {
        layouts,
        version: 'PowerPoint 95',
        summary: [['Slides', n(slides)], ...(text === null ? [['Text', 'not shown: PowerPoint 95’s records have no published specification'] as [string, string]] : [])],
        text,
        entries: [],
        macros: null,
        problems: [],
        alerts: [],
    };
}
