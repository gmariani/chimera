import { describe, expect, it } from 'vitest';
import type { Parsed } from '../../core/types';
import { macroDocument, VBA_MODULES, vbaCompress, vbaProject, word97Document, type VbaModuleSample } from '../../testing/samples';
import { detect } from '../index';
import { inspect } from '../inspect';
import cfb from './index';
import { decompressVba, readDir, readVbaProject } from './vba';
import vbaDir from './vba-dir';

const parse = (data: Uint8Array) => cfb.parse(data, { name: 'macros.doc', names: [] }) as Parsed;
const hexBytes = (s: string) => Uint8Array.from(s.trim().split(/\s+/), (h) => parseInt(h, 16));
const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const summary = (r: Parsed, key: string) => r.summary.find(([k]) => k === key)?.[1];
const MODULE1 = VBA_MODULES[1].source;
/** The streams of a project, by path, as the compound file reader hands them over. */
const streamsOf = (items: ReturnType<typeof vbaProject>, prefix = '') => {
    const map = new Map<string, Uint8Array>();
    const walk = (list: ReturnType<typeof vbaProject>, at: string) => {
        for (const i of list) {
            if (i.data) map.set(`${at}${i.name}`, i.data);
            if (i.items) walk(i.items, `${at}${i.name}/`);
        }
    };
    walk(items, prefix);
    return (p: string) => map.get(p) ?? null;
};

describe('VBA compression', () => {
    // [MS-OVBA] 3.2: the specification's own examples, compressed by Microsoft's implementation.
    it('decompresses the specification’s examples', () => {
        const none = decompressVba(hexBytes('01 19 B0 00 61 62 63 64 65 66 67 68 00 69 6A 6B 6C 6D 6E 6F 70 00 71 72 73 74 75 76 2E'));
        expect(new TextDecoder().decode(none.data)).toBe('abcdefghijklmnopqrstuv.');
        const normal = decompressVba(
            hexBytes('01 2F B0 00 23 61 61 61 62 63 64 65 82 66 00 70 61 67 68 69 6A 01 38 08 61 6B 6C 00 20 6D 6E 6F 70 06 71 02 70 04 00 72 73 74 75 76 10 77 78 79 7A 00 2C')
        );
        expect(new TextDecoder().decode(normal.data)).toBe('#aaabcdefaaaaghijaaaaaklaaamnopqaaaaaaaaaaaarstuvwxyzaaa');
        const most = decompressVba(hexBytes('01 03 B0 02 61 45 00'));
        expect(new TextDecoder().decode(most.data)).toBe('a'.repeat(73));
        for (const r of [none, normal, most]) expect(r.problems).toEqual([]);
        expect(normal.chunks).toEqual([{ at: 1, size: 50, out: 56, compressed: true }]);
    });

    it('gives back what the test’s compressor packed, over several chunks', () => {
        // Words that repeat, for copies near and far, and bytes that don't, so some chunks barely shrink.
        let seed = 7;
        const data = new Uint8Array(13000);
        for (let i = 0; i < data.length; i++) data[i] = i % 3000 < 2000 ? 'Sub Hello() MsgBox "repeat" End Sub '.charCodeAt(i % 36) : (seed = (seed * 1103515245 + 12345) >>> 0) >>> 24;
        const packed = vbaCompress(data);
        const r = decompressVba(packed);
        expect(r.problems).toEqual([]);
        expect(r.chunks.length).toBe(4);
        expect(r.data).toEqual(data);
        expect(r.end).toBe(packed.length);
        // The specification's compressor makes the same bytes for its normal example.
        expect(vbaCompress(ascii('#aaabcdefaaaaghijaaaaaklaaamnopqaaaaaaaaaaaarstuvwxyzaaa'))).toEqual(
            hexBytes('01 2F B0 00 23 61 61 61 62 63 64 65 82 66 00 70 61 67 68 69 6A 01 38 08 61 6B 6C 00 20 6D 6E 6F 70 06 71 02 70 04 00 72 73 74 75 76 10 77 78 79 7A 00 2C')
        );
    });

    it('says what’s wrong with compressed data that’s broken', () => {
        expect(decompressVba(ascii('Attribute')).problems).toEqual(['It starts with 0x41, not the 1 compressed data starts with.']);
        // A chunk header whose signature isn't 3.
        expect(decompressVba(hexBytes('01 19 A0 00 61')).problems).toEqual(['Chunk 1’s header (0xA019) doesn’t have the signature 3 every chunk’s has: what’s from there on isn’t read.']);
        // A copy as the chunk's first token: there's nothing before it to copy.
        expect(decompressVba(hexBytes('01 02 B0 01 00 00')).problems).toEqual(['Chunk 1 copies from 1 byte back, before the chunk’s start: what’s from there on isn’t read.']);
        // Cut short: the header says 26 bytes follow, and 4 do.
        expect(decompressVba(hexBytes('01 19 B0 00 61 62 63')).problems).toEqual(['Chunk 1 says it’s 28 bytes, but only 6 are left.']);
        // A chunk of 4,096 bytes kept as they are, but one that says it's shorter.
        expect(decompressVba(hexBytes('01 02 30 61 62 63')).problems).toEqual(['Chunk 1 is kept as it is, which takes 4,096 bytes, but it says it holds 3 bytes.']);
        // A chunk short of 4,096 bytes, then another.
        const two = decompressVba(hexBytes('01 19 B0 00 61 62 63 64 65 66 67 68 00 69 6A 6B 6C 6D 6E 6F 70 00 71 72 73 74 75 76 2E 03 B0 02 61 45 00'));
        expect(two.problems).toEqual(['Chunk 1 decompresses to 23 bytes, but only the last chunk is short of 4,096.']);
        // A copy past the 4,096 bytes a chunk holds: 'a', then 4,098 bytes copied from it.
        expect(decompressVba(hexBytes('01 03 B0 02 61 FF 0F')).problems).toEqual(['Chunk 1 decompresses to more than the 4,096 bytes a chunk holds: what’s past them isn’t read.']);
    });
});

