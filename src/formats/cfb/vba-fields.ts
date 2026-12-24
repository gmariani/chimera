import { bytesLabel, field, guid } from '../../core/bytes';
import { Budget, FieldReader, glimpse, h, n, plural, quoted } from '../../core/field-reader';
import { placeField } from '../../core/placing';
import type { Field } from '../../core/types';
import { codePageName, decoder } from './properties';
import type { Decompressed } from './vba';
import { language } from './word-fib';

/**
 * The structure of a VBA project's streams, field by field in [MS-OVBA]'s names
 * (https://learn.microsoft.com/openspecs/office_file_formats/ms-ovba): the compressed containers (2.4.1.1) chunk by
 * chunk, the dir stream's records (2.3.4.2) placed on the compressed bytes they came from, the PROJECT stream's lines
 * (2.3.1) with its protection values unscrambled (2.4.3), PROJECTwm's names (2.3.3), _VBA_PROJECT's header (2.3.4.1),
 * and each module stream (2.3.4.3). The compiled code (the performance cache) is one field: it isn't read here.
 */

const utf16 = new TextDecoder('utf-16le');

/** A dir stream record: its spec name, its name in words, and what it's for. */
const RECORDS: Record<number, [term: string, name: string, note: string]> = {
    0x0001: ['PROJECTSYSKIND', 'System', 'The system the project was made for.'],
    0x004a: ['PROJECTCOMPATVERSION', 'Compatible version', 'A version number newer versions of Office write.'],
    0x0002: ['PROJECTLCID', 'Language', 'The project’s language.'],
    0x0014: ['PROJECTLCIDINVOKE', 'Language for calls', 'The language used when the project calls into other libraries.'],
    0x0003: ['PROJECTCODEPAGE', 'Code page', 'The code page the project’s 8-bit text is in: its names, its source and the PROJECT stream.'],
    0x0004: ['PROJECTNAME', 'Project name', 'The project’s name, as the VBA editor shows it.'],
    0x0005: ['PROJECTDOCSTRING', 'Description', 'The project’s description, in the code page and in UTF-16.'],
    0x0006: ['PROJECTHELPFILEPATH', 'Help file', 'The path to the project’s help file, written twice.'],
    0x0007: ['PROJECTHELPCONTEXT', 'Help topic', 'The project’s topic in its help file.'],
    0x0008: ['PROJECTLIBFLAGS', 'Library flags', 'Flags for the project’s type library: always 0.'],
    0x0009: ['PROJECTVERSION', 'Version', 'The project’s own version number.'],
    0x000c: ['PROJECTCONSTANTS', 'Constants for conditional compiling', 'The constants #If lines test, as “name = value” separated by colons.'],
    0x0016: ['REFERENCENAME', 'Reference name', 'The name the project calls a library it refers to.'],
    0x002f: ['REFERENCECONTROL', 'Reference to a control library', 'A library of ActiveX controls the project uses, as VBA made it over for the project.'],
    0x0033: ['REFERENCEORIGINAL', 'Reference to a control library (original)', 'The library a control library reference was made from.'],
    0x000d: ['REFERENCEREGISTERED', 'Reference to a registered library', 'A type library registered with Windows, which the project refers to.'],
    0x000e: ['REFERENCEPROJECT', 'Reference to another project', 'Another VBA project the project refers to, by its path.'],
    0x000f: ['PROJECTMODULES', 'Module count', 'How many modules the project has.'],
    0x0013: ['PROJECTCOOKIE', 'Project cookie', 'A value of the editor’s own: 0xFFFF when written.'],
    0x0019: ['MODULENAME', 'Module name', 'The module’s name in the code page.'],
    0x0047: ['MODULENAMEUNICODE', 'Module name (UTF-16)', 'The module’s name in UTF-16.'],
    0x001a: ['MODULESTREAMNAME', 'Module stream name', 'The stream, beside this one, that holds the module.'],
    0x001c: ['MODULEDOCSTRING', 'Module description', 'The module’s description, in the code page and in UTF-16.'],
    0x0031: ['MODULEOFFSET', 'Where the source starts', 'Where in its stream the module’s compressed source starts: what’s before it is its compiled code.'],
    0x001e: ['MODULEHELPCONTEXT', 'Module help topic', 'The module’s topic in the project’s help file.'],
    0x002c: ['MODULECOOKIE', 'Module cookie', 'A value of the editor’s own: 0xFFFF when written.'],
    0x0021: ['MODULETYPE', 'Procedural module', 'Says the module is procedural: a .bas, of procedures any code can call.'],
    0x0022: ['MODULETYPE', 'Document or class module', 'Says the module is a document’s or a class: a .cls.'],
    0x0025: ['MODULEREADONLY', 'Read-only', 'Says the module is read-only.'],
    0x0028: ['MODULEPRIVATE', 'Private', 'Says the module is private to the project.'],
    0x002b: ['MODULE', 'End of the module', 'Ends the module’s records.'],
    0x0010: ['dir', 'End of the dir stream', 'Ends the dir stream.'],
};

