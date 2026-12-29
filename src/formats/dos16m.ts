import { Bytes, bytesLabel, field, fillGaps } from '../core/bytes';
import { Budget, FieldReader, h, n as number, plural, within } from '../core/field-reader';
import type { Entry, Field, TableRow } from '../core/types';
import { readLinear } from './linear';
import { type Flag, flagsField } from './pe-fields';

/**
 * Rational Systems' DOS/16M, and DOS/4GW, the DOS extender built on it that Watcom C shipped and most 32-bit DOS games
 * of the 1990s ran under: a DOS program (the loader, which switches the processor into protected mode) with the
 * extender's own modules bound after it, each in DOS/16M's format, then the program they run.
 *
 * Each module starts with a 176-byte header: "BW", then fields laid out as an MZ header's (the size in 512-byte
 * pages, memory, the stack, where it starts), then DOS/16M's own (where the next header is, from the start of the
 * file; the selectors and memory it wants; its options and flags), and the module's name. The extender's modules have
 * names ending .EXP: VMM.EXP (virtual memory), 4GWPRO.EXP (DOS/4GW Professional itself), CFG4GPRO.EXP (its settings).
 * After the last, the program itself: a DOS header whose newer-header field points to its 32-bit code, a Linear
 * Executable ("LE"), read as linear.ts reads them.
 *
 * After the header comes the descriptor table: 8 bytes for each segment (its size, what it is, and how much memory it
 * takes), from the first selector the header names to the last. Then the segments themselves, one after another in the
 * same order, a segment of size 0 taking nothing. The last ones, from the header's first relocation selector on, are the
 * places in the others that hold a selector: for each selector, how many places, then their offsets.
 *
 * The header's fields are from Open Watcom's exe16m.h, and what follows it from its wdump (https://github.com/open-watcom/
 * open-watcom-v2, bld/watcom/h and bld/exedump/c/d16mexe.c; Sybase Open Watcom Public License, so facts only); in the
 * modules below, the segments end exactly where the next module starts. That the modules chain this way, and end with the bound program,
 * was worked out from the files: Tiberian Dawn's and Counterstrike's README.EXE and _SETUP.EXE, Counterstrike's
 * LICENSE.EXE.
 */

const HEADER = 0xb0;

const EXP_FLAGS: Flag[] = [
    [0x0001, 'Selectors given when loaded', 'ef_auto', 'Its segments can be anywhere in the processor’s table: the places that name them are corrected when it’s loaded.'],
    [0x0002, 'A package', 'ef_package', 'It’s a part for other programs to use, not a program of its own.'],
    [0x0004, 'Stack not kept low', 'ef_nobigfoot', 'Its stack doesn’t have to be in the memory DOS can reach.'],
    [0x2000, 'Shares its data', 'ef_sharedata', 'Every program that uses it has the same data, not a copy.'],
    [0x4000, 'Can be shared', 'ef_shareable', 'One copy does for several programs.'],
    [0x8000, 'For DOS/4G', 'ef_dos4g', 'It’s part of DOS/4G, or needs it.'],
];
const OPTIONS: Flag[] = [
    [0x0002, 'Doesn’t look for VCPI', 'OPT_NOVCPI', 'VCPI is how a memory manager such as EMM386 lets others into protected mode.'],
    [0x0004, 'Allows polling the keyboard', 'OPT_KEYBOARD', 'Waiting for a key in a loop isn’t held back.'],
    [0x0008, 'Allows overloading', 'OPT_OVERLOAD', 'More may be loaded than there’s memory for.'],
    [0x0010, 'INT 10h option', 'OPT_INT10', 'About the BIOS’s video services. What it changes isn’t documented.'],
    [0x0020, 'New memory is filled with 0x00', 'OPT_INIT00', 'Memory it asks for starts as zeros.'],
    [0x0040, 'New memory is filled with 0xFF', 'OPT_INITFF', 'Memory it asks for starts as 0xFF, which shows up mistakes.'],
    [0x0080, 'Doesn’t reuse selectors soon', 'OPT_ROTATE', 'Each new segment takes the next number, so a stale one is noticed.'],
    [0x1000, 'Has relocations', 'OPT_AUTO', 'The last segments list the places to correct when it’s loaded.'],
];
const STRATEGIES: Record<number, string> = { 0: 'Extended if there is any', 1: 'Low if there is any', 2: 'Extended only', 3: 'Low only' };

