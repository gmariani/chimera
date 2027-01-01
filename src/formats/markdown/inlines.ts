import ENTITIES from './entities.json';

/**
 * What's inside a paragraph, heading or table cell: emphasis, code, links, pictures, HTML (CommonMark 0.31.2 section 6,
 * by the method its appendix describes), and GitHub's additions (GitHub Flavored Markdown 0.29: strikethrough, and
 * addresses that are links without being marked; and its footnotes, which that spec leaves out).
 */

export type Inline =
    | { kind: 'text'; text: string }
    | { kind: 'code'; text: string }
    | { kind: 'html'; text: string }
    | { kind: 'break' }
    | { kind: 'softbreak' }
    | { kind: 'footnote'; label: string }
    | { kind: 'emphasis' | 'strong' | 'strike'; children: Inline[] }
    /** `bare` when the text is an address, and the link was made from it. */
    | { kind: 'link'; to: string; title: string; children: Inline[]; bare?: boolean }
    | { kind: 'picture'; to: string; title: string; children: Inline[] };

export interface Target {
    to: string;
    title: string;
}

export interface Context {
    /** Where a label used in place of an address leads, by `labelKey`; null when it's defined nowhere. */
    target(key: string): Target | null;
    /** GitHub's additions too. */
    github: boolean;
    /** Whether a footnote has this label. */
    footnote?(key: string): boolean;
}

const entities = ENTITIES as Record<string, string>;
const PUNCTUATION = /[!-/:-@[-`{-~]/;
const ENTITY = /&(?:#[xX]([0-9a-fA-F]{1,6})|#(\d{1,7})|([A-Za-z][A-Za-z0-9]{1,31}));/y;
/** A link's label: up to 999 characters, no brackets that aren't escaped. */
const LABEL = /\[((?:[^\\[\]]|\\[\s\S]){0,999})\]/y;
const ADDRESS = /<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>\0-\x1f]*)>/y; // eslint-disable-line no-control-regex
const EMAIL = /<([\w.!#$%&'*+/=?^`{|}~-]{1,256}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*)>/y;
const ATTRIBUTE = String.raw`\s+[A-Za-z_:][\w.:-]*(?:\s*=\s*(?:[^\s"'=<>\x60]+|'[^']*'|"[^"]*"))?`;
const OPEN_TAG = String.raw`<[A-Za-z][A-Za-z0-9-]*(?:${ATTRIBUTE})*\s*/?>`;
const CLOSE_TAG = String.raw`</[A-Za-z][A-Za-z0-9-]*\s*>`;
const TAG = new RegExp(`(?:${OPEN_TAG}|${CLOSE_TAG})`, 'y');
/** A line that's one whole tag and nothing else: it starts an HTML block. */
export const TAG_LINE = new RegExp(`^(?:${OPEN_TAG}|${CLOSE_TAG})\\s*$`);
const BARE_ADDRESS = /(?:https?:\/\/|ftp:\/\/|www\.)[^\s<]{1,4096}/iy;
const BARE_EMAIL = /[A-Za-z0-9._+-]{1,128}@[A-Za-z0-9_-]{1,64}(?:\.[A-Za-z0-9_-]{1,64}){1,16}/g;
/** Tags that hold text: marks nested deeper than this are left as the text they're written in. */
const MOST_NESTED = 100;

const matchAt = (pattern: RegExp, text: string, at: number) => {
    pattern.lastIndex = at;
    return pattern.exec(text);
};

/** The character an entity at `at` stands for, and how long it is as written. */
function entityAt(text: string, at: number): { text: string; length: number } | null {
    const m = matchAt(ENTITY, text, at);
    if (!m) return null;
    if (m[3]) return Object.hasOwn(entities, m[3]) ? { text: entities[m[3]], length: m[0].length } : null;
    const code = m[1] ? parseInt(m[1], 16) : Number(m[2]);
    const valid = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
    return { text: valid ? String.fromCodePoint(code) : '\uFFFD', length: m[0].length };
}

