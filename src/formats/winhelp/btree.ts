import { Bytes, bytesLabel, field } from '../../core/bytes';
import { type Budget, h, n, notBrokenDown, plural, textOf } from '../../core/field-reader';
import type { Field } from '../../core/types';
import { flagsField, type Flag } from '../pe-fields';
import { HelpReader } from './values';

/**
 * Windows Help's B+ trees: its directory of internal files, and its indexes (titles, context names, keywords). A
 * 38-byte header (0x293B, flags, the page size, a string saying what an entry holds, the root page, how many pages
 * and levels, how many entries), then the pages. Index pages (an unused count, how many entries, the page before)
 * lead down to the leaves (the same, and the page after), which hold the entries, the leaves chained in order. As
 * helpdeco's helpfile.txt describes them, whose names for the parts are the fields' terms.
 */

export const BTREE_HEADER = 38;

export interface Btree<T> {
    entries: T[];
    fields: Field[];
    problems: string[];
    /** What its header says an entry holds, as the help compiler wrote it ("z4", "L4", "Lz"). */
    structure: string;
}

/** What an entry's first part is, which index pages have too: what a reader finds it by. */
export interface Key {
    kind: 'string' | 'long';
    name: string;
    term: string;
}

const FLAGS: Flag[] = [
    [0x0002, 'Always set', '0x0002', 'Set in every help file; what it says isn’t known.'],
    [0x0400, 'Directory', '0x0400', 'Set in the directory of internal files only.'],
];

const LETTERS: Record<string, string> = {
    L: 'a long, to search by',
    F: 'a string, to search by',
    i: 'a string, to search by',
    '2': 'a short',
    '4': 'a long',
    z: 'a string',
    '!': 'a size and as many pairs of longs',
};

const pageName = (v: number) => (v === -1 ? 'none' : `page ${n(v)}`);

/**
 * Reads the B+ tree at `at` (its header), at most to `end`. `entry` reads one leaf entry at `p`, at most to `stop`, and
 * says where the next starts, or null when it doesn't fit; `shown` makes its field, when there's room for more. Every page is a field; pages the tree never
 * reaches are said, and the walk can't loop or run past the pages there are.
 */
