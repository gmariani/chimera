import { bytesLabel, field, fileTime, guid } from '../../core/bytes';
import { Budget, FieldReader, h, n, plural, quoted } from '../../core/field-reader';
import type { Entry, Field, FormatParser } from '../../core/types';
import { bitmapFile } from '../win-resources';
import { language } from './word-fib';

/**
 * Property sets: what a compound file says about itself, in its "\x05SummaryInformation" and
 * "\x05DocumentSummaryInformation" streams. Office keeps a document's title, author, dates, program and counts there,
 * and Tiberian Sun and Red Alert 2 a saved game's name. A stream is a header (0xFFFE, a version, the system that
 * wrote it, a class ID, and one or two sets, each a format ID and where it starts), then each set: its size, how many
 * properties it has, each property's ID and where its value is, then the values, each a type and the value, padded
 * to 4 bytes. Strings are in the set's code page (property 1) unless they're UTF-16.
 *
 * See [MS-OLEPS], "Object Linking and Embedding (OLE) Property Set Data Structures"
 * (https://learn.microsoft.com/openspecs/windows_protocols/ms-oleps), for the structures and the summary information's
 * properties (PIDSI_*), and [MS-OSHARED], "Office Common Data Types and Objects Structures"
 * (https://learn.microsoft.com/openspecs/office_file_formats/ms-oshared) section 2.3.3, for the document summary's
 * properties (GKPIDDSI_*), the thumbnail, the names it keeps for itself in the user-defined set (its hyperlinks among
 * them), linked properties, and the strings in Office's lists, which aren't padded (UnalignedLpstr) as [MS-OLEPS] pads
 * every other. Its example stream (3.2) is what the tests check this against.
 */

/** The format IDs of the sets, as they're stored (the first three parts little-endian). */
const SUMMARY = 'e0859ff2f94f6810ab9108002b27b3d9';
const DOCUMENT = '02d5cdd59c2e1b10939708002b2cf9ae';
const USER = '05d5cdd59c2e1b10939708002b2cf9ae';
// Word for the Mac writes a set's format ID with its first three parts big-endian, as the GUID reads in text: seen in a real
// file. It's the same set.
const SWAPPED: Record<string, string> = { f29f85e04ff91068ab9108002b27b3d9: SUMMARY, d5cdd5022e9c101b939708002b2cf9ae: DOCUMENT, d5cdd5052e9c101b939708002b2cf9ae: USER };

type Named = [term: string, name: string, note: string];

/** The names [MS-OSHARED] 2.3.3.2.3.2 keeps for itself in the user-defined set's dictionary. */
const RESERVED: Record<string, [name: string, note: string]> = {
    _PID_GUID: ['Document ID', 'A GUID Word and Excel 97 make up for the document, as UTF-16 text.'],
    _PID_LINKBASE: ['Hyperlink base', 'The address relative hyperlinks are relative to, as UTF-16 text.'],
    _PID_HLINKS: ['Hyperlinks', 'The document’s hyperlinks.'],
    _MarkAsFinal: ['Marked as final', 'Yes when the document was marked as its final draft.'],
    'Microsoft Theme': ['Theme', 'The name of the theme last applied to the document.'],
    Presentation: ['From the presentation', 'The presentation its first slide came from, out of a slide library.'],
    SlideDescription: ['Slide’s description', 'A description of the first slide, from the slide library it came from.'],
    _AllowSignedDocumentWithoutReadOnly: ['Signed but editable', 'Yes when the document is signed but is still to open for editing.'],
    _TemplateID: ['Template ID', 'Which Office template it was made from, as "TC", an ID and a language.'],
};
// prettier-ignore
const SUMMARY_NAMES: Record<number, Named> = {
    2: ['PIDSI_TITLE', 'Title', 'The document’s title.'],
    3: ['PIDSI_SUBJECT', 'Subject', 'What the document is about.'],
    4: ['PIDSI_AUTHOR', 'Author', 'Who wrote the document.'],
    5: ['PIDSI_KEYWORDS', 'Keywords', 'Words to find the document by.'],
    6: ['PIDSI_COMMENTS', 'Comments', 'Comments about the document.'],
    7: ['PIDSI_TEMPLATE', 'Template', 'The template the document was made from.'],
    8: ['PIDSI_LASTAUTHOR', 'Last saved by', 'Who saved the document last.'],
    9: ['PIDSI_REVNUMBER', 'Revision', 'How many times it was saved, or another revision number the program keeps.'],
    10: ['PIDSI_EDITTIME', 'Time spent editing', 'How long the document was open for editing in all, in 100-nanosecond steps.'],
    11: ['PIDSI_LASTPRINTED', 'Last printed', 'When the document was last printed, in UTC.'],
    12: ['PIDSI_CREATE_DTM', 'Created', 'When the document was made, in UTC.'],
    13: ['PIDSI_LASTSAVE_DTM', 'Last saved', 'When the document was last saved, in UTC.'],
    14: ['PIDSI_PAGECOUNT', 'Pages', 'How many pages the document has.'],
    15: ['PIDSI_WORDCOUNT', 'Words', 'How many words the document has.'],
    16: ['PIDSI_CHARCOUNT', 'Characters', 'How many characters the document has.'],
    17: ['PIDSI_THUMBNAIL', 'Thumbnail', 'A small picture of the document.'],
    18: ['PIDSI_APPNAME', 'Program', 'The program that made the document.'],
    19: ['PIDSI_DOC_SECURITY', 'Security', 'How the program suggests the document be protected.'],
};
// prettier-ignore
const DOCUMENT_NAMES: Record<number, Named> = {
    2: ['GKPIDDSI_CATEGORY', 'Category', 'What kind of document it is.'],
    3: ['GKPIDDSI_PRESFORMAT', 'Presentation format', 'What a presentation is made to be shown on: a screen of some shape, or paper.'],
    4: ['GKPIDDSI_BYTECOUNT', 'Bytes', 'How many bytes the document has, as the program counts them.'],
    5: ['GKPIDDSI_LINECOUNT', 'Lines', 'How many lines of text the document has.'],
    6: ['GKPIDDSI_PARACOUNT', 'Paragraphs', 'How many paragraphs the document has.'],
    7: ['GKPIDDSI_SLIDECOUNT', 'Slides', 'How many slides the presentation has.'],
    8: ['GKPIDDSI_NOTECOUNT', 'Notes', 'How many slides have notes.'],
    9: ['GKPIDDSI_HIDDENCOUNT', 'Hidden slides', 'How many slides are hidden.'],
    10: ['GKPIDDSI_MMCLIPCOUNT', 'Sound and video clips', 'How many sound and video clips the document has.'],
    11: ['GKPIDDSI_SCALE', 'Thumbnail cropped', 'Whether the thumbnail is cropped to fit, not scaled.'],
    12: ['GKPIDDSI_HEADINGPAIR', 'Headings', 'The kinds of part the document has, each with how many there are: they name the parts listed after them.'],
    13: ['GKPIDDSI_DOCPARTS', 'Parts', 'The names of the document’s parts (sheets, slides, fonts), in the order the headings count them.'],
    14: ['GKPIDDSI_MANAGER', 'Manager', 'The manager of the document’s author.'],
    15: ['GKPIDDSI_COMPANY', 'Company', 'The company the document is from.'],
    16: ['GKPIDDSI_LINKSDIRTY', 'Links out of date', 'Whether the document’s links to other files need updating.'],
    17: ['GKPIDDSI_CCHWITHSPACES', 'Characters with spaces', 'How many characters the document has, spaces counted.'],
    19: ['GKPIDDSI_SHAREDDOC', 'Shared', 'Whether the document is shared. Always no.'],
    20: ['GKPIDDSI_LINKBASE', 'Link base (unused)', 'Kept in the user-defined set instead: ignored here.'],
    21: ['GKPIDDSI_HLINKS', 'Hyperlinks (unused)', 'Kept in the user-defined set instead: ignored here.'],
    22: ['GKPIDDSI_HYPERLINKSCHANGED', 'Hyperlinks changed', 'Whether the hyperlinks in the user-defined set were changed outside the program, so it should update the document’s.'],
    23: ['GKPIDDSI_VERSION', 'Program version', 'The version of the program that saved it: the major version in the high 16 bits, the build in the low.'],
    24: ['GKPIDDSI_DIGSIG', 'Signature (VBA)', 'The digital signature of the document’s VBA project.'],
    26: ['GKPIDDSI_CONTENTTYPE', 'Content type', 'The document’s content type.'],
    27: ['GKPIDDSI_CONTENTSTATUS', 'Status', 'Where the document is in its review: draft, final and the like.'],
    28: ['GKPIDDSI_LANGUAGE', 'Language', 'The document’s language. Always empty.'],
    29: ['GKPIDDSI_DOCVERSION', 'Document version', 'The document’s own version. Always empty.'],
};
/** The properties every set may have, whatever it is ([MS-OLEPS] 2.18). */
const SPECIAL: Record<number, Named> = {
    0: ['Dictionary', 'Names (dictionary)', 'The names of the properties this set defines itself, by their IDs.'],
    1: ['CodePage', 'Code page', 'The code page the set’s strings are in; 1200 for UTF-16.'],
    0x80000000: ['Locale', 'Language', 'The language of the set’s values, by its Windows language number (LCID).'],
    0x80000003: ['Behavior', 'Names’ case', 'Whether the dictionary’s names are told apart by case.'],
};
/** What the summary's Security property's bits mean. */
const SECURITY: [number, string][] = [
    [1, 'password protected'],
    [2, 'read-only recommended'],
    [4, 'read-only'],
    [8, 'locked for annotations'],
];

