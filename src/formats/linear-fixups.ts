import { type Bytes, bytesLabel, field, hex } from '../core/bytes';
import { notBrokenDown } from '../core/field-reader';
import type { Field } from '../core/types';

/**
 * A linear executable's fixup records: the places in a page that hold an address, and what each is the address of. The
 * loader writes them once it knows where it put each object, and where the functions the program imports are.
 *
 * Each record is a source type (how wide the address is, and whether one place or a list of them follows), flags saying
 * what it points to and how wide the record's own numbers are, the place in the page, the target, sometimes a number to
 * add, and the list of places when there is one. There are four kinds of target: a place in one of the program's own
 * objects, another module's function by number or by name, and one of the program's own entry points.
 *
 * From IBM's description of LX (see linear.ts), whose names for the parts are the terms here. It has a value to add only
 * for the last three kinds of target; one with a place in an object is read the same way if the flags say it's there.
 */

/** What each source type writes. */
const SOURCES: Record<number, string> = {
    0: 'byte',
    2: '16-bit selector',
    3: '16:16 pointer (a 16-bit offset, then a selector)',
    5: '16-bit offset',
    6: '16:32 pointer (a 32-bit offset, then a selector)',
    7: '32-bit address',
    8: '32-bit distance from the place after it',
};
/** The same, in the few words a record's value has room for. */
const SHORT: Record<number, string> = { ...SOURCES, 3: '16:16 pointer', 6: '16:32 pointer', 8: '32-bit distance' };
const TARGETS = ['A place in one of its own objects', 'Another module’s function, by number', 'Another module’s function, by name', 'One of its own entry points'];

/** What the records are read against. */
export interface FixupContext {
    objects: number;
    modules: string[];
    /** The name at an offset into the imported names, or null when it isn't there. */
    procedure: (offset: number) => string | null;
    /** An entry point in words, or null when there's none with that number. */
    entry: (ordinal: number) => string | null;
    /** The object a page belongs to and where the page is in it, or null when no object has it. */
    pageOf: (page: number) => { object: number; start: number } | null;
    /** Says what's wrong, once for each `kind`. */
    problem: (kind: string, text: string) => void;
    /** How many more fields the records may be broken into, all pages together. */
    budget: { left: number };
}

export interface FixupPage {
    field: Field;
    /** How many places are fixed up, by the kind of target. */
    counts: [number, number, number, number];
}

const signed = (v: number) => (v > 0x7fff ? v - 0x10000 : v);
const yes = (v: number) => (v ? 'Yes' : 'No');

