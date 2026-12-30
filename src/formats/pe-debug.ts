import { type Bytes, bytesLabel, field, hex } from '../core/bytes';
import { FieldReader, h, n, plural } from '../core/field-reader';
import { Listed, type Room } from '../core/listed';
import type { Field } from '../core/types';
import { debugKind, debugNote, flagsField, rvaText, type Flag } from './pe-fields';

/**
 * The kinds of debug information a Windows program holds besides CodeView (which pe-fields.ts reads), for pe.ts: what
 * each entry of the debug directory points to. Sources, by type:
 *
 * - 1 (COFF), 4 (DBG file) and 7 and 8 (address maps): winnt.h's IMAGE_COFF_SYMBOLS_HEADER and IMAGE_DEBUG_MISC, and
 *   dbghelp.h's OMAP.
 * - 3 (frame pointer omission), 16 (reproducible build) and 20 (more DLL flags): Microsoft's "PE Format"
 *   (https://learn.microsoft.com/windows/win32/debug/pe-format).
 * - 17 (embedded portable PDB) and 19 (PDB checksum): .NET's "PE/COFF Specification Addendum"
 *   (https://github.com/dotnet/runtime/blob/main/docs/design/specs/PE-COFF.md).
 * - 12 (Visual C++ features) and 13 (the linker's pieces): Microsoft describes neither. The counts are named as its dumpbin
 *   prints them. The list's layout was worked out from files: in 1,015 programs, all 35,915 pieces lie inside a section,
 *   each after the one before, with nothing left over.
 */

export interface DebugData {
    field: Field;
    problems: string[];
}

const UNREAD = 'Nothing says what these are.';

/** IMAGE_DLLCHARACTERISTICS_EX_, from "PE Format" and winnt.h. */
const EX_FLAGS: Flag[] = [
    [
        0x01,
        'Works with shadow stacks',
        'IMAGE_DLLCHARACTERISTICS_EX_CET_COMPAT',
        'It runs with Intel’s and AMD’s shadow stack (CET), where the processor keeps its own copy of each return address and stops when one was changed.',
    ],
    [0x02, 'Strict about shadow stacks', 'IMAGE_DLLCHARACTERISTICS_EX_CET_COMPAT_STRICT_MODE', 'Every mismatch stops the program, even in a library not marked as working with shadow stacks.'],
    [0x04, 'Relaxed check of new contexts', 'IMAGE_DLLCHARACTERISTICS_EX_CET_SET_CONTEXT_IP_VALIDATION_RELAXED_MODE', 'Windows checks less strictly where a thread may be told to go on from.'],
    [
        0x08,
        'Dynamic code only from inside',
        'IMAGE_DLLCHARACTERISTICS_EX_CET_DYNAMIC_APIS_ALLOW_IN_PROC_ONLY',
        'Only the program itself, not another one, may tell Windows about code it makes as it runs.',
    ],
    [
        0x40,
        'Marks where jumps may land',
        'IMAGE_DLLCHARACTERISTICS_EX_FORWARD_CFI_COMPAT',
        'Every place an indirect jump or call may land starts with an instruction that says so (Intel’s IBT, ARM’s BTI). Windows doesn’t use this.',
    ],
    [0x80, 'Can be patched while it runs', 'IMAGE_DLLCHARACTERISTICS_EX_HOTPATCH_COMPATIBLE', 'Built so that Windows can replace its functions in memory, without a restart.'],
];

/** What starts a list of the linker's pieces: how the program was optimized. */
const POGO: Record<number, [string, string]> = {
    0: ['Nothing said', 'No optimization across object files was used, or the linker didn’t say.'],
    0x4c544347: ['Link-time code generation', '“LTCG”, back to front: the code was made as the program was linked, with all of it in view.'],
    0x50474900: ['Instrumented for profiling', '“PGI”, back to front: a build that counts what it runs, to optimize the next one by.'],
    0x50474f00: ['Optimized by a profile', '“PGO”, back to front: the code was arranged by how an earlier build was used.'],
    0x50475500: ['Optimized by an updated profile', '“PGU”, back to front: as with PGO, with a profile from an older build of the source.'],
    0x5350474f: ['Optimized by a sampled profile', '“SPGO”, back to front: arranged by samples taken of the program as it ran.'],
};

