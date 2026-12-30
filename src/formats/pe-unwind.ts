import { bytesLabel, field, hex } from '../core/bytes';
import { FieldReader, n, plural } from '../core/field-reader';
import { Listed } from '../core/listed';
import type { Field } from '../core/types';
import { CxxTables, isFuncInfo, type Placed } from './pe-cxx';
import { rvaText } from './pe-fields';

/**
 * A Windows program's exception table (.pdata) and the unwind information it points to (.xdata, or inside .rdata), for
 * pe.ts. For each function, how to undo what its start (its prolog) did to the stack and the registers, so that Windows
 * can go back through the functions that called it: when an exception looks for a handler, and when a debugger shows the
 * call stack. As Microsoft describes them:
 *
 * - x64 (https://learn.microsoft.com/cpp/build/exception-handling-x64): 12 bytes a function, and an UNWIND_INFO with a
 *   code for each step, the last step first. Several functions may share one.
 * - ARM64 (https://learn.microsoft.com/cpp/build/arm64-exception-handling): 8 bytes a function. The second half is either
 *   all there is to say, packed into 30 bits, or where a record of codes is, with one for each instruction.
 *
 * Version 2 of UNWIND_INFO, which Microsoft's compiler writes for Windows' own files, adds codes saying where the
 * function's ends (epilogs) are. Microsoft doesn't describe it; what they mean is from GNU binutils (bfd/pei-x86_64.c),
 * facts only. The scope tables of C's __try are winnt.h's SCOPE_TABLE_AMD64 and SCOPE_TABLE_ARM64. A handler's own data
 * has no length anywhere: only the handlers known here have theirs read.
 */

export interface ExceptionTable {
    data: Uint8Array;
    machine: number;
    /** The table's place in the file. */
    at: number;
    length: number;
    /** From an address in memory to the file. */
    fileOf: (rva: number) => { at: number; room: number } | null;
    /** What a function is called, when the program says. */
    nameOf: (rva: number) => string | undefined;
    /** The imported function whose address Windows writes at an RVA. */
    importAt: (rva: number) => string | undefined;
    /** Says what's wrong, once for each kind. */
    problem: (kind: string, text: string) => void;
    /** The other tables in the file, which unwind information can't be on top of. */
    others: Field[];
}

const X64 = 0x8664;
const ARM64 = new Set([0xaa64, 0xa64e]);
const ARM32 = 0x1c4;
/** More groups of unwind information than this aren't shown apart from the rest of their section. */
const MOST_GROUPS = 2_000;

const REGISTERS = ['RAX', 'RCX', 'RDX', 'RBX', 'RSP', 'RBP', 'RSI', 'RDI', 'R8', 'R9', 'R10', 'R11', 'R12', 'R13', 'R14', 'R15'];
const bytes = (v: number) => bytesLabel(v);
const listOf = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

const NOTHING = 'changes nothing to undo';

/** What a function's start does, gathered from its codes, to say in a line. */
class Effect {
    saved: string[] = [];
    stack = 0;
    also: string[] = [];

    toString(): string {
        const parts = [...(this.saved.length ? [`saves ${listOf(this.saved)}`] : []), ...(this.stack ? [`takes ${bytes(this.stack)} of stack`] : []), ...this.also];
        return parts.join('; ') || NOTHING;
    }
}

/** What a record of unwind information says, and how long it is. */
interface Info {
    at: number;
    length: number;
    says: string;
    /** ARM64's records say how long the function is. */
    covers?: number;
    /** Another record this one goes on in. */
    next?: number;
    /** C++'s tables, which its handler reads: which form, and where. */
    cxx?: { form: 3 | 4; rva: number };
    /** It ends with data for a handler not known here: how long that is, nothing says. */
    open: boolean;
    problems: [kind: string, text: string][];
    parts: () => Field[];
}

const HANDLERS: Record<string, string> = {
    __C_specific_handler: 'The C runtime’s handler for __try with __except or __finally. What it reads is a table of the places they cover.',
    __CxxFrameHandler: 'The C++ runtime’s handler, before Visual C++ 2005: finds the catch for an exception, and runs the destructors of what’s left behind.',
    __CxxFrameHandler3: 'The C++ runtime’s handler: finds the catch for an exception, and runs the destructors of what’s left behind.',
    __CxxFrameHandler4: 'The C++ runtime’s handler: finds the catch for an exception, and runs the destructors of what’s left behind. Its tables are packed smaller than those before it.',
    __gxx_personality_seh0: 'GCC’s handler for C++: finds the catch for an exception, and runs the destructors of what’s left behind.',
};

const ADDRESS = 'as an RVA (from the image base)';

/** The imported function a handler's address jumps to, when it's an import's thunk: one jump through the import address table. */
function handlerName(t: ExceptionTable, rva: number): string | undefined {
    const direct = t.nameOf(rva);
    const f = t.fileOf(rva);
    if (direct || !f) return direct;
    const r = new FieldReader(t.data, f.at);
    if (t.machine === X64) return f.room >= 6 && r.u16At(f.at) === 0x25ff ? t.importAt((rva + 6 + r.i32At(f.at + 2)) >>> 0) : undefined;
    // adrp x16, page; ldr x16, [x16, offset]; br x16.
    const [adrp, ldr, br] = [r.u32At(f.at), r.u32At(f.at + 4), r.u32At(f.at + 8)];
    if (f.room < 12 || (adrp & 0x9f00001f) >>> 0 !== 0x90000010 || (ldr & 0xffc003ff) >>> 0 !== 0xf9400210 || br !== 0xd61f0200) return undefined;
    const page = (((((adrp >>> 5) & 0x7ffff) << 2) | ((adrp >>> 29) & 3)) << 11) >> 11;
    return t.importAt(((rva & ~0xfff) + page * 0x1000 + ((ldr >>> 10) & 0xfff) * 8) >>> 0);
}

