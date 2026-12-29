import { Bytes, bytesLabel, field, guid, hex } from '../core/bytes';
import type { Entry, Field, FormatParser, Preview } from '../core/types';
import {
    attachmentsIn,
    capital,
    decompressRtf,
    fixedValue,
    messagePreviews,
    messageSummary,
    messageTitle,
    METHODS,
    NAMES,
    namedProperty,
    pathAttachmentProblem,
    reminderSoundProblem,
    SETS,
    termOf,
    TYPE_NOTES,
    TYPE_TERMS,
    typeWords,
    valueLayout,
    type MsgAttachment,
    type MsgMessage,
    type MsgProperty,
} from './cfb/msg';
import { codePageName, decoder } from './cfb/properties';

/**
 * TNEF, the Transport Neutral Encapsulation Format: how Outlook and Exchange send a message's rich parts (its
 * formatting, attachments, meeting details and every MAPI property) through mail that can't carry them, as an
 * attachment called winmail.dat (MIME type application/ms-tnef). A mail program that doesn't read TNEF shows the
 * recipient winmail.dat instead of the attachments inside it.
 *
 * A stream is a 4-byte signature (78 9F 3E 22) and a 2-byte key no one uses any more, then attributes back to back,
 * each a level (1 for the message, 2 for an attachment), a 32-bit ID (the low 16 bits number it, the high 16 say what
 * kind of data it holds), the data's length, the data, and a checksum: the sum of the data's bytes, modulo 65,536. The
 * message's attributes come first: the TNEF version, the code page its strings are in, then the old fixed attributes
 * (subject, dates, class…) and attMsgProps, which holds any MAPI properties at all. Each attachment then starts with
 * attAttachRendData (how it's shown in the body), and has its own name, dates, data and attAttachment, its own
 * properties. A property list is a count, then each property's tag (type, then ID), for a named one (ID 0x8000 and up)
 * its set's GUID and its number or name, then its value: a fixed-size one as it is, others a count of values and each
 * value's size and bytes, everything padded to 4 bytes. A message attached to the message is a whole TNEF stream of its
 * own, inside a property of type object.
 *
 * See [MS-OXTNEF], "Transport Neutral Encapsulation Format (TNEF) Data Algorithm", revision 15.0
 * (https://learn.microsoft.com/openspecs/exchange_server_protocols/ms-oxtnef); its sample meeting response (3.2) is in
 * the tests. The attribute types' names (atpString, atpDate) are from Microsoft's tnef.h, in the MAPI SDK; the
 * properties' names from [MS-OXPROPS], as the .msg reader has them. tnefparse (Python) was the check: the same
 * attachments, by SHA-256, on its own test files and the Just Solve the File Format Problem collection's.
 */

const SIGNATURE = 0x223e9f78;

type Layout =
    'version' | 'codepage' | 'string' | 'class' | 'date' | 'priority' | 'status' | 'from' | 'owner' | 'bytes' | 'file' | 'metafile' | 'renddata' | 'props' | 'recipients' | 'number' | 'yes-no';

interface Kind {
    /** Its name in the spec, which also names its ID: attSubject, idSubject. */
    term: string;
    name: string;
    /** The level the spec puts it at. */
    level: 1 | 2;
    layout: Layout;
    /** The MAPI property it stands for, as the spec maps it. */
    property?: number;
    note: string;
}

/** Every attribute [MS-OXTNEF] 2.1.3.2 lists, by its ID. */
const ATTRIBUTES: Record<number, Kind> = {
    0x00089006: {
        term: 'attTnefVersion',
        name: 'TNEF version',
        level: 1,
        layout: 'version',
        note: 'The version of TNEF the stream is written in. The spec calls it legacy: any number will do, and writers put 0x00010000.',
    },
    0x00069007: {
        term: 'attOemCodepage',
        name: 'Code page',
        level: 1,
        layout: 'codepage',
        note: 'The code page the writer used for every string attribute, and for the 8-bit strings among the properties.',
    },
    0x00078008: {
        term: 'attMessageClass',
        name: 'Message class',
        level: 1,
        layout: 'class',
        property: 0x001a,
        note: 'What kind of item the message is (an email, a meeting request, a report), as text ending in a zero. A few old names stand for today’s: IPM.Microsoft Mail.Note is read as IPM.Note.',
    },
    0x00070600: {
        term: 'attOriginalMessageClass',
        name: 'Original message class',
        level: 1,
        layout: 'class',
        note: 'The class of the message this one was made from, such as the one a report is about.',
    },
    0x00008000: {
        term: 'attFrom',
        name: 'From',
        level: 1,
        layout: 'from',
        note: 'The sender, as one “triple”: a header, the name, and the address as its type, a colon and the address (SMTP:someone@example.com), then 8 zero bytes.',
    },
    0x00018004: { term: 'attSubject', name: 'Subject', level: 1, layout: 'string', property: 0x0037, note: 'The subject, as text ending in a zero.' },
    0x00038005: { term: 'attDateSent', name: 'Sent', level: 1, layout: 'date', property: 0x0039, note: 'When the message was sent.' },
    0x00038006: { term: 'attDateRecd', name: 'Delivered', level: 1, layout: 'date', property: 0x0e06, note: 'When the message was delivered.' },
    0x00068007: {
        term: 'attMessageStatus',
        name: 'Status',
        level: 1,
        layout: 'status',
        note: 'Whether the message has been read, sent or changed, and whether it has attachments, as bits. They stand for PidTagMessageFlags, numbered differently.',
    },
    0x00018009: {
        term: 'attMessageID',
        name: 'Message ID',
        level: 1,
        layout: 'string',
        note: 'The message’s search key (PidTagSearchKey), a number unique to it, written out in hex as text ending in a zero.',
    },
    0x0002800c: { term: 'attBody', name: 'Body', level: 1, layout: 'string', property: 0x1000, note: 'The body as plain text, ending in a zero.' },
    0x0004800d: {
        term: 'attPriority',
        name: 'Priority',
        level: 1,
        layout: 'priority',
        property: 0x0017,
        note: 'How important the message is, as a 16-bit number: 1 high, 2 normal, 3 low. It stands for PidTagImportance, which counts the other way (2 high, 0 low).',
    },
    0x00038020: { term: 'attDateModified', name: 'Last changed', level: 1, layout: 'date', property: 0x3008, note: 'When the message was last changed.' },
    0x00069003: {
        term: 'attMsgProps',
        name: 'Message properties',
        level: 1,
        layout: 'props',
        note: 'Any of the message’s MAPI properties, as a count and then each property. Where one says the same as an attribute before it, the property counts.',
    },
    0x00069004: {
        term: 'attRecipTable',
        name: 'Recipients',
        level: 1,
        layout: 'recipients',
        note: 'Who the message is to, as a count of rows and each row a list of properties. Mail sent as MIME leaves it out: the recipients are in the mail’s own headers.',
    },
    0x00060000: { term: 'attOwner', name: 'Owner', level: 1, layout: 'owner', note: 'For a meeting, whom it was received or sent for: a name and an address, each with its length before it.' },
    0x00060001: { term: 'attSentFor', name: 'Sent for', level: 1, layout: 'owner', note: 'For a meeting, whom it was sent on behalf of: a name and an address, each with its length before it.' },
    0x00060002: { term: 'attDelegate', name: 'Delegate', level: 1, layout: 'bytes', note: 'For a meeting, whom it was received on behalf of, as an entry ID.' },
    0x00030006: { term: 'attDateStart', name: 'Start', level: 1, layout: 'date', note: 'When the meeting starts.' },
    0x00030007: { term: 'attDateEnd', name: 'End', level: 1, layout: 'date', note: 'When the meeting ends.' },
    0x00050008: { term: 'attAidOwner', name: 'Owner’s appointment ID', level: 1, layout: 'number', note: 'For a meeting, the number of the organizer’s appointment.' },
    0x00040009: {
        term: 'attRequestRes',
        name: 'Response asked for',
        level: 1,
        layout: 'yes-no',
        note: 'For a meeting request, whether the organizer asked for a response: 1 yes, 0 no, in the low byte of 16 bits.',
    },
    0x0006800f: { term: 'attAttachData', name: 'Attached file', level: 2, layout: 'file', property: 0x3701, note: 'The attached file’s bytes, as they are.' },
    0x00018010: { term: 'attAttachTitle', name: 'File name', level: 2, layout: 'string', property: 0x3707, note: 'The attached file’s name, ending in a zero.' },
    0x00068011: {
        term: 'attAttachMetaFile',
        name: 'Picture of it',
        level: 2,
        layout: 'metafile',
        note: 'A picture to show for the attachment in the body (usually its icon and name), as a Windows metafile ([MS-WMF]).',
    },
    0x00038012: { term: 'attAttachCreateDate', name: 'Created', level: 2, layout: 'date', property: 0x3007, note: 'When the attached file was made.' },
    0x00038013: { term: 'attAttachModifyDate', name: 'Last changed', level: 2, layout: 'date', property: 0x3008, note: 'When the attached file was last changed.' },
    0x00069001: { term: 'attAttachTransportFilename', name: 'Name in transit', level: 2, layout: 'string', note: 'The name the attachment had in the mail that carried it, ending in a zero.' },
    0x00069002: {
        term: 'attAttachRendData',
        name: 'How it’s shown',
        level: 2,
        layout: 'renddata',
        note: 'How the attachment is shown in the body: whether it’s a file or an OLE object, where in the body, at what size, and whether the file is in MacBinary. Each attachment starts with it.',
    },
    0x00069005: { term: 'attAttachment', name: 'Attachment properties', level: 2, layout: 'props', note: 'Any of the attachment’s MAPI properties, as a count and then each property.' },
};

