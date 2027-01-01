import type { DocumentBlock, DocumentLink, DocumentParagraph, DocumentPreview, DocumentRun, DocumentStyle } from '../../core/types';
import type { Block, Document } from './blocks';
import { active, commentText, htmlPieces, readTag } from './html';
import { plain, readInlines, textOf, type Inline } from './inlines';

/** Draws a Markdown document as a page, and gathers what it leads to and what a page made from it wouldn't show. */

/** Blocks and pieces of text drawn, at most: a page of more would freeze the browser. */
const MOST_BLOCKS = 10_000;
const MOST_RUNS = 100_000;
/** Links, comments and warnings of each kind listed, at most. */
const MOST_LISTED = 5_000;
const MOST_WARNED = 20;

const TEXT = 10;
const SIZES = [20, 16, 13, 11, 10, 9];
const LINK = '#0b57d0';
const MUTED = '#57606a';
const CODE = '#eff1f3';
const CODE_FONT = 9;
const GAP = 7;
const INDENT = 22;
/** GitHub's notices: a quote that starts with one of these, in brackets. */
const NOTICES: Record<string, [label: string, color: string]> = {
    NOTE: ['Note', '#0969da'],
    TIP: ['Tip', '#1a7f37'],
    IMPORTANT: ['Important', '#8250df'],
    WARNING: ['Warning', '#9a6700'],
    CAUTION: ['Caution', '#cf222e'],
};
/** Tags that start a line of their own. */
const STARTS_LINE = /^(?:p|div|h[1-6]|ul|ol|li|table|thead|tbody|tr|blockquote|pre|center|details|summary|section|article|header|footer|main|nav|aside|figure|figcaption|dl|dt|dd|form|fieldset|hr)$/;

export interface Found {
    kind: 'Link' | 'Picture';
    text: string;
    to: string;
    line: number;
}
export interface Hidden {
    what: string;
    text: string;
    line: number;
}

type Align = DocumentParagraph['align'];

