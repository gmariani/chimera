import { describe, expect, it } from 'vitest';
import type { DocumentBlock, DocumentPreview, Parsed } from '../../core/types';
import { compoundFile, hostileRtf, ole1Embedded, packagedFile, rtfDocument } from '../../testing/samples';
import { detect } from '../index';
import { inspect } from '../inspect';
import rtf from './index';
import { compoundClass, readOle1, readPackage } from './ole1';
import { emfPicture, wmfPicture } from '../../testing/metafiles';
import wmf from '../metafile/wmf';
import { SYMBOL_FONT } from './symbol-font';

const enc = new TextEncoder();
const parse = (s: string | Uint8Array) => rtf.parse(typeof s === 'string' ? Uint8Array.from(s, (c) => c.charCodeAt(0)) : s, { name: 'doc.rtf', names: [] }) as Parsed;
const documentOf = (r: Parsed): DocumentPreview => {
    const p = r.preview?.kind === 'stack' ? r.preview.items[0].preview : r.preview;
    if (p?.kind !== 'document') throw new Error('no document');
    return p;
};
/** The text as it reads: paragraphs on lines, cells between bars. */
const plain = (blocks: DocumentBlock[]): string =>
    blocks
        .map((b) =>
            b.kind === 'table'
                ? b.rows.map((row) => row.map((cell) => plain(cell)).join(' | ')).join('\n')
                : b.kind === 'group'
                  ? plain(b.blocks)
                  : b.runs.map((x) => (x.kind === 'text' ? x.text : x.kind === 'tab' ? '\t' : x.kind === 'break' ? '\n' : x.kind === 'picture' ? '[picture]' : x.text)).join('')
        )
        .join('\n');
const textOf = (r: Parsed) => plain(documentOf(r).pages[0].body);

/** How many things the sample metafile draws. */
const DRAWN = (() => {
    const shown = (wmf.parse(wmfPicture(), { name: null, names: [] }) as Parsed).preview;
    const p = shown?.kind === 'stack' ? shown.items[0].preview : shown;
    return p?.kind === 'drawing' ? p.items.length : -1;
})();
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