/**
 * Attributes outside the spec that real files have. Outlook writes attOriginalMessageClass as 0x00070006, as the MAPI
 * SDK's tnef.h numbers it, where [MS-OXTNEF]'s grammar has 0x00070600; older writers add attParentID and
 * attConversationID, which the spec dropped. They're read as what they are, without a warning.
 */
const LEGACY: Record<number, Kind> = {
    0x00070006: { ...ATTRIBUTES[0x00070600], note: `${ATTRIBUTES[0x00070600].note} Outlook numbers it 0x00070006, as Microsoft’s tnef.h does; the spec’s grammar has 0x00070600.` },
    0x0001800a: {
        term: 'attParentID',
        name: 'Parent ID',
        level: 1,
        layout: 'string',
        note: 'From the older TNEF: the search key of the message this one replies to, in hex. [MS-OXTNEF] no longer has it.',
    },
    0x0001800b: {
        term: 'attConversationID',
        name: 'Conversation ID',
        level: 1,
        layout: 'string',
        note: 'From the older TNEF: a number shared by a conversation’s messages, in hex. [MS-OXTNEF] no longer has it.',
    },
};

/** The kinds of data an attribute's ID says it holds, in its high 16 bits: their names in tnef.h, and in words. */
const ATTRIBUTE_TYPES: Record<number, [string, string]> = {
    0: ['atpTriples', 'An address (a triple)'],
    1: ['atpString', 'Text'],
    2: ['atpText', 'Long text'],
    3: ['atpDate', 'A date'],
    4: ['atpShort', 'A 16-bit number'],
    5: ['atpLong', 'A 32-bit number'],
    6: ['atpByte', 'Bytes'],
    7: ['atpWord', 'Text (a class name)'],
    8: ['atpDword', 'A 32-bit number'],
};

/** The class names older writers use, and the ones they stand for ([MS-OXTNEF] 2.3.3.4). */
const CLASSES: Record<string, string> = {
    'IPM.Microsoft Mail.Note': 'IPM.Note',
    'IPM.Microsoft Mail.Read Receipt': 'Report.IPM.Note.IPNRN',
    'IPM.Microsoft Mail.Non-Delivery': 'Report.IPM.Note.NDR',
    'IPM.Microsoft Schedule.MtgRespP': 'IPM.Schedule.Meeting.Resp.Pos',
    'IPM.Microsoft Schedule.MtgRespN': 'IPM.Schedule.Meeting.Resp.Neg',
    'IPM.Microsoft Schedule.MtgRespA': 'IPM.Schedule.Meeting.Resp.Tent',
    'IPM.Microsoft Schedule.MtgReq': 'IPM.Schedule.Meeting.Request',
    'IPM.Microsoft Schedule.MtgCncl': 'IPM.Schedule.Meeting.Canceled',
};

/** attMessageStatus's bits: their names in the spec, in words, and what each means. */
const STATUS: [number, string, string, string][] = [
    [0x20, 'fmsRead', 'Read', 'The message has been read (MSGFLAG_READ).'],
    [0x01, 'fmsModified', 'Changed', 'The message has been changed since it was received. It’s the opposite of MSGFLAG_UNMODIFIED.'],
    [0x04, 'fmsSubmitted', 'Submitted', 'The message has been handed to be sent (MSGFLAG_SUBMIT).'],
    [0x02, 'fmsLocal', 'Not sent', 'The message hasn’t been sent yet (MSGFLAG_UNSENT).'],
    [0x80, 'fmsHasAttach', 'Has attachments', 'The message has attachments (MSGFLAG_HASATTACH).'],
];

/** How many bytes each fixed-size property type's value takes, before padding to 4. */
const SCALAR: Record<number, number> = { 0x0002: 2, 0x0003: 4, 0x0004: 4, 0x0005: 8, 0x0006: 8, 0x0007: 8, 0x000a: 4, 0x000b: 2, 0x0014: 8, 0x0040: 8, 0x0048: 16 };
/** What a fixed-size value is, for its note. */
const SCALAR_NOTES: Record<number, string> = {
    0x0002: 'A 16-bit signed number.',
    0x0003: 'A 32-bit signed number.',
    0x0004: 'A 32-bit floating-point number.',
    0x0005: 'A 64-bit floating-point number.',
    0x0006: TYPE_NOTES[0x0006],
    0x0007: TYPE_NOTES[0x0007],
    0x000a: 'An error code (a 32-bit HRESULT), standing in for a value that couldn’t be had.',
    0x000b: 'Yes (1) or no (0), in 16 bits.',
    0x0014: TYPE_NOTES[0x0014],
    0x0040: TYPE_NOTES[0x0040],
    0x0048: 'A GUID.',
};

/** The interfaces an object's value may be, by IID ([MS-OXTNEF] 2.1.3.4): its name, and what follows it. */
const IID_MESSAGE = '{00020307-0000-0000-C000-000000000046}';
const INTERFACES: Record<string, string> = {
    [IID_MESSAGE]: 'IID_IMessage: an attached message, as a TNEF stream of its own',
    '{0000000B-0000-0000-C000-000000000046}': 'IID_IStorage: an OLE object, as a compound file',
    '{0000000C-0000-0000-C000-000000000046}': 'IID_IStream: an object’s data, as a stream of bytes',
};

/** More than this, and the rest of the file is left as one field each: no real message has nearly so many properties. */
const FIELD_BUDGET = 40_000;
/** Attached messages inside attached messages: no deeper than this. */
const DEEPEST = 8;
/** The most characters of a value shown in the tree. */
const SHOWN = 300;

const n = (v: number) => v.toLocaleString('en-US');
const clip = (text: string, most = SHOWN) => (text.length > most ? `${text.slice(0, most)}…` : text);
const hexBytes = (data: Uint8Array) => Array.from(data, (v) => v.toString(16).padStart(2, '0').toUpperCase()).join(' ');
const bytesWords = (data: Uint8Array) => `${bytesLabel(data.length)}${data.length ? `: ${hexBytes(data.subarray(0, 16))}${data.length > 16 ? ' …' : ''}` : ''}`;
const plural = (count: number, one: string, many = `${one}s`) => `${n(count)} ${count === 1 ? one : many}`;
/** Moves fields made at a value's own offsets to where the value is in the file. */
const shifted = (fields: Field[], by: number): Field[] => fields.map((f) => ({ ...f, offset: f.offset + by, children: f.children && shifted(f.children, by) }));

interface Reading {
    data: Uint8Array;
    b: Bytes;
    problems: string[];
    entries: Entry[];
    budget: { left: number; said: boolean };
}

/** One attachment as the stream gives it: its attributes and properties, gathered. */
interface Attachment extends MsgAttachment {
    /** Where its file's bytes are, for the contents list. */
    dataAt: number;
}

/** A TNEF stream read: its fields, and the message as properties. */
interface Stream {
    fields: Field[];
    message: MsgMessage;
    /** The message's class, as a reader takes it. */
    className: string;
    /** Where the last whole attribute ends. */
    end: number;
}

/** The result of a property list: its fields, its properties, and the messages and data its objects held. */
interface PropertyList {
    fields: Field[];
    properties: MsgProperty[];
    /** Where each property's bytes or object start, by its ID: for the contents list. */
    at: Map<number, number>;
    /** An attached message, from an object property. */
    message: MsgMessage | null;
    /** The bytes after an object's interface ID, when it isn't a message. */
    object: Uint8Array | null;
}

