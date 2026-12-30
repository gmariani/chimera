import { describe, expect, it } from 'vitest';
import type { Field, Parsed } from '../core/types';
import { allFields, expectTiled, fieldAt, says } from '../testing/fields.test-util';
import { windowsProgram } from '../testing/samples';
import pe from './pe';
import { typeName } from './pe-cxx';

const u32 = (...vs: number[]) => vs.flatMap((v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, v >>> 24]);
const parse = (data: Uint8Array) => pe.parse(data, { name: 'program.exe', names: [] }) as Parsed;
const pdata = (r: Parsed) => r.fields.find((f) => f.name === 'Section .pdata')!.children!;
const records = (r: Parsed) => pdata(r).find((f) => f.name.includes('C++ exception tables'))!.children!;
const named = (r: Parsed, name: string) => fieldAt(records(r), name);
const values = (f: Field) => f.children!.map((c) => `${c.name}: ${c.value}`);
/** Where the .pdata section's bytes start in the file, and its size's place in the section table. */
const place = (data: Uint8Array) => {
    const v = new DataView(data.buffer);
    const entry = v.getUint32(0x3c, true) + 24 + 240 + 3 * 40;
    return { at: v.getUint32(entry + 20, true), sizeAt: entry + 8, v };
};
/** The sample with some of .pdata's 32-bit numbers changed, by their RVA. */
const changed = (changes: Record<number, number>) => {
    const data = windowsProgram({ wide: true });
    const { at, v } = place(data);
    for (const [rva, value] of Object.entries(changes)) v.setUint32(at + Number(rva) - 0x4000, value >>> 0, true);
    return data;
};

/**
 * The sample made to call __CxxFrameHandler4, and one function, from 0x1010 to 0x1060, with these tables from 0x4020. The
 * bytes are what Visual C++ 2019 would write: see pack().
 */
function four(tables: number[]): Uint8Array {
    const data = windowsProgram({ wide: true });
    const name = '__C_specific_handler';
    const k = Array.from(data, (_, i) => i).find((i) => [...name].every((c, j) => data[i + j] === c.charCodeAt(0)))!;
    data.set(new Uint8Array(name.length), k);
    data.set(new TextEncoder().encode('__CxxFrameHandler4'), k);
    const { at, sizeAt, v } = place(data);
    // The table's one entry; its record (no codes); the handler's jump, and where the tables are.
    const bytes = [...u32(0x1010, 0x1060, 0x400c), 0x19, 0, 0, 0, ...u32(0x1028, 0x4020), 0, 0, 0, 0, ...new Array(4).fill(0), ...tables];
    data.fill(0, at, at + 0x200).set(bytes.slice(0, 0x200), at);
    v.setUint32(sizeAt, bytes.length, true);
    v.setUint32(v.getUint32(0x3c, true) + 24 + 112 + 28, 12, true);
    return data;
}
/** A number squeezed as __CxxFrameHandler4 has them: 7 bits in a byte, 14 in two, and so on. */
const pack = (v: number): number[] => {
    for (let size = 1; size < 5; size++) if (v < 2 ** (7 * size)) return Array.from({ length: size }, (_, i) => Math.floor((v * 2 ** size + (2 ** (size - 1) - 1)) / 2 ** (8 * i)) & 255);
    return [15, ...u32(v)];
};

