import { bytesLabel, field } from '../../core/bytes';
import { type Budget, glimpse, h, n, notBrokenDown, plural, textOf } from '../../core/field-reader';
import type { Field } from '../../core/types';
import { BTREE_HEADER, type Btree, type Key, readBtree, stringAt } from './btree';
import { HelpReader, type References } from './values';

/**
 * The internal files of a help file that lead to its topics or say something of them: the directory, the indexes of
 * titles, context names and keywords, the map of the numbers programs ask for help by, macros, a multimedia title's
 * groups, and an annotation file's notes. Laid out as helpdeco's helpfile.txt says, whose names for the parts are the
 * fields' terms. Worked out from the files compared here, as helpfile.txt doesn't say it: |KWMAP starts with how many
 * entries it has, and |CATALOG's layout. Windows 3.0's files keep a TOPICPOS wherever later ones keep a TOPICOFFSET.
 */

/** The internal file being read, and what reading it takes. */
export interface Part {
    data: Uint8Array;
    at: number;
    end: number;
    name: string;
    budget: Budget;
    refs: References;
    /** Windows 3.0's: places are TOPICPOSes. */
    old: boolean;
}

const OFFSET = 'A TOPICOFFSET: the topic’s block × 32,768, and how many characters come before it in the block.';
const POSITION = 'A TOPICPOS: where the topic’s first record is, counting 2,048 bytes for each block, its header included.';
const NOWHERE = 0xffffffff;

/** Where a topic is, at `r`: its field, with the topic's title once it's known. */
function place(r: HelpReader, p: Part, name = 'Topic', term = 'TopicOffset', note?: string): number {
    const v = r.u32(name, p.old ? 'TopicPos' : term, { show: (x) => (x === NOWHERE ? 'none' : h(x, 8)), note: note ?? (p.old ? POSITION : OFFSET) });
    if (!r.quiet && v !== NOWHERE && !(p.old && !v)) p.refs.add(r.fields.at(-1)!, p.old ? 'position' : 'offset', v);
    return v;
}

/** A B+ tree's fields, taken from what one list may use. */
function tree<T>(p: Part, what: string, key: Key, entry: (at: number, stop: number) => { value: T; next: number; shown: () => Field } | null): Btree<T> {
    const share = p.budget.list();
    const had = share.left;
    const t = readBtree(p.data, p.at, p.end, what, key, share, entry);
    p.budget.left -= had - share.left;
    return t;
}

/** One entry's field, made of what `read` reads. */
function entryField(p: Part, at: number, name: string, term: string, value: string | undefined, read: (r: HelpReader) => void): Field {
    const r = new HelpReader(p.data, at);
    read(r);
    return { ...field(name, at, r.at - at, value, undefined, term), children: r.fields };
}

/** Up to `count` things of `size` bytes from `r`, each a field while there's room, the rest said together. */
function list(p: Part, r: HelpReader, count: number, size: number, one: (i: number) => void, what: string): void {
    const share = p.budget.list();
    const had = share.left;
    let i = 0;
    for (; i < count && share.open; i++) {
        const before = r.fields.length;
        one(i);
        share.take(...r.fields.slice(before));
    }
    p.budget.left -= had - share.left;
    if (i < count) {
        r.push(notBrokenDown(r.at, (count - i) * size, plural(count - i, `more ${what}`)));
        r.at += (count - i) * size;
    }
}

export function readDirectory(p: Part): Btree<{ name: string; at: number }> {
    return tree(p, 'Its directory', { kind: 'string', name: 'File name', term: 'FileName' }, (at, stop) => {
        const name = stringAt(p.data, at, stop);
        if (!name || name.next + 4 > stop) return null;
        const to = new HelpReader(p.data, 0, 0, true).u32At(name.next);
        return {
            value: { name: name.text, at: to },
            next: name.next + 4,
            shown: () =>
                entryField(p, at, name.text || '(no name)', 'DIRECTORYLEAFENTRY', `at ${n(to)}`, (r) => {
                    r.string('File name', 'FileName', stop, 'Names of WinHelp’s own files start with “|”.');
                    r.u32('Starts at', 'FileOffset', { note: 'Where the internal file’s header is, from the start of the help file.' });
                }),
        };
    });
}