/** Text with its backslash escapes and entities taken out, for addresses, titles and code's language. */
export function plain(text: string): string {
    if (!/[\\&]/.test(text)) return text;
    let out = '';
    for (let i = 0; i < text.length;) {
        if (text[i] === '\\' && i + 1 < text.length && PUNCTUATION.test(text[i + 1])) {
            out += text[i + 1];
            i += 2;
            continue;
        }
        const entity = text[i] === '&' ? entityAt(text, i) : null;
        out += entity ? entity.text : text[i];
        i += entity ? entity.length : 1;
    }
    return out;
}

/** What labels are compared by: their case and how much whitespace they have don't count. */
export const labelKey = (label: string) => label.trim().replace(/\s+/g, ' ').toLowerCase().toUpperCase();

/** A link's address at `at`, as written in <…> or bare; and where it ends. */
export function readAddress(text: string, at: number): { value: string; end: number } | null {
    if (text[at] === '<') {
        for (let i = at + 1; i < text.length; i++) {
            if (text[i] === '\\') i++;
            else if (text[i] === '>') return { value: plain(text.slice(at + 1, i)), end: i + 1 };
            else if (text[i] === '<' || text[i] === '\n') return null;
        }
        return null;
    }
    let depth = 0;
    let i = at;
    for (; i < text.length; i++) {
        const c = text[i];
        if (c === '\\' && i + 1 < text.length && PUNCTUATION.test(text[i + 1])) i++;
        else if (c <= ' ' || c === '\x7f') break;
        else if (c === '(') {
            if (++depth > 32) return null;
        } else if (c === ')' && --depth < 0) break;
    }
    if (i === at || depth > 0) return null;
    return { value: plain(text.slice(at, i)), end: i };
}

/** A link's title at `at`, in quotes or parentheses; and where it ends. */
export function readTitle(text: string, at: number): { value: string; end: number } | null {
    const open = text[at];
    const close = open === '(' ? ')' : open;
    if (open !== '"' && open !== "'" && open !== '(') return null;
    for (let i = at + 1; i < text.length; i++) {
        if (text[i] === '\\') i++;
        else if (text[i] === close) return { value: plain(text.slice(at + 1, i)), end: i + 1 };
        else if (open === '(' && text[i] === '(') return null;
    }
    return null;
}

/** A label at `at` with something in it, and where it ends. */
export function readLabel(text: string, at: number): { label: string; end: number } | null {
    const m = matchAt(LABEL, text, at);
    return m && m[1].trim() ? { label: m[1], end: at + m[0].length } : null;
}

const skipSpace = (text: string, at: number) => {
    while (at < text.length && /[ \t\n]/.test(text[at])) at++;
    return at;
};

/** A piece as it's worked on: in a list, so that what's between two marks can be moved into one piece. */
interface Node {
    inline: Inline;
    depth: number;
    prev: Node | null;
    next: Node | null;
}

/** A run of *, _ or ~ that may open or close emphasis. */
interface Mark {
    node: Node;
    char: string;
    count: number;
    original: number;
    opens: boolean;
    closes: boolean;
    at: number;
    prev: Mark | null;
    next: Mark | null;
}

interface Bracket {
    node: Node;
    picture: boolean;
    active: boolean;
    /** The last mark before it. */
    mark: Mark | null;
    /** Just after it. */
    at: number;
    /** Another bracket was opened inside it. */
    holdsBracket: boolean;
}

class Reader {
    private at = 0;
    private first: Node | null = null;
    private last: Node | null = null;
    private marks: Mark | null = null;
    private readonly brackets: Bracket[] = [];
    /** Runs of backticks looked for and not found, by length, so each is only looked for once. */
    private ticks: Map<number, number> | null = null;
    /** Ends of comments and the like that aren't in the rest of the text. */
    private readonly missing = new Set<string>();

    constructor(
        private readonly text: string,
        private readonly context: Context
    ) {}

