import { bytesLabel, field } from '../../core/bytes';
import { adler32, type Ends, inflate } from '../../core/inflate';
import { lzmaProperties, unlzma } from '../../core/lzma';
import { append } from '../../core/math';
import { stepBudget } from '../../core/steps';
import type { Entry, Field, FormatParser, Preview } from '../../core/types';
import { extractAssets, type TagRef } from './assets';
import { Budget, h, n, plural, Problems, px, SwfReader } from './reader';
import { type Movie, zlibField } from './records';
import { readTag, TAGS } from './tags';

/**
 * Flash movies, as the SWF File Format Specification (version 19, 2012) gives them: an 8-byte header ("FWS", or "CWS"
 * when the rest is compressed with zlib, "ZWS" with LZMA), then the frame size (a RECT), frame rate and count, then
 * tags to the End tag. Definition tags (shapes, bitmaps, sounds, fonts, sprites, buttons, text, ActionScript 3) give
 * characters their IDs; control tags place them on the stage, frame by frame, each frame ending with ShowFrame. Each
 * tag is a RECORDHEADER (a 10-bit code and 6-bit length, 63 saying a 32-bit length follows) and its body. Every tag is
 * read to the spec's fields, named as it names them; ActionScript 3 as Adobe's AVM2 Overview lays it out (abc.ts).
 * ActionScript bytecode is marked and counted, not listed. Tags the spec doesn't give (ProductInfo, DebugID) are read
 * as JPEXS Free Flash Decompiler reads them, which the reader was also checked against.
 */

/** Tags a sprite's timeline may have (the spec's control tags, and DoAction): definitions belong to the main one. */
const SPRITE_TAGS = new Set([0, 1, 4, 5, 12, 15, 18, 19, 26, 28, 43, 45, 70, 89]);

