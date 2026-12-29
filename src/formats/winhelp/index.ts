import { Bytes, bytesLabel, field, fillGaps } from '../../core/bytes';
import { Budget, plural, quoted, textOf } from '../../core/field-reader';
import { append } from '../../core/math';
import type { Entry, Field, FormatParser, Preview, TableRow } from '../../core/types';
import { MetafileDrawer } from '../metafile/inside';
import { buildDocument } from './document';
import { type HelpFonts, readFonts } from './font';
import {
    type Keyword,
    type Part,
    readAnnotationLinks,
    readAnnotationVersion,
    readCatalog,
    readCharacterTable,
    readContextMap,
    readContexts,
    readDirectory,
    readGroup,
    readKeywordMacros,
    readKeywordMap,
    readKeywords,
    readKeywordTopics,
    readMacros,
    readOtherTree,
    readTopicMap,
    readTopicTexts,
    readTopicWindows,
} from './indexes';
import { readHallPhrases, readPhrases, type Phrases } from './phrases';
import { type HelpPicture, pictureShown, readPictures } from './pictures';
import { sniffWinHelp } from './sniff';
import { compilerOf, readSystem, type HelpSystem } from './system';
import { type HeldPicture, readTopics, type Topic, type Topics } from './topics';
import { HelpReader, References } from './values';

/**
 * Windows Help files (.hlp, WinHelp, 1990–2006): the help of Windows 3.x and 95 programs, Westwood Chat's and Internet
 * Explorer 3's among them. A small file system: a 16-byte header (0x00035F3F, where the directory is, the first free
 * block, the file's size), then internal files, each a 9-byte header (the space it has, the space it uses, flags) and
 * its bytes, found by name in the directory, a B+ tree. |SYSTEM says what it is; |TOPIC holds the topics, |Phrases or
 * |PhrIndex and |PhrImage the phrases their text is shortened with; |TTLBTREE, |CONTEXT and |KWBTREE index the
 * titles, the context names (by hash) and the keywords; |bm0, |bm1... are its pictures. Annotations (.ann) and the
 * index WinHelp builds (.gid) are the same file system with other files in it.
 *
 * Microsoft never published it. This follows helpdeco's helpfile.txt (Manfred Winterhoff, 1997, after Pete Davis's
 * "The Windows Help File Format", Dr. Dobb's Journal, 1993: https://github.com/joncampbell123/helpdeco), whose names for
 * the parts are the fields' terms, and helpdeco's source (GPL 2 or later) where the description leaves a doubt;
 * helpdeco, built from it, is what the topics and pictures were checked against.
 */

interface InternalFile {
    name: string;
    /** Where its 9-byte header is, and its bytes. */
    at: number;
    contentAt: number;
    end: number;
    reserved: number;
}

