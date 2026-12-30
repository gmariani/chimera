import { Bytes, bytesLabel, field, guid, hex } from '../core/bytes';
import type { Field } from '../core/types';

/**
 * The structures of a Windows program (PE), each field named and explained, for pe.ts. Fields are named as Microsoft's
 * "PE Format" (https://learn.microsoft.com/windows/win32/debug/pe-format) describes them, with the names winnt.h gives
 * the structures and their members as terms (IMAGE_DOS_HEADER's e_lfanew, IMAGE_OPTIONAL_HEADER's SizeOfImage), and the
 * names of the constants for values and flags (IMAGE_FILE_MACHINE_AMD64, IMAGE_SCN_MEM_EXECUTE). The CodeView record is
 * named as Microsoft's cvinfo.h (https://github.com/microsoft/microsoft-pdb) names it; the .NET runtime header and its
 * metadata root as ECMA-335 (6th edition, II.25.3.3 and II.24.2) does.
 */

export const plural = (n: number, word: string) => `${n.toLocaleString('en-US')} ${n === 1 ? word : /[^aeiou]y$/.test(word) ? `${word.slice(0, -1)}ies` : /s$/.test(word) ? `${word}es` : `${word}s`}`;
export const date = (t: number) => (t ? `${new Date(t * 1000).toISOString().slice(0, 19).replace('T', ' ')} UTC` : 'Not set');
export const rvaText = (rva: number) => `RVA 0x${hex(rva)}`;
export const u64 = (b: Bytes, at: number) => b.u32(at) + b.u32(at + 4) * 2 ** 32;
export const hex64 = (v: number) => (v > 0xffffffff ? hex(Math.floor(v / 2 ** 32)) + hex(v % 2 ** 32) : hex(v));
const h = (v: number, digits: number) => `0x${hex(v, digits)}`;

/** The processors, in words, and their IMAGE_FILE_MACHINE_ names. */
export const MACHINES: Record<number, [string, string]> = {
    0x0: ['Any processor', 'IMAGE_FILE_MACHINE_UNKNOWN'],
    0x14c: ['Intel 386 (x86)', 'IMAGE_FILE_MACHINE_I386'],
    0x166: ['MIPS (little-endian)', 'IMAGE_FILE_MACHINE_R4000'],
    0x169: ['MIPS, Windows CE 2', 'IMAGE_FILE_MACHINE_WCEMIPSV2'],
    0x184: ['Alpha', 'IMAGE_FILE_MACHINE_ALPHA'],
    0x1a2: ['Hitachi SH-3', 'IMAGE_FILE_MACHINE_SH3'],
    0x1a3: ['Hitachi SH-3 DSP', 'IMAGE_FILE_MACHINE_SH3DSP'],
    0x1a6: ['Hitachi SH-4', 'IMAGE_FILE_MACHINE_SH4'],
    0x1a8: ['Hitachi SH-5', 'IMAGE_FILE_MACHINE_SH5'],
    0x1c0: ['ARM', 'IMAGE_FILE_MACHINE_ARM'],
    0x1c2: ['ARM Thumb', 'IMAGE_FILE_MACHINE_THUMB'],
    0x1c4: ['ARM Thumb-2', 'IMAGE_FILE_MACHINE_ARMNT'],
    0x1d3: ['Matsushita AM33', 'IMAGE_FILE_MACHINE_AM33'],
    0x1f0: ['PowerPC', 'IMAGE_FILE_MACHINE_POWERPC'],
    0x1f1: ['PowerPC with floating point', 'IMAGE_FILE_MACHINE_POWERPCFP'],
    0x200: ['Intel Itanium', 'IMAGE_FILE_MACHINE_IA64'],
    0x266: ['MIPS16', 'IMAGE_FILE_MACHINE_MIPS16'],
    0x284: ['Alpha 64-bit', 'IMAGE_FILE_MACHINE_ALPHA64'],
    0x366: ['MIPS with floating point', 'IMAGE_FILE_MACHINE_MIPSFPU'],
    0x466: ['MIPS16 with floating point', 'IMAGE_FILE_MACHINE_MIPSFPU16'],
    0x5032: ['RISC-V 32-bit', 'IMAGE_FILE_MACHINE_RISCV32'],
    0x5064: ['RISC-V 64-bit', 'IMAGE_FILE_MACHINE_RISCV64'],
    0x5128: ['RISC-V 128-bit', 'IMAGE_FILE_MACHINE_RISCV128'],
    0x6232: ['LoongArch 32-bit', 'IMAGE_FILE_MACHINE_LOONGARCH32'],
    0x6264: ['LoongArch 64-bit', 'IMAGE_FILE_MACHINE_LOONGARCH64'],
    0x8664: ['x64', 'IMAGE_FILE_MACHINE_AMD64'],
    0x9041: ['Mitsubishi M32R', 'IMAGE_FILE_MACHINE_M32R'],
    0xa641: ['ARM64EC (x64 code that runs on ARM64)', 'IMAGE_FILE_MACHINE_ARM64EC'],
    0xa64e: ['ARM64X (ARM64 and ARM64EC together)', 'IMAGE_FILE_MACHINE_ARM64X'],
    0xaa64: ['ARM64', 'IMAGE_FILE_MACHINE_ARM64'],
    0xebc: ['EFI byte code', 'IMAGE_FILE_MACHINE_EBC'],
};
export const machineName = (m: number) => MACHINES[m]?.[0] ?? `machine ${h(m, 4)}`;

export const SUBSYSTEMS: Record<number, [string, string]> = {
    0: ['unknown', 'IMAGE_SUBSYSTEM_UNKNOWN'],
    1: ['none (a driver, or a native Windows program)', 'IMAGE_SUBSYSTEM_NATIVE'],
    2: ['Windows, with a window (GUI)', 'IMAGE_SUBSYSTEM_WINDOWS_GUI'],
    3: ['Windows, in a console', 'IMAGE_SUBSYSTEM_WINDOWS_CUI'],
    5: ['OS/2, in a console', 'IMAGE_SUBSYSTEM_OS2_CUI'],
    7: ['POSIX, in a console', 'IMAGE_SUBSYSTEM_POSIX_CUI'],
    8: ['Windows 9x driver', 'IMAGE_SUBSYSTEM_NATIVE_WINDOWS'],
    9: ['Windows CE', 'IMAGE_SUBSYSTEM_WINDOWS_CE_GUI'],
    10: ['EFI program', 'IMAGE_SUBSYSTEM_EFI_APPLICATION'],
    11: ['EFI boot service driver', 'IMAGE_SUBSYSTEM_EFI_BOOT_SERVICE_DRIVER'],
    12: ['EFI runtime driver', 'IMAGE_SUBSYSTEM_EFI_RUNTIME_DRIVER'],
    13: ['EFI ROM', 'IMAGE_SUBSYSTEM_EFI_ROM'],
    14: ['Xbox', 'IMAGE_SUBSYSTEM_XBOX'],
    16: ['Windows boot program', 'IMAGE_SUBSYSTEM_WINDOWS_BOOT_APPLICATION'],
};
export const subsystemName = (s: number) => SUBSYSTEMS[s]?.[0] ?? `subsystem ${s}`;

/** A flag: its bit, its name in words, the spec's name for it, and what it means when it's set. */
export type Flag = [number, string, string, string];

export const FILE_FLAGS: Flag[] = [
    [0x0001, 'No relocations', 'IMAGE_FILE_RELOCS_STRIPPED', 'Its base relocations were left out: it can only be loaded where it asks to be.'],
    [0x0002, 'Can run', 'IMAGE_FILE_EXECUTABLE_IMAGE', 'It linked without errors, so it can be run or loaded.'],
    [0x0004, 'No line numbers', 'IMAGE_FILE_LINE_NUMS_STRIPPED', 'Its COFF line numbers were removed. Deprecated: should be 0.'],
    [0x0008, 'No local symbols', 'IMAGE_FILE_LOCAL_SYMS_STRIPPED', 'Its COFF symbols for local names were removed. Deprecated: should be 0.'],
    [0x0010, 'Trim working set', 'IMAGE_FILE_AGGRESSIVE_WS_TRIM', 'Asked Windows to page it out eagerly. Obsolete since Windows 2000: should be 0.'],
    [0x0020, 'Large addresses', 'IMAGE_FILE_LARGE_ADDRESS_AWARE', 'It can use addresses past 2 GB.'],
    [0x0080, 'Bytes reversed (low)', 'IMAGE_FILE_BYTES_REVERSED_LO', 'Little-endian. Deprecated: should be 0.'],
    [0x0100, '32-bit', 'IMAGE_FILE_32BIT_MACHINE', 'For a processor with 32-bit words.'],
    [0x0200, 'No debug info', 'IMAGE_FILE_DEBUG_STRIPPED', 'Its debug information was taken out into another file.'],
    [0x0400, 'Copy to swap from removable media', 'IMAGE_FILE_REMOVABLE_RUN_FROM_SWAP', 'Run from a removable disk, Windows copies it to the swap file first.'],
    [0x0800, 'Copy to swap from the network', 'IMAGE_FILE_NET_RUN_FROM_SWAP', 'Run from the network, Windows copies it to the swap file first.'],
    [0x1000, 'System file', 'IMAGE_FILE_SYSTEM', 'A part of Windows (a driver, say), not a program a person runs.'],
    [0x2000, 'Library (DLL)', 'IMAGE_FILE_DLL', 'A library, which programs load, rather than a program.'],
    [0x4000, 'One processor only', 'IMAGE_FILE_UP_SYSTEM_ONLY', 'It should run only on a computer with one processor.'],
    [0x8000, 'Bytes reversed (high)', 'IMAGE_FILE_BYTES_REVERSED_HI', 'Big-endian. Deprecated: should be 0.'],
];

export const DLL_FLAGS: Flag[] = [
    [0x0020, '64-bit address randomization', 'IMAGE_DLLCHARACTERISTICS_HIGH_ENTROPY_VA', 'It can be loaded anywhere in a 64-bit address space.'],
    [0x0040, 'Can be moved (ASLR)', 'IMAGE_DLLCHARACTERISTICS_DYNAMIC_BASE', 'Windows may load it at a different address each time.'],
    [0x0080, 'Signature checked', 'IMAGE_DLLCHARACTERISTICS_FORCE_INTEGRITY', 'Windows loads it only if its signature checks out.'],
    [0x0100, 'No running data (DEP)', 'IMAGE_DLLCHARACTERISTICS_NX_COMPAT', 'It works with data marked as not to be run.'],
    [0x0200, 'No isolation', 'IMAGE_DLLCHARACTERISTICS_NO_ISOLATION', 'Windows shouldn’t look for a manifest to isolate it with.'],
    [0x0400, 'No structured exceptions', 'IMAGE_DLLCHARACTERISTICS_NO_SEH', 'It uses no structured exception handlers.'],
    [0x0800, 'Don’t bind', 'IMAGE_DLLCHARACTERISTICS_NO_BIND', 'Its imports shouldn’t be bound ahead of time.'],
    [0x1000, 'App container', 'IMAGE_DLLCHARACTERISTICS_APPCONTAINER', 'It must run in an app container (a sandbox).'],
    [0x2000, 'WDM driver', 'IMAGE_DLLCHARACTERISTICS_WDM_DRIVER', 'A driver of the Windows Driver Model.'],
    [0x4000, 'Control flow guard', 'IMAGE_DLLCHARACTERISTICS_GUARD_CF', 'Its indirect calls are checked against a list of the places they may go.'],
    [0x8000, 'Terminal server aware', 'IMAGE_DLLCHARACTERISTICS_TERMINAL_SERVER_AWARE', 'It runs as it should in a Remote Desktop session.'],
];