/** A handler's address and, for those known here, its data. Returns whether the data's length is known. */
function handler(t: ExceptionTable, r: FieldReader, end: number, info: Info): void {
    const rva = r.u32At(r.at);
    const name = handlerName(t, rva);
    r.u32('Exception handler at', 'ExceptionHandler', {
        note: `Where the function Windows calls for an exception here is, ${ADDRESS}. ${(name && HANDLERS[name]) ?? 'What data it reads, which follows, only it knows.'}`,
        show: (v) => `${rvaText(v)}${name ? `, ${name}` : ''}`,
        hex: true,
    });
    if (!t.fileOf(rva)) info.problems.push(['unwind handler', `An exception handler is said to be at ${rvaText(rva)}, which isn’t in the file.`]);
    const tables = r.at + 4 <= end ? r.u32At(r.at) : 0;
    const start = tables ? t.fileOf(tables) : null;
    // Most programs' C++ handler is one of their own, linked in with no name: often one that checks the stack first, then
    // goes on to __CxxFrameHandler3. The tables of that say what they are, whoever reads them.
    const marked = !!start && start.room >= 28 && isFuncInfo(r.u32At(start.at));
    const four = name === '__CxxFrameHandler4';
    if (four || name === '__CxxFrameHandler3' || name === '__CxxFrameHandler' || (!name && marked)) {
        if (r.at + 4 > end) return;
        info.cxx = { form: four ? 4 : 3, rva: tables };
        r.u32('C++ exception tables at', four ? 'FuncInfo4' : 'FuncInfo', {
            note: `Where the tables of this function’s try blocks, catches and destructors start, ${ADDRESS}.${name ? '' : ' Known by the number they start with, as this handler has no name.'}`,
            show: rvaText,
            hex: true,
        });
        info.open = !name;
        return;
    }
    info.open = name !== '__C_specific_handler';
    if (info.open || r.at + 4 > end) return;
    const claimed = r.u32At(r.at);
    const count = Math.min(claimed, Math.floor((end - r.at - 4) / 16));
    if (count < claimed) {
        info.problems.push(['unwind scopes', `A table of __try blocks is said to have ${n(claimed)}, but only ${n(count)} fit before the end of its section.`]);
        info.open = true;
        return;
    }
    r.group(
        '__try blocks',
        'SCOPE_TABLE',
        () => {
            r.u32('Count', 'Count', { note: 'How many blocks there are. Those inside others come first.' });
            for (let i = 0; i < count; i++)
                r.group(
                    `Block ${i + 1}`,
                    'ScopeRecord',
                    () => {
                        const [from, to, filter, target] = [0, 4, 8, 12].map((k) => r.u32At(r.at + k));
                        r.u32('Starts at', 'BeginAddress', { note: `Where the code inside __try starts, ${ADDRESS}.`, show: rvaText, hex: true });
                        r.u32('Ends at', 'EndAddress', { note: 'Where it ends: the first byte after it.', show: rvaText, hex: true });
                        r.u32(target ? 'Filter at' : '__finally at', 'HandlerAddress', {
                            note: target
                                ? 'The function that decides whether __except takes the exception: what’s in its parentheses. A 1 here takes every exception, with no function to ask.'
                                : 'The function made from the __finally block, which runs however the block is left.',
                            show: (v) => (target && v === 1 ? 'None: it takes every exception' : rvaText(v)),
                            hex: true,
                        });
                        r.u32('Continues at', 'JumpTarget', {
                            note: 'Where the __except block’s own code is. 0 says it’s a __finally.',
                            show: (v) => (v ? rvaText(v) : 'Nowhere: it’s a __finally'),
                            hex: true,
                        });
                        return `${target ? '__except' : '__finally'}, ${rvaText(from)} to ${hex(to)}${target && filter === 1 ? ', every exception' : ''}`;
                    },
                    'A stretch of code in a __try, and what to do about an exception in it.'
                );
            return plural(count, 'block');
        },
        'The parts of the function inside __try, for the handler to look the exception’s address up in.'
    );
}

const X64_SLOTS = [1, 2, 1, 1, 2, 3, 2, 3, 2, 3, 1];

/** An UNWIND_INFO, x64's: a 4-byte header, the codes (2 bytes each, padded to an even number), then a handler or the entry it goes on in. */
function x64Info(t: ExceptionTable, at: number, room: number): Info {
    const first = t.data[at] ?? 0;
    const version = first & 7;
    const flags = first >>> 3;
    const count = t.data[at + 2] ?? 0;
    const frame = t.data[at + 3] ?? 0;
    const info: Info = { at, length: Math.min(4, room), says: '', open: false, problems: [], parts: () => read(false).fields };
    const known = version === 1 || version === 2;
    const effect = new Effect();
    const end = at + room;
    const chained = !!(flags & 4);
    // BoringSSL's assembly (in Chrome's chrome_elf.dll) leaves the unused slot out, so the next record starts there, 2 bytes
    // off its boundary. With nothing after the codes, Windows never looks.
    const slotAt = at + 4 + count * 2;
    const padded = !!(count & 1) && (!!(flags & 7) || (!t.data[slotAt] && !t.data[slotAt + 1]));

    const read = (quiet: boolean): FieldReader => {
        const r = new FieldReader(t.data, at, 0, quiet);
        r.bits(
            'Version and flags',
            undefined,
            1,
            [
                [0, 3, 'Version', 'Version', 'The layout of this record: 1, or 2, which also says where the function’s ends are.'],
                [3, 1, 'Exception handler', 'UNW_FLAG_EHANDLER', 'It has a handler to ask whether it takes an exception (a __except or a catch).'],
                [4, 1, 'Termination handler', 'UNW_FLAG_UHANDLER', 'It has a handler to call when the function is left because of an exception (a __finally, or destructors).'],
                [5, 1, 'Goes on in another', 'UNW_FLAG_CHAININFO', 'It covers only part of a function: the record at the end has the rest of what to undo.'],
            ],
            'Which layout this record has, and what follows its codes.',
            () => [`Version ${version}`, ...(flags & 1 ? ['exception handler'] : []), ...(flags & 2 ? ['termination handler'] : []), ...(chained ? ['goes on in another'] : [])].join(', ')
        );
        r.u8('Prolog size', 'SizeOfProlog', { note: 'How long the function’s start is: the instructions that save registers and make room on the stack.', show: (v) => bytes(v) });
        r.u8('Unwind code slots', 'CountOfCodes', { note: 'How many 2-byte slots the codes take. Some codes take 2 or 3.' });
        r.bits(
            'Frame pointer',
            undefined,
            1,
            [
                [0, 4, 'Register', 'FrameRegister', 'The register that keeps the frame’s place while RSP moves. 0 is none.', (v) => (v ? REGISTERS[v] : 'None')],
                [4, 4, 'Offset', 'FrameOffset', 'How far above RSP it points, in steps of 16 bytes.', (v) => bytes(v * 16)],
            ],
            'The register the function finds its variables by, if it isn’t RSP.',
            (v) => (v & 15 ? `${REGISTERS[v & 15]} = RSP + ${(v >>> 4) * 16}` : 'None')
        );
        if (!known) return r;
        const codesEnd = Math.min(end, r.at + count * 2);
        if (count)
            r.group(
                'Unwind codes',
                'UnwindCode',
                () => {
                    let epilogs = 0;
                    let codes = 0;
                    while (r.at + 2 <= codesEnd) {
                        const op = r.u8At(r.at + 1) & 15;
                        const extra = r.u8At(r.at + 1) >>> 4;
                        const epilog = op === 6 && version === 2;
                        const slots = epilog ? 1 : op === 1 && extra === 1 ? 3 : X64_SLOTS[op];
                        if (!slots || r.at + slots * 2 > codesEnd || (op === 1 && extra > 1)) {
                            if (quiet)
                                info.problems.push(
                                    slots ? ['unwind cut', 'An unwind code runs past the end of its list.'] : ['unwind code', `There’s an unwind code ${op}, which the spec doesn’t have.`]
                                );
                            r.bytes('Not read', undefined, codesEnd - r.at, 'An unwind code the spec doesn’t have, or one cut short: how long it is isn’t known, so neither is what follows.');
                            break;
                        }
                        codes++;
                        if (epilog) x64Epilog(r, epilogs++ === 0);
                        else x64Code(r, op, extra, slots, frame, quiet ? effect : null, info);
                    }
                    return plural(codes, 'code');
                },
                'What the function’s start did, last step first: the order to undo it in.'
            );
        r.at = Math.min(end, at + 4 + count * 2);
        if (padded) r.bytes('Padding', undefined, Math.min(2, end - r.at), 'An unused slot, so that what follows starts on a 4-byte boundary.');
        if (chained) {
            if (r.at + 12 > end) return r;
            info.next = r.u32At(r.at + 8);
            r.group(
                'Goes on in',
                'RUNTIME_FUNCTION',
                () => {
                    const from = r.u32At(r.at);
                    runtimeFunction(r);
                    return rvaText(from);
                },
                'The part of the function this one belongs to, as the exception table has it. After undoing this record, Windows goes on with that part’s.'
            );
        } else if (flags & 3) {
            if (r.at + 4 <= end) handler(t, r, end, info);
        }
        return r;
    };
    if (room < 4) {
        info.problems.push(['unwind short', `Unwind information at ${n(at)} is cut short by the end of its section.`]);
        info.parts = () => [];
        info.says = 'Cut short';
        return info;
    }
    info.length = read(true).at - at;
    const needs = known ? 4 + (count + (padded ? 1 : 0)) * 2 + (chained ? 12 : flags & 3 ? 4 : 0) : 4;
    if (needs > room) info.problems.push(['unwind short', `Unwind information at ${n(at)} is cut short by the end of its section.`]);
    if (!known && version !== 3) info.problems.push(['unwind version', `Unwind information at ${n(at)} says it’s version ${version}; there are only 1 to 3.`]);
    if (known && chained && flags & 3) info.problems.push(['unwind flags', `Unwind information at ${n(at)} says it has a handler and goes on in another record; the spec allows only one of them.`]);
    if (chained && known) effect.also.push('goes on in another record');
    else if (flags & 3 && known && !info.cxx) effect.also.push('has a handler');
    info.says = known ? effect.toString() : `Version ${version}, not read here`;
    return info;
}