/** What each kind of problem found inside tags says: how many, and the first's place. */
const PROBLEMS: Record<string, (count: number, first: string) => string> = {
    'fill-style': (c, f) =>
        `${c === 1 ? 'A shape record picks a fill style its shape doesn’t have' : `${n(c)} shape records pick fill styles their shapes don’t have`} (${c === 1 ? 'in' : 'the first in'} ${f}).`,
    'line-style': (c, f) =>
        `${c === 1 ? 'A shape record picks a line style its shape doesn’t have' : `${n(c)} shape records pick line styles their shapes don’t have`} (${c === 1 ? 'in' : 'the first in'} ${f}).`,
    bitmap: (c, f) => `${c === 1 ? 'A fill style fills with a bitmap' : `${n(c)} fill styles fill with bitmaps`} no tag defines (${c === 1 ? 'in' : 'the first in'} ${f}).`,
    character: (c, f) => `${c === 1 ? 'A tag uses a character' : `${n(c)} tags use characters`} no tag before ${c === 1 ? 'it' : 'them'} defines or imports (${c === 1 ? '' : 'the first, '}${f}).`,
    font: (c, f) => `${c === 1 ? 'A tag uses a font' : `${n(c)} tags use fonts`} no tag before ${c === 1 ? 'it' : 'them'} defines (${c === 1 ? '' : 'the first, '}${f}).`,
    glyph: (c, f) => `${c === 1 ? 'A glyph in a text is past the end of its font' : `${n(c)} glyphs in texts are past the end of their fonts`} (${c === 1 ? 'in' : 'the first in'} ${f}).`,
    'defined-twice': (c, f) => `${c === 1 ? 'A character ID is' : `${n(c)} character IDs are`} defined more than once (${c === 1 ? 'again by' : 'the first again by'} ${f}).`,
    'actions-unended': (c, f) => `${c === 1 ? 'A list of actions has' : `${n(c)} lists of actions have`} no 0 byte to end ${c === 1 ? 'it' : 'them'} (${c === 1 ? 'in' : 'the first in'} ${f}).`,
    'action-past': (c, f) => `${c === 1 ? 'An action runs' : `${n(c)} actions run`} past the end of ${c === 1 ? 'its' : 'their'} tag (${c === 1 ? 'in' : 'the first in'} ${f}).`,
    'clip-actions-unended': (c, f) => `${c === 1 ? 'A list of clip actions has' : `${n(c)} lists of clip actions have`} no end flag (${c === 1 ? 'in' : 'the first in'} ${f}).`,
    'button-unended': (c, f) => `${c === 1 ? 'A button’s records have' : `${n(c)} buttons’ records have`} no 0 byte to end them (${c === 1 ? 'in' : 'the first in'} ${f}).`,
    'text-unended': (c, f) => `${c === 1 ? 'A text’s records have' : `${n(c)} texts’ records have`} no 0 byte to end them (${c === 1 ? 'in' : 'the first in'} ${f}).`,
    'font-info-count': (c, f) => `${c === 1 ? `${f} gives` : `${n(c)} font info tags give`} a character for a different number of glyphs than the font has${c === 1 ? '' : ` (the first, ${f})`}.`,
    'zone-count': (c, f) => `${c === 1 ? `${f} has` : `${n(c)} alignment zone tags have`} zones for a different number of glyphs than the font has${c === 1 ? '' : ` (the first, ${f})`}.`,
    'stream-head': (c) => `${c === 1 ? 'A streaming sound block comes' : `${n(c)} streaming sound blocks come`} before any SoundStreamHead says how the sound is coded.`,
    'morph-offset': (c, f) =>
        `${c === 1 ? `${f}’s end shape doesn’t` : `${n(c)} morph shapes’ end shapes don’t`} start where ${c === 1 ? 'its' : 'their'} offset says${c === 1 ? '' : ` (the first, ${f})`}.`,
    'button-offset': (c, f) => `${c === 1 ? `${f}’s action offset doesn’t` : `${n(c)} buttons’ action offsets don’t`} point to where the actions start${c === 1 ? '' : ` (the first, ${f})`}.`,
    'abc-u30': (c, f) => `${c === 1 ? 'A u30 in ActionScript 3 data is' : `${n(c)} u30s in ActionScript 3 data are`} 2³⁰ or more, which AVM2 doesn’t allow (${c === 1 ? 'in' : 'the first in'} ${f}).`,
    'abc-index': (c, f) =>
        `${c === 1 ? 'An index in ActionScript 3 data points' : `${n(c)} indexes in ActionScript 3 data point`} past the end of what ${c === 1 ? 'it indexes' : 'they index'} (${c === 1 ? 'in' : 'the first in'} ${f}): Flash Player would refuse it.`,
    'abc-version': (_, f) => `${f}’s ActionScript 3 data has a version Flash Player doesn’t read (its major version is neither 46 nor 47).`,
    'abc-after': (c, f) => `${c === 1 ? `${f} has` : `${n(c)} ActionScript 3 tags have`} bytes after the last method body${c === 1 ? '' : ` (the first, ${f})`}.`,
    'abc-exception': (c, f) =>
        `${c === 1 ? 'An exception handler covers' : `${n(c)} exception handlers cover`} code past the end of ${c === 1 ? 'its' : 'their'} method (${c === 1 ? 'in' : 'the first in'} ${f}).`,
};