export const SECTION_FLAGS: Flag[] = [
    [0x8, 'Not padded', 'IMAGE_SCN_TYPE_NO_PAD', 'Not padded to the next boundary. Obsolete, and only for object files.'],
    [0x20, 'Code', 'IMAGE_SCN_CNT_CODE', 'It holds code.'],
    [0x40, 'Data', 'IMAGE_SCN_CNT_INITIALIZED_DATA', 'It holds data with values.'],
    [0x80, 'Uninitialized data', 'IMAGE_SCN_CNT_UNINITIALIZED_DATA', 'It holds data that starts as zeros, which take no room in the file.'],
    [0x100, 'Reserved', 'IMAGE_SCN_LNK_OTHER', 'Reserved: should be 0.'],
    [0x200, 'Linker information', 'IMAGE_SCN_LNK_INFO', 'Comments or other information for the linker. Only for object files.'],
    [0x800, 'Left out of the image', 'IMAGE_SCN_LNK_REMOVE', 'The linker leaves it out. Only for object files.'],
    [0x1000, 'COMDAT', 'IMAGE_SCN_LNK_COMDAT', 'Data the linker keeps one copy of. Only for object files.'],
    [0x8000, 'Global pointer data', 'IMAGE_SCN_GPREL', 'Data reached through the global pointer.'],
    [0x01000000, 'More relocations', 'IMAGE_SCN_LNK_NRELOC_OVFL', 'It has more relocations than their count can hold: the real count is in the first one.'],
    [0x02000000, 'Discardable', 'IMAGE_SCN_MEM_DISCARDABLE', 'Windows can let it go once the program is loaded.'],
    [0x04000000, 'Not cached', 'IMAGE_SCN_MEM_NOT_CACHED', 'It can’t be cached.'],
    [0x08000000, 'Not paged', 'IMAGE_SCN_MEM_NOT_PAGED', 'It’s kept in memory, never paged out.'],
    [0x10000000, 'Shared', 'IMAGE_SCN_MEM_SHARED', 'Every program that loads it shares one copy of it.'],
    [0x20000000, 'Runs', 'IMAGE_SCN_MEM_EXECUTE', 'Its bytes can be run as code.'],
    [0x40000000, 'Read', 'IMAGE_SCN_MEM_READ', 'Its bytes can be read.'],
    [0x80000000, 'Written', 'IMAGE_SCN_MEM_WRITE', 'Its bytes can be written to.'],
];

/** The data directories, in words, and winnt.h's names for their places. */
export const DIRECTORIES: [string, string][] = [
    ['export table', 'IMAGE_DIRECTORY_ENTRY_EXPORT'],
    ['import table', 'IMAGE_DIRECTORY_ENTRY_IMPORT'],
    ['resource table', 'IMAGE_DIRECTORY_ENTRY_RESOURCE'],
    ['exception table', 'IMAGE_DIRECTORY_ENTRY_EXCEPTION'],
    ['signatures', 'IMAGE_DIRECTORY_ENTRY_SECURITY'],
    ['base relocations', 'IMAGE_DIRECTORY_ENTRY_BASERELOC'],
    ['debug directory', 'IMAGE_DIRECTORY_ENTRY_DEBUG'],
    ['architecture entry', 'IMAGE_DIRECTORY_ENTRY_ARCHITECTURE'],
    ['global pointer', 'IMAGE_DIRECTORY_ENTRY_GLOBALPTR'],
    ['TLS directory', 'IMAGE_DIRECTORY_ENTRY_TLS'],
    ['load configuration', 'IMAGE_DIRECTORY_ENTRY_LOAD_CONFIG'],
    ['bound imports', 'IMAGE_DIRECTORY_ENTRY_BOUND_IMPORT'],
    ['import address table', 'IMAGE_DIRECTORY_ENTRY_IAT'],
    ['delay-load imports', 'IMAGE_DIRECTORY_ENTRY_DELAY_IMPORT'],
    ['.NET runtime header', 'IMAGE_DIRECTORY_ENTRY_COM_DESCRIPTOR'],
    ['reserved entry', 'Reserved'],
];

export const DEBUG_TYPES: Record<number, [string, string]> = {
    0: ['unknown', 'IMAGE_DEBUG_TYPE_UNKNOWN'],
    1: ['COFF', 'IMAGE_DEBUG_TYPE_COFF'],
    2: ['CodeView', 'IMAGE_DEBUG_TYPE_CODEVIEW'],
    3: ['frame pointer omission', 'IMAGE_DEBUG_TYPE_FPO'],
    4: ['DBG file', 'IMAGE_DEBUG_TYPE_MISC'],
    5: ['exception data', 'IMAGE_DEBUG_TYPE_EXCEPTION'],
    6: ['fixups', 'IMAGE_DEBUG_TYPE_FIXUP'],
    7: ['map to source', 'IMAGE_DEBUG_TYPE_OMAP_TO_SRC'],
    8: ['map from source', 'IMAGE_DEBUG_TYPE_OMAP_FROM_SRC'],
    9: ['Borland', 'IMAGE_DEBUG_TYPE_BORLAND'],
    10: ['reserved', 'IMAGE_DEBUG_TYPE_RESERVED10'],
    11: ['CLSID', 'IMAGE_DEBUG_TYPE_CLSID'],
    12: ['Visual C++ features', 'IMAGE_DEBUG_TYPE_VC_FEATURE'],
    13: ['profile-guided optimization', 'IMAGE_DEBUG_TYPE_POGO'],
    14: ['incremental link-time code generation', 'IMAGE_DEBUG_TYPE_ILTCG'],
    15: ['Intel MPX', 'IMAGE_DEBUG_TYPE_MPX'],
    16: ['reproducible build', 'IMAGE_DEBUG_TYPE_REPRO'],
    17: ['embedded portable PDB', 'IMAGE_DEBUG_TYPE_EMBEDDED_PORTABLE_PDB'],
    18: ['sampled profile', 'IMAGE_DEBUG_TYPE_SPGO'],
    19: ['PDB checksum', 'IMAGE_DEBUG_TYPE_PDBCHECKSUM'],
    20: ['more DLL flags', 'IMAGE_DEBUG_TYPE_EX_DLLCHARACTERISTICS'],
};
/** What a debug entry's data is, by its kind. */
const DEBUG_NOTES: Record<number, string> = {
    1: 'The COFF symbols and line numbers, as old linkers kept them.',
    2: 'Where the debugger finds the program’s symbols.',
    3: 'Frame pointer omission: how to find the stack frame in functions that don’t keep a pointer to it.',
    4: 'The name of the file the debug information was moved to.',
    7: 'Where each address of a program rearranged after linking was before: for finding it in the source.',
    8: 'Where each address of the program as linked went, when it was rearranged afterwards.',
    10: 'Microsoft calls this kind reserved, and doesn’t say what’s in it.',
    12: 'Counts of how many of its object files were built with each of Visual C++’s protections, such as /GS.',
    13: 'The parts the linker put the program together from, by name, with where each is and how long.',
    14: 'Says the program was linked with incremental link-time code generation. It has no data.',
    16: 'A hash of what went into the program. The same source gives the same program, and the headers’ times are taken from this hash.',
    17: 'A whole portable PDB, compressed: .NET’s own debug information, inside the program.',
    19: 'A hash of the PDB, so a debugger can tell it has the right one.',
    20: 'More of the flags in the optional header’s DLL flags, which had run out of room.',
};
export const debugNote = (t: number) => DEBUG_NOTES[t] ?? 'Data for a debugger, or about how the program was linked.';
export const debugKind = (t: number) => DEBUG_TYPES[t]?.[0] ?? `type ${t}`;

/** Each named flag set in `value`, in words. */
export const flagWords = (value: number, flags: Flag[]) =>
    flags
        .filter(([bit]) => (value & bit) >>> 0 === bit)
        .map(([, n]) => n)
        .join(', ') || 'None';

/**
 * A field of flags, and a field (over the same bytes) for each flag: every one the spec names when `all`, or only those
 * set. Bits the spec doesn't name are a field of their own, unless `handled` says another field explains them.
 */
export function flagsField(name: string, at: number, length: number, value: number, flags: Flag[], note: string, term: string, all = true, handled = 0, more: Field[] = []): Field {
    const digits = length * 2;
    const known = flags.reduce((m, [bit]) => (m | bit) >>> 0, handled);
    const children = flags
        .filter(([bit]) => all || (value & bit) >>> 0 === bit)
        .map(([bit, plain, t, meaning]) => {
            const set = (value & bit) >>> 0 === bit;
            return field(plain, at, length, set ? 'Yes' : 'No', meaning, t, set ? h(bit, digits) : '0');
        });
    children.push(...more);
    const other = (value & ~known) >>> 0;
    if (other) children.push(field('Other bits', at, length, h(other, digits), 'Bits the spec gives no meaning: they should be 0.'));
    return { ...field(name, at, length, flagWords(value, flags), note, term, h(value, digits)), children };
}

/** Fields that cover the bytes `from` to `to`, with what none of them covers named `between`. */
function within(fields: Field[], from: number, to: number, between: string, note: string): Field[] {
    const out: Field[] = [];
    let covered = from;
    for (const f of fields.filter((f) => f.offset >= from && f.offset + f.length <= to).sort((x, y) => x.offset - y.offset)) {
        if (f.offset > covered) out.push(field(between, covered, f.offset - covered, bytesLabel(f.offset - covered), note));
        out.push(f);
        covered = Math.max(covered, f.offset + f.length);
    }
    if (covered < to) out.push(field(between, covered, to - covered, bytesLabel(to - covered), note));
    return out;
}

/** A two-part version, major then minor, as one field and a field for each part. */
function version(b: Bytes, at: number, size: 1 | 2, name: string, note: string, major: string, minor: string): Field {
    const [hi, lo] = size === 1 ? [b.u8(at), b.u8(at + 1)] : [b.u16(at), b.u16(at + 2)];
    return {
        ...field(name, at, size * 2, `${hi}.${lo}`, note),
        children: [field('Major', at, size, hi, 'The part before the point.', major), field('Minor', at + size, size, lo, 'The part after the point.', minor)],
    };
}

/** A TimeDateStamp: a time, or, in a reproducible build, part of a hash. */
const stampField = (b: Bytes, at: number, name: string, note: string, reproducible: boolean): Field => {
    const v = b.u32(at);
    return reproducible && v
        ? field(
              name,
              at,
              4,
              `Not a date (${h(v, 8)})`,
              'Part of a hash, not a time: its debug directory says it’s a reproducible build, which the same source always gives byte for byte.',
              'TimeDateStamp',
              v
          )
        : field(name, at, 4, date(v), note, 'TimeDateStamp', v);
};

