import { type Budget, glimpse, n, quoted, wideText } from '../../core/field-reader';
import { stepBudget } from '../../core/steps';
import type { ArtPicture, DelayedPicture } from './office-art';

/**
 * What a PowerPoint presentation holds, found by going through its records without making fields: which objects are in
 * use, its fonts, slides, sounds, links and embedded objects, by the numbers that records name them with. The fields say
 * what a number stands for with it, and the previews and entries are made from it.
 */

/** A record: where it is, what it is, and where its data is. */
export interface Rec {
    at: number;
    version: number;
    instance: number;
    type: number;
    from: number;
    to: number;
    /** Its size, as it says. */
    size: number;
}

export const u16 = (d: Uint8Array, p: number) => (p + 2 <= d.length ? d[p] | (d[p + 1] << 8) : 0);
export const u32 = (d: Uint8Array, p: number) => (p + 4 <= d.length ? (d[p] | (d[p + 1] << 8) | (d[p + 2] << 16) | (d[p + 3] << 24)) >>> 0 : 0);

/** The record at `at`; null when there's no room for one. */
export function recordAt(data: Uint8Array, at: number, end = data.length): Rec | null {
    if (at < 0 || at + 8 > end) return null;
    const head = u16(data, at);
    const size = u32(data, at + 4);
    return { at, version: head & 15, instance: head >>> 4, type: u16(data, at + 2), from: at + 8, to: Math.min(end, at + 8 + size), size };
}

/** The records from `from` to `to`, one after another. */
export function* recordsIn(data: Uint8Array, from: number, to: number): Generator<Rec> {
    for (let at = from; ;) {
        const r = recordAt(data, at, to);
        if (!r) return;
        yield r;
        at = r.to;
    }
}
const inside = (data: Uint8Array, r: Rec | null | undefined) => (r ? [...recordsIn(data, r.from, r.to)] : []);
const find = (data: Uint8Array, r: Rec | null | undefined, type: number, instance?: number) => inside(data, r).find((x) => x.type === type && (instance === undefined || x.instance === instance));
const all = (data: Uint8Array, r: Rec | null | undefined, type: number) => inside(data, r).filter((x) => x.type === type);
/** The text of one of a container's strings, by its instance. */
const string = (data: Uint8Array, r: Rec | null | undefined, instance: number) => {
    const s = find(data, r, 0x0fba, instance);
    return s ? wideText(data.subarray(s.from, s.to)).replace(/\0.*$/s, '') : '';
};

/** One save: its edit record, and the directory of objects it wrote. */
export interface Edit {
    at: number;
    directory: number;
    document: number;
    encryption: number;
    /** How many objects its directory lists. */
    objects: number;
}
export interface Sound {
    name: string;
    extension: string;
    from: number;
    to: number;
}
export interface DeckLink {
    name: string;
    target: string;
    location: string;
}
export interface DeckObject {
    kind: number;
    name: string;
    program: string;
    persist: number;
    /** Where the picture that stands for it is, when it's shown as an icon. */
    icon?: { from: number; to: number };
}
/** A slide, a notes page or a master, as the document lists it. */
export interface Page {
    id: number;
    persist: number;
    /** Where its record is; undefined when the directory doesn't have it. */
    at?: number;
    /** Its texts in the outline: each its kind, and what it says. */
    outline: Text[];
}
export interface Text {
    type: number;
    text: string;
    /** Where characters stand for something: a slide number, a date, a header or footer. */
    marks: { at: number; type: number }[];
}
export interface Action {
    /** Where the action's record is. */
    at: number;
    over: boolean;
    action: number;
    link: number;
    macro: string;
}

/** Text kept a byte to a character: each is the low half of its UTF-16 number, the high half being 0. */
export function narrowText(bytes: Uint8Array): string {
    let s = '';
    for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return s;
}

/** How deep records are followed: animations are the deepest. */
export const DEEPEST = 40;
/** The most sounds, objects and the like that are listed. */
const MOST = 10_000;

export class Deck {
    /** The steps its compressed objects may be shown in. */
    readonly steps = stepBudget();
    edits: Edit[] = [];
    /** Where each object in use is, by its number: the last save that wrote it says. */
    persist = new Map<number, number>();
    /** Which object each place in the stream is, in any save. */
    objectAt = new Map<number, number>();
    fonts: string[] = [];
    sounds = new Map<number, Sound>();
    links = new Map<number, DeckLink>();
    objects = new Map<number, DeckObject>();
    slides: Page[] = [];
    notes: Page[] = [];
    masters: Page[] = [];
    document: Rec | null = null;
    /** The VBA project's object, when it has macros. */
    macros = 0;
    /** The pictures the drawings use: where each is in the Pictures stream, in the order shapes name them. */
    pictureAt = new Map<number, number>();
    shows: string[] = [];

