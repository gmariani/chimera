import { describe, expect, it } from 'vitest';
import type { Field } from '../core/types';
import { IID_IMESSAGE, tnefAttributes, tnefDate, tnefFile, tnefLong, tnefProperties, tnefStream, tnefString, tnefText, type TnefAttribute } from '../testing/samples';
import { detect } from './index';
import { wmfPicture } from '../testing/metafiles';
import tnef from './tnef';

const parse = (data: Uint8Array) => tnef.parse(data, { name: 'winmail.dat', names: [] });
const decode = (b: Uint8Array) => new TextDecoder().decode(b);

/** Every field, depth first. */
const all = (fields: Field[]): Field[] => fields.flatMap((f) => [f, ...all(f.children ?? [])]);

/** The sample's attributes, with the one of ID `id` changed (or taken out, if `change` gives null). */
function changed(id: number, change: (a: TnefAttribute) => TnefAttribute | null, which = 0): TnefAttribute[] {
    const attributes = tnefAttributes();
    const at = attributes.map((a, i) => (a.id === id ? i : -1)).filter((i) => i >= 0)[which];
    const replaced = change(attributes[at]);
    if (replaced) attributes[at] = replaced;
    else attributes.splice(at, 1);
    return attributes;
}
const warningsOf = (attributes: TnefAttribute[]) => parse(tnefStream(attributes)).warnings;

/**
 * The meeting response in [MS-OXTNEF] 3.2, byte for byte: a class written the old Microsoft Schedule way, a priority,
 * two dates, and attMsgProps with the correlation key and the RTF body compressed with LZFu.
 */
const SPEC_MEETING_RESPONSE =
    'eJ8+IgEAAQaQCAAEAAAAAAABAAEAAQeQBgAIAAAA5AQAAAAAAADoAAEIgAcAIAAAAElQTS5NaWNyb3NvZnQgU2NoZWR1bGUuTXRnUmVzcE4AVQsBDYAEAAIAAAACAAIAAQWAAwAOAAAA2AcBABAAFwAcAAgAAwAuAQEggAMADgAAANgHAQAQABcAHAAIAAMALgEBA5AGAIgAAAACAAAAAgF/AAEAAAAMAAAAOHFrajAwc2dtNGYAAgEJEAEAAABdAAAAWQAAALMAAABMWkZ1qb677YcACgENA0N0ZXh0Aff/AqQD5AXrAoMAUALzBrQCgyYyA8UCAGNoCsBzZdh0MCAHEwKAfQqACM8/CdkCgAqECzcSwgHQIEYQWUkAfRggAAAA9yE=';

