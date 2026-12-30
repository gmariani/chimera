import { bytesLabel, field, hex } from '../core/bytes';
import { cutAt, FieldReader, n, plural } from '../core/field-reader';
import type { Field } from '../core/types';
import { rvaText } from './pe-fields';

/**
 * The tables Visual C++ leaves for exceptions in 64-bit programs, which a function's unwind information points to (see
 * pe-unwind.ts): what to destroy when an exception leaves the function, which code each try covers, and what each catch
 * takes. All of it hangs on states: the compiler numbers how far the function has got (which objects exist, which try
 * it's in), and a table says which addresses are in which.
 *
 * There are two forms, both made public by Microsoft in Visual C++'s headers and described in "Making C++ Exception
 * Handling Smaller On x64" (https://devblogs.microsoft.com/cppblog/making-cpp-exception-handling-smaller-x64/):
 *
 * - __CxxFrameHandler3's (ehdata.h), in fields of 4 bytes, starting with 0x19930520 to 22. LLVM's WinException.cpp
 *   writes them too, and says what they hold.
 * - __CxxFrameHandler4's (ehdata4_export.h), from 2019: the same, with most numbers squeezed into 1 to 5 bytes, and no
 *   mark at the start. How its tables are laid out was checked against 102 programs: every catch starts a function,
 *   and all 626,742 addresses are inside theirs.
 */

export interface Mapped {
    data: Uint8Array;
    fileOf: (rva: number) => { at: number; room: number } | null;
    problem: (kind: string, text: string) => void;
    /** Bytes of tables that may still be read: honest ones don't overlap, so all together they fit in the file. */
    left: number;
}

/** A table, found by its address, to be placed among the others. */
export interface Placed {
    at: number;
    length: number;
    kind: 'unwind' | 'c++' | 'type';
    name: string;
    says: string;
    note: string;
    term?: string;
    parts: () => Field[];
    /** It ends with data whose length nothing says. */
    open?: boolean;
}

/** A __CxxFrameHandler3 function's tables start with one of these. */
export const isFuncInfo = (magic: number) => {
    const m = magic & 0x1fffffff;
    return m >= 0x19930520 && m <= 0x19930522;
};

interface State {
    /** How far into the function, or where. */
    at: number;
    state: number;
}
interface Try {
    low: number;
    high: number;
    handlers: number;
    count: number;
}
interface Known {
    data: unknown;
    placed: Placed;
    users: number;
}

const SIMPLE: Record<string, string> = {
    C: 'signed char',
    D: 'char',
    E: 'unsigned char',
    F: 'short',
    G: 'unsigned short',
    H: 'int',
    I: 'unsigned int',
    J: 'long',
    K: 'unsigned long',
    M: 'float',
    N: 'double',
    X: 'void',
    _J: '__int64',
    _K: 'unsigned __int64',
    _N: 'bool',
    _W: 'wchar_t',
};

/** A type's name as C++ writes it, from Visual C++'s own (".?AVexception@std@@"); as it is when it's too involved (templates). */
export function typeName(mangled: string): string {
    if (mangled === 'rust_panic') return 'a Rust panic';
    const read = (s: string): string | null => {
        if (SIMPLE[s]) return SIMPLE[s];
        // C++/CX's handles, to Windows Runtime objects.
        if (s.startsWith('PE$AA')) {
            const to = read(s.slice(5));
            return to && `${to} ^`;
        }
        const pointer = /^PE?([AB])(.+)$/.exec(s);
        if (pointer) {
            const to = read(pointer[2]);
            return to && `${pointer[1] === 'B' ? 'const ' : ''}${to} *`;
        }
        const named = /^(?:[UVT]|W4)((?:[A-Za-z_]\w*@)+)@$/.exec(s);
        return named && named[1].split('@').filter(Boolean).reverse().join('::');
    };
    return (mangled.startsWith('.') && read(mangled.slice(1).replace(/^\?A/, ''))) || mangled;
}

const ADDRESS = 'as an RVA (from the image base)';
const frame = (v: number) => (v < 0 ? `${bytesLabel(-v)} below the frame` : `${bytesLabel(v)} up the frame`);
const stateName = (s: number) => (s < 0 ? 'Nothing left to do' : `State ${n(s)}`);
const listOf = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/** How many bytes a __CxxFrameHandler4 number takes, by its first byte's low bits: as many 1s as there are bytes after the first, up to 4. */
const packedSize = (first: number) => ((first & 1) === 0 ? 1 : (first & 2) === 0 ? 2 : (first & 4) === 0 ? 3 : (first & 8) === 0 ? 4 : 5);
const PACKED = 'Squeezed into as few bytes as it fits in: the low bits of the first say how many.';

