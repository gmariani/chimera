import { describe, expect, it } from 'vitest';
import type { Field, Parsed } from '../../core/types';
import { compoundFile, type CompoundItem, excelWorkbook, presentation, PRESENTATION_TEXT, word6Document, WORD_TEXT, word97Document } from '../../testing/samples';
import cfb from './index';
import { passwordBytes, xorCheck } from './legacy-crypt';
import { lockCryptoApi, lockRc4, lockXor, type OldLock } from './legacy-crypt.test-util';
import stream from './stream';

/** Files up to 2003 with a password. What locks them is legacy-crypt.test-util.ts, with Node's hashes; real files were checked by hand (see SOURCES.md). */
const parse = (data: Uint8Array, password?: string, name = 'a.doc') => cfb.parse(data, { name, names: [], password }) as Parsed;
const summary = (r: Parsed) => Object.fromEntries(r.summary);
const flat = (fields: Field[] = []): Field[] => fields.flatMap((f) => [f, ...flat(f.children)]);
const items = (r: Parsed) => (r.preview?.kind === 'stack' ? r.preview.items : []);
const text = (r: Parsed, title: string) => {
    const p = items(r).find((i) => i.title === title)?.preview;
    return p?.kind === 'text' ? p.text : undefined;
};
const cells = (r: Parsed) => items(r).flatMap((i) => (i.preview.kind === 'table' && i.title.startsWith('Sheet') ? [i.preview.rows.map((x) => x.cells)] : []));
const entry = (r: Parsed, label: string) => r.entries!.find((e) => e.label === label)!;
/** The fields cover the file, in order, each parent its children's bytes. */
const covered = (r: Parsed) => {
    let at = 0;
    for (const f of r.fields!) {
        expect(f.offset).toBe(at);
        at += f.length;
    }
    expect(at).toBe(r.end);
};
/** A stream's fields cover the stream. */
const tiled = (r: Parsed) => {
    let at = 0;
    for (const f of r.fields!) {
        expect(f.offset).toBe(at);
        at += f.length;
    }
    expect(at).toBe(r.end);
};

const LOCKS: [string, (password: string) => OldLock, string][] = [
    ['XOR obfuscation', lockXor, 'XOR obfuscation: 16 bytes made from the password, over and over'],
    ['RC4', lockRc4, 'RC4 with a 40-bit key'],
    ['the CryptoAPI’s RC4', (p) => lockCryptoApi(p), 'RC4 with a 128-bit key, by the Windows CryptoAPI'],
    ['the CryptoAPI’s RC4 with a short key', (p) => lockCryptoApi(p, { keyBits: 40 }), 'RC4 with a 40-bit key, by the Windows CryptoAPI'],
    ['the CryptoAPI’s RC4 with a 56-bit key', (p) => lockCryptoApi(p, { keyBits: 56 }), 'RC4 with a 56-bit key, by the Windows CryptoAPI'],
];
const WHY = { why: 'It’s encrypted. With its password, it’s decrypted here, in your browser, and shown.' };

describe.each(LOCKS)('%s', (_, lock, how) => {
    it('opens a Word document', () => {
        const data = word97Document([], lock('goat'));
        const plain = parse(word97Document());
        const r = parse(data, 'goat');
        expect(r.warnings).toEqual([]);
        expect(r.locked).toBeUndefined();
        expect(r.title).toBe(`${plain.title}, encrypted`);
        expect(text(r, 'Text')).toBe(text(plain, 'Text'));
        expect(summary(r)).toMatchObject({ Encrypted: how, Password: 'the one given opens it', Characters: summary(plain).Characters });
        covered(r);
        const terms = (x: Parsed) =>
            flat(x.fields)
                .map((f) => f.term)
                .filter(Boolean);
        for (const t of ['ChpxFkp', 'Pcd', 'SttbfFfn', 'cbRgFcLcb']) expect(terms(r)).toContain(t);
        expect(flat(r.fields).some((f) => f.name === 'Encrypted' && f.note?.startsWith('Can’t'))).toBe(false);
    });

    it('opens an Excel workbook', () => {
        const r = parse(excelWorkbook({ lock: lock('goat') }), 'goat', 'a.xls');
        expect(r.warnings).toEqual([]);
        expect(cells(r)).toEqual(cells(parse(excelWorkbook())));
        expect(cells(r)[0].length).toBe(3);
        expect(summary(r)).toMatchObject({ Encrypted: how, Sheets: '1: Sheet1' });
        covered(r);
    });

    it('asks for the password, and says when it’s wrong', () => {
        for (const data of [word97Document([], lock('goat')), excelWorkbook({ lock: lock('goat') })]) {
            const r = parse(data);
            expect(r.locked).toEqual(WHY);
            expect(r.warnings).toEqual([]);
            expect(summary(r)).toMatchObject({ Encrypted: how });
            expect(items(r)).toEqual([]);
            covered(r);
            for (const wrong of ['Goat', '', 'a much longer password than it is']) expect(parse(data, wrong).locked).toEqual({ ...WHY, wrong: true });
        }
    });
});

