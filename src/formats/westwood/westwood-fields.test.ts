import { describe, expect, it } from 'vitest';
import type { Parsed } from '../../core/types';
import { allFields, expectTiled, fieldAt, says } from '../../testing/fields.test-util';
import { adlMusic, samples, xmidiMusic } from '../../testing/samples';
import { FORMATS } from '../index';
import ini from '../ini';
import adl from './adl';
import bink from './bink';
import csf from './csf';
import shp from './shp-td';
import tmp from './tmp';
import vqa from './vqa';
import xmi from './xmi';

/** Westwood's formats with a sample that .chimera makes. */
const WESTWOOD = [
    ...['adl', 'aud', 'blend-table', 'cmp', 'cps', 'dune2-cfg', 'dune2-credits', 'dune2-options', 'emc', 'fnt-ts', 'gray-remap', 'icn-d2', 'icon-map', 'map-td', 'mentat', 'pal'],
    ...['recording-td', 'strings', 'vqp', 'westwood-drv', 'wsa', 'xmi'],
];
const context = (name = 'x') => ({ name, names: [] });
const le16 = (v: number) => [v & 255, (v >> 8) & 255];
const le32 = (v: number) => [...le16(v & 0xffff), ...le16(v >>> 16)];
const text = (s: string) => Array.from(new TextEncoder().encode(s));

describe('The fields of Westwood’s formats', () => {
    it.each(
        samples()
            .filter((s) => WESTWOOD.includes(s.format))
            .map((s) => [s.name, s] as const)
    )('%s: fill it, each with a note', async (name, s) => {
        const parser = await FORMATS.find((f) => f.id === s.format)!.load();
        const r = (await parser.parse(s.data, context(name))) as Parsed;
        expectTiled(r.fields, 0, r.end ?? s.data.length);
        expect(
            allFields(r.fields)
                .filter((f) => !f.note)
                .map((f) => f.name)
        ).toEqual([]);
    });

    it('has a sample of each', () => {
        const made = new Set(samples().map((s) => s.format));
        expect(WESTWOOD.filter((id) => !made.has(id))).toEqual([]);
    });
});

describe('AdLib music’s fields', () => {
    const parse = (data: Uint8Array) => adl.parse(data, context('MUSIC.ADL')) as Parsed;

    it('say what each command’s values do, by the player’s names for them', () => {
        const r = parse(adlMusic());
        const note = fieldAt(r.fields, 'Program 1', 'Note');
        expect(note).toMatchObject({ value: 'F, octave 4, for 16 ticks', length: 2 });
        expect(says(note)).toEqual({ Note: 'F, octave 4', Length: '16 ticks' });
        expect(fieldAt(r.fields, 'Program 1', 'Set the repeat count')).toMatchObject({ term: 'update_setRepeat' });
        // Which programs there are, and the runs of numbers that have none.
        const places = fieldAt(r.fields, 'Program offsets').children!;
        expect(places.map((f) => f.name)).toEqual(['Program 0', 'Program 1', 'Program 2', 'Programs 3 to 249']);
        expect(places[3]).toMatchObject({ value: 'None', length: 247 * 2 });
    });

    it('say what an instrument’s bytes set the chip to', () => {
        // The first instrument: 11 bytes from the YM3812's registers, worked out from its manual.
        const data = adlMusic();
        const at = fieldAt(parse(data).fields, 'Instrument 1').offset;
        data.set([0xa1, 0x2d, 0x0e, 0x01, 0x03, 0x90, 0x04, 0xf2, 0x51, 0x37, 0xf8], at);
        const i = fieldAt(parse(data).fields, 'Instrument 1');
        expect(says(fieldAt(i.children!, 'Modulator character'))).toEqual({ Multiple: '× 1', 'Shorter when higher': 'No', Held: 'Yes', Vibrato: 'No', Tremolo: 'Yes' });
        // The chip has no multiple of 13: it's 12.
        expect(says(fieldAt(i.children!, 'Carrier character')).Multiple).toBe('× 12');
        expect(says(fieldAt(i.children!, 'Feedback and connection'))).toEqual({ 'Joined by': 'The modulator shapes the carrier', Feedback: '7 of 7' });
        expect(says(fieldAt(i.children!, 'Modulator level'))).toEqual({ 'Quietened by': '12 dB', 'Higher notes': '1.5 dB quieter for each octave up' });
        expect(fieldAt(i.children!, 'Modulator attack and decay').value).toBe('Attack 15, decay 2');
        expect(says(fieldAt(i.children!, 'Carrier sustain and release'))).toEqual({ Release: '8 of 15', Sustain: '93 dB quieter' });
    });
});