/** Records that carry on the one before them, as part of it: their ID, the one they belong to, and their parts' terms. */
const SECOND: Record<number, [main: number, sizeTerm: string, term: string, name: string]> = {
    0x0040: [0x0005, 'SizeOfDocStringUnicode', 'DocStringUnicode', 'Description (UTF-16)'],
    0x003d: [0x0006, 'SizeOfHelpFile2', 'HelpFile2', 'Help file (again)'],
    0x003c: [0x000c, 'SizeOfConstantsUnicode', 'ConstantsUnicode', 'Constants (UTF-16)'],
    0x003e: [0x0016, 'SizeOfNameUnicode', 'NameUnicode', 'Name (UTF-16)'],
    0x0032: [0x001a, 'SizeOfStreamNameUnicode', 'StreamNameUnicode', 'Stream name (UTF-16)'],
    0x0048: [0x001c, 'SizeOfDocStringUnicode', 'DocStringUnicode', 'Description (UTF-16)'],
};

const REFERENCES = new Set([0x0016, 0x002f, 0x0033, 0x000d, 0x000e]);
const SYSTEMS: Record<number, string> = { 0: '16-bit Windows', 1: '32-bit Windows', 2: 'Mac', 3: '64-bit Windows' };

/** What a LibidReference ([MS-OVBA] 2.1.1.8) says, part by part: "*\G{guid}#major.minor#lcid#path#name". */
function libidFacts(text: string): [string, string][] | undefined {
    const m = /^\*\\([GH])(\{[0-9A-Fa-f-]+\})#([0-9A-Fa-f]{1,4})\.([0-9A-Fa-f]{1,4})#([0-9A-Fa-f]{1,8})#([^#]*)#(.*)$/s.exec(text);
    if (!m) return undefined;
    return [
        ['Path is', m[1] === 'G' ? 'A Windows path' : 'A Mac path'],
        ['Library', m[2]],
        ['Version', `${parseInt(m[3], 16)}.${parseInt(m[4], 16)}`],
        ['Language', language(parseInt(m[5], 16))],
        ['File', m[6] || '(none)'],
        ['Name', m[7] || '(none)'],
    ];
}