/** A squeezed number, noted as a field. */
function packed(r: FieldReader, name: string, term: string | undefined, note: string, show: (v: number) => string = n): number {
    const first = r.u8At(r.at);
    const size = packedSize(first);
    let v = 0;
    for (let i = size - 1; i >= 0; i--) v = v * 256 + r.u8At(r.at + i);
    v = size === 5 ? Math.floor(v / 256) : Math.floor(v / 2 ** size);
    r.push(field(name, r.at + r.shift, size, show(v), `${note} ${PACKED}`, term, v));
    r.at += size;
    return v;
}

const rva = (r: FieldReader, name: string, term: string | undefined, note: string, none = 'None') => r.u32(name, term, { note, show: (v) => (v ? rvaText(v) : none), hex: true });

/** HandlerType's flags, in both forms. */
const CATCH_FLAGS: [number, number, string, string, string][] = [
    [0, 1, 'Constant', 'HT_IsConst', 'Caught as const.'],
    [1, 1, 'Volatile', 'HT_IsVolatile', 'Caught as volatile.'],
    [2, 1, 'Unaligned', 'HT_IsUnaligned', 'Caught as __unaligned.'],
    [3, 1, 'By reference', 'HT_IsReference', 'Caught by reference (&): the catch gets the exception itself, not a copy.'],
    [4, 1, 'May go on', 'HT_IsResumable', 'The code may go on from where the exception was.'],
    [6, 1, 'Everything', 'HT_IsStdDotDot', `It’s a catch (...), which takes any C++ exception, but not Windows’ own.`],
];
const caught = (type: string, flags: number) => (type ? `${flags & 1 ? 'const ' : ''}${type}${flags & 8 ? ' &' : ''}` : 'anything');

export class CxxTables {
    private known = new Map<string, Known>();

    constructor(private file: Mapped) {}

    /** The tables read so far, each once. */
    get placed(): Placed[] {
        return [...this.known.values()].map(({ placed, users }) =>
            users > 1 ? { ...placed, note: `${placed.note} ${n(users)} places use this one: the linker keeps one copy of tables that are the same.` } : placed
        );
    }

    /**
     * Reads the table at an address, once, however many point there: what `parse` returns, and its length. `parse` runs
     * again when the table's fields are wanted.
     */
    private read<T>(address: number, what: string, table: Pick<Placed, 'kind' | 'name' | 'note' | 'term'>, parse: (r: FieldReader, end: number) => { says: string; data: T }): T | null {
        const key = `${what} ${address}`;
        const seen = this.known.get(key);
        if (seen) {
            seen.users++;
            return seen.data as T;
        }
        const { file } = this;
        const f = file.fileOf(address);
        if (!f) {
            file.problem(`c++ ${what}`, `C++’s ${what} is said to be at ${rvaText(address)}, which isn’t in the file.`);
            return null;
        }
        if (file.left <= 0) {
            file.problem('c++ overlap', 'C++’s exception tables overlap: there’s more of them than the file has room for.');
            return null;
        }
        const end = f.at + f.room;
        const quiet = new FieldReader(file.data, f.at, 0, true);
        const { says, data } = parse(quiet, end);
        if (quiet.at > end) file.problem(`c++ short ${what}`, `C++’s ${what} at ${rvaText(address)} is cut short by the end of its section.`);
        const length = Math.min(quiet.at, end) - f.at;
        file.left -= Math.max(4, length);
        const parts = () => {
            const r = new FieldReader(file.data, f.at);
            parse(r, end);
            return cutAt(end, r.fields);
        };
        this.known.set(key, { data, users: 1, placed: { at: f.at, length, says, parts, ...table } });
        return data;
    }

    /** A count, cut to what could fit, each taking at least `size` bytes. */
    private fitting(count: number, size: number, r: FieldReader, end: number, what: string): number {
        const most = Math.max(0, Math.floor((end - r.at) / size));
        if (count <= most) return count;
        this.file.problem(`c++ count ${what}`, `A C++ ${what} is said to have ${n(count)} entries, but at most ${n(most)} fit before the end of its section.`);
        return most;
    }

