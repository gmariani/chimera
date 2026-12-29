import type { MetafileDrawer } from '../metafile/inside';
import { symbolText } from '../metafile/symbols';
import { bytesLabel, field, fillGaps } from '../../core/bytes';
import { type Budget, glimpse, h, n, notBrokenDown, plural, textOf } from '../../core/field-reader';
import { checkBytes } from '../../core/limits';
import type { DocumentParagraph, DocumentStyle, Field } from '../../core/types';
import { flagsField, type Flag } from '../pe-fields';
import { describe } from './font';
import { unpackHelp } from './lz77';
import { expandPhrases, type Phrases } from './phrases';
import { readPictures, type PictureFile } from './pictures';
import { type Origins, type Placing, placeField } from '../../core/placing';
import { HelpReader, type References } from './values';

/**
 * Windows Help's |TOPIC file: blocks of 4 KB (2 KB when |SYSTEM's flags say 8), each a 12-byte header and then its
 * data, LZ77-packed into 16 KB. Positions in it (TOPICPOS) count 16 KB to a block, after the 12 bytes of the first's
 * header; a record that runs past its block's data goes on at the start of the next. The records (TOPICLINK) are
 * chained: each its size, its text's size unpacked, the records before and after it, the size of its first part, its
 * kind. A topic header (2) has the topic's title and macros, and where its non-scrolling band ends; a text record
 * (0x20) or a table row (0x23) has, in its first part, how its paragraphs are laid out (spacing, indents, alignment,
 * borders, tab stops; a table's columns) and the codes between its strings (a font, a line break, a tab, a picture, a
 * jump), and in its second part the strings, phrase-compressed. As helpdeco's helpfile.txt describes it; the layout
 * of a paragraph, of a table (each column's width, then the gap before it) and of each code checked against helpdeco's
 * source (GPL 2 or later, facts only).
 *
 * Windows 3.0's blocks are 2 KB, never packed, and positions count 2 KB to each. Its records say how far the next is
 * rather than where, a topic header has only the numbers of the topics before and after, text records are of kind 1 and
 * don't say how many characters they have, and jumps go by a topic's number, which |TOMAP turns into a position.
 *
 * What helpfile.txt doesn't say, worked out from 24 real files' 30,000 text records: TopicSize is the size of what's
 * left of a record's first part after the numbers it starts with, in every one.
 */

/** Where a hotspot in a topic leads: by a context name's hash, a topic offset, a macro, or into another file. */
export interface HelpTarget {
    popup: boolean;
    /** Shown without the green underline (0xCC, 0xE6, 0xE7, 0xEE, 0xEF). */
    plain?: boolean;
    hash?: number;
    offset?: number;
    /** Windows 3.0's: the topic's number, counted from 16. */
    number?: number;
    macro?: string;
    file?: string;
    window?: string;
}

export type HelpRun =
    | { kind: 'text'; text: string; font: number; link?: HelpTarget }
    | { kind: 'break' }
    | { kind: 'tab' }
    /** A picture: a |bm file's number, or the nth picture held in the topics themselves. */
    | { kind: 'picture'; bm?: number; embedded?: number; place: 'inline' | 'left' | 'right'; link?: HelpTarget }
    | { kind: 'object'; text: string };

export type HelpParagraph = Omit<DocumentParagraph, 'runs'> & { runs: HelpRun[] };
export type HelpBlock = HelpParagraph | { kind: 'table'; columns: { width: number; gap: number }[]; relative: boolean; rows: HelpParagraph[][][] };

export interface Topic {
    title: string;
    /**
     * Where it starts, as TOPICOFFSETs count: its block × 32,768 and the characters before it in its block. In Windows
     * 3.0's files, which have no TOPICOFFSETs, its TOPICPOS.
     */
    offset: number;
    /** Where its header is (a TOPICPOS). */
    position: number;
    macros: string[];
    text: string;
    /** Its non-scrolling band, then the rest. */
    fixed: HelpBlock[];
    body: HelpBlock[];
}

export interface Topics {
    topics: Topic[];
    fields: Field[];
    problems: string[];
    /** Pictures a topic holds itself, rather than in a |bm file. */
    embedded: HeldPicture[];
    /** Where the chain ends, as a TOPICOFFSET: the title index has an empty title there. */
    endOffset: number;
    /** The blocks' data as the records in it, once everything that names a topic is known: fills in their fields. */
    show(refs: () => void): void;
}

/** A picture held in a topic, read. */
export interface HeldPicture {
    topic: string;
    data: Uint8Array;
    read: PictureFile;
}

const TEXT30 = 1;
const HEADER = 2;
const TEXT = 0x20;
const TABLE = 0x23;
/** Blocks listed one by one, and records. */
const MOST_BLOCKS = 2000;
const MOST_RECORDS = 30_000;
/** The first of a TOPICLINK's parts. */
const LINK = 21;

/** What reading topics takes from the file's other parts. */
export interface TopicSource {
    /** |SYSTEM's version and flags. */
    minor: number;
    flags: number;
    phrases: Phrases | null;
    /** |FONT's fonts, and points to a unit of the topics' measures. */
    styles: DocumentStyle[];
    unit: number;
    budget: Budget;
    refs: References;
    drawer: MetafileDrawer;
}

