import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DocumentPreview, Field, Parsed, Preview } from '../../core/types';
import { gameDir } from '../../testing/game-data';
import { helpBtree, helpDrawing, helpFile, helpString, winHelp, winHelp30 } from '../../testing/samples';
import { detect } from '../index';
import { inspect } from '../inspect';
import { contextHash } from './document';
import winhelp from './index';
import { unpackHelp, unpackRuns } from './lz77';

const parse = (data: Uint8Array) => winhelp.parse(data, { name: 'help.hlp', names: [] }) as Parsed;
const enc = new TextEncoder();
const summary = (r: Parsed) => Object.fromEntries(r.summary);
const TOPICS = '■ Welcome\r\n\r\nChimera’s sample help, in bold.\r\nName\tValue\r\nSee the second topic.\r\n[picture 0]\r\n\r\n\r\n■ Second topic\r\n\r\nLeft\tRight';

/** Where an internal file's bytes start in the sample, from its directory entry (the directory is last). */
const fileAt = (data: Uint8Array, name: string) => {
    const want = [...enc.encode(name), 0];
    for (let i = data.length - want.length; i >= 0; i--) if (want.every((v, k) => data[i + k] === v)) return new DataView(data.buffer).getUint32(i + want.length, true) + 9;
    throw new Error(`no ${name}`);
};
/** Where the directory names a file, to rename it. */
const nameAt = (data: Uint8Array, name: string) => {
    const want = [...enc.encode(name), 0];
    for (let i = data.length - want.length; i >= 0; i--) if (want.every((v, k) => data[i + k] === v)) return i;
    throw new Error(`no ${name}`);
};
/** The topic records, unpacked: the sample's LZ77 keeps every byte, after a flag byte before each 8. */
const topicByte = (data: Uint8Array, i: number) => fileAt(data, '|TOPIC') + 12 + 1 + i + Math.floor(i / 8);
const topicStream = (data: Uint8Array) => {
    const at = fileAt(data, '|TOPIC') + 12;
    const out: number[] = [];
    for (let i = at; i < data.length && out.length < 600; i++) if ((i - at) % 9) out.push(data[i]);
    return out;
};
const edited = (change: (v: DataView, d: Uint8Array) => void, data = winHelp()) => {
    change(new DataView(data.buffer), data);
    return data;
};
const warningsOf = (change: (v: DataView, d: Uint8Array) => void, data?: Uint8Array) => parse(edited(change, data)).warnings;
const itemsOf = (p: Preview | undefined) => (p?.kind === 'stack' ? p.items : []);
const documentOf = (r: Parsed) => {
    const p = itemsOf(r.preview).find((i) => i.title.startsWith('Topics'))?.preview;
    if (p?.kind !== 'document') throw new Error('no topics laid out');
    return p;
};
/** Every hotspot in a document's text: what it says, and where it leads. */
const linksOf = (doc: DocumentPreview) =>
    doc.pages.flatMap((page) =>
        [...page.fixed, ...page.body]
            .flatMap((b) => (b.kind === 'table' ? b.rows.flat(2) : [b]))
            .flatMap((p) => (p.kind === 'paragraph' ? p.runs : []))
            .flatMap((r) => (r.kind === 'text' && r.link ? [{ text: r.text, ...r.link }] : []))
    );

const u16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];
const u32 = (v: number) => [...u16(v & 0xffff), ...u16(v >>> 16)];
/** The field at a path of names, from the file's internal file down. */
const at = (r: Parsed, ...path: string[]): Field => {
    let list = r.fields;
    let hit: Field | undefined;
    for (const name of path) {
        hit = list.find((f) => f.name === name);
        if (!hit) throw new Error(`no ${name} among ${list.map((f) => f.name).join(', ')}`);
        list = hit.children ?? [];
    }
    return hit!;
};
/** Every field with this term, wherever it is. */
const withTerm = (fields: Field[], term: string): Field[] => fields.flatMap((f) => [...(f.term === term ? [f] : []), ...withTerm(f.children ?? [], term)]);
/** Where a field's parts leave bytes out, go over each other or run past it; flags, which share their bytes, aside. */
const untiled = (fields: Field[], from: number, to: number, path = ''): string[] => {
    const wrong: string[] = [];
    let place = from;
    for (const f of fields) {
        if (f.offset !== place) wrong.push(`${path}/${f.name} at ${f.offset}, not ${place}`);
        place = f.offset + f.length;
        const flags = f.children?.every((c) => c.offset === f.offset && c.length === f.length);
        if (f.children?.length && !flags) wrong.push(...untiled(f.children, f.offset, place, `${path}/${f.name}`));
    }
    if (place !== to) wrong.push(`${path} ends at ${place}, not ${to}`);
    return wrong;
};

