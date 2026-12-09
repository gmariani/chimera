import { describe, expect, it } from 'vitest';
import type { Field } from '../../core/types';
import jpeg from './index';
import { readSamsungTrailer } from './samsung';

/** A block of Samsung's trailer: its type, its name and its data, and what to change in its directory entry. */
interface Block {
    type: number;
    name: string;
    data: string | Uint8Array;
    /** The type the block itself gives, when it's to disagree with the directory. */
    ownType?: number;
    nameLength?: number;
    back?: number;
    size?: number;
}

/** Samsung's trailer of these blocks, as a Galaxy phone writes it: the blocks, then the SEFH directory, its length and "SEFT". */
function trailer(blocks: Block[], version = 107): Uint8Array {
    const bytes: number[] = [];
    const u16 = (v: number) => bytes.push(v & 0xff, v >> 8);
    const u32 = (v: number) => bytes.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, v >>> 24);
    const text = (s: string) => bytes.push(...Array.from(s, (c) => c.charCodeAt(0)));
    const starts: number[] = [];
    for (const b of blocks) {
        starts.push(bytes.length);
        u16(0);
        u16(b.ownType ?? b.type);
        u32(b.nameLength ?? b.name.length);
        text(b.name);
        if (typeof b.data === 'string') text(b.data);
        else bytes.push(...b.data);
    }
    const dir = bytes.length;
    text('SEFH');
    u32(version);
    u32(blocks.length);
    blocks.forEach((b, i) => {
        u16(0);
        u16(b.type);
        u32(b.back ?? dir - starts[i]);
        u32(b.size ?? (i + 1 < blocks.length ? starts[i + 1] : dir) - starts[i]);
    });
    u32(bytes.length - dir);
    text('SEFT');
    return Uint8Array.from(bytes);
}

const TIME = { type: 0x0a01, name: 'Image_UTC_Data', data: '1703777246203' };
const COUNTRY = { type: 0x0aa1, name: 'MCC_Data', data: '311' };

/** The smallest JPEG (start and end of image), then these bytes. */
const after = (...parts: Uint8Array[]) => Uint8Array.from([0xff, 0xd8, 0xff, 0xd9, ...parts.flatMap((p) => [...p])]);

const read = (t: Uint8Array) => readSamsungTrailer(after(t), 4)!;
const child = (f: Field, name: string) => f.children!.find((c) => c.name === name)!;

