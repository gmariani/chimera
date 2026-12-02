import { Bytes, bytesLabel, fileTime, guid, hex } from '../../core/bytes';
import { crc32 } from '../../core/crc32';
import { decoder } from './properties';

/**
 * Outlook messages (.msg, and .oft templates): a compound file whose streams are a message's MAPI properties. The
 * "__properties_version1.0" stream lists them, 16 bytes each (a tag that's the property's ID and type, flags, then the
 * value itself when it fits in 8 bytes, or its size when it doesn't), after a header: 32 bytes for the message (the
 * next recipient's and attachment's numbers, and how many there are of each), 24 for a message attached to another, 8
 * for a recipient or an attachment. A value that doesn't fit is in a stream of its own, "__substg1.0_" and the tag in
 * hex: 0037001F is the subject (0x0037) in UTF-16 (0x001F). Each recipient is a storage
 * "__recip_version1.0_#00000000" and each attachment "__attach_version1.0_#00000000", with properties of their own; a
 * message attached to the message is a storage inside its attachment's, "__substg1.0_3701000D", laid out as a message.
 *
 * Properties numbered from 0x8000 are named: "__nameid_version1.0" says which name (a set's GUID and a number or a
 * string) each one stands for, in three streams: the GUIDs, the entries (8 bytes each: the number or where the string
 * is, then the property's index, the GUID's and whether it's a string) and the strings.
 *
 * The body is kept as text (0x1000), HTML (0x1013), or RTF compressed with LZFu (0x1009): a 16-byte header (the size
 * after its first 4 bytes, the size decompressed, "LZFu" or "MELA" for not compressed, a CRC), then groups of eight
 * tokens after a flag byte, each a byte as it is or 2 bytes (big-endian) saying where in a 4,096-byte dictionary to copy
 * from and how much. The dictionary starts with 207 bytes of RTF every body is likely to use.
 *
 * See [MS-OXMSG], "Outlook Item (.msg) File Format"; [MS-OXPROPS], "Exchange Server Protocols Master Property List",
 * for what each property is; and [MS-OXRTFCP], "Rich Text Format (RTF) Compression Algorithm"
 * (https://learn.microsoft.com/openspecs/exchange_server_protocols). Didier Stevens's plugin_msg for oledump (public
 * domain) names the same streams, and was the check.
 */