/** Reads the TNEF stream from `start` to `end`: the whole file, or an attached message inside it. */
function readStream(r: Reading, start: number, end: number, what: string, depth: number): Stream {
    const { data, b, problems } = r;
    const fields: Field[] = [
        {
            name: 'Header',
            offset: start,
            length: 6,
            term: 'TNEFHeader',
            value: 'TNEF',
            children: [
                field('Signature', start, 4, '78 9F 3E 22', 'Four bytes every TNEF stream starts with: 0x223E9F78, little-endian.', 'TNEFSignature', '0x223E9F78'),
                field(
                    'Legacy key',
                    start + 4,
                    2,
                    b.u16(start + 4),
                    'A number once used to match attachments up with the places in the body that show them. The spec calls it legacy: any number will do.',
                    'LegacyKey',
                    `0x${hex(b.u16(start + 4), 4)}`
                ),
            ],
        },
    ];
    // The message's attributes, then each attachment's, gathered as they come.
    const messageFields: Field[] = [];
    const attachmentGroups: { fields: Field[]; start: number }[] = [];
    // The code page attOemCodepage gives; 0 until it does.
    let oem = 0;
    let className = '';
    let lastMessageKind = '';
    const mapped: MsgProperty[] = [];
    let messageList: PropertyList | null = null;
    const recipients: MsgProperty[][] = [];
    const gathered: { mapped: MsgProperty[]; list: PropertyList | null; file: { at: number; data: Uint8Array } | null; title: string; start: number }[] = [];
    let at = start + 6;
    let count = 0;
    while (at < end) {
        if (at + 9 > end) break;
        const level = data[at];
        // Anything that isn't level 1 or 2 isn't an attribute: the stream has ended.
        if (level !== 1 && level !== 2) break;
        const id = b.u32(at + 1);
        const length = b.u32(at + 5);
        const known = ATTRIBUTES[id] ?? LEGACY[id];
        // An ID the spec doesn't have, whose low 16 bits are one it does: the same attribute, with another type.
        const byNumber = known ? undefined : Object.entries(ATTRIBUTES).filter(([k]) => (Number(k) & 0xffff) === (id & 0xffff));
        const kind: Kind | undefined = known ?? (byNumber?.length === 1 ? byNumber[0][1] : undefined);
        const name = kind?.name ?? `Attribute 0x${hex(id)}`;
        // The attachment it belongs to: each starts with attAttachRendData.
        const opens = level === 2 && (kind?.term === 'attAttachRendData' || !gathered.length);
        if (level === 2 && kind?.term !== 'attAttachRendData' && !gathered.length)
            problems.push(`${what === 'The message' ? 'Its' : `${what}’s`} ${kind?.term ?? `attribute 0x${hex(id)}`} comes before any attAttachRendData, which the spec has begin each attachment.`);
        if (opens) {
            gathered.push({ mapped: [], list: null, file: null, title: '', start: at });
            attachmentGroups.push({ fields: [], start: at });
        }
        const attachment = level === 2 ? gathered[gathered.length - 1] : null;
        const label = attachment ? `${what === 'The message' ? '' : `${what.replace(/^The /, '')} › `}Attachment ${gathered.length}` : what;
        const said = `${label === 'The message' ? 'Its' : `${label}’s`} ${kind?.term ?? `attribute 0x${hex(id)}`}`;
        const dataAt = at + 9;
        const room = end - dataAt;
        const cut = length > room || length + 2 > room;
        if (count === 0 && length > room && depth === 0 && !kind) throw new Error('This isn’t TNEF: what follows its signature isn’t an attribute.');
        const size = Math.min(length, room);
        const checksumAt = dataAt + size;
        const hasChecksum = !cut;
        if (length > room) problems.push(`${said} says its data is ${bytesLabel(length)}, but only ${bytesLabel(room)} are left: the ${depth ? 'attached message' : 'file'} has been cut short.`);
        else if (length + 2 > room) problems.push(`${said} ends without its checksum: the ${depth ? 'attached message' : 'file'} has been cut short.`);
        if (!kind) problems.push(`${said} isn’t one [MS-OXTNEF] has: its data is left as it is.`);
        else if (!known) problems.push(`${said} has the ID 0x${hex(id)}, where the spec has 0x${hex(Number(byNumber![0][0]))}: the same attribute, saying its data is of another kind.`);
        if (kind && kind.level === 2 && level === 1) problems.push(`${said} is at the message’s level, but it’s about an attachment: the spec puts it at the attachment level.`);
        if (kind && kind.level === 1 && level === 2) problems.push(`${said} is at an attachment’s level, but it’s about the message.`);

        // Where the spec puts it: the version and code page first, the message's attributes, then each attachment.
        if (count === 0 && id !== 0x00089006) problems.push(`${what} doesn’t start with attTnefVersion, as the spec has every TNEF stream do.`);
        if (count === 1 && id !== 0x00069007) problems.push(`${what} doesn’t have attOemCodepage second, as the spec has every TNEF stream do.`);
        if (level === 1 && attachmentGroups.length) problems.push(`${said} comes after the attachments, but the spec has the message’s attributes come first.`);
        else if (level === 1 && lastMessageKind === 'attMsgProps' && kind?.term !== 'attMsgProps')
            problems.push(`${said} comes after attMsgProps, which the spec puts last among the message’s attributes.`);
        if (level === 1) lastMessageKind = kind?.term ?? '';

        const stored = hasChecksum ? b.u16(checksumAt) : 0;
        let sum = 0;
        for (let i = dataAt; i < dataAt + size; i++) sum += data[i];
        sum &= 0xffff;
        // Some old writers got the message class's checksum wrong, and the spec has readers ignore it (2.3.3.4).
        if (hasChecksum && stored !== sum && kind?.layout !== 'class')
            problems.push(`${said}’s checksum is 0x${hex(stored, 4)}, but its data adds up to 0x${hex(sum, 4)}: it was changed after it was written, or the program that wrote it got it wrong.`);

        const value = kind
            ? readData(r, { kind, at: dataAt, size, oem, label, depth, id }, (p) => {
                  if (p.className !== undefined) className = p.className;
                  if (p.oem) oem = p.oem;
                  if (p.list && kind.layout === 'props' && level === 1) messageList = p.list;
                  if (p.list && kind.layout === 'props' && attachment) attachment.list = p.list;
                  if (p.recipients) recipients.push(...p.recipients);
                  if (p.mapped) (attachment ? attachment.mapped : mapped).push(...p.mapped);
                  if (p.file && attachment) attachment.file = p.file;
                  if (p.title !== undefined && attachment) attachment.title = p.title;
              })
            : { value: bytesLabel(size), children: undefined, term: 'Data', note: undefined };

        const type = id >>> 16;
        const idTerm = kind ? `id${kind.term.slice(3)}` : 'Attribute ID';
        const attribute: Field = {
            name,
            offset: at,
            length: dataAt + size + (hasChecksum ? 2 : 0) - at,
            value: value.value,
            note: kind?.note,
            term: kind?.term,
            children: [
                field(
                    'Level',
                    at,
                    1,
                    level === 1 ? 'The message' : 'An attachment',
                    'Whether the attribute is about the message (1) or one of its attachments (2).',
                    level === 1 ? 'attrLevelMessage' : 'attrLevelAttachment',
                    `0x0${level}`
                ),
                {
                    ...field(
                        'Attribute ID',
                        at + 1,
                        4,
                        kind ? kind.term : 'Not one the spec has',
                        'Which attribute this is. The low 16 bits number it, and the high 16 say what kind of data it holds.',
                        idTerm,
                        `0x${hex(id)}`
                    ),
                    children: [
                        field('Number', at + 1, 2, `0x${hex(id & 0xffff, 4)}`, 'Which attribute it is.', undefined, `0x${hex(id & 0xffff, 4)}`),
                        field(
                            'Kind of data',
                            at + 3,
                            2,
                            ATTRIBUTE_TYPES[type]?.[1] ?? `Not one TNEF has (${type})`,
                            'What the data is: 0 an address, 1 text, 2 long text, 3 a date, 4 a 16-bit number, 5 a 32-bit number, 6 bytes, 7 a class name, 8 a 32-bit number. Their names (atp…) are from Microsoft’s tnef.h.',
                            ATTRIBUTE_TYPES[type]?.[0],
                            `0x${hex(type, 4)}`
                        ),
                    ],
                },
                field('Length', at + 5, 4, bytesLabel(length), 'How many bytes of data follow, counting the zero that ends a string.', 'Length', length),
                ...(size ? [{ ...field('Data', dataAt, size, value.value, value.note, value.term), children: value.children }] : []),
                ...(hasChecksum
                    ? [
                          field(
                              'Checksum',
                              checksumAt,
                              2,
                              `0x${hex(stored, 4)}${stored === sum ? ' (matches)' : kind?.layout === 'class' ? ' (doesn’t match: readers ignore it here)' : ' (doesn’t match)'}`,
                              'The sum of the data’s bytes, modulo 65,536, counting any padding.',
                              'Checksum',
                              `0x${hex(stored, 4)}`
                          ),
                      ]
                    : []),
            ],
        };
        (level === 2 ? attachmentGroups[attachmentGroups.length - 1].fields : messageFields).push(attribute);
        count++;
        at = dataAt + size + (hasChecksum ? 2 : 0);
        if (cut) break;
    }
    if (!count && depth === 0 && end > start + 6) throw new Error('This isn’t TNEF: what follows its signature isn’t an attribute.');
    if (!count) problems.push(`${what} has no attributes after its signature.`);

    // The message's attributes: the version and code page, then the rest (the spec's MessageData).
    const [version, codePage] = messageFields;
    const leading = [version, codePage].filter((f) => f && (f.term === 'attTnefVersion' || f.term === 'attOemCodepage'));
    const others = messageFields.filter((f) => !leading.includes(f));
    fields.push(...leading);
    if (others.length)
        fields.push({
            name: 'Message',
            offset: others[0].offset,
            length: others[others.length - 1].offset + others[others.length - 1].length - others[0].offset,
            term: 'MessageData',
            value: plural(others.length, 'attribute'),
            note: 'The message’s attributes, then attMsgProps with its properties.',
            children: others,
        });

    // Each attachment: its attributes gathered, its properties over the attributes that say the same (as the spec has it).
    const attachments: Attachment[] = gathered.map((g, i) => {
        const label = `${what === 'The message' ? '' : `${what.replace(/^The /, '')} › `}Attachment ${i + 1}`;
        const own = g.list?.properties ?? [];
        const properties = [...g.mapped.filter((m) => !own.some((p) => p.id === m.id)), ...own];
        const get = (pid: number) => properties.find((p) => p.id === pid);
        const method = Number(get(0x3705)?.value.match(/^\d+/)?.[0] ?? 1);
        const fileName = get(0x3707)?.text || g.title || get(0x3704)?.text || get(0x3001)?.text || `attachment ${i + 1}`;
        const message = g.list?.message ?? null;
        // An attached message or OLE object is in the attachment's object property; the spec has attAttachData ignored for those (2.3.3.7).
        const object = method === 5 || method === 6 ? (g.list?.object ?? null) : null;
        const binary = g.list?.properties.find((p) => p.id === 0x3701 && p.type === 0x0102 && p.data);
        const file = object ? null : (g.file ?? (binary?.data ? { at: g.list!.at.get(0x3701) ?? 0, data: binary.data } : null));
        const fileData = object ?? file?.data ?? null;
        const elsewhere = pathAttachmentProblem(label, fileName, method, properties);
        if (elsewhere) problems.push(elsewhere);
        if (method === 5 && !message) problems.push(`${label} (“${fileName}”) says it’s a message, but no attached message is in it.`);
        return {
            label,
            fileName,
            method,
            data: message ? null : fileData,
            stream: null,
            properties,
            message,
            dataAt: object ? (g.list?.at.get(0x3701) ?? 0) : (file?.at ?? 0),
        };
    });
    attachmentGroups.forEach((g, i) => {
        const last = g.fields[g.fields.length - 1];
        fields.push({
            name: `Attachment ${i + 1}`,
            offset: g.start,
            length: last.offset + last.length - g.start,
            term: 'AttachData',
            value: attachments[i].fileName,
            note: 'One attachment’s attributes: attAttachRendData first, then any others, then attAttachment with its properties.',
            children: g.fields,
        });
    });

    // The message: its properties over the attributes that say the same.
    const list = messageList as PropertyList | null;
    const own = list?.properties ?? [];
    const properties = [...mapped.filter((m) => !own.some((p) => p.id === m.id)), ...own];
    let rtf: Uint8Array | null = null;
    const packed = own.find((p) => p.id === 0x1009 && p.type === 0x0102 && p.data);
    if (packed?.data) {
        const result = decompressRtf(packed.data);
        rtf = result.data;
        for (const w of result.problems) problems.push(`${what}’s RTF body: ${w}`);
    }
    const sound = reminderSoundProblem(properties, what);
    if (sound) problems.push(sound);
    const message: MsgMessage = { path: '', properties, recipients, attachments, rtf };
    const classProperty = properties.find((p) => p.id === 0x001a)?.text;
    return { fields, message, className: classProperty || className, end: at };
}