/** A page's records, in the bytes `from` to `to`. */
export function fixupPage(b: Bytes, page: number, from: number, to: number, c: FixupContext): FixupPage {
    const counts: FixupPage['counts'] = [0, 0, 0, 0];
    const children: Field[] = [];
    const home = c.pageOf(page);
    /** A place on the page, by the object it's in; the fixup may start on the page before. */
    const place = (v: number) => {
        const at = (home?.start ?? 0) + signed(v);
        return home && at >= 0 ? `Object ${home.object} + 0x${hex(at)}` : `Page ${page}, byte ${signed(v).toLocaleString('en-US')}`;
    };
    let shown = true;
    let p = from;
    while (p + 2 < to) {
        const source = b.u8(p);
        const flags = b.u8(p + 1);
        const kind = source & 0x0f;
        const list = (source & 0x20) !== 0;
        const target = flags & 3;
        const wide = flags & 0x40 ? 2 : 1;
        // Where each part is: the place or the count of places, the target's two numbers, the value to add, the list.
        const countAt = p + 2;
        const firstAt = countAt + (list ? 1 : 2);
        const secondAt = firstAt + wide;
        const long = flags & 0x10 ? 4 : 2;
        const secondSize = target === 3 || (target === 0 && kind === 2) ? 0 : target === 1 && flags & 0x80 ? 1 : long;
        const addAt = secondAt + secondSize;
        const addSize = flags & 4 ? (flags & 0x20 ? 4 : 2) : 0;
        const listAt = addAt + addSize;
        const places = list ? b.u8(countAt) : 1;
        const end = listAt + (list ? places * 2 : 0);
        if (end > to) break;
        counts[target] += places;

        const read = (at: number, size: number) => (size === 1 ? b.u8(at) : size === 2 ? b.u16(at) : b.u32(at));
        const first = read(firstAt, wide);
        const second = secondSize ? read(secondAt, secondSize) : 0;
        const module = c.modules[first - 1];
        let what: string;
        if (target === 0) {
            if (first < 1 || first > c.objects)
                c.problem('fixup object', `A fixup on page ${page} points into object ${first}, but there ${c.objects === 1 ? 'is 1 object' : `are ${c.objects} objects`}.`);
            what = `object ${first}${secondSize ? ` + 0x${hex(second)}` : ''}`;
        } else if (target === 3) {
            const entry = c.entry(first);
            if (entry === null) c.problem('fixup entry', `A fixup on page ${page} points to entry point ${first}, which the entry table doesn’t have.`);
            what = `entry point ${first}${entry ? ` (${entry})` : ''}`;
        } else {
            if (module === undefined) c.problem('fixup module', `A fixup on page ${page} imports from module ${first}, but the list of imported modules has ${c.modules.length}.`);
            const name = target === 2 ? c.procedure(second) : null;
            if (target === 2 && name === null)
                c.problem('fixup name', `A fixup on page ${page} imports a function whose name is said to be ${second.toLocaleString('en-US')} bytes into the imported names, past their end.`);
            what = `${module ?? `module ${first}`}, ${target === 1 ? `function ${second}` : (name ?? 'a name that isn’t there')}`;
        }
        if (SOURCES[kind] === undefined) c.problem('fixup kind', `A fixup on page ${page} is of source type ${kind}, which isn’t one: nothing says how wide its address is.`);

        if (shown && c.budget.left > 0) {
            const add = addSize ? read(addAt, addSize) : 0;
            const parts: Field[] = [
                {
                    ...field(
                        'Source type',
                        p,
                        1,
                        SOURCES[kind] ? SOURCES[kind][0].toUpperCase() + SOURCES[kind].slice(1) : `Type ${kind}, not one there is`,
                        'What’s written at the place: how wide the address is, in the low four bits. The bits above say whether there’s a list of places.',
                        'SRC',
                        `0x${hex(source, 2)}`
                    ),
                    facts: [
                        ['Type', `${kind} (the low four bits)`],
                        ['Through a 16:16 alias', `${yes(source & 0x10)} (0x10)`],
                        ['A list of places', `${yes(source & 0x20)} (0x20)`],
                    ],
                },
                {
                    ...field('Target flags', p + 1, 1, TARGETS[target], 'What the address is of, in the low two bits, and how wide the numbers after this are.', 'FLAGS', `0x${hex(flags, 2)}`),
                    facts: [
                        ['Target', `${target} (the low two bits)`],
                        ['A value to add', `${yes(flags & 0x04)} (0x04)${addSize ? `, in ${addSize} bytes (0x20)` : ''}`],
                        ...(target === 3
                            ? []
                            : ([['Offset or number', secondSize ? `${bytesLabel(secondSize)} (0x10${target === 1 ? ', 0x80' : ''})` : 'none: a selector needs only the object']] as [
                                  string,
                                  string,
                              ][])),
                        ['Object, module or entry number', `${bytesLabel(wide)} (0x40)`],
                    ],
                },
                list
                    ? field('Places', countAt, 1, places, 'How many places get this address: they’re listed at the end of the record.', 'CNT')
                    : field(
                          'Place',
                          countAt,
                          2,
                          signed(b.u16(countAt)).toLocaleString('en-US'),
                          'Where in the page the address goes. Below 0 when it starts at the end of the page before: each page has its own record for it.',
                          'SRCOFF',
                          b.u16(countAt)
                      ),
                target === 0
                    ? field('Object', firstAt, wide, first, 'Which of its objects the address is in, counting from 1.', 'OBJECT')
                    : target === 3
                      ? field('Entry point', firstAt, wide, first, 'Which entry of the entry table it’s the address of, counting from 1.', 'ORD #')
                      : field('Module', firstAt, wide, module ?? `${first}, not in the list`, 'Which of the imported modules has the function, counting from 1.', 'MOD ORD#', first),
            ];
            if (secondSize)
                parts.push(
                    target === 0
                        ? field('Offset', secondAt, secondSize, `0x${hex(second)}`, 'Where in that object, from its start.', 'TRGOFF', second)
                        : target === 1
                          ? field('Function', secondAt, secondSize, second, 'The function’s number in the other module’s entry table.', 'IMPORT ORD')
                          : field(
                                'Name',
                                secondAt,
                                secondSize,
                                c.procedure(second) ?? 'Not there',
                                'Where the function’s name is, counting from the start of the imported names.',
                                'PROCEDURE NAME OFFSET',
                                second
                            )
                );
            if (addSize) parts.push(field('Added', addAt, addSize, add.toLocaleString('en-US'), 'What to add to the address before it’s written.', 'ADDITIVE', add));
            if (list && places)
                parts.push({
                    ...field('List of places', listAt, places * 2, `${places} of 2 bytes`, 'Where in the page the address goes, for each place.'),
                    children: Array.from({ length: places }, (_, i) =>
                        field(
                            place(b.u16(listAt + i * 2)),
                            listAt + i * 2,
                            2,
                            signed(b.u16(listAt + i * 2)).toLocaleString('en-US'),
                            'Where in the page this one is.',
                            `SRCOFF${i + 1}`,
                            b.u16(listAt + i * 2)
                        )
                    ),
                });
            c.budget.left -= 1 + parts.length + (list ? places : 0);
            children.push({
                ...field(
                    list ? `${places.toLocaleString('en-US')} ${places === 1 ? 'place' : 'places'}` : place(b.u16(countAt)),
                    p,
                    end - p,
                    `${SHORT[kind] ?? `type ${kind}`}: ${what}${add ? `, plus ${add.toLocaleString('en-US')}` : ''}`,
                    `${list ? 'Places' : 'A place'} in the program holding an address, and what it’s the address of. The loader writes it there once it knows where that is.`,
                    'Fixup Record Table entry'
                ),
                children: parts,
            });
        } else if (shown) {
            shown = false;
            children.push(notBrokenDown(p, to - p, 'The rest of the page’s fixups'));
        }
        p = end;
    }
    if (p < to) {
        c.problem('fixup records', `Page ${page}'s fixup records don’t end where the fixup page table says: they can’t all be read.`);
        if (shown) children.push(field('Not read', p, to - p, bytesLabel(to - p), 'Not a whole record: the fixup page table ends the page’s records here.'));
    }
    const total = counts.reduce((n, v) => n + v, 0);
    return {
        field: {
            ...field(`Page ${page}`, from, to - from, `${total.toLocaleString('en-US')} ${total === 1 ? 'fixup' : 'fixups'}`, 'The places to fix up on one page.'),
            children,
        },
        counts,
    };
}