describe('XMIDI’s fields', () => {
    it('break each event down, with MIDI’s names for its parts', () => {
        const r = xmi.parse(xmidiMusic(), context('MUSIC.XMI')) as Parsed;
        const events = fieldAt(r.fields, 'Sequences (CAT XMID)', 'Sequence 0', 'Events (EVNT)').children!;
        const note = events.find((f) => f.name === 'Note')!;
        expect(note.term).toBe('Note On');
        expect(note.children!.map((f) => f.term)).toEqual(expect.arrayContaining(['Status byte', 'Key number', 'Velocity', 'variable-length quantity']));
        expect(events.find((f) => f.name === 'Tempo')).toMatchObject({ term: 'Set Tempo' });
        expect(events.at(-1)!.name === 'Padding' ? events.at(-2)!.name : events.at(-1)!.name).toBe('End');
        const loop = xmi.parse(xmidiMusic({ loop: [3, 127] }), context('MUSIC.XMI')) as Parsed;
        const controllers = fieldAt(loop.fields, 'Sequences (CAT XMID)', 'Sequence 0', 'Events (EVNT)').children!.filter((f) => f.name === 'Controller');
        expect(controllers.map((f) => f.value)).toEqual(expect.arrayContaining(['For Loop 3, channel 1', 'Next/Break 127, channel 1']));
    });
});

describe('Bink’s fields', () => {
    it('break a frame into each track’s sound, then its video', () => {
        const u32s = (...v: number[]) => v.flatMap(le32);
        // One track and two frames: the first with 6 bytes of sound and 3 of video, the second with no sound.
        const index = 44 + 12;
        const first = index + 12;
        const second = first + 4 + 6 + 4;
        const frames = [...u32s(6), ...u32s(4000), 1, 2, 3, 4, 5, 6, ...u32s(0), 7, 8];
        const data = Uint8Array.from([
            ...text('BIKi'),
            ...u32s(second + 6 - 8, 2, 14, 2, 32, 16, 15, 1, 0x100000, 1),
            ...u32s(4000),
            ...le16(22050),
            ...le16(0x7000),
            ...u32s(5),
            ...u32s(first | 1, second, second + 6),
            ...frames,
        ]);
        const r = bink.parse(data, context('x.bik')) as Parsed;
        expectTiled(r.fields, 0, data.length);
        expect(says(fieldAt(r.fields, 'Header', 'Video options'))).toMatchObject({ Transparency: 'Yes', Grayscale: 'No', Scaling: 'As it is' });
        expect(fieldAt(r.fields, 'Track 0 format', 'Options').value).toBe('Packed with the DCT, Stereo, 16-bit');
        expect(says(fieldAt(r.fields, 'Frame index', 'Frame 0'))).toEqual({ Keyframe: 'Yes', 'Starts at': `Byte ${first}` });
        const [one, two] = [fieldAt(r.fields, 'Frame 0 (keyframe)'), fieldAt(r.fields, 'Frame 1')];
        expect(says(one)).toEqual({ 'Track 0 sound': '6 bytes', Video: '4 bytes' });
        expect(says(fieldAt(one.children!, 'Track 0 sound'))).toEqual({ Size: '6 bytes', 'Unpacked size': '4,000 bytes', 'Packed sound': '2 bytes' });
        expect(says(two)).toEqual({ 'Track 0 sound': 'None in this frame', Video: '2 bytes' });
    });
});