/** The types of value, by number ([MS-OLEPS] 2.2): the spec's name, and what it is in words. */
// prettier-ignore
const TYPES: Record<number, [term: string, words: string]> = {
    0x0000: ['VT_EMPTY', 'nothing'], 0x0001: ['VT_NULL', 'null'], 0x0002: ['VT_I2', '16-bit number'], 0x0003: ['VT_I4', '32-bit number'], 0x0004: ['VT_R4', '32-bit decimal number'],
    0x0005: ['VT_R8', '64-bit decimal number'], 0x0006: ['VT_CY', 'amount of money'], 0x0007: ['VT_DATE', 'date'], 0x0008: ['VT_BSTR', 'string'], 0x000a: ['VT_ERROR', 'error code'],
    0x000b: ['VT_BOOL', 'yes or no'], 0x000e: ['VT_DECIMAL', '96-bit decimal number'], 0x0010: ['VT_I1', '8-bit number'], 0x0011: ['VT_UI1', '8-bit number, not negative'],
    0x0012: ['VT_UI2', '16-bit number, not negative'], 0x0013: ['VT_UI4', '32-bit number, not negative'], 0x0014: ['VT_I8', '64-bit number'],
    0x0015: ['VT_UI8', '64-bit number, not negative'], 0x0016: ['VT_INT', '32-bit number'], 0x0017: ['VT_UINT', '32-bit number, not negative'],
    0x001e: ['VT_LPSTR', 'string in the set’s code page'], 0x001f: ['VT_LPWSTR', 'string in UTF-16'], 0x0040: ['VT_FILETIME', 'date and time'], 0x0041: ['VT_BLOB', 'bytes'],
    0x0042: ['VT_STREAM', 'stream’s name'], 0x0043: ['VT_STORAGE', 'storage’s name'], 0x0044: ['VT_STREAMED_OBJECT', 'stream’s name'], 0x0045: ['VT_STORED_OBJECT', 'storage’s name'],
    0x0046: ['VT_BLOB_OBJECT', 'bytes'], 0x0047: ['VT_CF', 'clipboard data'], 0x0048: ['VT_CLSID', 'class ID'], 0x0049: ['VT_VERSIONED_STREAM', 'versioned stream'],
    0x000c: ['VT_VARIANT', 'value of its own type'],
};
const typeTerm = (type: number) => {
    const base = TYPES[type & 0xfff]?.[0] ?? h(type & 0xfff, 4);
    return type & 0x1000 ? `VT_VECTOR | ${base}` : type & 0x2000 ? `VT_ARRAY | ${base}` : base;
};
const typeWords = (type: number) => {
    const base = TYPES[type & 0xfff]?.[1] ?? `type ${h(type & 0xfff, 4)}`;
    return type & 0x1000 ? `List, each a ${base}` : type & 0x2000 ? `Array, each a ${base}` : base[0].toUpperCase() + base.slice(1);
};
/** Clipboard formats a thumbnail can be in, by number. */
export const CLIPBOARD: Record<number, string> = {
    2: 'Bitmap (CF_BITMAP)',
    3: 'Windows metafile (CF_METAFILEPICT)',
    8: 'Bitmap (CF_DIB)',
    14: 'Enhanced metafile (CF_ENHMETAFILE)',
    0x333: 'JPEG (CF_JPEG)',
};

/** Sets hold far fewer: past this, the rest are left unread (a count can say billions). */
const MOST = 1000;
/** A list holds no more than this many values here. */
const MOST_ITEMS = 10_000;

export interface Property {
    /** Which set it's in: 'summary', 'document', 'user', or the set's format ID. */
    set: string;
    /** The set's name, for people. */
    group: string;
    id: number;
    name: string;
    value: string;
}

export interface PropertySets {
    properties: Property[];
    fields: Field[];
    end: number;
    problems: string[];
    /** The first set's code page: what the document's 8-bit text is likely in too. */
    codePage: number;
    /** Pictures the sets hold: the summary's thumbnail. */
    pictures: Entry[];
}

/** A value read: what it says, for a person. */
interface Read {
    value: string;
    /** Whether the value is worth listing with the document's properties. */
    readable: boolean;
}