    /** What a catch's type descriptor names. */
    private type(address: number): string {
        return (
            this.read(
                address,
                'type name',
                {
                    kind: 'type',
                    name: 'Type',
                    note: 'What C++ keeps to know a type by as the program runs. A catch points to the type it takes; the exception thrown has one too.',
                    term: 'TypeDescriptor',
                },
                (r, end) => {
                    r.u32('type_info’s functions at', 'pVFTable', { note: 'Where the functions of C++’s type_info class are: an address in memory, its low half.', hex: true });
                    r.u32('type_info’s functions at, high half', 'pVFTable', { note: 'The high half of that address.', hex: true });
                    r.bytes('Room for the name', 'spare', 8, 'Where the name as people write it goes, once the program has asked for it.');
                    let z = r.at;
                    while (z < end && z < r.at + 4096 && r.u8At(z)) z++;
                    const name = typeName(new TextDecoder('windows-1252').decode(this.file.data.subarray(r.at, z)));
                    r.string(
                        'Name',
                        'name',
                        Math.min(end, z + 1),
                        'The type’s name as Visual C++ writes it, ending with a zero byte. ?AV starts a class, ?AU a struct; the names are inside out, @ between them.'
                    );
                    return { says: name, data: name };
                }
            ) ?? 'an unknown type'
        );
    }

    /** The parts of the code each try covers, from which state each address is in. */
    private covers(map: State[] | null, low: number, high: number, base: number): string {
        const runs: string[] = [];
        let from: number | null = null;
        for (const { at, state } of map ?? []) {
            const inside = state >= low && state <= high;
            if (inside && from === null) from = at;
            if (!inside && from !== null) {
                runs.push(`${rvaText(base + from)} to ${hex(base + at)}`);
                from = null;
            }
        }
        if (from !== null) runs.push(`${rvaText(base + from)} on`);
        return runs.length ? `covers ${runs[0]}${runs.length > 1 ? ` and ${plural(runs.length - 1, 'other part')}` : ''}` : 'covers no code';
    }

    private summary(tries: { catches: string[] }[], actions: number, noexcept: boolean): string {
        const types = [...new Set(tries.flatMap((t) => t.catches))];
        return (
            [
                ...(tries.length
                    ? [`${plural(tries.length, 'try block')}, catching ${types.length > 4 ? `${types.slice(0, 3).join(', ')} and ${plural(types.length - 3, 'other')}` : listOf(types) || 'nothing'}`]
                    : []),
                ...(actions ? [`${plural(actions, 'thing')} to clean up`] : []),
                ...(noexcept ? ['noexcept'] : []),
            ].join('; ') || 'nothing to catch or clean up'
        );
    }

    private checkTry(t: Try & { last: number }, states: number, who: string): void {
        if (!(t.low >= 0 && t.low <= t.high && t.high < t.last && t.last < states))
            this.file.problem('c++ try', `A try block ${who} has states ${t.low} to ${t.high} and catches up to ${t.last}, which don’t fit the ${plural(states, 'state')} there are.`);
    }

