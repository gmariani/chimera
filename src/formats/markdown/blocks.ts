import { labelKey, plain, readAddress, readLabel, readTitle, TAG_LINE, type Target } from './inlines';

/**
 * A Markdown document's blocks: paragraphs, headings, lists, quotes, code, HTML (CommonMark 0.31.2, sections 4 and 5),
 * and GitHub's additions (GitHub Flavored Markdown 0.29: tables and task lists; and its footnotes). Front matter, the
 * settings between two --- lines that static site builders and GitHub read, is in neither spec.
 *
 * Read line by line, as the spec's appendix describes: each line first continues the blocks that are open, then may
 * open more, and what's left of it is text for the innermost.
 */

interface Lines {
    /** Its first line, and its last, from 0. */
    first: number;
    last: number;
}
export type Block = Lines &
    (
        | { kind: 'paragraph'; text: string }
        | { kind: 'heading'; level: number; text: string; underlined: boolean }
        | { kind: 'rule' }
        | { kind: 'code'; fence: string | null; info: string; text: string; closed: boolean }
        | { kind: 'html'; text: string }
        | { kind: 'quote'; children: Block[] }
        | { kind: 'list'; start: number | null; mark: string; loose: boolean; items: Item[] }
        | { kind: 'table'; align: Align[]; head: string[]; rows: string[][] }
        | { kind: 'definition'; label: string; key: string; target: Target; repeated: boolean }
        | { kind: 'footnote'; key: string; label: string; children: Block[] }
        | { kind: 'settings'; text: string }
    );
export type Align = 'left' | 'center' | 'right' | null;
export interface Item extends Lines {
    /** Ticked or not, in a task list. */
    task?: boolean;
    children: Block[];
}

/** Blocks inside blocks, at most: deeper, a line's marks are text. */
const MOST_NESTED = 60;
const MOST_COLUMNS = 200;

const HTML_BLOCKS =
    'address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h1|h2|h3|h4|h5|h6|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul';
/** How each kind of HTML block starts, and the line it ends with (none: a blank one). */
const HTML_KINDS: [RegExp, RegExp | null][] = [
    [/^<(?:script|pre|style|textarea)(?:\s|>|$)/i, /<\/(?:script|pre|style|textarea)>/i],
    [/^<!--/, /-->/],
    [/^<\?/, /\?>/],
    [/^<![A-Za-z]/, />/],
    [/^<!\[CDATA\[/, /\]\]>/],
    [new RegExp(`^</?(?:${HTML_BLOCKS})(?:\\s|/?>|$)`, 'i'), null],
    [TAG_LINE, null],
];

/** A line being read: how far, and in which column, since a tab reaches to the next multiple of 4. */
class Cursor {
    at = 0;
    private column = 0;
    /** Columns of a tab already taken. */
    private taken = 0;

    constructor(readonly text: string) {}

    /** Columns of whitespace before the next thing on the line. */
    get indent(): number {
        let column = this.column;
        for (let i = this.at; i < this.text.length; i++) {
            if (this.text[i] === '\t') column += 4 - (column % 4);
            else if (this.text[i] === ' ') column++;
            else break;
        }
        return column - this.column;
    }
    /** What's next on the line, past whitespace. */
    get next(): string {
        return this.text.slice(this.at).replace(/^[ \t]+/, '');
    }
    get blank(): boolean {
        return !/[^ \t]/.test(this.text.slice(this.at));
    }
    /** Takes this many columns of whitespace, at most. */
    skip(columns: number): void {
        while (columns > 0 && this.at < this.text.length) {
            const c = this.text[this.at];
            if (c === ' ') {
                this.at++;
                this.column++;
                columns--;
            } else if (c === '\t') {
                const left = 4 - (this.column % 4);
                const take = Math.min(left, columns);
                this.column += take;
                columns -= take;
                this.taken = take < left ? this.taken + take : 0;
                if (take === left) this.at++;
            } else break;
        }
    }
    /** Takes characters that aren't whitespace. */
    take(length: number): void {
        this.at += length;
        this.column += length;
    }
    /** The rest of the line; a tab taken in part is spaces for what's left of it. */
    get rest(): string {
        if (!this.taken) return this.text.slice(this.at);
        return ' '.repeat(4 - (this.column % 4 || 4) || 0) + this.text.slice(this.at + 1);
    }
}