describe('Windows Help files', () => {
    for (const hall of [false, true])
        it(`reads ${hall ? 'Windows 95’s, Hall-compressed' : 'Windows 3.1’s, phrase-compressed'}: its topics, index, window, picture, every byte marked`, async () => {
            const data = winHelp({ hall });
            expect(detect(data, 'help.hlp').id).toBe('winhelp');
            expect(detect(data, null).id).toBe('winhelp');
            const inspected = await inspect(data, { name: 'help.hlp', names: [] });
            expect(inspected.checks).toEqual([]);
            const r = inspected.parsed;
            expect(r.warnings).toEqual([]);
            expect(r.title).toBe(`Windows Help file (${hall ? 'Windows 95, HCW 4.0' : 'Windows 3.1, HC31'})`);
            expect(summary(r)).toMatchObject({
                Title: 'Chimera Sample Help',
                Copyright: 'Chimera, 1997',
                Made: '1997-01-01 00:00:00 UTC',
                Topics: '2, opening at “Welcome”',
                Index: '2 keywords',
                Pictures: '1',
                Compression: `${hall ? 'Hall' : 'phrases'} (3 phrases), LZ77`,
                Windows: 'main',
                'Macros on opening': 'BrowseButtons()',
                'Context names': '2 (as hashes), 1 map number',
            });
            expect(r.fields.reduce((n, f) => n + f.length, 0)).toBe(data.length);
            const text = r.entries!.find((e) => e.label === 'help-topics.txt')!;
            expect(new TextDecoder().decode(text.data)).toBe(TOPICS);
            const index = itemsOf(r.preview).find((i) => i.title.startsWith('Index'))!.preview;
            expect(index.kind === 'table' && index.rows.map((row) => [row.cells.keyword, row.cells.topics])).toEqual([
                ['chimera', 'Welcome, Second topic'],
                ['table', 'Second topic'],
            ]);
            // bm0: 1 bit a pixel, its rows bottom first: F0 at the bottom, 0F at the top.
            const picture = itemsOf(r.preview).find((i) => i.title.startsWith('bm0'))!;
            expect(picture.title).toBe('bm0: 8 × 2, 2 colors, 1 hotspot');
            const p = picture.preview;
            if (p.kind !== 'picture') throw new Error('not a picture');
            const shade = (x: number, y: number) => p.rgba[(y * 8 + x) * 4];
            expect([0, 3, 4, 7].map((x) => shade(x, 0))).toEqual([0, 0, 255, 255]);
            expect([0, 3, 4, 7].map((x) => shade(x, 1))).toEqual([255, 255, 0, 0]);
            expect(r.entries!.map((e) => e.label)).toEqual(expect.arrayContaining(['help-bm0.bmp', 'SYSTEM.bin', 'TOPIC.bin', 'FONT.bin']));
        });

    it('lays its topics out as WinHelp did: fonts, paragraphs, hotspots, pictures, tables, the non-scrolling band', () => {
        const doc = documentOf(parse(winHelp()));
        expect([doc.title, doc.start, doc.pages.map((p) => p.title)]).toEqual(['Chimera Sample Help', 0, ['Welcome', 'Second topic']]);
        // |FONT's two fonts, and the second again as a jump shows it: green and underlined.
        expect(doc.styles).toMatchObject([
            { face: 'MS Sans Serif', family: 'sans-serif', size: 10, bold: false, color: undefined },
            { face: 'Arial', size: 12, bold: true, color: '#008000' },
            { face: 'Arial', size: 12, bold: true, color: '#008000', underline: 'single' },
        ]);
        const toSecond = { page: 1, popup: false, about: 'Opens “Second topic”' };
        const [first, second] = doc.pages;
        expect(first.fixed).toEqual([]);
        expect(first.body).toEqual([
            {
                kind: 'paragraph',
                spaceBefore: 2.5,
                runs: [
                    { kind: 'text', text: 'Chimera’s sample help, ', style: 0 },
                    { kind: 'text', text: 'in bold.', style: 1 },
                ],
            },
            {
                kind: 'paragraph',
                spaceBefore: 2.5,
                runs: [
                    { kind: 'text', text: 'Name', style: 1 },
                    { kind: 'tab' },
                    { kind: 'text', text: 'Value', style: 1 },
                    { kind: 'break' },
                    { kind: 'text', text: 'See ', style: 1 },
                    { kind: 'text', text: 'the second topic', style: 2, link: toSecond },
                    { kind: 'text', text: '.', style: 1 },
                ],
            },
            { kind: 'paragraph', spaceBefore: 2.5, runs: [{ kind: 'picture', picture: 0, place: 'inline' }] },
        ]);
        // The picture's hotspot leads where the text's jump does: by its context name's hash.
        expect(doc.pictures[0]).toMatchObject({ width: 8, height: 2, hotspots: [{ x: 0, y: 0, width: 8, height: 2, link: toSecond }] });
        // The second topic is all in its non-scrolling band: a table of two 2-inch columns.
        const paragraph = (text: string) => ({ kind: 'paragraph', runs: [{ kind: 'text', text, style: 1 }] });
        expect(second.body).toEqual([]);
        expect(second.fixed).toEqual([
            {
                kind: 'table',
                relative: false,
                columns: [
                    { width: 144, gap: 0 },
                    { width: 144, gap: 5.5 },
                ],
                rows: [[[paragraph('Left')], [paragraph('Right')]]],
            },
        ]);
    });

    it('hashes context names as WinHelp does', () => {
        // The sample's, which helpdeco names; and names helpdeco gave to hashes in Microsoft's PSS help (psspos.hlp).
        expect(contextHash('second')).toBe(0x370e6d04);
        expect(contextHash('SECOND')).toBe(0x370e6d04);
        expect(contextHash('136HWYD')).toBe(0x94691a2e);
        expect(contextHash('O_L5IY')).toBe(0x126a972f);
        expect(contextHash('')).toBe(1);
    });

    it('reads its fonts, and says what’s wrong with them', () => {
        const r = parse(winHelp());
        const font = r.fields.find((f) => f.name === '|FONT')!;
        const fonts = font.children!.find((f) => f.name === 'Fonts')!;
        expect(fonts.children!.map((f) => f.value)).toEqual(['MS Sans Serif, 10 points', 'Arial, 12 points, bold, #008000']);
        expect(fonts.children![0].children!.map((f) => [f.name, f.value])).toEqual([
            ['Attributes', 'None'],
            ['Size', '10 points'],
            ['Family', 'swiss (sans serif)'],
            ['Face', 'MS Sans Serif'],
            ['Color', 'the window’s own'],
            ['Background', 'the window’s own'],
        ]);
        const place = (d: Uint8Array) => fileAt(d, '|FONT');
        expect(warningsOf((v, d) => v.setUint32(place(d) - 5, 4, true))).toEqual(['Its |FONT file is too short for its header.']);
        expect(warningsOf((v, d) => v.setUint16(place(d) + 2, 50, true))).toEqual(['Its |FONT file says it has 50 fonts, more than fit in it: those past its end aren’t read.']);
        expect(warningsOf((v, d) => v.setUint16(place(d) + 6, 2000, true))).toEqual([
            'Its |FONT file’s 2 face names don’t fit where it says they are.',
            'Its |FONT file says it has 2 fonts, more than fit in it: those past its end aren’t read.',
        ]);
        expect(warningsOf((v, d) => v.setUint16(place(d) + 48 + 11 + 3, 7, true))).toEqual(['Font 1 of its |FONT file names face 7, which it doesn’t have.']);
    });

    it('opens its pictures on their own, with their hotspots', async () => {
        const bm0 = parse(winHelp()).entries!.find((e) => e.label === 'bm0.bin')!;
        const r = await inspect(bm0.data, { name: null, names: [] });
        expect([r.format.id, r.parsed.warnings, r.checks]).toEqual(['shg', [], []]);
        const hotspots = itemsOf(r.parsed.preview).find((i) => i.title === 'Hotspots')!.preview;
        expect(hotspots.kind === 'table' && hotspots.rows.map((row) => row.cells)).toEqual([{ kind: 'jump', name: 'arrow', target: 'second', place: '0, 0, 8 × 2' }]);
    });

    it('draws metafiles, on their own and in topics, at the size their mapping mode gives', async () => {
        const drawing = helpDrawing();
        const r = await inspect(drawing, { name: 'drawing.shg', names: [] });
        expect([r.format.id, r.parsed.warnings, r.checks]).toEqual(['shg', [], []]);
        expect(itemsOf(r.parsed.preview)[0].preview).toMatchObject({ kind: 'drawing' });
        // In a topic instead of bm0: 7,620 × 5,080 hundredths of a millimeter is 3 inches by 2, at 96 pixels per inch.
        const inTopic = (data: Uint8Array) => documentOf(parse(winHelp({ picture: Array.from(data) })));
        const [picture] = inTopic(drawing).pictures;
        expect([Math.round(picture.width), Math.round(picture.height), !!picture.drawing]).toEqual([288, 192, true]);
        const [spot] = picture.hotspots;
        expect([spot.x, spot.y, spot.width, spot.height].map(Math.round)).toEqual([216, 16, 48, 48]);
        // In twips (mode 6), 1,440 to an inch.
        const twips = drawing.slice();
        twips[10] = 6 << 1;
        expect(Math.round(inTopic(twips).pictures[0].width)).toBe(508);
        // One that isn't a metafile at all.
        const broken = drawing.slice();
        broken.fill(0xff, 40, 60);
        expect(parse(winHelp({ picture: Array.from(broken) })).warnings).toEqual(['bm0 is a metafile that can’t be drawn, or draws nothing.']);
    });

    it('shows text in a symbol font as the characters it draws', () => {
        const r = parse(edited((_v, d) => d.set(enc.encode('Symbol'), fileAt(d, '|FONT') + 28)));
        expect(JSON.stringify(documentOf(r))).toContain('"ιν βολδ."');
        expect(new TextDecoder().decode(r.entries!.find((e) => e.label === 'help-topics.txt')!.data)).toContain('ιν βολδ.');
    });

    it('unpacks LZ77 as the description has it, and runs', () => {
        // "a", "b", then 6 bytes from 2 back: they overlap what they make.
        expect(new TextDecoder().decode(unpackHelp(Uint8Array.of(0b100, 0x61, 0x62, 0x01, 0x30), 100).data)).toBe('abababab');
        // A copy from before the start is said, and comes out as 0.
        const before = unpackHelp(Uint8Array.of(0b1, 0x05, 0x00), 100);
        expect([[...before.data], before.beforeStart]).toEqual([[0, 0, 0], true]);
        // Two bytes as they are, then 3 of the next.
        expect([...unpackRuns(Uint8Array.of(0x82, 1, 2, 3, 9), 100)]).toEqual([1, 2, 9, 9, 9]);
    });

    it('takes RoboHELP’s stamp after the file quietly, and says who it was registered to', async () => {
        const help = winHelp();
        const invert = (s: string) => [...s].map((c) => c.charCodeAt(0) ^ 0xff);
        const stamp = [0x2e, 0xa7, 0, 0, ...invert('Authorized User')];
        stamp.push(...new Array(36 - stamp.length).fill(0xff), ...invert('RoboHELP'));
        stamp.push(...new Array(68 - stamp.length).fill(0xff), 0x2e, 0xa7, 0, 0);
        const data = Uint8Array.from([...help, ...stamp]);
        const r = await inspect(data, { name: 'help.hlp', names: [] });
        expect([r.parsed.warnings, r.checks]).toEqual([[], []]);
        expect(summary(r.parsed).Made).toBe('1997-01-01 00:00:00 UTC, with RoboHELP (registered to “Authorized User”)');
        // Without "RoboHELP" in it, it's 72 bytes the header doesn't count.
        data[help.length + 36] ^= 1;
        expect(parse(data).warnings).toEqual([`It says it’s ${help.length.toLocaleString('en-US')} bytes, less than the file’s ${data.length.toLocaleString('en-US')} bytes.`]);
    });

    it('says what’s wrong with its file system', () => {
        const size = winHelp().length;
        expect(warningsOf((v) => v.setUint32(12, size + 100, true))).toEqual([
            `It says it’s ${(size + 100).toLocaleString('en-US')} bytes, but the file is ${size.toLocaleString('en-US')} bytes: it’s been cut short.`,
        ]);
        expect(warningsOf((v, d) => v.setUint32(nameAt(d, '|KWDATA') + 8, 0x7fffff, true))).toEqual(['Its directory says |KWDATA is at 8,388,607, outside the file.']);
        expect(warningsOf((v, d) => v.setUint32(fileAt(d, '|CTXOMAP') - 5, 400, true))).toEqual(['|CTXOMAP is said to use 400 bytes, more than the 19 bytes it has.']);
        expect(warningsOf((v, d) => v.setUint16(fileAt(d, '|TTLBTREE'), 0x1234, true))).toEqual(['|TTLBTREE isn’t a B+ tree: it doesn’t start with 0x293B.']);
        expect(warningsOf((v, d) => v.setUint16(fileAt(d, '|CONTEXT') + 30, 50, true))).toEqual(['|CONTEXT’s pages run past the end of the file it’s in.']);
        expect(warningsOf((v, d) => v.setUint32(fileAt(d, '|KWBTREE') + 34, 5, true))).toEqual(['|KWBTREE’s header says it has 5 entries, but its leaves hold 2.']);
        expect(warningsOf((v, d) => v.setInt16(fileAt(d, '|CONTEXT') + 38 + 6, 0, true))).toEqual(['|CONTEXT’s leaf pages lead to one already read: what’s past it isn’t read.']);
        expect(warningsOf((v, d) => v.setInt16(fileAt(d, '|CONTEXT') + 38 + 2, 200, true))).toEqual([
            'An entry of |CONTEXT runs past the end of its page.',
            '|CONTEXT’s header says it has 2 entries, but its leaves hold 127.',
        ]);
        expect(warningsOf((v, d) => v.setUint16(fileAt(d, '|CONTEXT') + 32, 2, true))).toEqual(['|CONTEXT’s index pages lead to a page it doesn’t have (-1).']);
    });

    it('says what’s wrong with |SYSTEM and the phrases', () => {
        expect(warningsOf((v, d) => v.setUint16(fileAt(d, '|SYSTEM'), 0x1234, true))).toEqual(['Its |SYSTEM file doesn’t start with 0x036C, as one does.']);
        expect(warningsOf((v, d) => v.setUint16(fileAt(d, '|SYSTEM') + 14, 5000, true))).toEqual(['A record of its |SYSTEM file (type 1) runs past the file’s end.']);
        expect(warningsOf((v, d) => v.setUint32(fileAt(d, '|Phrases') + 4, 99, true))).toEqual(['Its phrases unpack to 17 bytes, not the 99 bytes it says.']);
        expect(warningsOf((v, d) => v.setUint16(fileAt(d, '|Phrases') + 10, 0x7fff, true))).toEqual(['2 of its phrases are said to be outside the phrase text.']);
        expect(warningsOf((v, d) => v.setUint16(fileAt(d, '|Phrases'), 1, true))).toEqual(['Its topics use phrases its phrase table doesn’t have, 2 times: they’re left out.']);
        expect(warningsOf((_v, d) => (d[nameAt(d, '|Phrases') + 7] = 0x7a))).toEqual(['1 of its topic records is phrase-compressed, but it has no phrase table: its text can’t be read.']);
        const hall = winHelp({ hall: true });
        expect(warningsOf((v, d) => v.setUint32(fileAt(d, '|PhrIndex') + 4, 1000, true), hall)).toEqual(
            expect.arrayContaining([expect.stringMatching(/^Its phrase lengths run out after \d+ of the 1000 phrases\.$/)])
        );
    });

    it('says what’s wrong with its topics', () => {
        const stream = topicStream(winHelp());
        const tab = stream.findIndex((v, i) => v === 0x82 && stream[i + 1] === 0x83 && stream[i + 2] === 0x81) + 1;
        expect(warningsOf((_v, d) => (d[topicByte(d, tab)] = 0x99))).toEqual(['1 code or record in its topics is of a kind this reader doesn’t know: it was skipped.']);
        expect(warningsOf((_v, d) => (d[topicByte(d, 16)] = 0xff))).toEqual([
            'A record of its topics at 0xc gives sizes that don’t fit together (67 in all, 255 in its first part): the topics after it aren’t read.',
        ]);
        expect(warningsOf((_v, d) => (d[topicByte(d, 1)] = 0xff))).toContain('A record of its topics runs past the end of the topic file: it’s been cut short.');
        // A record that says it's nearly 2 GB: said, and nothing that size made.
        expect(warningsOf((_v, d) => [0xff, 0xff, 0xff, 0x7f].forEach((v, k) => (d[topicByte(d, k)] = v)))).toContain(
            'A record of its topics runs past the end of the topic file: it’s been cut short.'
        );
        // The first block's LZ77 starting with a copy: from before its start.
        expect(warningsOf((_v, d) => (d[fileAt(d, '|TOPIC') + 12] = 1))).toContain('Some of its topic blocks reach back before their start as they unpack: what they copy isn’t there.');
        expect(warningsOf((_v, d) => (d[nameAt(d, '|SYSTEM') + 1] = 0x73))).toContain('It has topics but no |SYSTEM file to say how they’re packed: they aren’t read.');
        // The second topic's title said to be somewhere else.
        expect(warningsOf((v, d) => v.setUint32(fileAt(d, '|TTLBTREE') + 38 + 8 + 4 + 8, 0x77, true))).toEqual(['1 title in its title index points where no topic starts.']);
    });

    it('says what’s wrong with its pictures', () => {
        const place = (d: Uint8Array) => fileAt(d, '|bm0');
        expect(warningsOf((_v, d) => (d[place(d)] = 0))).toEqual(['bm0 isn’t a picture: it doesn’t start with "lP" or "lp".']);
        expect(warningsOf((v, d) => v.setUint16(place(d) + 2, 200, true))).toEqual(['bm0 says it has 200 pictures, more than fit in it.']);
        expect(warningsOf((_v, d) => (d[place(d) + 8] = 7))).toEqual(['bm0 is of kind 7, packed by method 1, which Windows Help doesn’t have.']);
        expect(warningsOf((_v, d) => (d[place(d) + 15] = 6))).toEqual(['bm0 says it’s 8 × 2 at 3 bits a pixel, which can’t be drawn.']);
        expect(warningsOf((v, d) => (v.setUint16(place(d) + 16, 0xfffe, true), v.setUint16(place(d) + 18, 0xfffe, true)))).toEqual(['bm0 says it’s 32,767 × 32,767: more than is drawn here.']);
        expect(warningsOf((v, d) => v.setUint16(place(d) + 24, 4, true))).toEqual(['bm0 unpacks to 1 byte, short of the 8 bytes its pixels take: the rest is drawn black.']);
        expect(warningsOf((v, d) => v.setUint16(place(d) + 24, 30000, true))).toContain('bm0’s data runs past the end of what holds it.');
        const hotspots = (d: Uint8Array) => place(d) + new DataView(d.buffer).getUint32(place(d) + 32, true) + 8;
        expect(warningsOf((v, d) => v.setUint16(hotspots(d) + 1, 50, true))).toEqual(['bm0’s hotspots run past the end of where they are.']);
        // Its picture renamed bm7: the topic that shows bm0 shows one it doesn't have.
        expect(warningsOf((_v, d) => (d[nameAt(d, '|bm0') + 3] = 0x37))).toEqual(['Its topics show a picture it doesn’t have.']);
    });

    it('marks every byte once at every level, a record’s parts on the packed bytes they came from', () => {
        for (const data of [winHelp(), winHelp({ hall: true }), winHelp30()]) expect(untiled(parse(data).fields, 0, data.length)).toEqual([]);
        // The first record's size, 4 bytes, takes the 5 the LZ77 has for it: its flag byte first.
        const data = winHelp();
        const records = at(parse(data), '|TOPIC', 'Block 1', 'Topic records').children!;
        expect(records.map((f) => [f.name, f.value])).toEqual([
            ['Topic', 'Welcome'],
            ['Text', 'Chimera’s sample help, in bold. Name Value See the second topic. [picture 0]'],
            ['Topic', 'Second topic'],
            ['Table row', 'Left Right'],
            ['End of the topics', 'the last record'],
        ]);
        expect(records[0].children![0]).toMatchObject({ name: 'Size', term: 'BlockSize', offset: fileAt(data, '|TOPIC') + 12, length: 5, raw: '67', facts: [['Unpacked', '4 bytes']] });
    });

    it('names each value as the spec does, and the topic whatever leads to one leads to', () => {
        const r = parse(winHelp());
        expect(at(r, 'Header').children!.map((f) => f.term)).toEqual(['Magic', 'DirectoryStart', 'FirstFreeBlock', 'EntireFileSize']);
        expect(
            at(r, '|KWDATA')
                .children!.slice(1)
                .map((f) => [f.name, f.term, f.value])
        ).toEqual([
            ['For chimera', 'KeywordTopicOffset', '0x00000000: Welcome'],
            ['For chimera', 'KeywordTopicOffset', '0x00000046: Second topic'],
            ['For table', 'KeywordTopicOffset', '0x00000046: Second topic'],
        ]);
        expect(at(r, '|CTXOMAP', 'Number 100', 'Topic').value).toBe('0x00000000: Welcome');
        expect(at(r, '|CONTEXT', 'Page 0: leaf', '0x370E6D04', 'Topic').value).toBe('0x00000046: Second topic');
        // The jump in the text, and the picture's hotspot: each a hash |CONTEXT has.
        const jump = withTerm(r.fields, '0xE3')[0];
        expect([jump.name, jump.children!.at(-1)!.value]).toEqual(['Jump', '0x370E6D04: Second topic']);
        expect(at(r, '|SYSTEM', 'Contents topic', 'Opens at').value).toBe('0x00000000: Welcome');
    });

    it('reads Windows 3.0’s: topics by number, records by how far apart they are, a picture named without “|”', async () => {
        const data = winHelp30();
        const { format, parsed: r, checks } = await inspect(data, { name: 'help.hlp', names: [] });
        expect([format.id, r.warnings, checks]).toEqual(['winhelp', [], []]);
        expect(r.title).toBe('Windows Help file (Windows 3.0, HC30)');
        expect(summary(r)).toMatchObject({ Title: 'Chimera 3.0 Help', Topics: '2, opening at “Welcome”', Index: '1 keyword', Pictures: '1' });
        const doc = documentOf(r);
        expect(linksOf(doc)).toEqual([
            { text: 'this', page: 1, popup: true, about: 'Pops up “Second topic”' },
            { text: 'the second topic', page: 1, popup: false, about: 'Opens “Second topic”' },
        ]);
        expect(doc.pictures).toMatchObject([{ width: 8, height: 2 }]);
        expect(new TextDecoder().decode(r.entries!.find((e) => e.label === 'help-topics.txt')!.data)).toBe(
            '■ Welcome\r\n\r\nChimera sample help, in bold.\r\nSee this or the second topic.\r\n[picture 0]\r\n\r\n\r\n■ Second topic\r\n\r\nThe second.'
        );
        expect(at(r, '|TOMAP', 'Contents topic').value).toBe('0x0000000C: Welcome');
        expect(at(r, '|TOMAP', 'Topic number 17').value).toBe('0x000000AA: Second topic');
        expect(at(r, '|TOPIC', 'Block 1', 'Topic records', 'Topic', 'Topic header', 'Topic after').value).toBe('17: Second topic');
        // Its title index pointing elsewhere is still said.
        const change = edited((v, d) => v.setUint32(fileAt(d, '|TTLBTREE') + 38 + 8 + 4 + 8, 0x77, true), winHelp30());
        expect(parse(change).warnings).toEqual(['1 title in its title index points where no topic starts.']);
    });

    it('reads the language from the last of its record’s five numbers', () => {
        // The macro's record as an LCID one: 16 bytes, the fifth number German.
        const r = parse(
            edited((v, d) => {
                const macro = at(parse(d), '|SYSTEM', 'Macro run on opening').offset;
                v.setUint16(macro, 9, true);
                d.fill(0, macro + 4, macro + 20);
                v.setUint16(macro + 12, 0x0407, true);
            })
        );
        const language = withTerm(r.fields, 'LCID[4]');
        expect(language.map((f) => [f.name, f.value, f.raw])).toEqual([['Language', expect.stringContaining('German'), '1031']]);
    });

    it('reads WinHelp’s own index (.gid), whose keywords have their topics with them', () => {
        const r = parse(
            helpFile([
                ['|KWBTREE', helpBtree('F!', [[...helpString('chimera'), ...u32(16), ...u32(1), ...u32(0x10), ...u32(2), ...u32(0x20)]])],
                ['|WinPos', helpBtree('a', [])],
                ['|CntText', helpBtree('Lz', [[...u32(5), ...helpString('Contents')]])],
                ['|Pete', [1, 2, 3]],
            ])
        );
        expect(r.warnings).toEqual([]);
        const word = at(r, '|KWBTREE', 'Page 0: leaf', 'chimera');
        expect(word.value).toBe('2 topics');
        expect(word.children!.map((f) => [f.name, f.children?.map((c) => c.raw)])).toEqual([
            ['Keyword', undefined],
            ['Size', undefined],
            ['Topic 1', ['1', '0x00000010']],
            ['Topic 2', ['2', '0x00000020']],
        ]);
        expect(at(r, '|CntText', 'Page 0: leaf', '0x00000005', 'Text').value).toBe('Contents');
        expect(at(r, '|Pete').value).toBe('An internal file this reader doesn’t know');
        const list = r.preview;
        expect(list?.kind === 'table' && list.rows.map((row) => row.cells)).toEqual([{ keyword: 'chimera', topics: '2' }]);
    });

    it('reads an annotation file: which topics have one, and the notes', () => {
        const r = parse(
            helpFile([
                ['@VERSION', [0x08, 0x62, 0x6d, 0x66, 0x01, 0x00]],
                ['@LINK', [...u16(1), ...u32(12345), ...u32(0), ...u32(0)]],
                ['12345!0', [...helpString('Look here').slice(0, -1)]],
            ])
        );
        expect(r.warnings).toEqual([]);
        expect(at(r, '@VERSION', 'Version').value).toBe('08 62 6D 66 01 00');
        expect(at(r, '@LINK', 'Annotation 1').value).toBe('its text is in 12345!0');
        expect(at(r, '12345!0').value).toBe('An annotation’s text');
        expect(new TextDecoder().decode(r.entries!.find((e) => e.label === '12345!0.bin')!.data)).toBe('Look here');
    });

    it('reads keywords that run macros, windows for topics, and MediaView’s catalog, groups and character tables', () => {
        const r = parse(
            helpFile([
                ['|KWBTREE', helpBtree('F24', [[...helpString('run'), ...u16(1), ...u32(0)]])],
                ['|KWDATA', u32(0xffffffff)],
                ['|Rose', helpBtree('Lzz', [[...u32(7), ...helpString('ExecFile(calc.exe)'), ...helpString('Calculator')]])],
                ['|VIOLA', helpBtree('L4', [[...u32(0x8000), ...u32(1)]])],
                ['|CF0', [...helpString('BrowseButtons()'), ...helpString('CS()')]],
                ['|CATALOG', [...u16(0x1111), ...u16(8), ...u16(4), ...u32(2), ...new Array(30).fill(0), ...u32(0), ...u32(4)]],
                ['one.grp', [...u32(0x000a3333), ...u32(1), ...u32(3), ...u32(0), ...u32(2), ...u32(4), ...u32(2), ...new Array(12).fill(0), 0b1001]],
                ['one.tbl', [...u16(0x5555), ...u16(9), ...u32(0), ...u16(1), ...u16(0), ...u16(0), ...new Array(26).fill(0), ...u16(1), ...u16(65), 65, 65, 65, 65, ...u16(0)]],
            ])
        );
        expect(r.warnings).toEqual([]);
        expect(at(r, '|KWDATA', 'For run').value).toBe('a macro, in |Rose');
        expect(at(r, '|Rose', 'Page 0: leaf', 'Calculator', 'Macro').value).toBe('ExecFile(calc.exe)');
        expect(at(r, '|VIOLA', 'Page 0: leaf', '0x00008000', 'Window').value).toBe('window 1');
        expect(
            at(r, '|CF0')
                .children!.slice(1)
                .map((f) => f.value)
        ).toEqual(['BrowseButtons()', 'CS()']);
        expect(at(r, '|CATALOG', 'Topic 1').raw).toBe('4');
        expect(at(r, 'one.grp', 'Kind').value).toBe('2: the topics whose bit is set');
        expect(at(r, 'one.tbl', 'Character 0', 'Sorts at').value).toBe('65');
        // A group's 0x000A3333 isn't enough without the name: baggage can start with anything.
        const other = parse(helpFile([['one.bin', [...u32(0x000a3333), ...new Array(40).fill(1)]]]));
        expect(at(other, 'one.bin', 'Data').value).toBe('44 bytes');
    });

    it('shows a file with more parts than it can break down, saying what’s left', () => {
        const maps = Array.from({ length: 5000 }, (_, i) => [...u32(i), ...u32(0)]).flat();
        const r = parse(helpFile([['|CTXOMAP', [...u16(5000), ...maps]]]));
        const rows = at(r, '|CTXOMAP').children!;
        expect(rows.at(-1)).toMatchObject({ name: 'Not broken down', value: expect.stringMatching(/^[\d,]+ more numbers$/) });
        expect(rows.length).toBeLessThan(3100);
        expect(untiled(rows, at(r, '|CTXOMAP').offset, at(r, '|CTXOMAP').offset + at(r, '|CTXOMAP').length)).toEqual([]);
    });

    it('refuses what isn’t one', () => {
        expect(() => parse(new Uint8Array(100))).toThrow('This isn’t a Windows Help file: it doesn’t start with 0x00035F3F and a directory that fits in it.');
        const empty = edited((v, d) => {
            const directory = v.getUint32(4, true) + 9;
            v.setUint16(directory + 38 + 2, 0, true);
            v.setUint32(directory + 34, 0, true);
            d.fill(0, directory + 38 + 8, directory + 38 + 200);
        });
        expect(() => parse(empty)).toThrow('This isn’t a Windows Help file: its directory lists no files.');
    });
});

