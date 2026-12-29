import { bytesLabel, field, fileTime, guid } from '../../core/bytes';
import { type BitPart, FieldReader, glimpse, h, n, plural, quoted, type Shown, textOf } from '../../core/field-reader';
import type { Entry, Field } from '../../core/types';
import { sniffLnk } from '../lnk/sniff';
import { readPackage, RUNS } from '../rtf/ole1';
import { bitmapFile } from '../win-resources';
import { placeable } from '../metafile/inside';
import type { StreamLayout } from './msg';
import { CLIPBOARD } from './properties';

/**
 * The small streams OLE keeps beside an object embedded in a document or linked to one (and, for \x01CompObj, beside a
 * document's own), field by field, in the names of [MS-OLEDS]
 * (https://learn.microsoft.com/openspecs/windows_protocols/ms-oleds):
 *
 * - \x01CompObj (2.3.8): the names of what made it: for people, for the clipboard, and for the registry (its ProgID).
 * - \x01Ole (2.3.3): whether it's embedded or linked, and for a link, monikers: serialized COM objects that lead to what
 *   it's linked to (a file, a web address, a place in either).
 * - \x01Ole10Native (2.3.6): the data of a program from before OLE 2, as that program lays it out. Packager's (a file in an
 *   icon) isn't documented: read as Didier Stevens's rtfdump does (see rtf/ole1.ts), and the names in UTF-16 newer ones
 *   add after the file as Apache POI's Ole10Native does.
 * - \x02OlePres000 and on (2.3.4): the picture that stands in for the object, so it shows without its program.
 *
 * And three that are Word's, beside each object in its ObjectPool ([MS-DOC] 2.1.4,
 * https://learn.microsoft.com/openspecs/office_file_formats/ms-doc): \x03ObjInfo (how Word treats the object), \x03PRINT
 * and \x03EPRINT (a picture of it for printing).
 *
 * What's inside a moniker is in [MS-OSHARED] 2.3.7 (https://learn.microsoft.com/openspecs/office_file_formats/ms-oshared).
 * The values [MS-OLEDS] leaves to Windows (OLEUPDATE, DVASPECT, ADVF, TYMED) are the Windows SDK's enumerations.
 *
 * Worked out from files: \x01Ole10ItemName, which no specification has; that \x01CompObj's header, which [MS-OLEDS] says to
 * ignore, holds a byte order mark, a system's version as property sets do, and a class ID; that an embedded object's
 * "reserved" moniker names its place in its own document; that a file moniker can hold more after its Unicode path, a
 * Windows shortcut to the file among it (as in [MS-OLEDS]'s example, 3.2).
 */

/** Something an OLE stream holds, to be opened or saved by itself: where it is in the stream, and its bytes. */
export interface OleFile extends Pick<Entry, 'name' | 'format'> {
    at: number;
    data: Uint8Array;
    /** Whether the name is the file's own, not one made up here. */
    named?: boolean;
}

export interface OleStream {
    layout: StreamLayout;
    files: OleFile[];
    /** What's wrong or worth knowing, in words. */
    problems: string[];
    /** The object's kind, as \x01CompObj says it for people. */
    kind?: string;
    /** What a linked object leads to. */
    link?: string;
}

const NAME = /^\[(?:1\](?:CompObj|Ole|Ole10Native|Ole10ItemName)|2\]OlePres\d{3}|3\](?:ObjInfo|E?PRINT))$/;
/** Whether a stream (its name as shown, control characters in brackets) is one of these. */
export const isOleStream = (name: string) => NAME.test(name);

/** Classes of objects, by ID: what they're for. The names are the ones their own \x01CompObj streams give. */
const OBJECT_CLASSES: Record<string, string> = {
    '{00000000-0000-0000-0000-000000000000}': 'None',
    '{00000300-0000-0000-C000-000000000046}': 'A link (StdOleLink)',
    '{0002CE02-0000-0000-C000-000000000046}': 'Microsoft Equation 3.0',
    '{0003000A-0000-0000-C000-000000000046}': 'Paintbrush Picture',
    '{0003000C-0000-0000-C000-000000000046}': 'OLE Package',
    '{F20DA720-C02F-11CE-927B-0800095AE340}': 'OLE Package',
    '{0003001B-0000-0000-C000-000000000046}': 'CorelDRAW! Graphic',
    '{00030006-0000-0000-C000-000000000046}': 'Microsoft Graph',
    '{00020900-0000-0000-C000-000000000046}': 'Microsoft Word 6.0 Document',
    '{00020901-0000-0000-C000-000000000046}': 'Microsoft Word Picture',
    '{00020906-0000-0000-C000-000000000046}': 'Microsoft Word 97-2003 Document',
    '{00020820-0000-0000-C000-000000000046}': 'Microsoft Excel 97-2003 Worksheet',
    '{64818D10-4F9B-11CF-86EA-00AA00B929E8}': 'Microsoft PowerPoint 97-2003 Presentation',
};
const PACKAGE_CLASSES = ['{0003000C-0000-0000-C000-000000000046}', '{F20DA720-C02F-11CE-927B-0800095AE340}'];
const named = (id: string, names: Record<string, string>) => (names[id] ? `${names[id]}${names[id] === 'None' ? '' : ` ${id}`}` : id);

const FILE = '{00000303-0000-0000-C000-000000000046}';
const ITEM = '{00000304-0000-0000-C000-000000000046}';
const ANTI = '{00000305-0000-0000-C000-000000000046}';
const COMPOSITE = '{00000309-0000-0000-C000-000000000046}';
const URL = '{79EAC9E0-BAF9-11CE-8C82-00AA004BA90B}';
const MONIKERS: Record<string, string> = {
    [FILE]: 'File moniker',
    [ITEM]: 'Item moniker',
    [ANTI]: 'Anti-moniker',
    [COMPOSITE]: 'Composite moniker',
    [URL]: 'URL moniker',
};
/** Monikers that run a script or start an object when they're followed, which exploits have used (CVE-2017-8570, CVE-2017-8759). */
const RUNNING_MONIKERS: Record<string, string> = {
    '{06290BD3-48AA-11D2-8432-006008C3FBFC}': 'Script moniker',
    '{ECABAFC6-7F19-11D2-978E-0000F8757E2A}': '“New” moniker',
    '{ECABB0C7-7F19-11D2-978E-0000F8757E2A}': 'SOAP moniker',
};
/** Composite monikers inside each other are followed this deep, and this many monikers are read in one stream. */
const MOST_NESTED = 8;
const MOST_MONIKERS = 200;