/** Reads the dir stream's records ([MS-OVBA] 2.3.4.2), as fields at places in the decompressed stream. */
export function dirFields(dir: Uint8Array, codePage: number, budget: Budget): Field[] {
    const text = decoder(codePage);
    const raw: { id: number; f: Field }[] = [];
    let p = 0;
    while (p + 6 <= dir.length && budget.open) {
        const id = dir[p] | (dir[p + 1] << 8);
        // The version record's size field is a reserved 4, but 6 bytes follow it: a major version and a minor.
        const size = id === 0x0009 ? 6 : (dir[p + 2] | (dir[p + 3] << 8) | (dir[p + 4] << 16) | (dir[p + 5] << 24)) >>> 0;
        if (p + 6 + size > dir.length) break;
        const r = new FieldReader(dir.subarray(0, p + 6 + size), p);
        record(r, id, p + 6 + size, text);
        const f = r.fields[0];
        budget.take(f);
        raw.push({ id, f });
        p += 6 + size;
        if (id === 0x0010) break;
    }
    if (p < dir.length) raw.push({ id: -1, f: field(p + 6 > dir.length ? 'Cut short' : 'After the end', p, dir.length - p, bytesLabel(dir.length - p), 'Bytes no record of the dir stream takes.') });

    // The records that carry on another, made part of it; and a control library's extended name and parts, made part of it.
    const merged: { id: number; f: Field; extended?: boolean }[] = [];
    /** Puts `f`'s parts in `into` (or `f` itself, `whole`), which then reaches to its end. */
    const join = (into: Field, f: Field, whole = false) => {
        into.children = [...(into.children ?? []), ...(f.children?.length && !whole ? f.children : [f])];
        into.length = f.offset + f.length - into.offset;
    };
    for (let i = 0; i < raw.length; i++) {
        const { id, f } = raw[i];
        const last = merged.at(-1);
        if (last && SECOND[id]?.[0] === last.id) {
            join(last.f, f);
            if (f.value) last.f.value = f.value;
            continue;
        }
        // REFERENCECONTROL: its record, a name of its own when the next is the 0x0030 part, and that part.
        if (last?.id === 0x002f && !last.extended) {
            const next = raw[i + 1]?.id === 0x003e ? raw[i + 2] : raw[i + 1];
            if (id === 0x0016 && next?.id === 0x0030) {
                join(last.f, { ...f, name: 'Its extended name', term: 'NameRecordExtended' }, true);
                continue;
            }
            if (id === 0x003e && last.f.children?.at(-1)?.term === 'NameRecordExtended') {
                join(last.f.children.at(-1)!, f);
                last.f.length = f.offset + f.length - last.f.offset;
                continue;
            }
            if (id === 0x0030) {
                join(last.f, f);
                last.extended = true;
                continue;
            }
        }
        merged.push({ id, f });
    }

    // The sections: the project's information, its references, its modules, and the end.
    const out: Field[] = [];
    const section = (items: Field[], name: string, term: string, value: string, note: string) => {
        if (!items.length) return;
        const at = items[0].offset;
        const last = items.at(-1)!;
        out.push({ ...field(name, at, last.offset + last.length - at, value, note, term), children: items });
    };
    let i = 0;
    const info: Field[] = [];
    while (i < merged.length && !REFERENCES.has(merged[i].id) && merged[i].id !== 0x000f && merged[i].id !== 0x0010 && merged[i].id !== 0x0019) info.push(merged[i++].f);
    const nameRecord = info.find((f) => f.term === 'PROJECTNAME');
    section(info, 'Project', 'InformationRecord', nameRecord?.value ?? '', 'The project’s settings: its system, language, code page, name and version (a PROJECTINFORMATION record).');

    const references: Field[] = [];
    let named: Field | null = null;
    while (i < merged.length && merged[i].id !== 0x000f && merged[i].id !== 0x0010 && merged[i].id !== 0x0019) {
        const { id, f } = merged[i++];
        if (id === 0x0016) {
            if (named) references.push(named);
            named = f;
            continue;
        }
        // An original's control library reference follows it, and is part of it.
        const prior = references.at(-1);
        if (id === 0x002f && !named && prior?.children?.at(-1)?.term === 'REFERENCEORIGINAL') {
            const original = prior.children.at(-1)!;
            join(original, { ...f, name: 'Its control library', term: 'ReferenceRecord' }, true);
            prior.length = original.offset + original.length - prior.offset;
            continue;
        }
        const parts = named ? [named, f] : [f];
        const value = named?.value ? `${named.value}: ${f.value ?? ''}` : (f.value ?? '');
        references.push({
            ...field(
                named?.value ? `Reference “${named.value}”` : 'Reference',
                parts[0].offset,
                f.offset + f.length - parts[0].offset,
                value,
                'A library the project refers to, and its name.',
                'REFERENCE'
            ),
            children: parts,
        });
        named = null;
    }
    if (named) references.push(named);
    section(references, 'References', 'ReferencesRecord', plural(references.length, 'reference'), 'The libraries the project refers to (a PROJECTREFERENCES record).');

    const modules: Field[] = [];
    while (i < merged.length && merged[i].id !== 0x0019 && merged[i].id !== 0x0010 && merged[i].id !== -1) modules.push(merged[i++].f);
    let count = 0;
    while (i < merged.length && merged[i].id !== 0x0010 && merged[i].id !== -1) {
        const parts: Field[] = [];
        while (i < merged.length && merged[i].id !== 0x0010 && merged[i].id !== -1) {
            const { id, f } = merged[i++];
            // The module's end is its own Terminator and Reserved, not a record.
            parts.push(...(id === 0x002b ? (f.children ?? [f]) : [f]));
            if (id === 0x002b || (i < merged.length && merged[i].id === 0x0019)) break;
        }
        const name = parts.find((f) => f.term === 'MODULENAMEUNICODE')?.value || parts.find((f) => f.term === 'MODULENAME')?.value || '';
        const last = parts.at(-1)!;
        count++;
        modules.push({
            ...field(
                `Module ${quoted(name)}`,
                parts[0].offset,
                last.offset + last.length - parts[0].offset,
                name,
                'One module’s records: its name, its stream, where its source starts, and its kind.',
                'MODULE'
            ),
            children: parts,
        });
    }
    section(modules, 'Modules', 'ModulesRecord', plural(count, 'module'), 'The project’s modules (a PROJECTMODULES record): how many, then each one’s records.');
    // The stream's end, a Terminator and Reserved of the dir stream's own, and anything after it.
    for (; i < merged.length; i++) out.push(...(merged[i].id === 0x0010 ? (merged[i].f.children ?? [merged[i].f]) : [merged[i].f]));
    return out;
}

