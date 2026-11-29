import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { gameDir, gameFile } from '../../testing/game-data';
import { inspect } from '../inspect';
import { crc32 } from '../../core/crc32';
import { detect } from '../index';
import meg from './index';

/** A MEG of each version, holding the given files (names, then records sorted as given, then the data). */
function build(version: 1 | 2 | 3, unsorted: [path: string, data: string][]): Uint8Array {
    const enc = new TextEncoder();
    // Sorted by the CRC-32 of each name, as the games sort them.
    const files = [...unsorted].sort(([a], [b]) => crc32(enc.encode(a)) - crc32(enc.encode(b)));
    const names = files.map(([p]) => enc.encode(p));
    const namesSize = names.reduce((n, b) => n + 2 + b.length, 0);
    const header = version === 1 ? 8 : version === 2 ? 20 : 24;
    const dataStart = header + namesSize + files.length * 20;
    const bodies = files.map(([, d]) => enc.encode(d));
    const out = new Uint8Array(dataStart + bodies.reduce((n, b) => n + b.length, 0));
    const v = new DataView(out.buffer);
    let at = 0;
    if (version > 1) {
        v.setUint32(0, 0xffffffff, true);
        v.setUint32(4, 0x3f7d70a4, true);
        v.setUint32(8, dataStart, true);
        at = 12;
    }
    v.setUint32(at, files.length, true);
    v.setUint32(at + 4, files.length, true);
    if (version === 3) v.setUint32(20, namesSize, true);
    at = header;
    for (const n of names) {
        v.setUint16(at, n.length, true);
        out.set(n, at + 2);
        at += 2 + n.length;
    }
    let start = dataStart;
    bodies.forEach((b, i) => {
        const r = at + i * 20;
        if (version === 3) {
            v.setUint16(r, 0, true);
            v.setUint32(r + 2, crc32(names[i]), true);
            v.setUint32(r + 6, i, true);
            v.setUint32(r + 10, b.length, true);
            v.setUint32(r + 14, start, true);
            v.setUint16(r + 18, i, true);
        } else {
            v.setUint32(r, crc32(names[i]), true);
            v.setUint32(r + 4, i, true);
            v.setUint32(r + 8, b.length, true);
            v.setUint32(r + 12, start, true);
            v.setUint32(r + 16, i, true);
        }
        out.set(b, start);
        start += b.length;
    });
    return out;
}

describe('MEG archives', () => {
    const files: [string, string][] = [
        ['DATA\\XML\\GAMEOBJECTFILES.XML', '<xml/>'],
        ['DATA\\AUDIO\\MUSIC\\TDR_MUS_ACT_ON_INSTINCT.WAV', 'not really a WAV'],
    ];

    for (const version of [1, 2, 3] as const) {
        it(`reads version ${version}: names, records and files`, () => {
            const data = build(version, files);
            expect(detect(data, null).id).toBe('meg');
            const parsed = meg.parse(data, { name: null, names: [] });
            expect(parsed.title).toBe(`Petroglyph MEG archive (version ${version})`);
            // In the records' order: by the CRC of each name.
            expect(parsed.entries!.map((e) => [e.name, e.meta!.Folder, new TextDecoder().decode(e.data)])).toEqual(
                expect.arrayContaining([
                    ['GAMEOBJECTFILES.XML', 'DATA\\XML', '<xml/>'],
                    ['TDR_MUS_ACT_ON_INSTINCT.WAV', 'DATA\\AUDIO\\MUSIC', 'not really a WAV'],
                ])
            );
            expect(parsed.entries).toHaveLength(2);
            expect(parsed.warnings).toEqual([]);
        });
    }

    it('says when the tables are encrypted rather than misreading them', () => {
        const data = build(3, files);
        // 0x8FFFFFFF, little-endian.
        data[3] = 0x8f;
        expect(detect(data, null).id).toBe('meg');
        // Marked encrypted, but no known key makes names of its table: only its header is read.
        const r = meg.parse(data, { name: null, names: [] });
        expect(r.warnings).toEqual([
            'Its encrypted name table is 76 bytes, not a whole number of 16-byte blocks: the last 12 can’t be decrypted.',
            'It’s encrypted with a key that isn’t any of the games’ known here (Grey Goo, 8-Bit Armies, The Great War: Western Front): its names, records and files can’t be read.',
        ]);
        expect(r.entries).toBeUndefined();
    });
});