interface Place {
    kind: Kind;
    at: number;
    size: number;
    oem: number;
    label: string;
    depth: number;
    id: number;
}

/** What an attribute's data adds to the stream: its code page or class, the properties it stands for, and the like. */
interface Gathered {
    oem?: number;
    className?: string;
    list?: PropertyList;
    recipients?: MsgProperty[][];
    mapped?: MsgProperty[];
    file?: { at: number; data: Uint8Array };
    title?: string;
}

/** An attribute's data in words, broken into its parts by its layout. */
function readData(r: Reading, p: Place, gather: (g: Gathered) => void): { value: string; children: Field[] | undefined; term: string; note: string | undefined } {
    const { data, b, problems } = r;
    const { kind, at, size } = p;
    const end = at + size;
    const said = `${p.label === 'The message' ? 'Its' : `${p.label}’s`} ${kind.term}`;
    const text = decoder(p.oem || 1252);
    const asProperty = (id: number, type: number, value: string, extra: Partial<MsgProperty> = {}): MsgProperty => ({ id, type, name: NAMES[id] ?? `Property 0x${hex(id, 4)}`, value, ...extra });
    const wrongSize = (want: string) => {
        problems.push(`${said} is ${bytesLabel(size)}, but the spec has it ${want}.`);
        return { value: bytesWords(data.subarray(at, end)), children: undefined, term: 'Data', note: undefined };
    };
    switch (kind.layout) {
        case 'version': {
            if (size !== 4) return wrongSize('4 bytes');
            const v = b.u32(at);
            return { value: `0x${hex(v)}`, children: undefined, term: 'TNEFVersionData', note: 'Always 0x00010000 in practice.' };
        }
        case 'codepage': {
            if (size !== 8) return wrongSize('8 bytes: two code pages');
            const [primary, secondary] = [b.u32(at), b.u32(at + 4)];
            if (primary) gather({ oem: primary });
            if (secondary) problems.push(`${said} has a second code page, ${secondary}; the spec has it 0, unused.`);
            return {
                value: codePageName(primary),
                term: 'OEMCodePageData',
                note: undefined,
                children: [
                    field('Code page', at, 4, codePageName(primary), 'The Windows code page the strings are in: 1252 is Western European.', 'PrimaryCodePage', primary),
                    field('Second code page', at + 4, 4, secondary || 'None', 'Unused: the spec has it 0.', 'SecondaryCodePage', secondary),
                ],
            };
        }
        case 'string':
        case 'class': {
            const zero = size && data[end - 1] === 0 ? 1 : 0;
            const value = text.decode(data.subarray(at, end - zero));
            if (!zero && size) problems.push(`${said} doesn’t end in a zero, as the spec has every string attribute do.`);
            const children: Field[] = [
                field(
                    'Text',
                    at,
                    size - zero,
                    clip(value, 20_000),
                    p.oem ? `Text in the stream’s code page, ${codePageName(p.oem)}, as attOemCodepage says.` : 'Text in Windows Western (1252): no attOemCodepage says otherwise.'
                ),
            ];
            if (zero) children.push(field('Ending zero', end - 1, 1, '0', 'The zero that ends the text, counted in the length.'));
            let shown = value;
            if (kind.layout === 'class') {
                const bare = value.replace(/^Microsoft Mail v3\.0 /, '');
                const modern = CLASSES[bare] ?? bare;
                if (p.kind.term === 'attMessageClass') gather({ className: modern });
                if (modern !== value) shown = `${value} (read as ${modern})`;
                if (kind.property) gather({ mapped: [asProperty(kind.property, 0x001e, modern, { text: modern })] });
            } else if (kind.property) gather({ mapped: [asProperty(kind.property, 0x001e, clip(value), { text: value })] });
            if (kind.term === 'attAttachTitle') gather({ title: value });
            return { value: clip(shown), children, term: kind.layout === 'class' ? 'Message class' : 'String', note: undefined };
        }
        case 'date': {
            if (size !== 14) return wrongSize('14 bytes: seven 16-bit numbers');
            const parts = Array.from({ length: 7 }, (_, i) => b.u16(at + i * 2));
            const [year, month, day, hour, minute, second, weekday] = parts;
            const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
            const blank = parts.every((v) => v === 0);
            const real = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
            const valid = month >= 1 && month <= 12 && day >= 1 && day <= 31 && hour < 24 && minute < 60 && second < 61 && real.getUTCDate() === day;
            const pad = (v: number) => String(v).padStart(2, '0');
            const words = blank ? 'None' : `${year}-${pad(month)}-${pad(day)} ${pad(hour)}:${pad(minute)}:${pad(second)}`;
            if (!blank && !valid) problems.push(`${said} is ${words}, which isn’t a date.`);
            if (kind.property && valid) gather({ mapped: [asProperty(kind.property, 0x0040, words)] });
            const names: [string, string, string][] = [
                ['Year', 'wYear', ''],
                ['Month', 'wMonth', '1 for January.'],
                ['Day', 'wDay', '1 for the first of the month.'],
                ['Hour', 'wHour', ''],
                ['Minute', 'wMinute', ''],
                ['Second', 'wSecond', ''],
                ['Day of the week', 'wDayOfWeek', 'The spec has 1 for Monday; Windows counts 0 for Sunday, and the two agree but for Sunday.'],
            ];
            return {
                value: words,
                term: 'DTR',
                note: 'A date as seven 16-bit numbers (a Windows SYSTEMTIME without milliseconds). It doesn’t say its time zone.',
                children: names.map(([name, term, note], i) => field(name, at + i * 2, 2, i === 6 ? (days[weekday % 7] ?? String(weekday)) : String(parts[i]), note || undefined, term, parts[i])),
            };
        }
        case 'priority': {
            if (size !== 2) return wrongSize('2 bytes');
            const v = b.u16(at);
            const words = ({ 1: 'High', 2: 'Normal', 3: 'Low' } as Record<number, string>)[v];
            if (!words) problems.push(`${said} is ${v}, but the spec has only 1 (high), 2 (normal) and 3 (low).`);
            else gather({ mapped: [asProperty(0x0017, 0x0003, `${3 - v}: ${['low', 'normal', 'high'][3 - v]}`)] });
            return { value: words ?? String(v), children: undefined, term: 'Priority', note: undefined };
        }
        case 'status': {
            // The spec gives it 32 bits; its type says a byte, and older writers write one byte: the flags are in the first.
            if (size < 1 || size > 4) return wrongSize('1 to 4 bytes');
            const v = size === 4 ? b.u32(at) : data[at];
            const set = STATUS.filter(([bit]) => v & bit);
            const other = v & ~STATUS.reduce((a, [bit]) => a | bit, 0);
            return {
                value: [...set.map(([, , w]) => w), ...(other ? [`0x${hex(other, 2)}`] : [])].join(', ') || 'None',
                term: 'Status',
                note: undefined,
                children: STATUS.map(([bit, term, w, note]) => field(w, at, 1, v & bit ? 'Yes' : 'No', note, term, v & bit ? 1 : 0)),
            };
        }
        case 'from': {
            const trp = size >= 8 ? { id: b.u16(at), length: b.u16(at + 2), name: b.u16(at + 4), email: b.u16(at + 6) } : null;
            const fits = trp && 8 + trp.name + trp.email + 8 <= size && trp.length === 16 + trp.name + trp.email;
            if (!trp || !fits) {
                problems.push(`${said} doesn’t add up: its header’s lengths don’t fit the ${bytesLabel(size)} it has.`);
                return { value: bytesWords(data.subarray(at, end)), children: undefined, term: 'TRP-structure', note: undefined };
            }
            if (trp.id !== 4) problems.push(`${said}’s kind is ${trp.id}; the spec has only 4, a one-off address.`);
            const nameAt = at + 8;
            const emailAt = nameAt + trp.name;
            const nameText = text.decode(data.subarray(nameAt, nameAt + trp.name)).replace(/\0+$/, '');
            const emailText = text.decode(data.subarray(emailAt, emailAt + trp.email)).replace(/\0+$/, '');
            const colon = emailText.indexOf(':');
            const [addressType, address] = colon < 0 ? ['', emailText] : [emailText.slice(0, colon), emailText.slice(colon + 1)];
            gather({
                mapped: [
                    ...(nameText ? [asProperty(0x0c1a, 0x001e, nameText, { text: nameText })] : []),
                    ...(addressType ? [asProperty(0x0c1e, 0x001e, addressType, { text: addressType })] : []),
                    ...(address ? [asProperty(0x0c1f, 0x001e, address, { text: address })] : []),
                ],
            });
            const restAt = emailAt + trp.email;
            return {
                value: address ? `${nameText} <${address}>` : nameText,
                term: 'TRP-structure',
                note: undefined,
                children: [
                    {
                        ...field('Header', at, 8, 'A one-off address', 'Its kind, then the lengths of the whole, the name and the address.', 'TRP-header'),
                        children: [
                            field('Kind', at, 2, trp.id === 4 ? 'A one-off address' : String(trp.id), 'Always 4: a one-off address, written out here rather than looked up.', 'trpidOneOff', trp.id),
                            field(
                                'Length',
                                at + 2,
                                2,
                                bytesLabel(trp.length),
                                'The whole structure’s length: this header, the name, the address and the 8 zeros after them.',
                                'structure-length',
                                trp.length
                            ),
                            field('Name length', at + 4, 2, bytesLabel(trp.name), 'Counting its ending zero.', 'sender-name-length', trp.name),
                            field('Address length', at + 6, 2, bytesLabel(trp.email), 'Counting its ending zero.', 'sender-email-length', trp.email),
                        ],
                    },
                    field('Name', nameAt, trp.name, nameText, 'The sender’s name, ending in a zero.', 'sender-display-name'),
                    field('Address', emailAt, trp.email, emailText, 'The kind of address, a colon, and the address, ending in a zero.', 'sender-email'),
                    field('Empty', restAt, 8, bytesLabel(8), 'Eight zero bytes that end the structure.', 'empty'),
                    ...(restAt + 8 < end ? [field('Extra bytes', restAt + 8, end - restAt - 8, bytesLabel(end - restAt - 8), 'Bytes after the structure, which nothing reads.')] : []),
                ],
            };
        }
        case 'owner': {
            const nameLength = size >= 2 ? b.u16(at) : 0;
            const addressAt = at + 2 + nameLength;
            const addressLength = addressAt + 2 <= end ? b.u16(addressAt) : 0;
            if (size < 4 || addressAt + 2 + addressLength > end) {
                problems.push(`${said} doesn’t add up: its lengths run past its ${bytesLabel(size)}.`);
                return { value: bytesWords(data.subarray(at, end)), children: undefined, term: 'Data', note: undefined };
            }
            const nameText = text.decode(data.subarray(at + 2, addressAt)).replace(/\0+$/, '');
            const addressText = text.decode(data.subarray(addressAt + 2, addressAt + 2 + addressLength)).replace(/\0+$/, '');
            const restAt = addressAt + 2 + addressLength;
            return {
                value: `${nameText} <${addressText}>`,
                term: kind.term.slice(3),
                note: undefined,
                children: [
                    field('Name length', at, 2, bytesLabel(nameLength), 'Counting its ending zero.', 'display-name-length', nameLength),
                    field('Name', at + 2, nameLength, nameText, undefined, 'display-name'),
                    field('Address length', addressAt, 2, bytesLabel(addressLength), 'Counting its ending zero.', 'address-length', addressLength),
                    field('Address', addressAt + 2, addressLength, addressText, 'The kind of address, a colon, and the address, ending in a zero.', 'address'),
                    ...(restAt < end ? [field('Extra bytes', restAt, end - restAt, bytesLabel(end - restAt), 'Bytes after the address, which nothing reads.')] : []),
                ],
            };
        }
        case 'number': {
            if (size !== 4) return wrongSize('4 bytes');
            return { value: n(b.u32(at)), children: undefined, term: 'Data', note: undefined };
        }
        case 'yes-no': {
            if (size !== 2) return wrongSize('2 bytes');
            return { value: data[at] ? 'Yes' : 'No', children: undefined, term: 'Data', note: undefined };
        }
        case 'file': {
            gather({ file: { at, data: data.subarray(at, end) } });
            return { value: bytesLabel(size), children: undefined, term: 'Data', note: 'The file, as it is. It’s listed under Contents, to open or save.' };
        }
        case 'metafile': {
            const name = `${p.label.replace(/ › /g, ' - ')}, its picture.wmf`;
            if (size) r.entries.push({ name, label: name, offset: at, size, data: data.subarray(at, end) });
            return { value: bytesLabel(size), children: undefined, term: 'Data', note: 'A Windows metafile: the drawing commands for the picture. It’s listed under Contents, to open or save.' };
        }
        case 'bytes':
            return { value: bytesWords(data.subarray(at, end)), children: undefined, term: 'Data', note: undefined };
        case 'renddata': {
            if (size !== 14) return wrongSize('14 bytes');
            const type = b.u16(at);
            const position = b.i32(at + 2);
            const [width, height] = [b.i16(at + 6), b.i16(at + 8)];
            const flags = b.u32(at + 10);
            // 3, a picture, is from the older TNEF (tnef.h's atypPicture); the spec has only files and OLE objects.
            const types: Record<number, string> = { 1: 'A file', 2: 'An OLE object', 3: 'A picture' };
            if (!types[type]) problems.push(`${p.label}’s attAttachRendData says it’s of kind ${type}; the spec has only 1 (a file) and 2 (an OLE object).`);
            if (flags > 1) problems.push(`${p.label}’s attAttachRendData has flags 0x${hex(flags)}; the spec has only 0 and 1 (MacBinary).`);
            return {
                value: `${types[type] ?? `Kind ${type}`}${position === -1 ? ', not placed in the body' : `, at character ${n(position)} of the body`}`,
                term: 'attAttachRendData',
                note: undefined,
                children: [
                    field('Kind', at, 2, types[type] ?? String(type), '1 for a file (AttachTypeFile), 2 for an OLE object (AttachTypeOle).', 'AttachType', `0x${hex(type, 4)}`),
                    field(
                        'Place in the body',
                        at + 2,
                        4,
                        position === -1 ? 'None' : `Character ${n(position)}`,
                        'Where in the body the attachment is shown, counting characters (PidTagRenderingPosition); −1 (0xFFFFFFFF) when it isn’t.',
                        'AttachPosition',
                        `0x${hex(position)}`
                    ),
                    field('Width', at + 6, 2, width, 'How wide to show it, in pixels; 0 or −1 when not said.', 'RenderWidth', width),
                    field('Height', at + 8, 2, height, 'How tall to show it, in pixels; 0 or −1 when not said.', 'RenderHeight', height),
                    field(
                        'Flags',
                        at + 10,
                        4,
                        flags === 1 ? 'MacBinary' : flags ? `0x${hex(flags)}` : 'None',
                        '1 (FileDataMacBinary) when the file is in MacBinary, a Macintosh file’s data and resource forks together; 0 otherwise (FileDataDefault).',
                        'DataFlags',
                        `0x${hex(flags)}`
                    ),
                ],
            };
        }
        case 'props': {
            const list = readPropertyList(r, at, end, p.label, p.oem, p.depth);
            gather({ list });
            return { value: plural(list.properties.length, 'property', 'properties'), children: list.fields, term: kind.term === 'attMsgProps' ? 'MsgPropsData' : 'AttachPropsData', note: undefined };
        }
        case 'recipients': {
            if (size < 4) return wrongSize('at least 4 bytes, for its count of rows');
            const rows = b.u32(at);
            const children: Field[] = [field('Rows', at, 4, n(rows), 'How many recipients follow, each a list of properties.', 'NumRows', rows)];
            const recipients: MsgProperty[][] = [];
            let q = at + 4;
            for (let i = 0; i < rows && q < end; i++) {
                const list = readPropertyList(r, q, end, `${p.label === 'The message' ? '' : `${p.label} › `}Recipient ${i + 1}`, p.oem, p.depth);
                const last = list.fields[list.fields.length - 1];
                const rowEnd = last ? last.offset + last.length : q;
                children.push({ name: `Recipient ${i + 1}`, offset: q, length: rowEnd - q, term: 'RecipRow', value: rowName(list.properties), children: list.fields });
                recipients.push(list.properties);
                if (rowEnd <= q) break;
                q = rowEnd;
            }
            if (recipients.length < rows) problems.push(`${said} says it has ${plural(rows, 'row')}, but only ${n(recipients.length)} fit in it.`);
            if (q < end) {
                problems.push(`${said} has ${bytesLabel(end - q)} after its last row, which nothing reads.`);
                children.push(field('Extra bytes', q, end - q, bytesLabel(end - q), 'Bytes after the last row, which nothing reads.'));
            }
            gather({ recipients });
            return { value: recipients.map(rowName).join('; ') || 'None', children, term: 'RecipTableData', note: undefined };
        }
    }
}