/** One record of the dir stream, as a field. */
function record(r: FieldReader, id: number, end: number, text: TextDecoder): void {
    const second = SECOND[id];
    const known = RECORDS[id];
    const [term, name, note] = second ? [second[2], second[3], 'The text before, in UTF-16.'] : (known ?? [undefined, `Record ${h(id, 4)}`, 'A record [MS-OVBA] doesn’t list.']);
    const idTerm = id === 0x0010 || id === 0x002b ? 'Terminator' : second || id === 0x0030 ? 'Reserved' : 'Id';
    r.group(
        name,
        term,
        () => {
            r.u16(idTerm === 'Terminator' ? 'End' : 'Record type', idTerm, {
                note:
                    idTerm === 'Terminator'
                        ? id === 0x002b
                            ? 'Ends the module’s records: always 0x002B.'
                            : 'Ends the dir stream: always 0x0010.'
                        : second || id === 0x0030
                          ? 'Says what follows: always this number.'
                          : 'Which record it is.',
                hex: true,
            });
            const left = () => Math.max(0, end - r.at);
            const size = (sizeTerm: string, about = 'How many bytes follow.') => Math.min(r.u32('Size', sizeTerm, { note: about, show: bytesLabel }), left());
            const string = (count: number, partTerm: string, partName: string, wide: boolean): string => {
                const bytes = r.data.subarray(r.at, r.at + count);
                const s = wide ? utf16.decode(bytes) : text.decode(bytes);
                if (count) r.push(field(partName, r.at, count, glimpse(s, 200) || '(empty)', wide ? 'In UTF-16.' : 'In the project’s code page.', partTerm));
                r.at += count;
                return s;
            };
            const libid = (count: number, partTerm: string, partName: string, about: string): string => {
                const s = text.decode(r.data.subarray(r.at, r.at + count));
                if (count) r.push({ ...field(partName, r.at, count, glimpse(s, 200), about, partTerm), ...(libidFacts(s) && { facts: libidFacts(s) }) });
                r.at += count;
                return s;
            };
            const zero = (partTerm: string, bytes: 2 | 4) => (bytes === 2 ? r.u16 : r.u32).call(r, 'Reserved', partTerm, { note: 'Always 0.' });
            const sizedText = (sizeTerm: string, partTerm: string, partName: string, wide = false) => string(size(sizeTerm), partTerm, partName, wide);
            if (second) return sizedText(second[1], second[2], second[3], true);
            switch (id) {
                case 0x0001:
                    size('Size', 'Always 4.');
                    return SYSTEMS[r.u32('System', 'SysKind', { note: '0 16-bit Windows, 1 32-bit, 2 Mac, 3 64-bit Windows.', show: (v) => SYSTEMS[v] ?? `Unknown (${n(v)})` })] ?? 'Unknown';
                case 0x004a:
                    size('Size', 'Always 4.');
                    return n(r.u32('Version', 'CompatVersion', { note: 'A version of VBA’s own.' }));
                case 0x0002:
                case 0x0014: {
                    size('Size', 'Always 4.');
                    return language(
                        r.u32('Language', id === 2 ? 'Lcid' : 'LcidInvoke', {
                            note: 'A Windows language number (LCID): 0x0409, US English, for the project’s language.',
                            show: (v) => `${language(v)} (${h(v, 4)})`,
                        })
                    );
                }
                case 0x0003:
                    size('Size', 'Always 2.');
                    return codePageName(r.u16('Code page', 'CodePage', { note: 'A Windows code page’s number.', show: codePageName }));
                case 0x0004:
                    return sizedText('SizeOfProjectName', 'ProjectName', 'Name');
                case 0x0005:
                    return sizedText('SizeOfDocString', 'DocString', 'Description');
                case 0x0006:
                    return sizedText('SizeOfHelpFile1', 'HelpFile1', 'Help file');
                case 0x000c:
                    return sizedText('SizeOfConstants', 'Constants', 'Constants');
                case 0x0016:
                    return sizedText('SizeOfName', 'Name', 'Name');
                case 0x0019:
                    return sizedText('SizeOfModuleName', 'ModuleName', 'Name');
                case 0x0047:
                    return sizedText('SizeOfModuleNameUnicode', 'ModuleNameUnicode', 'Name', true);
                case 0x001a:
                    return sizedText('SizeOfStreamName', 'StreamName', 'Stream name');
                case 0x001c:
                    return sizedText('SizeOfDocString', 'DocString', 'Description');
                case 0x0007:
                case 0x001e:
                    size('Size', 'Always 4.');
                    return n(r.u32('Topic', 'HelpContext', { note: 'A topic’s number in the help file.' }));
                case 0x0008:
                    size('Size', 'Always 4.');
                    return h(r.u32('Flags', 'ProjectLibFlags', { note: 'Always 0.', hex: true }), 8);
                case 0x0009: {
                    r.u32('Reserved', 'Reserved', { note: 'Always 4, the size this would be, though 6 bytes follow.' });
                    const major = r.u32('Major version', 'VersionMajor', { note: 'The project’s major version.' });
                    const minor = r.u16('Minor version', 'VersionMinor', { note: 'The project’s minor version.' });
                    return `${n(major)}.${n(minor)}`;
                }
                case 0x002f: {
                    size('SizeTwiddled', 'How many bytes follow, to the end of the second reserved value.');
                    const s = libid(
                        Math.min(r.u32('Size of the library ID', 'SizeOfLibidTwiddled', { note: 'How many bytes the library ID takes.', show: bytesLabel }), left()),
                        'LibidTwiddled',
                        'Library ID',
                        'The library VBA made for the project from the controls’ own (a LibidReference).'
                    );
                    if (left() >= 6) {
                        zero('Reserved1', 4);
                        zero('Reserved2', 2);
                    }
                    return s;
                }
                case 0x0030: {
                    size('SizeExtended', 'How many bytes follow, to the end of the cookie.');
                    const s = libid(
                        Math.min(r.u32('Size of the library ID', 'SizeOfLibidExtended', { note: 'How many bytes the library ID takes.', show: bytesLabel }), left()),
                        'LibidExtended',
                        'Extended library ID',
                        'The library the controls extend (a LibidReference).'
                    );
                    if (left() >= 26) {
                        zero('Reserved4', 4);
                        zero('Reserved5', 2);
                        r.push(field('Original library', r.at, 16, guid(r.data, r.at), 'The type library the extended one was made from, by its GUID.', 'OriginalTypeLib'));
                        r.at += 16;
                        r.u32('Cookie', 'Cookie', { note: 'The extended library’s cookie.' });
                    }
                    return s;
                }
                case 0x0033:
                    return libid(size('SizeOfLibidOriginal'), 'LibidOriginal', 'Library ID', 'The control library’s own (a LibidReference).');
                case 0x000d: {
                    size('Size', 'How many bytes follow.');
                    const s = libid(
                        Math.min(r.u32('Size of the library ID', 'SizeOfLibid', { note: 'How many bytes the library ID takes.', show: bytesLabel }), left()),
                        'Libid',
                        'Library ID',
                        'Which library: “*\\G”, its GUID, version, language, file and name (a LibidReference).'
                    );
                    if (left() >= 6) {
                        zero('Reserved1', 4);
                        zero('Reserved2', 2);
                    }
                    return s;
                }
                case 0x000e: {
                    size('Size', 'How many bytes follow.');
                    const absolute = libid(
                        Math.min(r.u32('Size of the path', 'SizeOfLibidAbsolute', { note: 'How many bytes the path takes.', show: bytesLabel }), left()),
                        'LibidAbsolute',
                        'Path',
                        'The other project’s full path.'
                    );
                    libid(
                        Math.min(r.u32('Size of the relative path', 'SizeOfLibidRelative', { note: 'How many bytes the relative path takes.', show: bytesLabel }), left()),
                        'LibidRelative',
                        'Relative path',
                        'The other project’s path, from this one.'
                    );
                    if (left() >= 6) {
                        r.u32('Major version', 'MajorVersion', { note: 'The other project’s major version.' });
                        r.u16('Minor version', 'MinorVersion', { note: 'The other project’s minor version.' });
                    }
                    return absolute;
                }
                case 0x000f:
                    size('Size', 'Always 2.');
                    return n(r.u16('Count', 'Count', { note: 'How many modules follow.' }));
                case 0x0013:
                case 0x002c:
                    size('Size', 'Always 2.');
                    return h(r.u16('Cookie', 'Cookie', { note: 'Ignored when read; 0xFFFF when written.', hex: true }), 4);
                case 0x0031: {
                    size('Size', 'Always 4.');
                    const at = r.u32('Where', 'TextOffset', { note: 'Where in the module’s stream its compressed source starts, from the stream’s start.' });
                    return `Byte ${n(at)}`;
                }
                case 0x0021:
                case 0x0022:
                case 0x0025:
                case 0x0028:
                case 0x002b:
                case 0x0010:
                    zero('Reserved', 4);
                    return id === 0x0021 ? 'Procedural' : id === 0x0022 ? 'Document or class' : '';
                default:
                    size('Size');
                    return '';
            }
        },
        note
    );
    if (r.at < end) {
        const f = r.fields[0];
        f.children!.push(field('The rest', r.at, end - r.at, bytesLabel(end - r.at), 'More than the record’s parts take: [MS-OVBA] has nothing there.'));
        f.length = end - f.offset;
    }
}