describe('C++’s exception tables', () => {
    it('reads __CxxFrameHandler3’s: the clean-up, the tries, the catches and the states', () => {
        const r = parse(windowsProgram({ wide: true }));
        expect(r.warnings).toEqual([]);
        expect(named(r, 'C++ function for RVA 0x00001040').value).toBe('1 try block, catching const std::exception &');
        expect(values(named(r, 'Try blocks for RVA 0x00001040'))).toEqual(['Try 1: covers RVA 0x00001044 to 00001049; 1 catch']);
        expect(says(fieldAt(records(r), 'Catch blocks for RVA 0x00001040', 'Catch 1'))).toEqual({
            'How it’s caught': 'Constant, By reference',
            'Type at': 'RVA 0x00004108',
            'Exception goes to': '32 bytes up the frame',
            'Code at': 'RVA 0x00001050',
            'Frame kept at': '56 bytes up the frame',
        });
        expect(values(named(r, 'States by address for RVA 0x00001040'))).toEqual([
            'From RVA 0x00001040: Nothing left to do',
            'From RVA 0x00001044: State 0',
            'From RVA 0x00001049: Nothing left to do',
            'From RVA 0x00001050: State 1',
        ]);
        const group = pdata(r).find((f) => f.name.includes('C++'))!;
        expect(group.name).toBe('Unwind information, C++ exception tables and C++ types');
        expectTiled(group.children!, group.offset, group.offset + group.length);
        for (const f of allFields([group])) expect([f.name, !!f.note]).toEqual([f.name, true]);
    });

    it('reads __CxxFrameHandler4’s, squeezed', () => {
        // Clean-up and tries, C++ exceptions only: at 0x402d 3 states; at 0x4040 a try; at 0x4048 its catch; at 0x4058 the addresses.
        const at = (rva: number, ...bytes: number[]) => [rva, bytes] as const;
        const tables = new Array(0x60).fill(0);
        for (const [rva, bytes] of [
            at(0x4020, 0x38, ...u32(0x4030, 0x4044, 0x405c)),
            // State 0 destroys an object and is done; 1 has nothing to run, and goes on in 0 (6 bytes back); 2 runs code, and is done.
            at(0x4030, ...pack(3), ...pack((1 << 2) | 1), ...u32(0x1030), ...pack(0x28), ...pack(6 << 2), ...pack((9 << 2) | 3), ...u32(0x1030)),
            at(0x4044, ...pack(1), ...pack(1), ...pack(1), ...pack(2), ...u32(0x4050)),
            // Everything, at 0x1050; going on 0x1a in.
            at(0x4050, ...pack(1), 0x11, ...pack(0x40), ...u32(0x1050), ...pack(0x1a)),
            at(0x405c, ...pack(3), ...pack(4), ...pack(1), ...pack(8), ...pack(2), ...pack(0x34), ...pack(0)),
        ])
            tables.splice(rva - 0x4020, bytes.length, ...bytes);
        const r = parse(four(tables));
        expect(r.warnings).toEqual([]);
        expect(named(r, 'C++ function for RVA 0x00001010').value).toBe('1 try block, catching anything; 2 things to clean up');
        expect(values(named(r, 'Clean-up for RVA 0x00001010')).slice(1)).toEqual([
            'State 0: destroys an object with RVA 0x00001030, then nothing left to do',
            'State 1: nothing to do, then state 0',
            'State 2: runs RVA 0x00001030, then nothing left to do',
        ]);
        expect(fieldAt(records(r), 'Try blocks for RVA 0x00001010', 'Try 1').value).toBe('covers RVA 0x0000101C to 00001050');
        expect(fieldAt(records(r), 'Catch blocks for RVA 0x00001010', 'Catch 1', 'Goes on at 1').value).toBe('26 bytes in');
        expect(values(named(r, 'States by address for RVA 0x00001010')).slice(1)).toEqual([
            'Entry 1: From 4 bytes in: state 0',
            'Entry 2: From 12 bytes in: state 1',
            'Entry 3: From 64 bytes in: nothing left to do',
        ]);
        for (const f of allFields(records(r))) expect([f.name, !!f.note]).toEqual([f.name, true]);
    });

    it('reads squeezed numbers of every size', () => {
        for (const v of [5, 300, 70_000, 3_000_000, 0xf0000000]) {
            // A catch block's function: no tables but the addresses', and where its frame is kept.
            const r = parse(four([0x01, ...u32(0x4030), ...pack(v), ...new Array(11 - pack(v).length).fill(0), 0]));
            expect(fieldAt(records(r), 'C++ function for RVA 0x00001010', 'Frame kept at').value).toBe(`${v.toLocaleString('en-US')} bytes`);
        }
    });

    it('names types as C++ writes them', () => {
        for (const [mangled, name] of [
            ['.?AVexception@std@@', 'std::exception'],
            ['.?AUError@a@b@@', 'b::a::Error'],
            ['.H', 'int'],
            ['.PEBD', 'const char *'],
            ['.PEAVCException@@', 'CException *'],
            ['.PE$AAVException@Platform@@', 'Platform::Exception ^'],
            ['rust_panic', 'a Rust panic'],
            // Templates are left as they are.
            ['.?AV?$tag@H@std@@', '.?AV?$tag@H@std@@'],
        ])
            expect(typeName(mangled)).toBe(name);
    });

    it.each<[string, Uint8Array, RegExp]>([
        ['a table that isn’t in the file', changed({ 0x408c: 0x9000 }), /C\+\+’s clean-up table is said to be at RVA 0x00009000, which isn’t in the file/],
        ['more states than fit', changed({ 0x4088: 5000 }), /A C\+\+ clean-up table is said to have 5,000 entries, but at most \d+ fit/],
        ['a clean-up to a state there isn’t', changed({ 0x40ac: 7 }), /goes from state 0 to 7, which there isn’t/],
        ['a try with states there aren’t', changed({ 0x40c0: 9 }), /has states 0 to 9 and catches up to 1, which don’t fit the 2 states there are/],
        ['addresses out of order', changed({ 0x40ec: 0x1000 }), /isn’t sorted by address/],
        ['an address in a state there isn’t', changed({ 0x40f0: 6 }), /address table for RVA 0x00001040 has a state 6, which there isn’t/],
        ['squeezed addresses past the function', four([0, ...u32(0x4028), 0, 0, 0, ...pack(1), ...pack(500), ...pack(0)]), /goes 500 bytes in, past the function’s 80/],
        ['a squeezed clean-up that points into another', four([0x08, ...u32(0x402c, 0), 0, 0, 0, ...pack(2), ...pack(1 << 2), ...pack(0)]), /from state 1 to the middle of another/],
    ])('says so for %s', (_, data, message) => {
        expect(parse(data).warnings).toEqual(expect.arrayContaining([expect.stringMatching(message)]));
    });

    it('takes any bytes at all', () => {
        let seed = 11;
        const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) >>> 16;
        for (let i = 0; i < 1_500; i++) {
            const tables = Array.from({ length: 200 }, (_, k) => (k % 4 === 1 && next() & 1 ? 0x40 : next() & 3 ? next() & 255 : 0));
            tables[0] = 0x18 | (next() & 0x67);
            tables.splice(1, 12, ...u32(0x4030 + (next() % 64), 0x4030 + (next() % 64), 0x4030 + (next() % 64)));
            parse(four(tables));
        }
    });
});
