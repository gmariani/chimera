import { describe, expect, it } from 'vitest';
import type { DocumentBlock, DocumentPreview, DocumentRun, Parsed, Preview } from '../../core/types';
import { allFields, expectTiled } from '../../testing/fields.test-util';
import { markdownDocument } from '../../testing/samples';
import { inspect } from '../inspect';
import { readBlocks } from './blocks';
import markdown from './index';
import { readInlines, type Inline } from './inlines';

/*
 * What's right here was settled outside this file: the parser gives CommonMark 0.31.2's own answer for all 652 of its
 * examples, and GitHub's for the 23 of its additions. Those aren't copied here (their license is Creative Commons'), so
 * these are small cases of each rule, with the answers the specs give.
 */

const bytes = (s: string) => new TextEncoder().encode(s);
const parse = (s: string | Uint8Array): Parsed => {
    const data = typeof s === 'string' ? bytes(s) : s;
    const r = markdown.parse(data, { name: 'a.md', names: [] });
    expectTiled(r.fields, 0, data.length);
    return r;
};
const item = (r: Parsed, title: string): Preview | undefined => (r.preview?.kind === 'stack' ? r.preview.items.find((i) => i.title === title)?.preview : undefined);
const page = (r: Parsed) => item(r, 'Document') as DocumentPreview;
const rows = (r: Parsed, title: string) => {
    const t = item(r, title);
    return t?.kind === 'table' ? t.rows.map((x) => x.cells) : [];
};
const runText = (x: DocumentRun) => (x.kind === 'text' ? x.text : x.kind === 'object' ? `[${x.text}]` : x.kind === 'tab' ? '\t' : '\n');
const plain = (b: DocumentBlock): string =>
    b.kind === 'table' ? b.rows.map((row) => row.map((c) => c.map(plain).join('')).join(' | ')).join('\n') : b.kind === 'group' ? b.blocks.map(plain).join('\n') : b.runs.map(runText).join('');
const shown = (s: string) => page(parse(s)).pages[0].body.map(plain);
/** Inline text, its marks as tags. */
const marked = (s: string) => {
    const { targets } = readBlocks(['[known]: /place "Title"']);
    const show = (list: Inline[]): string =>
        list
            .map((x) => ('children' in x ? `<${x.kind}${'to' in x ? ` ${x.to}` : ''}>${show(x.children)}</>` : 'text' in x ? (x.kind === 'text' ? x.text : `<${x.kind} ${x.text}>`) : `<${x.kind}>`))
            .join('');
    return show(readInlines(s, { github: true, target: (k) => targets.get(k) ?? null }));
};
const kinds = (s: string) => readBlocks(s.split('\n')).blocks.map((b) => b.kind);

describe('Markdown: text', () => {
    it('pairs the marks for emphasis', () => {
        expect(marked('*a* __b__ ***c*** ~~d~~')).toBe('<emphasis>a</> <strong>b</> <emphasis><strong>c</></> <strike>d</>');
        // Not inside words for _, and not with a space on the inside.
        expect(marked('snake_case_name 2 * 3 * 4')).toBe('snake_case_name 2 * 3 * 4');
        expect(marked('**a*')).toBe('*<emphasis>a</>');
    });
    it('reads code, escapes and characters by name', () => {
        expect(marked('``a ` *b*`` \\*c\\* &copy; &#65; &nosuch;')).toBe('<code a ` *b*> *c* © A &nosuch;');
    });
    it('reads links by address and by label, and addresses on their own', () => {
        expect(marked('[a *b*](<x y> "t") [Known] [c][known] [no][where]')).toBe('<link x y>a <emphasis>b</></> <link /place>Known</> <link /place>c</> [no][where]');
        expect(marked('![alt](p.png) <http://a.example> (see www.b.example/c_(d)).')).toBe(
            '<picture p.png>alt</> <link http://a.example>http://a.example</> (see <link http://www.b.example/c_(d)>www.b.example/c_(d)</>).'
        );
        expect(marked('mail me@c.example.')).toBe('mail <link mailto:me@c.example>me@c.example</>.');
        // No links in links.
        expect(marked('[a [b](c) d](e)')).toBe('[a <link c>b</> d](e)');
    });
});

