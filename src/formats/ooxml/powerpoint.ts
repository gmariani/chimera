import { glimpse, n, plural } from '../../core/field-reader';
import { append } from '../../core/math';
import type { Preview, TableRow } from '../../core/types';
import { child, descendants, elements, textIn, type XmlNode } from '../../core/xml';
import { embedded, type EmbeddedObject } from './embedded';
import type { Package, PackageFile, Relationship } from './package';
import { chartText } from './chart-data';
import { chartWorkbooks } from './charts';
import { madeFrom, olderChart } from './newer-chart';
import { aboutShape, diagramText, placeholderOf, shapes, SlideDrawer } from './slide';
import { EMU, plainText } from './slide-text';

/**
 * PowerPoint's presentations since 2007 (.pptx, .ppsx, .potx and the ones with macros): PresentationML. The
 * presentation's own part lists the slides, in order; each slide is a part, with its shapes, and leads to its layout,
 * its notes and its comments. What a click, or the mouse only passing over something, does is said where the text or
 * the shape is: a link, a jump to another slide, a macro, or a program to run.
 *
 * ECMA-376, "Office Open XML File Formats", part 1, 19, "PresentationML Reference Material"
 * (https://ecma-international.org/publications-and-standards/standards/ecma-376/); sections and today's comments are
 * Microsoft's additions, [MS-PPTX] (https://learn.microsoft.com/openspecs/office_standards/ms-pptx), as are the names of
 * the actions, [MS-OE376] 2.1.1315 (but ole, as python-pptx lists it, and noaction, seen in files). Text and slides were compared with what LibreOffice makes of them.
 */

export interface PowerPointView {
    summary: [string, string][];
    items: { title: string; preview: Preview }[];
    warnings: string[];
    alerts: string[];
}

/** Slides listed, and read. */
const MOST_SLIDES = 5_000;
const MOST_ROWS = 5_000;
/** Characters of all the slides' text; the parts have the rest. */
const MOST_TEXT = 5_000_000;
/** Lines the layouts and masters say, each once. */
const MOST_UNDER = 500;
/** Of one item in a list. */
const LONGEST = 1_000;
/** The same alert, for slide after slide. */
const MOST_ALERTS = 20;

const yes = (s: string | undefined) => /^(1|true|on)$/.test(s ?? '');
const decoded = (s: string) => {
    try {
        return decodeURIComponent(s);
    } catch {
        return s;
    }
};
const short = (s: string) => (s.length > LONGEST ? `${s.slice(0, LONGEST)}…` : s);
const dated = (s: string | undefined) => (s ?? '').replace('T', ' ').replace(/\.\d+Z?$/, '');

const JUMPS: Record<string, string> = {
    nextslide: 'Goes to the next slide',
    previousslide: 'Goes to the slide before',
    firstslide: 'Goes to the first slide',
    lastslide: 'Goes to the last slide',
    lastslideviewed: 'Goes back to the slide last shown',
    endshow: 'Ends the show',
};

interface Slide {
    title: string;
    hidden: boolean;
    lines: string[];
    notes: string;
    comments: { who: string; when: string; text: string }[];
}

class PowerPointReader {
    readonly slides: { file?: PackageFile; slide: Slide }[] = [];
    readonly root: XmlNode | null;
    readonly links: TableRow[] = [];
    readonly comments: TableRow[] = [];
    readonly objects: EmbeddedObject[] = [];
    readonly controls: string[] = [];
    readonly media = new Set<string>();
    readonly warnings: string[] = [];
    readonly alerts = new Set<string>();
    /** How many slides the presentation lists. */
    listed = 0;
    /** What the layouts and masters say, which shows under the slides. */
    readonly under: string[] = [];
    pictures = 0;
    linked = 0;
    commented = 0;
    /** Text each part said, for parts more than one thing uses. */
    private readonly said = new Map<string, string[]>();
    private readonly order = new Map<string, number>();
    private authors?: Map<string, string>;
    private characters = 0;

