import { Bytes, bytesLabel, field, hex } from '../core/bytes';
import type { Field } from '../core/types';

/**
 * The structures of a 16-bit Windows or OS/2 module (NE), each field named and explained, for ne.ts. The header's
 * fields are named as winnt.h names IMAGE_OS2_HEADER's (ne_magic … ne_expver); the segment table's, resource table's
 * and relocations' as Microsoft's newexe.h, in the Windows and OS/2 SDKs, names them (ns_, rs_, rt_, rn_, nr_). What each
 * means is from Microsoft's "Executable-File Header Format" (the Windows 3.1 SDK), mirrored at https://wiki.osdev.org/NE.
 */

const h = (v: number, digits: number) => `0x${hex(v, digits)}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

export const NE_SYSTEMS: Record<number, string> = { 0: 'unknown', 1: 'OS/2', 2: 'Windows', 3: 'European MS-DOS 4', 4: 'Windows 386', 5: 'Borland Operating System Services' };

/** A flag: its bit, its name in words, the spec's name for it (or none), and what it means when set. */
type Flag = [number, string, string | undefined, string];

const MODULE_FLAGS: Flag[] = [
    [0x0001, 'One data segment, shared', undefined, 'Every instance shares one data segment: a library’s usual way.'],
    [0x0002, 'A data segment per instance', undefined, 'Each instance gets its own copy of the data segment: a program’s usual way.'],
    [0x0004, 'Initialized per process', undefined, 'A library whose start-up code runs for each program that loads it.'],
    [0x0008, 'Protected mode only', undefined, 'It runs only in protected mode, not in Windows’ real mode.'],
    [0x0010, '8086 instructions', undefined, 'Its code uses the 8086’s instructions.'],
    [0x0020, '80286 instructions', undefined, 'Its code uses the 80286’s instructions.'],
    [0x0040, '80386 instructions', undefined, 'Its code uses the 80386’s instructions.'],
    [0x0080, 'Floating point', undefined, 'Its code uses the floating-point processor’s instructions.'],
    [0x0800, 'Loads itself', undefined, 'Its first segment holds code that loads the rest, instead of Windows.'],
    [0x2000, 'Linked with errors', undefined, 'The linker found errors: it can’t be run.'],
    [0x8000, 'Library', undefined, 'A library (a DLL or driver), not a program.'],
];

const OTHER_FLAGS: Flag[] = [
    [0x01, 'Long file names', undefined, 'It works with OS/2’s long file names.'],
    [0x02, 'Protected mode (Windows 2)', undefined, 'It runs in Windows 2’s protected mode.'],
    [0x04, 'Proportional fonts (Windows 2)', undefined, 'It uses Windows 2’s proportional fonts.'],
    [0x08, 'Fast-load area', undefined, 'It has a fast-load (gang-load) area: its segments to read in one go.'],
];

export const SEGMENT_FLAGS: Flag[] = [
    [0x0001, 'Data', 'NSDATA', 'A data segment; when clear, a code segment.'],
    [0x0008, 'Iterated', 'NSITER', 'Its bytes are repeated blocks, to be expanded as it loads.'],
    [0x0010, 'Movable', 'NSMOVE', 'Windows may move it in memory; when clear, it stays put.'],
    [0x0020, 'Shared', 'NSSHARED', 'One copy is shared by every instance (pure).'],
    [0x0040, 'Preloaded', 'NSPRELOAD', 'Loaded when the module is, not when first used.'],
    [0x0080, 'Read-only or run-only', 'NSEXRD', 'A data segment that can’t be written, or a code segment that can’t be read.'],
    [0x0100, 'Has relocations', 'NSRELOC', 'Its relocation records follow its bytes in the file.'],
    [0x1000, 'Discardable', 'NSDISCARD', 'Windows may throw it away when memory runs short, and load it again when it’s needed.'],
];

const RESOURCE_FLAGS: Flag[] = [
    [0x0010, 'Movable', undefined, 'Windows may move it in memory.'],
    [0x0020, 'Shared', undefined, 'One copy is shared by every instance (pure).'],
    [0x0040, 'Preloaded', undefined, 'Loaded when the module is, not when first used.'],
    [0x1000, 'Discardable', undefined, 'Windows may throw it away when memory runs short, and load it again when it’s needed.'],
];

/** Each named flag set in `value`, in words. */
export const flagWords = (value: number, flags: Flag[]) =>
    flags
        .filter(([bit]) => (value & bit) === bit)
        .map(([, n]) => n)
        .join(', ') || 'None';

/** A field of flags, with one for each flag (all, or only those set) over the same bytes, and one for any bits unnamed. */
function flagsField(name: string, at: number, length: number, value: number, flags: Flag[], note: string, term: string, all = true, more: Field[] = [], handled = 0): Field {
    const known = flags.reduce((m, [bit]) => m | bit, handled);
    const children = flags
        .filter(([bit]) => all || (value & bit) === bit)
        .map(([bit, plain, t, meaning]) => field(plain, at, length, (value & bit) === bit ? 'Yes' : 'No', meaning, t, (value & bit) === bit ? h(bit, length * 2) : '0'));
    children.push(...more);
    const other = value & ~known;
    if (other) children.push(field('Other bits', at, length, h(other, length * 2), 'Bits these flags don’t give a meaning: they should be 0.'));
    return { ...field(name, at, length, flagWords(value, flags), note, term, h(value, length * 2)), children };
}

/** IMAGE_OS2_HEADER: the NE header, 64 bytes. `ne` is where it is; offsets in it count from there. */
export function neHeader(b: Bytes, ne: number): Field {
    const u8 = (o: number) => b.u8(ne + o);
    const u16 = (o: number) => b.u16(ne + o);
    const os = u8(0x36);
    const flags = u16(0x0c);
    const app = (flags >> 8) & 3;
    const table = (o: number, name: string, what: string, term: string) =>
        field(name, ne + o, 2, `${u16(o).toLocaleString('en-US')} (at ${(ne + u16(o)).toLocaleString('en-US')})`, `Where ${what} is, counting from the NE header.`, term, h(u16(o), 4));
    return {
        ...field('NE header', ne, 64, `for ${NE_SYSTEMS[os] ?? `system ${os}`}`, 'What the module is, and where its tables are.', 'IMAGE_OS2_HEADER'),
        children: [
            field('Signature', ne, 2, '"NE"', 'Marks a 16-bit Windows or OS/2 module ("New Executable").', 'ne_magic', '0x454E'),
            field('Linker version', ne + 2, 1, u8(2), 'The version of the linker that made it.', 'ne_ver'),
            field('Linker revision', ne + 3, 1, u8(3), 'Its revision.', 'ne_rev'),
            table(0x04, 'Entry table at', 'the entry table', 'ne_enttab'),
            field('Entry table size', ne + 6, 2, bytesLabel(u16(6)), 'How many bytes the entry table takes.', 'ne_cbenttab', u16(6)),
            field('Checksum', ne + 8, 4, b.u32(ne + 8) ? h(b.u32(ne + 8), 8) : 'Not set', 'A 32-bit checksum of the file. Nothing checks it.', 'ne_crc', h(b.u32(ne + 8), 8)),
            flagsField(
                'Flags',
                ne + 0x0c,
                2,
                flags,
                MODULE_FLAGS,
                'What kind of module it is, and how its data is kept.',
                'ne_flags',
                false,
                app
                    ? [
                          field(
                              'OS/2 application type',
                              ne + 0x0c,
                              2,
                              ['', 'Full screen, not for the Presentation Manager', 'Runs in a Presentation Manager window', 'Uses the Presentation Manager'][app],
                              'Bits 8 and 9: how an OS/2 program shows itself.',
                              undefined,
                              h(app << 8, 4)
                          ),
                      ]
                    : [],
                0x0300
            ),
            field('Data segment', ne + 0x0e, 2, u16(0x0e) || 'None', 'Which segment (counting from 1) is its own data segment, DS when it runs.', 'ne_autodata'),
            field('Heap', ne + 0x10, 2, bytesLabel(u16(0x10)), 'How big a local heap to start with, in its data segment.', 'ne_heap', u16(0x10)),
            field('Stack', ne + 0x12, 2, bytesLabel(u16(0x12)), 'How big a stack to give it, in its data segment.', 'ne_stack', u16(0x12)),
            field(
                'Entry point (CS:IP)',
                ne + 0x14,
                4,
                u16(0x16) ? `segment ${u16(0x16)}, offset ${h(u16(0x14), 4)}` : 'None',
                'Where it starts running: the offset first, then the segment, counting from 1.',
                'ne_csip',
                h(b.u32(ne + 0x14), 8)
            ),
            field(
                'Stack (SS:SP)',
                ne + 0x18,
                4,
                u16(0x1a) ? `segment ${u16(0x1a)}, offset ${h(u16(0x18), 4)}` : 'None',
                'Where its stack starts: the offset first (0 for the top of the data segment), then the segment.',
                'ne_sssp',
                h(b.u32(ne + 0x18), 8)
            ),
            field('Segments', ne + 0x1c, 2, u16(0x1c), 'How many entries the segment table has.', 'ne_cseg'),
            field('Imported modules', ne + 0x1e, 2, u16(0x1e), 'How many entries the module reference table has.', 'ne_cmod'),
            field('Non-resident names size', ne + 0x20, 2, bytesLabel(u16(0x20)), 'How many bytes the non-resident names take.', 'ne_cbnrestab', u16(0x20)),
            table(0x22, 'Segment table at', 'the segment table', 'ne_segtab'),
            table(0x24, 'Resource table at', 'the resource table', 'ne_rsrctab'),
            table(0x26, 'Resident names at', 'the resident names', 'ne_restab'),
            table(0x28, 'Module references at', 'the module reference table', 'ne_modtab'),
            table(0x2a, 'Imported names at', 'the imported names', 'ne_imptab'),
            field(
                'Non-resident names at',
                ne + 0x2c,
                4,
                b.u32(ne + 0x2c).toLocaleString('en-US'),
                'Where the non-resident names are: unlike the other tables, counting from the start of the file.',
                'ne_nrestab',
                h(b.u32(ne + 0x2c), 8)
            ),
            field('Movable entry points', ne + 0x30, 2, u16(0x30), 'How many of its entry points are in movable segments.', 'ne_cmovent'),
            field(
                'Segment alignment',
                ne + 0x32,
                2,
                `${bytesLabel(2 ** Math.min(u16(0x32), 31))}`,
                'Segments start at multiples of 2 to this power; their offsets in the segment table count in those units. 0 means 9 (512 bytes).',
                'ne_align',
                u16(0x32)
            ),
            field('Resource segments', ne + 0x34, 2, u16(0x34), 'How many resource segments it has (OS/2).', 'ne_cres'),
            field('Target system', ne + 0x36, 1, NE_SYSTEMS[os] ?? `system ${os}`, 'The system it’s for.', 'ne_exetyp', os),
            flagsField('Other flags', ne + 0x37, 1, u8(0x37), OTHER_FLAGS, 'More about what it needs.', 'ne_flagsothers'),
            field('Fast-load area at', ne + 0x38, 2, u16(0x38), 'Where its fast-load area starts, in units of the segment alignment (Windows); in OS/2, where its return thunks are.', 'ne_pretthunks'),
            field('Fast-load area size', ne + 0x3a, 2, u16(0x3a), 'How long the fast-load area is, in the same units (Windows); in OS/2, where its segment reference bytes are.', 'ne_psegrefbytes'),
            field('Code swap area', ne + 0x3c, 2, bytesLabel(u16(0x3c)), 'The least room needed for swapping its code.', 'ne_swaparea', u16(0x3c)),
            field(
                'Windows version',
                ne + 0x3e,
                2,
                u8(0x3f) ? `${u8(0x3f)}.${u8(0x3e).toString().padStart(2, '0')}` : 'Not given',
                'The version of Windows it expects: the minor part first, then the major.',
                'ne_expver',
                h(u16(0x3e), 4)
            ),
        ],
    };
}

/** new_seg: a segment table entry, 8 bytes. */
export function segmentEntry(b: Bytes, e: number, n: number, shift: number): Field {
    const sector = b.u16(e);
    const size = b.u16(e + 2);
    const flags = b.u16(e + 4);
    const min = b.u16(e + 6);
    return {
        ...field(`Segment ${n}`, e, 8, `${flags & 1 ? 'data' : 'code'}, ${bytesLabel(size || (sector ? 0x10000 : 0))}`, flagWords(flags, SEGMENT_FLAGS), 'new_seg'),
        children: [
            field(
                'Where',
                e,
                2,
                sector ? (sector * 2 ** shift).toLocaleString('en-US') : 'Not in the file',
                'Where its bytes are, in units of the segment alignment; 0 when it has none in the file (it starts as zeros).',
                'ns_sector',
                sector
            ),
            field('Size in the file', e + 2, 2, bytesLabel(size || (sector ? 0x10000 : 0)), 'How many of its bytes are in the file; 0 means 64 KB.', 'ns_cbseg', size),
            flagsField('Flags', e + 4, 2, flags, SEGMENT_FLAGS, 'What it holds, and how Windows treats it.', 'ns_flags', true, [], 0x0c06),
            field('Size in memory', e + 6, 2, bytesLabel(min || 0x10000), 'How much memory to give it; 0 means 64 KB.', 'ns_minalloc', min),
        ],
    };
}

/** rs_align and the type and name information of the resource table. */
export function resourceAlign(b: Bytes, at: number): Field {
    return field('Alignment', at, 2, bytesLabel(2 ** Math.min(b.u16(at), 31)), 'Resources start at multiples of 2 to this power; their offsets and sizes count in those units.', 'rs_align', b.u16(at));
}

export function resourceType(b: Bytes, p: number, typeName: string, count: number, names: Field[]): Field {
    const id = b.u16(p);
    return {
        ...field(typeName, p, 8 + count * 12, plural(count, 'resource'), 'A type of resource, and an entry for each resource of it.', 'rsrc_typeinfo'),
        children: [
            field('Type', p, 2, typeName, id & 0x8000 ? 'The top bit set: a number, in the low 15 bits.' : 'The top bit clear: a name, this far into the resource table.', 'rt_id', h(id, 4)),
            field('Count', p + 2, 2, count, 'How many resources of this type follow.', 'rt_nres'),
            field('Reserved', p + 4, 4, h(b.u32(p + 4), 8), 'Where Windows keeps the type’s loader once loaded: 0 in the file.', 'rt_proc'),
            ...names,
        ],
    };
}

export function resourceEntry(b: Bytes, e: number, name: string, shift: number): Field {
    const id = b.u16(e + 6);
    const flags = b.u16(e + 4);
    return {
        ...field(name, e, 12, bytesLabel(b.u16(e + 2) * 2 ** shift), undefined, 'rsrc_nameinfo'),
        children: [
            field('Where', e, 2, (b.u16(e) * 2 ** shift).toLocaleString('en-US'), 'Where its bytes are, in units of the resource alignment.', 'rn_offset', b.u16(e)),
            field('Size', e + 2, 2, bytesLabel(b.u16(e + 2) * 2 ** shift), 'How many bytes it takes, in the same units.', 'rn_length', b.u16(e + 2)),
            flagsField('Flags', e + 4, 2, flags, RESOURCE_FLAGS, 'How Windows treats it in memory.', 'rn_flags', true, [], 0xef8f),
            field('Name', e + 6, 2, name, id & 0x8000 ? 'The top bit set: a number, in the low 15 bits.' : 'The top bit clear: a name, this far into the resource table.', 'rn_id', h(id, 4)),
            field('Handle', e + 8, 2, b.u16(e + 8), 'Where Windows keeps it once loaded: 0 in the file.', 'rn_handle'),
            field('Usage', e + 10, 2, b.u16(e + 10), 'How many times it’s in use, once loaded: 0 in the file.', 'rn_usage'),
        ],
    };
}

/** A name in a names table: a length, the name, then the entry point it names. `first` for the module's own name. */
export function nameEntry(b: Bytes, at: number, name: string, ordinal: number, first: string | null): Field {
    const n = b.u8(at);
    return {
        ...field(first ?? (name || '(empty)'), at, 1 + n + 2, first ? name : `entry ${ordinal}`),
        children: [
            field('Length', at, 1, n, 'How many characters the name has.'),
            field('Name', at + 1, n, `"${name}"`, first ? 'The module’s own name.' : 'The name of an entry point.'),
            field(
                'Entry point',
                at + 1 + n,
                2,
                ordinal,
                first ? 'For the first name, 0: it names the module, not an entry point.' : 'Which entry point it names: its place in the entry table, from 1.'
            ),
        ],
    };
}

/**
 * The entry table: bundles of entry points, each a count, a kind (0 none, 0xFF in movable segments, or the segment they
 * are in) and the entries: 3 bytes each in a fixed segment (flags, offset), 6 in a movable one (flags, INT 3Fh, segment,
 * offset). Returns the bundles as fields, and how many entry points there are.
 */
export function entryTable(b: Bytes, from: number, to: number, budget: { left: number }): { fields: Field[]; count: number; end: number } {
    const out: Field[] = [];
    let p = from;
    let ordinal = 1;
    let count = 0;
    while (p + 1 <= to && b.u8(p)) {
        const n = b.u8(p);
        const kind = b.u8(p + 1);
        const size = kind === 0 ? 0 : kind === 0xff ? 6 : 3;
        const end = p + 2 + n * size;
        if (end > to) break;
        const head = [
            field('Count', p, 1, n, 'How many entry points the bundle has.'),
            field(
                'Kind',
                p + 1,
                1,
                kind === 0 ? 'None: numbers skipped' : kind === 0xff ? 'In movable segments' : `In segment ${kind}`,
                '0 skips that many numbers; 0xFF means each entry says its segment, which Windows may move; anything else is the fixed segment they’re all in.',
                undefined,
                h(kind, 2)
            ),
        ];
        const entries: Field[] = [];
        if (size && budget.left >= n * 4) {
            budget.left -= n * 4;
            for (let i = 0; i < n; i++) {
                const e = p + 2 + i * size;
                const flags = b.u8(e);
                const words = flags >> 3;
                const what = `${flags & 1 ? 'exported' : 'not exported'}${flags & 2 ? ', uses the shared data segment' : ''}${words ? `, ${plural(words, 'parameter word')}` : ''}`;
                const flagField = field(
                    'Flags',
                    e,
                    1,
                    what,
                    'Bit 0: exported. Bit 1: uses the shared data segment. Bits 3 to 7: how many words of parameters it takes, for a ring change.',
                    undefined,
                    h(flags, 2)
                );
                entries.push({
                    ...field(`Entry ${ordinal + i}`, e, size, kind === 0xff ? `segment ${b.u8(e + 3)}, offset ${h(b.u16(e + 4), 4)}` : `offset ${h(b.u16(e + 1), 4)}`, what),
                    children:
                        kind === 0xff
                            ? [
                                  flagField,
                                  field(
                                      'INT 3Fh',
                                      e + 1,
                                      2,
                                      b.u16(e + 1) === 0x3fcd ? 'CD 3F' : h(b.u16(e + 1), 4),
                                      'An instruction to call Windows’ loader: the code that loads the segment if it isn’t in memory.'
                                  ),
                                  field('Segment', e + 3, 1, b.u8(e + 3), 'Which segment it’s in, counting from 1.'),
                                  field('Offset', e + 4, 2, h(b.u16(e + 4), 4), 'Where in that segment.'),
                              ]
                            : [flagField, field('Offset', e + 1, 2, h(b.u16(e + 1), 4), 'Where in the bundle’s segment.')],
                });
            }
        }
        if (size) count += n;
        out.push({
            ...field(kind === 0 ? `Unused ${ordinal}–${ordinal + n - 1}` : `Entries ${ordinal}–${ordinal + n - 1}`, p, end - p, kind === 0 ? `${n} numbers skipped` : plural(n, 'entry point')),
            children: [...head, ...entries],
        });
        ordinal += n;
        p = end;
    }
    if (p < to && b.u8(p) === 0) out.push(field('End', p, 1, 0, 'A bundle of 0 entry points: the end of the table.'));
    return { fields: out, count, end: Math.min(to, p + 1) };
}

const SOURCES: Record<number, [string, string]> = {
    0: ['A low byte', 'NRSBYTE'],
    2: ['A segment', 'NRSSEG'],
    3: ['A far pointer (segment and offset)', 'NRSPTR'],
    5: ['An offset', 'NRSOFF'],
    11: ['A 48-bit pointer', 'NRSPTR48'],
    13: ['A 32-bit offset', 'NRSOFF32'],
};
const TARGETS: [string, string][] = [
    ['Inside the module', 'NRRINT'],
    ['Imported by number', 'NRRORD'],
    ['Imported by name', 'NRRNAM'],
    ['An operating system fixup', 'NRROSF'],
];

/**
 * new_rlc: a segment's relocation records, after its bytes: a count, then 8 bytes each: what to change (its kind, the
 * target's kind, and where in the segment), then what it points to. `module` names the imported modules (from 1).
 */
export function relocations(b: Bytes, at: number, count: number, module: (n: number) => string, importName: (offset: number) => string, budget: { left: number }): Field[] {
    const out: Field[] = [field('Count', at, 2, count, 'How many relocation records follow.')];
    if (budget.left < count * 6) return out;
    budget.left -= count * 6;
    for (let i = 0; i < count; i++) {
        const r = at + 2 + i * 8;
        const source = b.u8(r);
        const flags = b.u8(r + 1);
        const target = flags & 3;
        const [what, sterm] = SOURCES[source] ?? [`Kind ${source}`, 'nr_stype'];
        const [to, tterm] = TARGETS[target];
        const [a, c] = [b.u16(r + 4), b.u16(r + 6)];
        const targetFields =
            target === 0
                ? b.u8(r + 4) === 0xff
                    ? [
                          field('Movable segment', r + 4, 2, '0xFF', 'In a movable segment: the next field is an entry point’s number.'),
                          field('Entry point', r + 6, 2, c, 'Which entry point it points to.'),
                      ]
                    : [field('Segment', r + 4, 2, b.u8(r + 4), 'The fixed segment it points into, counting from 1.'), field('Offset', r + 6, 2, h(c, 4), 'Where in that segment.')]
                : target === 3
                  ? [field('Fixup', r + 4, 2, a, 'Which floating-point fixup it is, for code that may run without a coprocessor.'), field('Reserved', r + 6, 2, c, 'Should be 0.')]
                  : [
                        field('Module', r + 4, 2, `${a}, ${module(a)}`, 'Which imported module, counting from 1 in the module reference table.'),
                        target === 1
                            ? field('Number', r + 6, 2, c, 'The function’s number (ordinal) in that module.')
                            : field('Name at', r + 6, 2, `${c}, "${importName(c)}"`, 'Where the function’s name is, in the imported names.'),
                    ];
        const label =
            target === 0 ? (b.u8(r + 4) === 0xff ? `entry ${c}` : `segment ${b.u8(r + 4)}:${h(c, 4)}`) : target === 3 ? `fixup ${a}` : `${module(a)}.${target === 1 ? `#${c}` : importName(c)}`;
        out.push({
            ...field(`At ${h(b.u16(r + 2), 4)}`, r, 8, `${what}, to ${label}`, flags & 4 ? 'Additive: the target is added to what’s there.' : undefined, 'new_rlc'),
            children: [
                field('Kind', r, 1, what, 'What is at the place to change.', sterm, source),
                field(
                    'Flags',
                    r + 1,
                    1,
                    `${to}${flags & 4 ? ', additive' : ''}`,
                    'Bits 0 and 1: what it points to. Bit 2 (NRADD): add the target to what’s there, rather than chain.',
                    tterm,
                    h(flags, 2)
                ),
                field(
                    'Where',
                    r + 2,
                    2,
                    h(b.u16(r + 2), 4),
                    flags & 4 ? 'Where in the segment the place is.' : 'Where in the segment the first place is: each holds where the next is, to 0xFFFF.',
                    'nr_soff'
                ),
                ...targetFields,
            ],
        });
    }
    return out;
}