/** The site an address is on; null when it isn't a web address. */
function siteOf(address: string): string | null {
    const m = /^(?:https?:)?\/\/(?:[^/?#\\]*@)?([^/?#:\\]+)/i.exec(address.trim());
    return (
        m &&
        m[1]
            .toLowerCase()
            .replace(/^www\./, '')
            .replace(/\.$/, '')
    );
}

export class Renderer {
    readonly found: Found[] = [];
    readonly hidden: Hidden[] = [];
    readonly warnings: string[] = [];
    /** How many of each there are, for the summary. */
    readonly counts = new Map<string, number>();
    readonly languages = new Set<string>();
    readonly headings: { level: number; text: string }[] = [];
    private readonly styles: DocumentStyle[] = [];
    private readonly known = new Map<string, number>();
    private readonly warned = new Map<string, number>();
    /** Footnotes by label, numbered in the order the text first points to them. */
    private readonly notes = new Map<string, number>();
    private readonly used = new Set<string>();
    private blocksLeft = MOST_BLOCKS;
    private runsLeft = MOST_RUNS;
    /** The line of the block being drawn. */
    private line = 0;

    constructor(private readonly document: Document) {}

    private style(s: DocumentStyle): number {
        const key = JSON.stringify(s);
        const known = this.known.get(key);
        if (known !== undefined) return known;
        this.known.set(key, this.styles.length);
        this.styles.push(s);
        return this.styles.length - 1;
    }

    private warn(kind: string, text: string): void {
        const n = this.warned.get(kind) ?? 0;
        this.warned.set(kind, n + 1);
        if (n < MOST_WARNED) this.warnings.push(text);
    }

    private count(what: string): void {
        this.counts.set(what, (this.counts.get(what) ?? 0) + 1);
    }

    /** What a cell or paragraph says, in pieces. */
    read(text: string): Inline[] {
        const { targets, footnotes } = this.document;
        return readInlines(text, {
            github: true,
            footnote: (key) => footnotes.has(key),
            target: (key) => {
                const target = targets.get(key) ?? null;
                if (target) this.used.add(key);
                return target;
            },
        });
    }

    /** Where a label leads, without counting it as used. */
    targetOf(key: string) {
        return this.document.targets.get(key) ?? null;
    }

    private hide(what: string, text: string): void {
        if (text && this.hidden.length < MOST_LISTED) this.hidden.push({ what, text, line: this.line + 1 });
    }

    /** Notes where something leads, warns when that isn't what it says, and gives the words for it. */
    private leads(kind: 'Link' | 'Picture', to: string, text: string, title = ''): DocumentLink {
        this.count(kind);
        if (this.found.length < MOST_LISTED) this.found.push({ kind, text, to, line: this.line + 1 });
        const at = `Line ${(this.line + 1).toLocaleString('en-US')}`;
        // (Browsers leave control characters and spaces out of an address before reading it.)
        const scheme = /^(javascript|vbscript|data):/i.exec([...to].filter((c) => c > ' ').join(''))?.[1].toLowerCase();
        if (kind === 'Link' && scheme && !(scheme === 'data' && /^\s*data:image\//i.test(to)))
            this.warn('scheme', `${at} has a link that runs or opens what’s written in it (${scheme}:), rather than leading to a page. GitHub takes such links out; other viewers may not.`);
        const says = /^(?:https?:\/\/|www\.)\S+$/i.test(text.trim()) ? siteOf(text.replace(/^\s*www\./i, 'http://')) : null;
        const site = says && siteOf(to);
        if (kind === 'Link' && says && site && says !== site && !says.endsWith(`.${site}`) && !site.endsWith(`.${says}`))
            this.warn('elsewhere', `${at} has a link that reads as an address at ${says.slice(0, 100)}, but leads to ${site.slice(0, 100)}.`);
        const address = to.length > 300 ? `${to.slice(0, 300)}…` : to;
        const named = title ? ` (“${title.slice(0, 200)}”)` : '';
        if (kind === 'Picture') return { about: `A picture, not fetched: ${address || 'no address'}${named}` };
        return { about: to.startsWith('#') ? `Leads to a heading in this document: ${address}${named}` : to ? `Leads to ${address}${named}` : `Leads nowhere${named}` };
    }

    private pictureRun(to: string, alt: string, title = ''): DocumentRun {
        const name = alt || (to.startsWith('data:') ? 'a picture written in the document' : decodeName(to));
        return { kind: 'object', text: `Picture: ${name.slice(0, 200)}`, link: this.leads('Picture', to, alt, title) };
    }

    /** Text in pieces, as the page shows it. HTML tags among them change the style until they close. */
    runs(list: Inline[], base: DocumentStyle, link?: DocumentLink, out: DocumentRun[] = []): DocumentRun[] {
        /** HTML tags open here, with what each changes. */
        const open: { name: string; style: DocumentStyle; link?: DocumentLink }[] = [];
        for (const x of list) {
            if (this.runsLeft-- <= 0) break;
            const style = open.reduce((s, o) => ({ ...s, ...o.style }), base);
            const led = open.findLast((o) => o.link)?.link ?? link;
            switch (x.kind) {
                case 'text':
                    if (x.text) out.push({ kind: 'text', text: x.text, style: this.style(style), ...(led ? { link: led } : {}) });
                    break;
                case 'code':
                    out.push({ kind: 'text', text: x.text, style: this.style({ ...style, family: 'monospace', back: CODE }), ...(led ? { link: led } : {}) });
                    break;
                case 'break':
                    out.push({ kind: 'break' });
                    break;
                case 'softbreak':
                    out.push({ kind: 'text', text: ' ', style: this.style(style) });
                    break;
                case 'emphasis':
                    this.runs(x.children, { ...style, italic: true }, led, out);
                    break;
                case 'strong':
                    this.runs(x.children, { ...style, bold: true }, led, out);
                    break;
                case 'strike':
                    this.runs(x.children, { ...style, strike: true }, led, out);
                    break;
                case 'link':
                    this.runs(x.children, { ...style, color: LINK, underline: 'single' }, this.leads('Link', x.to, textOf(x.children), x.title), out);
                    break;
                case 'picture':
                    out.push(this.pictureRun(x.to, textOf(x.children), x.title));
                    break;
                case 'footnote': {
                    if (!this.notes.has(x.label)) this.notes.set(x.label, this.notes.size + 1);
                    out.push({
                        kind: 'text',
                        text: `${this.notes.get(x.label)}`,
                        style: this.style({ ...style, raise: 'up', color: LINK }),
                        link: { about: 'A footnote, at the end of the document.' },
                    });
                    break;
                }
                case 'html': {
                    const comment = commentText(x.text);
                    if (comment !== null) this.hide('Comment', comment);
                    const tag = readTag(x.text);
                    if (!tag) break;
                    const runs = active(tag);
                    if (runs) this.warn('active', `Line ${(this.line + 1).toLocaleString('en-US')} has ${runs}. It isn’t run here, and GitHub takes it out; a viewer that allows HTML runs it.`);
                    if (tag.closes) {
                        const at = open.findLastIndex((o) => o.name === tag.name);
                        if (at >= 0) open.splice(at);
                        break;
                    }
                    if (tag.name === 'br') out.push({ kind: 'break' });
                    else if (tag.name === 'img') out.push(this.pictureRun(plain(tag.attributes.src ?? ''), plain(tag.attributes.alt ?? '')));
                    else if (open.length < 50) {
                        const changes = tagStyle(tag.name, style);
                        // What a link in HTML says comes after it.
                        if (tag.name === 'a' && tag.attributes.href !== undefined)
                            open.push({ name: 'a', style: { color: LINK, underline: 'single' }, link: this.leads('Link', plain(tag.attributes.href), textAfter(list, x)) });
                        else if (changes) open.push({ name: tag.name, style: changes });
                    }
                }
            }
        }
        return out;
    }

    private paragraph(text: string, more: Partial<DocumentParagraph> = {}, style: DocumentStyle = { size: TEXT }): DocumentParagraph {
        return { kind: 'paragraph', runs: this.runs(this.read(text), style), spaceAfter: GAP, ...more };
    }

    private code(text: string): DocumentParagraph {
        return {
            kind: 'paragraph',
            runs: [{ kind: 'text', text: text.replace(/\n$/, '') || ' ', style: this.style({ size: CODE_FONT, family: 'monospace' }) }],
            background: CODE,
            keepSpaces: true,
            indentLeft: 6,
            indentRight: 6,
            spaceAfter: GAP,
        };
    }

    private rule(): DocumentParagraph {
        return {
            kind: 'paragraph',
            runs: [{ kind: 'text', text: ' ', style: this.style({ size: 3, color: '#d0d7de' }) }],
            border: { top: false, left: false, bottom: true, right: false, thick: false, double: false },
            spaceAfter: GAP,
        };
    }

    private heading(level: number, list: Inline[], align?: Align): DocumentParagraph {
        this.count('Heading');
        if (this.headings.length < MOST_LISTED) this.headings.push({ level, text: textOf(list).trim() });
        return {
            kind: 'paragraph',
            runs: this.runs(list, { size: SIZES[level - 1], bold: true, ...(level === 6 ? { color: MUTED } : {}) }),
            spaceBefore: this.blocksLeft === MOST_BLOCKS - 1 ? 0 : 8,
            spaceAfter: 5,
            ...(align ? { align } : {}),
        };
    }

    /** A block of HTML: its text in lines where its tags start them, its formatting, links and pictures. */
    private html(text: string): DocumentBlock[] {
        const out: DocumentBlock[] = [];
        let pieces: Inline[] = [];
        let level = 0;
        let pre = false;
        /** Inside a script or style sheet, whose text isn't for reading. */
        let code: string | null = null;
        const aligns: [string, Align][] = [];
        const flush = () => {
            const list = pieces;
            pieces = [];
            const align = aligns.findLast(([, a]) => a)?.[1];
            if (!list.some((p) => (p.kind === 'text' ? p.text.trim() : p.kind === 'html' && /^<(?:img|!--|br|a)\b/i.test(p.text)) || (p.kind === 'html' && p.text.startsWith('<!--')))) {
                // Nothing to see, but its tags are still looked at.
                this.runs(list, { size: TEXT });
                return;
            }
            const made = level
                ? this.heading(level, list, align)
                : ({
                      kind: 'paragraph',
                      runs: this.runs(list, { size: TEXT }),
                      spaceAfter: GAP,
                      ...(align ? { align } : {}),
                      ...(pre ? { keepSpaces: true, background: CODE } : {}),
                  } satisfies DocumentParagraph);
            if (made.runs.some((r) => r.kind !== 'break' && (r.kind !== 'text' || r.text.trim()))) out.push(made);
        };
        for (const piece of htmlPieces(text)) {
            const tag = piece.kind === 'html' ? readTag(piece.text) : null;
            if (code) {
                if (tag?.closes && tag.name === code) code = null;
                continue;
            }
            if (piece.kind === 'text') pieces.push({ kind: 'text', text: plain(pre ? piece.text : piece.text.replace(/\s+/g, ' ')) });
            if (piece.kind !== 'html') continue;
            if (tag && !tag.closes && (tag.name === 'script' || tag.name === 'style')) {
                code = tag.name;
                pieces.push(piece);
                continue;
            }
            if (!tag || !STARTS_LINE.test(tag.name)) {
                pieces.push(piece);
                if (tag && (tag.name === 'td' || tag.name === 'th') && tag.closes) pieces.push({ kind: 'text', text: '   ' });
                continue;
            }
            flush();
            pieces.push(piece);
            if (tag.name === 'hr') out.push(this.rule());
            if (/^h[1-6]$/.test(tag.name)) level = tag.closes ? 0 : Number(tag.name[1]);
            if (tag.name === 'pre') pre = !tag.closes;
            if (tag.name === 'li' && !tag.closes) pieces.push({ kind: 'text', text: '• ' });
            if (tag.closes) {
                const at = aligns.findLastIndex(([name]) => name === tag.name);
                if (at >= 0) aligns.splice(at);
            } else if (aligns.length < 100) {
                const said = tag.name === 'center' ? 'center' : tag.attributes.align?.toLowerCase();
                aligns.push([tag.name, said === 'center' || said === 'right' || said === 'left' ? said : undefined]);
            }
        }
        flush();
        return out;
    }

    /** A list: each item's mark hangs to the left of its first line, and the rest lines up with the text. */
    private list(b: Extract<Block, { kind: 'list' }>): DocumentBlock {
        const blocks: DocumentBlock[] = [];
        this.count('List');
        for (const [i, item] of b.items.entries()) {
            if (this.blocksLeft-- <= 0) break;
            this.line = item.first;
            const mark = item.task !== undefined ? (item.task ? '☑' : '☐') : b.start === null ? '•' : `${b.start + i}${b.mark}`;
            const inside = this.blocks(item.children);
            const first = inside[0];
            const marked: DocumentRun[] = [{ kind: 'text', text: mark, style: this.style({ size: TEXT }) }, { kind: 'tab' }];
            if (first?.kind === 'paragraph' && !first.background && !first.border && !first.align) inside[0] = { ...first, runs: [...marked, ...first.runs], indentFirst: -INDENT };
            else inside.unshift({ kind: 'paragraph', runs: marked, indentFirst: -INDENT });
            if (!b.loose) for (const [k, p] of inside.entries()) if (p.kind === 'paragraph' && !p.background) inside[k] = { ...p, spaceAfter: 2 };
            blocks.push({ kind: 'group', indent: INDENT, blocks: inside });
        }
        return { kind: 'group', indent: 0, blocks, spaceAfter: b.loose ? 0 : GAP - 2 };
    }

    private quote(children: Block[]): DocumentBlock {
        const first = children[0];
        const notice = first?.kind === 'paragraph' ? /^\[!([A-Za-z]+)\][ \t]*(?:\n|$)/.exec(first.text) : null;
        const kind = notice && NOTICES[notice[1].toUpperCase()];
        this.count(kind ? 'Notice' : 'Quote');
        if (!kind || first.kind !== 'paragraph') return { kind: 'group', indent: 9, bar: '#d0d7de', blocks: this.blocks(children, { size: TEXT, color: MUTED }), spaceAfter: GAP };
        const rest = first.text.slice(notice[0].length);
        const label: DocumentBlock = { kind: 'paragraph', runs: [{ kind: 'text', text: kind[0], style: this.style({ size: TEXT, bold: true, color: kind[1] }) }], spaceAfter: 3 };
        return { kind: 'group', indent: 9, bar: kind[1], blocks: [label, ...this.blocks(rest ? [{ ...first, text: rest }, ...children.slice(1)] : children.slice(1))], spaceAfter: GAP };
    }

    private table(b: Extract<Block, { kind: 'table' }>): DocumentBlock[] {
        this.count('Table');
        const cell = (text: string, column: number, style: DocumentStyle): DocumentBlock[] => [
            this.paragraph(text, { spaceBefore: 2, spaceAfter: 2, ...(b.align[column] ? { align: b.align[column] } : {}) }, style),
        ];
        const rows = [b.align.map((_, c) => cell(b.head[c] ?? '', c, { size: TEXT, bold: true }))];
        for (const [i, row] of b.rows.entries()) {
            this.blocksLeft -= b.align.length / 4;
            if (this.blocksLeft <= 0) break;
            this.line = b.first + 2 + i;
            rows.push(b.align.map((_, c) => cell(row[c] ?? '', c, { size: TEXT })));
        }
        return [
            { kind: 'table', columns: [], relative: false, rows, lines: true, fills: [b.align.map(() => CODE)] },
            { kind: 'paragraph', runs: [{ kind: 'text', text: ' ', style: this.style({ size: 4 }) }] },
        ];
    }

    blocks(list: Block[], style?: DocumentStyle): DocumentBlock[] {
        const out: DocumentBlock[] = [];
        for (const b of list) {
            if (this.blocksLeft-- <= 0 || this.runsLeft <= 0) break;
            this.line = b.first;
            switch (b.kind) {
                case 'paragraph': {
                    const p = this.paragraph(b.text, {}, style);
                    // (A paragraph that's only a comment leaves nothing.)
                    if (p.runs.length) out.push(p);
                    break;
                }
                case 'heading':
                    out.push(this.heading(b.level, this.read(b.text)));
                    break;
                case 'rule':
                    out.push(this.rule());
                    break;
                case 'code': {
                    this.count('Code block');
                    const language = b.info.split(/\s/)[0];
                    if (language && this.languages.size < 50) this.languages.add(language.slice(0, 40));
                    out.push(this.code(b.text));
                    break;
                }
                case 'settings':
                    out.push(this.code(b.text));
                    break;
                case 'html':
                    out.push(...this.html(b.text));
                    break;
                case 'quote':
                    out.push(this.quote(b.children));
                    break;
                case 'list':
                    out.push(this.list(b));
                    break;
                case 'table':
                    out.push(...this.table(b));
                    break;
            }
        }
        return out;
    }

    /** The whole page, footnotes at its end. */
    page(title: string): DocumentPreview {
        const body = this.blocks(this.document.blocks);
        const footnotes = new Map<string, Extract<Block, { kind: 'footnote' }>>();
        const definitions: Extract<Block, { kind: 'definition' }>[] = [];
        const gather = (list: Block[]) => {
            for (const b of list) {
                if (b.kind === 'footnote' && !footnotes.has(b.key)) footnotes.set(b.key, b);
                if (b.kind === 'definition') definitions.push(b);
                if ('children' in b) gather(b.children);
                if (b.kind === 'list') for (const i of b.items) gather(i.children);
            }
        };
        gather(this.document.blocks);
        // (A footnote can point to others, which are then added to the end.)
        if (this.notes.size) body.push(this.rule());
        for (const [key, number] of this.notes) {
            const note = footnotes.get(key);
            if (!note) continue;
            const inside = this.blocks(note.children, { size: 9 });
            const mark: DocumentRun[] = [{ kind: 'text', text: `${number}.`, style: this.style({ size: 9 }) }, { kind: 'tab' }];
            if (inside[0]?.kind === 'paragraph' && !inside[0].background) inside[0] = { ...inside[0], runs: [...mark, ...inside[0].runs], indentFirst: -INDENT };
            else inside.unshift({ kind: 'paragraph', runs: mark, indentFirst: -INDENT });
            body.push({ kind: 'group', indent: INDENT, blocks: inside });
        }
        for (const [key, note] of footnotes) {
            this.line = note.first;
            if (!this.notes.has(key))
                this.hide(
                    'Footnote nothing points to',
                    note.children
                        .map((c) => ('text' in c ? c.text : ''))
                        .join(' ')
                        .trim() || note.label
                );
        }
        for (const d of definitions) {
            this.line = d.first;
            // (Also how comments are written with no HTML: [//]: # (a comment).)
            if (!this.used.has(d.key) || d.repeated)
                this.hide(d.repeated ? 'Link label defined twice' : 'Link label nothing uses', `[${d.label}]: ${d.target.to}${d.target.title ? ` “${d.target.title}”` : ''}`);
        }
        for (const [kind, n] of this.warned)
            if (n > MOST_WARNED)
                this.warnings.push(
                    `${(n - MOST_WARNED).toLocaleString('en-US')} more ${kind === 'elsewhere' ? 'links lead somewhere other than they say' : kind === 'scheme' ? 'links run or open what’s written in them' : 'places have HTML that runs or loads something'}.`
                );
        const cut = this.blocksLeft <= 0 || this.runsLeft <= 0;
        this.hidden.sort((a, b) => a.line - b.line);
        return {
            kind: 'document',
            title,
            pages: [{ title, fixed: [], body }],
            start: 0,
            styles: this.styles,
            pictures: [],
            note: `The document about as GitHub shows it. Nothing is fetched or run: pictures are boxes with their names, and pointing at a link or a picture says where it leads.${cut ? ' It’s long: only its start is shown.' : ''}`,
        };
    }
}

/** A picture's file name, from its address. */
function decodeName(to: string): string {
    const name = to.split(/[?#]/)[0].split('/').at(-1) || to;
    try {
        return decodeURIComponent(name);
    } catch {
        return name;
    }
}

/** What an HTML link's text is: the pieces after its tag, up to where it closes. */
function textAfter(list: Inline[], tag: Inline): string {
    let text = '';
    for (let i = list.indexOf(tag) + 1; i < list.length && text.length < 1000; i++) {
        const x = list[i];
        if (x.kind === 'html' && /^<\/?a\b/i.test(x.text)) break;
        text += textOf([x]);
    }
    return text.trim();
}

/** How a formatting tag changes the text in it. */
function tagStyle(name: string, now: DocumentStyle): DocumentStyle | null {
    switch (name) {
        case 'b':
        case 'strong':
        case 'summary':
            return { bold: true };
        case 'i':
        case 'em':
        case 'var':
        case 'cite':
            return { italic: true };
        case 'u':
        case 'ins':
            return { underline: 'single' };
        case 's':
        case 'del':
        case 'strike':
            return { strike: true };
        case 'code':
        case 'kbd':
        case 'samp':
        case 'tt':
            return { family: 'monospace', back: CODE };
        case 'sub':
            return { raise: 'down' };
        case 'sup':
            return { raise: 'up' };
        case 'small':
            return { size: (now.size ?? TEXT) * 0.85 };
        case 'mark':
            return { back: '#fff8c5' };
        default:
            return null;
    }
}
