import { describe, expect, it } from 'vitest';
import type { Parsed } from '../../core/types';
import { allFields, expectTiled, fieldAt } from '../../testing/fields.test-util';
import { cueSheet, isoRockRidge, rawDisc } from '../../testing/samples';
import cdRaw from '../cd-raw/index';
import { detect } from '../index';
import { wav } from '../westwood/adpcm';
import cue from './index';
import { sniffCue } from './sheet';

const SECTOR = 2352;
const bytes = (s: string) => new TextEncoder().encode(s);
const iso = isoRockRidge({ rockRidge: false, xa: true });
const disc = rawDisc(iso, { xa: true, audio: 8 });
const finder = (files: Record<string, Uint8Array>) => (name: string) =>
    Object.entries(files)
        .filter(([k]) => k.toLowerCase() === name.toLowerCase())
        .map(([source, data]) => ({ source, data }));
const parse = (text: string | Uint8Array, files: Record<string, Uint8Array> = {}) =>
    cue.parse(typeof text === 'string' ? bytes(text) : text, { name: 'disc.cue', names: [], find: finder(files) }) as Parsed;
/** Audio whose every sector is its own number, from 1. */
const numbered = (count: number) => Uint8Array.from({ length: count * SECTOR }, (_, i) => Math.floor(i / SECTOR) + 1);
const values = (r: Parsed) => r.entries!.map((e) => [e.name, (e.data.length - 44) / SECTOR, e.data[44]]);
const sheet = (tracks: string, file = 'FILE "a.bin" BINARY') => `${file}\r\n${tracks}`;