const utf16 = new TextDecoder('utf-16le');
const untilNul = (s: string) => s.replace(/\0.*$/s, '');

/** Thrown where a stream ends in the middle of something; caught by whatever's reading the whole stream. */
class CutOff extends Error {}

/** Reads a stream's fields, and stops where it ends. */
class OleReader extends FieldReader {
    problems: string[] = [];
    files: OleFile[] = [];
    monikers = 0;
    /** A moniker of an unknown class was met: it doesn't say where it ends, so what's after it can't be read. */
    lost = false;

    constructor(
        data: Uint8Array,
        at = 0,
        /** Where what's being read ends. */
        public end = data.length,
        /** 8-bit text, in the document's code page. */
        readonly ansi: (bytes: Uint8Array) => string = textOf
    ) {
        super(data, at);
    }

    get room(): number {
        return Math.max(0, this.end - this.at);
    }
    need(size: number, what: string): void {
        if (this.room < size) throw new CutOff(what);
    }
    override u16(name: string, term: string | undefined, shown?: Shown): number {
        this.need(2, name);
        return super.u16(name, term, shown);
    }
    override u32(name: string, term: string | undefined, shown?: Shown): number {
        this.need(4, name);
        return super.u32(name, term, shown);
    }
    override pick(name: string, term: string | undefined, size: 1 | 2 | 4, words: Record<number, string>, note?: string): number {
        this.need(size, name);
        return super.pick(name, term, size, words, note);
    }
    override bits(name: string, term: string | undefined, size: 1 | 2 | 4, parts: BitPart[], note?: string, says?: (v: number) => string): number {
        this.need(size, name);
        return super.bits(name, term, size, parts, note, says);
    }
    override bytes(name: string, term: string | undefined, size: number, note?: string): void {
        this.need(size, name);
        super.bytes(name, term, size, note);
    }
    /** As FieldReader's, keeping what was read of a group the stream ends in. */
    override group(name: string, term: string | undefined, read: () => string | number | void, note?: string): Field | null {
        let cut: CutOff | null = null;
        const f = super.group(
            name,
            term,
            () => {
                try {
                    return read();
                } catch (e) {
                    if (!(e instanceof CutOff)) throw e;
                    cut = e;
                    return 'Cut off';
                }
            },
            note
        );
        if (f && !f.length) this.fields.pop();
        if (cut) throw cut;
        return f;
    }

    /** Text of `size` bytes, up to its first 0. */
    text(name: string, term: string | undefined, size: number, note: string, wide = false): string {
        this.need(size, name);
        const bytes = this.data.subarray(this.at, this.at + size);
        const text = untilNul(wide ? utf16.decode(bytes) : this.ansi(bytes));
        if (size) this.push(field(name, this.at, size, glimpse(text, 300) || '(empty)', note, term, text.slice(0, 1000)));
        this.at += size;
        return text;
    }
    /** Text ending in a 0, which has to be there. */
    ending(name: string, note: string): string {
        const z = this.data.subarray(this.at, this.end).indexOf(0);
        if (z < 0) throw new CutOff(name);
        return this.text(name, undefined, z + 1, note);
    }
    classId(name: string, term: string, names: Record<string, string>, note: string): string {
        this.need(16, name);
        const id = guid(this.data, this.at);
        this.push(field(name, this.at, 16, named(id, names), note, term, id));
        this.at += 16;
        return id;
    }
    time(name: string, term: string, note: string): void {
        this.need(8, name);
        const low = this.u32At(this.at);
        const high = this.u32At(this.at + 4);
        this.push(
            field(
                name,
                this.at,
                8,
                fileTime(low, high) ?? (low || high ? 'Not a date' : 'Not set'),
                `${note} In 100-nanosecond steps from 1601.`,
                term,
                `0x${h(high, 8).slice(2)}${h(low, 8).slice(2)}`
            )
        );
        this.at += 8;
    }
    /** What's left, up to `end`. */
    rest(name: string, term: string | undefined, note: string): void {
        if (this.room) this.bytes(name, term, this.room, note);
    }
}

/**
 * One of the streams, explained. `name` is as shown ("[1]Ole"); `classId` is the class its storage has in the directory;
 * `ansi` reads text in the document's code page. Null when it's empty.
 */
export function readOleStream(name: string, data: Uint8Array, classId = '', ansi: (bytes: Uint8Array) => string = textOf): OleStream | null {
    if (!data.length || !isOleStream(name)) return null;
    const r = new OleReader(data, 0, data.length, ansi);
    const kind = name.slice(3);
    const read = READERS[kind.startsWith('OlePres') ? 'OlePres' : kind];
    const out: OleStream = { layout: { ...read.about, term: `\\00${name[1]}${kind}`, fields: r.fields }, files: r.files, problems: r.problems };
    try {
        read.read(r, out, classId);
        if (r.room) r.rest('After its end', undefined, 'Bytes after everything the stream is meant to have. Programs don’t read them.');
    } catch (e) {
        if (!(e instanceof CutOff)) throw e;
        r.problems.push(`It ends early: where ${quoted(e.message)} should be, ${r.room ? `there ${r.room === 1 ? 'is' : 'are'} only ${bytesLabel(r.room)}` : 'there’s nothing'}.`);
        r.end = data.length;
        r.rest('The rest', undefined, 'What’s left of the stream, too short for what should be here.');
    }
    return out;
}

