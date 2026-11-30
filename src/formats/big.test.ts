import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { refPackHeader, unRefPack } from '../core/refpack';
import { refPack } from '../core/refpack.test-util';
import type { Parsed } from '../core/types';
import { gameDir } from '../testing/game-data';
import { bigArchive, bigGenerals, bigRedAlert3, earPackedIni, refPackedIni } from '../testing/samples';
import big from './big';
import csf from './westwood/csf';
import { detect } from './index';
import { inspect } from './inspect';
import refpack from './refpack';

const text = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const parseBig = (data: Uint8Array) => big.parse(data, { name: 'x.big', names: [] });
const parsePacked = (data: Uint8Array, name = 'x.ini') => refpack.parse(data, { name, names: [] });
const summary = (r: Parsed, label: string) => r.summary.find(([l]) => l === label)?.[1];

describe('RefPack', () => {
    it('gives back what was packed, in every form, with 3- and 4-byte sizes', () => {
        // Repeats near and far (short, medium and long runs), and noise between them.
        // (The far repeat is 40,000 back: past the medium form's reach, so only the long form can take it.)
        const original = new Uint8Array(70_000);
        for (let i = 0; i < original.length; i++) original[i] = i % 5000 < 2500 ? (i * 7) % 13 : ((i * 2654435761) >>> 24) & 255;
        original.set(original.subarray(0, 20_000), 40_000);
        for (const wide of [false, true]) {
            const packed = refPack(original, { wide });
            expect(packed.length).toBeLessThan(original.length);
            const r = unRefPack(packed)!;
            expect(r.ended).toBe(true);
            expect([r.badRefs, r.overrun, r.read]).toEqual([0, 0, packed.length]);
            expect(r.data).toEqual(original);
        }
    });

    it('reads its header as EA’s decoder does: 11 FB gives the packed size first', () => {
        expect(refPackHeader(Uint8Array.from([0x10, 0xfb, 0, 1, 0]))).toEqual({ type: 0x10fb, packed: null, size: 256, start: 5 });
        expect(refPackHeader(Uint8Array.from([0x91, 0xfb, 0, 0, 0, 9, 0, 0, 1, 0]))).toEqual({ type: 0x91fb, packed: 9, size: 256, start: 10 });
        expect(refPackHeader(Uint8Array.from([0x12, 0xfb, 0, 1, 0]))).toBeNull();
    });

    it('opens a packed file under its own name, plain or in Generals’ “EAR”, and says nothing of the name', async () => {
        for (const [data, title] of [
            [refPackedIni(), 'RefPack-packed file (EA)'],
            [earPackedIni(), 'RefPack-packed file (Generals’ “EAR”)'],
        ] as const) {
            const r = parsePacked(data, 'GameData.ini');
            expect(r.title).toBe(title);
            expect(r.warnings).toEqual([]);
            expect(r.entries![0].name).toBe('GameData.ini');
            expect(new TextDecoder().decode(r.entries![0].data)).toMatch(/^; A setting, as Generals writes them\r\nGameData/);
            // Named for what it holds, which is what the name says: no claim broken.
            const seen = await inspect(data, { name: 'GameData.ini', names: [] });
            expect(seen.format.id).toBe('refpack');
            expect(seen.checks.filter((c) => c.level === 'danger')).toEqual([]);
        }
        // Named for something it doesn't hold: that's still called out.
        const wrong = await inspect(refPackedIni(), { name: 'units.pal', names: [] });
        expect(wrong.checks.some((c) => c.level === 'danger')).toBe(true);
    });

    it('says when it’s cut short, damaged or bigger than its header, or its wrapping disagrees; refuses what isn’t one', () => {
        const data = refPackedIni();
        expect(parsePacked(data.subarray(0, data.length - 3)).warnings).toContain('The packed data ends without its end command: the file has been cut short, or is damaged.');
        const small = data.slice();
        small[4] -= 10;
        expect(parsePacked(small).warnings).toContain('Its commands write 10 bytes past the 137 bytes its header says: a decoder that trusted the header would write past its buffer.');
        const big = data.slice();
        big[4] += 10;
        expect(parsePacked(big).warnings).toContain('It unpacks to 147 bytes, short of the 157 bytes its header says.');
        // A run reaching back before the start: a short form copying from 1,000 back, first thing.
        const back = Uint8Array.from([0x10, 0xfb, 0, 0, 3, 0x60, 0xff, 0xfc]);
        expect(parsePacked(back).warnings).toContain('It copies from before the start of what it’s unpacked 1 time: it’s damaged, or made to trip up a decoder.');
        const ear = earPackedIni();
        ear[4] += 1;
        expect(parsePacked(ear).warnings).toEqual(['Its wrapping says it unpacks to 148 bytes, but the packed data says 147 bytes.']);
        expect(() => parsePacked(text('not packed at all'))).toThrow(/^This isn’t a RefPack-packed file/);
    });
});

