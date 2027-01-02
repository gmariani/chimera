import { describe, expect, it } from 'vitest';
import type { Field, Parsed } from '../core/types';
import { windowsProgram } from '../testing/samples';
import { inspect } from './inspect';
import { lockNote } from './locknote.test-util';
import pe from './pe';

const parse = (data: Uint8Array, password?: string) => pe.parse(data, { name: 'note.exe', names: [], password }) as Parsed;
const find = (fields: Field[], name: string): Field | undefined => {
    for (const f of fields) {
        const found = f.name === name ? f : find(f.children ?? [], name);
        if (found) return found;
    }
};
const holds = (r: Parsed) => Object.fromEntries(r.summary).Holds;
const note = 'Grüße.\r\nThe second line.';
const why = 'It holds a note encrypted by LockNote. With the password, it’s decrypted here, in your browser, and shown.';

describe('A note kept in LockNote’s program', () => {
    it('is named, with its parts, before there’s a password', async () => {
        const inspected = await inspect(windowsProgram({ payload: lockNote(note, 'p') }), { name: 'note.exe', names: [] });
        const r = inspected.parsed;
        expect([inspected.checks, r.warnings, r.locked]).toEqual([[], [], { why }]);
        // 25 bytes of text, in two blocks of 16.
        expect(holds(r)).toBe('A note encrypted by LockNote, 16 to 31 bytes of text');
        const f = find(r.fields, 'PAYLOAD CONTENT')!;
        expect(f.children!.map((c) => [c.name, c.length])).toEqual([
            ['Salt', 32],
            ['Note', 64],
            ['Starting point', 32],
            ['Authentication code', 64],
            ['End', 1],
        ]);
        expect(f.children!.reduce((n, c) => n + c.length, 0)).toBe(f.length);
    });

    it('opens with its password, and only that', () => {
        for (const [text, password] of [
            [note, 'chimera'],
            ['', 'Passwörter'],
            ['sixteen bytes ok', 'p'],
        ]) {
            const data = windowsProgram({ payload: lockNote(text, password) });
            const r = parse(data, password);
            expect([r.locked, r.warnings]).toEqual([undefined, []]);
            // Before the program's own parts.
            expect(r.preview?.kind === 'stack' && r.preview.items[0]).toMatchObject({ title: 'The note', preview: { kind: 'text', text } });
            expect(new TextDecoder().decode(r.entries!.find((e) => e.name === 'note.txt')!.data)).toBe(text);
            expect(parse(data, `${password} `).locked).toEqual({ why, wrong: true });
        }
    });

    it('isn’t opened when it was changed', () => {
        const payload = lockNote(note, 'p');
        payload[40] = payload[40] === 0x30 ? 0x31 : 0x30;
        expect(parse(windowsProgram({ payload }), 'p').locked?.wrong).toBe(true);
    });

    it('is told from a resource of the same name that holds something else', () => {
        const digits = (n: number) => [...Array(n).fill(0x41), 0];
        expect(holds(parse(windowsProgram({ payload: digits(2 * 85) })))).toBe('What looks like an encrypted LockNote note, not laid out as LockNote 2 does it');
        for (const payload of [digits(128), digits(201), [...digits(200).slice(0, 199), 0x47, 0]]) {
            const r = parse(windowsProgram({ payload }), 'p');
            expect([holds(r), r.locked]).toEqual([undefined, undefined]);
        }
    });

    it('says the program’s signature is gone: as it always is from LockNote, and a warning in any other program', () => {
        const signed = (data: Uint8Array) => {
            const v = new DataView(data.buffer);
            v.setUint32(0x80 + 24 + 96 + 4 * 8, 0x608, true);
            v.setUint32(0x80 + 24 + 96 + 4 * 8 + 4, 11392, true);
            return data;
        };
        const saved = parse(signed(windowsProgram({ payload: lockNote(note, 'p') })));
        expect([saved.warnings, Object.fromEntries(saved.summary).Signed]).toEqual([
            [],
            'No longer: saving a note in it took Steganos’s signature off, as always, so Windows can’t tell whether the program was changed',
        ]);
        expect(parse(signed(windowsProgram())).warnings).toEqual([
            'It was signed, but changed since: where its signature should be (1,544) is now part of .rsrc. So nothing vouches for the program, or for who made it.',
        ]);
    });
});
