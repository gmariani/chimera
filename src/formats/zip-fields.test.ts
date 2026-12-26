import { describe, expect, it } from 'vitest';
import type { Field, Parsed } from '../core/types';
import { type ZipFile, zipArchive, zipExtra, zipExtrasSample, zipSample } from '../testing/samples';
import zip from './zip';

const parse = (data: Uint8Array) => zip.parse(data, { name: 'archive.zip', names: [] }) as Parsed;
const text = (s: string) => new TextEncoder().encode(s);
const u16 = (v: number) => [v & 255, (v >>> 8) & 255];
const u32 = (v: number) => [...u16(v & 0xffff), ...u16(v >>> 16)];
const base64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** The field at a path of names, from the top. */
function at(fields: Field[], ...path: string[]): Field {
    let list = fields;
    let found: Field | undefined;
    for (const name of path) {
        found = list.find((f) => f.name === name);
        if (!found) throw new Error(`No ${name} among ${list.map((f) => f.name).join(', ')}`);
        list = found.children ?? [];
    }
    return found!;
}
/** What the fields in one say, by name. */
const says = (f: Field) => Object.fromEntries((f.children ?? []).map((c) => [c.name, c.value]));
/** Every field's parts fill it, one after another; the parts of a number's bits are all at its bytes. */
function tiles(fields: Field[], from: number, to: number): void {
    let p = from;
    for (const f of fields) {
        expect([f.name, f.offset]).toEqual([f.name, p]);
        p = f.offset + f.length;
        const bits = f.children?.length && f.children.every((c) => c.offset === f.offset && c.length === f.length);
        if (f.children?.length && !bits) tiles(f.children, f.offset, p);
    }
    expect(p).toBe(to);
}
const all = (fields: Field[]): Field[] => fields.flatMap((f) => [f, ...all(f.children ?? [])]);
/** The extra field an archive of one file has, read from its own header (or the directory). */
function extra(bytes: number[], name: string, where: 'extra' | 'directoryExtra' = 'extra'): Field {
    const data = zipArchive([{ name: 'a.txt', data: text('First.\n'), [where]: bytes }]);
    const r = parse(data);
    expect(r.warnings).toEqual([]);
    tiles(r.fields, 0, data.length);
    return at(r.fields, ...(where === 'extra' ? ['a.txt', 'Header'] : ['Directory', 'a.txt']), 'Extra fields', name);
}