    // What reading the records in order keeps, for the ones after.
    /** The containers the record being read is in, outermost first. */
    path: number[] = [];
    /** How many characters the last text had: the formatting after it goes on until they're covered. */
    textLength = 0;
    /** The name of the tag whose data comes next. */
    tag = '';
    /** Which list of pages is being read: 0 slides, 1 masters, 2 notes. */
    listed = 0;
    /** The kinds of record that were shorter than what they hold. */
    short = new Set<string>();
    art: ArtPicture[] = [];
    delayed: DelayedPicture[] = [];

    constructor(
        readonly data: Uint8Array,
        readonly budget: Budget
    ) {}

    font = (i: number): string => (this.fonts[i] !== undefined ? quoted(this.fonts[i]) : i === 0xffff ? 'None' : `Font ${n(i)}`);
    sound = (i: number): string => (i ? (this.sounds.get(i)?.name ? quoted(glimpse(this.sounds.get(i)!.name)) : `Sound ${n(i)}`) : 'None');
    link = (i: number): string => {
        const l = this.links.get(i);
        return !i ? 'None' : l ? quoted(glimpse(l.target || l.location || l.name || `Link ${n(i)}`, 200)) : `Link ${n(i)}`;
    };
    object = (i: number): string => {
        const o = this.objects.get(i);
        return !i ? 'None' : o && (o.program || o.name) ? `Object ${n(i)}: ${glimpse(o.program || o.name)}` : `Object ${n(i)}`;
    };
    /** An object by its number in the directory, and where it is. */
    place = (i: number): string => (!i ? 'None' : this.persist.has(i) ? `Object ${n(i)}, at ${n(this.persist.get(i)!)}` : `Object ${n(i)}, which isn’t there`);
    slide = (id: number): string => {
        const i = this.slides.findIndex((s) => s.id === id);
        return !id ? 'None' : i >= 0 ? `Slide ${n(i + 1)}` : `Slide with the ID ${n(id)}`;
    };
    master = (id: number): string => {
        const i = this.masters.findIndex((s) => s.id === id);
        return !id ? 'None' : i >= 0 ? `Master ${n(i + 1)}` : `Master with the ID ${n(id)}`;
    };
    notesOf = (id: number): string => (!id ? 'None' : `Notes with the ID ${n(id)}`);

    /** Follows the saves back from the last one, and learns which objects are in use. Returns what's wrong with them. */
    readEdits(last: number): string[] {
        const { data } = this;
        const problems: string[] = [];
        const seen = new Set<number>();
        for (let at = last; at || !seen.size;) {
            const r = recordAt(data, at);
            if (!r || r.type !== 0x0ff5 || r.to - r.from < 28) {
                problems.push(
                    seen.size
                        ? `The save at ${n([...seen].pop()!)} says the one before it is at ${n(at)}, but there’s no save’s record there.`
                        : `Its Current User stream says the last save’s record is at ${n(at)}, but there isn’t one there.`
                );
                break;
            }
            if (seen.has(at)) {
                problems.push(`Its saves’ records go around in a circle: the one at ${n(at)} comes up twice.`);
                break;
            }
            seen.add(at);
            const edit: Edit = { at, directory: u32(data, r.from + 12), document: u32(data, r.from + 16), encryption: r.to - r.from >= 32 ? u32(data, r.from + 28) : 0, objects: 0 };
            this.edits.push(edit);
            const d = recordAt(data, edit.directory);
            if (!d || d.type !== 0x1772) problems.push(`The save at ${n(at)} says its directory of objects is at ${n(edit.directory)}, but there isn’t one there.`);
            else edit.objects = this.readDirectory(d, problems);
            at = u32(data, r.from + 8);
        }
        return problems;
    }