/**
 * A compressed container ([MS-OVBA] 2.4.1.1.1), chunk by chunk: its signature byte, then each chunk's header and data.
 * `inner`, fields at places in what it decompresses to, are placed on the bytes they came from; without them each
 * chunk's data says what it decompresses to.
 */
export function containerFields(data: Uint8Array, from: number, unpacked: Decompressed, about: { name: string; term: string; note: string; inner?: Field[]; codePage: number }): Field {
    const text = decoder(about.codePage);
    const children: Field[] = [field('Signature', from, 1, h(data[from], 2), 'Always 1: compressed data starts with it.', 'SignatureByte', data[from])];
    let out = 0;
    for (const [i, c] of unpacked.chunks.entries()) {
        const header = data[c.at] | (data[c.at + 1] << 8);
        const r = new FieldReader(data, c.at);
        r.bits(
            'Header',
            'CompressedChunkHeader',
            2,
            [
                [0, 12, 'Size', 'CompressedChunkSize', 'The chunk’s size in bytes, this header included, less 3.', (v) => `${n(v)}: ${bytesLabel(v + 3)}`],
                [12, 3, 'Signature', 'CompressedChunkSignature', 'Always 3 (0b011).'],
                [15, 1, 'Compressed', 'CompressedChunkFlag', '1 when the data is compressed; 0 when it’s 4,096 bytes as they are.', { 0: 'No: kept as it is', 1: 'Yes' }],
            ],
            'The chunk’s size, a signature, and whether it’s compressed.',
            () => `${bytesLabel((header & 0xfff) + 3)}, ${header & 0x8000 ? 'compressed' : 'kept as it is'}`
        );
        const dataAt = c.at + 2;
        const dataEnd = c.at + c.size;
        const decompressed = unpacked.data.subarray(out, out + c.out);
        const note = c.compressed
            ? 'Groups of tokens, each group after a flag byte whose bits, from the lowest, say which of up to eight tokens are a byte as it is (0) and which a 2-byte copy of bytes from earlier in the chunk (1).'
            : 'The 4,096 bytes as they are.';
        let dataField: Field;
        if (about.inner && c.origins) {
            const placed = about.inner.flatMap((f) => placeField(f, { to: 0, from: out, size: c.out, origins: c.origins, fact: 'Decompressed' }) ?? []);
            dataField = { ...field('Data', dataAt, dataEnd - dataAt, `${bytesLabel(dataEnd - dataAt)}, to ${bytesLabel(c.out)}`, note, 'CompressedChunkData'), children: placed };
        } else
            dataField = field(
                'Data',
                dataAt,
                dataEnd - dataAt,
                glimpse(text.decode(decompressed), 120) || bytesLabel(dataEnd - dataAt),
                `${note} Decompressed, it’s the ${bytesLabel(c.out)} shown.`,
                'CompressedChunkData'
            );
        children.push({
            ...field(`Chunk ${n(i + 1)}`, c.at, c.size, `${bytesLabel(c.size)} to ${bytesLabel(c.out)}`, 'Up to 4,096 bytes of what’s compressed.', 'CompressedChunk'),
            children: [...r.fields, ...(dataEnd > dataAt ? [dataField] : [])],
        });
        out += c.out;
    }
    const end = unpacked.chunks.length ? unpacked.chunks.at(-1)!.at + unpacked.chunks.at(-1)!.size : from + 1;
    if (end < data.length) children.push(field('Not read', end, data.length - end, bytesLabel(data.length - end), 'Past where the compressed data could be read.'));
    return { ...field(about.name, from, data.length - from, `${bytesLabel(data.length - from)}, to ${bytesLabel(unpacked.data.length)}`, about.note, about.term), children };
}

