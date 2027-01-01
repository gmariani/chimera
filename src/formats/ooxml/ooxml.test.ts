import { describe, expect, it } from 'vitest';
import type { DocumentBlock, DocumentPreview, Parsed, Preview } from '../../core/types';
import { officePackage, wordDocument, wordMacroSample, wordSample, type WordSample } from '../../testing/samples';
import { inspect } from '../inspect';
import zip from '../zip';

const parse = (data: Uint8Array, name = 'document.docx') => zip.parse(data, { name, names: [] }) as Parsed;
const item = (r: Parsed, title: string): Preview | undefined => (r.preview?.kind === 'stack' ? r.preview.items.find((i) => i.title === title)?.preview : undefined);
const shown = (r: Parsed, title = 'Document') => item(r, title) as DocumentPreview;
const plain = (b: DocumentBlock): string =>
    b.kind === 'table'
        ? b.rows.map((row) => row.map((c) => c.map(plain).join('/')).join(' | ')).join('\n')
        : b.kind === 'group'
          ? b.blocks.map(plain).join('\n')
          : b.runs.map((x) => (x.kind === 'text' || x.kind === 'object' ? x.text : x.kind === 'tab' ? '\t' : x.kind === 'break' ? '\n' : '[picture]')).join('');
const text = (r: Parsed, title?: string) => shown(r, title).pages[0].body.map(plain);
const rows = (r: Parsed, title: string) => {
    const p = item(r, title);
    return p?.kind === 'table' ? p.rows.map((x) => x.cells) : [];
};
const summary = (r: Parsed) => Object.fromEntries(r.summary);
const p = (inside: string, look = '') => `<w:p>${look ? `<w:pPr>${look}</w:pPr>` : ''}${inside}</w:p>`;
const t = (s: string, look = '') => `<w:r>${look ? `<w:rPr>${look}</w:rPr>` : ''}<w:t>${s}</w:t></w:r>`;
const word = (body: string, more: Omit<WordSample, 'body'> = {}) => parse(wordDocument({ body, ...more }));
const field = (instruction: string, result = '') =>
    `<w:r><w:fldChar w:fldCharType="begin"/></w:r>${instruction}<w:r><w:fldChar w:fldCharType="separate"/></w:r>${t(result)}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;
const says = (s: string) => `<w:r><w:instrText xml:space="preserve"> ${s} </w:instrText></w:r>`;

describe('Word documents (.docx)', () => {
    it('reads the sample: text, lists, tables, notes, headers, comments, changes', async () => {
        const { parsed: r, checks } = await inspect(wordSample(), { name: 'document.docx', names: [] });
        expect(checks).toEqual([]);
        expect(r.warnings).toEqual([]);
        expect(r.alerts).toBeUndefined();
        expect(r.title).toBe('Word document (.docx)');
        expect(text(r)).toEqual([
            'A sample document',
            'Plain, bold, italic and red text, and a link.1',
            '1.\tFirst',
            '1.a)\tInside the first',
            '1.b)\tAlso inside',
            '2.\tSecond',
            'Two rows | Two columns\nOne | Two',
            '[picture]',
            'Changed: the new words.',
            'Footnotes',
            '1 At the foot of the page.',
        ]);
        expect(text(r, 'Headers and footers')).toEqual(['Header', 'Chimera sample']);
        expect(rows(r, 'Comments and changes').map((x) => [x.kind, x.text])).toEqual([
            ['Comment', 'Is this right?'],
            ['Taken out', 'the old words'],
            ['Added', 'the new words'],
        ]);
        expect(summary(r)).toMatchObject({ Title: 'A sample document', Author: 'Chimera', Created: '2026-12-30 12:00:00 UTC', Footnotes: '1', Pictures: '1', Links: '1' });
        expect(item(r, 'Hidden text')).toMatchObject({ kind: 'text', text: ' Not meant to be seen.' });
        const files = rows(r, 'Files');
        expect(files.find((f) => f.name === 'word/document.xml')?.note).toMatch(/^the main part/);
        expect(files.find((f) => f.name === 'word/_rels/document.xml.rels')?.note).toBe('what the part it’s named for uses');
    });

    it('works out how text looks from its styles, and draws merged cells and colors', () => {
        const doc = shown(parse(wordSample()));
        const [heading, line] = doc.pages[0].body;
        const look = (b: DocumentBlock, i = 0) => (b.kind === 'paragraph' && b.runs[i].kind === 'text' ? doc.styles[b.runs[i].style] : null);
        expect(look(heading)).toEqual({ face: 'Calibri', size: 16, bold: true, color: '#2f5496' });
        expect(look(line, 1)).toEqual({ face: 'Calibri', size: 11, bold: true });
        const table = doc.pages[0].body.find((b) => b.kind === 'table')!;
        expect(table).toMatchObject({
            lines: true,
            spans: [
                [
                    [1, 2],
                    [2, 1],
                ],
                [
                    [1, 1],
                    [1, 1],
                ],
            ],
            fills: [
                [undefined, '#1f3864'],
                [undefined, undefined],
            ],
        });
        // Text with no color of its own shows white on a dark cell, as in Word.
        const dark = table.kind === 'table' ? table.rows[0][1][0] : table;
        expect(look(dark)?.color).toBe('#ffffff');
        expect(doc.pictures[0]).toMatchObject({ width: 64, height: 64, about: 'image1.png' });
    });

    it('turns a switch off again when two styles turn it on (ECMA-376, 17.7.3)', () => {
        const style = (id: string, type: string) => `<w:style w:type="${type}" w:styleId="${id}"><w:name w:val="${id}"/><w:rPr><w:b/></w:rPr></w:style>`;
        const r = word(p(t('a') + t('b', '<w:rStyle w:val="C"/>') + t('c', '<w:rStyle w:val="C"/><w:b/>'), '<w:pStyle w:val="P"/>'), {
            parts: [{ rel: 'styles', name: 'styles.xml', data: `<w:styles>${style('P', 'paragraph')}${style('C', 'character')}</w:styles>` }],
        });
        const doc = shown(r);
        const line = doc.pages[0].body[0];
        expect(line.kind === 'paragraph' && line.runs.map((x) => (x.kind === 'text' ? [x.text, !!doc.styles[x.style].bold] : null))).toEqual([
            ['a', true],
            ['b', false],
            ['c', true],
        ]);
    });

    it('counts lists as Word does', () => {
        const level = (at: number, format: string, pattern: string, more = '') =>
            `<w:lvl w:ilvl="${at}"><w:start w:val="1"/><w:numFmt w:val="${format}"/>${more}<w:suff w:val="space"/><w:lvlText w:val="${pattern}"/></w:lvl>`;
        const numbering = `<w:numbering><w:abstractNum w:abstractNumId="0">${level(0, 'upperRoman', '%1.')}${level(1, 'decimal', '%1.%2', '<w:isLgl/>')}${level(2, 'ordinalText', '%3')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="7"/></w:lvlOverride></w:num></w:numbering>`;
        const at = (list: number, depth: number, more = '') => p(more ? '' : t('x'), `<w:numPr><w:ilvl w:val="${depth}"/><w:numId w:val="${list}"/></w:numPr>${more}`);
        const labels = (body: string) => text(word(body, { parts: [{ rel: 'numbering', name: 'numbering.xml', data: numbering }] }));
        expect(labels(at(1, 0) + at(1, 1) + at(1, 1) + at(1, 0) + at(1, 1))).toEqual(['I. x', '1.1 x', '1.2 x', 'II. x', '2.1 x']);
        // A level passed over counts as used (LibreOffice's tdf116883.docx, made from what Word does).
        expect(labels(at(1, 2) + at(1, 2) + at(1, 1) + at(1, 0))).toEqual(['First x', 'Second x', '1.2 x', 'II. x']);
        // Another list of the same definition carries on, unless it says where to start.
        expect(labels(at(1, 0) + at(2, 0) + at(1, 0))).toEqual(['I. x', 'VII. x', 'VIII. x']);
        // The empty paragraph that ends a section isn't numbered.
        expect(labels(at(1, 0) + at(1, 0, '<w:sectPr/>') + at(1, 0))).toEqual(['I. x', '', 'II. x']);
    });

    it('shows what data kept elsewhere fills in, as Word does, and says so', () => {
        const r = word(
            `<w:sdt><w:sdtPr><w:dataBinding w:xpath="/ns0:order[1]/ns0:to[2]" w:storeItemID="{00000000-0000-0000-0000-000000000001}"/><w:text/></w:sdtPr><w:sdtContent>${p(t('Click here'))}</w:sdtContent></w:sdt>`,
            {
                parts: [{ rel: 'customXml', name: 'item1.xml', data: '<order xmlns="urn:x"><to>A</to><to>Pay this account</to></order>' }],
                more: { 'word/item1.xml': [{ type: 'customXmlProps', target: 'itemProps1.xml' }] },
            }
        );
        // Its properties, which have the ID, aren't there: the control keeps its own text.
        expect(text(r)).toEqual(['Click here']);
        const data = officePackage(
            [
                {
                    name: 'word/document.xml',
                    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
                    data: '<w:document xmlns:w="http://purl.oclc.org/ooxml/wordprocessingml/main"><w:body><w:p><w:sdt><w:sdtPr><w:dataBinding w:xpath="/ns0:order[1]/ns0:to[2]" w:storeItemID="{ab}"/><w:text/></w:sdtPr><w:sdtContent><w:r><w:t>Click here</w:t></w:r></w:sdtContent></w:sdt></w:p></w:body></w:document>',
                },
                { name: 'data.xml', data: '<order xmlns="urn:x"><to>A</to><to>Pay this account</to></order>' },
                { name: 'props.xml', data: '<ds:datastoreItem xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml" ds:itemID="{AB}"/>' },
            ],
            {
                '': [{ type: 'officeDocument', target: 'word/document.xml' }],
                'word/document.xml': [{ type: 'customXml', target: '../data.xml' }],
                'data.xml': [{ type: 'customXmlProps', target: 'props.xml' }],
            }
        );
        const bound = parse(data);
        expect(text(bound)).toEqual(['Pay this account']);
        expect(rows(bound, 'Filled in from its data')).toEqual([{ shown: 'Pay this account', said: 'Click here' }]);
    });

    it('shows fields’ results, and what a field says once those inside it are worked out', () => {
        const r = word(p(field(says('HYPERLINK "https://example.com/" \\l "part"'), 'here')) + p(field(`${says('DDEAUTO')}${field(says('QUOTE 99 58 92 97'), '')}${says('x')}`, '!')));
        expect(text(r)).toEqual(['here', '!']);
        const link = shown(r).pages[0].body[0];
        expect(link.kind === 'paragraph' && link.runs[0]).toMatchObject({ link: { about: 'https://example.com/#part' } });
        expect(rows(r, 'Fields').map((x) => x.instruction)).toContain('DDEAUTO c:\\a x');
        expect(r.alerts).toEqual([expect.stringMatching(/^A field asks another program for data \(“DDEAUTO c:\\a x”\): Word starts the program it names when the document opens/)]);
    });

    it('reads what’s newer in the way this app knows, and its alternative otherwise', () => {
        const mc = 'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"';
        const choice = (requires: string) => p(`<mc:AlternateContent ${mc}><mc:Choice Requires="${requires}">${t('new')}</mc:Choice><mc:Fallback>${t('old')}</mc:Fallback></mc:AlternateContent>`);
        expect(text(word(choice('wps') + choice('wps future')))).toEqual(['new', 'old']);
    });
});

describe('what an Office file reaches for', () => {
    it('says what the macro sample does, and takes its macros out', () => {
        const r = parse(wordMacroSample(), 'macros.docm');
        expect(r.title).toBe('Word document with macros (.docm)');
        expect(r.alerts).toEqual([
            expect.stringMatching(/DDEAUTO/),
            'Its template is on another computer (http://example.com/template.dotm), and Word fetches it when the document opens: a way to bring in macros that aren’t in the file (template injection).',
            expect.stringMatching(/^An object in it is kept on another computer \(http:\/\/example\.com\/page\.html!\).*CVE-2022-30190/),
        ]);
        expect(r.warnings).toEqual([expect.stringMatching(/^It has macros: /)]);
        expect(r.entries!.slice(0, 2).map((e) => e.name)).toEqual([expect.stringMatching(/^Macros\/VBA\/.*\.(bas|cls)$/), expect.stringMatching(/^Macros\/VBA\//)]);
        expect(parse(wordMacroSample(), 'invoice.docx').warnings).toContainEqual(expect.stringMatching(/^It’s named \.docx, a kind of file that can’t have macros/));
    });

    it('doesn’t take a template on the computer itself for one elsewhere', () => {
        const template = (target: string) => word(p(t('x')), { outside: [{ rel: 'attachedTemplate', target }] });
        for (const target of ['file:///C:\\Users\\a\\Normal.dotm', 'file:////C:\\a.dotx', 'Normal.dotm']) {
            expect(template(target).alerts).toBeUndefined();
            expect(summary(template(target)).Template).toBe(target);
        }
        for (const target of ['\\\\server\\a.dotm', 'file://server/a.dotm', 'file:///\\\\server\\a.dotm', 'https://a.example/x']) expect(template(target).alerts).toHaveLength(1);
    });

    it('warns about pictures, fields and objects from outside, and documents merged in', () => {
        const r = word(
            p(field(says('INCLUDEPICTURE "http://a.example/x.png" \\d'))) +
                '<w:altChunk r:id="rId1"/>' +
                p('<w:r><w:object><o:OLEObject xmlns:o="urn:schemas-microsoft-com:office:office" Type="Embed" ProgID="Equation.3" r:id="rId9"/></w:object></w:r>'),
            {
                parts: [{ rel: 'aFChunk', name: 'chunk.html', type: 'text/html', data: '<html/>' }],
                outside: [{ rel: 'image', target: 'http://a.example/y.png' }],
            }
        );
        expect(r.warnings).toEqual([
            expect.stringMatching(/^An embedded object .* is an Equation Editor 3\.0 equation/),
            expect.stringMatching(/^It merges in another document \(word\/chunk\.html, \d+ bytes\) when Word opens it\./),
            expect.stringMatching(/^A field fetches http:\/\/a\.example\/x\.png \(INCLUDEPICTURE\)/),
            expect.stringMatching(/^A picture in it is on another computer \(http:\/\/a\.example\/y\.png\)/),
        ]);
    });

    it('says what’s missing or damaged', () => {
        const main = { name: 'word/document.xml', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml' };
        const start = { '': [{ type: 'officeDocument', target: 'word/document.xml' }] };
        expect(parse(officePackage([], start)).warnings).toEqual(expect.arrayContaining([expect.stringMatching(/^Its main part, word\/document\.xml, isn’t in it/)]));
        const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
        const cut = parse(officePackage([{ ...main, data: `<w:document ${ns}><w:body><w:p><w:r><w:t>kept</w:t></w:r></w:p><w:p>` }], start));
        expect(text(cut)[0]).toBe('kept');
        expect(cut.warnings).toEqual([expect.stringMatching(/^word\/document\.xml isn’t well-formed XML: it ends inside “w:p”/)]);
        expect(parse(officePackage([{ ...main, data: `<!DOCTYPE x><w:document ${ns}><w:body/></w:document>` }], start)).warnings).toEqual([expect.stringMatching(/document type declaration/)]);
        expect(parse(officePackage([{ ...main, data: `<w:document ${ns}/>` }], start)).warnings).toEqual(['word/document.xml has no text (w:body): Word wouldn’t open it.']);
        expect(parse(officePackage([{ ...main, data: `<w:document ${ns}><w:body/><w:body/></w:document>` }], start)).warnings).toEqual([expect.stringMatching(/has 2 bodies of text/)]);
        const lost = { ...start, 'word/document.xml': [{ type: 'styles', target: 'styles.xml' }] };
        expect(parse(officePackage([{ ...main, data: `<w:document ${ns}><w:body/></w:document>` }], lost)).warnings).toEqual([
            'A part it uses isn’t in the file: styles.xml. It’s damaged, or something was taken out.',
        ]);
        expect(parse(officePackage([{ ...main, type: 'text/odd', data: '<a/>' }], start)).warnings).toEqual([expect.stringMatching(/of a type not known here/)]);
    });

    it('lists text added inside added text once, however deep it goes', () => {
        const r = word(p(`${'<w:ins w:author="A">'.repeat(300)}${t('new')}${'</w:ins>'.repeat(300)}`));
        expect(text(r)).toEqual(['new']);
        expect(rows(r, 'Comments and changes').map((x) => [x.kind, x.text])).toEqual([['Added', 'new']]);
    });

    it('stops a table of more cells than anyone could read, and says so', () => {
        const row = `<w:tr>${`<w:tc>${'<w:tcPr/>'}</w:tc>`.repeat(150)}</w:tr>`;
        const doc = shown(word(`<w:tbl>${row.repeat(400)}</w:tbl>`));
        const table = doc.pages[0].body[0];
        expect(table.kind === 'table' && table.rows.length).toBe(334);
        expect(doc.note).toContain('only its start is shown, up to 20,000 paragraphs and 50,000 table cells');
    });

    it('doesn’t call every package an Office file', () => {
        const kind = (name: string) => summary(parse(officePackage([{ name, data: '<a/>' }], {}), 'x.zip')).Kind;
        expect(kind('Thing.nuspec')).toBe('NuGet package (.nupkg)');
        expect(kind('extension.vsixmanifest')).toBe('Visual Studio extension (.vsix)');
        expect(kind('other.xml')).toBe('Package (Open Packaging Conventions, as Office’s files are)');
    });
});
