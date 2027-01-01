import { field } from '../../core/bytes';
import type { Field, FormatParser, Preview } from '../../core/types';
import { readText, textParts } from '../text';
import { readBlocks, type Block, type Item } from './blocks';
import { readInlines, textOf } from './inlines';
import { Renderer } from './render';

/**
 * Markdown (.md): plain text whose punctuation stands for formatting, as most READMEs are written. John Gruber's
 * original (2004) left much open; this follows CommonMark 0.31.2 (https://spec.commonmark.org/0.31.2/), and GitHub's
 * additions to it (https://github.github.com/gfm/, 0.29: tables, task lists, strikethrough, bare addresses), with what
 * GitHub shows that its spec leaves out: footnotes, notices ([!NOTE]) and front matter. Names for characters (&copy;)
 * are the HTML standard's.
 *
 * Any text is Markdown, so nothing here is an error. What's said instead is what a reader of the finished page wouldn't
 * see: comments and labels nothing uses, links that lead somewhere other than they say, HTML that would run in a viewer
 * that allows it, and characters that don't show.
 */

/** Text read as Markdown, at most: past it, it's only shown as written. */
const MOST_TEXT = 4 << 20;
/** Fields made, at most. */
const MOST_FIELDS = 20_000;

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

const parser: FormatParser = {
    parse(data, context) {
        const { text: all, encoding } = readText(data);
        const lineCount = all.split(/\r\n|\n|\r/).length;
        const fields = textParts(data, encoding, lineCount);
        const body = fields.find((f) => f.name === 'Text');
        // What's after the text's end (DOS's Ctrl-Z, padding) isn't Markdown.
        const from = body?.offset ?? 0;
        const inside = data.subarray(from, from + (body?.length ?? 0));
        const source = new TextDecoder(encoding).decode(inside);
        const long = source.length > MOST_TEXT;
        const lines = (long ? source.slice(0, source.lastIndexOf('\n', MOST_TEXT) + 1 || MOST_TEXT) : source).split(/\r\n|\n|\r/);
        // The break at the end of the last line doesn't start another.
        if (lines.length > 1 && !lines[lines.length - 1]) lines.pop();
        const document = readBlocks(lines);
        const renderer = new Renderer(document);
        const page = renderer.page(context.name ?? context.label ?? 'Document');
        if (long) page.note += ' It’s long: only its start is read as Markdown.';
        const starts = lineStarts(inside, encoding, from);
        /** A row's line, which shows those bytes in the Structure view. */
        const line = (n: number) => ({ places: { line: { offset: starts[n - 1] ?? from, length: (starts[n] ?? from + inside.length) - (starts[n - 1] ?? from) } } });
        if (body) {
            const children = new Outline(starts, from + inside.length, renderer).blocks(document.blocks, 0, lines.length);
            const end = children.length ? children[children.length - 1].offset + children[children.length - 1].length : from;
            if (children.length && end < from + inside.length)
                children.push(field('The rest', end, from + inside.length - end, undefined, 'The document is long: only its start is explained block by block.'));
            if (children.length) body.children = children;
            body.note = `What the file says, block by block. ${body.note?.replace(/^What the file says\. /, '') ?? ''}`;
        }

        const { counts, found, hidden, headings, languages, warnings } = renderer;
        const named = (kind: string, one: string, many?: string) => (counts.get(kind) ? [count(counts.get(kind)!, one, many)] : []);
        const holds = [
            ...named('Heading', 'heading'), ...named('List', 'list'), ...named('Table', 'table'), ...named('Code block', 'code block'), ...named('Quote', 'quote'),
            ...named('Notice', 'notice'), ...named('Link', 'link'), ...named('Picture', 'picture'),
        ]; // prettier-ignore
        const title = headings.find((h) => h.level === 1 && h.text)?.text ?? headings.find((h) => h.text)?.text;
        const summary: [string, string][] = [];
        if (title) summary.push(['Title', title.slice(0, 200)]);
        summary.push(['Lines', lineCount.toLocaleString('en-US')], ['Line endings', all.includes('\r\n') ? 'CRLF (DOS)' : 'LF']);
        if (holds.length) summary.push(['Holds', holds.join(', ')]);
        if (languages.size) summary.push(['Code in', [...languages].join(', ')]);
        if (hidden.length) summary.push(['Not shown', `${count(hidden.length, 'note')} a finished page leaves out`]);

        const items: { title: string; preview: Preview }[] = [{ title: 'Document', preview: page }];
        if (found.length)
            items.push({
                title: 'Links',
                preview: {
                    kind: 'table',
                    columns: [
                        { key: 'line', label: 'Line', numeric: true },
                        { key: 'text', label: 'Says' },
                        { key: 'to', label: 'Leads to' },
                    ],
                    groups: ['Link', 'Picture'].filter((g) => found.some((f) => f.kind === g)),
                    rows: found.map((f) => ({ group: f.kind, ...line(f.line), cells: { line: String(f.line), text: f.text.slice(0, 500), to: f.to.slice(0, 2000) } })),
                },
            });
        if (hidden.length)
            items.push({
                title: 'Not shown',
                preview: {
                    kind: 'table',
                    columns: [
                        { key: 'line', label: 'Line', numeric: true },
                        { key: 'what', label: 'What' },
                        { key: 'text', label: 'Says' },
                    ],
                    groups: ['Not shown'],
                    rows: hidden.map((h) => ({ group: 'Not shown', ...line(h.line), cells: { line: String(h.line), what: h.what, text: h.text.slice(0, 5000) } })),
                    note: 'In the file, but left out of a page made from it. Programs that read the file itself, such as AI assistants, do see it.',
                },
            });
        items.push({ title: 'As written', preview: { kind: 'text', text: all, maxLines: 30 } });
        return { title: 'Markdown document', summary, fields, preview: { kind: 'stack', items }, warnings, ...unseen(source) };
    },
};

