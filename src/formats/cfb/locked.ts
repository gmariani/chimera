import { bytesLabel, field } from '../../core/bytes';
import { FieldReader, plural, quoted } from '../../core/field-reader';
import type { Field, ParseContext, Parsed } from '../../core/types';
import {
    filePass,
    inBlocks,
    type Key,
    passwordBytes,
    presentationObjects,
    presentationPictures,
    rc4Key,
    type Rc4Method,
    rc4Method,
    WORD_95_PLAIN,
    WORD_BLOCK,
    WORD_PLAIN,
    wordStream,
    workbookByRc4,
    workbookByXor,
    xorCheck,
    xorWord,
} from './legacy-crypt';
import type { StreamLayout } from './msg';
import { BUILT_IN, builtInAlert } from './office-crypt';
import { recordAt, u16, u32 } from './ppt-deck';
import { encryptedDeck } from './ppt';

/**
 * A Word, Excel or PowerPoint file up to 2003 that has a password to open it: finds how it's encrypted, tries the password
 * the user gives, or the ones built into Excel and PowerPoint, and decrypts its streams for the readers. How is in legacy-crypt.ts.
 */

type Streams = ReadonlyMap<string, Uint8Array>;
type Program = 'Word' | 'Excel' | 'PowerPoint';

/** What a password opens: the streams it changes, by path, and the key, when it's RC4's. */
interface Opening {
    streams: Map<string, Uint8Array>;
    key?: Key;
}
interface Lock {
    program: Program;
    /** How it's encrypted, in words. */
    how: string;
    /** Why no password can be tried. */
    why?: string;
    /** Null when it's the wrong password. */
    open(password: string): Opening | null;
}

/** A stream kept in the one for the properties, which is encrypted: where it is in that, and the field it is. */
export interface Kept {
    name: string;
    data: Uint8Array;
    at: number;
    field: Field;
}

export interface Unlocked {
    /** What's encrypted, decrypted: each is as long as it was. Empty when it's still locked. */
    streams: Map<string, Uint8Array>;
    /** The stream the properties are kept in, encrypted, and what it holds. */
    kept: { path: string; layout: StreamLayout; streams: Kept[] } | null;
    summary: [string, string][];
    warnings: string[];
    alerts: string[];
    locked?: Parsed['locked'];
}

const XOR = 'XOR obfuscation: 16 bytes made from the password, over and over';
const METHOD = (m: Rc4Method) => `RC4 with a ${m.keyBits}-bit key${m.api ? ', by the Windows CryptoAPI' : ''}`;

/** A lock that RC4's header describes. */
function byRc4(program: Program, header: Uint8Array, open: (key: Key) => Map<string, Uint8Array>): Lock {
    const m = rc4Method(header);
    if (typeof m === 'string') return { program, how: 'Yes', why: m, open: () => null };
    return {
        program,
        how: METHOD(m),
        open: (password) => {
            const key = rc4Key(m, password);
            return key && { streams: open(key), key };
        },
    };
}
/** One that XOR obfuscation makes: what the file keeps of the password is 32 bits, in two halves. */
function byXor(program: Program, key: number, check: number, open: (password: number[]) => Map<string, Uint8Array>): Lock {
    return {
        program,
        how: XOR,
        open: (password) => {
            const right = passwordBytes(password).find((p) => {
                const made = xorCheck(p);
                return p.length > 0 && made.key === key && made.check === check;
            });
            return right ? { streams: open(right) } : null;
        },
    };
}

function word(streams: Streams): Lock | null {
    const main = streams.get('WordDocument');
    if (!main || main.length < 0x60 || !(u16(main, 0x0a) & 0x100)) return null;
    const ident = u16(main, 0);
    if (ident !== 0xa5ec && ident !== 0xa5dc) return null;
    const old = ident === 0xa5dc;
    const tableName = u16(main, 0x0a) & 0x200 ? '1Table' : '0Table';
    const table = old ? undefined : streams.get(tableName);
    const all = (decrypt: (d: Uint8Array) => Uint8Array, header: number) => {
        const out = new Map([['WordDocument', wordStream(decrypt, main, old ? WORD_95_PLAIN : WORD_PLAIN)]]);
        if (table) out.set(tableName, wordStream(decrypt, table, header));
        const data = streams.get('Data');
        if (data && !old) out.set('Data', decrypt(data));
        return out;
    };
    // The check of the password comes first, then the key.
    if (old || u16(main, 0x0a) & 0x8000) return byXor('Word', u16(main, 0x10), u16(main, 0x0e), (password) => all((d) => xorWord(password, d), 0));
    const size = Math.min(u32(main, 0x0e), table?.length ?? 0);
    if (!table || !size) return { program: 'Word', how: 'Yes', why: `the ${tableName} stream, which starts with how, ${table ? 'is said to have no header' : 'isn’t in the file'}`, open: () => null };
    return byRc4('Word', table.subarray(0, size), (key) => all((d) => inBlocks(key, d, WORD_BLOCK), size));
}

/** Streams of records that go with a workbook, and are encrypted as it is, from their start: pivot tables' data, and the changes others made. */
const BESIDE = /^(_SX_DB(_CUR)?\/[^/]+|Revision Log)$/;