/** A block that can take more lines. */
interface Open {
    kind: 'document' | 'quote' | 'list' | 'item' | 'footnote' | 'paragraph' | 'code' | 'fence' | 'html' | 'table';
    children: Block[];
    lines: string[];
    first: number;
    last: number;
    /** An item's: how many columns its content is indented by. A fence's: its own indent. */
    indent: number;
    /** A list's kind of mark (-, +, *, . or )), or a fence. */
    mark: string;
    start: number | null;
    info: string;
    /** An HTML block's last line; none for a blank one. */
    ends: RegExp | null;
    align: Align[];
    items: Item[];
    label: string;
}
const opened = (kind: Open['kind'], first: number, more: Partial<Open> = {}): Open => ({
    kind, first, last: first, children: [], lines: [], indent: 0, mark: '', start: null, info: '', ends: null, align: [], items: [], label: '', ...more,
}); // prettier-ignore

/** A table row's cells: split at each | with no backslash before it. */
function cellsOf(line: string): string[] {
    const inside = line.trim().replace(/^\|/, '');
    const cells: string[] = [];
    let cell = '';
    for (let i = 0; i < inside.length; i++) {
        if (inside[i] === '\\' && inside[i + 1] === '|') {
            cell += '|';
            i++;
        } else if (inside[i] === '\\' && i + 1 < inside.length) {
            cell += inside[i] + inside[++i];
        } else if (inside[i] === '|') {
            cells.push(cell.trim());
            cell = '';
        } else cell += inside[i];
    }
    if (cell.trim() || !cells.length) cells.push(cell.trim());
    return cells;
}

/** The alignment of each column, when a line is the one under a table's headings (| --- | :-: |). */
function alignsOf(line: string): Align[] | null {
    if (!/^[\s|:-]+$/.test(line) || !line.includes('-') || !/[|:]/.test(line)) return null;
    const cells = cellsOf(line);
    if (cells.length > MOST_COLUMNS || !cells.every((c) => /^:?-+:?$/.test(c))) return null;
    return cells.map((c) => (c.startsWith(':') ? (c.endsWith(':') ? 'center' : 'left') : c.endsWith(':') ? 'right' : null));
}