/** What each property is, by ID, in words. From [MS-OXPROPS]. */
const NAMES: Record<number, string> = {
    0x0002: 'Alternate recipient allowed',
    0x0017: 'Importance',
    0x001a: 'Kind of item (message class)',
    0x0023: 'Delivery report asked for',
    0x0026: 'Priority',
    0x0029: 'Read receipt asked for',
    0x0036: 'Sensitivity',
    0x0037: 'Subject',
    0x0039: 'Sent',
    0x003b: 'Sent on behalf of: search key',
    0x003d: 'Subject prefix',
    0x003f: 'Received by: entry ID',
    0x0040: 'Received by: name',
    0x0041: 'Sent on behalf of: entry ID',
    0x0042: 'Sent on behalf of: name',
    0x0043: 'Received for: entry ID',
    0x0044: 'Received for: name',
    0x0051: 'Received by: search key',
    0x0052: 'Received for: search key',
    0x0064: 'Sent on behalf of: address type',
    0x0065: 'Sent on behalf of: address',
    0x0070: 'Conversation topic',
    0x0071: 'Conversation index',
    0x0075: 'Received by: address type',
    0x0076: 'Received by: address',
    0x0077: 'Received for: address type',
    0x0078: 'Received for: address',
    0x007d: 'Mail headers',
    0x0c15: 'Recipient kind',
    0x0c19: 'Sender: entry ID',
    0x0c1a: 'Sender: name',
    0x0c1d: 'Sender: search key',
    0x0c1e: 'Sender: address type',
    0x0c1f: 'Sender: address',
    0x0e01: 'Delete after sending',
    0x0e02: 'Bcc (as shown)',
    0x0e03: 'Cc (as shown)',
    0x0e04: 'To (as shown)',
    0x0e06: 'Delivered',
    0x0e07: 'Message flags',
    0x0e08: 'Size',
    0x0e0a: 'Sent items folder: entry ID',
    0x0e1b: 'Has attachments',
    0x0e1d: 'Subject, without its prefix',
    0x0e1f: 'RTF body matches the text',
    0x0e20: 'Attachment size',
    0x0e21: 'Attachment number',
    0x0e28: 'Account (first)',
    0x0e29: 'Account (second)',
    0x0ff4: 'Access',
    0x0ff6: 'Instance key',
    0x0ff7: 'Access level',
    0x0ff9: 'Record key',
    0x0ffe: 'Object type',
    0x0fff: 'Entry ID',
    0x1000: 'Body (text)',
    0x1008: 'Start of the RTF body’s text',
    0x1009: 'Body (RTF, compressed)',
    0x1010: 'RTF body’s text: count',
    0x1011: 'RTF body’s text: count after',
    0x1013: 'Body (HTML)',
    0x1015: 'Body’s content ID',
    0x1035: 'Message ID',
    0x1039: 'References',
    0x1042: 'In reply to',
    0x1080: 'Icon',
    0x1081: 'Last verb',
    0x1082: 'Last verb executed',
    0x1090: 'Flag status',
    0x3000: 'Row ID',
    0x3001: 'Name (as shown)',
    0x3002: 'Address type',
    0x3003: 'Address',
    0x3007: 'Created',
    0x3008: 'Last changed',
    0x300b: 'Search key',
    0x3014: 'Body’s text: CRC',
    0x3701: 'Attachment',
    0x3702: 'Attachment encoding',
    0x3703: 'Attachment extension',
    0x3704: 'Attachment file name (8.3)',
    0x3705: 'How it’s attached',
    0x3707: 'Attachment file name',
    0x3708: 'Attachment path (8.3)',
    0x3709: 'Attachment rendering (a picture)',
    0x370a: 'Attachment tag',
    0x370b: 'Where it’s shown in the body',
    0x370d: 'Attachment path',
    0x370e: 'Attachment MIME type',
    0x3712: 'Attachment content ID',
    0x3713: 'Attachment content location',
    0x3714: 'Attachment flags',
    0x3900: 'Display type',
    0x39fe: 'SMTP address',
    0x39ff: 'Name (7-bit)',
    0x3a00: 'Account',
    0x3a20: 'Name to send to',
    0x3fde: 'Internet code page',
    0x3ff1: 'Locale',
    0x3ff8: 'Created by',
    0x3ff9: 'Created by: entry ID',
    0x3ffa: 'Last changed by',
    0x3ffb: 'Last changed by: entry ID',
    0x3ffd: 'Code page',
    0x5d01: 'Sender: SMTP address',
    0x5d02: 'Sent on behalf of: SMTP address',
    0x5fde: 'Recipient’s resource state',
    0x5fdf: 'Recipient’s order',
    0x5fe5: 'Recipient’s SIP address',
    0x5ff6: 'Recipient’s name (as shown)',
    0x5ff7: 'Recipient’s entry ID',
    0x5ffd: 'Recipient flags',
    0x5fff: 'Recipient’s tracking status',
    0x65e2: 'Change key',
    0x65e3: 'Predecessor change list',
    0x7ffa: 'Attachment: link ID',
    0x7ffb: 'Attachment: exception start',
    0x7ffc: 'Attachment: exception end',
    0x7ffd: 'Attachment flags',
    0x7ffe: 'Attachment hidden',
    0x7fff: 'Attachment is a contact photo',
};