/** Version 2's codes for the function's ends, which come first. */
function x64Epilog(r: FieldReader, first: boolean): void {
    const low = r.u8At(r.at);
    const high = r.u8At(r.at + 1) >>> 4;
    const far = low | (high << 8);
    r.group(
        first ? 'Epilog size' : 'Epilog',
        'UWOP_EPILOG',
        () => {
            r.u8(first ? 'Size' : 'Distance, low 8 bits', 'CodeOffset', {
                note: first ? 'How long each of the function’s ends is.' : 'The low half of how far before the function’s end this one starts.',
            });
            r.bits(
                'Operation',
                undefined,
                1,
                [
                    [0, 4, 'Operation', 'UnwindOp', 'Which kind of code this is.', () => 'Epilog'],
                    first
                        ? [4, 4, 'One at the very end', 'OpInfo', 'Whether the function’s last bytes are one of its ends. Its place then needs no code of its own.', (v) => (v & 1 ? 'Yes' : 'No')]
                        : [4, 4, 'Distance, high 4 bits', 'OpInfo', 'The high part of the distance.'],
                ],
                'The kind of code, in the low 4 bits, and a value for it in the high 4.',
                () => 'Epilog'
            );
            return first ? `${bytes(low)}${high & 1 ? ', one at the function’s end' : ''}` : far ? `Starts ${bytes(far)} before the function’s end` : 'None: an unused slot';
        },
        first
            ? 'The size of the function’s ends (epilogs), which undo its start before it returns. Windows needs to know when it’s inside one: part of the work is then already undone.'
            : 'One place the function ends at.'
    );
}

