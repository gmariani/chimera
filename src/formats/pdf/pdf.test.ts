import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Field, Parsed } from '../../core/types';
import { gameDir } from '../../testing/game-data';
import { detect } from '../index';
import { inspect } from '../inspect';
import { decodeStream } from './filters';
import { buildPdf, deflate, plainDocument, text, updatePdf, type PdfObject, type PdfOptions } from './pdf.test-util';

const latin1 = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);
const asText = (b: Uint8Array) => new TextDecoder('latin1').decode(b);
const TRAILER = '/Root 1 0 R /Info 8 0 R';

async function read(data: Uint8Array, name = 'test.pdf', password?: string) {
    const r = await inspect(data, { name, names: [], password });
    return { ...r, parsed: r.parsed, alerts: r.checks.filter((c) => c.level === 'danger').map((c) => c.text) };
}
const summary = (p: Parsed, key: string) => p.summary.find(([k]) => k === key)?.[1];
/** Every field, depth first. */
const flatten = (fields: Field[]): Field[] => fields.flatMap((f) => [f, ...flatten(f.children ?? [])]);
function preview(p: Parsed, title: string) {
    const items = p.preview?.kind === 'stack' ? p.preview.items : [];
    return items.find((i) => i.title.startsWith(title))?.preview;
}
const pageText = (p: Parsed) => {
    const t = preview(p, 'Text');
    return t?.kind === 'text' ? t.text : '';
};

/** The plain document, with more in its catalog and more objects (numbered from 20). */
function document(catalog: string, extra: PdfObject[] = [], options: Partial<PdfOptions> = {}): Uint8Array {
    const objects = plainDocument().map((o) => (o.num === 1 ? { ...o, value: `<< /Type /Catalog /Pages 2 0 R ${catalog} >>` } : o));
    return buildPdf([...objects, ...extra], { trailer: TRAILER, ...options });
}
/** Replaces the first match in a file's bytes, which must keep its length (so the offsets hold). */
function patch(data: Uint8Array, from: RegExp | string, to: string): Uint8Array {
    const s = asText(data);
    const m = typeof from === 'string' ? s.indexOf(from) : s.search(from);
    const found = typeof from === 'string' ? from : s.match(from)![0];
    expect(m, `“${from}” is in the file`).toBeGreaterThanOrEqual(0);
    expect(to.length).toBe(found.length);
    return latin1(s.slice(0, m) + to + s.slice(m + found.length));
}

describe('PDF: reading', () => {
    it('reads a plain document: its pages, their text, its information, every byte in a field', async () => {
        const r = await read(document(''));
        expect(r.format.id).toBe('pdf');
        expect(r.parsed.warnings).toEqual([]);
        expect(r.checks.filter((c) => c.level !== 'info')).toEqual([]);
        expect(summary(r.parsed, 'Pages')).toBe('2');
        expect(summary(r.parsed, 'Title')).toBe('Chimera sample');
        expect(summary(r.parsed, 'Made by')).toBe('Chimera’s sample generator');
        expect(summary(r.parsed, 'Created')).toBe('2026-11-28 12:00:00 UTC');
        expect(pageText(r.parsed)).toBe('Page 1\n\nHello from Chimera.\n\n\nPage 2\n\nThe second page.');
        const fields = r.parsed.fields;
        // Laid out as section 7.5.1 has it: a header, a body, a cross-reference table and a trailer.
        expect(fields.map((f) => [f.name, f.term])).toEqual([
            ['Header', 'File Header'],
            ['Body', 'File Body'],
            ['Cross-reference table', 'Cross-Reference Table'],
            ['Trailer', 'File Trailer'],
        ]);
        expect(fields[0].children).toMatchObject([
            { name: 'Version', offset: 0, value: 'PDF 1.7', term: 'Header Line', raw: '%PDF-1.7' },
            { name: 'Binary marker', term: 'Binary Marker' },
        ]);
        expect(fields[3].children!.map((f) => f.term)).toEqual(['trailer', '<< >>', 'startxref', '%%EOF']);
        // Nothing is left over: the fields run to the file's end.
        const last = fields.at(-1)!;
        expect(last.offset + last.length).toBe(document('').length);
    });

    it('reads objects packed in an object stream, found through an XRef stream with a PNG predictor', async () => {
        const r = await read(document('', [], { version: '1.5', xrefStream: 10, objectStream: { num: 9, objects: [1, 2, 3, 5, 7, 8] } }));
        expect(r.parsed.warnings).toEqual([]);
        expect(summary(r.parsed, 'Objects')).toBe('4, and 6 in object streams');
        expect(summary(r.parsed, 'Layout')).toBe('cross-reference streams');
        expect(summary(r.parsed, 'Title')).toBe('Chimera sample');
        expect(pageText(r.parsed)).toContain('Hello from Chimera.');
    });

    it('says what each update changed, and reads the document as updated', async () => {
        const updated = updatePdf(document(''), [{ num: 4, value: '<< /Filter /FlateDecode >>', stream: deflate(latin1('BT /F1 24 Tf 72 700 Td (Changed later.) Tj ET')) }], TRAILER);
        const r = await read(updated);
        expect(r.parsed.warnings).toEqual([]);
        expect(summary(r.parsed, 'Updates')).toBe('1 after the original: 1 object changed, 0 added');
        expect(pageText(r.parsed)).toContain('Changed later.');
        // Laid out as section 7.5.6's figure 3 has it: the original parts, then a body, cross-reference section and trailer for each update.
        expect(r.parsed.fields.map((f) => f.term)).toEqual([
            'File Header',
            'Original Body',
            'Original Cross-Reference Section',
            'Original Trailer',
            'Body Update 1',
            'Cross-Reference Section 1',
            'Updated Trailer 1',
        ]);
    });

    it('shows the XMP metadata as XML', async () => {
        const xmp = '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"/><?xpacket end="w"?>';
        const r = await read(document('/Metadata 20 0 R', [{ num: 20, value: '<< /Type /Metadata /Subtype /XML >>', stream: xmp }]));
        expect(preview(r.parsed, 'XMP metadata')).toEqual({ kind: 'text', text: xmp, language: 'xml', maxLines: 30 });
        // In the Structure view, the unfiltered stream's data is the XML itself.
        const all = (fs: Field[]): Field[] => fs.flatMap((f) => [f, ...all(f.children ?? [])]);
        expect(all(r.parsed.fields).find((f) => f.language)).toMatchObject({ name: 'Data', value: xmp, language: 'xml' });
        const entry = r.parsed.entries!.find((e) => e.label === 'metadata.xml')!;
        expect((await inspect(entry.data, { name: 'metadata.xml', names: [] })).parsed.preview).toMatchObject({ kind: 'text', language: 'xml' });
    });

    it('takes /ActualText in place of the glyphs it stands for, as InDesign writes small capitals', async () => {
        const content = 'BT /F1 12 Tf 72 700 Td /Span << /ActualText (Komplette) >> BDC (KOMPLETTE) Tj EMC ( Steuerung) Tj ET';
        const objects = plainDocument(['x']).map((o) => (o.num === 4 ? { ...o, stream: deflate(latin1(content)) } : o));
        const r = await read(buildPdf(objects, { trailer: '/Root 1 0 R /Info 6 0 R' }));
        expect(pageText(r.parsed)).toBe('Page 1\n\nKomplette Steuerung');
    });

    it('reads the text after a picture in the page with no space before its EI', async () => {
        const content = 'BI /W 8 /H 1 /BPC 1 /IM true ID \xf0EI BT /F1 12 Tf 72 700 Td (After it) Tj ET';
        const objects = plainDocument(['x']).map((o) => (o.num === 4 ? { ...o, stream: deflate(latin1(content)) } : o));
        const r = await read(buildPdf(objects, { trailer: '/Root 1 0 R /Info 6 0 R' }));
        expect(pageText(r.parsed)).toBe('Page 1\n\nAfter it');
    });

    it('reads a page whose content is in several streams as one, its font carrying from one to the next', async () => {
        const objects = plainDocument(['x']).map((o) => (o.num === 3 ? { ...o, value: o.value.replace('/Contents 4 0 R', '/Contents [4 0 R 9 0 R]') } : o));
        Object.assign(
            objects.find((o) => o.num === 4)!,
            { value: '<< >>', stream: latin1('BT /F1 12 Tf 72 700 Td (First) Tj') }
        );
        objects.push({ num: 9, value: '<< >>', stream: latin1(' 0 -14 Td (second) Tj ET') });
        const r = await read(buildPdf(objects, { trailer: '/Root 1 0 R /Info 6 0 R' }));
        expect(pageText(r.parsed)).toBe('Page 1\n\nFirst\nsecond');
    });

    it('takes pictures out: samples as a PNG, a JPEG as it is', async () => {
        const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
        const page = '<< /Type /Page /Parent 2 0 R /Resources << /XObject << /Im1 20 0 R /Im2 21 0 R >> >> /Contents 4 0 R >>';
        const objects = plainDocument(['x']).map((o) => (o.num === 3 ? { ...o, value: page } : o));
        objects.push(
            {
                num: 20,
                value: '<< /Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode >>',
                stream: deflate(Uint8Array.from([255, 0, 0, 0, 0, 255])),
            },
            { num: 21, value: '<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter [/ASCIIHexDecode /DCTDecode] >>', stream: 'FFD8FFD9>' }
        );
        const r = await read(buildPdf(objects, { trailer: '/Root 1 0 R /Info 6 0 R' }));
        const png = r.parsed.entries!.find((e) => e.label === 'picture 20.png')!;
        const picture = await inspect(png.data, { name: 'p.png', names: [] });
        expect(picture.format.id).toBe('png');
        expect(picture.parsed.preview).toMatchObject({ kind: 'picture', width: 2, height: 1, rgba: Uint8Array.from([255, 0, 0, 255, 0, 0, 255, 255]) });
        expect(r.parsed.entries!.find((e) => e.label === 'picture 21.jpg')!.data).toEqual(jpeg);
    });
});