describe('VBA projects', () => {
    it('reads a Word document’s macros: each module’s source, which have code, and the dir stream', async () => {
        const data = macroDocument();
        expect(detect(data, 'macros.doc').id).toBe('cfb');
        const inspected = await inspect(data, { name: 'macros.doc', names: [] });
        expect(inspected.checks).toEqual([]);
        const r = inspected.parsed;
        expect(r.warnings).toEqual([
            'It has macros: “Module1” holds code, which the program that opens it may run, if it’s allowed to. The source is shown under Preview, and under Contents as .bas and .cls files.',
        ]);
        expect(summary(r, 'Macros')).toBe('Module1 holds code; 1 other module holds none');
        const p = r.preview!;
        if (p.kind !== 'stack') throw new Error('no stack');
        expect(p.items.map((i) => i.title)).toEqual(['Text', 'Macros: Module1', 'Streams']);
        expect(p.items[1].preview).toEqual({ kind: 'text', text: MODULE1.replace(/\r\n/g, '\n') });
        // Each module's source under Contents, as it's stored, and the dir stream for its own reader.
        const entry = (label: string) => r.entries!.find((e) => e.label === label)!;
        expect(new TextDecoder().decode(entry('Macros/VBA/Module1.bas').data)).toBe(MODULE1);
        expect(new TextDecoder().decode(entry('Macros/VBA/ThisDocument.cls').data)).toBe(VBA_MODULES[0].source);
        expect(entry('Macros/VBA/Module1.bas').format).toBe('text');
        expect(entry('Macros/VBA/dir').format).toBe('vba-dir');
        // Placed where the module's stream is.
        expect(entry('Macros/VBA/Module1.bas').offset).toBe(entry('Macros/VBA/Module1').offset);
    });

    it('reads the dir stream on its own: its chunks, every byte, and its records', () => {
        const dir = parse(macroDocument()).entries!.find((e) => e.label === 'Macros/VBA/dir')!;
        const r = vbaDir.parse(dir.data, { name: 'dir', names: [] }) as Parsed;
        expect(r.warnings).toEqual([]);
        expect(r.summary).toEqual([
            ['Project', 'VBAProject'],
            ['Code page', '1252'],
            ['Modules', 'ThisDocument, Module1'],
            ['References', 'stdole'],
            ['Decompressed', expect.stringMatching(/ bytes$/)],
        ]);
        expect(r.end).toBe(dir.data.length);
        expect(r.fields.reduce((n, f) => n + f.length, 0)).toBe(dir.data.length);
        if (r.preview?.kind !== 'table') throw new Error('no table');
        const row = (record: string) => r.preview!.kind === 'table' && r.preview!.rows.find((x) => x.cells.record === record)!;
        expect(row('Version')).toMatchObject({ group: 'Project', cells: { value: '1.0' } });
        expect(row('Reference to a registered library')).toMatchObject({ group: 'References', cells: { value: expect.stringContaining('#OLE Automation') } });
        expect(row('Where the source starts')).toMatchObject({ group: 'Modules', cells: { value: 'byte 16 of the module’s stream' } });
        expect(() => vbaDir.parse(Uint8Array.from([0, 1, 2]), { name: 'dir', names: [] })).toThrow(
            'This isn’t a VBA project’s dir stream: It starts with 0x00, not the 1 compressed data starts with.'
        );
    });

    it('doesn’t warn about a project whose modules hold no code, and says so', () => {
        const r = parse(word97Document([{ name: 'Macros', items: vbaProject([VBA_MODULES[0]]) }]));
        expect(r.warnings).toEqual([]);
        expect(summary(r, 'Macros')).toBe('none: 1 module, holding only what Office writes in every module (their compiled code isn’t read here)');
        expect(r.preview?.kind === 'stack' && r.preview.items.map((i) => i.title)).toEqual(['Text', 'Streams']);
    });

    it('counts options and comments as no code, and anything else as code', () => {
        const only = (source: string) => readVbaProject('VBA', streamsOf(vbaProject([{ name: 'M', procedural: true, source }]))).sources[0].code;
        expect(only('Attribute VB_Name = "M"\r\nOption Explicit\r\nOption Compare Text\r\n\' A comment\r\nRem another\r\n\r\n')).toBe(false);
        expect(only('Attribute VB_Name = "M"\r\nPublic Const X = 1\r\n')).toBe(true);
    });

    it('says when a module is hidden from the VBA editor', () => {
        const r = parse(word97Document([{ name: 'Macros', items: vbaProject(VBA_MODULES, ['ThisDocument']) }]));
        expect(r.warnings).toContain(
            'The macro project in “Macros/VBA” has modules the VBA editor doesn’t list, because its PROJECT stream leaves them out: “Module1”. Office still runs them: it’s a way to hide macros from someone looking in the editor.'
        );
    });

    it('says when a module’s stream, its source or the PROJECT stream is missing', () => {
        const modules: VbaModuleSample[] = [VBA_MODULES[1]];
        const items = vbaProject(modules);
        const get = streamsOf(items);
        // No stream for the module.
        const gone = readVbaProject('VBA', (p) => (p === 'VBA/Module1' ? null : get(p)));
        expect(gone.problems).toEqual(['The macro project in “VBA”: the module “Module1” is said to be in the stream “VBA/Module1”, which isn’t there.']);
        // A stream shorter than where the source is said to start.
        const short = readVbaProject('VBA', (p) => (p === 'VBA/Module1' ? new Uint8Array(10) : get(p)));
        expect(short.problems).toEqual(['The macro project in “VBA”: the module “Module1”’s source is said to start at byte 16 of its stream, which is 10 bytes.']);
        // No PROJECT stream.
        const alone = readVbaProject('VBA', (p) => (p === 'PROJECT' ? null : get(p)));
        expect(alone.problems).toEqual(['The macro project in “VBA” has no PROJECT stream beside it, which says what the VBA editor shows.']);
        expect(alone.hidden).toEqual([]);
    });

    it('says when the dir stream’s records don’t add up', () => {
        const record = (id: number, data: number[] = []) => [id & 0xff, id >> 8, data.length & 0xff, data.length >> 8, 0, 0, ...data];
        // Says 2 modules, lists one, and has no end record.
        const dir = Uint8Array.from([...record(0x0003, [0xe4, 0x04]), ...record(0x000f, [2, 0]), ...record(0x0019, [0x4d]), ...record(0x002b)]);
        expect(readDir(dir).problems).toEqual(['It has no end record (0x0010): it may be cut short.', 'It says the project has 2 modules, but it lists 1.']);
        // A record that runs past the end.
        expect(readDir(Uint8Array.from([0x04, 0, 0xff, 0, 0, 0, 0x41])).problems).toEqual([
            'Its record 0x0004 says it’s 255 bytes, past the end of the stream.',
            'It has no end record (0x0010): it may be cut short.',
        ]);
        // Bytes after the end record, and a module with no end of its own.
        expect(readDir(Uint8Array.from([...record(0x000f, [1, 0]), ...record(0x0019, [0x4d]), ...record(0x0010), 9])).problems).toEqual([
            'It has 1 byte after its end record.',
            'Its last module (“M”) has no end record.',
            'It says the project has 1 module, but it lists 0.',
        ]);
    });
});