/** A module's stream ([MS-OVBA] 2.3.4.3): its compiled code, then its compressed source. */
export function moduleFields(data: Uint8Array, offset: number, unpacked: Decompressed | null, codePage: number): Field[] {
    const out: Field[] = [];
    const cache = Math.min(offset, data.length);
    if (cache)
        out.push(
            field(
                'Compiled code',
                0,
                cache,
                bytesLabel(cache),
                'The module compiled for the version of VBA in _VBA_PROJECT, which Office runs in place of the source when it can. It isn’t read here: it’s compiled code.',
                'PerformanceCache'
            )
        );
    if (unpacked && offset < data.length) out.push(containerFields(data, offset, unpacked, { name: 'Source', term: 'CompressedSourceCode', note: 'The module’s source, compressed.', codePage }));
    return out;
}

/** _VBA_PROJECT ([MS-OVBA] 2.3.4.1): a header, then the project compiled. */
export function vbaProjectFields(data: Uint8Array): Field[] {
    const r = new FieldReader(data, 0);
    if (data.length < 7) return [field('Cut short', 0, data.length, bytesLabel(data.length), 'Less than the 7-byte header.')];
    r.u16('Reserved', 'Reserved1', { note: 'Always 0x61CC.', hex: true });
    r.u16('VBA version', 'Version', {
        note: 'The version of VBA that compiled the project: its compiled code runs only there. The spec has writers put 0xFFFF; Office puts its own version.',
        show: (v) => (v === 0xffff ? '0xFFFF: none' : h(v, 4)),
    });
    r.u8('Reserved', 'Reserved2', { note: 'Always 0.' });
    r.u16('Reserved', 'Reserved3', { note: 'Undefined: ignored.', hex: true });
    if (r.at < data.length) r.bytes('Compiled project', 'PerformanceCache', data.length - r.at, 'The project compiled for that version of VBA. It isn’t read here: it’s compiled code.');
    return r.fields;
}

/** PROJECTwm ([MS-OVBA] 2.3.3): each module's name in the code page and in UTF-16, then 2 zero bytes. */
export function projectWmFields(data: Uint8Array, codePage: number): Field[] {
    const text = decoder(codePage);
    const fields: Field[] = [];
    let p = 0;
    for (let i = 0; i < 10_000 && p + 2 < data.length && data[p] !== 0; i++) {
        let z = p;
        while (z < data.length && data[z]) z++;
        const name = text.decode(data.subarray(p, z));
        let w = z + 1;
        while (w + 1 < data.length && (data[w] || data[w + 1])) w += 2;
        const wide = utf16.decode(data.subarray(z + 1, Math.min(w, data.length)));
        const end = Math.min(w + 2, data.length);
        fields.push({
            ...field(`Module ${quoted(wide || name)}`, p, end - p, wide || name, 'One module’s name, in the code page and in UTF-16.', 'NAMEMAP'),
            children: [
                field('Name', p, Math.min(z + 1, data.length) - p, name, 'In the project’s code page, ending in 0.', 'ModuleName'),
                ...(z + 1 < end ? [field('Name (UTF-16)', z + 1, end - z - 1, wide, 'In UTF-16, ending in 0.', 'ModuleNameUnicode')] : []),
            ],
        });
        p = end;
    }
    if (p + 2 <= data.length) fields.push(field('End', p, 2, h(data[p] | (data[p + 1] << 8), 4), 'Always 0: ends the names.', 'Terminator'));
    if (p + 2 < data.length) fields.push(field('After the end', p + 2, data.length - p - 2, bytesLabel(data.length - p - 2), 'Bytes past the end of the names.'));
    return fields;
}