describe('PowerPoint 97 to 2003 with a password', () => {
    it.each([40, 56, 128])('opens one with a %i-bit key', (keyBits) => {
        const r = parse(presentation({ lock: lockCryptoApi('goat', { keyBits }) }), 'goat', 'a.ppt');
        const plain = parse(presentation(), undefined, 'a.ppt');
        expect(r.warnings).toEqual(plain.warnings);
        expect(text(r, 'Slides’ text')).toBe(PRESENTATION_TEXT);
        expect(entry(r, 'Picture 1.png').data).toEqual(entry(plain, 'Picture 1.png').data);
        expect(entry(r, 'Macros/VBA/Module1.bas').data).toEqual(entry(plain, 'Macros/VBA/Module1.bas').data);
        covered(r);
    });

    it('leaves what’s encrypted whole without the password, and says how it’s done', () => {
        const r = parse(presentation({ lock: lockCryptoApi('goat', { properties: true }) }), undefined, 'a.ppt');
        expect(r.locked).toEqual(WHY);
        expect(r.warnings).toEqual([]);
        expect(r.summary.filter(([k]) => k === 'Encrypted')).toEqual([['Encrypted', 'RC4 with a 128-bit key, by the Windows CryptoAPI']]);
        covered(r);
        const fields = flat(r.fields);
        expect(fields.find((f) => f.name === 'Object 1, encrypted')).toBeTruthy();
        expect(fields.find((f) => f.term === 'EncryptedVerifierHash')!.length).toBe(20);
    });

    it('reads the properties that are encrypted in a stream of their own', () => {
        const r = parse(presentation({ lock: lockCryptoApi('goat', { properties: true }) }), 'goat', 'a.ppt');
        expect(summary(r)).toMatchObject({ Title: 'Chimera sample', Author: 'Ace', Program: 'Microsoft PowerPoint' });
        expect(entry(r, 'EncryptedSummary: [5]SummaryInformation').format).toBe('ole-properties');
        const kept = stream.parse(entry(r, 'EncryptedSummary').data, {
            name: null,
            names: [],
            inside: { name: 'a.ppt', data: presentation({ lock: lockCryptoApi('goat', { properties: true }) }), entry: 'EncryptedSummary', password: 'goat' },
        }) as Parsed;
        tiled(kept);
        const fields = flat(kept.fields);
        expect(fields.find((f) => f.term === 'EncryptedStreamDescriptorCount')!.value).toBe('1');
        const title = fields.find((f) => f.value === '“Chimera sample”' || f.value === 'Chimera sample')!;
        expect(title.offset).toBeGreaterThan(8);
    });

    it('opens the one built into PowerPoint without asking', () => {
        const r = parse(presentation({ lock: lockCryptoApi('/01Hannes Ruescher/01') }), undefined, 'a.ppt');
        expect(r.locked).toBeUndefined();
        expect(r.alerts).toEqual([expect.stringMatching(/^It’s encrypted with the password built into PowerPoint, “\/01Hannes Ruescher\/01”/)]);
    });
});

