import { describe, expect, it } from 'vitest';
import { Budget } from '../../core/field-reader';
import type { Field, Parsed } from '../../core/types';
import { macroDocument, VBA_MODULES, vbaCompress, vbaProject, word97Document, type VbaModuleSample } from '../../testing/samples';
import { detect } from '../index';
import { inspect } from '../inspect';
import cfb from './index';
import { decompressVba, readDir, readVbaProject } from './vba';
import { containerFields, dirFields, moduleFields, projectFields, projectWmFields, unscramble, vbaProjectFields } from './vba-fields';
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

describe('the VBA streams’ structure', () => {
    const u16 = (v: number) => [v & 0xff, v >> 8];
    const u32 = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, v >>> 24];
    const bytes = (s: string) => [...ascii(s)];
    const wide = (s: string) => [...s].flatMap((c) => u16(c.charCodeAt(0)));
    /** Every field with no fields in it, in order, as [where from `from`, size, term]. */
    const leaves = (fields: Field[], from: number): [number, number, string | undefined][] =>
        fields.flatMap((f) =>
            f.children?.length && !f.children.every((c) => c.offset === f.offset) ? leaves(f.children, from) : [[f.offset - from, f.length, f.term] as [number, number, string | undefined]]
        );

    // [MS-OVBA] 3.1.2.1: the example PROJECTINFORMATION record, built from the spec's table of it.
    const information = [
        ...[...u16(0x0001), ...u32(4), ...u32(1)],
        ...[...u16(0x0002), ...u32(4), ...u32(0x409)],
        ...[...u16(0x0014), ...u32(4), ...u32(0x409)],
        ...[...u16(0x0003), ...u32(2), ...u16(0x4e4)],
        ...[...u16(0x0004), ...u32(10), ...bytes('VBAProject')],
        ...[...u16(0x0005), ...u32(31), ...bytes('Example VBA Project Description'), ...u16(0x40), ...u32(62), ...wide('Example VBA Project Description')],
        ...[...u16(0x0006), ...u32(27), ...bytes('c:\\example path\\example.hlp'), ...u16(0x3d), ...u32(27), ...bytes('c:\\example path\\example.hlp')],
        ...[...u16(0x0007), ...u32(4), ...u32(1)],
        ...[...u16(0x0008), ...u32(4), ...u32(0)],
        ...[...u16(0x0009), ...u32(4), ...u32(0x49b5196b), ...u16(6)],
        ...[...u16(0x000c), ...u32(7), ...bytes('abc = 1'), ...u16(0x3c), ...u32(14), ...wide('abc = 1')],
    ];
    // [MS-OVBA] 3.1.2.3: the PROJECTMODULES record, with only its first module, ThisWorkbook; then the stream's end.
    const modules = [
        ...[...u16(0x000f), ...u32(2), ...u16(1)],
        ...[...u16(0x0013), ...u32(2), ...u16(0xffff)],
        ...[...u16(0x0019), ...u32(12), ...bytes('ThisWorkbook')],
        ...[...u16(0x0047), ...u32(24), ...wide('ThisWorkbook')],
        ...[...u16(0x001a), ...u32(12), ...bytes('ThisWorkbook'), ...u16(0x32), ...u32(24), ...wide('ThisWorkbook')],
        ...[...u16(0x001c), ...u32(0), ...u16(0x48), ...u32(0)],
        ...[...u16(0x0031), ...u32(4), ...u32(0)],
        ...[...u16(0x001e), ...u32(4), ...u32(0)],
        ...[...u16(0x002c), ...u32(2), ...u16(0xffff)],
        ...[...u16(0x0022), ...u32(0)],
        ...[...u16(0x002b), ...u32(0)],
    ];
    const dir = Uint8Array.from([...information, ...modules, ...u16(0x0010), ...u32(0)]);

    it('names every part of the dir stream where [MS-OVBA]’s example puts it', () => {
        expect(information.length).toBe(0x122);
        const fields = dirFields(dir, 1252, new Budget());
        expect(fields.map((f) => [f.offset, f.length, f.term])).toEqual([
            [0, 0x122, 'InformationRecord'],
            [0x122, modules.length, 'ModulesRecord'],
            [0x122 + modules.length, 2, 'Terminator'],
            [0x124 + modules.length, 4, 'Reserved'],
        ]);
        // The spec's table, field by field (3.1.2.1), less the size of PROJECTHELPCONTEXT, which the table calls Reserved and 2.3.4.2.1.9 Size.
        expect(leaves(fields[0].children!, 0)).toEqual([
            [0x00, 2, 'Id'],
            [0x02, 4, 'Size'],
            [0x06, 4, 'SysKind'],
            [0x0a, 2, 'Id'],
            [0x0c, 4, 'Size'],
            [0x10, 4, 'Lcid'],
            [0x14, 2, 'Id'],
            [0x16, 4, 'Size'],
            [0x1a, 4, 'LcidInvoke'],
            [0x1e, 2, 'Id'],
            [0x20, 4, 'Size'],
            [0x24, 2, 'CodePage'],
            [0x26, 2, 'Id'],
            [0x28, 4, 'SizeOfProjectName'],
            [0x2c, 0x0a, 'ProjectName'],
            [0x36, 2, 'Id'],
            [0x38, 4, 'SizeOfDocString'],
            [0x3c, 0x1f, 'DocString'],
            [0x5b, 2, 'Reserved'],
            [0x5d, 4, 'SizeOfDocStringUnicode'],
            [0x61, 0x3e, 'DocStringUnicode'],
            [0x9f, 2, 'Id'],
            [0xa1, 4, 'SizeOfHelpFile1'],
            [0xa5, 0x1b, 'HelpFile1'],
            [0xc0, 2, 'Reserved'],
            [0xc2, 4, 'SizeOfHelpFile2'],
            [0xc6, 0x1b, 'HelpFile2'],
            [0xe1, 2, 'Id'],
            [0xe3, 4, 'Size'],
            [0xe7, 4, 'HelpContext'],
            [0xeb, 2, 'Id'],
            [0xed, 4, 'Size'],
            [0xf1, 4, 'ProjectLibFlags'],
            [0xf5, 2, 'Id'],
            [0xf7, 4, 'Reserved'],
            [0xfb, 4, 'VersionMajor'],
            [0xff, 2, 'VersionMinor'],
            [0x101, 2, 'Id'],
            [0x103, 4, 'SizeOfConstants'],
            [0x107, 7, 'Constants'],
            [0x10e, 2, 'Reserved'],
            [0x110, 4, 'SizeOfConstantsUnicode'],
            [0x114, 0x0e, 'ConstantsUnicode'],
        ]);
        expect(fields[0].children!.map((f) => f.term)).toEqual([
            'PROJECTSYSKIND',
            'PROJECTLCID',
            'PROJECTLCIDINVOKE',
            'PROJECTCODEPAGE',
            'PROJECTNAME',
            'PROJECTDOCSTRING',
            'PROJECTHELPFILEPATH',
            'PROJECTHELPCONTEXT',
            'PROJECTLIBFLAGS',
            'PROJECTVERSION',
            'PROJECTCONSTANTS',
        ]);
        expect(fields[0].value).toBe('VBAProject');
        // ThisWorkbook's MODULE record (3.1.2.3.2.1), from where the module starts; the empty descriptions take no bytes.
        const module = fields[1].children![2];
        expect([module.term, module.value, module.length]).toEqual(['MODULE', 'ThisWorkbook', 0x94]);
        expect(leaves(module.children!, module.offset)).toEqual([
            [0x00, 2, 'Id'],
            [0x02, 4, 'SizeOfModuleName'],
            [0x06, 0x0c, 'ModuleName'],
            [0x12, 2, 'Id'],
            [0x14, 4, 'SizeOfModuleNameUnicode'],
            [0x18, 0x18, 'ModuleNameUnicode'],
            [0x30, 2, 'Id'],
            [0x32, 4, 'SizeOfStreamName'],
            [0x36, 0x0c, 'StreamName'],
            [0x42, 2, 'Reserved'],
            [0x44, 4, 'SizeOfStreamNameUnicode'],
            [0x48, 0x18, 'StreamNameUnicode'],
            [0x60, 2, 'Id'],
            [0x62, 4, 'SizeOfDocString'],
            [0x66, 2, 'Reserved'],
            [0x68, 4, 'SizeOfDocStringUnicode'],
            [0x6c, 2, 'Id'],
            [0x6e, 4, 'Size'],
            [0x72, 4, 'TextOffset'],
            [0x76, 2, 'Id'],
            [0x78, 4, 'Size'],
            [0x7c, 4, 'HelpContext'],
            [0x80, 2, 'Id'],
            [0x82, 4, 'Size'],
            [0x86, 2, 'Cookie'],
            [0x88, 2, 'Id'],
            [0x8a, 4, 'Reserved'],
            [0x8e, 2, 'Terminator'],
            [0x90, 4, 'Reserved'],
        ]);
    });

    it('places the dir stream’s records on the compressed bytes they came from', () => {
        const packed = vbaCompress(dir);
        const unpacked = decompressVba(packed, 0, true);
        expect(unpacked.problems).toEqual([]);
        const container = containerFields(packed, 0, unpacked, { name: 'Records', term: 'CompressedContainer', note: '', inner: dirFields(unpacked.data, 1252, new Budget()), codePage: 1252 });
        expect([container.offset, container.length]).toEqual([0, packed.length]);
        const chunk = container.children![1];
        expect(chunk.children!.map((f) => [f.offset, f.length, f.term])).toEqual([
            [1, 2, 'CompressedChunkHeader'],
            [3, packed.length - 3, 'CompressedChunkData'],
        ]);
        // The records cover the chunk's data from its first flag byte to its end, in order, none twice.
        const placed = chunk.children![1].children!;
        expect(placed.map((f) => f.term)).toEqual(['InformationRecord', 'ModulesRecord', 'Terminator', 'Reserved']);
        expect(placed[0].offset).toBe(3);
        for (let i = 1; i < placed.length; i++) expect(placed[i].offset).toBe(placed[i - 1].offset + placed[i - 1].length);
        expect(placed.at(-1)!.offset + placed.at(-1)!.length).toBe(packed.length);
        // What a field takes decompressed, when it takes fewer bytes compressed.
        expect(placed[0].facts).toContainEqual(['Decompressed', '290 bytes']);
    });

    it('unscrambles the PROJECT stream’s protection as [MS-OVBA] 3.1.6 does', () => {
        expect(unscramble('0705D8E3D8EDDBF1DBF1DBF1DBF1')).toEqual({ seed: 0x07, version: 2, key: 0xdf, data: Uint8Array.from([0, 0, 0, 0]) });
        expect(unscramble('0E0CD1ECDFF4E7F5E7F5E7')).toEqual({ seed: 0x0e, version: 2, key: 0xdf, data: Uint8Array.from([0]) });
        expect(unscramble('1517CAF1D6F9D7F9D706')).toEqual({ seed: 0x15, version: 2, key: 0xdf, data: Uint8Array.from([0xff]) });
        expect(unscramble('0705D8')).toBeNull();
    });

    it('reads [MS-OVBA] 3.1.6’s PROJECT stream line by line', () => {
        const text = [
            'ID="{917DED54-440B-4FD1-A5C1-74ACF261E600}"',
            'Document=ThisWorkbook/&H00000000',
            'Document=Sheet1/&H00000000',
            'Package={AC9F2F90-E877-11CE-9F68-00AA00574A4F}',
            'BaseClass=UserForm1',
            'HelpFile="c:\\example path\\example.hlp"',
            'Name="VBAProject"',
            'HelpContextID="1"',
            'Description="Example VBA Project Description"',
            'VersionCompatible32="393222000"',
            'CMG="0705D8E3D8EDDBF1DBF1DBF1DBF1"',
            'DPB="0E0CD1ECDFF4E7F5E7F5E7"',
            'GC="1517CAF1D6F9D7F9D706"',
            '',
            '[Host Extender Info]',
            '&H00000001={3832D640-CF90-11CF-8E43-00A0C911005A};VBE;&H00000000',
            '',
            '[Workspace]',
            'ThisWorkbook=23, 23, 911, 280, ',
            'Sheet1=69, 69, 724, 317, C',
            'UserForm1=0, 0, 0, 0, C, 46, 46, 701, 294, Z',
            '',
        ].join('\r\n');
        const fields = projectFields(ascii(text), 1252);
        expect(fields.map((f) => f.term)).toEqual(['ProjectProperties', 'HostExtenders', 'ProjectWorkspace']);
        expect(fields.at(-1)!.offset + fields.at(-1)!.length).toBe(text.length);
        const line = (term: string, i = 0) => fields.flatMap((f) => f.children!).filter((f) => f.term === term)[i];
        expect(line('ProjectDocModule', 1).value).toBe('Sheet1, library version &H00000000');
        expect(line('ProjectDesignerModule').value).toBe('UserForm1');
        expect(line('ProjectProtectionState').value).toBe('Not locked');
        expect(line('ProjectPassword').value).toBe('None');
        expect(line('ProjectVisibilityState').value).toBe('Yes');
        expect(line('HostExtenderRef').value).toBe('VBE (VBA’s own library), extending {3832D640-CF90-11CF-8E43-00A0C911005A}');
        expect(line('ProjectWindowRecord', 1).value).toBe('Code: left 69, top 69, right 724, bottom 317, closed');
        expect(line('ProjectWindowRecord', 2).value).toBe('Code: left 0, top 0, right 0, bottom 0, closed; designer: left 46, top 46, right 701, bottom 294, zoomed');
    });

    it('says a project is locked and has a password, when its PROJECT stream does', () => {
        // Scrambled as [MS-OVBA] 2.4.3.2 has it, with seed 0 (so no bytes to ignore) and project key 0xDF.
        const scramble = (data: number[]) => {
            const out = [0, 2, 0xdf];
            let plain1 = 0xdf;
            let enc1 = 0xdf;
            let enc2 = 2;
            for (const b of [...u32(data.length), ...data]) {
                const e = (b ^ (enc2 + plain1)) & 255;
                out.push(e);
                enc2 = enc1;
                enc1 = e;
                plain1 = b;
            }
            return out.map((v) => v.toString(16).padStart(2, '0').toUpperCase()).join('');
        };
        const text = [`CMG="${scramble([5, 0, 0, 0])}"`, `DPB="${scramble([...bytes('secret'), 0])}"`, `GC="${scramble([0])}"`, ''].join('\r\n');
        const values = projectFields(ascii(text), 1252)[0].children!.map((f) => f.value);
        expect(values).toEqual(['Locked by the user and the VBA editor', 'Set, and kept as it is: “secret”', 'No: hidden in the editor']);
    });

    it('lays out _VBA_PROJECT, PROJECTwm and a module stream', () => {
        // [MS-OVBA] 3.1.1: the example _VBA_PROJECT, which has no compiled code.
        expect(vbaProjectFields(Uint8Array.from([0xcc, 0x61, 0xff, 0xff, 0x00, 0x01, 0x00])).map((f) => [f.term, f.value])).toEqual([
            ['Reserved1', '0x61CC'],
            ['Version', '0xFFFF: none'],
            ['Reserved2', '0'],
            ['Reserved3', '0x0001'],
        ]);
        const wm = Uint8Array.from([...bytes('Module1'), 0, ...wide('Module1'), 0, 0, 0, 0]);
        expect(projectWmFields(wm, 1252).map((f) => [f.offset, f.length, f.term, f.value])).toEqual([
            [0, 24, 'NAMEMAP', 'Module1'],
            [24, 2, 'Terminator', '0x0000'],
        ]);
        const source = ascii('Attribute VB_Name = "Module1"\r\nSub Hello()\r\nEnd Sub\r\n');
        const stream = Uint8Array.from([9, 9, 9, 9, ...vbaCompress(source)]);
        const fields = moduleFields(stream, 4, decompressVba(stream, 4), 1252);
        expect(fields.map((f) => [f.offset, f.length, f.term])).toEqual([
            [0, 4, 'PerformanceCache'],
            [4, stream.length - 4, 'CompressedSourceCode'],
        ]);
        expect(fields[1].children![1].children![1].value).toContain('Sub Hello()');
    });
});