/** One code: what one instruction of the function's start did. */
function x64Code(r: FieldReader, op: number, extra: number, slots: number, frame: number, effect: Effect | null, info: Info): void {
    const slot = r.u16At(r.at + 2);
    const long = slots === 3 ? r.u32At(r.at + 2) : 0;
    const reg = REGISTERS[extra];
    const xmm = `XMM${extra}`;
    let name: string;
    let term: string;
    let value: string;
    let note: string;
    let extraName = 'Register';
    let extraWords = (_v: number): string => reg;
    let scale = 8;
    const saved = (what: string, where: number) => {
        value = `${what}, ${bytes(where)} up the stack`;
        effect?.saved.unshift(what);
    };
    value = '';
    switch (op) {
        case 0:
            [name, term, value, note] = ['Push register', 'UWOP_PUSH_NONVOL', reg, 'Pushed a register the caller expects back unchanged. To undo it, Windows pops it: 8 bytes of stack.'];
            effect?.saved.unshift(reg);
            break;
        case 1:
        case 2: {
            const size = op === 2 ? extra * 8 + 8 : slots === 3 ? long : slot * 8;
            [name, term, value] = ['Take stack', op === 2 ? 'UWOP_ALLOC_SMALL' : 'UWOP_ALLOC_LARGE', bytes(size)];
            note = 'Moved RSP down to make room for variables. To undo it, Windows adds the same to RSP.';
            extraName = op === 2 ? 'Size, in 8 bytes, less 1' : 'Size takes';
            extraWords = op === 2 ? (v) => n(v) : (v) => (v ? 'Two slots, in bytes' : 'One slot, in units of 8 bytes');
            if (effect) effect.stack += size;
            break;
        }
        case 3:
            [name, term, value] = ['Set frame pointer', 'UWOP_SET_FPREG', `${REGISTERS[frame & 15]} = RSP + ${(frame >>> 4) * 16}`];
            note = 'Pointed the frame pointer into the stack. Windows finds RSP again from it, however far RSP has moved since.';
            extraName = 'Unused';
            extraWords = (v) => n(v);
            effect?.also.push(`frame pointer in ${REGISTERS[frame & 15]}`);
            if (!(frame & 15)) info.problems.push(['unwind frame', `Unwind information at ${n(info.at)} sets a frame pointer, but its header says there’s none.`]);
            break;
        case 4:
        case 5:
            [name, term, note] = ['Save register', op === 4 ? 'UWOP_SAVE_NONVOL' : 'UWOP_SAVE_NONVOL_FAR', 'Stored a register the caller expects back unchanged in room already taken on the stack.'];
            saved(reg, op === 4 ? slot * 8 : long);
            break;
        case 8:
        case 9:
            [name, term, note] = [
                'Save XMM register',
                op === 8 ? 'UWOP_SAVE_XMM128' : 'UWOP_SAVE_XMM128_FAR',
                'Stored all 128 bits of a register for decimal numbers, which the caller expects back unchanged.',
            ];
            scale = 16;
            extraWords = () => xmm;
            saved(xmm, op === 8 ? slot * 16 : long);
            break;
        case 10:
            [name, term, value] = ['Machine frame', 'UWOP_PUSH_MACHFRAME', extra ? 'With an error code' : 'No error code'];
            note = 'The processor itself pushed where it was, for an interrupt or an exception: the stack, the flags and the address to go back to.';
            extraName = 'Error code';
            extraWords = (v) => (v ? 'Yes' : 'No');
            effect?.also.push('starts from an interrupt');
            break;
        default:
            // Before version 1 was settled, saves of half an XMM register; since, reserved.
            [name, term, value, note] = ['Reserved code', op === 6 ? 'UWOP_EPILOG' : 'UWOP_SPARE_CODE', `Code ${op}`, 'Has no meaning in this version.'];
            extraName = 'Value';
            extraWords = (v) => n(v);
            if (effect) info.problems.push(['unwind code', `There’s an unwind code ${op}, which version 1 of the spec doesn’t have.`]);
    }
    r.group(
        name,
        term,
        () => {
            r.u8('Done by', 'CodeOffset', {
                note: 'How far into the function this has been done. Stopped before that, there’s nothing of it to undo yet.',
                show: (v) => `${bytes(v)} in`,
            });
            r.bits(
                'Operation',
                undefined,
                1,
                [
                    [0, 4, 'Operation', 'UnwindOp', 'Which kind of step this is.', () => name],
                    [
                        4,
                        4,
                        extraName,
                        'OpInfo',
                        op === 0 || op === 4 || op === 5 ? 'Which register, by the processor’s number for it.' : 'A value for the step: what it means depends on the kind.',
                        extraWords,
                    ],
                ],
                'The kind of step, in the low 4 bits, and a value for it in the high 4.',
                () => name
            );
            if (slots === 2)
                r.u16(op === 1 ? 'Size' : 'Where', 'FrameOffset', {
                    note: `${op === 1 ? 'How much, ' : 'How far above the bottom of the stack’s fixed part, '}in units of ${scale} bytes.`,
                    show: (v) => bytes(v * scale),
                });
            if (slots === 3)
                r.u32(op === 1 ? 'Size' : 'Where', 'FrameOffset', { note: op === 1 ? 'How much, in bytes.' : 'How far above the bottom of the stack’s fixed part, in bytes.', show: (v) => bytes(v) });
            return value;
        },
        note
    );
}

/** The three addresses of an entry for x64. */
function runtimeFunction(r: FieldReader): void {
    r.u32('Starts at', 'BeginAddress', { note: `Where the function, or this part of it, starts, ${ADDRESS}.`, show: rvaText, hex: true });
    r.u32('Ends at', 'EndAddress', { note: 'Where it ends: the first byte after it.', show: rvaText, hex: true });
    r.u32('Unwind information at', 'UnwindInfoAddress', {
        note: 'Where what to undo is, as an RVA. An odd one points to another entry to use instead of this.',
        show: (v) => (v & 1 ? `As the entry at ${rvaText(v - 1)}` : rvaText(v)),
        hex: true,
    });
}

/** An ARM64 unwind code: how many bytes, its name, what it says, and what it is in the spec. */
interface ArmCode {
    size: number;
    name: string;
    value: string;
    term?: string;
    note: string;
    saved?: string[];
    stack?: number;
    /** The last register it saved of a pair, for save_next to go on from. */
    pair?: [kind: string, last: number];
    unknown?: boolean;
}

const armReg = (kind: string, i: number) => (kind === 'X' && i === 29 ? 'X29 (the frame pointer)' : kind === 'X' && i === 30 ? 'LR (the return address)' : `${kind}${i}`);
const SAVE_NOTE = 'One instruction, storing what the caller expects back unchanged. To undo it, Windows loads it again.';
const TAKE_NOTE = 'One instruction, moving SP down to make room. To undo it, Windows adds the same to SP.';
const CUSTOM: Record<number, [string, string]> = {
    0xe8: ['A trap frame', 'MSFT_OP_TRAP_FRAME'],
    0xe9: ['A machine frame', 'MSFT_OP_MACHINE_FRAME'],
    0xea: ['A whole context', 'MSFT_OP_CONTEXT'],
    0xeb: ['A whole x64 context', 'MSFT_OP_EC_CONTEXT'],
    0xec: ['A call already unwound', 'MSFT_OP_CLEAR_UNWOUND_TO_CALL'],
};