/** Reads |TOPIC at `at` to `end`. */
export function readTopics(data: Uint8Array, at: number, end: number, src: TopicSource): Topics {
    const { minor, flags, phrases, budget, refs, drawer } = src;
    const problems: string[] = [];
    const topics: Topic[] = [];
    const embedded: HeldPicture[] = [];
    const old = minor <= 16;
    const blockSize = old || flags === 8 ? 2048 : 4096;
    const packed = !old && (flags === 4 || flags === 8);
    const span = old ? 2048 : 0x4000;

    // The blocks, unpacked.
    const count = Math.ceil((end - at) / blockSize);
    checkBytes(count * span, 'Its topics, unpacked');
    const blocks: Uint8Array[] = [];
    /** Where each block's data starts, with every block's put end to end. */
    const starts: number[] = [];
    const fields: Field[] = [];
    let held = 0;
    let before = false;
    for (let i = 0; i < count; i++) {
        const p = at + i * blockSize;
        const stop = Math.min(end, p + blockSize);
        const raw = data.subarray(Math.min(p + 12, stop), stop);
        const u = packed ? unpackHelp(raw, span) : { data: raw, beforeStart: false };
        before ||= u.beforeStart;
        blocks.push(u.data);
        starts.push(held);
        held += u.data.length;
        if (i < MOST_BLOCKS) {
            const r = new HelpReader(data, p);
            const position = (v: number) => (v === -1 ? 'none' : v ? h(v, 8) : 'none');
            r.i32('Last record before', 'LastTopicLink', { show: position, note: 'Where the last record of the block before starts (a TOPICPOS).' });
            r.i32('First record', 'FirstTopicLink', { show: position, note: 'Where the first record that starts in this block is (a TOPICPOS).' });
            r.i32('Last topic header', 'LastTopicHeader', {
                show: position,
                note: 'Where the last topic header up to this block’s end is (a TOPICPOS): the topic a place in the block belongs to starts there.',
            });
            fields.push({
                ...field(
                    `Block ${n(i + 1)}`,
                    p,
                    stop - p,
                    packed ? `${bytesLabel(stop - p)}, unpacking to ${bytesLabel(u.data.length)}` : bytesLabel(stop - p),
                    'Topics are kept in blocks of one size, so that WinHelp can read one without the rest. A record too long for its block goes on in the next.'
                ),
                children: [
                    ...r.fields.filter((f) => f.offset + f.length <= stop),
                    ...(stop > p + 12
                        ? [
                              field(
                                  'Topic records',
                                  p + 12,
                                  stop - p - 12,
                                  packed ? 'LZ77' : bytesLabel(stop - p - 12),
                                  packed
                                      ? 'Packed with LZ77: a flag byte, then a code for each of its bits, from the lowest: 0 for a byte as it is, 1 for two bytes that say to copy 3 to 18 bytes from up to 4,096 back. Each part below is marked where the codes that write it are.'
                                      : undefined,
                                  'PlainOrCompressedData'
                              ),
                          ]
                        : []),
                ],
            });
        } else if (i === MOST_BLOCKS) fields.push(notBrokenDown(p, end - p, plural(count - i, 'more block')));
    }
    if (before) problems.push('Some of its topic blocks reach back before their start as they unpack: what they copy isn’t there.');

    /** Where TOPICPOS `pos` is in the blocks' data put end to end; null past the last block. */
    const placeOf = (pos: number): number | null => {
        const block = Math.floor((pos - 12) / span);
        return block < blocks.length ? starts[block] + Math.min((pos - 12) % span, blocks[block].length) : null;
    };
    const blockAt = (place: number) => {
        let lo = 0;
        let hi = blocks.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (starts[mid] <= place) lo = mid;
            else hi = mid - 1;
        }
        return lo;
    };
    /** `size` bytes from `place`, going on into the blocks after when one runs out (never more than there are). */
    const read = (place: number, size: number): Uint8Array => {
        const first = blockAt(place);
        const off = place - starts[first];
        if (off + size <= blocks[first].length) return blocks[first].subarray(off, off + size);
        const out = new Uint8Array(Math.min(size, held - place));
        for (let got = 0, block = first; got < out.length; block++) {
            const part = blocks[block].subarray(block === first ? off : 0, (block === first ? off : 0) + out.length - got);
            out.set(part, got);
            got += part.length;
        }
        return out;
    };

    /** Every record's field, at its place in the blocks' data. */
    const records: Field[] = [];
    let unlisted = 0;
    const note = (f: Field) => {
        if (records.length < MOST_RECORDS) records.push(f);
        else unlisted++;
    };

    let pos = 12;
    const seen = new Set<number>();
    let topic: Topic | null = null;
    // Records before this TOPICPOS are in the topic's non-scrolling band.
    let scrollAt = 0;
    let font = 0;
    let lastBlock = -1;
    let chars = 0;
    const counts = { unknown: 0, phrases: { count: 0 }, unexpanded: 0 };
    let endOffset = -1;
    while (pos >= 12 && !seen.has(pos)) {
        const place = placeOf(pos);
        if (place === null) break;
        seen.add(pos);
        const head = read(place, LINK);
        if (head.length < LINK) break;
        const quiet = !budget.open;
        const r = new HelpReader(head, 0, place, quiet);
        const size = r.i32('Size', 'BlockSize', { show: bytesLabel, note: 'How big the record is: these 21 bytes and its two parts.' });
        const textSize = r.i32('Text’s size', 'DataLen2', {
            show: bytesLabel,
            note: `How big the second part is with its phrases put back. When that’s no more than it takes here, no phrases were taken out.`,
        });
        const position = (v: number) => (v > 0 ? h(v, 8) : 'none');
        if (old) r.i32('Back to the record before', 'PrevBlock', { show: bytesLabel, note: 'How many bytes before this record the one before it starts.' });
        else r.i32('Record before', 'PrevBlock', { show: position, note: 'Where the record before this one starts (a TOPICPOS).' });
        const link = old
            ? r.i32('On to the next record', 'NextBlock', { show: bytesLabel, note: 'How many bytes after this record’s start the next one starts, a block’s header counted when it’s in the way.' })
            : r.i32('Next record', 'NextBlock', { show: position, note: 'Where the next record starts (a TOPICPOS). The last one has none.' });
        const firstSize = r.i32('First part’s size', 'DataLen1', { show: bytesLabel, note: 'How big these 21 bytes and the first part are together.' });
        const type = r.u8('Kind', 'RecordType', { show: (v) => `${h(v, 2)}: ${KINDS[v] ?? 'not known'}`, note: 'What the record is: a topic’s header, or some of its text.' });
        if (size < LINK || firstSize < LINK || firstSize > size) {
            problems.push(`A record of its topics at 0x${pos.toString(16)} gives sizes that don’t fit together (${size} in all, ${firstSize} in its first part): the topics after it aren’t read.`);
            break;
        }
        const next = old ? (link > 0 ? pos + link : 0) : link;
        // TOPICOFFSETs count characters within a block: the block a record starts in.
        const block = Math.floor((pos - 12) / span);
        if (block !== lastBlock) {
            lastBlock = block;
            chars = 0;
        }
        const offset = old ? pos : block * 0x8000 + chars;
        // The last record holds nothing: it only ends the chain. Windows 3.0's leads to the end of the file.
        if (next <= 0 || (old && next >= end - at)) {
            endOffset = offset;
            if (!quiet) {
                r.at = LINK;
                const rest = read(place, Math.min(size, held)).length - LINK;
                if (rest > 0) r.push(field('Unused', place + LINK, rest, bytesLabel(rest)));
                note({ ...field('End of the topics', place, LINK + Math.max(0, rest), 'the last record', 'Holds nothing: it only ends the chain of records.', 'TOPICLINK'), children: r.fields });
            }
            break;
        }
        const whole = size <= held ? read(place, size) : new Uint8Array(0);
        if (whole.length < size) {
            problems.push(`A record of its topics runs past the end of the topic file: it’s been cut short.`);
            break;
        }
        const first = whole.subarray(LINK, firstSize);
        const rawText = whole.subarray(firstSize);
        if (textSize > rawText.length && !phrases) counts.unexpanded++;
        const trace: { origins?: Origins } | undefined = quiet ? undefined : {};
        const text = textSize > rawText.length ? expandPhrases(rawText, phrases, counts.phrases, trace) : rawText.subarray(0, Math.max(0, textSize));
        const parts = r.fields;
        let name = KINDS[type] ? KIND_NAMES[type] : 'Record of a kind not known';
        let about = '';
        /** The fields of the strings, at their places in `text`. */
        let strings: Field[] = [];
        if (type === HEADER) {
            const list = textOf(text).split('\0');
            topic = { title: list[0] ?? '', offset, position: pos, macros: list.slice(1).filter(Boolean), text: '', fixed: [], body: [] };
            topics.push(topic);
            about = topic.title || '(no title)';
            const t = new HelpReader(first, 0, place + LINK, quiet);
            scrollAt = readHeader(t, old, refs);
            t.bytes('Unused', undefined, first.length - t.at);
            if (!quiet) {
                if (t.fields.length)
                    parts.push({
                        ...field('Topic header', place + LINK, first.length, undefined, 'Where the topic is among the others.', old ? 'TOPICHEADER (Windows 3.0)' : 'TOPICHEADER'),
                        children: t.fields,
                    });
                const s = new HelpReader(text, 0);
                while (s.at < text.length) {
                    if (!s.at) s.string('Title', 'Title', text.length, 'The topic’s title, from its $ footnote: what the search and history windows call it.');
                    else s.string('Macro', 'Macro', text.length, 'WinHelp runs it when the topic is opened. From the topic’s ! footnote.');
                }
                strings = s.fields;
            }
        } else if (type === TEXT || type === TABLE || (old && type === TEXT30)) {
            const t = readText(new HelpReader(first, 0, place + LINK, quiet), text, type, src, font, (at, picture) => {
                const what = `Picture ${embedded.length + 1} held in the topic “${topic?.title ?? ''}”`;
                const file = readPictures(picture, 0, picture.length, what, budget, refs, drawer);
                embedded.push({ topic: topic?.title ?? '', data: picture, read: file });
                problems.push(...file.problems);
                return { number: embedded.length - 1, fields: moved(fillGaps(picture, file.fields, 0, picture.length, 'Not pointed to'), place + LINK + at) };
            });
            font = t.font;
            counts.unknown += t.unknown;
            chars += t.length;
            about = glimpse(t.text) || (t.pictures ? '(a picture)' : '(no text)');
            strings = t.strings;
            if (!quiet)
                parts.push({ ...field(type === TABLE ? 'Layout of the row' : 'Layout and codes', place + LINK, first.length, bytesLabel(first.length), FIRST_PART, 'LinkData1'), children: t.fields });
            if (topic) {
                topic.text += t.text;
                const into = pos < scrollAt ? topic.fixed : topic.body;
                const last = into.at(-1);
                // Rows laid out alike, one after another, are one table.
                if (t.block.kind === 'table' && last?.kind === 'table' && last.relative === t.block.relative && JSON.stringify(last.columns) === JSON.stringify(t.block.columns))
                    last.rows.push(...t.block.rows);
                else if (t.block.kind === 'table') into.push(t.block);
                else into.push(...t.paragraphs);
            }
        } else {
            counts.unknown++;
            if (!quiet && first.length) parts.push(field('First part', place + LINK, first.length, bytesLabel(first.length), undefined, 'LinkData1'));
        }
        if (!quiet && rawText.length) {
            const to: Placing = { to: place + firstSize, from: 0, size: text.length, origins: trace?.origins, fact: 'With its phrases put back' };
            const last = strings.at(-1);
            const shown = last ? last.offset + last.length : 0;
            if (shown < text.length) strings.push(field('Left over', shown, text.length - shown, bytesLabel(text.length - shown), 'After the last string a code goes with: nothing shows it.'));
            const children = strings.flatMap((f) => placeField(f, to) ?? []);
            const used = trace?.origins ? rawText.length : text.length;
            if (used < rawText.length) children.push(field('Unused', place + firstSize + used, rawText.length - used, bytesLabel(rawText.length - used)));
            parts.push({
                ...field(
                    'Strings',
                    place + firstSize,
                    rawText.length,
                    trace?.origins ? `${bytesLabel(rawText.length)}, ${bytesLabel(text.length)} with its phrases put back` : bytesLabel(rawText.length),
                    type === HEADER ? 'The title, then the macros, each ending in a 0.' : 'The text, in strings that each end in a 0. After each comes the next of the codes above.',
                    'LinkData2'
                ),
                children,
            });
        }
        const f: Field = {
            ...field(name, place, size, about, type === HEADER ? 'A topic starts here: the records after it, up to the next header, are its text.' : undefined, 'TOPICLINK', KINDS[type]),
        };
        if (!quiet) {
            f.children = parts;
            budget.take(f);
        }
        note(f);
        pos = next;
    }
    if (counts.unknown)
        problems.push(
            counts.unknown === 1
                ? '1 code or record in its topics is of a kind this reader doesn’t know: it was skipped.'
                : `${counts.unknown.toLocaleString('en-US')} codes or records in its topics are of kinds this reader doesn’t know: they were skipped.`
        );
    if (counts.phrases.count)
        problems.push(`Its topics use phrases its phrase table doesn’t have, ${counts.phrases.count.toLocaleString('en-US')} time${counts.phrases.count === 1 ? '' : 's'}: they’re left out.`);
    if (counts.unexpanded)
        problems.push(
            `${counts.unexpanded.toLocaleString('en-US')} of its topic records ${counts.unexpanded === 1 ? 'is' : 'are'} phrase-compressed, but it has no phrase table: ${counts.unexpanded === 1 ? 'its' : 'their'} text can’t be read.`
        );
    for (const t of topics)
        t.text = t.text
            .replace(/[ \t]+\n/g, '\n')
            .replace(/\n{3,}/g, '\n\n')
            .trim();

    /** Each block's data as the records in it, on the packed bytes they came from. */
    const show = (resolve: () => void) => {
        resolve();
        // In order, and none over another: a chain can go backward, or into the middle of a record.
        const sorted = records.toSorted((x, y) => x.offset - y.offset);
        let from = 0;
        for (let i = 0; i < Math.min(count, MOST_BLOCKS); i++) {
            const body = fields[i].children?.find((f) => f.term === 'PlainOrCompressedData');
            if (!body) continue;
            const [lo, size] = [starts[i], blocks[i].length];
            // A traced unpacking is four times the size of a plain one: made for one block at a time.
            const u = packed ? unpackHelp(data.subarray(body.offset, body.offset + body.length), span, true) : null;
            const to: Placing = { to: body.offset, from: lo, size, origins: u?.origins };
            const children: Field[] = [];
            let covered = lo;
            /** What's between two records, or after the last. */
            const gap = (z: number) => {
                if (z <= covered) return;
                const f = placeField(field(unlisted ? 'Not broken down' : 'Not in any record', covered, z - covered, bytesLabel(z - covered)), to);
                if (f) children.push(f);
                covered = z;
            };
            while (from < sorted.length && sorted[from].offset + sorted[from].length <= lo) from++;
            for (let k = from; k < sorted.length && sorted[k].offset < lo + size; k++) {
                const f = sorted[k];
                if (f.offset < covered && f.offset >= lo) continue;
                gap(Math.max(lo, f.offset));
                const placed = placeField(f, to);
                if (placed) children.push(placed);
                covered = Math.min(lo + size, f.offset + f.length);
            }
            gap(lo + size);
            const rest = u ? body.length - u.used : 0;
            if (rest > 0) children.push(field('Unused', body.offset + u!.used, rest, bytesLabel(rest), `A block unpacks to at most ${bytesLabel(span)}: what’s past that isn’t used.`));
            body.children = children;
        }
    };
    return { topics, fields, problems, embedded, endOffset, show };
}