/** A property set stream's sets and their values. Throws when it doesn't start like one. */
export function readPropertySets(data: Uint8Array, budget = new Budget()): PropertySets {
    const r = new FieldReader(data, 0);
    if (data.length < 48 || r.u16At(0) !== 0xfffe) throw new Error('This isn’t a property set: it doesn’t start with 0xFFFE.');
    const version = r.u16At(2);
    const count = r.u32At(24);
    if (version > 1) throw new Error(`This isn’t a property set: it says it’s version ${version}, and there are only 0 and 1.`);
    if (count < 1 || count > 2) throw new Error(`This isn’t a property set: it says it holds ${count.toLocaleString('en-US')} sets, and a property set stream holds 1 or 2.`);
    if (data.length < 28 + count * 20) throw new Error('This isn’t a property set: it’s too short for its own list of sets.');
    const problems: string[] = [];
    const properties: Property[] = [];
    const pictures: Entry[] = [];
    const id = (at: number) => Array.from(data.subarray(at, at + 16), (v) => v.toString(16).padStart(2, '0')).join('');
    const fmtidAt = (at: number) => SWAPPED[id(at)] ?? id(at);

    r.group(
        'Header',
        'PropertySetStream',
        () => {
            r.u16('Byte order', 'ByteOrder', { note: 'Always 0xFFFE: the numbers are little-endian.', hex: true });
            r.pick('Version', 'Version', 2, { 0: 'Version 0', 1: 'Version 1' }, 'Version 1 allows more types of value, names told apart by case, and longer names.');
            r.bits(
                'Written on',
                'SystemIdentifier',
                4,
                [
                    [0, 8, 'Major version', 'OSMajorVersion', 'The major version of the system that wrote it.'],
                    [8, 8, 'Minor version', 'OSMinorVersion', 'The minor version of the system that wrote it.'],
                    [16, 16, 'System', 'OSType', 'The system that wrote it.', { 0: '16-bit Windows', 1: 'Macintosh', 2: '32-bit Windows' }],
                ],
                'The system that wrote it, and its version ([MS-OSHARED] 2.3.3.1.1).',
                (v) => `${['16-bit Windows', 'Macintosh', '32-bit Windows'][v >>> 16] ?? `System ${v >>> 16}`}, version ${v & 255}.${(v >> 8) & 255}`
            );
            const clsid = id(8) === '0'.repeat(32) ? 'None' : guid(data, 8);
            r.push(field('Class ID', 8, 16, clsid, 'The class of the object the sets describe; usually none.', 'CLSID'));
            r.at = 24;
            r.u32('Sets', 'NumPropertySets', { note: 'How many sets the stream holds: 1, or 2 when the user-defined set follows the document summary.' });
            for (let i = 0; i < count; i++) {
                const swapped = id(r.at) in SWAPPED;
                r.push(
                    field(
                        `Set ${i + 1}’s format`,
                        r.at,
                        16,
                        capital(setName(fmtidAt(r.at))),
                        `Which set it is: its format ID.${swapped ? ' Its first three parts are big-endian, as Word for the Mac writes them.' : ''}`,
                        `FMTID${i}`
                    )
                );
                r.at += 16;
                r.u32(`Set ${i + 1} at`, `Offset${i}`, { note: 'Where the set starts, from the start of the stream.' });
            }
            return plural(count, 'set');
        },
        'Says the stream holds property sets, and where each one starts.'
    );
    let end = 28 + count * 20;
    let firstCodePage = 1252;
    for (let s = 0; s < count; s++) {
        const fmtid = fmtidAt(28 + s * 20);
        const set = fmtid === SUMMARY ? 'summary' : fmtid === DOCUMENT ? 'document' : fmtid === USER ? 'user' : fmtid;
        const at = r.u32At(44 + s * 20);
        const size = r.u32At(at);
        const said = r.u32At(at + 4);
        if (at < 28 + count * 20 || at + 8 > data.length) {
            problems.push(`Its ${setName(fmtid)} is said to start at ${at.toLocaleString('en-US')}, ${at < 28 + count * 20 ? 'inside the header' : 'past the end of the stream'}.`);
            continue;
        }
        if (at + size > data.length) problems.push(`Its ${setName(fmtid)} says it’s ${bytesLabel(size)}, but only ${bytesLabel(data.length - at)} are left in the stream.`);
        const setEnd = Math.min(data.length, at + Math.max(size, 8));
        // The list ends where the first value starts, whatever the count says: past it would be values read as places.
        const room = Math.floor((setEnd - at - 8) / 8);
        let listed = 0;
        let firstValue = setEnd - at;
        while (listed < Math.min(said, room, MOST) && 8 + listed * 8 < firstValue) firstValue = Math.min(firstValue, r.u32At(at + 12 + listed++ * 8));
        if (said > listed)
            problems.push(
                `Its ${setName(fmtid)} says it has ${said.toLocaleString('en-US')} properties, but ${listed < Math.min(room, MOST) ? `only ${listed.toLocaleString('en-US')} are listed before its values start` : `there’s room to list only ${listed.toLocaleString('en-US')}`}.`
            );
        const index: { id: number; offset: number }[] = [];
        for (let i = 0; i < listed; i++) index.push({ id: r.u32At(at + 8 + i * 8), offset: r.u32At(at + 12 + i * 8) });
        const names = set === 'summary' ? SUMMARY_NAMES : set === 'document' ? DOCUMENT_NAMES : {};
        // The code page the strings are in: property 1, a 16-bit number (1252 for Western Windows, 1200 for UTF-16).
        const codePageAt = index.find((p) => p.id === 1);
        const codePage = codePageAt && r.u16At(at + codePageAt.offset) === 2 ? r.u16At(at + codePageAt.offset + 4) : 1252;
        if (!s) firstCodePage = codePage;
        // The user-defined set names its own properties, in a dictionary (property 0). It's read first: names come from it.
        const dictionary = new Map<number, string>();
        const dictionaryAt = index.find((p) => p.id === 0);
        if (dictionaryAt && dictionaryAt.offset >= 8 + listed * 8) readDictionary(new FieldReader(data.subarray(0, setEnd), at + dictionaryAt.offset), setEnd, codePage, dictionary, new Budget());
        const nameOf = (pid: number): Named => {
            const said = dictionary.get(pid);
            const reserved = said !== undefined && set === 'user' ? RESERVED[said] : undefined;
            // [MS-OSHARED] 2.3.3.2.3.3: an unnamed user-defined property whose ID is another's with 0x01000000 set is that one's link.
            const linked = set === 'user' && said === undefined && pid & 0x01000000 ? dictionary.get(pid & ~0x01000000) : undefined;
            if (linked !== undefined)
                return [
                    undefined as unknown as string,
                    `${linked}: linked to`,
                    `What “${linked}” takes its value from in the document: a bookmark in Word, a named range in Excel, a part of a slide in PowerPoint.`,
                ];
            return SPECIAL[pid] ?? names[pid] ?? (reserved ? [said!, ...reserved] : [undefined as unknown as string, said ?? `Property ${pid}`, '']);
        };
        const termOf = (pid: number) => SPECIAL[pid]?.[0] ?? names[pid]?.[0];

        const own = budget.list();
        const sr = new FieldReader(data.subarray(0, setEnd), at);
        sr.u32('Size', 'Size', { note: 'How many bytes the set takes, these 4 included.', show: bytesLabel });
        sr.u32('Properties', 'NumProperties', { note: 'How many properties the set has.' });
        sr.group(
            'Where each is',
            undefined,
            () => {
                for (const [i, p] of index.entries()) {
                    sr.group(
                        nameOf(p.id)[1],
                        `PropertyIdentifierAndOffset ${i}`,
                        () => {
                            sr.u32('Property', 'PropertyIdentifier', { note: 'Which property it is, by its ID.', show: (v) => `${termOf(v) ?? nameOf(v)[1]} (${n(v)})` });
                            sr.u32('At', 'Offset', { note: 'Where its value is, from the start of the set.' });
                            return `At ${n(p.offset)}`;
                        },
                        'Which property it is, and where its value is.'
                    );
                }
                return plural(index.length, 'property', 'properties');
            },
            'Each property’s ID and where its value is, in the order of their values.'
        );
        const values: Field[] = [];
        let shown = 0;
        for (const p of index.toSorted((x, y) => x.offset - y.offset)) {
            const o = at + p.offset;
            const [term, name, note] = nameOf(p.id);
            if (p.offset < 8 + listed * 8 || o + 4 > setEnd) {
                problems.push(
                    `Property ${p.id} of its ${setName(fmtid)} is said to be at ${p.offset.toLocaleString('en-US')}, ${o + 4 > setEnd ? 'past the set’s end' : 'inside the set’s own list'}.`
                );
                continue;
            }
            if (values.some((v) => o >= v.offset && o < v.offset + v.length)) continue;
            if (!own.open || shown++ > MOST) break;
            const vr = new FieldReader(data.subarray(0, setEnd), o);
            if (p.id === 0) {
                vr.group(name, 'Dictionary', () => readDictionary(vr, setEnd, codePage, new Map(), own), SPECIAL[0][2]);
            } else {
                let read: Read = { value: '', readable: false };
                vr.group(
                    name,
                    term,
                    () => {
                        read = typedValue(vr, setEnd, codePage, own, { set, pid: p.id, problems, pictures, name, term, where: setName(fmtid) });
                        return read.value;
                    },
                    note || (set === 'user' ? 'One of the properties this set defines itself, named in its dictionary.' : 'A property this app doesn’t know.')
                );
                if (p.id !== 1 && p.id !== 0x80000000 && p.id !== 0x80000003 && read.readable) properties.push({ set, group: setName(fmtid), id: p.id, name, value: read.value });
            }
            values.push(...vr.fields);
        }
        sr.fields.push(...values);
        budget.take(...sr.fields);
        const filled = tile(data, sr.fields, at, setEnd);
        r.push({ ...field(capital(setName(fmtid)), at, setEnd - at, plural(listed, 'property', 'properties'), setNote(fmtid), 'PropertySet'), children: filled });
        end = Math.max(end, setEnd);
    }
    const fields = tile(data, r.fields, 0, end);
    // [MS-OLEPS] 2.21 lets a stream go on past its last set. Office writes its two streams 4,096 bytes long, the rest zeros.
    if (end < data.length) {
        const zeros = data.subarray(end).every((v) => v === 0);
        fields.push(
            field(
                zeros ? 'Padding' : 'After the sets',
                end,
                data.length - end,
                bytesLabel(data.length - end),
                zeros ? 'Zeros after the last set, which the spec allows: Office writes these streams 4,096 bytes long.' : 'Bytes past the last set, which no set refers to.',
                zeros ? 'Padding' : undefined
            )
        );
    }
    return { properties, fields, end, problems, codePage: firstCodePage, pictures };
}