/** IMAGE_FILE_HEADER, after the "PE" signature. */
export function fileHeader(b: Bytes, pe: number, symbolsNote: string, reproducible: boolean): Field {
    const machine = b.u16(pe + 4);
    const symbolsAt = b.u32(pe + 12);
    const characteristics = b.u16(pe + 22);
    return {
        ...field('PE header', pe, 24, machineName(machine), 'The signature, then the COFF file header: what the program is for, and how the headers after it are laid out.', 'IMAGE_NT_HEADERS'),
        children: [
            field('Signature', pe, 4, '"PE\\0\\0"', 'Marks a Windows program, where e_lfanew says it is.', 'Signature', '0x00004550'),
            field('Machine', pe + 4, 2, machineName(machine), 'The processor it’s for.', 'Machine', MACHINES[machine]?.[1] ?? h(machine, 4)),
            field('Sections', pe + 6, 2, b.u16(pe + 6), 'How many sections are in the section table, after the optional header.', 'NumberOfSections'),
            stampField(b, pe + 8, 'Linked', 'When the linker made it, in seconds since 1970. Some linkers write something else, or nothing.', reproducible),
            field('Symbols at', pe + 12, 4, symbolsAt ? symbolsAt.toLocaleString('en-US') : 'None', symbolsNote, 'PointerToSymbolTable', h(symbolsAt, 8)),
            field('Symbols', pe + 16, 4, b.u32(pe + 16), 'How many 18-byte records the COFF symbol table has.', 'NumberOfSymbols'),
            field(
                'Optional header size',
                pe + 20,
                2,
                bytesLabel(b.u16(pe + 20)),
                'How long the optional header after this one is: the section table follows it.',
                'SizeOfOptionalHeader',
                b.u16(pe + 20)
            ),
            flagsField('Flags', pe + 22, 2, characteristics, FILE_FLAGS, 'What kind of file it is.', 'Characteristics'),
        ],
    };
}

/** What the optional header's reader needs to know besides its bytes. */
export interface OptionalContext {
    opt: number;
    optSize: number;
    wide: boolean;
    win32s: boolean;
    entryNote: string;
    /** The checksum worked out from the file, to say whether the stored one matches. */
    checksum: number;
    dirs: { i: number; at: number; rva: number; size: number }[];
    dirsClaimed: number;
    dataLength: number;
}

/** IMAGE_OPTIONAL_HEADER32 or IMAGE_OPTIONAL_HEADER64, and its data directories. */
export function optionalHeader(b: Bytes, c: OptionalContext): Field {
    const { opt, wide } = c;
    const magic = b.u16(opt);
    const size = (name: string, k32: number, k64: number, note: string, term: string) =>
        wide ? field(name, opt + k64, 8, bytesLabel(u64(b, opt + k64)), note, term, h(u64(b, opt + k64), 16)) : field(name, opt + k32, 4, bytesLabel(b.u32(opt + k32)), note, term, b.u32(opt + k32));
    const imageBase = wide ? u64(b, opt + 24) : b.u32(opt + 28);
    const stored = b.u32(opt + 64);
    const subsystem = b.u16(opt + 68);
    const win32 = b.u32(opt + 52);
    const loader = b.u32(opt + (wide ? 104 : 88));
    const directories = c.dirs.map((d) => {
        const [what, term] = DIRECTORIES[d.i];
        const used = d.rva || d.size;
        const where = d.i === 4 ? `at ${d.rva.toLocaleString('en-US')} in the file` : rvaText(d.rva);
        return {
            ...field(what[0].toUpperCase() + what.slice(1), d.at, 8, used ? `${where}, ${bytesLabel(d.size)}` : 'None', DIRECTORY_NOTES[d.i], term),
            children: [
                field(
                    d.i === 4 ? 'File offset' : 'Address',
                    d.at,
                    4,
                    d.i === 4 ? d.rva.toLocaleString('en-US') : rvaText(d.rva),
                    d.i === 4 ? 'Where it is in the file: the signatures aren’t loaded, so they have no address in memory.' : 'Where it is once loaded, from the image base.',
                    'VirtualAddress',
                    h(d.rva, 8)
                ),
                field('Size', d.at + 4, 4, bytesLabel(d.size), 'How many bytes it takes.', 'Size', d.size),
            ],
        };
    });
    return {
        ...field(
            'Optional header',
            opt,
            Math.min(c.optSize, c.dataLength - opt),
            wide ? 'PE32+ (64-bit)' : 'PE32 (32-bit)',
            'Despite its name, every program has one: how to load it, and where its tables are.',
            wide ? 'IMAGE_OPTIONAL_HEADER64' : 'IMAGE_OPTIONAL_HEADER32'
        ),
        children: [
            field(
                'Magic',
                opt,
                2,
                h(magic, 4),
                wide
                    ? '0x20B: a 64-bit program (PE32+).'
                    : c.win32s
                      ? 'Should be 0x10B (32-bit). 0 is what Win32s’s own DLLs of 1996 have: Win32s loads them, Windows NT wouldn’t.'
                      : '0x10B: a 32-bit program (PE32).',
                'Magic'
            ),
            version(b, opt + 2, 1, 'Linker version', 'The version of the linker that made it.', 'MajorLinkerVersion', 'MinorLinkerVersion'),
            field('Code size', opt + 4, 4, bytesLabel(b.u32(opt + 4)), 'How much code it has, all its code sections together.', 'SizeOfCode', b.u32(opt + 4)),
            field('Data size', opt + 8, 4, bytesLabel(b.u32(opt + 8)), 'How much data with values it has, all its data sections together.', 'SizeOfInitializedData', b.u32(opt + 8)),
            field('Uninitialized data size', opt + 12, 4, bytesLabel(b.u32(opt + 12)), 'How much data that starts as zeros (.bss) it has.', 'SizeOfUninitializedData', b.u32(opt + 12)),
            field('Entry point', opt + 16, 4, b.u32(opt + 16) ? rvaText(b.u32(opt + 16)) : 'None', c.entryNote, 'AddressOfEntryPoint', h(b.u32(opt + 16), 8)),
            field('Code starts at', opt + 20, 4, rvaText(b.u32(opt + 20)), 'Where its first code section is once loaded.', 'BaseOfCode', h(b.u32(opt + 20), 8)),
            ...(wide
                ? []
                : [field('Data starts at', opt + 24, 4, rvaText(b.u32(opt + 24)), 'Where its first data section is once loaded. Not in a 64-bit header.', 'BaseOfData', h(b.u32(opt + 24), 8))]),
            field(
                'Image base',
                opt + (wide ? 24 : 28),
                wide ? 8 : 4,
                `0x${hex64(imageBase)}`,
                'Where in memory it asks to be loaded. Every RVA counts from here. A multiple of 64 KB.',
                'ImageBase',
                `0x${hex64(imageBase)}`
            ),
            field('Section alignment', opt + 32, 4, bytesLabel(b.u32(opt + 32)), 'Each section starts in memory at a multiple of this.', 'SectionAlignment', b.u32(opt + 32)),
            field('File alignment', opt + 36, 4, bytesLabel(b.u32(opt + 36)), 'Each section starts in the file at a multiple of this.', 'FileAlignment', b.u32(opt + 36)),
            version(b, opt + 40, 2, 'Windows version', 'The version of Windows it was made for.', 'MajorOperatingSystemVersion', 'MinorOperatingSystemVersion'),
            version(b, opt + 44, 2, 'Image version', 'The program’s own version, as its maker set it. Few do.', 'MajorImageVersion', 'MinorImageVersion'),
            version(b, opt + 48, 2, 'Subsystem version', 'The oldest version of the subsystem (Windows) it runs on.', 'MajorSubsystemVersion', 'MinorSubsystemVersion'),
            field('Win32 version', opt + 52, 4, win32, win32 ? 'Reserved, and should be 0. Windows takes a value here as the version it says it is.' : 'Reserved: 0.', 'Win32VersionValue'),
            field(
                'Size in memory',
                opt + 56,
                4,
                bytesLabel(b.u32(opt + 56)),
                'How much memory it takes once loaded, headers and sections, a multiple of the section alignment.',
                'SizeOfImage',
                b.u32(opt + 56)
            ),
            field(
                'Headers size',
                opt + 60,
                4,
                bytesLabel(b.u32(opt + 60)),
                'How much the headers take in the file, rounded up to the file alignment: the sections come after.',
                'SizeOfHeaders',
                b.u32(opt + 60)
            ),
            field(
                'Checksum',
                opt + 64,
                4,
                !stored ? 'Not set' : stored === c.checksum ? `${h(stored, 8)} (matches)` : `${h(stored, 8)} (the file’s is ${h(c.checksum, 8)})`,
                'The file’s 16-bit words added up, carrying the overflow back in, plus its length; this field counts as 0. Windows checks it only for drivers and the libraries it loads at startup.',
                'CheckSum',
                h(stored, 8)
            ),
            field('Subsystem', opt + 68, 2, subsystemName(subsystem), 'What it runs under: a window, a console, none at all (a driver).', 'Subsystem', SUBSYSTEMS[subsystem]?.[1] ?? subsystem),
            flagsField(
                'DLL flags',
                opt + 70,
                2,
                b.u16(opt + 70),
                DLL_FLAGS,
                'How Windows may load it, and the protections it works with. Despite the name, programs have them too.',
                'DllCharacteristics'
            ),
            size('Stack reserved', 72, 72, 'How much memory to set aside for the first thread’s stack.', 'SizeOfStackReserve'),
            size('Stack committed', 76, 80, 'How much of the stack to give it at the start: more is given as it’s needed.', 'SizeOfStackCommit'),
            size('Heap reserved', 80, 88, 'How much memory to set aside for the program’s own heap.', 'SizeOfHeapReserve'),
            size('Heap committed', 84, 96, 'How much of the heap to give it at the start.', 'SizeOfHeapCommit'),
            field('Loader flags', opt + (wide ? 104 : 88), 4, loader, loader ? 'Reserved, and should be 0.' : 'Reserved: 0.', 'LoaderFlags'),
            field('Data directories', opt + (wide ? 108 : 92), 4, c.dirsClaimed, 'How many data directories follow: 16, the most Windows reads.', 'NumberOfRvaAndSizes'),
            ...(directories.length
                ? [
                      {
                          ...field(
                              'Directories',
                              directories[0].offset,
                              directories.length * 8,
                              `${c.dirs.filter((d) => d.rva || d.size).length} used`,
                              'Where each of the program’s tables is, and its size: a place for each kind of table, in an order fixed by the spec.',
                              'DataDirectory'
                          ),
                          children: directories,
                      },
                  ]
                : []),
        ],
    };
}

const DIRECTORY_NOTES = [
    'The functions it offers to other programs.',
    'The libraries it needs, and the functions it calls in each.',
    'Its icons, dialogs, version information and other resources.',
    'How to unwind each function’s stack when an exception passes through it (64-bit programs).',
    'Its Authenticode signatures. Unlike the others, this is a file offset: they aren’t loaded.',
    'The places that hold addresses, to change if it isn’t loaded at its image base.',
    'Where its debug information is.',
    'Reserved: should be 0.',
    'The value of the global pointer register, on processors that have one. The size should be 0.',
    'The thread-local storage: data each thread gets its own copy of, and the callbacks run before the program.',
    'Settings for the loader, and the tables of Windows’ protections (Control Flow Guard, safe exception handlers).',
    'Addresses of imported functions worked out ahead of time, for the versions of the libraries named.',
    'The import address table: where Windows writes the addresses of the functions it imports.',
    'Libraries loaded only when one of their functions is first called.',
    'The .NET runtime header, in a program made for .NET.',
    'Reserved: should be 0.',
];