describe('PDF: cut short', () => {
    it('keeps every field in a file that ends after an object’s header', async () => {
        const whole = document('');
        const cut = whole.slice(0, asText(whole).indexOf('5 0 obj') + 7);
        const { parsed } = await read(cut);
        for (const f of flatten(parsed.fields)) expect((f.offset ?? 0) + (f.length ?? 0), f.name).toBeLessThanOrEqual(cut.length);
    });
});

describe('PDF: encryption', () => {
    it.each(['rc4', 'aes256'] as const)('decrypts %s with the empty user password', async (kind) => {
        const r = await read(document('', [], { encrypt: kind }));
        expect(r.parsed.warnings).toEqual([]);
        expect(summary(r.parsed, 'Title')).toBe('Chimera sample');
        expect(summary(r.parsed, 'Encrypted')).toMatch(
            kind === 'rc4' ? /^RC4, 128-bit \(revision 3\), opened with the empty user password/ : /^AES-256 \(revision 6\), opened with the empty user password/
        );
        expect(pageText(r.parsed)).toContain('Hello from Chimera.');
    });

    // Ghostscript 10.02's pdfwrite: -sOwnerPassword=boss -dEncryptionR=3 -dKeyLength=128 -dPermissions=-3904, of the plain document.
    const GHOSTSCRIPT =
        'JVBERi0xLjcKJcfsj6IKJSVJbnZvY2F0aW9uOiBncyAtcSA/ID8gLXNERVZJQ0U9cGRmd3JpdGUgLXNPd25lclBhc3N3b3JkPT8gLWRFbmNyeXB0aW9uUj0zIC1kS2V5TGVuZ3RoPTEyOCAtZFBlcm1pc3Npb25zPS0zOTA0IC1kQ29tcHJlc3NGb250cz10cnVlIC1kTk9JTlRFUlBPTEFURSA/ID8KNSAwIG9iago8PC9MZW5ndGggNiAwIFIvRmlsdGVyIC9GbGF0ZURlY29kZT4+CnN0cmVhbQqYoVPlJdIwtbypDiB9WddOFi5DI40nqJvgJ+/u8LoVjN5p7hlIWFP1QQMQ9DPQuGzfs93qNLU9HexfpkA9tcR6QUxMYCFgSN3f/lAR0Qi5docI8I37YL8KZm89jWVuZHN0cmVhbQplbmRvYmoKNiAwIG9iago5MgplbmRvYmoKMTAgMCBvYmoKPDwvTGVuZ3RoIDExIDAgUi9GaWx0ZXIgL0ZsYXRlRGVjb2RlPj4Kc3RyZWFtChaz1yHHJRj+4AutYwEJiRjOZ+JB5z7dXeVYkM+qv39g1vWjgKRUoOUmvB3MEo7L4mr2oUh/d+q9pnogZILQKFn4pXUrzBjssRLPCGqKzJo9K8W7TLwKO6awZW5kc3RyZWFtCmVuZG9iagoxMSAwIG9iago4OQplbmRvYmoKNCAwIG9iago8PC9UeXBlL1BhZ2UvTWVkaWFCb3ggWzAgMCA2MTIgNzkyXQovUm90YXRlIDAvUGFyZW50IDMgMCBSCi9SZXNvdXJjZXM8PC9Qcm9jU2V0Wy9QREYgL1RleHRdCi9Gb250IDggMCBSCj4+Ci9Db250ZW50cyA1IDAgUgo+PgplbmRvYmoKOSAwIG9iago8PC9UeXBlL1BhZ2UvTWVkaWFCb3ggWzAgMCA2MTIgNzkyXQovUm90YXRlIDAvUGFyZW50IDMgMCBSCi9SZXNvdXJjZXM8PC9Qcm9jU2V0Wy9QREYgL1RleHRdCi9Gb250IDEyIDAgUgo+PgovQ29udGVudHMgMTAgMCBSCj4+CmVuZG9iagozIDAgb2JqCjw8IC9UeXBlIC9QYWdlcyAvS2lkcyBbCjQgMCBSCjkgMCBSCl0gL0NvdW50IDIKPj4KZW5kb2JqCjEgMCBvYmoKPDwvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMyAwIFIKL01ldGFkYXRhIDEzIDAgUgo+PgplbmRvYmoKOCAwIG9iago8PC9SNwo3IDAgUj4+CmVuZG9iagoxMiAwIG9iago8PC9SNwo3IDAgUj4+CmVuZG9iago3IDAgb2JqCjw8L0Jhc2VGb250L0hlbHZldGljYS9UeXBlL0ZvbnQKL0VuY29kaW5nL1dpbkFuc2lFbmNvZGluZy9TdWJ0eXBlL1R5cGUxPj4KZW5kb2JqCjEzIDAgb2JqCjw8L1R5cGUvTWV0YWRhdGEKL1N1YnR5cGUvWE1ML0xlbmd0aCAxMTg5Pj5zdHJlYW0KPD94cGFja2V0IGJlZ2luPSfvu78nIGlkPSdXNU0wTXBDZWhpSHpyZVN6TlRjemtjOWQnPz4KPD9hZG9iZS14YXAtZmlsdGVycyBlc2M9IkNSTEYiPz4KPHg6eG1wbWV0YSB4bWxuczp4PSdhZG9iZTpuczptZXRhLycgeDp4bXB0az0nWE1QIHRvb2xraXQgMi45LjEtMTMsIGZyYW1ld29yayAxLjYnPgo8cmRmOlJERiB4bWxuczpyZGY9J2h0dHA6Ly93d3cudzMub3JnLzE5OTkvMDIvMjItcmRmLXN5bnRheC1ucyMnIHhtbG5zOmlYPSdodHRwOi8vbnMuYWRvYmUuY29tL2lYLzEuMC8nPgo8cmRmOkRlc2NyaXB0aW9uIHJkZjphYm91dD0iIiB4bWxuczpwZGY9J2h0dHA6Ly9ucy5hZG9iZS5jb20vcGRmLzEuMy8nIHBkZjpQcm9kdWNlcj0nR1BMIEdob3N0c2NyaXB0IDEwLjAyLjEnLz4KPHJkZjpEZXNjcmlwdGlvbiByZGY6YWJvdXQ9IiIgeG1sbnM6eG1wPSdodHRwOi8vbnMuYWRvYmUuY29tL3hhcC8xLjAvJz48eG1wOk1vZGlmeURhdGU+MjAyNi0xMS0yOFQxMzoyMjo0NS0wNTowMDwveG1wOk1vZGlmeURhdGU+Cjx4bXA6Q3JlYXRlRGF0ZT4yMDI2LTExLTI4VDEzOjIyOjQ1LTA1OjAwPC94bXA6Q3JlYXRlRGF0ZT4KPHhtcDpDcmVhdG9yVG9vbD5Vbmtub3duQXBwbGljYXRpb248L3htcDpDcmVhdG9yVG9vbD48L3JkZjpEZXNjcmlwdGlvbj4KPHJkZjpEZXNjcmlwdGlvbiByZGY6YWJvdXQ9IiIgeG1sbnM6eGFwTU09J2h0dHA6Ly9ucy5hZG9iZS5jb20veGFwLzEuMC9tbS8nIHhhcE1NOkRvY3VtZW50SUQ9J3V1aWQ6NDFjZjEwNzUtMjM3NS0xMWZkLTAwMDAtMmViMDk4ZGI2NmRkJy8+CjxyZGY6RGVzY3JpcHRpb24gcmRmOmFib3V0PSIiIHhtbG5zOmRjPSdodHRwOi8vcHVybC5vcmcvZGMvZWxlbWVudHMvMS4xLycgZGM6Zm9ybWF0PSdhcHBsaWNhdGlvbi9wZGYnPjxkYzp0aXRsZT48cmRmOkFsdD48cmRmOmxpIHhtbDpsYW5nPSd4LWRlZmF1bHQnPkNoaW1lcmEgc2FtcGxlPC9yZGY6bGk+PC9yZGY6QWx0PjwvZGM6dGl0bGU+PC9yZGY6RGVzY3JpcHRpb24+CjwvcmRmOlJERj4KPC94OnhtcG1ldGE+CiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIAogICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAKPD94cGFja2V0IGVuZD0ndyc/PgplbmRzdHJlYW0KZW5kb2JqCjIgMCBvYmoKPDwvUHJvZHVjZXIoXDAwN1wzNjNcMjMxTVwyNDdcMjM3XDI0M1wzMjFcMjUxWSpcMzYxXCgiXDIzMVVaXDI3MlwzNDNcMzczXDI2M3MsKQovQ3JlYXRpb25EYXRlKFwwMDRcMjMxXDM0N11cMzIyXDMwMVwzNzVcMjIzXDM1N1wwMjJ4XDI2MHNgXDMzMUBGXDI3MlwzNzBcMzU0XDI2MW06KQovTW9kRGF0ZShcMDA0XDIzMVwzNDddXDMyMlwzMDFcMzc1XDIyM1wzNTdcMDIyeFwyNjBzYFwzMzFARlwyNzJcMzcwXDM1NFwyNjFtOikKL1RpdGxlKFwwMDNcMzEzXDI3NFwwMDBcMjA1XDIwNVwyNTVcMjAyXDI1NkskXDM2My03KT4+ZW5kb2JqCjE0IDAgb2JqCjw8L0ZpbHRlciAvU3RhbmRhcmQgL1YgMiAvTGVuZ3RoIDEyOCAvUiAzIC9QIC0zOTA0IC9PICi0NtGOLGBEGm2PbUaXnBZB8wX5HAMPqu3jEA5mttrzuykKL1UgKLH/pA6oBCC8HSxmh8jLnx5cKL9OXk51ikFkAE5W//oBCCk+PgplbmRvYmoKeHJlZgowIDE1CjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDg3NyAwMDAwMCBuIAowMDAwMDAyMzU2IDAwMDAwIG4gCjAwMDAwMDA4MTIgMDAwMDAgbiAKMDAwMDAwMDUyOCAwMDAwMCBuIAowMDAwMDAwMTY4IDAwMDAwIG4gCjAwMDAwMDAzMzAgMDAwMDAgbiAKMDAwMDAwMTAwMSAwMDAwMCBuIAowMDAwMDAwOTQyIDAwMDAwIG4gCjAwMDAwMDA2NjkgMDAwMDAgbiAKMDAwMDAwMDM0OCAwMDAwMCBuIAowMDAwMDAwNTA5IDAwMDAwIG4gCjAwMDAwMDA5NzEgMDAwMDAgbiAKMDAwMDAwMTA5MCAwMDAwMCBuIAowMDAwMDAyNjY4IDAwMDAwIG4gCnRyYWlsZXIKPDwgL1NpemUgMTUgL1Jvb3QgMSAwIFIgL0luZm8gMiAwIFIKL0lEIFs8NDM2RDkyMzE3REUxRUQzNzJBODg2QzYxMTdGOUY0OUE+PDQzNkQ5MjMxN0RFMUVEMzcyQTg4NkM2MTE3RjlGNDlBPl0KL0VuY3J5cHQgMTQgMCBSID4+CnN0YXJ0eHJlZgoyODE0CiUlRU9GCg==';
    it('decrypts what Ghostscript encrypted, and says what it lets the user do', async () => {
        const r = await read(
            Uint8Array.from(atob(GHOSTSCRIPT), (c) => c.charCodeAt(0)),
            'ghostscript.pdf'
        );
        expect(r.parsed.warnings).toEqual([]);
        expect(summary(r.parsed, 'Title')).toBe('Chimera sample');
        expect(summary(r.parsed, 'Made by')).toBe('GPL Ghostscript 10.02.1');
        expect(summary(r.parsed, 'Encrypted')).toBe('RC4, 128-bit (revision 3), opened with the empty user password; the user may do nothing but read it');
        expect(pageText(r.parsed)).toContain('Hello from Chimera.');
    });

    const utf8 = (x: string) => new TextEncoder().encode(x);
    describe.each([
        ['rc4', /^RC4, 128-bit \(revision 3\)/],
        ['aes128', /^AES-128 \(revision 4\)/],
        ['aes256', /^AES-256 \(revision 6\)/],
    ] as const)('%s, with a password', (encrypt, method) => {
        const locked = document('/OpenAction << /S /JavaScript /JS ' + text('app.alert(1)') + ' >>', [], { encrypt, password: utf8('chimera') });

        it('asks for it, and says nothing it can’t know yet', async () => {
            const { parsed } = await read(locked);
            expect(parsed.locked).toEqual({ why: expect.stringMatching(/^It’s encrypted\. With its password/) });
            expect(parsed.warnings).toEqual([]);
            expect(summary(parsed, 'Encrypted')).toMatch(method);
            expect(summary(parsed, 'Encrypted')).toContain('not opened');
            expect(summary(parsed, 'Title')).toBeUndefined();
            expect(pageText(parsed)).toBe('');
            expect(parsed.entries!.filter((e) => e.meta?.Note === 'encrypted, as stored')).toHaveLength(2);
            expect(flatten(parsed.fields).some((f) => String(f.value).startsWith('encrypted, '))).toBe(true);
        });
        it.each([
            ['chimera', 'user'],
            ['owner', 'owner'],
        ])('opens with “%s”, the %s’s', async (password, whose) => {
            const { parsed } = await read(locked, 'test.pdf', password);
            expect(parsed.locked).toBeUndefined();
            expect(parsed.warnings.filter((w) => !w.includes('JavaScript'))).toEqual([]);
            expect(summary(parsed, 'Encrypted')).toContain(`opened with the ${whose} password`);
            expect(summary(parsed, 'Title')).toBe('Chimera sample');
            expect(pageText(parsed)).toContain('Hello from Chimera.');
        });
        it('refuses a wrong one', async () => {
            const { parsed } = await read(locked, 'test.pdf', 'Chimera');
            expect(parsed.locked).toMatchObject({ wrong: true });
            expect(pageText(parsed)).toBe('');
        });
    });

    it('says the pages can’t be counted while the catalog is encrypted, not that it’s missing', async () => {
        const locked = buildPdf(plainDocument(), {
            trailer: TRAILER,
            xrefStream: 10,
            objectStream: { num: 9, objects: [1, 2, 3, 5, 7, 8] },
            encrypt: 'aes256',
            password: utf8('chimera'),
        });
        const { parsed } = await read(locked);
        expect(parsed.warnings).toEqual([]);
        expect(summary(parsed, 'Pages')).toBe('not known until it’s decrypted');
        expect(summary((await read(locked, 'test.pdf', 'chimera')).parsed, 'Pages')).toBe('2');
    });

    // Each password as it's typed, and the bytes a writer hashed.
    it.each([
        ['rc4', 'PDFDocEncoding', '€uro', Uint8Array.of(0xa0, 0x75, 0x72, 0x6f)],
        ['rc4', 'Windows’ code page', '€uro', Uint8Array.of(0x80, 0x75, 0x72, 0x6f)],
        ['aes128', 'UTF-8', 'æøå', utf8('æøå')],
        ['rc4', 'its first 32 bytes', 'a'.repeat(40), utf8('a'.repeat(32))],
        // RFC 4013's examples: a soft hyphen is left out, ª is a, Ⅸ is IX.
        ['aes256', 'SASLprep', 'I\u00adX', utf8('IX')],
        ['aes256', 'SASLprep', '\u00aa', utf8('a')],
        ['aes256', 'SASLprep', '\u2168', utf8('IX')],
        ['aes256', 'UTF-8 as it’s typed', '\u2168', utf8('\u2168')],
        ['aes256', 'its first 127 bytes', 'a'.repeat(130), utf8('a'.repeat(127))],
    ] as const)('takes a password hashed as %s does, in %s', async (encrypt, _how, typed, password) => {
        const { parsed } = await read(document('', [], { encrypt, password }), 'test.pdf', typed);
        expect(parsed.locked).toBeUndefined();
        expect(pageText(parsed)).toContain('Hello from Chimera.');
    });

    it('doesn’t ask for a password one wouldn’t help with', async () => {
        const { parsed } = await read(patch(document('', [], { encrypt: 'rc4' }), '/V 2', '/V 7'));
        expect(parsed.locked).toBeUndefined();
        expect(parsed.warnings).toContain('Its /V is 7, an encryption algorithm PDF doesn’t define (1, 2, 4 and 5 are).');
    });

    it('says when /P was changed after it was encrypted (AES-256’s /Perms)', async () => {
        const r = await read(patch(document('', [], { encrypt: 'aes256' }), '/P -12', '/P -44'));
        expect(r.parsed.warnings).toContain('Its /P (what the user may do) isn’t what its encrypted copy in /Perms says: the permissions were changed after it was encrypted.');
    });
});