/** What the extender's modules are, by name, as the files show them. */
const KNOWN: Record<string, string> = {
    'VMM.EXP': 'virtual memory manager',
    '4GWPRO.EXP': 'DOS/4GW Professional, the extender itself',
    'CFG4GPRO.EXP': 'DOS/4GW Professional’s settings',
};

/** The module's header, field by field. */
function moduleHeader(r: FieldReader, p: number, to: number, alone: boolean): void {
    const kb = (v: number) => (v ? `${number(v)} KB` : 'None');
    const sel = { hex: true };
    r.fixed('Signature', 'signature', 2, 'Marks a DOS/16M module.');
    r.u16('Bytes in the last page', 'last_page_bytes', { note: 'As a DOS program’s header counts its size: how much of its last 512-byte page is used.' });
    r.u16('Pages', 'pages_in_file', { note: 'How many 512-byte pages it takes.' });
    r.u16('Reserved', 'reserved1', { note: 'Not used.' });
    r.u16('Reserved', 'reserved2', { note: 'Not used.' });
    r.u16('Least memory', 'min_alloc', { show: kb, note: 'The memory it needs to run.' });
    r.u16('Most memory', 'max_alloc', { show: kb, note: 'The most memory it takes for itself.' });
    r.u16('Stack’s segment', 'stack_seg', { ...sel, note: 'The selector of the segment its stack is in: a number for one of the segments below.' });
    r.u16('Stack’s top', 'stack_ptr', { ...sel, note: 'Where in that segment the stack starts. It grows down from there.' });
    r.u16('First relocation segment', 'first_reloc_sel', { ...sel, note: 'The selector of the first segment that lists places to correct. 0 for the older way of listing them.' });
    r.u16('Starts at', 'init_ip', { ...sel, note: 'Where in the code segment it starts running.' });
    r.u16('Code segment', 'code_seg', { ...sel, note: 'The selector of the segment it starts in.' });
    r.u16('Descriptor table while it runs', 'runtime_gdt_size', { show: (v) => bytesLabel(v + 1), note: 'How large its table of segments may grow. Kept as one less.' });
    r.u16('Made with', 'MAKEPM_version', {
        show: (v) => (v > 1000 ? `GLU (${v})` : `MAKEPM ${Math.floor(v / 100)}.${String(v % 100).padStart(2, '0')}`),
        note: 'The tool that made it a DOS/16M module, and its version. Over 1,000 is GLU, the later one, whose number no source says how to read for certain.',
    });
    r.u32('Next module', 'next_header_pos', {
        show: (v) => (v ? `At byte ${number(v)}` : 'None'),
        note: `Where what’s bound after it starts, counted from the start of the ${alone ? 'file it was bound into' : 'file'}.`,
    });
    r.u32('Debug information', 'cv_info_offset', {
        show: (v) => (p + v === to ? 'None: it’s where the module ends' : `At byte ${number(v)}`),
        note: 'Where its debugging information is, counted from the start of the module.',
    });
    r.u16('Last selector', 'last_sel_used', { ...sel, note: 'The selector of its last segment.' });
    r.u16('Own extended memory', 'pmem_alloc', { show: kb, note: 'Memory above 1 MB kept for it alone.' });
    r.u16('Grows by', 'alloc_incr', { show: (v) => (v ? kb(v) : 'The default'), note: 'How much more memory it asks for at a time.' });
    r.bytes('Reserved', 'reserved4', 6, 'Not used.');
    r.push(flagsField('Options', r.at, 2, r.u16At(r.at), OPTIONS, 'How the extender runs it.', 'options'));
    r.at += 2;
    r.u16('Transparent stack', 'trans_stack_sel', { ...sel, note: 'The selector of a stack that both DOS and protected mode can use. 0 when there’s none.' });
    r.push(flagsField('Module flags', r.at, 2, r.u16At(r.at), EXP_FLAGS, 'What kind of module it is.', 'exp_flags'));
    r.at += 2;
    r.u16('Program’s size', 'program_size', { show: (v) => (v ? bytesLabel(v * 16) : 'Not given'), note: 'Kept in units of 16 bytes.' });
    r.u16('Descriptor table', 'gdtimage_size', {
        show: (v) => bytesLabel(v + 1),
        note: 'How long the table after this header is, counting 16 places (128 bytes) for the extender’s own. Kept as one less.',
    });
    r.u16('First selector', 'first_selector', { hex: true, note: 'The selector of its first segment. 0 stands for 0x80.' });
    r.pick('Memory it prefers', 'default_mem_strategy', 1, STRATEGIES, 'Low memory is what DOS reaches, below 1 MB; extended is above it.');
    r.u8('Reserved', 'reserved5', { note: 'Not used.' });
    r.u16('Transfer buffer', 'transfer_buffer_size', { show: (v) => (v ? bytesLabel(v) : '8 KB (the default)'), note: 'Low memory for passing data to and from DOS, which can’t reach the rest.' });
    r.bytes('Reserved', 'reserved6', 48, 'Not used.');
    r.fixed('Name', 'EXP_path', 64, 'The module’s file name before it was bound.');
}