const parser: FormatParser = {
    parse(data) {
        const signature = String.fromCharCode(data[0], data[1], data[2]);
        if (!['FWS', 'CWS', 'ZWS'].includes(signature)) throw new Error('No SWF signature (FWS, CWS or ZWS).');
        if (data.length < 8) throw new Error('It’s too short for a SWF header: 8 bytes.');
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const version = data[3];
        const declared = view.getUint32(4, true);
        const warnings: string[] = [];
        const compressed = signature !== 'FWS';
        const header: Field = {
            name: 'Header',
            offset: 0,
            length: 8,
            term: 'Header',
            value: `SWF ${version}${compressed ? `, ${signature === 'CWS' ? 'zlib' : 'LZMA'}` : ''}`,
            note: 'Says it’s a Flash movie, which version, and how long it is.',
            children: [
                field(
                    'Signature',
                    0,
                    3,
                    { FWS: 'FWS: not compressed', CWS: 'CWS: compressed with zlib', ZWS: 'ZWS: compressed with LZMA' }[signature],
                    'Three letters: F (or C for zlib, from SWF 6, or Z for LZMA, from SWF 13), then W and S.',
                    'Signature',
                    signature
                ),
                field('Version', 3, 1, n(version), 'The SWF version: the Flash Player it’s for (SWF 10 for Flash Player 10; from Flash Player 11, SWF 13 and up).', 'Version', version),
                field('File length', 4, 4, bytesLabel(declared), 'How long the whole file is, uncompressed, header and all.', 'FileLength', declared),
            ],
        };
        if (signature === 'CWS' && version < 6) warnings.push(`It’s compressed with zlib, which SWF ${version} can’t be: SWF 6 was the first.`);
        if (signature === 'ZWS' && version < 13) warnings.push(`It’s compressed with LZMA, which SWF ${version} can’t be: SWF 13 was the first.`);

        // The movie as an uncompressed SWF: the file itself, or the header with the rest inflated.
        let swf = data;
        const outer: Field[] = [header];
        const steps = stepBudget();
        if (signature === 'CWS') {
            const ends: Ends = { blocks: [] };
            const body = inflate(data.subarray(8), Math.max(0, declared - 8), undefined, { ends });
            swf = join(data, body);
            const end = ends.at === undefined ? undefined : ends.at;
            outer.push(
                zlibField(data, 8, data.length - 8, 'Compressed movie', undefined, 'The rest of the movie, compressed with zlib. Open “uncompressed.swf” under Contents to see its tags.', steps, {
                    known: { ends, out: body, from: 8 },
                    most: Infinity,
                })
            );
            if (end !== undefined && 8 + end + 4 <= data.length) {
                const stored = view.getUint32(8 + end, false);
                if (stored !== adler32(body))
                    warnings.push(`The compressed movie’s Adler-32 check is ${h(stored, 8)}, but what it inflates to gives ${h(adler32(body), 8)}: it’s been changed or damaged.`);
                if (8 + end + 4 < data.length) warnings.push(`${bytesLabel(data.length - 8 - end - 4)} follow the end of the compressed movie.`);
            } else warnings.push('The compressed movie ends before its Adler-32 check.');
        } else if (signature === 'ZWS') {
            if (data.length < 17) throw new Error('It’s too short for an LZMA-compressed SWF’s header: 17 bytes.');
            const length = view.getUint32(8, true);
            const props = lzmaProperties(data.subarray(12, 17));
            const result = unlzma(props, data.subarray(17), Math.max(0, declared - 8));
            swf = join(data, result.data);
            outer.push(
                field('Compressed length', 8, 4, bytesLabel(length), 'How many bytes the LZMA data takes, after its 5 bytes of properties.', 'CompressedLength', length),
                {
                    ...field(
                        'LZMA properties',
                        12,
                        5,
                        `lc ${props.lc}, lp ${props.lp}, pb ${props.pb}, ${bytesLabel(props.dictionary)} dictionary`,
                        'How the LZMA data is coded: its literal and position bits, and how far back it can refer.',
                        'LZMA properties'
                    ),
                    children: [
                        field('Bits', 12, 1, `lc ${props.lc}, lp ${props.lp}, pb ${props.pb}`, 'lc, lp and pb in one byte, as lc + 9 × (lp + 5 × pb).', 'properties', data[12]),
                        field('Dictionary size', 13, 4, bytesLabel(props.dictionary), 'How far back the coder can refer.', 'dictionary size', props.dictionary),
                    ],
                },
                field(
                    'Compressed movie',
                    17,
                    Math.min(result.read, data.length - 17),
                    bytesLabel(result.read),
                    'The rest of the movie, compressed with LZMA. Open “uncompressed.swf” under Contents to see its tags.',
                    'LZMA data'
                )
            );
            if (17 + result.read < data.length)
                outer.push(field('After the compressed movie', 17 + result.read, data.length - 17 - result.read, bytesLabel(data.length - 17 - result.read), 'Bytes after the end of the LZMA data.'));
            if (length !== result.read && length + 5 !== result.read) warnings.push(`The header says the LZMA data is ${bytesLabel(length)}, but it takes ${bytesLabel(result.read)}.`);
        }
        if (compressed && swf.length !== declared)
            warnings.push(`The header says the movie is ${bytesLabel(declared)} uncompressed; it ${signature === 'CWS' ? 'inflates' : 'decompresses'} to ${bytesLabel(swf.length)}.`);
        else if (!compressed && data.length !== declared) warnings.push(`The header says the file is ${bytesLabel(declared)}, but it’s ${bytesLabel(data.length)}.`);

        const budget = new Budget();
        // A compressed movie's tags are shown in its uncompressed copy, which is read on its own: here they're only checked.
        if (compressed) budget.left = 0;
        const problems = new Problems();
        const m: Movie = {
            version,
            budget,
            steps,
            problems,
            fonts: new Map(),
            defined: new Map(),
            imported: new Set(),
            bitmaps: new Map(),
            videos: new Map(),
            streams: new Map(),
            sprite: null,
            where: '',
            flv: { number: 0, detail: true, mp3Carry: 0, nalLength: 4, problems: new Map() },
        };

        const r = new SwfReader(swf, 8, swf.length, version, budget);
        r.quiet = compressed;
        const size = r.rect('Frame size', 'FrameSize', 'The stage’s size: the rectangle the movie is drawn in, in twips (a twentieth of a pixel). Its left and top are 0.');
        const rate = swf[r.at + 1] + swf[r.at] / 256;
        r.fixed8('Frame rate', 'FrameRate', 'How many frames are shown a second. 8.8 fixed point, the fraction’s byte first (unsigned, though the spec’s FIXED8 is signed).', () => `${rate} fps`);
        const frameCount = r.u16('Frame count', 'FrameCount', 'How many frames the main timeline has.');
        const movieHeader: Field = {
            name: 'Movie header',
            offset: 8,
            length: r.at - 8,
            value: `${px(size.xMax - size.xMin)} × ${px(size.yMax - size.yMin)} px, ${rate} fps`,
            children: r.fields.splice(0),
        };
        if (size.xMin || size.yMin) warnings.push(`The stage’s rectangle starts at (${px(size.xMin)}, ${px(size.yMin)}) px rather than (0, 0).`);

        const refs: TagRef[] = [];
        const counts = new Map<number, number>();
        let background: string | undefined;
        let as3 = false;
        let unknown = 0;
        let ended = false;
        let longPast = 0;
        const newer = new Map<string, number>();
        const misplaced = new Map<string, number>();
        let unread = 0;
        let firstUnread = '';
        let tagNumber = 0;
        let firstTag: number | undefined;
        const frameProblems: string[] = [];

        /** Reads tags from `at` to `end`, grouped into the frames they belong to; returns where it stopped and how many frames. */
        const readTags = (at: number, end: number, sprite: number | null, out: Field[]): { at: number; frames: number } => {
            let frame: Field[] = [];
            let frameStart = at;
            let frames = 0;
            while (at + 2 <= end) {
                const start = at;
                const packed = swf[at] | (swf[at + 1] << 8);
                const code = packed >> 6;
                let length = packed & 0x3f;
                const info = TAGS[code];
                const name = info?.[0] ?? `Unknown tag ${code}`;
                tagNumber++;
                if (firstTag === undefined) firstTag = code;
                const head: Field[] = [];
                const quiet = budget.left <= 0;
                const headFields = (long: boolean) => {
                    if (quiet) return;
                    head.push({
                        ...field(
                            'Code and length',
                            start,
                            2,
                            `${name}, ${long ? 'long' : bytesLabel(length)}`,
                            'The tag’s code (the high 10 bits) and length (the low 6; 63 says the length is in the 4 bytes after).',
                            'TagCodeAndLength',
                            h(packed, 4)
                        ),
                        children: [
                            field('Code', start, 2, `${code} (${name})`, 'Which tag it is.', 'Tag type', code),
                            field('Length', start, 1, long ? '63: in the next 4 bytes' : bytesLabel(length), 'How long the tag’s body is, for up to 62 bytes.', 'Tag length', packed & 0x3f),
                        ],
                    });
                };
                at += 2;
                if (length === 0x3f) {
                    if (at + 4 > end) {
                        warnings.push(`Tag ${tagNumber} (${name}) is cut short in its header.`);
                        at = end;
                        break;
                    }
                    length = view32(swf, at);
                    headFields(true);
                    if (!quiet) head.push(field('Length', at, 4, bytesLabel(length), 'How long the tag’s body is.', 'Length', length));
                    at += 4;
                } else headFields(false);
                if (at + length > end) {
                    longPast++;
                    if (longPast === 1)
                        warnings.push(`Tag ${tagNumber} (${name}) says it’s ${bytesLabel(length)}, past the end of ${sprite === null ? 'the movie' : `sprite ${sprite}`}: it’s been cut short.`);
                    length = end - at;
                }
                if (!info) unknown++;
                // Flash's own authoring tools write FileAttributes and DefineFontName into movies of every version.
                else if (info[3] > version && code !== 69 && code !== 88) newer.set(name, info[3]);
                if (sprite !== null && !SPRITE_TAGS.has(code) && info) misplaced.set(name, (misplaced.get(name) ?? 0) + 1);
                counts.set(code, (counts.get(code) ?? 0) + 1);
                refs.push({ code, at, length, sprite });
                const tr = new SwfReader(swf, at, at + length, version, budget);
                tr.quiet = quiet;
                m.where = `${name} (tag ${tagNumber})`;
                let value: string | undefined;
                try {
                    value =
                        readTag(code, tr, m, (inner) => {
                            const id = swf[at] | (swf[at + 1] << 8);
                            const nested: Field[] = [];
                            const was = m.sprite;
                            m.sprite = id;
                            const declaredFrames = swf[at + 2] | (swf[at + 3] << 8);
                            const result = readTags(inner.at, inner.end, id, nested);
                            m.sprite = was;
                            // An empty sprite has no ShowFrame, and Flash says it has 1 frame.
                            if (result.frames !== declaredFrames && !(result.frames === 0 && declaredFrames === 1) && frameProblems.length < 3)
                                frameProblems.push(`sprite #${id} says it has ${plural(declaredFrames, 'frame')}, but has ${n(result.frames)}`);
                            // Listed even past the budget, as the main timeline's tags are.
                            inner.fields.push({
                                name: 'Tags',
                                offset: inner.at,
                                length: result.at - inner.at,
                                value: plural(result.frames, 'frame'),
                                term: 'ControlTags',
                                note: 'The sprite’s own timeline: its tags, frame by frame, to its End tag.',
                                children: nested,
                            });
                            inner.at = result.at;
                        }) ?? undefined;
                    if (tr.left > 0) {
                        unread++;
                        if (!firstUnread) firstUnread = `${name} (tag ${tagNumber})`;
                        tr.bytes('Unread', undefined, tr.left, 'Past what the spec says the tag holds.');
                    }
                } catch (e) {
                    warnings.push(`${name} (tag ${tagNumber}): ${(e as Error).message}`);
                    if (tr.left > 0) tr.bytes('Not read', undefined, tr.left, 'What couldn’t be read, from where reading stopped.');
                }
                if (code === 9) background = value;
                if (code === 69) as3 = (swf[at] & 0x08) !== 0;
                const tagField: Field = {
                    name: info?.[1] ?? name,
                    offset: start,
                    length: at + length - start,
                    value,
                    note: info?.[2] ?? 'A tag the SWF spec doesn’t have.',
                    children: [...head, ...tr.fields],
                };
                if (info) tagField.term = name;
                if (!quiet) budget.left--;
                frame.push(tagField);
                at += length;
                if (code === 1) {
                    frames++;
                    out.push({ name: `Frame ${n(frames)}`, offset: frameStart, length: at - frameStart, value: plural(frame.length - 1, 'tag'), children: frame });
                    frame = [];
                    frameStart = at;
                }
                if (code === 0) {
                    if (sprite === null) ended = true;
                    break;
                }
            }
            append(out, frame);
            return { at, frames };
        };

        const tags: Field[] = [];
        const { at: end, frames } = readTags(r.at, swf.length, null, tags);
        if (!ended) warnings.push('The movie has no End tag, so it may have been cut short.');
        if (frames !== frameCount && !(frames === 0 && frameCount === 1)) frameProblems.unshift(`the header says the movie has ${plural(frameCount, 'frame')}, but it has ${n(frames)}`);
        if (frameProblems.length) warnings.push(`${frameProblems[0][0].toUpperCase()}${frameProblems.join('; ').slice(1)}.`);
        if (unknown) warnings.push(`${unknown === 1 ? 'A tag has a code' : `${n(unknown)} tags have codes`} the SWF spec doesn’t have.`);
        if (longPast > 1) warnings.push(`${n(longPast - 1)} more tags run past the end of their timeline.`);
        if (newer.size) {
            const list = [...newer].slice(0, 4).map(([t, v]) => `${t} (SWF ${v})`);
            warnings.push(`It has tags from later SWF versions than its own (${version}): ${list.join(', ')}${newer.size > 4 ? '…' : ''}. A movie made for its version can’t have them.`);
        }
        if (misplaced.size) {
            const list = [...misplaced].map(([t, c]) => (c === 1 ? t : `${t} (${n(c)})`));
            warnings.push(`Sprites have tags only the main timeline should: ${list.slice(0, 4).join(', ')}${list.length > 4 ? '…' : ''}.`);
        }
        if (unread)
            warnings.push(`${unread === 1 ? `${firstUnread} has` : `${n(unread)} tags have`} bytes past what the spec says ${unread === 1 ? 'it holds' : `they hold (the first, ${firstUnread})`}.`);
        if (version >= 8 && counts.has(69) && firstTag !== 69) warnings.push('Its FileAttributes tag isn’t its first tag, as the spec says it must be from SWF 8.');
        for (const [id, where] of m.bitmaps) if (!m.defined.has(id) && !m.imported.has(id)) problems.add('bitmap', where);
        for (const [kind, p] of problems.found) warnings.push(PROBLEMS[kind]?.(p.count, p.first) ?? `${kind} (${n(p.count)})`);
        const assets = extractAssets(swf, refs, rate);
        append(warnings, assets.warnings);

        const fields: Field[] = compressed
            ? outer
            : [
                  header,
                  movieHeader,
                  ...tags,
                  ...(end < swf.length ? [field('After the End tag', end, swf.length - end, bytesLabel(swf.length - end), 'Bytes after the movie’s End tag, which Flash Player doesn’t read.')] : []),
              ];
        const entries: Entry[] = [
            ...(compressed ? [{ name: null, label: 'uncompressed', offset: 8, size: swf.length, data: swf, meta: { Note: `The movie, ${signature === 'CWS' ? 'inflated' : 'decompressed'}` } }] : []),
            ...assets.entries,
        ];

        // The movie itself first, to play on request; then its texts.
        const movie: Preview = { kind: 'flash', width: px(size.xMax - size.xMin), height: px(size.yMax - size.yMin) };
        const items: { title: string; preview: Preview }[] = [
            { title: 'Movie', preview: movie },
            ...assets.texts.map((t) => ({ title: t.title, preview: { kind: 'text', text: t.text, ...(t.language ? { language: t.language } : {}) } as Preview })),
        ];
        const total = [...counts.values()].reduce((a, b) => a + b, 0);
        const count = (codes: number[]) => codes.reduce((s, c) => s + (counts.get(c) ?? 0), 0);
        return {
            title: `Flash movie (SWF ${version}${signature === 'CWS' ? ', compressed' : signature === 'ZWS' ? ', LZMA-compressed' : ''})`,
            summary: [
                ['Stage', `${px(size.xMax - size.xMin)} × ${px(size.yMax - size.yMin)} px`],
                ['Frames', `${n(frameCount)} at ${rate} fps`],
                ...(background ? [['Background', background] as [string, string]] : []),
                ['Scripting', as3 ? 'ActionScript 3' : count([12, 59]) ? 'ActionScript 1/2' : 'None found'],
                ['Tags', n(total)],
                ['Shapes', n(count([2, 22, 32, 83, 46, 84]))],
                ['Bitmaps', n(count([6, 20, 21, 35, 36, 90]))],
                ['Sounds', `${n(count([14]))}${count([18, 45]) ? ` and ${plural(count([18, 45]), 'stream')}` : ''}`],
                ['Fonts', n(count([10, 48, 75, 91]))],
                ...(count([24, 58, 64]) ? [['Protection', [counts.get(24) && 'Protected from import', count([58, 64]) && 'Debugging enabled'].filter(Boolean).join(', ')] as [string, string]] : []),
                ...([253, 255, 264, 1002, 1022].some((c) => counts.has(c)) ? [['Obfuscated', "Yes: it has an obfuscator's tags"] as [string, string]] : []),
            ],
            fields,
            entries: entries.length ? entries : undefined,
            preview: items.length === 1 ? movie : { kind: 'stack', items },
            // In a compressed movie the bytes after the End tag are in the uncompressed one, which gets its own checks.
            end: compressed ? undefined : end,
            warnings,
        };
    },
};

/** The header, with an F for its signature, then the movie's body. */
function join(data: Uint8Array, body: Uint8Array): Uint8Array {
    const swf = new Uint8Array(8 + body.length);
    swf.set(data.subarray(0, 8));
    swf[0] = 0x46; // F
    swf.set(body, 8);
    return swf;
}

const view32 = (d: Uint8Array, at: number) => (d[at] | (d[at + 1] << 8) | (d[at + 2] << 16) | (d[at + 3] << 24)) >>> 0;

export default parser;