    private readDirectory(d: Rec, problems: string[]): number {
        let count = 0;
        let lost = 0;
        for (let p = d.from; p + 4 <= d.to;) {
            const head = u32(this.data, p);
            const first = head & 0xfffff;
            const many = Math.min(head >>> 20, (d.to - p - 4) >> 2);
            for (let i = 0; i < many; i++) {
                const at = u32(this.data, p + 4 + i * 4);
                count++;
                if (!this.objectAt.has(at)) this.objectAt.set(at, first + i);
                // Later saves are read first, and theirs count.
                if (this.persist.has(first + i)) continue;
                if (at + 8 > this.data.length) {
                    lost++;
                    continue;
                }
                this.persist.set(first + i, at);
            }
            p += 4 + many * 4;
        }
        if (lost) problems.push(`Its directory at ${n(d.at)} puts ${lost === 1 ? 'an object' : `${n(lost)} objects`} past the end of the stream.`);
        return count;
    }

    /** Learns what the document's record says: its fonts, sounds, links, objects and pages. */
    readDocument(doc: Rec): void {
        const { data } = this;
        this.document = doc;
        for (const r of inside(data, doc)) {
            if (r.type === 0x03f2)
                for (const f of all(data, find(data, r, 0x07d5), 0x0fb7).slice(0, 4096)) this.fonts[f.instance] = wideText(data.subarray(f.from, Math.min(f.to, f.from + 64))).replace(/\0.*$/s, '');
            else if (r.type === 0x07e4)
                for (const s of all(data, r, 0x07e6).slice(0, MOST)) {
                    const blob = find(data, s, 0x07e7);
                    const id = Number.parseInt(string(data, s, 2), 10);
                    if (blob && Number.isFinite(id)) this.sounds.set(id, { name: string(data, s, 0), extension: string(data, s, 1), from: blob.from, to: blob.to });
                }
            else if (r.type === 0x0409) this.readExternal(r);
            else if (r.type === 0x0ff0) {
                if (r.instance === 0) this.slides = this.readPages(r);
                else if (r.instance === 1) this.masters = this.readPages(r);
                else if (r.instance === 2) this.notes = this.readPages(r);
            } else if (r.type === 0x07d0) {
                const vba = find(data, find(data, r, 0x03ff), 0x0400);
                if (vba && u32(data, vba.from + 4)) this.macros = u32(data, vba.from);
            } else if (r.type === 0x0410)
                this.shows = all(data, r, 0x0411)
                    .slice(0, MOST)
                    .map((s) => string(data, s, 0));
            else if (r.type === 0x040b) this.readPictures(find(data, find(data, r, 0xf000), 0xf001));
        }
    }

    private readPictures(store: Rec | undefined): void {
        let i = 0;
        for (const r of inside(this.data, store)) {
            if (r.type !== 0xf007) continue;
            i++;
            const at = u32(this.data, r.from + 28);
            // Keynote leaves a picture's size 0, though shapes use it.
            if ((u32(this.data, r.from + 20) || u32(this.data, r.from + 24)) && at !== 0xffffffff && !this.pictureAt.has(at)) this.pictureAt.set(at, i);
        }
    }

    private readExternal(list: Rec): void {
        const { data } = this;
        for (const r of inside(data, list).slice(0, MOST)) {
            if (r.type === 0x0fd7) {
                const id = find(data, r, 0x0fd3);
                if (id) this.links.set(u32(data, id.from), { name: string(data, r, 0), target: string(data, r, 1), location: string(data, r, 3) });
            } else if (r.type === 0x0fcc || r.type === 0x0fce || r.type === 0x0fee) {
                const o = find(data, r, 0x0fc3);
                const icon = find(data, r, 0x0fc1);
                if (o)
                    this.objects.set(u32(data, o.from + 8), {
                        kind: u32(data, o.from + 4),
                        name: string(data, r, 3) || string(data, r, 1),
                        program: string(data, r, 2),
                        persist: u32(data, o.from + 16),
                        icon: icon && icon.to - icon.from > 6 ? { from: icon.from, to: icon.to } : undefined,
                    });
            }
        }
    }

    /** A list of pages, each followed by its texts. */
    private readPages(list: Rec): Page[] {
        const pages: Page[] = [];
        let page: Page | null = null;
        const texts: Rec[] = [];
        const finish = () => {
            if (page) page.outline = readTexts(this.data, texts);
            texts.length = 0;
        };
        for (const r of recordsIn(this.data, list.from, list.to)) {
            if (r.type === 0x03f3) {
                finish();
                if (pages.length >= MOST) return pages;
                const persist = u32(this.data, r.from);
                page = { id: u32(this.data, r.from + 12), persist, at: this.persist.get(persist), outline: [] };
                pages.push(page);
            } else texts.push(r);
        }
        finish();
        return pages;
    }

