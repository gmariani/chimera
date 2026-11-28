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

    it('knows XML by how it starts', () => {
        expect(looksLikeXml('﻿  <?xml version="1.0"?><a/>')).toBe(true);
        expect(looksLikeXml('<?xpacket begin="?>')).toBe(true);
        expect(looksLikeXml('<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">')).toBe(true);
        expect(looksLikeXml('[Section]\nkey=<value>')).toBe(false);
        expect(looksLikeXml('a < b')).toBe(false);
    });
});