const READERS: Record<string, { about: Pick<StreamLayout, 'name' | 'note'>; read: (r: OleReader, out: OleStream, classId: string) => void }> = {
    CompObj: {
        about: { name: 'What made it', note: 'Says what kind of document or object this is, so a program without the one that made it can still name it.' },
        read: compObj,
    },
    Ole: {
        about: { name: 'Embedded or linked', note: 'Says whether the object is kept here or only linked to, and for a link, where it leads.' },
        read: ole,
    },
    Ole10Native: {
        about: { name: 'Object’s own data', note: 'The object’s data as its program saved it. Objects of programs from before OLE 2 (1993) are kept this way, and files packaged in an icon.' },
        read: native,
    },
    Ole10ItemName: {
        about: { name: 'Object’s name in its program', note: 'What the program that made the object calls this part of its document, from before OLE 2.' },
        read: (r, out) => {
            const size = r.u32('Length', undefined, { note: 'How many bytes the name takes, the 0 at its end included.', show: bytesLabel });
            const item = r.text('Name', undefined, size, 'The name. Paintbrush gives the part of the picture that was copied: left, top, right and bottom, in pixels.');
            out.layout.value = item ? quoted(glimpse(item)) : 'No name';
        },
    },
    OlePres: {
        about: { name: 'Object’s picture', note: 'The picture shown for the object, so it can be seen without starting its program, or having it.' },
        read: presentation,
    },
    ObjInfo: {
        about: { name: 'How Word treats the object', note: 'What Word notes about an object in a document: whether it’s a link, an icon or a control, and what kind of picture stands for it.' },
        read: objInfo,
    },
    PRINT: {
        about: { name: 'Object’s picture for printing', note: 'A Windows metafile to print the object with, when that isn’t the picture shown on screen.' },
        read: (r) => {
            r.group('Picture’s header', 'MFPF', () => {
                r.pick('Kind', 'mm', 2, { 0x64: 'Shape', 0x66: 'Shape file', 8: 'Metafile of any size' }, 'What kind of picture it is.');
                r.u16('Width', 'xExt', { note: 'Not used.' });
                r.u16('Height', 'yExt', { note: 'Not used.' });
                r.u16('Handle', 'swHMF', { note: 'Room for Windows’ handle to the picture while it’s in memory. Not used in a file.' });
            });
            picture(r, 'Metafile', 'Metafile', 3, r.room);
        },
    },
    EPRINT: {
        about: { name: 'Object’s picture for printing', note: 'An enhanced metafile to print the object with, when that isn’t the picture shown on screen.' },
        read: (r) => picture(r, 'Metafile', 'Metafile', 14, r.room),
    },
};

/** A string after its length in bytes: [MS-OLEDS] 2.1.4 and 2.1.5. */
function counted(r: OleReader, name: string, term: string, note: string, wide = false): string {
    let text = '';
    r.group(
        name,
        term,
        () => {
            const size = r.u32('Length', 'Length', { note: 'How many bytes it takes, the 0 at its end included. 0 when there’s no text.', show: bytesLabel });
            text = r.text('Characters', 'String', size, `The text, in ${wide ? 'UTF-16' : 'the code page of the computer that wrote it'}, ending in 0.`, wide);
            return text ? quoted(glimpse(text)) : 'None';
        },
        note
    );
    return text;
}

/** A clipboard format: a number Windows or the Mac knows, or a name a program registered ([MS-OLEDS] 2.3.1 and 2.3.2). */
function clipboard(r: OleReader, name: string, term: string, note: string, wide = false): number | string {
    let format: number | string = 0;
    r.group(
        name,
        term,
        () => {
            const marker = r.u32('Marker or length', 'MarkerOrLength', {
                note: 'What follows: nothing (0), a format’s number (0xFFFFFFFF, or 0xFFFFFFFE for the Mac’s), or else a name taking this many bytes, the 0 at its end included.',
                show: (v) => (v === 0 ? 'Nothing follows' : v === 0xffffffff ? 'A Windows format number' : v === 0xfffffffe ? 'A Mac format' : bytesLabel(v)),
            });
            if (!marker) return 'None';
            const at = 'FormatOrAnsiString'.replace('Ansi', wide ? 'Unicode' : 'Ansi');
            if (marker === 0xffffffff) {
                format = r.u32('Format', at, { note: 'The number of one of Windows’ own clipboard formats.', show: (v) => CLIPBOARD[v] ?? `Format ${n(v)}` });
                return CLIPBOARD[format] ?? `Format ${n(format)}`;
            }
            if (marker === 0xfffffffe) {
                r.need(4, 'Format');
                format = textOf(r.data.subarray(r.at, r.at + 4));
                r.push(field('Format', r.at, 4, quoted(format), 'The Mac’s name for the format, four letters.', at, format));
                r.at += 4;
                return `${quoted(format)} (Mac)`;
            }
            format = r.text('Name', at, marker, 'The name the program registered its format under.', wide);
            return format ? quoted(glimpse(format)) : 'None';
        },
        note
    );
    return format;
}

/** \x01CompObj: CompObjStream. */
function compObj(r: OleReader, out: OleStream): void {
    r.group(
        'Header',
        'Header (CompObjHeader)',
        () => {
            r.u32('Start', 'Reserved1', { note: 'A version (1), then the byte order mark 0xFFFE. Programs ignore it.', hex: true });
            r.u32('Written on', 'Version', {
                note: 'The system it was written on, as property sets give it: a version, then the kind of system. Programs ignore it. Windows writes 3.10 whatever version it is.',
                show: (v) => `${['Windows', 'Mac OS', 'Windows (32-bit)'][v >>> 16] ?? `System ${v >>> 16}`} ${v & 0xff}.${String((v >>> 8) & 0xff).padStart(2, '0')}`,
            });
            r.bytes('Unused', 'Reserved2', 4, 'Always FF FF FF FF.');
            return named(
                r.classId(
                    'Class ID',
                    'Reserved2',
                    OBJECT_CLASSES,
                    'The ID of the program’s class in the Windows registry. The storage’s own entry in the directory has it too, and that’s the one Windows goes by.'
                ),
                OBJECT_CLASSES
            );
        },
        'Ignored when it’s read, but it holds the class ID of what made this.'
    );
    let kind = counted(r, 'Kind', 'AnsiUserType', 'What it is, for people: Paste Special and the like show it.');
    // PowerPoint 97 ends the stream with three zeros here: every string empty, and no Unicode ones.
    clipboard(r, 'Clipboard format', 'AnsiClipboardFormat', 'The format its data has on the clipboard.');
    let program = '';
    if (r.room) program = counted(r, 'Program ID', 'Reserved1', 'The class’s name in the Windows registry (its ProgID), by which the program for it is found.');
    if (r.room >= 4) {
        const marker = r.u32('Unicode marker', 'UnicodeMarker', { note: '0x71B239F4 when the same three follow in Unicode. With anything else, nothing after this is read.', hex: true });
        if (marker === 0x71b239f4) {
            kind = counted(r, 'Kind in Unicode', 'UnicodeUserType', 'The same as Kind, for text the code page doesn’t have.', true) || kind;
            clipboard(r, 'Clipboard format in Unicode', 'UnicodeClipboardFormat', 'The same as Clipboard format.', true);
            counted(r, 'Program ID in Unicode', 'Reserved2', 'The same as Program ID.', true);
        }
    }
    out.kind = kind || program || undefined;
    out.layout.value = kind || program ? glimpse(kind || program) : 'Unnamed';
}