/** |TTLBTREE, |TopicId and |Petra: some text for each topic, by where it is. */
export function readTopicTexts(p: Part, name: string, term: string, entry: string): Btree<{ offset: number; text: string }> {
    return tree(p, p.name, { kind: 'long', name: 'Topic', term: p.old ? 'TopicPos' : 'TopicOffset' }, (at, stop) => {
        const text = at + 4 <= stop ? stringAt(p.data, at + 4, stop) : null;
        if (!text) return null;
        const offset = new HelpReader(p.data, 0, 0, true).u32At(at);
        return {
            value: { offset, text: text.text },
            next: text.next,
            shown: () =>
                entryField(p, at, text.text || '(empty)', entry, `topic at ${h(offset, 8)}`, (r) => {
                    if (term === 'TopicTitle') r.u32('Topic', p.old ? 'TopicPos' : 'TopicOffset', { hex: true, note: p.old ? POSITION : OFFSET });
                    else place(r, p);
                    r.string(name, term, stop);
                }),
        };
    });
}

export function readContexts(p: Part): Btree<{ hash: number; offset: number }> {
    return tree(p, p.name, { kind: 'long', name: 'Hash', term: 'HashValue' }, (at, stop) => {
        if (at + 8 > stop) return null;
        const quiet = new HelpReader(p.data, 0, 0, true);
        const hash = quiet.u32At(at);
        return {
            value: { hash, offset: quiet.u32At(at + 4) },
            next: at + 8,
            shown: () =>
                entryField(p, at, h(hash, 8), 'CONTEXTLEAFENTRY', undefined, (r) => {
                    r.i32('Hash', 'HashValue', {
                        show: (v) => h(v, 8),
                        note: 'A number worked out from the topic’s context name, which jumps carry too. The name itself isn’t kept, and can’t be worked back from it.',
                    });
                    place(r, p);
                }),
        };
    });
}

/** |VIOLA: the window each topic opens in. */
export function readTopicWindows(p: Part, windows: string[]): Btree<null> {
    return tree(p, p.name, { kind: 'long', name: 'Topic', term: 'TopicOffset' }, (at, stop) => {
        if (at + 8 > stop) return null;
        const quiet = new HelpReader(p.data, 0, 0, true);
        const window = (v: number) => (windows[v] === undefined ? `window ${n(v)}` : `window ${n(v)}: ${windows[v] || 'main'}`);
        return {
            value: null,
            next: at + 8,
            shown: () =>
                entryField(p, at, h(quiet.u32At(at), 8), 'VIOLALEAFENTRY', window(quiet.i32At(at + 4)), (r) => {
                    place(r, p);
                    r.i32('Window', 'DefaultWindowNumber', { show: window, note: 'Which of the windows in |SYSTEM it opens in, counting from 0, unless a jump names another.' });
                }),
        };
    });
}

/** |Rose: keywords that run macros. */
export function readKeywordMacros(p: Part): Btree<string> {
    return tree(p, p.name, { kind: 'long', name: 'Keyword’s hash', term: 'KeywordHash' }, (at, stop) => {
        const macro = at + 4 <= stop ? stringAt(p.data, at + 4, stop) : null;
        const title = macro && stringAt(p.data, macro.next, stop);
        if (!title) return null;
        return {
            value: macro.text,
            next: title.next,
            shown: () =>
                entryField(p, at, title.text || macro.text || '(empty)', 'RoseLEAFENTRY', glimpse(macro.text), (r) => {
                    r.i32('Keyword’s hash', 'KeywordHash', { show: (v) => h(v, 8), note: 'A number worked out from the keyword, as context names have. The keyword itself is in |KWBTREE.' });
                    r.string('Macro', 'Macro', stop, 'What choosing the keyword runs. A macro can also start programs and call DLLs.');
                    r.string('Shown as', 'TopicTitle', stop, 'What the index lists where a topic’s title would be.');
                }),
        };
    });
}

export interface Keyword {
    index: string;
    keyword: string;
    /** How many topics it leads to, and where their list starts in the index's data; in a .gid's, there's none (-1). */
    count: number;
    listAt: number;
}

/** What a tree's header says its entries hold ("Lz"), before it's read. */
const structureOf = (p: Part) => textOf(p.data.subarray(p.at + 6, Math.min(p.at + 22, p.end))).replace(/\0.*$/s, '');