/** A topic's title, or for one without (a popup, often), its first line. */
const nameOf = (t: Topic) => t.title || `untitled: ${(t.text.split('\n').find((l) => l.trim()) ?? '').trim().slice(0, 60) || 'empty'}`;
/** What each internal file holds, in words, and what it's for. */
const ABOUT: Record<string, [string, string]> = {
    '|SYSTEM': ['What the help file is: its title, copyright, windows, macros', 'WinHelp reads it first: it says which compiler made the file, and how the topics are packed.'],
    '|TOPIC': ['The topics', 'Every topic’s text and layout, one after another as a chain of records.'],
    '|Phrases': ['Phrases the topics’ text is shortened with', 'Phrases used often in the text are kept here once. The text has a phrase’s number in its place.'],
    '|PhrIndex': ['Where each phrase is (Hall compression)', 'How long each phrase in |PhrImage is, packed bit by bit.'],
    '|PhrImage': ['The phrases (Hall compression)', 'Phrases used often in the text, one after another. The text has a phrase’s number in its place.'],
    '|FONT': ['The fonts the topics use', 'The text gives a font by its number in this list.'],
    '|CONTEXT': ['Context names (by hash) and the topics they lead to', 'Jumps name a topic by the hash of its context name: this says where that topic is.'],
    '|CTXOMAP': ['Numbers programs ask for help by, and their topics', 'From the [MAP] section of the help project. A program asks WinHelp for a number, and this says which topic to show.'],
    '|TTLBTREE': ['Topic titles', 'The titles WinHelp lists when it’s searched.'],
    '|KWBTREE': ['Keywords (the index)', 'The words listed in the Index or Search window. |KWDATA has the topics each leads to.'],
    '|KWDATA': ['The topics each keyword leads to', 'Where topics are, 4 bytes each. A keyword in |KWBTREE says where its own begin and how many there are.'],
    '|KWMAP': ['Where each keyword is, for scrolling the index', 'Which keyword each page of |KWBTREE starts with.'],
    '|TOMAP': ['Where each topic is (Windows 3.0)', 'Windows 3.0’s jumps name a topic by its number, counted from 16: this says where it is.'],
    '|VIOLA': ['The window each topic opens in', 'For topics given a window of their own in the help project.'],
    '|Petra': ['The source files each topic was compiled from', 'Kept when the compiler was asked to (its /a option), for tracing a topic back to its source.'],
    '|TopicId': ['Each topic’s context name', 'Kept when the compiler was asked to (its /a option). Other help files have only the names’ hashes.'],
    '|Rose': ['Keywords that run macros', 'From the [MACROS] section of the help project: choosing one of these runs a macro rather than opening a topic.'],
    '|CATALOG': ['Where each topic is, in order (MediaView)', 'Lets a multimedia title go from each topic to the next.'],
    '|MVCHARTAB': ['A table of characters (MediaView)', 'How to sort each character, and what it is on a Macintosh.'],
    '|CntJump': ['Where the contents file’s entries lead (.gid)', 'WinHelp’s copy of the jumps in the .cnt file, so that it needn’t be read again.'],
    '|CntText': ['The contents file’s titles (.gid)', 'WinHelp’s copy of the titles in the .cnt file.'],
    '|WinPos': ['Where the windows were (.gid)', 'helpfile.txt’s author only saw it empty.'],
    '@VERSION': ['The annotation file’s version', 'Annotations are notes a reader adds to topics. WinHelp keeps them in a file of their own.'],
    '@LINK': ['The topics that have an annotation', 'Each one’s text is in a file named after where the topic is, such as 12345!0.'],
};

/**
 * RoboHELP's stamp (Blue Sky Software's help-writing tool): 72 bytes after the help file, past the size its header
 * says, from 0xA72E to 0xA72E again, holding who the copy was registered to and "RoboHELP", each byte inverted. Worked
 * out from Westwood Chat's help files and RealAudio's, which have it; nothing describes it. The name, or null.
 */
function roboHelp(data: Uint8Array, at: number): { name: string; nameSize: number } | null {
    const tag = (p: number) => data[p] === 0x2e && data[p + 1] === 0xa7 && data[p + 2] === 0 && data[p + 3] === 0;
    if (at + 72 !== data.length || !tag(at) || !tag(at + 68)) return null;
    const inverted = (from: number, to: number) => String.fromCharCode(...[...data.subarray(from, to)].map((v) => v ^ 0xff));
    if (inverted(at + 36, at + 44) !== 'RoboHELP') return null;
    const stop = data.indexOf(0xff, at + 4);
    const to = stop < 0 || stop > at + 36 ? at + 36 : stop;
    return { name: textOf(data.subarray(at + 4, to).map((v) => v ^ 0xff)), nameSize: Math.min(to + 1, at + 36) - at - 4 };
}