/** Fields sorted and fitted together from `from` to `to`, what's between named. */
function tile(data: Uint8Array, fields: Field[], from: number, to: number): Field[] {
    const out: Field[] = [];
    let covered = from;
    const gap = (z: number) => {
        if (z <= covered) return;
        const zeros = data.subarray(covered, z).every((v) => v === 0);
        out.push(
            field(
                zeros ? 'Padding' : 'Not referred to',
                covered,
                z - covered,
                bytesLabel(z - covered),
                zeros ? 'Zeros, to make the next value start on a multiple of 4 bytes.' : 'Bytes no property’s value covers.',
                zeros ? 'Padding' : undefined
            )
        );
    };
    for (const f of [...fields].sort((a, b) => a.offset - b.offset)) {
        if (f.offset < covered || f.offset >= to) continue;
        gap(f.offset);
        out.push(f);
        covered = f.offset + f.length;
    }
    gap(to);
    return out;
}

interface Context {
    set: string;
    pid: number;
    problems: string[];
    pictures: Entry[];
    name: string;
    /** The spec's name for the property, when it has one. */
    term?: string;
    where: string;
}

/**
 * A TypedPropertyValue kept outside a property set stream, as a property store has them: its fields go to `r`, which is
 * bounded by `end`. Returns what it says.
 */
export function readTypedValue(r: FieldReader, end: number, budget: Budget, name: string, where: string, problems: string[]): string {
    // No property ID here means what one does in Office's sets. Strings that aren't UTF-16 are in the store's own code page, which is.
    return typedValue(r, end, 1200, budget, { set: '', pid: -1, problems, pictures: [], name, where }).value;
}

/** A TypedPropertyValue: its type, 2 bytes of padding, then the value. */
function typedValue(r: FieldReader, end: number, codePage: number, budget: Budget, c: Context, inList: InList = false): Read {
    if (r.at + 4 > end) {
        r.bytes('Cut short', undefined, end - r.at, 'Less than a value’s type.');
        return { value: 'Cut short', readable: false };
    }
    const type = r.u16At(r.at);
    r.u16('Type', 'Type', { note: 'What kind of value it is.', show: (v) => `${typeWords(v)} (${typeTerm(v)})` });
    r.u16('Padding', 'Padding', { note: 'Always 0.' });
    return value(r, type, end, codePage, budget, c, inList);
}

/** A value of `type` after its type: as [MS-OLEPS] 2.15 has it, with what the property it's in says of it. */
/**
 * Where a value is: on its own (false), one of a list of one type ('vector': [MS-OLEPS] 2.15 packs those, and pads the list),
 * or one of a list of variants ('variant': each a TypedPropertyValue, padded, but in Office's lists its strings aren't).
 */
type InList = false | 'vector' | 'variant';