describe('RTF', () => {
    it('draws metafiles at the size the document gives them, or their own', () => {
        const shown = (words: string, data: Uint8Array) => {
            const r = parse(`{\\rtf1{\\pict${words} ${hex(data)}}\\par}`);
            expect(r.warnings).toEqual([]);
            return documentOf(r).pictures.map((p) => [p.width, p.height, !!p.drawing]);
        };
        const bare = wmfPicture().subarray(22);
        // In twips, then scaled by a percentage each way.
        expect(shown('\\wmetafile8\\picw7620\\pich5080\\picwgoal1440\\pichgoal2880\\picscalex50\\picscaley25', bare)).toEqual([[48, 48, true]]);
        // Without that, its own size, in hundredths of a millimeter.
        expect(shown('\\wmetafile8\\picw2540\\pich5080', bare)).toEqual([[96, 192, true]]);
        expect(shown('\\emfblip\\picwgoal1440\\pichgoal1440', emfPicture())).toEqual([[96, 96, true]]);
    });

    it('says a metafile it can’t draw in words', () => {
        const d = documentOf(parse('{\\rtf1{\\pict\\wmetafile8\\picw100\\pich100 0102030405}\\par}'));
        expect(d.pictures).toEqual([]);
        expect(plain(d.pages[0].body)).toMatch(/WMF/);
    });

    it('shows symbol fonts’ codes as the characters they draw, each font its own', () => {
        const text = (s: string) => textOf(parse(`{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}{\\f1\\fcharset2 Symbol;}{\\f2\\fcharset2 Wingdings;}}${s}\\par}`));
        expect(text("{\\f1\\'b3}{\\f2\\'fc J}{\\f0\\'b3J}")).toBe('≥✔ ☺³J');
        // Word 97 writes them in Unicode, from U+F000 on, as numbers below 0.
        expect(text('{\\f2\\u-3844?}')).toBe('✔');
        expect(text('{\\field{\\*\\fldinst SYMBOL 252 \\\\f "Wingdings"}{\\fldrslt }}')).toBe('✔');
    });

    it('reads a document: its information, text and formatting, a table, a picture, a link and an object', async () => {
        const data = rtfDocument();
        expect(detect(data, 'document.rtf').id).toBe('rtf');
        // Word opens RTF under .doc: the bytes say what it is.
        expect(detect(data, 'README.DOC').id).toBe('rtf');
        const inspected = await inspect(data, { name: 'document.rtf', names: [] });
        expect(inspected.checks).toEqual([]);
        const r = inspected.parsed;
        expect(r.warnings).toEqual([]);
        expect(r.summary).toEqual([
            ['Title', 'Chimera sample'],
            ['Author', 'Chimera'],
            ['Created', '1997-04-23 14:02'],
            ['Written by', 'Chimera sample'],
            ['Text', '220 characters, 12 paragraphs'],
            ['Pictures', '2 (PNG, WMF)'],
            ['Objects', 'PBrush'],
            ['Links', '1'],
            ['Code page', '1252'],
        ]);
        // The footer's page number and the hidden text aren't shown; \'e9 is in code page 1252, \u239 is Unicode (its
        // fallback "?" skipped), and \'b7 in the Symbol font is a bullet.
        expect(textOf(r)).toBe(
            'Chimera sample document\nPlain, bold, italic, underlined, red and monospaced text.\nCafé, naïve, and a dash—done.\n•\tA bullet in the Symbol font.\nOne | Two\nThree | Four\nA picture: [picture]\nA drawing: [picture]\nA link: example.com.\nA bitmap object: [PBrush]'
        );
        const d = documentOf(r);
        const runs = d.pages[0].body.flatMap((b) => (b.kind === 'paragraph' ? b.runs : []));
        const styleOf = (t: string) => {
            const run = runs.find((x) => x.kind === 'text' && x.text === t);
            return run?.kind === 'text' ? d.styles[run.style] : undefined;
        };
        // The title's font (Arial) carries on: \pard resets a paragraph's formatting, not its characters'.
        expect(styleOf('bold')).toMatchObject({ bold: true, face: 'Arial', family: 'sans-serif', size: 12 });
        expect(styleOf('red')).toMatchObject({ color: 'rgb(192, 0, 0)' });
        expect(styleOf('monospaced')).toMatchObject({ face: 'Courier New', family: 'monospace' });
        expect(runs.find((x) => x.kind === 'text' && x.text === 'example.com')).toMatchObject({ link: { about: 'https://example.com/' } });
        const title = d.pages[0].body[0];
        expect(title.kind === 'paragraph' && [title.align, title.spaceAfter]).toEqual(['center', 12]);
        // The pictures, drawn by the readers for their kinds: a PNG of 8 × 8, shown at the size the document says (240 twips),
        // and a metafile, 3 inches by 2.
        expect(d.pictures.map((p) => [p.width, p.height, p.rgba?.length, p.shown, p.drawing?.items.length])).toEqual([
            [8, 8, 256, { width: 16, height: 16 }, undefined],
            [288, 192, undefined, undefined, DRAWN],
        ]);
        expect(r.entries!.map((e) => [e.name, detect(e.data, e.name!).id])).toEqual([
            ['picture 1.png', 'png'],
            ['picture 2.wmf', 'wmf'],
            ['object 1 (PBrush).bin', 'bmp'],
        ]);
    });

    it('says what an exploit document would do: its objects, fields and template, and what it hides', async () => {
        const data = hostileRtf();
        const inspected = await inspect(data, { name: 'invoice.doc', names: [] });
        const r = inspected.parsed;
        expect(r.warnings).toEqual([
            'It starts “{\\rtf\\ansi{\\”, not “{\\rtf1”: Word reads no more than “{\\rt” and opens it anyway, which lets a file slip past what looks for “{\\rtf1”.',
            'Object 1 (“Package”)’s data has something mixed into its hex that aren’t hex digits (control words, other characters), which Word skips: a way to hide an object from what scans for one.',
            'Object 1 (“Package”) is a packaged file, “invoice.exe” (from C:\\Temp\\invoice.exe), which Windows runs when its icon in the document is opened: it’s under Contents.',
            'Object 2 (“Word.Document.8”) says it’s “Word.Document.8”, but what it holds is a compound file for Equation.3 (class ID {0002CE02-0000-0000-C000-000000000046}): Word starts Equation.3.',
            'Object 2 (“Word.Document.8”) is an Equation Editor 3.0 equation, which Word starts when it shows it: the editor had flaws (CVE-2017-11882, CVE-2018-0802) that exploit documents use to run code, and Microsoft took it out of Office in 2018.',
            'Object 3 (“OLE2Link”) is set to update itself when the document opens (\\objupdate), with no click: exploit documents use it to start an object at once.',
            'Object 3 (“OLE2Link”) is a link to http://192.0.2.1/test.hta, which Word follows to fetch and show what it links to, at once: CVE-2017-0199 used such a link to run a script (an HTA file) from a web server.',
            'A field asks another program for data (DDEAUTO: “DDEAUTO c:\\\\windows\\\\system32\\\\cmd.exe "/k echo test"”): Word starts the program it names when the document opens, after asking, and documents used it in 2017 to run commands.',
            'A field fetches http://192.0.2.1/pixel.png (INCLUDEPICTURE) when it’s updated: it tells that server the document was opened, and a \\\\server path sends it the reader’s Windows sign-in.',
            'Its attached template is http://192.0.2.1/template.dotm, which Word fetches when the document opens: a way to bring in macros from elsewhere (template injection).',
        ]);
        // The packaged file under its own name; what follows the last brace, flagged by the checks every file gets.
        const packaged = r.entries!.find((e) => e.name === 'invoice.exe')!;
        expect(new TextDecoder().decode(packaged.data)).toBe('Not a program: a test.');
        expect(r.end).toBe(new TextDecoder().decode(data).lastIndexOf('}') + 1);
        expect(inspected.checks.length).toBeGreaterThan(0);
    });

    it('reads Unicode with its fallbacks, two-byte code pages, and \\bin data', () => {
        // \uc2: each \u is followed by two fallback characters, skipped.
        expect(textOf(parse("{\\rtf1\\ansi\\uc2 a\\u8364\\'80\\'80b\\par}"))).toBe('a€b');
        // Code page 932 (Japanese): 日本 as two \'hh pairs each.
        expect(textOf(parse("{\\rtf1\\ansi\\ansicpg932 \\'93\\'fa\\'96\\'7b\\par}"))).toBe('日本');
        // A font's charset sets its text's code page: 204, Cyrillic (1251).
        expect(textOf(parse("{\\rtf1{\\fonttbl{\\f1\\fcharset204 Arial;}}\\f1 \\'c4\\'e0\\par}"))).toBe('Да');
        // An object's data as raw bytes after \bin.
        const ole = ole1Embedded('Package', packagedFile('a.txt', 'C:\\a.txt', enc.encode('hi')));
        const raw = Uint8Array.from(
            [...'{\\rtf1{\\object{\\*\\objclass Package}{\\*\\objdata \\bin']
                .map((c) => c.charCodeAt(0))
                .concat(
                    [...String(ole.length)].map((c) => c.charCodeAt(0)),
                    [0x20],
                    ole,
                    [0x7d, 0x7d, 0x7d]
                )
        );
        const r = parse(raw);
        expect(r.warnings).toEqual([]);
        expect(r.entries!.map((e) => e.name)).toEqual(['object 1 (Package).bin', 'a.txt']);
    });

    it('accepts what real writers do, and says what they don’t', () => {
        // NeXT's and Apple's editors wrote \rtf0.
        expect(parse('{\\rtf0\\ansi Hello\\par}').warnings).toEqual([]);
        expect(parse('{\\rtf1 Hello\\par').warnings).toEqual(['One of its groups isn’t closed before the file ends: it may have been cut short. Word reads it anyway.']);
        const odd = parse('{\\rtf1{\\object{\\*\\objclass X}{\\*\\objdata 010}}}');
        expect(odd.warnings).toContain('Object 1 (“X”)’s data has an odd number of hex digits: Word drops the last one.');
        // A field's result isn't shown where the field isn't: a page number in a footer.
        expect(textOf(parse('{\\rtf1{\\footer Page {\\field{\\*\\fldinst PAGE}{\\fldrslt 7}}\\par}Body\\par}'))).toBe('Body');
        // SYMBOL fields show the character they name, in its font.
        expect(textOf(parse('{\\rtf1{\\field{\\*\\fldinst SYMBOL 183 \\\\f "Symbol"}{\\fldrslt }} item\\par}'))).toBe('• item');
        expect(() => parse('{\\rt')).toThrow();
        expect(() => parse('{\\pict}')).toThrow('This isn’t RTF: it doesn’t start with “{\\rt”.');
    });

    it('reads groups nested far deeper than a call stack goes', () => {
        const deep = `{\\rtf1 ${'{'.repeat(200_000)}deep${'}'.repeat(200_000)}\\par}`;
        const r = parse(deep);
        expect(textOf(r)).toBe('deep');
        expect(r.summary).toContainEqual(['Groups nested', '200,000 deep']);
    });

    it('reads OLE 1.0 objects and packaged files, and the class a compound file says it is', () => {
        const pkg = packagedFile('notes.txt', 'C:\\notes.txt', enc.encode('hello'));
        const ole = readOle1(Uint8Array.from(ole1Embedded('Package', pkg)))!;
        expect([ole.format, ole.className, ole.native?.length, ole.problems]).toEqual(['embedded', 'Package', pkg.length, []]);
        expect(readPackage(ole.native!)).toMatchObject({ label: 'notes.txt', path: 'C:\\notes.txt', tempPath: 'C:\\Users\\Public\\notes.txt' });
        expect(readOle1(Uint8Array.from([1, 5, 0, 0, 9, 0, 0, 0, ...Array(16).fill(0)]))).toBeNull();
        const equation = compoundFile([{ name: 'x', data: Uint8Array.of(1) }], [0x02, 0xce, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46]);
        expect(compoundClass(equation)).toBe('{0002CE02-0000-0000-C000-000000000046}');
    });

    it('maps the Symbol font as Unicode’s table does', () => {
        // From Unicode's "Adobe Symbol Encoding to Unicode": alpha, bullet, the infinity sign, the minus sign.
        expect([SYMBOL_FONT[0x61], SYMBOL_FONT[0xb7], SYMBOL_FONT[0xa5], SYMBOL_FONT[0x2d]]).toEqual([0x03b1, 0x2022, 0x221e, 0x2212]);
    });

    // [MS-OXRTFEX] 3.1: the specification's own example of HTML Outlook wrapped in RTF.
    const OXRTFEX = [
        '{\\rtf1\\ANSI\\ansicpg1251\\fromhtml1 \\deff0',
        '{\\fonttbl {\\f0\\fmodern Courier New;}{\\f1\\fswiss Arial;}{\\f2\\fswiss\\fcharset0 Arial;}}',
        '{\\colortbl\\red0\\green0\\blue0;\\red0\\green0\\blue255;}',
        '{\\*\\htmltag64}',
        '\\uc1\\pard\\plain\\deftab360 \\f0\\fs24',
        '{\\*\\htmltag <HTML><head>\\par',
        '<style>\\par',
        '<!--\\par',
        ' /* Style Definitions */\\par',
        ' p.MsoNormal, li.MsoNormal \\{font-family:Arial;\\}\\par',
        '-->\\par',
        '</style>\\par',
        '\\tab <!-- This is a HTML comment.\\par',
        'There is a horizontal tab (%x09) character before the comment, \\par',
        'and some new lines inside the comment. -->\\par',
        '</head>\\par',
        '<body>\\par',
        '<p\\par',
        'class="MsoNormal">}',
        '{\\htmlrtf \\f1 \\htmlrtf0 Note the line break inside a P tag. {\\*\\htmltag <b>}{\\htmlrtf \\b',
        '\\htmlrtf0 This is a bold text{\\*\\htmltag </b>}} \\htmlrtf\\par\\htmlrtf0}',
        '\\htmlrtf \\par \\htmlrtf0',
        '{\\*\\htmltag </p>\\par',
        '<p class="MsoNormal">\\par}',
        '{\\htmlrtf \\f1 \\htmlrtf0 This is a normal text with a character references:',
        "{\\*\\htmltag &nbsp;}\\htmlrtf \\'a0\\htmlrtf0 {\\*\\htmltag &lt;}\\htmlrtf <\\htmlrtf0 {\\*\\htmltag",
        "&uml;}\\htmlrtf {\\f2\\'a8}\\htmlrtf0{\\*\\htmltag <br>\\par}\\htmlrtf\\line\\htmlrtf0",
        'characters which have special meaning in RTF: \\{\\}\\\\{\\*\\htmltag',
        '<br>\\par}\\htmlrtf\\line\\htmlrtf0\\htmlrtf\\par\\htmlrtf0}',
        '{\\*\\htmltag </p>\\par',
        '<ol>\\par',
        '<li class="MsoNormal">}{\\htmlrtf',
        '{{\\*\\pn\\pnlvlbody\\pndec\\pnstart1\\pnindent360{\\pntxta.}}\\li360\\fi-360{\\pntext 1.\\tab} \\f1',
        '\\htmlrtf0 This is a list item}\\htmlrtf\\par\\htmlrtf0}',
        '{\\*\\htmltag \\par',
        '</ol>\\par',
        '</body>\\par',
        '</HTML>\\par }}',
    ].join('\r\n');

    it('rebuilds the HTML Outlook wrapped in RTF, as the specification’s example has it', () => {
        const r = parse(OXRTFEX);
        expect(r.warnings).toEqual([]);
        const html = r.preview?.kind === 'stack' ? r.preview.items.find((i) => i.title === 'HTML (as Outlook kept it)')?.preview : undefined;
        // The example's source HTML, as its RTF carries it: its RTF says "a bold text" and "which have" where the source
        // says "bold text" and "that have", and has no spaces around &nbsp;, &lt; and &uml; (each space after \htmlrtf0
        // ends that word, and isn't text).
        expect(html?.kind === 'text' && html.text).toBe(
            [
                '<HTML><head>',
                '<style>',
                '<!--',
                ' /* Style Definitions */',
                ' p.MsoNormal, li.MsoNormal {font-family:Arial;}',
                '-->',
                '</style>',
                '\t<!-- This is a HTML comment.',
                'There is a horizontal tab (%x09) character before the comment, ',
                'and some new lines inside the comment. -->',
                '</head>',
                '<body>',
                '<p',
                'class="MsoNormal">Note the line break inside a P tag. <b>This is a bold text</b> </p>',
                '<p class="MsoNormal">',
                'This is a normal text with a character references:&nbsp;&lt;&uml;<br>',
                'characters which have special meaning in RTF: {}\\<br>',
                '</p>',
                '<ol>',
                '<li class="MsoNormal">This is a list item',
                '</ol>',
                '</body>',
                '</HTML>',
                '',
            ].join('\r\n')
        );
    });

    it('explains every part of its structure, in words and as the format names it', () => {
        const r = parse(OXRTFEX);
        const root = r.fields[0];
        const named = (f: { name: string; value?: string }) => `${f.name} = ${f.value}`;
        const termed = (f: { term?: string; raw?: string; value?: string }) => `${f.term} = ${f.raw ?? f.value}`;
        // The header's words, each with what it means; and as RTF names them, the word and its number.
        expect(root.children!.slice(0, 5).map(named)).toEqual(['RTF version = 1', 'Character set: ANSI = ', 'Code page = 1251 (Cyrillic)', 'Made from HTML = ', 'Default font = 0 (Courier New)']);
        expect(root.children!.slice(0, 5).map(termed)).toEqual(['\\rtf = 1', '\\ANSI = ', '\\ansicpg = 1251', '\\fromhtml = 1', '\\deff = 0']);
        expect(root.term).toBe('{\\rtf …}');
        const group = (name: string) => root.children!.find((f) => f.name === name)!;
        const fonts = group('Font table').children!.filter((f) => /^Font \d/.test(f.name));
        expect(fonts.map(named)).toEqual(['Font 0 = Courier New, monospace', 'Font 1 = Arial, sans-serif', 'Font 2 = Arial, sans-serif, code page 1252']);
        expect(fonts.map(termed)).toEqual(['{\\f0 …} = Courier New, monospace', '{\\f1 …} = Arial, sans-serif', '{\\f2 …} = Arial, sans-serif, code page 1252']);
        const colors = group('Color table').children!.filter((f) => f.name.startsWith('End of'));
        expect(colors.map(named)).toEqual(['End of color 0 = rgb(0, 0, 0)', 'End of color 1 = rgb(0, 0, 255)']);
        expect(colors.map(termed)).toEqual(['; = rgb(0, 0, 0)', '; = rgb(0, 0, 255)']);
        // Each piece of HTML, decoded, with what Outlook's number says of it.
        const html = root.children!.filter((f) => f.name === 'HTML');
        // The whole piece, line breaks and all.
        expect(html[1].value).toBe(
            '<HTML><head>\n<style>\n<!--\n /* Style Definitions */\n p.MsoNormal, li.MsoNormal {font-family:Arial;}\n-->\n</style>\n\t<!-- This is a HTML comment.\nThere is a horizontal tab (%x09) character before the comment, \nand some new lines inside the comment. -->\n</head>\n<body>\n<p\nclass="MsoNormal">'
        );
        expect(html[0].term).toBe('{\\*\\htmltag64}');
        expect(html[0].children!.map(named)).toEqual(['Skippable destination = Skip this group if the word after it isn’t known', 'HTML = <p>, in the body']);
        // Characters by their bytes, in their font's code page.
        const characters = (f: typeof root): (typeof root)[] => [...(f.term?.startsWith("\\'") ? [f] : []), ...(f.children ?? []).flatMap(characters)];
        expect(characters(root).map(named)).toEqual(['Character = “\u00a0” (byte 0xA0 in code page 1251)', 'Character = “¨” (byte 0xA8 in code page 1252)']);
        expect(characters(root).map(termed)).toEqual(["\\'a0 = \u00a0", "\\'a8 = ¨"]);
    });

    it('marks every byte even when there are too many parts to list one by one', () => {
        const long = `{\\rtf1 ${'\\b x\\b0 y'.repeat(40_000)}\\par}`;
        const r = parse(long);
        const rest = r.fields[0].children!.find((f) => f.name === 'Not listed one by one')!;
        expect(rest.offset + rest.length).toBe(long.length);
        expect(r.fields[0].length).toBe(long.length);
    });
});