/** The common property set (PSETID_Common) and the named properties of it read here. */
const COMMON = '{00062008-0000-0000-C000-000000000046}';
const COMMON_NAMES: Record<number, string> = {
    0x8501: 'Reminder: minutes before',
    0x8502: 'Reminder: when',
    0x8503: 'Reminder set',
    0x851c: 'Reminder: its own sound',
    0x851e: 'Reminder: play a sound',
    0x851f: 'Reminder: sound file',
    0x8516: 'Start',
    0x8517: 'End',
    0x8552: 'Outlook version (number)',
    0x8554: 'Outlook version',
    0x8560: 'Reminder: next',
    0x8580: 'Internet account',
    0x8581: 'Internet account stamp',
    0x8582: 'Use TNEF',
};
const SETS: Record<string, string> = {
    [COMMON]: 'common',
    '{00062002-0000-0000-C000-000000000046}': 'appointment',
    '{00062003-0000-0000-C000-000000000046}': 'task',
    '{00062004-0000-0000-C000-000000000046}': 'address',
    '{0006200A-0000-0000-C000-000000000046}': 'journal',
    '{0006200B-0000-0000-C000-000000000046}': 'note',
    '{00020329-0000-0000-C000-000000000046}': 'public strings',
    '{00020386-0000-0000-C000-000000000046}': 'Internet headers',
    '{6ED8DA90-450B-101B-98DA-00AA003F1305}': 'meeting',
};

const TYPES: Record<number, string> = {
    0x0002: '16-bit number',
    0x0003: '32-bit number',
    0x0004: 'floating point (32-bit)',
    0x0005: 'floating point (64-bit)',
    0x0006: 'currency',
    0x0007: 'date (days)',
    0x000a: 'error code',
    0x000b: 'yes or no',
    0x000d: 'object',
    0x0014: '64-bit number',
    0x001e: 'text (code page)',
    0x001f: 'text (UTF-16)',
    0x0040: 'date',
    0x0048: 'GUID',
    0x0102: 'bytes',
};
/** Types whose value is in the properties stream itself. */
const FIXED = new Set([0x0002, 0x0003, 0x0004, 0x0005, 0x0006, 0x0007, 0x000a, 0x000b, 0x0014, 0x0040]);

const METHODS: Record<number, string> = {
    0: 'not attached yet',
    1: 'the file, in the message',
    2: 'a path to the file, not the file',
    3: 'a path to the file, resolved when it’s opened',
    4: 'a path to the file, never in the message',
    5: 'a message, in the message',
    6: 'an embedded object (OLE)',
    7: 'a link to a web service',
};

export interface MsgProperty {
    id: number;
    type: number;
    /** The property in words (its ID's, or its name's when it's named). */
    name: string;
    value: string;
    /** The text or bytes of a value kept in a stream of its own. */
    data?: Uint8Array;
    text?: string;
    /** The stream it's in, when it's in one. */
    stream?: string;
}

export interface MsgAttachment {
    /** Where it is: "Attachment 1", "Attachment 1 › Attachment 2". */
    label: string;
    fileName: string;
    method: number;
    /** Its bytes, when they're in the message. */
    data: Uint8Array | null;
    /** The stream they're in. */
    stream: string | null;
    properties: MsgProperty[];
    message: MsgMessage | null;
}

export interface MsgMessage {
    path: string;
    properties: MsgProperty[];
    recipients: MsgProperty[][];
    attachments: MsgAttachment[];
    /** The RTF body, decompressed. */
    rtf: Uint8Array | null;
}

export interface MsgFile {
    message: MsgMessage;
    problems: string[];
}

type Streams = (path: string) => Uint8Array | null;