function value(r: FieldReader, type: number, end: number, codePage: number, budget: Budget, c: Context, inList: InList): Read {
    const room = end - r.at;
    const short = (need: number) => {
        if (room >= need) return false;
        if (room > 0) r.bytes('Cut short', undefined, room, 'The value runs past the set’s end.');
        c.problems.push(`${c.name}, in its ${c.where}: it runs past the set’s end.`);
        return true;
    };
    const pad = (used: number) => {
        if (inList === 'vector') return;
        const extra = (4 - (used % 4)) % 4;
        if (extra && r.at + extra <= end) r.bytes('Padding', 'Padding', extra, 'Zeros, to fill the value out to a multiple of 4 bytes.');
    };
    if (type & 0x1000) return list(r, type & 0xfff, end, codePage, budget, c);
    if (type & 0x2000) {
        r.bytes('Array', undefined, room, 'An array of values, not broken down here.');
        return { value: `Array of ${typeWords(type & 0xfff).toLowerCase()}s`, readable: false };
    }
    const note = 'The value.';
    switch (type) {
        case 0x0000:
        case 0x0001:
            return { value: type ? 'Null' : 'Empty', readable: false };
        case 0x0002: {
            if (short(inList === 'vector' ? 2 : 4)) return { value: 'Cut short', readable: false };
            if (c.pid === 1 && !inList) {
                const v = r.u16('Code page', 'Value', { note: 'A Windows code page’s number.', show: codePageName });
                pad(2);
                return { value: codePageName(v), readable: false };
            }
            const v = r.i16('Value', 'Value', { note });
            pad(2);
            return { value: n(v), readable: true };
        }
        case 0x0012:
        case 0x000b: {
            if (short(inList === 'vector' ? 2 : 4)) return { value: 'Cut short', readable: false };
            const v = r.u16('Value', 'Value', { note: type === 0x000b ? 'Yes is 0xFFFF, no is 0.' : note, show: type === 0x000b ? (x) => (x ? 'Yes' : 'No') : n });
            pad(2);
            return { value: type === 0x000b ? (v ? 'Yes' : 'No') : n(v), readable: true };
        }
        case 0x0010:
        case 0x0011: {
            if (short(inList === 'vector' ? 1 : 4)) return { value: 'Cut short', readable: false };
            const v = r.u8('Value', 'Value', { note });
            pad(1);
            return { value: n(type === 0x0010 && v > 127 ? v - 256 : v), readable: true };
        }
        case 0x0003:
        case 0x0016:
        case 0x0013:
        case 0x0017:
        case 0x000a: {
            if (short(4)) return { value: 'Cut short', readable: false };
            const signed = type === 0x0003 || type === 0x0016;
            const raw = signed ? r.i32At(r.at) : r.u32At(r.at);
            const said = special(raw, c, inList);
            if (signed) r.i32('Value', 'Value', { note: said?.note ?? note, show: () => said?.value ?? n(raw) });
            else r.u32('Value', 'Value', { note: said?.note ?? (type === 0x000a ? 'An HRESULT: a Windows error code.' : note), show: () => said?.value ?? (type === 0x000a ? h(raw, 8) : n(raw)) });
            return { value: said?.value ?? (type === 0x000a ? h(raw, 8) : n(raw)), readable: true };
        }
        case 0x0004: {
            if (short(4)) return { value: 'Cut short', readable: false };
            const v = new DataView(r.data.buffer, r.data.byteOffset).getFloat32(r.at, true);
            r.push(field('Value', r.at, 4, String(v), note, 'Value'));
            r.at += 4;
            return { value: String(v), readable: true };
        }
        case 0x0005: {
            if (short(8)) return { value: 'Cut short', readable: false };
            return { value: String(r.f64('Value', 'Value', { note })), readable: true };
        }
        case 0x0007: {
            if (short(8)) return { value: 'Cut short', readable: false };
            const days = r.f64At(r.at);
            const shown = oleDate(days);
            r.f64('Value', 'Value', { note: 'Days since 30 December 1899; the fraction is the time of day.', show: () => shown });
            return { value: shown, readable: true };
        }
        case 0x0006:
        case 0x0014:
        case 0x0015: {
            if (short(8)) return { value: 'Cut short', readable: false };
            const big = type === 0x0015 ? new DataView(r.data.buffer, r.data.byteOffset).getBigUint64(r.at, true) : new DataView(r.data.buffer, r.data.byteOffset).getBigInt64(r.at, true);
            const shown = type === 0x0006 ? (Number(big) / 10_000).toLocaleString('en-US', { maximumFractionDigits: 4 }) : big.toLocaleString('en-US');
            r.push(field('Value', r.at, 8, shown, type === 0x0006 ? 'An amount of money, in ten-thousandths.' : note, 'Value'));
            r.at += 8;
            return { value: shown, readable: true };
        }
        case 0x000e: {
            if (short(16)) return { value: 'Cut short', readable: false };
            r.bytes('Value', 'DECIMAL', 16, 'A 96-bit decimal number, its scale and its sign. Not worked out here.');
            return { value: '96-bit decimal number', readable: false };
        }
        case 0x0040: {
            if (short(8)) return { value: 'Cut short', readable: false };
            const low = r.u32At(r.at);
            const high = r.u32At(r.at + 4);
            const shown = c.set === 'summary' && c.pid === 10 && !inList ? duration(low, high) : (fileTime(low, high) ?? (low || high ? 'Not a date' : 'None'));
            r.group(
                'Value',
                'FILETIME',
                () => {
                    r.u32('Low half', 'dwLowDateTime', { note: 'The low 32 bits of the count of 100-nanosecond steps since 1601.', hex: true });
                    r.u32('High half', 'dwHighDateTime', { note: 'The high 32 bits of the same count.', hex: true });
                    return shown;
                },
                c.set === 'summary' && c.pid === 10 ? 'A length of time, in 100-nanosecond steps.' : 'A date and time, in 100-nanosecond steps since 1 January 1601, UTC.'
            );
            return { value: shown, readable: true };
        }
        case 0x0008:
        case 0x001e:
        case 0x0042:
        case 0x0043:
        case 0x0044:
        case 0x0045:
            return codePageString(r, end, codePage, c, inList);
        case 0x001f:
            return unicodeString(r, end, c);
        case 0x0041:
        case 0x0046:
            return blob(r, end, codePage, budget, c);
        case 0x0047:
            return clipboard(r, end, c);
        case 0x0048: {
            if (short(16)) return { value: 'Cut short', readable: false };
            const g = guid(r.data, r.at);
            r.push(field('Value', r.at, 16, g, 'A class ID.', 'GUID'));
            r.at += 16;
            return { value: g, readable: true };
        }
        default:
            // Types this app doesn't read: their length isn't known, so what's left of the set is left as it is.
            r.bytes('Value', 'Value', room, `Of type ${h(type, 4)}, which isn’t read here: the rest of the set is left as it is.`);
            return { value: `Type ${h(type, 4)}`, readable: false };
    }
}

/** What a 32-bit number says, for the properties whose numbers mean more than a count. */
function special(v: number, c: Context, inList: InList): { value: string; note: string } | null {
    if (inList) return null;
    if (c.pid === 0x80000000) return { value: language(v & 0xffff), note: 'A Windows language number (LCID).' };
    if (c.pid === 0x80000003) return { value: v ? 'Told apart by case' : 'Not told apart by case', note: '0: names are the same whatever their case; 1: they aren’t.' };
    if (c.set === 'summary' && c.pid === 19)
        return {
            value:
                SECURITY.filter(([bit]) => v & bit)
                    .map(([, w]) => w)
                    .join(', ') || 'None',
            note: 'Bits: 1 password protected, 2 read-only recommended, 4 read-only, 8 locked for annotations.',
        };
    if (c.set === 'document' && c.pid === 23) return { value: `${v >>> 16}.${n(v & 0xffff)}`, note: 'The major version in the high 16 bits, the build in the low.' };
    return null;
}