describe('older files with a password', () => {
    it('opens a Word 6.0 document, whose FIB is plain for less of it', () => {
        const r = parse(word6Document([], lockXor('goat')), 'goat');
        expect(r.warnings).toEqual([]);
        expect(text(r, 'Text')).toBe(text(parse(word6Document()), 'Text'));
        expect(text(r, 'Text')).toContain(WORD_TEXT[0].trim());
        expect(parse(word6Document([], lockXor('goat'))).locked).toEqual(WHY);
        covered(r);
    });

    it('opens Excel’s own password without asking, and only in a workbook', () => {
        const r = parse(excelWorkbook({ lock: lockRc4('VelvetSweatshop') }), undefined, 'a.xls');
        expect(r.alerts).toEqual([expect.stringContaining('It’s encrypted with the password built into Excel, “VelvetSweatshop”')]);
        expect(summary(r).Password).toBe('“VelvetSweatshop”, which is built into Excel');
        expect(cells(r).length).toBe(1);
        expect(parse(word97Document([], lockRc4('VelvetSweatshop'))).locked).toEqual(WHY);
    });

    it('takes an XOR password of 15 characters, cuts a longer one there, and tries both ways of writing it in bytes', () => {
        const long = 'abcdefghijklmno';
        const data = excelWorkbook({ lock: lockXor(long) });
        expect(parse(data, long, 'a.xls').locked).toBeUndefined();
        expect(parse(data, `${long}pq`, 'a.xls').locked).toBeUndefined();
        expect(passwordBytes('pâ€')).toEqual([
            [0x70, 0xe2, 0xac],
            [0x70, 0xe2, 0x80],
        ]);
        expect(passwordBytes('\u0100')).toEqual([[1]]);
        expect(xorCheck([])).toEqual({ key: 0, check: 0 });
    });

    it('shows one of its streams decrypted, opened by itself', () => {
        const file = word97Document([], lockRc4('goat'));
        const r = parse(file, 'goat');
        const e = entry(r, '1Table');
        expect(e.format).toBe('ole-stream');
        const page = stream.parse(e.data, { name: null, names: [], inside: { name: 'a.doc', data: file, entry: '1Table', password: 'goat' } }) as Parsed;
        expect(flat(page.fields).some((f) => f.term === 'Pcd')).toBe(true);
        expect(flat(page.fields).some((f) => f.term === 'EncryptionHeader')).toBe(true);
        tiled(page);
    });
});