/** IMAGE_SECTION_HEADER: one of the section table's 40-byte entries. `name` is the section's name, a long one looked up. */
export function sectionHeader(b: Bytes, e: number, name: string, value: string): Field {
    const short = b.ascii(e, 8).replace(/\0+$/, '');
    const flags = b.u32(e + 36);
    const align = (flags >>> 20) & 15;
    const more = align
        ? [
              field(
                  'Alignment',
                  e + 36,
                  4,
                  align === 15 ? 'Not defined' : bytesLabel(1 << (align - 1)),
                  'How its data is aligned, for the linker. Only for object files: a program’s should be 0.',
                  align === 15 ? 'IMAGE_SCN_ALIGN_MASK' : `IMAGE_SCN_ALIGN_${1 << (align - 1)}BYTES`,
                  h(align << 20, 8)
              ),
          ]
        : [];
    return {
        ...field(name || '(no name)', e, 40, value, undefined, 'IMAGE_SECTION_HEADER'),
        children: [
            field(
                'Name',
                e,
                8,
                `"${short}"`,
                /^\/\d+$/.test(short)
                    ? 'A "/" and a number: the name is too long for 8 characters, and is that far into the COFF string table.'
                    : 'Up to 8 characters, padded with zeros. A name longer than 8 is written as "/" and where it is in the string table.',
                'Name'
            ),
            field('Size in memory', e + 8, 4, bytesLabel(b.u32(e + 8)), 'How much memory it takes once loaded. When more than its size in the file, the rest is zeros.', 'VirtualSize', b.u32(e + 8)),
            field('Address', e + 12, 4, rvaText(b.u32(e + 12)), 'Where it is once loaded, from the image base.', 'VirtualAddress', h(b.u32(e + 12), 8)),
            field('Size in the file', e + 16, 4, bytesLabel(b.u32(e + 16)), 'How many of its bytes are in the file, a multiple of the file alignment.', 'SizeOfRawData', b.u32(e + 16)),
            field('File offset', e + 20, 4, b.u32(e + 20).toLocaleString('en-US'), 'Where its bytes are in the file; 0 when it has none there.', 'PointerToRawData', h(b.u32(e + 20), 8)),
            field('Relocations at', e + 24, 4, b.u32(e + 24), 'Where its COFF relocations are. Only object files have them: 0 in a program.', 'PointerToRelocations'),
            field('Line numbers at', e + 28, 4, b.u32(e + 28), 'Where its COFF line numbers are. Deprecated: 0.', 'PointerToLinenumbers'),
            field('Relocations', e + 32, 2, b.u16(e + 32), 'How many COFF relocations it has: 0 in a program.', 'NumberOfRelocations'),
            field('Line numbers', e + 34, 2, b.u16(e + 34), 'How many COFF line numbers it has. Deprecated: 0.', 'NumberOfLinenumbers'),
            flagsField('Flags', e + 36, 4, flags, SECTION_FLAGS, 'What it holds, and whether it can be read, written and run.', 'Characteristics', false, 0x00f00000, more),
        ],
    };
}

/** IMAGE_IMPORT_DESCRIPTOR: a library a program imports from. */
export function importDescriptor(b: Bytes, p: number, dll: string, functions: number): Field {
    const stamp = b.u32(p + 4);
    const chain = b.u32(p + 8);
    return {
        ...field(
            dll,
            p,
            20,
            plural(functions, 'function'),
            stamp
                ? `Bound: the addresses are filled in already${stamp === 0xffffffff ? ', as the bound imports say' : `, for the library of ${date(stamp)}`}.`
                : 'A library the program needs: Windows loads it first, and won’t start the program without it.',
            'IMAGE_IMPORT_DESCRIPTOR'
        ),
        children: [
            field(
                'Lookup table at',
                p,
                4,
                b.u32(p) ? rvaText(b.u32(p)) : 'None',
                'Where the list of the functions it imports is (the import lookup table). 0 when the linker left it out, as Borland’s does: the address table names them instead.',
                'OriginalFirstThunk',
                h(b.u32(p), 8)
            ),
            field(
                'Bound',
                p + 4,
                4,
                stamp === 0 ? 'No' : stamp === 0xffffffff ? 'Yes, as the bound imports say' : `Yes, for the library of ${date(stamp)}`,
                'When the program is bound to a version of the library, its addresses are worked out ahead of time: this is that library’s link time, or -1 when the bound imports table says it.',
                'TimeDateStamp',
                h(stamp, 8)
            ),
            field(
                'Forwarder chain',
                p + 8,
                4,
                chain === 0xffffffff ? 'None' : chain,
                'For old-style binding: the first of the functions passed on to another library, or -1 for none.',
                'ForwarderChain',
                h(chain, 8)
            ),
            field('Name at', p + 12, 4, rvaText(b.u32(p + 12)), 'Where the library’s name is.', 'Name', h(b.u32(p + 12), 8)),
            field(
                'Address table at',
                p + 16,
                4,
                rvaText(b.u32(p + 16)),
                'Where the import address table is, which Windows fills in with the functions’ addresses when it loads the program.',
                'FirstThunk',
                h(b.u32(p + 16), 8)
            ),
        ],
    };
}

/** IMAGE_DELAYLOAD_DESCRIPTOR: a library loaded the first time one of its functions is called. */
export function delayDescriptor(b: Bytes, p: number, dll: string, functions: number): Field {
    const rvas = (b.u32(p) & 1) === 1;
    const at = (v: number) => (v ? (rvas ? rvaText(v) : `VA 0x${hex(v)}`) : 'None');
    const ptr = (name: string, k: number, note: string, term: string) => field(name, p + k, 4, at(b.u32(p + k)), note, term, h(b.u32(p + k), 8));
    return {
        ...field(dll, p, 32, plural(functions, 'function'), 'Loaded the first time one of them is called.', 'IMAGE_DELAYLOAD_DESCRIPTOR'),
        children: [
            field(
                'Attributes',
                p,
                4,
                rvas ? 'Addresses are RVAs' : 'Addresses are in memory',
                'Bit 0 set (since Visual C++ 7): the addresses in this entry are RVAs. Clear: they’re addresses in memory, from the image base.',
                'Attributes.RvaBased',
                h(b.u32(p), 8)
            ),
            ptr('Name at', 4, 'Where the library’s name is.', 'DllNameRVA'),
            ptr('Handle at', 8, 'Where the library’s handle is kept once it’s loaded.', 'ModuleHandleRVA'),
            ptr('Address table at', 12, 'Where the addresses of its functions are, which start as the address of a stub that loads the library.', 'ImportAddressTableRVA'),
            ptr('Name table at', 16, 'Where the list of the functions it imports is, as in an import lookup table.', 'ImportNameTableRVA'),
            ptr('Bound address table at', 20, 'Where addresses worked out ahead of time are, if it was bound.', 'BoundImportAddressTableRVA'),
            ptr('Unload table at', 24, 'Where a copy of the address table is, to put back if the library is unloaded.', 'UnloadInformationTableRVA'),
            field('Bound', p + 28, 4, b.u32(p + 28) ? date(b.u32(p + 28)) : 'No', 'The link time of the library it was bound to, or 0.', 'TimeDateStamp', h(b.u32(p + 28), 8)),
        ],
    };
}

/** IMAGE_EXPORT_DIRECTORY. */
export function exportDirectory(b: Bytes, e: number, name: string, reproducible: boolean): Field {
    const rva = (k: number) => rvaText(b.u32(e + k));
    return {
        ...field('Export directory', e, 40, name || 'no name', 'What the functions it offers are called, and where they are.', 'IMAGE_EXPORT_DIRECTORY'),
        children: [
            field('Flags', e, 4, b.u32(e), 'Reserved: 0.', 'Characteristics'),
            stampField(b, e + 4, 'Made', 'When the table was made, in seconds since 1970.', reproducible),
            version(b, e + 8, 2, 'Version', 'A version the maker can set. Few do.', 'MajorVersion', 'MinorVersion'),
            field('Name at', e + 12, 4, rva(12), 'Where the name the library was linked as is.', 'Name', h(b.u32(e + 12), 8)),
            field('First ordinal', e + 16, 4, b.u32(e + 16), 'The number of the first function in the address table: a function’s ordinal is its place there plus this. Usually 1.', 'Base'),
            field('Functions', e + 20, 4, b.u32(e + 20), 'How many entries the address table has, unused ones too.', 'NumberOfFunctions'),
            field('Names', e + 24, 4, b.u32(e + 24), 'How many of the functions have names, in the name table.', 'NumberOfNames'),
            field('Addresses at', e + 28, 4, rva(28), 'Where the export address table is.', 'AddressOfFunctions', h(b.u32(e + 28), 8)),
            field('Names at', e + 32, 4, rva(32), 'Where the list of where each name is, sorted by name, is.', 'AddressOfNames', h(b.u32(e + 32), 8)),
            field('Name ordinals at', e + 36, 4, rva(36), 'Where the list of which address each name is for is.', 'AddressOfNameOrdinals', h(b.u32(e + 36), 8)),
        ],
    };
}

/** IMAGE_RESOURCE_DIRECTORY: the 16 bytes before a resource directory's entries. */
export function resourceDirectoryHeader(b: Bytes, at: number): Field[] {
    return [
        field('Flags', at, 4, b.u32(at), 'Reserved: 0.', 'Characteristics'),
        field('Made', at + 4, 4, date(b.u32(at + 4)), 'When the resource compiler made it, in seconds since 1970. Usually 0.', 'TimeDateStamp', b.u32(at + 4)),
        version(b, at + 8, 2, 'Version', 'A version the maker can set. Usually 0.0.', 'MajorVersion', 'MinorVersion'),
        field('Named entries', at + 12, 2, b.u16(at + 12), 'How many of its entries have names, which come first.', 'NumberOfNamedEntries'),
        field('Numbered entries', at + 14, 2, b.u16(at + 14), 'How many have numbers instead, which follow.', 'NumberOfIdEntries'),
    ];
}

/** IMAGE_RESOURCE_DIRECTORY_ENTRY: a name or number, and where what it names is. `level`: 0 type, 1 name, 2 language. */
export function resourceDirectoryEntry(b: Bytes, e: number, name: string, level: number): Field {
    const key = b.u32(e);
    const target = b.u32(e + 4);
    const what = ['type', 'name', 'language'][level] ?? 'level';
    const dir = (target & 0x80000000) !== 0;
    return {
        ...field(
            name,
            e,
            8,
            dir ? `A directory at ${(target & 0x7fffffff).toLocaleString('en-US')}` : `A resource at ${target.toLocaleString('en-US')}`,
            `One ${what}, and where what’s under it is, counting from the start of the resource table.`,
            'IMAGE_RESOURCE_DIRECTORY_ENTRY'
        ),
        children: [
            key & 0x80000000
                ? field('Name at', e, 4, (key & 0x7fffffff).toLocaleString('en-US'), `The top bit set: the ${what} is a name, which is this far into the resource table.`, 'NameOffset', h(key, 8))
                : field('Number', e, 4, key & 0xffff, `The top bit clear: the ${what} is a number${level === 2 ? ', a language ID' : ''}.`, 'Id', h(key, 8)),
            field(
                dir ? 'Directory at' : 'Resource entry at',
                e + 4,
                4,
                (target & 0x7fffffff).toLocaleString('en-US'),
                dir
                    ? 'The top bit set: a directory of the next level is this far into the resource table.'
                    : 'The top bit clear: the entry that says where the resource is, this far into the resource table.',
                'OffsetToData',
                h(target, 8)
            ),
        ],
    };
}