describe('A ZIP’s fields', () => {
    it('fill the file, each with the specification’s name for it and a note', () => {
        for (const data of [zipSample(), zipSample({ zip64: true }), zipExtrasSample()]) {
            const r = parse(data);
            expect(r.warnings).toEqual([]);
            tiles(r.fields, 0, data.length);
            // Who can read, write and run a file says itself; everything else has a note.
            expect(all(r.fields).filter((f) => !f.note && !/^S_I/.test(f.term ?? ''))).toEqual([]);
            expect(all(r.fields).filter((f) => !f.term)).toEqual([]);
        }
    });

    it('say what each value means: the date, the system, the flags, the descriptor', () => {
        const r = parse(zipSample());
        const header = at(r.fields, 'data/deflated.txt', 'Header');
        expect(says(header)).toMatchObject({ 'Version needed': '2.0 (folders, Deflate, passwords)', Compression: 'Deflate', Time: '14:02:10', Date: '1997-04-23 (Wednesday)', Size: '120 bytes' });
        expect(at(header.children!, 'Date')).toMatchObject({ term: 'last mod file date', raw: '0x2297' });
        const later = at(r.fields, 'later.txt');
        expect(later.value).toBe('22 bytes, stored, matches its CRC');
        expect(says(later.children![0])).toMatchObject({ Flags: 'Sizes after the data', 'CRC-32': 'In the descriptor after the data' });
        expect(says(at(later.children!, 'Descriptor'))).toMatchObject({ Signature: '“PK” 7 8', 'Packed size': '22 bytes', Size: '22 bytes' });
        const entry = at(r.fields, 'Directory', 'data/');
        expect(says(entry)).toMatchObject({ 'Made by': 'MS-DOS or Windows (FAT), ZIP 2.0', Attributes: 'Folder' });
        expect(says(at(r.fields, 'End record'))).toMatchObject({ Files: '6', Comment: 'Chimera sample archive' });
    });

    it('tell a descriptor by the directory’s values: with a signature or without, and with 8-byte sizes', () => {
        const signed = zipArchive([{ name: 'a.txt', data: text('First.\n'), descriptor: true }]);
        const p = 30 + 5 + 7;
        const rebuilt = (descriptor: Uint8Array) => {
            const out = Uint8Array.from([...signed.subarray(0, p), ...descriptor, ...signed.subarray(p + 16)]);
            new DataView(out.buffer).setUint32(out.length - 6, p + descriptor.length, true);
            return parse(out);
        };
        const [crc, sizes] = [signed.subarray(p + 4, p + 8), [7, 0, 0, 0, 0, 0, 0, 0]];
        for (const [bytes, names] of [
            [signed.subarray(p + 4, p + 16), ['CRC-32', 'Packed size', 'Size']],
            [Uint8Array.from([...crc, ...sizes, ...sizes]), ['CRC-32', 'Packed size', 'Size']],
            [Uint8Array.from([...signed.subarray(p, p + 8), ...sizes, ...sizes]), ['Signature', 'CRC-32', 'Packed size', 'Size']],
        ] as const) {
            const r = rebuilt(bytes);
            expect(r.warnings).toEqual([]);
            const d = at(r.fields, 'a.txt', 'Descriptor');
            expect([d.length, d.children!.map((f) => f.name), says(d).Size]).toEqual([bytes.length, names, '7 bytes']);
        }
        const wrong = signed.slice();
        wrong[p + 12] = 9;
        expect(parse(wrong).warnings).toEqual([expect.stringMatching(/a\.txt: the descriptor after its data gives another CRC or other sizes\.$/)]);
    });

    it('break out the files the directory leaves out', () => {
        const two = zipArchive([
            { name: 'a.txt', data: text('First.\n') },
            { name: 'b.txt', data: text('Second.\n') },
        ]);
        // The end record says 1 file, and the directory ends after it: the second entry is taken out.
        const v = new DataView(two.buffer);
        const directory = v.getUint32(two.length - 6, true);
        const one = Uint8Array.from([...two.subarray(0, directory + 51), ...two.subarray(two.length - 22)]);
        const w = new DataView(one.buffer);
        w.setUint16(one.length - 14, 1, true);
        w.setUint16(one.length - 12, 1, true);
        w.setUint32(one.length - 10, 51, true);
        const r = parse(one);
        expect(r.warnings).toEqual([expect.stringContaining('1 file is in it that the directory doesn’t list')]);
        tiles(r.fields, 0, one.length);
        expect(at(r.fields, 'b.txt').value).toBe('Not in the directory');
        expect(at(r.fields, 'b.txt', 'File’s data').length).toBe(8);
    });

    it('show a digital signature after the directory’s entries', () => {
        const data = zipArchive([{ name: 'a.txt', data: text('First.\n') }]);
        const signed = Uint8Array.from([...data.subarray(0, -22), ...text('PK\x05\x05'), 3, 0, 1, 2, 3, ...data.subarray(-22)]);
        const r = parse(signed);
        expect(r.warnings).toEqual([]);
        tiles(r.fields, 0, signed.length);
        expect(at(r.fields, 'Directory', 'Digital signature', 'Signature').term).toBe('header signature');
    });

    it('list files whole, then together, in an archive with too many to show', () => {
        const files: ZipFile[] = Array.from({ length: 3300 }, (_, i) => ({ name: `${i}.txt`, data: new Uint8Array(0) }));
        const data = zipArchive(files);
        const r = parse(data);
        expect([r.warnings, r.entries!.length]).toEqual([[], 3300]);
        tiles(r.fields, 0, data.length);
        expect(at(r.fields, 'Directory', 'More entries').value).toBe('300 more');
        expect(at(r.fields, 'Directory', '2999.txt').note).toContain('too many files');
        expect(all(r.fields).length).toBeLessThan(50_000);
    });
});