describe('what the game relies on to find a MEG’s files', () => {
    const files: [string, string][] = [
        ['DATA\\XML\\GAMEOBJECTFILES.XML', '<xml/>'],
        ['DATA\\AUDIO\\MUSIC\\TDR_MUS_ACT_ON_INSTINCT.WAV', 'not really a WAV'],
    ];
    /** A version 3 MEG with its records changed by `change`, given a view and where the records start. */
    const changed = (change: (v: DataView, records: number, data: Uint8Array) => void, list = files, extra = 0) => {
        const built = build(3, list);
        const data = new Uint8Array(built.length + extra);
        data.set(built);
        const v = new DataView(data.buffer);
        change(v, 24 + v.getUint32(20, true), data);
        return meg.parse(data, { name: 'x.meg', names: [] }).warnings;
    };

    it('says when a record’s CRC isn’t its name’s', () => {
        expect(changed((v, r) => v.setUint32(r + 2, 0, true))).toEqual([
            expect.stringMatching(/^1 record’s CRC isn’t the CRC-32 of its name \(DATA\\.*\): the game, looking for a file by its name’s CRC, won’t find it\.$/),
        ]);
    });
    it('says when the records aren’t sorted by CRC, or their indexes aren’t their places', () => {
        const swapped = changed((_, r, data) => {
            const first = data.slice(r, r + 20);
            data.copyWithin(r, r + 20, r + 40);
            data.set(first, r + 20);
        });
        expect(swapped).toContain('Its records aren’t sorted by CRC (1 is out of order): the game searches them by halves, so it can miss files that are there.');
        expect(swapped).toContain('2 records’ indexes aren’t their places in the table.');
    });
    it('says when a record names a name that isn’t there, or there aren’t as many names as files', () => {
        expect(changed((v, r) => v.setUint16(r + 20 + 18, 9, true))).toEqual(['1 record names a name past the 2 in its table.']);
        expect(changed((v) => v.setUint32(16, 1, true))).toContain('It has 2 names for 1 files: a MEG has one name for each.');
    });
    it('says when a name is in it twice', () => {
        expect(
            changed(() => {}, [
                ['DATA\\A.TXT', 'one'],
                ['data\\a.txt', 'two'],
            ])
        ).toEqual(['1 name is in it more than once (DATA\\A.TXT): which file a game takes depends on where its search lands.']);
    });
    it('says when files share data, or start in the tables', () => {
        const shared = changed((v, r) => v.setUint32(r + 20 + 14, v.getUint32(r + 14, true), true));
        expect(shared).toContain('1 file’s data overlaps another’s: they share bytes, which no MEG a game ships does.');
        expect(changed((v, r) => v.setUint32(r + 14, 4, true))).toContain('1 file’s data starts inside the header, names or records.');
    });
    it('says when bytes between or after the files are no file’s, and when the header’s data start is past the first file', () => {
        expect(changed(() => {}, files, 10)).toEqual([expect.stringMatching(/^10 bytes between its files isn’t any file’s, at [\d,]+: no game reads them, and data can be hidden there\.$/)]);
        expect(changed(() => {}, files, 2)).toEqual([]);
        expect(changed((v) => v.setUint32(8, v.getUint32(8, true) + 3, true))).toEqual([expect.stringMatching(/^Its header says the data starts at [\d,]+, after the first file’s, at [\d,]+\.$/)]);
    });
});