/** IMAGE_RESOURCE_DATA_ENTRY: where a resource is. */
export function resourceDataEntry(b: Bytes, at: number, path: string): Field {
    return {
        ...field('Resource entry', at, 16, path, 'Where a resource’s bytes are, and how many there are.', 'IMAGE_RESOURCE_DATA_ENTRY'),
        children: [
            field(
                'Address',
                at,
                4,
                rvaText(b.u32(at)),
                'Where its bytes are, as an RVA: unlike the other offsets in the table, it doesn’t count from the table’s start.',
                'OffsetToData',
                h(b.u32(at), 8)
            ),
            field('Size', at + 4, 4, bytesLabel(b.u32(at + 4)), 'How many bytes it takes.', 'Size', b.u32(at + 4)),
            field('Code page', at + 8, 4, b.u32(at + 8), 'The code page its text is in, if it’s text. Usually 0; resources keep their text in Unicode.', 'CodePage'),
            field('Reserved', at + 12, 4, b.u32(at + 12), 'Should be 0.', 'Reserved'),
        ],
    };
}

/** IMAGE_RESOURCE_DIR_STRING_U: a resource's name, a length and that many UTF-16 characters. */
export function resourceName(at: number, n: number, text: string): Field {
    return {
        ...field(text, at, 2 + n * 2, `"${text}"`, 'A name for a resource or a type of resource, with its length first.', 'IMAGE_RESOURCE_DIR_STRING_U'),
        children: [
            field('Length', at, 2, n, 'How many characters the name has. It has no zero at its end.', 'Length'),
            field('Name', at + 2, n * 2, `"${text}"`, 'The name in UTF-16, two bytes per character.', 'NameString'),
        ],
    };
}

/** What each kind of base relocation does, and its name: some kinds mean different things on different processors. */
export function relocationKind(type: number, machine: number): [string, string] {
    const arm = machine === 0x1c0 || machine === 0x1c2 || machine === 0x1c4;
    const mips = machine === 0x166 || machine === 0x169 || machine === 0x266 || machine === 0x366 || machine === 0x466;
    const riscv = machine === 0x5032 || machine === 0x5064 || machine === 0x5128;
    const loong = machine === 0x6232 || machine === 0x6264;
    switch (type) {
        case 0:
            return ['Padding', 'IMAGE_REL_BASED_ABSOLUTE'];
        case 1:
            return ['The high 16 bits of an address', 'IMAGE_REL_BASED_HIGH'];
        case 2:
            return ['The low 16 bits of an address', 'IMAGE_REL_BASED_LOW'];
        case 3:
            return ['A 32-bit address', 'IMAGE_REL_BASED_HIGHLOW'];
        case 4:
            return ['The high 16 bits of an address, adjusted by the next entry', 'IMAGE_REL_BASED_HIGHADJ'];
        case 5:
            if (mips) return ['A MIPS jump’s address', 'IMAGE_REL_BASED_MIPS_JMPADDR'];
            if (arm) return ['An address in a MOVW and MOVT pair', 'IMAGE_REL_BASED_ARM_MOV32'];
            if (riscv) return ['The high 20 bits of an address', 'IMAGE_REL_BASED_RISCV_HIGH20'];
            break;
        case 7:
            if (arm) return ['An address in a Thumb MOVW and MOVT pair', 'IMAGE_REL_BASED_THUMB_MOV32'];
            if (riscv) return ['The low 12 bits of an address, in an I-type instruction', 'IMAGE_REL_BASED_RISCV_LOW12I'];
            break;
        case 8:
            if (riscv) return ['The low 12 bits of an address, in an S-type instruction', 'IMAGE_REL_BASED_RISCV_LOW12S'];
            if (loong) return ['An address loaded by LA', machine === 0x6232 ? 'IMAGE_REL_BASED_LOONGARCH32_MARK_LA' : 'IMAGE_REL_BASED_LOONGARCH64_MARK_LA'];
            break;
        case 9:
            if (mips) return ['A MIPS16 jump’s address', 'IMAGE_REL_BASED_MIPS_JMPADDR16'];
            break;
        case 10:
            return ['A 64-bit address', 'IMAGE_REL_BASED_DIR64'];
    }
    return [`Type ${type}, not one this processor has`, `type ${type}`];
}

/** IMAGE_DEBUG_DIRECTORY: a 28-byte entry saying where a kind of debug information is. */
export function debugEntry(b: Bytes, e: number, value: string, reproducible: boolean): Field {
    const type = b.u32(e + 12);
    return {
        ...field(debugKind(type)[0].toUpperCase() + debugKind(type).slice(1), e, 28, value, debugNote(type), 'IMAGE_DEBUG_DIRECTORY'),
        children: [
            field('Flags', e, 4, b.u32(e), 'Reserved: 0.', 'Characteristics'),
            stampField(b, e + 4, 'Made', 'When the debug information was made, in seconds since 1970.', reproducible),
            {
                ...version(b, e + 8, 2, 'Version', 'The version of the debug information’s format.', 'MajorVersion', 'MinorVersion'),
                // .NET marks a CodeView entry whose PDB is a portable one with "PM", back to front, for its minor version.
                ...(type === 2 && b.u16(e + 10) === 0x504d ? { value: 'A portable PDB', note: '.NET’s own kind of PDB, which works outside Windows: the minor version, 0x504D, says so.' } : {}),
            },
            field('Type', e + 12, 4, debugKind(type), 'What kind of debug information it is.', 'Type', DEBUG_TYPES[type]?.[1] ?? type),
            field('Size', e + 16, 4, bytesLabel(b.u32(e + 16)), 'How many bytes it takes.', 'SizeOfData', b.u32(e + 16)),
            field('Address', e + 20, 4, b.u32(e + 20) ? rvaText(b.u32(e + 20)) : 'Not loaded', 'Where it is once loaded, or 0 when it isn’t loaded.', 'AddressOfRawData', h(b.u32(e + 20), 8)),
            field('File offset', e + 24, 4, b.u32(e + 24).toLocaleString('en-US'), 'Where it is in the file.', 'PointerToRawData', h(b.u32(e + 24), 8)),
        ],
    };
}

/**
 * The CodeView record a CodeView debug entry points to: "RSDS" (CV_INFO_PDB70), the PDB's GUID, its age and path; or,
 * from older linkers, "NB10" (CV_INFO_PDB20), an offset, a time and the age before the path. Null when it's neither.
 */
export function codeView(b: Bytes, at: number, size: number): { path: string; field: Field } | null {
    const cv = b.ascii(at, 4);
    if (cv !== 'RSDS' && cv !== 'NB10') return null;
    const seven = cv === 'RSDS';
    const from = at + (seven ? 24 : 16);
    const room = Math.max(0, at + size - from);
    const raw = b.ascii(from, room);
    const path = raw.replace(/\0[\s\S]*$/, '');
    const children = seven
        ? [
              field('Signature', at, 4, '"RSDS"', 'A PDB 7.0 record.', 'CvSignature'),
              field('PDB’s GUID', at + 4, 16, guid(b.data, at + 4), 'Made new each time the PDB is: a debugger takes the PDB only if its GUID is this.', 'Signature'),
              field('Age', at + 20, 4, b.u32(at + 20), 'How many times the PDB was written to; it must agree with the PDB’s too.', 'Age'),
          ]
        : [
              field('Signature', at, 4, '"NB10"', 'A PDB 2.0 record, from linkers before Visual C++ 7.', 'CvSignature'),
              field('Offset', at + 4, 4, b.u32(at + 4), 'Always 0: the debug information is in another file.', 'Offset'),
              field('PDB’s time', at + 8, 4, date(b.u32(at + 8)), 'When the PDB was made: a debugger takes the PDB only if its time is this.', 'Signature', b.u32(at + 8)),
              field('Age', at + 12, 4, b.u32(at + 12), 'How many times the PDB was written to.', 'Age'),
          ];
    if (room) children.push(field('PDB path', from, Math.min(room, path.length + 1), path, 'Where the linker wrote the PDB file, ending with a zero byte.', 'PdbFileName'));
    return {
        path,
        field: {
            ...field('Debug info (CodeView)', at, size, path, 'Where the debugger finds the program’s symbols: the PDB file the linker wrote.', seven ? 'CV_INFO_PDB70' : 'CV_INFO_PDB20'),
            children: within(children, at, at + size, 'After the path', 'Nothing says what these are. Usually zeros, to line up what follows.'),
        },
    };
}

/** IMAGE_TLS_DIRECTORY32 or 64. Its addresses are in memory, from the image base, not RVAs. */
export function tlsDirectory(b: Bytes, at: number, wide: boolean, base: number): Field {
    const w = wide ? 8 : 4;
    const va = (k: number) => (wide ? u64(b, at + k) : b.u32(at + k));
    const where = (v: number) => (v ? `0x${hex64(v)}${v >= base ? ` (${rvaText(v - base)})` : ''}` : 'None');
    const ptr = (name: string, i: number, note: string, term: string) => field(name, at + i * w, w, where(va(i * w)), note, term, `0x${hex64(va(i * w))}`);
    const flags = b.u32(at + 4 * w + 4);
    const align = (flags >>> 20) & 15;
    return {
        ...field(
            'TLS directory',
            at,
            w * 4 + 8,
            'Thread-local storage',
            'The data each thread gets its own copy of, and the functions Windows calls as a thread starts or ends.',
            wide ? 'IMAGE_TLS_DIRECTORY64' : 'IMAGE_TLS_DIRECTORY32'
        ),
        children: [
            ptr('Data starts at', 0, 'Where the data each thread starts with is: the template that’s copied for it. An address in memory, not an RVA.', 'StartAddressOfRawData'),
            ptr('Data ends at', 1, 'Where that template ends.', 'EndAddressOfRawData'),
            ptr('Index at', 2, 'Where Windows writes which slot of thread-local storage is this program’s.', 'AddressOfIndex'),
            ptr('Callbacks at', 3, 'Where the list of callbacks is: each runs before the program’s own entry point, and as every thread starts and ends.', 'AddressOfCallBacks'),
            field('Zeros after', at + 4 * w, 4, bytesLabel(b.u32(at + 4 * w)), 'How many zeros follow the template in each thread’s copy.', 'SizeOfZeroFill', b.u32(at + 4 * w)),
            field('Flags', at + 4 * w + 4, 4, align ? `Aligned to ${bytesLabel(1 << (align - 1))}` : 'None', 'Only the alignment bits (as a section’s) are used.', 'Characteristics', h(flags, 8)),
        ],
    };
}

const COR_FLAGS: Flag[] = [
    [0x1, 'Only IL', 'COMIMAGE_FLAGS_ILONLY', 'It holds only .NET’s intermediate language, no machine code.'],
    [0x2, '32-bit only', 'COMIMAGE_FLAGS_32BITREQUIRED', 'It must run as a 32-bit process.'],
    [0x4, 'IL library', 'COMIMAGE_FLAGS_IL_LIBRARY', 'A library of intermediate language compiled ahead of time.'],
    [0x8, 'Strong-name signed', 'COMIMAGE_FLAGS_STRONGNAMESIGNED', 'It has a strong-name signature.'],
    [0x10, 'Native entry point', 'COMIMAGE_FLAGS_NATIVE_ENTRYPOINT', 'Its entry point is machine code, an RVA, not a method’s token.'],
    [0x10000, 'Track debug data', 'COMIMAGE_FLAGS_TRACKDEBUGDATA', 'The runtime should keep track of debug information.'],
    [0x20000, '32-bit preferred', 'COMIMAGE_FLAGS_32BITPREFERRED', 'It runs as a 32-bit process where it can.'],
];