/** What a piece holds, by the start of its name: the first that matches. */
const PIECES: [string, string][] = [
    ['.text$di', 'The functions that set up C++’s global objects before main runs.'],
    ['.text$yd', 'The functions that destroy C++’s global objects as the program ends.'],
    ['.text$x', 'Code for exceptions: catch blocks and clean-up, moved out of their functions.'],
    ['.text', 'The program’s code.'],
    ['.idata$2', 'The list of imported libraries.'],
    ['.idata$3', 'The zeros that end the list of imported libraries.'],
    ['.idata$4', 'The import lookup tables: the functions wanted from each library.'],
    ['.idata$5', 'The import address tables, where Windows writes the functions’ addresses.'],
    ['.idata$6', 'The names of the imported functions and libraries.'],
    ['.didat', 'Imports loaded only when first used.'],
    ['.edata', 'The table of what it exports.'],
    ['.rsrc$01', 'The resources’ directory.'],
    ['.rsrc$02', 'The resources themselves.'],
    ['.bss', 'Variables that start as 0. They take room in memory, not in the file.'],
    ['.data$r', 'C++’s names for its classes, for telling an object’s type as the program runs (RTTI).'],
    ['.data', 'Variables with a value to start with.'],
    ['.rdata$r', 'C++’s descriptions of its classes, for telling an object’s type as the program runs (RTTI).'],
    ['.rdata$zzzdbg', 'The debug information, this list included.'],
    ['.rdata$sxdata', 'The exception handlers allowed in a 32-bit program (SafeSEH).'],
    ['.rdata', 'Constants: data that never changes.'],
    ['.xdata', 'How to undo each function’s work on the stack, and its exception tables.'],
    ['.pdata', 'The exception table: each function, and where its unwind information is.'],
    ['.tls', 'Variables each thread has its own copy of.'],
    ['.CRT$XC', 'A list of functions to call before main, which set up C++’s global objects. A and Z mark its start and end.'],
    ['.CRT$XI', 'A list of functions to call before main, which set up the C runtime. A and Z mark its start and end.'],
    ['.CRT$XP', 'A list of functions to call as the program ends, before the C runtime shuts down. A and Z mark its start and end.'],
    ['.CRT$XT', 'A list of functions to call as the program ends, last of all. A and Z mark its start and end.'],
    ['.CRT$XL', 'A list of functions Windows calls as threads start and end (TLS callbacks). A and Z mark its start and end.'],
    ['.CRT$XD', 'A list of functions that set up each thread’s own variables. A and Z mark its start and end.'],
    ['.rtc$', 'Lists of functions for Visual C++’s checks as the program runs (/RTC).'],
    ['.00cfg', 'Pointers to Control Flow Guard’s check, which Windows fills in.'],
    ['.gfids', 'The functions Control Flow Guard lets indirect calls reach.'],
    ['.giats', 'The import addresses Control Flow Guard has to know of.'],
    ['.gehcont', 'Where exception handlers may continue, for shadow stacks.'],
    ['.qtmetadata', 'A Qt plugin’s description of itself.'],
];
const pieceNote = (name: string) =>
    `${PIECES.find(([start]) => name.startsWith(start))?.[1] ?? 'A piece of the program, named by what made it.'}${name.includes('$') ? ' The linker sorts pieces by what follows the $, and leaves it out of the section’s name.' : ''}`;