    /** A page's texts, in the order its shapes are drawn: those kept in its shapes, and those in the outline. */
    pageTexts(page: Page): Text[] {
        const r = page.at === undefined ? null : recordAt(this.data, page.at);
        const out: Text[] = [];
        const used = new Set<number>();
        const shapes = (list: Rec, depth: number) => {
            for (const x of recordsIn(this.data, list.from, list.to)) {
                if ((x.type === 0xf002 || x.type === 0xf003 || x.type === 0xf004) && depth < DEEPEST) shapes(x, depth + 1);
                else if (x.type === 0xf00d) {
                    const records = inside(this.data, x);
                    const ref = records.find((y) => y.type === 0x0f9e);
                    if (ref) {
                        const i = u32(this.data, ref.from);
                        if (page.outline[i] && !used.has(i)) out.push(page.outline[i]);
                        used.add(i);
                    } else out.push(...readTexts(this.data, records));
                }
            }
        };
        const drawing = r && find(this.data, r, 0x040c);
        if (drawing) shapes(drawing, 0);
        // Text of the outline no shape refers to.
        out.push(...page.outline.filter((_, i) => !used.has(i)));
        return out;
    }

    /** What the header and footer of a page say, or of the slides (`instance` 3) or notes (4) it doesn't say otherwise for. */
    footers(page: Page, instance: number): { date: string; header: string; footer: string } {
        const own = page.at === undefined ? null : find(this.data, recordAt(this.data, page.at), 0x0fd9);
        const hf = own ?? find(this.data, this.document, 0x0fd9, instance);
        return { date: string(this.data, hf, 0), header: string(this.data, hf, 1), footer: string(this.data, hf, 2) };
    }

    /** Whether a slide is hidden from the show. */
    hidden(page: Page): boolean {
        const info = page.at === undefined ? null : find(this.data, recordAt(this.data, page.at), 0x03f9);
        return !!info && !!(u16(this.data, info.from + 10) & 4);
    }

    /** The comments on a slide, in the tags PowerPoint 2002 added. */
    comments(page: Page): { author: string; text: string }[] {
        const out: { author: string; text: string }[] = [];
        const r = page.at === undefined ? null : recordAt(this.data, page.at);
        for (const tag of all(this.data, find(this.data, r, 0x1388), 0x138a)) {
            if (string(this.data, tag, 0) !== '___PPT10') continue;
            for (const c of all(this.data, find(this.data, tag, 0x138b), 0x2ee0).slice(0, MOST)) out.push({ author: string(this.data, c, 0), text: string(this.data, c, 1) });
        }
        return out;
    }

    /** What a page's shapes and texts do when they're clicked, or the mouse is over them. */
    actions(page: Page): Action[] {
        const out: Action[] = [];
        const look = (from: number, to: number, depth: number) => {
            for (const r of recordsIn(this.data, from, to)) {
                if (r.type === 0x0ff2) {
                    const a = find(this.data, r, 0x0ff3);
                    if (a) out.push({ at: r.at, over: r.instance === 1, link: u32(this.data, a.from + 4), action: this.data[a.from + 8] ?? 0, macro: string(this.data, r, 2) });
                } else if (depth < DEEPEST && (r.type === 0x040c || (r.type >= 0xf002 && r.type <= 0xf004) || r.type === 0xf00d || r.type === 0xf011)) look(r.from, r.to, depth + 1);
            }
        };
        const r = page.at === undefined ? null : recordAt(this.data, page.at);
        if (r) look(r.from, r.to, 0);
        return out;
    }
}

/** The texts in some records: each a header that says what kind it is, its characters, and marks in it. */
function readTexts(data: Uint8Array, list: Rec[]): Text[] {
    const out: Text[] = [];
    let text: Text | null = null;
    for (const r of list) {
        if (r.type === 0x0f9f) out.push((text = { type: u32(data, r.from), text: '', marks: [] }));
        else if (!text) continue;
        else if (r.type === 0x0fa0) text.text = wideText(data.subarray(r.from, r.to));
        else if (r.type === 0x0fa8) text.text = narrowText(data.subarray(r.from, r.to));
        else if (r.type === 0x0fd8 || (r.type >= 0x0ff7 && r.type <= 0x0ffa) || r.type === 0x1015) text.marks.push({ at: u32(data, r.from), type: r.type });
    }
    return out;
}