/** \x01Ole: OLEStream. */
function ole(r: OleReader, out: OleStream): void {
    const version = r.u32('Version', 'Version', { note: 'Always 0x02000001. Windows doesn’t read the stream with any other.', hex: true });
    if (version !== 0x02000001) r.problems.push(`Its version is ${h(version, 8)}, not 0x02000001: Windows doesn’t read it.`);
    const flags = r.bits(
        'Flags',
        'Flags',
        4,
        [
            [0, 1, 'Linked', '0x00000001', 'The object’s data is elsewhere, and this leads to it. When it isn’t set, the data is embedded here.', { 0: 'No, embedded', 1: 'Yes' }],
            [12, 1, 'Can be cached', '0x00001000', 'A hint that a program may keep the object’s storage in memory.'],
        ],
        'Whether the object is embedded or linked.',
        (v) => (v & 1 ? 'Linked' : 'Embedded')
    );
    const linked = !!(flags & 1);
    out.layout.value = linked ? 'Linked' : 'Embedded';
    r.pick('Updated', 'LinkUpdateOption', 4, { 0: 'Not set', 1: 'Always', 3: 'When asked' }, 'For a link: when the picture of it here is brought up to date with what it leads to.');
    const reserved = r.u32('Reserved', 'Reserved1', { note: 'Always 0. Windows doesn’t read the stream with anything else.' });
    if (reserved) r.problems.push(`Its reserved field is ${h(reserved, 8)}, not 0: Windows doesn’t read it.`);
    // The spec's example of an embedded object (3.1) ends here, 4 bytes sooner than files do.
    if (!linked && !r.room) return;
    sizedMoniker(r, 'Name in its document', 'ReservedMonikerStream', 'Where this object is in the document it’s in: the sheet and the object’s name, in Excel’s files. Programs ignore it.');
    if (!linked) return;

    const relative = sizedMoniker(r, 'Leads to, from here', 'RelativeSourceMonikerStream', 'What it’s linked to, by a path from this document. Tried first, so both files can be moved together.');
    const absolute = sizedMoniker(r, 'Leads to', 'AbsoluteSourceMonikerStream', 'What it’s linked to, by its full path or address.');
    const link = absolute || relative;
    if (link) {
        out.link = link;
        out.layout.value = `Linked to ${glimpse(link)}`;
        // A scheme has at least two letters; one is a drive.
        const web = [absolute, relative].find((x) => /^[a-z][a-z0-9+.-]+:/i.test(x));
        const server = [absolute, relative].find((x) => /^\\\\/.test(x));
        if (web)
            r.problems.push(
                `Its object is a link to ${glimpse(web, 300)}, which the program that opens the document can fetch and show, or run: CVE-2017-0199 used such a link to run a script (an HTA file) from a web server.`
            );
        else if (server)
            r.problems.push(
                `Its object is a link to ${glimpse(server, 300)}, on another computer: following it tells that computer the document was opened, and sends it the reader’s Windows sign-in.`
            );
    }
    // Exploits' streams often stop once the moniker is given, or have junk after it: Word has followed it by then.
    if (!r.room) return;
    const indicator = r.u32('Class ID marker', 'ClsidIndicator', { note: 'Always −1 (0xFFFFFFFF). Windows doesn’t read the stream with anything else.', hex: true });
    if (indicator !== 0xffffffff) r.problems.push(`The marker before the class ID it leads to is ${h(indicator, 8)}, not 0xFFFFFFFF: Windows doesn’t read past it.`);
    r.classId('Class ID', 'Clsid', OBJECT_CLASSES, 'The class of what it’s linked to, which says what program opens it.');
    counted(r, 'Shown name', 'ReservedDisplayName', 'A name for what it’s linked to. Programs ignore it.', true);
    r.u32('Reserved', 'Reserved2', { note: 'Ignored: usually 0xFFFFFFFF.', hex: true });
    r.time('Link updated', 'LocalUpdateTime', 'When the picture here was last brought up to date.');
    r.time('Link checked', 'LocalCheckUpdateTime', 'When it was last checked whether what it leads to had changed.');
    r.time('Source changed', 'RemoteUpdateTime', 'When what it leads to was last changed.');
}

/** A size, and when it isn't 0 a MONIKERSTREAM ([MS-OLEDS] 2.3.3.1) of that size, the size's own 4 bytes counted. */
function sizedMoniker(r: OleReader, name: string, term: string, note: string): string {
    const size = r.u32(`${name}: size`, `${term}Size`, {
        note: 'How many bytes the next part takes, with these 4. 0 when it isn’t there.',
        show: (v) => (v ? bytesLabel(v) : 'Not there'),
    });
    if (!size) return '';
    r.need(size - 4, name);
    if (size < 20) {
        r.problems.push(`“${name}” takes ${bytesLabel(size)}, too few for a moniker.`);
        r.bytes(name, term, Math.max(0, size - 4), note);
        return '';
    }
    let leads = '';
    const whole = r.end;
    r.lost = false;
    r.end = r.at + size - 4;
    r.group(
        name,
        term,
        () => {
            try {
                // An item by itself starts with the separator that would join it to what it's in.
                leads = moniker(r, 0, term).replace(/^!/, '');
            } catch (e) {
                if (!(e instanceof CutOff)) throw e;
                r.problems.push(`“${name}” ends before its “${e.message}” does.`);
            }
            r.rest('The rest', 'StreamData', 'Bytes after the moniker, inside the size given for it. Programs don’t read them.');
            return leads ? glimpse(leads, 200) : 'Unknown';
        },
        note
    );
    r.end = whole;
    return leads;
}