describe('PDF: filters', () => {
    const one = (name: string, data: Uint8Array) => decodeStream(data, [{ name, parms: null }], 1 << 20);
    it('undoes LZW as ISO 32000-1’s example has it', () => {
        // Section 7.4.4.2, example 2: 45 45 45 45 45 65 45 45 45 66.
        expect([...one('LZWDecode', Uint8Array.from([0x80, 0x0b, 0x60, 0x50, 0x22, 0x0c, 0x0c, 0x85, 0x01])).data]).toEqual([45, 45, 45, 45, 45, 65, 45, 45, 45, 66]);
    });
    it('undoes ASCII85 as Python’s base64.a85encode makes it', () => {
        const encoded = latin1('9jqo^BlbD-BleB1DJ+*+F(f,q/0JhKF<GL>Cj@.4Gp$d7F!,L7@<6@)/c~>');
        expect(asText(one('ASCII85Decode', encoded).data)).toBe('Man is distinguished, not only by his reason.');
        expect([...one('ASCII85Decode', latin1('z~>')).data]).toEqual([0, 0, 0, 0]);
    });
    it('undoes ASCIIHex and run lengths, and says when an end mark is missing', () => {
        expect([...one('ASCIIHexDecode', latin1('48 65 6c 6C 7>')).data]).toEqual([0x48, 0x65, 0x6c, 0x6c, 0x70]);
        expect([...one('RunLengthDecode', Uint8Array.from([2, 1, 2, 3, 254, 9, 128])).data]).toEqual([1, 2, 3, 9, 9, 9]);
        expect(one('ASCIIHexDecode', latin1('4142')).problem).toBe('ASCIIHexDecode: it has no “>” to end it.');
    });
    it('keeps what a damaged Flate stream gives before the damage', () => {
        const whole = deflate(latin1('Some text that gets cut short.'));
        const r = one('FlateDecode', whole.subarray(0, 12));
        expect(asText(r.data)).toBe('Some text');
        expect(r.problem).toMatch(/^FlateDecode: The compressed data ends early\./);
    });
    it('refuses a predictor with a huge /Colors, as CVE-2009-3459 used', async () => {
        const parms = (await import('./syntax')).Dict;
        const d = new parms();
        d.map.set('Predictor', 12);
        d.map.set('Colors', 1 << 24);
        const r = decodeStream(deflate(new Uint8Array(4)), [{ name: 'FlateDecode', parms: d }], 1 << 20);
        expect(r.problem).toMatch(/CVE-2009-3459/);
    });
});