const isRule = (line: string) => /^(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(line);

export interface Document {
    blocks: Block[];
    /** Where labels lead, by `labelKey`. */
    targets: Map<string, Target>;
    footnotes: Set<string>;
}

export function readBlocks(lines: string[], { github = true }: { github?: boolean } = {}): Document {
    const targets = new Map<string, Target>();
    const footnotes = new Set<string>();
    const root = opened('document', 0);
    /** The open blocks, outermost first. */
    const stack: Open[] = [root];
    const tip = () => stack[stack.length - 1];

    /** Takes the definitions ([label]: address "title") a paragraph starts with off it, and gives how many lines they took. */
    const definitions = (o: Open, into: Block[]): number => {
        if (!o.lines[0]?.startsWith('[')) return 0;
        const text = o.lines.join('\n');
        const space = (at: number) => {
            while (text[at] === ' ' || text[at] === '\t') at++;
            return at;
        };
        /** Past whitespace with one line break in it, at most. */
        const gap = (at: number) => {
            at = space(at);
            return text[at] === '\n' ? space(at + 1) : at;
        };
        /** The start of the next line, when there's nothing more on this one. */
        const lineEnd = (at: number) => {
            at = space(at);
            return at === text.length ? at : text[at] === '\n' ? at + 1 : null;
        };
        let used = 0;
        let at = 0;
        while (text[at] === '[') {
            const label = readLabel(text, at);
            if (!label || text[label.end] !== ':') break;
            const address = readAddress(text, gap(label.end + 1));
            if (!address) break;
            const from = gap(address.end);
            const title = from > address.end ? readTitle(text, from) : null;
            const withTitle = title && lineEnd(title.end);
            const end = withTitle ?? lineEnd(address.end);
            if (end === null) break;
            const key = labelKey(label.label);
            const target = { to: address.value, title: withTitle ? title!.value : '' };
            const taken = text.slice(at, end).replace(/\n$/, '').split('\n').length;
            into.push({ kind: 'definition', label: label.label.trim(), key, target, repeated: targets.has(key), first: o.first + used, last: o.first + used + taken - 1 });
            if (!targets.has(key)) targets.set(key, target);
            used += taken;
            at = end;
        }
        return used;
    };

    const close = (): void => {
        const o = stack.pop()!;
        const parent = tip();
        const at = { first: o.first, last: o.last };
        switch (o.kind) {
            case 'paragraph': {
                const used = definitions(o, parent.children);
                if (used < o.lines.length) parent.children.push({ kind: 'paragraph', text: o.lines.slice(used).join('\n'), first: o.first + used, last: o.last });
                break;
            }
            case 'code': {
                while (o.lines.length && !/[^ \t]/.test(o.lines[o.lines.length - 1])) o.lines.pop();
                parent.children.push({ kind: 'code', fence: null, info: '', text: o.lines.map((l) => `${l}\n`).join(''), closed: true, first: o.first, last: o.first + o.lines.length - 1 });
                break;
            }
            case 'fence':
                parent.children.push({ kind: 'code', fence: o.mark, info: plain(o.info), text: o.lines.map((l) => `${l}\n`).join(''), closed: o.ends !== null, ...at });
                break;
            case 'html':
                parent.children.push({ kind: 'html', text: o.lines.join('\n'), ...at });
                break;
            case 'table':
                parent.children.push({ kind: 'table', align: o.align, head: cellsOf(o.lines[0]), rows: o.lines.slice(1).map(cellsOf), ...at });
                break;
            case 'quote':
                parent.children.push({ kind: 'quote', children: o.children, ...at });
                break;
            case 'footnote':
                parent.children.push({ kind: 'footnote', key: labelKey(o.label), label: o.label, children: o.children, first: o.first, last: o.children.at(-1)?.last ?? o.first });
                break;
            case 'item': {
                const item: Item = { children: o.children, first: o.first, last: o.children.at(-1)?.last ?? o.first };
                const start = o.children[0];
                const task = github && start?.kind === 'paragraph' ? /^\[([ xX])\][ \t\n]+(?=\S)/.exec(start.text) : null;
                if (task && start.kind === 'paragraph') {
                    item.task = task[1] !== ' ';
                    start.text = start.text.slice(task[0].length);
                }
                parent.items.push(item);
                break;
            }
            case 'list': {
                // Loose, its items set apart, when a blank line is between two of them or two blocks directly in one.
                const apart = (list: Lines[]) => list.some((b, i) => i > 0 && b.first > list[i - 1].last + 1);
                const loose = apart(o.items) || o.items.some((i) => apart(i.children));
                parent.children.push({ kind: 'list', start: o.start, mark: o.mark, loose, items: o.items, first: o.first, last: o.items.at(-1)?.last ?? o.first });
                break;
            }
        }
    };
    const closeTo = (length: number) => {
        while (stack.length > length) close();
    };

    /** Whether an open block goes on with this line; takes its marks off the line. Null when the line is all used up. */
    const goesOn = (o: Open, line: Cursor, n: number): boolean | null => {
        switch (o.kind) {
            case 'quote':
                if (line.indent > 3 || line.next[0] !== '>') return false;
                line.skip(3);
                line.take(1);
                line.skip(1);
                o.last = n;
                return true;
            case 'item':
            case 'footnote':
                if (line.blank) return o.children.length > 0 || stack[stack.indexOf(o) + 1] !== undefined || (o.kind === 'footnote' && o.first === n);
                if (line.indent < o.indent) return false;
                line.skip(o.indent);
                return true;
            case 'code':
                if (!line.blank && line.indent < 4) return false;
                line.skip(4);
                return true;
            case 'fence': {
                const end = line.indent <= 3 ? /^(`{3,}|~{3,})[ \t]*$/.exec(line.next) : null;
                if (end && end[1][0] === o.mark[0] && end[1].length >= o.mark.length) {
                    o.last = n;
                    o.ends = /^/;
                    closeTo(stack.indexOf(o));
                    return null;
                }
                line.skip(o.indent);
                return true;
            }
            case 'html':
                return o.ends !== null || !line.blank;
            case 'paragraph':
            case 'table':
                return !line.blank;
            default:
                return true;
        }
    };

    let from = 0;
    const blocks = root.children;
    if (github && lines[0]?.trimEnd() === '---' && lines[1]?.trim()) {
        const end = lines.findIndex((l, i) => i > 0 && /^(?:---|\.\.\.)\s*$/.test(l));
        if (end > 1) {
            blocks.push({ kind: 'settings', text: lines.slice(1, end).join('\n'), first: 0, last: end });
            from = end + 1;
        }
    }

    for (let n = from; n < lines.length; n++) {
        const line = new Cursor(lines[n].replace(/\0/g, '\uFFFD'));
        let matched = 1;
        let used = false;
        while (matched < stack.length) {
            const on = goesOn(stack[matched], line, n);
            if (on === null) used = true;
            if (!on) break;
            matched++;
        }
        if (used) continue;

        // New blocks, each of which may hold another.
        let inside = stack[matched - 1];
        const allOpen = matched === stack.length;
        let fresh = false;
        while (inside.kind !== 'code' && inside.kind !== 'fence' && inside.kind !== 'html') {
            const start = (o: Open) => {
                closeTo(matched);
                if (tip().kind === 'paragraph' || tip().kind === 'table') closeTo(--matched);
                // Only an item goes straight into a list.
                if (tip().kind === 'list' && o.kind !== 'item') closeTo(--matched);
                stack.push(o);
                matched++;
                inside = o;
                fresh = true;
            };
            /** A block that's whole at this line. */
            const whole = (b: Block) => {
                start(opened('document', n));
                stack.pop();
                matched--;
                tip().children.push(b);
                used = true;
            };
            if (line.blank) break;
            const inParagraph = inside.kind === 'paragraph';
            if (line.indent > 3) {
                // Code, unless it's a paragraph's text going on.
                if (!(!fresh && tip().kind === 'paragraph') && inside.kind !== 'table') {
                    start(opened('code', n));
                    line.skip(4);
                }
                break;
            }
            const next = line.next;
            if (next[0] === '>' && stack.length < MOST_NESTED) {
                start(opened('quote', n));
                line.skip(3);
                line.take(1);
                line.skip(1);
                continue;
            }
            const heading = /^(#{1,6})(?:[ \t]+|$)/.exec(next);
            if (heading) {
                const text = next.slice(heading[0].length).replace(/[ \t]+$/, '');
                whole({ kind: 'heading', level: heading[1].length, text: text.replace(/(^|[ \t])#+$/, '').trim(), underlined: false, first: n, last: n });
                break;
            }
            const fence = /^(`{3,})([^`]*)$|^(~{3,})(.*)$/.exec(next);
            if (fence) {
                start(opened('fence', n, { indent: line.indent, mark: fence[1] ?? fence[3], info: (fence[2] ?? fence[4]).trim() }));
                used = true;
                break;
            }
            const html = next[0] === '<' ? HTML_KINDS.findIndex(([opens]) => opens.test(next)) : -1;
            if (html >= 0 && !(html === 6 && (inParagraph || (!allOpen && !fresh && tip().kind === 'paragraph')))) {
                start(opened('html', n, { ends: HTML_KINDS[html][1] }));
                break;
            }
            if (inParagraph && /^(?:=+|-+)[ \t]*$/.test(next)) {
                // A heading, unless the paragraph is all definitions.
                const into: Block[] = [];
                const taken = definitions(inside, into);
                const parent = stack[matched - 2];
                parent.children.push(...into);
                inside.lines.splice(0, taken);
                inside.first += taken;
                if (inside.lines.length) {
                    const text = inside.lines.join('\n').trim();
                    parent.children.push({ kind: 'heading', level: next[0] === '=' ? 1 : 2, text, underlined: true, first: inside.first, last: n });
                    stack.pop();
                    matched--;
                    used = true;
                    break;
                }
                // Nothing left to be a heading: the line is looked at again, outside it.
                stack.pop();
                matched--;
                inside = stack[matched - 1];
                continue;
            }
            const align = github && inParagraph ? alignsOf(next) : null;
            if (align && cellsOf(inside.lines[inside.lines.length - 1]).length === align.length) {
                const head = inside.lines.pop()!;
                inside.last--;
                const table = opened('table', n - 1, { align, lines: [head], last: n });
                if (!inside.lines.length) {
                    stack.pop();
                    matched--;
                }
                start(table);
                used = true;
                break;
            }
            if (isRule(next)) {
                whole({ kind: 'rule', first: n, last: n });
                break;
            }
            const note = github && stack.length < MOST_NESTED ? /^\[\^([^\]\s]{1,200})\]:/.exec(next) : null;
            if (note) {
                line.skip(3);
                line.take(note[0].length);
                start(opened('footnote', n, { label: note[1], indent: 4 }));
                footnotes.add(labelKey(note[1]));
                line.skip(line.indent);
                continue;
            }
            const mark = stack.length < MOST_NESTED ? /^(?:([-+*])|(\d{1,9})([.)]))(?=[ \t]|$)/.exec(next) : null;
            if (mark) {
                const bare = !/[^ \t]/.test(next.slice(mark[0].length));
                // Only an item with something in it, numbered 1 if it's numbered, can cut a paragraph short.
                if (inParagraph && (bare || (mark[2] && Number(mark[2]) !== 1))) break;
                const before = line.indent;
                line.skip(3);
                line.take(mark[0].length);
                const gap = line.indent;
                const space = bare || gap > 4 ? 1 : gap;
                line.skip(space);
                const kind = mark[1] ?? mark[3];
                // Another of the same list, or a list of its own.
                closeTo(matched);
                if (tip().kind === 'paragraph' || tip().kind === 'table') closeTo(--matched);
                if (tip().kind === 'list' && tip().mark !== kind) closeTo(--matched);
                if (tip().kind !== 'list') {
                    stack.push(opened('list', n, { mark: kind, start: mark[2] ? Number(mark[2]) : null }));
                    matched++;
                }
                start(opened('item', n, { indent: before + mark[0].length + space }));
                continue;
            }
            break;
        }
        if (used) continue;

        // What's left is text: for the block that's open, for a paragraph going on without its marks, or for a new one.
        const last = tip();
        if (!fresh && matched < stack.length && !line.blank && last.kind === 'paragraph') {
            last.lines.push(line.next);
            last.last = n;
            continue;
        }
        closeTo(matched);
        const into = tip();
        if (into.kind === 'code' || into.kind === 'fence' || into.kind === 'html') {
            into.lines.push(line.rest);
            if (!line.blank || into.kind !== 'code') into.last = n;
            if (into.kind === 'html' && into.ends?.test(line.rest)) closeTo(stack.length - 1);
        } else if (into.kind === 'table') {
            into.lines.push(line.next);
            into.last = n;
        } else if (!line.blank) {
            if (into.kind === 'paragraph') {
                into.lines.push(line.next);
                into.last = n;
            } else {
                if (into.kind === 'list') closeTo(stack.length - 1);
                stack.push(opened('paragraph', n, { lines: [line.next] }));
            }
        }
    }
    closeTo(1);
    return { blocks, targets, footnotes };
}