/** What a debug entry of a kind other than CodeView points to: `size` bytes at `at`, all in the file. `room` is for the lists of all of them. */
export function debugData(b: Bytes, type: number, at: number, size: number, room: Room): DebugData {
    const data = b.data;
    const end = at + size;
    const r = new FieldReader(data, at);
    const problems: string[] = [];
    const kind = debugKind(type);
    let value = bytesLabel(size);
    let term: string | undefined;
    const short = (needs: number) => {
        if (size >= needs) return false;
        problems.push(`The ${kind} debug information is ${bytesLabel(size)}, too short for the ${needs} it needs.`);
        return true;
    };
    /** A list of `each`-byte records to the end. */
    const list = (each: number, rest: string, recordTerm: string, read: (p: number) => { name: string; value: string; note: string; parts: () => Field[] }) => {
        const records = new Listed(rest, recordTerm, room);
        const count = Math.floor((end - r.at) / each);
        for (let i = 0; i < count; i++, r.at += each) {
            const one = read(r.at);
            records.add(field(one.name, r.at, each, one.value, one.note, recordTerm), one.parts);
        }
        r.fields.push(...records.fields);
        Object.assign(room, records.spare);
        return count;
    };

    switch (type) {
        case 1: {
            if (short(32)) break;
            term = 'IMAGE_COFF_SYMBOLS_HEADER';
            const count = r.u32('Symbols', 'NumberOfSymbols', { note: 'How many symbols there are: names for functions and variables.' });
            r.u32('First symbol at', 'LvaToFirstSymbol', { note: 'Where they start, counted from the start of this header.' });
            const lines = r.u32('Line numbers', 'NumberOfLinenumbers', { note: 'How many entries say which line of the source an address came from.' });
            r.u32('First line number at', 'LvaToFirstLinenumber', { note: 'Where they start, counted from the start of this header.' });
            r.u32('Code starts at', 'RvaToFirstByteOfCode', { note: 'The first byte of the program’s code, as an RVA (from the image base).', show: rvaText, hex: true });
            r.u32('Code ends at', 'RvaToLastByteOfCode', { note: 'The last byte of the program’s code, as an RVA.', show: rvaText, hex: true });
            r.u32('Data starts at', 'RvaToFirstByteOfData', { note: 'The first byte of the program’s data, as an RVA.', show: rvaText, hex: true });
            r.u32('Data ends at', 'RvaToLastByteOfData', { note: 'The last byte of the program’s data, as an RVA.', show: rvaText, hex: true });
            r.bytes('Symbols and line numbers', undefined, end - r.at, 'What the counts above are of. The file header’s symbol table, when it points here, has them one by one.');
            value = `${plural(count, 'symbol')}, ${plural(lines, 'line number')}`;
            break;
        }
        case 3:
            value = plural(
                list(16, 'The rest of the functions', 'FPO_DATA', (p) => {
                    const start = r.u32At(p);
                    const locals = r.u32At(p + 8);
                    const params = r.u16At(p + 12);
                    return {
                        name: rvaText(start),
                        value: `${bytesLabel(r.u32At(p + 4))}; ${bytesLabel(locals * 4)} of variables, ${bytesLabel(params * 4)} of parameters`,
                        note: 'One function, and how its part of the stack is laid out: enough to find the function that called it.',
                        parts: () => fpo(data, p),
                    };
                }),
                'function'
            );
            break;
        case 4: {
            if (short(12)) break;
            term = 'IMAGE_DEBUG_MISC';
            const what = r.u32('Holds', 'DataType', { note: 'What the data is. 1, a file name, is the only kind there is.', show: (v) => (v === 1 ? 'A file name' : `Type ${n(v)}`) });
            const length = r.u32('Size', 'Length', { note: 'How long this record is, this header included. A multiple of 4.', show: (v) => bytesLabel(v) });
            if (length !== size) problems.push(`The ${kind} debug information says it’s ${bytesLabel(length)}, but its entry says ${bytesLabel(size)}.`);
            const wide = r.yes('In Unicode', 'Unicode', 1, 'Whether the name’s characters take 2 bytes each.');
            r.bytes('Reserved', 'Reserved', 3, 'Not used.');
            if (what === 1 && !wide) {
                value = r.string('File name', 'Data', end, 'The file the debug information was moved to, or the program’s own name when it’s in none.');
                // What was in the linker's memory after the name: Safedisc's secdrv.sys has the end of an older one.
                r.bytes('After the name', undefined, end - r.at, 'Not used: whatever the linker’s memory held.');
            } else if (what === 1) {
                const chars = Math.floor((end - r.at) / 2);
                value = r.utf16('File name', 'Data', chars, 'The file the debug information was moved to, or the program’s own name when it’s in none.').replace(/\0.*$/s, '');
            }
            break;
        }
        case 7:
        case 8:
            value = plural(
                list(8, 'The rest of the addresses', 'OMAP', (p) => ({
                    name: rvaText(r.u32At(p)),
                    value: r.u32At(p + 4) ? `Now ${rvaText(r.u32At(p + 4))}` : 'Gone',
                    note: 'From this address on, up to the next entry’s: where it went when the program’s code was moved about after linking.',
                    parts: () => {
                        const f = new FieldReader(data, p);
                        f.u32('From', 'rva', { note: 'An address, as an RVA.', show: rvaText, hex: true });
                        f.u32('To', 'rvaTo', { note: 'The same place on the other side of the move, or 0 when it isn’t there.', show: (v) => (v ? rvaText(v) : 'Nowhere'), hex: true });
                        return f.fields;
                    },
                })),
                'address'
            );
            break;
        case 12: {
            if (short(16)) break;
            const old = r.u32('Older or other compilers', 'Pre-VC++ 11.00', { note: 'How many object files came from Visual C++ before 2012, or from something else.' });
            const all = r.u32('C and C++', 'C/C++', { note: 'How many object files came from Visual C++ 2012 or later.' });
            const gs = r.u32('Stack checks', '/GS', { note: 'How many of those were built to notice when a buffer on the stack is written past its end.' });
            const sdl = r.u32('Extra security checks', '/sdl', { note: 'How many of those were built with Microsoft’s extra checks against common mistakes.' });
            // Visual C++ 2012's linker wrote only four.
            const guard = r.at + 4 <= end ? r.u32('Control Flow Guard', 'guardN', { note: 'How many of those were built so that indirect calls are checked before they’re made.' }) : null;
            value = `${plural(all, 'object file')}: ${n(gs)} with stack checks, ${n(sdl)} with extra checks${guard === null ? '' : `, ${n(guard)} with Control Flow Guard`}${old ? `; ${n(old)} from older or other compilers` : ''}`;
            break;
        }
        case 13: {
            if (short(4)) break;
            r.u32('How it was optimized', undefined, { note: POGO[r.u32At(at)]?.[1] ?? 'A mark .chimera doesn’t know.', show: (v) => POGO[v]?.[0] ?? `Unknown (${h(v, 8)})`, hex: true });
            const pieces = new Listed('The rest of the pieces', undefined, room);
            let count = 0;
            while (r.at + 9 <= end) {
                const p = r.at;
                let z = p + 8;
                while (z < end && data[z]) z++;
                if (z >= end) {
                    problems.push('The list of the linker’s pieces ends in the middle of a name.');
                    break;
                }
                const next = Math.min(end, p + 8 + Math.ceil((z + 1 - p - 8) / 4) * 4);
                const name = b.ascii(p + 8, Math.min(z - p - 8, 256));
                count++;
                pieces.add(field(name || '(no name)', p, next - p, `${rvaText(r.u32At(p))}, ${bytesLabel(r.u32At(p + 4))}`, pieceNote(name)), () => {
                    const f = new FieldReader(data, p);
                    f.u32('Starts at', undefined, { note: 'Where the piece is once loaded, as an RVA (from the image base).', show: rvaText, hex: true });
                    f.u32('Size', undefined, { note: 'How long it is.', show: (v) => bytesLabel(v) });
                    f.string('Name', undefined, z + 1, 'What it’s called in the object files, ending with a zero byte.');
                    f.bytes('Padding', undefined, next - f.at, 'So that the next piece starts on a 4-byte boundary.');
                    return f.fields;
                });
                r.at = next;
            }
            r.fields.push(...pieces.fields);
            Object.assign(room, pieces.spare);
            value = plural(count, 'piece');
            break;
        }
        case 16: {
            if (short(4)) break;
            const length = r.u32('Hash size', undefined, { note: 'How long the hash is.', show: (v) => bytesLabel(v) });
            if (length > end - r.at) problems.push(`The hash of its reproducible build is said to be ${bytesLabel(length)}, but there are only ${n(end - r.at)}.`);
            const kept = Math.min(length, end - r.at);
            if (kept) {
                value = hashText(data, r.at, kept);
                r.push(field('Hash', r.at, kept, value, 'A hash of what went into the program. The times in its headers are taken from this, so they aren’t dates.'));
                r.at += kept;
            }
            break;
        }
        case 17: {
            if (short(8)) break;
            const magic = b.ascii(at, 4);
            if (magic !== 'MPDB') {
                problems.push('The embedded portable PDB doesn’t start with “MPDB”, as the spec has it.');
                break;
            }
            r.push(field('Signature', at, 4, '"MPDB"', 'Marks a portable PDB kept inside the program.', 'Signature'));
            r.at += 4;
            const full = r.u32('Unpacked size', 'UncompressedSize', { note: 'How big the PDB is once decompressed.', show: (v) => bytesLabel(v) });
            r.bytes(
                'Compressed PDB',
                'PortablePdbImage',
                end - r.at,
                'The PDB itself, compressed with Deflate: the names of the source’s files and variables, and which line each instruction came from.'
            );
            value = `${bytesLabel(full)}, compressed to ${n(size - 8)}`;
            break;
        }
        case 19: {
            const name = r.string('Hash function', 'AlgorithmName', end, 'What the hash was made with, ending with a zero byte.');
            const length = end - r.at;
            if (length) {
                const hash = hashText(data, r.at, length);
                value = `${name} ${hash}`;
                r.push(field('Hash', r.at, length, hash, 'The hash of the PDB, with its ID taken as zeros. One that gives another hash isn’t the one made with this program.', 'Checksum'));
                r.at = end;
            }
            const needs = { SHA256: 32, SHA384: 48, SHA512: 64 }[name];
            if (needs !== undefined && needs !== length) problems.push(`The PDB’s ${name} hash is ${bytesLabel(length)}, not the ${needs} it should be.`);
            break;
        }
        case 20: {
            if (short(4)) break;
            const flags = flagsField('Flags', at, 4, b.u32(at), EX_FLAGS, 'Protections the program works with, each a bit.', 'IMAGE_DLLCHARACTERISTICS_EX');
            r.push(flags);
            r.at += 4;
            value = flags.value!;
            break;
        }
    }
    if (r.fields.length && r.at < end) r.bytes('Left over', undefined, end - r.at, UNREAD);
    return { field: { ...field(`Debug info (${kind})`, at, size, value, debugNote(type), term), ...(r.fields.length ? { children: r.fields } : {}) }, problems };
}