describe('EA BIG', () => {
    it('reads Generals’ kind: the records, the tool’s mark, the files', () => {
        const data = bigGenerals();
        expect(detect(data, 'INI.big').id).toBe('big');
        const r = parseBig(data);
        expect(r.warnings).toEqual([]);
        expect(r.title).toBe('EA BIG archive (BIGF)');
        expect(summary(r, 'Made with')).toBe('a tool that marks its archives “L231”');
        expect(r.entries!.map((e) => [e.name, e.size])).toEqual([
            ['Data/INI/GameData.ini', 147],
            ['Data/English/Patch.str', 19],
        ]);
        expect(r.end).toBe(data.length);
    });

    it('reads Red Alert 3’s kind, its packed files left packed for opening', () => {
        const r = parseBig(bigRedAlert3());
        expect(r.warnings).toEqual([]);
        expect(summary(r, 'Packed')).toBe('1 with RefPack, unpacked when opened');
        expect(r.entries![0]).toMatchObject({ name: 'data/ini/gamedata.ini', format: 'refpack', meta: { Packed: 'RefPack' } });
    });

    it('takes the tag Red Alert 3’s world builder archives leave between files quietly, and calls out anything else there', () => {
        const files: [string, Uint8Array][] = [
            ['a.bin', new Uint8Array(10).fill(1)],
            ['b.bin', new Uint8Array(10).fill(2)],
        ];
        const tagged = bigArchive('BIG4', files, { align: 64 });
        tagged.set(text('Buy ERTS'), 64 + 10);
        expect(parseBig(tagged).warnings).toEqual([]);
        const hidden = bigArchive('BIG4', files, { align: 64 });
        hidden.set(text('MZ payload'), 64 + 10);
        // The whole gap is counted: the 10 bytes and the padding around them.
        expect(parseBig(hidden).warnings).toEqual(['54 bytes between the files isn’t part of any of them, and isn’t padding: data hidden in the gaps.']);
    });

    it('says when sizes disagree, files overlap or run past the end, paths repeat or climb out, or the header end is wrong', () => {
        const one = (path: string) => bigArchive('BIGF', [[path, new Uint8Array(8).fill(7)]]);
        const size = one('a.ini');
        size[4] ^= 1;
        expect(parseBig(size).warnings[0]).toMatch(/^The header says the archive is \d+ bytes, but it’s \d+ bytes\.$/);
        const past = one('a.ini');
        past.set([0, 0, 0, 99], 20);
        expect(parseBig(past).warnings).toContain('1 file runs past the end of the archive (a.ini): only what’s there is kept.');
        const two = bigArchive('BIGF', [
            ['a.ini', new Uint8Array(8)],
            ['A.INI', new Uint8Array(8)],
        ]);
        expect(parseBig(two).warnings).toEqual(['1 path is listed more than once (a.ini): the game keeps only the last, so the others are never used.']);
        const overlap = two.slice();
        overlap.set([0, 0, 0, 12], 16 + 4);
        expect(parseBig(overlap).warnings[0]).toMatch(/^1 file shares bytes with the one before/);
        expect(parseBig(one('..\\..\\autoexec.bat')).warnings).toEqual([
            '..\\..\\autoexec.bat: its path climbs out of the folder it’s extracted to: a program extracting it without care would write outside that folder.',
        ]);
        const early = one('a.ini');
        early.set([0, 0, 0, 20], 12);
        // The tool's mark, past where the header says it ends, is then nothing the archive accounts for.
        expect(parseBig(early).warnings).toEqual([
            'The header says it ends at 20, before its records do (30).',
            '10 bytes between the files isn’t part of any of them, and isn’t padding: data hidden in the gaps.',
        ]);
    });

    it('takes another game’s .big (Relic’s “_ARCHIVE”) for nothing it claims to be', async () => {
        const relic = text('_ARCHIVE\x02\x00\x00\x00 and the rest of a Homeworld 2 archive');
        const r = await inspect(relic, { name: 'English.big', names: [] });
        expect(r.format.id).not.toBe('big');
        expect(r.checks.filter((c) => c.level === 'danger')).toEqual([]);
    });

    it('refuses what isn’t one', () => {
        expect(() => parseBig(text('BIGX and then some bytes'))).toThrow(/^This isn’t an EA BIG archive/);
        // A path that never ends.
        const open = bigGenerals().slice(0, 30);
        expect(() => parseBig(open)).toThrow(/^This isn’t an EA BIG archive/);
    });
});

/** The installed games' archives: every one read with nothing to say; what's packed unpacks to what the games use. */
const generals = gameDir('generals');
const redAlert3 = gameDir('redAlert3');
describe.skipIf(!generals && !redAlert3)('EA BIG, the real archives', () => {
    const archives = [...(generals ? [generals] : []), ...(redAlert3 ? [join(redAlert3, 'Data')] : [])].flatMap((dir) =>
        readdirSync(dir)
            .filter((n) => /\.big$/i.test(n))
            .map((n) => join(dir, n))
    );

    it('reads every archive, and unpacks Generals’ maps to its map format and Red Alert 3’s string tables to CSF', () => {
        let maps = 0;
        let tables = 0;
        for (const path of archives) {
            const r = parseBig(new Uint8Array(readFileSync(path)));
            expect(r.warnings, path).toEqual([]);
            for (const e of r.entries!) {
                if (e.format !== 'refpack' || !/\.(map|csf)$/i.test(e.name!)) continue;
                const unpacked = parsePacked(e.data, e.name!);
                expect(unpacked.warnings, e.name!).toEqual([]);
                const inner = unpacked.entries![0].data;
                if (/\.csf$/i.test(e.name!)) {
                    expect(csf.parse(inner, { name: e.name!, names: [] }).warnings, e.name!).toEqual([]);
                    tables++;
                } else if (String.fromCharCode(...inner.subarray(0, 4)) === 'CkMp') maps++;
            }
        }
        // Generals' maps start with their chunk table, “CkMp”.
        if (generals) expect(maps).toBeGreaterThan(40);
        if (redAlert3) expect(tables).toBeGreaterThan(5);
    }, 300_000);
});
