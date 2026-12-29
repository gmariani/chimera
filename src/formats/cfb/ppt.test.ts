import { describe, expect, it } from 'vitest';
import type { Parsed } from '../../core/types';
import { allFields, expectTiled } from '../../testing/fields.test-util';
import { compoundFile, pptRecord, presentation, PRESENTATION_TEXT, WORKBOOK_CELLS } from '../../testing/samples';
import { inspect } from '../inspect';

const open = async (data: Uint8Array) => (await inspect(data, { name: 'sample.ppt', names: [] })).parsed as Parsed;
const view = (d: Uint8Array) => new DataView(d.buffer, d.byteOffset, d.byteLength);
const u16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];
const u32 = (v: number) => [...u16(v & 0xffff), ...u16(v >>> 16)];
const stream = (r: Parsed, name: string) => r.entries!.find((e) => e.name === name)!.data;
const holder = (type: number, instance: number, ...inside: number[][]) => pptRecord(type, instance, inside.flat(), 15);
const MACROS = 'It has macros: “Module1” holds code, which the program that opens it may run, if it’s allowed to. The source is shown under Preview, and under Contents as .bas and .cls files.';

/** The sample with its main stream changed. */
async function changed(change: (d: Uint8Array) => Uint8Array | void, user = true): Promise<Parsed> {
    const r = await open(presentation());
    const main = stream(r, 'PowerPoint Document').slice();
    const made = change(main) ?? main;
    return open(
        compoundFile([...(user ? [{ name: 'Current User', data: stream(r, 'Current User') }] : []), { name: 'PowerPoint Document', data: made }, { name: 'Pictures', data: stream(r, 'Pictures') }])
    );
}
/** Where the nth record of a type starts. */
function find(d: Uint8Array, type: number, nth = 0): number {
    for (let i = 0; i + 8 <= d.length; i++) if (d[i + 2] === (type & 0xff) && d[i + 3] === type >> 8 && view(d).getUint32(i + 4, true) <= d.length - i - 8 && nth-- === 0) return i;
    throw new Error('no such record');
}

describe('a PowerPoint presentation', () => {
    it('says what the slides say, with the notes and comments, and the marks filled in', async () => {
        const r = await open(presentation());
        expect(r.warnings).toEqual([MACROS]);
        expect(r.title).toBe('PowerPoint presentation');
        const items = r.preview!.kind === 'stack' ? r.preview!.items : [];
        expect(items.map((x) => x.title)).toEqual(['Slides’ text', 'Macros: Module1', 'Streams']);
        expect(items[0].preview).toEqual({ kind: 'text', text: PRESENTATION_TEXT });
        const summary = Object.fromEntries(r.summary);
        expect(summary.Slides).toBe('2, 1 hidden, 1 with notes, 1 comment');
        expect(summary['Slide size']).toBe('10 × 7.5 in (screen)');
        expect(summary.Saves).toBe('2: older versions of 1 object are still in it');
        expect(summary.Macros).toBe('Module1 holds code');
    });

    it('marks every byte, and says what each object is, the replaced ones too', async () => {
        const data = presentation();
        const r = await open(data);
        expectTiled(r.fields, 0, data.length);
        const main = r.fields.filter((f) => f.term === 'PowerPoint Document');
        // [MS-PPT]'s names, from the document to the last save.
        expect(main.flatMap((f) => f.children!.map((c) => c.name)).filter((x) => x !== 'Slack')).toEqual([
            'Document',
            'Master 1',
            'Slide 1',
            'Slide (older version)',
            'Notes for slide 1',
            'Object 2: Excel.Sheet.8',
            'Macros',
            'Directory of save 1',
            'Save 1',
            'Slide 2',
            'Directory of save 2',
            'Save 2',
        ]);
        const fields = allFields(r.fields);
        for (const f of fields) expect(`${f.name}${f.value ?? ''}`).not.toMatch(/undefined|NaN/);
        expect(fields.find((f) => f.term === 'soundIdRef')!.value).toBe('None');
        expect(fields.find((f) => f.term === 'lfFaceName')!.value).toBe('Arial');
        expect(fields.find((f) => f.term === 'headerToken')!.value).toBe('No');
    });

    it('takes out its picture, embedded workbook and macros', async () => {
        const r = await open(presentation());
        const names = r.entries!.map((e) => e.name);
        expect(names).toEqual(expect.arrayContaining(['Picture 1.png', 'Object 2 (Excel.Sheet.8).xls', 'Macros.ole', 'Macros/VBA/Module1.bas']));
        expect((await inspect(stream(r, 'Picture 1.png'), { name: 'a.png', names: [] })).parsed!.warnings).toEqual([]);
        const book = (await inspect(stream(r, 'Object 2 (Excel.Sheet.8).xls'), { name: 'a.xls', names: [] })).parsed!;
        expect(JSON.stringify(book.preview)).toContain(WORKBOOK_CELLS.C1);
        expect(new TextDecoder().decode(stream(r, 'Macros/VBA/Module1.bas'))).toContain('MsgBox "Hello"');
    });

    it('takes out the metafile that stands for an object, its size in the header a .wmf file has', async () => {
        const data = stream(await open(presentation()), 'Object 2 (Excel.Sheet.8)’s picture.wmf');
        const { format, parsed } = await inspect(data, { name: 'a.wmf', names: [] });
        expect([format.id, parsed.warnings, parsed.preview?.kind === 'stack' && parsed.preview.items[0].preview.kind]).toEqual(['wmf', [], 'drawing']);
        // 7,620 × 5,080 hundredths of a millimeter, 2,540 of them to an inch.
        expect([10, 12, 14].map((at) => view(data).getUint16(at, true))).toEqual([7620, 5080, 2540]);
    });

    it('calls out what runs a program', async () => {
        expect((await open(presentation())).alerts).toEqual([]);
        expect((await open(presentation({ runs: 'calc.exe' }))).alerts).toEqual(['Clicking something on slide 1 runs a program: “calc.exe”.']);
    });
});