describe('PDF: what doesn’t fit', () => {
    it('refuses a file with no header, or a version that isn’t one', async () => {
        const parser = (await import('./index')).default;
        expect(() => parser.parse(latin1('%PS-Adobe-3.0\n'), { name: 'x.pdf', names: [] })).toThrow('This isn’t a PDF: it has no “%PDF-” header in its first 1,024 bytes.');
        expect(() => parser.parse(latin1('%PDF-x\n1 0 obj\n<< >>\nendobj\n'), { name: 'x.pdf', names: [] })).toThrow('This isn’t a PDF: its header gives the version as “x”.');
    });

    it('says what’s in front of the header, and offers it', async () => {
        const r = await read(document('', [], { prefix: latin1('GIF89a, then a PDF\n') }));
        expect(r.parsed.warnings).toContain(
            'There are 19 bytes before its “%PDF-” header. Acrobat looks past them, so the file can be read as something else as well (a polyglot): what they are is under Contents.'
        );
        expect(r.parsed.entries![0].label).toBe('before the header.gif');
    });

    it('rebuilds the table when startxref points at nothing', async () => {
        const broken = patch(document(''), /startxref\n\d+/, `startxref\n${'9'.repeat(/startxref\n(\d+)/.exec(asText(document('')))![1].length)}`);
        const r = await read(broken);
        expect(r.parsed.warnings[0]).toMatch(/^Its last “startxref” says the cross-reference table is at 9+, but it isn’t there: its objects are found by scanning the file/);
        expect(pageText(r.parsed)).toContain('Hello from Chimera.');
    });

    it('says when the table puts an object where it isn’t', async () => {
        const data = document('');
        const entry = /(\d{10}) 00000 n\r\n/g;
        const s = asText(data);
        entry.exec(s);
        const second = entry.exec(s)!;
        const r = await read(patch(data, second[0], `0000000017 00000 n\r\n`));
        expect(r.parsed.warnings[0]).toMatch(/^Its cross-reference table puts 1 object where it isn’t: 2 \(at 17\)\./);
    });

    it('says when an object isn’t in any cross-reference section, and a script nothing runs', async () => {
        const hidden = new Uint8Array([...document(''), ...latin1('99 0 obj\n<< /S /JavaScript /JS (app.alert(1)) >>\nendobj\n')]);
        const r = await read(hidden);
        expect(r.parsed.warnings).toContain('1 object in the file isn’t in any cross-reference section (99): readers going by the table never see it, and those that rebuild it do.');
        expect(r.parsed.warnings).toContain('It holds 1 script nothing in the document runs: left over, or there for a reader that runs whatever it finds.');
    });

    it('says when a stream’s /Length is wrong, and when its data has “endstream” in it', async () => {
        const data = document('');
        const length = /\/Length (\d+)/.exec(asText(data))![1];
        const short = String(Number(length) - 10).padStart(length.length, '0');
        let r = await read(patch(data, `/Length ${length}`, `/Length ${short}`));
        expect(r.parsed.warnings[0]).toMatch(new RegExp(`^A stream doesn’t end where its /Length says: object 4: its /Length says ${Number(short)} bytes, but “endstream” comes after ${length}`));
        expect(pageText(r.parsed)).toContain('Hello from Chimera.');
        const objects = plainDocument(['x']).map((o) => (o.num === 4 ? { ...o, value: '<< >>', stream: 'BT /F1 9 Tf (a) Tj ET % endstream inside\n' } : o));
        r = await read(buildPdf(objects, { trailer: '/Root 1 0 R /Info 6 0 R' }));
        expect(r.parsed.warnings[0]).toBe('A stream has “endstream” in its data: object 4, 24 bytes in. Readers that look for that, rather than going by /Length, see only the start of it.');
    });

    it('says when an object is defined twice in one revision', async () => {
        const objects = [...plainDocument(), { num: 5, value: '<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>' }];
        const r = await read(buildPdf(objects, { trailer: TRAILER }));
        expect(r.parsed.warnings.find((w) => w.startsWith('1 object number is defined more than once in the same revision (5, at '))).toBeTruthy();
    });

    it('says when the /Prev links go round in a loop', async () => {
        const updated = updatePdf(document(''), [{ num: 8, value: `<< /Title ${text('Again')} >>` }], TRAILER);
        const s = asText(updated);
        const last = /startxref\n(\d+)\n%%EOF\n$/.exec(s)![1];
        const prev = /\/Prev (\d+)/.exec(s)![1];
        // The last trailer's /Prev pointed back to its own section; only startxref follows, so nothing moves.
        const r = await read(latin1(s.replace(`/Prev ${prev}`, `/Prev ${last}`)));
        expect(r.parsed.warnings[0]).toBe(
            `Its cross-reference sections’ /Prev links go round in a loop (back to ${Number(last).toLocaleString('en-US')}): a reader following them would never stop, unless it checks.`
        );
    });

    it('says when the page tree’s count is wrong', async () => {
        const objects = plainDocument().map((o) => (o.num === 2 ? { ...o, value: o.value.replace('/Count 2', '/Count 9') } : o));
        const r = await read(buildPdf(objects, { trailer: TRAILER }));
        expect(r.parsed.warnings).toContain('Its page tree says it has 9 pages, but 2 are in it.');
    });

    it('stops at arrays nested deeper than any real file needs', async () => {
        const r = await read(document('', [{ num: 20, value: `${'['.repeat(70)}${']'.repeat(70)}` }]));
        expect(r.parsed.warnings[0]).toMatch(/^Object 20 \(at [\d,]+\) can’t be read: Arrays and dictionaries nested more than 64 deep/);
    });

    it('says when a dictionary gives a key twice', async () => {
        const r = await read(document('', [{ num: 20, value: '<< /Type /Font /Type /XObject >>' }]));
        expect(r.parsed.warnings).toContain('1 dictionary gives a key twice (/Type): readers differ on which value counts.');
    });

    it('stops a stream that decodes to more than one may (a decompression bomb), and calls the file suspicious', async () => {
        const { deflateSync } = await import('node:zlib');
        const bomb = deflateSync(new Uint8Array(160 << 20), { level: 9 });
        const objects = plainDocument(['x']).map((o) => (o.num === 4 ? { ...o, stream: bomb } : o));
        const r = await read(buildPdf(objects, { trailer: '/Root 1 0 R /Info 6 0 R' }));
        expect(r.alerts).toContain(
            'A stream in it decodes to more than the app allows for one: it isn’t read past that. Real documents’ streams don’t, but files made to exhaust a reader’s memory (decompression bombs) do.'
        );
    });

    it('says when an object stream claims more objects than it can hold', async () => {
        const r = await read(document('', [{ num: 20, value: '<< /Type /ObjStm /N 999999999 /First 99999999 >>', stream: 'abcd' }]));
        expect(r.parsed.warnings).toContain('Object stream 20 says it holds 999,999,999 objects before byte 99,999,999, which its 4 bytes can’t.');
    });

    it('says when the page tree goes round in a loop, and still stops', async () => {
        const objects = plainDocument().map((o) => (o.num === 2 ? { ...o, value: '<< /Type /Pages /Kids [2 0 R 3 0 R 5 0 R] /Count 2 >>' } : o));
        const r = await read(buildPdf(objects, { trailer: TRAILER }));
        expect(r.parsed.warnings).toContain('Its page tree goes round in a loop: a page tree node is its own ancestor, or a page is in it twice. A reader that doesn’t check never stops.');
        expect(summary(r.parsed, 'Pages')).toBe('2');
    });

    it('says what’s after its end', async () => {
        const r = await read(new Uint8Array([...document(''), ...latin1('PK\x03\x04 and more')]));
        expect(r.alerts[0]).toMatch(/^There are 13 bytes after the end of the pdf document \(at offset [\d]+\): ZIP archive/);
    });
});