/** A moniker: its class ID, then what an object of that class saved. What it leads to, in words. */
function moniker(r: OleReader, depth: number, where: string): string {
    const id = r.classId(
        'Kind of moniker',
        depth ? 'monikerClsid' : 'Clsid',
        { ...MONIKERS, ...RUNNING_MONIKERS },
        'The class of what follows. A moniker is a COM object that can find another: a file, a page, or a part of one.'
    );
    r.monikers++;
    if (RUNNING_MONIKERS[id])
        r.problems.push(`It has a ${RUNNING_MONIKERS[id].toLowerCase()} (class ID ${id}), which runs code when the link is followed: exploit documents have used it (CVE-2017-8570, CVE-2017-8759).`);
    if (id === URL) return urlMoniker(r);
    if (id === FILE) return fileMoniker(r, where);
    if (id === ANTI) {
        const count = r.u32('Steps back', 'count', { note: 'How many of the monikers before it this one cancels.' });
        return '..\\'.repeat(Math.min(count, 8));
    }
    if (id === ITEM) {
        const part = (name: string, term: string, note: string) => {
            const size = r.u32(`${name}’s size`, `${term}Length`, { note: 'How many bytes it takes, in both forms, the 0 at the end included.', show: bytesLabel });
            r.need(size, name);
            const to = r.at + size;
            const z = r.data.subarray(r.at, to).indexOf(0);
            const text = r.text(name, `${term}Ansi`, z < 0 ? size : z + 1, note);
            return r.at < to ? r.text(`${name} in Unicode`, `${term}Unicode`, to - r.at, 'The same, for text the code page doesn’t have.', true) : text;
        };
        const separator = part('Separator', 'delimiter', 'What goes between this name and the one before it.');
        return separator + part('Item', 'item', 'The part it leads to: a range of cells, a bookmark, an object’s name.');
    }
    if (id === COMPOSITE && depth < MOST_NESTED) {
        const count = r.u32('Monikers', 'cMonikers', { note: 'How many follow. Each is followed from where the one before it leads.' });
        let leads = '';
        for (let i = 0; i < count && r.room >= 16 && !r.lost && r.monikers < MOST_MONIKERS; i++) {
            r.group(`Moniker ${n(i + 1)}`, `monikerArray[${i}]`, () => {
                const own = moniker(r, depth + 1, where);
                leads += own;
                return own ? glimpse(own) : 'Unknown';
            });
        }
        return leads;
    }
    r.lost = true;
    r.rest('Moniker’s data', 'StreamData', 'What the moniker saved, in a layout of its own class’s.');
    return '';
}

/** A URL moniker ([MS-OSHARED] 2.3.7.6). */
function urlMoniker(r: OleReader): string {
    const size = r.u32('Address’s size', 'length', { note: 'How many bytes follow: the address, and the 24 after it when they’re there.', show: bytesLabel });
    r.need(size, 'Address');
    const to = r.at + size;
    let z = r.at;
    while (z + 2 <= to && r.u16At(z)) z += 2;
    const address = r.text('Address', 'url', Math.min(z + 2, to) - r.at, 'The web address it leads to, in UTF-16, ending in 0.', true);
    if (to - r.at === 24) {
        r.classId('Layout’s ID', 'serialGUID', {}, 'Says that a version and flags follow: always {F4815879-1D3B-487F-AF2C-825DC4852763}.');
        r.u32('Version', 'serialVersion', { note: 'Always 0.' });
        r.bits('How the address is read', 'uriFlags (URICreateFlags)', 4, URI_FLAGS, 'What Windows does with the address when it takes it apart.');
    } else if (r.at < to) r.bytes('More', undefined, to - r.at, 'Bytes after the address that aren’t the 24 that can follow it.');
    return address;
}

const URI_FLAGS: BitPart[] = [
    [0, 1, 'Can be relative', 'createAllowRelative', 'It doesn’t have to say its scheme (http:).'],
    [1, 1, 'Any scheme', 'createAllowImplicitWildcardScheme', 'With no scheme, any will do.'],
    [2, 1, 'Paths are files', 'createAllowImplicitFileScheme', 'A drive letter or a \\\\server path is taken as file:.'],
    [3, 1, 'No fragment after a query', 'createNoFrag', 'A # after a ? isn’t taken as a place in the page.'],
    [4, 1, 'Kept as written', 'createNoCanonicalize', 'It isn’t put in standard form.'],
    [5, 1, 'Put in standard form', 'createCanonicalize', 'The scheme and server are made lower case, and so on.'],
    [6, 1, 'DOS paths', 'createFileUseDosPath', 'File addresses are kept as DOS paths.'],
    [7, 1, 'Decode the query', 'createDecodeExtraInfo', 'Percent codes in the query and fragment are decoded.'],
    [8, 1, 'Don’t decode the query', 'createNoDecodeExtraInfo', 'Percent codes in the query and fragment are left.'],
    [9, 1, 'Take unknown schemes apart', 'createCrackUnknownSchemes', 'An address with an unknown scheme still has a server and a path.'],
    [10, 1, 'Leave unknown schemes whole', 'createNoCrackUnknownSchemes', 'An address with an unknown scheme is one string.'],
    [11, 1, 'Clean it up', 'createPreProcessHtmlUri', 'Control characters and spaces are taken out.'],
    [12, 1, 'Don’t clean it up', 'createNoPreProcessHtmlUri', 'Control characters and spaces are left.'],
    [13, 1, 'Use Internet Explorer’s settings', 'createIESettings', 'The registry says how addresses are read.'],
    [14, 1, 'Ignore Internet Explorer’s settings', 'createNoIESettings', 'The registry isn’t used.'],
    [15, 1, 'Leave forbidden characters', 'createNoEncodeForbiddenCharacters', 'Characters an address can’t have aren’t percent-encoded.'],
];