describe('a presentation that’s damaged', () => {
    it('says when the last save isn’t where it’s said to be, and uses the last one found', async () => {
        const r = await open(presentation({ last: 16 }));
        expect(r.warnings).toEqual(['Its Current User stream says the last save’s record is at 16, but there isn’t one there.', MACROS]);
        expect(JSON.stringify(r.preview)).toContain('The goat');
    });

    it('says when saves go around in a circle, or lead nowhere', async () => {
        const looped = await changed((d) => {
            const [one, two] = [find(d, 0x0ff5), find(d, 0x0ff5, 1)];
            view(d).setUint32(one + 16, two, true);
        });
        expect(looped.warnings[0]).toMatch(/^Its saves’ records go around in a circle: the one at [\d,]+ comes up twice\.$/);
        expect((await open(presentation({ first: 24 }))).warnings[0]).toMatch(/^The save at [\d,]+ says the one before it is at 24, but there’s no save’s record there\.$/);
    });

    it('finds the last save without a Current User stream', async () => {
        const r = await changed(() => {}, false);
        expect(r.warnings[0]).toBe('It has no Current User stream, which says where the last save is: the last one found is used.');
        expect(JSON.stringify(r.preview)).toContain('The goat');
    });

    it('says when the directory puts objects, slides or the document where they aren’t', async () => {
        const past = await changed((d) => view(d).setUint32(find(d, 0x1772) + 8 + 4 + 8, 1 << 24, true));
        expect(past.warnings[0]).toMatch(/^Its directory at [\d,]+ puts an object past the end of the stream\.$/);
        expect(past.warnings[1]).toBe('A slide it lists isn’t where its directory of objects says.');
        const lost = await changed((d) => view(d).setUint32(find(d, 0x1772) + 8 + 4, 8, true));
        expect(lost.warnings[0]).toBe('Its directory of objects puts the document at 8, but it isn’t there: the one at 0 is used.');
        expect(JSON.stringify(lost.preview)).toContain('The goat');
    });

    it('says when an object’s compressed data is damaged, or a picture isn’t there', async () => {
        const broken = await changed((d) => {
            const at = find(d, 0x1011);
            d.fill(0xff, at + 60, at + 90);
        });
        expect(broken.warnings).toContain('An embedded object’s compressed data is damaged: what could be unpacked is shown.');
        const lost = await changed((d) => view(d).setUint32(find(d, 0xf007) + 8 + 28, 5000, true));
        expect(lost.warnings).toContain('A picture its slides use is said to be past the end of its Pictures stream.');
        expect(lost.entries!.some((e) => e.name === 'Unlisted picture 1.png')).toBe(true);
    });

    it('says when a record is shorter than what it holds, and still marks every byte', async () => {
        const slides = pptRecord(0x0ff3, 0, [1, 0, 0, 0, 2]);
        const main = Uint8Array.from(holder(0x03e8, 0, holder(0x0ff2, 0, slides), pptRecord(0x03ea, 0, [])));
        const data = compoundFile([{ name: 'PowerPoint Document', data: main }]);
        const r = await open(data);
        expect(r.warnings).toContain('Some of its records are shorter than what they hold: InteractiveInfoAtom.');
        expectTiled(r.fields, 0, data.length);
    });

    it('reads a record cut off in the middle of its values, and properties said to be more than there’s room for', async () => {
        const shape = holder(0xf004, 0, pptRecord(0xf00b, 100, [...u16(0x0104), ...u32(1), 1, 2, 3], 3));
        const main = Uint8Array.from(holder(0x03e8, 0, pptRecord(0x0fc1, 0, [8, 0, 1]), holder(0x040c, 0, holder(0xf002, 0, shape))));
        const data = compoundFile([{ name: 'PowerPoint Document', data: main }]);
        const r = await open(data);
        expectTiled(r.fields, 0, data.length);
        const rest = allFields(r.fields)
            .find((f) => f.term === 'OfficeArtFOPT')!
            .children!.at(-1)!;
        expect([rest.name, rest.length]).toEqual(['The rest', 3]);
    });

    it('says when the stream holds no presentation', async () => {
        const r = await open(compoundFile([{ name: 'PowerPoint Document', data: new Uint8Array(64).fill(7) }]));
        expect(r.warnings).toContain('Its PowerPoint Document stream doesn’t hold a presentation’s records.');
    });
});