describe('A cue sheet', () => {
    it('takes each track out of the files beside it', () => {
        const r = parse(cueSheet(), { 'DISC-RAW.BIN': disc });
        expect(r.warnings).toEqual([]);
        expect(r.wanted).toBeUndefined();
        expect(r.entries!.map((e) => e.name)).toEqual(['Track 01.iso', '02 A4, near enough.wav', '02 A4, near enough (gap before it).wav']);
        expect(r.entries![0].data).toEqual(iso);
        expect(r.entries![1].data.subarray(44)).toEqual(disc.subarray(27 * SECTOR));
        expect(r.links).toEqual([{ name: 'disc-raw.bin', role: 'Holds the tracks', source: 'DISC-RAW.BIN' }]);
    });

    it('asks for the files it names when they aren’t open', () => {
        const r = parse(cueSheet());
        expect(r.wanted).toBe('Open disc-raw.bin as well, to take the tracks out.');
        expect(r.warnings).toEqual([]);
        expect(r.entries).toBeUndefined();
    });

    it('explains every line, with the commands as terms', () => {
        const data = cueSheet();
        const r = parse(data);
        expectTiled(r.fields, 0, data.length);
        expect(allFields(r.fields).filter((f) => !f.note)).toEqual([]);
        const start = fieldAt(r.fields, 'File “disc-raw.bin”', 'Track 2', 'Track starts');
        expect([start.value, start.term, start.raw]).toEqual(['00:00:27 (sector 27)', 'INDEX', '01 00:00:27']);
    });

    it('ends a track where the gap before the next starts, and gives the sound in a gap on its own', () => {
        const text = sheet('TRACK 01 AUDIO\nINDEX 00 00:00:00\nINDEX 01 00:00:02\nTRACK 02 AUDIO\nINDEX 00 00:00:05\nINDEX 01 00:00:06\n');
        expect(values(parse(text, { 'a.bin': numbered(10) }))).toEqual([
            ['Track 01.wav', 3, 3],
            ['Track 01 (gap before it).wav', 2, 1],
            ['Track 02.wav', 4, 7],
            ['Track 02 (gap before it).wav', 1, 6],
        ]);
        expect(values(parse(text, { 'a.bin': new Uint8Array(10 * SECTOR) })).map(([name]) => name)).toEqual(['Track 01.wav', 'Track 02.wav']);
    });

    it('counts each track’s sectors by its own size, in a file that has several', () => {
        const file = new Uint8Array(4 * 2048 + 3 * SECTOR).fill(9, 4 * 2048);
        const r = parse(sheet('TRACK 01 MODE1/2048\nINDEX 01 00:00:00\nTRACK 02 AUDIO\nINDEX 01 00:00:04\n'), { 'a.bin': file });
        expect(r.entries!.map((e) => [e.name, e.size])).toEqual([
            ['Track 01.bin', 4 * 2048],
            ['Track 02.wav', 44 + 3 * SECTOR],
        ]);
        expect(r.entries![1].data.subarray(44).every((b) => b === 9)).toBe(true);
    });

    it('reads a file for each track, with a gap at the end of the one before', () => {
        const text = 'FILE "1.bin" BINARY\nTRACK 01 AUDIO\nINDEX 01 00:00:00\nTRACK 02 AUDIO\nINDEX 00 00:00:03\nFILE "2.bin" BINARY\nINDEX 01 00:00:00\n';
        const r = parse(text, { '1.bin': numbered(4), '2.bin': numbered(5) });
        expect(r.warnings).toEqual([]);
        expect(values(r)).toEqual([
            ['Track 01.wav', 4, 1],
            ['Track 02.wav', 5, 1],
        ]);
    });

    it('takes tracks out of a WAV, and puts Motorola’s samples in order', () => {
        const sound = numbered(4);
        const wave = wav(new Int16Array(sound.buffer), 44_100, 2);
        const tracks = 'TRACK 01 AUDIO\nINDEX 01 00:00:00\nTRACK 02 AUDIO\nINDEX 01 00:00:01\n';
        expect(values(parse(sheet(tracks, 'FILE a.wav WAVE'), { 'a.wav': wave }))).toEqual([
            ['Track 01.wav', 1, 1],
            ['Track 02.wav', 3, 2],
        ]);
        expect(parse(sheet(tracks, 'FILE a.wav WAVE'), { 'a.wav': wav(new Int16Array(100), 22_050, 2) }).warnings).toEqual([expect.stringMatching(/isn’t a WAV of CD sound/)]);
        const swapped = Uint8Array.from({ length: SECTOR }, (_, i) => i & 1);
        const r = parse(sheet('TRACK 01 AUDIO\nINDEX 01 00:00:00\n', 'FILE a.bin MOTOROLA'), { 'a.bin': swapped });
        expect([...r.entries![0].data.subarray(44, 48)]).toEqual([1, 0, 1, 0]);
    });

    it('reads names with spaces and no quotes, and older programs’ character set', () => {
        const text = 'FILE my disc.bin BINARY\nTRACK 1 AUDIO\nTITLE "Caf?/\\ 1"\nINDEX 1 0:0:0\n';
        const data = Uint8Array.from(text.replace('?', '\u00e9'), (c) => c.charCodeAt(0));
        const r = parse(data, { 'my disc.bin': numbered(1) });
        expect(r.warnings).toEqual([]);
        expect(r.entries!.map((e) => e.name)).toEqual(['01 Café 1.wav']);
    });

    const one = 'TRACK 01 AUDIO\nINDEX 01 00:00:00\n';
    it.each<[string, string, RegExp]>([
        ['a command that isn’t one', `${sheet(one)}EJECT now\n`, /^Line 4 isn’t a cue sheet command: “EJECT now”/],
        ['a type of file', sheet(one, 'FILE "a.bin" ZIP'), /of type “ZIP”/],
        ['a type of track', sheet('TRACK 01 VIDEO\nINDEX 01 00:00:00\n'), /track of type “VIDEO”/],
        ['a track number', sheet(one.replace('01 A', '100 A')), /“100”: a CD’s go from 1 to 99/],
        ['tracks out of order', sheet(`${one}TRACK 03 AUDIO\nINDEX 01 00:00:01\n`), /track 3 after track 1/],
        ['a time', sheet(one.replace('00:00:00', '00:00:75')), /isn’t an index a player can use/],
        ['indexes that go back', sheet(`${one}INDEX 02 00:00:02\nINDEX 03 00:00:01\n`), /index 3 at or before the one ahead of it/],
        ['no index 1', sheet('TRACK 01 AUDIO\nINDEX 00 00:00:00\n'), /Track 1 has no index 1/],
        ['a gap’s length', `${sheet(one)}POSTGAP 2\n`, /gap’s length as “2”/],
        ['a catalog number', `CATALOG 123\n${sheet(one)}`, /catalog number as “123”/],
        ['a track past the end', sheet(one.replace('00:00:00', '10:00:00')), /past the end of “a.bin”/],
        ['a track with no length', sheet(`${one}TRACK 02 AUDIO\nINDEX 01 00:00:00\n`), /Track 1 has no length/],
        ['a folder outside its own', sheet(one, 'FILE "..\\..\\a.bin" BINARY'), /outside its own folder/],
    ])('calls out %s', (_, text, warning) => {
        expect(parse(text, { 'a.bin': numbered(4) }).warnings).toContainEqual(expect.stringMatching(warning));
    });

    it('says when a track isn’t what it’s said to be', () => {
        expect(parse(sheet(one), { 'a.bin': disc }).warnings).toEqual([expect.stringMatching(/said to be audio, but it starts as a data sector/)]);
        expect(parse(sheet(one.replace('AUDIO', 'MODE1/2352')), { 'a.bin': numbered(4) }).warnings).toEqual([expect.stringMatching(/doesn’t start with a sector’s start mark/)]);
    });

    it('warns of a file on another computer', () => {
        expect(parse(sheet(one, 'FILE "\\\\server\\share\\a.bin" BINARY')).alerts).toEqual([expect.stringMatching(/a program that opens this cue sheet would connect to it/)]);
    });

    it('doesn’t copy the same file for each of many tracks', () => {
        const text = Array.from({ length: 150 }, (_, i) => sheet(`TRACK ${i + 1} AUDIO\nINDEX 01 00:00:00\n`)).join('');
        const r = parse(text, { 'a.bin': numbered(4) });
        expect(r.entries!.length).toBe(1);
        expect(r.warnings).toContainEqual(expect.stringMatching(/98 tracks take in bytes that others do/));
        expect(r.warnings).toContainEqual(expect.stringMatching(/150 tracks, more than the 99 a CD can/));
    });

    it('is told from other text by its FILE and TRACK lines', () => {
        expect(detect(cueSheet(), null).id).toBe('cue');
        expect(sniffCue(bytes('Put the file in the drive.\nTrack 1 is data.\n'))).toBe(false);
        expect(() => parse('TITLE "No files"\n')).toThrow(/no FILE line/);
    });
});

