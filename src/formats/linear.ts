import { Bytes, bytesLabel, field, fillGaps, hex } from '../core/bytes';
import { notBrokenDown } from '../core/field-reader';
import type { Entry, Field, TableRow } from '../core/types';
import { fixupPage } from './linear-fixups';
import { readVersionInfo } from './win-resources';

/**
 * Linear Executables: 32-bit programs in pages, "LE" for those DOS extenders run (DOS/4GW, and the games built with
 * Watcom C that ship with it) and for Windows 3 and 95 drivers (VxDs), "LX" for OS/2 2.0 and later. Behind a DOS
 * header, the linear header says where its tables are:
 *
 * - objects: the program's pieces as they're laid out in memory (code, data, the stack), each made of pages;
 * - the page table: where each page's bytes are in the file;
 * - the entry table: the functions it offers others, and its own entry points; the resident and non-resident names
 *   tables name them;
 * - fixups: for each page, the places in it that hold an address, which the loader corrects once it knows where each
 *   object went, and the modules and functions it imports;
 * - then the pages themselves.
 *
 * LE and LX differ in two places: LE's page table gives each page's number (3 bytes, most significant first) and a
 * flags byte, its pages are all the header's page size but the last, whose size is in the header where LX keeps a
 * shift; LX's gives each page's offset (shifted), size and flags. Offsets "from the file" count from the program's own
 * DOS header, which, for a program bound after a DOS extender, isn't the start of the file it's in.
 *
 * See IBM's "LX - Linear eXecutable Module Format Description" (1992; reprinted at
 * http://www.edm2.com/index.php/LX_-_Linear_eXecutable_Module_Format_Description; IBM's copyright, so facts only) for
 * the tables, whose names for their fields are the terms here, and Open Watcom's exeflat.h
 * (https://github.com/open-watcom/open-watcom-v2, bld/watcom/h; Sybase Open Watcom Public License, facts only) for where
 * LE differs. The byte order of LE's page numbers was worked out from
 * DOS/4GW programs (TD's and Counterstrike's README.EXE and installers).
 */

const CPUS: Record<number, string> = { 1: '80286', 2: '80386', 3: '80486' };
const SYSTEMS: Record<number, string> = { 0: 'not said', 1: 'OS/2', 2: 'Windows', 3: 'DOS 4', 4: 'Windows 386 (a driver)' };
const OBJECT_FLAGS: [number, string][] = [
    [0x0001, 'readable'],
    [0x0002, 'writable'],
    [0x0004, 'executable'],
    [0x0008, 'resources'],
    [0x0010, 'discardable'],
    [0x0020, 'shared'],
    [0x0040, 'preloaded'],
    [0x0080, 'has invalid pages'],
    [0x2000, '32-bit'],
    [0x4000, 'conforming'],
    [0x8000, 'I/O privilege'],
];
const OBJECT_FLAG_NOTES: Record<number, string> = {
    0x0001: 'It can be read.',
    0x0002: 'It can be written.',
    0x0004: 'It can be run as code.',
    0x0008: 'It holds resources.',
    0x0010: 'It can be thrown away and loaded again.',
    0x0020: 'Every process that loads it shares one copy.',
    0x0040: 'Some of its pages are loaded when the module is.',
    0x0080: 'Some of its pages are invalid.',
    0x2000: 'Its code is 32-bit (the "big" bit of its segment).',
    0x4000: 'Its code is conforming: it runs at the privilege of whatever calls it.',
    0x8000: 'Its code may use the I/O instructions.',
};
/** What kind of module it is: three bits of its flags together. */
const MODULE_TYPES: Record<number, string> = {
    0: 'A program',
    0x8000: 'A library',
    0x18000: 'A library in protected memory',
    0x20000: 'A physical device driver',
    0x28000: 'A virtual device driver',
    0x38000: 'A virtual device driver Windows can load and unload while it runs',
};
const MODULE_FLAGS: [number, string, string][] = [
    [0x00000004, 'Starts once per process', 'A library’s start runs in each process that loads it, not once for them all.'],
    [0x00000010, 'Its own fixups are done', 'Its pages already have the right addresses for where its objects ask to be. If they’re loaded there, only imports are left to fix up.'],
    [0x00000020, 'Its imports are done', 'The addresses of the functions it imports are written in its pages already.'],
    [0x00000100, 'Not for windows', 'It can’t run in one of OS/2’s windows, only full screen.'],
    [0x00000200, 'Can run in a window', 'It can run in one of OS/2’s windows.'],
    [0x00002000, 'Can’t be loaded', 'The linker found errors, or hadn’t finished.'],
    [0x40000000, 'Ends once per process', 'A library’s end runs in each process that loaded it, not once for them all.'],
];
const PAGE_KINDS = ['in the file', 'iterated (compressed)', 'invalid', 'zeros', 'a range'];
const TARGETS = ['inside the program', 'imported by number', 'imported by name', 'an entry point'];

const words = (value: number, names: [number, string][]) =>
    names
        .filter(([bit]) => value & bit)
        .map(([, w]) => w)
        .join(', ') || 'none';
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

export interface Linear {
    kind: 'LE' | 'LX';
    /** Its fields: the header, the tables and the pages, by where they are in the file. */
    fields: Field[];
    entries: Entry[];
    summary: [string, string][];
    /** The objects, for a table. */
    rows: TableRow[];
    /** The module's name, from its resident names. */
    name: string;
    /** Where its pages end. */
    end: number;
    problems: string[];
    /** OS/2's, a Windows driver, or a DOS extender's. */
    what: string;
}

/**
 * Reads a linear executable whose header is at `at`, its own file (its DOS header) starting at `base`: offsets "from
 * the header" count from `at`, those "from the file" from `base`. `stem` names the objects saved from it.
 */
