import { describe, expect, it } from 'vitest';
import type { Parsed } from '../../core/types';
import { lzfuCompress, msgText, outlookMessage, outlookMessageParts, type MsgSample } from '../../testing/samples';
import { detect } from '../index';
import { inspect } from '../inspect';
import cfb from './index';
import { decompressRtf } from './msg';

const parse = (data: Uint8Array) => cfb.parse(data, { name: 'message.msg', names: [] }) as Parsed;
const hexBytes = (s: string) => Uint8Array.from(s.trim().split(/\s+/), (h) => parseInt(h, 16));
const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const text = (data: Uint8Array) => new TextDecoder('latin1').decode(data);
const items = (r: Parsed) => {
    if (r.preview?.kind !== 'stack') throw new Error('no stack');
    return r.preview.items;
};
/** The sample message, changed. */
const changed = (change: (parts: MsgSample) => void) => {
    const parts = outlookMessageParts();
    change(parts);
    return parse(outlookMessage(parts));
};

describe('Outlook messages', () => {
    it('reads a message: who it’s from and to, when, the subject, its body, its attachment and its properties', async () => {
        const data = outlookMessage();
        expect(detect(data, 'message.msg').id).toBe('cfb');
        expect(detect(data, null).id).toBe('cfb');
        const inspected = await inspect(data, { name: 'message.msg', names: [] });
        expect(inspected.checks).toEqual([]);
        const r = inspected.parsed;
        expect(r.warnings).toEqual([]);
        expect(r.title).toBe('Outlook email');
        expect(r.summary.slice(0, 5)).toEqual([
            ['Subject', 'Chimera sample message'],
            ['From', 'Chimera <sample@example.com>'],
            ['To', 'Reader'],
            ['Sent', '1997-04-23 14:02:10 UTC'],
            ['Attachments', 'notes.txt (48 bytes)'],
        ]);
        expect(items(r).map((i) => i.title)).toEqual(['Message', 'Properties', 'Streams']);
        expect(items(r)[0].preview).toEqual({
            kind: 'text',
            text: 'From: Chimera <sample@example.com>\nTo: Reader\nSent: 1997-04-23 14:02:10 UTC\nSubject: Chimera sample message\nAttachments: notes.txt\n\nThe body, as text.\r\nIt has two lines.',
        });
        // The attachment under its own name, and the RTF body decompressed.
        const attachment = r.entries!.find((e) => e.label === 'Attachment 1: notes.txt')!;
        expect(attachment.name).toBe('notes.txt');
        expect(text(attachment.data)).toBe('Notes attached to the .chimera sample message.\r\n');
        expect(attachment.offset).toBe(r.entries!.find((e) => e.label === '__attach_version1.0_#00000000/__substg1.0_37010102')!.offset);
        const rtf = r.entries!.find((e) => e.label === 'body.rtf')!;
        expect(text(rtf.data)).toBe('{\\rtf1\\ansi\\ansicpg1252\\deff0{\\fonttbl{\\f0\\fswiss Arial;}}\\pard\\f0\\fs20 The body, as RTF. The body, as RTF, again.\\par\r\n}');
        // Every property, by what it is, in groups for the message, its recipient and its attachment.
        const table = items(r)[1].preview;
        if (table.kind !== 'table') throw new Error('no table');
        expect(table.groups).toEqual(['Message', 'Recipient 1', 'Attachment 1']);
        const row = (group: string, property: string) => table.rows.find((x) => x.group === group && x.cells.property === property)?.cells;
        expect(row('Message', 'Kind of item (message class)')).toEqual({ property: 'Kind of item (message class)', id: '0x001A', type: 'text', value: 'IPM.Note' });
        expect(row('Message', 'Message flags')?.value).toBe('17');
        expect(row('Recipient 1', 'Recipient kind')?.value).toBe('1: To');
        expect(row('Attachment 1', 'How it’s attached')?.value).toBe('1: the file, in the message');
        expect(row('Message', 'Body (RTF, compressed)')?.value).toMatch(/^\d+ bytes: [0-9A-F ]+ …$/);
    });

    it('reads a message attached to the message, and its attachments', () => {
        const r = changed((m) => {
            m.attachments[0] = [msgText(0x3707, 'forwarded.msg'), { id: 0x3705, type: 0x0003, value: 5 }, { id: 0x3701, type: 0x000d, value: 0 }];
            const inner = outlookMessageParts();
            inner.properties = [msgText(0x001a, 'IPM.Note'), msgText(0x0037, 'The message inside')];
            inner.attachments[0][0] = msgText(0x3707, 'inner.txt');
            m.embedded = [{ attachment: 0, message: inner }];
        });
        expect(r.warnings).toEqual([]);
        expect(r.entries!.map((e) => e.label).filter((l) => !l.includes('__'))).toEqual(['Attachment 1 › Attachment 1: inner.txt', 'body.rtf']);
        const table = items(r).find((i) => i.title === 'Properties')!.preview;
        if (table.kind !== 'table') throw new Error('no table');
        expect(table.groups).toEqual(['Message', 'Recipient 1', 'Attachment 1', 'Attachment 1 › Message', 'Attachment 1 › Message › Recipient 1', 'Attachment 1 › Attachment 1']);
        expect(table.rows.find((x) => x.group === 'Attachment 1 › Message' && x.cells.property === 'Subject')?.cells.value).toBe('The message inside');
        expect(table.rows.find((x) => x.group === 'Attachment 1' && x.cells.property === 'Attachment')?.cells.value).toBe('a storage of its own');
    });

    it('names Outlook’s other kinds of item by their class', () => {
        const kind = (c: string) => changed((m) => (m.properties[0] = msgText(0x001a, c))).title;
        expect(kind('IPM.Appointment')).toBe('Outlook appointment');
        expect(kind('IPM.Note.SMIME')).toBe('Outlook email');
        expect(kind('IPM.Schedule.Meeting.Request')).toBe('Outlook meeting request');
        expect(kind('IPM.Something')).toBe('Outlook message (IPM.Something)');
    });

    it('warns about a reminder whose sound is on another computer', () => {
        const r = changed((m) => {
            m.named = [0x851f];
            m.properties.push(msgText(0x8000, '\\\\192.0.2.1\\share\\ding.wav'));
        });
        expect(r.warnings).toEqual([
            'The message has a reminder whose sound is \\\\192.0.2.1\\share\\ding.wav, a file on another computer: when the reminder goes off, Outlook fetches it, and before its March 2023 update sent that computer the user’s Windows sign-in to do so (CVE-2023-23397).',
        ]);
        // A file on this one is what reminders play.
        expect(changed((m) => ((m.named = [0x851f]), m.properties.push(msgText(0x8000, 'C:\\Windows\\Media\\Ding.wav')))).warnings).toEqual([]);
    });

    it('warns about an attachment that’s a path to a file elsewhere', () => {
        const r = changed((m) => (m.attachments[0] = [msgText(0x3707, 'report.pdf'), { id: 0x3705, type: 0x0003, value: 4 }, msgText(0x370d, '\\\\files.example\\share\\report.pdf')]));
        expect(r.warnings).toEqual(['Attachment 1 (“report.pdf”) isn’t in the message: it’s a path to a file elsewhere, \\\\files.example\\share\\report.pdf, which Outlook opens from there.']);
    });

    it('says when the property list and the streams disagree', () => {
        // A size that's neither the stream's nor the stream's and its ending zero.
        expect(changed((m) => (m.properties[1] = { ...msgText(0x0037, 'Subject'), size: 40 })).warnings).toEqual(['The message says Subject (0x0037001F) is 40 bytes, but its stream is 14 bytes.']);
        // The ending zero counted, or not: Outlook does both.
        expect(changed((m) => (m.properties[1] = { ...msgText(0x0037, 'Subject'), size: 14 })).warnings).toEqual([]);
        // A stream the list doesn't have.
        expect(changed((m) => (m.extra = [{ name: '__substg1.0_1234001F', data: ascii('h\0i\0') }])).warnings).toEqual([
            'The message has a stream its property list doesn’t have, which Outlook doesn’t read: “__substg1.0_1234001F”.',
        ]);
        // Counts in the header that aren't what's there.
        expect(changed((m) => (m.said = { recipients: 2, attachments: 0 })).warnings).toEqual([
            'The message says it has 2 recipients, but 1 are in it.',
            'The message says it has 0 attachments, but 1 are in it.',
        ]);
    });

    it('says when a listed property’s stream is missing', () => {
        const data = outlookMessage();
        // Rename the subject's stream in the directory: listed but missing, and a stream nothing lists.
        const name = Array.from('__substg1.0_0037001F', (c) => [c.charCodeAt(0), 0]).flat();
        let at = -1;
        for (let o = 512; o < data.length && at < 0; o += 128) if (name.every((v, i) => data[o + i] === v)) at = o;
        data[at + 2 * 19] = 'E'.charCodeAt(0);
        expect(parse(data).warnings).toEqual([
            'The message lists Subject (0x0037001F), but its stream “__substg1.0_0037001F” isn’t there.',
            'The message has a stream its property list doesn’t have, which Outlook doesn’t read: “__substg1.0_0037001E”.',
        ]);
    });
});