    /** __CxxFrameHandler3's: what they say, in a line. */
    three(address: number, start: number): string {
        const who = `for ${rvaText(start)}`;
        return (
            this.read(
                address,
                'function table',
                {
                    kind: 'c++',
                    name: `C++ function ${who}`,
                    note: 'What the C++ runtime needs to handle an exception in this function: where its other tables are. The function’s catch blocks, which are functions of their own, use it too.',
                    term: 'FuncInfo',
                },
                (r, end) => {
                    const magic = r.u32At(r.at);
                    const version = magic & 0x1fffffff;
                    if (!isFuncInfo(magic)) {
                        this.file.problem('c++ magic', `The C++ function table at ${rvaText(address)} starts with 0x${hex(magic)}, not 0x19930520 to 22 as Visual C++’s do.`);
                        r.u32('Version', 'magicNumber', { note: 'Which compiler it’s for. Not one known, so the rest isn’t read.', hex: true });
                        return { says: 'Not read', data: 'has a handler' };
                    }
                    r.bits(
                        'Version',
                        undefined,
                        4,
                        [
                            [0, 29, 'Version', 'magicNumber', 'Which compiler it’s for: a date, 1993-05, and 20 to 22 for what follows.', (v) => hex(v)],
                            [29, 3, 'Rearranged', 'bbtFlags', 'Set by Microsoft’s tool for moving a program’s code about after it’s built.'],
                        ],
                        'Which form of the table this is.',
                        () => (version === 0x19930522 ? 'Visual C++ 2005 or later' : version === 0x19930521 ? 'Visual C++ .NET' : 'Visual C++ 6 or before')
                    );
                    const states = r.u32('States', 'maxState', { note: 'How many states the function goes through, and so how many entries the clean-up table has.' });
                    const unwindAt = rva(r, 'Clean-up table at', 'dispUnwindMap', `Where the table of what to destroy is, ${ADDRESS}.`);
                    const tryCount = r.u32('Try blocks', 'nTryBlocks', { note: 'How many try blocks the function has.' });
                    const triesAt = rva(r, 'Try blocks at', 'dispTryBlockMap', `Where the table of try blocks is, ${ADDRESS}.`);
                    const addressCount = r.u32('Address entries', 'nIPMapEntries', { note: 'How many entries the table of addresses has.' });
                    const mapAt = rva(r, 'Address table at', 'dispIPtoStateMap', `Where the table saying which state each address is in is, ${ADDRESS}.`);
                    r.i32('Clean-up notes at', 'dispUwindHelp', { note: 'Where in the function’s part of the stack the runtime keeps how far it has got in cleaning up.', show: frame });
                    if (version >= 0x19930521) rva(r, 'Allowed exceptions at', 'dispESTypeList', 'Where the list of exceptions the function says it may throw is (its throw(…), which C++17 dropped).');
                    let flags = 0;
                    if (version >= 0x19930522)
                        flags = r.bits(
                            'Flags',
                            'EHFlags',
                            4,
                            [
                                [0, 1, 'C++ exceptions only', 'FI_EHS_FLAG', 'Built so that only C++’s own exceptions count (/EHs), not Windows’, such as a bad pointer.'],
                                [1, 1, 'Realigns its stack', 'FI_DYNSTKALIGN_FLAG', 'It moves its part of the stack to a rounder address than the caller left it at.'],
                                [2, 1, 'Never throws', 'FI_EHNOEXCEPT_FLAG', 'It’s noexcept: an exception leaving it ends the program.'],
                            ],
                            'How the function was built.'
                        );
                    // Read once, when the function's table is: the others hang on it.
                    if (!r.quiet) return { says: '', data: '' };
                    const actions = states && unwindAt ? this.unwind3(unwindAt, states, who) : 0;
                    const map = addressCount && mapAt ? this.addresses3(mapAt, addressCount, who, states) : null;
                    const tries = tryCount && triesAt ? this.tries3(triesAt, tryCount, who, states, map) : [];
                    const says = this.summary(tries, actions, !!(flags & 4));
                    if (r.at > end) return { says: 'Cut short', data: says };
                    return { says, data: says };
                }
            ) ?? 'has a handler'
        );
    }

    private unwind3(address: number, states: number, who: string): number {
        const table = {
            kind: 'c++' as const,
            name: `Clean-up ${who}`,
            note: 'For each state, what to do when an exception leaves the function there (mostly running an object’s destructor), and the state that leaves it in: then on from that, until nothing is left.',
            term: 'UnwindMapEntry',
        };
        return (
            this.read(address, 'clean-up table', table, (r, end) => {
                const count = this.fitting(states, 8, r, end, 'clean-up table');
                let actions = 0;
                for (let i = 0; i < count; i++) {
                    const to = r.i32At(r.at);
                    const action = r.u32At(r.at + 4);
                    if (action) actions++;
                    if (r.quiet && (to < -1 || to >= count)) this.file.problem('c++ states', `C++’s clean-up ${who} goes from state ${i} to ${to}, which there isn’t.`);
                    r.group(
                        `State ${n(i)}`,
                        'UnwindMapEntry',
                        () => {
                            r.i32('Then', 'toState', { note: 'The state it’s in after that. -1 is the function’s start, with nothing left to clean up.', show: stateName });
                            rva(r, 'Runs', 'action', `The code that cleans up, ${ADDRESS}. 0 is nothing to do.`, 'Nothing');
                            return `${action ? `runs ${rvaText(action)}` : 'nothing to do'}, then ${stateName(to).toLowerCase()}`;
                        },
                        'What to clean up when an exception leaves the function in this state.'
                    );
                }
                return { says: plural(count, 'state'), data: actions };
            }) ?? 0
        );
    }