/** |KWBTREE and the other keyword indexes; WinHelp's own .gid has each keyword's topics in the tree itself. */
export function readKeywords(p: Part, index: string): Btree<Keyword> {
    const gid = structureOf(p).includes('!');
    const data = `|${index}WDATA`;
    return tree(p, p.name, { kind: 'string', name: 'Keyword', term: 'Keyword' }, (at, stop) => {
        const word = stringAt(p.data, at, stop);
        if (!word || word.next + (gid ? 4 : 6) > stop) return null;
        const quiet = new HelpReader(p.data, 0, 0, true);
        const name = word.text || '(empty)';
        if (gid) {
            const size = quiet.u32At(word.next);
            const next = word.next + 4 + size;
            if (next > stop) return null;
            const count = Math.floor(size / 8);
            return {
                value: { index, keyword: word.text, count, listAt: -1 },
                next,
                shown: () =>
                    entryField(p, at, name, 'xWBTREELEAFENTRY', plural(count, 'topic'), (r) => {
                        r.string('Keyword', 'Keyword', stop);
                        r.u32('Size', 'Size', { show: bytesLabel, note: 'How big the list after it is, 8 bytes for each topic.' });
                        for (let i = 0; i < count; i++)
                            r.group(`Topic ${n(i + 1)}`, 'record', () => {
                                r.u32('Help file', 'FileNumber', { note: 'Which of the help files the index was made from has the topic, as far as is known.' });
                                r.u32('Topic', 'TopicOffset', { hex: true, note: `${OFFSET} It’s in that help file, not this one.` });
                            });
                        r.bytes('Rest of the list', undefined, next - r.at);
                    }),
            };
        }
        const count = quiet.u16At(word.next);
        return {
            value: { index, keyword: word.text, count, listAt: quiet.u32At(word.next + 2) },
            next: word.next + 6,
            shown: () =>
                entryField(p, at, name, 'xWBTREELEAFENTRY', plural(count, 'topic'), (r) => {
                    r.string('Keyword', 'Keyword', stop);
                    r.u16('Topics', 'Count', { note: 'How many topics it leads to.' });
                    r.u32('Topics listed at', 'KWDataOffset', { note: `Where the first of them is in ${data}, in bytes.` });
                }),
        };
    });
}

/** |KWDATA: where the topics of each keyword are, keyword after keyword. */
export function readKeywordTopics(p: Part, keywords: Keyword[]): Field[] {
    const words = new Map<number, string>();
    for (const k of keywords) for (let i = 0; i < k.count && i < 1000 && words.size < 10_000; i++) words.set(k.listAt + i * 4, k.keyword);
    const r = new HelpReader(p.data, p.at);
    list(
        p,
        r,
        Math.floor((p.end - p.at) / 4),
        4,
        (i) => {
            const word = words.get(i * 4);
            const name = word === undefined ? `Topic ${n(i)}` : `For ${word || '(empty)'}`;
            if (r.u32At(r.at) === NOWHERE) r.i32(name, 'KeywordTopicOffset', { show: () => 'a macro, in |Rose', note: 'Instead of a topic, -1: choosing the keyword runs a macro.' });
            else place(r, p, name, 'KeywordTopicOffset');
        },
        'topic'
    );
    return r.fields;
}

/** |KWMAP: which keyword each page of the index starts with. */
export function readKeywordMap(p: Part): Field[] {
    const r = new HelpReader(p.data, p.at);
    if (p.at + 2 > p.end) return [];
    const count = r.u16('Pages', 'NEntries', { note: 'How many of the index’s leaf pages are listed.' });
    list(
        p,
        r,
        Math.min(count, Math.floor((p.end - r.at) / 6)),
        6,
        () => {
            const [first, page] = [r.u32At(r.at), r.u16At(r.at + 4)];
            r.group(
                `Page ${n(page)}`,
                'xWMAP',
                () => {
                    r.u32('First keyword', 'KeywordNumber', { note: 'How many keywords come before the page.' });
                    r.u16('Page', 'PageNum', { note: 'The leaf page’s number in the index’s B+ tree.' });
                    return `from keyword ${n(first + 1)}`;
                },
                'Lets WinHelp scroll its list of keywords without reading every page of the index.'
            );
        },
        'page'
    );
    return r.fields;
}

/** |CTXOMAP: the numbers programs ask for help by. */
export function readContextMap(p: Part): { maps: { id: number; offset: number }[]; fields: Field[] } {
    const maps: { id: number; offset: number }[] = [];
    if (p.at + 2 > p.end) return { maps, fields: [] };
    const r = new HelpReader(p.data, p.at);
    const count = Math.min(r.u16('Entries', 'NEntries', { note: 'How many numbers are listed.' }), Math.floor((p.end - r.at) / 8));
    for (let i = 0; i < count; i++) maps.push({ id: r.u32At(r.at + i * 8), offset: r.u32At(r.at + i * 8 + 4) });
    list(
        p,
        r,
        count,
        8,
        (i) => {
            r.group(`Number ${n(maps[i].id)}`, 'CTXOMAPENTRY', () => {
                r.u32('Number', 'MapID', { note: 'What a program asks for, to open the help at this topic (its F1 key or a Help button).' });
                place(r, p);
            });
        },
        'number'
    );
    return { maps, fields: r.fields };
}