/** IMAGE_COR20_HEADER, the .NET runtime header: ECMA-335 II.25.3.3. */
export function clrHeader(b: Bytes, at: number): Field {
    const pair = (name: string, k: number, note: string, term: string): Field => {
        const rva = b.u32(at + k);
        const size = b.u32(at + k + 4);
        return {
            ...field(name, at + k, 8, rva || size ? `${rvaText(rva)}, ${bytesLabel(size)}` : 'None', note, term),
            children: [
                field('Address', at + k, 4, rvaText(rva), 'Where it is once loaded, from the image base, or 0 when there’s none.', 'VirtualAddress', h(rva, 8)),
                field('Size', at + k + 4, 4, bytesLabel(size), 'How many bytes it takes.', 'Size', size),
            ],
        };
    };
    const flags = b.u32(at + 16);
    const entry = b.u32(at + 20);
    return {
        ...field(
            '.NET runtime header',
            at,
            72,
            `version ${b.u16(at + 4)}.${b.u16(at + 6)}`,
            'What the .NET runtime needs to run the program: where its metadata is, and how it starts.',
            'IMAGE_COR20_HEADER'
        ),
        children: [
            field('Size', at, 4, bytesLabel(b.u32(at)), 'The header’s own size: 72 bytes.', 'cb', b.u32(at)),
            version(b, at + 4, 2, 'Runtime version', 'The oldest version of the runtime it needs: 2.5 for every .NET program since 2.0.', 'MajorRuntimeVersion', 'MinorRuntimeVersion'),
            pair('Metadata', 8, 'Where the metadata is: the program’s types, methods and strings.', 'MetaData'),
            flagsField('Flags', at + 16, 4, flags, COR_FLAGS, 'What kind of .NET program it is.', 'Flags'),
            field(
                'Entry point',
                at + 20,
                4,
                flags & 0x10 ? rvaText(entry) : entry ? `Token 0x${hex(entry)}` : 'None',
                flags & 0x10 ? 'An RVA, as its flags say: machine code to start at.' : 'The token of the method it starts in (06 is the method table), or 0 for a library.',
                'EntryPointToken',
                h(entry, 8)
            ),
            pair('Resources', 24, 'Where its managed resources are.', 'Resources'),
            pair('Strong-name signature', 32, 'Where the hash signed with its strong name is.', 'StrongNameSignature'),
            pair('Code manager table', 40, 'Reserved: 0.', 'CodeManagerTable'),
            pair('Vtable fixups', 48, 'Where the table of methods to be called from machine code is.', 'VTableFixups'),
            pair('Export address table jumps', 56, 'Reserved: 0.', 'ExportAddressTableJumps'),
            pair('Ahead-of-time header', 64, 'Where the header of code compiled ahead of time is (ReadyToRun), or 0.', 'ManagedNativeHeader'),
        ],
    };
}

/**
 * The .NET metadata (ECMA-335 II.24.2): its root (II.24.2.1), the stream headers (II.24.2.2) and each stream, `room`
 * bytes of it in the file; null when it doesn't start as metadata does.
 */
export function metadata(b: Bytes, at: number, room: number): { version: string; field: Field } | null {
    if (room < 20 || b.u32(at) !== 0x424a5342) return null;
    const length = b.u32(at + 12);
    const vlen = Math.min(length, room - 20, 255);
    const text = b.asciiz(at + 16).text.slice(0, vlen);
    const p = at + 16 + vlen;
    const count = b.u16(p + 2);
    const children: Field[] = [
        field('Signature', at, 4, '"BSJB"', 'Marks the metadata root. The letters are the initials of four of .NET’s makers.', 'Signature', '0x424A5342'),
        field('Major version', at + 4, 2, b.u16(at + 4), 'Ignored: 1.', 'MajorVersion'),
        field('Minor version', at + 6, 2, b.u16(at + 6), 'Ignored: 1.', 'MinorVersion'),
        field('Reserved', at + 8, 4, b.u32(at + 8), 'Should be 0.', 'Reserved'),
        field('Version length', at + 12, 4, bytesLabel(length), 'How long the version text is, rounded up to 4 bytes.', 'Length', length),
        field('Version', at + 16, vlen, `"${text}"`, 'The version of the runtime it was made for, ending with zeros.', 'Version'),
        field('Flags', p, 2, b.u16(p), 'Reserved: 0.', 'Flags'),
        field('Streams', p + 2, 2, count, 'How many streams there are, each with a header after this.', 'Streams'),
    ];
    const streams: Field[] = [];
    let q = p + 4;
    for (let i = 0; i < Math.min(count, 64) && q + 9 <= at + room; i++) {
        const offset = b.u32(q);
        const size = b.u32(q + 4);
        const name = b.asciiz(q + 8).text.slice(0, 32);
        const nameLength = Math.ceil((name.length + 1) / 4) * 4;
        children.push({
            ...field(`Stream header ${name}`, q, 8 + nameLength, `${bytesLabel(size)} at ${offset.toLocaleString('en-US')}`, 'One stream: where it is, how long, and its name.', 'Stream header'),
            children: [
                field('Offset', q, 4, offset.toLocaleString('en-US'), 'Where the stream is, from the metadata root.', 'Offset'),
                field('Size', q + 4, 4, bytesLabel(size), 'How long it is, a multiple of 4 bytes.', 'Size', size),
                field('Name', q + 8, nameLength, `"${name}"`, 'Its name, ending with zeros to a multiple of 4 bytes.', 'Name'),
            ],
        });
        if (offset + size <= room && size) streams.push(field(`Stream ${name}`, at + offset, size, bytesLabel(size), STREAMS[name] ?? 'A stream the specification doesn’t name.'));
        q += 8 + nameLength;
    }
    const root = { ...field('Metadata root', at, Math.min(q, at + room) - at, `"${text}"`, 'Says which runtime it’s for, and where its streams are.', 'Metadata root'), children };
    // Streams that overlap one another (or the root) are a file built to confuse: only the first of each place is shown.
    const placed: Field[] = [root];
    for (const s of streams.sort((x, y) => x.offset - y.offset)) if (s.offset >= placed.at(-1)!.offset + placed.at(-1)!.length) placed.push(s);
    return {
        version: text,
        field: {
            ...field('.NET metadata', at, room, `for runtime ${text}`, 'The program’s types and methods, which the .NET runtime reads.', 'Metadata'),
            children: within(placed, at, at + room, 'Not in a stream', 'None of the stream headers points here.'),
        },
    };
}

const STREAMS: Record<string, string> = {
    '#~': 'The metadata tables: every type, method, field and reference, as rows.',
    '#-': 'The metadata tables, in the uncompressed form some compilers write.',
    '#Strings': 'The names of types, methods and the rest, each ending with a zero byte.',
    '#US': 'The program’s own strings, as its code uses them, in UTF-16.',
    '#GUID': 'The GUIDs, 16 bytes each.',
    '#Blob': 'Signatures, constants and other values, each with its length first.',
};

const GUARD_FLAGS: Flag[] = [
    [0x100, 'Checked calls', 'IMAGE_GUARD_CF_INSTRUMENTED', 'Its indirect calls are checked (Control Flow Guard).'],
    [0x200, 'Checked writes', 'IMAGE_GUARD_CFW_INSTRUMENTED', 'Its writes are checked.'],
    [0x400, 'Function table', 'IMAGE_GUARD_CF_FUNCTION_TABLE_PRESENT', 'It has a table of the functions indirect calls may go to.'],
    [0x800, 'No security cookie', 'IMAGE_GUARD_SECURITY_COOKIE_UNUSED', 'It doesn’t use the /GS security cookie.'],
    [0x1000, 'Protected delay-load addresses', 'IMAGE_GUARD_PROTECT_DELAYLOAD_IAT', 'Its delay-loaded addresses are kept read-only.'],
    [0x2000, 'Delay-load addresses on their own', 'IMAGE_GUARD_DELAYLOAD_IAT_IN_ITS_OWN_SECTION', 'Its delay-loaded addresses are in a section of their own.'],
    [0x4000, 'Export suppression information', 'IMAGE_GUARD_CF_EXPORT_SUPPRESSION_INFO_PRESENT', 'Its function table says which exports may be called indirectly.'],
    [0x8000, 'Export suppression', 'IMAGE_GUARD_CF_ENABLE_EXPORT_SUPPRESSION', 'Exports can’t be called indirectly unless allowed.'],
    [0x10000, 'Long jump table', 'IMAGE_GUARD_CF_LONGJUMP_TABLE_PRESENT', 'It has a table of where longjmp may go.'],
    [0x20000, 'Return flow checked', 'IMAGE_GUARD_RF_INSTRUMENTED', 'Its returns are checked (Return Flow Guard).'],
    [0x40000, 'Return flow guard', 'IMAGE_GUARD_RF_ENABLE', 'Return Flow Guard is on.'],
    [0x80000, 'Strict return flow guard', 'IMAGE_GUARD_RF_STRICT', 'Return Flow Guard is on, strictly.'],
    [0x100000, 'Retpoline', 'IMAGE_GUARD_RETPOLINE_PRESENT', 'It was built with retpolines, against Spectre.'],
    [0x400000, 'EH continuation table', 'IMAGE_GUARD_EH_CONTINUATION_TABLE_PRESENT', 'It has a table of where exception handlers may continue.'],
    [0x800000, 'Extended flow guard', 'IMAGE_GUARD_XFG_ENABLED', 'Its indirect calls are checked by the types of the functions they call (XFG).'],
    [0x1000000, 'Cast guard', 'IMAGE_GUARD_CASTGUARD_PRESENT', 'Its casts are checked.'],
    [0x2000000, 'Memcpy guard', 'IMAGE_GUARD_MEMCPY_PRESENT', 'Its copies are checked.'],
];

/**
 * IMAGE_LOAD_CONFIG_DIRECTORY32 or 64: settings for the loader and where the tables of Windows' protections are. It grew
 * with each Windows, its first field saying how much of it there is; only the fields inside `length` are read.
 */
