import { describe, expect, it } from 'vitest';
import type { Field, Parsed } from '../../core/types';
import { WORD_TEXT, word6Document, word97Document } from '../../testing/samples';
import { inspect } from '../inspect';

const open = async (data: Uint8Array) => (await inspect(data, { name: 'sample.doc', names: [] })).parsed as Parsed;
const all = (fields: Field[]): Field[] => fields.flatMap((f) => [f, ...all(f.children ?? [])]);
/** The fields of a stream's layout: what's inside the file's pieces of it. */
const inStream = (r: Parsed, name: string) => all(all(r.fields).filter((f) => f.term === name));
/** Where the WordDocument stream starts in the file: the sector its FIB's signature begins. */
const wordAt = (d: Uint8Array, signature = 0xec) => {
    for (let o = 512; o + 2 <= d.length; o += 512) if (d[o] === signature && d[o + 1] === 0xa5) return o;
    throw new Error('no FIB');
};
const view = (d: Uint8Array) => new DataView(d.buffer, d.byteOffset, d.byteLength);
/** Where the sample's FIB pairs start: after FibBase, 14 16-bit values, 22 32-bit values and their counts. */
const PAIRS = 32 + 2 + 28 + 2 + 88 + 2;

/** Every field's children cover it, end to end, with no gaps or overlaps. */
function tiled(fields: Field[], from: number, to: number): string[] {
    const wrong: string[] = [];
    let at = from;
    for (const f of fields) {
        if (f.offset !== at) wrong.push(`${f.name} at ${f.offset}, not ${at}`);
        at = f.offset + f.length;
        const kids = f.children ?? [];
        // Bit fields share their parent's bytes.
        if (kids.length && !kids.every((k) => k.offset === f.offset && k.length === f.length)) wrong.push(...tiled(kids, f.offset, f.offset + f.length));
    }
    if (at !== to) wrong.push(`ends at ${at}, not ${to}`);
    return wrong;
}

describe('a Word document’s streams', () => {
    it('lays out a Word 97 document: its FIB, its text in pieces, a page of formatting, and the table stream', async () => {
        const data = word97Document();
        const r = await open(data);
        expect(r.warnings).toEqual([]);
        expect(tiled(r.fields, 0, data.length)).toEqual([]);
        const word = inStream(r, 'WordDocument');
        const table = inStream(r, '1Table');
        for (const f of [...word, ...table]) if (f.term) expect(f.note, `${f.name} <${f.term}>`).toBeTruthy();

        // The piece table: two pieces, the first one byte to a character at 0x600 (its place doubled), the second UTF-16 after it, at an even place.
        const pieces = table.filter((f) => f.term === 'Pcd');
        expect(pieces.map((p) => p.value)).toEqual([`Characters 0 to ${WORD_TEXT[0].length}, at 0x00000600`, `Characters ${WORD_TEXT[0].length} to ${WORD_TEXT.join('').length}, at 0x0000061A`]);
        expect(word.find((f) => f.name === 'Text, piece 1')!.value).toBe(WORD_TEXT[0].trim());

        // The page of character formatting, where the list of pages says, and its run's properties.
        expect(table.find((f) => f.term === 'PnFkpChpx')!.value).toBe('5, at 0x000A00');
        const page = word.find((f) => f.term === 'ChpxFkp')!;
        expect([page.offset - wordAt(data), page.length, page.value]).toEqual([5 * 512, 512, '1 run']);
        expect(word.find((f) => f.term === 'sprmCFBold')!.value).toBe('On');
        expect(word.find((f) => f.term === 'sprmCRgFtc0')!.value).toBe('Arial');
        const font = table.find((f) => f.term === 'FFN')!;
        expect(font.value).toBe('“Arial”');
        expect(font.children!.find((f) => f.term === 'wWeight')!.value).toBe('400');
    });

    it('says when the FIB points past the end of a stream, and doesn’t read what isn’t there', async () => {
        const data = word97Document();
        view(data).setUint32(wordAt(data) + PAIRS + 15 * 8 + 4, 1 << 20, true);
        const r = await open(data);
        expect(r.warnings).toEqual(['Its FIB points past the end of “1Table” for the fonts (SttbfFfn): 1,048,576 bytes at 45.']);
        expect(inStream(r, '1Table').some((f) => f.term === 'FFN')).toBe(false);
    });

    it('says when a page of formatting is past the end of the WordDocument stream', async () => {
        const data = word97Document();
        // The list of pages: the run's start and end (0x600, 0x619), then its page, 5.
        const list = [0x00, 0x06, 0, 0, 0x19, 0x06, 0, 0, 5, 0, 0, 0];
        const at = data.findIndex((_, i) => list.every((b, k) => data[i + k] === b));
        data[at + 8] = 100;
        const r = await open(data);
        expect(r.warnings).toEqual(['Its character formatting is said to be on page 100, at 51,200, past the end of its WordDocument stream.']);
        expect(inStream(r, 'WordDocument').some((f) => f.term === 'ChpxFkp')).toBe(false);
    });

    it('says when a Word 6.0 document’s text is said to start inside its FIB', async () => {
        const data = word6Document();
        view(data).setUint32(wordAt(data, 0xdc) + 0x18, 0x100, true);
        expect((await open(data)).warnings).toContain('Its FIB says its text starts at 0x0100, inside the FIB itself, which ends at 0x0252: one of them is wrong.');
    });

    it('reads only the plain part of an encrypted document: the FIB to cbMac, and the encryption header', async () => {
        const data = word97Document();
        const at = wordAt(data);
        view(data).setUint16(at + 0x0a, 0x0300, true);
        view(data).setUint32(at + 0x0e, 52, true);
        const r = await open(data);
        const word = inStream(r, 'WordDocument');
        expect(word.find((f) => f.term === 'cbMac')).toBeTruthy();
        expect(word.some((f) => f.term === 'cbRgFcLcb' || f.term === 'ChpxFkp')).toBe(false);
        expect(word.find((f) => f.name === 'Encrypted' && !f.term)!.offset).toBe(at + 68);
        const table = inStream(r, '1Table');
        expect(table.find((f) => f.term === 'EncryptionHeader')!.length).toBe(52);
        expect(table.some((f) => f.term === 'Pcd')).toBe(false);
    });

    it('lays out a Word 6.0 document: its FIB at fixed places, and its text in one stretch', async () => {
        const data = word6Document();
        const r = await open(data);
        expect(r.warnings).toEqual([]);
        expect(tiled(r.fields, 0, data.length)).toEqual([]);
        const word = inStream(r, 'WordDocument');
        expect(word.find((f) => f.term === 'nFib')!.value).toBe('101: Word 6.0');
        const text = word.find((f) => f.name === 'Text')!;
        expect([text.offset - word[0].offset, text.length]).toEqual([0x300, WORD_TEXT.join('').length]);
    });
});