describe('PDF: what it does', () => {
    it('finds JavaScript run when it opens, shows it, and calls the file suspicious', async () => {
        const r = await read(document('/OpenAction 20 0 R', [{ num: 20, value: "<< /S /JavaScript /JS (app.alert\\('hi'\\);) >>" }]));
        expect(r.alerts).toContain(
            'It has JavaScript a reader would run: 1 script, which runs as soon as it opens. Acrobat and other readers run a PDF’s JavaScript; it’s how most malicious PDFs attack. The code is under Preview, and Contents.'
        );
        const script = r.parsed.entries!.find((e) => e.label === 'script 1.js')!;
        expect(asText(script.data)).toBe("app.alert('hi');");
        const table = preview(r.parsed, 'Active content');
        expect(table?.kind === 'table' && table.rows[0].cells).toMatchObject({ what: 'JavaScript', trigger: 'when it opens', object: '20' });
    });

    it('says what a named action does where it’s referred to, and where its object is for the structure', async () => {
        const data = document('/OpenAction 20 0 R', [{ num: 20, value: '<< /S /Named /N /Print >>' }]);
        const r = await read(data);
        expect(r.alerts).toEqual([]);
        const table = preview(r.parsed, 'Active content');
        const row = table?.kind === 'table' ? table.rows[0] : null;
        expect(row?.cells).toMatchObject({ what: 'Named', trigger: 'when it opens', detail: 'Does the reader’s “Print”', object: '20' });
        // The place is the whole object, from "20 0 obj" to its "endobj".
        const place = row!.places!.object;
        expect(asText(data.subarray(place.offset, place.offset + place.length)).trim()).toBe('20 0 obj\n<< /S /Named /N /Print >>\nendobj');
        // In the structure: the catalog's reference says what it leads to, the object what it does, and /N what it is here.
        const all = flatten(r.parsed.fields);
        expect(all.find((f) => f.term === '/OpenAction')?.value).toBe('20 0 R → Action (Named): does the reader’s “Print”');
        expect(all.find((f) => f.name === 'Object 20')?.value).toBe('Action (Named): does the reader’s “Print”');
        expect(all.find((f) => f.term === '/N')?.note).toMatch(/^Which of the reader’s own commands it runs/);
        expect(all.find((f) => f.term === '/Pages')?.value).toBe('2 0 R → Page tree node');
        // An object in an object stream is shown by the stream it's in.
        const packed = await read(document('/OpenAction 20 0 R', [{ num: 20, value: '<< /S /Named /N /Print >>' }], { version: '1.5', xrefStream: 22, objectStream: { num: 21, objects: [1, 20] } }));
        const inStream = preview(packed.parsed, 'Active content');
        const at = inStream?.kind === 'table' ? inStream.rows[0].places?.object : undefined;
        expect(flatten(packed.parsed.fields).find((f) => f.offset === at?.offset && f.length === at?.length)?.name).toBe('Object 21');
    });

    it('finds document-level scripts in the names tree', async () => {
        const r = await read(document('/Names << /JavaScript 20 0 R >>', [{ num: 20, value: '<< /Names [(init) << /S /JavaScript /JS (this.print\\(\\);) >>] >>' }]));
        const table = preview(r.parsed, 'Active content');
        expect(table?.kind === 'table' && table.rows[0].cells.trigger).toBe('when it opens (the document-level script “init”)');
    });

    it('finds JavaScript hidden in an object stream, and says a scanner wouldn’t see it', async () => {
        const r = await read(
            document('/OpenAction 20 0 R', [{ num: 20, value: '<< /S /JavaScript /JS (app.alert\\(1\\)) >>' }], { version: '1.5', xrefStream: 22, objectStream: { num: 21, objects: [1, 20] } })
        );
        expect(r.alerts[0]).toMatch(/^It has JavaScript a reader would run: 1 script/);
        expect(r.parsed.warnings).toContain(
            'None of its JavaScript can be seen in its bytes as they’re stored: it’s compressed in object streams, so a scanner that doesn’t read the objects misses it.'
        );
        const names = preview(r.parsed, 'Names');
        expect(names?.kind === 'table' && names.rows.find((x) => x.cells.name === '/JS')?.cells).toMatchObject({ stored: '0', read: '1' });
    });

    it('counts the names in the bytes as pdfid does (0.2.10, on the generated sample), the longest, /EmbeddedFile, included', async () => {
        const r = await read(new Uint8Array(readFileSync(join(__dirname, '../../../samples/generated/document.pdf'))));
        const names = preview(r.parsed, 'Names');
        const stored = names?.kind === 'table' ? Object.fromEntries(names.rows.map((x) => [x.cells.name, x.cells.stored])) : {};
        // pdfid -n: /Page 2, /EmbeddedFile 1, and none of its other names; and pdfid -a (every name), /URI 2.
        expect(stored).toEqual({ '/Page': '2', '/EmbeddedFile': '1', '/URI': '2' });
    });

    it('calls out a name spelled with escapes to hide it', async () => {
        const r = await read(document('/OpenAction 20 0 R', [{ num: 20, value: '<< /S /J#61vaScript /JS (1) >>' }]));
        expect(r.alerts).toContain(
            'It spells a name with #xx escapes: /J#61vaScript is /JavaScript. Nothing needs a letter escaped; it’s how malicious PDFs get past scanners that look for the words.'
        );
    });

    it('calls out a program it starts, and only warns of another PDF it opens', async () => {
        const page = (aa: string) => `<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 7 0 R >> >> /Contents 4 0 R /AA << /O ${aa} >> >>`;
        let objects = plainDocument().map((o) => (o.num === 3 ? { ...o, value: page('20 0 R') } : o));
        objects.push({ num: 20, value: '<< /S /Launch /Win << /F (cmd.exe) /P (/c calc) >> >>' });
        let r = await read(buildPdf(objects, { trailer: TRAILER }));
        expect(r.alerts).toContain('It starts a program or opens a file outside it (a Launch action): “cmd.exe” with “/c calc”, when page 1 opens.');
        objects = plainDocument().map((o) => (o.num === 3 ? { ...o, value: page('20 0 R') } : o));
        objects.push({ num: 20, value: '<< /S /Launch /F (MAIN.PDF) >>' });
        r = await read(buildPdf(objects, { trailer: TRAILER }));
        expect(r.alerts).toEqual([]);
        expect(r.parsed.warnings).toContain(
            'It opens other PDFs outside it with Launch actions: “MAIN.PDF”, when page 1 opens. Readers ask before following one, since a Launch action can as well start a program.'
        );
    });

    it('calls out reaching outside the file when it opens, and a network path', async () => {
        let r = await read(document('/OpenAction << /S /URI /URI (https://example.com/opened) >>'));
        expect(r.alerts).toContain(
            'Opens “https://example.com/opened” when it opens: it reaches outside the file without anyone clicking anything (to tell someone it’s been opened, or to fetch more).'
        );
        r = await read(document('/AA << /WP << /S /GoToR /F (\\\\\\\\server\\\\share\\\\x.pdf) /D [0 /Fit] >> >>'));
        expect(r.alerts[0]).toMatch(/^Opens another file: “\\\\server\\share\\x\.pdf”, before it’s printed: that’s a network path, and Windows sends the user’s sign-in hash/);
    });

    it('takes out attachments, checks them against their checksum, and calls out a program', async () => {
        const file = latin1('MZ pretend program');
        const r = await read(
            document('/Names << /EmbeddedFiles 20 0 R >>', [
                { num: 20, value: '<< /Names [(invoice) 21 0 R] >>' },
                { num: 21, value: `<< /Type /Filespec /F (invoice.exe) /UF ${text('invoice.exe')} /EF << /F 22 0 R >> >>` },
                { num: 22, value: `<< /Type /EmbeddedFile /Params << /Size ${file.length} /CheckSum <00112233445566778899aabbccddeeff> >> >>`, stream: file },
            ])
        );
        expect(r.alerts).toContain('Its attachment is named “invoice.exe”: a kind of file that runs when it’s opened.');
        expect(r.parsed.warnings).toContain('The attachment “invoice.exe”: its MD5 isn’t the checksum its /Params give: it was changed after it was attached, or is damaged.');
        expect(r.parsed.entries!.find((e) => e.name === 'invoice.exe')!.data).toEqual(file);
    });

    it('marks the objects nothing refers to, and calls out a page taken out of the document but left in the file', async () => {
        const r = await read(
            document('', [
                // A page the page tree no longer lists, its content, and a graphics state nothing uses.
                { num: 20, value: '<< /Type /Page /Parent 2 0 R /Contents 21 0 R >>' },
                { num: 21, value: '<< >>', stream: 'BT /F1 24 Tf 72 700 Td (The redacted page.) Tj ET' },
                { num: 22, value: '<< /Type /ExtGState /CA 0.5 >>' },
            ])
        );
        expect(r.parsed.warnings).toEqual([
            '1 page nothing in the document refers to is still in the file (object 20): taken out of the document, but not out of the file. No reader shows it, but what it held is still there to read; the content is under Contents.',
        ]);
        expect(r.parsed.summary).toContainEqual(['Objects', '11; 3 nothing refers to']);
        const objects = preview(r.parsed, 'Objects');
        const noted = objects?.kind === 'table' ? objects.rows.filter((x) => /nothing refers to it/.test(x.cells.note)).map((x) => x.cells.num) : [];
        expect(noted).toEqual(['20', '21', '22']);
        expect(asText(r.parsed.entries!.find((e) => e.label === 'object 21 stream.bin')!.data)).toContain('(The redacted page.)');
        // The plain document has none.
        expect((await read(document(''))).parsed.summary).toContainEqual(['Objects', '8']);
    });

    it('takes out the Flash movie a RichMedia annotation plays, says when it plays, and its other files', async () => {
        // The smallest SWF: a 0 × 0 stage, 24 fps, one frame (ShowFrame), End.
        const swf = new Uint8Array([0x46, 0x57, 0x53, 5, 17, 0, 0, 0, 0x00, 0x00, 0x18, 1, 0, 0x40, 0x00, 0, 0]);
        const objects = plainDocument().map((o) => (o.num === 3 ? { ...o, value: o.value.replace('/Contents', '/Annots [20 0 R] /Contents') } : o));
        const r = await read(
            buildPdf(
                [
                    ...objects,
                    { num: 20, value: '<< /Type /Annot /Subtype /RichMedia /Rect [0 0 200 200] /RichMediaContent 21 0 R /RichMediaSettings << /Activation << /Condition /PO >> >> >>' },
                    {
                        num: 21,
                        value: '<< /Assets << /Names [(movie.swf) 22 0 R (config.xml) 24 0 R] >> /Configurations [<< /Subtype /Flash /Instances [<< /Subtype /Flash /Asset 22 0 R >>] >>] >>',
                    },
                    { num: 22, value: '<< /Type /Filespec /F (movie.swf) /EF << /F 23 0 R >> >>' },
                    { num: 23, value: '<< /Type /EmbeddedFile >>', stream: swf },
                    { num: 24, value: '<< /Type /Filespec /F (config.xml) /EF << /F 25 0 R >> >>' },
                    { num: 25, value: '<< /Type /EmbeddedFile >>', stream: '<config/>' },
                ],
                { trailer: TRAILER }
            )
        );
        expect(r.parsed.warnings).toContain(
            'It has Flash or other rich media (RichMedia): “movie.swf” (Flash), played when page 1 opens. Flash players were a common way in, and readers no longer play it; its files are under Contents, where a Flash movie can be played in Ruffle.'
        );
        const files = preview(r.parsed, 'Active content');
        const rows = files?.kind === 'table' ? files.rows.filter((x) => x.group === 'Attached files').map((x) => [x.cells.what, x.cells.trigger]) : [];
        expect(rows).toEqual([
            ['movie.swf', 'the Flash movie a RichMedia annotation plays when page 1 opens'],
            ['config.xml', 'a file a RichMedia annotation on page 1 uses'],
        ]);
        const movie = r.parsed.entries!.find((e) => e.name === 'movie.swf')!;
        expect(movie.data).toEqual(swf);
        expect(detect(movie.data, 'movie.swf').id).toBe('swf');
    });

    it('calls out an XFA form’s scripts', async () => {
        const r = await read(document('/AcroForm << /Fields [] /XFA 20 0 R >>', [{ num: 20, value: '<< >>', stream: '<xdp:xdp><template><script>app.alert(1)</script></template></xdp:xdp>' }]));
        expect(r.alerts).toContain('Its XFA form has 1 script in it, which Acrobat runs as the form is shown.');
        expect(r.parsed.entries!.some((e) => e.label === 'xfa.xml')).toBe(true);
    });

    it('takes out a signature, and says what was added after it was signed', async () => {
        const placeholder = '[0 0000000000 0000000000 0000000000]';
        const signed = document('/AcroForm << /Fields [20 0 R] /SigFlags 3 >>', [
            { num: 20, value: '<< /FT /Sig /T (Approval) /V 21 0 R >>' },
            {
                num: 21,
                value: `<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange ${placeholder} /Contents <300302010000000000> /M (D:20261128120000Z) /Name (Someone) >>`,
            },
        ]);
        const s = asText(signed);
        const a = s.indexOf('/Contents <3003') + '/Contents '.length;
        const b = s.indexOf('>', a) + 1;
        const ranged = patch(signed, placeholder, `[0 ${String(a).padStart(10, '0')} ${String(b).padStart(10, '0')} ${String(signed.length - b).padStart(10, '0')}]`);
        let r = await read(ranged);
        expect(r.parsed.warnings).toEqual([]);
        expect(r.parsed.entries!.find((e) => e.label === 'signature 1.p7s')!.data).toEqual(Uint8Array.from([0x30, 0x03, 0x02, 0x01, 0x00]));
        expect(summary(r.parsed, 'Signed')).toBe('Someone, 2026-11-28 12:00:00 UTC');
        r = await read(updatePdf(ranged, [{ num: 4, value: '<< >>', stream: 'BT /F1 24 Tf 72 700 Td (Pay to someone else.) Tj ET' }], TRAILER));
        expect(r.parsed.warnings).toContain(
            '1 object was added after it was signed in “Approval” (Stream): what it shows now may not be what was signed. Changing a signed file this way is how “shadow attacks” fool readers.'
        );
    });
});