describe('A ZIP’s extra fields', () => {
    const day = 86400;

    it('Info-ZIP’s times, whose flags are about the file’s own header', () => {
        expect(says(extra(zipExtra(0x5455, 5, ...u32(day), ...u32(-day >>> 0)), 'Times'))).toEqual({
            ID: '0x5455',
            Size: '9 bytes',
            'Which times': 'Modified, Created',
            Modified: '1970-01-02 00:00:00 UTC',
            Created: '1969-12-31 00:00:00 UTC',
        });
        expect(says(extra(zipExtra(0x5455, 3, ...u32(day)), 'Times', 'directoryExtra'))).toMatchObject({ 'Which times': 'Modified, Opened', Modified: '1970-01-02 00:00:00 UTC' });
    });

    it('owners, by numbers of any size', () => {
        const f = extra(zipExtra(0x7875, 1, 2, 0xe8, 3, 4, ...u32(70000)), 'Unix owner');
        expect([f.value, says(f).Owner, says(f).Group]).toEqual(['Owner 1,000, group 70,000', '1,000', '70,000']);
        expect(says(extra(zipExtra(0x7855, 1, 0, 2, 0), 'Unix owner (old)'))).toMatchObject({ Owner: '1', Group: '2' });
        expect(says(extra(zipExtra(0x5855, ...u32(0), ...u32(day), 1, 0, 2, 0), 'Unix (old)'))).toMatchObject({ Modified: '1970-01-02 00:00:00 UTC', Group: '2' });
        expect(says(extra(zipExtra(0x000d, ...u32(0), ...u32(day), 1, 0, 2, 0), 'Unix'))).toMatchObject({ Modified: '1970-01-02 00:00:00 UTC', Owner: '1' });
        const asi = extra(zipExtra(0x756e, ...u32(9), ...u16(0o120755), ...u32(3), 1, 0, 2, 0, ...text('b.t')), 'Unix (ASi)');
        expect(says(asi)).toMatchObject({ Mode: 'lrwxr-xr-x', 'Leads to': 'b.t' });
    });

    it('others: OS/2, Windows permissions, MD5, a patch, ZipIt, growth, alignment', () => {
        expect(says(extra(zipExtra(0x0009, ...u32(100), 8, 0, ...u32(1), 9, 9), 'OS/2 attributes'))).toMatchObject({ Compression: 'Deflate', Attributes: '2 bytes' });
        expect(says(extra(zipExtra(0x4453, ...u32(100)), 'Windows permissions', 'directoryExtra'))).toEqual({ ID: '0x4453', Size: '100 bytes' });
        expect(says(extra(zipExtra(0x4b46, ...text('MD5'), ...new Array(16).fill(0xab)), 'MD5')).MD5).toBe('AB'.repeat(16));
        expect(says(extra(zipExtra(0x000f, 1, 0, ...u32(0), ...u32(10), ...u32(1), ...u32(20), ...u32(2)), 'Patch'))).toMatchObject({ 'Old size': '10 bytes', 'New size': '20 bytes' });
        expect(says(extra(zipExtra(0x2605, ...text('ZPIT'), 3, ...text('AbcTEXTttxt')), 'Macintosh (ZipIt)'))).toMatchObject({ Name: 'Abc', Type: 'TEXT', Creator: 'ttxt' });
        expect(says(extra(zipExtra(0xa220, 0x28, 0xa0, 4, 0, 0, 0, 0, 0), 'Room to grow'))).toMatchObject({ Mark: '0xA028', 'Room at first': '4 bytes' });
        expect(says(extra(zipExtra(0xa11e, 16, 0x80, 0, 0), 'Alignment (Apache)'))).toMatchObject({ Alignment: '16 bytes', Padding: '2 bytes' });
    });

    it('one no specification names, one cut short, and zipalign’s zeros, too few for a field', () => {
        expect(extra(zipExtra(0x1234, 1, 2, 3), 'Unknown extra field')).toMatchObject({ term: '0x1234', value: '3 bytes' });
        expect(says(extra(zipExtra(0x7875, 1), 'Unix owner'))).toEqual({ ID: '0x7875', Size: '1 byte', Version: '1' });
        expect(extra([0x55, 0x54, 9, 0, 1], 'Not an extra field').length).toBe(5);
        expect(extra([0, 0, 0], 'Padding').length).toBe(3);
    });

    it('a name in UTF-8 is used while the header’s name is what it was made from', () => {
        const r = parse(zipExtrasSample());
        expect(r.entries!.map((e) => e.name)).toContain('Café.txt');
        expect(extra(zipExtra(0x7075, 1, ...u32(1), ...text('other.txt')), 'Name in UTF-8').value).toBe('other.txt (not used: the header’s name has changed since)');
    });
});