interface Segment {
    selector: number;
    size: number;
    code: boolean;
}

/** What follows a module's header: its descriptor table, its segments and its relocations. Nothing when they don't fit the module. */
function moduleBody(r: FieldReader, p: number, to: number, budget: Budget): boolean {
    const first = r.u16At(p + 0x3a) || 0x80;
    const last = r.u16At(p + 0x24);
    const room = r.u16At(p + 0x38) + 1 - 128;
    const count = last >= first ? ((last - first) >> 3) + 1 : Math.floor(room / 8);
    if (count < 1 || room < count * 8 || p + HEADER + room > to) return false;
    const segments: Segment[] = Array.from({ length: count }, (_, i) => {
        const e = p + HEADER + i * 8;
        const limit = r.u16At(e);
        return { selector: first + i * 8, size: limit ? limit + 1 : 0, code: !!(r.u8At(e + 5) & 0x08) };
    });
    if (p + HEADER + room + segments.reduce((sum, s) => sum + s.size, 0) > to) return false;

    const table = r.group(
        'Descriptor table',
        undefined,
        () => {
            for (const s of segments)
                r.group(
                    `Segment ${h(s.selector, 4)}`,
                    'gdt_info',
                    () => {
                        r.u16('Size', 'gdtlen', { show: (v) => bytesLabel(v ? v + 1 : 0), note: 'How much of the module it takes. Kept as one less, and 0 for a segment with nothing in the file.' });
                        r.u16('Address', 'gdtaddr', { hex: true, note: 'Where it is in memory, filled in when it’s loaded.' });
                        r.u8('Address’s top byte', 'gdtaddr_hi', { hex: true, note: 'The rest of the address.' });
                        r.bits(
                            'Access',
                            'gdtaccess',
                            1,
                            [
                                [7, 1, 'In memory', 'P', 'The segment can be used.'],
                                [5, 2, 'Privilege', 'DPL', 'Who may use it: 0 for the system itself, to 3 for ordinary programs.'],
                                [4, 1, 'Code or data', 'S', 'It’s a program’s segment, not one of the processor’s own structures.'],
                                [3, 1, 'Can be run', 'E', 'It’s code. Otherwise it’s data.'],
                                [
                                    2,
                                    1,
                                    s.code ? 'Runs with its caller’s privilege' : 'Grows down',
                                    s.code ? 'C' : 'D',
                                    s.code ? 'Less privileged code can call it without gaining more.' : 'It’s a stack’s kind of segment, whose size is counted from the top.',
                                ],
                                [1, 1, s.code ? 'Can be read' : 'Can be written', s.code ? 'R' : 'W', s.code ? 'Its bytes can be read as well as run.' : 'It can be changed as well as read.'],
                                [0, 1, 'Used', 'A', 'The processor sets it when the segment is used.'],
                            ],
                            'What the segment is and what may be done with it, as the 286 processor keeps it.'
                        );
                        r.bits(
                            'Memory',
                            'gdtreserved',
                            2,
                            [
                                [
                                    0,
                                    13,
                                    'Size in memory',
                                    undefined,
                                    'Kept in units of 16 bytes. 0 when it’s the size it has in the file; more than that is room for data that starts empty.',
                                    (v) => (v ? bytesLabel(v * 16) : 'As in the file'),
                                ],
                                [13, 1, 'Flag 0x2000', undefined, 'Set on segments with nothing in the file. What it means isn’t documented.'],
                            ],
                            'How much memory it takes when loaded.',
                            (v) => (v & 0x1fff ? bytesLabel((v & 0x1fff) * 16) : 'As in the file')
                        );
                        return `${s.code ? 'Code' : 'Data'}, ${bytesLabel(s.size)}`;
                    },
                    'One of the module’s segments: how long it is, what it is, and the memory it takes. The rest of the module refers to it by this selector.'
                );
            r.bytes('Not used', undefined, p + HEADER + room - r.at, 'Room for more segments.');
            return plural(count, 'segment');
        },
        'The module’s segments, for the processor’s own table of them. Their bytes follow in the same order.'
    );
    if (table) budget.take(table);

    const relocations = r.u16At(p + 0x30) & 0x1000 ? r.u16At(p + 0x12) : 0;
    for (const s of segments) {
        if (!s.size) continue;
        const name = `Segment ${h(s.selector, 4)}`;
        const end = r.at + s.size;
        if (!relocations || s.selector < relocations) {
            r.bytes(name, undefined, s.size, s.code ? 'The module’s code, for a 286 or later in protected mode.' : 'The module’s data.');
            continue;
        }
        const list = budget.list();
        const f = r.group(
            name,
            undefined,
            () => {
                let places = 0;
                for (let ended = false; !ended && r.at + 4 <= end;) {
                    const selector = r.u16At(r.at);
                    const listed = r.u16At(r.at + 2);
                    ended = !!(selector & 2);
                    if (r.at + 4 + listed * 2 > end) break;
                    places += listed;
                    r.group(
                        `In segment ${h(selector & ~7, 4)}`,
                        undefined,
                        () => {
                            r.u16('Segment', undefined, { hex: true, note: 'The segment the places are in. 2 is added in the last of the list.' });
                            r.u16('Places', undefined, { note: 'How many offsets follow.' });
                            for (let i = 0; i < listed; i++) {
                                const at = r.at;
                                const more = within(r, list, at + (listed - i) * 2, plural(listed - i, 'more place'), () => {
                                    r.u16('Place', undefined, { hex: true, note: 'Where in the segment a selector is, to be corrected when the module is loaded.' });
                                    return null;
                                });
                                list.left--;
                                if (!more) break;
                            }
                            return plural(listed, 'place');
                        },
                        'Places in one segment that hold a selector.'
                    );
                }
                r.bytes('Left over', undefined, end - r.at, 'After the last place: the segment’s size is rounded up.');
                return `${plural(places, 'place')} to correct`;
            },
            'The module’s relocations: the places that name a segment, which isn’t known until it’s loaded.'
        );
        if (f) budget.take(...(f.children ?? []).map((c) => ({ ...c, children: undefined })));
    }
    r.bytes('After the segments', undefined, to - r.at, 'Not part of any segment: debugging information, if the header says there’s any.');
    return true;
}