// The game's own manuals, where they're installed: they read with nothing to warn about.
const manuals = [gameDir('generals'), gameDir('redAlert3')].filter((d): d is string => d !== null).map((d) => join(d, 'Manuals'));
describe.skipIf(!manuals.length)('PDF: the C&C manuals', () => {
    const files = manuals.flatMap((d) =>
        readdirSync(d)
            .filter((n) => n.toLowerCase().endsWith('.pdf'))
            .map((n) => join(d, n))
    );
    it.each(files)('%s reads with every page’s text, and nothing to warn about', async (path) => {
        const r = await read(new Uint8Array(readFileSync(path)), path.replace(/^.*\//, ''));
        expect(r.format.id).toBe('pdf');
        expect(r.parsed.warnings).toEqual([]);
        expect(r.checks.filter((c) => c.level !== 'info')).toEqual([]);
        expect(Number(summary(r.parsed, 'Pages'))).toBeGreaterThan(1);
        expect(pageText(r.parsed).length).toBeGreaterThan(1000);
        // Its embedded fonts read as fonts, with nothing to warn about.
        for (const e of r.parsed.entries!.filter((x) => x.label.endsWith('.cff'))) {
            const f = await inspect(e.data, { name: e.label, names: [] }, { hint: e.format });
            expect(f.format.id, e.label).toBe('cff');
            expect([...f.parsed.warnings, ...f.checks.filter((c) => c.level !== 'info').map((c) => c.text)], e.label).toEqual([]);
        }
    });
});

describe('PDF: its structure', () => {
    /** The first field with this term under the object numbered `num`. */
    const inObject = (p: Parsed, num: number, term: string) => {
        const object = flatten(p.fields).find((f) => f.name === `Object ${num}`);
        expect(object, `object ${num} is in the structure`).toBeDefined();
        return flatten(object!.children ?? []).find((f) => f.term === term);
    };

    it('names each key for the dictionary it’s in, which it can only know by what refers to it', async () => {
        const r = await read(
            document('/Outlines 20 0 R', [
                { num: 20, value: '<< /Type /Outlines /First 21 0 R /Last 21 0 R /Count 1 >>' },
                { num: 21, value: '<< /Title (One) /Parent 20 0 R /Dest [3 0 R /Fit] >>' },
            ])
        );
        // /First is an object stream's “where the objects start” elsewhere; in the outline root it's the first bookmark.
        expect(inObject(r.parsed, 20, '/First')).toMatchObject({ name: 'First bookmark', value: '21 0 R → Bookmark', raw: '21 0 R' });
        expect(inObject(r.parsed, 20, '/Count')?.name).toBe('Open bookmarks');
        // The bookmark has no /Type: it's known by the root's /First, and the trailer's /Info leads to the document information.
        const all = flatten(r.parsed.fields);
        expect(all.find((f) => f.name === 'Object 21')?.value).toBe('Bookmark');
        expect(all.find((f) => f.name === 'Object 8')?.value).toBe('Document information');
        expect(inObject(r.parsed, 21, '/Dest')).toMatchObject({ name: 'Goes to', value: '3 0 R → Page, showing the whole page' });
        expect(inObject(r.parsed, 8, '/CreationDate')).toMatchObject({ name: 'Created', value: '2026-11-28 12:00:00 UTC', raw: '(D:20261128120000Z)' });
        expect(inObject(r.parsed, 8, '/Producer')?.note).toMatch(/UTF-16: its first two bytes, FE FF/);
        expect(inObject(r.parsed, 2, '/MediaBox')?.value).toBe('612 × 792 points: 8.5 × 11 inches (Letter)');
        expect(inObject(r.parsed, 4, '/Filter')).toMatchObject({ name: 'Filters', value: 'Deflate (zlib) compression', raw: '/FlateDecode' });
        expect(inObject(r.parsed, 2, '/Type')).toMatchObject({ value: 'Page tree node', raw: '/Pages' });
    });

    it('says what flags and named values mean, and which bits mean nothing', async () => {
        const r = await read(
            document('/AcroForm << /Fields [] /SigFlags 3 >>', [
                { num: 20, value: '<< /Type /FontDescriptor /FontName /Serif /Flags 34 /ItalicAngle 0 >>' },
                { num: 21, value: '<< /Type /Annot /Subtype /Text /Rect [0 0 10 10] /F 4100 >>' },
            ])
        );
        expect(inObject(r.parsed, 20, '/Flags')?.value).toBe('Serif, nonsymbolic');
        expect(inObject(r.parsed, 21, '/F')?.value).toBe('Printed; and bit 13, which mean nothing');
        expect(inObject(r.parsed, 21, '/Subtype')?.value).toBe('A note (a sticky note’s icon)');
        expect(inObject(r.parsed, 1, '/SigFlags')?.value).toBe('Has signatures, may only be added to');
    });

    it('says what an encryption dictionary’s permissions and filter are, not a stream’s', async () => {
        const r = await read(document('', [], { encrypt: 'rc4' }));
        const encrypt = flatten(r.parsed.fields).find((f) => f.term === '/Encrypt');
        const num = Number(/^(\d+) 0 R/.exec(encrypt?.raw ?? '')?.[1]);
        expect(inObject(r.parsed, num, '/Filter')).toMatchObject({ name: 'Security handler', value: 'Standard (passwords)' });
        expect(inObject(r.parsed, num, '/P')?.value).toMatch(/^May print/);
        expect(inObject(r.parsed, num, '/O')?.value).toMatch(/^32 bytes: /);
    });

    it('breaks the header, keywords and cross-reference entries into their parts, every byte in one', async () => {
        const data = document('');
        const r = await read(data);
        const object = flatten(r.parsed.fields).find((f) => f.name === 'Object 1')!;
        expect(object.term).toBe('1 0 obj');
        const header = object.children![0];
        expect(header.children!.map((f) => [f.term, asText(data.subarray(f.offset, f.offset + f.length))])).toEqual([
            ['Object Number', '1 '],
            ['Generation Number', '0 '],
            ['obj', 'obj\n'],
        ]);
        const dict = object.children![1];
        expect([dict.children![0].term, dict.children!.at(-1)!.term]).toEqual(['<<', '>>']);
        expect(object.children!.at(-1)?.term).toBe('endobj');
        const stream = flatten(r.parsed.fields).find((f) => f.name === 'Object 4')!;
        expect(stream.children!.map((f) => f.term)).toEqual(['4 0 obj', '<< >>', 'stream', 'Stream Data', 'endstream', 'endobj']);
        // A cross-reference entry: 10 digits, 5 digits, n or f, two bytes of end of line, 20 bytes in all.
        const entry = flatten(r.parsed.fields).find((f) => f.name === 'Entry for object 1')!;
        expect(entry.children!.map((f) => [f.term, f.raw ?? asText(data.subarray(f.offset, f.offset + f.length))])).toEqual([
            ['nnnnnnnnnn', '0000000015'],
            ['ggggg', '00000'],
            ['n', 'n'],
            ['eol', '\r\n'],
        ]);
        expect(entry.children!.at(-1)?.value).toBe('CR LF');
        expect(entry.children!.reduce((t, f) => t + f.length, 0)).toBe(20);
        expect(flatten(r.parsed.fields).find((f) => f.term === 'startxref')?.value).toMatch(/^byte \d/);
    });

    it('keeps a cross-reference stream in the body, as the object it is, and leaves the trailer only startxref and %%EOF', async () => {
        const r = await read(document('', [], { version: '1.5', xrefStream: 10, objectStream: { num: 9, objects: [1, 2, 3, 5, 7, 8] } }));
        const fields = r.parsed.fields;
        expect(fields.map((f) => f.term)).toEqual(['File Header', 'File Body', 'File Trailer']);
        expect(fields[1].children!.at(-1)).toMatchObject({ name: 'Object 10', value: 'XRef stream' });
        expect(fields[2].children!.map((f) => f.term)).toEqual(['startxref', '%%EOF']);
        expect(fields[2].note).toMatch(/the stream’s dictionary does the trailer dictionary’s work/);
    });

    it('knows an array’s items by the key that leads to it, even through a reference', async () => {
        const icc = deflate(new Uint8Array(16));
        // The first page's content is an array of both pages' streams, given by reference; its color space is an ICC profile.
        const objects = plainDocument().map((o) =>
            o.num === 3 ? { ...o, value: '<< /Type /Page /Parent 2 0 R /Contents 21 0 R /Resources << /Font << /F1 7 0 R >> /ColorSpace << /CS0 [/ICCBased 22 0 R] >> >> >>' } : o
        );
        const r = await read(buildPdf([...objects, { num: 21, value: '[4 0 R 6 0 R]' }, { num: 22, value: '<< /N 3 /Filter /FlateDecode >>', stream: icc }], { trailer: TRAILER }));
        const all = flatten(r.parsed.fields);
        expect(all.find((f) => f.name === 'Object 21')?.value).toBe('Page contents');
        expect(all.find((f) => f.name === 'Object 22')?.value).toBe('ICC profile');
        expect(inObject(r.parsed, 22, '/N')?.name).toBe('Components');
    });

    it('says a key isn’t one it knows for its dictionary, and what a key written with escapes is', async () => {
        const r = await read(document('/MyOwnKey 1 /Open#41ction 20 0 R', [{ num: 20, value: '<< /S /Named /N /NextPage >>' }]));
        expect(inObject(r.parsed, 1, '/MyOwnKey')?.note).toBe('Not one of the keys .chimera knows for a catalog: it may be a program’s own, which readers ignore.');
        const escaped = inObject(r.parsed, 1, '/Open#41ction');
        expect(escaped?.name).toBe('When it opens');
        expect(escaped?.note).toMatch(/^Written with escapes \(#xx for a byte\), but it’s \/OpenAction/);
        expect(inObject(r.parsed, 20, '/N')?.value).toBe('Go to the next page');
    });
});

describe('composite fonts with no ToUnicode map', () => {
    /** A page showing these codes in a composite font that isn't in the file. */
    const composite = (codes: number[] | string, { registry = 'Adobe', ordering = 'Japan1', encoding = '/Identity-H', extra = '', descendant = '' } = {}, objects: PdfObject[] = []) =>
        buildPdf(
            [
                { num: 1, value: '<< /Type /Catalog /Pages 2 0 R >>' },
                { num: 2, value: '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 200 100] >>' },
                { num: 3, value: '<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>' },
                { num: 4, value: '<< >>', stream: `BT /F1 12 Tf 10 50 Td <${typeof codes === 'string' ? codes : codes.map((c) => c.toString(16).padStart(4, '0')).join('')}> Tj ET` },
                { num: 5, value: `<< /Type /Font /Subtype /Type0 /BaseFont /Ming /Encoding ${encoding} /DescendantFonts [6 0 R] ${extra} >>` },
                { num: 6, value: `<< /Type /Font /Subtype /CIDFontType0 /BaseFont /Ming /CIDSystemInfo << /Registry (${registry}) /Ordering (${ordering}) /Supplement 2 >> ${descendant} >>` },
                ...objects,
            ],
            { trailer: '/Root 1 0 R' }
        );

    // The CIDs are those Adobe's tables have; poppler's own (poppler-data's cidToUnicode) have the same.
    it.each([
        ['Japan1', [3284, 3722, 1952, 1533], '日本語漢'],
        ['GB1', [4559, 3795, 2149, 3640, 1905], '中文简体汉'],
        ['CNS1', [661, 726, 5183, 5911, 4111], '中文繁體漢'],
        ['Korea1', [3296, 1204, 2479, 1238], '한국어글'],
        ['KR', [2835, 353, 1887, 392], '한국어글'],
    ])('are read by their character collection, Adobe-%s', async (ordering, cids, expected) => {
        const r = await read(composite(cids, { ordering }));
        expect(pageText(r.parsed)).toContain(`Page 1\n\n${expected}`);
        expect(pageText(r.parsed)).not.toContain('Fonts with no map');
        const pages = preview(r.parsed, 'Pages');
        // And drawn, in a font from the computer.
        expect(pages?.kind === 'slides' && (await pages.draw(0)).note).toMatch(/text in Ming is drawn with a similar font/);
    });

    it('read a character of several code points, and leave out one with none', async () => {
        // Korea1's 8207 is two parentheses; CID 0 is the "no such character" glyph, and 60000 is past the table.
        const r = await read(composite([0, 3296, 8207, 60000, 1204], { ordering: 'Korea1' }));
        expect(pageText(r.parsed)).toContain('Page 1\n\n한((국');
    });

    it('go by the CIDs the font’s own CMap gives its codes', async () => {
        const cmap = '1 begincodespacerange <0000> <ffff> endcodespacerange 2 begincidchar <0001> 3284 <0002> 3722 endcidchar';
        const r = await read(composite([1, 2], { encoding: '7 0 R' }, [{ num: 7, value: '<< /Type /CMap /CMapName /Own >>', stream: cmap }]));
        expect(pageText(r.parsed)).toContain('Page 1\n\n日本');
    });

    it('go by a ToUnicode map when there is one', async () => {
        const r = await read(composite([3284], { extra: '/ToUnicode 7 0 R' }, [{ num: 7, value: '<< >>', stream: '1 beginbfchar <0cd4> <0041> endbfchar' }]));
        expect(pageText(r.parsed)).toContain('Page 1\n\nA');
    });

    it.each([
        ['another registry', { registry: 'Someone' }],
        ['glyph numbers only', { ordering: 'Identity' }],
        ['an encoding of no known name', { encoding: '/Their-Own-H' }],
    ])('aren’t guessed at with %s', async (_, font) => {
        const r = await read(composite([3284], font));
        const pages = preview(r.parsed, 'Pages');
        expect(pages?.kind === 'slides' && (await pages.draw(0)).note).toMatch(/text in Ming isn’t drawn, because the file has neither the font nor what its codes stand for/);
    });

    // The codes are what Python's codecs give for the same text, and iconv's EUC-TW.
    it.each([
        ['90ms-RKSJ-H', '93fa967b8cea b1 41', '日本語ｱA'],
        ['EUC-H', 'c6fccbdcb8ec 8eb1 41', '日本語ｱA'],
        ['H', '467c4b5c386c', '日本語'],
        ['UniJIS-UTF16-H', '65e5672c8a9e d842dfb7', '日本語𠮷'],
        ['GBK-EUC-H', 'd6d0cec4 41', '中文A'],
        ['GBK2K-H', 'd6d0 8139ee39', '中㐀'],
        ['ETen-B5-H', 'a4a4a4e5 41', '中文A'],
        ['CNS-EUC-H', 'c4e3 8ea1c4e3', '中中'],
        ['KSCms-UHC-H', 'c7d1b1db 41', '한글A'],
        ['UniKS-UCS2-H', 'd55cae00', '한글'],
    ])('are read by the encoding they name, %s', async (encoding, hex, expected) => {
        const r = await read(composite(hex, { encoding: `/${encoding}`, ordering: 'Identity' }));
        expect(pageText(r.parsed)).toContain(`Page 1\n\n${expected}`);
    });

    it('take a code that only starts as one of two bytes does as no character, and go on after it', async () => {
        const r = await read(composite('8120 93fa', { encoding: '/90ms-RKSJ-H' }));
        expect(pageText(r.parsed)).toContain('Page 1\n\n日');
    });

    it('go by the encoding their own CMap adds to, where it says nothing itself', async () => {
        const cmap = '/90ms-RKSJ-H usecmap 1 begincidchar <41> 3284 endcidchar';
        const r = await read(composite('41 967b', { encoding: '7 0 R' }, [{ num: 7, value: '<< /Type /CMap /CMapName /Own /UseCMap /90ms-RKSJ-H >>', stream: cmap }]));
        expect(pageText(r.parsed)).toContain('Page 1\n\n日本');
    });

    it('take widths by CID from the encoding', async () => {
        // 日 is CID 3284: at half an em, the next character starts there.
        const draw = async (w: string) => {
            const pages = preview((await read(composite('93fa 967b', { encoding: '/90ms-RKSJ-H', descendant: w }))).parsed, 'Pages');
            const item = pages?.kind === 'slides' ? (await pages.draw(0)).items[0] : null;
            return item?.kind === 'text' ? item.places : null;
        };
        expect(await draw('')).toEqual([0, 1, 2]);
        expect(await draw('/W [3284 [500]]')).toEqual([0, 0.5, 1.5]);
    });

    it('are drawn down the page on the column’s line, brackets and dashes turned', async () => {
        const pages = preview((await read(composite('3042 300c 3002', { encoding: '/UniJIS-UTF16-V' }))).parsed, 'Pages');
        const items = pages?.kind === 'slides' ? (await pages.draw(0)).items : [];
        const at = items.map((i) => (i.kind === 'text' ? [i.text, ...i.matrix.map((v) => Math.round(v * 100) / 100 + 0)] : null));
        // 12-point text from 10, 50 (50 down the page): half an em left of the line, and 0.88 em under where it starts.
        expect(at).toEqual([
            ['あ', 12, 0, 0, 12, 4, 60.56],
            // Turned a quarter clockwise, in the same square one em down.
            ['「', 0, 12, -12, 0, 5.44, 62],
            // Up and to the right, two ems down.
            ['。', 12, 0, 0, 12, 11.2, 77.36],
        ]);
    });
});
