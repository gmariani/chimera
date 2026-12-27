import { describe, expect, it } from 'vitest';
import { field } from '../core/bytes';
import { Listed } from '../core/listed';
import type { Parsed } from '../core/types';
import { allFields, expectTiled, fieldAt, says } from '../testing/fields.test-util';
import { bigArchive, cabinet, isoImage, isoRockRidge, samples } from '../testing/samples';
import big from './big';
import cab from './cab';
import { FORMATS } from './index';
import iso from './iso';
import rtpatch from './rtpatch';

const text = (s: string) => Array.from(new TextEncoder().encode(s));
const u16 = (v: number) => [v & 255, (v >>> 8) & 255];
const u32 = (v: number) => [...u16(v & 0xffff), ...u16(v >>> 16)];
const both32 = (v: number) => [...u32(v), ...u32(v).reverse()];
const sample = (name: string) => samples().find((s) => s.name === name)!.data;

const ARCHIVES = ['cab', 'big', 'pak', 'meg', 'mix', 'refpack', 'iso', 'cd-raw', 'cue', 'installshield-z', 'installshield-ins', 'installshield-pkg', 'installshield-engine', 'rtpatch'];
/** Bits and parts whose names say all there is to: who may read a file, what a folder's or file's attributes are. */
const PLAIN = /can (read|write to|run) it|^Runs as its|^(Read-only|Hidden|System|To be backed up|Made|Changed|Last read|Attributes changed|Backed up|Out of date from|Good from|Reserved)$/;

describe('The fields of an archive', () => {
    it.each(
        samples()
            .filter((s) => ARCHIVES.includes(s.format))
            .map((s) => [s.name, s] as const)
    )('%s: fill it, each with a note', async (name, s) => {
        const parser = await FORMATS.find((f) => f.id === s.format)!.load();
        const r = (await parser.parse(s.data, { name, names: [] })) as Parsed;
        expectTiled(r.fields, 0, r.end ?? s.data.length);
        // A signature after a cabinet's end is another reader's (pkcs7.ts).
        const own = allFields(r.fields.filter((f) => f.name !== 'Signature'));
        expect(own.filter((f) => !f.note && !PLAIN.test(f.name)).map((f) => `${f.name} (${f.term ?? 'no term'})`)).toEqual([]);
    });
});

describe('A long list of fields', () => {
    const whole = (i: number) => field(`File ${i}`, i * 10, 10, '', 'A file.');
    const parts = (i: number) => () => [field('Name', i * 10, 5), field('Size', i * 10 + 5, 5)];

    it('leaves out parts, then says how many files are left, when there are too many', () => {
        const listed = new Listed('More files', 'record', { fields: 6, files: 4 });
        for (let i = 0; i < 7; i++) listed.add(whole(i), parts(i));
        expect(listed.fields.map((f) => [f.name, f.children?.length ?? 0, f.length])).toEqual([
            ['File 0', 2, 10],
            ['File 1', 2, 10],
            ['File 2', 0, 10],
            ['File 3', 0, 10],
            ['More files', 0, 30],
        ]);
        expect(listed.fields[2].note).toBe('A file. Its parts aren’t shown: the archive has too many files to show them all.');
        expect(listed.fields[4]).toMatchObject({ value: '3 more', term: 'record' });
        expect(listed.spare).toEqual({ fields: 0, files: 0 });
    });
});