const hashText = (data: Uint8Array, at: number, length: number) => `${Array.from(data.subarray(at, at + Math.min(length, 64)), (v) => hex(v, 2).toLowerCase()).join('')}${length > 64 ? '…' : ''}`;

/** FPO_DATA: 16 bytes for a function of a 32-bit program. */
function fpo(data: Uint8Array, p: number): Field[] {
    const f = new FieldReader(data, p);
    f.u32('Starts at', 'ulOffStart', { note: 'Where the function starts, as an RVA (from the image base).', show: rvaText, hex: true });
    f.u32('Size', 'cbProcSize', { note: 'How long its code is.', show: (v) => bytesLabel(v) });
    f.u32('Variables', 'cdwLocals', {
        note: 'How much of the stack its variables take, in units of 4 bytes. With a frame pointer, the caller’s EBP, saved beside them, counts too.',
        show: (v) => bytesLabel(v * 4),
    });
    f.u16('Parameters', 'cdwParams', { note: 'How much of the stack its parameters take, in units of 4 bytes.', show: (v) => bytesLabel(v * 4) });
    f.bits(
        'How it starts',
        undefined,
        2,
        [
            [0, 8, 'Prolog size', 'cbProlog', 'How long the function’s start is: the instructions that save registers and make room.', (v) => bytesLabel(v)],
            [8, 3, 'Registers saved', 'cbRegs', 'How many registers it pushes, to give back unchanged.'],
            [11, 1, 'Handles exceptions', 'fHasSEH', 'Whether it sets up a handler for exceptions.'],
            [12, 1, 'Uses EBP', 'fUseBP', 'Whether it uses EBP, the usual frame pointer, for something.'],
            [13, 1, 'Reserved', 'reserved', 'Not used.'],
            [
                14,
                2,
                'Kind of frame',
                'cbFrame',
                'How the function’s part of the stack is found.',
                { 0: 'No frame pointer (FRAME_FPO)', 1: 'A trap: entered by an interrupt (FRAME_TRAP)', 2: 'A task switch (FRAME_TSS)', 3: 'With a frame pointer (FRAME_NONFPO)' },
            ],
        ],
        'What the function’s first instructions do.',
        (v) => `${bytesLabel(v & 255)} long, ${plural((v >>> 8) & 7, 'register')} saved`
    );
    return f.fields;
}