/** A recipient in words: their name and address. */
function rowName(properties: MsgProperty[]): string {
    const get = (id: number) => properties.find((p) => p.id === id)?.text?.trim() ?? '';
    const name = get(0x3001);
    const address = get(0x39fe) || get(0x3003);
    return name && address && name !== address ? `${name} <${address}>` : name || address || 'a recipient';
}

/** A property list (MsgPropertyList): its count, then each property's tag, name if it's named, and values. */
function readPropertyList(r: Reading, start: number, end: number, what: string, oem: number, depth: number): PropertyList {
    const { data, b, problems, budget } = r;
    const out: PropertyList = { fields: [], properties: [], at: new Map(), message: null, object: null };
    const said = what === 'The message' ? 'Its properties' : `${what}’s properties`;
    if (end - start < 4) {
        problems.push(`${said} are ${bytesLabel(end - start)}, too few for their count.`);
        if (end > start) out.fields.push(field('Extra bytes', start, end - start, bytesLabel(end - start), 'Too few bytes for the count of properties.'));
        return out;
    }
    const count = b.u32(start);
    out.fields.push(field('Properties', start, 4, n(count), 'How many properties follow.', 'MsgPropertyCount', count));
    // 8-bit text in the code page attOemCodepage gives, or failing that PidTagInternetCodepage ([MS-OXTNEF] 2.3.3.2).
    let codePage = oem || 1252;
    // The HTML body, decoded once the list is read: PidTagInternetCodepage, which says its code page, may come after it.
    let html: { property: MsgProperty; field: Field } | null = null;
    let p = start + 4;
    let read = 0;
    const stop = (problem: string) => {
        problems.push(problem);
        if (p < end) out.fields.push(field('Not read', p, end - p, bytesLabel(end - p), 'The rest of the list, which can’t be read past the property before it.'));
        p = end;
    };
    while (read < count && p < end) {
        if (budget.left <= 0) {
            if (!budget.said) problems.push('The file has more properties than any real message: past the first ones, they’re left as one field each, unread.');
            budget.said = true;
            out.fields.push(field('Not broken down', p, end - p, bytesLabel(end - p), 'The rest of the list, left unread: the file has more properties than any real message.'));
            p = end;
            break;
        }
        const propertyAt = p;
        if (p + 4 > end) {
            stop(`${said} end partway through property ${n(read + 1)}’s tag.`);
            break;
        }
        const type = b.u16(p);
        const id = b.u16(p + 2);
        const tag = `${hex(id, 4)}${hex(type, 4)}`;
        const children: Field[] = [];
        p += 4;
        // A named property: its set, whether it's named by a number or a string, and the number or string.
        let named: { set: string; lid: number | null; name: string | null } | null = null;
        if (id >= 0x8000) {
            if (p + 20 > end) {
                stop(`${said} end partway through property ${n(read + 1)}’s name.`);
                break;
            }
            const set = guid(data, p);
            const kindValue = b.u32(p + 16);
            const spec: Field[] = [
                field('Set', p, 16, SETS[set] ? `The ${SETS[set]} set, ${set}` : set, 'The GUID of the property set it belongs to.', 'PropNameSpace', set),
                field(
                    'Named by',
                    p + 16,
                    4,
                    kindValue === 0 ? 'A number' : kindValue === 1 ? 'A string' : String(kindValue),
                    '0 if a number names it in its set (IDTypeNumber), 1 if a string does (IDTypeString).',
                    'PropIDType',
                    `0x${hex(kindValue)}`
                ),
            ];
            const specAt = p;
            p += 20;
            if (kindValue === 0) {
                if (p + 4 > end) {
                    stop(`${said} end partway through property ${n(read + 1)}’s name.`);
                    break;
                }
                const lid = b.u32(p);
                named = { set, lid, name: null };
                spec.push(field('Number', p, 4, `0x${hex(lid, 4)}`, 'The number that names the property in its set (its LID).', 'PropMapID', `0x${hex(lid)}`));
                p += 4;
            } else if (kindValue === 1) {
                if (p + 4 > end) {
                    stop(`${said} end partway through property ${n(read + 1)}’s name.`);
                    break;
                }
                const length = b.u32(p);
                if (length > end - p - 4) {
                    stop(`${said}: property ${n(read + 1)}’s name says it’s ${bytesLabel(length)}, past the end of the list.`);
                    break;
                }
                const name = new TextDecoder('utf-16le').decode(data.subarray(p + 4, p + 4 + length)).replace(/\0+$/, '');
                named = { set, lid: null, name };
                const padded = Math.min((length + 3) & ~3, end - p - 4);
                spec.push({
                    ...field('Name', p, 4 + padded, name, 'The string that names the property in its set.', 'PropMapString'),
                    children: [
                        field('Length', p, 4, bytesLabel(length), 'How many bytes the name takes, in UTF-16, counting its 2-byte ending zero.', undefined, length),
                        field('Name', p + 4, length, name, 'The name, in UTF-16, ending in a zero.'),
                        ...(padded > length ? [field('Padding', p + 4 + length, padded - length, bytesLabel(padded - length), 'To a multiple of 4 bytes.', 'PropMapPad')] : []),
                    ],
                });
                p += 4 + padded;
            } else {
                children.push({ ...field('Named property', specAt, p - specAt, set, undefined, 'NamedPropSpec'), children: spec });
                stop(`${said}: property ${n(read + 1)} is named in a way the spec doesn’t have (${kindValue}): the rest of the list can’t be read.`);
                break;
            }
            children.push({
                ...field(
                    'Named property',
                    specAt,
                    p - specAt,
                    named.name ?? `0x${hex(named.lid ?? 0, 4)} in ${SETS[set] ? `the ${SETS[set]} set` : set}`,
                    'Which name the property has: IDs from 0x8000 are only a stand-in for it.',
                    'NamedPropSpec'
                ),
                children: spec,
            });
        }
        const { name, term } = named ? namedProperty(named) : { name: NAMES[id] ?? `Property 0x${hex(id, 4)}`, term: termOf(id, type) };
        const property: MsgProperty = { id, type, name, value: '' };
        const base = type & 0xfff;
        const multi = (type & 0x1000) !== 0;
        const pad = (from: number, length: number): Field[] => {
            const padded = (length + 3) & ~3;
            return padded > length && from + padded <= end
                ? [field('Padding', from + length, padded - length, bytesLabel(padded - length), 'Zeros to a multiple of 4 bytes, counted in the attribute’s checksum.', 'PropertyPad')]
                : [];
        };
        const values: string[] = [];
        if (SCALAR[base] !== undefined && base !== 0x000d && !(multi && (base === 0x000a || base === 0x000b))) {
            const each = SCALAR[base];
            let total = 1;
            if (multi) {
                if (p + 4 > end) {
                    stop(`${said} end partway through ${name}’s count.`);
                    break;
                }
                total = b.u32(p);
                children.push(field('Values', p, 4, n(total), 'How many values follow.', 'PropertyContentCount', total));
                p += 4;
                if (total > (end - p) / ((each + 3) & ~3)) {
                    stop(`${said}: ${name} says it has ${n(total)} values, more than fit in the list.`);
                    break;
                }
            }
            for (let i = 0; i < total; i++) {
                if (p + each > end) break;
                const bytes = data.subarray(p, p + each);
                const value = base === 0x0048 ? guid(data, p) : fixedValue(new Bytes(Uint8Array.from({ length: 8 }, (_, k) => bytes[k] ?? 0)), 0, base, id);
                values.push(value);
                children.push(
                    field(multi ? `Value ${i + 1}` : 'Value', p, each, value, SCALAR_NOTES[base], 'MsgPropertyContent', `0x${hexBytes(bytes.slice().reverse()).replace(/ /g, '')}`),
                    ...pad(p, each)
                );
                p += Math.min((each + 3) & ~3, end - p);
            }
            if (values.length < total) {
                stop(`${said} end partway through ${name}’s value.`);
                break;
            }
        } else if (base === 0x001e || base === 0x001f || base === 0x0102 || base === 0x000d) {
            if (p + 4 > end) {
                stop(`${said} end partway through ${name}’s count.`);
                break;
            }
            const total = b.u32(p);
            children.push(field('Values', p, 4, n(total), multi ? 'How many values follow.' : 'How many values follow: always 1 for a property with one value.', 'MsgPropertyCount', total));
            if (!multi && total !== 1) problems.push(`${what}’s ${name} says it has ${n(total)} values, but it’s a property with one.`);
            p += 4;
            if (total > (end - p) / 4) {
                stop(`${said}: ${name} says it has ${n(total)} values, more than fit in the list.`);
                break;
            }
            let i = 0;
            for (; i < total; i++) {
                if (p + 4 > end) break;
                const length = b.u32(p);
                if (length > end - p - 4) {
                    problems.push(`${what}’s ${name} says its value is ${bytesLabel(length)}, past the end of the list.`);
                    break;
                }
                const contentAt = p + 4;
                const content = data.subarray(contentAt, contentAt + length);
                const parts: Field[] = [field('Size', p, 4, bytesLabel(length), 'How many bytes the value takes, not counting padding.', 'MsgPropertySize', length)];
                const valueField = readValue(r, { property, content, contentAt, base, tag, term, codePage, what, depth });
                values.push(valueField.words);
                if (!out.at.has(id)) out.at.set(id, valueField.dataAt ?? contentAt);
                if (valueField.message) out.message = valueField.message;
                if (valueField.object) out.object = valueField.object;
                if (valueField.html) html = { property, field: valueField.html };
                parts.push(...valueField.fields, ...pad(contentAt, length));
                children.push({
                    ...field(total === 1 ? 'Value' : `Value ${i + 1}`, p, Math.min(4 + ((length + 3) & ~3), end - p), clip(valueField.words), undefined, 'PropertyVariableContent'),
                    children: parts,
                });
                p = Math.min(contentAt + ((length + 3) & ~3), end);
            }
            if (i < total) {
                stop(`${said} end partway through ${name}’s values.`);
                break;
            }
        } else {
            stop(`${said}: ${name} is of type 0x${hex(type, 4)}, which TNEF doesn’t have, so its size can’t be known: the rest of the list isn’t read.`);
            break;
        }
        property.value = multi ? values.join('; ') : (values[0] ?? '');
        if (id === 0x3fde && base === 0x0003 && !oem && Number(property.value) > 0) codePage = Number(property.value);
        out.properties.push(property);
        read++;
        budget.left -= 4 + children.length;
        out.fields.push({
            name,
            offset: propertyAt,
            length: p - propertyAt,
            value: clip(property.value),
            term: term ?? `0x${tag}`,
            children: [
                {
                    ...field(
                        'Property tag',
                        propertyAt,
                        4,
                        `0x${tag}`,
                        'Which property this is, and how its value is kept: the high 16 bits are its ID, and the low 16 its type. Stored little-endian, the type comes first.',
                        'MsgPropertyTag',
                        `0x${tag}`
                    ),
                    children: [
                        field(
                            'Type',
                            propertyAt,
                            2,
                            capital(typeWords(type)),
                            `What kind of value it has, by its number in [MS-OXCDATA]${TYPE_TERMS[base] ? `, which calls this one ${multi ? TYPE_TERMS[base].replace(/^Ptyp/, 'PtypMultiple') : TYPE_TERMS[base]}` : ''}.`,
                            'MsgPropertyType',
                            `0x${hex(type, 4)}`
                        ),
                        field(
                            'ID',
                            propertyAt + 2,
                            2,
                            name,
                            id >= 0x8000
                                ? 'IDs from 0x8000 are named properties: the name that follows says which property it is, and the ID only stands in for it.'
                                : `Which property it is, by its number in [MS-OXPROPS]${term ? `, which names it ${term}` : ''}.`,
                            'MsgPropertyId',
                            `0x${hex(id, 4)}`
                        ),
                    ],
                },
                ...children,
            ],
        });
    }
    if (read < count && p >= end && !problems.some((w) => w.startsWith(said))) problems.push(`${said} say there are ${plural(count, 'property', 'properties')}, but only ${n(read)} fit in the list.`);
    if (p < end) {
        problems.push(`${said} have ${bytesLabel(end - p)} after the last of the ${plural(count, 'property', 'properties')} they say they have, which nothing reads.`);
        out.fields.push(field('Extra bytes', p, end - p, bytesLabel(end - p), 'Bytes after the last property, which nothing reads.'));
    }
    const body = html as { property: MsgProperty; field: Field } | null;
    if (body?.property.data) {
        const internet = Number(out.properties.find((q) => q.id === 0x3fde && (q.type & 0xfff) === 0x0003)?.value) || codePage;
        body.property.text = decoder(internet).decode(body.property.data);
        body.field.value = clip(body.property.text, 20_000);
        body.field.language = 'html';
        body.field.note = `The body as HTML, in ${codePageName(internet)}${internet === codePage ? '' : ', as PidTagInternetCodepage says'}. It’s listed under Contents as body.html.`;
    }
    // Properties that say the same thing twice: Exchange writes some of its own twice (PidTagSendRichInfo), so it isn't called out.
    return out;
}