/** Fields, and those in them, `by` bytes further on. */
function moved(fields: Field[], by: number): Field[] {
    for (const f of fields) {
        f.offset += by;
        if (f.children) moved(f.children, by);
    }
    return fields;
}

const KINDS: Record<number, string> = { 1: 'Windows 3.0 text', 2: 'topic header', 0x20: 'text', 0x23: 'table row' };
const KIND_NAMES: Record<number, string> = { 1: 'Text', 2: 'Topic', 0x20: 'Text', 0x23: 'Table row' };
const FIRST_PART = 'How the text is laid out, then a code for what comes after each string of the second part: a change of font, the end of a line, a tab, a picture, the start or end of a hotspot.';

/** A topic header's first part. Returns where its non-scrolling band ends (a TOPICPOS). */
function readHeader(t: HelpReader, old: boolean, refs: References): number {
    /** Notes the last value read as somewhere a topic is. */
    const leads = (kind: 'offset' | 'position' | 'number', v: number) => {
        if (!t.quiet && v !== -1) refs.add(t.fields.at(-1)!, kind, v);
    };
    if (old) {
        if (t.data.length < 12) return 0;
        t.i32('Topic’s size', 'BlockSize', { show: bytesLabel, note: 'How big the topic is, with all its records.' });
        // Numbers of 2 bytes, each with 2 more that a -1 fills too.
        for (const [name, term, note] of [
            ['Topic before', 'PrevTopicNumber', 'The number of the topic the << button goes to, in a sequence of topics to browse.'],
            ['Topic after', 'NextTopicNumber', 'The number of the topic the >> button goes to.'],
        ]) {
            const v = t.i16At(t.at);
            t.i32(name, term, { show: () => (v === -1 ? 'none' : v), note: `${note} Topics are numbered from 16.` });
            leads('number', v);
        }
        return 0;
    }
    if (t.data.length < 28) return 0;
    const none = (v: number) => (v === -1 ? 'none' : h(v, 8));
    t.i32('Topic’s size', 'BlockSize', { show: bytesLabel, note: 'How big the topic is, with all its records.' });
    leads('offset', t.i32('Topic before', 'BrowseBck', { show: none, note: 'The topic the << button goes to, in a sequence of topics to browse (a TOPICOFFSET).' }));
    leads('offset', t.i32('Topic after', 'BrowseFor', { show: none, note: 'The topic the >> button goes to (a TOPICOFFSET).' }));
    t.i32('Number', 'TopicNum', { note: 'Which topic it is, in the order they were compiled.' });
    t.i32('Band starts at', 'NonScroll', { show: none, note: 'The first record of the band at the top that stays put while the rest scrolls (a TOPICPOS), or -1 when it has none.' });
    const scroll = t.i32('Scrolling part starts at', 'Scroll', { show: none, note: 'The first record of the part that scrolls (a TOPICPOS), or -1 when all of it stays put.' });
    const next = t.i32('Next topic at', 'NextTopic', { show: none, note: 'The next topic’s header (a TOPICPOS).' });
    leads('position', next);
    return scroll !== -1 ? scroll : next === -1 ? Infinity : next;
}