function armCode(d: Uint8Array, p: number, pair: [string, number] | undefined): ArmCode {
    const a = d[p] ?? 0;
    const v = (a << 8) | (d[p + 1] ?? 0);
    const take = (term: string, size: number, stack: number): ArmCode => ({ size, name: 'Take stack', value: bytes(stack), term, note: TAKE_NOTE, stack });
    const save = (term: string, size: number, kind: string, regs: number[], where: number, pre: boolean): ArmCode => {
        const what = listOf(regs.map((i) => armReg(kind, i)));
        return {
            size,
            name: regs.length > 1 ? 'Save registers' : 'Save register',
            value: `${what}, ${pre ? `taking ${bytes(where)} of stack for ${regs.length > 1 ? 'them' : 'it'}` : `${bytes(where)} up the stack`}`,
            term,
            note: pre ? `${SAVE_NOTE} The same instruction moved SP down first.` : SAVE_NOTE,
            saved: regs.map((i) => (kind === 'X' && i === 30 ? 'LR' : `${kind}${i}`)),
            stack: pre ? where : 0,
            pair: regs.length > 1 ? [kind, regs[1]] : undefined,
        };
    };
    const [x4, z6] = [(v >>> 6) & 15, v & 63];
    const x3 = x4 & 7;
    if (a < 0x20) return take('alloc_s', 1, (a & 31) * 16);
    if (a < 0x40) return save('save_r19r20_x', 1, 'X', [19, 20], (a & 31) * 8, true);
    if (a < 0x80) return save('save_fplr', 1, 'X', [29, 30], (a & 63) * 8, false);
    if (a < 0xc0) return save('save_fplr_x', 1, 'X', [29, 30], ((a & 63) + 1) * 8, true);
    if (a < 0xc8) return take('alloc_m', 2, (v & 0x7ff) * 16);
    if (a < 0xcc) return save('save_regp', 2, 'X', [19 + x4, 20 + x4], z6 * 8, false);
    if (a < 0xd0) return save('save_regp_x', 2, 'X', [19 + x4, 20 + x4], (z6 + 1) * 8, true);
    if (a < 0xd4) return save('save_reg', 2, 'X', [19 + x4], z6 * 8, false);
    if (a < 0xd6) return save('save_reg_x', 2, 'X', [19 + ((v >>> 5) & 15)], ((v & 31) + 1) * 8, true);
    if (a < 0xd8) return save('save_lrpair', 2, 'X', [19 + 2 * x3, 30], z6 * 8, false);
    if (a < 0xda) return save('save_fregp', 2, 'D', [8 + x3, 9 + x3], z6 * 8, false);
    if (a < 0xdc) return save('save_fregp_x', 2, 'D', [8 + x3, 9 + x3], (z6 + 1) * 8, true);
    if (a < 0xde) return save('save_freg', 2, 'D', [8 + x3], z6 * 8, false);
    if (a === 0xde) return save('save_freg_x', 2, 'D', [8 + ((v >>> 5) & 7)], ((v & 31) + 1) * 8, true);
    if (a === 0xdf) return { size: 2, name: 'Take stack', value: `${n(v & 255)} × the SVE vector length`, term: 'alloc_z', note: `${TAKE_NOTE} How long a vector is depends on the processor.` };
    if (a === 0xe0) return take('alloc_l', 4, (((d[p + 1] ?? 0) << 16) | ((d[p + 2] ?? 0) << 8) | (d[p + 3] ?? 0)) * 16);
    if (a === 0xe1)
        return { size: 1, name: 'Set frame pointer', value: 'X29 = SP', term: 'set_fp', note: 'Pointed X29 at the stack as it was then. To undo what came before, Windows takes SP back from it.' };
    if (a === 0xe2)
        return {
            size: 2,
            name: 'Set frame pointer',
            value: `X29 = SP + ${n((v & 255) * 8)}`,
            term: 'add_fp',
            note: 'Pointed X29 into the stack. To undo what came before, Windows takes SP back from it.',
        };
    if (a === 0xe3)
        return {
            size: 1,
            name: 'Nothing to undo',
            value: 'One instruction',
            term: 'nop',
            note: 'An instruction with no effect to undo, counted so that the codes match the instructions one for one.',
        };
    if (a === 0xe4) return { size: 1, name: 'End', value: 'Everything is undone', term: 'end', note: 'The end of these codes. At the end of a function, it stands for the return.' };
    if (a === 0xe5)
        return {
            size: 1,
            name: 'End of this part',
            value: 'The rest was done by another part',
            term: 'end_c',
            note: 'The codes after it are for what the main part of the function did before this part was reached.',
        };
    if (a === 0xe6) {
        if (!pair) return { size: 1, name: 'Save the next pair', value: 'No pair before it', term: 'save_next', note: 'Goes on from the code after it: the two registers that follow that pair.' };
        const [kind, last] = pair;
        return {
            size: 1,
            name: 'Save the next pair',
            value: `${kind}${last + 1} and ${kind}${last + 2}`,
            term: 'save_next',
            note: SAVE_NOTE,
            saved: [`${kind}${last + 1}`, `${kind}${last + 2}`],
            pair: [kind, last + 2],
        };
    }
    if (a === 0xe7) {
        const b1 = d[p + 1] ?? 0;
        const b2 = d[p + 2] ?? 0;
        const kind = b2 >>> 6;
        if (b1 < 0x80 && kind < 3) {
            const two = !!(b1 & 0x40);
            const pre = !!(b1 & 0x20);
            const letter = 'XDQ'[kind];
            const i = b1 & 31;
            // Microsoft's page has the size as o × 16 when it moves SP too. The code of real programs takes one more (stp q6, q7,
            // [sp, #-176]! for an o of 10 in NVIDIA's nvofapi64.dll), as the other codes that move SP do.
            return save(['save_any_xreg', 'save_any_dreg', 'save_any_qreg'][kind], 3, letter, two ? [i, i + 1] : [i], ((b2 & 63) + (pre ? 1 : 0)) * (pre || two || kind === 2 ? 16 : 8), pre);
        }
        if (b1 < 0x80) {
            const o = ((b1 >>> 5) << 6) | (b2 & 63);
            const i = b1 & 15;
            if (!(b1 & 16)) return { size: 3, name: 'Save register', value: `Z${i + 8}, ${n(o)} vector lengths up the stack`, term: 'save_zreg', note: SAVE_NOTE, saved: [`Z${i + 8}`] };
            if (!i)
                return {
                    size: 3,
                    name: 'Save the vector length',
                    value: `${bytes(o * 8)} up the stack`,
                    term: 'save_vg_sm',
                    note: 'Stored how long vectors were, and whether the processor was in its streaming mode.',
                };
            if (i > 3) return { size: 3, name: 'Save register', value: `P${i}, ${n(o)} eighths of a vector length up the stack`, term: 'save_preg', note: SAVE_NOTE, saved: [`P${i}`] };
        }
    }
    if (CUSTOM[a]) return { size: 1, name: 'Special frame', value: CUSTOM[a][0], term: CUSTOM[a][1], note: 'A stack laid out by Windows’ own assembly code, not by a function’s start.' };
    if (a === 0xfc)
        return {
            size: 1,
            name: 'Sign the return address',
            value: 'With pacibsp',
            term: 'pac_sign_lr',
            note: 'Signed the return address, so that one overwritten on the stack is noticed. To undo it, Windows checks and removes the signature.',
        };
    const size = a === 0xe7 ? 3 : a >= 0xf8 && a <= 0xfb ? a - 0xf6 : 1;
    return { size, name: 'Reserved code', value: `0x${hex(a, 2)}`, note: 'A code the spec keeps for later.', unknown: true };
}