describe('A TD sprite’s fields', () => {
    it('show a frame that others share once, and decode them all', () => {
        // Two frames of 2 × 1, both at the same data: LCW for the two pixels 5 and 6.
        const table = 14 + 4 * 8;
        const lcw = [0x82, 5, 6, 0x80];
        const entry = (at: number) => [...le32(at | 0x80000000), ...le32(0)];
        const data = Uint8Array.from([
            ...le16(2),
            0,
            0,
            0,
            0,
            ...le16(2),
            ...le16(1),
            ...le16(4),
            0,
            0,
            ...entry(table),
            ...entry(table),
            ...le32(table + 4),
            ...le32(0),
            ...le32(0),
            ...le32(0),
            ...lcw,
        ]);
        const r = shp.parse(data, context('x.shp')) as Parsed;
        expect(r.warnings).toEqual([]);
        expectTiled(r.fields, 0, data.length);
        expect(r.preview?.kind === 'images' && r.preview.frames.map((f) => [...f.pixels])).toEqual([
            [5, 6],
            [5, 6],
        ]);
        expect(r.fields.filter((f) => f.offset >= table).map((f) => [f.name, f.length])).toEqual([['Frame 1’s data', 4]]);
        expect(r.fields.at(-1)!.note).toMatch(/Shared by/);
    });
});

describe('An isometric tile’s fields', () => {
    it('name the land as Tiberian Sun numbers it: 9 is water, 15 a cliff', () => {
        const cell = (land: number) => {
            const data = new Uint8Array(20 + 52 + 576);
            const v = new DataView(data.buffer);
            [1, 1, 48, 24, 20].forEach((x, i) => v.setUint32(i * 4, x, true));
            data[20 + 41] = land;
            const r = tmp.parse(data, context('x.tem')) as Parsed;
            return allFields(r.fields).find((f) => f.term === 'LandType')?.value;
        };
        expect(cell(9)).toMatch(/water/i);
        expect(cell(15)).toMatch(/cliff/i);
    });
});

describe('A CSF table’s claims', () => {
    const table = (labels: number, length: number) =>
        Uint8Array.from([...text(' FSC'), ...[3, labels, labels, 0, 0].flatMap(le32), ...text(' LBL'), ...le32(1), ...le32(1), ...text('A'), ...text(' RTS'), ...le32(length), ...le16(~65 & 0xffff)]);
    const warnings = (data: Uint8Array) => (csf.parse(data, context('x.csf')) as Parsed).warnings;

    it('are checked against the file', () => {
        expect(warnings(table(1, 1))).toEqual([]);
        // Four billion characters: read as far as the file goes, and at once.
        expect(warnings(table(1, 0xffffffff))).toEqual(['A string of A says it’s 4,294,967,295 characters, but only 1 are left in the file.'.replace('it’s', "it's")]);
        expect(warnings(table(3, 1))).toEqual(['The header says there are 3 labels, but the file has 1.']);
    });
});