describe('A cabinet’s fields', () => {
    const parse = (data: Uint8Array) => cab.parse(data, { name: 'set.cab', names: [] }) as Parsed;

    /** An uncompressed cabinet: each folder's blocks (its data, and the size it says it is), and its files. `next` names the cabinet after it. */
    function make({
        next = false,
        folders,
        files,
        shared = false,
    }: {
        next?: boolean;
        folders: [number[], number][][];
        files: { name: string; size: number; offset: number; folder: number }[];
        shared?: boolean;
    }): Uint8Array {
        const names = next ? [...text('set2.cab'), 0, ...text('Disk 2'), 0] : [];
        const filesAt = 36 + names.length + folders.length * 8;
        const entries = files.flatMap((f) => [...u32(f.size), ...u32(f.offset), ...u16(f.folder), ...u16(0x2297), ...u16(0x7045), ...u16(0x20), ...text(f.name), 0]);
        const blocks = folders.map((f) => f.flatMap(([data, size]) => [...u32(0), ...u16(data.length), ...u16(size), ...data]));
        let at = filesAt + entries.length;
        const first = at;
        const folderBytes = folders.flatMap((f, i) => {
            const here = shared ? first : at;
            at += blocks[i].length;
            return [...u32(here), ...u16(f.length), ...u16(0)];
        });
        const end = shared ? first + blocks[0].length : at;
        const header = [...text('MSCF'), ...u32(0), ...u32(end), ...u32(0), ...u32(filesAt), ...u32(0), 3, 1, ...u16(folders.length), ...u16(files.length), ...u16(next ? 2 : 0), ...u16(1), ...u16(0)];
        return Uint8Array.from([...header, ...names, ...folderBytes, ...entries, ...(shared ? blocks[0] : blocks.flat())]);
    }

    it('go by the specification’s names, and say what the numbers mean', () => {
        const r = parse(cabinet());
        const readme = says(fieldAt(r.fields, 'Files', 'readme.txt'));
        expect(readme).toMatchObject({ Size: '25 bytes', Folder: '0 (folder 1)', Date: '1997-04-23 (Wednesday)', Time: '14:02:10', Attributes: 'To be backed up' });
        const block = fieldAt(r.fields, 'Folder 2’s data', 'Block 1');
        expect(block.children!.map((c) => c.term)).toEqual(['csum', 'cbData', 'cbUncomp', 'MSZIP signature', 'Compressed data']);
    });

    it('take a last block that goes on in the next cabinet quietly', () => {
        const r = parse(
            make({
                next: true,
                folders: [
                    [
                        [text('Whole.'), 6],
                        [text('Hal'), 0],
                    ],
                ],
                files: [
                    { name: 'whole.txt', size: 6, offset: 0, folder: 0 },
                    { name: 'half.txt', size: 5, offset: 6, folder: 0xfffe },
                ],
            })
        );
        expect(r.warnings.filter((w) => /unpacked in full/.test(w))).toEqual([]);
        expect(r.entries!.map((e) => [e.name, new TextDecoder().decode(e.data)])).toEqual([['whole.txt', 'Whole.']]);
        expect(fieldAt(r.fields, 'Folder 1’s data', 'Block 2').value).toBe('3 bytes, goes on in the next cabinet');
    });

    it('leave a folder that starts in the cabinet before packed: where its files start isn’t known here', () => {
        const r = parse(
            make({
                folders: [[[text('nd half. Next.'), 14]]],
                files: [
                    { name: 'half.txt', size: 12, offset: 0, folder: 0xfffd },
                    { name: 'next.txt', size: 5, offset: 12, folder: 0 },
                ],
            })
        );
        expect(r.entries).toEqual([]);
        const table = r.preview as { rows: { cells: Record<string, string> }[] };
        expect(table.rows.map((row) => row.cells.folder)).toEqual(['spans cabinets', '1 (starts in the cabinet before)']);
    });

    it('stop at blocks that several folders claim, so a small cabinet can’t be read over and over', () => {
        const block: [number[], number][] = [[text('x'.repeat(500)), 500]];
        const r = parse(make({ shared: true, folders: Array(5).fill(block), files: [{ name: 'a.txt', size: 500, offset: 0, folder: 0 }] }));
        expect(r.warnings).toContain(
            'Folder 2 can’t be unpacked in full: its block 1 is in other folders too: the blocks come to more than the cabinet. The files past where it stops aren’t taken out.'
        );
    });
});

describe('A BIG’s fields', () => {
    it('read its numbers big-endian, but for the archive’s size', () => {
        const data = bigArchive('BIGF', [['a.ini', Uint8Array.from(text('[A]'))]]);
        const r = big.parse(data, { name: 'x.big', names: [] }) as Parsed;
        expect(says(fieldAt(r.fields, 'Header'))).toMatchObject({ 'Archive’s size': `${data.length} bytes`, Files: '1' });
        expect(says(fieldAt(r.fields, 'List of files', 'a.ini'))).toMatchObject({ Size: '3 bytes', Name: 'a.ini' });
    });

    it('fill an archive of more files than are shown', () => {
        const data = bigArchive(
            'BIGF',
            Array.from({ length: 5_200 }, (_, i) => [`${i}.txt`, Uint8Array.from([65, 66, 67])])
        );
        const r = big.parse(data, { name: 'x.big', names: [] }) as Parsed;
        expect(r.warnings).toEqual([]);
        expectTiled(r.fields, 0, r.end ?? data.length);
    });
});