/** An ARM64 record: a header of 1 or 2 words, where the function's ends are, the codes, then a handler. */
function arm64Info(t: ExceptionTable, at: number, room: number): Info {
    const u32 = (p: number) => new FieldReader(t.data, 0).u32At(p);
    const end = at + room;
    const head = u32(at);
    const long = head >>> 22 === 0;
    const headSize = long ? 8 : 4;
    const covers = (head & 0x3ffff) * 4;
    const version = (head >>> 18) & 3;
    const hasHandler = !!(head & 0x100000);
    const packed = !!(head & 0x200000);
    const epilogs = long ? u32(at + 4) & 0xffff : (head >>> 22) & 31;
    const words = long ? (u32(at + 4) >>> 16) & 255 : head >>> 27;
    const scopes = packed ? 0 : epilogs;
    const codesAt = at + headSize + scopes * 4;
    const needs = headSize + scopes * 4 + words * 4 + (hasHandler ? 4 : 0);
    const info: Info = { at, length: Math.min(needs, room), says: '', covers, open: false, problems: [], parts: () => read(false).fields };
    if (room < headSize || needs > room || version) {
        info.problems.push(
            version && room >= 4
                ? ['unwind version', `Unwind information at ${n(at)} says it’s version ${version}; the spec has only 0.`]
                : ['unwind short', `Unwind information at ${n(at)} is cut short by the end of its section.`]
        );
        info.length = Math.min(4, room);
        info.says = version ? `Version ${version}, not read here` : 'Cut short';
        info.parts = () => [];
        return info;
    }
    const effect = new Effect();
    const read = (quiet: boolean): FieldReader => {
        const r = new FieldReader(t.data, at, 0, quiet);
        r.bits(
            'Header',
            undefined,
            4,
            [
                [0, 18, 'Function size', 'Function Length', 'How long the function is, in instructions of 4 bytes.', (v) => bytes(v * 4)],
                [18, 2, 'Version', 'Vers', 'The layout of this record. The spec has only 0.'],
                [20, 1, 'Has a handler', 'X', 'Whether an exception handler’s address follows the codes.'],
                [21, 1, 'One epilog, said here', 'E', 'Whether the function has a single end, at its very end, whose codes the next number points to.'],
                [
                    22,
                    5,
                    packed ? 'Its codes start at' : 'Epilogs',
                    'Epilog Count',
                    packed ? 'Which byte of the codes undoes the function’s end.' : 'How many ends the function has, each with an entry below.',
                    (v) => (packed ? `Byte ${v}` : n(v)),
                ],
                [27, 5, 'Code words', 'Code Words', 'How many 4-byte words the codes take. 0, with 0 epilogs, says a second word has the counts.'],
            ],
            'How long the function is, and what follows.',
            () => `${bytes(covers)} of code${long ? ', its counts in the next word' : `, ${plural(words, 'word')} of codes`}`
        );
        if (long)
            r.bits(
                'More of the header',
                undefined,
                4,
                [
                    [0, 16, 'Epilogs', 'Extended Epilog Count', 'How many ends the function has.'],
                    [16, 8, 'Code words', 'Extended Code Words', 'How many 4-byte words the codes take.'],
                ],
                'The counts, when they’re too big for the first word.',
                () => `${plural(epilogs, 'epilog')}, ${plural(words, 'word')} of codes`
            );
        const starts: number[] = packed ? [epilogs] : [];
        if (scopes)
            r.group(
                'Epilogs',
                undefined,
                () => {
                    for (let i = 0; i < scopes; i++) {
                        const v = r.u32At(r.at);
                        starts.push(v >>> 22);
                        r.bits(
                            `Epilog ${i + 1}`,
                            undefined,
                            4,
                            [
                                [0, 18, 'Starts', 'Epilog Start Offset', 'How far into the function, in instructions of 4 bytes.', (x) => `${bytes(x * 4)} in`],
                                [18, 4, 'Reserved', 'Res', 'Should be 0.'],
                                [22, 10, 'Its codes start at', 'Epilog Start Index', 'Which byte of the codes it starts from.', (x) => `Byte ${x}`],
                            ],
                            'One place the function undoes its start and returns.',
                            () => `Starts ${bytes((v & 0x3ffff) * 4)} in, codes from byte ${v >>> 22}`
                        );
                    }
                    return plural(scopes, 'epilog');
                },
                'Where the function’s ends are. Stopped inside one, part of the work is already undone.'
            );
        const last = starts.reduce((m, s) => Math.max(m, s), 0);
        const codesEnd = codesAt + words * 4;
        if (quiet && starts.length && last >= words * 4 && words)
            info.problems.push(['unwind epilog', `Unwind information at ${n(at)} has an epilog whose codes start at byte ${last}, past the end of them.`]);
        if (words)
            r.group(
                'Unwind codes',
                undefined,
                () => {
                    let count = 0;
                    let main = true;
                    while (r.at < codesEnd) {
                        const code = armCode(t.data, r.at, armPair(t.data, r.at, codesEnd));
                        if (r.at + code.size > codesEnd || code.unknown) {
                            if (quiet)
                                info.problems.push(
                                    code.unknown
                                        ? ['unwind code', `There’s an unwind code ${code.value}, which the spec keeps for later.`]
                                        : ['unwind cut', 'An unwind code runs past the end of its list.']
                                );
                            r.bytes('Not read', undefined, codesEnd - r.at, 'An unwind code the spec keeps for later, or one cut short.');
                            break;
                        }
                        if (main && quiet) {
                            if (code.saved) effect.saved.unshift(...code.saved);
                            effect.stack += code.stack ?? 0;
                        }
                        count++;
                        if (!quiet) {
                            const raw = Array.from(t.data.subarray(r.at, r.at + code.size), (x) => hex(x, 2)).join(' ');
                            r.push(field(code.name, r.at, code.size, code.value, code.note, code.term, raw));
                        }
                        r.at += code.size;
                        if (code.term === 'end') {
                            main = false;
                            // What's left of the last word is anything at all.
                            if (codesEnd - r.at < 4 && last < r.at - codesAt) {
                                r.bytes('Padding', undefined, codesEnd - r.at, 'Fills the last word. Nothing reads it.');
                                break;
                            }
                        }
                    }
                    return plural(count, 'code');
                },
                'One code for each instruction of the function’s start, last first: the order to undo them in. Ends that differ from the start have codes of their own after it.'
            );
        r.at = codesEnd;
        if (hasHandler) handler(t, r, end, info);
        return r;
    };
    info.length = read(true).at - at;
    if (hasHandler && !info.cxx) effect.also.push('has a handler');
    info.says = effect.toString();
    return info;
}

