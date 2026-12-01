import { describe, expect, it } from 'vitest';
import type { Parsed } from '../../core/types';
import { isoImage } from '../../testing/samples';
import { detect } from '../index';
import { inspect } from '../inspect';
import iso from './index';

const SECTOR = 2048;
const parse = (data: Uint8Array) => iso.parse(data, { name: 'disc.iso', names: [] }) as Parsed;
const text = (d: Uint8Array) => new TextDecoder().decode(d);
const le32 = (v: number) => [v & 255, (v >> 8) & 255, (v >> 16) & 255, v >>> 24];
const both32 = (v: number) => [...le32(v), v >>> 24, (v >> 16) & 255, (v >> 8) & 255, v & 255];
const ucs2 = (s: string) => [...s].flatMap((c) => [0, c.charCodeAt(0)]);

/** Where the sample's records are: each tree's root and DATA directory, and each record in them. */
const AT = {
    primary: { readme: 24 * SECTOR + 68, data: 24 * SECTOR + 114, hello: 25 * SECTOR + 68 },
    joliet: { readme: 26 * SECTOR + 68, data: 26 * SECTOR + 124, hello: 27 * SECTOR + 68 },
    tableL: 20 * SECTOR,
    catalog: 28 * SECTOR,
};
/** Sets a record's extent and size, both ways. */
const place = (d: Uint8Array, at: number, extent: number, size: number) => d.set([...both32(extent), ...both32(size)], at + 2);