// Made by 7-Zip and Info-ZIP's Zip, with the password "pw" for the encrypted ones.
const AES =
    'UEsDBDMAAQBjAPYFml0AAAAAJAAAAAgAAAAFAAsAcy50eHQBmQcAAgBBRQMAAF72uD8uDK+lRigUgjzS+NYT2qTctkaqnwcuKBzKvn0PksI02FBLAQI/AzMAAQBjAPYFml0AAAAAJAAAAAgAAAAFAC8AAAAAAAAAIIC0gQAAAABzLnR4dAoAIAAAAAAAAQAYAF4ocqD8lN0BAAAAAAAAAAAAAAAAAAAAAAGZBwACAEFFAwAAUEsFBgAAAAABAAEAYgAAAFIAAAAAAA==';
const OLD =
    'UEsDBAoACQAAAPYFml3aoaXeFAAAAAgAAAAFAAAAcy50eHT+KArLQEOaVqCjWRrmB5nYztTr/lBLBwjaoaXeFAAAAAgAAABQSwECHgMKAAkAAAD2BZpd2qGl3hQAAAAIAAAABQAAAAAAAAABAAAAtIEAAAAAcy50eHRQSwUGAAAAAAEAAQAzAAAARwAAAAAA';
const LZMA =
    'UEsDBD8AAgAOALYFml0mTkM3JgAAALAEAAAFAAAAYS50eHQaAAUAXQAQAAAANBlJ7o3pVzrHD8z0CoW5wzAZqoRjS///yhoAAFBLAQI/Az8AAgAOALYFml0mTkM3JgAAALAEAAAFACQAAAAAAAAAIIC0gQAAAABhLnR4dAoAIAAAAAAAAQAYAMdFiFj8lN0BAAAAAAAAAAAAAAAAAAAAAFBLBQYAAAAAAQABAFcAAABJAAAAAAA=';

describe('What other programs make', () => {
    it('AES as 7-Zip writes it: its salt, its check and its authentication code', () => {
        const data = base64(AES);
        const r = parse(data);
        tiles(r.fields, 0, data.length);
        expect(Object.fromEntries(r.summary)).toMatchObject({ Encrypted: '1 file, with AES-256' });
        const file = at(r.fields, 's.txt');
        expect(file.children!.map((f) => [f.name, f.length]).slice(1)).toEqual([
            ['Salt', 16],
            ['Password check', 2],
            ['File’s data', 8],
            ['Authentication code', 10],
        ]);
        expect(says(at(r.fields, 'Directory', 's.txt', 'Extra fields', 'AES encryption'))).toMatchObject({ Version: 'AE-2', Vendor: 'AE', Strength: 'AES-256', Compression: 'stored' });
    });

    it('PKWARE’s old cipher as Info-ZIP writes it', () => {
        const r = parse(base64(OLD));
        expect(Object.fromEntries(r.summary).Encrypted).toBe('1 file, with PKWARE’s old cipher, which is weak');
        expect(at(r.fields, 's.txt', 'Encryption header').length).toBe(12);
    });

    it('LZMA as 7-Zip writes it, unpacked', () => {
        const data = base64(LZMA);
        const r = parse(data);
        tiles(r.fields, 0, data.length);
        expect(r.warnings).toEqual([]);
        expect(new TextDecoder().decode(r.entries![0].data)).toBe('hello hello hello hello hello\n'.repeat(40));
        expect(says(at(r.fields, 'a.txt'))).toMatchObject({ Properties: 'lc 3, lp 0, pb 2' });
        const bad = data.slice();
        bad[30 + 5 + 2] = 4;
        expect(parse(bad).warnings).toEqual(['a.txt can’t be unpacked: its LZMA properties are said to be 4 bytes: they’re 5.']);
    });

    it('strong encryption, laid out as the specification says', () => {
        const header = [2, 0, 7, 7, ...u32(14), 3, 0, 0x10, 0x66, 0, 1, 1, 0, ...new Array(6).fill(0)];
        const data = zipArchive([{ name: 'a', data: Uint8Array.from([...header, 1, 2, 3]) }]);
        for (const p of [6, 31 + header.length + 3 + 8]) data[p] = 0x41;
        const r = parse(data);
        expect(Object.fromEntries(r.summary).Encrypted).toBe('1 file, with PKWARE’s strong encryption');
        const f = at(r.fields, 'a', 'Decryption header');
        expect([f.value, f.length, says(f)['Opened with']]).toEqual(['AES-256', header.length, 'A password']);
        expect(at(r.fields, 'a', 'File’s data').length).toBe(3);
    });
});