/** save_next's registers follow those of the pair in the codes after it (which was saved before it). */
function armPair(d: Uint8Array, p: number, end: number): [string, number] | undefined {
    if (d[p] !== 0xe6) return undefined;
    let q = p;
    while (q < end && d[q] === 0xe6) q++;
    const base = q < end ? armCode(d, q, undefined).pair : undefined;
    return base && [base[0], base[1] + (q - p - 1) * 2];
}

/** ARM64's unwind information when it fits in the entry itself. */
function packedWord(r: FieldReader, v: number): string {
    const ints = (v >>> 16) & 15;
    const floats = (v >>> 13) & 7;
    const chain = (v >>> 21) & 3;
    const range = (kind: string, from: number, count: number) =>
        count === 1 ? [`${kind}${from}`] : count === 2 ? [`${kind}${from}`, `${kind}${from + 1}`] : [`${kind}${from} to ${kind}${from + count - 1}`];
    const effect = new Effect();
    if (ints) effect.saved.push(...range('X', 19, ints));
    if (floats) effect.saved.push(...range('D', 8, floats + 1));
    if (chain > 1) effect.saved.push('X29');
    if (chain) effect.saved.push('LR');
    effect.stack = (v >>> 23) * 16;
    if (chain === 2) effect.also.push('signs its return address');
    const whole = (v & 3) === 1;
    r.bits(
        'Packed unwind information',
        'Packed Unwind Data',
        4,
        [
            [0, 2, 'Kind', 'Flag', 'What this word is.', (x) => (x === 1 ? 'Packed, with a start and an end of its own' : 'Packed, a part with no start or end of its own')],
            [2, 11, 'Function size', 'Function Length', 'How long the function is, in instructions of 4 bytes.', (x) => bytes(x * 4)],
            [13, 3, 'Floating-point registers saved', 'RegF', 'How many of D8 to D15, less 1. 0 is none.', (x) => (x ? listOf(range('D', 8, x + 1)) : 'None')],
            [16, 4, 'Registers saved', 'RegI', 'How many of X19 to X28.', (x) => (x ? listOf(range('X', 19, x)) : 'None')],
            [20, 1, 'Stores its parameters', 'H', 'Whether it first stores X0 to X7, which its parameters come in, on the stack.'],
            [
                21,
                2,
                'Return address',
                'CR',
                'Whether the return address is saved, and whether with the caller’s frame pointer, making a chain of frames to follow.',
                { 0: 'Not saved', 1: 'Saved', 2: 'Signed, and saved with the frame pointer', 3: 'Saved with the frame pointer' },
            ],
            [23, 9, 'Stack taken', 'Frame Size', 'How much, in units of 16 bytes.', (x) => bytes(x * 16)],
        ],
        'All there is to say about a function that starts and ends in the usual way: no record elsewhere is needed.',
        () => effect.toString()
    );
    return `${bytes(((v >>> 2) & 0x7ff) * 4)}; ${effect}${whole ? '' : ' (done by another part)'}`;
}

/** The exception table as a field, and the unwind information it points to, in as few fields as lie together. */
export function exceptionTable(t: ExceptionTable): { table: Field; infos: Field[] } {
    const { data, at, length, machine } = t;
    const r = new FieldReader(data, at);
    const u32 = (p: number) => r.u32At(p);
    const x64 = machine === X64;
    const arm64 = ARM64.has(machine);
    const size = x64 ? 12 : arm64 || machine === ARM32 ? 8 : 0;
    const note = 'How to undo each function’s work on the stack, so that Windows can go back through the functions that called it: for an exception, or for a debugger. Sorted by where they start.';
    if (!size) return { table: field('Exception table', at, length, bytesLabel(length), `${note} This processor’s entries aren’t read here.`, '.pdata'), infos: [] };

    const count = Math.floor(length / size);
    // Each record once, however many functions share it, with the first of them. Honest ones don't overlap, so together
    // they can't be longer than the file: past that, no more are read.
    const infos = new Map<number, { info: Info; first: number; users: number }>();
    let room = data.length;
    const cxx = new CxxTables({ data, fileOf: t.fileOf, problem: t.problem, left: data.length });
    const infoAt = (rva: number, user: number, end: number): Info | null => {
        for (let next: number | undefined = rva, top: Info | null = null; ;) {
            const seen = infos.get(next);
            if (seen) {
                if (!top) seen.users++;
                return top ?? seen.info;
            }
            const f = t.fileOf(next);
            if (!f) {
                t.problem('unwind missing', `The unwind information of the function at ${rvaText(user)} is said to be at ${rvaText(next)}, which isn’t in the file.`);
                return top;
            }
            if (room <= 0) {
                t.problem('unwind overlap', 'The unwind information of its functions overlaps: there’s more of it than the file has room for.');
                return top;
            }
            const info: Info = x64 ? x64Info(t, f.at, f.room) : arm64Info(t, f.at, f.room);
            for (const p of info.problems) t.problem(...p);
            if (info.cxx) {
                const says = info.cxx.form === 4 ? cxx.four(info.cxx.rva, user, info.covers ?? Math.max(0, end - user)) : cxx.three(info.cxx.rva, user);
                info.says = [...(info.says === NOTHING ? [] : [info.says]), says].join('; ');
            }
            room -= Math.max(4, info.length);
            infos.set(next, { info, first: user, users: top ? 0 : 1 });
            top ??= info;
            if (info.next === undefined) return top;
            next = info.next;
        }
    };

    const functions = new Listed('The rest of the functions', x64 ? 'RUNTIME_FUNCTION' : undefined, { fields: 12_000, files: 3_000 });
    let before = -1;
    let used = 0;
    for (let i = 0, e = at; i < count; i++, e += size) {
        const start = u32(e);
        const second = u32(e + 4);
        const unwind = x64 ? u32(e + 8) : second;
        if (!start && !second && !unwind) {
            functions.add(field('Unused', e, size, 'Zeros', 'An entry with nothing in it.'), () => []);
            continue;
        }
        used++;
        if (start < before) t.problem('pdata order', `The exception table isn’t sorted by address, as Windows needs to look a function up in it: ${rvaText(start)} comes after ${rvaText(before)}.`);
        before = start;
        const name = t.nameOf(start);
        let value: string;
        let words = '';
        let info: Info | null = null;
        if (x64) {
            // GNU's linker and Microsoft's leave entries for functions with no code (Wine's winedbg.exe, Windows' jscript.dll).
            if (second < start) t.problem('pdata ends', `The function at ${rvaText(start)} is said to end at ${rvaText(second)}, before it starts.`);
            if (!(unwind & 1)) info = infoAt(unwind, start, second);
            value = second > start ? bytes(second - start) : second === start ? 'Empty' : 'Ends before it starts';
            if (info) words = info.says;
            else if (unwind & 1) words = `as the entry at ${rvaText(unwind - 1)}`;
        } else if (arm64) {
            const kind = second & 3;
            if (!kind) {
                info = infoAt(second, start, 0);
                value = info?.covers !== undefined ? bytes(info.covers) : 'No length';
                words = info?.says ?? '';
            } else if (kind === 3) value = `As the entry at ${rvaText(second - 3)}`;
            else value = packedWord(new FieldReader(data, e + 4, 0, true), second);
        } else value = `Unwind data 0x${hex(second)}`;
        const whole = field(
            start ? rvaText(start) : 'Left out',
            e,
            size,
            `${name ? `${name}: ` : ''}${value}${words ? `; ${words}` : ''}`,
            start
                ? `One function, or a part of one: where it is, and how to undo what its start did to the stack.${info ? ` ${info.next === undefined ? 'It' : 'This part'}: ${info.says}.` : ''}`
                : 'A function the linker dropped because nothing used it: its entry stayed, starting at 0, where there’s no code (LLVM’s linker does this).',
            x64 ? 'RUNTIME_FUNCTION' : undefined
        );
        functions.add(whole, () => {
            const f = new FieldReader(data, e);
            if (x64) {
                runtimeFunction(f);
                return f.fields;
            }
            f.u32('Starts at', 'Function Start RVA', { note: `Where the function, or this part of it, starts, ${ADDRESS}.`, show: rvaText, hex: true });
            const kind = second & 3;
            if (!arm64) f.u32('Unwind information', undefined, { note: 'Where what to undo is, or all of it packed into this number. Not read further for 32-bit ARM.', hex: true });
            else if (kind === 1 || kind === 2) packedWord(f, second);
            else
                f.u32(kind ? 'As the entry at' : 'Unwind information at', kind ? 'Flag 3' : 'Exception Information RVA', {
                    note: kind ? 'It’s a jump on the way to a function too far for one: the entry to use is that function’s. The low 2 bits, set, say so.' : 'Where what to undo is, as an RVA.',
                    show: (v) => rvaText(v - (v & 3)),
                    hex: true,
                });
            return f.fields;
        });
    }
    const children = functions.fields;
    if (length % size) {
        t.problem('pdata size', `The exception table is ${bytesLabel(length)}, which isn’t a whole number of its ${size}-byte entries.`);
        children.push(field('Not an entry', at + count * size, length % size, bytesLabel(length % size), 'Too short to be an entry.'));
    }
    const table: Field = { ...field('Exception table', at, length, plural(used, 'function'), note, '.pdata'), children };
    const term = x64 ? 'UNWIND_INFO' : '.xdata';
    const records = [...infos.values()].map(({ info, first, users }): Placed => {
        const name = t.nameOf(first);
        return {
            at: info.at,
            length: info.length,
            kind: 'unwind',
            name: first ? `For ${rvaText(first)}${name ? ` (${name})` : ''}` : 'For a function left out',
            says: info.says,
            note:
                users > 1
                    ? `How to undo the start of ${plural(users, 'function')}, this one first.`
                    : users
                      ? 'How to undo what this function’s start did.'
                      : 'How to undo what a function’s start did: no entry in the table points here, only the records of its other parts.',
            term,
            parts: info.parts,
            open: info.open,
        };
    });
    return {
        table,
        infos: grouped(
            t,
            table,
            [...records, ...cxx.placed].sort((x, y) => x.at - y.at || y.length - x.length)
        ),
    };
}