export function readLinear(data: Uint8Array, base: number, at: number, stem: string, extender = ''): Linear {
    const b = new Bytes(data);
    const kind = b.ascii(at, 2) === 'LX' ? 'LX' : 'LE';
    const problems: string[] = [];
    const repeated = new Map<string, { text: string; more: number }>();
    const repeat = (key: string, text: string) => {
        const seen = repeated.get(key);
        if (seen) seen.more++;
        else repeated.set(key, { text, more: 0 });
    };
    const u = (o: number) => b.u32(at + o);
    const fields: Field[] = [];
    const entries: Entry[] = [];
    /** A table "from the header", when it's there and inside the file. */
    const fromHeader = (o: number) => (u(o) ? at + u(o) : 0);
    const inFile = (p: number, length = 1) => p > 0 && p + length <= data.length;

    /** How many more fields the tables' entries may be broken into, all together: a big program has tens of thousands of fixups. */
    const budget = { left: 40_000 };
    /** A name's entry in a table of them: its length, the name, and (but for imported names) its number in the entry table. */
    const nameParts = (p: number, n: number, ordinal: boolean) => [
        field('Length', p, 1, n, 'How many characters the name has.', 'LEN', data[p]),
        ...(n ? [field('Name', p + 1, n, `"${b.ascii(p + 1, n)}"`, 'The name itself, with no zero at its end.', 'ASCII STRING')] : []),
        ...(ordinal ? [field('Entry point', p + 1 + n, 2, b.u16(p + 1 + n), 'Which entry of the entry table it names, counting from 1. The module’s own name has 0.', 'ORDINAL #')] : []),
    ];

    // The header: 0xB0 bytes in LX's description, 196 in Watcom's (20 more, which a Windows driver uses).
    const os = b.u16(at + 0x0a);
    const pageSize = u(0x28);
    const flags = u(0x10);
    const objectCount = u(0x44);
    const pageCount = u(0x14);
    const objectTable = fromHeader(0x40);
    const headerEnd = Math.min(data.length, at + (objectTable && objectTable - at >= 0xc4 ? 0xc4 : 0xb0));
    const offset = (o: number, label: string, from: 'header' | 'file', note?: string) =>
        field(
            label,
            at + o,
            4,
            u(o) ? `${u(o).toLocaleString('en-US')}${from === 'file' ? ` (at ${(base + u(o)).toLocaleString('en-US')})` : ''}` : 'none',
            note ?? `From the ${from === 'header' ? 'linear header' : 'program’s own DOS header'}.`
        );
    const header: Field[] = [
        field('Signature', at, 2, `"${kind}"`),
        field('Byte order', at + 2, 1, data[at + 2] ? 'most significant first' : 'least significant first'),
        field('Word order', at + 3, 1, data[at + 3] ? 'most significant first' : 'least significant first'),
        field('Format level', at + 4, 4, u(4)),
        field('Processor', at + 8, 2, CPUS[b.u16(at + 8)] ?? `type ${b.u16(at + 8)}`, 'The least it needs.'),
        field('System', at + 0x0a, 2, SYSTEMS[os] ?? `type ${os}`),
        field('Module version', at + 0x0c, 4, u(0x0c)),
        field(
            'Flags',
            at + 0x10,
            4,
            `${flags & 0x20000 ? 'a device driver' : flags & 0x8000 ? 'a library' : 'a program'}${flags & 0x10 ? ', its own addresses fixed' : ''}${flags & 0x20 ? ', imports fixed' : ''}`,
            'What kind of module it is, and how it’s loaded.'
        ),
        field('Pages', at + 0x14, 4, pageCount),
        field('Starts in object', at + 0x18, 4, u(0x18) || 'none'),
        field('Starts at', at + 0x1c, 4, `0x${hex(u(0x1c))}`, 'From the start of that object.'),
        field('Stack in object', at + 0x20, 4, u(0x20) || 'none'),
        field('Stack at', at + 0x24, 4, `0x${hex(u(0x24))}`, u(0x24) ? 'From the start of that object.' : 'The top of the object.'),
        field('Page size', at + 0x28, 4, bytesLabel(pageSize)),
        kind === 'LE'
            ? field('Last page', at + 0x2c, 4, bytesLabel(u(0x2c)), 'How much of the last page is in the file.')
            : field('Page offset shift', at + 0x2c, 4, u(0x2c), 'Each page’s offset in the page table is shifted left by this.'),
        field('Fixups', at + 0x30, 4, bytesLabel(u(0x30)), 'The fixup tables’ size.'),
        field('Fixups checksum', at + 0x34, 4, `0x${hex(u(0x34))}`),
        field('Loader tables', at + 0x38, 4, bytesLabel(u(0x38)), 'What the loader keeps in memory: from the object table to the checksums.'),
        field('Loader checksum', at + 0x3c, 4, `0x${hex(u(0x3c))}`),
        offset(0x40, 'Object table at', 'header'),
        field('Objects', at + 0x44, 4, objectCount),
        offset(0x48, 'Page table at', 'header'),
        offset(0x4c, 'Iterated pages at', 'file'),
        offset(0x50, 'Resource table at', 'header'),
        field('Resources', at + 0x54, 4, u(0x54)),
        offset(0x58, 'Resident names at', 'header'),
        offset(0x5c, 'Entry table at', 'header'),
        offset(0x60, 'Module directives at', 'header'),
        field('Module directives', at + 0x64, 4, u(0x64)),
        offset(0x68, 'Fixup page table at', 'header'),
        offset(0x6c, 'Fixup records at', 'header'),
        offset(0x70, 'Imported modules at', 'header'),
        field('Imported modules', at + 0x74, 4, u(0x74)),
        offset(0x78, 'Imported names at', 'header'),
        offset(0x7c, 'Page checksums at', 'header'),
        offset(0x80, 'Pages at', 'file'),
        field('Preloaded pages', at + 0x84, 4, u(0x84)),
        offset(0x88, 'Non-resident names at', 'file'),
        field('Non-resident names', at + 0x8c, 4, bytesLabel(u(0x8c))),
        field('Non-resident names checksum', at + 0x90, 4, `0x${hex(u(0x90))}`),
        field('Automatic data object', at + 0x94, 4, u(0x94) || 'none', 'For 16-bit code.'),
        offset(0x98, 'Debug info at', 'file'),
        field('Debug info', at + 0x9c, 4, bytesLabel(u(0x9c))),
        field('Instance pages, preloaded', at + 0xa0, 4, u(0xa0)),
        field('Instance pages, on demand', at + 0xa4, 4, u(0xa4)),
        field('Heap', at + 0xa8, 4, bytesLabel(u(0xa8)), 'For 16-bit code.'),
        field('Stack', at + 0xac, 4, bytesLabel(u(0xac))),
    ];
    const moduleFlags: Field[] = [
        field(
            'Kind',
            at + 0x10,
            4,
            MODULE_TYPES[flags & 0x38000] ?? `0x${hex(flags & 0x38000)}, not one there is`,
            'Three bits together (0x38000) say what kind of module it is.',
            undefined,
            `0x${hex(flags & 0x38000)}`
        ),
        ...MODULE_FLAGS.filter(([bit]) => flags & bit && !(bit < 0x400 && bit >= 0x100 && (flags & 0x300) === 0x300)).map(([bit, name, note]) =>
            field(name, at + 0x10, 4, 'Yes', note, undefined, `0x${hex(bit)}`)
        ),
        ...((flags & 0x300) === 0x300 ? [field('A program with windows', at + 0x10, 4, 'Yes', 'It draws its own windows, with OS/2’s Presentation Manager.', undefined, '0x00000300')] : []),
    ];
    // IBM's names for the header's fields, as its description of LX lays them out; LE's last-page size is Watcom's, which it doesn't name.
    const terms: Record<number, string> = {
        0x00: 'SIGNATURE',
        0x02: 'B-ORD',
        0x03: 'W-ORD',
        0x04: 'FORMAT LEVEL',
        0x08: 'CPU TYPE',
        0x0a: 'OS TYPE',
        0x0c: 'MODULE VERSION',
        0x10: 'MODULE FLAGS',
        0x14: 'MODULE # PAGES',
        0x18: 'EIP OBJECT #',
        0x1c: 'EIP',
        0x20: 'ESP OBJECT #',
        0x24: 'ESP',
        0x28: 'PAGE SIZE',
        0x30: 'FIXUP SECTION SIZE',
        0x34: 'FIXUP SECTION CHECKSUM',
        0x38: 'LOADER SECTION SIZE',
        0x3c: 'LOADER SECTION CHECKSUM',
        0x40: 'OBJECT TABLE OFF',
        0x44: '# OBJECTS IN MODULE',
        0x48: 'OBJECT PAGE TABLE OFF',
        0x4c: 'OBJECT ITER PAGES OFF',
        0x50: 'RESOURCE TABLE OFFSET',
        0x54: '#RESOURCE TABLE ENTRIES',
        0x58: 'RESIDENT NAME TBL OFF',
        0x5c: 'ENTRY TABLE OFFSET',
        0x60: 'MODULE DIRECTIVES OFF',
        0x64: '# MODULE DIRECTIVES',
        0x68: 'FIXUP PAGE TABLE OFF',
        0x6c: 'FIXUP RECORD TABLE OFF',
        0x70: 'IMPORT MODULE TBL OFF',
        0x74: '# IMPORT MOD ENTRIES',
        0x78: 'IMPORT PROC TBL OFF',
        0x7c: 'PER-PAGE CHECKSUM OFF',
        0x80: 'DATA PAGES OFFSET',
        0x84: '#PRELOAD PAGES',
        0x88: 'NON-RES NAME TBL OFF',
        0x8c: 'NON-RES NAME TBL LEN',
        0x90: 'NON-RES NAME TBL CKSM',
        0x94: 'AUTO DS OBJECT #',
        0x98: 'DEBUG INFO OFF',
        0x9c: 'DEBUG INFO LEN',
        0xa0: '#INSTANCE PRELOAD',
        0xa4: '#INSTANCE DEMAND',
        0xa8: 'HEAPSIZE',
        0xac: 'STACKSIZE',
    };
    if (kind === 'LX') terms[0x2c] = 'PAGE OFFSET SHIFT';
    // What each says, for those whose meaning the value alone doesn't give.
    const notes: Record<number, string> = {
        0x00: `Marks a linear executable: "LE" for DOS extenders’ programs and Windows drivers, "LX" for OS/2’s.`,
        0x02: 'The byte order of its numbers: 0 for least significant first, as on Intel processors.',
        0x03: 'The order of the 16-bit halves of its 32-bit numbers: 0 for least significant first.',
        0x04: 'The version of the format: 0 is the only one.',
        0x0a: 'The system it’s for. Watcom’s linker marks DOS/4GW programs as OS/2’s.',
        0x0c: 'The module’s own version, as its maker set it.',
        0x14: 'How many pages it has, in the file and not (zeros, invalid pages).',
        0x18: 'Which object (counting from 1) it starts running in; 0 for a library with no start.',
        0x20: 'Which object (counting from 1) its stack is in.',
        0x28: 'How big each page is: 4,096 bytes, as the processor’s own are, but for some Windows drivers’, which are 512 in the file.',
        0x34: 'A checksum of the fixups, or 0 for none.',
        0x3c: 'A checksum of the loader tables, or 0 for none.',
        0x44: 'How many entries the object table has.',
        0x54: 'How many entries the resource table has.',
        0x64: 'How many module directives there are.',
        0x74: 'How many modules it imports from.',
        0x84: 'How many of its pages are loaded when it is, not when first used.',
        0x8c: 'How many bytes the non-resident names take.',
        0x90: 'A checksum of the non-resident names, or 0 for none.',
        0x9c: 'How many bytes the debug information takes.',
        0xa0: 'How many pages of instance data to load when it is.',
        0xa4: 'How many pages of instance data to load when first used.',
        0xac: 'How big a stack to give it.',
    };
    for (const f of header) {
        const term = terms[f.offset - at];
        if (term) f.term = term;
        if (!f.note && notes[f.offset - at]) f.note = notes[f.offset - at];
    }
    if (headerEnd - at === 0xc4) {
        if (os === 4)
            header.push(
                field('Reserved', at + 0xb0, 8, bytesLabel(8), 'Not used.'),
                field('Version resource at', at + 0xb8, 4, u(0xb8) || 'none', 'A Windows driver’s version information.'),
                field('Version resource', at + 0xbc, 4, bytesLabel(u(0xbc)), 'How many bytes the version information takes, its resource header included.'),
                field('Device ID', at + 0xc0, 2, `0x${hex(b.u16(at + 0xc0), 4)}`, 'Which driver it is, to Windows.'),
                field('DDK version', at + 0xc2, 2, `${data[at + 0xc3]}.${data[at + 0xc2].toString(16).padStart(2, '0')}`, 'The driver kit it was built with.')
            );
        else header.push(field('Reserved', at + 0xb0, 0x14, bytesLabel(0x14), 'Not used, but by Windows’ drivers.'));
    }
    fields.push({
        ...field(`${kind} header`, at, headerEnd - at, plural(objectCount, 'object'), 'What the program is, and where its tables and pages are.'),
        children: header.map((f) => (f.offset === at + 0x10 && f.length === 4 ? { ...f, children: moduleFlags } : f)),
    });

    // Sizes the header gives, checked before anything is read by them.
    // Microsoft's linker for drivers could make the pages in the file smaller: 28 of 49 real ones, for sound cards and
    // joysticks, have 512-byte pages, and page tables that add up only that way.
    if (kind === 'LE' && pageSize !== 4096 && !(os === 4 && pageSize === 512))
        problems.push(`It says its pages are ${bytesLabel(pageSize)}: ${os === 4 ? 'every driver’s are 4,096 or 512' : 'every LE program’s are 4,096'}.`);
    const pageShift = kind === 'LX' ? u(0x2c) : 0;
    if (kind === 'LX' && pageShift > 16) problems.push(`Its page offsets are said to be shifted by ${pageShift} bits, more than any page could need.`);
    const objects = objectTable && inFile(objectTable) ? Math.min(objectCount, Math.floor((data.length - objectTable) / 24)) : 0;
    if (objects < objectCount) problems.push(`It says it has ${plural(objectCount, 'object')}, but the object table ${objectTable ? 'has room for' : 'isn’t there, so it has'} ${objects}.`);
    const mapEntry = kind === 'LE' ? 4 : 8;
    const pageTable = fromHeader(0x48);
    const pages = pageTable && inFile(pageTable) ? Math.min(pageCount, Math.floor((data.length - pageTable) / mapEntry)) : 0;
    if (pages < pageCount) problems.push(`It says it has ${plural(pageCount, 'page')}, but the page table has room for ${pages}.`);

    // The objects.
    interface Obj {
        n: number;
        size: number;
        address: number;
        flags: number;
        first: number;
        count: number;
        /** How many of its pages the page table really has. */
        here: number;
    }
    const objectList: Obj[] = [];
    const objectFields: Field[] = [];
    for (let i = 0; i < objects; i++) {
        const e = objectTable + i * 24;
        const o: Obj = { n: i + 1, size: b.u32(e), address: b.u32(e + 4), flags: b.u32(e + 8), first: b.u32(e + 12), count: b.u32(e + 16), here: 0 };
        objectList.push(o);
        if (o.count && (o.first < 1 || o.first + o.count - 1 > pageCount))
            repeat('object pages', `Object ${o.n} is said to be pages ${o.first} to ${o.first + o.count - 1}, but there are ${plural(pageCount, 'page')}.`);
        objectFields.push({
            ...field(
                `Object ${o.n}`,
                e,
                24,
                `${bytesLabel(o.size)}, ${words(o.flags, OBJECT_FLAGS)}`,
                'One piece of the program as it’s laid out in memory: how big it is, where it goes, and which pages fill it.'
            ),
            term: 'Object Table entry',
            children: [
                field('Size in memory', e, 4, bytesLabel(o.size), 'How much memory it takes once loaded.', 'VIRTUAL SIZE', o.size),
                field('Address', e + 4, 4, `0x${hex(o.address)}`, 'Where it’s meant to be loaded: the fixups correct addresses if it goes elsewhere.', 'RELOC BASE ADDR'),
                {
                    ...field('Flags', e + 8, 4, words(o.flags, OBJECT_FLAGS), 'What it holds, and how it may be used.', 'OBJECT FLAGS', `0x${hex(o.flags)}`),
                    children: OBJECT_FLAGS.filter(([bit]) => o.flags & bit).map(([bit, w]) =>
                        field(w[0].toUpperCase() + w.slice(1), e + 8, 4, 'Yes', OBJECT_FLAG_NOTES[bit], undefined, `0x${hex(bit, 4)}`)
                    ),
                },
                field('First page', e + 12, 4, o.first, 'Its first page’s place in the page table, counting from 1.', 'PAGE TABLE INDEX'),
                field('Pages', e + 16, 4, o.count, 'How many pages it has, one after another in the page table.', '# PAGE TABLE ENTRIES'),
                field('Reserved', e + 20, 4, b.u32(e + 20), 'Should be 0.', 'RESERVED'),
            ],
        });
    }
    if (objects)
        fields.push({
            ...field('Object table', objectTable, objects * 24, plural(objects, 'object'), 'The pieces the program is made of: code, data, its stack.', 'Object Table'),
            children: objectFields,
        });
    const eipObject = u(0x18);
    if (eipObject && eipObject > objectList.length) problems.push(`It says it starts in object ${eipObject}, but it has ${plural(objectList.length, 'object')}.`);
    else if (eipObject && u(0x1c) >= objectList[eipObject - 1].size) problems.push(`It says it starts ${u(0x1c).toLocaleString('en-US')} bytes into object ${eipObject}, past its end.`);

    // The page table, and where each page is in the file.
    const pagesAt = base + u(0x80);
    interface Page {
        n: number;
        at: number;
        size: number;
        kind: number;
    }
    const pageList: Page[] = [];
    const pageFields: Field[] = [];
    for (let i = 0; i < pages; i++) {
        const e = pageTable + i * mapEntry;
        let page: Page;
        if (kind === 'LE') {
            const number = (data[e] << 16) | (data[e + 1] << 8) | data[e + 2];
            const flag = data[e + 3];
            page = { n: i + 1, at: pagesAt + (number - 1) * pageSize, size: number === pageCount ? u(0x2c) : pageSize, kind: flag };
            if (flag === 0 && (number < 1 || number > pageCount)) repeat('page number', `Page ${i + 1} is said to be page ${number} in the file, which has ${plural(pageCount, 'page')}.`);
            pageFields.push({
                ...field(
                    `Page ${i + 1}`,
                    e,
                    4,
                    flag === 0 ? `page ${number} in the file` : (PAGE_KINDS[flag] ?? `kind ${flag}`),
                    'Where one page of the program is in the file.',
                    'Object Page Table entry'
                ),
                children: [
                    field('Page number', e, 3, number, 'Which page of the file it is, counting from 1: 3 bytes, most significant first (unlike everything else here).', undefined, number),
                    field('Kind', e + 3, 1, PAGE_KINDS[flag] ?? `kind ${flag}`, '0 for a page in the file; the others as LX’s page flags.', undefined, flag),
                ],
            });
        } else {
            const off = b.u32(e) * 2 ** pageShift;
            const flag = b.u16(e + 6);
            page = { n: i + 1, at: flag === 1 ? base + u(0x4c) + off : pagesAt + off, size: b.u16(e + 4), kind: flag };
            pageFields.push({
                ...field(
                    `Page ${i + 1}`,
                    e,
                    8,
                    `${PAGE_KINDS[flag] ?? `kind ${flag}`}, ${bytesLabel(page.size)}`,
                    'Where one page of the program is in the file, and how much of it is there.',
                    'Object Page Table entry'
                ),
                children: [
                    field(
                        'Where',
                        e,
                        4,
                        b.u32(e),
                        `Where its bytes are, shifted left by the page offset shift, counting from the ${flag === 1 ? 'iterated pages' : 'data pages'}.`,
                        'PAGE DATA OFFSET'
                    ),
                    field('Size', e + 4, 2, bytesLabel(page.size), 'How many of its bytes are in the file.', 'DATA SIZE', page.size),
                    field('Kind', e + 6, 2, PAGE_KINDS[flag] ?? `kind ${flag}`, 'In the file, iterated (compressed), invalid, zeros, or a range.', 'FLAGS', flag),
                ],
            });
        }
        pageList.push(page);
    }
    if (pages)
        fields.push({
            ...field('Page table', pageTable, pages * mapEntry, plural(pages, 'page'), 'An entry for each page, in the order the objects use them.', 'Object Page Table'),
            children: pageFields,
        });
    // Each page is one object's, so all the objects' can't be more than there are: objects that share them would let a small
    // file ask for billions.
    let unshared = pageList.length;
    for (const o of objectList) {
        const there = o.first >= 1 ? Math.max(0, Math.min(o.count, pageList.length - (o.first - 1))) : 0;
        o.here = Math.min(there, unshared);
        unshared -= o.here;
        if (o.here < there)
            repeat('object sharing', `Object ${o.n} is said to have pages other objects already have: only ${o.here.toLocaleString('en-US')} of its ${there.toLocaleString('en-US')} are shown.`);
    }

    // Names: each a length, the name, and its number in the entry table, to a 0. The first is the module's own name.
    const names = (from: number, to: number, what: string): { name: string; ordinal: number; at: number }[] => {
        const out: { name: string; ordinal: number; at: number }[] = [];
        let p = from;
        while (p < to && data[p]) {
            const n = data[p];
            if (p + 1 + n + 2 > to) {
                problems.push(`The ${what} run past where they can be.`);
                break;
            }
            out.push({ name: b.ascii(p + 1, n), ordinal: b.u16(p + 1 + n), at: p });
            p += 1 + n + 2;
        }
        return out;
    };
    const resident = fromHeader(0x58);
    let moduleName = '';
    const exported = new Map<number, string>();
    if (inFile(resident)) {
        const limit = Math.min(data.length, fromHeader(0x5c) > resident ? fromHeader(0x5c) : data.length);
        const list = names(resident, limit, 'resident names');
        moduleName = list[0]?.name ?? '';
        for (const x of list.slice(1)) exported.set(x.ordinal, x.name);
        const end = list.length ? list.at(-1)!.at + 1 + list.at(-1)!.name.length + 2 + 1 : resident + 1;
        fields.push({
            ...field(
                'Resident names',
                resident,
                Math.min(data.length, end) - resident,
                moduleName || '(none)',
                'The module’s own name first, then the entry points it names, each with its number. They stay in memory while it’s loaded.',
                'Resident Name Table'
            ),
            children: [
                ...list
                    .map((x, i) =>
                        field(
                            i ? x.name : 'Module name',
                            x.at,
                            1 + x.name.length + 2,
                            i ? `entry ${x.ordinal}` : x.name,
                            i ? 'An entry point other modules can ask for by name.' : 'What other modules import from it by.'
                        )
                    )
                    .map((f) => ({
                        ...f,
                        children: nameParts(f.offset, f.length - 3, true),
                    })),
                ...(end <= data.length ? [field('End', end - 1, 1, 0, 'A name of no length ends the list.')] : []),
            ],
        });
    }
    const nonResident = u(0x88) ? base + u(0x88) : 0;
    if (inFile(nonResident) && u(0x8c)) {
        const len = Math.min(u(0x8c), data.length - nonResident);
        const list = names(nonResident, nonResident + len, 'non-resident names');
        for (const x of list.slice(1)) exported.set(x.ordinal, x.name);
        fields.push({
            ...field(
                'Non-resident names',
                nonResident,
                len,
                list[0]?.name ?? '',
                'More names, read from the file only when they’re asked for. The first describes the module.',
                'Non-resident Name Table'
            ),
            children: fillGaps(
                data,
                list.map((x, i) => ({
                    ...field(
                        x.name,
                        x.at,
                        1 + x.name.length + 2,
                        i ? `entry ${x.ordinal}` : 'The module’s description',
                        i ? 'An entry point other modules can ask for by name.' : 'What the module is, in its maker’s words.'
                    ),
                    children: nameParts(x.at, x.name.length, true),
                })),
                nonResident,
                nonResident + len,
                'Not read',
                'Past the last name.'
            ),
        });
    }

    // The entry table: bundles of entries in one object, each a count, a type, and (but for empty ones) the object.
    const entryTable = fromHeader(0x5c);
    const entryPoints: { ordinal: number; object: number; offset: number; forward?: string }[] = [];
    if (inFile(entryTable)) {
        let p = entryTable;
        let ordinal = 1;
        const bundles: Field[] = [];
        const sizes = [0, 3, 5, 5, 7];
        // Each bundle takes 2 bytes at least, so there can't be more than fit.
        for (let guard = 0; p < data.length && data[p] && guard < data.length; guard++) {
            const count = data[p];
            const type = data[p + 1] & 0x7f;
            if (type === 0) {
                bundles.push({
                    ...field(`Unused ${ordinal}–${ordinal + count - 1}`, p, 2, `${count} numbers skipped`, 'Numbers no entry point has.'),
                    children: [field('Count', p, 1, count, 'How many entry numbers to skip.', 'CNT'), field('Type', p + 1, 1, 'Unused', '0: no entry points, only numbers skipped.', 'TYPE', 0)],
                });
                ordinal += count;
                p += 2;
                continue;
            }
            if (type > 4) {
                problems.push(`The entry table has a bundle of type ${type}, which isn’t one: the rest of it wasn’t read.`);
                break;
            }
            const size = 4 + count * sizes[type];
            if (p + size > data.length) {
                problems.push('The entry table runs past the end of the file.');
                break;
            }
            const object = b.u16(p + 2);
            const each: Field[] = [];
            for (let i = 0; i < count; i++) {
                const e = p + 4 + i * sizes[type];
                const offsetIn = type === 3 ? b.u32(e + 1) : b.u16(e + 1);
                entryPoints.push(
                    type === 4
                        ? { ordinal: ordinal + i, object: 0, offset: 0, forward: `module ${b.u16(e + 1)}, ${data[e] & 1 ? `number ${b.u32(e + 3)}` : 'by name'}` }
                        : { ordinal: ordinal + i, object, offset: offsetIn }
                );
                const said = entryPoints.at(-1)!;
                if (budget.left > 0) {
                    const forward = type === 4;
                    const parts = [
                        {
                            ...field(
                                'Flags',
                                e,
                                1,
                                forward ? (data[e] & 1 ? 'By number' : 'By name') : data[e] & 1 ? 'Exported' : 'Only for the module itself',
                                forward ? 'Bit 0 set: the other module’s function is given by number.' : 'Bit 0 set: other modules may use it.',
                                'FLAGS',
                                `0x${hex(data[e], 2)}`
                            ),
                            ...(forward ? {} : { facts: [['Parameters', `${data[e] >> 3} (the top five bits), for calls from code with less privilege`]] as [string, string][] }),
                        },
                        ...(forward
                            ? [
                                  field('Module', e + 1, 2, b.u16(e + 1), 'Which of the imported modules has the function, counting from 1.', 'MOD ORD#'),
                                  field(
                                      'Function',
                                      e + 3,
                                      4,
                                      b.u32(e + 3),
                                      data[e] & 1 ? 'The function’s number in that module.' : 'Where the function’s name is in the imported names.',
                                      'OFFSET / ORDNUM'
                                  ),
                              ]
                            : [
                                  field('Offset', e + 1, type === 3 ? 4 : 2, `0x${hex(offsetIn)}`, 'Where it is, from the start of the object.', 'OFFSET', offsetIn),
                                  ...(type === 2 ? [field('Call gate', e + 3, 2, b.u16(e + 3), 'Room for the loader to keep a call gate’s selector in.', 'CALLGATE')] : []),
                              ]),
                    ];
                    budget.left -= 1 + parts.length;
                    each.push({
                        ...field(
                            exported.get(ordinal + i) ?? `Entry ${ordinal + i}`,
                            e,
                            sizes[type],
                            `${exported.has(ordinal + i) ? `entry ${ordinal + i}, ` : ''}${said.forward ?? `object ${object} + 0x${hex(offsetIn)}`}`,
                            forward ? 'An entry point that is really another module’s function.' : 'One entry point: a place in the program that code can go to by this number.'
                        ),
                        children: parts,
                    });
                } else if (each.at(-1)?.name !== 'Not broken down') each.push(notBrokenDown(e, p + size - e, 'The rest of the entries'));
            }
            bundles.push({
                ...field(
                    `Entries ${ordinal}–${ordinal + count - 1}`,
                    p,
                    size,
                    `${['', '16-bit', '286 call gates', '32-bit', 'forwarded'][type]}${type < 4 ? `, in object ${object}` : ''}`,
                    'Entry points of one kind, in one object.'
                ),
                children: [
                    field('Count', p, 1, count, 'How many entry points the bundle has.', 'CNT'),
                    field(
                        'Type',
                        p + 1,
                        1,
                        ['', '16-bit', '286 call gates', '32-bit', 'forwarded'][type],
                        'What kind of entry points they are: 1 16-bit, 2 286 call gates, 3 32-bit, 4 forwarded to another module.',
                        'TYPE',
                        data[p + 1]
                    ),
                    field('Object', p + 2, 2, type === 4 ? 'Reserved' : object, type === 4 ? 'Should be 0 for forwarders.' : 'Which object they’re all in, counting from 1.', 'OBJECT'),
                    {
                        ...field('Entries', p + 4, size - 4, `${count} of ${sizes[type]} bytes`, 'Each its flags, then where it is in the object (or, forwarded, which module and function).'),
                        children: each,
                    },
                ],
            });
            ordinal += count;
            p += size;
        }
        fields.push({
            ...field(
                'Entry table',
                entryTable,
                Math.min(data.length, p + 1) - entryTable,
                plural(entryPoints.length, 'entry point'),
                'The places in the program that code can go to by number: the functions it offers others, and any it uses this way itself.',
                'Entry Table'
            ),
            children: fillGaps(
                data,
                [...bundles, ...(p < data.length && !data[p] ? [field('End', p, 1, 0, 'A bundle of no entries ends the table.', 'CNT')] : [])],
                entryTable,
                Math.min(data.length, p + 1),
                'Not read',
                'Past a bundle that couldn’t be read.'
            ),
        });
    }

    // Imported modules and procedure names: lengths and names.
    const imports: string[] = [];
    const importTable = fromHeader(0x70);
    if (inFile(importTable) && u(0x74)) {
        let p = importTable;
        const list: Field[] = [];
        for (let i = 0; i < u(0x74) && p < data.length; i++) {
            const n = data[p];
            imports.push(b.ascii(p + 1, n));
            list.push({
                ...field(imports.at(-1)!, p, 1 + n, `module ${i + 1}`, 'A module it uses functions from. The fixups give it by this number.'),
                children: nameParts(p, n, false),
            });
            p += 1 + n;
        }
        fields.push({
            ...field(
                'Imported modules',
                importTable,
                Math.min(p, data.length) - importTable,
                imports.join(', '),
                'The modules it imports from, in the order the fixups number them.',
                'Import Module Name Table'
            ),
            children: list,
        });
    }
    // The names of the functions it imports by name: lengths and names, which the fixups point into. The fixup section ends
    // where they do.
    const fixupSectionEnd = fromHeader(0x68) && u(0x30) ? fromHeader(0x68) + u(0x30) : 0;
    let procEnd = 0;
    const procTable = fromHeader(0x78);
    if (imports.length && inFile(procTable)) {
        const ends = [fromHeader(0x7c), fixupSectionEnd, pagesAt, base + u(0x88), data.length].filter((x) => x > procTable);
        // To the last name: what's after it, to the next table, is padding (or not), for the caller's checks.
        let to = Math.min(...ends);
        while (to > procTable && data[to - 1] === 0) to--;
        procEnd = to;
        if (to > procTable) {
            const list: Field[] = [];
            for (let p = procTable; p < to;) {
                if (budget.left <= 0) {
                    list.push(notBrokenDown(p, to - p, 'The rest of the names'));
                    break;
                }
                const n = data[p] & 0x7f;
                if (p + 1 + n > to) {
                    list.push(field('Not read', p, to - p, bytesLabel(to - p), 'Not a whole name.'));
                    break;
                }
                budget.left -= 3;
                list.push({
                    ...field(b.ascii(p + 1, n) || '(no name)', p, 1 + n, `at ${p - procTable}`, 'A function’s name, which the fixups give by where it is in this table.'),
                    children: nameParts(p, n, false),
                });
                p += 1 + n;
            }
            fields.push({
                ...field('Imported names', procTable, to - procTable, plural(list.length, 'name'), 'The names of the functions it imports by name.', 'Import Procedure Name Table'),
                children: list,
            });
        }
    }

    // Fixups: for each page, where its records start in the record table (one more, where the last ends), then the records.
    const fixupPages = fromHeader(0x68);
    const fixupRecords = fromHeader(0x6c);
    let fixups = 0;
    const targetCounts = [0, 0, 0, 0];
    if (inFile(fixupPages, (pageCount + 1) * 4) && inFile(fixupRecords)) {
        const starts = Array.from({ length: pageCount + 1 }, (_, i) => b.u32(fixupPages + i * 4));
        fields.push({
            ...field('Fixup page table', fixupPages, (pageCount + 1) * 4, plural(pageCount, 'page'), 'Where each page’s fixups start in the records, and where the last ends.', 'Fixup Page Table'),
            ...(pageCount <= 20_000
                ? {
                      children: starts.map((v, i) =>
                          field(
                              i < pageCount ? `Page ${i + 1}` : 'End',
                              fixupPages + i * 4,
                              4,
                              v.toLocaleString('en-US'),
                              i < pageCount ? 'Where its fixups start in the fixup records.' : 'Where the last page’s fixups end.',
                              'OFFSET FOR PAGE'
                          )
                      ),
                  }
                : {}),
        });
        const records: Field[] = [];
        const owner = new Map<number, { object: number; start: number }>();
        for (const o of objectList) for (let k = 0; k < o.here; k++) owner.set(o.first + k, { object: o.n, start: k * pageSize });
        const byOrdinal = new Map(entryPoints.map((x) => [x.ordinal, x]));
        const context = {
            objects: objectList.length,
            modules: imports,
            procedure: (o: number) => {
                const p = procTable + o;
                if (!procTable || p >= Math.max(procEnd, procTable + 1) || !inFile(p, 1 + (data[p] & 0x7f))) return null;
                return b.ascii(p + 1, data[p] & 0x7f);
            },
            entry: (n: number) => {
                const x = byOrdinal.get(n);
                return x ? (exported.get(n) ?? x.forward ?? `object ${x.object} + 0x${hex(x.offset)}`) : null;
            },
            pageOf: (n: number) => owner.get(n) ?? null,
            problem: repeat,
            budget,
        };
        for (let i = 0; i < pageCount; i++) {
            const from = fixupRecords + starts[i];
            const to = fixupRecords + starts[i + 1];
            if (starts[i + 1] < starts[i] || to > data.length) {
                repeat(
                    'fixup page',
                    `The fixups for page ${i + 1} are said to run from ${starts[i].toLocaleString('en-US')} to ${starts[i + 1].toLocaleString('en-US')} in the records, which can’t be.`
                );
                continue;
            }
            if (to === from) continue;
            const read = fixupPage(b, i + 1, from, to, context);
            read.counts.forEach((n, k) => (targetCounts[k] += n));
            fixups += read.counts.reduce((n, v) => n + v, 0);
            records.push(read.field);
        }
        const end = fixupRecords + starts[pageCount];
        if (end > fixupRecords && end <= data.length)
            fields.push({
                ...field(
                    'Fixup records',
                    fixupRecords,
                    end - fixupRecords,
                    plural(fixups, 'fixup'),
                    'The places in each page that hold an address, for the loader to write once it knows where everything is.',
                    'Fixup Record Table'
                ),
                children: records,
            });
    } else if (u(0x30) && pageCount) problems.push('The fixup tables aren’t where the header says.');

    // OS/2's own tables: the resources, the directives and a checksum for each page. No file here had any, so they're as
    // IBM's description has them.
    const table = (o: number, count: number, size: number, name: string, term: string, note: string, entry: (p: number, i: number) => Field) => {
        const from = fromHeader(o);
        if (!from || !count) return;
        const fit = inFile(from) ? Math.min(count, Math.floor((data.length - from) / size)) : 0;
        if (fit < count) problems.push(`Its ${name.toLowerCase()} should have ${plural(count, 'entry', 'entries')}, but ${fit ? `only ${fit.toLocaleString('en-US')} fit` : 'isn’t in the file'}.`);
        if (!fit) return;
        const list: Field[] = [];
        for (let i = 0; i < fit; i++) {
            const p = from + i * size;
            if (budget.left <= 0) {
                list.push(notBrokenDown(p, (fit - i) * size, 'The rest of the table'));
                break;
            }
            const f = entry(p, i);
            budget.left -= 1 + (f.children?.length ?? 0);
            list.push(f);
        }
        fields.push({ ...field(name, from, fit * size, plural(fit, 'entry', 'entries'), note, term), children: list });
    };
    table(0x50, u(0x54), 14, 'Resource table', 'Resource Table', 'Where each resource (a bitmap, a message, a font) is in the objects.', (p, i) => ({
        ...field(`Resource ${i + 1}`, p, 14, `type ${b.u16(p)}, number ${b.u16(p + 2)}, ${bytesLabel(b.u32(p + 4))}`, 'One resource: what kind it is, its number, and where it is.'),
        children: [
            field('Type', p, 2, b.u16(p), 'What kind of resource it is.', 'TYPE ID'),
            field('Number', p + 2, 2, b.u16(p + 2), 'What the program asks for it by.', 'NAME ID'),
            field('Size', p + 4, 4, bytesLabel(b.u32(p + 4)), 'How many bytes it takes.', 'RESOURCE SIZE', b.u32(p + 4)),
            field('Object', p + 8, 2, b.u16(p + 8), 'Which object it’s in, counting from 1.', 'OBJECT'),
            field('Offset', p + 10, 4, `0x${hex(b.u32(p + 10))}`, 'Where it is, from the start of that object.', 'OFFSET', b.u32(p + 10)),
        ],
    }));
    const DIRECTIVES: Record<number, string> = { 1: 'Verify record', 2: 'Language', 3: 'Coprocessor needed', 4: 'Thread’s starting state' };
    table(0x60, u(0x64), 8, 'Module directives', 'Module Format Directives Table', 'More about the module, for loaders that know of it.', (p, i) => ({
        ...field(
            DIRECTIVES[b.u16(p) & 0x7fff] ?? `Directive ${i + 1}`,
            p,
            8,
            `${bytesLabel(b.u16(p + 2))} at ${b.u32(p + 4).toLocaleString('en-US')}`,
            'One directive: what it is, and where its data is.'
        ),
        children: [
            field(
                'Kind',
                p,
                2,
                DIRECTIVES[b.u16(p) & 0x7fff] ?? b.u16(p),
                'Which directive it is. The top bit set: its data stays in memory while the module is loaded.',
                'DIRECT #',
                `0x${hex(b.u16(p), 4)}`
            ),
            field('Size', p + 2, 2, bytesLabel(b.u16(p + 2)), 'How many bytes its data takes.', 'DATA LEN', b.u16(p + 2)),
            field('Data at', p + 4, 4, b.u32(p + 4), 'Where its data is: from the linear header when it stays in memory, otherwise from the program’s own DOS header.', 'DATA OFFSET'),
        ],
    }));
    table(0x7c, pageCount, 4, 'Page checksums', 'Per-Page Checksum', 'A checksum for each page, to tell whether it was changed.', (p, i) =>
        field(`Page ${i + 1}`, p, 4, `0x${hex(b.u32(p))}`, 'This page’s checksum.', 'CHECKSUM')
    );

    /** An iterated page: patterns, each with how many times to repeat it. */
    const iterated = (from: number, size: number): Field[] => {
        const out: Field[] = [];
        let made = 0;
        for (let p = from; p < from + size;) {
            const whole = p + 4 <= from + size;
            const [times, length] = whole ? [b.u16(p), b.u16(p + 2)] : [0, 0];
            if (budget.left <= 0 || p + 4 + length > from + size) {
                out.push(budget.left <= 0 ? notBrokenDown(p, from + size - p, 'The rest of the page') : field('Not read', p, from + size - p, bytesLabel(from + size - p), 'Not a whole pattern.'));
                break;
            }
            made += times * length;
            budget.left -= 4;
            out.push({
                ...field(
                    `Pattern ${out.length + 1}`,
                    p,
                    4 + length,
                    `${bytesLabel(length)}, ${times.toLocaleString('en-US')} times`,
                    `Bytes to repeat. With this one, ${bytesLabel(made)} of the page are filled.`,
                    'Iteration Record'
                ),
                children: [
                    field('Times', p, 2, times, 'How many times to write the pattern.', '#ITERATIONS'),
                    field('Length', p + 2, 2, bytesLabel(length), 'How long the pattern is.', 'DATA LENGTH', length),
                    ...(length ? [field('Pattern', p + 4, length, bytesLabel(length), 'The bytes to repeat.', 'DATA BYTES')] : []),
                ],
            });
            p += 4 + length;
        }
        return out;
    };

    // The pages, under the object each belongs to.
    const contents: Field[] = [];
    let dataEnd = pagesAt;
    for (const o of objectList) {
        const parts: Field[] = [];
        let first = -1;
        let last = -1;
        for (let k = 0; k < o.here; k++) {
            const page = pageList[o.first - 1 + k];
            if (!page || page.kind === 2 || page.kind === 3 || page.size === 0) continue;
            if (page.at < 0 || page.at + page.size > data.length) {
                repeat('page past', `Page ${page.n} (object ${o.n}) is said to be ${bytesLabel(page.size)} at ${page.at.toLocaleString('en-US')}, past the end of the file.`);
                continue;
            }
            parts.push({
                ...field(
                    `Page ${page.n}`,
                    page.at,
                    page.size,
                    `${bytesLabel(page.size)}${page.kind === 1 ? ', iterated' : ''}`,
                    page.kind === 1
                        ? 'A page kept as patterns to repeat, to take less room.'
                        : `Goes at 0x${hex((o.address + k * pageSize) >>> 0)} in memory${page.size < pageSize ? ', the rest of the page being zeros' : ''}. The fixups say which of its bytes are addresses.`
                ),
                ...(page.kind === 1 ? { children: iterated(page.at, page.size) } : {}),
            });
            if (first < 0 || page.at < first) first = page.at;
            last = Math.max(last, page.at + page.size);
            dataEnd = Math.max(dataEnd, page.at + page.size);
        }
        if (first < 0) continue;
        const what = o.flags & 4 ? 'code' : 'data';
        contents.push({
            ...field(
                `Object ${o.n}`,
                first,
                last - first,
                `${what}, ${bytesLabel(last - first)} in the file`,
                `${o.flags & 4 ? 'The processor’s instructions' : 'What the program works on'}, in pages of ${bytesLabel(pageSize)}.`
            ),
            children: fillGaps(data, parts, first, last, 'Not read', 'No page of this object is here.'),
        });
        entries.push({
            name: null,
            label: `${stem}-object-${o.n}-${what}.bin`,
            offset: first,
            size: last - first,
            data: data.subarray(first, last),
            meta: { Type: `Object ${o.n}: ${words(o.flags, OBJECT_FLAGS)}`, Address: `0x${hex(o.address)}` },
        });
    }
    fields.push(...contents);
    // Pages the page table has that are no object's, in runs. In real drivers with 512-byte pages, an object of one page can
    // be followed by 7 of them, holding whatever the linker had in memory: 4,096 bytes in all, a page in memory.
    const taken = new Set<number>();
    for (const o of objectList) for (let k = 0; k < o.here; k++) taken.add(pageList[o.first - 1 + k].at);
    for (let i = 0; i < pageList.length; i++) {
        const free = (x: Page | undefined) => x !== undefined && x.kind === 0 && x.size > 0 && !taken.has(x.at) && x.at >= pagesAt && x.at + x.size <= data.length;
        if (!free(pageList[i])) continue;
        const from = pageList[i];
        let to = from;
        while (free(pageList[i + 1]) && pageList[i + 1].at === to.at + to.size) to = pageList[++i];
        fields.push(
            field(
                from === to ? `Page ${from.n}` : `Pages ${from.n} to ${to.n}`,
                from.at,
                to.at + to.size - from.at,
                'Not part of any object',
                'The page table has this, but no object does, so it’s never loaded. It can hold whatever the linker had in memory when it wrote the file.'
            )
        );
        taken.add(from.at);
        dataEnd = Math.max(dataEnd, to.at + to.size);
    }
    const debugAt = u(0x98) ? base + u(0x98) : 0;
    if (inFile(debugAt, u(0x9c)) && u(0x9c)) {
        fields.push(field('Debug info', debugAt, u(0x9c), bytesLabel(u(0x9c)), 'For a debugger, in a form of its own.'));
        dataEnd = Math.max(dataEnd, debugAt + u(0x9c));
    }
    // A Windows driver's version information, after everything else: a resource as a 16-bit resource file holds one
    // (0xFF and its type, 16 for version; 0xFF and its number; memory flags; the size), then VS_VERSION_INFO in the code
    // page, as 16-bit programs keep it. Worked out from Windows 95 drivers: Internet Explorer 3's javasup.vxd,
    // ActiveMovie's quartz.vxd and NetMeeting's MNMVDD.386, whose header gives exactly the bytes to the end of the file.
    const versionAt = os === 4 && headerEnd - at === 0xc4 && u(0xb8) ? base + u(0xb8) : 0;
    const versionLength = versionAt ? u(0xbc) : 0;
    if (versionAt && versionLength) {
        if (!inFile(versionAt, versionLength)) problems.push(`Its version information is said to be ${bytesLabel(versionLength)} at ${versionAt.toLocaleString('en-US')}, past the end of the file.`);
        else {
            const shaped = versionLength >= 12 && data[versionAt] === 0xff && data[versionAt + 3] === 0xff;
            const type = shaped ? b.u16(versionAt + 1) : 0;
            const size = shaped ? b.u32(versionAt + 8) : 0;
            const info = shaped ? Math.min(size, versionLength - 12) : 0;
            const parts: Field[] = shaped
                ? [
                      field('Type', versionAt, 3, type === 16 ? '16 (version)' : type, 'Each 0xFF, then a number: a resource’s type and name given as numbers.'),
                      field('Number', versionAt + 3, 3, b.u16(versionAt + 4), 'The resource’s number: 0xFF, then the number.'),
                      field('Memory flags', versionAt + 6, 2, `0x${hex(b.u16(versionAt + 6), 4)}`, 'How 16-bit Windows was to keep it in memory. Not used.'),
                      field('Size', versionAt + 8, 4, bytesLabel(size), 'How many bytes the version information takes.'),
                      ...(info
                          ? [
                                {
                                    ...field('Version information', versionAt + 12, info, bytesLabel(info), 'The file’s version, its maker and what it’s for, as Windows shows them.'),
                                    children: readVersionInfo(data, versionAt + 12, info).fields,
                                },
                            ]
                          : []),
                  ]
                : [];
            fields.push({
                ...field('Version resource', versionAt, versionLength, bytesLabel(versionLength), 'What Windows shows on the driver’s Details tab.'),
                children: fillGaps(data, parts, versionAt, versionAt + versionLength, 'Not read', 'Not laid out as a resource is.'),
            });
            if (!shaped) problems.push('Its version information doesn’t start with a resource’s header, as Windows drivers’ do.');
            else if (type !== 16) problems.push(`Its version information is said to be a resource of type ${type}, not 16, Windows’ type for version information.`);
            else if (size + 12 !== versionLength)
                problems.push(`Its version information says it’s ${bytesLabel(size)}, but the header gives it ${bytesLabel(versionLength - 12)} after the resource’s header.`);
            if (info)
                entries.push({
                    name: null,
                    label: `${stem}-version.bin`,
                    offset: versionAt + 12,
                    size: info,
                    data: data.subarray(versionAt + 12, versionAt + 12 + info),
                    meta: { Type: 'Version information' },
                    format: 'version',
                });
            dataEnd = Math.max(dataEnd, versionAt + versionLength);
        }
    }
    for (const { text, more } of repeated.values()) problems.push(more ? `${text} There ${more === 1 ? 'is 1 more' : `are ${more} more`} like it.` : text);

    // A DOS extender's program, when the caller found one (bound before it, or as its stub), whatever system it names: Watcom's
    // linker marks DOS/4GW programs as for OS/2, as TD's and Counterstrike's show, and DOS/32A's are LX. Otherwise OS/2 2.0
    // and later run LX, and an LE that isn't a Windows driver is a DOS extender's.
    const what = extender ? `32-bit DOS program, for ${extender}` : os === 4 ? 'Windows driver (VxD)' : kind === 'LX' ? 'OS/2 program' : '32-bit DOS program, for a DOS extender';
    const rows: TableRow[] = objectList.map((o) => ({
        group: o.flags & 4 ? 'Code' : 'Data',
        cells: { object: String(o.n), size: String(o.size), address: `0x${hex(o.address)}`, flags: words(o.flags, OBJECT_FLAGS), pages: String(o.count) },
    }));
    const targets = targetCounts
        .map((n, i) => [n, TARGETS[i]] as const)
        .filter(([n]) => n)
        .map(([n, t]) => `${n.toLocaleString('en-US')} ${t}`)
        .join(', ');
    return {
        kind,
        fields,
        entries,
        summary: [
            ...(moduleName ? [['Module', moduleName] as [string, string]] : []),
            [
                'For',
                `${(extender || (kind === 'LE' && os !== 4)) && os === 1 ? `${extender || 'a DOS extender'} (the header says OS/2, as DOS extenders’ linkers mark them)` : (SYSTEMS[os] ?? `system ${os}`)}, ${CPUS[b.u16(at + 8)] ?? 'a processor'} or later`,
            ],
            ['Objects', objectList.map((o) => `${o.flags & 4 ? 'code' : 'data'} (${bytesLabel(o.size)})`).join(', ') || 'none'],
            ['Starts', eipObject ? `object ${eipObject} + 0x${hex(u(0x1c))}` : 'nowhere: it’s a library'],
            ...(entryPoints.length ? [['Entry points', `${entryPoints.length.toLocaleString('en-US')}${exported.size ? `, ${exported.size} named` : ''}`] as [string, string]] : []),
            ...(imports.length ? [['Imports from', imports.join(', ')] as [string, string]] : []),
            [
                'Fixups',
                fixups
                    ? targetCounts.filter((n) => n).length === 1
                        ? `${fixups.toLocaleString('en-US')}, all ${TARGETS[targetCounts.findIndex((n) => n)]}`
                        : `${fixups.toLocaleString('en-US')}: ${targets}`
                    : 'none',
            ],
        ],
        rows,
        name: moduleName,
        end: dataEnd,
        problems,
        what,
    };
}