describe('A VQA movie’s fields', () => {
    it('list where each frame starts, and the byte that evens a chunk out', () => {
        const chunk = (id: string, body: number[]) => [...text(id), 0, 0, body.length >> 8, body.length & 255, ...body, ...(body.length & 1 ? [0] : [])];
        const header = new Uint8Array(42);
        const v = new DataView(header.buffer);
        v.setUint16(0, 2, true);
        v.setUint16(4, 2, true);
        v.setUint16(6, 4, true);
        v.setUint16(8, 2, true);
        header.set([4, 2, 15], 10);
        const frame = chunk('VQFR', chunk('CBF0', [1, 2, 3, 4, 5, 6, 7, 8]));
        const odd = chunk('SND0', [1, 2, 3]);
        const from = 12 + 50 + 16 + odd.length;
        const body = [...text('WVQA'), ...chunk('VQHD', [...header]), ...chunk('FINF', [...le32((from >> 1) | 0x40000000), ...le32((from + frame.length) >> 1)]), ...odd, ...frame, ...frame];
        const data = Uint8Array.from([...text('FORM'), 0, 0, 0, body.length, ...body]);
        const r = vqa.parse(data, context('x.vqa')) as Parsed;
        expectTiled(r.fields, 0, data.length);
        const all = allFields(r.fields);
        expect(all.filter((f) => /^Frame \d+$/.test(f.name) && f.length === 4).map((f) => f.value?.match(/\d+/)?.[0])).toEqual([from, from + frame.length].map(String));
        expect(all.find((f) => f.name === 'Padding')).toMatchObject({ length: 1 });
    });

    // Two codebooks, the second from frame 103 (102 in the file).
    it('say which frames bring a new codebook, and mark what doesn’t fit', () => {
        const chunk = (id: string, body: number[]) => [...text(id), 0, 0, body.length >> 8, body.length & 255, ...body, ...(body.length & 1 ? [0] : [])];
        const parse = (cinh: number[], cind: number[]) => {
            const body = [...text('WVQA'), ...chunk('VQHD', Array<number>(42).fill(0)), ...chunk('CINF', [...chunk('CINH', cinh), ...chunk('CIND', cind)])];
            const data = Uint8Array.from([...text('FORM'), 0, 0, 0, body.length, ...body]);
            const { fields, warnings } = vqa.parse(data, context('x.vqa')) as Parsed;
            expectTiled(fields, 0, data.length);
            expect(warnings.filter((w) => w.includes('codebook information'))).toEqual(cinh[0] === 2 ? [] : [expect.stringContaining('says the movie has 9 codebooks, but lists 2')]);
            return fieldAt(fields, 'Codebook information').children!;
        };
        const entries = [0, 0, ...le32(61_000), 102, 0, ...le32(55_188)];
        const good = parse([2, 0, 67, 0, 0, 0, 0, 0], entries);
        expect(says(fieldAt(good, 'Codebook information header'))).toMatchObject({ Codebooks: '2', 'Shortest stretch': '67 frames', 'Not used': '0' });
        expect(fieldAt(good, 'List of codebooks', 'Codebook 2').value).toContain('From frame 103, ');
        expect(fieldAt(good, 'List of codebooks', 'Codebook 2', 'First frame')).toMatchObject({ value: 'Frame 103', raw: '102' });
        expect(fieldAt(good, 'List of codebooks', 'Codebook 2', 'Packed size').raw).toBe('55188');
        expect(allFields(good).filter((f) => !f.note)).toEqual([]);

        const bad = parse([9, 0, 67], [...entries, 9, 9, 9]);
        expect(fieldAt(bad, 'Codebook information header', 'Contents').length).toBe(3);
        expect(fieldAt(bad, 'List of codebooks', 'Left over').length).toBe(3);
    });

    // The one Red Alert movie seen with two palettes has them at frames 0 and 96.
    it('say which frames bring a new palette', () => {
        const chunk = (id: string, body: number[]) => [...text(id), 0, 0, body.length >> 8, body.length & 255, ...body, ...(body.length & 1 ? [0] : [])];
        const parse = (pinh: number[], pind: number[]) => {
            const body = [...text('WVQA'), ...chunk('VQHD', Array<number>(42).fill(0)), ...chunk('PINF', [...chunk('PINH', pinh), ...chunk('PIND', pind)])];
            const data = Uint8Array.from([...text('FORM'), 0, 0, 0, body.length, ...body]);
            const { fields, warnings } = vqa.parse(data, context('x.vqa')) as Parsed;
            expectTiled(fields, 0, data.length);
            return { fields: fieldAt(fields, 'Palette information').children!, warnings: warnings.filter((w) => w.includes('palette information')) };
        };
        const good = parse([2, 0, 0, 0, 0, 0], [0, 0, 96, 0]);
        expect(good.warnings).toEqual([]);
        expect(says(fieldAt(good.fields, 'Palette information header'))).toMatchObject({ Palettes: '2', 'Not used': '0' });
        expect(fieldAt(good.fields, 'List of palettes', 'Palette 2')).toMatchObject({ value: 'From frame 97', raw: '96' });
        expect(allFields(good.fields).filter((f) => !f.note)).toEqual([]);

        const bad = parse([3, 0, 0, 0, 0, 0], [0, 0, 96, 0, 7]);
        expect(bad.warnings).toEqual([expect.stringContaining('says the movie has 3 palettes, but lists 2')]);
        expect(fieldAt(bad.fields, 'List of palettes', 'Left over').length).toBe(1);
    });
});