/** A CodePageString: its size, then its characters in the set's code page. In Office's lists they aren't padded. */
function codePageString(r: FieldReader, end: number, codePage: number, c: Context, inList: InList): Read {
    if (r.at + 4 > end) return cut(r, end, c);
    const size = r.u32('Size', 'Size', {
        note: codePage === 1200 ? 'How many bytes the characters take, the ending 0 included.' : 'How many characters it has, the ending 0 included.',
        show: bytesLabel,
    });
    if (r.at + size > end) {
        c.problems.push(`${c.name}, in its ${c.where}: it says it’s ${bytesLabel(size)}, past the set’s end.`);
        r.bytes('Cut short', undefined, end - r.at, 'The string runs past the set’s end.');
        return { value: 'Cut short', readable: false };
    }
    const text = untilNul(decoder(codePage).decode(r.data.subarray(r.at, r.at + size)));
    r.push(field('Characters', r.at, size, text, `The string, in ${codePageName(codePage)}, ending in 0.`, 'Characters'));
    r.at += size;
    // [MS-OSHARED] 2.3.3.1.5: strings in 8-bit characters in Office's lists aren't padded. UTF-16 ones are.
    if (!inList || codePage === 1200) {
        const extra = (4 - (size % 4)) % 4;
        if (extra && r.at + extra <= end) r.bytes('Padding', 'Padding', extra, 'Zeros, to fill the string out to a multiple of 4 bytes.');
    }
    return { value: text, readable: true };
}

/** A UnicodeString: its length in characters, then the characters in UTF-16, padded to 4 bytes. */
function unicodeString(r: FieldReader, end: number, c: Context): Read {
    if (r.at + 4 > end) return cut(r, end, c);
    const chars = r.u32('Length', 'Length', { note: 'How many characters it has, the ending 0 included.' });
    if (r.at + chars * 2 > end) {
        c.problems.push(`${c.name}, in its ${c.where}: it says it’s ${bytesLabel(chars * 2)}, past the set’s end.`);
        r.bytes('Cut short', undefined, end - r.at, 'The string runs past the set’s end.');
        return { value: 'Cut short', readable: false };
    }
    const text = untilNul(r.utf16('Characters', 'Characters', chars, 'The string, in UTF-16, ending in 0.'));
    if ((chars * 2) % 4 && r.at + 2 <= end) r.bytes('Padding', 'Padding', 2, 'Zeros, to fill the string out to a multiple of 4 bytes.');
    return { value: text, readable: true };
}

const cut = (r: FieldReader, end: number, c: Context): Read => {
    c.problems.push(`${c.name}, in its ${c.where}: it runs past the set’s end.`);
    if (end > r.at) r.bytes('Cut short', undefined, end - r.at, 'The value runs past the set’s end.');
    return { value: 'Cut short', readable: false };
};

/** A list (VT_VECTOR): how many values, then each, of the one type or each with its own (VT_VARIANT). */
function list(r: FieldReader, type: number, end: number, codePage: number, budget: Budget, c: Context): Read {
    if (r.at + 4 > end) return cut(r, end, c);
    const count = r.u32('Values', 'Length', { note: 'How many values the list has.' });
    const said: string[] = [];
    const start = r.at;
    let i = 0;
    for (; i < count && i < MOST_ITEMS && r.at < end; i++) {
        if (!budget.open) {
            r.bytes('More values', undefined, end - r.at, 'The rest of the list, not shown value by value.');
            break;
        }
        const before = r.at;
        let read: Read = { value: '', readable: false };
        // Office's headings alternate a name and how many parts have it ([MS-OSHARED] 2.3.3.1.13).
        const heading = c.set === 'document' && c.pid === 12 && type === 0x000c;
        r.group(
            heading ? (i % 2 ? `Heading ${n((i + 1) / 2)}’s parts` : `Heading ${n(i / 2 + 1)}`) : `Value ${n(i + 1)}`,
            heading ? (i % 2 ? 'headerParts' : 'headingString') : itemTerm(type),
            () => {
                read = type === 0x000c ? typedValue(r, end, codePage, budget, { ...c, pid: -1 }, 'variant') : value(r, type, end, codePage, budget, { ...c, pid: -1 }, 'vector');
                return read.value;
            },
            heading
                ? i % 2
                    ? 'How many of the parts listed after it have this heading.'
                    : 'A heading the document’s parts are listed under.'
                : type === 0x000c
                  ? 'One value of the list, with its own type.'
                  : 'One value of the list.'
        );
        budget.left -= 4;
        said.push(read.value);
        if (r.at === before) break;
    }
    // A list of 16- or 8-bit numbers is padded to 4 bytes.
    const used = r.at - start;
    if (used % 4 && [0x0002, 0x0012, 0x000b, 0x0010, 0x0011].includes(type) && r.at + (4 - (used % 4)) <= end)
        r.bytes('Padding', 'Padding', 4 - (used % 4), 'Zeros, to fill the list out to a multiple of 4 bytes.');
    if (i < count && i >= MOST_ITEMS) c.problems.push(`${c.name}, in its ${c.where}: it says it’s a list of ${n(count)} values; only the first ${n(MOST_ITEMS)} are read.`);
    else if (i < count && r.at >= end) c.problems.push(`${c.name}, in its ${c.where}: it says it’s a list of ${n(count)} values, but only ${n(i)} fit in the set.`);
    // Office's headings: a name, then how many parts have that heading.
    if (c.set === 'document' && c.pid === 12 && type === 0x000c) {
        const pairs: string[] = [];
        for (let k = 0; k + 1 < said.length; k += 2) pairs.push(`${said[k]}: ${said[k + 1]}`);
        return { value: pairs.join('; '), readable: true };
    }
    return { value: said.map((s) => (s.includes(',') ? quoted(s) : s)).join(', '), readable: said.length > 0 };
}

/** The spec's name for one value of a list of `type`. */
function itemTerm(type: number): string {
    if (type === 0x000c) return 'TypedPropertyValue';
    if (type === 0x001f) return 'UnicodeString';
    if (type === 0x0040) return 'FILETIME';
    if (type === 0x0048) return 'GUID';
    if (type === 0x0047) return 'ClipboardData';
    if (type === 0x0008 || type === 0x001e) return 'CodePageString';
    return typeTerm(type);
}