describe('TNEF', () => {
    it('reads the sample: its attributes, properties, attachments and the message attached', () => {
        const data = tnefFile();
        expect(detect(data, 'winmail.dat').id).toBe('tnef');
        expect(detect(data, 'message.tnef').id).toBe('tnef');
        const r = parse(data);
        expect(r.warnings).toEqual([]);
        expect(r.end).toBe(data.length);
        expect(r.title).toBe('Outlook email, in TNEF (winmail.dat)');
        expect(r.summary).toContainEqual(['From', 'Chimera <sample@example.com>']);
        expect(r.summary).toContainEqual(['Sent', '1997-04-23 14:02:10 UTC']);
        expect(r.summary).toContainEqual(['Attached as', 'The note forwarded: a message, in the message']);

        const fields = all(r.fields);
        // The Microsoft Mail class is read as the one it stands for ([MS-OXTNEF] 2.1.3.3.1).
        expect(fields.find((f) => f.term === 'attMessageClass')!.value).toBe('IPM.Microsoft Mail.Note (read as IPM.Note)');
        expect(fields.find((f) => f.term === 'attPriority')!.value).toBe('Normal');
        expect(fields.find((f) => f.term === 'attMessageStatus')!.value).toBe('Read, Has attachments');
        // Named properties: one by a number in the common set, one by a string.
        expect(fields.find((f) => f.term === 'PidLidAgingDontAgeMe')).toBeDefined();
        expect(fields.find((f) => f.term === 'PidNameKeywords')!.value).toBe('Samples; Formats');
        expect(fields.find((f) => f.term === 'RecipRow')!.value).toBe('Reader <reader@example.com>');

        const entries = r.entries!;
        expect(entries.map((e) => e.name)).toEqual(['notes.txt', 'body.rtf', 'Attachment 1, its picture.wmf', 'Attachment 2.tnef']);
        // The metafile that stands for the first, as it is.
        expect(entries.splice(2, 1)[0].data).toEqual(wmfPicture());
        expect(decode(entries[0].data!)).toBe('Notes attached to the .chimera sample message.\r\n');
        expect(decode(entries[1].data!)).toMatch(/^\{\\rtf1\\ansi.*The body, as RTF, again\.\\par\r\n\}$/s);
        // The message attached is a TNEF stream of its own, read in its place and opened as one.
        expect(entries[2].format).toBe('tnef');
        const inner = parse(entries[2].data!);
        expect(inner.warnings).toEqual([]);
        expect(inner.summary).toContainEqual(['Subject', 'The note forwarded']);
        expect(fields.find((f) => f.term === 'TNEFStream')!.value).toBe('The note forwarded');
    });

    it('reads the meeting response the spec gives as its example (3.2)', () => {
        const data = Uint8Array.from(atob(SPEC_MEETING_RESPONSE), (c) => c.charCodeAt(0));
        expect(data.length).toBe(293);
        expect(detect(data, 'winmail.dat').id).toBe('tnef');
        const r = parse(data);
        expect(r.warnings).toEqual([]);
        expect(r.end).toBe(293);
        expect(r.title).toBe('Outlook meeting response, in TNEF (winmail.dat)');
        const fields = all(r.fields);
        expect(fields.find((f) => f.term === 'attMessageClass')!.value).toBe('IPM.Microsoft Schedule.MtgRespN (read as IPM.Schedule.Meeting.Resp.Neg)');
        expect(fields.find((f) => f.term === 'attDateSent')!.value).toBe('2008-01-16 23:28:08');
        expect(fields.find((f) => f.term === 'PidTagTnefCorrelationKey')!.value).toMatch(/^12 bytes: 38 71 6B 6A 30 30 73 67 6D 34 66 00/);
        // The spec's RTF: 89 bytes compressed, 179 once decompressed, its CRC right (no warning).
        const rtf = r.entries!.find((e) => e.name === 'body.rtf')!.data!;
        expect(rtf.length).toBe(179);
        expect(decode(rtf)).toMatch(/^\{\\rtf1/);
    });

    it('refuses what isn’t TNEF', () => {
        expect(() => parse(new TextEncoder().encode('not a TNEF stream at all'))).toThrow('This isn’t TNEF: it doesn’t start with 78 9F 3E 22.');
        const garbage = Uint8Array.from([0x78, 0x9f, 0x3e, 0x22, 0, 0, 1, 0x34, 0x12, 0, 0, 0xff, 0xff, 0xff, 0x7f, 0, 0]);
        expect(() => parse(garbage)).toThrow('This isn’t TNEF: what follows its signature isn’t an attribute.');
        expect(() => parse(Uint8Array.from([0x78, 0x9f, 0x3e, 0x22, 0, 0, 9, 9, 9, 9, 9, 9, 9, 9, 9]))).toThrow('This isn’t TNEF: what follows its signature isn’t an attribute.');
    });

    it('says when a checksum doesn’t match, but not for the message class, as the spec has readers ignore it', () => {
        // The sum of "Chimera sample message" and its zero, modulo 65,536.
        const sum = tnefString('Chimera sample message').reduce((a, b) => a + b, 0) & 0xffff;
        expect(warningsOf(changed(0x00018004, (a) => ({ ...a, checksum: 0x1234 })))).toEqual([
            `Its attSubject’s checksum is 0x1234, but its data adds up to 0x${sum.toString(16).toUpperCase().padStart(4, '0')}: it was changed after it was written, or the program that wrote it got it wrong.`,
        ]);
        const r = parse(tnefStream(changed(0x00078008, (a) => ({ ...a, checksum: 0x1234 }))));
        expect(r.warnings).toEqual([]);
        expect(all(r.fields).find((f) => f.term === 'Checksum' && String(f.value).includes('ignore'))!.value).toBe('0x1234 (doesn’t match: readers ignore it here)');
    });

    it('says when the file is cut short', () => {
        const data = tnefFile();
        expect(parse(data.subarray(0, data.length - 1)).warnings).toEqual(['Attachment 2’s attAttachment ends without its checksum: the file has been cut short.']);
        const short = parse(data.subarray(0, data.length - 40));
        expect(short.warnings[0]).toMatch(/^Attachment 2’s attAttachment says its data is \d+ bytes, but only \d+ bytes are left: the file has been cut short\.$/);
    });

    it('says when attributes are out of the spec’s order', () => {
        const attributes = tnefAttributes();
        expect(warningsOf(attributes.slice(1))).toEqual(
            expect.arrayContaining([
                'The message doesn’t start with attTnefVersion, as the spec has every TNEF stream do.',
                'The message doesn’t have attOemCodepage second, as the spec has every TNEF stream do.',
            ])
        );
        const subject = attributes.find((a) => a.id === 0x00018004)!;
        expect(warningsOf([...attributes.filter((a) => a !== subject), subject])).toEqual(['Its attSubject comes after the attachments, but the spec has the message’s attributes come first.']);
        const props = attributes.findIndex((a) => a.id === 0x00069003);
        expect(warningsOf([...attributes.slice(0, props + 1), subject, ...attributes.slice(props + 1)].filter((a, i) => a !== subject || i === props + 1))).toEqual([
            'Its attSubject comes after attMsgProps, which the spec puts last among the message’s attributes.',
        ]);
        expect(warningsOf(changed(0x00069002, () => null))).toEqual(['Its attAttachTitle comes before any attAttachRendData, which the spec has begin each attachment.']);
    });

    it('says when an attribute is at the wrong level, or isn’t one the spec has', () => {
        const attributes = tnefAttributes();
        const title = attributes.findIndex((a) => a.id === 0x00018010);
        attributes.splice(title + 1, 0, { level: 2, id: 0x0002800c, data: tnefString('A body') });
        expect(warningsOf(attributes)).toEqual(['Attachment 1’s attBody is at an attachment’s level, but it’s about the message.']);
        expect(warningsOf(changed(0x00018004, (a) => ({ ...a, id: 0x00018010 })))).toEqual([
            'Its attAttachTitle is at the message’s level, but it’s about an attachment: the spec puts it at the attachment level.',
        ]);
        expect(warningsOf(changed(0x00018004, (a) => ({ ...a, id: 0x00067777 })))).toEqual(['Its attribute 0x00067777 isn’t one [MS-OXTNEF] has: its data is left as it is.']);
        expect(warningsOf(changed(0x00018004, (a) => ({ ...a, id: 0x00068004 })))).toEqual([
            'Its attSubject has the ID 0x00068004, where the spec has 0x00018004: the same attribute, saying its data is of another kind.',
        ]);
    });

    it('says when an attribute’s data isn’t what its kind allows', () => {
        expect(warningsOf(changed(0x00038005, (a) => ({ ...a, data: tnefDate(1997, 13, 23, 14, 2, 10, 3) })))).toEqual(['Its attDateSent is 1997-13-23 14:02:10, which isn’t a date.']);
        expect(warningsOf(changed(0x00038005, (a) => ({ ...a, data: a.data.length ? Array.from(a.data).slice(0, 12) : [] })))).toEqual([
            'Its attDateSent is 12 bytes, but the spec has it 14 bytes: seven 16-bit numbers.',
        ]);
        expect(warningsOf(changed(0x0004800d, (a) => ({ ...a, data: [5, 0] })))).toEqual(['Its attPriority is 5, but the spec has only 1 (high), 2 (normal) and 3 (low).']);
        expect(warningsOf(changed(0x00018004, (a) => ({ ...a, data: Array.from(a.data).slice(0, -1) })))).toEqual(['Its attSubject doesn’t end in a zero, as the spec has every string attribute do.']);
        expect(warningsOf(changed(0x00069002, (a) => ({ ...a, data: [4, 0, ...Array.from(a.data).slice(2)] })))).toEqual([
            'Attachment 1’s attAttachRendData says it’s of kind 4; the spec has only 1 (a file) and 2 (an OLE object).',
        ]);
        expect(warningsOf(changed(0x00069004, (a) => ({ ...a, data: [2, ...Array.from(a.data).slice(1)] })))).toEqual(['Its attRecipTable says it has 2 rows, but only 1 fit in it.']);
    });

    it('says when a property list breaks the spec’s rules', () => {
        const props = (list: number[]) => changed(0x00069003, (a) => ({ ...a, data: list }));
        // A property with one value has a count of 1 before it.
        expect(
            warningsOf(
                props(
                    tnefProperties([
                        {
                            ...tnefText(0x1000, 'one'),
                            values: [
                                [0x41, 0, 0, 0],
                                [0x42, 0, 0, 0],
                            ],
                        },
                    ])
                )
            )
        ).toEqual(['The message’s Body (text) says it has 2 values, but it’s a property with one.']);
        // A type TNEF doesn't have: its size can't be known, so nothing after it is read.
        const unknown = [...u32(2), 0x99, 0x00, 0x00, 0x10, 1, 2, 3, 4, ...tnefProperties([tnefLong(0x0017, 1)]).slice(4)];
        expect(warningsOf(props(unknown))).toEqual(['Its properties: Body (text) is of type 0x0099, which TNEF doesn’t have, so its size can’t be known: the rest of the list isn’t read.']);
        expect(warningsOf(props([...tnefProperties([tnefLong(0x0017, 1)]), 0, 0, 0, 0]))).toEqual([
            'Its properties have 4 bytes after the last of the 1 property they say they have, which nothing reads.',
        ]);
        const more = tnefProperties([tnefLong(0x0017, 1)]);
        more[0] = 3;
        expect(warningsOf(props(more))).toEqual(['Its properties say there are 3 properties, but only 1 fit in the list.']);
        const huge = tnefProperties([tnefText(0x1000, 'x')]);
        huge.splice(8, 4, ...u32(0x7fffffff));
        expect(warningsOf(props(huge))).toEqual([
            'The message’s Body (text) says it has 2,147,483,647 values, but it’s a property with one.',
            'Its properties: Body (text) says it has 2,147,483,647 values, more than fit in the list.',
        ]);
    });

    it('says when an object isn’t one the spec has, or an attached message isn’t TNEF', () => {
        const object = (value: number[]) =>
            changed(0x00069005, (a) => ({ ...a, data: tnefProperties([tnefText(0x3001, 'The note forwarded'), tnefLong(0x3705, 5), { type: 0x000d, id: 0x3701, values: [value] }]) }), 1);
        const other = [...IID_IMESSAGE.slice(0, 15), 0x47, 1, 2, 3, 4];
        expect(warningsOf(object(other))).toEqual([
            'Attachment 2’s Attachment is an object of interface {00020307-0000-0000-C000-000000000047}, which isn’t one the spec has: only messages, storages and streams.',
            'Attachment 2 (“The note forwarded”) says it’s a message, but no attached message is in it.',
        ]);
        expect(warningsOf(object([...IID_IMESSAGE, 1, 2, 3, 4, 5, 6, 7]))).toEqual([
            'Attachment 2’s attached message doesn’t start with TNEF’s signature, as the spec has it do.',
            'Attachment 2 (“The note forwarded”) says it’s a message, but no attached message is in it.',
        ]);
        expect(warningsOf(object([1, 2, 3]))).toEqual([
            'Attachment 2’s Attachment is an object of 3 bytes, too short for the interface ID it starts with.',
            'Attachment 2 (“The note forwarded”) says it’s a message, but no attached message is in it.',
        ]);
    });
});

describe('the HTML body', () => {
    it('is marked as HTML, for the Structure view to highlight', () => {
        const html = Array.from(new TextEncoder().encode('<p>Hello</p>'));
        const attributes = changed(0x00069003, (a) => ({ ...a, data: tnefProperties([{ type: 0x0102, id: 0x1013, values: [html] }]) }));
        const body = all(parse(tnefStream(attributes)).fields).find((f) => f.language);
        expect(body).toMatchObject({ value: '<p>Hello</p>', language: 'html' });
    });
});

function u32(v: number): number[] {
    return [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff];
}