    private addresses3(address: number, claimed: number, who: string, states: number): State[] | null {
        const table = {
            kind: 'c++' as const,
            name: `States by address ${who}`,
            note: 'Which state the function is in from each address on: how the runtime knows, from where the exception was, what to clean up and which try it was in.',
            term: 'IptoStateMapEntry',
        };
        return this.read(address, 'address table', table, (r, end) => {
            const count = this.fitting(claimed, 8, r, end, 'address table');
            const map: State[] = [];
            for (let i = 0; i < count; i++) {
                const [at, state] = [r.u32At(r.at), r.i32At(r.at + 4)];
                // State 0 of none, in a few functions of Civilization VI's, is taken for -1.
                if (r.quiet && (state < -1 || state >= Math.max(1, states))) this.file.problem('c++ states', `C++’s address table ${who} has a state ${state}, which there isn’t.`);
                if (r.quiet && i && at < map[i - 1].at) this.file.problem('c++ order', `C++’s address table ${who} isn’t sorted by address, as the runtime needs it.`);
                map.push({ at, state });
                r.group(
                    `From ${rvaText(at)}`,
                    'IptoStateMapEntry',
                    () => {
                        rva(r, 'From', 'Ip', `The first address in this state, ${ADDRESS}.`);
                        r.i32('State', 'State', { note: 'Which it is. -1 has nothing to clean up, and is in no try.', show: stateName });
                        return stateName(state);
                    },
                    'The state the function is in from here to the next entry.'
                );
            }
            return { says: plural(count, 'entry'), data: map };
        });
    }

    private tries3(address: number, claimed: number, who: string, states: number, map: State[] | null): { catches: string[] }[] {
        const table = {
            kind: 'c++' as const,
            name: `Try blocks ${who}`,
            note: 'Each try in the function: the states inside it, and where its catches are. One inside another comes first.',
            term: 'TryBlockMapEntry',
        };
        return (
            this.read(address, 'table of try blocks', table, (r, end) => {
                const count = this.fitting(claimed, 20, r, end, 'table of try blocks');
                const tries: { catches: string[] }[] = [];
                for (let i = 0; i < count; i++) {
                    const [low, high, last, catches] = [0, 4, 8, 12].map((k) => r.i32At(r.at + k));
                    const handlers = r.u32At(r.at + 16);
                    if (r.quiet) {
                        this.checkTry({ low, high, last, handlers, count: catches }, states, who);
                        tries.push({ catches: handlers ? this.catches3(handlers, catches, who) : [] });
                    }
                    r.group(
                        `Try ${i + 1}`,
                        'TryBlockMapEntry',
                        () => {
                            r.i32('First state', 'tryLow', { note: 'The first state inside the try.' });
                            r.i32('Last state', 'tryHigh', { note: 'The last state inside it.' });
                            r.i32('Last state of its catches', 'catchHigh', { note: 'The states after the try’s, up to this one, are its catch blocks’.' });
                            r.u32('Catches', 'nCatches', { note: 'How many catch blocks it has.' });
                            rva(r, 'Catches at', 'dispHandlerArray', `Where the list of them is, ${ADDRESS}.`);
                            return `${this.covers(map, low, high, 0)}; ${plural(catches, 'catch', 'catches')}`;
                        },
                        'One try: the code it covers is what the address table puts in its states. One that covers none had nothing left in it that could throw, once the compiler was done.'
                    );
                }
                return { says: plural(count, 'try block'), data: tries };
            }) ?? []
        );
    }

    private catches3(address: number, claimed: number, who: string): string[] {
        const table = {
            kind: 'c++' as const,
            name: `Catch blocks ${who}`,
            note: 'The catch blocks of one try, in the order they’re tried: the first that takes the exception gets it.',
            term: 'HandlerType',
        };
        return (
            this.read(address, 'list of catch blocks', table, (r, end) => {
                const count = this.fitting(claimed, 20, r, end, 'list of catch blocks');
                const types: string[] = [];
                for (let i = 0; i < count; i++) {
                    const flags = r.u32At(r.at);
                    const typeAt = r.u32At(r.at + 4);
                    const what = caught(typeAt ? this.type(typeAt) : '', flags);
                    types.push(what);
                    r.group(
                        `Catch ${i + 1}`,
                        'HandlerType',
                        () => {
                            r.bits('How it’s caught', 'adjectives', 4, CATCH_FLAGS, 'What the catch says besides the type.');
                            rva(r, 'Type at', 'dispType', `Where the name of the type it takes is, ${ADDRESS}. 0 takes anything.`, 'Anything');
                            r.i32('Exception goes to', 'dispCatchObj', {
                                note: 'Where in the function’s part of the stack the exception is put for the catch. 0 when it has no name.',
                                show: (v) => (v ? frame(v) : 'Nowhere'),
                            });
                            const at = r.u32At(r.at);
                            rva(r, 'Code at', 'dispOfHandler', `The catch block’s code, which is a function of its own, ${ADDRESS}. It returns where to go on.`);
                            r.i32('Frame kept at', 'dispFrame', { note: 'Where in the catch’s own part of the stack the function’s frame is kept.', show: frame });
                            return `${what}, at ${rvaText(at)}`;
                        },
                        'One catch: what it takes, and its code.'
                    );
                }
                return { says: listOf(types.slice(0, 6)) + (types.length > 6 ? '…' : ''), data: types };
            }) ?? []
        );
    }