    constructor(
        private readonly pkg: Package,
        readonly main: string
    ) {
        this.root = pkg.xml(main);
        const files: (PackageFile | undefined)[] = [];
        for (const e of elements(child(this.root, 'p:sldIdLst'))) {
            if (e.name !== 'p:sldId') continue;
            this.listed++;
            if (files.length < MOST_SLIDES) files.push(pkg.relationship(main, e.attributes['r:id'])?.part);
        }
        files.forEach((f, i) => f && !this.order.has(f.name) && this.order.set(f.name, i));
        const read = new Map<string, Slide>();
        const under = new Set<string>();
        for (const [i, file] of files.entries()) {
            // A part listed again is the same slide.
            let slide = file && read.get(file.name);
            if (!slide) {
                slide = file ? this.slide(file, i) : { title: '(not in the file)', hidden: false, lines: [], notes: '', comments: [] };
                if (file) read.set(file.name, slide);
            }
            this.slides.push({ file, slide });
            const layout = file && pkg.related1(file.name, 'slideLayout');
            const master = layout && pkg.related1(layout.name, 'slideMaster');
            for (const [part, what] of [
                [layout, 'a layout'],
                [master, 'a master slide'],
            ] as const)
                if (part && !under.has(part.name)) {
                    under.add(part.name);
                    this.reach(part, what[0].toUpperCase() + what.slice(1), what);
                    for (const e of shapes(child(pkg.xml(part.name), 'p:cSld', 'p:spTree')))
                        // Its placeholders only say what goes there.
                        if (!placeholderOf(e))
                            this.keep(
                                this.under,
                                this.textOf(e, part.name).filter((t) => t.trim() && this.under.length < MOST_UNDER && !this.under.includes(t))
                            );
                }
        }
    }

    private slide(file: PackageFile, i: number): Slide {
        const root = this.pkg.xml(file.name);
        const slide: Slide = { title: '', hidden: /^(0|false)$/.test(root?.attributes.show ?? ''), lines: [], notes: '', comments: [] };
        const where = `Slide ${n(i + 1)}`;
        for (const e of shapes(child(root, 'p:cSld', 'p:spTree'))) {
            const type = placeholderOf(e)?.type ?? '';
            // What's at the edge of every slide.
            if (/^(dt|ftr|sldNum)$/.test(type)) continue;
            const lines = this.textOf(e, file.name).filter((s) => s.trim());
            if (!lines.length) continue;
            if (!slide.title && (type === 'title' || type === 'ctrTitle')) {
                slide.title = lines.join(' ').replace(/\s+/g, ' ').trim();
                continue;
            }
            if (yes(aboutShape(e)?.attributes.hidden)) lines[0] = `(Hidden) ${lines[0]}`;
            this.keep(slide.lines, lines);
        }
        this.reach(file, where, where.toLowerCase());
        const notes = this.pkg.related1(file.name, 'notesSlide');
        if (notes) {
            // Read once, whatever number of slides claim them.
            let said = this.said.get(notes.name);
            if (!said) {
                this.said.set(notes.name, (said = []));
                for (const e of shapes(child(this.pkg.xml(notes.name), 'p:cSld', 'p:spTree')))
                    if (!/^(dt|ftr|hdr|sldNum|sldImg)$/.test(placeholderOf(e)?.type ?? '')) this.keep(said, this.textOf(e, notes.name));
                this.reach(notes, `${where}’s notes`, `${where.toLowerCase()}’s notes`);
            }
            const text = said.join('\n').trim();
            this.characters += text.length;
            if (this.characters <= MOST_TEXT) slide.notes = text;
        }
        this.commentsOf(file, slide, where);
        return slide;
    }

    private keep(to: string[], lines: string[]) {
        for (const line of lines) {
            if (this.characters > MOST_TEXT) return;
            this.characters += line.length + 1;
            to.push(line);
        }
    }

