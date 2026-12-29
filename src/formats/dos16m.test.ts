import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Parsed } from '../core/types';
import { expectTiled, fieldAt, says } from '../testing/fields.test-util';
import { gameDir } from '../testing/game-data';
import { dos4gwProgram } from '../testing/samples';
import module from './dos16m-module';
import { detect } from './index';
import { inspect } from './inspect';
import mz from './mz';

const parse = (data: Uint8Array, name = 'program.exe') => mz.parse(data, { name, names: [] }) as Parsed;
/** Where the sample's parts are: the loader is 33 bytes, the module's header 176, its two descriptors 16, its code 16 and its relocations 6. */
const MODULE = 33;
const PROGRAM = MODULE + 0xb0 + 16 + 16 + 6;

describe('DOS/16M and DOS/4GW', () => {
    it('reads the modules bound after the loader, and the program they run, marking every byte', async () => {
        const data = dos4gwProgram();
        const inspected = await inspect(data, { name: 'program.exe', names: [] });
        expect(inspected.checks).toEqual([]);
        const r = inspected.parsed;
        expect(r.warnings).toEqual([]);
        expect(r.title).toBe('32-bit DOS program, with DOS/16M');
        expect(r.summary).toContainEqual(['Extender', 'VMM.EXP (virtual memory)']);
        expect(r.summary).toContainEqual(['Runs', `PROGRAM, a 32-bit program (LE), bound after them at ${PROGRAM}`]);
        // And what that program is, as the LE reader has it.
        expect(r.summary).toContainEqual(['Fixups', '2: 1 inside the program, 1 imported by number']);
        expect(r.fields.slice(-2).map((f) => [f.name, f.offset, f.length])).toEqual([
            ['DOS/16M module VMM.EXP', MODULE, PROGRAM - MODULE],
            ['Bound program', PROGRAM, data.length - PROGRAM],
        ]);
        expect(
            r.fields
                .at(-1)!
                .children!.slice(0, 2)
                .map((f) => [f.name, f.offset])
        ).toEqual([
            ['DOS header and stub', PROGRAM],
            ['LE header', PROGRAM + 0x40],
        ]);
        expect(r.fields.reduce((n, f) => n + f.length, 0)).toBe(data.length);
        expect(r.entries!.map((e) => [e.label, e.offset, e.size])).toEqual([
            ['VMM.EXP', MODULE, PROGRAM - MODULE],
            ['program-program.exe', PROGRAM, data.length - PROGRAM],
            ['program-program-object-1-code.bin', data.length - 4096 - 16, 4096],
            ['program-program-object-2-data.bin', data.length - 16, 16],
        ]);
    });

    it('reads a module’s segments and the places in them to correct', () => {
        const inside = fieldAt(parse(dos4gwProgram()).fields, 'DOS/16M module VMM.EXP');
        expectTiled(inside.children!, MODULE, PROGRAM);
        expect(says(inside)).toEqual({ Header: 'VMM.EXP', 'Descriptor table': '2 segments', 'Segment 0x0080': '16 bytes', 'Segment 0x0088': '1 place to correct' });
        expect(says(fieldAt(inside.children!, 'Header'))).toMatchObject({ 'Least memory': '4 KB', 'Made with': 'GLU (2072)', 'Next module': `At byte ${PROGRAM}` });
        expect(fieldAt(inside.children!, 'Descriptor table', 'Segment 0x0080').value).toBe('Code, 16 bytes');
        expect(fieldAt(inside.children!, 'Segment 0x0088', 'In segment 0x0080', 'Place').value).toBe('0x0004');
        // A table that says more than the module has: its bytes are kept whole.
        const wrong = dos4gwProgram();
        wrong.set([0xff, 0xff], MODULE + 0xb0);
        expect(says(fieldAt(parse(wrong).fields, 'DOS/16M module VMM.EXP'))).toEqual({ Header: 'VMM.EXP', Module: '38 bytes' });
    });

    it('opens a module saved on its own', async () => {
        const saved = dos4gwProgram().subarray(MODULE, PROGRAM);
        expect(detect(saved, 'VMM.EXP').id).toBe('dos16m');
        const opened = await inspect(saved, { name: 'VMM.EXP', names: [] });
        expect(opened.checks).toEqual([]);
        expect(opened.parsed.warnings).toEqual([]);
        expect(opened.parsed.summary).toEqual([
            ['Name', 'VMM.EXP'],
            ['What', 'virtual memory manager'],
        ]);
        // "BW" alone isn't enough: the header has to name an .EXP.
        const other = saved.slice();
        other.set([0x41, 0x42, 0], 0x70);
        expect(detect(other, null).id).not.toBe('dos16m');
        expect(() => module.parse(other, { name: null, names: [] })).toThrow('This isn’t a DOS/16M module');
    });

    it('says when a module points somewhere it can’t be', () => {
        const back = dos4gwProgram();
        new DataView(back.buffer).setUint32(MODULE + 0x1c, 10, true);
        expect(parse(back).warnings).toEqual(['VMM.EXP says the next one is at 10, not after it: it’s taken to run to the end.']);
        const past = dos4gwProgram();
        new DataView(past.buffer).setUint32(MODULE + 0x1c, 99999, true);
        expect(parse(past).warnings).toEqual(['VMM.EXP says the next one is at 99,999, past the end of the file: it’s taken to run to the end.']);
        expect(parse(past).fields.at(-1)).toMatchObject({ name: 'DOS/16M module VMM.EXP', length: past.length - MODULE });
    });
});

const CNC = gameDir('cncRemastered');
describe.skipIf(!CNC)('the readme viewer and installers Westwood bound to DOS/4GW', () => {
    it('reads their extender and the program it runs, with nothing to warn about', async () => {
        for (const [path, modules, at, code] of [
            ['RED_ALERT/COUNTERSTRIKE/README.EXE', ['VMM.EXP', '4GWPRO.EXP'], 217764, 229556],
            ['TIBERIAN_DAWN/CD1/README.EXE', ['VMM.EXP', '4GWPRO.EXP'], 217764, 229556],
            ['TIBERIAN_DAWN/CD1/_SETUP.EXE', ['VMM.EXP', '4GWPRO.EXP'], 217764, 228596],
            ['RED_ALERT/COUNTERSTRIKE/SETUP/LICENSE.EXE', ['CFG4GPRO.EXP', 'VMM.EXP', '4GWPRO.EXP'], 232804, 245468],
        ] as const) {
            const data = new Uint8Array(readFileSync(join(CNC!, path)));
            const r = await inspect(data, { name: path, names: [] });
            expect(r.checks, path).toEqual([]);
            expect(r.parsed.warnings, path).toEqual([]);
            expect(r.parsed.title, path).toBe('32-bit DOS program, with DOS/4GW');
            expect(
                r.parsed.entries!.slice(0, modules.length).map((e) => e.label),
                path
            ).toEqual(modules);
            // Every module's segments end exactly where what follows it starts.
            for (const name of modules) {
                const inside = fieldAt(r.parsed.fields, `DOS/16M module ${name}`);
                expect(inside.children![1].name, path).toBe('Descriptor table');
                expect(inside.children!.at(-1)!.name, path).toMatch(/^Segment 0x/);
                expectTiled(inside.children!, inside.offset, inside.offset + inside.length);
            }
            const bound = r.parsed.fields.at(-1)!;
            expect([bound.name, bound.offset, bound.children!.find((f) => f.name === 'LE header')!.offset], path).toEqual(['Bound program', at, code]);
            expect(
                r.parsed.fields.reduce((n, f) => n + f.length, 0),
                path
            ).toBe(data.length);
        }
    });
});