    /** __CxxFrameHandler4's. */
    four(address: number, start: number, size: number): string {
        const who = `for ${rvaText(start)}`;
        return (
            this.read(
                address,
                'function table',
                { kind: 'c++', name: `C++ function ${who}`, note: 'What the C++ runtime needs to handle an exception in this function: where its other tables are.', term: 'FuncInfo4' },
                (r) => {
                    const head = r.bits(
                        'What it has',
                        'header',
                        1,
                        [
                            [0, 1, 'A catch block', 'isCatch', 'This function is a catch block of another.'],
                            [1, 1, 'In pieces', 'isSeparated', 'The function’s code is in several places, each with an address table of its own.'],
                            [2, 1, 'Rearranged', 'BBT', 'Changed by Microsoft’s tool for moving a program’s code about after it’s built.'],
                            [3, 1, 'Has things to clean up', 'UnwindMap', 'Where its clean-up table is follows.'],
                            [4, 1, 'Has try blocks', 'TryBlockMap', 'Where its table of try blocks is follows.'],
                            [5, 1, 'C++ exceptions only', 'EHs', 'Built so that only C++’s own exceptions count (/EHs), not Windows’, such as a bad pointer.'],
                            [6, 1, 'Never throws', 'NoExcept', 'It’s noexcept: an exception leaving it ends the program.'],
                            [7, 1, 'Reserved', 'reserved', 'Should be 0.'],
                        ],
                        'Which of the numbers below are there, and how the function was built.'
                    );
                    if (head & 4) packed(r, 'Rearranged how', 'bbtFlags', 'What that tool did.');
                    const unwindAt = head & 8 ? rva(r, 'Clean-up table at', 'dispUnwindMap', `Where the table of what to destroy is, ${ADDRESS}.`) : 0;
                    const triesAt = head & 16 ? rva(r, 'Try blocks at', 'dispTryBlockMap', `Where the table of try blocks is, ${ADDRESS}.`) : 0;
                    const mapAt = rva(
                        r,
                        head & 2 ? 'Pieces at' : 'Address table at',
                        head & 2 ? 'dispToSegMap' : 'dispIPtoStateMap',
                        `Where the table saying which state each address is in is${head & 2 ? ', piece by piece' : ''}, ${ADDRESS}.`
                    );
                    if (head & 1) packed(r, 'Frame kept at', 'dispFrame', 'Where in the catch’s own part of the stack the frame of the function it belongs to is kept.', (v) => bytesLabel(v));
                    if (!r.quiet) return { says: '', data: '' };
                    const unwind = unwindAt ? this.unwind4(unwindAt, who) : null;
                    const states = unwind?.states ?? 0;
                    const map = !mapAt ? null : head & 2 ? this.pieces4(mapAt, who, start, states) : this.addresses4(mapAt, who, states, size);
                    const tries = triesAt ? this.tries4(triesAt, who, states, map, start) : [];
                    const says = this.summary(tries, unwind?.actions ?? 0, !!(head & 64));
                    return { says, data: says };
                }
            ) ?? 'has a handler'
        );
    }

    private unwind4(address: number, who: string): { states: number; actions: number } | null {
        const table = {
            kind: 'c++' as const,
            name: `Clean-up ${who}`,
            note: 'For each state, what to do when an exception leaves the function there (mostly running an object’s destructor), and which state that leaves it in: then on from that, until nothing is left.',
            term: 'UWMap4',
        };
        return this.read(address, 'clean-up table', table, (r, end) => {
            const count = this.fitting(packed(r, 'States', 'NumEntries', 'How many states the function goes through.'), 1, r, end, 'clean-up table');
            const places = new Map<number, number>();
            const first = r.at;
            let actions = 0;
            for (let i = 0; i < count && r.at < end; i++) {
                const at = r.at;
                places.set(at, i);
                const quietly = new FieldReader(this.file.data, at, 0, true);
                const link = packed(quietly, '', undefined, '');
                const kind = link % 4;
                const to = at - Math.floor(link / 4);
                const next = to < first ? -1 : places.get(to);
                if (r.quiet && (next === undefined || next === i)) this.file.problem('c++ states', `C++’s clean-up ${who} goes from state ${i} to the middle of another.`);
                const then = next === undefined ? 'no state there is' : stateName(next).toLowerCase();
                if (kind) actions++;
                r.group(
                    `State ${n(i)}`,
                    'UnwindMapEntry4',
                    () => {
                        packed(
                            r,
                            'Kind, and how far back',
                            'nextOffset',
                            'The low 2 bits are how to clean up. The rest is how many bytes before this entry the one to go on with starts: before the first, nothing is left to do.',
                            () => `${['Nothing to run', 'Destroy an object', 'Destroy what a pointer points to', 'Run some code'][kind]}, then ${then}`
                        );
                        if (!kind) return `nothing to do, then ${then}`;
                        const action = rva(r, kind === 3 ? 'Runs' : 'Destructor at', 'action', `The code that cleans up, ${ADDRESS}.`);
                        if (kind < 3) packed(r, kind === 1 ? 'Object at' : 'Pointer at', 'object', 'Where in the function’s part of the stack it is.', (v) => `${bytesLabel(v)} up the frame`);
                        return `${kind === 3 ? 'runs' : 'destroys an object with'} ${rvaText(action)}, then ${then}`;
                    },
                    'What to clean up when an exception leaves the function in this state.'
                );
            }
            return { says: plural(count, 'state'), data: { states: count, actions } };
        });
    }