/** |TOMAP, Windows 3.0's: where each topic is, by its number. */
export function readTopicMap(p: Part): { positions: number[]; fields: Field[] } {
    const r = new HelpReader(p.data, p.at);
    const count = Math.floor((p.end - p.at) / 4);
    const positions = Array.from({ length: count }, (_, i) => r.u32At(p.at + i * 4));
    list(
        p,
        r,
        count,
        4,
        (i) => {
            const term = `TopicPos[${i}]`;
            if (i > 0 && i < 16 && !positions[i]) r.u32(`Number ${i}`, term, { show: () => 'not used', note: 'Topics are numbered from 16.' });
            else {
                place(r, { ...p, old: true }, i ? `Topic number ${n(i)}` : 'Contents topic');
                r.fields.at(-1)!.term = term;
            }
        },
        'topic'
    );
    return { positions, fields: r.fields };
}

/** |CF0, |CF1...: macros, one string after another. */
export function readMacros(p: Part): { macros: string[]; fields: Field[] } {
    const macros = textOf(p.data.subarray(p.at, p.end)).split('\0').filter(Boolean);
    const r = new HelpReader(p.data, p.at);
    while (r.at < p.end && p.budget.open) {
        r.string('Macro', 'Macro', p.end, 'Macros add buttons and menus to the window, and can also start programs and call DLLs.');
        p.budget.left--;
    }
    if (r.at < p.end) r.push(notBrokenDown(r.at, p.end - r.at, 'more macros'));
    return { macros, fields: r.fields };
}

/** MediaView's |CATALOG: where each topic is, in the order they're read in. */
export function readCatalog(p: Part): Field[] {
    const r = new HelpReader(p.data, p.at);
    if (p.at + 40 > p.end || r.u16At(p.at) !== 0x1111) return [];
    r.u16('Signature', 'Magic', { hex: true, note: 'The topic catalog starts with 0x1111.' });
    r.u16('Always 8', undefined, { note: 'What it says isn’t known.' });
    r.u16('Always 4', undefined, { note: 'What it says isn’t known: it may be the size of an entry.' });
    const count = r.u32('Topics', undefined, { note: 'How many topics are listed.' });
    r.bytes('Unused', undefined, 30, 'Always zeros.');
    list(p, r, Math.min(count, Math.floor((p.end - r.at) / 4)), 4, (i) => void place(r, p, `Topic ${n(i)}`), 'topic');
    return r.fields;
}

/** MediaView's groups of topics (*.GRP). */
export function readGroup(p: Part): Field[] {
    const r = new HelpReader(p.data, p.at);
    if (p.at + 40 > p.end || r.u32At(p.at) !== 0x000a3333) return [];
    r.u32('Signature', 'Magic', { hex: true, note: 'A group of topics starts with 0x000A3333.' });
    const size = r.u32('List’s size', 'BitmapSize', { show: bytesLabel, note: 'How big the list of topics at the end is, a bit for each topic.' });
    r.u32('Last topic', 'LastTopic', { note: 'The number of the group’s last topic, the file’s first topic being 0.' });
    r.u32('First topic', 'FirstTopic', { note: 'The number of the group’s first topic.' });
    r.u32('Topics', 'TopicsUsed', { note: 'How many topics are in the group.' });
    r.u32('Topics in the file', 'TopicCount');
    const type = r.u32('Kind', 'GroupType', {
        show: (v) => (v === 1 ? '1: every topic from the first to the last' : v === 2 ? '2: the topics whose bit is set' : `${n(v)}: not known`),
        note: 'Whether every topic between the first and the last is in the group, or only those its list says.',
    });
    r.bytes('Not known', 'Unknown', 12);
    if (type === 2) r.bytes('Which topics', 'Bitmap', Math.min(size, p.end - r.at), 'A bit for each topic, from topic 0 in the first byte’s lowest bit: 1 when it’s in the group.');
    return r.fields;
}