describe('a presentation of another kind', () => {
    it('says when it’s encrypted, how, and leaves what’s encrypted whole', async () => {
        const provider = [...'RC4\0'].flatMap((c) => u16(c.charCodeAt(0)));
        const header = [...u32(4), ...u32(0), ...u32(0x6801), ...u32(0x8004), ...u32(128), ...u32(1), ...u32(0), ...u32(0), ...provider];
        const session = pptRecord(0x2f14, 0, [...u16(2), ...u16(2), ...u32(4), ...u32(header.length), ...header, ...u32(16), ...new Array(32).fill(9), ...u32(20), ...new Array(20).fill(8)], 15);
        const secret = new Array(100).fill(0x5a);
        const directory = pptRecord(0x1772, 0, [...u32((2 << 20) | 1), ...u32(0), ...u32(100)]);
        const save = pptRecord(0x0ff5, 0, [...u32(256), ...u16(0), 0, 3, ...u32(0), ...u32(100 + session.length), ...u32(1), ...u32(2), ...u16(1), ...u16(0), ...u32(2)]);
        const main = Uint8Array.from([...secret, ...session, ...directory, ...save]);
        const user = pptRecord(0x0ff6, 0, [...u32(20), ...u32(0xf3d1c4df), ...u32(100 + session.length + directory.length), ...u16(0), ...u16(0x03f4), 3, 0, ...u16(0), ...u32(8)]);
        const data = compoundFile([
            { name: 'Current User', data: Uint8Array.from(user) },
            { name: 'PowerPoint Document', data: main },
        ]);
        const r = await open(data);
        expect(r.warnings).toEqual(['The presentation is encrypted: its slides can’t be read without the password.']);
        expect(Object.fromEntries(r.summary).Encrypted).toBe('RC4 with a 128-bit key, by the Windows CryptoAPI');
        expectTiled(r.fields, 0, data.length);
        const fields = allFields(r.fields);
        expect(fields.find((f) => f.name === 'Object 1, encrypted')!.length).toBe(100);
        expect(fields.find((f) => f.term === 'EncryptedVerifierHash')!.length).toBe(20);
        expect(fields.some((f) => f.name === 'The rest')).toBe(false);
    });

    it('lays out PowerPoint 95’s records, with their 16-byte headers', async () => {
        const old = (type: number, instance: number, body: number[], holds = false): number[] => [...u32(type), ...u32(holds ? 0xffff : 0), ...u32(body.length), ...u32(instance), ...body];
        const slide = old(0x03ee, 16, old(0x03ef, 0, new Array(8).fill(1)), true);
        const lists = [...old(0x07d0, 10, [...slide, ...slide], true), ...old(0x07d0, 11, slide, true)];
        const main = Uint8Array.from(old(3, 0, old(0x03e8, 0, lists, true), true));
        const data = compoundFile([
            { name: 'PowerPoint Document', data: main },
            { name: 'Text_Content', data: new TextEncoder().encode('Old goat') },
        ]);
        const r = await open(data);
        expect([r.title, r.warnings]).toEqual(['PowerPoint presentation (PowerPoint 95)', []]);
        expect(Object.fromEntries(r.summary).Slides).toBe('2');
        expect(JSON.stringify(r.preview)).toContain('Old goat');
        expectTiled(r.fields, 0, data.length);
        expect(allFields(r.fields).filter((f) => f.name === 'Slides' || f.name === 'Masters')).toHaveLength(2);
    });

    it('says PowerPoint 4.0’s isn’t read', async () => {
        const r = await open(compoundFile([{ name: 'PP40', data: Uint8Array.from([0xed, 0xde, 0xad, 0x0b, 0, 0, 0, 0]) }]));
        expect(r.title).toBe('PowerPoint presentation (PowerPoint 4.0)');
        expect(Object.fromEntries(r.summary).Slides).toMatch(/^not shown/);
    });
});