    /** Which state each address is in, by how far into the function (or a piece of it) it is. */
    private addresses4(address: number, who: string, states: number, size: number): State[] | null {
        const table = {
            kind: 'c++' as const,
            name: `States by address ${who}`,
            note: 'Which state the function is in from each address on: how the runtime knows, from where the exception was, what to clean up and which try it was in.',
            term: 'IPtoStateMap4',
        };
        return this.read(address, 'address table', table, (r, end) => {
            const count = this.fitting(packed(r, 'Entries', 'NumEntries', 'How many there are.'), 2, r, end, 'address table');
            const map: State[] = [];
            let at = 0;
            for (let i = 0; i < count && r.at < end; i++)
                r.group(
                    `Entry ${n(i + 1)}`,
                    undefined,
                    () => {
                        const from = at;
                        at += packed(r, 'Further on', 'Ip', i ? 'How far after the entry before’s.' : 'How far into the function.', (v) => `${bytesLabel(v)}, so ${n(from + v)} in`);
                        const state = packed(r, 'State', 'State', 'Which state it’s in from there, plus 1.', (v) => stateName(v - 1)) - 1;
                        map.push({ at, state });
                        if (r.quiet && state >= Math.max(1, states)) this.file.problem('c++ states', `C++’s address table ${who} has a state ${state}, which there isn’t.`);
                        if (r.quiet && size && at > size) this.file.problem('c++ addresses', `C++’s address table ${who} goes ${bytesLabel(at)} in, past the function’s ${n(size)}.`);
                        return `From ${bytesLabel(at)} in: ${stateName(state).toLowerCase()}`;
                    },
                    'The state the function is in from here to the next entry.'
                );
            return { says: plural(count, 'entry'), data: map };
        });
    }

    private pieces4(address: number, who: string, start: number, states: number): State[] | null {
        const table = { kind: 'c++' as const, name: `Pieces ${who}`, note: 'The function’s code is in several places: where each is, and its own address table.', term: 'SepIPtoStateMap4' };
        return this.read(address, 'table of pieces', table, (r, end) => {
            const count = this.fitting(packed(r, 'Pieces', 'NumEntries', 'How many there are.'), 8, r, end, 'table of pieces');
            const map: State[] = [];
            for (let i = 0; i < count; i++) {
                const from = r.u32At(r.at);
                const inside = r.u32At(r.at + 4);
                if (r.quiet && inside) for (const s of this.addresses4(inside, `for ${rvaText(from)}`, states, 0) ?? []) map.push({ at: s.at + from - start, state: s.state });
                r.group(
                    `Piece ${i + 1}`,
                    undefined,
                    () => {
                        rva(r, 'Starts at', 'addrStartRVA', `Where this piece of the function is, ${ADDRESS}.`);
                        rva(r, 'Address table at', 'dispOfIPMap', `Where its address table is, ${ADDRESS}.`);
                        return rvaText(from);
                    },
                    'One piece of the function.'
                );
            }
            return { says: plural(count, 'piece'), data: map };
        });
    }