    /** What a shape says, a line for each paragraph; a table's cells are side by side. */
    private textOf(e: XmlNode, source: string): string[] {
        if (e.name === 'p:sp') return plainText(child(e, 'p:txBody'));
        if (e.name === 'p:pic') this.pictures++;
        if (e.name !== 'p:graphicFrame') return [];
        const out: string[] = [];
        for (const x of elements(child(e, 'a:graphic', 'a:graphicData'))) {
            if (x.name === 'a:tbl')
                for (const row of elements(x)) {
                    if (row.name !== 'a:tr') continue;
                    const cells = elements(row)
                        .filter((c) => c.name === 'a:tc' && !yes(c.attributes.hMerge) && !yes(c.attributes.vMerge))
                        .map((c) => plainText(child(c, 'a:txBody')).join(' ').trim());
                    if (cells.some(Boolean)) out.push(cells.join('\t'));
                }
            else if (x.name === 'dgm:relIds' || /^cx?:chart$/.test(x.name)) {
                const key = this.pkg.relationship(source, x.attributes[x.name !== 'dgm:relIds' ? 'r:id' : 'r:dm'])?.part?.name;
                if (!key) continue;
                if (x.name !== 'dgm:relIds') this.charted(key);
                let lines = this.said.get(key);
                if (!lines) this.said.set(key, (lines = x.name !== 'dgm:relIds' ? chartText(olderChart(this.pkg.xml(key))) : diagramText(this.pkg, source, x)));
                append(out, lines);
            }
        }
        return out;
    }

    /** Counts a chart, and the workbook it was made from. */
    private charted(part: string) {
        this.charts++;
        const data = this.pkg.relationship(part, madeFrom(this.pkg.xml(part)));
        if (data?.external) this.elsewhere.add(data.target);
        else if (data?.part) this.workbooks.add(data.part.name);
    }
    charts = 0;
    readonly workbooks = new Set<string>();
    readonly elsewhere = new Set<string>();

    /** What a slide's shapes and text lead to, what it holds of other programs', and what its animations start. */
    private reach(file: PackageFile, where: string, inside: string) {
        const root = this.pkg.xml(file.name);
        const named = where.toLowerCase().startsWith('slide') ? inside : `${inside} it uses`;
        const seen = new Set<string>();
        /** The text a link is on, or the shape it's on. */
        let on = '';
        for (const e of descendants(root)) {
            if (e.name === 'a:r' || e.name === 'a:fld') on = textIn(child(e, 'a:t'));
            else if (e.name.endsWith(':cNvPr')) on = e.attributes.name ? `(${e.attributes.name})` : '';
            else if (e.name === 'a:hlinkClick' || e.name === 'a:hlinkHover' || e.name === 'a:hlinkMouseOver') this.action(e, file, where, named, on);
            else if (e.name === 'p:oleObj' || e.name === 'p:control') {
                // Each can be there twice: for newer PowerPoints, and for those before them.
                const id = `${e.name}${e.attributes['r:id'] ?? e.attributes.spid ?? ''}`;
                if (seen.has(id)) continue;
                seen.add(id);
                const target = this.pkg.relationship(file.name, e.attributes['r:id']);
                if (e.name === 'p:control') {
                    if (this.controls.length < MOST_ROWS) this.controls.push((e.attributes.name ?? '').slice(0, 100));
                } else if (this.objects.length < MOST_ROWS) this.objects.push({ program: (e.attributes.progId ?? '').slice(0, 100), linked: !!child(e, 'p:link'), target });
            } else if (e.name === 'p:cmd' && e.attributes.type === 'verb' && this.warnings.length < MOST_ALERTS && !seen.has('verb')) {
                seen.add('verb');
                this.warnings.push(
                    `An animation on ${named} opens an embedded object, or does something else with it, by itself (its action number ${glimpse(e.attributes.cmd ?? '', 20) || 'not given'}): nobody has to click it. Presentations have used this to run a file they brought along (CVE-2014-4114, Sandworm).`
                );
            }
        }
        for (const r of this.pkg.relationships(file.name)) if (/^(audio|video|media)$/.test(r.type) && this.media.size < MOST_ROWS) this.media.add(r.part?.name ?? r.target);
    }