const GROUPS: Record<Placed['kind'], [string, string]> = {
    unwind: ['Unwind information', 'What the exception table points to: how to undo what a function’s start did to the stack and the registers. Functions that start the same way may share a record.'],
    'c++': ['C++ exception tables', 'What the unwind information’s C++ handlers read: what to destroy when an exception leaves a function, which code each try covers, and what each catch takes.'],
    type: ['C++ types', 'The types the program’s catches take, by name.'],
};

/** The records, in groups of those that lie together: most linkers put them one after another. */
function grouped(t: ExceptionTable, table: Field, infos: Placed[]): Field[] {
    const out: Field[] = [];
    const others = [...t.others, table].sort((x, y) => x.offset - y.offset);
    const rest = 'The rest of the records';
    let kinds = new Set<Placed['kind']>();
    let list = new Listed(rest, undefined, { fields: 25_000, files: 4_000 });
    let from = 0;
    let covered = 0;
    let size = 0;
    let open = false;
    let k = 0;
    /** Where the last of the tables before `next` ends. */
    let taken = 0;
    const flush = () => {
        if (size) {
            const found = [...kinds];
            const [name, note] = [listOf(found.map((k, i) => (i ? GROUPS[k][0].replace(/^U/, 'u') : GROUPS[k][0]))), found.map((k) => GROUPS[k][1]).join(' ')];
            out.push({ ...field(name, from, covered - from, plural(size, 'record'), note, kinds.has('unwind') ? '.xdata' : undefined), children: list.fields });
        }
        kinds = new Set();
        list = new Listed(rest, undefined, list.spare);
        size = 0;
    };
    for (const info of infos) {
        if (info.length <= 0) continue;
        for (; k < others.length && others[k].offset < info.at + info.length; k++) taken = Math.max(taken, others[k].offset + others[k].length);
        if (taken > info.at) continue;
        if (info.at < covered) {
            t.problem('unwind overlap', `${GROUPS[info.kind][0]} at ${n(info.at)} ${info.kind === 'unwind' ? 'starts' : 'start'} inside another record.`);
            continue;
        }
        const gap = info.at - covered;
        const zeros = gap < 16 && t.data.subarray(covered, info.at).every((v) => v === 0);
        if (!size || taken > covered || (gap && !zeros && !(open && gap <= 256))) {
            flush();
            if (out.length >= MOST_GROUPS) break;
            from = info.at;
        } else if (gap)
            list.add(
                zeros
                    ? field('Padding', covered, gap, bytesLabel(gap), 'Zeros, to line up what follows.')
                    : field(
                          'For the handler',
                          covered,
                          gap,
                          bytesLabel(gap),
                          'What the handler above reads starts here. Only the handler knows its layout, and nothing says how long it is: this is all there is before the next record.'
                      ),
                () => []
            );
        size++;
        covered = info.at + info.length;
        open = !!info.open;
        kinds.add(info.kind);
        list.add(field(info.name, info.at, info.length, info.says, info.note, info.term), info.parts);
    }
    flush();
    return out;
}