/** MediaView's tables of characters (*.tbl, |MVCHARTAB): how to sort them, and what they are on a Macintosh. */
export function readCharacterTable(p: Part): Field[] {
    const r = new HelpReader(p.data, p.at);
    if (p.at + 40 > p.end || r.u16At(p.at) !== 0x5555) return [];
    r.u16('Signature', 'Magic', { hex: true, note: 'A character table starts with 0x5555.' });
    r.u16('Size', 'Size', { hex: true });
    r.bytes('Not known', 'Unknown1', 4);
    const count = Math.min(r.u16('Characters', 'Entries', { note: 'How many characters are listed.' }), Math.floor((p.end - p.at - 40) / 10));
    const ligatures = r.u16('Ligatures', 'Ligatures', { note: 'How many ligatures (letters joined into one, such as æ) are listed.' });
    const length = r.u16('Ligature size', 'LigLen', { show: bytesLabel, note: 'How big each ligature’s entry is.' });
    r.bytes('Not known', 'Unknown2', 26);
    list(
        p,
        r,
        count,
        10,
        (i) => {
            r.group(`Character ${n(i)}`, 'charentry', () => {
                const char = textOf(p.data.subarray(r.at + 4, r.at + 5));
                r.u16('Class', 'class', { note: 'What kind of character it is, for telling words apart.' });
                r.u16('Sorts at', 'order', { note: 'Where it comes in sorted order.' });
                r.u8('In Windows', 'normal', { hex: true });
                r.u8('On the clipboard', 'clipboard', { hex: true });
                r.u8('On a Macintosh', 'mac', { hex: true });
                r.u8('On its clipboard', 'macclipboard', { hex: true });
                r.u16('Unused', 'unused');
                return /[\p{L}\p{N}\p{P}\p{S}]/u.test(char) ? char : undefined;
            });
        },
        'character'
    );
    r.bytes('Ligatures', 'Ligature', Math.min(ligatures * length, p.end - r.at));
    return r.fields;
}

/** @VERSION, an annotation file's first. */
export function readAnnotationVersion(p: Part): Field[] {
    return p.end - p.at === 6
        ? [field('Version', p.at, 6, [...p.data.subarray(p.at, p.end)].map((v) => v.toString(16).padStart(2, '0').toUpperCase()).join(' '), 'The same six bytes in every annotation file known.')]
        : [];
}

/** @LINK: which topics of the help file have an annotation. */
export function readAnnotationLinks(p: Part): Field[] {
    if (p.at + 2 > p.end) return [];
    const r = new HelpReader(p.data, p.at);
    const count = r.u16('Annotations', 'NumberOfAnnotations');
    list(
        p,
        r,
        Math.min(count, Math.floor((p.end - r.at) / 12)),
        12,
        (i) => {
            const offset = r.u32At(r.at);
            r.group(`Annotation ${n(i + 1)}`, 'AnnotationTopicRef', () => {
                r.u32('Topic', 'TopicOffset', { hex: true, note: 'The topic in the help file the note was added to (a TOPICOFFSET: its block × 32,768, and the characters before it).' });
                r.u32('Zero', 'Unknown1', { note: 'Always 0.' });
                r.u32('Zero', 'Unknown2', { note: 'Always 0.' });
                return `its text is in ${offset}!0`;
            });
        },
        'annotation'
    );
    return r.fields;
}

/** A B+ tree this reader has no more to say of: its entries by the letters in its header. Null when they don't say enough. */
export function readOtherTree(p: Part): Btree<null> | null {
    const structure = structureOf(p);
    if (p.at + BTREE_HEADER > p.end || new HelpReader(p.data, 0, 0, true).u16At(p.at) !== 0x293b) return null;
    if (!/^[LFi][24zFi!]*$/.test(structure) && new HelpReader(p.data, 0, 0, true).u32At(p.at + 34)) return null;
    const read = (r: HelpReader, stop: number): boolean => {
        for (const c of structure) {
            const size = c === '2' ? 2 : c === 'L' || c === '4' ? 4 : 0;
            if (c === '!') {
                const list = r.u32At(r.at);
                if (r.at + 4 + list > stop) return false;
                r.u32('Size', 'Size', { show: bytesLabel, note: 'How big what follows it is.' });
                r.bytes('List', 'record', list);
            } else if (size) {
                if (r.at + size > stop) return false;
                if (size === 2) r.u16('Number', undefined);
                else r.u32('Number', undefined, { hex: true });
            } else {
                if (!stringAt(p.data, r.at, stop)) return false;
                r.string('Text', undefined, stop);
            }
        }
        return true;
    };
    return tree(p, p.name, { kind: structure[0] === 'L' ? 'long' : 'string', name: 'Entries from', term: 'Key' }, (at, stop) => {
        const quiet = new HelpReader(p.data, at, 0, true);
        if (!read(quiet, stop) || quiet.at === at) return null;
        const text = structure[0] === 'L' ? h(quiet.u32At(at), 8) : (stringAt(p.data, at, stop)?.text ?? '');
        return { value: null, next: quiet.at, shown: () => entryField(p, at, text || '(empty)', 'BTREELEAF', undefined, (r) => void read(r, stop)) };
    });
}