/** A file moniker ([MS-OSHARED] 2.3.7.8). */
function fileMoniker(r: OleReader, where: string): string {
    const up = r.u16('Steps up', 'cAnti', {
        note: 'How many steps up the path starts with. The first leaves this document for its folder, and each other goes to the folder above. 0 for a full path.',
    });
    const size = r.u32('Path’s size', 'ansiLength', { note: 'How many bytes the path takes, the 0 at its end included.', show: bytesLabel });
    let path = r.text('Path', 'ansiPath', size, 'The file it leads to, in the code page of the computer that wrote it.');
    r.u16('Server’s part', 'endServer', {
        note: 'For a path on another computer (\\\\server\\share), how many characters of it name the server and share. 0xFFFF for any other.',
        show: (v) => (v === 0xffff ? 'None' : plural(v, 'character')),
    });
    const version = r.u16('Version', 'versionNumber', { note: 'Always 0xDEAD.', hex: true });
    if (version !== 0xdead) r.problems.push(`A file moniker’s version is ${h(version, 4)}, not 0xDEAD.`);
    r.bytes('Reserved', 'reserved1', 16, 'Zeros.');
    r.bytes('Reserved', 'reserved2', 4, 'Zeros.');
    const more = r.u32('Size of what follows', 'cbUnicodePathSize', {
        note: 'How many bytes more there are. 0 when the path above says it all.',
        show: (v) => (v ? bytesLabel(v) : 'Nothing follows'),
    });
    r.need(more, 'Path in Unicode');
    const to = r.at + more;
    for (let i = 0; to - r.at >= 6 && i < 20; i++) {
        const length = r.u32At(r.at);
        const key = r.u16At(r.at + 4);
        // Only the path is in the spec; its fields are a size, a key and the path, and what follows it is laid out the same.
        if (key === 3) {
            r.u32('Unicode path’s size', 'cbUnicodePathBytes', { note: 'How many bytes the path takes in UTF-16.', show: bytesLabel });
            r.u16('Key', 'usKeyValue', { note: 'Always 3, for the path.' });
            path = r.text('Path in Unicode', 'unicodePath', length, 'The file it leads to, in UTF-16.', true);
        } else {
            r.u32('Extra’s size', undefined, { note: 'How many bytes the next part takes.', show: bytesLabel });
            r.u16('Key', undefined, { note: 'What the next part is: 5 for a Windows shortcut to the file.' });
            r.need(length, 'Extra');
            const bytes = r.data.subarray(r.at, r.at + length);
            const shortcut = sniffLnk(bytes);
            if (shortcut) r.files.push({ name: `${where === 'RelativeSourceMonikerStream' ? 'relative ' : ''}shortcut.lnk`, format: 'lnk', at: r.at, data: bytes.slice() });
            r.bytes(
                shortcut ? 'Shortcut' : 'Extra',
                undefined,
                length,
                shortcut ? 'A Windows shortcut (.lnk) to the same file, which finds it even after it’s moved. It’s under Contents.' : 'Something more about the file.'
            );
        }
    }
    if (r.at < to) r.bytes('More', undefined, to - r.at, 'Bytes after the path, inside the size given for them.');
    return '..\\'.repeat(Math.min(up, 8)) + path;
}

/** What some bytes start like: what to call them, and an extension. */
function kindOf(d: Uint8Array): [words: string, ext: string] {
    const start = textOf(d.subarray(0, 44));
    if (start.startsWith('BM') && d.length >= 54) return ['A Windows bitmap', 'bmp'];
    if (start.startsWith('RIFF')) {
        const form = start.slice(8, 12);
        return form.startsWith('CDR') ? ['A CorelDRAW drawing', 'cdr'] : form === 'WAVE' ? ['A WAV sound', 'wav'] : form === 'AVI ' ? ['An AVI video', 'avi'] : [`RIFF data (${quoted(form)})`, 'bin'];
    }
    if (start.startsWith('MThd')) return ['A MIDI song', 'mid'];
    if (start.startsWith('MZ')) return ['A program', 'exe'];
    if (start.startsWith('%PDF')) return ['A PDF document', 'pdf'];
    if (start.startsWith('PK\x03\x04')) return ['A ZIP archive', 'zip'];
    if (start.startsWith('\x01\0\0\0') && start.slice(40, 44) === ' EMF') return ['An enhanced metafile', 'emf'];
    // A metafile's header: its kind (1 or 2), its size in words (9), and a version (0x0100 or 0x0300).
    if ((d[0] === 1 || d[0] === 2) && d[1] === 0 && d[2] === 9 && d[3] === 0 && d[4] === 0 && (d[5] === 1 || d[5] === 3)) return ['A Windows metafile', 'wmf'];
    return ['', 'bin'];
}

/** \x01Ole10Native: OLENativeStream. */
function native(r: OleReader, out: OleStream, classId: string): void {
    const said = r.u32('Data’s size', 'NativeDataSize', { note: 'How many bytes the data takes.', show: bytesLabel });
    if (said > r.room) r.problems.push(`It says its data takes ${bytesLabel(said)}, but only ${bytesLabel(r.room)} follow.`);
    const size = Math.min(said, r.room);
    if (!size) {
        out.layout.value = 'Empty';
        return;
    }
    const from = r.at;
    const data = r.data.subarray(from, from + size);
    const packager = PACKAGE_CLASSES.includes(classId);
    const pkg = packager || r.u16At(from) === 2 ? readPackage(data) : null;
    if (pkg && (packager || pkg.label || pkg.path)) {
        const name = pkg.label || pkg.path.split(/[\\/]/).pop() || 'package';
        r.end = from + size;
        r.group(
            'Packaged file',
            'NativeData',
            () => {
                r.u16('Start', undefined, { note: 'Always 2.' });
                r.ending('Label', 'What’s written under the icon, usually the file’s name. It’s only text: it needn’t match what opening the icon runs.');
                r.ending('Path it came from', 'Where the file was when it was packaged, which can name the person whose computer it was.');
                r.u16('Reserved', undefined, { note: 'Always 0.' });
                r.pick('Kind', undefined, 2, { 1: 'A link', 3: 'A file' }, 'What’s packaged: 3 when the file itself is here.');
                // Files give this string's length, its 0 counted; it's read to its 0, as rtfdump does, which can't be led astray by a wrong one.
                r.u32('Temporary path’s size', undefined, { note: 'How many bytes the next path takes, the 0 at its end included.', show: bytesLabel });
                r.ending('Temporary path', 'Where Windows puts the file to open it, by the settings of whoever packaged it.');
                r.u32('File’s size', undefined, { note: 'How many bytes the file has.', show: bytesLabel });
                r.bytes('File', undefined, pkg.data.length, 'The file itself, as it was. It’s under Contents.');
                for (const [what, note] of [
                    ['Temporary path in Unicode', 'The temporary path again, in UTF-16.'],
                    ['Label in Unicode', 'The label again, in UTF-16.'],
                    ['Path it came from in Unicode', 'The path it came from again, in UTF-16.'],
                ]) {
                    // Older ones have no names in Unicode, only two zeros or nothing.
                    if (r.room < 4 || r.u32At(r.at) * 2 > r.room - 4) break;
                    const chars = r.u32(`${what}: length`, undefined, { note: 'How many characters it has. No 0 ends it.' });
                    r.text(what, undefined, chars * 2, note, true);
                }
                r.rest('End', undefined, 'Usually two zeros.');
                return `${quoted(glimpse(name))}, ${bytesLabel(pkg.data.length)}`;
            },
            'A file in an icon, as Windows’ Object Packager lays it out (which Microsoft hasn’t documented): opening the icon opens the file.'
        );
        r.end = r.data.length;
        r.files.push({ name, named: true, at: from + pkg.at, data: pkg.data.slice() });
        out.layout.value = `A packaged file, ${quoted(glimpse(name))}`;
        const runs = [pkg.label, pkg.path, pkg.tempPath].find((x) => RUNS.test(x));
        if (runs)
            r.problems.push(
                `It’s a packaged file, ${quoted(glimpse(name))} (from ${pkg.path ? glimpse(pkg.path, 200) : 'no path'}), which Windows runs${runs === pkg.label ? '' : ` as ${quoted(glimpse(runs, 200))}`} when its icon in the document is opened. It’s under Contents.`
            );
        return;
    }
    if (packager) r.problems.push('Its object is a packaged file, but its data isn’t laid out as one.');
    const [words, ext] = kindOf(data);
    r.push(field('Data', from, size, words || bytesLabel(size), 'The object as its program saved it, in a layout of that program’s own. It’s under Contents.', 'NativeData'));
    r.at += size;
    r.files.push({ name: `object.${ext}`, at: from, data: data.slice() });
    out.layout.value = words || bytesLabel(size);
}