    read(): Inline[] {
        const { text } = this;
        while (this.at < text.length) this.step(text[this.at]);
        this.emphasis(-1);
        return this.take(this.first, null);
    }

    private push(inline: Inline, depth = 0): Node {
        const node: Node = { inline, depth, prev: this.last, next: null };
        if (this.last) this.last.next = node;
        else this.first = node;
        this.last = node;
        return node;
    }

    private addText(text: string): void {
        if (this.last?.inline.kind === 'text' && this.last !== this.marks?.node && this.last !== this.brackets.at(-1)?.node) this.last.inline.text += text;
        else this.push({ kind: 'text', text });
    }

    private remove(node: Node): void {
        if (node.prev) node.prev.next = node.next;
        else this.first = node.next;
        if (node.next) node.next.prev = node.prev;
        else this.last = node.prev;
    }

    /** The pieces from `from` up to `to`, with text that's side by side joined, and addresses in it made links. */
    private take(from: Node | null, to: Node | null): Inline[] {
        const out: Inline[] = [];
        for (let n = from; n && n !== to; n = n.next) {
            const last = out.at(-1);
            if (n.inline.kind === 'text' && last?.kind === 'text') last.text += n.inline.text;
            else if (n.inline.kind !== 'text' || n.inline.text) out.push(n.inline);
        }
        return out;
    }

    private step(c: string): void {
        const { text } = this;
        switch (c) {
            case '\n': {
                const last = this.last?.inline;
                let hard = false;
                if (last?.kind === 'text') {
                    hard = last.text.endsWith('  ');
                    last.text = last.text.replace(/ +$/, '');
                }
                this.push({ kind: hard ? 'break' : 'softbreak' });
                this.at++;
                while (text[this.at] === ' ' || text[this.at] === '\t') this.at++;
                return;
            }
            case '\\': {
                const next = text[this.at + 1];
                if (next === '\n') {
                    this.push({ kind: 'break' });
                    this.at += 2;
                    while (text[this.at] === ' ' || text[this.at] === '\t') this.at++;
                } else if (next !== undefined && PUNCTUATION.test(next)) {
                    this.addText(next);
                    this.at += 2;
                } else {
                    this.addText('\\');
                    this.at++;
                }
                return;
            }
            case '`':
                return this.code();
            case '*':
            case '_':
                return this.run(c);
            case '~':
                if (this.context.github) return this.run(c);
                break;
            case '!':
                if (text[this.at + 1] === '[') {
                    this.at += 2;
                    this.bracket(this.push({ kind: 'text', text: '![' }), true);
                    return;
                }
                break;
            case '[': {
                const note = this.context.github && text[this.at + 1] === '^' ? readLabel(text, this.at) : null;
                if (note && this.context.footnote?.(labelKey(note.label.slice(1)))) {
                    this.push({ kind: 'footnote', label: labelKey(note.label.slice(1)) });
                    this.at = note.end;
                    return;
                }
                this.at++;
                this.bracket(this.push({ kind: 'text', text: '[' }), false);
                return;
            }
            case ']':
                return this.closeBracket();
            case '<':
                return this.angle();
            case '&': {
                const entity = entityAt(text, this.at);
                this.addText(entity?.text ?? '&');
                this.at += entity?.length ?? 1;
                return;
            }
            case 'h':
            case 'H':
            case 'w':
            case 'W':
            case 'f':
            case 'F':
                if (this.context.github && !this.brackets.length && this.bareAddress()) return;
        }
        // Plain text, up to the next character that could mean something.
        const from = this.at++;
        const stop = this.context.github ? /[\n\\`*_~![\]<&]|(?<![A-Za-z0-9])[hwf]/gi : /[\n\\`*_![\]<&]/g;
        stop.lastIndex = this.at;
        const next = stop.exec(text);
        this.at = next ? next.index : text.length;
        this.addText(text.slice(from, this.at));
    }