/** Characters that hide what the text says: letters that don't show at all, and marks that turn its direction around. */
function unseen(text: string): { alerts?: string[] } {
    const alerts: string[] = [];
    // Unicode's tag characters copy ASCII, unseen. Their one use is in flags (🏴 and a region's code), up to a closing one.
    const tags = [...text.replace(/\u{1F3F4}[\u{E0020}-\u{E007E}]{1,10}\u{E007F}/gu, '').matchAll(/[\u{E0020}-\u{E007E}]+/gu)].map((m) =>
        Array.from(m[0], (c) => String.fromCharCode(c.codePointAt(0)! - 0xe0000)).join('')
    );
    if (tags.length) alerts.push(`It has text in characters no program shows (Unicode tags), which a program reading the file, such as an AI assistant, still sees: “${tags.join(' ').slice(0, 500)}”`);
    const turned = text.match(/[\u202D\u202E]/g)?.length ?? 0;
    if (turned) alerts.push(`It has ${count(turned, 'mark')} that ${turned === 1 ? 'turns' : 'turn'} the direction of the text around (U+202D or U+202E), so what’s shown may not be what’s written.`);
    return alerts.length ? { alerts } : {};
}

/** Where each line starts in the file. */
function lineStarts(data: Uint8Array, encoding: string, from: number): number[] {
    const starts = [from];
    const wide = encoding.startsWith('utf-16');
    const [step, low] = wide ? [2, encoding === 'utf-16le' ? 0 : 1] : [1, 0];
    const unit = (i: number) => (wide && data[i + 1 - low] ? -1 : data[i + low]);
    for (let i = 0; i + step <= data.length; i += step) {
        const c = unit(i);
        if (c === 10 || (c === 13 && !(i + step * 2 <= data.length && unit(i + step) === 10))) starts.push(from + i + step);
    }
    return starts;
}

/** What a block is, and how it's written. */
const NOTES = {
    paragraph: 'Lines of text with no blank line between them: one paragraph, its line breaks shown as spaces.',
    rule: 'Three or more *, - or _ on a line: a line across the page.',
    indented: 'Lines set in by four spaces or more: shown as written, as a program’s code is.',
    html: 'HTML written into the document. Viewers show it as HTML, take parts of it out, or show it as text.',
    quote: 'Lines that start with >: quoted text.',
    table: 'Cells between | marks. The second line sets how many columns there are, and with : how each is aligned.',
    definition: 'Where a label leads, for links that give the label in place of an address. It doesn’t show on the page.',
    footnote: 'What a footnote says. The text points to it by its label; it’s shown at the end.',
    settings: 'Settings for the program that makes a page from this, between two --- lines (usually in YAML). Not part of Markdown itself.',
    bullets: 'Lines that start with -, + or *: a list with bullets.',
    numbers: 'Lines that start with a number: a numbered list. Only the first number counts; the rest follow on from it.',
};

/** The structure: each block as a field, down to the lines of a table and the items of a list. */
class Outline {
    private left = MOST_FIELDS;
    constructor(
        private readonly starts: number[],
        private readonly end: number,
        private readonly renderer: Renderer
    ) {}

    private at(line: number): number {
        return this.starts[line] ?? this.end;
    }

    /** What a block says, in short. */
    private says(text: string): string {
        const said = textOf(this.read(text)).replace(/\s+/g, ' ').trim();
        return said.length > 120 ? `${said.slice(0, 120)}…` : said;
    }
    private read(text: string) {
        return readInlines(text.slice(0, 2000), { github: true, target: (key) => this.renderer.targetOf(key) });
    }

    /** Lines `first` up to `next` as a field. */
    private lines(name: string, first: number, next: number, value?: string, note?: string, term?: string): Field {
        this.left--;
        return field(name, this.at(first), this.at(next) - this.at(first), value, note, term);
    }

    /** Blocks that fill the lines `from` up to `to`: each goes up to the next one, with the blank lines after it. */
    blocks(list: Block[], from: number, to: number): Field[] {
        const out: Field[] = [];
        if (list.length && list[0].first > from) out.push(this.lines('Blank lines', from, list[0].first));
        else if (!list.length && to > from) out.push(this.lines('Blank lines', from, to));
        for (const [i, b] of list.entries()) {
            if (this.left <= 0) break;
            out.push(this.block(b, list[i + 1]?.first ?? to));
        }
        return out.filter((f) => f.length > 0);
    }