describe('Markdown: blocks', () => {
    it('tells them apart', () => {
        expect(kinds('# a\n\nb\n===\n\n---\n    c\n\n> d\n\n- e\n\n```\nf\n```\n<div>\n\n[g]: h')).toEqual(['heading', 'heading', 'rule', 'code', 'quote', 'list', 'code', 'html', 'definition']);
        // Four columns in is code, but not in the middle of a paragraph; seven # is text.
        expect(kinds('a\n    b\n\n####### c')).toEqual(['paragraph', 'paragraph']);
    });
    it('knows which list and item a line belongs to', () => {
        const [list] = readBlocks(['1. a', '', '   b', '2. c', '   - d', 'e', '* f']).blocks;
        expect(list).toMatchObject({
            kind: 'list',
            start: 1,
            loose: true,
            last: 5,
            items: [{ children: [{ text: 'a' }, { text: 'b' }] }, { children: [{ text: 'c' }, { kind: 'list', items: [{ children: [{ text: 'd\ne' }] }] }] }],
        });
    });
    it('reads a table: its alignment, a | that’s text, rows too short or too long', () => {
        const [, table] = readBlocks(['before', 'a | b', ':- | -:', '1 \\| 2', '3 | 4 | 5']).blocks;
        expect(table).toMatchObject({ kind: 'table', align: ['left', 'right'], head: ['a', 'b'], rows: [['1 | 2'], ['3', '4', '5']] });
        expect(shown('a | b\n- | -\n1\n3 | 4 | 5')[0]).toBe('a | b\n1 | \n3 | 4');
    });
});

describe('Markdown: the document', () => {
    it('draws the sample', () => {
        const r = parse(markdownDocument());
        const body = page(r).pages[0].body.map(plain);
        expect(body).toContain('It has bold, italic, struck out and code in one paragraph, written over two lines.');
        expect(body).toContain('•\tFirst\n•\tSecond\n1.\tOne inside it\n2.\tAnother\n•\tThird, with code:\nindented by six\n☑\tDone\n☐\tTo do');
        expect(body).toContain('Note\nA notice, as GitHub shows one.');
        expect(body).toContain('Name | Size | Kind\nOne | 1,024 | file\nTwo | half | 2 | folder');
        expect(body).toContain('[Picture: A castle]');
        expect(body).toContain('HTML, with bold and H2O © 2027');
        expect(body.at(-1)).toBe('1.\tA footnote, shown at the end.');
        expect(Object.fromEntries(r.summary)).toMatchObject({ Title: 'A sample document', 'Code in': 'js', Holds: expect.stringContaining('1 table') });
        expect(r.warnings).toEqual([]);
    });
    it('explains each block where it is, whatever ends the lines', () => {
        const names = (r: Parsed) => r.fields[0].children?.map((f) => [f.name, f.offset]);
        expect(names(parse('# a\r\n\r\nb\r\n'))).toEqual([['Heading, level 1', 0], ['Paragraph', 7]]); // prettier-ignore
        const wide = Uint8Array.from([0xff, 0xfe, ...[...'# a\n\nb'].flatMap((c) => [c.charCodeAt(0), 0])]);
        expect(parse(wide).fields[1].children?.map((f) => [f.name, f.offset])).toEqual([['Heading, level 1', 2], ['Paragraph', 12]]); // prettier-ignore
        // Every kind of block is named, with a note.
        for (const f of parse(markdownDocument()).fields[0].children ?? []) expect(f.note, f.name).toBeTruthy();
    });
    it('lists where links lead, and the line each is on', () => {
        expect(rows(parse('a\n\n[b](c)\n<a href="d">e</a> ![f](g)'), 'Links')).toEqual([
            { line: '3', text: 'b', to: 'c' },
            { line: '3', text: 'e', to: 'd' },
            { line: '3', text: 'f', to: 'g' },
        ]);
    });
    it('shows what a finished page leaves out', () => {
        expect(rows(parse('<!-- one -->\n\na <!-- two --> b\n\n[//]: # (three)\n'), 'Not shown').map((c) => c.text)).toEqual(['one', 'two', '[//]: # “three”']);
    });
});