const parser: FormatParser = {
    parse(data, context) {
        if (!sniffWinHelp(data)) throw new Error('This isn’t a Windows Help file: it doesn’t start with 0x00035F3F and a directory that fits in it.');
        const b = new Bytes(data);
        const warnings: string[] = [];
        const say = (list: string[]) => warnings.push(...list);
        const directoryAt = b.u32(4);
        const freeAt = b.i32(8);
        const size = b.u32(12);
        const stamped = roboHelp(data, size);
        const stamp = stamped?.name;
        const budget = new Budget();
        const refs = new References();
        if (size !== data.length && !stamp)
            warnings.push(
                size > data.length
                    ? `It says it’s ${bytesLabel(size)}, but the file is ${bytesLabel(data.length)}: it’s been cut short.`
                    : `It says it’s ${bytesLabel(size)}, less than the file’s ${bytesLabel(data.length)}.`
            );
        const end = stamp ? data.length : Math.min(size, data.length);
        const header = new HelpReader(data, 0);
        const place = (none: string) => (v: number) => (v === -1 ? none : v.toLocaleString('en-US'));
        header.group(
            'Header',
            undefined,
            () => {
                header.u32('Signature', 'Magic', { hex: true, note: 'Every Windows Help file starts with 0x00035F3F, which is “?_” and two more bytes.' });
                header.u32('Directory at', 'DirectoryStart', { note: 'Where the directory of internal files is, from the start of the file.' });
                header.i32('First free block', 'FirstFreeBlock', { show: place('none'), note: 'Where the first unused stretch of the file is, or -1 when there’s none.' });
                header.u32('Size', 'EntireFileSize', { show: bytesLabel, note: 'How big the whole help file is.' });
            },
            'A help file is a small file system: this says where its directory is, and the directory says where each file in it is.'
        );
        const fields: Field[] = header.fields;
        const share = <T>(name: string, at: number, stop: number, read: (p: Part) => T): T => read({ data, at, end: stop, name, budget, refs, old });
        /** Windows 3.0's, once |SYSTEM is read. */
        let old = false;

        /** An internal file's 9-byte header at `at`: its space, its bytes, and the field for it. */
        const internal = (name: string, at: number, about: string, note: string | undefined, inside: (contentAt: number, end: number) => Field[] = () => []): InternalFile | null => {
            if (at < 16 || at + 9 > end) {
                warnings.push(`Its directory says ${name} is at ${at.toLocaleString('en-US')}, outside the file.`);
                return null;
            }
            const reserved = b.u32(at);
            const used = b.u32(at + 4);
            const contentAt = at + 9;
            let stop = contentAt + used;
            if (stop > end || used + 9 > reserved) {
                warnings.push(`${name} is said to use ${bytesLabel(used)}${stop > end ? ', past the end of the file' : `, more than the ${bytesLabel(reserved)} it has`}.`);
                stop = Math.min(stop, end);
            }
            const kept = Math.min(at + Math.max(reserved, 9 + used), end);
            const r = new HelpReader(data, at);
            const whole = !budget.open;
            r.group('Internal file’s header', 'FILEHEADER', () => {
                r.u32('Space', 'ReservedSpace', { show: bytesLabel, note: 'How much of the help file it has, this header included.' });
                r.u32('Used', 'UsedSpace', { show: bytesLabel, note: 'How big the internal file itself is.' });
                r.u8('Flags', 'FileFlags', { hex: true, note: 'What they say isn’t known: helpfile.txt has 4 as usual, and many files have 0.' });
                return `${bytesLabel(used)} of ${bytesLabel(reserved)} used`;
            });
            if (!whole) budget.take(...r.fields);
            const children: Field[] = [...r.fields, ...fillGaps(data, inside(contentAt, stop), contentAt, stop, 'Data')];
            if (children.length === 1 && stop > contentAt) children.push(field('Data', contentAt, stop - contentAt, bytesLabel(stop - contentAt)));
            if (kept > stop) children.push(field('Free space', stop, kept - stop, bytesLabel(kept - stop), 'Space it has and doesn’t use.', 'FreeSpace'));
            fields.push({ ...field(name, at, kept - at, about, note), ...(whole && children.length < 4 ? {} : { children }) });
            return { name, at, contentAt, end: stop, reserved };
        };

        // The directory: each internal file's name and where its header is.
        const files = new Map<string, InternalFile>();
        const listed: { name: string; at: number }[] = [];
        internal('Directory', directoryAt, 'Each internal file’s name and where it is', 'An internal file like the others, but one the header leads to.', (from, to) => {
            const tree = share('Directory', from, to, readDirectory);
            listed.push(...tree.entries);
            say(tree.problems);
            return tree.fields;
        });
        if (!listed.length) throw new Error('This isn’t a Windows Help file: its directory lists no files.');

        // Each internal file, read for what it holds.
        let system: HelpSystem | null = null;
        const raw = new Map(listed.map((f) => [f.name, f.at]));
        for (const { name, at } of listed) {
            if (name === '|SYSTEM') {
                const f = internal(name, at, ...ABOUT[name], (from, to) => {
                    system = readSystem(data, from, to, budget, refs);
                    say(system.problems);
                    return system.fields;
                });
                if (f) files.set(name, f);
            }
        }
        const sys = system as HelpSystem | null;
        old = !!sys && sys.minor <= 16;
        let fonts: HelpFonts | null = null;
        if (raw.has('|FONT')) {
            const f = internal('|FONT', raw.get('|FONT')!, ...ABOUT['|FONT'], (from, to) => {
                fonts = readFonts(data, from, to, budget);
                say(fonts.problems);
                return fonts.fields;
            });
            if (f) files.set('|FONT', f);
        }
        const fontList = fonts as HelpFonts | null;
        let phrases: Phrases | null = null;
        if (raw.has('|Phrases')) {
            const f = internal('|Phrases', raw.get('|Phrases')!, ...ABOUT['|Phrases'], (from, to) => {
                phrases = readPhrases(data, from, to, !old, budget);
                say(phrases.problems);
                return phrases.fields;
            });
            if (f) files.set('|Phrases', f);
        } else if (raw.has('|PhrIndex') && raw.has('|PhrImage')) {
            const image = internal('|PhrImage', raw.get('|PhrImage')!, ...ABOUT['|PhrImage']);
            if (image) {
                const imageField = fields.at(-1)!;
                files.set('|PhrImage', image);
                const f = internal('|PhrIndex', raw.get('|PhrIndex')!, ...ABOUT['|PhrIndex'], (from, to) => {
                    phrases = readHallPhrases(data, from, to, image.contentAt, image.end, budget);
                    say(phrases.problems);
                    return phrases.fields;
                });
                if (f) files.set('|PhrIndex', f);
                const inside = (phrases as Phrases | null)?.imageFields;
                if (inside?.length && imageField.children) imageField.children.splice(1, 1, ...fillGaps(data, inside, image.contentAt, image.end, 'Data'));
            }
        }

        let topics: Topic[] = [];
        let endOffset = -1;
        let shown: Topics['show'] | null = null;
        const embedded: HeldPicture[] = [];
        const titles = new Map<number, string>();
        const contexts: { hash: number; offset: number }[] = [];
        const keywords: Keyword[] = [];
        const maps: { id: number; offset: number }[] = [];
        let numbers: number[] = [];
        const macros: string[] = [];
        const pictures: { name: string; picture: HelpPicture }[] = [];
        const drawer = new MetafileDrawer();
        const keywordData = new Map<string, InternalFile>();
        /** An internal file read by one of the readers in indexes.ts. */
        const part = (name: string, at: number, about: [string, string | undefined], read: (p: Part) => Field[]) => internal(name, at, ...about, (from, to) => share(name, from, to, read));
        /** The fields of a tree, whose entries go to `take`. */
        const treeOf =
            <T>(read: (p: Part) => { entries: T[]; fields: Field[]; problems: string[] }, take?: (entries: T[]) => void) =>
            (p: Part) => {
                const t = read(p);
                say(t.problems);
                take?.(t.entries);
                return t.fields;
            };
        const isPicture = (name: string) => /^\|?bm\d+$/.test(name);
        const isData = (name: string) => /^\|[A-Za-z0-9]K?WDATA$/.test(name);
        // |KWDATA after the indexes whose keywords its topics are for.
        for (const { name, at } of [...listed.filter((f) => !isData(f.name)), ...listed.filter((f) => isData(f.name))]) {
            if (files.has(name) || name === '|PhrImage' || name === '|PhrIndex') continue;
            let f: InternalFile | null = null;
            const about: [string, string | undefined] = Object.hasOwn(ABOUT, name)
                ? ABOUT[name]
                : /^\d+!\d+$/.test(name)
                  ? ['An annotation’s text', 'The note itself, as plain text. The file is named after where its topic is.']
                  : name.startsWith('|')
                    ? ['An internal file this reader doesn’t know', undefined]
                    : ['A file kept in it (baggage)', 'Help files can hold any other file for their macros and DLLs to use: listed under Contents, to open on its own.'];
            if (name === '|TOPIC') {
                f = internal(name, at, ...about, (from, to) => {
                    if (!sys) {
                        warnings.push('It has topics but no |SYSTEM file to say how they’re packed: they aren’t read.');
                        return [];
                    }
                    // The topics can take every field there is: some are kept for the pictures, which come after.
                    const kept = Math.min(8000, 100 * listed.filter((l) => isPicture(l.name)).length);
                    budget.left -= kept;
                    const t = readTopics(data, from, to, { minor: sys.minor, flags: sys.flags, phrases, styles: fontList?.styles ?? [], unit: fontList?.unit ?? 0.5, budget, refs, drawer });
                    budget.left += kept;
                    topics = t.topics;
                    endOffset = t.endOffset;
                    shown = t.show;
                    embedded.push(...t.embedded);
                    say(t.problems);
                    return t.fields;
                });
            } else if (name === '|TTLBTREE')
                f = part(
                    name,
                    at,
                    about,
                    treeOf(
                        (p) => readTopicTexts(p, 'Title', 'TopicTitle', 'TTLBTREELEAFENTRY'),
                        (list) => list.forEach((v) => titles.set(v.offset, v.text))
                    )
                );
            else if (name === '|TopicId')
                f = part(
                    name,
                    at,
                    about,
                    treeOf((p) => readTopicTexts(p, 'Context name', 'ContextName', 'TopicIdLEAFENTRY'))
                );
            else if (name === '|Petra')
                f = part(
                    name,
                    at,
                    about,
                    treeOf((p) => readTopicTexts(p, 'Source file', 'RTFSourceFileName', 'PetraLEAFENTRY'))
                );
            else if (name === '|CONTEXT')
                f = part(
                    name,
                    at,
                    about,
                    treeOf(readContexts, (list) => append(contexts, list))
                );
            else if (name === '|VIOLA')
                f = part(
                    name,
                    at,
                    about,
                    treeOf((p) => readTopicWindows(p, sys?.windows.map((w) => w.name) ?? []))
                );
            else if (name === '|Rose') f = part(name, at, about, treeOf(readKeywordMacros));
            else if (/^\|[A-Za-z0-9]K?WBTREE$/.test(name)) {
                const index = name.slice(1, -6);
                f = part(
                    name,
                    at,
                    name === '|KWBTREE' ? about : [`Keywords of the index ${name[1]}`, `An index of the help file’s own, beside the usual one. |${index}WDATA has the topics each keyword leads to.`],
                    treeOf(
                        (p) => readKeywords(p, index),
                        (list) => append(keywords, list)
                    )
                );
            } else if (isData(name)) {
                // |KWDATA for |KWBTREE's keywords: both by the index's letter, "K" (or "A", or a multimedia file's "0K").
                const index = name.slice(1, -5);
                f = part(name, at, name === '|KWDATA' ? about : [`The topics each keyword of the index ${name[1]} leads to`, ABOUT['|KWDATA'][1].replace('|KWBTREE', `|${index}WBTREE`)], (p) =>
                    readKeywordTopics(
                        p,
                        keywords.filter((k) => k.index === index)
                    )
                );
                if (f) keywordData.set(index, f);
            } else if (/^\|[A-Za-z0-9]K?WMAP$/.test(name)) {
                f = part(name, at, name === '|KWMAP' ? about : [`Where each keyword of the index ${name[1]} is, for scrolling it`, undefined], readKeywordMap);
            } else if (name === '|CTXOMAP')
                f = part(name, at, about, (p) => {
                    const t = readContextMap(p);
                    append(maps, t.maps);
                    return t.fields;
                });
            else if (name === '|TOMAP')
                f = part(name, at, about, (p) => {
                    const t = readTopicMap(p);
                    numbers = t.positions;
                    return t.fields;
                });
            else if (/^\|CF\d+$/.test(name))
                f = part(name, at, [`Macros of a [CONFIG:${name.slice(3)}] section`, 'Run when the window with this number opens, in the order they’re in.'], (p) => {
                    const t = readMacros(p);
                    append(macros, t.macros);
                    return t.fields;
                });
            else if (isPicture(name))
                f = internal(name, at, 'A picture', 'One the topics show by its number, kept once however many topics show it.', (from, to) => {
                    const r = readPictures(data, from, to, name.replace('|', ''), budget, refs, drawer);
                    if (budget.open) budget.take(...r.fields);
                    else for (const part of r.fields) part.children = undefined;
                    say(r.problems);
                    for (const picture of r.pictures) pictures.push({ name: name.replace('|', ''), picture });
                    return r.fields;
                });
            else if (name === '|CATALOG') f = part(name, at, about, readCatalog);
            else if (name === '@VERSION') f = part(name, at, about, readAnnotationVersion);
            else if (name === '@LINK') f = part(name, at, about, readAnnotationLinks);
            else {
                // MediaView's own kinds by how they start; anything else named as WinHelp's, when it's a B+ tree, by its letters.
                const start = at + 13 <= end ? b.u32(at + 9) : 0;
                if (start === 0x000a3333 && /\.grp$/i.test(name))
                    f = part(name, at, ['A group of topics (MediaView)', 'Topics that belong together, for searching or paging through only those.'], readGroup);
                else if ((start & 0xffff) === 0x5555 && (name === '|MVCHARTAB' || /\.tbl$/i.test(name))) f = part(name, at, ABOUT['|MVCHARTAB'], readCharacterTable);
                else if ((start & 0xffff) === 0x293b && name.startsWith('|'))
                    f = part(name, at, about, (p) => {
                        const t = readOtherTree(p);
                        if (t) say(t.problems);
                        return t?.fields ?? [];
                    });
                else f = internal(name, at, ...about);
            }
            if (f) files.set(name, f);
        }

        if (stamped) {
            const r = new HelpReader(data, size);
            const tag = { hex: true, note: '0xA72E, here and at the stamp’s other end.' };
            r.u32('Start mark', undefined, tag);
            r.push(field('Registered to', r.at, stamped.nameSize, stamped.name || '(no name)', 'Who RoboHELP was registered to, each byte inverted.'));
            r.at += stamped.nameSize;
            r.bytes('Unused', undefined, size + 36 - r.at, 'The rest of the 32 bytes for the name.');
            r.push(field('Tool', r.at, 8, 'RoboHELP', 'Each byte inverted.'));
            r.at += 8;
            r.bytes('Not known', undefined, 24);
            r.u32('End mark', undefined, tag);
            fields.push({
                name: 'RoboHELP’s stamp',
                offset: size,
                length: 72,
                value: `registered to ${quoted(stamped.name)}`,
                note: 'Added after the help file by RoboHELP, the tool it was written with: who the copy was registered to, and its name, each byte inverted.',
                children: r.fields,
            });
        }

        // The free list: blocks the compiler left unused, each saying how big it is and where the next is.
        const freeSeen = new Set<number>();
        for (let p = freeAt; p !== -1 && p >= 16 && p + 8 <= end && !freeSeen.has(p) && freeSeen.size < 100000;) {
            freeSeen.add(p);
            const space = b.u32(p);
            const length = Math.min(Math.max(8, space), end - p);
            if (!budget.open) fields.push(field('Free block', p, length, bytesLabel(space), undefined, 'FREEHEADER'));
            else {
                const r = new HelpReader(data, p);
                r.u32('Size', 'FreeSpace', { show: bytesLabel, note: 'How big the unused stretch is, these 8 bytes included.' });
                r.i32('Next free block', 'NextFreeBlock', { show: place('none'), note: 'Where the next one is, or -1 for the last.' });
                r.bytes('Unused', 'Unused', length - 8, 'Not cleared: it can still have what was here before.');
                const f: Field = { ...field('Free block', p, length, bytesLabel(space), 'A stretch of the file no internal file has. Each leads to the next.', 'FREEHEADER'), children: r.fields };
                budget.take(f);
                fields.push(f);
            }
            p = b.i32(p + 4);
        }

        // What leads where: topics in order of where they start, and the topic an offset is in.
        const sorted = topics.toSorted((x, y) => x.offset - y.offset);
        const topicAt = (offset: number) => {
            let lo = 0;
            let hi = sorted.length - 1;
            let hit: Topic | null = null;
            while (lo <= hi) {
                const mid = (lo + hi) >> 1;
                if (sorted[mid].offset <= offset) {
                    hit = sorted[mid];
                    lo = mid + 1;
                } else hi = mid - 1;
            }
            return hit;
        };
        const byPosition = topics.toSorted((x, y) => x.position - y.position);
        const topicFrom = (position: number) => {
            let lo = 0;
            let hi = byPosition.length;
            while (lo < hi) {
                const mid = (lo + hi) >> 1;
                if (byPosition[mid].position <= position) lo = mid + 1;
                else hi = mid;
            }
            return byPosition[lo - 1] ?? null;
        };
        if (topics.length) {
            // The title index has one more, empty, where the chain of records ends.
            const starts = new Set(topics.map((t) => t.offset));
            const lost = [...titles].filter(([o, text]) => !starts.has(o) && !(o === endOffset && !text)).length;
            if (lost) warnings.push(`${plural(lost, 'title')} in its title index ${lost === 1 ? 'points' : 'point'} where no topic starts.`);
            for (const t of topics) if (!t.title && titles.has(t.offset)) t.title = titles.get(t.offset)!;
        }
        // Each keyword's topics, from its data file.
        const keywordRows: TableRow[] = [];
        for (const k of keywords) {
            const file = k.listAt < 0 ? undefined : keywordData.get(k.index);
            const leads: string[] = [];
            if (file)
                for (let i = 0; i < k.count && file.contentAt + k.listAt + i * 4 + 4 <= file.end; i++) leads.push(((t) => (t ? nameOf(t) : '?'))(topicAt(b.u32(file.contentAt + k.listAt + i * 4))));
            keywordRows.push({ group: k.index === 'K' ? 'Keywords' : `Index ${k.index}`, cells: { keyword: k.keyword, topics: leads.join(', ') || `${k.count}` } });
        }

        // Everything that leads to a topic can now be named, and the topics' own records shown with those names.
        const named = (t: Topic | null | undefined) => (t ? nameOf(t) : null);
        const hashes = new Map(contexts.map((c) => [c.hash, c.offset]));
        const names = {
            offset: (v: number) => named(topicAt(v)),
            position: (v: number) => named(topicFrom(v)),
            hash: (v: number) => (hashes.has(v) ? named(topicAt(hashes.get(v)!)) : null),
            number: (v: number) => (numbers[v] ? named(topicFrom(numbers[v])) : null),
        };
        const show = shown as Topics['show'] | null;
        if (show) show(() => refs.resolve(names));
        else refs.resolve(names);

        // What to show: the topics as WinHelp laid them out, the keywords, the pictures.
        const items: { title: string; preview: Preview }[] = [];
        const contents = sys?.contents !== undefined ? topicAt(sys.contents) : old && numbers[0] ? topicFrom(numbers[0]) : null;
        if (topics.length) {
            const doc = buildDocument({
                title: sys?.title || (context.name ?? 'Help').replace(/^.*[\\/]/, ''),
                topics,
                start: contents ? topics.indexOf(contents) : 0,
                nameOf,
                topicAt,
                contexts,
                numbers,
                styles: fontList?.styles ?? [],
                pictures,
                bmFiles: new Set(listed.filter((l) => /^\|?bm\d+$/.test(l.name)).map((l) => Number(l.name.replace(/^\D+/, '')))),
                embedded,
                window: sys?.windows.find((w) => w.name.toLowerCase() === 'main') ?? sys?.windows.find((w) => !w.name),
            });
            say(doc.problems);
            items.push({ title: `Topics (${topics.length.toLocaleString('en-US')})`, preview: doc.preview });
        }
        if (keywordRows.length)
            items.push({
                title: `Index (${plural(keywordRows.length, 'keyword')})`,
                preview: {
                    kind: 'table',
                    columns: [
                        { key: 'keyword', label: 'Keyword' },
                        { key: 'topics', label: 'Topics' },
                    ],
                    groups: [...new Set(keywordRows.map((r) => r.group))],
                    rows: keywordRows,
                },
            });
        for (const { name, picture } of pictures)
            if (picture.rgba || picture.drawing)
                items.push({
                    title: `${name}: ${picture.width} × ${picture.height}, ${picture.about}${picture.hotspots.length ? `, ${plural(picture.hotspots.length, 'hotspot')}` : ''}`,
                    preview: pictureShown(picture)!,
                });

        const stem = (context.name ?? context.label ?? 'help').replace(/^.*[\\/]/, '').replace(/\.[^.]*$/, '');
        const entries: Entry[] = [];
        if (topics.length) {
            const text = new TextEncoder().encode(topics.map((t) => `■ ${nameOf(t)}\r\n\r\n${t.text.replace(/\n/g, '\r\n')}`).join('\r\n\r\n\r\n'));
            entries.push({ name: null, label: `${stem}-topics.txt`, offset: files.get('|TOPIC')?.contentAt ?? 0, size: text.length, data: text, meta: { Type: 'The topics, as text' } });
        }
        for (const { name, picture } of pictures)
            if (picture.file)
                entries.push({
                    name: null,
                    label: `${stem}-${name}.${picture.kind === 'bitmap' ? 'bmp' : 'wmf'}`,
                    offset: files.get(`|${name}`)?.contentAt ?? files.get(name)?.contentAt ?? 0,
                    size: picture.file.length,
                    data: picture.file,
                    meta: { Type: `Picture ${name}` },
                });
        if (sys?.icon) entries.push({ name: null, label: `${stem}-icon.ico`, offset: 0, size: sys.icon.length, data: sys.icon, format: 'ico' });
        embedded.forEach((e, i) => entries.push({ name: null, label: `${stem}-picture-${i + 1}.shg`, offset: 0, size: e.data.length, data: e.data, meta: { Type: `In the topic “${e.topic}”` } }));
        const order = [...new Set(['|SYSTEM', '|FONT', '|Phrases', '|PhrImage', '|PhrIndex', ...listed.map((f) => f.name)])];
        for (const f of order.flatMap((name) => files.get(name) ?? []))
            if (f.name !== 'Directory')
                entries.push({
                    name: null,
                    label: `${f.name.replace(/^\|/, '')}.bin`,
                    offset: f.contentAt,
                    size: f.end - f.contentAt,
                    data: data.subarray(f.contentAt, f.end),
                    meta: { Type: f.name.startsWith('|') ? 'Internal file' : 'Baggage' },
                });

        const title = sys ? `Windows Help file (${compilerOf(sys.minor)})` : 'Windows Help file system (annotations, or WinHelp’s index)';
        return {
            title,
            summary: [
                ...(sys?.title ? [['Title', sys.title] as [string, string]] : []),
                ...(sys?.copyright ? [['Copyright', sys.copyright] as [string, string]] : []),
                ...(sys?.made ? [['Made', `${sys.made}${stamp ? `, with RoboHELP (registered to “${stamp}”)` : ''}`] as [string, string]] : []),
                ...(topics.length ? [['Topics', `${topics.length.toLocaleString('en-US')}${contents ? `, opening at “${nameOf(contents)}”` : ''}`] as [string, string]] : []),
                ...(keywordRows.length ? [['Index', plural(keywordRows.length, 'keyword')] as [string, string]] : []),
                ...(pictures.length ? [['Pictures', `${pictures.length}`] as [string, string]] : []),
                ...(phrases
                    ? [
                          [
                              'Compression',
                              `${(phrases as Phrases).hall ? 'Hall' : 'phrases'} (${plural((phrases as Phrases).list.length, 'phrase')})${sys && (sys.flags === 4 || sys.flags === 8) ? ', LZ77' : ''}`,
                          ] as [string, string],
                      ]
                    : sys && (sys.flags === 4 || sys.flags === 8)
                      ? [['Compression', 'LZ77'] as [string, string]]
                      : []),
                ...(sys?.windows.length ? [['Windows', sys.windows.map((w) => w.name || 'main').join(', ')] as [string, string]] : []),
                ...(sys?.macros.length || macros.length ? [['Macros on opening', [...(sys?.macros ?? []), ...macros].join('; ')] as [string, string]] : []),
                ...(contexts.length
                    ? [['Context names', `${contexts.length.toLocaleString('en-US')} (as hashes)${maps.length ? `, ${plural(maps.length, 'map number')}` : ''}`] as [string, string]]
                    : []),
                ['Internal files', `${files.size}`],
            ],
            fields: fillGaps(data, fields, 0, end, 'Not in any internal file'),
            preview: items.length === 1 ? items[0].preview : items.length ? { kind: 'stack', items } : undefined,
            entries,
            end,
            warnings,
        };
    },
};

export default parser;