/** A BLOB: its size, then bytes. Office keeps a document's hyperlinks in one, in the user-defined set's _PID_HLINKS. */
function blob(r: FieldReader, end: number, codePage: number, budget: Budget, c: Context): Read {
    if (r.at + 4 > end) return cut(r, end, c);
    const size = r.u32('Size', 'Size', { note: 'How many bytes follow.', show: bytesLabel });
    if (r.at + size > end) {
        c.problems.push(`${c.name}, in its ${c.where}: it says it’s ${bytesLabel(size)}, past the set’s end.`);
        r.bytes('Cut short', undefined, end - r.at, 'The bytes run past the set’s end.');
        return { value: 'Cut short', readable: false };
    }
    const stop = r.at + size;
    if (c.set === 'user' && c.term === '_PID_HLINKS' && size >= 4) {
        const links: string[] = [];
        r.group(
            'Hyperlinks',
            'VecVtHyperlink',
            () => {
                const sub = new FieldReader(r.data.subarray(0, stop), r.at);
                const count = sub.u32('Values', 'cElements', { note: 'How many values follow: six for each hyperlink.' });
                for (let i = 0; i < Math.floor(count / 6) && sub.at < stop && i < MOST && budget.open; i++) {
                    let target = '';
                    let location = '';
                    sub.group(
                        `Hyperlink ${n(i + 1)}`,
                        'VtHyperlink',
                        () => {
                            for (const [label, term, note] of [
                                ['Check', 'dwHash', 'A hash of the target and location, so a program can tell they were changed.'],
                                ['Program’s value', 'dwApp', 'A value of the program’s own.'],
                                ['Shape', 'dwOfficeArt', 'The shape the hyperlink is on, by its number; 0 for none.'],
                                ['State', 'dwInfo', 'The high 16 bits: 0 in step with the document, 1 to be fixed, 2 to be removed.'],
                            ])
                                sub.group(label, term, () => typedValue(sub, stop, codePage, budget, { ...c, pid: -1 }).value, note);
                            sub.group('Target', 'hlink1', () => (target = typedValue(sub, stop, codePage, budget, { ...c, pid: -1 }).value), 'Where the hyperlink leads: a web address, or a file.');
                            sub.group(
                                'Location',
                                'hlink2',
                                () => (location = typedValue(sub, stop, codePage, budget, { ...c, pid: -1 }).value),
                                'Where in the target it leads: a bookmark or a place in it.'
                            );
                            return [target, location].filter(Boolean).join(' # ');
                        },
                        'One of the document’s hyperlinks.'
                    );
                    links.push([target, location].filter(Boolean).join(' # '));
                }
                if (sub.at < stop) sub.bytes('The rest', undefined, stop - sub.at, 'Past the last hyperlink.');
                r.fields.push(...sub.fields);
                r.at = stop;
                return plural(links.length, 'hyperlink');
            },
            'The document’s hyperlinks, six values each ([MS-OSHARED] 2.3.3.1.18).'
        );
        const extra = (4 - (size % 4)) % 4;
        if (extra && r.at + extra <= end) r.bytes('Padding', 'Padding', extra, 'Zeros, to fill the bytes out to a multiple of 4.');
        return { value: links.join(', '), readable: true };
    }
    if (c.set === 'user' && (c.term === '_PID_GUID' || c.term === '_PID_LINKBASE') && size % 2 === 0) {
        const text = untilNul(r.utf16('Bytes', 'Bytes', size / 2, 'The text, in UTF-16, ending in 0.'));
        const extra = (4 - (size % 4)) % 4;
        if (extra && r.at + extra <= end) r.bytes('Padding', 'Padding', extra, 'Filler, to make the bytes a multiple of 4; what it holds doesn’t matter.');
        return { value: text, readable: true };
    }
    r.bytes('Bytes', 'Bytes', size, 'The bytes, as they are.');
    const extra = (4 - (size % 4)) % 4;
    if (extra && r.at + extra <= end) r.bytes('Padding', 'Padding', extra, 'Zeros, to fill the bytes out to a multiple of 4.');
    return { value: bytesLabel(size), readable: true };
}

/** ClipboardData: its size, what it is, and the data: the summary's thumbnail, as [MS-OSHARED] 2.3.3.1.2 has it. */
function clipboard(r: FieldReader, end: number, c: Context): Read {
    if (r.at + 8 > end) return cut(r, end, c);
    const size = r.u32('Size', 'cb', { note: 'How many bytes follow, not counting the padding at the end.', show: bytesLabel });
    if (r.at + size > end || size < 4) {
        c.problems.push(`${c.name}, in its ${c.where}: it says it’s ${bytesLabel(size)}, ${size < 4 ? 'too small for its own format' : 'past the set’s end'}.`);
        r.bytes('Cut short', undefined, end - r.at, 'The data runs past the set’s end.');
        return { value: 'Cut short', readable: false };
    }
    const stop = r.at + size;
    const tag = r.i32('Kind', 'cftag', {
        note: '-1 for a Windows clipboard format, -2 for a Mac one, -3 for a format ID, 0 for none, more for the length of a format’s name.',
        show: (v) => ({ [-1]: 'A Windows clipboard format', [-2]: 'A Mac clipboard format', [-3]: 'A format ID', 0: 'None' })[v] ?? `A format named in ${plural(v, 'character')}`,
    });
    let format = 0;
    // A Mac clipboard format is four letters, as Mac OS's types are: Office for the Mac writes "PICT", a QuickDraw picture (seen in real files).
    const letters = (v: number) => String.fromCharCode(v & 255, (v >>> 8) & 255, (v >>> 16) & 255, v >>> 24);
    if (tag === -1 && r.at + 4 <= stop) format = r.u32('Format', 'formatId', { note: 'Which clipboard format the data is in.', show: (v) => CLIPBOARD[v] ?? `Format ${n(v)}` });
    else if (tag === -2 && r.at + 4 <= stop)
        format = r.u32('Format', 'formatId', {
            note: 'Which Mac clipboard format the data is in: four letters.',
            show: (v) => (letters(v) === 'PICT' ? '“PICT”: a QuickDraw picture' : quoted(letters(v))),
        });
    else if (tag > 0 && r.at + tag <= stop) r.bytes('Format’s name', undefined, tag, 'The name of the clipboard format the data is in.');
    else if (tag === -3 && r.at + 16 <= stop) r.bytes('Format ID', undefined, 16, 'The format the data is in, as a GUID.');
    const from = r.at;
    const mac = tag === -2 ? letters(format) : '';
    let kind = mac === 'PICT' ? 'QuickDraw picture' : mac ? `“${mac}” data` : format ? (CLIPBOARD[format] ?? `format ${n(format)}`) : 'data';
    if (stop > r.at) {
        // A Windows metafile thumbnail starts with a METAFILEPICT: how to map it, its width and height, and a handle.
        if (tag === -1 && format === 3 && stop - r.at >= 8) {
            r.group(
                'Picture’s setup',
                'METAFILEPICT',
                () => {
                    r.i16('Mapping mode', 'mm', { note: 'How the metafile’s units map to the page: 8 is anisotropic, scaled to fit.' });
                    r.i16('Width', 'xExt', { note: 'Its width, in hundredths of a millimeter (or a suggested size, by the mapping mode).' });
                    r.i16('Height', 'yExt', { note: 'Its height, in the same units.' });
                    r.u16('Handle', 'hMF', { note: 'A handle the program used in memory: meaningless here.' });
                },
                'How the metafile after it is to be drawn ([MS-WMF] 2.2.2.9).'
            );
            kind = 'Windows metafile';
        }
        r.bytes('Data', 'cfDataBytes', stop - r.at, 'The picture’s data.');
        const ext = mac ? (mac === 'PICT' ? 'pict' : 'bin') : format === 0x333 ? 'jpg' : format === 14 ? 'emf' : format === 3 ? 'wmf' : format === 8 ? 'dib' : 'bin';
        const body = r.data.subarray(format === 3 ? from + 8 : from, stop);
        // A DIB is a bitmap without the file header a .bmp starts with: it's given one, to open as a picture.
        const bitmap = ext === 'dib' ? bitmapFile(body, 0, body.length) : null;
        if (c.pictures.length < 4)
            c.pictures.push(
                bitmap
                    ? { name: 'Thumbnail.bmp', label: 'Thumbnail.bmp', offset: from, size: bitmap.length, data: bitmap, format: 'bmp' }
                    : { name: `Thumbnail.${ext}`, label: `Thumbnail.${ext}`, offset: format === 3 ? from + 8 : from, size: body.length, data: body }
            );
    }
    const extra = (4 - (size % 4)) % 4;
    if (extra && r.at + extra <= end) r.bytes('Padding', 'padding', extra, 'Zeros, to fill the data out to a multiple of 4 bytes.');
    return { value: tag === 0 ? 'None' : `${kind[0].toUpperCase() + kind.slice(1)}, ${bytesLabel(stop - from)}`, readable: true };
}

