import { Bytes, bytesLabel, field, fillGaps, hex } from '../core/bytes';
import { minOf } from '../core/math';
import type { Field, FormatParser, Preview, TableRow } from '../core/types';
import { entropy, signature } from './identify';
import { peOffset } from './pe-sniff';
import { lockNoteSetting, readLockNote, type LockNote } from './locknote';
import { viewResources } from './win-resource-view';
import { languageName, namesForResources, resourceCounts, RESOURCE_TYPES } from './win-resources';
import { readSignature, signedBy } from './pkcs7';
import { dosHeader, dosStub } from './dos-header';
import {
    certificateHeader,
    clrHeader,
    codeView,
    coffSymbol,
    date,
    debugEntry,
    debugKind,
    debugNote,
    delayDescriptor,
    DIRECTORIES,
    exportDirectory,
    fileHeader,
    flagWords,
    hex64,
    importDescriptor,
    loadConfig,
    machineName,
    metadata,
    optionalHeader,
    plural,
    relocationKind,
    resourceDataEntry,
    resourceDirectoryEntry,
    resourceDirectoryHeader,
    resourceName,
    rvaText,
    SECTION_FLAGS,
    sectionHeader,
    subsystemName,
    tlsDirectory,
    u64,
} from './pe-fields';
import { debugData } from './pe-debug';
import { exceptionTable } from './pe-unwind';
import { notBrokenDown } from '../core/field-reader';

/**
 * Windows programs and libraries from Windows 95 and NT on, "Portable Executable" (PE): .exe, .dll, .sys, .ocx, .cpl,
 * .scr and the rest, 32-bit (PE32) and 64-bit (PE32+). An MZ header (and a DOS program that says it needs Windows),
 * then "PE", the file header, the optional header (which, despite its name, every program has) and the section table.
 * The sections follow: the code, the data, and the tables the optional header's data directories point to, each by
 * its address in memory once loaded (an RVA, from where the program is loaded), which the section table maps to the file:
 *
 * - imports: the libraries the program needs, and the functions it calls in each;
 * - exports: the functions a library offers;
 * - resources: icons, cursors, bitmaps, dialogs, menus, strings, version information and the rest, in a three-level
 *   tree (type, name, language);
 * - and the rest: base relocations (for when it can't be loaded where it asks), debug information (where the
 *   program's symbols were left, a PDB file's path), thread-local storage (TLS, whose callbacks run before the
 *   program does), the .NET runtime header, and the signatures, which aren't loaded and are found by file offset.
 *
 * What follows the sections, when nothing points to it, isn't the program's (an installer's payload, or something
 * hidden), and is left to the checks every file gets.
 *
 * See Microsoft's "PE Format" (https://learn.microsoft.com/windows/win32/debug/pe-format), which this follows,
 * pe-fields.ts for its structures, each field named as winnt.h names it, and win-resources.ts for the resources. Microsoft's linker also leaves an undocumented record of the tools that made the
 * program in the DOS stub, the "Rich" header: its layout is from Daniel Pistelli's "Microsoft's Rich Signature
 * (undocumented)" (2008, https://ntcore.com/files/richsign.htm). How its checksum is made was worked out here from
 * real programs, and every one checked agrees: the offset of its start, plus each byte before it (except the four
 * at 0x3C, which say where the PE header is) rotated left by its offset, plus each record's tool rotated left by its count.
 */

/** Bytes with this many bits of entropy a byte, or more, look compressed or encrypted (inspect.ts says the same of a whole file). */
const RANDOM = 7.5;

interface Section {
    i: number;
    name: string;
    entryAt: number;
    va: number;
    /** How much memory it takes once loaded: its virtual size, or (Watcom's linker leaves that 0) its size in the file. */
    memSize: number;
    rawSize: number;
    /** Where its bytes are in the file, and how many of them are there; null when it has none in the file. */
    fileAt: number | null;
    fileLength: number;
    flags: number;
}

/** A function a program imports or a library exports, for the table. */
interface Imported {
    name: string;
    ordinal?: number;
    hint?: number;
}

/** What ends a list whose length nothing gives. */
const LIST_END = 'Zeros in place of an entry: nothing says how many there are, so this is how a reader knows to stop.';

/** What the sections linkers make are for, by name. */
const SECTION_NOTES: Record<string, string> = {
    '.text': 'The program’s code. Microsoft’s linker keeps read-only tables here too.',
    '.code': 'The program’s code.',
    CODE: 'The program’s code, as Borland’s linker names it.',
    '.data': 'Variables that start with a value. The program can change them.',
    DATA: 'Variables that start with a value, as Borland’s linker names them.',
    '.rdata': 'What the program only reads: constants and text, and often the import and export tables.',
    '.idata': 'The imports: the libraries the program needs, and the functions it uses from each.',
    '.edata': 'The exports: the functions other programs may call.',
    '.didat': 'The addresses of functions whose libraries are loaded when first called.',
    '.pdata': 'The exception table: how to unwind each function’s stack.',
    '.xdata': 'How to undo what each function did to the stack, which the exception table points to.',
    '.eh_frame': 'How to unwind each function’s stack, in the form GCC uses.',
    '.rsrc': 'The resources: icons, dialogs, text, version information.',
    '.reloc': 'Where addresses are, to change if the program isn’t loaded where it asks to be.',
    '.tls': 'The data each thread gets its own copy of.',
    '.CRT': 'Functions the C library calls before the program’s own code, and after it.',
};
const sectionNote = (name: string, code: boolean) => SECTION_NOTES[name] ?? (code ? 'A section with code in it, under a name of its own.' : 'A section of data, under a name of its own.');

