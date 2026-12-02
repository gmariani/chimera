import { describe, expect, it } from 'vitest';
import type { DocumentBlock, DocumentPreview, Parsed } from '../../core/types';
import { compoundFile, hostileRtf, ole1Embedded, packagedFile, rtfDocument } from '../../testing/samples';
import { detect } from '../index';
import { inspect } from '../inspect';
import rtf from './index';
import { compoundClass, readOle1, readPackage } from './ole1';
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
                : b.runs.map((x) => (x.kind === 'text' ? x.text : x.kind === 'tab' ? '\t' : x.kind === 'break' ? '\n' : x.kind === 'picture' ? '[picture]' : x.text)).join('')
        )
        .join('\n');
const textOf = (r: Parsed) => plain(documentOf(r).pages[0].body);

describe('RTF', () => {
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
            ['Text', '209 characters, 11 paragraphs'],
            ['Pictures', '1 (PNG)'],
            ['Objects', 'PBrush'],
            ['Links', '1'],
            ['Code page', '1252'],
        ]);
        // The footer's page number and the hidden text aren't shown; \'e9 is in code page 1252, \u239 is Unicode (its
        // fallback "?" skipped), and \'b7 in the Symbol font is a bullet.
        expect(textOf(r)).toBe(
            'Chimera sample document\nPlain, bold, italic, underlined, red and monospaced text.\nCafé, naïve, and a dash—done.\n•\tA bullet in the Symbol font.\nOne | Two\nThree | Four\nA picture: [picture]\nA link: example.com.\nA bitmap object: [PBrush]'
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
        // The picture, drawn by the PNG reader: 8 × 8.
        expect(d.pictures.map((p) => [p.width, p.height, p.rgba?.length])).toEqual([[8, 8, 256]]);
        expect(r.entries!.map((e) => [e.name, detect(e.data, e.name!).id])).toEqual([
            ['picture 1.png', 'png'],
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
});
