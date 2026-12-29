import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Parsed } from '../../core/types';
import { gameFile } from '../../testing/game-data';
import { expectTiled, fieldAt, says } from '../../testing/fields.test-util';
import { pif } from '../../testing/samples';
import { detect } from '../index';
import { inspect } from '../inspect';
import parser from './index';

const parse = (data: Uint8Array) => parser.parse(data, { name: 'x.pif', names: [] }) as Parsed;

describe('program information files (PIF)', () => {
    it('says what it runs, with what, and how', () => {
        const data = pif();
        expect(detect(data, 'program.pif').id).toBe('pif');
        const r = parse(data);
        expect(r.warnings).toEqual([]);
        expect(r.summary).toEqual(
            expect.arrayContaining([
                ['Title', 'Chimera'],
                ['Runs', 'CHIMERA.EXE'],
                // The enhanced-mode section's parameters, used instead of the basic one's.
                ['With', '/SAMPLE /386'],
                ['Starts in', 'C:\\CHIMERA'],
                ['Memory', '256 to 640 KB'],
                ['Screen', '25 rows × 80 columns, in a window'],
                ['Behind other programs', 'Keeps running'],
                ['Hot key', 'Ctrl+Alt+F5'],
                ['Icon', 'PIFMGR.DLL, number 12'],
                ['When it ends', 'The window closes'],
            ])
        );
        expectTiled(r.fields, 0, data.length);
    });

    it('breaks down each section’s settings', () => {
        const r = parse(pif());
        expect(fieldAt(r.fields, 'Basic section', 'Checksum').note).toMatch(/It matches/);
        const enhanced = fieldAt(r.fields, 'Settings: Windows 3 enhanced mode and later');
        expect(says(enhanced)).toMatchObject({
            'Memory, most': '640 KB',
            'Extended memory, least': '512 KB',
            Screen: 'Windows draws its text, Starts in text',
            'Hot key': 'F5',
            'Keys held with it': 'Ctrl+Alt',
        });
        // These bits are set when it's off.
        expect(says(fieldAt(enhanced.children!, 'Options'))).toMatchObject({ 'Alt+Tab goes to the program': 'Yes', 'Alt+Esc goes to the program': 'No', 'May use the high memory area': 'Yes' });
        expect(fieldAt(enhanced.children!, 'Screen', 'Watches text modes').value).toBe('No');
        const standard = fieldAt(r.fields, 'Settings: Windows 3 standard mode');
        expect(says(standard)).toMatchObject({ 'Extended memory, most': '512 KB', Options: 'Alt+Tab goes to the program', 'Serial ports': 'Takes over COM3' });
        const win95 = fieldAt(r.fields, 'Settings: Windows 95 and 98');
        expect(says(win95)['DPMI memory']).toBe('16,384 KB');
        expect(says(fieldAt(win95.children!, 'Keyboard'))).toMatchObject({ 'Wait after Alt': '5 ms', 'Give up pasting fast after': '1,000 ms', 'Empty answers after Enter': '10' });
        const window = fieldAt(win95.children!, 'Window');
        expect(window.value).toBe('80 × 50 characters');
        const { Left, Right } = says(fieldAt(window.children!, 'Where it was'));
        expect(Number(Right) - Number(Left)).toBe(Number(says(window).Width));
    });

    it('reads the files Windows NT sets up its DOS with, and NT 4’s names in Unicode', () => {
        const nt = new Uint8Array(0x8e);
        nt.set(new TextEncoder().encode('%SystemRoot%\\SYSTEM32\\CONFIG.NT'), 12);
        nt.set(new TextEncoder().encode('%SystemRoot%\\SYSTEM32\\AUTOEXEC.NT'), 76);
        const nt4 = new Uint8Array(0x68c);
        const wide = (at: number, s: string) => [...s].forEach((c, i) => (nt4[at + i * 2] = c.charCodeAt(0)));
        wide(4, 'RUN.BAT');
        wide(0x274, 'D:\\src\\run.pif');
        wide(0x3be, 'PIFMGR.DLL');
        const data = pif({
            sections: [
                ['WINDOWS NT  4.0', nt4],
                ['WINDOWS NT  3.1', nt],
            ],
        });
        const r = parse(data);
        expect(r.warnings).toEqual([]);
        expectTiled(r.fields, 0, data.length);
        expect(r.summary).toEqual(
            expect.arrayContaining([
                ['DOS set up by', '%SystemRoot%\\SYSTEM32\\CONFIG.NT and %SystemRoot%\\SYSTEM32\\AUTOEXEC.NT'],
                ['Saved as', 'D:\\src\\run.pif'],
                ['Icon', 'PIFMGR.DLL'],
            ])
        );
        expect(fieldAt(r.fields, 'Settings: Windows NT 4 and 2000', 'Program, in Unicode').value).toBe('RUN.BAT');
    });

    it('knows a section the PIF Editor switched off, by its name’s erased first letter', () => {
        const off = new Uint8Array(0x68);
        off.set([0x01, 0x02]);
        const data = pif({
            sections: [
                ['\0INDOWS 386 3.0', off],
                ['WINDOWS 286 3.0', 6],
            ],
        });
        expect(detect(data, null).id).toBe('pif');
        const r = parse(data);
        expect(r.warnings).toEqual([]);
        expect(fieldAt(r.fields, 'Section: Windows 3 enhanced mode and later').value).toBe('Switched off');
        // What it says isn't what the file does: the basic section's memory counts.
        expect(r.summary).toContainEqual(['Memory', '256 to 640 KB']);
    });

    it('says what a longer text left behind', () => {
        const data = pif();
        data.set(new TextEncoder().encode('GAME.EXE\0OLD\\CHIMERA.EXE'), 0x24);
        expect(fieldAt(parse(data).fields, 'Basic section', 'Program')).toMatchObject({ value: 'GAME.EXE', note: expect.stringContaining('left from a longer text: “OLD\\CHIMERA.EXE”') });
    });

    it('shows a section that overlaps another only once', () => {
        const data = pif();
        data.set([0, 0], 0x187 + 18); // the enhanced-mode settings, at the start of the file
        const r = parse(data);
        expect(r.warnings).toEqual([expect.stringContaining('“Settings: Windows 3 enhanced mode and later” overlaps'), expect.stringMatching(/aren't pointed to by any header/)]);
        expectTiled(r.fields, 0, data.length);
    });

    it('says what doesn’t fit', async () => {
        expect(parse(pif({ sections: [['WINDOWS 386 3.0', 0x40]] })).warnings).toEqual(['The "WINDOWS 386 3.0" section is 64 bytes; it\'s always 104 bytes.']);
        expect(parse(pif({ sections: [['WINDOWS 999 9.9', 4]] })).warnings).toEqual(['There\'s a section "WINDOWS 999 9.9", which no Windows defines; none would read it.']);
        // No list of sections after the basic one: not a PIF (by content), and refused as one.
        const plain = Uint8Array.from([...pif().subarray(0, 0x171), ...new Array(40).fill(7)]);
        expect(detect(plain, null).id).not.toBe('pif');
        expect(() => parse(plain)).toThrow(/no list of sections/);
        // After the last section: the usual check.
        const r = await inspect(Uint8Array.from([...pif(), ...new TextEncoder().encode('MZ payload')]), { name: 'x.pif', names: [] });
        expect(r.format.id).toBe('pif');
        expect(r.checks[0]).toMatchObject({ level: 'danger' });
        expect(r.checks[0].text).toMatch(/10 bytes after the end/);
    });

    it('calls out a program named .pif: Windows runs it as one', async () => {
        const program = new Uint8Array(512);
        program.set(new TextEncoder().encode('MZ'), 0);
        program[0x3c] = 0x40;
        program.set(new TextEncoder().encode('PE\0\0'), 0x40);
        program.set([0x4c, 0x01], 0x44);
        const r = await inspect(program, { name: 'readme.pif', names: [] });
        expect(r.checks.some((c) => c.level === 'danger')).toBe(true);
    });

    // Dune II's, from wherever it's installed (npm run test:setup).
    const DUNE = gameFile('dune2', 'DUNE2.PIF') ?? '';
    it.skipIf(!DUNE)('reads Dune II’s DUNE2.PIF', () => {
        const r = parse(new Uint8Array(readFileSync(DUNE)));
        expect(r.warnings).toEqual([]);
        expect(r.summary).toEqual(
            expect.arrayContaining([
                ['Title', 'Dune II'],
                ['Runs', 'DUNE2.EXE'],
                ['Starts in', 'f:\\games\\dune2'],
            ])
        );
        const win95 = fieldAt(r.fields, 'Settings: Windows 95 and 98').children!;
        expect(fieldAt(win95, 'Program', 'Icon’s file').value).toBe('PIFMGR.DLL');
        expect(fieldAt(win95, 'Font', 'TrueType font').value).toBe('Lucida Console');
    });
});
