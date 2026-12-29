import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Bytes } from '../core/bytes';
import type { Parsed } from '../core/types';
import { gameDir } from '../testing/game-data';
import { allFields, expectTiled, fieldAt, says } from '../testing/fields.test-util';
import { linearProgram } from '../testing/samples';
import { detect } from './index';
import { inspect } from './inspect';
import le from './le';
import { type FixupContext, fixupPage } from './linear-fixups';

const parse = (data: Uint8Array) => le.parse(data, { name: 'program.exe', names: [] }) as Parsed;
/** Where the sample's parts are: the linear header at 0x40, its tables from 0x40 + 196, its pages at 384. */
const HEADER = 0x40;
const OBJECTS = HEADER + 196;
/** Where the pages start: LX's page table is twice as big. */
const pagesOf = (lx: boolean) => (lx ? 400 : 384);
const changed = (change: (v: DataView, d: Uint8Array) => void, data = linearProgram()) => (change(new DataView(data.buffer), data), data);

describe('Linear Executables (LE, LX)', () => {
    it('reads the header, the objects, the pages, the names, the entry points and the fixups, marking every byte', async () => {
        for (const lx of [false, true]) {
            const data = linearProgram({ lx });
            const kind = lx ? 'LX' : 'LE';
            expect(detect(data, 'program.exe').id, kind).toBe('le');
            const inspected = await inspect(data, { name: 'program.exe', names: [] });
            expect(inspected.checks, kind).toEqual([]);
            const r = inspected.parsed;
            expect(r.warnings, kind).toEqual([]);
            expect(r.title, kind).toBe(lx ? 'OS/2 program (LX)' : '32-bit DOS program, for a DOS extender (LE)');
            expect(r.summary, kind).toEqual([
                ['Module', 'PROGRAM'],
                ['For', lx ? 'OS/2, 80386 or later' : 'a DOS extender (the header says OS/2, as DOS extenders’ linkers mark them), 80386 or later'],
                ['Objects', 'code (4,096 bytes), data (16 bytes)'],
                ['Starts', 'object 1 + 0x00000000'],
                ['Entry points', '1, 1 named'],
                ['Imports from', 'DOSCALLS'],
                ['Fixups', '2: 1 inside the program, 1 imported by number'],
            ]);
            expect(
                r.fields.reduce((n, f) => n + f.length, 0),
                kind
            ).toBe(data.length);
            expect(r.end, kind).toBe(data.length);
            const PAGES = pagesOf(lx);
            expect(
                r.fields.slice(-2).map((f) => [f.name, f.offset, f.length]),
                kind
            ).toEqual([
                ['Object 1', PAGES, 4096],
                ['Object 2', PAGES + 4096, 16],
            ]);
            expect(
                r.entries!.map((e) => [e.label, e.offset, e.size]),
                kind
            ).toEqual([
                ['program-object-1-code.bin', PAGES, 4096],
                ['program-object-2-data.bin', PAGES + 4096, 16],
            ]);
            expect(r.fields.find((f) => f.name === 'Resident names')!.children!.map((f) => [f.name, f.value])).toEqual([
                ['Module name', 'PROGRAM'],
                ['START', 'entry 1'],
                ['End', '0'],
            ]);
        }
    });

    it('reads a Windows driver’s version information, after its pages, and opens it as a version resource', async () => {
        // A 16-bit VS_VERSION_INFO (no type, the key in the code page) holding only the fixed numbers: version 4.0.0.950.
        const fixed = [0xfeef04bd, 0x10000, 0x40000, 950, 0x40000, 950, 0x3f, 0, 0x4, 3, 0, 0, 0];
        const info = new Uint8Array(72);
        const iv = new DataView(info.buffer);
        iv.setUint16(0, 72, true);
        iv.setUint16(2, 52, true);
        info.set(new TextEncoder().encode('VS_VERSION_INFO\0'), 4);
        fixed.forEach((n, i) => iv.setUint32(20 + i * 4, n, true));
        const driver = (size = 72) => {
            const program = linearProgram();
            const out = new Uint8Array(program.length + 12 + 72);
            out.set(program);
            const v = new DataView(out.buffer);
            v.setUint16(HEADER + 0x0a, 4, true); // Windows 386: a driver
            v.setUint32(HEADER + 0xb8, program.length, true);
            v.setUint32(HEADER + 0xbc, 12 + 72, true);
            out.set([0xff, 16, 0, 0xff, 1, 0, 0x30, 0], program.length);
            v.setUint32(program.length + 8, size, true);
            out.set(info, program.length + 12);
            return out;
        };
        const data = driver();
        const inspected = await inspect(data, { name: 'driver.vxd', names: [] });
        expect(inspected.checks).toEqual([]);
        const r = inspected.parsed;
        expect(r.warnings).toEqual([]);
        expect(r.title).toBe('Windows driver (VxD) (LE)');
        expect(r.end).toBe(data.length);
        expect(r.fields.reduce((n, f) => n + f.length, 0)).toBe(data.length);
        const resource = r.fields.find((f) => f.name === 'Version resource')!;
        expect([resource.offset, resource.length]).toEqual([data.length - 84, 84]);
        expect(resource.children!.map((f) => [f.name, f.value])).toEqual([
            ['Type', '16 (version)'],
            ['Number', '1'],
            ['Memory flags', '0x0030'],
            ['Size', '72 bytes'],
            ['Version information', '72 bytes'],
        ]);
        const entry = r.entries!.find((e) => e.format === 'version')!;
        expect([entry.label, entry.offset, entry.size]).toEqual(['driver-version.bin', data.length - 72, 72]);
        const opened = await inspect(entry.data, { name: null, names: [] }, { hint: entry.format, shownName: entry.label });
        expect(opened.format.id).toBe('version');
        expect(opened.parsed.summary).toContainEqual(['File version', '4.0.0.950']);

        expect(parse(driver(70)).warnings).toEqual(['Its version information says it’s 70 bytes, but the header gives it 72 bytes after the resource’s header.']);
        expect(parse(changed((_, d) => (d[d.length - 84] = 0), driver())).warnings).toEqual(['Its version information doesn’t start with a resource’s header, as Windows drivers’ do.']);
        expect(parse(changed((_, d) => (d[d.length - 83] = 6), driver())).warnings).toEqual([
            'Its version information is said to be a resource of type 6, not 16, Windows’ type for version information.',
        ]);
        expect(parse(changed((v) => v.setUint32(HEADER + 0xbc, 9999, true), driver())).warnings).toEqual([
            `Its version information is said to be 9,999 bytes at ${(data.length - 84).toLocaleString('en-US')}, past the end of the file.`,
        ]);
    });

    it('says what doesn’t fit', () => {
        expect(parse(changed((v) => v.setUint32(HEADER + 0x28, 512, true))).warnings).toContain('It says its pages are 512 bytes: every LE program’s are 4,096.');
        const driver = (size: number) =>
            parse(
                changed((v) => {
                    v.setUint16(HEADER + 0x0a, 4, true);
                    v.setUint32(HEADER + 0x28, size, true);
                })
            ).warnings;
        expect(driver(512).filter((w) => w.includes('its pages are'))).toEqual([]);
        expect(driver(1000)).toContain('It says its pages are 1,000 bytes: every driver’s are 4,096 or 512.');
        expect(parse(changed((v) => (v.setUint32(OBJECTS + 16, 2, true), v.setUint32(OBJECTS + 24 + 12, 1, true)))).warnings).toEqual([
            'Object 2 is said to have pages other objects already have: only 0 of its 1 are shown.',
        ]);
        expect(parse(changed((v) => v.setUint32(HEADER + 0x44, 9999, true))).warnings).toContain('It says it has 9,999 objects, but the object table has room for 176.');
        expect(parse(changed((v) => v.setUint32(HEADER + 0x1c, 5000, true))).warnings).toEqual(['It says it starts 5,000 bytes into object 1, past its end.']);
        expect(parse(changed((v) => v.setUint32(OBJECTS + 24 + 12, 7, true))).warnings).toEqual(['Object 2 is said to be pages 7 to 7, but there are 2 pages.']);
        // The first page said to be the 9th in the file, which has 2.
        expect(parse(changed((_, d) => (d[OBJECTS + 48 + 2] = 9))).warnings).toEqual([
            'Page 1 is said to be page 9 in the file, which has 2 pages.',
            'Page 1 (object 1) is said to be 4,096 bytes at 33,152, past the end of the file.',
        ]);
        // The fixup page table saying page 1's records end one byte early: the last record can't be read whole.
        const fixupPages = HEADER + new DataView(linearProgram().buffer).getUint32(HEADER + 0x68, true);
        expect(parse(changed((v) => v.setUint32(fixupPages + 4, 15, true))).warnings).toContainEqual(
            expect.stringMatching(/^Page 1's fixup records don’t end where the fixup page table says: they can’t all be read\./)
        );
        const entry = HEADER + new DataView(linearProgram().buffer).getUint32(HEADER + 0x5c, true);
        expect(parse(changed((_, d) => (d[entry + 1] = 9))).warnings).toEqual(['The entry table has a bundle of type 9, which isn’t one: the rest of it wasn’t read.']);
        expect(() => parse(new Uint8Array(64))).toThrow('This isn’t a Linear Executable');
    });
});

const CNC = gameDir('cncRemastered');
describe.skipIf(!CNC)('the programs Westwood bound to DOS/4GW', () => {
    it('reads the readme viewer: its two objects, and its fixups, all inside it', () => {
        const r = parse(new Uint8Array(readFileSync(join(CNC!, 'RED_ALERT/COUNTERSTRIKE/README.EXE'))).subarray(217764));
        expect(r.warnings).toEqual([]);
        expect(r.summary).toEqual(
            expect.arrayContaining([
                ['Module', 'readme'],
                ['Objects', 'code (11,705 bytes), data (109,232 bytes)'],
                ['Starts', 'object 1 + 0x00000B00'],
                ['Fixups', '221, all inside the program'],
            ])
        );
    });

    it('reads each fixup right: the pages already hold the offset each says to add its object’s address to, as Watcom’s linker wrote them', () => {
        const data = new Uint8Array(readFileSync(join(CNC!, 'RED_ALERT/COUNTERSTRIKE/README.EXE'))).subarray(217764);
        const v = new DataView(data.buffer, data.byteOffset, data.length);
        const r = parse(data);
        const pages = new Map(allFields(r.fields.filter((f) => /^Object \d/.test(f.name))).map((f) => [f.name, f]));
        let checked = 0;
        for (const page of fieldAt(r.fields, 'Fixup records').children!)
            for (const f of page.children!) {
                const home = pages.get(page.name)!;
                const at = home.offset + Number((says(f)['Place'] ?? 'none').replaceAll(',', ''));
                const [, object, offset] = /^32-bit address: object (\d+) \+ 0x([0-9A-F]+)$/.exec(f.value!) ?? [];
                if (!object || Number.isNaN(at) || at < home.offset || at + 4 > home.offset + home.length) continue;
                expect(v.getUint32(at, true), `${page.name}, ${f.name}`).toBe(parseInt(offset, 16));
                checked++;
            }
        expect(checked).toBeGreaterThan(200);
    });
});

describe('Linear Executables’ parts, as IBM names them', () => {
    it('names the header’s fields and each object’s as the LX description does', () => {
        const r = le.parse(linearProgram({ lx: true }), { name: 'program.exe', names: [] }) as Parsed;
        const header = r.fields.find((f) => f.name === 'LX header')!;
        expect(header.children!.slice(0, 16).map((f) => f.term)).toEqual([
            'SIGNATURE',
            'B-ORD',
            'W-ORD',
            'FORMAT LEVEL',
            'CPU TYPE',
            'OS TYPE',
            'MODULE VERSION',
            'MODULE FLAGS',
            'MODULE # PAGES',
            'EIP OBJECT #',
            'EIP',
            'ESP OBJECT #',
            'ESP',
            'PAGE SIZE',
            'PAGE OFFSET SHIFT',
            'FIXUP SECTION SIZE',
        ]);
        const object = r.fields.find((f) => f.name === 'Object table')!.children![0];
        expect(object.children!.map((f) => f.term)).toEqual(['VIRTUAL SIZE', 'RELOC BASE ADDR', 'OBJECT FLAGS', 'PAGE TABLE INDEX', '# PAGE TABLE ENTRIES', 'RESERVED']);
        const page = r.fields.find((f) => f.name === 'Page table')!.children![0];
        expect(page.children!.map((f) => f.term)).toEqual(['PAGE DATA OFFSET', 'DATA SIZE', 'FLAGS']);
    });
});

/** The sample with more after its end, and the header's fields (at `from the header` offsets) changed to point there. */
const extended = (more: number[][], header: (at: number[], v: DataView) => void, lx = true) => {
    const program = linearProgram({ lx });
    const starts: number[] = [];
    let at = program.length;
    for (const m of more) {
        starts.push(at - HEADER);
        at += m.length;
    }
    const data = Uint8Array.from([...program, ...more.flat()]);
    header(starts, new DataView(data.buffer));
    return data;
};
const w16 = (v: number) => [v & 255, (v >> 8) & 255];
const w32 = (v: number) => [...w16(v & 0xffff), ...w16(v >>> 16)];

describe('Linear Executables, field by field', () => {
    it('fills the file with fields, each with a note', () => {
        for (const lx of [false, true]) {
            const data = linearProgram({ lx });
            const r = parse(data);
            expectTiled(r.fields, 0, data.length);
            for (const f of allFields(r.fields)) expect(f.note, f.name).toBeTruthy();
        }
    });

    it('reads every kind of entry point', () => {
        const table = [
            ...[2, 0], // two numbers skipped
            ...[1, 1, ...w16(1), 1, ...w16(0x20)],
            ...[1, 2, ...w16(1), 0x11, ...w16(0x30), ...w16(0)],
            ...[2, 4, ...w16(0), 1, ...w16(1), ...w32(7), 0, ...w16(1), ...w32(0)],
            0,
        ];
        const r = parse(extended([table], ([t], v) => v.setUint32(HEADER + 0x5c, t, true)));
        expect(r.warnings).toEqual([]);
        const bundles = fieldAt(r.fields, 'Entry table').children!;
        expect(bundles.map((f) => [f.name, f.value])).toEqual([
            ['Unused 1–2', '2 numbers skipped'],
            ['Entries 3–3', '16-bit, in object 1'],
            ['Entries 4–4', '286 call gates, in object 1'],
            ['Entries 5–6', 'forwarded'],
            ['End', '0'],
        ]);
        const gate = fieldAt(bundles, 'Entries 4–4', 'Entries', 'Entry 4');
        expect(gate.value).toBe('object 1 + 0x00000030');
        expect(gate.children![0].facts).toEqual([['Parameters', '2 (the top five bits), for calls from code with less privilege']]);
        expect(fieldAt(bundles, 'Entries 5–6', 'Entries').children!.map((f) => f.value)).toEqual(['module 1, number 7', 'module 1, by name']);
    });

    it('reads OS/2’s own tables: resources, directives and a checksum for each page', () => {
        const more = [
            [...w16(2), ...w16(9), ...w32(12), ...w16(2), ...w32(4)],
            [...w16(0x8001), ...w16(6), ...w32(0x40)],
            [...w32(0x1234), ...w32(0x5678)],
        ];
        const point = ([a, b, c]: number[], v: DataView) => {
            for (const [o, x] of [
                [0x50, a],
                [0x54, 1],
                [0x60, b],
                [0x64, 1],
                [0x7c, c],
            ])
                v.setUint32(HEADER + o, x, true);
        };
        const r = parse(extended(more, point));
        expect(r.warnings).toEqual([]);
        expect(says(fieldAt(r.fields, 'Resource table', 'Resource 1'))).toEqual({ Type: '2', Number: '9', Size: '12 bytes', Object: '2', Offset: '0x00000004' });
        expect(says(fieldAt(r.fields, 'Module directives', 'Verify record'))).toEqual({ Kind: 'Verify record', Size: '6 bytes', 'Data at': '64' });
        expect(says(fieldAt(r.fields, 'Page checksums'))).toEqual({ 'Page 1': '0x00001234', 'Page 2': '0x00005678' });
        const short = parse(
            extended(more, (s, v) => {
                point(s, v);
                v.setUint32(HEADER + 0x54, 9, true);
            })
        );
        expect(short.warnings).toEqual(['Its resource table should have 9 entries, but only 2 fit.']);
    });

    it('reads an iterated page: patterns, each with how many times to repeat it', () => {
        const page = [...w16(1000), ...w16(2), 0xab, 0xcd, ...w16(1), ...w16(3), 1, 2, 3, 9];
        const data = extended([page], ([p], v) => {
            v.setUint32(HEADER + 0x4c, p + HEADER, true);
            const map = HEADER + v.getUint32(HEADER + 0x48, true);
            v.setUint32(map, 0, true);
            v.setUint16(map + 4, page.length, true);
            v.setUint16(map + 6, 1, true);
        });
        const parts = fieldAt(parse(data).fields, 'Object 1', 'Page 1').children!;
        expect(parts.map((f) => [f.name, f.value])).toEqual([
            ['Pattern 1', '2 bytes, 1,000 times'],
            ['Pattern 2', '3 bytes, 1 times'],
            ['Not read', '1 byte'],
        ]);
    });

    it('names pages that are no object’s', () => {
        const r = parse(changed((v) => v.setUint32(OBJECTS + 16, 0, true)));
        expect(r.warnings).toEqual([]);
        expect(r.fields.find((f) => f.name === 'Page 1')).toMatchObject({ offset: pagesOf(false), length: 4096, value: 'Not part of any object' });
    });
});

describe('fixup records', () => {
    const read = (records: number[], context: Partial<FixupContext> = {}) => {
        const problems: string[] = [];
        const page = fixupPage(new Bytes(Uint8Array.from(records)), 2, 0, records.length, {
            objects: 2,
            modules: ['DOSCALLS'],
            procedure: (o) => (o === 4 ? 'DosBeep' : null),
            entry: (n) => (n === 1 ? 'START' : null),
            pageOf: () => ({ object: 1, start: 4096 }),
            problem: (_, text) => problems.push(text),
            budget: { left: 1000 },
            ...context,
        });
        if (!problems.length) expectTiled(page.field.children!, 0, records.length);
        for (const f of allFields([page.field])) expect(f.note, f.name).toBeTruthy();
        return { problems, counts: page.counts, records: page.field.children!.map((f) => [f.name, f.value]), fields: page.field.children! };
    };

    it('reads all four kinds of target, in every width', () => {
        const r = read([
            ...[0x07, 0x10, ...w16(0x10), 2, ...w32(0x12345)], // an object, 32-bit offset
            ...[0x05, 0x40, ...w16(0x14), ...w16(1), ...w16(0x99)], // a 16-bit object number, a 16-bit offset
            ...[0x02, 0x00, ...w16(0x18), 2], // a selector: no offset
            ...[0x08, 0x81, ...w16(0x1a), 1, 5], // by number, in a byte
            ...[0x07, 0x11, ...w16(0x20), 1, ...w32(70000)], // by number, in 4 bytes
            ...[0x07, 0x02, ...w16(0x24), 1, ...w16(4)], // by name
            ...[0x06, 0x27, ...w16(0x28), 1, ...w32(100000)], // an entry point, adding 4 bytes
            ...[0x07, 0x07, ...w16(0x30), 1, ...w16(8)], // an entry point, adding 2 bytes
        ]);
        expect(r.problems).toEqual([]);
        expect(r.counts).toEqual([3, 2, 1, 2]);
        expect(r.records).toEqual([
            ['Object 1 + 0x00001010', '32-bit address: object 2 + 0x00012345'],
            ['Object 1 + 0x00001014', '16-bit offset: object 1 + 0x00000099'],
            ['Object 1 + 0x00001018', '16-bit selector: object 2'],
            ['Object 1 + 0x0000101A', '32-bit distance: DOSCALLS, function 5'],
            ['Object 1 + 0x00001020', '32-bit address: DOSCALLS, function 70000'],
            ['Object 1 + 0x00001024', '32-bit address: DOSCALLS, DosBeep'],
            ['Object 1 + 0x00001028', '16:32 pointer: entry point 1 (START), plus 100,000'],
            ['Object 1 + 0x00001030', '32-bit address: entry point 1 (START), plus 8'],
        ]);
    });

    it('reads a list of places, and a place that starts on the page before', () => {
        const r = read([0x27, 0x10, 3, 1, ...w32(0x40), ...w16(0), ...w16(8), ...w16(0xfffe), 0x07, 0x00, ...w16(0xfffd), 1, ...w16(0)]);
        expect(r.problems).toEqual([]);
        expect(r.counts).toEqual([4, 0, 0, 0]);
        expect(r.records[0]).toEqual(['3 places', '32-bit address: object 1 + 0x00000040']);
        expect(fieldAt(r.fields, '3 places', 'List of places').children!.map((f) => f.name)).toEqual(['Object 1 + 0x00001000', 'Object 1 + 0x00001008', 'Object 1 + 0x00000FFE']);
        expect(r.records[1][0]).toBe('Object 1 + 0x00000FFD');
        expect(says(r.fields[1])['Place']).toBe('-3');
    });

    it('says what doesn’t fit', () => {
        expect(read([7, 0, 0, 0, 3, 0, 0]).problems).toEqual(['A fixup on page 2 points into object 3, but there are 2 objects.']);
        expect(read([7, 1, 0, 0, 2, 0, 0]).problems).toEqual(['A fixup on page 2 imports from module 2, but the list of imported modules has 1.']);
        expect(read([7, 2, 0, 0, 1, 9, 0]).problems).toEqual(['A fixup on page 2 imports a function whose name is said to be 9 bytes into the imported names, past their end.']);
        expect(read([7, 3, 0, 0, 5]).problems).toEqual(['A fixup on page 2 points to entry point 5, which the entry table doesn’t have.']);
        expect(read([4, 0, 0, 0, 1, 0, 0]).problems).toEqual(['A fixup on page 2 is of source type 4, which isn’t one: nothing says how wide its address is.']);
        const cut = read([7, 0, 0, 0, 1, 0, 0, 7, 0, 0]);
        expect(cut.problems).toEqual(["Page 2's fixup records don’t end where the fixup page table says: they can’t all be read."]);
        expect(cut.records[1]).toEqual(['Not read', '3 bytes']);
    });

    it('stops breaking records down at the limit, but counts them all', () => {
        const one = [7, 0, 0, 0, 1, 0, 0];
        const r = read([...one, ...one, ...one], { budget: { left: 1 } });
        expect(r.counts).toEqual([3, 0, 0, 0]);
        expect(r.records.map(([name]) => name)).toEqual(['Object 1 + 0x00001000', 'Not broken down']);
    });
});
