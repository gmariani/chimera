import { describe, expect, it } from 'vitest';
import { expectTiled } from '../testing/fields.test-util';
import text from './text';

const read = (bytes: number[]) => {
    const r = text.parse(Uint8Array.from(bytes), { name: 'a.txt', names: [] });
    expectTiled(r.fields, 0, bytes.length);
    for (const f of r.fields) expect(f.note, f.name).toBeTruthy();
    return r.fields.map((f) => [f.name, f.value]);
};
const ascii = (s: string) => Array.from(new TextEncoder().encode(s));

describe('Text', () => {
    it('says how the characters are stored', () => {
        const note = (bytes: number[]) => text.parse(Uint8Array.from(bytes), { name: 'a.txt', names: [] }).fields[0].note;
        expect(note(ascii('Hello'))).toContain('ASCII');
        expect(note(ascii('Größe'))).toContain('UTF-8');
        expect(note([0x47, 0x72, 0xf6, 0x73, 0x73, 0x65])).toContain('over 127');
    });

    it('marks the byte order mark apart from the text', () => {
        expect(read([0xef, 0xbb, 0xbf, ...ascii('a\nb')])).toEqual([
            ['Byte order mark', 'UTF-8'],
            ['Text', '2 lines, 3 bytes'],
        ]);
        // UTF-16's last zero is half of its last letter, not padding.
        expect(read([0xff, 0xfe, 0x61, 0, 0x62, 0])).toEqual([
            ['Byte order mark', 'UTF-16LE'],
            ['Text', '1 line, 4 bytes'],
        ]);
    });

    it('marks what DOS programs leave after the text', () => {
        expect(read([...ascii('DIR'), 26, 0, 0])).toEqual([
            ['Text', '1 line, 3 bytes'],
            ['End of text', 'Ctrl-Z'],
            ['Padding', '2 bytes'],
        ]);
    });
});