function excel(streams: Streams): Lock | null {
    // A file saved for both Excel 95 and 97 has a stream for each, encrypted by itself.
    const books = ['Workbook', 'Book'].flatMap((path) => {
        const data = streams.get(path);
        const at = data && u16(data, 0) === 2057 ? filePass(data) : -1;
        return data && at >= 0 ? [{ path, data, at }] : [];
    });
    if (!books.length) return null;
    const lock = ({ path, data, at }: (typeof books)[number], first: boolean): Lock => {
        const body = data.subarray(at + 4, at + 4 + u16(data, at + 2));
        const biff8 = u16(data, 4) === 0x600;
        const all = (decrypt: (d: Uint8Array, fromStart: boolean) => Uint8Array) => {
            const out = new Map([[path, decrypt(data, false)]]);
            if (first) for (const [name, d] of streams) if (BESIDE.test(name)) out.set(name, decrypt(d, true));
            return out;
        };
        const kind = biff8 ? u16(body, 0) : 0;
        if (kind === 1) return byRc4('Excel', body.subarray(2), (key) => all((d, fromStart) => workbookByRc4(key, d, fromStart)));
        if (kind) return { program: 'Excel', how: 'Yes', why: `it says it’s encrypted in a way numbered ${kind}, and Excel has 0, XOR obfuscation, and 1, RC4`, open: () => null };
        const own = biff8 ? 2 : 0;
        if (body.length < own + 4) return { program: 'Excel', how: XOR, why: 'its encryption record ends before what checks a password', open: () => null };
        return byXor('Excel', u16(body, own), u16(body, own + 2), (password) => all((d, fromStart) => workbookByXor(password, d, fromStart)));
    };
    const locks = books.map((b, i) => lock(b, !i));
    return {
        ...locks[0],
        open: (password) => {
            const opened = locks[0].open(password);
            const other = opened && locks[1]?.open(password);
            for (const [path, data] of other?.streams ?? []) opened!.streams.set(path, data);
            return opened;
        },
    };
}

function powerpoint(streams: Streams): Lock | null {
    const main = streams.get('PowerPoint Document');
    const found = main && encryptedDeck(main, streams.get('Current User') ?? null);
    if (!main || !found) return null;
    const at = found.objects.get(found.session);
    const session = at === undefined ? null : recordAt(main, at);
    if (session?.type !== 0x2f14) return { program: 'PowerPoint', how: 'Yes', why: 'the record that says how isn’t where its last save says', open: () => null };
    return byRc4('PowerPoint', main.subarray(session.from, session.to), (key) => {
        const out = new Map([['PowerPoint Document', presentationObjects(key, main, found.objects, found.session)]]);
        const pictures = streams.get('Pictures');
        if (pictures) out.set('Pictures', presentationPictures(key, pictures));
        return out;
    });
}

/** What the stream for encrypted properties is called: by PowerPoint, and by Word and Excel. Names don't tell one case from another. */
const PROPERTIES = /^(EncryptedSummary|encryption)$/i;

/**
 * Reads that stream ([MS-OFFCRYPTO] 2.3.5.4): where its list is, the streams it keeps, then the list. The specification
 * doesn't say that the first 8 bytes are encrypted, but PowerPoint's are, as RC4's block 0, which the list then starts
 * again: seen in Apache POI's test files. `key` is null while it's locked.
 */