describe('Markdown: what to be careful of', () => {
    const warnings = (s: string) => parse(s).warnings;
    it('warns of a link that reads as another address', () => {
        expect(warnings('[https://bank.example/login](https://evil.example/)')).toEqual(['Line 1 has a link that reads as an address at bank.example, but leads to evil.example.']);
        expect(warnings('<a href="http://evil.example">www.bank.example</a>')).toHaveLength(1);
        expect(warnings('[https://a.example](https://www.a.example/b) [our site](https://b.example)')).toEqual([]);
    });
    it('warns of links that run what’s written in them', () => {
        expect(warnings('[a](javascript:alert(1))')[0]).toContain('(javascript:)');
        expect(warnings('<a href="java&#10;script:x">b</a>')[0]).toContain('(javascript:)');
        expect(warnings('![a](data:image/png;base64,AAAA)')).toEqual([]);
    });
    it('warns of HTML that runs or loads something, and shows none of it', () => {
        const r = parse('<script>\nalert(1)\n</script>\n\na <img src=x onerror=alert(1)>\n\n<iframe src="https://a.example"></iframe>');
        expect(r.warnings.map((w) => /^Line (\d+) has (.*?)\./.exec(w)?.slice(1))).toEqual([['1', 'a script'], ['5', 'a script that runs by itself or at a click (onerror, on <img>)'], ['7', 'another page or program put in it (<iframe>)']]); // prettier-ignore
        expect(page(r).pages[0].body.map(plain).join()).not.toContain('alert');
        expect(warnings('It returns an <object>.')).toEqual([]);
    });
    it('shows text hidden in characters that don’t show', () => {
        const hide = (s: string) => Array.from(s, (c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join('');
        expect(parse(`Hello${hide('obey me')}`).alerts?.[0]).toContain('“obey me”');
        // Wales's flag is made of them.
        expect(parse(`🏴${hide('gbwls')}\u{E007F}`).alerts).toBeUndefined();
        expect(parse('a\u202Egnp.exe').alerts?.[0]).toContain('turns the direction');
    });
    it('reads text made to be slow without getting stuck', () => {
        const many = (s: string) => s.repeat(20_000);
        const started = performance.now();
        for (const s of [many('['), many('*a **b '), many('[a]: b\n'), many('<a b="'), many('> '), many('a**b'), many('![a]('), many('<!-- '), many('- ')]) parse(s);
        expect(performance.now() - started).toBeLessThan(4_000);
    });
});

describe('Markdown: which files are', () => {
    it('goes by the name: the same text is plain text under another', async () => {
        const data = bytes('# A title\n\n[section]\na = b\n');
        expect((await inspect(data, { name: 'README.md', names: [] })).format.id).toBe('markdown');
        expect((await inspect(bytes('# A title\n'), { name: 'readme.txt', names: [] })).format.id).toBe('text');
        expect((await inspect(bytes('# A title\n'), { name: null, names: [] })).format.id).toBe('text');
    });
    it('says so when what’s named .md isn’t text', async () => {
        const r = await inspect(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1]), { name: 'a.md', names: [] });
        expect(r.format.id).not.toBe('markdown');
        expect(r.checks.some((c) => c.level === 'danger' && c.text.includes('.md'))).toBe(true);
    });
    it('names every field it makes', () => {
        for (const f of allFields(parse(markdownDocument()).fields)) expect(f.name).toBeTruthy();
    });
});