export function loadConfig(b: Bytes, at: number, length: number, wide: boolean, base: number): Field {
    const w = wide ? 8 : 4;
    const out: Field[] = [];
    let p = at;
    const va = (v: number) => (v ? `0x${hex64(v)}${v >= base && v - base < 2 ** 32 ? ` (${rvaText(v - base)})` : ''}` : 'None');
    const read = (n: number) => (n === 8 ? u64(b, p) : n === 4 ? b.u32(p) : b.u16(p));
    /** The next member, `n` bytes (`w` for a pointer's size): a count, an address, or as `show` says. */
    const next = (name: string, n: number, kind: 'count' | 'va' | 'size' | ((v: number) => string), note: string, term: string) => {
        if (p + n > at + length) return;
        const v = read(n);
        const shown = kind === 'count' ? v.toLocaleString('en-US') : kind === 'va' ? va(v) : kind === 'size' ? bytesLabel(v) : kind(v);
        out.push(field(name, p, n, shown, note, term, n === 2 ? h(v, 4) : `0x${n === 8 ? hex64(v).padStart(16, '0') : hex(v)}`));
        p += n;
    };
    const take = (f: Field, n: number) => {
        if (p + n > at + length) return;
        out.push(f);
        p += n;
    };
    next('Size', 4, 'size', 'How many bytes of the structure there are: it grew with each Windows, and only the fields inside this size are read.', 'Size');
    next('Made', 4, (v) => date(v), 'When it was made, in seconds since 1970. Usually 0.', 'TimeDateStamp');
    next('Major version', 2, 'count', 'Usually 0.', 'MajorVersion');
    next('Minor version', 2, 'count', 'Usually 0.', 'MinorVersion');
    next('Global flags cleared', 4, (v) => h(v, 8), 'Windows’ global debugging flags to clear as it loads the program.', 'GlobalFlagsClear');
    next('Global flags set', 4, (v) => h(v, 8), 'Windows’ global debugging flags to set as it loads the program.', 'GlobalFlagsSet');
    next(
        'Critical section timeout',
        4,
        (v) => (v ? `${v.toLocaleString('en-US')} ms` : 'Windows’ own'),
        'How long a wait for a critical section may take before it’s reported.',
        'CriticalSectionDefaultTimeout'
    );
    next('Free block threshold', w, 'size', 'How big a free block of the heap must be before it’s given back to Windows.', 'DeCommitFreeBlockThreshold');
    next('Total free threshold', w, 'size', 'How much of the heap must be free before it’s given back to Windows.', 'DeCommitTotalFreeThreshold');
    next('Lock prefix table at', w, 'va', 'Where the list of LOCK prefixes is, to remove on a computer with one processor (32-bit only).', 'LockPrefixTable');
    next('Largest allocation', w, 'size', 'The largest block the heap may hand out.', 'MaximumAllocationSize');
    next('Virtual memory threshold', w, 'size', 'Blocks bigger than this are taken straight from Windows, not from the heap.', 'VirtualMemoryThreshold');
    if (wide) {
        next('Processor affinity', 8, (v) => (v ? `0x${hex64(v)}` : 'Any'), 'Which processors it may run on, a bit each; 0 for any.', 'ProcessAffinityMask');
        next('Heap flags', 4, (v) => h(v, 8), 'The flags the program’s heap is made with.', 'ProcessHeapFlags');
    } else {
        next('Heap flags', 4, (v) => h(v, 8), 'The flags the program’s heap is made with.', 'ProcessHeapFlags');
        next('Processor affinity', 4, (v) => (v ? h(v, 8) : 'Any'), 'Which processors it may run on, a bit each; 0 for any.', 'ProcessAffinityMask');
    }
    next('Service pack', 2, (v) => (v ? String(v) : 'None'), 'The service pack version it asks for.', 'CSDVersion');
    next('Dependent load flags', 2, (v) => h(v, 4), 'How the libraries it loads are searched for, as LoadLibraryEx’s flags.', 'DependentLoadFlags');
    next('Edit list', w, 'va', 'Reserved for Windows.', 'EditList');
    next('Security cookie at', w, 'va', 'Where the /GS security cookie is: a random value checked before a function returns, against stack overflows.', 'SecurityCookie');
    next('Safe handlers at', w, 'va', 'Where the list of the only exception handlers allowed is (SafeSEH, 32-bit only).', 'SEHandlerTable');
    next('Safe handlers', w, 'count', 'How many handlers that list has.', 'SEHandlerCount');
    next('Call check at', w, 'va', 'Where the address of the function that checks an indirect call is (Control Flow Guard).', 'GuardCFCheckFunctionPointer');
    next('Call dispatch at', w, 'va', 'Where the address of the function that checks and makes an indirect call is.', 'GuardCFDispatchFunctionPointer');
    next('Function table at', w, 'va', 'Where the list of the functions indirect calls may go to is.', 'GuardCFFunctionTable');
    next('Functions', w, 'count', 'How many functions that list has.', 'GuardCFFunctionCount');
    if (p + 4 <= at + length) {
        const v = b.u32(p);
        const stride = v >>> 28;
        take(
            flagsField(
                'Guard flags',
                p,
                4,
                v,
                GUARD_FLAGS,
                'Which of Windows’ protections it was built with.',
                'GuardFlags',
                false,
                0xf0000000,
                stride
                    ? [
                          field(
                              'Extra bytes per function',
                              p,
                              4,
                              stride,
                              'How many bytes of flags follow each RVA in the function table.',
                              'IMAGE_GUARD_CF_FUNCTION_TABLE_SIZE_MASK',
                              h((stride << 28) >>> 0, 8)
                          ),
                      ]
                    : []
            ),
            4
        );
    }
    if (p + 12 <= at + length)
        take(
            {
                ...field('Code integrity', p, 12, b.u16(p) ? h(b.u16(p), 4) : 'None', 'Settings for checking the program’s signature as it loads.', 'CodeIntegrity'),
                children: [
                    field('Flags', p, 2, h(b.u16(p), 4), 'Whether it has a catalog of signatures, and what kind.', 'Flags'),
                    field('Catalog', p + 2, 2, b.u16(p + 2), '0xFFFF when there is no catalog.', 'Catalog'),
                    field('Catalog offset', p + 4, 4, b.u32(p + 4), 'Where the catalog is in the file.', 'CatalogOffset'),
                    field('Reserved', p + 8, 4, b.u32(p + 8), 'Should be 0.', 'Reserved'),
                ],
            },
            12
        );
    next('Address-taken imports at', w, 'va', 'Where the list of imported functions whose addresses are taken is.', 'GuardAddressTakenIatEntryTable');
    next('Address-taken imports', w, 'count', 'How many that list has.', 'GuardAddressTakenIatEntryCount');
    next('Long jump targets at', w, 'va', 'Where the list of places longjmp may go to is.', 'GuardLongJumpTargetTable');
    next('Long jump targets', w, 'count', 'How many that list has.', 'GuardLongJumpTargetCount');
    next('Dynamic relocations at', w, 'va', 'Where the dynamic value relocations are.', 'DynamicValueRelocTable');
    next('Hybrid metadata at', w, 'va', 'Where the metadata of an ARM64EC or x86 hybrid program is (CHPE).', 'CHPEMetadataPointer');
    next('Return flow failure routine', w, 'va', 'The function called when a return isn’t where it should be.', 'GuardRFFailureRoutine');
    next('Return flow failure pointer', w, 'va', 'Where that function’s address is.', 'GuardRFFailureRoutineFunctionPointer');
    next('Dynamic relocations offset', 4, 'count', 'Where the dynamic value relocations are, in the section named next.', 'DynamicValueRelocTableOffset');
    next('Dynamic relocations section', 2, 'count', 'Which section (from 1) they are in.', 'DynamicValueRelocTableSection');
    next('Reserved', 2, 'count', 'Should be 0.', 'Reserved2');
    next('Stack check pointer', w, 'va', 'Where the address of the function that checks the stack pointer is (Return Flow Guard).', 'GuardRFVerifyStackPointerFunctionPointer');
    next('Hot patch table offset', 4, 'count', 'Where the table for hot patching is.', 'HotPatchTableOffset');
    next('Reserved', 4, 'count', 'Should be 0.', 'Reserved3');
    next('Enclave configuration at', w, 'va', 'Where the settings of its secure enclave are, if it’s one.', 'EnclaveConfigurationPointer');
    next('Volatile metadata at', w, 'va', 'Where the information for running x86 code on ARM64 is.', 'VolatileMetadataPointer');
    next('EH continuation table at', w, 'va', 'Where the list of places exception handlers may continue at is.', 'GuardEHContinuationTable');
    next('EH continuations', w, 'count', 'How many that list has.', 'GuardEHContinuationCount');
    next('XFG check at', w, 'va', 'Where the address of the function that checks a call by its type is (XFG).', 'GuardXFGCheckFunctionPointer');
    next('XFG dispatch at', w, 'va', 'Where the address of the function that checks and makes such a call is.', 'GuardXFGDispatchFunctionPointer');
    next('XFG table dispatch at', w, 'va', 'Where the address of the one for calls through a table is.', 'GuardXFGTableDispatchFunctionPointer');
    next('Cast guard failure mode', w, 'va', 'Where Windows says what a failed cast check does.', 'CastGuardOsDeterminedFailureMode');
    next('Memcpy guard at', w, 'va', 'Where the address of the function that checks copies is.', 'GuardMemcpyFunctionPointer');
    return {
        ...field(
            'Load configuration',
            at,
            length,
            bytesLabel(length),
            'Settings for the loader, and where the tables of Windows’ protections are.',
            wide ? 'IMAGE_LOAD_CONFIG_DIRECTORY64' : 'IMAGE_LOAD_CONFIG_DIRECTORY32'
        ),
        children: within(out, at, at + length, 'Newer than this reader', 'Fields a later Windows added.'),
    };
}

/** WIN_CERTIFICATE's header, before the signature itself. */
export function certificateHeader(b: Bytes, p: number, kind: string): Field[] {
    const revision = b.u16(p + 4);
    const type = b.u16(p + 6);
    return [
        field('Length', p, 4, bytesLabel(b.u32(p)), 'How many bytes it takes, this header included. The next starts at a multiple of 8 after it.', 'dwLength', b.u32(p)),
        field(
            'Revision',
            p + 4,
            2,
            revision === 0x200 ? '2.0' : revision === 0x100 ? '1.0' : h(revision, 4),
            'The version of the structure: 2.0 is the one Windows uses now.',
            'wRevision',
            revision === 0x200 ? 'WIN_CERT_REVISION_2_0' : revision === 0x100 ? 'WIN_CERT_REVISION_1_0' : h(revision, 4)
        ),
        field('Type', p + 6, 2, kind, 'What kind of signature follows: Authenticode is PKCS #7.', 'wCertificateType', CERT_TYPES[type] ?? type),
    ];
}
const CERT_TYPES: Record<number, string> = { 1: 'WIN_CERT_TYPE_X509', 2: 'WIN_CERT_TYPE_PKCS_SIGNED_DATA', 3: 'WIN_CERT_TYPE_RESERVED_1', 4: 'WIN_CERT_TYPE_TS_STACK_SIGNED' };