    private code(): void {
        const { text } = this;
        let open = this.at;
        while (text[open] === '`') open++;
        const length = open - this.at;
        // The last place a run of each length is, worked out once.
        if (!this.ticks) {
            this.ticks = new Map();
            for (const m of text.matchAll(/`+/g)) this.ticks.set(m[0].length, m.index);
        }
        if ((this.ticks.get(length) ?? -1) >= open) {
            const run = /`+/g;
            run.lastIndex = open;
            for (let m = run.exec(text); m; m = run.exec(text)) {
                if (m[0].length !== length) continue;
                let inside = text.slice(open, m.index).replace(/\n/g, ' ');
                if (inside.startsWith(' ') && inside.endsWith(' ') && /[^ ]/.test(inside)) inside = inside.slice(1, -1);
                this.push({ kind: 'code', text: inside });
                this.at = m.index + length;
                return;
            }
        }
        this.addText('`'.repeat(length));
        this.at = open;
    }

    /** A run of marks: whether it can open or close emphasis goes by what's on each side of it. */
    private run(char: string): void {
        const { text } = this;
        let end = this.at;
        while (text[end] === char) end++;
        const count = end - this.at;
        const before = this.at ? (/[\uDC00-\uDFFF]/.test(text[this.at - 1]) && this.at > 1 ? text.slice(this.at - 2, this.at) : text[this.at - 1]) : '\n';
        const after = end < text.length ? String.fromCodePoint(text.codePointAt(end)!) : '\n';
        const space = (c: string) => /^\s$/u.test(c);
        const mark = (c: string) => /^[\p{P}\p{S}]$/u.test(c);
        const left = !space(after) && (!mark(after) || space(before) || mark(before));
        const right = !space(before) && (!mark(before) || space(after) || mark(after));
        const node = this.push({ kind: 'text', text: text.slice(this.at, end) });
        const opens = char === '_' ? left && (!right || mark(before)) : left;
        const closes = char === '_' ? right && (!left || mark(after)) : right;
        if ((opens || closes) && !(char === '~' && count > 2)) {
            const m: Mark = { node, char, count, original: count, opens, closes, at: this.at, prev: this.marks, next: null };
            if (this.marks) this.marks.next = m;
            this.marks = m;
        }
        this.at = end;
    }

    private drop(m: Mark): void {
        if (m.prev) m.prev.next = m.next;
        if (m.next) m.next.prev = m.prev;
        else this.marks = m.prev;
    }

    /** Pairs up the marks past `bottom` (a place in the text), each that closes with the nearest that opens. */
    private emphasis(bottom: number): void {
        /** For each kind of closing mark, below where there's nothing that opens it. */
        const floors = new Map<string, number>();
        let closer: Mark | null = null;
        for (let m = this.marks; m && m.at > bottom; m = m.prev) closer = m;
        while (closer) {
            if (!closer.closes) {
                closer = closer.next;
                continue;
            }
            const key = `${closer.char}${closer.opens}${closer.char === '~' ? closer.count : closer.original % 3}`;
            const floor = Math.max(bottom, floors.get(key) ?? -1);
            let opener: Mark | null = closer.prev;
            for (; opener && opener.at > floor; opener = opener.prev) {
                if (opener.char !== closer.char || !opener.opens) continue;
                if (closer.char === '~') {
                    if (opener.count === closer.count) break;
                } else if (!((closer.opens || opener.closes) && closer.original % 3 !== 0 && (opener.original + closer.original) % 3 === 0)) break;
            }
            if (!opener || opener.at <= floor) {
                floors.set(key, closer.prev?.at ?? -1);
                const next: Mark | null = closer.next;
                if (!closer.opens) this.drop(closer);
                closer = next;
                continue;
            }
            const used = closer.char === '~' ? closer.count : closer.count >= 2 && opener.count >= 2 ? 2 : 1;
            this.wrap(opener.node, closer.node, closer.char === '~' ? 'strike' : used === 2 ? 'strong' : 'emphasis');
            // Marks between the two pair with nothing.
            opener.next = closer;
            closer.prev = opener;
            for (const m of [opener, closer]) {
                m.count -= used;
                (m.node.inline as { text: string }).text = m.char.repeat(m.count);
            }
            if (!opener.count) {
                this.remove(opener.node);
                this.drop(opener);
            }
            if (!closer.count) {
                const next: Mark | null = closer.next;
                this.remove(closer.node);
                this.drop(closer);
                closer = next;
            }
        }
        while (this.marks && this.marks.at > bottom) this.drop(this.marks);
    }

    private depthOf(from: Node | null, to: Node | null): number {
        let depth = 0;
        for (let n = from; n && n !== to; n = n.next) depth = Math.max(depth, n.depth);
        return depth + 1;
    }

    /** Moves what's between two pieces into one. Past the nesting any real text has, it's left as it is. */
    private wrap(open: Node, close: Node, kind: 'emphasis' | 'strong' | 'strike'): void {
        const depth = this.depthOf(open.next, close);
        if (depth > MOST_NESTED) return;
        const node: Node = { inline: { kind, children: this.take(open.next, close) }, depth, prev: open, next: close };
        open.next = node;
        close.prev = node;
    }

    private bracket(node: Node, picture: boolean): void {
        const outer = this.brackets.at(-1);
        if (outer) outer.holdsBracket = true;
        this.brackets.push({ node, picture, active: true, mark: this.marks, at: this.at, holdsBracket: false });
    }

    private closeBracket(): void {
        const inner = this.at++;
        const open = this.brackets.pop();
        const target = open?.active ? this.target(open, inner) : null;
        const depth = target ? this.depthOf(open!.node.next, null) : 0;
        if (!open || !target || depth > MOST_NESTED) {
            this.addText(']');
            return;
        }
        this.emphasis(open.mark ? open.mark.at : -1);
        const children = this.take(open.node.next, null);
        this.last = open.node.prev;
        if (this.last) this.last.next = null;
        else this.first = null;
        this.push({ kind: open.picture ? 'picture' : 'link', to: target.to, title: target.title, children }, depth);
        this.at = target.end;
        // A link can't be inside another: brackets opened before this one aren't links any more.
        if (!open.picture) for (const b of this.brackets) if (!b.picture) b.active = false;
    }

    /** Where brackets lead: (an address) after them, a [label], or their own text as the label. */
    private target(open: Bracket, inner: number): (Target & { end: number }) | null {
        const { text } = this;
        const after = inner + 1;
        if (text[after] === '(') {
            let at = skipSpace(text, after + 1);
            if (text[at] === ')') return { to: '', title: '', end: at + 1 };
            const address = readAddress(text, at);
            if (address) {
                at = skipSpace(text, address.end);
                const title = at > address.end ? readTitle(text, at) : null;
                if (title) at = skipSpace(text, title.end);
                if (text[at] === ')') return { to: address.value, title: title?.value ?? '', end: at + 1 };
            }
        }
        const named = readLabel(text, after);
        const collapsed = text.startsWith('[]', after);
        if (!named && open.holdsBracket) return null;
        const label = named?.label ?? text.slice(open.at, inner);
        if (!label.trim() || label.length > 999) return null;
        const found = this.context.target(labelKey(label));
        return found && { ...found, end: named?.end ?? (collapsed ? after + 2 : after) };
    }

    /** An address in <…>, or HTML. */
    private angle(): void {
        const { text, at } = this;
        const address = matchAt(ADDRESS, text, at);
        const email = address ? null : matchAt(EMAIL, text, at);
        const found = address ?? email;
        if (found) {
            this.push({ kind: 'link', to: `${email ? 'mailto:' : ''}${found[1]}`, title: '', children: [{ kind: 'text', text: found[1] }], bare: true });
            this.at += found[0].length;
            return;
        }
        const html = matchAt(TAG, text, at)?.[0] ?? this.markup();
        if (html) this.push({ kind: 'html', text: html });
        else this.addText('<');
        this.at += html?.length ?? 1;
    }

    /** A comment, a processing instruction, a declaration or CDATA. */
    private markup(): string | null {
        const { text, at } = this;
        for (const short of ['<!-->', '<!--->']) if (text.startsWith(short, at)) return short;
        const end = text.startsWith('<!--', at) ? '-->' : text.startsWith('<?', at) ? '?>' : text.startsWith('<![CDATA[', at) ? ']]>' : /^<![A-Za-z]/.test(text.slice(at, at + 3)) ? '>' : null;
        if (!end || this.missing.has(end)) return null;
        const to = text.indexOf(end, at + 2);
        if (to < 0) this.missing.add(end);
        return to < 0 ? null : text.slice(at, to + end.length);
    }

    /** GitHub's: http://, https://, ftp:// or www. and what follows is a link, without the punctuation that ends the sentence. */
    private bareAddress(): boolean {
        const { text, at } = this;
        let found = matchAt(BARE_ADDRESS, text, at)?.[0];
        // (cmark-gfm takes http:// after anything but a letter or digit, such as a quote; www. only after what the spec says.)
        if (!found || (at && !(found.includes('://') ? /[^A-Za-z0-9]/ : /[\s*_~(]/).test(text[at - 1]))) return false;
        for (;;) {
            const entity = /&[A-Za-z0-9]{1,32};$/.exec(found);
            if (entity) found = found.slice(0, entity.index);
            else if (/[?!.,:*_~'"]$/.test(found)) found = found.slice(0, -1);
            else if (found.endsWith(')') && found.split(')').length > found.split('(').length) found = found.slice(0, -1);
            else break;
        }
        const host = /^(?:[a-z]+:\/\/)?([^/?#:]*)/i.exec(found)![1];
        const parts = host.split('.');
        // (A domain of one word is allowed after http://: GitHub's own code takes http://localhost.)
        if (!host || (!found.includes('://') && parts.length < 2) || parts.slice(-2).some((p) => p.includes('_')) || /[\s"'()[\]{}|\\^`]/.test(host)) return false;
        this.push({ kind: 'link', to: found.includes('://') ? found : `http://${found}`, title: '', children: [{ kind: 'text', text: found }], bare: true });
        this.at += found.length;
        return true;
    }
}

/** Email addresses in plain text made links, as GitHub does. */
function emails(list: Inline[]): Inline[] {
    return list.flatMap((x): Inline[] => {
        if (x.kind === 'emphasis' || x.kind === 'strong' || x.kind === 'strike') return [{ ...x, children: emails(x.children) }];
        if (x.kind !== 'text' || !x.text.includes('@')) return [x];
        const out: Inline[] = [];
        let at = 0;
        for (const m of x.text.matchAll(BARE_EMAIL)) {
            const address = m[0].replace(/\.+$/, '');
            if (/[-_]$/.test(address)) continue;
            const from = /(?<![A-Za-z0-9])mailto:$/.test(x.text.slice(Math.max(at, m.index - 8), m.index)) ? m.index - 7 : m.index;
            if (from > at) out.push({ kind: 'text', text: x.text.slice(at, from) });
            out.push({ kind: 'link', to: `mailto:${address}`, title: '', children: [{ kind: 'text', text: x.text.slice(from, m.index) + address }], bare: true });
            at = m.index + address.length;
        }
        if (at < x.text.length) out.push({ kind: 'text', text: x.text.slice(at) });
        return out;
    });
}

/** Reads the text of a paragraph, heading or cell. */
export function readInlines(text: string, context: Context): Inline[] {
    const read = new Reader(text.trim(), context).read();
    return context.github ? emails(read) : read;
}

/** What pieces say, without their marks. */
export function textOf(list: Inline[]): string {
    return list
        .map((x) => {
            if (x.kind === 'text' || x.kind === 'code') return x.text;
            if (x.kind === 'break' || x.kind === 'softbreak') return ' ';
            return 'children' in x ? textOf(x.children) : '';
        })
        .join('');
}