describe('files whose password can’t be tried, or that aren’t what they say', () => {
    const warned = (data: Uint8Array, name = 'a.xls', password?: string) => {
        const r = parse(data, password, name);
        expect(r.locked).toBeUndefined();
        covered(r);
        return r.warnings;
    };
    const but = (lock: OldLock, change: (header: number[]) => number[]): OldLock => ({ ...lock, header: change([...lock.header]) });
    it.each<[string, OldLock, string]>([
        ['another cipher', lockCryptoApi('x', { cipher: 0x6602 }), 'it’s encrypted with RC2, and Office uses only RC4 for these files'],
        ['a cipher nobody knows', lockCryptoApi('x', { cipher: 0x1234 }), 'it’s encrypted with cipher 0x1234'],
        ['a key of no size there is', lockCryptoApi('x', { keyBits: 136 }), 'it says its key is 136 bits, and one is 40 to 128, by eights'],
        ['another version', but(lockRc4('x'), (h) => [9, ...h.slice(1)]), 'its encryption is version 9.1'],
        ['a header cut short', but(lockRc4('x'), (h) => h.slice(0, 30)), 'its encryption header ends before what checks a password'],
        ['a CryptoAPI header that says it’s huge', but(lockCryptoApi('x'), (h) => h.map((v, i) => (i >= 8 && i < 12 ? 0xff : v))), 'its encryption header ends before what checks a password'],
    ])('says so for %s', (_, lock, why) => {
        expect(warned(excelWorkbook({ lock }))).toContainEqual(expect.stringContaining(`It’s encrypted, and can’t be opened here: ${why}`));
    });

    it('says so when what says how is missing', () => {
        const doc = word97Document([], lockRc4('goat'));
        const items = parse(doc)
            .entries!.filter((e) => e.label === 'WordDocument')
            .map((e): CompoundItem => ({ name: e.label, data: e.data }))
            .concat({ name: 'small', data: new Uint8Array(8) });
        expect(warned(compoundFile(items), 'a.doc')).toContainEqual(expect.stringContaining('the 1Table stream, which starts with how, isn’t in the file'));
        const ppt = parse(presentation({ lock: lockCryptoApi('goat') }), undefined, 'a.ppt').entries!;
        const main = entry({ entries: ppt } as Parsed, 'PowerPoint Document').data.slice();
        const session = main.findIndex((v, i) => v === 0x14 && main[i + 1] === 0x2f && main[i - 2] === 0x0f);
        main[session] = 0x15;
        const broken = compoundFile([
            { name: 'Current User', data: entry({ entries: ppt } as Parsed, 'Current User').data },
            { name: 'PowerPoint Document', data: main },
        ]);
        expect(warned(broken, 'a.ppt')).toContainEqual(expect.stringContaining('the record that says how isn’t where its last save says'));
    });

    it('says when a workbook’s way of encrypting has no number it knows, or its record is cut short', () => {
        const data = excelWorkbook({ lock: lockRc4('x') });
        const at = data.findIndex((v, i) => v === 0x2f && data[i + 1] === 0 && data[i + 2] === 54);
        data[at + 4] = 7;
        expect(warned(data)).toContainEqual(expect.stringContaining('it says it’s encrypted in a way numbered 7'));
        expect(warned(excelWorkbook({ lock: { ...lockXor('x'), header: [1] } }))).toContainEqual(expect.stringContaining('its encryption record ends before what checks a password'));
    });

    it('survives a list of encrypted properties that isn’t one', () => {
        const lock = lockCryptoApi('goat', { properties: true });
        const items = parse(presentation({ lock }), undefined, 'a.ppt').entries!;
        const open = (change: (d: number[]) => number[]) => {
            const raw = Array.from(entry({ entries: items } as Parsed, 'EncryptedSummary').data);
            const again = ['Current User', 'PowerPoint Document', 'Pictures'].map((name) => ({ name, data: entry({ entries: items } as Parsed, name).data }));
            const r = parse(compoundFile([...again, { name: 'EncryptedSummary', data: Uint8Array.from(change(raw)) }]), 'goat', 'a.ppt');
            covered(r);
            return r.warnings.join('\n');
        };
        const list = (at: number, ...values: number[]) => [...lock.block(0, [at & 0xff, at >> 8, 0, 0, 200, 0, 0, 0]), ...lock.block(0, values)];
        expect(open((d) => d.slice(0, 6))).toContain('ends before it says where they are');
        expect(open((d) => [...list(5000), ...d.slice(8)])).toContain('says its list is past its own end');
        // Two streams at one place, and one past the end: neither may be read twice, or at all.
        const one = (at: number, size: number) => [at, 0, 0, 0, size, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0];
        expect(open(() => list(8, 3, 0, 0, 0, ...one(8, 9), ...one(8, 9), ...one(0, 255)))).toMatch(/3 streams kept with its encrypted properties are said to be where there isn’t one/);
        expect(open(() => list(8, 0xff, 0xff, 0xff, 0xff, ...one(70, 1)))).toContain('4,294,967,295 streams, but there’s room for 1');
    });

    it('says so when a document kept in another is encrypted', () => {
        const book = parse(excelWorkbook({ lock: lockRc4('x') }), undefined, 'a.xls').entries!.find((e) => e.label === 'Workbook')!;
        const r = parse(word97Document([{ name: 'ObjectPool', items: [{ name: '_1', items: [{ name: 'Workbook', data: book.data }] }] }]));
        expect(r.warnings).toEqual(['The document in “ObjectPool/_1/Workbook” is encrypted: what’s in it can’t be read without its password.']);
        expect(r.locked).toBeUndefined();
    });
});
