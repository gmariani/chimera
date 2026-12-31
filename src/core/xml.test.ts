import { describe, expect, it } from 'vitest';
import { child, descendants, elements, parseXml, textIn } from './xml';

const read = (s: string, prefixes: Record<string, string> = {}) => parseXml(new TextEncoder().encode(s), prefixes);

describe('XML', () => {
    it('reads elements, attributes, text, references, CDATA and comments', () => {
        const { root, problem } = read('<?xml version="1.0"?>\n<!-- hello --><a one="1 &amp; 2" two=\'&#x41;&#66;\'>x &lt; y<b/><![CDATA[<raw> & ]]><c>z</c></a>\n');
        expect(problem).toBeNull();
        expect({ ...root!.attributes }).toEqual({ one: '1 & 2', two: 'AB' });
        expect(textIn(root)).toBe('x < y<raw> & z');
        expect(elements(root).map((e) => e.name)).toEqual(['b', 'c']);
    });

    it('names things by their namespace, whatever prefix the file uses', () => {
        const { root } = read('<x:doc xmlns:x="urn:one" xmlns="urn:two"><p x:id="1" id="2"/><q xmlns="urn:one"/><r xmlns=""/><z:s xmlns:z="urn:three"/></x:doc>', { 'urn:one': 'w', 'urn:two': 'a' });
        expect(root!.name).toBe('w:doc');
        expect([...descendants(root)].map((e) => e.name)).toEqual(['a:p', 'w:q', 'r', '?:s']);
        expect({ ...child(root, 'a:p')!.attributes }).toEqual({ 'w:id': '1', id: '2' });
    });

    it('reads UTF-16, and a byte order mark', () => {
        const wide = '\ufeff<a>é€</a>';
        const data = new Uint8Array([...wide].flatMap((c) => [c.charCodeAt(0) & 0xff, c.charCodeAt(0) >> 8]));
        expect(textIn(parseXml(data).root)).toBe('é€');
        expect(textIn(read('\ufeff<a>é</a>').root)).toBe('é');
    });

    it('doesn’t expand a document type declaration’s entities', () => {
        const { root, doctype } = read('<!DOCTYPE a [<!ENTITY b "bbbb"><!ENTITY c SYSTEM "file:///etc/passwd">]><a>&b;&c;</a>');
        expect(doctype).toBe(true);
        expect(textIn(root)).toBe('&b;&c;');
    });

    it.each([
        ['<a><b></a>', '“b” is ended by “a” (line 1)'],
        ['<a>\n<b>', 'it ends inside “b”: it’s been cut short (line 2)'],
        ['<a x="1" x="2"/>', '“a” has the attribute “x” twice (line 1)'],
        ['<a x=1/>', 'the value of “x” isn’t in quotes (line 1)'],
        ['<a x/>', 'the attribute “x” has no value (line 1)'],
        ['<a/><b/>', 'it has more than one outermost element (line 1)'],
        ['<p:a/>', 'the prefix “p” of “p:a” isn’t given a meaning (line 1)'],
        ['text', 'there’s text outside its elements (line 1)'],
        ['<a><!-- ', 'a comment never ends (line 1)'],
        ['', 'it has no elements (line 1)'],
        ['<a>'.repeat(1_001), 'its elements are nested more than 1,000 deep (line 1)'],
    ])('says what isn’t well formed: %.20s', (s, problem) => {
        expect(read(s).problem).toBe(problem);
    });

    it('keeps what came before the mistake', () => {
        expect(textIn(read('<a><b>kept</b><c></a>').root)).toBe('kept');
    });

    it('hands over one kind of element as each ends, and keeps the rest', () => {
        const got: string[] = [];
        const read = (xml: string) => parseXml(new TextEncoder().encode(xml), {}, { name: 'row', use: (e) => got.push(textIn(e)) });
        expect(read('<a><b/><row>1</row><row/><c><row>2</row></c></a>').root?.children.map((c) => (typeof c === 'string' ? c : c.name))).toEqual(['b', 'c']);
        expect(got).toEqual(['1', '', '2']);
        // The one that's cut short too, as far as it goes.
        got.length = 0;
        const cut = read('<a><row>1</row><row>2<x>3</a>');
        expect(got).toEqual(['1', '23']);
        expect(cut.problem).toContain('“x” is ended by “a”');
        expect(cut.root?.children).toEqual([]);
    });
});