describe('ISO 9660 disc images', () => {
    it('reads the sample: its descriptors, both trees, Joliet’s names and the boot image', () => {
        const data = isoImage();
        expect(detect(data, 'disc.iso').id).toBe('iso');
        const r = parse(data);
        expect(r.warnings).toEqual([]);
        expect(r.title).toBe('Disc image (ISO 9660, Joliet)');
        expect(r.summary).toContainEqual(['Volume', 'Chimera']);
        expect(r.summary).toContainEqual(['Boots', 'x86 (BIOS) (El Torito)']);
        expect(r.entries!.map((e) => [e.name, e.size])).toEqual([
            ['Read me.txt', 50],
            ['Data/Hello.txt', 29],
            ['[BOOT]/Default-entry-no-emulation.img', 2048],
        ]);
        expect(text(r.entries![1].data)).toBe('Hello from the DATA folder.\r\n');
        expect(r.fields.map((f) => f.name).slice(0, 5)).toEqual(['System area', 'Primary volume descriptor', 'Boot record', 'Supplementary volume descriptor (Joliet, level 3)', 'Terminator']);
        expect(r.end).toBe(data.length);
    });

    it('says when the image is cut short, and files run past it', () => {
        const r = parse(isoImage().slice(0, 31 * SECTOR + 10));
        expect(r.warnings).toContain('The volume is 65,536 bytes, but the image is 63,498 bytes: it has been cut short, and what was past its end is missing.');
        expect(r.warnings).toContain('1 file runs past the end of the image: only what’s there is kept.');
    });

    it('says when the two lists of names don’t list the same files', () => {
        const data = isoImage();
        place(data, AT.joliet.hello, 31, 20);
        expect(parse(data).warnings).toEqual([
            'The disc’s two lists of names don’t list the same files: 1 only in Joliet’s (what Windows shows), 1 only in ISO 9660’s (what DOS and others show). A file can be hidden from one that way.',
        ]);
    });

    it('says when the path tables don’t match the directories, or each other', () => {
        const data = isoImage();
        // The little-endian table's DATA directory, moved: the big-endian one still says sector 25.
        data.set(le32(31), AT.tableL + 10 + 2);
        expect(parse(data).warnings).toEqual([
            'The two path tables, little- and big-endian, don’t list the same directories.',
            'The path table and the directories disagree: 1 directory only in the tree, 1 only in the table. Programs that use the table (DOS’s, for one) see another disc.',
        ]);
    });

    it('says when a file hides inside another, a directory loops back, or a record doesn’t fit', () => {
        const inside = isoImage();
        for (const at of [AT.primary.hello, AT.joliet.hello]) place(inside, at, 30, 29);
        // Its own sector, which nothing uses now, still holds its old bytes: that's called out too.
        expect(parse(inside).warnings).toEqual([
            '1 file shares part of another’s bytes (Data/Hello.txt inside Read me.txt): one is hidden in the other.',
            '2,048 bytes of the volume is in sectors no file, directory or table uses, and isn’t zeros: data hidden on the disc, or left over from what was there before.',
        ]);
        const loop = isoImage();
        place(loop, AT.joliet.data, 26, SECTOR);
        expect(parse(loop).warnings[0]).toBe('Data is a directory already listed elsewhere (sector 26): a loop, or two names for one directory.');
        const broken = isoImage();
        broken[AT.joliet.hello] = 20; // Shorter than the 34 bytes any record takes.
        expect(parse(broken).warnings[0]).toMatch(/^The directory Data has a record at 55,364 that doesn’t fit its sector/);
    });

    it('says when data no file uses is in the volume, and when numbers disagree with their big-endian copies', () => {
        // One more sector in the volume, holding something.
        const data = new Uint8Array(33 * SECTOR);
        data.set(isoImage());
        data.set(both32(33), 16 * SECTOR + 80);
        data.set([1, 2, 3], 32 * SECTOR);
        expect(parse(data).warnings).toEqual([
            '2,048 bytes of the volume is in sectors no file, directory or table uses, and isn’t zeros: data hidden on the disc, or left over from what was there before.',
        ]);
        const halves = isoImage();
        halves[AT.primary.readme + 10 + 7] ^= 1;
        expect(parse(halves).warnings).toEqual(['1 record’s big-endian copy of a number doesn’t match its little-endian one (which is read).']);
    });

    it('says when a file is interleaved, says it goes on and doesn’t, or its name climbs out of its folder', () => {
        const interleaved = isoImage();
        interleaved[AT.joliet.hello + 26] = 1;
        expect(parse(interleaved).warnings).toEqual(['1 file is interleaved (recorded in units with gaps between): shown as stored, gaps included.']);
        const unfinished = isoImage();
        unfinished[AT.primary.hello + 25] |= 0x80;
        expect(parse(unfinished).warnings).toEqual(['DATA/HELLO.TXT says more of it follows, but its directory ends.']);
        const climbing = isoImage();
        climbing.set(ucs2('..\\evil.x'), AT.joliet.hello + 33);
        expect(parse(climbing).warnings).toEqual(['Data/..\\evil.x: its name climbs out of the folder it’s extracted to: a program extracting it without care would write outside that folder.']);
    });

    it('says when the boot catalog’s checksum is wrong', () => {
        const data = isoImage();
        data[AT.catalog + 4] ^= 1;
        expect(parse(data).warnings).toEqual(['The boot catalog’s validation entry doesn’t add up to 0, as its checksum is meant to make it: a BIOS refuses it.']);
    });

    it('refuses what isn’t one, and a block size it can’t read; another console’s .iso isn’t called out', async () => {
        const plain = isoImage();
        plain.set([0x43, 0x44, 0x30, 0x30, 0x32], 16 * SECTOR + 1);
        expect(() => parse(plain)).toThrow(/^This isn’t an ISO 9660 disc image: it has no volume descriptors/);
        const block = isoImage();
        block.set([0, 16, 16, 0], 16 * SECTOR + 128);
        expect(() => parse(block)).toThrow(/its logical block size is 4096/);
        // A GameCube image is named .iso too: not ISO 9660, and not called out for it.
        const other = new Uint8Array(40 * SECTOR).fill(0x5a);
        const r = await inspect(other, { name: 'game.iso', names: [] });
        expect(r.format.id).not.toBe('iso');
        expect(r.checks.filter((c) => c.level === 'danger')).toEqual([]);
    });
});