    private tries4(address: number, who: string, states: number, map: State[] | null, start: number): { catches: string[] }[] {
        const table = {
            kind: 'c++' as const,
            name: `Try blocks ${who}`,
            note: 'Each try in the function: the states inside it, and where its catches are. One inside another comes first.',
            term: 'TryBlockMap4',
        };
        return (
            this.read(address, 'table of try blocks', table, (r, end) => {
                const count = this.fitting(packed(r, 'Try blocks', 'NumTryBlocks', 'How many there are.'), 7, r, end, 'table of try blocks');
                const tries: { catches: string[] }[] = [];
                for (let i = 0; i < count && r.at < end; i++)
                    r.group(
                        `Try ${i + 1}`,
                        'TryBlockMapEntry4',
                        () => {
                            const low = packed(r, 'First state', 'tryLow', 'The first state inside the try.');
                            const high = packed(r, 'Last state', 'tryHigh', 'The last state inside it.');
                            const last = packed(r, 'Last state of its catches', 'catchHigh', 'The states after the try’s, up to this one, are its catch blocks’.');
                            const handlers = rva(r, 'Catches at', 'dispHandlerArray', `Where the list of its catch blocks is, ${ADDRESS}.`);
                            if (r.quiet) {
                                this.checkTry({ low, high, last, handlers, count: 0 }, states, who);
                                tries.push({ catches: handlers ? this.catches4(handlers, who) : [] });
                            }
                            return this.covers(map, low, high, start);
                        },
                        'One try: the code it covers is what the address table puts in its states. One that covers none had nothing left in it that could throw, once the compiler was done.'
                    );
                return { says: plural(count, 'try block'), data: tries };
            }) ?? []
        );
    }

    private catches4(address: number, who: string): string[] {
        const table = {
            kind: 'c++' as const,
            name: `Catch blocks ${who}`,
            note: 'The catch blocks of one try, in the order they’re tried: the first that takes the exception gets it.',
            term: 'HandlerMap4',
        };
        return (
            this.read(address, 'list of catch blocks', table, (r, end) => {
                const count = this.fitting(packed(r, 'Catches', 'NumHandlers', 'How many there are.'), 5, r, end, 'list of catch blocks');
                const types: string[] = [];
                for (let i = 0; i < count && r.at < end; i++)
                    r.group(
                        `Catch ${i + 1}`,
                        'HandlerType4',
                        () => {
                            const head = r.bits(
                                'What it has',
                                'header',
                                1,
                                [
                                    [0, 1, 'Flags', 'adjectives', 'Whether how it’s caught follows.'],
                                    [1, 1, 'A type', 'dispType', 'Whether it takes only one type. Without, it takes anything.'],
                                    [2, 1, 'A place for the exception', 'dispCatchObj', 'Whether where to put the exception follows.'],
                                    [3, 1, 'Whole addresses', 'contIsRVA', 'Whether the places to go on from are RVAs, not counted from the function’s start.'],
                                    [4, 2, 'Places to go on from', 'contAddr', 'How many follow, up to 2.'],
                                    [6, 2, 'Unused', 'unused', 'Should be 0.'],
                                ],
                                'Which of the numbers below are there.'
                            );
                            let flags = 0;
                            if (head & 1) {
                                flags = packed(
                                    r,
                                    'How it’s caught',
                                    'adjectives',
                                    'What the catch says besides the type.',
                                    (v) =>
                                        CATCH_FLAGS.filter(([bit]) => v & (1 << bit))
                                            .map(([, , name]) => name)
                                            .join(', ') || 'Nothing'
                                );
                            }
                            const typeAt = head & 2 ? rva(r, 'Type at', 'dispType', `Where the name of the type it takes is, ${ADDRESS}.`) : 0;
                            if (head & 4)
                                packed(r, 'Exception goes to', 'dispCatchObj', 'Where in the function’s part of the stack the exception is put for the catch.', (v) => `${bytesLabel(v)} up the frame`);
                            const code = rva(r, 'Code at', 'dispOfHandler', `The catch block’s code, which is a function of its own, ${ADDRESS}.`);
                            for (let k = 0; k < Math.min(2, (head >>> 4) & 3); k++) {
                                const note = 'Where the function goes on after the catch, if it returns this one’s number.';
                                if (head & 8) rva(r, `Goes on at ${k + 1}`, 'continuationAddress', `${note} It’s ${ADDRESS}.`);
                                else packed(r, `Goes on at ${k + 1}`, 'continuationAddress', `${note} It’s counted from the function’s start.`, (v) => `${bytesLabel(v)} in`);
                            }
                            const what = caught(typeAt ? this.type(typeAt) : '', flags);
                            types.push(what);
                            return `${what}, at ${rvaText(code)}`;
                        },
                        'One catch: what it takes, and its code.'
                    );
                return { says: listOf(types.slice(0, 6)) + (types.length > 6 ? '…' : ''), data: types };
            }) ?? []
        );
    }
}