const CNC = gameDir('cncRemastered');
describe.skipIf(!CNC)('the help files in Counterstrike’s folders', () => {
    const open = async (data: Uint8Array, name: string | null) => (await inspect(data, { name, names: [] })).parsed;
    it('reads Westwood Chat’s, phrase-compressed, with RoboHELP’s stamp', async () => {
        const z = await open(new Uint8Array(readFileSync(join(CNC!, 'RED_ALERT/COUNTERSTRIKE/PLANETWW/PLANETWW.Z'))), 'PLANETWW.Z');
        const help = await inspect(z.entries!.find((e) => e.name === 'WCHAT.HLP')!.data, { name: 'WCHAT.HLP', names: [] });
        expect([help.format.id, help.parsed.warnings, help.checks]).toEqual(['winhelp', [], []]);
        expect(summary(help.parsed)).toMatchObject({
            Title: 'Westwood Chat Help',
            Made: '1996-11-08 18:18:07 UTC, with RoboHELP (registered to “Authorized User”)',
            Topics: '17, opening at “Contents”',
        });
        const text = new TextDecoder().decode(help.parsed.entries!.find((e) => e.label === 'WCHAT-topics.txt')!.data);
        expect(text).toContain('■ What is Wchat?\r\n\r\nWhat is Westwood Chat?\r\n');
        expect(text).toContain('The Westwood Chat program allows you to connect to the Westwood chat server');
        // Its contents page: a heading, then a jump to each topic, every one leading to a topic it has.
        const doc = documentOf(help.parsed);
        const links = linksOf(doc);
        expect(links.length).toBe(20);
        expect(links.every((l) => l.page !== undefined)).toBe(true);
        expect(links[0]).toEqual({ text: 'What is Westwood Chat?', page: 1, popup: false, about: 'Opens “What is Wchat?”' });
    });

    it('reads Internet Explorer 3’s, Hall-compressed, with its pictures', async () => {
        const ie = await open(new Uint8Array(readFileSync(join(CNC!, 'RED_ALERT/COUNTERSTRIKE/INTERNET/MSIE/IE301M95.EXE'))), 'IE301M95.EXE');
        const outer = await open(ie.entries!.find((e) => e.label === 'Raw data CABINET.bin')!.data, null);
        const inner = await open(outer.entries!.find((e) => e.name === 'Iexplore.cab')!.data, 'Iexplore.cab');
        const help = await inspect(inner.entries!.find((e) => e.name === 'iexplore.hlp')!.data, { name: 'iexplore.hlp', names: [] });
        expect([help.format.id, help.parsed.warnings, help.checks]).toEqual(['winhelp', [], []]);
        expect(summary(help.parsed)).toMatchObject({ Title: 'Internet Explorer Help', Topics: '161, opening at “Welcome to Internet Explorer”', Index: '571 keywords', Pictures: '12' });
        const text = new TextDecoder().decode(help.parsed.entries!.find((e) => e.label === 'iexplore-topics.txt')!.data);
        expect(text.startsWith('■ Welcome to Internet Explorer\r\n\r\nWelcome to Microsoft Internet Explorer\r\n\r\nThe Internet is a collection of computer networks')).toBe(true);
    });
});