const LAYOUT: Flag[] = [
    [0x0001, 'Unknown follows', 'UnknownFollows', 'A number whose meaning isn’t known follows.'],
    [0x0002, 'Space above', 'SpacingAboveFollows', 'Space above the paragraph follows.'],
    [0x0004, 'Space below', 'SpacingBelowFollows', 'Space below the paragraph follows.'],
    [0x0008, 'Line spacing', 'SpacingLinesFollows', 'The height of its lines follows.'],
    [0x0010, 'Left indent', 'LeftIndentFollows', 'How far in it starts from the left follows.'],
    [0x0020, 'Right indent', 'RightIndentFollows', 'How far in it ends from the right follows.'],
    [0x0040, 'First line’s indent', 'FirstlineIndentFollows', 'How far in its first line starts follows.'],
    [0x0100, 'Border', 'BorderinfoFollows', 'A border follows.'],
    [0x0200, 'Tab stops', 'TabinfoFollows', 'Tab stops follow.'],
    [0x0400, 'To the right', 'RightAlignedParagraph', 'Its lines line up on the right.'],
    [0x0800, 'Centered', 'CenterAlignedParagraph', 'Its lines are centered.'],
    [0x1000, 'Lines not wrapped', 'keeplinestogether', 'Its lines aren’t wrapped to fit the window. Named as helpdeco’s source names it.'],
];
const BORDER: Flag[] = [
    [0x01, 'Box', 'BorderBox', 'All the way around.'],
    [0x02, 'Top', 'BorderTop', 'A line above.'],
    [0x04, 'Left', 'BorderLeft', 'A line on the left.'],
    [0x08, 'Bottom', 'BorderBottom', 'A line below.'],
    [0x10, 'Right', 'BorderRight', 'A line on the right.'],
    [0x20, 'Thick', 'BorderThick', 'Drawn thick.'],
    [0x40, 'Double', 'BorderDouble', 'Drawn as two lines.'],
];

