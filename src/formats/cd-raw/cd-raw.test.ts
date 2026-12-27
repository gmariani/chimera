import { describe, expect, it } from 'vitest';
import type { Parsed } from '../../core/types';
import { expectTiled, fieldAt, says } from '../../testing/fields.test-util';
import { cdSector, isoRockRidge, rawDisc } from '../../testing/samples';
import { detect } from '../index';
import { inspect } from '../inspect';
import cdRaw from './index';

const SECTOR = 2352;
const parse = (data: Uint8Array, name = 'game.bin') => cdRaw.parse(data, { name, names: [] }) as Parsed;
const iso = isoRockRidge({ rockRidge: false, xa: true });
const join = (...parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
    let at = 0;
    for (const p of parts) {
        out.set(p, at);
        at += p.length;
    }
    return out;
};
/** `count` sectors of mode 1, the first at `address`, all of them the same byte. */
const sectors = (count: number, address = 150, fill = 7) => join(...Array.from({ length: count }, (_, i) => cdSector(address + i, new Uint8Array(2048).fill(fill))));
/** The disc's sectors in mode 1, changed. */
const changed = (change: (data: Uint8Array) => void, xa = false) => {
    const data = rawDisc(iso, { xa });
    change(data);
    return parse(data).warnings;
};

describe('A raw CD image', () => {
    // The reader's codes were checked on images other programs made (SOURCES.md); the ones here are made by the sample's own encoder.
    it.each([false, true])('gives back the .iso its sectors hold (CD-ROM XA: %s)', (xa) => {
        const data = rawDisc(iso, { xa });
        const r = parse(data);
        expect(r.warnings).toEqual([]);
        expect(r.entries!.map((e) => e.name)).toEqual(['game (data).iso']);
        expect(r.entries![0].data).toEqual(iso);
        expectTiled(r.fields, 0, data.length);
    });

    it('is told by its sync pattern, under any name it goes by', () => {
        const data = rawDisc(iso);
        for (const name of ['game.bin', 'game.img', 'game.iso', null]) expect(detect(data, name).id).toBe('cd-raw');
        expect(detect(new Uint8Array(SECTOR), 'game.bin').id).toBe('raw');
        expect(() => parse(new Uint8Array(SECTOR))).toThrow(/doesn’t start with a data sector’s sync pattern/);
        expect(() => parse(data.slice(0, 2000))).toThrow(/doesn’t start with/);
    });

    it('explains a mode 1 sector as ECMA-130 names it', () => {
        const sector = fieldAt(parse(rawDisc(iso)).fields, 'Data, sectors 0 to 24', 'Sector 16');
        expect(sector.value).toBe('00:02.16');
        expect(sector.children!.map((c) => [c.term, c.length])).toEqual([
            ['Sync', 12],
            ['Header', 4],
            ['User Data', 2048],
            ['EDC', 4],
            ['Intermediate', 8],
            ['P-Parity', 172],
            ['Q-Parity', 104],
        ]);
        expect(says(sector)).toMatchObject({ 'Error correction, first part': 'Matches', 'Error correction, second part': 'Matches' });
    });

    it('reads CD-ROM XA’s subheader, and a form 2 sector with its sound’s packing', () => {
        const sound = cdSector(151, new Uint8Array(2324).fill(1), [1, 3, 0x64, 0x01]);
        const r = parse(join(cdSector(150, new Uint8Array(2048), [0, 0, 8, 0]), sound));
        const sub = fieldAt(r.fields, 'Data, sectors 0 to 1', 'Sector 1', 'Subheader');
        expect(says(sub)).toMatchObject({ 'File number': '1', Channel: '3', Kind: 'Audio, Form 2, Real time', Sound: 'Stereo, 37,800 Hz, 4 bits per sample' });
        expect(r.summary).toContainEqual(['Form 2', '1 sector of 2,324 bytes, as sound and video use, cut to 2,048 in the .iso']);
        // The EDC of form 2 may be left out.
        sound.fill(0, 2348);
        const without = parse(join(cdSector(150, new Uint8Array(2048), [0, 0, 8, 0]), sound));
        expect(without.warnings).toEqual([]);
        expect(fieldAt(without.fields, 'Data, sectors 0 to 1', 'Sector 1', 'Checksum').value).toBe('None');
    });

    it('takes the sound after the data out as a WAV', () => {
        const r = parse(rawDisc(iso, { audio: 8 }));
        const sound = r.entries![1];
        expect(sound.name).toBe('game (audio).wav');
        expect(detect(sound.data, sound.name).id).toBe('wav');
        expect(sound.data.length).toBe(44 + 8 * SECTOR);
        expect(sound.data.subarray(44)).toEqual(rawDisc(iso, { audio: 8 }).subarray(25 * SECTOR));
        expect(r.fields.map((f) => f.name)).toEqual(['Data, sectors 0 to 24', 'Audio, sectors 25 to 32']);
    });

    it('tells a second data track by its mode, and mode 2 without CD-ROM XA', () => {
        const plain = Array.from({ length: 3 }, (_, i) => {
            const s = cdSector(155 + i, new Uint8Array(2048));
            s[15] = 2;
            return s.fill(i + 1, 16).fill(0xaa, 20, 24);
        });
        const r = parse(join(sectors(5), ...plain));
        expect(r.warnings).toEqual([]);
        expect(r.entries!.map((e) => [e.name, e.size])).toEqual([
            ['game (data 1).bin', 5 * 2048],
            ['game (data 2).bin', 3 * 2336],
        ]);
    });

    it('reads sectors with their subchannels after them', () => {
        const data = rawDisc(iso);
        const wide = join(...Array.from({ length: 25 }, (_, i) => join(data.subarray(i * SECTOR, (i + 1) * SECTOR), new Uint8Array(96).fill(0x40))));
        const r = parse(wide);
        expect(r.warnings).toEqual([]);
        expect(r.entries![0].data).toEqual(iso);
        expectTiled(r.fields, 0, wide.length);
    });

    it('says what doesn’t fit in a sector', () => {
        const at = 20 * SECTOR;
        expect(changed((d) => (d[at + 100] ^= 1))).toEqual([expect.stringMatching(/^1 sector doesn’t match its checksum \(sector 20\)/)]);
        expect(changed((d) => (d[at + 2300] ^= 1))).toEqual([expect.stringMatching(/^1 sector has error correction codes that don’t match its data \(sector 20\)/)]);
        expect(changed((d) => (d[at + 2300] ^= 1), true)).toEqual([expect.stringMatching(/error correction codes/)]);
        expect(changed((d) => (d[at + 18] ^= 1), true)[0]).toMatch(/two copies of its subheader that differ/);
        expect(changed((d) => (d[at + 2070] = 1))).toContainEqual(expect.stringMatching(/8 bytes that should be zeros/));
        expect(changed((d) => d.set(cdSector(400, iso.subarray(20 * 2048, 21 * 2048)), at))[0]).toMatch(/^2 sectors have an address that doesn’t follow/);
        const empty = cdSector(155, new Uint8Array(2048)).fill(0, 16);
        empty[15] = 0;
        expect(parse(join(sectors(5), empty)).warnings).toEqual([]);
        empty[500] = 1;
        expect(parse(join(sectors(5), empty)).warnings).toEqual([expect.stringMatching(/says it’s empty \(mode 0\) but isn’t all zeros/)]);
    });

    it('keeps a sector whose start mark is damaged in its place in the data', () => {
        const data = rawDisc(iso);
        data[20 * SECTOR + 5] = 0;
        const r = parse(data);
        expect(r.warnings[0]).toMatch(/^1 sector has a damaged start mark or mode \(sector 20\)/);
        expect(r.entries![0].data).toEqual(iso);
    });

    it('has what follows its last whole sector called out', async () => {
        const data = join(rawDisc(iso), new TextEncoder().encode('hidden here, after the disc'.repeat(8)));
        expect(parse(data).end).toBe(25 * SECTOR);
        const r = await inspect(data, { name: 'game.bin', names: [] });
        expect([...r.parsed.warnings, ...r.checks.map((c) => c.text)].join(' ')).toMatch(/after/);
    });
});