/** The data under VBA's simple scrambling ([MS-OVBA] 2.4.3), from the hex digits it's written as; null when it isn't that. */
export function unscramble(hexDigits: string): { seed: number; version: number; key: number; data: Uint8Array } | null {
    if (!/^([0-9A-Fa-f]{2})+$/.test(hexDigits)) return null;
    const bytes = Uint8Array.from(hexDigits.match(/../g)!, (x) => parseInt(x, 16));
    if (bytes.length < 7) return null;
    const seed = bytes[0];
    const version = seed ^ bytes[1];
    const key = seed ^ bytes[2];
    let plain1 = key;
    let enc1 = bytes[2];
    let enc2 = bytes[1];
    let p = 3;
    const next = () => {
        const e = bytes[p++];
        const b = (e ^ (enc2 + plain1)) & 255;
        enc2 = enc1;
        enc1 = e;
        plain1 = b;
        return b;
    };
    for (let i = (seed & 6) / 2; i > 0; i--) next();
    if (p + 4 > bytes.length) return null;
    let length = 0;
    for (let i = 0; i < 4; i++) length += next() * 256 ** i;
    if (p + length !== bytes.length) return null;
    const data = new Uint8Array(length);
    for (let i = 0; i < length; i++) data[i] = next();
    return { seed, version, key, data };
}

/** The PROJECT stream's lines ([MS-OVBA] 2.3.1): the project's properties, its host extenders and the editor's windows. */
export function projectFields(data: Uint8Array, codePage: number): Field[] {
    const text = decoder(codePage);
    const lines: Field[] = [];
    let section: 'properties' | 'extenders' | 'workspace' | 'other' = 'properties';
    const groups: { name: string; term?: string; note: string; lines: Field[] }[] = [
        { name: 'Project properties', term: 'ProjectProperties', note: 'The project’s ID, its modules, its name and its protection.', lines },
    ];
    for (let p = 0, i = 0; p < data.length && i < 100_000; i++) {
        let z = p;
        while (z < data.length && data[z] !== 0x0d && data[z] !== 0x0a) z++;
        const end = data[z] === 0x0d && data[z + 1] === 0x0a ? z + 2 : Math.min(z + 1, data.length);
        const line = text.decode(data.subarray(p, z));
        if (line.startsWith('[')) {
            section = line === '[Host Extender Info]' ? 'extenders' : line === '[Workspace]' ? 'workspace' : 'other';
            groups.push({
                name: section === 'extenders' ? 'Host extenders' : section === 'workspace' ? 'Workspace' : line,
                term: section === 'extenders' ? 'HostExtenders' : section === 'workspace' ? 'ProjectWorkspace' : undefined,
                note:
                    section === 'extenders'
                        ? 'The libraries the program the project lives in adds to VBA.'
                        : section === 'workspace'
                          ? 'Where each module’s window was in the VBA editor.'
                          : 'A section [MS-OVBA] doesn’t describe.',
                lines: [],
            });
        }
        groups.at(-1)!.lines.push(projectLine(line, p, end - p, section, text));
        p = end;
    }
    return groups
        .filter((g) => g.lines.length)
        .map((g) => {
            const at = g.lines[0].offset;
            const last = g.lines.at(-1)!;
            return { ...field(g.name, at, last.offset + last.length - at, plural(g.lines.filter((l) => l.term !== 'NWLN').length, 'line'), g.note, g.term), children: g.lines };
        });
}

/** The PROJECT stream's keys: their names in words, their ABNF rules, and what they're for. */
const KEYS: Record<string, [name: string, term: string, note: string]> = {
    ID: ['Project ID', 'ProjectId', 'The class ID of the project’s type library: all zeros when it has a password.'],
    Document: ['Document module', 'ProjectDocModule', 'A module that goes with a document, a sheet or the workbook, and the version of its program’s library, after a slash.'],
    Module: ['Procedural module', 'ProjectStdModule', 'A module of procedures (a .bas).'],
    Class: ['Class module', 'ProjectClassModule', 'A class module (a .cls).'],
    BaseClass: ['Designer module', 'ProjectDesignerModule', 'A module behind a form, a designer.'],
    Package: ['Designer’s class', 'ProjectPackage', 'The class ID of a designer the project’s modules extend.'],
    HelpFile: ['Help file', 'ProjectHelpFile', 'The project’s help file.'],
    ExeName32: ['Program name', 'ProjectExeName32', 'A path: ignored.'],
    Name: ['Project name', 'ProjectName', 'The project’s name: the same as in the dir stream.'],
    HelpContextID: ['Help topic', 'ProjectHelpId', 'The project’s topic in its help file.'],
    Description: ['Description', 'ProjectDescription', 'The project’s description.'],
    VersionCompatible32: ['Storage version', 'ProjectVersionCompat32', 'Always 393222000.'],
    CMG: ['Protection', 'ProjectProtectionState', 'Whether the project is locked, and by whom: 4 bytes of flags, scrambled as [MS-OVBA] 2.4.3 has it.'],
    DPB: ['Password', 'ProjectPassword', 'The project’s password: none, a hash of it, or the password itself, scrambled as [MS-OVBA] 2.4.3 has it.'],
    GC: ['Visible', 'ProjectVisibilityState', 'Whether the project can be seen in the editor: one byte, 0xFF yes or 0 no, scrambled as [MS-OVBA] 2.4.3 has it.'],
};