const PLACES = { 0x86: 'inline', 0x87: 'left', 0x88: 'right' } as const;
const WHERE = { inline: 'in the line', left: 'at the left margin', right: 'at the right margin' };

/**
 * A text or table record: its text, with the codes between its strings made into line breaks, tabs and placeholders,
 * and its paragraphs as laid out (a text record's, or a table row's). `r` reads its first part; `picture` keeps a
 * picture held in it (where it is in the part, and its bytes) and says its number and its fields.
 */
function readText(
    r: HelpReader,
    strings: Uint8Array,
    type: number,
    { unit, styles, refs }: TopicSource,
    startFont: number,
    picture: (at: number, data: Uint8Array) => { number: number; fields: Field[] }
): { text: string; length: number; unknown: number; pictures: number; paragraphs: HelpParagraph[]; block: HelpBlock; font: number; fields: Field[]; strings: Field[] } {
    const first = r.data;
    const units = unit === 0.5 ? 'half points' : 'twips (twentieths of a point)';
    const points = (v: number) => `${+(v * unit).toFixed(2)} points`;
    const measure = (about: string) => ({ show: points, note: `${about}, in ${units}.` });
    r.packed('signed long', 'Size', 'TopicSize', { show: bytesLabel, note: 'How big what follows the numbers at the start of this part is.' });
    const length =
        type === TEXT30
            ? 0
            : r.packed('word', 'Characters', 'TopicLength', { note: 'How many characters it has, with the 0 after each string and the hotspots in its pictures: what TOPICOFFSETs count.' });
    // A table row: how many columns, whether their widths are shares of the window's (0 and 2, after the narrowest it can
    // be) or fixed, then each column's width and the gap before it (the first's gap is the left margin). helpfile.txt has
    // the gap first, but real tables have widths of inches there and gaps of 5.5 points after, and helpdeco reads them so.
    // Microsoft's own PSS help has shares that are negative: what it meant by them isn't known, and they're kept as they
    // are, for the page to lay the table out itself.
    const columns: { width: number; gap: number }[] = [];
    let relative = false;
    if (type === TABLE) {
        const count = r.u8('Columns', 'NumberOfColumns');
        const kind = r.u8('Widths', 'TableType', {
            show: (v) => (v === 0 || v === 2 ? `${v}: fit the window` : v === 1 || v === 3 ? `${v}: fixed` : v),
            note: '0 and 2 for columns that are shares of the window’s width, 1 and 3 for columns of fixed widths.',
        });
        relative = kind === 0 || kind === 2;
        if (relative) r.i16('Narrowest', 'MinTableWidth', measure('The narrowest the table gets, however narrow the window is'));
        const share = { show: (v: number) => `${n(v)} of 32,767` };
        for (let i = 0; i < count && r.at + 4 <= first.length; i++) {
            r.group(`Column ${i + 1}`, `Column[${i}]`, () => {
                const width = r.i16('Width', 'ColWidth', relative ? { ...share, note: 'Its share of the window’s width.' } : measure('How wide it is'));
                const gap = r.i16(
                    'Gap',
                    'GapWidth',
                    relative ? { ...share, note: 'The space before it.' } : measure(i ? 'The space before it' : 'The space before it, which for the first column is the table’s left margin')
                );
                columns.push(relative ? { width, gap } : { width: width * unit, gap: gap * unit });
                return relative ? undefined : points(width);
            });
        }
    }
    let out = '';
    const cells: HelpParagraph[][] = columns.map(() => []);
    const paragraphs: HelpParagraph[] = [];
    const texts = new HelpReader(strings, 0, 0, r.quiet);
    let unknown = 0;
    let pictures = 0;
    // The font in use carries on from record to record, as helpdeco keeps it.
    let font = startFont;
    const put = (text: string) => {
        out += text;
    };

    /** A paragraph's layout: what follows, then each that does. */
    const readLayout = (): Omit<HelpParagraph, 'runs'> => {
        const layout: Omit<HelpParagraph, 'runs'> = { kind: 'paragraph' };
        r.group(
            'Paragraph layout',
            'Paragraphinfo',
            () => {
                r.u8('Not known', 'unknownUnsignedChar', { hex: true, note: 'Always 0 in the real files looked at.' });
                r.u8('Not known', 'unknownBiasedChar', { hex: true, note: 'Always 0x80 in the real files looked at.' });
                r.u16('Not known', 'id', { hex: true, note: 'Called an ID by helpfile.txt: what it’s for isn’t known.' });
                const bits = r.u16At(r.at);
                r.push(
                    flagsField('What it says', r.at + r.shift, 2, bits, LAYOUT, 'Which of these follow, in this order; what’s missing is 0. The last few are settings of their own.', 'bits', false)
                );
                r.at += 2;
                if (bits & 0x0400) layout.align = 'right';
                if (bits & 0x0800) layout.align = 'center';
                if (bits & 0x0001) r.packed('signed long', 'Not known', 'Unknown');
                if (bits & 0x0002) layout.spaceBefore = r.packed('short', 'Space above', 'SpacingAbove', measure('Space above the paragraph')) * unit;
                if (bits & 0x0004) layout.spaceAfter = r.packed('short', 'Space below', 'SpacingBelow', measure('Space below the paragraph')) * unit;
                if (bits & 0x0008)
                    layout.lineSpacing =
                        r.packed('short', 'Line spacing', 'SpacingLines', {
                            show: (v) => `${v < 0 ? 'exactly' : 'at least'} ${points(Math.abs(v))}`,
                            note: `How high its lines are, in ${units}: at least this, or when it’s negative exactly this.`,
                        }) * unit;
                if (bits & 0x0010) layout.indentLeft = r.packed('short', 'Left indent', 'LeftIndent', measure('How far in from the left it starts')) * unit;
                if (bits & 0x0020) layout.indentRight = r.packed('short', 'Right indent', 'RightIndent', measure('How far in from the right it ends')) * unit;
                if (bits & 0x0040)
                    layout.indentFirst =
                        r.packed('short', 'First line’s indent', 'FirstlineIndent', measure('How far in from the rest its first line starts: negative hangs it out to the left')) * unit;
                if (bits & 0x0100)
                    r.group('Border', 'Borderinfo', () => {
                        const x = r.u8At(r.at);
                        layout.border = { top: !!(x & 3), left: !!(x & 5), bottom: !!(x & 9), right: !!(x & 0x11), thick: !!(x & 0x20), double: !!(x & 0x40) };
                        r.push(flagsField('Sides', r.at + r.shift, 1, x, BORDER, 'Which sides have a line, and how it’s drawn.', 'BorderBox to BorderUnknown', false));
                        r.at++;
                        r.i16('Width', 'BorderWidth', measure('How far the line is from the text'));
                    });
                if (bits & 0x0200)
                    r.group('Tab stops', 'Tabinfo', () => {
                        layout.tabs = [];
                        const count = r.packed('short', 'Tab stops', 'NumberOfTabStops');
                        for (let i = count; i > 0 && r.at < first.length; i--) {
                            const stop = r.packed('word', 'Tab stop', 'TabStop', {
                                show: (v) => points(v & 0x3fff),
                                note: `How far from the left the text after a tab goes, in ${units}: the low 14 bits. 0x4000 says a kind follows.`,
                            });
                            const kind =
                                stop & 0x4000
                                    ? r.packed('word', 'Its kind', 'TabType', {
                                          show: (v) => ({ 1: 'right', 2: 'center' })[v] ?? v,
                                          note: 'Which part of the text lines up on it: 1 for its right end, 2 for its middle.',
                                      })
                                    : 0;
                            layout.tabs.push({ at: (stop & 0x3fff) * unit, align: kind === 1 ? 'right' : kind === 2 ? 'center' : 'left' });
                        }
                        return n(count);
                    });
            },
            'How the paragraph is laid out. Its numbers are short when they’re small: the lowest bit of each says whether it’s the longer form.'
        );
        return layout;
    };

    /** A code, as a field with what follows it. */
    const code = (name: string, value: string | undefined, note: string | undefined, rest?: () => string | void) =>
        r.group(
            name,
            h(r.u8At(r.at), 2),
            () => {
                if (!rest) {
                    r.at++;
                    return value;
                }
                r.u8('Code', 'Code', { hex: true });
                return rest() ?? value;
            },
            note
        );

    /** A paragraph (or a cell's): its layout, then each string and the code after it, to the end code. */
    const readParagraph = (into: HelpParagraph[]) => {
        const layout = readLayout();
        let current: HelpParagraph = { ...layout, runs: [] };
        into.push(current);
        let fresh = false;
        let link: HelpTarget | undefined;
        const run = (x: HelpRun) => {
            current.runs.push(x);
            fresh = false;
        };
        const hotspot = (popup: boolean, plain: boolean) => `${popup ? 'Popup' : 'Jump'}${plain ? ' (not underlined)' : ''}`;
        while (r.at < first.length) {
            const was = r.at;
            if (texts.at < strings.length) {
                // In a symbol font, its codes are shown as the characters they draw.
                const text = symbolText(texts.string(`String ${texts.fields.length + 1}`, 'STRINGZ', strings.length), styles[font]?.face ?? '');
                if (text) {
                    put(text);
                    run({ kind: 'text', text, font, ...(link && { link }) });
                }
            }
            const p = r.at;
            const c = first[p];
            if (c === 0xff) {
                code('End', undefined, type === TABLE ? 'The end of the cell’s codes.' : 'The end of the codes.');
                // A paragraph's end just before the record's (or the cell's) opens none.
                if (fresh) into.pop();
                break;
            }
            switch (c) {
                case 0x20:
                    code('Variable field', undefined, 'A field a multimedia title fills in as it runs: {vfld n}.', () => void r.i32('Number', 'vfldNumber'));
                    break;
                case 0x21:
                    code('Data type', undefined, 'Says what kind of text follows, for full-text search: {dtype n}.', () => void r.i16('Number', 'dtypeNumber'));
                    break;
                case 0x80:
                    code('Font', undefined, 'The text after it is in another font.', () => {
                        const name = (v: number) => (styles[v] ? describe(styles[v]) : 'one it doesn’t have');
                        font = r.u16('Font', 'FontNumber', { show: (v) => `${v}: ${name(v)}`, note: 'Its place in |FONT’s fonts, counting from 0.' });
                        return `${font}: ${name(font)}`;
                    });
                    break;
                case 0x81:
                    put('\n');
                    run({ kind: 'break' });
                    code('Line break', undefined, 'A new line in the same paragraph.');
                    break;
                case 0x82:
                    // In a table: the end of a paragraph in a cell, of the cell, or of the row.
                    if (type !== TABLE || first[p + 1] !== 0xff) put('\n');
                    else put(r.i16At(p + 2) === -1 ? '\n' : '\t');
                    // The next paragraph is laid out the same.
                    current = { ...layout, runs: [] };
                    into.push(current);
                    fresh = true;
                    code('End of paragraph', undefined, 'The next paragraph is laid out the same way.');
                    break;
                case 0x83:
                    put('\t');
                    run({ kind: 'tab' });
                    code('Tab', undefined, 'On to the next tab stop.');
                    break;
                case 0x86:
                case 0x87:
                case 0x88: {
                    const place = PLACES[c];
                    const kind = first[p + 1];
                    code(kind === 5 ? 'Window or button' : 'Picture', undefined, `Shown ${WHERE[place]}.`, () => {
                        r.u8('Kind', 'Type', {
                            show: (v) =>
                                v === 5 ? '5: a DLL’s window, a button or a media player' : v === 3 ? '3: a picture' : v === 0x22 ? '0x22: a picture, with how many hotspots it has' : h(v, 2),
                            note: '3 is Windows 3.0’s, 0x22 Windows 3.1’s and later.',
                        });
                        const size = r.packed('signed long', 'Size', 'PictureSize', { show: bytesLabel, note: 'How big what follows is, the count of hotspots left out.' });
                        if (kind === 0x22) r.packed('word', 'Hotspots', 'NumberOfHotspots', { note: 'How many places on the picture lead somewhere. Each counts as a character in TOPICOFFSETs.' });
                        const at = r.at;
                        const stop = Math.min(first.length, at + Math.max(0, size));
                        let about: string | undefined;
                        if (kind === 3 || kind === 0x22) {
                            pictures++;
                            if (r.u16At(at) === 0) {
                                const bm = r.u16At(at + 2);
                                put(`[picture ${bm}]`);
                                run({ kind: 'picture', bm, place, ...(link && { link }) });
                                about = `bm${bm}`;
                                if (stop >= at + 4) {
                                    r.u16('Where it’s kept', 'PictureIsEmbedded', { show: () => '0: in a file of its own', note: '0 for a picture in an internal file, 1 for one held here.' });
                                    r.u16('Picture', 'PictureNumber', { show: (v) => `${v}: the internal file |bm${v}` });
                                }
                            } else {
                                put('[picture]');
                                const held = first.subarray(at + 2, at + Math.max(2, size));
                                const kept = picture(at + 2, held);
                                run({ kind: 'picture', embedded: kept.number, place, ...(link && { link }) });
                                about = 'held here';
                                if (stop >= at + 2) {
                                    r.u16('Where it’s kept', 'PictureIsEmbedded', { show: (v) => `${v}: here`, note: '0 for a picture in an internal file, 1 for one held here.' });
                                    if (held.length)
                                        r.push({
                                            ...field('The picture', at + 2 + r.shift, held.length, bytesLabel(held.length), 'Laid out as a picture file is (SHG or MRB).', 'EmbeddedPicture'),
                                            children: kept.fields,
                                        });
                                }
                            }
                        } else if (kind === 5) {
                            const z = first.indexOf(0, at + 6);
                            const what = textOf(first.subarray(at + 6, z < 0 ? at + size : z));
                            const label = what.slice(1).split(',')[0];
                            const text = what.startsWith('!') ? (label ? `[button: ${label}]` : '[button]') : what.startsWith('*') ? '[media]' : `[window: ${what.split(',')[0]}]`;
                            put(text);
                            run({ kind: 'object', text });
                            about = text.slice(1, -1);
                            if (stop >= at + 6) {
                                r.bytes('Not known', 'unknown1 to unknown3', 6);
                                r.string(
                                    'What it is',
                                    'Embedded',
                                    stop,
                                    'For a button, ! and its label, then the macro it runs. For sound or video, * and how to play it, then the file. Otherwise the DLL, the kind of window it draws, and what to give it.'
                                );
                            }
                        }
                        r.bytes(r.at === at ? 'Data' : 'Unused', undefined, stop - r.at);
                        r.at = at + Math.max(0, size);
                        return about;
                    });
                    break;
                }
                case 0x89:
                    link = undefined;
                    code('End of hotspot', undefined, 'What’s after it leads nowhere.');
                    break;
                case 0x8c:
                    code('Hyphen that doesn’t break', undefined, 'The hyphen before it is never the end of a line.');
                    break;
                case 0x8b:
                    put(' ');
                    run({ kind: 'text', text: ' ', font, ...(link && { link }) });
                    code('Space that doesn’t break', undefined, 'A space that’s never the end of a line. It isn’t in the strings.');
                    break;
                case 0xc8:
                case 0xcc: {
                    const size = r.i16At(p + 1);
                    const z = first.indexOf(0, p + 3);
                    const stop = Math.min(first.length, p + 3 + Math.max(0, size));
                    const macro = textOf(first.subarray(p + 3, z < 0 || z > stop ? stop : z));
                    link = { popup: false, plain: c === 0xcc, macro };
                    code(`Macro${c === 0xcc ? ' (not underlined)' : ''}`, macro, 'A hotspot starts here: a click on the text after it runs a macro.', () => {
                        r.i16('Size', 'Length', { show: bytesLabel });
                        if (r.at < stop) r.string('Macro', 'MacroString', stop);
                        r.bytes('Unused', undefined, stop - r.at);
                        r.at = p + size + 3;
                    });
                    break;
                }
                case 0xe0:
                case 0xe1: {
                    // Windows 3.0's: a topic's number. In later files, a topic offset.
                    const to = r.u32At(p + 1);
                    const popup = c === 0xe0;
                    link = type === TEXT30 ? { popup, number: to } : { popup, offset: to };
                    code(hotspot(popup, false), undefined, LEADS(popup), () => {
                        if (type === TEXT30) r.i32('Leads to', 'TopicOffset', { show: (v) => `topic ${v}`, note: 'The topic’s number: its place in |TOMAP.' });
                        else r.u32('Leads to', 'TopicOffset', { hex: true, note: 'A TOPICOFFSET.' });
                        if (!r.quiet) refs.add(r.fields.at(-1)!, type === TEXT30 ? 'number' : 'offset', to);
                    });
                    break;
                }
                case 0xe2:
                case 0xe3:
                case 0xe6:
                case 0xe7: {
                    // A context name's hash; 0xE6 and 0xE7 without the green underline.
                    const popup = c === 0xe2 || c === 0xe6;
                    link = { popup, plain: c >= 0xe6, hash: r.u32At(p + 1) };
                    code(hotspot(popup, c >= 0xe6), undefined, LEADS(popup), () => leadsTo());
                    break;
                }
                case 0xea:
                case 0xeb:
                case 0xee:
                case 0xef: {
                    // Into another file or window: its size, the kind (0 none, 1 a window's number, 4 a file, 6 a
                    // window and a file), the context name's hash, then the window and the file.
                    const size = r.i16At(p + 1);
                    const kind = first[p + 3];
                    const stop = Math.min(first.length, p + 3 + Math.max(0, size));
                    const popup = c === 0xea || c === 0xee;
                    const to: HelpTarget = { popup, plain: c >= 0xee, hash: r.u32At(p + 4) };
                    link = to;
                    code(`${hotspot(popup, c >= 0xee)} elsewhere`, undefined, `${LEADS(popup)} It’s in another help file, or shown in another window.`, () => {
                        r.i16('Size', 'SizeOfFollowingStruct', { show: bytesLabel });
                        r.u8('Kind', 'Type', { show: (v) => ELSEWHERE[v] ?? v, note: 'What follows the topic.' });
                        if (kind === 4 || kind === 6) r.u32('Leads to', 'TopicOffset', { hex: true, note: 'The topic’s context name, as a hash, which is looked up in the other file’s |CONTEXT.' });
                        else leadsTo();
                        const string = (name: string, term: string) => {
                            const z = first.indexOf(0, r.at);
                            const text = textOf(first.subarray(r.at, z < 0 || z > stop ? stop : z));
                            if (r.at < stop) r.string(name, term, stop);
                            return text;
                        };
                        if (kind === 1) {
                            to.window = `${first[p + 8]}`;
                            if (r.at < stop) r.u8('Window', 'WindowNumber', { note: 'Which of |SYSTEM’s windows, counting from 0.' });
                        } else if (kind === 4) to.file = string('File', 'NameOfExternalFile');
                        else if (kind === 6) {
                            // helpfile.txt has the file first; files have the window first, as helpdeco's source reads them.
                            to.window = string('Window', 'WindowName');
                            to.file = string('File', 'NameOfExternalFile');
                        }
                        r.bytes('Unused', undefined, stop - r.at);
                        r.at = p + size + 3;
                        return to.file || (to.window !== undefined ? `window ${to.window}` : undefined);
                    });
                    break;
                }
                default:
                    unknown++;
                    code('Code not known', h(c, 2), undefined);
            }
            // A length from the file that doesn't move on (0, or negative) would go round for ever.
            if (r.at <= was) {
                unknown++;
                r.at = first.length;
            }
        }
        if (type !== TABLE) put('\n');
    };
    /** The topic a hotspot leads to, by its context name's hash. */
    const leadsTo = () => {
        const v = r.u32('Leads to', 'TopicOffset', { hex: true, note: 'The topic’s context name, as a hash: |CONTEXT says where the topic with that hash is.' });
        if (!r.quiet) refs.add(r.fields.at(-1)!, 'hash', v);
    };

    if (type !== TABLE) {
        if (r.at < first.length) readParagraph(paragraphs);
    } else
        while (r.at < first.length) {
            const column = r.i16At(r.at);
            if (column === -1) {
                r.i16('End of the row', 'column', { note: '-1 instead of a column’s number: there are no more cells.' });
                break;
            }
            // A column the row doesn't have goes in its last.
            const into = cells[column] ?? cells.at(-1) ?? (cells[0] = []);
            r.group(`Cell in column ${column + 1}`, 'struct', () => {
                r.i16('Column', 'column', { note: 'Which column the cell is in, counting from 0.' });
                r.i16('Not known', 'unknown', { hex: true });
                r.u8('Not known', 'always0', { hex: true, note: 'helpfile.txt calls it always 0; real files have 0x80.' });
                readParagraph(into);
            });
        }
    r.bytes('Unused', undefined, first.length - r.at);
    const block: HelpBlock = type === TABLE ? { kind: 'table', columns, relative, rows: [Array.from(cells, (c) => c ?? [])] } : (paragraphs[0] ?? { kind: 'paragraph', runs: [] });
    return { text: out, length, unknown, pictures, paragraphs, block, font, fields: r.fields, strings: texts.fields };
}

const LEADS = (popup: boolean) => `A hotspot starts here: a click on the text after it ${popup ? 'shows a topic in a small window over this one' : 'opens another topic'}.`;
const ELSEWHERE: Record<number, string> = { 0: '0: nothing', 1: '1: a window’s number', 4: '4: a file', 6: '6: a window and a file' };