/** The bytes of a picture in clipboard format `format`, as a field, and as a file. */
function picture(r: OleReader, name: string, term: string, format: number | string, size: number, shown?: [width: number, height: number]): string {
    const data = r.data.subarray(r.at, r.at + size);
    const bmp = format === 8 ? bitmapFile(data, 0, data.length) : null;
    const [words, ext] = bmp ? ['A Windows bitmap', 'bmp'] : kindOf(data);
    // Its size is said beside it, in hundredths of a millimeter: a .wmf file says it in a header.
    const sized = ext === 'wmf' && shown?.every((v) => v > 0 && v < 0x8000) ? placeable(data, ...shown) : null;
    if (data.length) r.files.push({ name: `picture.${ext}`, at: r.at, data: bmp ?? sized ?? data.slice() });
    const what = words || (typeof format === 'number' ? CLIPBOARD[format] : '') || bytesLabel(size);
    if (size) {
        r.push(field(name, r.at, size, `${what}, ${bytesLabel(size)}`, `The picture’s data. It’s under Contents${bmp || sized ? `, with the header a .${ext} file starts with added` : ''}.`, term));
        r.at += size;
    }
    return what;
}

const ASPECTS = { 1: 'Its contents', 2: 'A thumbnail', 4: 'An icon', 8: 'As printed' };
const ASPECT_NOTE = 'What the picture shows of the object (DVASPECT).';
const CACHING: BitPart[] = [
    [0, 1, 'Without the data', 'ADVF_NODATA', 'Say only that it changed.'],
    [1, 1, 'At once', 'ADVF_PRIMEFIRST', 'Send the picture right away, without waiting for a change.'],
    [2, 1, 'Only once', 'ADVF_ONLYONCE', 'Send it one time, then stop.'],
    [3, 1, 'Whatever draws it', 'ADVFCACHE_NOHANDLER', 'Keep it even if the object’s own handler could draw it.'],
    [4, 1, 'By Windows', 'ADVFCACHE_FORCEBUILTIN', 'Keep it in a form Windows can draw without the object’s program.'],
    [5, 1, 'On saving', 'ADVFCACHE_ONSAVE', 'Update it only when the object is saved.'],
    [6, 1, 'On stopping', 'ADVF_DATAONSTOP', 'Send it a last time when the object closes.'],
];
const CACHING_NOTE = 'When the picture is kept up to date with the object (ADVF).';

/** The device a picture was made for ([MS-OLEDS] 2.1.7, DVTARGETDEVICE). */
function device(r: OleReader, size: number): void {
    const to = r.at + size;
    r.need(size, 'Made for');
    r.group(
        'Made for',
        'TargetDevice (DVTARGETDEVICE)',
        () => {
            if (size >= 8) {
                const where = (name: string, term: string, what: string) => r.u16(name, term, { note: `Where ${what} starts, in bytes from the start of this part. 0 when it isn’t there.` });
                where('Driver’s place', 'DriverNameOffSet', 'the driver’s name');
                where('Device’s place', 'DeviceNameOffSet', 'the device’s name');
                where('Port’s place', 'PortNameOffSet', 'the port’s name');
                where('Settings’ place', 'ExtDevModeOffSet', 'the list of the device’s settings');
            }
            const names = textOf(r.data.subarray(r.at, to)).match(/^[^\0]{2,64}/)?.[0];
            r.bytes('Names and settings', 'DriverName, DeviceName, PortName, ExtDevMode', to - r.at, 'The device’s names, each ending in 0, and its settings (paper, resolution and so on).');
            return names ? quoted(names) : bytesLabel(size);
        },
        'The printer or screen the picture was made for.'
    );
}

