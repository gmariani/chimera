import { describe, expect, it } from 'vitest';
import type { Field, Parsed } from '../core/types';
import { allFields, expectTiled, fieldAt, says } from '../testing/fields.test-util';
import { windowsProgram } from '../testing/samples';
import pe from './pe';

const parse = (data: Uint8Array) => pe.parse(data, { name: 'program.exe', names: [] }) as Parsed;
const section = (r: Parsed) => r.fields.find((f) => f.name === 'Section .pdata')!;
/** What each code in a record says. */
const codes = (record: Field) => fieldAt(record.children!, 'Unwind codes').children!.map((c) => `${c.term}: ${c.value}`);

/** The 64-bit sample with its .pdata replaced: a table of these entries, then these bytes, from RVA 0x4000. */
function program(table: number[], records: number[], arm64 = false): Uint8Array {
    const data = windowsProgram({ wide: true, arm64 });
    const v = new DataView(data.buffer);
    const pe = v.getUint32(0x3c, true);
    const at = v.getUint32(pe + 24 + 240 + 3 * 40 + 20, true);
    const bytes = [...table.flatMap((x) => [x & 255, (x >>> 8) & 255, (x >>> 16) & 255, x >>> 24]), ...records];
    data.fill(0, at, at + 0x200).set(bytes, at);
    v.setUint32(pe + 24 + 240 + 3 * 40 + 8, bytes.length, true);
    v.setUint32(pe + 24 + 112 + 3 * 8 + 4, table.length * 4, true);
    return data;
}
/** One function at 0x1010, with these bytes for its record. */
const x64 = (...record: number[]) => program([0x1010, 0x1026, 0x400c], record);
const arm = (...record: number[]) => program([0x1010, 0x4008], record, true);
const record = (r: Parsed) => fieldAt(section(r).children!, 'Unwind information').children![0];