describe('encrypted MEG archives (version 3)', () => {
    const hexOf = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

    it('has the keys the Mega File Editor’s documentation lists', async () => {
        const { KEYS } = await import('./index');
        // GlyphX Tools' meg-format.md gives each key and IV in hex, beside the strings they're the MD5s of.
        expect(KEYS.map((k) => [k.game, hexOf(k.key), hexOf(k.iv)])).toEqual([
            ['Grey Goo', '63223401b27efb502ec657b134a92561', '954fd996438b8fd035a5c7ffb6f6066b'],
            ['8-Bit Armies', '1cb3fafe676920dc6b12e15b232dad6d', '6cf6b9abe7878212f5dfaee6cf8a1e18'],
            ['The Great War: Western Front', '0251255ba84f03bba7780225e37a954c', '6cf6b9abe7878212f5dfaee6cf8a1e18'],
        ]);
    });

    /** An encrypted MEG as the Mega File Editor writes one: names as one block, each record after its flags, each file, each padded with zeros to a whole number of blocks. */
    async function sealed(unsorted: [path: string, data: string][], key: Uint8Array, iv: Uint8Array): Promise<Uint8Array> {
        const { aesCbcEncrypt } = await import('../../core/aes');
        const enc = new TextEncoder();
        const files = [...unsorted].sort(([a], [b]) => crc32(enc.encode(a)) - crc32(enc.encode(b)));
        const pad = (b: Uint8Array) => {
            const out = new Uint8Array(Math.ceil(b.length / 16) * 16);
            out.set(b);
            return out;
        };
        const seal = (b: Uint8Array) => aesCbcEncrypt(key, iv, pad(b));
        const nameTable = seal(Uint8Array.from(files.flatMap(([p]) => [p.length & 0xff, p.length >> 8, ...enc.encode(p)])));
        const bodies = files.map(([, d]) => enc.encode(d));
        const dataStart = 24 + nameTable.length + files.length * 34;
        const records: number[] = [];
        let start = dataStart;
        bodies.forEach((b, i) => {
            const desc = new Uint8Array(18);
            const v = new DataView(desc.buffer);
            v.setUint32(0, crc32(enc.encode(files[i][0])), true);
            v.setUint32(4, i, true);
            v.setUint32(8, b.length, true);
            v.setUint32(12, start, true);
            v.setUint16(16, i, true);
            records.push(1, 0, ...seal(desc));
            start += Math.ceil(b.length / 16) * 16;
        });
        const header = new Uint8Array(24);
        const h = new DataView(header.buffer);
        h.setUint32(0, 0x8fffffff, true);
        h.setUint32(4, 0x3f7d70a4, true);
        h.setUint32(8, dataStart, true);
        h.setUint32(12, files.length, true);
        h.setUint32(16, files.length, true);
        h.setUint32(20, nameTable.length, true);
        return Uint8Array.from([...header, ...nameTable, ...records, ...bodies.flatMap((b) => [...seal(b)])]);
    }

    const files: [string, string][] = [
        ['DATA\\XML\\GAMEOBJECTFILES.XML', '<xml/>'],
        ['DATA\\ART\\MODELS\\GOO.ALO', 'a model, longer than one block of sixteen bytes'],
    ];

    it.each([0, 1, 2])('decrypts with each game’s key, telling which it is (key %i)', async (which) => {
        const { KEYS } = await import('./index');
        const data = await sealed(files, KEYS[which].key, KEYS[which].iv);
        expect(detect(data, 'x.meg').id).toBe('meg');
        const r = meg.parse(data, { name: 'x.meg', names: [] });
        expect(r.warnings).toEqual([]);
        expect(r.summary).toContainEqual(['Encrypted', `AES-128, with ${['Grey Goo’s', '8-Bit Armies’', 'The Great War: Western Front’s'][which]} key; decrypted`]);
        expect(r.entries!.map((e) => [e.meta!.Folder, e.name, new TextDecoder().decode(e.data)])).toEqual([
            ['DATA\\XML', 'GAMEOBJECTFILES.XML', '<xml/>'],
            ['DATA\\ART\\MODELS', 'GOO.ALO', 'a model, longer than one block of sixteen bytes'],
        ]);
        // The tables are shown decrypted in the hex view.
        expect(r.overlays!.map((o) => o.label)).toEqual([
            `The name table, decrypted with ${['Grey Goo’s', '8-Bit Armies’', 'The Great War: Western Front’s'][which]} key`,
            'Record 0, decrypted',
            'Record 1, decrypted',
        ]);
        // Every byte is in a field: the data runs to the file's end.
        const last = r.fields.at(-1)!;
        expect(last.offset + last.length).toBe(data.length);
    });

    it('says when it’s encrypted with a key it doesn’t know, and reads only its header', async () => {
        const data = await sealed(files, new Uint8Array(16).fill(7), new Uint8Array(16).fill(9));
        const r = meg.parse(data, { name: 'x.meg', names: [] });
        expect(r.warnings).toEqual([
            'It’s encrypted with a key that isn’t any of the games’ known here (Grey Goo, 8-Bit Armies, The Great War: Western Front): its names, records and files can’t be read.',
        ]);
        expect(r.entries).toBeUndefined();
        expect(r.fields.map((f) => f.name)).toEqual(['Header', 'Encrypted name table', 'Encrypted records and files']);
    });
});

// 8-Bit Armies' demo, where it's installed: its CONFIG.MEG is encrypted with the game's key.
const eightBit = gameDir('eightBitArmies');
describe.skipIf(!eightBit)('8-Bit Armies’ encrypted CONFIG.MEG', () => {
    it('decrypts with the game’s key, and the files in it read as what they are', async () => {
        const data = new Uint8Array(readFileSync(gameFile('eightBitArmies', 'CONFIG.MEG')!));
        const r = meg.parse(data, { name: 'CONFIG.MEG', names: [] });
        expect(r.warnings).toEqual([]);
        expect(r.summary).toContainEqual(['Encrypted', 'AES-128, with 8-Bit Armies’ key; decrypted']);
        expect(r.entries!.length).toBeGreaterThan(1000);
        // One file of each kind, and every 25th: a wrong key or a broken decryption turns all of them to noise.
        const kinds = new Set<string>();
        const some = r.entries!.filter((e, n) => {
            const ext = e.name!.replace(/^.*\./, '').toLowerCase();
            const first = !kinds.has(ext);
            kinds.add(ext);
            return first || n % 25 === 0;
        });
        for (const e of some) {
            const i = await inspect(e.data, { name: e.name, names: [] });
            expect([...i.parsed.warnings, ...i.checks.filter((c) => c.level !== 'info').map((c) => c.text)], e.name!).toEqual([]);
        }
        // Decrypted, its XML is XML.
        const xml = r.entries!.find((e) => e.name!.toLowerCase().endsWith('.xml'))!;
        expect(new TextDecoder().decode(xml.data.subarray(0, 64))).toMatch(/^\uFEFF?\s*</);
    }, 120_000);
});