const STORAGE_CLASSES: Record<number, [string, string]> = {
    0: ['no class', 'IMAGE_SYM_CLASS_NULL'],
    1: ['a local variable', 'IMAGE_SYM_CLASS_AUTOMATIC'],
    2: ['visible everywhere', 'IMAGE_SYM_CLASS_EXTERNAL'],
    3: ['visible in its file only', 'IMAGE_SYM_CLASS_STATIC'],
    4: ['a register variable', 'IMAGE_SYM_CLASS_REGISTER'],
    5: ['defined elsewhere', 'IMAGE_SYM_CLASS_EXTERNAL_DEF'],
    6: ['a label', 'IMAGE_SYM_CLASS_LABEL'],
    7: ['an undefined label', 'IMAGE_SYM_CLASS_UNDEFINED_LABEL'],
    8: ['a member of a structure', 'IMAGE_SYM_CLASS_MEMBER_OF_STRUCT'],
    9: ['a function’s argument', 'IMAGE_SYM_CLASS_ARGUMENT'],
    10: ['a structure’s name', 'IMAGE_SYM_CLASS_STRUCT_TAG'],
    11: ['a member of a union', 'IMAGE_SYM_CLASS_MEMBER_OF_UNION'],
    12: ['a union’s name', 'IMAGE_SYM_CLASS_UNION_TAG'],
    13: ['a type’s name', 'IMAGE_SYM_CLASS_TYPE_DEFINITION'],
    14: ['an undefined static', 'IMAGE_SYM_CLASS_UNDEFINED_STATIC'],
    15: ['an enumeration’s name', 'IMAGE_SYM_CLASS_ENUM_TAG'],
    16: ['a member of an enumeration', 'IMAGE_SYM_CLASS_MEMBER_OF_ENUM'],
    17: ['a register argument', 'IMAGE_SYM_CLASS_REGISTER_PARAM'],
    18: ['a bit field', 'IMAGE_SYM_CLASS_BIT_FIELD'],
    100: ['a block’s start or end', 'IMAGE_SYM_CLASS_BLOCK'],
    101: ['a function’s start or end', 'IMAGE_SYM_CLASS_FUNCTION'],
    102: ['the end of a structure', 'IMAGE_SYM_CLASS_END_OF_STRUCT'],
    103: ['a source file', 'IMAGE_SYM_CLASS_FILE'],
    104: ['a section', 'IMAGE_SYM_CLASS_SECTION'],
    105: ['a weak external', 'IMAGE_SYM_CLASS_WEAK_EXTERNAL'],
    107: ['a .NET token', 'IMAGE_SYM_CLASS_CLR_TOKEN'],
    255: ['the end of a function', 'IMAGE_SYM_CLASS_END_OF_FUNCTION'],
};

/** What the linker does when several files have the same section (a COMDAT), by its number. */
const SELECTION: Record<number, [string, string]> = {
    0: ['Not one of several', '0'],
    1: ['Only one may have it', 'IMAGE_COMDAT_SELECT_NODUPLICATES'],
    2: ['Any one is kept', 'IMAGE_COMDAT_SELECT_ANY'],
    3: ['Any one is kept, all being the same size', 'IMAGE_COMDAT_SELECT_SAME_SIZE'],
    4: ['Any one is kept, all being the same', 'IMAGE_COMDAT_SELECT_EXACT_MATCH'],
    5: ['Kept if another section is', 'IMAGE_COMDAT_SELECT_ASSOCIATIVE'],
    6: ['The largest is kept', 'IMAGE_COMDAT_SELECT_LARGEST'],
};
const WEAK: Record<number, [string, string]> = {
    1: ['Libraries aren’t searched for it', 'IMAGE_WEAK_EXTERN_SEARCH_NOLIBRARY'],
    2: ['Libraries are searched for it', 'IMAGE_WEAK_EXTERN_SEARCH_LIBRARY'],
    3: ['It’s another name for that symbol', 'IMAGE_WEAK_EXTERN_SEARCH_ALIAS'],
};

/**
 * A symbol's auxiliary records, in the five forms "PE Format" gives: a file's name, a section, a function, a function's
 * start and end, and a weak external. Null for any other. The names are the ones that page gives.
 */
function auxiliary(b: Bytes, at: number, length: number, sym: { cls: number; section: number; fn: boolean; value: number }): { value: string; note: string; children?: Field[] } | null {
    if (sym.cls === 103)
        return { value: `"${b.ascii(at, length).replace(/\0[\s\S]*$/, '')}"`, note: 'The source file’s name, padded with zeros. The symbols after it, up to the next file, come from it.' };
    if (length < 18) return null;
    const u32 = (name: string, k: number, note: string, term: string, show: (v: number) => string | number = (v) => v) => field(name, at + k, 4, show(b.u32(at + k)), note, term, b.u32(at + k));
    const unused = (k: number, n: number) => field('Unused', at + k, n, plural(n, 'byte'), 'Not used.', 'Unused');
    const more = length > 18 ? [field('More records', at + 18, length - 18, bytesLabel(length - 18), 'This kind of symbol has one record: the spec says nothing of any after it.')] : [];
    const none = (v: number) => (v ? v.toLocaleString('en-US') : 'None');
    // GNU's linker gives functions defined elsewhere a function's record too, all zeros: one with no choice is no weak external.
    const weak = sym.cls === 105 || (sym.cls === 2 && sym.section === 0 && sym.value === 0 && b.u32(at + 4) !== 0);
    if (sym.fn && (sym.cls === 2 || sym.cls === 3) && !weak) {
        return {
            value: b.u32(at + 4) ? `${bytesLabel(b.u32(at + 4))} of code` : 'Its size isn’t given',
            note: 'A function’s size, and where to find more about it.',
            children: [
                u32('Start symbol', 0, 'The number of the symbol for the function’s start (.bf), counting symbols and their records from 0.', 'TagIndex', none),
                u32('Size', 4, 'How many bytes of code the function has. GNU’s linker leaves it 0.', 'TotalSize', (v) => (v ? bytesLabel(v) : 'Not given')),
                u32('Line numbers at', 8, 'Where the function’s line numbers are in the file, or 0.', 'PointerToLinenumber', none),
                u32('Next function', 12, 'The number of the symbol for the next function, or 0.', 'PointerToNextFunction', none),
                unused(16, 2),
                ...more,
            ],
        };
    }
    if (sym.cls === 101)
        return {
            value: `line ${b.u16(at + 4).toLocaleString('en-US')}`,
            note: 'Where a function starts or ends in its source file.',
            children: [
                unused(0, 4),
                field('Line', at + 4, 2, b.u16(at + 4), 'The line in the source file, from 1.', 'Linenumber'),
                unused(6, 6),
                u32('Next function', 12, 'The number of the symbol for the next function’s start, or 0.', 'PointerToNextFunction', none),
                unused(16, 2),
                ...more,
            ],
        };
    if (weak) {
        const how = b.u32(at + 4);
        return {
            value: `symbol ${b.u32(at).toLocaleString('en-US')} if there’s no other`,
            note: 'A weak external: the symbol to use instead if no file defines this one.',
            children: [
                u32('Instead', 0, 'The number of the symbol to use instead, counting symbols and their records from 0.', 'TagIndex', (v) => `Symbol ${v.toLocaleString('en-US')}`),
                field('How', at + 4, 4, WEAK[how]?.[0] ?? how, 'Whether the linker looks for it in libraries first.', 'Characteristics', WEAK[how]?.[1] ?? how),
                unused(8, 10),
                ...more,
            ],
        };
    }
    if (sym.cls === 3) {
        const pick = b.u8(at + 14);
        return {
            value: bytesLabel(b.u32(at)),
            note: 'One file’s piece of a section, as it was before linking.',
            children: [
                u32('Size', 0, 'How many bytes the piece takes.', 'Length', bytesLabel),
                field('Relocations', at + 4, 2, b.u16(at + 4), 'How many places in it had to be changed when it was linked.', 'NumberOfRelocations'),
                field('Line numbers', at + 6, 2, b.u16(at + 6), 'How many line numbers it has.', 'NumberOfLinenumbers'),
                field('Checksum', at + 8, 4, h(b.u32(at + 8), 8), 'A checksum of its bytes, for the linker to compare pieces of the same name by. 0 when it isn’t given.', 'CheckSum'),
                field('Goes with section', at + 12, 2, b.u16(at + 12) || 'None', 'For a piece kept only if another is: that one’s section number.', 'Number', b.u16(at + 12)),
                field(
                    'When there are several',
                    at + 14,
                    1,
                    SELECTION[pick]?.[0] ?? pick,
                    'What the linker does when more than one file has a piece of this name.',
                    'Selection',
                    SELECTION[pick]?.[1] ?? pick
                ),
                unused(15, 3),
                ...more,
            ],
        };
    }
    return null;
}

/**
 * IMAGE_SYMBOL: an 18-byte COFF symbol, and its auxiliary records. `end` is where the symbol table ends, `strings` where the string table is, for names
 * longer than 8 characters. Returns the field and how many records it took.
 */
export function coffSymbol(b: Bytes, at: number, end: number, strings: number, sectionName: (n: number) => string): { field: Field; records: number; name: string } {
    const long = b.u32(at) === 0;
    const offset = b.u32(at + 4);
    const name = long ? (strings + offset < b.length ? b.asciiz(strings + offset).text.slice(0, 256) : '') : b.ascii(at, 8).replace(/\0[\s\S]*$/, '');
    const section = b.i16(at + 12);
    const cls = b.u8(at + 16);
    const aux = b.u8(at + 17);
    const children = [
        long
            ? {
                  ...field('Name', at, 8, `"${name}"`, 'Longer than 8 characters: four zero bytes, then where the name is in the string table.', 'N'),
                  children: [
                      field('Zeros', at, 4, 0, 'Zeros where a short name would be: the name is in the string table.', 'Zeroes'),
                      field('Name at', at + 4, 4, offset, 'How far into the string table the name is.', 'Offset'),
                  ],
              }
            : field('Name', at, 8, `"${name}"`, 'Up to 8 characters, padded with zeros.', 'ShortName'),
        field('Value', at + 8, 4, h(b.u32(at + 8), 8), 'What it stands for: for most, where it is in its section.', 'Value'),
        field(
            'Section',
            at + 12,
            2,
            section === 0 ? 'None: defined elsewhere' : section === -1 ? 'None: its value is a constant' : section === -2 ? 'None: debugging only' : `${section}, ${sectionName(section)}`,
            'Which section it’s in, from 1; 0, -1 and -2 mean it’s in none.',
            'SectionNumber',
            section === 0 ? 'IMAGE_SYM_UNDEFINED' : section === -1 ? 'IMAGE_SYM_ABSOLUTE' : section === -2 ? 'IMAGE_SYM_DEBUG' : section
        ),
        field(
            'Type',
            at + 14,
            2,
            b.u16(at + 14) === 0x20 ? 'A function' : b.u16(at + 14) ? h(b.u16(at + 14), 4) : 'Not given',
            'Microsoft’s tools write only 0x20, a function, or 0.',
            'Type',
            h(b.u16(at + 14), 4)
        ),
        field('Storage class', at + 16, 1, STORAGE_CLASSES[cls]?.[0] ?? `class ${cls}`, 'What kind of symbol it is.', 'StorageClass', STORAGE_CLASSES[cls]?.[1] ?? cls),
        field('Auxiliary records', at + 17, 1, aux, 'How many 18-byte records with more about it follow.', 'NumberOfAuxSymbols'),
    ];
    const auxLength = Math.min(aux * 18, Math.max(0, end - at - 18));
    if (auxLength) {
        const f = field('More about it', at + 18, auxLength, plural(aux, 'record'), 'Auxiliary records: what they hold depends on the kind of symbol.', 'Auxiliary Symbol Records');
        const parts = auxiliary(b, at + 18, auxLength, { cls, section, fn: b.u16(at + 14) === 0x20, value: b.u32(at + 8) });
        children.push(parts ? { ...f, ...parts } : f);
    }
    return {
        field: {
            ...field(name || '(no name)', at, 18 + auxLength, STORAGE_CLASSES[cls]?.[0] ?? `class ${cls}`, 'One symbol: a name, and what in the program it stands for.', 'IMAGE_SYMBOL'),
            children,
        },
        records: 1 + aux,
        name,
    };
}