describe('compressed RTF', () => {
    // [MS-OXRTFCP] 3.1: the specification's own examples.
    it('decompresses the specification’s examples', () => {
        const simple = decompressRtf(hexBytes('2d 00 00 00 2b 00 00 00 4c 5a 46 75 f1 c5 c7 a7 03 00 0a 00 72 63 70 67 31 32 35 42 32 0a f3 20 68 65 6c 09 00 20 62 77 05 b0 6c 64 7d 0a 80 0f a0'));
        expect(simple).toEqual({ data: ascii('{\\rtf1\\ansi\\ansicpg1252\\pard hello world}\r\n'), problems: [] });
        // A copy that reads what it writes, past where writing started.
        const crossing = decompressRtf(hexBytes('1a 00 00 00 1c 00 00 00 4c 5a 46 75 e2 d4 4b 51 41 00 04 20 57 58 59 5a 0d 6e 7d 01 0e b0'));
        expect(crossing).toEqual({ data: ascii('{\\rtf1 WXYZWXYZWXYZWXYZWXYZ}'), problems: [] });
    });

    it('gives back what the test’s compressor packed, past the dictionary’s 4,096 bytes', () => {
        let seed = 3;
        const rtf = ascii(`{\\rtf1\\ansi ${Array.from({ length: 900 }, (_, i) => (i % 7 ? 'repeat \\par ' : `${((seed = (seed * 1103515245 + 12345) >>> 0) >>> 8).toString(36)} `)).join('')}}`);
        expect(rtf.length).toBeGreaterThan(9000);
        const r = decompressRtf(lzfuCompress(rtf));
        expect(r.problems).toEqual([]);
        expect(r.data).toEqual(rtf);
    });

    it('says what’s wrong with a compressed body that’s broken', () => {
        const good = lzfuCompress(ascii('{\\rtf1 hello}'));
        const tampered = good.slice();
        tampered[20] ^= 1;
        expect(decompressRtf(tampered).problems[0]).toMatch(/^Its CRC is 0x[0-9A-F]{8}, but its data’s is 0x[0-9A-F]{8}: it’s been changed or damaged\.$/);
        const longer = Uint8Array.from([...good, 0]);
        // A byte past what the header covers: the CRC is of what it covers.
        expect(decompressRtf(longer).problems).toEqual(['Its header says it’s 28 bytes, but it’s 29 bytes.']);
        const kind = good.slice();
        kind.set(ascii('ABCD'), 8);
        expect(decompressRtf(kind)).toEqual({ data: new Uint8Array(0), problems: ['It’s marked 0x44434241, neither compressed (“LZFu”) nor not (“MELA”).'] });
        // Not compressed: the RTF as it is.
        const plain = Uint8Array.from([...[17, 0, 0, 0], ...[5, 0, 0, 0], ...ascii('MELA'), 0, 0, 0, 0, ...ascii('{\\rtf')]);
        expect(decompressRtf(plain)).toEqual({ data: ascii('{\\rtf'), problems: [] });
        // A header that says more than there is.
        const short = good.slice();
        short[4] = 99;
        expect(decompressRtf(short).problems).toEqual(['It decompresses to 13 bytes, but its header says 99 bytes.']);
        expect(decompressRtf(new Uint8Array(4)).problems).toEqual(['It’s 4 bytes, shorter than its 16-byte header.']);
    });
});
