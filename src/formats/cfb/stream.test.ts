import { describe, expect, it } from 'vitest';
import type { Entry, Parsed } from '../../core/types';
import { Engine } from '../../engine/client';
import { serve } from '../../engine/serve';
import { openEntry, typeEntries } from '../../lib/inspect';
import { allFields, expectTiled } from '../../testing/fields.test-util';
import { compoundFile, excelWorkbook, macroDocument, objectsDocument, outlookMessage, presentation, PRESENTATION_TEXT, word6Document, word97Document } from '../../testing/samples';
import { inspect } from '../inspect';

const FILES: Record<string, () => Uint8Array> = {
    'presentation.ppt': presentation,
    'word97.doc': word97Document,
    'word6.doc': word6Document,
    'objects.doc': objectsDocument,
    'macros.doc': macroDocument,
    'workbook.xls': excelWorkbook,
    'message.msg': outlookMessage,
};
const open = async (name: string, data: Uint8Array) => (await inspect(data, { name, names: [] })).parsed;
const openStream = (name: string, data: Uint8Array, e: Entry) => inspect(e.data, { name: e.name, names: [], inside: { name, data, entry: e.label } }, { hint: e.format, shownName: e.label });
const stream = async (name: string, label: string): Promise<Parsed> => {
    const data = FILES[name]();
    return (
        await openStream(
            name,
            data,
            (await open(name, data)).entries!.find((e) => e.label === label)!
        )
    ).parsed;
};

describe('a compound file’s streams, opened from Contents', () => {
    it.each(Object.keys(FILES))('%s: each explained stream opens as itself, every byte marked, with nothing wrong', async (name) => {
        const data = FILES[name]();
        const streams = (await open(name, data)).entries!.filter((e) => e.format === 'ole-stream');
        expect(streams.length).toBeGreaterThan(0);
        for (const e of streams) {
            const r = await openStream(name, data, e);
            expect([e.label, r.format.id, r.parsed.warnings, r.checks]).toEqual([e.label, 'ole-stream', [], []]);
            expectTiled(r.parsed.fields, 0, e.data.length);
        }
    });

    it('shows a presentation’s three streams, with the slides’ text and the pictures', async () => {
        const user = await stream('presentation.ppt', 'Current User');
        expect(user.title).toBe('Current user, a stream of “presentation.ppt”');
        expect(allFields(user.fields).find((f) => f.term === 'unicodeUserName')!.value).toBe('Ace');
        const main = await stream('presentation.ppt', 'PowerPoint Document');
        expect(main.preview).toEqual({ kind: 'text', text: PRESENTATION_TEXT });
        expect(main.fields[0].name).toBe('Document');
        expect(main.entries!.map((e) => e.name)).toEqual(['Object 2 (Excel.Sheet.8)’s picture.wmf', 'Object 2 (Excel.Sheet.8).xls', 'Macros.ole']);
        // The number comes from the document's stream, not from this one.
        const pictures = await stream('presentation.ppt', 'Pictures');
        expect(pictures.fields.map((f) => f.name)).toEqual(['Picture 1']);
        expect(pictures.entries!.map((e) => e.name)).toEqual(['Picture 1.png']);
    });

    it('shows what Word’s, Excel’s, a macro project’s and a message’s streams hold', async () => {
        expect((await stream('word97.doc', 'WordDocument')).preview?.kind).toBe('text');
        expect((await stream('word97.doc', '1Table')).fields.length).toBeGreaterThan(1);
        expect(JSON.stringify((await stream('workbook.xls', 'Workbook')).preview)).toContain('Chimera');
        const module = (await stream('macros.doc', 'Macros/VBA/Module1')).preview;
        expect(module).toMatchObject({ kind: 'text', text: expect.stringContaining('Sub Hello') });
        expect((await stream('message.msg', '__substg1.0_0037001F')).preview?.kind).toBe('text');
    });

    it('explains the stream a program would open when two have one name, not the other', async () => {
        const ole = (size: number) => {
            const d = new Uint8Array(size);
            d.set([1, 0, 0, 2]);
            return d;
        };
        const both = compoundFile([
            { name: '\x01Ole', data: ole(20) },
            { name: '\x01Ole', data: ole(200) },
        ]);
        // The same, with the second left out of the tree: the first (entry 1, after the root) has no sibling.
        const hidden = both.slice();
        const v = new DataView(hidden.buffer);
        v.setUint32(512 * (v.getUint32(48, true) + 1) + 128 + 72, 0xffffffff, true);
        for (const data of [both, hidden]) {
            const { entries } = await open('a.bin', data);
            expect(entries!.map((e) => [e.size, e.format])).toEqual([
                [20, 'ole-stream'],
                [200, undefined],
            ]);
            expectTiled((await openStream('a.bin', data, entries![0])).parsed.fields, 0, 20);
        }
    });

    it('stops at the end of a Word document cut off partway through its FIB', async () => {
        for (const make of [word6Document, word97Document]) {
            const whole = (await open('a.doc', make())).entries!.find((e) => e.label === 'WordDocument')!;
            const data = compoundFile([{ name: 'WordDocument', data: whole.data.slice(0, 512) }]);
            const e = (await open('a.doc', data)).entries!.find((x) => x.label === 'WordDocument')!;
            expectTiled((await openStream('a.doc', data, e)).parsed.fields, 0, 512);
        }
    });

    it('is only bytes without its file, or with one it isn’t from', async () => {
        const data = presentation();
        const e = (await open('a.ppt', data)).entries!.find((x) => x.label === 'Pictures')!;
        expect((await inspect(e.data, { name: 'Pictures', names: [] }, { hint: 'ole-stream' })).format.id).toBe('raw');
        expect((await openStream('b.doc', word97Document(), e)).format.id).toBe('raw');
        expect((await openStream('a.ppt', data, { ...e, data: e.data.slice(1) })).format.id).toBe('raw');
    });

    it('is opened by the page with the file it’s in', async () => {
        const engine = new Engine(() => {
            const t = { post: () => {}, terminate: () => {}, onmessage: null, onerror: null } as unknown as ReturnType<ConstructorParameters<typeof Engine>[0]>;
            const handle = serve((m) => queueMicrotask(() => t.onmessage?.(structuredClone(m))));
            t.post = (m) => handle(structuredClone(m));
            return t;
        });
        const data = presentation();
        const whole = await engine.inspect(data, { name: 'a.ppt', shownName: 'a.ppt' });
        const typed = typeEntries(whole.parsed.entries!, whole.entryFormats);
        const file = openEntry(
            typed.find((t) => t.fileName === 'Pictures')!,
            typed,
            { name: 'a.ppt', data }
        );
        const r = await engine.inspect(file.data, { name: file.knownName, shownName: file.name, hint: file.hint, inside: file.inside });
        expect([r.format.id, r.parsed.fields[0].name]).toEqual(['ole-stream', 'Picture 1']);
        // Each file inside comes with its own bytes, not the whole stream it's from.
        expect(r.parsed.entries![0].data.buffer.byteLength).toBe(r.parsed.entries![0].data.length);
    });
});