describe('Unwind information', () => {
    it('reads x64’s: each step, the __try blocks, and the record a part goes on in', () => {
        const r = parse(windowsProgram({ wide: true }));
        expect(r.warnings).toEqual([]);
        const [table, infos] = section(r).children!;
        expect(table.children!.map((f) => [f.name, f.value])).toEqual([
            ['RVA 0x00001010', '22 bytes; saves RBX and XMM6; takes 48 bytes of stack; has a handler'],
            ['RVA 0x00001030', '1 byte; goes on in another record'],
            ['RVA 0x00001040', '14 bytes; takes 40 bytes of stack; 1 try block, catching const std::exception &'],
            ['RVA 0x00001050', '16 bytes; takes 40 bytes of stack; 1 try block, catching const std::exception &'],
        ]);
        const [first, second] = infos.children!;
        // The code: push rbx; sub rsp, 0x30; movaps [rsp + 0x20], xmm6.
        expect(codes(first)).toEqual(['UWOP_SAVE_XMM128: XMM6, 32 bytes up the stack', 'UWOP_ALLOC_SMALL: 48 bytes', 'UWOP_PUSH_NONVOL: RBX']);
        expect(fieldAt(first.children!, 'Exception handler at').value).toBe('RVA 0x00001028, __C_specific_handler');
        expect(fieldAt(first.children!, '__try blocks', 'Block 1').value).toBe('__except, RVA 0x0000101A to 0000101B, every exception');
        expect(says(fieldAt(second.children!, 'Goes on in'))).toEqual({ 'Starts at': 'RVA 0x00001010', 'Ends at': 'RVA 0x00001026', 'Unwind information at': 'RVA 0x00004030' });
        expectTiled(section(r).children!.slice(0, 2), table.offset, infos.offset + infos.length);
        for (const f of allFields([table, infos])) expect([f.name, !!f.note]).toEqual([f.name, true]);
    });

    it('reads ARM64’s: a record of codes, and one packed into its entry', () => {
        const r = parse(windowsProgram({ wide: true, arm64: true }));
        expect(r.warnings).toEqual([]);
        const [table, infos] = section(r).children!;
        expect(table.children!.map((f) => f.value)).toEqual(['24 bytes; saves X29, LR and X19; takes 32 bytes of stack', '24 bytes; saves X19, X20, X29 and LR; takes 32 bytes of stack']);
        expect(codes(infos.children![0])).toEqual([
            'save_reg: X19, 16 bytes up the stack',
            'set_fp: X29 = SP',
            'save_fplr_x: X29 (the frame pointer) and LR (the return address), taking 32 bytes of stack for them',
            'end: Everything is undone',
            'save_reg: X19, 16 bytes up the stack',
            'save_fplr_x: X29 (the frame pointer) and LR (the return address), taking 32 bytes of stack for them',
            'end: Everything is undone',
            'undefined: 3 bytes',
        ]);
        expectTiled(section(r).children!.slice(0, 2), table.offset, infos.offset + infos.length);
        for (const f of allFields([table, infos])) expect([f.name, !!f.note]).toEqual([f.name, true]);
    });

    it('reads the examples on Microsoft’s ARM64 page', () => {
        // Example 1: 0x416101ed is a function of 492 bytes that saves X19, chained, with 2,080 bytes of stack.
        const packed = fieldAt(section(parse(program([0x1010, 0x416101ed], [], true))).children!, 'Exception table').children![0];
        expect(packed.value).toBe('492 bytes; saves X19, X29 and LR; takes 2,080 bytes of stack');
        // Example 3's record: 18 instructions, 3 words of codes, an epilog at instruction 15 with codes from byte 4.
        const r = parse(arm(0x12, 0, 0x40, 0x18, 0x0f, 0, 0, 0x01, 0xe3, 0xe3, 0xe3, 0xe3, 0xd6, 0, 5, 0xe4, 0xd6, 0, 5, 0xe4));
        expect(r.warnings).toEqual([]);
        expect(fieldAt(record(r).children!, 'Epilogs', 'Epilog 1').value).toBe('Starts 60 bytes in, codes from byte 4');
        expect(codes(record(r)).slice(4, 7)).toEqual(['save_lrpair: X19 and LR (the return address), 0 bytes up the stack', 'alloc_s: 80 bytes', 'end: Everything is undone']);
    });

    it('takes one more than the page says for registers saved as SP moves, as real code does', () => {
        // nvofapi64.dll: E7 66 8A is stp q6, q7, [sp, #-176]!. And save_next goes on from the pair after it.
        expect(codes(record(parse(arm(4, 0, 0, 0x08, 0xe7, 0x66, 0x8a, 0xe4))))[0]).toBe('save_any_qreg: Q6 and Q7, taking 176 bytes of stack for them');
        expect(codes(record(parse(arm(4, 0, 0, 0x08, 0xe6, 0xc8, 0x02, 0xe4))))[0]).toBe('save_next: X21 and X22');
    });

    it('reads the larger codes, the frame pointer, and version 2’s epilogs', () => {
        const long = parse(x64(1, 9, 7, 0x25, 9, 0x03, 8, 0x11, 0, 0, 0x10, 0, 4, 0x74, 2, 0, 1, 0x50, 0, 0));
        expect(long.warnings).toEqual([]);
        expect(codes(record(long))).toEqual(['UWOP_SET_FPREG: RBP = RSP + 32', 'UWOP_ALLOC_LARGE: 1,048,576 bytes', 'UWOP_SAVE_NONVOL: RDI, 16 bytes up the stack', 'UWOP_PUSH_NONVOL: RBP']);
        const two = parse(x64(2, 4, 3, 0, 6, 0x16, 0x20, 0x16, 4, 0x42, 0, 0));
        expect(two.warnings).toEqual([]);
        expect(codes(record(two))).toEqual(['UWOP_EPILOG: 6 bytes, one at the function’s end', 'UWOP_EPILOG: Starts 288 bytes before the function’s end', 'UWOP_ALLOC_SMALL: 40 bytes']);
    });

    it('accepts what real linkers and assembly write', () => {
        // An odd number of slots with no unused one after them, the next record starting there (BoringSSL).
        const packed = parse(program([0x1010, 0x1026, 0x4018, 0x1030, 0x1031, 0x401e], [1, 1, 1, 0, 1, 0x30, 1, 0, 0, 0]));
        expect(packed.warnings).toEqual([]);
        expect(
            section(packed)
                .children!.find((f) => f.name === 'Unwind information')!
                .children!.map((f) => f.length)
        ).toEqual([6, 4]);
        // A function of no length, and one dropped, its start at 0.
        const odd = parse(program([0, 0x20, 0x4024, 0x1010, 0x1010, 0x4024, 0x1030, 0x1031, 0x4024], [1, 0, 0, 0]));
        expect(odd.warnings).toEqual([]);
        expect(section(odd).children![0].children!.map((f) => f.name)).toEqual(['Left out', 'RVA 0x00001010', 'RVA 0x00001030']);
    });

    it.each<[string, Uint8Array, RegExp]>([
        ['an unsorted table', program([0x1030, 0x1031, 0x4018, 0x1010, 0x1026, 0x4018], [1, 0, 0, 0]), /^The exception table isn’t sorted by address/],
        ['a function that ends before it starts', program([0x1010, 0x1000, 0x400c], [1, 0, 0, 0]), /is said to end at RVA 0x00001000, before it starts/],
        ['a record that isn’t in the file', program([0x1010, 0x1026, 0x9000], []), /is said to be at RVA 0x00009000, which isn’t in the file/],
        ['a table that isn’t whole entries', program([0x1010, 0x1026, 0x4010, 0], [1, 0, 0, 0]), /is 16 bytes, which isn’t a whole number of its 12-byte entries/],
        ['a version there isn’t', x64(5, 0, 0, 0), /says it’s version 5; there are only 1 to 3/],
        ['a code there isn’t', x64(1, 1, 2, 0, 1, 0x0b, 0, 0), /There’s an unwind code 11, which the spec doesn’t have/],
        ['a code cut short', x64(1, 1, 1, 0, 1, 0x01, 0, 0), /An unwind code runs past the end of its list/],
        ['codes past the section', x64(1, 1, 200, 0), /is cut short by the end of its section/],
        ['a handler and a chain', x64(0x29, 0, 0, 0, 0x10, 0x10, 0, 0, 0x26, 0x10, 0, 0, 0x0c, 0x40, 0, 0), /has a handler and goes on in another record/],
        ['a handler that isn’t in the file', x64(9, 0, 0, 0, 0, 0x90, 0, 0), /An exception handler is said to be at RVA 0x00009000, which isn’t in the file/],
        ['more __try blocks than fit', x64(9, 0, 0, 0, 0x28, 0x10, 0, 0, 0xff, 0xff, 0, 0), /said to have 65,535, but only 0 fit/],
        ['a frame pointer it doesn’t name', x64(1, 1, 1, 0, 1, 0x03, 0, 0), /sets a frame pointer, but its header says there’s none/],
        ['a record inside another', program([0x1010, 0x1026, 0x4018, 0x1030, 0x1031, 0x401c], [1, 1, 2, 0, 1, 0x30, 0, 0]), /starts inside another record/],
        ['an ARM64 version there isn’t', arm(6, 0, 4, 0x08, 0xe4, 0, 0, 0), /says it’s version 1; the spec has only 0/],
        ['an ARM64 code kept for later', arm(6, 0, 0, 0x08, 0xff, 0xe4, 0, 0), /unwind code 0xFF, which the spec keeps for later/],
        ['ARM64 codes past the section', arm(6, 0, 0, 0xf8, 0xe4, 0, 0, 0), /is cut short by the end of its section/],
        ['an ARM64 epilog past its codes', arm(6, 0, 0x20, 0x0a, 0xe4, 0, 0, 0), /an epilog whose codes start at byte 8, past the end of them/],
    ])('says so for %s', (_, data, message) => {
        expect(parse(data).warnings).toEqual(expect.arrayContaining([expect.stringMatching(message)]));
    });

    it('stops at a chain of records that goes round', () => {
        const r = parse(x64(0x21, 0, 0, 0, 0x10, 0x10, 0, 0, 0x26, 0x10, 0, 0, 0x0c, 0x40, 0, 0));
        expect(fieldAt(record(r).children!, 'Goes on in').value).toBe('RVA 0x00001010');
    });
});