/** Named properties: from a property's ID (0x8000 and up) to its set and its number or name. */
function readNames(stream: Streams, problems: string[]): Map<number, { set: string; lid: number | null; name: string | null }> {
    const names = new Map<number, { set: string; lid: number | null; name: string | null }>();
    const guids = stream('__nameid_version1.0/__substg1.0_00020102');
    const entries = stream('__nameid_version1.0/__substg1.0_00030102');
    const strings = stream('__nameid_version1.0/__substg1.0_00040102');
    if (!entries) return names;
    const e = new Bytes(entries);
    const s = strings ? new Bytes(strings) : null;
    for (let at = 0; at + 8 <= entries.length; at += 8) {
        const key = e.u32(at);
        const packed = e.u32(at + 4);
        const index = packed >>> 16;
        const g = (packed >>> 1) & 0x7fff;
        const isString = (packed & 1) === 1;
        const set =
            g === 1 ? '{00020328-0000-0000-C000-000000000046}' : g === 2 ? '{00020329-0000-0000-C000-000000000046}' : guids && (g - 3) * 16 + 16 <= guids.length ? guid(guids, (g - 3) * 16) : '';
        if (g > 2 && !set) problems.push(`Named property 0x${hex(0x8000 + index, 4)} is said to be in set ${g}, which the list of sets doesn’t have.`);
        let name: string | null = null;
        if (isString) {
            if (!s || key + 4 > s.length || key + 4 + s.u32(key) > s.length) {
                problems.push(`Named property 0x${hex(0x8000 + index, 4)}’s name is said to be at ${key.toLocaleString('en-US')}, past the end of the names.`);
                continue;
            }
            name = new TextDecoder('utf-16le').decode(strings!.subarray(key + 4, key + 4 + s.u32(key)));
        }
        names.set(0x8000 + index, { set, lid: isString ? null : key, name });
    }
    return names;
}

/** Reads the message whose properties are in `path` (the root: ''), its recipients and its attachments. */
export function readMsg(stream: Streams, paths: string[]): MsgFile {
    const problems: string[] = [];
    const names = readNames(stream, problems);
    const message = readMessage(stream, paths, '', 'The message', 32, names, problems, 0);
    return { message, problems };
}