    private action(e: XmlNode, file: PackageFile, where: string, inside: string, on: string) {
        const over = e.name !== 'a:hlinkClick';
        const id = e.attributes['r:id'];
        const r = id ? this.pkg.relationship(file.name, id) : undefined;
        const target = r ? decoded(r.target) : '';
        const does = this.does(e.attributes.action ?? '', r, target);
        if (!does) return;
        this.linked++;
        const when = over ? 'Moving the mouse over' : 'Clicking';
        if (/^ppaction:\/\/program/i.test(e.attributes.action ?? '') && this.alerts.size < MOST_ALERTS)
            this.alerts.add(
                `${when} something on ${inside} runs a program${target ? `: “${glimpse(target, 300)}”` : ''}.${over ? ' Nobody has to click: presentations have used this to run commands (the Zusy downloader did, in 2017).' : ''}`
            );
        else if (over && /^ppaction:\/\/macro/i.test(e.attributes.action ?? '') && this.warnings.length < MOST_ALERTS)
            this.warnings.push(
                `Moving the mouse over something on ${inside} runs a macro${/name=([^&]*)/i.test(e.attributes.action!) ? ` (${glimpse(decoded(/name=([^&]*)/i.exec(e.attributes.action!)![1]), 100)})` : ''}, without a click.`
            );
        if (this.links.length < MOST_ROWS)
            this.links.push({ group: over ? 'When the mouse is over it' : 'When it’s clicked', cells: { where, on: short(on), does: short(does), tip: short(e.attributes.tooltip ?? '') } });
    }

    /** What an action does, in words; nothing for a link that has none. */
    private does(action: string, r: Relationship | undefined, target: string): string {
        const [, kind = '', query = ''] = /^ppaction:\/\/([^?]*)\??(.*)$/i.exec(action) ?? [];
        const says = (name: string) => decoded(new RegExp(`(?:^|&)${name}=([^&]*)`, 'i').exec(query)?.[1] ?? '');
        switch (kind.toLowerCase()) {
            case 'hlinksldjump': {
                const at = r?.part && this.order.get(r.part.name);
                return at === undefined ? 'Goes to a slide that isn’t in the show' : `Goes to slide ${n(at + 1)}`;
            }
            case 'hlinkshowjump':
                return JUMPS[says('jump').toLowerCase()] ?? `Goes to ${says('jump') || 'another slide'}`;
            case 'program':
                return `Runs the program ${target || '(it doesn’t say which)'}`;
            case 'macro':
                return `Runs the macro ${says('name')}`;
            case 'ole':
                return 'Opens the embedded object';
            case 'media':
                return 'Plays it';
            case 'customshow':
                return 'Shows a custom show, some of the slides';
            case 'hlinkpres':
                return `Opens the presentation ${target}`;
            case 'hlinkfile':
                return `Opens the file ${target}`;
            case 'noaction':
                return '';
        }
        return target ? `Opens ${target}` : '';
    }

    private get people(): Map<string, string> {
        if (this.authors) return this.authors;
        this.authors = new Map();
        for (const r of this.pkg.relationships(this.main))
            if (r.part && (r.type === 'commentAuthors' || r.type === 'authors')) for (const e of elements(this.pkg.xml(r.part.name))) this.authors.set(e.attributes.id ?? '', e.attributes.name ?? '');
        return this.authors;
    }