describe('A raw CD image with its cue sheet open', () => {
    const raw = (text: string | null, data = disc) => cdRaw.parse(data, { name: 'disc-raw.bin', names: [], find: finder(text === null ? {} : { 'disc-raw.cue': bytes(text) }) }) as Parsed;
    const text = new TextDecoder().decode(cueSheet());

    it('has its audio tracks one by one', () => {
        const more = `${text}TRACK 03 AUDIO\nINDEX 01 00:00:30\n`;
        const r = raw(more);
        expect(r.warnings).toEqual([]);
        expect(r.wanted).toBeUndefined();
        expect(r.fields.map((f) => f.name)).toEqual(['Track 1, sectors 0 to 24', 'Gap before track 2, sectors 25 to 26', 'Track 2, sectors 27 to 29', 'Track 3, sectors 30 to 32']);
        expectTiled(r.fields, 0, disc.length);
        expect(r.entries!.map((e) => e.name)).toEqual(['Track 01.iso', '02 A4, near enough (gap before it).wav', '02 A4, near enough.wav', 'Track 03.wav']);
        expect(r.summary).toContainEqual(['Tracks', 'data (mode 2, CD-ROM XA), 2 of audio']);
        // The same tracks as the cue sheet itself gives.
        const byName = (p: Parsed) => new Map(p.entries!.map((e) => [e.name, e.data]));
        expect(byName(r)).toEqual(byName(parse(more, { 'disc-raw.bin': disc })));
    });

    it('asks for it when there’s audio, and not when there isn’t', () => {
        expect(raw(null).wanted).toBe('Open disc-raw.cue as well, to tell its audio tracks apart.');
        expect(raw(null, rawDisc(iso)).wanted).toBeUndefined();
    });

    it('doesn’t use one that’s for another file, or doesn’t fit', () => {
        expect(raw(text.replace('disc-raw', 'other')).fields.length).toBe(2);
        const r = raw(text.replace('00:00:27', '10:00:00'));
        expect(r.warnings).toEqual([expect.stringMatching(/isn’t used: track 2 doesn’t fit/)]);
        expect(r.fields.map((f) => f.name)).toEqual(['Data, sectors 0 to 24', 'Audio, sectors 25 to 32']);
        expect(raw(text.replace('MODE2/2352', 'AUDIO')).warnings).toEqual([expect.stringMatching(/says track 1 is audio, but sectors 0 to 24 hold data/)]);
    });
});