function readMessage(stream: Streams, paths: string[], path: string, what: string, headerSize: number, names: ReturnType<typeof readNames>, problems: string[], depth: number): MsgMessage {
    const prefix = path ? `${path}/` : '';
    const header = stream(`${prefix}__properties_version1.0`);
    const properties = readProperties(stream, paths, prefix, what, headerSize, names, problems);
    // The storages in it: recipients and attachments.
    const below = (kind: string) => [...new Set(paths.filter((p) => p.startsWith(`${prefix}${kind}`)).map((p) => p.slice(prefix.length).split('/')[0]))].sort();
    const recipientStorages = below('__recip_version1.0_#');
    const attachmentStorages = below('__attach_version1.0_#');
    if (header && headerSize >= 24 && header.length >= headerSize) {
        const b = new Bytes(header);
        const [recipients, attachments] = [b.u32(16), b.u32(20)];
        if (recipients !== recipientStorages.length)
            problems.push(`${what} says it has ${recipients.toLocaleString('en-US')} recipients, but ${recipientStorages.length.toLocaleString('en-US')} are in it.`);
        if (attachments !== attachmentStorages.length)
            problems.push(`${what} says it has ${attachments.toLocaleString('en-US')} attachments, but ${attachmentStorages.length.toLocaleString('en-US')} are in it.`);
    }
    const recipients = recipientStorages.map((s, i) => readProperties(stream, paths, `${prefix}${s}/`, `${what}’s recipient ${i + 1}`, 8, names, problems));
    const attachments: MsgAttachment[] = attachmentStorages.map((s, i) => {
        const label = `${what === 'The message' ? '' : `${what.replace(/^The /, '')} › `}Attachment ${i + 1}`;
        const props = readProperties(stream, paths, `${prefix}${s}/`, label, 8, names, problems);
        const get = (id: number) => props.find((p) => p.id === id);
        const method = Number(get(0x3705)?.value.match(/^\d+/)?.[0] ?? 1);
        const fileName = get(0x3707)?.text || get(0x3704)?.text || get(0x3001)?.text || `attachment ${i + 1}`;
        const data = props.find((p) => p.id === 0x3701 && p.type === 0x0102);
        let inner: MsgMessage | null = null;
        const embedded = `${prefix}${s}/__substg1.0_3701000D`;
        if (paths.some((p) => p.startsWith(`${embedded}/__properties_version1.0`))) {
            if (depth >= 8) problems.push(`${label} is a message inside messages more than 8 deep: what’s in it isn’t read.`);
            else inner = readMessage(stream, paths, embedded, label, 24, names, problems, depth + 1);
        }
        // A path to a file elsewhere: Outlook opens it from there.
        const where = get(0x370d)?.text || get(0x3708)?.text;
        if (method >= 2 && method <= 4 && where) problems.push(`${label} (“${fileName}”) isn’t in the message: it’s a path to a file elsewhere, ${where}, which Outlook opens from there.`);
        return { label, fileName, method, data: data?.data ?? null, stream: data?.stream ?? null, properties: props, message: inner };
    });

    // The RTF body.
    let rtf: Uint8Array | null = null;
    const packed = properties.find((p) => p.id === 0x1009 && p.data);
    if (packed?.data) {
        const r = decompressRtf(packed.data);
        rtf = r.data;
        for (const w of r.problems) problems.push(`${what}’s RTF body: ${w}`);
    }

    // The reminder's sound: a path on another computer is fetched from there when the reminder goes off (CVE-2023-23397).
    const sound = properties.find((p) => p.name === COMMON_NAMES[0x851f] && p.text);
    if (sound?.text && /^(\\\\|\/\/)|^[a-z][a-z0-9+.-]*:\/\//i.test(sound.text.trim()))
        problems.push(
            `${what} has a reminder whose sound is ${sound.text.trim()}, a file on another computer: when the reminder goes off, Outlook fetches it, and before its March 2023 update sent that computer the user’s Windows sign-in to do so (CVE-2023-23397).`
        );
    return { path, properties, recipients, attachments, rtf };
}

function readProperties(stream: Streams, paths: string[], prefix: string, what: string, headerSize: number, names: ReturnType<typeof readNames>, problems: string[]): MsgProperty[] {
    const list = stream(`${prefix}__properties_version1.0`);
    if (!list) {
        problems.push(`${what} has no property list (“${prefix}__properties_version1.0”).`);
        return [];
    }
    if ((list.length - headerSize) % 16) problems.push(`${what}’s property list is ${bytesLabel(list.length)}: after its ${headerSize}-byte header, that isn’t a whole number of 16-byte entries.`);
    const b = new Bytes(list);
    const codePageAt = (id: number) => {
        for (let at = headerSize; at + 16 <= list.length; at += 16) if (b.u32(at) === ((id << 16) | 0x0003) >>> 0) return b.u32(at + 8);
        return 0;
    };
    const text = decoder(codePageAt(0x3ffd) || codePageAt(0x3fde) || 1252);
    const properties: MsgProperty[] = [];
    const listed = new Set<string>();
    for (let at = headerSize; at + 16 <= list.length; at += 16) {
        const type = b.u16(at);
        const id = b.u16(at + 2);
        const named = id >= 0x8000 ? names.get(id) : undefined;
        const name = named
            ? named.set === COMMON && named.lid !== null && COMMON_NAMES[named.lid]
                ? COMMON_NAMES[named.lid]
                : `Named: ${named.name ?? `0x${hex(named.lid ?? 0, 4)}`} (${SETS[named.set] ?? named.set})`
            : (NAMES[id] ?? `Property 0x${hex(id, 4)}`);
        const property: MsgProperty = { id, type, name, value: '' };
        properties.push(property);
        if (FIXED.has(type)) {
            property.value = fixedValue(b, at + 8, type, id);
            continue;
        }
        const tag = `${hex(id, 4)}${hex(type, 4)}`;
        const streamName = `${prefix}__substg1.0_${tag}`;
        listed.add(streamName);
        if (type === 0x000d) {
            property.value = paths.some((p) => p.startsWith(`${streamName}/`)) ? 'a storage of its own' : 'none';
            continue;
        }
        if (type & 0x1000) {
            property.value = `several values (of ${TYPES[type & 0xfff] ?? `type 0x${hex(type & 0xfff, 4)}`})`;
            for (const p of paths) if (p.startsWith(`${streamName}-`)) listed.add(p);
            continue;
        }
        const data = stream(streamName);
        if (!data) {
            problems.push(`${what} lists ${name} (0x${tag}), but its stream “${streamName}” isn’t there.`);
            property.value = 'missing';
            continue;
        }
        property.stream = streamName;
        property.data = data;
        // The list gives the value's size: the stream's, or for text one character more, its ending zero (Outlook does both).
        const size = b.u32(at + 8);
        const zero = type === 0x001f ? 2 : type === 0x001e ? 1 : 0;
        if (size !== data.length && size !== data.length + zero) problems.push(`${what} says ${name} (0x${tag}) is ${bytesLabel(size)}, but its stream is ${bytesLabel(data.length)}.`);
        if (type === 0x001e || type === 0x001f) {
            property.text = (type === 0x001f ? new TextDecoder('utf-16le') : text).decode(data).replace(/\0+$/, '');
            property.value = property.text.length > 300 ? `${property.text.slice(0, 300)}…` : property.text;
        } else if (type === 0x0048 && data.length === 16) property.value = guid(data, 0);
        else
            property.value = `${bytesLabel(data.length)}${data.length ? `: ${Array.from(data.subarray(0, 16), (v) => v.toString(16).padStart(2, '0').toUpperCase()).join(' ')}${data.length > 16 ? ' …' : ''}` : ''}`;
    }
    // Streams of properties the list doesn't have: nothing reads them.
    const unlisted = paths.filter((p) => p.startsWith(`${prefix}__substg1.0_`) && !p.slice(prefix.length).includes('/') && !listed.has(p));
    if (unlisted.length)
        problems.push(
            `${what} has ${unlisted.length === 1 ? 'a stream' : `${unlisted.length.toLocaleString('en-US')} streams`} its property list doesn’t have, which Outlook doesn’t read: ${unlisted
                .slice(0, 5)
                .map((p) => `“${p}”`)
                .join(', ')}${unlisted.length > 5 ? '…' : ''}.`
        );
    return properties;
}

/** A value kept in the property list itself, 8 bytes at `at`. */
function fixedValue(b: Bytes, at: number, type: number, id: number): string {
    const lo = b.u32(at);
    const hi = b.u32(at + 4);
    switch (type) {
        case 0x0002:
            return `${b.i16(at)}`;
        case 0x0003: {
            const v = b.i32(at);
            if (id === 0x3705) return `${v}: ${METHODS[v] ?? 'not a way of attaching'}`;
            if (id === 0x0c15) return `${v}: ${['the sender', 'To', 'Cc', 'Bcc'][v & 3] ?? ''}${v & 0x10000000 ? ', resent' : ''}`;
            if (id === 0x0017) return `${v}: ${['low', 'normal', 'high'][v] ?? 'not known'}`;
            if (id === 0x0036) return `${v}: ${['normal', 'personal', 'private', 'confidential'][v] ?? 'not known'}`;
            if (id === 0x3ffd || id === 0x3fde) return `${v}`;
            return v.toLocaleString('en-US');
        }
        case 0x000b:
            return lo & 0xffff ? 'yes' : 'no';
        case 0x0040:
            return fileTime(lo, hi) ?? 'none';
        case 0x0014:
            return (BigInt(hi) * 2n ** 32n + BigInt(lo)).toLocaleString('en-US');
        case 0x0005:
            return `${new DataView(b.data.buffer, b.data.byteOffset + at, 8).getFloat64(0, true)}`;
        case 0x0004:
            return `${new DataView(b.data.buffer, b.data.byteOffset + at, 4).getFloat32(0, true)}`;
        case 0x0006:
            return `${(Number(BigInt.asIntN(64, BigInt(hi) * 2n ** 32n + BigInt(lo))) / 10000).toLocaleString('en-US')}`;
        case 0x0007: {
            const days = new DataView(b.data.buffer, b.data.byteOffset + at, 8).getFloat64(0, true);
            const d = new Date(Date.UTC(1899, 11, 30) + days * 86400000);
            return Number.isFinite(d.getTime())
                ? d
                      .toISOString()
                      .replace('T', ' ')
                      .replace(/\.\d+Z$/, ' UTC')
                : 'not a date';
        }
        case 0x000a:
            return `0x${hex(lo)}`;
        default:
            return '';
    }
}

/** The 207 bytes the LZFu dictionary starts with ([MS-OXRTFCP] 2.1.3.1.1). */
const PREBUFFER = new TextEncoder().encode(
    '{\\rtf1\\ansi\\mac\\deff0\\deftab720{\\fonttbl;}{\\f0\\fnil \\froman \\fswiss \\fmodern \\fscript \\fdecor MS Sans SerifSymbolArialTimes New RomanCourier{\\colortbl\\red0\\green0\\blue0\r\n\\par \\pard\\plain\\f0\\fs20\\b\\i\\u\\tab\\tx'
);
const LZFU = 0x75465a4c;
const MELA = 0x414c454d;
/** More RTF than this from one body is no real message. */
const MOST_RTF = 1 << 26;

/** Decompresses a compressed RTF body ([MS-OXRTFCP]). */
export function decompressRtf(data: Uint8Array): { data: Uint8Array; problems: string[] } {
    const problems: string[] = [];
    if (data.length < 16) return { data: new Uint8Array(0), problems: [`It’s ${bytesLabel(data.length)}, shorter than its 16-byte header.`] };
    const b = new Bytes(data);
    const size = b.u32(0);
    const raw = b.u32(4);
    const kind = b.u32(8);
    const crc = b.u32(12);
    if (size + 4 !== data.length) problems.push(`Its header says it’s ${bytesLabel(size + 4)}, but it’s ${bytesLabel(data.length)}.`);
    const end = Math.min(data.length, size + 4);
    if (kind === MELA) return { data: data.slice(16, Math.min(end, 16 + raw)), problems };
    if (kind !== LZFU) return { data: new Uint8Array(0), problems: [...problems, `It’s marked 0x${hex(kind)}, neither compressed (“LZFu”) nor not (“MELA”).`] };
    // The CRC is CRC-32's, without the bits turned over before and after.
    const sum = ~crc32(data.subarray(16, end), 0xffffffff) >>> 0;
    if (sum !== crc) problems.push(`Its CRC is 0x${hex(crc)}, but its data’s is 0x${hex(sum)}: it’s been changed or damaged.`);
    const out = new Uint8Array(Math.min(raw, MOST_RTF));
    if (raw > MOST_RTF) problems.push(`It says it decompresses to ${bytesLabel(raw)}, more than any real message: only the first ${(MOST_RTF / 2 ** 20).toLocaleString('en-US')} MB are read.`);
    const dictionary = new Uint8Array(4096);
    dictionary.set(PREBUFFER);
    let write = PREBUFFER.length;
    let n = 0;
    let p = 16;
    let ended = false;
    run: while (p < end) {
        const flags = data[p++];
        for (let bit = 0; bit < 8 && p < end; bit++) {
            if (!(flags & (1 << bit))) {
                if (n >= out.length) break run;
                const v = data[p++];
                out[n++] = v;
                dictionary[write] = v;
                write = (write + 1) & 0xfff;
                continue;
            }
            if (p + 2 > end) {
                problems.push('It ends partway through a copy.');
                break run;
            }
            const token = (data[p] << 8) | data[p + 1];
            p += 2;
            const offset = token >> 4;
            const length = (token & 15) + 2;
            // A copy from where the next byte goes is the end.
            if (offset === write) {
                ended = true;
                break run;
            }
            for (let i = 0; i < length; i++) {
                if (n >= out.length) break run;
                const v = dictionary[(offset + i) & 0xfff];
                out[n++] = v;
                dictionary[write] = v;
                write = (write + 1) & 0xfff;
            }
        }
    }
    if (n < out.length) problems.push(`It decompresses to ${bytesLabel(n)}, but its header says ${bytesLabel(raw)}.`);
    else if (!ended && p < end) problems.push('It decompresses to more than its header says: what’s past that isn’t read.');
    return { data: out.subarray(0, n), problems };
}