function readKept(data: Uint8Array, key: Key | null): { layout: StreamLayout; streams: Kept[]; problems: string[] } {
    const problems: string[] = [];
    const streams: Kept[] = [];
    const layout: StreamLayout = {
        name: 'Properties, encrypted',
        term: 'Encrypted Summary Stream',
        note: 'The title, author and other properties, and anything else kept beside the document, encrypted. The streams the properties are usually in are left empty.',
        fields: [],
    };
    if (!key || data.length < 12) {
        if (key) problems.push('The stream its encrypted properties are in ends before it says where they are.');
        layout.fields = data.length ? [field('Encrypted', 0, data.length, bytesLabel(data.length), key ? 'Too short to hold anything.' : 'Can’t be read without the password.')] : [];
        return { layout, streams, problems };
    }
    const plain = data.slice();
    plain.set(key.block(0, data.subarray(0, 8)));
    const r = new FieldReader(plain, 0);
    const list = r.u32At(0);
    const size = r.u32At(4);
    r.u32('List starts', 'StreamDescriptorArrayOffset', { note: 'Where in this stream the list of what’s in it is.' });
    r.u32('List’s size', 'StreamDescriptorArraySize', { note: 'How many bytes the list takes.', show: bytesLabel });
    const end = Math.min(data.length, list + Math.max(4, size));
    if (list < 8 || list + 4 > data.length) {
        problems.push('The stream its encrypted properties are in says its list is past its own end: they can’t be read.');
        r.bytes('Encrypted', undefined, data.length - r.at, 'What’s in it can’t be found.');
        layout.fields = r.fields;
        return { layout, streams, problems };
    }
    plain.set(key.block(0, data.subarray(list, end)), list);
    const l = new FieldReader(plain, list);
    const found: { name: string; at: number; size: number; block: number }[] = [];
    l.group(
        'List',
        'EncryptedStreamDescriptorArray',
        () => {
            const count = l.u32('Streams', 'EncryptedStreamDescriptorCount', { note: 'How many streams are kept here.' });
            for (let i = 0; i < count && l.at + 16 <= end && i < 1000; i++)
                l.group(
                    `Stream ${i + 1}`,
                    'EncryptedStreamDescriptor',
                    () => {
                        const at = l.u32('Starts', 'StreamOffset', { note: 'Where it is in this stream.' });
                        const length = l.u32('Size', 'StreamSize', { note: 'How many bytes it takes.', show: bytesLabel });
                        const block = l.u16('Block', 'Block', { note: 'Which of RC4’s blocks it’s encrypted as: each has a key of its own.' });
                        const letters = l.u8('Name’s length', 'NameSize', { note: 'How many characters its name has.' });
                        l.bits('Flags', 'fStream', 1, [[0, 1, 'A stream', 'fStream', 'It’s a stream, not a storage made into a compound file of its own.']], 'What it is.');
                        l.u32('Reserved', 'Reserved2', { note: 'Ignored.' });
                        const name = l.at + letters * 2 <= end ? l.utf16('Name', 'StreamName', letters, 'What it’s called.') : '';
                        if (l.at + 2 <= end) l.u16('End of name', undefined, { note: 'Always 0.' });
                        const label = Array.from(name, (c) => (c < ' ' ? `[${c.charCodeAt(0)}]` : c)).join('') || `Stream ${i + 1}`;
                        found.push({ name: label, at, size: length, block });
                        return quoted(label);
                    },
                    'One of the streams kept here: where it is, and its name.'
                );
            if (found.length < count) problems.push(`The list of its encrypted properties says it has ${plural(count, 'stream')}, but there’s room for ${found.length}.`);
            return plural(found.length, 'stream');
        },
        'What’s kept in this stream, encrypted by itself.'
    );
    let lost = 0;
    for (const s of [...found].sort((a, b) => a.at - b.at)) {
        // They're one after another: none is in another, or in the list.
        const from = s.at;
        const to = from + s.size;
        if (from < r.at || to > data.length || (from < end && to > list)) {
            lost++;
            continue;
        }
        if (from > r.at) r.bytes('Not used', undefined, from - r.at, 'Between the streams it lists.');
        const bytes = key.block(s.block, data.subarray(from, to));
        const f = field(s.name, from, s.size, bytesLabel(s.size), 'A stream that’s kept here, encrypted. What’s shown is decrypted.');
        if (s.size) r.push(f);
        r.at = to;
        streams.push({ name: s.name, data: bytes, at: from, field: f });
    }
    if (lost) problems.push(`${plural(lost, 'stream')} kept with its encrypted properties ${lost === 1 ? 'is' : 'are'} said to be where there isn’t one.`);
    const fields = [...r.fields, ...l.fields].sort((a, b) => a.offset - b.offset);
    let at = 0;
    for (const f of fields) {
        if (f.offset > at) layout.fields.push(field('Not used', at, f.offset - at, bytesLabel(f.offset - at), 'Nothing in its list is here.'));
        layout.fields.push(f);
        at = f.offset + f.length;
    }
    if (at < data.length) layout.fields.push(field('Not used', at, data.length - at, bytesLabel(data.length - at), 'Nothing in its list is here.'));
    layout.value = plural(streams.length, 'stream');
    return { layout, streams, problems };
}

/** Opens the document, or says why it can't be; null when it isn't encrypted. */
export function unlock(streams: Streams, context: ParseContext): Unlocked | null {
    const lock = word(streams) ?? excel(streams) ?? powerpoint(streams);
    if (!lock) return null;
    const out: Unlocked = { streams: new Map(), kept: null, summary: [['Encrypted', lock.how]], warnings: [], alerts: [] };
    const kept = [...streams].find(([path]) => PROPERTIES.test(path));
    const read = (key: Key | null) => {
        if (!kept) return;
        const { problems, ...rest } = readKept(kept[1], key);
        out.kept = { path: kept[0], ...rest };
        out.warnings.push(...problems);
    };
    if (lock.why) {
        out.warnings.push(`It’s encrypted, and can’t be opened here: ${lock.why}.`);
        read(null);
        return out;
    }
    const given = context.password;
    const known = BUILT_IN.find((k) => k.program === lock.program);
    let opened: Opening | null = null;
    let password = '';
    for (password of given !== undefined ? [given] : known ? [known.password] : []) if ((opened = lock.open(password))) break;
    if (!opened) {
        out.locked = { why: 'It’s encrypted. With its password, it’s decrypted here, in your browser, and shown.', ...(given !== undefined ? { wrong: true } : {}) };
        read(null);
        return out;
    }
    out.streams = opened.streams;
    if (known?.password === password) {
        out.summary.push(['Password', `“${password}”, which is built into ${known.program}`]);
        out.alerts.push(builtInAlert(known));
    } else out.summary.push(['Password', 'the one given opens it']);
    read(opened.key ?? null);
    return out;
}