describe('A disc image’s fields', () => {
    const parse = (data: Uint8Array) => iso.parse(data, { name: 'disc.iso', names: [] }) as Parsed;
    const ROOT = 'Directory /';

    it('show each record of a folder, in both lists of names', () => {
        const r = parse(isoImage());
        expect(says(fieldAt(r.fields, `${ROOT} (Joliet’s names)`, 'Read me.txt'))).toMatchObject({
            'Starts at': 'Block 30 (at 61,440)',
            Size: '50 bytes',
            Recorded: '2026-11-30 12:00:00 UTC+00:00',
            Name: 'Read me.txt',
        });
        expect(says(fieldAt(r.fields, `${ROOT} (ISO 9660’s names)`, 'README.TXT'))).toMatchObject({ Name: 'README.TXT;1' });
        expect(says(fieldAt(r.fields, 'Path table (big-endian)', 'DATA'))).toMatchObject({ 'Starts at': 'Block 25 (at 51,200)', 'In folder': '1' });
        expect(says(fieldAt(r.fields, 'Boot catalog', 'Default entry'))).toMatchObject({ 'Can be started': 'Yes', 'Sectors loaded': '4', 'Starts at': 'Block 29 (at 59,392)' });
    });

    // As isoinfo -R -l lists the same image.
    it('read Rock Ridge’s entries: modes, names, dates, links, and those kept elsewhere', () => {
        const r = parse(isoRockRidge());
        expect(r.warnings).toEqual([]);
        expect(r.title).toBe('Disc image (ISO 9660, Rock Ridge)');
        expect(fieldAt(r.fields, ROOT, 'docs', 'Unix attributes').value).toBe('drwxr-xr-x, owner 1000, group 100');
        expect(fieldAt(r.fields, ROOT, 'latest', 'Where the link goes').value).toBe('docs/../docs/A note.txt');
        expect(fieldAt(r.fields, 'Directory docs', 'A note.txt', 'Dates', 'Changed').value).toBe('2026-11-30 12:00:00 UTC-05:00');
        expect(fieldAt(r.fields, 'Rock Ridge’s entries, going on', 'Which extension is used').value).toBe('RRIP_1991A');
    });

    // The layout and the numbers are what genisoimage -XA writes: big-endian, no permission to write kept.
    it('read CD-ROM XA’s attributes, and Rock Ridge’s entries after them', () => {
        const plain = parse(isoRockRidge({ rockRidge: false, xa: true }));
        expect(plain.warnings).toEqual([]);
        const xa = fieldAt(plain.fields, 'Directory DOCS', 'A_NOTE.TXT', 'CD-ROM XA attributes');
        expect(xa.length).toBe(14);
        expect(xa.children!.map((c) => c.term)).toEqual(['group_id', 'user_id', 'attributes', 'signature', 'filenum', 'reserved']);
        expect(says(xa)).toMatchObject({ Group: '100', Owner: '1,000', 'Kind and permissions': 'Data sectors', Mark: 'XA' });
        expect(fieldAt(plain.fields, ROOT, 'DOCS', 'CD-ROM XA attributes').value).toBe('Folder, data sectors');
        expect(fieldAt(plain.fields, 'Primary volume descriptor', 'For the program that made it', 'Mark').value).toBe('CD-XA001');

        const both = parse(isoRockRidge({ xa: true }));
        expect(both.warnings).toEqual([]);
        expect(both.title).toBe('Disc image (ISO 9660, Rock Ridge)');
        expect(both.entries!.map((e) => e.name)).toContain('docs/A note.txt');
        for (const name of ['CD-ROM XA attributes', 'Unix attributes']) expect(fieldAt(both.fields, ROOT, 'docs', name)).toBeTruthy();
        expectTiled(both.fields, 0, 25 * 2048);
    });

    it('say what kinds of sectors a CD-ROM XA file is in', () => {
        const data = isoRockRidge({ rockRidge: false, xa: true });
        const at = data.findLastIndex((_, i) => i < 23 * 2048 && data[i] === 0x58 && data[i + 1] === 0x41);
        data.set([0x3d, 0x55], at - 2);
        const kind = fieldAt(parse(data).fields, 'Directory DOCS', 'A_NOTE.TXT', 'CD-ROM XA attributes', 'Kind and permissions');
        expect(kind.value).toBe('Interleaved, streaming sectors, data sectors');
        expect(kind.raw).toBe('0x3D55');
    });

    // ECMA-119 has a file's contents start after its extended attribute record, as Linux and xorriso read it.
    it('find a file’s contents after its extended attributes', () => {
        const r = parse(isoRockRidge());
        const note = r.entries!.find((e) => e.name === 'docs/A note.txt')!;
        expect(new TextDecoder().decode(note.data)).toBe('Its owner alone can change this.\n');
        const extended = says(fieldAt(r.fields, 'docs/A note.txt (extended attributes)'));
        expect(extended).toMatchObject({ Owner: '7', Group: '8', 'Who may use it': 'Not everyone', System: 'LINUX' });
    });

    it('go no further than a system use entry that doesn’t fit', () => {
        const data = isoRockRidge();
        const name = data.findIndex((_, i) => i > 20 * 2048 && String.fromCharCode(...data.subarray(i, i + 2)) === 'NM');
        for (const length of [0, 3, 255]) {
            data[name + 2] = length;
            const r = parse(data);
            expectTiled(r.fields, 0, data.length);
            expect(fieldAt(r.fields, ROOT, 'DOCS').children!.at(-1)).toMatchObject({ name: 'Not known', note: 'Not an entry.' });
        }
    });

    it('say when a number’s two copies differ', () => {
        const data = isoRockRidge();
        data.set(both32(26).slice(4), 16 * 2048 + 84);
        expect(fieldAt(parse(data).fields, 'Primary volume descriptor', 'Size').value).toBe('25 blocks (51,200 bytes) (its big-endian copy says otherwise)');
    });
});

describe('An RTPatch patch’s fields', () => {
    it('say what each record does, and to which version of the file', () => {
        const r = rtpatch.parse(sample('patch.rtp'), { name: 'patch.rtp', names: [] }) as Parsed;
        const changed = fieldAt(r.fields, 'Change a file: PATCHME.DAT');
        expect(changed.note).toBe('A file to be changed, and the steps that make the new one from the old.');
        expect(says(changed)).toMatchObject({ 'Kind and flags': 'Change a file', 'Old versions': '1', 'New versions': '1', 'The steps': 'stored as it is' });
    });
});