/** \x02OlePres###: OLEPresentationStream. */
function presentation(r: OleReader, out: OleStream): void {
    const format = clipboard(r, 'Picture’s format', 'AnsiClipboardFormat', 'What kind of picture it is, as a clipboard format.');
    const target = r.u32('Device’s size', 'TargetDeviceSize', {
        note: 'How many bytes the device it was made for takes, with these 4. 4 when it’s for any device.',
        show: (v) => (v === 4 ? 'For any device' : bytesLabel(v)),
    });
    if (target > 4) device(r, target - 4);
    r.pick('Shows', 'Aspect', 4, ASPECTS, ASPECT_NOTE);
    r.u32('Page', 'Lindex', { note: 'Which part of the object it shows, when it has several. −1 (0xFFFFFFFF) for all of it.', show: (v) => (v === 0xffffffff ? 'All of it' : n(v)) });
    r.bits('Kept up to date', 'Advf', 4, CACHING, CACHING_NOTE);
    r.u32('Reserved', 'Reserved1', { note: 'Ignored.' });
    const unit = 'In hundredths of a millimeter for most pictures; a metafile’s are in its own units.';
    const width = r.u32('Width', 'Width', { note: `How wide the picture is. ${unit}`, show: (v) => n(v | 0) });
    const height = r.u32('Height', 'Height', { note: `How high the picture is. ${unit}`, show: (v) => n(v | 0) });
    const said = r.u32('Picture’s size', 'Size', { note: 'How many bytes the picture takes.', show: bytesLabel });
    if (said > r.room) r.problems.push(`It says its picture takes ${bytesLabel(said)}, but only ${bytesLabel(r.room)} follow.`);
    const what = picture(r, 'Picture', 'Data', format, Math.min(said, r.room), [width | 0, height | 0]);
    out.layout.value = said ? `${what}, ${n(width | 0)} × ${n(height | 0)}` : 'No picture';
    const SIGNATURE = 0x494e414e;
    if (format === 3 && r.room >= 18 && r.u32At(r.at) !== SIGNATURE) r.bytes('Reserved', 'Reserved2', 18, 'Ignored. Only metafiles have it.');
    if (r.room < 8 || r.u32At(r.at) !== SIGNATURE) return;
    r.u32('List’s signature', 'TocSignature', { note: '“NANI”, when a list of other pictures the object can give follows.', show: () => '“NANI”' });
    const count = r.u32('Pictures listed', 'TocCount', { note: 'How many are listed.' });
    for (let i = 0; i < count; i++) {
        // Each takes at least 40 bytes, so the stream's size bounds these; past a few they say nothing new.
        if (i === 100) {
            r.rest('More of the list', 'TocEntry', 'The rest of the list, not shown part by part.');
            break;
        }
        r.group(`Listed picture ${n(i + 1)}`, `TocEntry[${i}] (TOCENTRY)`, () => {
            const kind = clipboard(r, 'Format', 'AnsiClipboardFormat', 'What kind of picture it is, as a clipboard format.');
            const size = r.u32('Device’s size', 'TargetDeviceSize', {
                note: 'How many bytes the device it’s for takes, at the end of this entry. 0 when it’s for any device.',
                show: (v) => (v ? bytesLabel(v) : 'For any device'),
            });
            r.pick('Shows', 'Aspect', 4, ASPECTS, ASPECT_NOTE);
            r.u32('Page', 'Lindex', { note: 'Which part of the object it shows. −1 (0xFFFFFFFF) for all of it.', show: (v) => (v === 0xffffffff ? 'All of it' : n(v)) });
            r.pick(
                'Passed as',
                'Tymed',
                4,
                { 0: 'Nothing', 1: 'Memory', 2: 'A file', 4: 'A stream', 8: 'A storage', 16: 'A bitmap handle', 32: 'A metafile handle', 64: 'An enhanced metafile handle' },
                'How programs hand it to each other (TYMED).'
            );
            r.bytes('Reserved', 'Reserved1', 12, 'Ignored. In the specification’s example it holds a width, a height and a size.');
            r.bits('Kept up to date', 'Advf', 4, CACHING, CACHING_NOTE);
            r.u32('Reserved', 'Reserved2', { note: 'Ignored.' });
            if (size) device(r, size);
            return typeof kind === 'number' ? (CLIPBOARD[kind] ?? `Format ${n(kind)}`) : quoted(kind);
        });
    }
}

/** \x03ObjInfo: ODT ([MS-DOC] 2.9.165 to 2.9.167). */
function objInfo(r: OleReader, out: OleStream): void {
    const ignored = 'Not used.';
    const flags = r.bits('What the object is', 'ODTPersist1', 2, [
        [0, 1, 'Reserved', 'reserved1', ignored],
        [1, 1, 'Handled as Word 6.0’s', 'fDefHandler', 'Its class is to be taken as {00020907-0000-0000-C000-000000000046}, whatever it says.'],
        [2, 1, 'Reserved', 'reserved2', ignored],
        [3, 1, 'Reserved', 'reserved3', ignored],
        [4, 1, 'A link', 'fLink', 'It’s linked to something outside the document, not embedded in it.'],
        [5, 1, 'Reserved', 'reserved4', ignored],
        [6, 1, 'An icon', 'fIcon', 'It’s shown as an icon, not as its contents.'],
        [7, 1, 'From before OLE 2', 'fIsOle1', 'It works only as an OLE 1 object: its data is in an Ole10Native stream.'],
        [8, 1, 'Updated by hand', 'fManual', 'The link is updated only when someone asks. When it isn’t set, Word updates it by itself. Means nothing for an embedded object.'],
        [9, 1, 'Wants to know its size', 'fRecomposeOnResize', 'It asked to be told when it’s resized, to lay itself out again.'],
        [10, 1, 'Reserved', 'reserved5', ignored],
        [11, 1, 'Reserved', 'reserved6', ignored],
        [12, 1, 'A control', 'fOCX', 'It’s an ActiveX control: a button, a box or anything else that runs in the document.'],
        [13, 1, 'Control kept in one stream', 'fStream', 'The control’s data is in an [3]OCXDATA stream, not in a storage.'],
        [14, 1, 'Reserved', 'reserved7', ignored],
        [15, 1, 'Can draw itself', 'fViewObject', 'It can be asked to draw itself (it has the IViewObject interface).'],
    ], 'What kind of object it is, and how it’s shown.'); // prettier-ignore
    // 13 isn't in the spec's list, but Word 2003 writes it for Word documents embedded in Word's, and it's Windows' number for Unicode text.
    const formats: Record<number, string> = {
        1: 'Rich Text Format',
        2: 'Text',
        3: 'Metafile',
        4: 'Bitmap',
        5: 'Bitmap (device-independent)',
        10: 'HTML',
        13: 'Unicode text (CF_UNICODETEXT)',
        20: 'Unicode text',
    };
    r.pick('Shown from', 'cf', 2, formats, 'The format the object gives Word what it shows in.');
    // Word 6.0 and 95 end it here.
    if (r.room >= 2)
        r.bits('Its picture', 'ODTPersist2', 2, [
            [0, 1, 'An enhanced metafile here', 'fEMF', 'The picture the document has of it is an enhanced metafile. That can be the icon’s.'],
            [1, 1, 'Reserved', 'reserved1', 'Always 0.'],
            [2, 1, 'Asked about enhanced metafiles', 'fQueriedEMF', 'Word asked the object whether it can give one.'],
            [3, 1, 'Can give an enhanced metafile', 'fStoredAsEMF', 'It can draw itself as one.'],
            [4, 1, 'Reserved', 'reserved2', ignored],
            [5, 1, 'Reserved', 'reserved3', ignored],
            [6, 10, 'Reserved', 'reserved4', ignored],
        ], 'Whether the object’s picture is an enhanced metafile.'); // prettier-ignore
    out.layout.value = [flags & 0x1000 ? 'a control' : flags & 0x10 ? 'a link' : 'embedded', flags & 0x40 ? 'shown as an icon' : '', flags & 0x80 ? 'from before OLE 2' : '']
        .filter(Boolean)
        .join(', ')
        .replace(/^./, (c) => c.toUpperCase());
}
