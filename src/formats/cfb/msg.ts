import { Bytes, bytesLabel, field, fileTime, guid, hex } from '../../core/bytes';
import { crc32 } from '../../core/crc32';
import type { Field, Preview } from '../../core/types';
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
 * domain) names the same streams, and was the check. The properties' and types' names as the specs give them (PidTagSubject,
 * PtypString) are from [MS-OXPROPS] and [MS-OXCDATA].
 */

/** What each property is, by ID, in words. From [MS-OXPROPS]. */
export const NAMES: Record<number, string> = {
    0x0002: 'Alternate recipient allowed',
    0x000b: 'Conversation key',
    0x0017: 'Importance',
    0x001a: 'Kind of item (message class)',
    0x0023: 'Delivery report asked for',
    0x0026: 'Priority',
    0x0029: 'Read receipt asked for',
    0x0031: 'Report tag',
    0x0032: 'Report time',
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
    0x0047: 'Submission ID',
    0x004d: 'Original author: name',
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
    0x007f: 'TNEF correlation key',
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
    0x0ff8: 'Mapping signature',
    0x0ff9: 'Record key',
    0x0ffa: 'Store: record key',
    0x0ffb: 'Store: entry ID',
    0x0ffe: 'Object type',
    0x0fff: 'Entry ID',
    0x1000: 'Body (text)',
    0x1001: 'Report text',
    0x1006: 'RTF body’s text: CRC',
    0x1007: 'RTF body’s text: length',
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
    0x1081: 'Last action taken (reply, forward)',
    0x1082: 'When the last action was taken',
    0x1090: 'Flag status',
    0x10f3: 'URL name',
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
    0x340d: 'Store support mask',
    0x3414: 'Store provider',
    0x3900: 'Display type',
    0x39fe: 'SMTP address',
    0x39ff: 'Name (7-bit)',
    0x3a00: 'Account',
    0x3a0c: 'Language',
    0x3a20: 'Name to send to',
    0x3a40: 'Send rich text',
    0x3fde: 'Internet code page',
    0x3fd9: 'Preview',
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

/** Each property's name in [MS-OXPROPS], by ID. Where one ID has two names by type, TAGS_BY_TYPE has them. */
const TAGS: Record<number, string> = {
    0x0002: 'PidTagAlternateRecipientAllowed',
    0x000b: 'PidTagConversationKey',
    0x0017: 'PidTagImportance',
    0x001a: 'PidTagMessageClass',
    0x0023: 'PidTagOriginatorDeliveryReportRequested',
    0x0026: 'PidTagPriority',
    0x0029: 'PidTagReadReceiptRequested',
    0x0031: 'PidTagReportTag',
    0x0032: 'PidTagReportTime',
    0x0036: 'PidTagSensitivity',
    0x0037: 'PidTagSubject',
    0x0039: 'PidTagClientSubmitTime',
    0x003b: 'PidTagSentRepresentingSearchKey',
    0x003d: 'PidTagSubjectPrefix',
    0x003f: 'PidTagReceivedByEntryId',
    0x0040: 'PidTagReceivedByName',
    0x0041: 'PidTagSentRepresentingEntryId',
    0x0042: 'PidTagSentRepresentingName',
    0x0043: 'PidTagReceivedRepresentingEntryId',
    0x0044: 'PidTagReceivedRepresentingName',
    0x0047: 'PidTagMessageSubmissionId',
    0x004d: 'PidTagOriginalAuthorName',
    0x0051: 'PidTagReceivedBySearchKey',
    0x0052: 'PidTagReceivedRepresentingSearchKey',
    0x0064: 'PidTagSentRepresentingAddressType',
    0x0065: 'PidTagSentRepresentingEmailAddress',
    0x0070: 'PidTagConversationTopic',
    0x0071: 'PidTagConversationIndex',
    0x0075: 'PidTagReceivedByAddressType',
    0x0076: 'PidTagReceivedByEmailAddress',
    0x0077: 'PidTagReceivedRepresentingAddressType',
    0x0078: 'PidTagReceivedRepresentingEmailAddress',
    0x007f: 'PidTagTnefCorrelationKey',
    0x007d: 'PidTagTransportMessageHeaders',
    0x0c15: 'PidTagRecipientType',
    0x0c19: 'PidTagSenderEntryId',
    0x0c1a: 'PidTagSenderName',
    0x0c1d: 'PidTagSenderSearchKey',
    0x0c1e: 'PidTagSenderAddressType',
    0x0c1f: 'PidTagSenderEmailAddress',
    0x0e01: 'PidTagDeleteAfterSubmit',
    0x0e02: 'PidTagDisplayBcc',
    0x0e03: 'PidTagDisplayCc',
    0x0e04: 'PidTagDisplayTo',
    0x0e06: 'PidTagMessageDeliveryTime',
    0x0e07: 'PidTagMessageFlags',
    0x0e08: 'PidTagMessageSize',
    0x0e0a: 'PidTagSentMailEntryId',
    0x0e1b: 'PidTagHasAttachments',
    0x0e1d: 'PidTagNormalizedSubject',
    0x0e1f: 'PidTagRtfInSync',
    0x0e20: 'PidTagAttachSize',
    0x0e21: 'PidTagAttachNumber',
    0x0e28: 'PidTagPrimarySendAccount',
    0x0e29: 'PidTagNextSendAcct',
    0x0ff4: 'PidTagAccess',
    0x0ff6: 'PidTagInstanceKey',
    0x0ff7: 'PidTagAccessLevel',
    0x0ff8: 'PidTagMappingSignature',
    0x0ff9: 'PidTagRecordKey',
    0x0ffa: 'PidTagStoreRecordKey',
    0x0ffb: 'PidTagStoreEntryId',
    0x0ffe: 'PidTagObjectType',
    0x0fff: 'PidTagEntryId',
    0x1000: 'PidTagBody',
    0x1001: 'PidTagReportText',
    0x1006: 'PidTagRtfSyncBodyCrc',
    0x1007: 'PidTagRtfSyncBodyCount',
    0x1008: 'PidTagRtfSyncBodyTag',
    0x1009: 'PidTagRtfCompressed',
    0x1010: 'PidTagRtfSyncPrefixCount',
    0x1011: 'PidTagRtfSyncTrailingCount',
    0x1015: 'PidTagBodyContentId',
    0x1035: 'PidTagInternetMessageId',
    0x1039: 'PidTagInternetReferences',
    0x1042: 'PidTagInReplyToId',
    0x1080: 'PidTagIconIndex',
    0x1081: 'PidTagLastVerbExecuted',
    0x1082: 'PidTagLastVerbExecutionTime',
    0x1090: 'PidTagFlagStatus',
    0x10f3: 'PidTagUrlCompName',
    0x3000: 'PidTagRowid',
    0x3001: 'PidTagDisplayName',
    0x3002: 'PidTagAddressType',
    0x3003: 'PidTagEmailAddress',
    0x3007: 'PidTagCreationTime',
    0x3008: 'PidTagLastModificationTime',
    0x300b: 'PidTagSearchKey',
    0x3702: 'PidTagAttachEncoding',
    0x3703: 'PidTagAttachExtension',
    0x3704: 'PidTagAttachFilename',
    0x3705: 'PidTagAttachMethod',
    0x3707: 'PidTagAttachLongFilename',
    0x3708: 'PidTagAttachPathname',
    0x3709: 'PidTagAttachRendering',
    0x370a: 'PidTagAttachTag',
    0x370b: 'PidTagRenderingPosition',
    0x370d: 'PidTagAttachLongPathname',
    0x370e: 'PidTagAttachMimeTag',
    0x3712: 'PidTagAttachContentId',
    0x3713: 'PidTagAttachContentLocation',
    0x3714: 'PidTagAttachFlags',
    0x340d: 'PidTagStoreSupportMask',
    0x3414: 'PidTagStoreProvider',
    0x3900: 'PidTagDisplayType',
    0x39fe: 'PidTagSmtpAddress',
    0x39ff: 'PidTagAddressBookDisplayNamePrintable',
    0x3a00: 'PidTagAccount',
    0x3a0c: 'PidTagLanguage',
    0x3a20: 'PidTagTransmittableDisplayName',
    0x3a40: 'PidTagSendRichInfo',
    0x3fde: 'PidTagInternetCodepage',
    0x3fd9: 'PidTagPreview',
    0x3ff1: 'PidTagMessageLocaleId',
    0x3ff8: 'PidTagCreatorName',
    0x3ff9: 'PidTagCreatorEntryId',
    0x3ffa: 'PidTagLastModifierName',
    0x3ffb: 'PidTagLastModifierEntryId',
    0x3ffd: 'PidTagMessageCodepage',
    0x5d01: 'PidTagSenderSmtpAddress',
    0x5d02: 'PidTagSentRepresentingSmtpAddress',
    0x5fde: 'PidTagRecipientResourceState',
    0x5fdf: 'PidTagRecipientOrder',
    0x5fe5: 'PidTagRecipientSipUri',
    0x5ff6: 'PidTagRecipientDisplayName',
    0x5ff7: 'PidTagRecipientEntryId',
    0x5ffd: 'PidTagRecipientFlags',
    0x5fff: 'PidTagRecipientTrackStatus',
    0x65e2: 'PidTagChangeKey',
    0x65e3: 'PidTagPredecessorChangeList',
    0x7ffa: 'PidTagAttachmentLinkId',
    0x7ffb: 'PidTagExceptionStartTime',
    0x7ffc: 'PidTagExceptionEndTime',
    0x7ffd: 'PidTagAttachmentFlags',
    0x7ffe: 'PidTagAttachmentHidden',
    0x7fff: 'PidTagAttachmentContactPhoto',
};
const TAGS_BY_TYPE: Record<string, string> = {
    '1013001F': 'PidTagBodyHtml',
    '1013001E': 'PidTagBodyHtml',
    '10130102': 'PidTagHtml',
    '37010102': 'PidTagAttachDataBinary',
    '3701000D': 'PidTagAttachDataObject',
};

/** Entry IDs: a property that says where something is kept, in a form only its store or address book reads. */
const ENTRY_IDS = new Set([0x003f, 0x0041, 0x0043, 0x0c19, 0x0e0a, 0x0fff, 0x3ff9, 0x3ffb, 0x5ff7]);
/** Search keys: an address type and address in upper case, "SMTP:SOMEONE@EXAMPLE.COM", ending in a zero. */
const SEARCH_KEYS = new Set([0x003b, 0x0051, 0x0052, 0x0c1d, 0x300b]);
/** Address book providers, by the UID at the start of the rest of an entry ID. */
const PROVIDERS: Record<string, string> = {
    '812B1FA4BEA310199D6E00DD010F5402': 'a one-off address: the name and address are in the entry ID itself',
    DCA740C8C042101AB4B908002B2FE182: 'an Exchange address book entry',
};

/** The common property set (PSETID_Common) and the named properties of it read here. */
export const COMMON = '{00062008-0000-0000-C000-000000000046}';
export const COMMON_NAMES: Record<number, string> = {
    0x8501: 'Reminder: minutes before',
    0x8502: 'Reminder: when',
    0x8503: 'Reminder set',
    0x8506: 'Private',
    0x850e: 'Kept out of AutoArchive',
    0x8510: 'What opening it may do (side effects)',
    0x8514: 'Attachments hidden from view',
    0x8518: 'Task mode',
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
    0x85bf: 'When the flag was set',
};
/** The common set's named properties as [MS-OXPROPS] names them. */
export const COMMON_TERMS: Record<number, string> = {
    0x8501: 'PidLidReminderDelta',
    0x8502: 'PidLidReminderTime',
    0x8503: 'PidLidReminderSet',
    0x8506: 'PidLidPrivate',
    0x850e: 'PidLidAgingDontAgeMe',
    0x8510: 'PidLidSideEffects',
    0x8514: 'PidLidSmartNoAttach',
    0x8518: 'PidLidTaskMode',
    0x851c: 'PidLidReminderOverride',
    0x851e: 'PidLidReminderPlaySound',
    0x851f: 'PidLidReminderFileParameter',
    0x8516: 'PidLidCommonStart',
    0x8517: 'PidLidCommonEnd',
    0x8552: 'PidLidCurrentVersion',
    0x8554: 'PidLidCurrentVersionName',
    0x8560: 'PidLidReminderSignalTime',
    0x8580: 'PidLidInternetAccountName',
    0x8581: 'PidLidInternetAccountStamp',
    0x8582: 'PidLidUseTnef',
    0x85bf: 'PidLidValidFlagStringProof',
};
export const SETS: Record<string, string> = {
    [COMMON]: 'common',
    '{00062002-0000-0000-C000-000000000046}': 'appointment',
    '{00062003-0000-0000-C000-000000000046}': 'task',
    '{00062004-0000-0000-C000-000000000046}': 'address',
    '{0006200A-0000-0000-C000-000000000046}': 'journal',
    '{0006200B-0000-0000-C000-000000000046}': 'note',
    '{00020329-0000-0000-C000-000000000046}': 'public strings',
    '{00020386-0000-0000-C000-000000000046}': 'Internet headers',
    '{00020328-0000-0000-C000-000000000046}': 'MAPI',
    '{41F28F13-83F4-4114-A584-EEDB5A6B0BFF}': 'messaging',
    '{96357F7F-59E1-47D0-99A7-46515C183B54}': 'attachment',
    '{4442858E-A9E3-4E80-B900-317A210CC15B}': 'unified messaging',
    '{23239608-685D-4732-9C55-4C95CB4E8E33}': 'extracted entities',
    '{6ED8DA90-450B-101B-98DA-00AA003F1305}': 'meeting',
};

export const TYPES: Record<number, string> = {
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
/** Each type's name in [MS-OXCDATA]. */
export const TYPE_TERMS: Record<number, string> = {
    0x0002: 'PtypInteger16',
    0x0003: 'PtypInteger32',
    0x0004: 'PtypFloating32',
    0x0005: 'PtypFloating64',
    0x0006: 'PtypCurrency',
    0x0007: 'PtypFloatingTime',
    0x000a: 'PtypErrorCode',
    0x000b: 'PtypBoolean',
    0x000d: 'PtypObject',
    0x0014: 'PtypInteger64',
    0x001e: 'PtypString8',
    0x001f: 'PtypString',
    0x0040: 'PtypTime',
    0x0048: 'PtypGuid',
    0x0102: 'PtypBinary',
};
/** How each type's value is kept, for the notes. */
export const TYPE_NOTES: Record<number, string> = {
    0x0002: 'A 16-bit signed number, in the first 2 of these 8 bytes; the other 6 are padding.',
    0x0003: 'A 32-bit signed number, in the first 4 of these 8 bytes; the other 4 are padding.',
    0x0004: 'A 32-bit floating-point number, in the first 4 of these 8 bytes; the other 4 are padding.',
    0x0005: 'A 64-bit floating-point number.',
    0x0006: 'A 64-bit signed number of ten-thousandths: 12,345 means 1.2345. Money is kept this way so cents add up exactly.',
    0x0007: 'A date, as a 64-bit floating-point number of days since December 30, 1899 (an OLE Automation date): the fraction is the time of day.',
    0x000a: "An error code (a 32-bit HRESULT), in the first 4 of these 8 bytes. It stands in for a value that couldn't be had.",
    0x000b: 'Yes (1) or no (0), at the start of these 8 bytes; the rest is padding.',
    0x0014: 'A 64-bit signed number.',
    0x0040: 'A date and time, as a FILETIME: the number of 100-nanosecond intervals since January 1, 1601, in UTC.',
};
/** How many bytes each value of a multiple-valued type of fixed size takes. */
export const MULTI_SIZES: Record<number, number> = { 0x0002: 2, 0x0003: 4, 0x0004: 4, 0x0005: 8, 0x0006: 8, 0x0007: 8, 0x0014: 8, 0x0040: 8, 0x0048: 16 };

/** Types whose value is in the properties stream itself. */
const FIXED = new Set([0x0002, 0x0003, 0x0004, 0x0005, 0x0006, 0x0007, 0x000a, 0x000b, 0x0014, 0x0040]);

export const METHODS: Record<number, string> = {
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
    /** What each stream holds, by its path, in fields at its own offsets: for the Structure tab. */
    layouts: Map<string, StreamLayout>;
}

/** A stream explained: what it is, and its parts at offsets in the stream. */
export interface StreamLayout {
    name: string;
    term?: string;
    value?: string;
    note?: string;
    fields: Field[];
}

/** The most characters of a text kept for showing. */
const KEPT = 20_000;
const shown = (text: string) => (text.length > KEPT ? `${text.slice(0, KEPT)}…` : text);
const n = (v: number) => v.toLocaleString('en-US');
/** A property tag as its stream name has it: ID then type, in hex. */
const tagOf = (id: number, type: number) => `${hex(id, 4)}${hex(type, 4)}`;
/** A property's name in the specs, when it has one there. */
export const termOf = (id: number, type: number) => TAGS_BY_TYPE[tagOf(id, type)] ?? TAGS[id];
export const capital = (text: string) => text[0].toUpperCase() + text.slice(1);
export const typeWords = (type: number) => (type & 0x1000 ? `several values, each ${TYPES[type & 0xfff] ?? `of type 0x${hex(type & 0xfff, 4)}`}` : (TYPES[type] ?? `unknown (0x${hex(type, 4)})`));
export const typeTerm = (type: number) => (type & 0x1000 ? (TYPE_TERMS[type & 0xfff]?.replace(/^Ptyp/, 'PtypMultiple') ?? '') : (TYPE_TERMS[type] ?? ''));

/** Properties named by a string, by their set and name ([MS-OXPROPS]): what they are, and the spec's name for them. */
const STRING_NAMES: Record<string, [string, string]> = {
    '{00020329-0000-0000-C000-000000000046}:Keywords': ['Categories', 'PidNameKeywords'],
};

/**
 * A named property in words, and its name in [MS-OXPROPS] when it has one there: the common set's that are read here
 * by their own names, those named by a string that are listed above, and the rest by their name or number and their set.
 */
export function namedProperty(named: { set: string; lid: number | null; name: string | null }): { name: string; term: string | undefined } {
    const common = named.set === COMMON && named.lid !== null;
    const byString = named.name !== null ? STRING_NAMES[`${named.set}:${named.name}`] : undefined;
    if (byString) return { name: byString[0], term: byString[1] };
    return {
        name: common && COMMON_NAMES[named.lid!] ? COMMON_NAMES[named.lid!] : `Named: ${named.name ?? `0x${hex(named.lid ?? 0, 4)}`} (${SETS[named.set] ?? named.set})`,
        term: (common ? COMMON_TERMS[named.lid!] : undefined) ?? named.name ?? undefined,
    };
}

/**
 * A reminder's sound that's a file on another computer: when the reminder goes off, Outlook fetches it, and before its
 * March 2023 update sent that computer the user's Windows sign-in to do so (CVE-2023-23397).
 */
export function reminderSoundProblem(properties: MsgProperty[], what: string): string | null {
    const sound = properties.find((p) => p.name === COMMON_NAMES[0x851f] && p.text);
    if (!sound?.text || !/^(\\\\|\/\/)|^[a-z][a-z0-9+.-]*:\/\//i.test(sound.text.trim())) return null;
    return `${what} has a reminder whose sound is ${sound.text.trim()}, a file on another computer: when the reminder goes off, Outlook fetches it, and before its March 2023 update sent that computer the user’s Windows sign-in to do so (CVE-2023-23397).`;
}

/** An attachment that's a path to a file elsewhere, not the file: Outlook opens it from there. */
export function pathAttachmentProblem(label: string, fileName: string, method: number, properties: MsgProperty[]): string | null {
    const where = properties.find((p) => p.id === 0x370d)?.text || properties.find((p) => p.id === 0x3708)?.text;
    return method >= 2 && method <= 4 && where ? `${label} (“${fileName}”) isn’t in the message: it’s a path to a file elsewhere, ${where}, which Outlook opens from there.` : null;
}

type Streams = (path: string) => Uint8Array | null;

type Names = Map<number, { set: string; lid: number | null; name: string | null }>;

/** Where the named properties are said: their storage's three streams, and its hash buckets. */
const NAMEID = '__nameid_version1.0';

/** Named properties: from a property's ID (0x8000 and up) to its set and its number or name. */
function readNames(stream: Streams, paths: string[], problems: string[], layouts: Map<string, StreamLayout>): Names {
    const names: Names = new Map();
    const guids = stream(`${NAMEID}/__substg1.0_00020102`);
    const entries = stream(`${NAMEID}/__substg1.0_00030102`);
    const strings = stream(`${NAMEID}/__substg1.0_00040102`);
    const setOf = (g: number) =>
        g === 1 ? '{00020328-0000-0000-C000-000000000046}' : g === 2 ? '{00020329-0000-0000-C000-000000000046}' : guids && (g - 3) * 16 + 16 <= guids.length ? guid(guids, (g - 3) * 16) : '';
    const setWords = (g: number) =>
        g === 1 ? 'PS_MAPI' : g === 2 ? 'PS_PUBLIC_STRINGS' : setOf(g) ? `${SETS[setOf(g)] ? `the ${SETS[setOf(g)]} set` : setOf(g)} (set ${g})` : `set ${g}, which isn’t listed`;

    if (guids) {
        const count = Math.floor(guids.length / 16);
        layouts.set(`${NAMEID}/__substg1.0_00020102`, {
            name: 'Named properties: their sets',
            term: '__substg1.0_00020102',
            value: `${n(count)} set${count === 1 ? '' : 's'}`,
            note: 'The GUIDs of the property sets the named properties belong to, 16 bytes each. Sets 1 (PS_MAPI) and 2 (PS_PUBLIC_STRINGS) everyone knows, so they aren’t listed: the first GUID here is set 3.',
            fields: [
                ...Array.from({ length: count }, (_, i) =>
                    field(
                        `Set ${i + 3}`,
                        i * 16,
                        16,
                        `${SETS[guid(guids, i * 16)] ? `The ${SETS[guid(guids, i * 16)]} set, ` : ''}${guid(guids, i * 16)}`,
                        'A property set’s GUID.',
                        'GUID',
                        guid(guids, i * 16)
                    )
                ),
                ...rest(guids.length, count * 16),
            ],
        });
    }

    /** An 8-byte entry: the number, or where the name is (or its CRC-32, in a bucket), then the index, the set and the kind. */
    const entryField = (e: Bytes, at: number, label: string, first: string, firstTerm: string, firstNote: string): Field => {
        const key = e.u32(at);
        const kind = e.u16(at + 4);
        const index = e.u16(at + 6);
        const isString = (kind & 1) === 1;
        const set = kind >>> 1;
        const said = names.get(0x8000 + index);
        return {
            name: label,
            offset: at,
            length: 8,
            value: `Property 0x${hex(0x8000 + index, 4)} is ${
                isString
                    ? said?.name !== undefined && said.name !== null
                        ? `“${said.name}”`
                        : 'a name'
                    : `0x${hex(key, 4)}${setOf(set) === COMMON && COMMON_TERMS[key] ? ` (${COMMON_TERMS[key]})` : ''}`
            } in ${setWords(set)}`,
            term: `0x${hex(0x8000 + index, 4)}`,
            children: [
                field(
                    first,
                    at,
                    4,
                    isString ? `0x${hex(key)}` : `0x${hex(key, 4)}${setOf(set) === COMMON && COMMON_TERMS[key] ? ` (${COMMON_TERMS[key]})` : ''}`,
                    firstNote,
                    firstTerm,
                    `0x${hex(key)}`
                ),
                field(
                    'Set and kind',
                    at + 4,
                    2,
                    capital(`${setWords(set)}; ${isString ? 'named by a string' : 'named by a number'}`),
                    'The low bit is the kind: 0 means the property is named by a number, 1 by a string. The other 15 bits are its set: 1 is PS_MAPI, 2 is PS_PUBLIC_STRINGS, and 3 on are the GUIDs listed in __substg1.0_00020102, in order.',
                    'GUID Index, Property Kind',
                    `0x${hex(kind, 4)}`
                ),
                field('Property index', at + 6, 2, `${index}: property 0x${hex(0x8000 + index, 4)}`, 'Which property ID it names, counting from 0x8000.', 'Property Index', index),
            ],
        };
    };

    if (!entries) return names;
    const e = new Bytes(entries);
    const s = strings ? new Bytes(strings) : null;
    const nameAt = new Map<number, number>();
    for (let at = 0; at + 8 <= entries.length; at += 8) {
        const key = e.u32(at);
        const packed = e.u32(at + 4);
        const index = packed >>> 16;
        const g = (packed >>> 1) & 0x7fff;
        const isString = (packed & 1) === 1;
        const set = setOf(g);
        if (g > 2 && !set) problems.push(`Named property 0x${hex(0x8000 + index, 4)} is said to be in set ${g}, which the list of sets doesn’t have.`);
        let name: string | null = null;
        if (isString) {
            if (!s || key + 4 > s.length || key + 4 + s.u32(key) > s.length) {
                problems.push(`Named property 0x${hex(0x8000 + index, 4)}’s name is said to be at ${key.toLocaleString('en-US')}, past the end of the names.`);
                continue;
            }
            name = new TextDecoder('utf-16le').decode(strings!.subarray(key + 4, key + 4 + s.u32(key)));
            nameAt.set(key, 0x8000 + index);
        }
        names.set(0x8000 + index, { set, lid: isString ? null : key, name });
    }
    const count = Math.floor(entries.length / 8);
    layouts.set(`${NAMEID}/__substg1.0_00030102`, {
        name: 'Named properties',
        term: '__substg1.0_00030102',
        value: `${n(count)} named propert${count === 1 ? 'y' : 'ies'}`,
        note: 'Which name each property from 0x8000 stands for, 8 bytes each: the name (a number, or where its string is), then its set and which property ID it is.',
        fields: [
            ...Array.from({ length: count }, (_, i) =>
                entryField(
                    e,
                    i * 8,
                    `Named property ${i}`,
                    (e.u32(i * 8 + 4) & 1) === 1 ? 'Where its name is' : 'Its number',
                    'Name Identifier/String Offset',
                    'For a property named by a number, the number (its LID). For one named by a string, where the string is in __substg1.0_00040102, in bytes from its start.'
                )
            ),
            ...rest(entries.length, count * 8),
        ],
    });
    if (strings && s) {
        const fields: Field[] = [];
        let at = 0;
        while (at + 4 <= strings.length) {
            const length = s.u32(at);
            if (at + 4 + length > strings.length) break;
            const text = new TextDecoder('utf-16le').decode(strings.subarray(at + 4, at + 4 + length));
            const padded = (length + 3) & ~3;
            const id = nameAt.get(at);
            fields.push({
                name: id ? `Name of 0x${hex(id, 4)}` : 'Name',
                offset: at,
                length: Math.min(4 + padded, strings.length - at),
                value: text,
                children: [
                    field('Length', at, 4, bytesLabel(length), 'How many bytes the name takes (UTF-16, with no zero at the end).', 'Name Length', length),
                    field('Name', at + 4, length, text, 'The name, in UTF-16.', 'Name'),
                    ...(padded > length && at + 4 + padded <= strings.length
                        ? [field('Padding', at + 4 + length, padded - length, bytesLabel(padded - length), 'Each name is padded to a multiple of 4 bytes.')]
                        : []),
                ],
            });
            at += 4 + padded;
        }
        layouts.set(`${NAMEID}/__substg1.0_00040102`, {
            name: 'Named properties: their names',
            term: '__substg1.0_00040102',
            value: `${n(fields.length)} name${fields.length === 1 ? '' : 's'}`,
            note: 'The names of the properties named by a string, each its length and then the name, padded to a multiple of 4 bytes.',
            fields: [...fields, ...rest(strings.length, Math.min(at, strings.length))],
        });
    }
    // The hash buckets: the same entries, sorted by a hash of the name, for finding one quickly.
    for (const path of paths) {
        const bucket = path.match(/^__nameid_version1\.0\/__substg1\.0_(1[0-9A-F]{3})0102$/)?.[1];
        const data = bucket ? stream(path) : null;
        if (!bucket || !data) continue;
        const b = new Bytes(data);
        const k = Math.floor(data.length / 8);
        layouts.set(path, {
            name: `Named properties: bucket ${parseInt(bucket, 16) - 0x1000}`,
            term: `__substg1.0_${bucket}0102`,
            value: `${n(k)} entr${k === 1 ? 'y' : 'ies'}`,
            note: 'A hash bucket: the named properties whose number (or the CRC-32 of whose name), with their set, hashes to this bucket, for finding a name’s property quickly. A reader that has the list above needn’t use it.',
            fields: [
                ...Array.from({ length: k }, (_, i) =>
                    entryField(
                        b,
                        i * 8,
                        `Entry ${i}`,
                        'Number or name’s CRC-32',
                        'Name Identifier/String Offset',
                        'For a property named by a number, the number; for one named by a string, the CRC-32 of the name.'
                    )
                ),
                ...rest(data.length, k * 8),
            ],
        });
    }
    return names;
}

/** What's left after the last whole entry, as a field. */
function rest(length: number, from: number): Field[] {
    return from < length ? [field('Extra bytes', from, length - from, bytesLabel(length - from), 'Bytes after the last whole entry, which nothing reads.')] : [];
}

/** Reads the message whose properties are in `path` (the root: ''), its recipients and its attachments. */
export function readMsg(stream: Streams, paths: string[]): MsgFile {
    const problems: string[] = [];
    const layouts = new Map<string, StreamLayout>();
    const names = readNames(stream, paths, problems, layouts);
    const message = readMessage({ stream, paths, names, problems, layouts }, '', 'The message', 32, 0);
    return { message, problems, layouts };
}

interface Reading {
    stream: Streams;
    paths: string[];
    names: Names;
    problems: string[];
    layouts: Map<string, StreamLayout>;
}

function readMessage(r: Reading, path: string, what: string, headerSize: number, depth: number): MsgMessage {
    const { stream, paths, problems } = r;
    const prefix = path ? `${path}/` : '';
    const header = stream(`${prefix}__properties_version1.0`);
    const properties = readProperties(r, prefix, what, headerSize);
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
    const recipients = recipientStorages.map((s, i) => readProperties(r, `${prefix}${s}/`, `${what}’s recipient ${i + 1}`, 8));
    const attachments: MsgAttachment[] = attachmentStorages.map((s, i) => {
        const label = `${what === 'The message' ? '' : `${what.replace(/^The /, '')} › `}Attachment ${i + 1}`;
        const props = readProperties(r, `${prefix}${s}/`, label, 8);
        const get = (id: number) => props.find((p) => p.id === id);
        const method = Number(get(0x3705)?.value.match(/^\d+/)?.[0] ?? 1);
        const fileName = get(0x3707)?.text || get(0x3704)?.text || get(0x3001)?.text || `attachment ${i + 1}`;
        const data = props.find((p) => p.id === 0x3701 && p.type === 0x0102);
        if (data?.stream) {
            const layout = r.layouts.get(data.stream);
            if (layout) layout.value = `${fileName}, ${bytesLabel(data.data?.length ?? 0)}`;
        }
        let inner: MsgMessage | null = null;
        const embedded = `${prefix}${s}/__substg1.0_3701000D`;
        if (paths.some((p) => p.startsWith(`${embedded}/__properties_version1.0`))) {
            if (depth >= 8) problems.push(`${label} is a message inside messages more than 8 deep: what’s in it isn’t read.`);
            else inner = readMessage(r, embedded, label, 24, depth + 1);
        }
        const elsewhere = pathAttachmentProblem(label, fileName, method, props);
        if (elsewhere) problems.push(elsewhere);
        return { label, fileName, method, data: data?.data ?? null, stream: data?.stream ?? null, properties: props, message: inner };
    });

    // The RTF body.
    let rtf: Uint8Array | null = null;
    const packed = properties.find((p) => p.id === 0x1009 && p.data);
    if (packed?.data) {
        const result = decompressRtf(packed.data);
        rtf = result.data;
        for (const w of result.problems) problems.push(`${what}’s RTF body: ${w}`);
    }

    const sound = reminderSoundProblem(properties, what);
    if (sound) problems.push(sound);
    return { path, properties, recipients, attachments, rtf };
}

/** The flags of a property entry, in words. */
function flagWords(flags: number): string {
    const said = [flags & 1 && 'mandatory', flags & 2 && 'readable', flags & 4 && 'writable'].filter(Boolean).join(', ');
    return said ? said[0].toUpperCase() + said.slice(1) : 'None';
}

function readProperties(r: Reading, prefix: string, what: string, headerSize: number): MsgProperty[] {
    const { stream, paths, names, problems, layouts } = r;
    const listPath = `${prefix}__properties_version1.0`;
    const list = stream(listPath);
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
    const codePage = codePageAt(0x3ffd) || codePageAt(0x3fde) || 1252;
    const text = decoder(codePage);
    // The HTML body's character set is PidTagInternetCodepage's ([MS-OXCMAIL] 2.1.3.1.4), as TNEF reads it too.
    const htmlCodePage = codePageAt(0x3fde) || codePage;
    const properties: MsgProperty[] = [];
    const listed = new Set<string>();
    const entryFields: Field[] = [];
    for (let at = headerSize; at + 16 <= list.length; at += 16) {
        const type = b.u16(at);
        const id = b.u16(at + 2);
        const named = id >= 0x8000 ? names.get(id) : undefined;
        const { name, term } = named ? namedProperty(named) : { name: NAMES[id] ?? `Property 0x${hex(id, 4)}`, term: termOf(id, type) };
        const property: MsgProperty = { id, type, name, value: '' };
        properties.push(property);
        const tag = tagOf(id, type);
        const streamName = `${prefix}__substg1.0_${tag}`;
        const flags = b.u32(at + 4);
        const size = b.u32(at + 8);
        let where: string;
        if (FIXED.has(type)) {
            property.value = fixedValue(b, at + 8, type, id);
            where = 'Its value is in the entry itself.';
        } else {
            listed.add(streamName);
            where = `Its value is in a stream of its own, “__substg1.0_${tag}”, named for the property tag.`;
            if (type === 0x000d) {
                property.value = paths.some((p) => p.startsWith(`${streamName}/`)) ? 'a storage of its own' : 'none';
                where = `Its value is a storage of its own, “__substg1.0_${tag}”: an attached message, laid out as a message is, or an OLE object.`;
            } else if (type & 0x1000) {
                property.value = readMultiple(r, streamName, type, name, term, text);
                for (const p of paths) if (p.startsWith(`${streamName}-`)) listed.add(p);
                where = `Its values are in streams of their own: “__substg1.0_${tag}” holds ${MULTI_SIZES[type & 0xfff] ? 'them all' : 'each one’s length'}${MULTI_SIZES[type & 0xfff] ? '' : `, and “__substg1.0_${tag}-00000000” and on each hold one`}.`;
            } else {
                const data = stream(streamName);
                if (!data) {
                    problems.push(`${what} lists ${name} (0x${tag}), but its stream “${streamName}” isn’t there.`);
                    property.value = 'missing';
                } else {
                    property.stream = streamName;
                    property.data = data;
                    // The list gives the value's size: the stream's, or for text one character more, its ending zero (Outlook does both).
                    const zero = type === 0x001f ? 2 : type === 0x001e ? 1 : 0;
                    if (size !== data.length && size !== data.length + zero) problems.push(`${what} says ${name} (0x${tag}) is ${bytesLabel(size)}, but its stream is ${bytesLabel(data.length)}.`);
                    if (type === 0x001e || type === 0x001f) {
                        property.text = (type === 0x001f ? new TextDecoder('utf-16le') : text).decode(data).replace(/\0+$/, '');
                        property.value = property.text.length > 300 ? `${property.text.slice(0, 300)}…` : property.text;
                    } else if (type === 0x0048 && data.length === 16) property.value = guid(data, 0);
                    else {
                        property.value = `${bytesLabel(data.length)}${data.length ? `: ${Array.from(data.subarray(0, 16), (v) => v.toString(16).padStart(2, '0').toUpperCase()).join(' ')}${data.length > 16 ? ' …' : ''}` : ''}`;
                        // PidTagHtml: the HTML body as bytes, which the preview shows as text.
                        if (id === 0x1013 && type === 0x0102) property.text = decoder(htmlCodePage).decode(data);
                    }
                    layouts.set(streamName, valueLayout(property, data, tag, term, id === 0x1013 ? htmlCodePage : codePage));
                }
            }
        }

        // The entry: the tag (type, then ID: it's little-endian), flags, then the value or its size.
        const lo = b.u32(at + 8);
        const hi = b.u32(at + 12);
        entryFields.push({
            name,
            offset: at,
            length: 16,
            value: property.value.length > 300 ? `${property.value.slice(0, 300)}…` : property.value,
            note: where,
            term: term ?? `0x${tag}`,
            children: [
                {
                    ...field(
                        'Property tag',
                        at,
                        4,
                        `0x${tag}`,
                        'Which property this is, and how its value is kept: the high 16 bits are the property’s ID, and the low 16 its type. Stored little-endian, the type comes first.',
                        'Property Tag',
                        `0x${tag}`
                    ),
                    children: [
                        field(
                            'Type',
                            at,
                            2,
                            capital(typeWords(type)),
                            `What kind of value the property has, by its number in [MS-OXCDATA]${typeTerm(type) ? `, which calls this one ${typeTerm(type)}` : ''}.`,
                            'Property type',
                            `0x${hex(type, 4)}`
                        ),
                        field(
                            'ID',
                            at + 2,
                            2,
                            name,
                            id >= 0x8000
                                ? `IDs from 0x8000 are named properties: which name each stands for is in __nameid_version1.0, and differs from file to file.${term ? ` Here it stands for ${term}.` : ''}`
                                : `Which property it is, by its number in [MS-OXPROPS]${term ? `, which names it ${term}` : ''}.`,
                            'Property ID',
                            `0x${hex(id, 4)}`
                        ),
                    ],
                },
                field(
                    'Flags',
                    at + 4,
                    4,
                    flagWords(flags),
                    'What may be done with the property: 1 (PROPATTR_MANDATORY) means it can’t be deleted, 2 (PROPATTR_READABLE) that it can be read, and 4 (PROPATTR_WRITABLE) that it can be changed. They’re added together.',
                    'Flags',
                    `0x${hex(flags)}`
                ),
                ...(FIXED.has(type)
                    ? [field('Value', at + 8, 8, property.value, TYPE_NOTES[type], 'Value', `0x${hex(hi)}${hex(lo)}`)]
                    : [
                          field(
                              'Size',
                              at + 8,
                              4,
                              size === 0xffffffff ? 'None (0xFFFFFFFF: a storage)' : bytesLabel(size),
                              type === 0x000d
                                  ? 'For an attached message or OLE object, 0xFFFFFFFF.'
                                  : type & 0x1000
                                    ? MULTI_SIZES[type & 0xfff]
                                        ? 'The size of the stream that holds all the values.'
                                        : 'The size of the stream that holds each value’s length.'
                                    : type === 0x001f
                                      ? 'How big the value is: its stream’s size plus 2, for the zero that ends UTF-16 text in memory. Some programs leave the 2 out.'
                                      : type === 0x001e
                                        ? 'How big the value is: its stream’s size plus 1, for the zero that ends the text in memory. Some programs leave the 1 out.'
                                        : 'How big the value is: its stream’s size.',
                              'Size',
                              size
                          ),
                          field(
                              'Reserved',
                              at + 12,
                              4,
                              hi,
                              'Readers ignore it. Outlook writes 1 here for an attached message and 4 for an attached OLE object (as PidTagAttachMethod’s 5 and 6 say), and 0 otherwise.',
                              'Reserved',
                              `0x${hex(hi)}`
                          ),
                      ]),
            ],
        });
    }

    // The property list's own layout: its header, then the entries.
    const hb = list.length >= headerSize ? b : null;
    const headerFields: Field[] =
        headerSize === 8
            ? [field('Reserved', 0, 8, bytesLabel(8), 'A recipient’s or attachment’s list starts with 8 bytes nothing reads.', 'Reserved')]
            : [
                  field('Reserved', 0, 8, bytesLabel(8), 'Nothing reads these.', 'Reserved'),
                  field(
                      'Next recipient ID',
                      8,
                      4,
                      hb ? hb.u32(8) : '',
                      'The number the next recipient added would get: recipients’ storages are numbered __recip_version1.0_#00000000 and on.',
                      'Next Recipient ID',
                      hb?.u32(8)
                  ),
                  field(
                      'Next attachment ID',
                      12,
                      4,
                      hb ? hb.u32(12) : '',
                      'The number the next attachment added would get, for its storage __attach_version1.0_#….',
                      'Next Attachment ID',
                      hb?.u32(12)
                  ),
                  field('Recipients', 16, 4, hb ? hb.u32(16) : '', 'How many recipients the message has: there’s a __recip_version1.0_# storage for each.', 'Recipient Count', hb?.u32(16)),
                  field('Attachments', 20, 4, hb ? hb.u32(20) : '', 'How many attachments the message has: there’s an __attach_version1.0_# storage for each.', 'Attachment Count', hb?.u32(20)),
                  ...(headerSize === 32 ? [field('Reserved', 24, 8, bytesLabel(8), 'Nothing reads these. A message attached to another has no such bytes: its header is 24 bytes.', 'Reserved')] : []),
              ];
    const whole = headerSize + Math.floor(Math.max(0, list.length - headerSize) / 16) * 16;
    const owner = headerSize === 32 ? 'message' : headerSize === 24 ? 'attached message' : prefix.includes('__recip_') ? 'recipient' : 'attachment';
    layouts.set(listPath, {
        name: `Properties of the ${owner}`,
        term: '__properties_version1.0',
        value: `${n(properties.length)} propert${properties.length === 1 ? 'y' : 'ies'}`,
        note: `The ${owner}’s property list: a ${headerSize}-byte header, then 16 bytes for each property, its tag, flags, and its value or the size of the stream that holds it.`,
        fields: [
            { name: 'Header', offset: 0, length: Math.min(headerSize, list.length), value: bytesLabel(headerSize), children: list.length >= headerSize ? headerFields : undefined },
            ...entryFields,
            ...rest(list.length, whole),
        ],
    });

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

/** A multiple-valued property's streams: their layouts, and the values in words. */
function readMultiple(r: Reading, streamName: string, type: number, name: string, term: string | undefined, text: TextDecoder): string {
    const main = r.stream(streamName);
    const base = type & 0xfff;
    const tag = streamName.slice(streamName.lastIndexOf('_') + 1);
    if (!main) return 'missing';
    const each = MULTI_SIZES[base];
    const words = (data: Uint8Array) => (base === 0x001f ? new TextDecoder('utf-16le').decode(data) : base === 0x001e ? text.decode(data) : bytesLabel(data.length)).replace(/\0+$/, '');
    if (each) {
        const b = new Bytes(main);
        const count = Math.floor(main.length / each);
        const value = (i: number) => {
            const at = i * each;
            if (base === 0x0048) return guid(main, at);
            if (each === 2) return `${b.i16(at)}`;
            if (each === 4) return base === 0x0004 ? `${new DataView(main.buffer, main.byteOffset + at, 4).getFloat32(0, true)}` : `${b.i32(at)}`;
            // 8-byte values read as the property list reads them.
            const padded = new Bytes(Uint8Array.from([...main.subarray(at, at + 8)]));
            return fixedValue(padded, 0, base, 0);
        };
        const values = Array.from({ length: count }, (_, i) => value(i));
        r.layouts.set(streamName, {
            name,
            term: `__substg1.0_${tag}`,
            value: values.join('; '),
            note: `${term ?? name}: ${n(count)} values, ${each} bytes each, one after another.`,
            fields: [...values.map((v, i) => field(`Value ${i + 1}`, i * each, each, v, TYPE_NOTES[base], `Value ${i}`)), ...rest(main.length, count * each)],
        });
        return values.join('; ');
    }
    // Text and bytes: the main stream holds each value's length, and each value has a stream of its own.
    const valueStreams = r.paths.filter((p) => p.startsWith(`${streamName}-`)).sort();
    const size = valueStreams.length ? main.length / valueStreams.length : 0;
    const b = new Bytes(main);
    if (size === 4 || size === 8)
        r.layouts.set(streamName, {
            name: `${name}: lengths`,
            term: `__substg1.0_${tag}`,
            value: `${n(valueStreams.length)} values`,
            note: `The length of each of ${term ?? name}’s values, ${size} bytes each; the values are in the streams named this with -00000000, -00000001 and on after it.`,
            fields: valueStreams.map((_, i) => ({
                ...field(`Length of value ${i + 1}`, i * size, size, bytesLabel(b.u32(i * size)), undefined, `Length ${i}`, b.u32(i * size)),
                ...(size === 8
                    ? { children: [field('Length', i * 8, 4, bytesLabel(b.u32(i * 8)), undefined, 'Length'), field('Reserved', i * 8 + 4, 4, b.u32(i * 8 + 4), 'Nothing reads it.', 'Reserved')] }
                    : {}),
            })),
        });
    const values: string[] = [];
    valueStreams.forEach((path, i) => {
        const data = r.stream(path);
        if (!data) return;
        const v = words(data);
        values.push(v);
        r.layouts.set(path, {
            name: `${name}: value ${i + 1}`,
            term: path.slice(path.lastIndexOf('/') + 1),
            value: shown(v),
            fields: [field(base === 0x0102 ? 'Bytes' : 'Text', 0, data.length, shown(v), base === 0x001f ? 'Text in UTF-16.' : base === 0x001e ? 'Text in the message’s code page.' : undefined)],
        });
    });
    return values.join('; ');
}

/** A value stream's layout: what's in it, by its property and type. */
export function valueLayout(p: MsgProperty, data: Uint8Array, tag: string, term: string | undefined, codePage: number): StreamLayout {
    const named = term ?? p.name;
    const base = { name: p.name, term: `__substg1.0_${tag}`, value: shown(p.text ?? p.value) };
    if (p.type === 0x001f || p.type === 0x001e) {
        const zero = p.type === 0x001f ? (data.length >= 2 && !data[data.length - 1] && !data[data.length - 2] ? 2 : 0) : data.length && !data[data.length - 1] ? 1 : 0;
        return {
            ...base,
            note: `The value of ${named}.`,
            fields: [
                {
                    ...field(
                        'Text',
                        0,
                        data.length - zero,
                        shown(p.text ?? ''),
                        p.type === 0x001f
                            ? 'The text in UTF-16, little-endian, as the type in the stream’s name, 001F (PtypString), says. It has no zero at the end.'
                            : `The text in the message’s code page, ${codePage} (PidTagMessageCodepage or PidTagInternetCodepage says which), as the type in the stream’s name, 001E (PtypString8), says.`,
                        term ?? 'Value'
                    ),
                    ...(p.id === 0x1013 ? { language: 'html' as const } : {}),
                },
                ...(zero ? [field('Ending zero', data.length - zero, zero, '0', 'A zero after the text, which the spec leaves out but some programs write.')] : []),
            ],
        };
    }
    // PidTagHtml: the HTML body as bytes, in the message's code page.
    if (p.id === 0x1013 && p.type === 0x0102 && data.length) {
        const html = p.text ?? decoder(codePage).decode(data);
        return {
            ...base,
            note: `The value of ${named}.`,
            fields: [
                {
                    ...field('HTML', 0, data.length, shown(html), `The body as HTML, in code page ${codePage} (PidTagInternetCodepage says which, or else PidTagMessageCodepage).`, term ?? 'Value'),
                    language: 'html',
                },
            ],
        };
    }
    if (p.type === 0x0048) return { ...base, note: `The value of ${named}.`, fields: [field('GUID', 0, data.length, p.value, 'A GUID, 16 bytes.', term ?? 'Value')] };
    const b = new Bytes(data);
    if (p.id === 0x1009 && data.length >= 16) {
        const kind = b.u32(8);
        return {
            ...base,
            value: `${bytesLabel(data.length)}, ${bytesLabel(b.u32(4))} once decompressed`,
            note: 'The body as RTF, compressed ([MS-OXRTFCP]). Decompressed, it’s listed under Contents as body.rtf.',
            fields: [
                {
                    name: 'Header',
                    offset: 0,
                    length: 16,
                    value: kind === LZFU ? 'Compressed (LZFu)' : kind === MELA ? 'Not compressed (MELA)' : 'Unknown',
                    children: [
                        field('Compressed size', 0, 4, bytesLabel(b.u32(0)), 'How big the data is, counting the rest of this header (12 bytes) but not these 4 bytes.', 'COMPSIZE', b.u32(0)),
                        field('Decompressed size', 4, 4, bytesLabel(b.u32(4)), 'How big the RTF is once decompressed.', 'RAWSIZE', b.u32(4)),
                        field(
                            'Compression',
                            8,
                            4,
                            kind === LZFU ? 'Compressed' : kind === MELA ? 'Not compressed' : 'Unknown',
                            '“LZFu” (0x75465A4C) means compressed; “MELA” (0x414C454D) means stored as it is.',
                            'COMPTYPE',
                            `0x${hex(kind)}`
                        ),
                        field(
                            'CRC',
                            12,
                            4,
                            `0x${hex(b.u32(12))}`,
                            'A CRC-32 of the compressed data after this header (0 when it isn’t compressed), without the usual inverting before and after.',
                            'CRC',
                            `0x${hex(b.u32(12))}`
                        ),
                    ],
                },
                field(
                    kind === MELA ? 'RTF' : 'Compressed RTF',
                    16,
                    data.length - 16,
                    bytesLabel(data.length - 16),
                    kind === MELA
                        ? 'The RTF as it is.'
                        : 'Groups of a flag byte and eight tokens: a 0 bit means the next byte is as it is; a 1 bit, that the next 2 bytes say where in a 4,096-byte dictionary to copy from (12 bits) and how much (4 bits, plus 2). The dictionary starts with 207 bytes of RTF most bodies use.',
                    'Compressed data'
                ),
            ],
        };
    }
    if (ENTRY_IDS.has(p.id) && data.length >= 20) {
        const provider = Array.from(data.subarray(4, 20), (v) => v.toString(16).padStart(2, '0').toUpperCase()).join('');
        return {
            ...base,
            value: bytesLabel(data.length),
            note: `The value of ${named}: an entry ID, which says where something is kept, in a form only the store or address book that made it reads.`,
            fields: [
                field('Flags', 0, 4, `0x${hex(b.u32(0))}`, 'Always 0 in an entry ID that lasts; other values mark ones meant only for a while.', 'abFlags', `0x${hex(b.u32(0))}`),
                field('Provider', 4, 16, PROVIDERS[provider] ?? provider, 'Which store or address book made the entry ID, by its UID.', 'ProviderUID', provider),
                ...(data.length > 20 ? [field('Provider’s data', 20, data.length - 20, bytesLabel(data.length - 20), 'What the provider keeps to find the item; only it reads this.')] : []),
            ],
        };
    }
    // An address's search key is text; a message's (PidTagSearchKey) is 16 bytes of its own.
    const said = new TextDecoder('latin1').decode(data).replace(/\0+$/, '');
    if (SEARCH_KEYS.has(p.id) && /^[\x20-\x7e]+$/.test(said)) {
        return {
            ...base,
            value: said,
            note: `The value of ${named}: the address type and address in upper case, for comparing addresses.`,
            fields: [field('Search key', 0, data.length, said, 'An address type, a colon and the address, in upper case, ending in a zero.', term ?? 'Value')],
        };
    }
    if (p.id === 0x3701)
        return {
            ...base,
            value: bytesLabel(data.length),
            note: 'The attached file’s bytes, as they are. It’s listed under Contents, to open or save.',
            fields: [field('File', 0, data.length, bytesLabel(data.length), 'The attached file.', term ?? 'Value')],
        };
    return { ...base, note: `The value of ${named}.`, fields: data.length ? [field('Bytes', 0, data.length, p.value, undefined, term ?? 'Value')] : [] };
}

/** A value kept in the property list itself, 8 bytes at `at`. */
export function fixedValue(b: Bytes, at: number, type: number, id: number): string {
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

/** A message's attachments, and those of the messages attached to it. */
export function attachmentsIn(m: MsgMessage): MsgAttachment[] {
    return m.attachments.flatMap((a) => [a, ...(a.message ? attachmentsIn(a.message) : [])]);
}

/** What kind of Outlook item a message class (IPM.Note, IPM.Appointment) is. */
export function messageTitle(kind: string): string {
    const known: [string, string][] = [
        ['IPM.Note', 'Outlook email'],
        ['IPM.Schedule.Meeting.Resp', 'Outlook meeting response'],
        ['IPM.Schedule.Meeting.Canceled', 'Outlook meeting cancellation'],
        ['IPM.Schedule.Meeting', 'Outlook meeting request'],
        ['IPM.Appointment', 'Outlook appointment'],
        ['IPM.Contact', 'Outlook contact'],
        ['IPM.Task', 'Outlook task'],
        ['IPM.StickyNote', 'Outlook note'],
        ['IPM.Activity', 'Outlook journal entry'],
        ['IPM.Post', 'Outlook post'],
        ['IPM.DistList', 'Outlook contact group'],
        ['Report', 'Outlook report (a delivery or read receipt)'],
    ];
    const found = known.find(([k]) => kind.toLowerCase() === k.toLowerCase() || kind.toLowerCase().startsWith(`${k.toLowerCase()}.`));
    return found ? found[1] : kind ? `Outlook message (${kind})` : 'Outlook message';
}

/** A message as it reads (who it's from and to, when, the subject, the body), its mail headers, and all its properties. */
export function messagePreviews(m: MsgMessage): { title: string; preview: Preview }[] {
    const text = (id: number) => textOf(m.properties, id);
    const people = whoAndWhen(m);
    const said: [string, string][] = [
        ['From', people.from],
        ['To', people.to],
        ['Cc', people.cc],
        ['Bcc', people.bcc],
        ['Sent', people.sent],
        ['Subject', text(0x0037)],
        ['Attachments', m.attachments.map((a) => a.fileName).join(', ')],
    ];
    const lines = said.filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`);
    const body = text(0x1000);
    const html = text(0x1013);
    const items: { title: string; preview: Preview }[] = [
        {
            title: 'Message',
            preview: {
                kind: 'text',
                text: `${lines.join('\n')}\n\n${body || (html ? '(Only an HTML body: it’s below.)' : m.rtf ? '(Only an RTF body: it’s under Contents, as body.rtf.)' : '(No body.)')}`,
            },
        },
    ];
    const headers = text(0x007d);
    if (headers) items.push({ title: 'Mail headers', preview: { kind: 'text', text: headers } });
    // The HTML body as its source, colored, even beside a text body: the two can differ, and what the HTML holds (links, pictures fetched from elsewhere) is what Outlook shows.
    if (html) items.push({ title: 'Body (HTML)', preview: { kind: 'text', text: html, language: 'html', maxLines: 40 } });
    const rows: { group: string; cells: Record<string, string> }[] = [];
    const add = (group: string, props: MsgProperty[]) => {
        for (const p of props)
            rows.push({ group, cells: { property: p.name, id: `0x${p.id.toString(16).padStart(4, '0').toUpperCase()}`, type: TYPE_NAMES[p.type] ?? `0x${p.type.toString(16)}`, value: p.value } });
    };
    const groups: string[] = [];
    const walk = (msg: MsgMessage, prefix: string) => {
        groups.push(prefix || 'Message');
        add(prefix || 'Message', msg.properties);
        msg.recipients.forEach((r, i) => {
            const g = `${prefix ? `${prefix} › ` : ''}Recipient ${i + 1}`;
            groups.push(g);
            add(g, r);
        });
        for (const a of msg.attachments) {
            groups.push(a.label);
            add(a.label, a.properties);
            if (a.message) walk(a.message, `${a.label} › Message`);
        }
    };
    walk(m, '');
    items.push({
        title: 'Properties',
        preview: {
            kind: 'table',
            columns: [
                { key: 'property', label: 'Property' },
                { key: 'id', label: 'ID' },
                { key: 'type', label: 'Type' },
                { key: 'value', label: 'Value' },
            ],
            groups,
            rows,
        },
    });
    return items;
}

const TYPE_NAMES: Record<number, string> = {
    0x0002: 'number',
    0x0003: 'number',
    0x0014: 'number',
    0x0004: 'number',
    0x0005: 'number',
    0x0006: 'currency',
    0x0007: 'date',
    0x0040: 'date',
    0x000a: 'error',
    0x000b: 'yes or no',
    0x000d: 'object',
    0x001e: 'text',
    0x001f: 'text',
    0x0048: 'GUID',
    0x0102: 'bytes',
};

/** A property's text, trimmed; '' when it has none. */
const textOf = (properties: MsgProperty[], id: number) => properties.find((p) => p.id === id && p.text !== undefined)?.text?.trim() || '';

/**
 * Who a message is from and to, and when it was sent and delivered. To, Cc and Bcc are as the message shows them
 * (PidTagDisplayTo and the others); a message without those, as older TNEF has, has them worked out from its recipients.
 */
function whoAndWhen(m: MsgMessage): { from: string; to: string; cc: string; bcc: string; sent: string; delivered: string } {
    const sender = [textOf(m.properties, 0x0c1a), textOf(m.properties, 0x5d01) || textOf(m.properties, 0x0c1f)].filter(Boolean);
    const value = (id: number) => m.properties.find((p) => p.id === id)?.value ?? '';
    // A recipient's kind (PidTagRecipientType): 1 To, 2 Cc, 3 Bcc.
    const kindOf = (r: MsgProperty[]) => Number(r.find((p) => p.id === 0x0c15)?.value.match(/^\d+/)?.[0] ?? 0) & 3;
    const listed = (kind: number) =>
        m.recipients
            .filter((r) => kindOf(r) === kind)
            .map((r) => textOf(r, 0x3001) || textOf(r, 0x39fe) || textOf(r, 0x3003))
            .filter(Boolean)
            .join('; ');
    return {
        from: sender.length === 2 && sender[0] !== sender[1] ? `${sender[0]} <${sender[1]}>` : (sender[0] ?? ''),
        to: textOf(m.properties, 0x0e04) || listed(1),
        cc: textOf(m.properties, 0x0e03) || listed(2),
        bcc: textOf(m.properties, 0x0e02) || listed(3),
        sent: value(0x0039),
        delivered: value(0x0e06),
    };
}

/** A message's headline facts: its subject, who it's from and to, when, and what's attached (with their sizes). */
export function messageSummary(m: MsgMessage): [string, string][] {
    const people = whoAndWhen(m);
    const all = attachmentsIn(m);
    const said: [string, string][] = [
        ['Subject', textOf(m.properties, 0x0037)],
        ['From', people.from],
        ['To', people.to],
        ['Cc', people.cc],
        ['Sent', people.sent],
        ['Delivered', people.delivered],
        ['Attachments', all.map((a) => `${a.fileName}${a.data ? ` (${bytesLabel(a.data.length)})` : ''}`).join(', ')],
    ];
    return said.filter(([, v]) => v);
}