    private commentsOf(file: PackageFile, slide: Slide, where: string) {
        const add = (e: XmlNode, text: string, answer = false) => {
            this.commented++;
            if (this.comments.length >= MOST_ROWS) return;
            const comment = {
                who: this.people.get(e.attributes.authorId ?? '') ?? '',
                when: dated(e.attributes.dt ?? e.attributes.created),
                text: short(`${answer ? '(answer) ' : ''}${e.attributes.status === 'resolved' ? '(settled) ' : ''}${text}`),
            };
            slide.comments.push(comment);
            this.comments.push({ group: 'Comments', cells: { where, ...comment } });
        };
        for (const r of this.pkg.relationships(file.name)) {
            if (r.type !== 'comments' || !r.part || this.said.has(r.part.name)) continue;
            this.said.set(r.part.name, []);
            for (const e of elements(this.pkg.xml(r.part.name))) {
                if (e.name === 'p:cm') add(e, textIn(child(e, 'p:text')));
                else if (e.name === 'p188:cm') {
                    add(e, plainText(child(e, 'p188:txBody')).join('\n'));
                    for (const a of elements(child(e, 'p188:replyLst'))) add(a, plainText(child(a, 'p188:txBody')).join('\n'), true);
                }
            }
        }
    }

    /** The groups the slides are sorted into. */
    get sections(): string[] {
        const out: string[] = [];
        for (const ext of elements(child(this.root, 'p:extLst'))) for (const e of elements(child(ext, 'p14:sectionLst'))) out.push(e.attributes.name ?? '');
        return out.filter(Boolean);
    }
}

/** A slide's size, in inches, and what that shape is called. */
function sizeText(w: number, h: number): string {
    const inches = (v: number) => (v / EMU / 72).toLocaleString('en-US', { maximumFractionDigits: 2 });
    const shape = Math.abs(w / h - 16 / 9) < 0.01 ? ' (widescreen, 16:9)' : Math.abs(w / h - 4 / 3) < 0.01 ? ' (4:3)' : Math.abs(w / h - 16 / 10) < 0.01 ? ' (16:10)' : '';
    return `${inches(w)} × ${inches(h)} in${shape}`;
}

const listed = (list: string[], most = 10) => `${list.slice(0, most).join(', ').slice(0, 1_000)}${list.length > most ? `, and ${n(list.length - most)} more` : ''}`;