function projectLine(line: string, at: number, length: number, section: string, text: TextDecoder): Field {
    if (!line) return field('Blank line', at, length, '', 'Ends the project’s properties.', 'NWLN');
    if (line.startsWith('[')) return field('Section', at, length, line, 'Starts a section of the stream.', line === '[Host Extender Info]' || line === '[Workspace]' ? line : undefined);
    const eq = line.indexOf('=');
    const key = eq < 0 ? line : line.slice(0, eq);
    const value = eq < 0 ? '' : line.slice(eq + 1);
    const unquoted = value.replace(/^"(.*)"$/s, '$1');
    if (section === 'extenders') {
        const [guidText, lib, flags] = value.split(';');
        return field(
            `Extender ${key}`,
            at,
            length,
            `${lib === 'VBE' ? 'VBE (VBA’s own library)' : (lib ?? '')}, extending ${guidText ?? ''}`,
            `A library the program adds, by its number, the GUID of the library it extends, its name, and flags: ${flags === '&H00000001' ? '1, a new library is made each time' : '0, an existing one is used'}.`,
            'HostExtenderRef',
            line
        );
    }
    if (section === 'workspace') {
        const windows = value.split(/,\s*/);
        const states: Record<string, string> = { C: 'closed', Z: 'zoomed', I: 'minimized' };
        const say = (w: string[]) =>
            w.length >= 4 ? `left ${w[0]}, top ${w[1]}, right ${w[2]}, bottom ${w[3]}${w[4] ? `, ${[...w[4]].map((c) => states[c] ?? c).join(' and ')}` : ''}` : w.join(', ');
        const code = say(windows.slice(0, 5));
        const designer = windows.length > 5 ? `; designer: ${say(windows.slice(5))}` : '';
        return field(`Window of ${quoted(key)}`, at, length, `Code: ${code}${designer}`, 'Where the module’s windows were in the editor, from its main window’s edges.', 'ProjectWindowRecord', line);
    }
    const known = KEYS[key];
    if (!known) return field(key, at, length, glimpse(unquoted, 200), 'A line [MS-OVBA] doesn’t describe.', undefined, line);
    const [name, term, note] = known;
    let shown = glimpse(unquoted, 200);
    let facts: [string, string][] | undefined;
    if (key === 'CMG' || key === 'DPB' || key === 'GC') {
        const plain = unscramble(unquoted);
        if (!plain) shown = `${glimpse(unquoted, 60)} (not scrambled as the spec has it)`;
        else {
            facts = [
                ['Seed', h(plain.seed, 2)],
                ['Version', plain.version === 2 ? '2' : `${plain.version} (the spec has 2)`],
                ['Project key', h(plain.key, 2)],
                ['Data', Array.from(plain.data.slice(0, 32), (v) => v.toString(16).padStart(2, '0').toUpperCase()).join(' ') + (plain.data.length > 32 ? '…' : '')],
            ];
            const d = plain.data;
            if (key === 'CMG') {
                const v = d.length >= 4 ? (d[0] | (d[1] << 8) | (d[2] << 16) | (d[3] << 24)) >>> 0 : -1;
                const by = [v & 1 && 'the user', v & 2 && 'the program', v & 4 && 'the VBA editor'].filter(Boolean);
                shown = v < 0 ? `${plural(d.length, 'byte')} (the spec has 4)` : by.length ? `Locked by ${by.join(' and ')}` : 'Not locked';
            } else if (key === 'GC') shown = d.length !== 1 ? `${plural(d.length, 'byte')} (the spec has 1)` : d[0] === 0xff ? 'Yes' : d[0] === 0 ? 'No: hidden in the editor' : h(d[0], 2);
            else if (d.length === 1 && d[0] === 0) shown = 'None';
            else if (d.length === 29 && d[0] === 0xff) shown = 'Set: a hash of it is kept';
            else shown = `Set, and kept as it is: ${quoted(text.decode(d.subarray(0, d.indexOf(0) < 0 ? d.length : d.indexOf(0))))}`;
        }
    } else if (key === 'Document') {
        const [module, version] = value.split('/');
        shown = `${module}${version ? `, library version ${version}` : ''}`;
    }
    return { ...field(name, at, length, shown, note, term, line), ...(facts && { facts }) };
}