describe('An INI’s fields', () => {
    const parse = (s: string) => {
        const data = new TextEncoder().encode(s);
        const r = ini.parse(data, context(undefined)) as Parsed;
        expectTiled(r.fields, 0, data.length);
        return r.fields;
    };

    it('name every line: settings, comments, blank lines, and ones that aren’t read', () => {
        const fields = parse('; About\r\n;  this file\r\n\r\nstray=1\r\n[Main] ; the first\r\nA = 1, 2 ; one\nnot a setting\n\n\nB=');
        expect(fields.map((f) => [f.name, f.value])).toEqual([
            ['Comments', 'About this file'],
            ['Blank line', undefined],
            ['Not read', 'stray=1'],
            ['[Main]', '2 entries'],
        ]);
        const main = fields.at(-1)!;
        expect(main.children!.map((f) => [f.name, f.value])).toEqual([
            ['Heading', '[Main]'],
            ['A', '1, 2'],
            ['Not read', 'not a setting'],
            ['Blank lines', '2'],
            ['B', ''],
        ]);
        expect(says(fieldAt(main.children!, 'A'))).toEqual({ Name: 'A', Value: '1, 2', Comment: 'one', 'End of the line': 'LF' });
    });

    it('say what a soldier’s animations are', () => {
        const fields = parse('[E1]\r\nSequence=Rifle\r\nCameo=1,2,3\r\n[Rifle]\r\nWalk=8,6,6\r\nIdle1=56,15,0,W\r\nCrawl=0,0,0\r\nWalkSounds=2 Step\r\n');
        const walk = fieldAt(fields, '[Rifle]', 'Walk');
        expect(walk.note).toBe('Walking.');
        expect(says(fieldAt(walk.children!, 'Value'))).toEqual({ 'First frame': '8 (frame 9 of the sprite)', Frames: '6', 'Step to the next direction': '6' });
        expect(says(fieldAt(fields, '[Rifle]', 'Idle1', 'Value'))).toMatchObject({ 'Step to the next direction': '0 (it looks the same whichever way they face)', 'Faces afterward': 'W (west)' });
        expect(says(fieldAt(fields, '[Rifle]', 'Crawl', 'Value')).Frames).toBe('0 (there’s no such animation)');
        // A sound isn't frames, and other sections' numbers aren't animations.
        expect(fieldAt(fields, '[Rifle]', 'WalkSounds', 'Value').children).toBeUndefined();
        expect(fieldAt(fields, '[E1]', 'Cameo', 'Value').children).toBeUndefined();
    });

    it('say what a Dune II mission’s lists mean', () => {
        const fields = parse('[BASIC]\r\nLosePicture=LOSTBILD.WSA\r\nTacticalPos=3038\r\n[MAP]\r\nSeed=268\r\n[UNITS]\r\nID032=Harkonnen,Tank,128,1282,64,Ambush\r\n');
        const unit = fieldAt(fields, '[UNITS]', 'ID032');
        expect(unit.note).toBe('One unit.');
        expect(says(fieldAt(unit.children!, 'Value'))).toEqual({
            House: 'Harkonnen',
            Type: 'Tank',
            Health: '128 (50%)',
            Place: '1282 (2 across, 20 down)',
            Facing: '64 (east)',
            Order: 'Ambush',
        });
        // The same words in another program's INI mean nothing special.
        expect(fieldAt(parse('[UNITS]\nID032=Harkonnen,Tank\n'), '[UNITS]', 'ID032', 'Value').children).toBeUndefined();
    });
});