export function readBtree<T>(
    data: Uint8Array,
    at: number,
    end: number,
    what: string,
    key: Key,
    budget: Budget,
    entry: (p: number, stop: number) => { value: T; next: number; shown: () => Field } | null
): Btree<T> {
    const b = new Bytes(data);
    const problems: string[] = [];
    const entries: T[] = [];
    if (at + BTREE_HEADER > end || b.u16(at) !== 0x293b) return { entries, fields: [], problems: [`${what} isn’t a B+ tree: it doesn’t start with 0x293B.`], structure: '' };
    const pageSize = b.u16(at + 4);
    const structure = new TextDecoder('latin1').decode(data.subarray(at + 6, at + 22)).replace(/\0.*$/s, '');
    const root = b.i16(at + 26);
    const pages = b.u16(at + 30);
    const levels = b.u16(at + 32);
    const total = b.u32(at + 34);
    const pagesAt = at + BTREE_HEADER;
    const letters = [...structure].map((c) => LETTERS[c] ?? `“${c}”`);
    const r = new HelpReader(data, at);
    r.u16('Signature', 'Magic', { hex: true, note: 'Every B+ tree in a help file starts with 0x293B.' });
    r.push(flagsField('Flags', r.at, 2, b.u16(at + 2), FLAGS, 'What kind of tree it is.', 'Flags'));
    r.at += 2;
    r.u16('Page size', 'PageSize', { show: bytesLabel, note: 'How big each page is, index or leaf.' });
    r.push(field('Entries hold', r.at, 16, letters.join(', then ') || 'not said', 'What’s in each entry of a leaf, a letter for each part.', 'Structure', structure));
    r.at += 16;
    r.i16('Zero', 'MustBeZero', { note: 'Always 0.' });
    r.i16('Page splits', 'PageSplits', { note: 'How many times the compiler filled a page and split it in two while building the tree.' });
    r.i16('Root page', 'RootPage', { show: pageName, note: 'The page a search starts from, counting from 0.' });
    r.i16('Minus one', 'MustBeNegOne', { note: 'Always -1.' });
    r.u16('Pages', 'TotalPages', { note: 'How many pages follow this header.' });
    r.u16('Levels', 'NLevels', { note: 'How many pages a search goes through, the leaf included: 1 when the root is itself a leaf.' });
    r.u32('Entries', 'TotalBtreeEntries', { note: 'How many entries the leaves hold in all.' });
    const header: Field = {
        ...field(
            'B+ tree header',
            at,
            BTREE_HEADER,
            `${plural(pages, 'page')} of ${bytesLabel(pageSize)}, ${plural(total, 'entry')}`,
            'A B+ tree keeps entries sorted in pages of one size, so that one can be found by reading a page or two. Leaf pages hold the entries; index pages, when there are more leaves than one, say which leaf to look in.',
            'BTREEHEADER'
        ),
        children: r.fields,
    };
    const fields: Field[] = [header];
    budget.take(header);
    if (pageSize < 8 || pagesAt + pages * pageSize > end) {
        problems.push(`${what}’s pages run past the end of the file it’s in.`);
        return { entries, fields, problems, structure };
    }
    const pageAt = (k: number) => pagesAt + k * pageSize;
    const seen = new Set<number>();
    const pageFields = new Map<number, Field>();
    const unused = (from: number, to: number) =>
        field('Unused', from, to - from, bytesLabel(to - from), 'The rest of the page, for entries it doesn’t have. The compiler doesn’t clear it, so old data can be left here.');

    /** An index page as a field, and the pages it leads to, the first the one before its first entry. */
    const indexPage = (page: number): number[] => {
        const p = pageAt(page);
        const stop = p + pageSize;
        const e = new HelpReader(data, p);
        const count = b.i16(p + 2);
        const below: number[] = [];
        e.u16('Free bytes', 'Unused', { note: 'How many bytes at the end of the page aren’t used.' });
        e.i16('Entries', 'NEntries', { note: 'How many entries this page has.' });
        below.push(e.i16('Page before', 'PreviousPage', { show: pageName, note: `The page below for anything that sorts before the first entry here.` }));
        for (let i = 0; i < count && budget.open; i++) {
            const next = key.kind === 'string' ? (stringAt(data, e.at, stop)?.next ?? stop) : e.at + 4;
            if (next + 2 > stop) break;
            const to = b.i16(next);
            const f = e.group(key.kind === 'string' ? textOf(data.subarray(e.at, next - 1)) || '(empty)' : h(b.u32(e.at), 8), 'BTREEINDEX', () => {
                if (key.kind === 'string') e.string(key.name, key.term, next);
                else e.u32(key.name, key.term, { hex: true });
                e.i16('Page', 'PageNumber', { show: pageName, note: 'The page below that holds entries from this one on.' });
                return `on ${pageName(to)}`;
            });
            if (f) budget.take(f);
            below.push(to);
        }
        if (e.at < stop) e.push(unused(e.at, stop));
        pageFields.set(page, {
            ...field(`Page ${n(page)}: index`, p, pageSize, plural(count, 'entry'), 'Leads to the pages below it, each entry saying what the page it names starts with.', 'BTREEINDEXHEADER'),
            children: e.fields,
        });
        return below;
    };

    // Down from the root by each index page's first link, to the first leaf.
    let page = root;
    let row: number[] = [];
    for (let level = 1; level < levels; level++) {
        if (page < 0 || page >= pages || seen.has(page)) {
            problems.push(`${what}’s index pages lead to a page it doesn’t have (${page}).`);
            return { entries, fields: [...fields, ...pageFields.values()], problems, structure };
        }
        // The other index pages at this level too, for their fields only.
        const next: number[] = [];
        for (const other of level === 1 ? [root] : row)
            if (other >= 0 && other < pages && !seen.has(other)) {
                seen.add(other);
                next.push(...indexPage(other));
            }
        row = next;
        page = b.i16(pageAt(page) + 4);
    }
    if (levels > 1 && (page < 0 || page >= pages)) {
        problems.push(`${what}’s index pages lead to a page it doesn’t have (${page}).`);
        return { entries, fields: [...fields, ...pageFields.values()], problems, structure };
    }
    // Then along the leaves.
    let count = 0;
    while (page !== -1) {
        if (page < 0 || page >= pages || seen.has(page)) {
            problems.push(`${what}’s leaf pages lead to ${seen.has(page) ? 'one already read' : `a page it doesn’t have (${page})`}: what’s past it isn’t read.`);
            break;
        }
        seen.add(page);
        const p = pageAt(page);
        const size = b.i16(p + 2);
        const e = new HelpReader(data, p);
        e.u16('Free bytes', 'Unused', { note: 'How many bytes at the end of the page aren’t used.' });
        e.i16('Entries', 'NEntries', { note: 'How many entries this page has.' });
        e.i16('Page before', 'PreviousPage', { show: pageName, note: 'The leaf before this one, or -1 for the first.' });
        const after = e.i16('Page after', 'NextPage', { show: pageName, note: 'The leaf after this one, or -1 for the last: following it from the first leaf reads every entry in order.' });
        const children = e.fields;
        let q = p + 8;
        let shown = q;
        let hidden = 0;
        for (let i = 0; i < size; i++) {
            const one = entry(q, p + pageSize);
            if (!one) {
                problems.push(`An entry of ${what} runs past the end of its page.`);
                break;
            }
            entries.push(one.value);
            if (budget.open) {
                const f = one.shown();
                budget.take(f);
                children.push(f);
                shown = one.next;
            } else hidden++;
            q = one.next;
            count++;
        }
        if (hidden) children.push(notBrokenDown(shown, q - shown, plural(hidden, 'more entry', 'more entries')));
        if (q < p + pageSize) children.push(unused(q, p + pageSize));
        pageFields.set(page, { ...field(`Page ${n(page)}: leaf`, p, pageSize, plural(size, 'entry'), undefined, 'BTREENODEHEADER'), children });
        page = after;
    }
    if (count !== total) problems.push(`${what}’s header says it has ${n(total)} entries, but its leaves hold ${n(count)}.`);
    for (let k = 0; k < pages; k++)
        if (!pageFields.has(k)) pageFields.set(k, field(`Page ${n(k)}: not reached`, pageAt(k), pageSize, bytesLabel(pageSize), 'Left over from the compiler: the tree doesn’t lead to it.'));
    fields.push(...[...pageFields.entries()].sort(([x], [y]) => x - y).map(([, f]) => f));
    return { entries, fields, problems, structure };
}

/** A string ending in 0 at `p`, before `stop`: its text and where it ends, or null when it doesn't end in time. */
export function stringAt(data: Uint8Array, p: number, stop: number): { text: string; next: number } | null {
    let z = p;
    while (z < stop && data[z]) z++;
    if (z >= stop) return null;
    return { text: textOf(data.subarray(p, z)), next: z + 1 };
}