export function readPowerPoint(pkg: Package, main: string): PowerPointView {
    const r = new PowerPointReader(pkg, main);
    const { warnings } = r;
    const summary: [string, string][] = [];
    const items: PowerPointView['items'] = [];
    const size = child(r.root, 'p:sldSz')?.attributes;
    // From an inch to 56, PowerPoint's own limits; what it uses when there's none is 10 by 7.5.
    const side = (s: string | undefined, otherwise: number) => {
        const v = Number(s);
        return v >= 914_400 && v <= 51_206_400 ? v : otherwise;
    };
    const [width, height] = [side(size?.cx, 9_144_000), side(size?.cy, 6_858_000)];
    const all = r.slides.map((s) => s.slide);
    const hidden = all.filter((s) => s.hidden).length;
    const noted = all.filter((s) => s.notes).length;
    if (r.listed) summary.push(['Slides', `${n(r.listed)}${hidden ? `, ${n(hidden)} of them hidden in the show` : ''}${noted ? `; ${noted === r.listed ? 'all' : n(noted)} with notes` : ''}`]);
    // A template can have only layouts.
    else if (!child(r.root, 'p:sldMasterIdLst')) warnings.push(`${main} lists no slides and no masters: PowerPoint wouldn’t open it.`);
    summary.push(['Slide size', sizeText(width, height)]);
    if (r.sections.length) summary.push(['Sections', listed(r.sections)]);
    if (r.pictures) summary.push(['Pictures', n(r.pictures)]);
    const about = chartWorkbooks(r.workbooks.size, [...r.elsewhere]);
    if (r.charts) summary.push(['Charts', `${n(r.charts)}${about ? `; ${about}` : ''}`]);
    if (r.media.size) summary.push(['Sounds and videos', `${n(r.media.size)} (${listed([...r.media].map((m) => m.slice(m.lastIndexOf('/') + 1)))})`]);
    if (r.linked) summary.push(['Links and actions', n(r.linked)]);
    if (r.commented) summary.push(['Comments by readers', n(r.commented)]);
    const fonts = elements(child(r.root, 'p:embeddedFontLst')).flatMap((e) => child(e, 'p:font')?.attributes.typeface ?? []);
    if (fonts.length) summary.push(['Fonts it brings', listed(fonts)]);
    if (child(r.root, 'p:modifyVerifier')) summary.push(['Protected', 'a password is needed to change it. Only PowerPoint holds to that: nothing is encrypted']);
    const held = embedded(r.objects, r.controls, 'PowerPoint');
    summary.push(...held.summary);
    warnings.push(...held.warnings);

    if (all.length) {
        const drawer = new SlideDrawer(pkg, main, width, height);
        const first = Math.trunc(Number(r.root?.attributes.firstSlideNum ?? 1)) || 0;
        items.push({
            title: `Slides${r.listed > all.length ? ` (the first ${n(all.length)} of ${n(r.listed)})` : ''}`,
            preview: {
                kind: 'slides',
                width: Math.round(width / 9_525),
                height: Math.round(height / 9_525),
                slides: all.map((s) => ({ title: glimpse(s.title || s.lines[0] || '', 120), ...(s.hidden ? { hidden: true } : {}), ...(s.notes ? { notes: s.notes } : {}) })),
                draw(index: number) {
                    const file = r.slides[index]?.file;
                    if (!file) throw new Error('This slide’s part isn’t in the file.');
                    return drawer.draw(file.name, first + index);
                },
                note: 'Drawn from the file here, not by PowerPoint: a font this computer doesn’t have is replaced, so lines can break elsewhere. Animations don’t play, and shadows, glows and 3-D aren’t drawn.',
            },
        });
        const text: string[] = [];
        for (const [i, s] of all.entries()) {
            text.push(`Slide ${n(i + 1)}${s.title ? `: ${s.title}` : ''}${s.hidden ? ' (hidden)' : ''}`);
            append(text, s.lines);
            if (s.notes) text.push(`Notes: ${s.notes}`);
            for (const c of s.comments) text.push(`Comment${c.who ? ` by ${c.who}` : ''}: ${c.text}`);
            text.push('');
        }
        if (r.under.length) text.push('On the layouts and masters, under the slides:', ...r.under);
        items.push({ title: 'Slides’ text', preview: { kind: 'text', text: text.join('\n').trim() } });
    }
    const table = (title: string, count: number, rows: TableRow[], columns: [string, string][]) => {
        if (!rows.length) return;
        const groups = [...new Set(rows.map((x) => x.group))];
        items.push({
            title: `${title}${count > rows.length ? ` (the first ${n(rows.length)} of ${n(count)})` : ''}`,
            preview: { kind: 'table', columns: columns.filter(([key]) => rows.some((x) => x.cells[key])).map(([key, label]) => ({ key, label })), groups, rows },
        });
    };
    table('Links and actions', r.linked, r.links, [
        ['where', 'Where'],
        ['on', 'On'],
        ['does', 'What it does'],
        ['tip', 'Shown when pointed at'],
    ]);
    table('Comments', r.commented, r.comments, [
        ['where', 'Where'],
        ['who', 'Who'],
        ['when', 'When'],
        ['text', 'Comment'],
    ]);
    if (r.slides.some((s) => !s.file))
        warnings.push(`${plural(r.slides.filter((s) => !s.file).length, 'slide')} the presentation lists ${r.slides.filter((s) => !s.file).length === 1 ? 'isn’t' : 'aren’t'} in the file.`);
    return { summary, items, warnings, alerts: [...r.alerts] };
}