describe('Symbolic links', () => {
    const link = (name: string, to: string) => parse(zipArchive([{ name, data: text(to), mode: 0o120777 }])).warnings;
    it('says when one leads out of the folder', () => {
        expect([link('a/link', '../b.txt'), link('link', 'a/../b.txt')]).toEqual([[], []]);
        expect(link('a/link', '../../b')).toEqual(['a/link is a symbolic link to ../../b, outside the folder it’s extracted to: a file extracted through it would be written there.']);
        expect(link('link', '/etc')).toHaveLength(1);
    });
});

describe('An Android app’s signing block', () => {
    const sized = (...b: number[]) => [...u32(b.length), ...b];
    const signer = (third: boolean) => {
        const sdks = third ? [...u32(28), ...u32(0x7fffffff)] : [];
        const digests = sized(...sized(...u32(0x0103), ...sized(1, 2, 3)));
        const signed = sized(...digests, ...sized(...sized(0x30, 0)), ...sdks, ...sized(...sized(...u32(0xbeeff00d), ...u32(3))));
        return sized(...sized(...signed, ...sdks, ...sized(...sized(...u32(0x0103), ...sized(4, 5))), ...sized(6, 7)));
    };
    const pair = (id: number, value: number[]) => [...u32(value.length + 4), ...u32(0), ...u32(id), ...value];
    const app = (pairs: number[]) => {
        const data = zipArchive([{ name: 'AndroidManifest.xml', data: text('x') }]);
        const directory = new DataView(data.buffer).getUint32(data.length - 6, true);
        const size = [...u32(pairs.length + 24), ...u32(0)];
        const block = [...size, ...pairs, ...size, ...text('APK Sig Block 42')];
        const out = Uint8Array.from([...data.subarray(0, directory), ...block, ...data.subarray(directory)]);
        new DataView(out.buffer).setUint32(out.length - 6, directory + block.length, true);
        return out;
    };

    it('is read: each signer’s digests, certificates and signatures, with the certificates to open', () => {
        const data = app([...pair(0x7109871a, signer(false)), ...pair(0xf05368c0, signer(true)), ...pair(0x42726577, [0, 0])]);
        const r = parse(data);
        expect(r.warnings).toEqual([]);
        tiles(r.fields, 0, data.length);
        expect(Object.fromEntries(r.summary)).toMatchObject({ Kind: 'Android app (.apk)', Signed: 'as an Android app, signature version 2, 3' });
        expect(r.entries!.slice(1).map((e) => [e.label, e.format, Array.from(e.data)])).toEqual([
            ['Signer’s certificate 1', 'x509', [0x30, 0]],
            ['Signer’s certificate 2', 'x509', [0x30, 0]],
        ]);
        const signed = at(r.fields, 'APK signing block', 'Signature (version 3)', 'Signers', 'Signer 1', 'What’s signed');
        expect(says(signed)).toMatchObject({ 'From Android API': '28', 'To Android API': 'Any later one' });
        expect(at(signed.children!, 'Digests', 'Digest 1').value).toBe('RSA (PKCS #1 v1.5) with SHA-256');
        expect(at(signed.children!, 'More attributes', 'Attribute 1').value).toContain('signed with a later version too');
    });

    it('with lengths that run past what they’re in is still marked whole', () => {
        const data = app([...pair(0x7109871a, [...u32(0xffff), 1, 2]), 9, 9, 9]);
        tiles(parse(data).fields, 0, data.length);
    });
});