interface ValueReading {
    property: MsgProperty;
    content: Uint8Array;
    contentAt: number;
    base: number;
    tag: string;
    term: string | undefined;
    codePage: number;
    what: string;
    depth: number;
}

/** One value of a text, bytes or object property: its parts, and what it says. */
function readValue(r: Reading, v: ValueReading): { fields: Field[]; words: string; message?: MsgMessage | null; object?: Uint8Array | null; dataAt?: number; html?: Field } {
    const { property, content, contentAt, base, tag, term, codePage, what } = v;
    if (base === 0x001e || base === 0x001f) {
        const width = base === 0x001f ? 2 : 1;
        let zero = 0;
        while (zero + width <= content.length && content.subarray(content.length - zero - width, content.length - zero).every((x) => x === 0)) zero += width;
        const text = (base === 0x001f ? new TextDecoder('utf-16le') : decoder(codePage)).decode(content.subarray(0, content.length - zero));
        property.text = property.text === undefined ? text : `${property.text}; ${text}`;
        return {
            words: text,
            fields: [
                field(
                    'Text',
                    contentAt,
                    content.length - zero,
                    clip(text, 20_000),
                    base === 0x001f ? 'Text in UTF-16, little-endian.' : `Text in the message’s code page, ${codePageName(codePage)}.`,
                    'MsgPropertyContent'
                ),
                ...(zero ? [field('Ending zero', contentAt + content.length - zero, zero, '0', 'The zero that ends the text, counted in its size.')] : []),
            ],
        };
    }
    if (base === 0x000d) {
        if (content.length < 16) {
            r.problems.push(`${what}’s ${property.name} is an object of ${bytesLabel(content.length)}, too short for the interface ID it starts with.`);
            return { words: bytesLabel(content.length), fields: [field('Object', contentAt, content.length, bytesLabel(content.length), undefined, 'MsgPropertyContent')] };
        }
        const iid = guid(content, 0);
        const kind = INTERFACES[iid];
        const fields: Field[] = [field('Interface ID', contentAt, 16, kind ?? iid, 'What the object is: an attached message, an OLE storage or a stream.', 'Interface Identifier', iid)];
        if (!kind) r.problems.push(`${what}’s ${property.name} is an object of interface ${iid}, which isn’t one the spec has: only messages, storages and streams.`);
        const bodyAt = contentAt + 16;
        const body = content.subarray(16);
        if (iid === IID_MESSAGE) {
            if (v.depth >= DEEPEST) {
                r.problems.push(`${what} is a message inside messages more than ${DEEPEST} deep: what’s in it isn’t read.`);
                fields.push(field('Attached message', bodyAt, body.length, bytesLabel(body.length), 'A TNEF stream, not read here.'));
                return { words: 'an attached message', fields };
            }
            if (body.length < 6 || new Bytes(body).u32(0) !== SIGNATURE) {
                r.problems.push(`${what}’s attached message doesn’t start with TNEF’s signature, as the spec has it do.`);
                fields.push(field('Attached message', bodyAt, body.length, bytesLabel(body.length), 'Should be a TNEF stream, but doesn’t start like one.'));
                return { words: 'an attached message', fields };
            }
            const inner = readStream(r, bodyAt, bodyAt + body.length, what, v.depth + 1);
            if (inner.end < bodyAt + body.length) {
                r.problems.push(`${what}’s attached message has ${bytesLabel(bodyAt + body.length - inner.end)} after its last attribute, which nothing reads.`);
                inner.fields.push(
                    field('Extra bytes', inner.end, bodyAt + body.length - inner.end, bytesLabel(bodyAt + body.length - inner.end), 'Bytes after the last attribute, which nothing reads.')
                );
            }
            r.entries.push({ name: `${what.replace(/ › /g, ' - ')}.tnef`, label: `${what}: the attached message (TNEF)`, offset: bodyAt, size: body.length, data: body, format: 'tnef' });
            fields.push({
                name: 'Attached message',
                offset: bodyAt,
                length: body.length,
                term: 'TNEFStream',
                value: clip(inner.message.properties.find((p) => p.id === 0x0037)?.text ?? 'A message'),
                children: inner.fields,
            });
            return { words: 'an attached message', fields, message: inner.message, dataAt: bodyAt };
        }
        fields.push(field(kind ? 'Object' : 'Data', bodyAt, body.length, bytesLabel(body.length), kind ? 'The object’s data. It’s listed under Contents, to open or save.' : undefined));
        return { words: `${kind ? kind.split(':')[0] : iid}, ${bytesLabel(body.length)}`, fields, object: body, dataAt: bodyAt };
    }
    // Bytes. The HTML body is kept as bytes, in the code page PidTagInternetCodepage gives.
    property.data = content;
    if (property.id === 0x1013) {
        r.entries.push({
            name: `${v.what === 'The message' ? 'body' : v.what.replace(/ › /g, ' - ')}.html`,
            label: `${v.what === 'The message' ? '' : `${v.what}: `}body.html`,
            offset: contentAt,
            size: content.length,
            data: content,
        });
        const html = field('HTML', contentAt, content.length, '', undefined, 'MsgPropertyContent');
        return { words: bytesLabel(content.length), fields: [html], html };
    }
    const layout = valueLayout({ ...property, value: bytesWords(content) }, content, tag, term, codePage);
    return { words: layout.value ?? bytesWords(content), fields: shifted(layout.fields, contentAt) };
}