describe("Samsung's trailer", () => {
    it('reads the time and the network’s country, as exiftool does', () => {
        // exiftool 12.76 on a Galaxy photo with these blocks: TimeStamp 2023:12:28 10:27:26.203-05:00, MCCData United States / Guam (311).
        const t = read(trailer([TIME, COUNTRY]));
        expect(t.warnings).toEqual([]);
        expect(t.start).toBe(4);
        expect(t.field).toMatchObject({ name: 'Samsung trailer', offset: 4, length: 98, value: '2 blocks' });
        expect(t.field.children!.map((c) => [c.name, c.term, c.value, c.raw])).toEqual([
            ['Time taken', 'Image_UTC_Data', '2023-12-28 15:27:26 UTC', '1703777246203'],
            ['Network country', 'MCC_Data', '311 (United States / Guam)', '311'],
            ['Directory', 'SEFH', '2 blocks', undefined],
        ]);
        const dir = child(t.field, 'Directory');
        expect(dir.children!.map((c) => c.name)).toEqual(['Signature', 'Version', 'Blocks', 'Block 1', 'Block 2', 'Directory length', 'Signature']);
        expect(child(dir, 'Block 2').value).toBe('19 bytes at byte 39');
    });

    it('gives the files it holds, a Motion Photo’s video say, to open', () => {
        const video = Uint8Array.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);
        const t = read(trailer([{ type: 0x0a30, name: 'MotionPhoto_Data', data: video }, TIME]));
        expect(t.warnings).toEqual([]);
        expect(t.field.children![0]).toMatchObject({ name: 'Motion photo video', term: 'MotionPhoto_Data', value: '12 bytes' });
        expect(t.entries).toEqual([{ name: null, label: 'MotionPhoto_Data', offset: 4 + 8 + 16, size: 12, data: video }]);
    });

    it('shows a block it doesn’t know by its own name, and its text', () => {
        const t = read(trailer([{ type: 0x08e0, name: 'Panorama_Shot_Info', data: 'PanoramaShot' }]));
        expect(t.field.children![0]).toMatchObject({ name: 'Panorama_Shot_Info', value: 'PanoramaShot', note: expect.stringContaining('isn’t known') });
    });

    it('isn’t taken for one when the end doesn’t hold together', () => {
        const good = trailer([TIME]);
        const notSeft = good.slice();
        notSeft[notSeft.length - 1] = 0x58;
        expect(readSamsungTrailer(after(notSeft), 4)).toBeNull();
        // The directory's length reaching back into the picture.
        const tooLong = good.slice();
        tooLong[tooLong.length - 8] = 0xff;
        expect(readSamsungTrailer(after(tooLong), 4)).toBeNull();
    });

    it('warns about a block its directory places before the picture’s end, and passes over it', () => {
        const t = read(trailer([{ ...TIME, back: 500 }, COUNTRY]));
        expect(t.warnings).toEqual(['Samsung’s trailer lists a block 500 bytes before its directory, of 35 bytes, which starts before the picture ends: it’s passed over.']);
        expect(t.field.children!.map((c) => c.name)).toEqual(['Network country', 'Directory']);
    });

    it('warns when a block’s type disagrees with its directory entry', () => {
        const t = read(trailer([{ ...TIME, ownType: 0x0aa1 }]));
        expect(t.warnings).toEqual(['Samsung’s trailer’s block 1 says it’s of type 0AA1, but its directory entry says 0A01.']);
    });

    it('warns about a name longer than its block', () => {
        const t = read(trailer([{ ...TIME, nameLength: 1000 }]));
        expect(t.warnings).toEqual(['Samsung’s trailer’s block 1 gives its name 1,000 bytes, more than the block has.']);
        expect(t.field.children![0].children!.at(-1)).toMatchObject({ name: 'Rest', length: 31 });
    });

    it('warns about bytes between blocks that no block accounts for', () => {
        const t = read(trailer([{ ...TIME, size: 30 }, COUNTRY]));
        expect(t.warnings).toEqual(['5 bytes in Samsung’s trailer, at byte 34, aren’t in any block its directory lists.']);
        expect(t.field.children![1]).toMatchObject({ name: 'Not pointed to', offset: 34, length: 5 });
    });

    it('is part of the JPEG, so nothing after the picture is left unexplained', () => {
        const parsed = jpeg.parse(after(trailer([TIME, COUNTRY])), { name: null, names: [] });
        expect(parsed.end).toBeUndefined();
        expect(parsed.fields.map((f) => f.name)).toContain('Samsung trailer');
        expect(parsed.fields.map((f) => f.name)).not.toContain('After the picture');
    });

    it("says when what lies between them ends like a JPEG with no start: what's left of a longer one", () => {
        const parsed = jpeg.parse(after(Uint8Array.from([0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd9]), trailer([TIME])), { name: null, names: [] });
        expect(parsed.warnings).toContain(
            "7 bytes after the picture's end, before Samsung's trailer, aren't part of either: they end like a JPEG (FF D9) with no start, as what's left of an earlier, longer version of the picture would."
        );
        expect(parsed.fields.find((f) => f.name === 'After the picture')?.note).toContain('written over');
    });

    it('shows a small block of bytes as bytes, not as a file', () => {
        const t = read(trailer([{ type: 0x0a41, name: 'Color_Display_P3', data: Uint8Array.from([1, 0, 0x2a]) }]));
        expect(t.field.children![0]).toMatchObject({ name: 'Color_Display_P3', value: '01 00 2A' });
        expect(t.entries).toEqual([]);
    });

    it('says what lies between the picture and the trailer', () => {
        const parsed = jpeg.parse(after(Uint8Array.from([1, 2, 3]), trailer([TIME])), { name: null, names: [] });
        expect(parsed.warnings).toContain("3 bytes after the picture's end, before Samsung's trailer, aren't part of either.");
        expect(parsed.fields.find((f) => f.name === 'After the picture')).toMatchObject({ offset: 4, length: 3 });
    });
});