/** The dictionary of a set's own property names: how many, then each ID, length and name. */
function readDictionary(r: FieldReader, end: number, codePage: number, out: Map<number, string>, budget: Budget): string {
    if (r.at + 4 > end) return 'Cut short';
    const count = r.u32('Names', 'NumEntries', { note: 'How many names follow.' });
    for (let i = 0; i < count && i < MOST && budget.open; i++) {
        if (r.at + 8 > end) break;
        const chars = r.u32At(r.at + 4);
        const bytes = codePage === 1200 ? chars * 2 : chars;
        if (r.at + 8 + bytes > end) break;
        const pid = r.u32At(r.at);
        const name = untilNul(decoder(codePage).decode(r.data.subarray(r.at + 8, r.at + 8 + bytes)));
        out.set(pid, name);
        r.group(
            quoted(name),
            `Entry ${i}`,
            () => {
                r.u32('Property', 'PropertyIdentifier', { note: 'The ID of the property it names.' });
                r.u32('Length', 'Length', { note: codePage === 1200 ? 'How many characters the name has, the ending 0 included.' : 'How many bytes the name takes, the ending 0 included.' });
                r.push(field('Name', r.at, bytes, name, 'The property’s name, ending in 0.', 'Name'));
                r.at += bytes;
                // UTF-16 names are padded to 4 bytes; others aren't.
                if (codePage === 1200 && bytes % 4 && r.at + 2 <= end) r.bytes('Padding', 'Padding', 2, 'Zeros, to fill the name out to a multiple of 4 bytes.');
                return `Property ${n(pid)}`;
            },
            'One property’s name, and its ID.'
        );
        budget.left -= 5;
    }
    return plural(out.size, 'name');
}

const capital = (s: string) => s[0].toUpperCase() + s.slice(1);

function setName(id: string): string {
    return id === SUMMARY ? 'summary information' : id === DOCUMENT ? 'document summary' : id === USER ? 'own properties (user-defined)' : `set ${id}`;
}
function setNote(id: string): string {
    if (id === SUMMARY) return 'The summary information: the document’s title, author, dates, program and counts (FMTID_SummaryInformation).';
    if (id === DOCUMENT) return 'The document summary: Office’s own properties, such as the company, the counts of slides and lines, and the document’s parts (FMTID_DocSummaryInformation).';
    if (id === USER) return 'Properties the document or its program defines itself, named in its dictionary (FMTID_UserDefinedProperties).';
    return 'A property set this app doesn’t know: its properties are read, but not named.';
}

/** A Windows code page's name, for the code page property. */
export function codePageName(codePage: number): string {
    const named: Record<number, string> = {
        1200: 'UTF-16',
        65001: 'UTF-8',
        1250: 'Windows Central European (1250)',
        1251: 'Windows Cyrillic (1251)',
        1252: 'Windows Western (1252)',
        1253: 'Windows Greek (1253)',
        1254: 'Windows Turkish (1254)',
        932: 'Japanese (932)',
        936: 'Simplified Chinese (936)',
        949: 'Korean (949)',
        950: 'Traditional Chinese (950)',
        437: 'DOS (437)',
        850: 'DOS Western (850)',
        10000: 'Macintosh Roman',
    };
    return named[codePage] ?? String(codePage);
}

/** Code pages whose names in the Encoding Standard aren't "windows-" and the number. */
const CODE_PAGE_LABELS: Record<number, string> = {
    1200: 'utf-16le',
    65001: 'utf-8',
    10000: 'macintosh',
    // The Mac's Japanese, traditional Chinese, Korean, simplified Chinese and Cyrillic, by the nearest the Encoding Standard has.
    10001: 'shift_jis',
    10002: 'big5',
    10003: 'euc-kr',
    10008: 'gbk',
    10007: 'x-mac-cyrillic',
    932: 'shift_jis',
    936: 'gbk',
    949: 'euc-kr',
    950: 'big5',
    20127: 'us-ascii',
    28591: 'latin1',
};

/** A decoder for a Windows code page, or for Western (1252) when the browser doesn't know it. */
export function decoder(codePage: number): TextDecoder {
    try {
        return new TextDecoder(CODE_PAGE_LABELS[codePage] ?? `windows-${codePage}`);
    } catch {
        return new TextDecoder('windows-1252');
    }
}

/** Text up to its first NUL. */
const untilNul = (text: string) => text.split('\0')[0];

/** An OLE date: days since 30 December 1899, the fraction the time of day. */
function oleDate(days: number): string {
    if (!Number.isFinite(days) || Math.abs(days) > 3e6) return 'Not a date';
    const ms = Date.UTC(1899, 11, 30) + Math.round(days * 86_400_000);
    return new Date(ms)
        .toISOString()
        .replace('T', ' ')
        .replace(/\.\d+Z$/, ' UTC');
}

/** 100 years in FILETIME's steps: no one edits a file that long. */
const CENTURY = 100 * 365.25 * 86400 * 1e7;

/**
 * A FILETIME holding a span of time, not a date: the summary's time spent editing. Tiberian Sun's and Red Alert 2's
 * saved games put the date there instead: anything over a century is shown as the date it is.
 */
function duration(low: number, high: number): string {
    const steps = high * 2 ** 32 + low;
    if (steps > CENTURY) return `${fileTime(low, high) ?? 'not a date'} (a date, where a length of time belongs)`;
    const minutes = Math.round(steps / 600_000_000);
    if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
    const hours = Math.floor(minutes / 60);
    return `${hours.toLocaleString('en-US')} hour${hours === 1 ? '' : 's'}, ${minutes % 60} minute${minutes % 60 === 1 ? '' : 's'}`;
}

/** A property set saved from a compound file: it has no signature of its own past 0xFFFE, so it's read this way when it comes from one. */
const parser: FormatParser = {
    parse(data) {
        const r = readPropertySets(data);
        const shown = r.properties.filter((p) => p.value);
        return {
            title: 'Document properties (OLE property set)',
            summary: shown.slice(0, 12).map((p) => [p.name, p.value] as [string, string]),
            fields: r.fields,
            entries: r.pictures.length ? r.pictures : undefined,
            preview: shown.length
                ? {
                      kind: 'table',
                      columns: [
                          { key: 'name', label: 'Property' },
                          { key: 'value', label: 'Value' },
                      ],
                      groups: [...new Set(shown.map((p) => p.group))],
                      rows: shown.map((p) => ({ group: p.group, cells: { name: p.name, value: p.value } })),
                  }
                : undefined,
            end: r.end,
            warnings: r.problems,
        };
    },
};

export default parser;