const parser: FormatParser = {
    parse(data) {
        const b = new Bytes(data);
        if (data.length < 6 || b.u32(0) !== SIGNATURE) throw new Error('This isn’t TNEF: it doesn’t start with 78 9F 3E 22.');
        const r: Reading = { data, b, problems: [], entries: [], budget: { left: FIELD_BUDGET, said: false } };
        const stream = readStream(r, 0, data.length, 'The message', 0);
        const m = stream.message;
        const all = attachmentsIn(m) as Attachment[];
        const entries: Entry[] = [];
        for (const a of all) if (a.data) entries.push({ name: a.fileName, label: `${a.label}: ${a.fileName}`, offset: a.dataAt, size: a.data.length, data: a.data });
        const bodies = [m, ...all.flatMap((a) => (a.message ? [a.message] : []))];
        for (const [i, body] of bodies.entries()) {
            if (!body.rtf) continue;
            const owner = i ? all.find((a) => a.message === body)!.label : '';
            entries.push({ name: 'body.rtf', label: owner ? `${owner}: body.rtf` : 'body.rtf', offset: 0, size: body.rtf.length, data: body.rtf, format: 'rtf' });
        }
        entries.push(...r.entries);
        const summary = messageSummary(m);
        const methods = all.filter((a) => a.method !== 1).map((a) => `${a.fileName}: ${METHODS[a.method] ?? `method ${a.method}`}`);
        if (methods.length) summary.push(['Attached as', methods.join('; ')]);
        const previews = messagePreviews(m);
        const preview: Preview = previews.length > 1 ? { kind: 'stack', items: previews } : previews[0].preview;
        return {
            title: `${messageTitle(stream.className)}, in TNEF (winmail.dat)`,
            summary,
            fields: stream.fields,
            entries,
            preview,
            end: stream.end,
            warnings: r.problems,
        };
    },
};

export default parser;