export interface Dos16m {
    fields: Field[];
    entries: Entry[];
    /** The modules' names, in order. */
    modules: string[];
    /** The program the extender runs, when it's bound after the modules. */
    program: { at: number; codeAt: number; kind: string; name: string; summary: [string, string][]; rows: TableRow[] } | null;
    /** Where what's read ends. */
    end: number;
    problems: string[];
}

/** DOS/16M's modules starting at `from` (where the loader's image ends), and the program bound after them; null when there's no "BW" there. */
export function readDos16m(data: Uint8Array, from: number, stem: string, { alone = false }: { alone?: boolean } = {}): Dos16m | null {
    const b = new Bytes(data);
    if (b.ascii(from, 2) !== 'BW' || from + HEADER > data.length) return null;
    const fields: Field[] = [];
    const entries: Entry[] = [];
    const modules: string[] = [];
    const problems: string[] = [];
    const budget = new Budget();
    let p = from;
    let end = from;
    // Each module is a header at least, and each points past itself, so the chain can't be longer than the file holds.
    for (let n = 0; n < data.length / HEADER && b.ascii(p, 2) === 'BW' && p + HEADER <= data.length; n++) {
        const next = b.u32(p + 0x1c);
        const name = b.asciiz(p + 0x70).text.slice(0, 64);
        // A module saved on its own runs to its end; where the next one was is in the file it was bound into.
        const to = !alone && next > p + HEADER && next <= data.length ? next : data.length;
        if (!alone && next && to !== next)
            problems.push(
                `${name || 'A DOS/16M module'} says the next one is at ${next.toLocaleString('en-US')}, ${next <= p ? 'not after it' : 'past the end of the file'}: it’s taken to run to the end.`
            );
        const r = new FieldReader(data, p);
        r.group(
            'Header',
            'dos16m_exe_header',
            () => {
                moduleHeader(r, p, to, alone);
                return name || 'No name';
            },
            'What the module needs, where it starts and what comes after it.'
        );
        if (!moduleBody(r, p, to, budget)) r.bytes('Module', undefined, to - r.at, 'Its segments. The descriptor table that should say where each is doesn’t fit the module, so they aren’t read.');
        fields.push({
            name: `DOS/16M module ${name || modules.length + 1}`,
            offset: p,
            length: to - p,
            value: KNOWN[name.toUpperCase()] ?? bytesLabel(to - p),
            note: 'Bound after the DOS loader, which loads it in protected mode.',
            children: r.fields,
        });
        if (!alone) entries.push({ name: name || null, label: name || `module-${modules.length + 1}.exp`, offset: p, size: to - p, data: data.subarray(p, to), meta: { Type: 'DOS/16M module' } });
        modules.push(name);
        end = to;
        if (to === data.length || to !== next) break;
        p = next;
    }

    // The program: a DOS header whose newer-header field points to its 32-bit code.
    let program: Dos16m['program'] = null;
    if (end + 0x40 <= data.length && b.ascii(end, 2) === 'MZ') {
        const at = end;
        const newer = b.u32(at + 0x3c);
        const codeAt = at + newer;
        const kind = codeAt + 2 <= data.length && newer >= 0x40 ? b.ascii(codeAt, 2) : '';
        if (kind === 'LE' || kind === 'LX') {
            // Its offsets "from the file" count from its own DOS header, here, not from the start of the file it's bound into.
            const lin = readLinear(data, at, codeAt, `${stem}-program`, modules.some((m) => /^4GW/i.test(m)) ? 'DOS/4GW' : 'DOS/16M');
            const pages = b.u16(at + 4);
            const stub = Math.min(codeAt, at + (pages ? (pages - 1) * 512 + (b.u16(at + 2) || 512) : 0x40));
            const to = Math.min(data.length, Math.max(lin.end, ...lin.fields.map((f) => f.offset + f.length)));
            program = { at, codeAt, kind, name: lin.name, summary: lin.summary, rows: lin.rows };
            const parts = fillGaps(
                data,
                [
                    field('DOS header and stub', at, stub - at, bytesLabel(stub - at), 'What DOS runs if the program is started without the extender. Its header says where the 32-bit program’s is.'),
                    ...lin.fields,
                ],
                at,
                to,
                'Not pointed to',
                'Nothing in the headers says what this is. It may be padding up to where the next part starts, or left over from the linker.'
            );
            fields.push({
                name: 'Bound program',
                offset: at,
                length: to - at,
                value: `${lin.name || 'no name'}, 32-bit (${kind}), ${bytesLabel(to - at)}`,
                note: 'What the extender loads and runs.',
                children: parts,
            });
            entries.push({ name: null, label: `${stem}-program.exe`, offset: at, size: to - at, data: data.subarray(at, to), meta: { Type: `32-bit program (${kind}), which the extender runs` } });
            entries.push(...lin.entries);
            problems.push(...lin.problems);
            end = to;
        }
    }
    return { fields, entries, modules, program, end, problems };
}