const parser: FormatParser = {
    parse(data, context) {
        const pe = peOffset(data);
        if (pe === null) throw new Error('This isn’t a Windows program or library: its MZ header doesn’t point to a "PE" header that fits the file.');
        const b = new Bytes(data);
        const warnings: string[] = [];
        // What's wrong with each of a table's entries (each library, resource, list) is said once, with how many more there
        // are like it: a broken table can make thousands.
        const repeated = new Map<string, { text: string; more: number }>();
        const repeat = (kind: string, text: string) => {
            const r = repeated.get(kind);
            if (r) r.more++;
            else repeated.set(kind, { text, more: 0 });
        };
        const u64at = (at: number) => u64(b, at);
        // How many more fields the tables' entries (functions, relocations, symbols) may be broken into: past it, a table is
        // one field. A big library has hundreds of thousands.
        let budget = 40_000;
        const spend = (n: number) => {
            if (n > budget) return false;
            budget -= n;
            return true;
        };

        // The file header, then the optional header, which must be big enough for its own fields.
        const machine = b.u16(pe + 4);
        const sectionCount = b.u16(pe + 6);
        const stamp = b.u32(pe + 8);
        const symbolsAt = b.u32(pe + 12);
        const symbolCount = b.u32(pe + 16);
        const optSize = b.u16(pe + 20);
        const characteristics = b.u16(pe + 22);
        const opt = pe + 24;
        const magic = b.u16(opt);
        if (magic === 0x107) throw new Error('It’s a ROM image (its optional header says 0x107), which isn’t read here.');
        // Win32s 1.30's own system DLLs (COMDLG32, LZ32, W32SKRNL and the rest built on 31 January and 1 February 1996,
        // linker 2.5) have 0 here, and an OS version of 0: Win32s's loader doesn't look. Their optional header is the
        // 32-bit one's size, and read as that; seen in the copy of Win32s that Counterstrike's Planet Westwood installs.
        const win32s = magic === 0 && optSize === 0xe0;
        if (magic !== 0x10b && magic !== 0x20b && !win32s)
            throw new Error(`Its optional header starts with ${hex(magic, 4)}, not 0x10B (32-bit) or 0x20B (64-bit): it isn’t a program Windows could load.`);
        const wide = magic === 0x20b;
        const fixed = wide ? 112 : 96;
        if (optSize < fixed) throw new Error(`Its optional header is said to be ${optSize} bytes, too short for the ${fixed} a ${wide ? '64' : '32'}-bit one needs before its data directories.`);
        if (opt + fixed > data.length) throw new Error('The file ends inside its optional header.');

        const entry = b.u32(opt + 16);
        const imageBase = wide ? u64at(opt + 24) : b.u32(opt + 28);
        const sa = b.u32(opt + 32);
        const fa = b.u32(opt + 36);
        const sizeOfImage = b.u32(opt + 56);
        const sizeOfHeaders = b.u32(opt + 60);
        const checksum = b.u32(opt + 64);
        const subsystem = b.u16(opt + 68);
        const dirCountAt = opt + (wide ? 108 : 92);
        const dirsAt = opt + fixed;
        const dirsClaimed = b.u32(dirCountAt);
        const dirRoom = Math.floor((opt + optSize - dirsAt) / 8);
        if (dirsClaimed > dirRoom) warnings.push(`The optional header says it has ${plural(dirsClaimed, 'data directory')}, but its size leaves room for ${dirRoom}.`);
        const dirCount = Math.min(dirsClaimed, dirRoom, 16, Math.max(0, Math.floor((data.length - dirsAt) / 8)));
        const dirs = Array.from({ length: dirCount }, (_, i) => ({ i, name: DIRECTORIES[i][0], at: dirsAt + i * 8, rva: b.u32(dirsAt + i * 8), size: b.u32(dirsAt + i * 8 + 4) }));
        const dir = (i: number) => (dirs[i] && dirs[i].rva && dirs[i].size ? dirs[i] : null);

        const pow2 = (n: number) => n > 0 && (n & (n - 1)) === 0;
        // A file alignment under 512 is allowed when it's the same as the section alignment (programs smaller than a page).
        if (!pow2(fa) || fa > 0x10000 || (fa < 512 && fa !== sa))
            warnings.push(`Its sections are aligned to ${fa.toLocaleString('en-US')} bytes in the file; the spec allows a power of 2 from 512 to 65,536 (or less, when the same as in memory).`);
        if (sa < fa) warnings.push(`Its sections are aligned to ${sa.toLocaleString('en-US')} bytes in memory, less than the ${fa.toLocaleString('en-US')} they are in the file.`);
        // The same Win32s DLLs (W32SCOMB, W32SKRNL) round it only to the file's alignment.
        if (sa && sizeOfImage % sa && !(win32s && fa && sizeOfImage % fa === 0))
            warnings.push(`It says it takes ${bytesLabel(sizeOfImage)} in memory, which isn’t a multiple of its section alignment (${sa.toLocaleString('en-US')}).`);
        const alignUp = (n: number, to: number) => (to ? Math.ceil(n / to) * to : n);

        // The section table, after the optional header.
        const tableAt = opt + optSize;
        const tableRoom = Math.max(0, Math.floor((data.length - tableAt) / 40));
        if (sectionCount > tableRoom) warnings.push(`It says it has ${plural(sectionCount, 'section')}, but the file ends after ${tableRoom} of their headers.`);
        if (sectionCount > 96) warnings.push(`It has ${sectionCount} sections; Windows loads programs with at most 96.`);
        const headersEnd = tableAt + sectionCount * 40;
        if (sizeOfHeaders < headersEnd) warnings.push(`Its headers are said to be ${bytesLabel(sizeOfHeaders)}, but they take ${bytesLabel(headersEnd)}.`);
        else if (fa && sizeOfHeaders % fa) warnings.push(`Its headers are said to be ${bytesLabel(sizeOfHeaders)}, which isn’t a multiple of its file alignment (${fa.toLocaleString('en-US')}).`);
        // The COFF string table, which only MinGW's linker uses in programs: section names longer than 8 characters are "/" and where they are in it.
        const stringsAt = symbolsAt && symbolCount < 2 ** 26 ? symbolsAt + symbolCount * 18 : 0;
        const sections: Section[] = Array.from({ length: Math.min(sectionCount, tableRoom) }, (_, i) => {
            const e = tableAt + i * 40;
            let name = b.asciiz(e).text.slice(0, 8);
            const long = /^\/(\d+)$/.exec(name);
            if (long && stringsAt && stringsAt + Number(long[1]) < data.length) name = b.asciiz(stringsAt + Number(long[1])).text.slice(0, 256);
            const vs = b.u32(e + 8);
            const rawSize = b.u32(e + 16);
            const ptr = b.u32(e + 20);
            // A section with no bytes in the file says where they'd be as 0 (Watcom's linker gives its .bss a size there anyway: PREVIEW.EXE).
            const fileAt = ptr && rawSize ? ptr : null;
            const fileLength = fileAt === null ? 0 : Math.max(0, Math.min(rawSize, data.length - fileAt));
            return { i, name, entryAt: e, va: b.u32(e + 12), memSize: vs || rawSize, rawSize, fileAt, fileLength, flags: b.u32(e + 36) };
        });

        const misaligned = sections.filter((s) => s.fileAt !== null && fa && s.fileAt % fa);
        if (misaligned.length)
            warnings.push(`${list(misaligned.map((s) => s.name))} ${misaligned.length === 1 ? 'starts' : 'start'} in the file where its alignment (${fa.toLocaleString('en-US')}) doesn’t allow.`);
        const cut = sections.filter((s) => s.fileAt !== null && s.fileAt + s.rawSize > data.length);
        if (cut.length) warnings.push(`${list(cut.map((s) => s.name))} ${cut.length === 1 ? 'runs' : 'run'} past the end of the file: it’s been cut short.`);
        const inHeaders = sections.filter((s) => s.fileAt !== null && s.fileAt < Math.min(headersEnd, sizeOfHeaders));
        if (inHeaders.length) warnings.push(`${list(inHeaders.map((s) => s.name))} ${inHeaders.length === 1 ? 'is' : 'are'} said to start inside the headers.`);
        // In memory, each section must start where the one before ends, rounded up to the alignment.
        for (let i = 1; i < sections.length; i++) {
            const prev = sections[i - 1];
            if (sections[i].va !== prev.va + alignUp(prev.memSize, sa)) {
                warnings.push(`${sections[i].name} isn’t where ${prev.name} ends in memory, as the spec has sections one after another: it’s at ${rvaText(sections[i].va)}.`);
                break;
            }
        }
        const last = sections.at(-1);
        if (last && last.va + last.memSize > sizeOfImage)
            warnings.push(`It says it takes ${bytesLabel(sizeOfImage)} in memory, but ${last.name} runs to ${bytesLabel(last.va + last.memSize)}: Windows won’t load it.`);

        // From an address in memory to the file: inside the headers, or a section's bytes (not the zeros after them).
        const firstVa = sections.length ? minOf(sections.map((s) => s.va)) : sizeOfImage;
        const sectionOf = (rva: number) => sections.find((s) => rva >= s.va && rva < s.va + s.memSize) ?? null;
        const fileOf = (rva: number): { at: number; room: number } | null => {
            // An address worked out from the file (a pointer less the image base) can be anything: only those in the image count.
            if (!Number.isInteger(rva) || rva < 0 || rva > 0xffffffff) return null;
            if (rva < Math.min(sizeOfHeaders, firstVa)) return rva < data.length ? { at: rva, room: Math.min(sizeOfHeaders, firstVa, data.length) - rva } : null;
            const s = sectionOf(rva);
            if (!s || s.fileAt === null) return null;
            const d = rva - s.va;
            const backed = Math.min(s.fileLength, s.memSize);
            return d < backed ? { at: s.fileAt + d, room: backed - d } : null;
        };
        /** A NUL-terminated string at an address, at most `max` characters; null when it isn't in the file. */
        const stringAt = (rva: number, max = 1024) => {
            const f = fileOf(rva);
            if (!f) return null;
            let end = f.at;
            const stop = f.at + Math.min(f.room, max);
            while (end < stop && data[end]) end++;
            return { text: b.ascii(f.at, end - f.at), at: f.at, length: Math.min(end + 1, f.at + f.room) - f.at };
        };

        // What the tables take in the file: each is placed in the section it's in, below.
        const parts: Field[] = [];
        /** A table, or a part of one, already a field. */
        const place = (f: Field) => {
            if (f.length > 0 && f.offset < data.length) parts.push({ ...f, length: Math.min(f.length, data.length - f.offset) });
        };
        const part = (name: string, at: number, length: number, value?: string | number, note?: string, children?: Field[], term?: string) =>
            place({ ...field(name, at, length, value, note, term), ...(children ? { children } : {}) });
        /** Short runs one after another (names), made one field each run. */
        const runs = (name: string, items: Field[], note: string) => {
            items.sort((x, y) => x.offset - y.offset);
            let run: Field[] = [];
            const flush = () => {
                if (!run.length) return;
                const from = run[0].offset;
                const to = run.at(-1)!.offset + run.at(-1)!.length;
                const parts = run.reduce((n, f) => n + (f.children?.length ?? 0), 0);
                part(name, from, to - from, plural(run.filter((f) => f.name !== 'Padding').length, 'name'), note, spend(parts) ? run : run.map((f) => ({ ...f, children: undefined })));
                run = [];
            };
            for (const it of items) {
                // Names are padded to an even offset, and by Wine's linker with up to 3 zeros: still the same run.
                const last = run.at(-1);
                const end = last ? last.offset + last.length : 0;
                if (last && it.offset > end) {
                    if (it.offset > end + 3 || !data.subarray(end, it.offset).every((v) => v === 0)) flush();
                    else {
                        const pad = field('Padding', end, it.offset - end, bytesLabel(it.offset - end), 'Zeros, so that the next name starts at an even offset.');
                        if (last.children) run[run.length - 1] = { ...last, length: it.offset - last.offset, children: [...last.children, pad] };
                        else run.push(pad);
                    }
                }
                run.push(it);
            }
            flush();
        };
        const missing = (what: string, rva: number, kind?: string) => {
            const text = `The ${what} is said to be at ${rvaText(rva)}, which isn’t in the file.`;
            if (kind) repeat(kind, text);
            else warnings.push(text);
        };
        /** A count from a table, cut to what fits where it is (and said, when it doesn't). */
        const fitting = (count: number, size: number, room: number, what: string) => {
            const most = Math.floor(Math.max(0, room) / size);
            if (count <= most) return count;
            repeat(`fit ${what}`, `${what}: the table says ${count.toLocaleString('en-US')}, but only ${most.toLocaleString('en-US')} fit before the end of its section.`);
            return most;
        };
        for (const d of dirs) {
            if (d.i === 4 || !d.rva || !d.size) continue;
            if (!fileOf(d.rva)) missing(d.name, d.rva);
        }
        if (dirs[7] && (dirs[7].rva || dirs[7].size)) warnings.push('The architecture entry of the data directories is set; the spec has it 0.');
        if (dirs[15] && (dirs[15].rva || dirs[15].size)) warnings.push('The last entry of the data directories, which is reserved, is set; the spec has it 0.');

        // Reading the imports' lists of functions: each 4 or 8 bytes, until 0. Each is an ordinal (the top bit set) or where a
        // hint and a name are. The lists may share their entries, so every list read takes from what the file could hold.
        const width = wide ? 8 : 4;
        let thunksLeft = Math.max(64, Math.floor(data.length / 2));
        const names: Field[] = [];
        const thunkTerm = wide ? 'IMAGE_THUNK_DATA64' : 'IMAGE_THUNK_DATA32';
        const raw = (p: number) => `0x${wide ? hex(b.u32(p + 4)) : ''}${hex(b.u32(p))}`;
        const readThunks = (rva: number, what: string, toRva = (v: number) => v) => {
            const out: Imported[] = [];
            const fields: Field[] = [];
            const f = fileOf(rva);
            if (!f) {
                missing(`list of functions ${what}`, rva, 'thunks');
                return { out, at: 0, length: 0, fields };
            }
            let p = f.at;
            const stop = f.at + f.room - width + 1;
            for (; p < stop; p += width) {
                const lo = b.u32(p);
                const hi = wide ? b.u32(p + 4) : 0;
                if (!lo && !hi) break;
                if (--thunksLeft < 0) throw new Error('The imports name more functions than the file has room for: their lists point into one another, over and over.');
                if ((wide ? hi : lo) & 0x80000000) {
                    out.push({ name: `#${lo & 0xffff}`, ordinal: lo & 0xffff });
                    fields.push(
                        field(
                            `#${lo & 0xffff}`,
                            p,
                            width,
                            `By number: ordinal ${lo & 0xffff}`,
                            'The top bit set: the function is asked for by its number in the library (its ordinal, the low 16 bits), not by name.',
                            thunkTerm,
                            raw(p)
                        )
                    );
                    continue;
                }
                const hn = fileOf(toRva(lo & 0x7fffffff));
                if (!hn || hn.room < 3) {
                    out.push({ name: `(at ${rvaText(lo & 0x7fffffff)}, not in the file)` });
                    fields.push(field('(not in the file)', p, width, `By name, at ${rvaText(lo & 0x7fffffff)}`, 'Where its hint and name are said to be isn’t in the file.', thunkTerm, raw(p)));
                    continue;
                }
                const s = stringAt(toRva(lo & 0x7fffffff) + 2, 512)!;
                const hint = b.u16(hn.at);
                out.push({ name: s.text, hint });
                fields.push(field(s.text || '(no name)', p, width, `By name, at ${rvaText(lo & 0x7fffffff)}`, 'The top bit clear: where the function’s hint and name are.', thunkTerm, raw(p)));
                names.push({
                    ...field(s.text || '(no name)', hn.at, 2 + s.length, `hint ${hint}`, 'An imported function’s name, and a hint where to look for it.', 'IMAGE_IMPORT_BY_NAME'),
                    children: [
                        field('Hint', hn.at, 2, hint, 'Where the name is likely to be in the library’s list of exported names, to look there first.', 'Hint'),
                        field('Name', hn.at + 2, s.length, s.text, 'The function’s name, ending with a zero byte.', 'Name'),
                    ],
                });
            }
            const ended = p < f.at + f.room && b.u32(p) === 0 && (!wide || b.u32(p + 4) === 0);
            if (!ended) repeat('unended', `The list of functions ${what} runs to the end of its section without the 0 that ends it.`);
            else fields.push(field('End', p, width, 'Zero: the end of the list', LIST_END, thunkTerm, '0'));
            return { out, at: f.at, length: p - f.at + (ended ? width : 0), fields };
        };
        /** A list's entries, as its children while the budget lasts. */
        const brokenDown = (fields: Field[]) => (spend(fields.length) ? fields : undefined);

        // Imports: 20 bytes a library (where its lists are, and its name), until 20 zeros.
        const rows: TableRow[] = [];
        const libraries: { name: string; functions: Imported[]; delayed: boolean }[] = [];
        // Where Windows writes each imported function's address, and what the exported ones are called, by RVA.
        const importAddress = new Map<number, string>();
        const functionNames = new Map<number, string>();
        const imports = dir(1);
        if (imports && fileOf(imports.rva)) {
            const f = fileOf(imports.rva)!;
            const children: Field[] = [];
            let p = f.at;
            let ended = false;
            for (let i = 0; i < Math.floor(f.room / 20); i++, p += 20) {
                if (data.subarray(p, p + 20).every((v) => v === 0)) {
                    children.push(field('End', p, 20, 'Zeros: the end of the list', LIST_END, 'IMAGE_IMPORT_DESCRIPTOR'));
                    ended = true;
                    break;
                }
                const lookup = b.u32(p);
                const nameRva = b.u32(p + 12);
                const iat = b.u32(p + 16);
                const name = stringAt(nameRva, 256);
                if (!name) missing(`name of imported library ${i + 1}`, nameRva, 'library name');
                else part('Library name', name.at, name.length, name.text, 'The library’s file name, ending with a zero byte. Windows looks for it beside the program, then in its own folders.');
                const dll = name?.text || `library ${i + 1}`;
                // Borland's linker leaves the lookup table out (0): the address table names the functions until Windows fills it in.
                const listed = readThunks(lookup || iat, `imported from ${dll}`);
                if (listed.length)
                    part(
                        `Functions from ${dll}`,
                        listed.at,
                        listed.length,
                        plural(listed.out.length, 'function'),
                        lookup
                            ? 'The import lookup table: what it imports, as the linker wrote it.'
                            : 'The import address table, with no lookup table: it names the functions until Windows writes their addresses over them.',
                        brokenDown(listed.fields),
                        lookup ? 'Import Lookup Table' : 'Import Address Table'
                    );
                if (lookup && iat && iat !== lookup) {
                    const a = fileOf(iat);
                    if (a) {
                        const n = Math.min(listed.out.length + 1, Math.floor(a.room / width));
                        const entries = Array.from({ length: n }, (_, k) => {
                            const at = a.at + k * width;
                            const same = b.u32(at) === b.u32(listed.at + k * width) && (!wide || b.u32(at + 4) === b.u32(listed.at + k * width + 4));
                            const fn = listed.out[k];
                            return field(
                                fn ? fn.name : 'End',
                                at,
                                width,
                                !fn ? 'Zero: the end of the list' : same ? 'As in the lookup table, until Windows writes the address' : `Bound to 0x${raw(at).slice(2)}`,
                                !fn
                                    ? LIST_END
                                    : same
                                      ? 'Windows writes the function’s address here when it loads the program, and the program calls the function through it.'
                                      : 'An address worked out ahead of time, for the version of the library it was bound to.',
                                thunkTerm,
                                raw(at)
                            );
                        });
                        part(
                            `Addresses from ${dll}`,
                            a.at,
                            n * width,
                            plural(listed.out.length, 'address'),
                            'The import address table: Windows writes where each function is over it, when it loads the program.',
                            brokenDown(entries),
                            'Import Address Table'
                        );
                    }
                }
                listed.out.forEach((fn, k) => importAddress.set((iat + k * width) >>> 0, fn.name));
                libraries.push({ name: dll, functions: listed.out, delayed: false });
                children.push(importDescriptor(b, p, dll, listed.out.length));
            }
            if (!ended) warnings.push('The list of imported libraries runs to the end of its section without the 20 zeros that end it.');
            part(
                'Imports',
                f.at,
                p + (ended ? 20 : 0) - f.at,
                plural(libraries.length, 'library'),
                'The import directory table: an entry for each library the program needs.',
                children,
                'Import Directory Table'
            );
        }
        // Delay-loaded imports: 32 bytes a library, loaded when first called. Since Visual C++ 7 their addresses are RVAs (bit 0
        // of the first field); before, addresses in memory, from the image base.
        const delayed = dir(13);
        if (delayed && fileOf(delayed.rva)) {
            const f = fileOf(delayed.rva)!;
            let p = f.at;
            const children: Field[] = [];
            for (let i = 0; i < Math.floor(f.room / 32); i++, p += 32) {
                if (data.subarray(p, p + 32).every((v) => v === 0)) {
                    children.push(field('End', p, 32, 'Zeros: the end of the list', LIST_END, 'IMAGE_DELAYLOAD_DESCRIPTOR'));
                    p += 32;
                    break;
                }
                const toRva = b.u32(p) & 1 ? (v: number) => v : (v: number) => v - (imageBase % 2 ** 32);
                const name = stringAt(toRva(b.u32(p + 4)), 256);
                if (name) part('Library name', name.at, name.length, name.text, 'The library’s file name, ending with a zero byte. Windows looks for it beside the program, then in its own folders.');
                const dll = name?.text || `library ${i + 1}`;
                const listed = readThunks(toRva(b.u32(p + 16)), `loaded later from ${dll}`, toRva);
                if (listed.length)
                    part(
                        `Functions from ${dll}`,
                        listed.at,
                        listed.length,
                        plural(listed.out.length, 'function'),
                        'What it imports, as in an import lookup table.',
                        brokenDown(listed.fields),
                        'Delay Import Name Table'
                    );
                libraries.push({ name: dll, functions: listed.out, delayed: true });
                children.push(delayDescriptor(b, p, dll, listed.out.length));
            }
            part(
                'Delay-loaded imports',
                f.at,
                p - f.at,
                plural(libraries.filter((l) => l.delayed).length, 'library'),
                'An entry for each library loaded only when one of its functions is first called.',
                children,
                'Delay-Load Directory Table'
            );
        }
        runs('Imported names', names, 'The names of the functions it imports, each with a hint. The lists of functions say where each is.');
        for (const lib of libraries)
            for (const fn of lib.functions)
                rows.push({ group: lib.delayed ? `${lib.name} (when needed)` : lib.name, cells: { name: fn.name, ordinal: fn.ordinal?.toString() ?? '', hint: fn.hint?.toString() ?? '', where: '' } });
        const importAddresses = dir(12);
        if (importAddresses && !libraries.length && fileOf(importAddresses.rva)) part('Import addresses', fileOf(importAddresses.rva)!.at, importAddresses.size, bytesLabel(importAddresses.size));

        // A debug entry of type 16 says it's a reproducible build, whose times are all part of a hash.
        const debugList = dir(6) ? fileOf(dir(6)!.rva) : null;
        let reproducible = false;
        if (debugList) for (let p = debugList.at; p + 28 <= debugList.at + Math.min(dir(6)!.size, debugList.room); p += 28) reproducible ||= b.u32(p + 12) === 16;

        // Exports: a 40-byte directory, then the functions' addresses, their names and which address each name is. An address
        // inside the export table is a forwarder: the name of a function in another library to use instead.
        const exportsDir = dir(0);
        let exportName = '';
        let exportCount = 0;
        if (exportsDir && fileOf(exportsDir.rva)) {
            const f = fileOf(exportsDir.rva)!;
            if (f.room < 40) warnings.push('The export table is cut short by the end of its section.');
            else {
                const e = f.at;
                const name = stringAt(b.u32(e + 12), 256);
                exportName = name?.text ?? '';
                if (name) part('Library name', name.at, name.length, name.text, 'The name the library was linked as.');
                const base = b.u32(e + 16);
                let fnCount = b.u32(e + 20);
                let nameCount = b.u32(e + 24);
                const fnAt = fileOf(b.u32(e + 28));
                const namesAt = fileOf(b.u32(e + 32));
                const ordsAt = fileOf(b.u32(e + 36));
                place(exportDirectory(b, e, exportName, reproducible));
                if (fnCount && !fnAt) missing('list of exported functions', b.u32(e + 28));
                if (nameCount && (!namesAt || !ordsAt)) missing(namesAt ? 'list of exported names’ ordinals' : 'list of exported names', b.u32(namesAt ? e + 36 : e + 32));
                if (fnAt) {
                    fnCount = fitting(fnCount, 4, fnAt.room, 'Exported functions');
                    const named = new Map<number, string[]>();
                    if (namesAt && ordsAt) {
                        nameCount = fitting(fitting(nameCount, 4, namesAt.room, 'Exported names'), 2, ordsAt.room, 'Exported names’ ordinals');
                        const strings: Field[] = [];
                        const pointers: Field[] = [];
                        const ordinals: Field[] = [];
                        let wrong = 0;
                        for (let i = 0; i < nameCount; i++) {
                            const k = b.u16(ordsAt.at + i * 2);
                            const s = stringAt(b.u32(namesAt.at + i * 4), 512);
                            const label = s?.text || `Name ${i + 1}`;
                            pointers.push(field(label, namesAt.at + i * 4, 4, rvaText(b.u32(namesAt.at + i * 4)), 'Where this name is.', 'Export Name Pointer', `0x${hex(b.u32(namesAt.at + i * 4))}`));
                            ordinals.push(
                                field(
                                    label,
                                    ordsAt.at + i * 2,
                                    2,
                                    k < fnCount ? `Address ${k}, ordinal ${base + k}` : `${k}, past the end of the addresses`,
                                    'Which entry of the export addresses this name is for, counting from 0. The names are in the same order as the name pointers.',
                                    'Export Ordinal',
                                    k
                                )
                            );
                            if (!s || k >= fnCount) {
                                wrong++;
                                continue;
                            }
                            strings.push(field(s.text, s.at, s.length, undefined, 'An exported function’s name, ending with a zero byte.', 'Export Name'));
                            named.set(k, [...(named.get(k) ?? []), s.text]);
                        }
                        part(
                            'Export names',
                            namesAt.at,
                            nameCount * 4,
                            plural(nameCount, 'name'),
                            'The export name pointer table: where each name is, sorted by name so a function can be looked up by halves.',
                            brokenDown(pointers),
                            'Export Name Pointer Table'
                        );
                        part(
                            'Export name ordinals',
                            ordsAt.at,
                            nameCount * 2,
                            plural(nameCount, 'name'),
                            'The export ordinal table: for each name, which of the addresses it is, counting from 0 (its ordinal less the first ordinal).',
                            brokenDown(ordinals),
                            'Export Ordinal Table'
                        );
                        if (wrong)
                            warnings.push(
                                `${plural(wrong, 'exported name')} ${wrong === 1 ? 'isn’t' : 'aren’t'} in the file, or ${wrong === 1 ? 'names' : 'name'} a function past the end of the list.`
                            );
                        runs('Exported names', strings, 'The names other programs ask for the functions by. The export name pointers say where each is.');
                    }
                    const forwards: Field[] = [];
                    const addresses: Field[] = [];
                    for (let k = 0; k < fnCount; k++) {
                        const rva = b.u32(fnAt.at + k * 4);
                        const label = `#${base + k}${named.has(k) ? ` ${named.get(k)!.join(', ')}` : ''}`;
                        if (!rva) {
                            addresses.push(field(label, fnAt.at + k * 4, 4, 'Unused', 'A gap in the ordinals: no function has this one.', 'Export Address Table', 0));
                            continue;
                        }
                        exportCount++;
                        if (named.has(k) && !functionNames.has(rva)) functionNames.set(rva, named.get(k)![0]);
                        const forwarded = rva >= exportsDir.rva && rva < exportsDir.rva + exportsDir.size ? stringAt(rva, 512) : null;
                        addresses.push(
                            field(
                                label,
                                fnAt.at + k * 4,
                                4,
                                forwarded ? `Forwarded to ${forwarded.text}` : rvaText(rva),
                                forwarded
                                    ? 'An address inside the export table: not code, but the name of the function in another library to use instead (a forwarder RVA).'
                                    : 'Where the function is (an export RVA).',
                                forwarded ? 'Forwarder RVA' : 'Export RVA',
                                `0x${hex(rva)}`
                            )
                        );
                        if (forwarded)
                            forwards.push(field(forwarded.text, forwarded.at, forwarded.length, 'Forwarded', 'The library and function to use instead, as LIBRARY.Function or LIBRARY.#ordinal.'));
                        for (const n of named.get(k) ?? [''])
                            rows.push({
                                group: 'Exports',
                                cells: { name: n || `#${base + k}`, ordinal: String(base + k), hint: '', where: forwarded ? `forwarded to ${forwarded.text}` : rvaText(rva) },
                            });
                    }
                    part(
                        'Export addresses',
                        fnAt.at,
                        fnCount * 4,
                        plural(fnCount, 'function'),
                        'The export address table: where each function is, in the order of their ordinals.',
                        brokenDown(addresses),
                        'Export Address Table'
                    );
                    runs('Forwarded to', forwards, 'Functions this library passes on to others, by name.');
                }
            }
        }

        // Resources: a tree of directories, each 16 bytes and then 8 for each entry (a name or an ID, then where the next
        // level is, or, with the top bit clear, a 16-byte leaf). Offsets are from the resource table's start; the leaves'
        // addresses are RVAs. Three levels: type, name, language.
        interface Resource {
            type: number;
            typeName: string;
            id: number;
            name: string;
            lang: number;
            at: number;
            length: number;
            rva: number;
        }
        const resources: Resource[] = [];
        const resourceDir = dir(2);
        const resourceBase = resourceDir ? fileOf(resourceDir.rva) : null;
        if (resourceDir && resourceBase) {
            const base = resourceBase.at;
            const room = resourceBase.room;
            const seen = new Set<number>();
            const nameFields: Field[] = [];
            const label = (v: number) => {
                const at = base + (v & 0x7fffffff);
                if ((v & 0x7fffffff) + 2 > room) return '(name not in the file)';
                const n = Math.min(b.u16(at), Math.floor((room - (v & 0x7fffffff) - 2) / 2));
                let s = '';
                for (let i = 0; i < n; i++) s += String.fromCharCode(b.u16(at + 2 + i * 2));
                nameFields.push(resourceName(at, n, s));
                return s;
            };
            let deep = false;
            let looped = false;
            let crowded = false;
            let entriesLeft = Math.floor(room / 8);
            const walk = (offset: number, level: number, path: { id: number; name: string }[]) => {
                if (offset + 16 > room) {
                    repeat('directory', `A resource directory is said to be at ${offset.toLocaleString('en-US')} into the resource table, past its end.`);
                    return;
                }
                if (seen.has(offset)) {
                    looped = true;
                    return;
                }
                seen.add(offset);
                const at = base + offset;
                const count = fitting(b.u16(at + 12) + b.u16(at + 14), 8, room - offset - 16, 'Resource directory entries');
                // Directories may overlap, so every entry read takes from what the table could hold, all told.
                entriesLeft -= count;
                if (entriesLeft < 0) {
                    crowded = true;
                    return;
                }
                const what = ['Types', `${path[0]?.name}: names`, `${path[0]?.name} ${path[1]?.name}: languages`][level] ?? 'Deeper';
                const entryFields: Field[] = [];
                const detailed = spend(count * 3);
                const levelNote = [
                    'The first level: an entry for each type of resource (icons, dialogs, version information…).',
                    'The second level: an entry for each resource of one type, by name or number.',
                    'The third level: an entry for each language a resource is in.',
                ][level];
                part(
                    'Resource directory',
                    at,
                    16 + count * 8,
                    what,
                    levelNote ?? 'A level past the three Windows reads.',
                    [
                        {
                            ...field('Header', at, 16, `${b.u16(at + 12)} named, ${b.u16(at + 14)} numbered`, 'How many entries follow, and when and as what version the directory was made.'),
                            children: resourceDirectoryHeader(b, at),
                        },
                        ...(count
                            ? [
                                  {
                                      ...field('Entries', at + 16, count * 8, plural(count, 'entry'), 'Those with names first, sorted by name; then those with numbers, in order.'),
                                      ...(detailed ? { children: entryFields } : {}),
                                  },
                              ]
                            : []),
                    ],
                    'IMAGE_RESOURCE_DIRECTORY'
                );
                for (let i = 0; i < count; i++) {
                    const e = at + 16 + i * 8;
                    const key = b.u32(e);
                    const target = b.u32(e + 4);
                    const id = key & 0x80000000 ? -1 : key & 0xffff;
                    const name = key & 0x80000000 ? label(key) : level === 0 ? (RESOURCE_TYPES[id]?.name ?? `Type ${id}`) : level === 1 ? `#${id}` : languageName(id);
                    const here = [...path, { id, name }];
                    if (detailed) entryFields.push(resourceDirectoryEntry(b, e, name, level));
                    if (target & 0x80000000) {
                        if (level >= 2) deep = true;
                        else walk(target & 0x7fffffff, level + 1, here);
                        continue;
                    }
                    const leaf = target;
                    if (leaf + 16 > room) {
                        repeat('leaf', `The entry for resource ${here.map((x) => x.name).join(' › ')} is past the end of the resource table.`);
                        continue;
                    }
                    const rva = b.u32(base + leaf);
                    const size = b.u32(base + leaf + 4);
                    place(resourceDataEntry(b, base + leaf, here.map((x) => x.name).join(' › ')));
                    // Two levels where three belong (a resource with no language): it's still read, as language-neutral.
                    const [t, n, l] = [here[0], here[1] ?? { id: -1, name: '' }, here[2] ?? { id: 0, name: 'neutral' }];
                    const f = fileOf(rva);
                    if (!f || f.room < size) {
                        repeat('resource', `${t.name} ${n.name} is said to be ${bytesLabel(size)} at ${rvaText(rva)}, which ${f ? 'runs past the end of its section' : 'isn’t in the file'}.`);
                        continue;
                    }
                    resources.push({ type: t.id, typeName: t.name, id: n.id, name: n.name, lang: l.id, at: f.at, length: size, rva });
                }
            };
            walk(0, 0, []);
            if (deep) warnings.push('The resource tree goes deeper than its three levels (type, name, language); Windows doesn’t look there.');
            if (looped) warnings.push('The resource tree points back to one of its own directories, which a reader that trusts it would follow forever.');
            if (crowded) warnings.push('The resource tree lists more entries than its table could hold: its directories overlap, so the rest weren’t read.');
            runs('Resource names', nameFields, 'The names of the resources, and types of resource, that have one instead of a number.');
        }
        // What the resources hold, shown and in Contents (see win-resource-view.ts), and broken into fields where they're read.
        const stem = (context.name ?? 'program').replace(/\.[^.]*$/, '');
        const view = viewResources(data, resources, { stem, owner: 'program', repeat, warn: (t: string) => warnings.push(t) });
        const { items, entries, version, undrawn, nameOf: resName } = view;
        // LockNote's program, with the note it was saved with (see locknote.ts).
        let note: LockNote | null = null;
        for (const r of resources) {
            note = readLockNote(data, r, context.password);
            if (!note) continue;
            view.inside.set(r, note);
            break;
        }
        for (const r of note ? resources : []) {
            const setting = lockNoteSetting(data, r);
            if (setting) view.inside.set(r, setting);
        }
        if (note?.entry) entries.unshift(note.entry);
        for (const r of resources) {
            const known = view.inside.get(r);
            part(
                resName(r),
                r.at,
                r.length,
                known?.value ?? bytesLabel(r.length),
                'The resource itself, as the program gets it when it asks for it.',
                known?.fields && fillGaps(data, known.fields, r.at, r.at + r.length, 'Not read', 'Nothing in the resource says what these are.')
            );
        }

        // Base relocations: blocks of a page's address, the block's size, then a 2-byte entry for each place (4 bits of type, 12 of offset).
        const relocs = dir(5);
        if (relocs && fileOf(relocs.rva)) {
            const f = fileOf(relocs.rva)!;
            const end = f.at + Math.min(relocs.size, f.room);
            const blocks: Field[] = [];
            let places = 0;
            let p = f.at;
            while (p + 8 <= end) {
                const size = b.u32(p + 4);
                // Wine's linker ends the table with a block of zeros (Proton's steam.exe): nothing to relocate, and nothing wrong.
                if (!size && data.subarray(p, end).every((v) => v === 0)) {
                    blocks.push(field('Zeros', p, end - p, bytesLabel(end - p), 'The end of the table.'));
                    p = end;
                    break;
                }
                if (size < 8 || p + size > end) {
                    warnings.push(
                        `A block of base relocations (at ${p.toLocaleString('en-US')}) says it’s ${size.toLocaleString('en-US')} bytes, ${size < 8 ? 'too short for its own header' : 'past the end of the table'}.`
                    );
                    break;
                }
                let n = 0;
                for (let q = p + 8; q + 2 <= p + size; q += 2) if (b.u16(q) >> 12) n++;
                places += n;
                const page = b.u32(p);
                const children: Field[] = [
                    field('Page', p, 4, rvaText(page), 'The 4 KB page the places in this block are on.', 'VirtualAddress', `0x${hex(page)}`),
                    field('Block size', p + 4, 4, bytesLabel(size), 'How many bytes the block takes, these 8 included: a multiple of 4.', 'SizeOfBlock', size),
                ];
                const count = Math.floor((size - 8) / 2);
                if (spend(count)) {
                    for (let i = 0, q = p + 8; i < count; i++, q += 2) {
                        const v = b.u16(q);
                        const [what, term] = relocationKind(v >> 12, machine);
                        const offset = v & 0xfff;
                        children.push(
                            field(
                                v >> 12 ? rvaText(page + offset) : 'Padding',
                                q,
                                2,
                                v >> 12 ? what : 'Padding, to keep the block a multiple of 4 bytes',
                                'The top 4 bits are the kind of place; the low 12, where on the page it is.',
                                term,
                                `0x${hex(v, 4)}`
                            )
                        );
                        // HIGHADJ takes the next entry too: the low 16 bits of the address, to round the high half by.
                        if (v >> 12 === 4 && i + 1 < count) {
                            i++;
                            q += 2;
                            children.push(
                                field('Low half', q, 2, `0x${hex(b.u16(q), 4)}`, 'The low 16 bits of the address the entry before adjusts, to round its high half by.', 'IMAGE_REL_BASED_HIGHADJ')
                            );
                        }
                    }
                    if ((size - 8) % 2) children.push(field('Odd byte', p + size - 1, 1, hex(data[p + size - 1], 2), 'A block’s size should be a multiple of 4.'));
                } else if (size > 8) children.push(notBrokenDown(p + 8, size - 8, plural(n, 'place')));
                blocks.push({
                    ...field(
                        `Page ${rvaText(page)}`,
                        p,
                        size,
                        plural(n, 'place'),
                        'The places to change on one 4 KB page of memory. Each has the difference between where the program is and where it asked to be added to it.',
                        'IMAGE_BASE_RELOCATION'
                    ),
                    children,
                });
                p += size;
            }
            part(
                'Base relocations',
                f.at,
                p - f.at,
                `${plural(places, 'place')} in ${plural(blocks.length, 'page')}`,
                'Where addresses are, to change if Windows loads it somewhere else than it asks: a block for each page that has some.',
                blocks,
                '.reloc'
            );
        }

        // Debug directory: 28 bytes an entry, each saying where its data is (in the file: it needn't be loaded).
        const debugDir = dir(6);
        const appended: Field[] = [];
        let pdb = '';
        // Entries may point to the same bytes over and over: together, no more are read than the file has.
        let debugLeft = data.length;
        const debugRoom = { fields: 10_000, files: 3_000 };
        if (debugDir && fileOf(debugDir.rva)) {
            const f = fileOf(debugDir.rva)!;
            const count = Math.floor(Math.min(debugDir.size, f.room) / 28);
            const children: Field[] = [];
            for (let i = 0; i < count; i++) {
                const e = f.at + i * 28;
                const type = b.u32(e + 12);
                const size = b.u32(e + 16);
                const at = b.u32(e + 24);
                const kind = debugKind(type);
                children.push(debugEntry(b, e, bytesLabel(size), reproducible));
                if (!size || !at) continue;
                // Signing appends the signatures where the linker's debug data was, and leaves the entry pointing there
                // (Tiberian Sun's Game.exe, as Steam has it): what it points to now is the signature.
                const signatures = dirs[4];
                if (signatures?.size && at < signatures.rva + signatures.size && at + size > signatures.rva) {
                    children[children.length - 1].note = 'Points into the signatures, which were written over it when the program was signed.';
                    continue;
                }
                if (at + size > data.length) {
                    repeat('debug', `The ${kind} debug information is said to be ${bytesLabel(size)} at ${at.toLocaleString('en-US')}, past the end of the file.`);
                    continue;
                }
                // CodeView: "RSDS", the PDB's GUID and age, then its path; or (older) "NB10", an offset, a date and age, then the path.
                const cv = type === 2 ? codeView(b, at, size) : null;
                if (cv) pdb = cv.path;
                let debugField = cv?.field ?? field(`Debug info (${kind})`, at, size, bytesLabel(size), debugNote(type));
                if (!cv && (debugLeft -= size) >= 0) {
                    const read = debugData(b, type, at, size, debugRoom);
                    debugField = read.field;
                    read.problems.forEach((t) => repeat(`debug ${type}`, t));
                }
                if (debugField.value && debugField.value !== bytesLabel(size)) children[children.length - 1].value = debugField.value;
                // Data no section holds is after them, where a linker can append it.
                if (sections.some((s) => s.fileAt !== null && at >= s.fileAt && at < s.fileAt + s.fileLength) || at < sizeOfHeaders) place(debugField);
                else appended.push(debugField);
            }
            part('Debug directory', f.at, count * 28, plural(count, 'entry'), 'An entry for each kind of debug information, saying where it is.', children, 'Debug Directory');
        }

        // Thread-local storage: the data each thread gets a copy of, and the callbacks, which Windows runs before the entry point.
        const tls = dir(9);
        let callbacks = 0;
        if (tls && fileOf(tls.rva)) {
            const f = fileOf(tls.rva)!;
            const size = wide ? 40 : 24;
            if (f.room >= size) place(tlsDirectory(b, f.at, wide, imageBase));
            else warnings.push('The TLS directory is cut short by the end of its section.');
            const listVa = wide ? u64at(f.at + 24) : b.u32(f.at + 12);
            const list = listVa ? fileOf(listVa - imageBase) : null;
            if (list) {
                let p = list.at;
                const each: Field[] = [];
                for (; p + width <= list.at + list.room && (wide ? u64at(p) : b.u32(p)) && callbacks < 4096; p += width) {
                    callbacks++;
                    const va = wide ? u64at(p) : b.u32(p);
                    const s = sectionOf(va - imageBase);
                    each.push(
                        field(
                            `Callback ${callbacks}`,
                            p,
                            width,
                            `0x${hex64(va)}${va >= imageBase ? ` (${rvaText(va - imageBase)}${s ? `, in ${s.name}` : ', in no section'})` : ''}`,
                            'A function Windows calls before the program’s entry point, and as each thread starts and ends: an address in memory, not an RVA.',
                            undefined,
                            `0x${hex64(va)}`
                        )
                    );
                }
                const ended = p + width <= list.at + list.room;
                if (ended) each.push(field('End', p, width, 'Zero: the end of the list', LIST_END));
                part('TLS callbacks', list.at, p - list.at + (ended ? width : 0), plural(callbacks, 'function'), 'Windows runs each before the program’s own entry point.', brokenDown(each));
            }
        }

        // The .NET runtime header (72 bytes), and the metadata it points to, which starts with "BSJB" and the runtime's version.
        const clr = dir(14);
        let dotnet = '';
        if (clr && fileOf(clr.rva)) {
            const f = fileOf(clr.rva)!;
            place(clrHeader(b, f.at));
            const meta = fileOf(b.u32(f.at + 8));
            const read = meta ? metadata(b, meta.at, Math.min(b.u32(f.at + 12), meta.room)) : null;
            if (read) {
                dotnet = read.version;
                place(read.field);
            } else dotnet = 'unknown';
        }
        // The load configuration: its own size first, which may be less than the directory says (or more, in old programs).
        const config = dir(10);
        const configAt = config ? fileOf(config.rva) : null;
        if (configAt) {
            const said = b.u32(configAt.at);
            const length = Math.min(configAt.room, said || config!.size);
            if (length >= 4) place(loadConfig(b, configAt.at, length, wide, imageBase));
        }
        // The exception table, and the unwind information it points to (see pe-unwind.ts).
        const exceptions = dir(3);
        const exceptionsAt = exceptions ? fileOf(exceptions.rva) : null;
        if (exceptions && exceptionsAt) {
            if (entry && !functionNames.has(entry)) functionNames.set(entry, 'the entry point');
            const { table, infos } = exceptionTable({
                data,
                machine,
                at: exceptionsAt.at,
                length: Math.min(exceptions.size, exceptionsAt.room),
                fileOf,
                nameOf: (rva) => functionNames.get(rva),
                importAt: (rva) => importAddress.get(rva),
                problem: repeat,
                others: parts,
            });
            place(table);
            infos.forEach(place);
        }
        // Bound imports: an 8-byte entry for each library bound to (its time, where its name is and how many forwarder
        // entries follow it), each forwarder 8 bytes too, until 8 zeros; then the names, counted from the table's start.
        const bound = dir(11);
        const boundAt = bound ? fileOf(bound.rva) : null;
        if (bound && boundAt) {
            const end = boundAt.at + Math.min(bound.size, boundAt.room);
            const children: Field[] = [];
            const boundName = (k: number) => {
                const n = b.u16(k + 4);
                return boundAt.at + n < end ? b.asciiz(boundAt.at + n).text.slice(0, 256) : `(at ${n}, past the table)`;
            };
            const nameNote = 'Where the library’s name is, counting from the start of this table.';
            let p = boundAt.at;
            let libraryCount = 0;
            while (p + 8 <= end && children.length < 4096) {
                if (data.subarray(p, p + 8).every((v) => v === 0)) {
                    children.push(field('End', p, 8, 'Zeros: the end of the list', LIST_END, 'IMAGE_BOUND_IMPORT_DESCRIPTOR'));
                    p += 8;
                    break;
                }
                const refs = b.u16(p + 6);
                libraryCount++;
                children.push({
                    ...field(
                        boundName(p),
                        p,
                        8,
                        date(b.u32(p)),
                        'A library its imports were bound to: the addresses are right only for the version with this link time.',
                        'IMAGE_BOUND_IMPORT_DESCRIPTOR'
                    ),
                    children: [
                        field('Bound to', p, 4, date(b.u32(p)), 'The link time of the library the addresses were worked out for.', 'TimeDateStamp', b.u32(p)),
                        field('Name at', p + 4, 2, b.u16(p + 4), nameNote, 'OffsetModuleName'),
                        field('Forwarders', p + 6, 2, refs, 'How many libraries it passes functions on to, each with an entry after this one.', 'NumberOfModuleForwarderRefs'),
                    ],
                });
                p += 8;
                for (let i = 0; i < refs && p + 8 <= end; i++, p += 8)
                    children.push({
                        ...field(boundName(p), p, 8, date(b.u32(p)), 'A library the one before passes functions on to.', 'IMAGE_BOUND_FORWARDER_REF'),
                        children: [
                            field('Bound to', p, 4, date(b.u32(p)), 'The link time of that library, when the addresses were worked out.', 'TimeDateStamp', b.u32(p)),
                            field('Name at', p + 4, 2, b.u16(p + 4), nameNote, 'OffsetModuleName'),
                            field('Reserved', p + 6, 2, b.u16(p + 6), 'Should be 0.', 'Reserved'),
                        ],
                    });
            }
            if (p < end) children.push(field('Names', p, end - p, bytesLabel(end - p), 'The libraries’ names, each ending with a zero byte.'));
            part(
                'Bound imports',
                boundAt.at,
                end - boundAt.at,
                plural(libraryCount, 'library'),
                'The versions of the libraries its import addresses were worked out for, ahead of time.',
                children,
                'Bound Import Table'
            );
        }

        // The signatures, which aren't loaded: by file offset, each a length, a revision and a type, on 8-byte boundaries.
        const sig = dirs[4] && dirs[4].rva && dirs[4].size ? dirs[4] : null;
        let signed = '';
        // A program whose resources were changed after it was signed (by Windows's UpdateResource) still says where its
        // signature was, but that's now past its end, or in the middle of what was written there.
        const overwritten = sig && sections.find((s) => s.fileAt !== null && sig.rva >= s.fileAt && sig.rva < s.fileAt + s.fileLength);
        const signatureThere = (at: number) => b.u32(at) >= 8 && at + b.u32(at) <= data.length && [0x100, 0x200].includes(b.u16(at + 4)) && [1, 2].includes(b.u16(at + 6));
        const lost = sig && ((overwritten && !signatureThere(sig.rva)) || (note && sig.rva + 8 > data.length));
        if (lost) {
            if (note) signed = 'No longer: saving a note in it took Steganos’s signature off, as always, so Windows can’t tell whether the program was changed';
            else
                warnings.push(
                    `It was signed, but changed since: where its signature should be (${sig.rva.toLocaleString('en-US')}) is now part of ${overwritten!.name || 'a section'}. So nothing vouches for the program, or for who made it.`
                );
        } else if (sig) {
            if (sig.rva % 8) warnings.push('The signatures don’t start on an 8-byte boundary, as the spec has them.');
            if (sig.rva + sig.size > data.length) warnings.push(`The signatures are said to be ${bytesLabel(sig.size)} at ${sig.rva.toLocaleString('en-US')}, past the end of the file.`);
            const end = Math.min(data.length, sig.rva + sig.size);
            const children: Field[] = [];
            let p = sig.rva;
            while (p + 8 <= end) {
                const length = b.u32(p);
                if (length < 8 || p + length > end) {
                    warnings.push(
                        `Signature ${children.length + 1} says it’s ${length.toLocaleString('en-US')} bytes, ${length < 8 ? 'too short for its own header' : 'past the end of the signatures'}.`
                    );
                    break;
                }
                const type = b.u16(p + 6);
                const kind = type === 2 ? 'Authenticode (PKCS #7)' : type === 1 ? 'X.509 certificate' : `type ${type}`;
                // What it says: who signed it, and the hash of the program it vouches for (see pkcs7.ts).
                const inside: Field[] = certificateHeader(b, p, kind);
                let said = '';
                if (type === 2) {
                    try {
                        const info = readSignature(data, p + 8, p + length);
                        inside.push(...info.fields);
                        info.problems.forEach((t) => repeat('signature', `Signature ${children.length + 1}: ${t}`));
                        said = `${signedBy(info)}${info.digest ? `; the program’s ${info.digest.algorithm} hash` : ''}${info.signers[0]?.timestamp ? `; timestamped ${info.signers[0].timestamp.at.slice(0, 10)}` : ''}`;
                    } catch (e) {
                        repeat('signature', `Signature ${children.length + 1} isn’t a signature Windows could read: ${e instanceof Error ? e.message : String(e)}.`);
                    }
                }
                children.push({
                    ...field(`Signature ${children.length + 1}`, p, length, said || kind, 'One signature, with a small header saying how long it is and what kind.', 'WIN_CERTIFICATE'),
                    children: fillGaps(data, inside, p, p + length, 'Not read', 'Past the end of what the signature says it holds.'),
                });
                entries.push({
                    name: `${stem}-signature-${children.length}.${type === 2 ? 'p7s' : 'bin'}`,
                    label: `Signature ${children.length}`,
                    offset: p + 8,
                    size: length - 8,
                    data: data.subarray(p + 8, p + length),
                    meta: { Type: kind },
                });
                signed ||= said ? `${said} (Authenticode)` : kind;
                p += Math.ceil(length / 8) * 8;
            }
            if (sig.rva < data.length)
                appended.push({
                    ...field(
                        'Signatures',
                        sig.rva,
                        end - sig.rva,
                        signed || 'none read',
                        'Not loaded with the program, so found by where they are in the file. Not checked here.',
                        'Attribute Certificate Table'
                    ),
                    children,
                });
        }
        /** The COFF string table: its size, then the names. */
        const stringFields = (at: number, end: number, size: number) => {
            const out = [field('Size', at, Math.min(4, end - at), bytesLabel(size), 'How many bytes the table takes, these 4 included.', 'Size', size)];
            for (let p = at + 4; p < end;) {
                if (!spend(1)) {
                    out.push(notBrokenDown(p, end - p, 'The rest of the names'));
                    break;
                }
                let to = p;
                while (to < end && data[to]) to++;
                const next = Math.min(end, to + 1);
                out.push(
                    field(
                        'Name',
                        p,
                        next - p,
                        `"${b.ascii(p, Math.min(to - p, 1024))}"`,
                        `A symbol’s or a section’s name, which is said to be at ${p - at}, counted from the start of this table. It ends with a zero byte.`
                    )
                );
                p = next;
            }
            return out;
        };
        /** The COFF symbols, each with its auxiliary records. */
        const symbolFields = (at: number, count: number, strings: number) => {
            const out: Field[] = [];
            const end = Math.min(data.length, at + count * 18);
            for (let p = at; p + 18 <= end;) {
                if (!spend(18)) {
                    out.push(notBrokenDown(p, end - p, 'The rest of the symbols'));
                    break;
                }
                const sym = coffSymbol(b, p, end, strings, (n) => sections[n - 1]?.name ?? 'not one of its sections');
                out.push(sym.field);
                p += sym.records * 18;
            }
            return out;
        };
        // The COFF symbols (18 bytes each) and their string table (its size first), which MinGW's linker leaves in programs,
        // sometimes with no symbols at all: only the table, for the long section names (DXVK's libraries).
        if (symbolsAt) {
            const strings = symbolsAt + symbolCount * 18;
            if (strings > data.length) warnings.push(`The symbol table is said to be ${plural(symbolCount, 'symbol')} at ${symbolsAt.toLocaleString('en-US')}, past the end of the file.`);
            else {
                const stringsSize = strings + 4 <= data.length ? b.u32(strings) : 0;
                if (strings + stringsSize > data.length) warnings.push('The symbols’ string table runs past the end of the file.');
                appended.push({
                    ...field(
                        'Symbols',
                        symbolsAt,
                        Math.min(data.length, strings + Math.max(4, stringsSize)) - symbolsAt,
                        plural(symbolCount, 'symbol'),
                        'The linker’s names for the program’s parts, for a debugger.'
                    ),
                    children: [
                        ...(symbolCount
                            ? [
                                  {
                                      ...field(
                                          'Symbol table',
                                          symbolsAt,
                                          symbolCount * 18,
                                          plural(symbolCount, 'symbol'),
                                          'An 18-byte record for each symbol, some followed by records with more about it.',
                                          'COFF Symbol Table'
                                      ),
                                      children: symbolFields(symbolsAt, symbolCount, strings),
                                  },
                              ]
                            : []),
                        {
                            ...field(
                                'String table',
                                strings,
                                Math.min(data.length - strings, Math.max(4, stringsSize)),
                                bytesLabel(stringsSize),
                                'The names longer than 8 characters, each ending with a zero byte.',
                                'COFF String Table'
                            ),
                            children: stringFields(strings, Math.min(data.length, strings + Math.max(4, stringsSize)), stringsSize),
                        },
                    ],
                });
            }
        }

        // The Rich header, in the DOS stub: "DanS", three zeros and a record for each tool, all XORed with a key, then "Rich" and the key.
        const fields: Field[] = [];
        const mzEnd = Math.min(64, pe);
        fields.push({
            ...field('MZ header', 0, mzEnd, 'DOS’s header', 'What DOS reads to run the DOS stub, and where the Windows program’s own header is.', 'IMAGE_DOS_HEADER'),
            children: dosHeader(b, mzEnd, pe, 'PE'),
        });
        let stubEnd = pe;
        let rich = false;
        const richAt = pe > 64 ? findRich(data, 64, pe) : -1;
        if (richAt >= 0) {
            const key = b.u32(richAt + 4);
            let dans = richAt - 4;
            while (dans >= 64 && (b.u32(dans) ^ key) >>> 0 !== 0x536e6144) dans -= 4;
            if (dans >= 64) {
                const records: Field[] = [];
                let sum = dans;
                for (let i = 0; i < dans; i++) if (i < 0x3c || i > 0x3f) sum = (sum + rotl(data[i], i)) >>> 0;
                for (let p = dans + 16; p + 8 <= richAt; p += 8) {
                    const tool = (b.u32(p) ^ key) >>> 0;
                    const count = (b.u32(p + 4) ^ key) >>> 0;
                    sum = (sum + rotl(tool, count)) >>> 0;
                    records.push({
                        ...field(
                            `Tool ${hex(tool >>> 16, 4)}, build ${tool & 0xffff}`,
                            p,
                            8,
                            `used ${plural(count, 'time')}`,
                            'One of the tools that made the program, and how much of it that tool made.'
                        ),
                        children: [
                            field(
                                'Tool',
                                p,
                                4,
                                `Product ${hex(tool >>> 16, 4)}, build ${tool & 0xffff}`,
                                'Which tool (compiler, assembler, linker…) and the build of it, XORed with the key: the product in the high 16 bits, the build in the low.',
                                undefined,
                                `0x${hex(b.u32(p))}`
                            ),
                            field('Count', p + 4, 4, count, 'How many of the program’s object files it made, XORed with the key.', undefined, `0x${hex(b.u32(p + 4))}`),
                        ],
                    });
                }
                if (sum !== key) warnings.push('The Rich header’s checksum doesn’t match it or the DOS header: one of them was changed after the program was linked.');
                stubEnd = dans;
                rich = true;
                fields.push({
                    ...field(
                        'Rich header',
                        dans,
                        richAt + 8 - dans,
                        plural(records.length, 'tool'),
                        'Left by Microsoft’s linker: the tools that made each part of the program, and how often. Undocumented.'
                    ),
                    children: [
                        field('"DanS" and padding', dans, 16, 'XORed with the key', 'Where the list starts: "DanS", then 12 zeros, all of it XORed with the key at the end.'),
                        ...records,
                        field('"Rich" and the key', richAt, 8, hex(key), sum === key ? 'The key is a checksum, and it matches.' : 'The key is a checksum, and it doesn’t match.'),
                    ],
                });
            }
        }
        if (stubEnd > 64)
            fields.push({ ...field('DOS stub', 64, stubEnd - 64, bytesLabel(stubEnd - 64), 'What runs under DOS: usually a message that the program needs Windows.'), ...dosStub(data, 64, stubEnd) });

        fields.push(
            fileHeader(
                b,
                pe,
                symbolsAt ? 'Where the COFF symbol table is in the file. Deprecated for programs, but MinGW’s linker still writes one.' : 'None: the spec has 0 for a program.',
                reproducible
            )
        );
        const entrySection = sectionOf(entry);
        fields.push(
            optionalHeader(b, {
                opt,
                optSize,
                wide,
                win32s,
                entryNote: entry
                    ? `Where it starts running${entrySection ? `, in ${entrySection.name}` : ''}, as an RVA (from the image base).`
                    : 'None. A library needn’t have one: nothing runs when it’s loaded.',
                checksum: checksum ? peChecksum(data, opt + 64) : 0,
                dirs,
                dirsClaimed,
                dataLength: data.length,
            })
        );
        if (sections.length)
            fields.push({
                ...field(
                    'Section table',
                    tableAt,
                    sections.length * 40,
                    sections.map((s) => s.name).join(', '),
                    'A 40-byte entry for each section: its name, where it is in memory and in the file, and what it holds.',
                    'Section Table'
                ),
                children: sections.map((s) => ({
                    ...sectionHeader(b, s.entryAt, s.name || `Section ${s.i + 1}`, `${rvaText(s.va)}, ${bytesLabel(s.memSize)} in memory, ${bytesLabel(s.rawSize)} in the file`),
                    note: `${flagWords(s.flags, SECTION_FLAGS)}.${s.fileAt === null && s.rawSize ? ' Its bytes are said to be at 0: none are in the file.' : ''}`,
                })),
            });

        // Each section's bytes, and the tables in each.
        const placed = new Set<Field>();
        for (const s of sections) {
            if (s.fileAt === null || !s.fileLength) continue;
            const from = s.fileAt;
            const to = s.fileAt + s.fileLength;
            const inside = parts.filter((p) => !placed.has(p) && p.offset >= from && p.offset < to);
            for (const p of inside) placed.add(p);
            const code = !!(s.flags & 0x20000020);
            const bits = s.fileLength >= 1024 ? entropy(data.subarray(from, to)) : 0;
            fields.push({
                ...field(
                    `Section ${s.name}`,
                    from,
                    to - from,
                    `${code ? 'Code' : 'Data'}, ${bytesLabel(to - from)}`,
                    bits > RANDOM ? `Its bytes look random (${bits.toFixed(2)} bits per byte, of 8): compressed or encrypted, to be unpacked when it runs.` : sectionNote(s.name, code)
                ),
                children: fillGaps(
                    data,
                    inside,
                    from,
                    to,
                    code ? 'Code' : 'Data',
                    code ? 'Instructions for the processor. .chimera doesn’t take them apart.' : 'Bytes no table in the headers points to: only the program’s own code knows what they are.'
                ),
            });
        }
        // The tables outside every section: in the headers (bound imports), or appended.
        for (const p of parts) if (!placed.has(p)) fields.push(p);
        fields.push(...appended);

        // Between the parts: zeros are padding; anything else, nothing points to.
        fields.sort((x, y) => x.offset - y.offset || y.length - x.length);
        const filled: Field[] = [];
        let covered = 0;
        let stray = 0;
        for (const f of fields) {
            if (f.offset > covered) {
                const gap = data.subarray(covered, f.offset);
                const zeros = gap.every((v) => v === 0);
                if (zeros) filled.push(field('Padding', covered, gap.length, bytesLabel(gap.length), 'Zeros, to the next alignment.'));
                else {
                    // What it looks like, and (when there's enough of it to be something) the bytes to open on their own.
                    stray += gap.length;
                    const sig = gap.length >= 64 ? signature(gap) : null;
                    const looks = sig?.name ?? (gap.length >= 1024 && entropy(gap) > RANDOM ? 'random-looking bytes (compressed or encrypted)' : '');
                    filled.push(field('Not pointed to', covered, gap.length, `${bytesLabel(gap.length)}${looks ? `: ${looks}` : ''}`, 'Nothing in the headers or tables points here.'));
                    if (gap.length >= 64)
                        entries.push({
                            name: null,
                            label: `not pointed to at ${covered}.${sig?.ext ?? 'bin'}`,
                            offset: covered,
                            size: gap.length,
                            data: gap,
                            meta: { Type: looks || 'Not pointed to' },
                        });
                }
            }
            filled.push(f);
            covered = Math.max(covered, f.offset + f.length);
        }

        // What it is, in a line, and the summary.
        const dll = !!(characteristics & 0x2000);
        const bitsLabel = wide ? '64-bit' : '32-bit';
        const kind = dotnet
            ? `.NET ${dll ? 'library' : 'program'}`
            : subsystem >= 10 && subsystem <= 13
              ? 'EFI program'
              : subsystem === 1 || subsystem === 8
                ? 'Windows driver or native program'
                : `Windows ${dll ? 'library' : 'program'}`;
        const strings = new Map(version?.strings ?? []);
        const said = (key: string, label: string): [string, string][] => (strings.get(key) ? [[label, strings.get(key)!]] : []);
        const imported = libraries.reduce((n, l) => n + l.functions.length, 0);
        if (entry && !entrySection && entry >= Math.min(sizeOfHeaders, firstVa)) warnings.push(`It starts running at ${rvaText(entry)}, which isn’t in any of its sections.`);
        const entryNote = !entry
            ? dll
                ? 'None: nothing runs when it’s loaded'
                : 'None: it would start at its own headers'
            : entrySection
              ? `${rvaText(entry)}, in ${entrySection.name}${entrySection.flags & 0x20000020 ? '' : ', which isn’t marked as code'}`
              : entry < Math.min(sizeOfHeaders, firstVa)
                ? `${rvaText(entry)}, in its headers`
                : `${rvaText(entry)}, outside its sections`;
        return {
            title: `${kind} (${dll ? 'DLL' : 'PE'}, ${bitsLabel})`,
            summary: [
                ...(note ? [note.summary] : []),
                ...said('FileDescription', 'Description'),
                ...said('CompanyName', 'Company'),
                ...said('ProductName', 'Product'),
                ...(strings.get('FileVersion') || version?.fileVersion ? [['Version', strings.get('FileVersion') || version!.fileVersion!] as [string, string]] : []),
                ...said('OriginalFilename', 'Original name'),
                ...(exportName ? [['Linked as', exportName] as [string, string]] : []),
                ['For', `${machineName(machine)}, ${subsystemName(subsystem)}, Windows ${b.u16(opt + 48)}.${b.u16(opt + 50)} or later`],
                [
                    'Linked',
                    `${reproducible ? 'No date: a reproducible build has a hash in its place' : date(stamp)}, linker ${data[opt + 2]}.${data[opt + 3]}${rich ? ' (Microsoft’s: it left a Rich header)' : ''}`,
                ],
                ['Starts', entryNote],
                ...(callbacks ? [['Runs first', `${plural(callbacks, 'TLS callback')}, before the entry point`] as [string, string]] : []),
                ...(dotnet ? [['.NET', `runtime ${dotnet}`] as [string, string]] : []),
                ['Sections', sections.map((s) => s.name).join(', ') || 'none'],
                ...(libraries.length
                    ? [
                          [
                              'Imports',
                              `${plural(imported, 'function')} from ${libraries.length === 1 ? libraries[0].name : `${libraries.length} libraries: ${libraries.map((l) => l.name).join(', ')}`}`,
                          ] as [string, string],
                      ]
                    : []),
                ...(exportCount ? [['Exports', plural(exportCount, 'function')] as [string, string]] : []),
                ['Resources', resourceCounts(resources)],
                ...(undrawn ? [['Not drawn', `${plural(undrawn, 'bitmap')}, compressed in a way not drawn here (under Contents)`] as [string, string]] : []),
                ...(pdb ? [['Debug info', pdb] as [string, string]] : []),
                ...(signed ? [['Signed', lost ? signed : `${signed}, not checked here`] as [string, string]] : []),
                ...(stray ? [['Not pointed to', `${bytesLabel(stray)} between the parts aren’t padding, and nothing in the program points to them (under Contents)`] as [string, string]] : []),
            ],
            fields: filled,
            entries,
            preview: (() => {
                const table: Preview | null = rows.length
                    ? {
                          kind: 'table',
                          columns: [
                              { key: 'name', label: 'Function' },
                              { key: 'ordinal', label: 'Ordinal', numeric: true },
                              { key: 'hint', label: 'Hint', numeric: true },
                              { key: 'where', label: 'Address' },
                          ],
                          groups: [...new Set(rows.map((r) => r.group))],
                          rows,
                      }
                    : null;
                const all = [...(note?.shown ? [note.shown] : []), ...(table ? [{ title: 'Imports and exports', preview: table }] : []), ...items];
                return all.length ? (all.length === 1 ? all[0].preview : { kind: 'stack', items: all }) : undefined;
            })(),
            alsoNamed: namesForResources(resources),
            ...(note?.locked ? { locked: note.locked } : {}),
            warnings: [...warnings, ...[...repeated.values()].map((r) => (r.more ? `${r.text} There ${r.more === 1 ? 'is 1 more' : `are ${r.more.toLocaleString('en-US')} more`} like it.` : r.text))],
        };
    },
};

