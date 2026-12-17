import { describe, expect, it } from 'vitest';
import { looksLikeXml } from '../formats/text';
import { xmlPieces } from './highlight';

describe('XML highlighting', () => {
    it('cuts an XMP packet into its pieces', () => {
        const xmp = `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>\n<x:xmpmeta xmlns:x="adobe:ns:meta/"><!-- note --><dc:title>A &amp; B</dc:title><x:empty a='1'/></x:xmpmeta>`;
        expect(xmlPieces(xmp)).toEqual([
            ['declaration', '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>'],
            ['text', '\n'],
            ['punctuation', '<'],
            ['tag', 'x:xmpmeta'],
            ['text', ' '],
            ['attribute', 'xmlns:x'],
            ['punctuation', '='],
            ['value', '"adobe:ns:meta/"'],
            ['punctuation', '>'],
            ['comment', '<!-- note -->'],
            ['punctuation', '<'],
            ['tag', 'dc:title'],
            ['punctuation', '>'],
            ['text', 'A '],
            ['entity', '&amp;'],
            ['text', ' B'],
            ['punctuation', '</'],
            ['tag', 'dc:title'],
            ['punctuation', '><'],
            ['tag', 'x:empty'],
            ['text', ' '],
            ['attribute', 'a'],
            ['punctuation', '='],
            ['value', "'1'"],
            ['punctuation', '/></'],
            ['tag', 'x:xmpmeta'],
            ['punctuation', '>'],
        ]);
    });

    it('gives back every character, once, however broken the markup', () => {
        for (const text of ['<a b="unclosed', '<!-- never ends', 'a < b && c > d', '<![CDATA[x]]><a>&bogus;</', '< >', '<a\n  b\n=\n"1"\n>', ''])
            expect(
                xmlPieces(text)
                    .map(([, s]) => s)
                    .join('')
            ).toBe(text);
    });

    it('reads what’s inside <style> and <script> as text, as HTML does', () => {
        const html = '<style>p > a { color: red }</style><SCRIPT>if (a < b) x = "<b>";</SCRIPT><p class=x>&nbsp;Hi</p>';
        const pieces = xmlPieces(html, { html: true });
        expect(pieces.map(([, s]) => s).join('')).toBe(html);
        expect(pieces).toContainEqual(['text', 'p > a { color: red }']);
        expect(pieces).toContainEqual(['text', 'if (a < b) x = "<b>";']);
        expect(pieces.filter(([k]) => k === 'tag').map(([, s]) => s)).toEqual(['style', 'style', 'SCRIPT', 'SCRIPT', 'p', 'p']);
        expect(pieces).toContainEqual(['attribute', 'class']);
        expect(pieces).toContainEqual(['entity', '&nbsp;']);
        // Without its end tag, the rest is the script's.
        expect(xmlPieces('<script>a < b', { html: true }).at(-1)).toEqual(['text', 'a < b']);
        // As XML, the same is markup.
        expect(xmlPieces('<style>a<b>c</b></style>').filter(([k]) => k === 'tag').length).toBe(4);
    });

    it('knows XML by how it starts', () => {
        expect(looksLikeXml('﻿  <?xml version="1.0"?><a/>')).toBe(true);
        expect(looksLikeXml('<?xpacket begin="?>')).toBe(true);
        expect(looksLikeXml('<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">')).toBe(true);
        expect(looksLikeXml('[Section]\nkey=<value>')).toBe(false);
        expect(looksLikeXml('a < b')).toBe(false);
    });
});
