import { describe, expect, it } from 'vitest';
import { Bytes } from '../core/bytes';
import type { Parsed } from '../core/types';
import { allFields, expectTiled, fieldAt, says } from '../testing/fields.test-util';
import { windowsProgram } from '../testing/samples';
import { debugData } from './pe-debug';
import pe from './pe';

const u16 = (v: number) => [v & 255, v >>> 8];
const u32 = (...vs: number[]) => vs.flatMap((v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, v >>> 24]);
const text = (s: string) => [...s].map((c) => c.charCodeAt(0));
const read = (type: number, bytes: number[]) => debugData(new Bytes(Uint8Array.from(bytes)), type, 0, bytes.length, { fields: 10_000, files: 3_000 });
/** What a kind of debug information says, once it's checked that it's all marked, with a note on every field. */
const good = (type: number, bytes: number[]) => {
    const r = read(type, bytes);
    expect(r.problems).toEqual([]);
    expectTiled(r.field.children!, 0, bytes.length);
    for (const f of allFields([r.field])) expect([f.name, !!f.note]).toEqual([f.name, true]);
    return r.field;
};

describe('A program’s debug information', () => {
    it('reads what Microsoft’s linker leaves in a 64-bit program', () => {
        const r = pe.parse(windowsProgram({ wide: true }), { name: 'program.exe', names: [] }) as Parsed;
        expect(r.warnings).toEqual([]);
        const rdata = r.fields.find((f) => f.name === 'Section .rdata')!.children!;
        expect(fieldAt(rdata, 'Debug directory').children!.map((f) => [f.name, f.value])).toEqual([
            ['CodeView', 'sample.pdb'],
            ['Visual C++ features', '3 object files: 2 with stack checks, 1 with extra checks, 2 with Control Flow Guard'],
            ['Profile-guided optimization', '4 pieces'],
            ['More DLL flags', 'Works with shadow stacks'],
        ]);
        expect(fieldAt(rdata, 'Debug info (profile-guided optimization)').children!.map((f) => [f.name, f.value])).toEqual([
            ['How it was optimized', 'Link-time code generation'],
            ['.text$mn', 'RVA 0x00001000, 3 bytes'],
            ['.text$x', 'RVA 0x00001010, 32 bytes'],
            ['.idata$2', 'RVA 0x00002000, 40 bytes'],
            ['.pdata', 'RVA 0x00004000, 48 bytes'],
        ]);
    });

    it('takes no hash for a date in a reproducible build', () => {
        const r = pe.parse(windowsProgram({ wide: true, arm64: true }), { name: 'program.exe', names: [] }) as Parsed;
        expect(r.warnings).toEqual([]);
        expect(r.summary).toContainEqual(['Linked', 'No date: a reproducible build has a hash in its place, linker 1.0']);
        expect(fieldAt(r.fields, 'PE header', 'Linked').value).toBe('Not a date (0x5E0BE100)');
        const rdata = r.fields.find((f) => f.name === 'Section .rdata')!.children!;
        expect(fieldAt(rdata, 'Debug info (reproducible build)', 'Hash').value).toMatch(/^030a1118.{56}$/);
        expect(fieldAt(rdata, 'Debug info (PDB checksum)').value).toMatch(/^SHA256 030a1118/);
    });

    it('reads the counts as Visual C++ 2012’s linker writes them, only four', () => {
        expect(good(12, u32(7, 338, 290, 0)).value).toBe('338 object files: 290 with stack checks, 0 with extra checks; 7 from older or other compilers');
    });

    it('reads frame pointer omission', () => {
        // The first records of tcpserver.exe (Commandos) and dplay50a.exe (DirectX 5's setup).
        const f = good(3, [...u32(0x1000, 0x13, 0), ...u16(16), ...u16(0), ...u32(0x1600, 0x10a, 8), ...u16(0), ...u16(0xd315)]);
        expect(f.value).toBe('2 functions');
        expect(f.children![1].value).toBe('266 bytes; 32 bytes of variables, 0 bytes of parameters');
        expect(says(fieldAt(f.children!, 'RVA 0x00001600', 'How it starts'))).toMatchObject({
            'Prolog size': '21 bytes',
            'Registers saved': '3',
            'Uses EBP': 'Yes',
            'Kind of frame': 'With a frame pointer (FRAME_NONFPO)',
        });
    });

    it('reads the name of a DBG file, with an older name’s end after it', () => {
        const f = good(4, [...u32(1, 32), 0, 0, 0, 0, ...text('sys\\secdrv.dbg\0ecdrv')]);
        expect(f.value).toBe('sys\\secdrv.dbg');
        expect(good(4, [...u32(1, 20), 1, 0, 0, 0, ...text('a\0b\0\0\0\0\0')]).value).toBe('ab');
    });

    it('reads address maps, COFF’s header and an embedded portable PDB', () => {
        expect(good(8, u32(0x1000, 0x2000, 0x1040, 0)).children!.map((f) => f.value)).toEqual(['Now RVA 0x00002000', 'Gone']);
        expect(good(1, [...u32(1, 32, 0, 0, 0x1000, 0x1fff, 0x2000, 0x2fff), ...new Array(18).fill(1)]).value).toBe('1 symbol, 0 line numbers');
        expect(good(17, [...text('MPDB'), ...u32(300), 1, 2, 3]).value).toBe('300 bytes, compressed to 3');
    });

    it.each<[string, number, number[], RegExp]>([
        ['counts cut short', 12, u32(1, 2), /is 8 bytes, too short for the 16 it needs/],
        ['a piece’s name cut short', 13, [...u32(0, 0x1000, 4), ...text('.tex')], /ends in the middle of a name/],
        ['a hash longer than there is', 16, [...u32(32), 1, 2], /said to be 32 bytes, but there are only 2/],
        ['a hash of the wrong length', 19, [...text('SHA256\0'), 1, 2], /SHA256 hash is 2 bytes, not the 32 it should be/],
        ['an embedded PDB that isn’t one', 17, [...text('BSJB'), ...u32(4)], /doesn’t start with “MPDB”/],
        ['a DBG name that disagrees with its entry', 4, [...u32(1, 99), 0, 0, 0, 0, 65, 0, 0, 0], /says it’s 99 bytes, but its entry says 16 bytes/],
    ])('says so for %s', (_, type, bytes, message) => {
        expect(read(type, bytes).problems).toEqual([expect.stringMatching(message)]);
    });

    it('marks every byte of anything at all', () => {
        let seed = 7;
        const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) >>> 16;
        for (let i = 0; i < 2_000; i++) {
            const bytes = Array.from({ length: 1 + (next() % 90) }, () => (next() & 3 ? next() & 255 : 0));
            const { field } = read(i % 23, bytes);
            if (field.children) expectTiled(field.children, 0, bytes.length);
        }
    });
});