/**
 * The checksum Windows checks drivers by: the file's 16-bit words added up, the carries folded back in, with the checksum
 * field taken as 0, plus the file's length. As imagehlp's CheckSumMappedFile works it out.
 */
function peChecksum(data: Uint8Array, at: number): number {
    let sum = 0;
    const n = data.length & ~1;
    for (let i = 0; i < n; i += 2) {
        if (i >= at && i < at + 4) continue;
        sum += data[i] | (data[i + 1] << 8);
        if (sum > 0xffff) sum = (sum & 0xffff) + (sum >>> 16);
    }
    if (data.length & 1) sum += data[data.length - 1];
    sum = (sum & 0xffff) + (sum >>> 16);
    sum = (sum & 0xffff) + (sum >>> 16);
    return (sum + data.length) >>> 0;
}

/** A list of names in a sentence. */
function list(names: string[]): string {
    return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

function rotl(v: number, n: number): number {
    const k = n & 31;
    return k ? ((v << k) | (v >>> (32 - k))) >>> 0 : v >>> 0;
}

/** Where "Rich" is in the DOS stub, on a 4-byte boundary, or -1. */
function findRich(data: Uint8Array, from: number, to: number): number {
    for (let p = from; p + 8 <= to; p += 4) if (data[p] === 0x52 && data[p + 1] === 0x69 && data[p + 2] === 0x63 && data[p + 3] === 0x68) return p;
    return -1;
}

export default parser;