    private block(b: Block, next: number): Field {
        switch (b.kind) {
            case 'paragraph':
                return this.lines('Paragraph', b.first, next, this.says(b.text), NOTES.paragraph, 'paragraph');
            case 'heading':
                return this.lines(
                    `Heading, level ${b.level}`,
                    b.first,
                    next,
                    this.says(b.text),
                    b.underlined
                        ? `A line of ${b.level === 1 ? '=' : '-'} under text makes it a heading: ${b.level === 1 ? '= the largest, - the next' : '- the second largest, = the largest'}.`
                        : 'A heading has one to six # in front of it: the more there are, the smaller it is.',
                    b.underlined ? 'setext heading' : 'ATX heading'
                );
            case 'rule':
                return this.lines('Line across the page', b.first, next, undefined, NOTES.rule, 'thematic break');
            case 'code': {
                const lines = count(b.text ? b.text.split('\n').length - 1 : 0, 'line');
                if (b.fence === null) return this.lines('Code', b.first, next, lines, NOTES.indented, 'indented code block');
                const language = b.info.split(/\s/)[0].slice(0, 40);
                const note = `Shown as written, between lines of three or more ${b.fence[0] === '`' ? 'backticks' : '~'}.${language ? ` The word after the first says what it’s written in: ${language}.` : ''}${b.closed ? '' : ' The closing line is missing, so it goes on to the end of what it’s in.'}`;
                return this.lines('Code', b.first, next, language ? `${lines} of ${language}` : lines, note, 'fenced code block');
            }
            case 'html':
                return this.lines(
                    'HTML',
                    b.first,
                    next,
                    b.text.replace(/\s+/g, ' ').slice(0, 120),
                    b.text.trimStart().startsWith('<!--') ? 'An HTML comment: it doesn’t show on the page.' : NOTES.html,
                    'HTML block'
                );
            case 'quote':
                return this.lines('Quote', b.first, next, this.first(b.children), NOTES.quote, 'block quote');
            case 'definition':
                return this.lines(
                    'Link label',
                    b.first,
                    next,
                    `${b.label.slice(0, 100)}: ${b.target.to.slice(0, 300)}`,
                    `${NOTES.definition}${b.repeated ? ' This label is defined earlier too, and the first one counts.' : ''}`,
                    'link reference definition'
                );
            case 'footnote':
                return this.lines('Footnote', b.first, next, `${b.label}: ${this.first(b.children)}`, NOTES.footnote);
            case 'settings':
                return this.lines('Front matter', b.first, next, count(b.last - b.first - 1, 'line'), NOTES.settings);
            case 'table': {
                const f = this.lines('Table', b.first, next, `${count(b.align.length, 'column')}, ${count(b.rows.length, 'row')}`, NOTES.table, 'table');
                const row = (cells: string[]) =>
                    cells
                        .slice(0, 20)
                        .map((c) => this.says(c))
                        .join(' | ');
                f.children = [
                    this.lines('Column headings', b.first, b.first + 1, row(b.head), undefined, 'header row'),
                    this.lines('Alignment', b.first + 1, b.rows.length ? b.first + 2 : next, b.align.map((a) => a ?? 'not set').join(', '), undefined, 'delimiter row'),
                ];
                if (b.rows.length <= this.left)
                    for (const [i, r] of b.rows.entries()) f.children.push(this.lines(`Row ${i + 1}`, b.first + 2 + i, i + 1 < b.rows.length ? b.first + 3 + i : next, row(r)));
                else f.children.push(this.lines('Rows', b.first + 2, next, count(b.rows.length, 'row')));
                return f;
            }
            case 'list': {
                const f = this.lines('List', b.first, next, count(b.items.length, 'item'), b.start === null ? NOTES.bullets : NOTES.numbers, b.start === null ? 'bullet list' : 'ordered list');
                if (b.items.length <= this.left) f.children = b.items.map((item, i) => this.item(item, i, b.items[i + 1]?.first ?? next));
                return f;
            }
        }
    }

    private item(item: Item, i: number, next: number): Field {
        const task = item.task === undefined ? '' : item.task ? 'Done: ' : 'To do: ';
        const f = this.lines(`Item ${i + 1}`, item.first, next, `${task}${this.first(item.children)}`, undefined, item.task === undefined ? undefined : 'task list item');
        // What's under its first line, when it's more than that one paragraph: lists in lists, code, and so on.
        const under = item.children.slice(1);
        if (under.length && under[0].first > item.first) f.children = [this.lines('Text', item.first, under[0].first), ...this.blocks(under, under[0].first, next)];
        return f;
    }

    /** What the first block with text in it says. */
    private first(list: Block[]): string {
        for (const b of list) if ('text' in b) return this.says(b.text);
        return list[0]?.kind === 'list' ? this.first(list[0].items[0]?.children ?? []) : list[0]?.kind === 'quote' ? this.first(list[0].children) : '';
    }
}

export default parser;
