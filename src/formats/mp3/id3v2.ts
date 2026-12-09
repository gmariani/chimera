import { bytesLabel, field, guid, hex } from '../../core/bytes';
import { inflate } from '../../core/inflate';
import type { Entry, Field } from '../../core/types';
import { BitFields } from './frame';
import { GENRES } from './genres';
import { FRAMES, PICTURE_TYPES, V22 } from './id3v2-frames';

/**
 * ID3v2: the tag before the sound, with its title, artist, pictures and the rest. A 10-byte header ("ID3", the version,
 * flags, and the size of what follows, seven bits in each byte), an optional extended header, then frames, each an ID,
 * a size, flags (2.3 and 2.4) and its contents; zeros pad it to its size. 2.4 can end it with a footer, the header
 * again as "3DI". As ID3v2.2.0 ("id3v2-00"), ID3v2.3.0 and ID3v2.4.0's structure and frames documents (id3.org;
 * https://mutagen-specs.readthedocs.io/en/latest/id3/ keeps copies) lay it out, with the frames' parts named as they
 * name them. Unsynchronization, which puts a 0 after every FF that could be read as a sync, is undone before reading,
 * and every field still marks the bytes it was read from.
 */

/** Fields kept for one tag, at most; past it, frames are listed without their parts. */
const FIELD_BUDGET = 20_000;
/** Characters of a value shown. */
const SHOWN = 20_000;

export interface Id3v2 {
    field: Field;
    /** Where the tag ends: its padding and footer included. */
    end: number;
    /** The first text of each frame, by its 2.3 ID (TIT2, TPE1…). */
    texts: Map<string, string>;
    entries: Entry[];
    warnings: string[];
}

/** Bytes to read, and where in the file each one is (they differ when unsynchronization is undone). */
interface Source {
    bytes: Uint8Array;
    /** The file offset of bytes[i]; for i = bytes.length, where they end. */
    place(i: number): number;
}

const plain = (data: Uint8Array, from: number, to: number): Source => ({ bytes: data.subarray(from, to), place: (i) => from + i });

/** The bytes with unsynchronization undone: every FF 00 read as FF. */
function resync(src: Source, from: number, to: number): Source {
    const out = new Uint8Array(to - from);
    const map = new Int32Array(to - from + 1);
    let k = 0;
    for (let i = from; i < to; i++) {
        out[k] = src.bytes[i];
        map[k++] = src.place(i);
        if (src.bytes[i] === 0xff && i + 1 < to && src.bytes[i + 1] === 0) i++;
    }
    map[k] = src.place(to);
    return { bytes: out.subarray(0, k), place: (i) => map[i] };
}

const n = (v: number) => v.toLocaleString('en-US');
const syncsafe = (b: Uint8Array, at: number, count = 4) => {
    let v = 0;
    for (let i = 0; i < count; i++) v = v * 128 + (b[at + i] & 0x7f);
    return v;
};
const be = (b: Uint8Array, at: number, count: number) => {
    let v = 0;
    for (let i = 0; i < count; i++) v = v * 256 + b[at + i];
    return v;
};
const latin1 = new TextDecoder('latin1');
const clip = (s: string) => (s.length > SHOWN ? `${s.slice(0, SHOWN)}…` : s);

const ENCODINGS = ['ISO-8859-1', 'UTF-16, with a byte order mark', 'UTF-16, big-endian', 'UTF-8'];

export function readId3v2(data: Uint8Array): Id3v2 {
    const warnings: string[] = [];
    const entries: Entry[] = [];
    const texts = new Map<string, string>();
    let budget = FIELD_BUDGET;
    const major = data[3];
    const revision = data[4];
    const flags = data[5];
    const size = syncsafe(data, 6);
    const footer = major === 4 && flags & 0x10 ? 10 : 0;
    let tagEnd = 10 + size;
    if (tagEnd + footer > data.length) {
        warnings.push(`The ID3v2 tag says it takes ${bytesLabel(10 + size + footer)}, more than the file has.`);
        tagEnd = Math.min(tagEnd, data.length);
    }
    if ([6, 7, 8, 9].some((i) => data[i] & 0x80)) warnings.push('The ID3v2 tag’s size has a byte with its top bit set, which the size’s seven bits a byte never have: it may be read wrong.');

    // The header.
    const bits = new BitFields(data, 5);
    const flagFields: Field[] = [
        bits.field(
            'Unsynchronization',
            1,
            (v) => (v ? 'Yes: a 0 follows every FF that could be read as a sync' : 'No'),
            'Whether the tag was unsynchronized, so old players wouldn’t take it for sound.',
            'Unsynchronisation'
        ),
    ];
    if (major === 2) flagFields.push(bits.field('Compression', 1, (v) => (v ? 'Yes' : 'No'), 'Version 2.2 defined no way to compress a tag, so one with this set is to be ignored.', 'Compression'));
    else {
        flagFields.push(bits.field('Extended header', 1, (v) => (v ? 'Yes' : 'No'), 'Whether an extended header follows this one.', 'Extended header'));
        flagFields.push(bits.field('Experimental', 1, (v) => (v ? 'Yes' : 'No'), 'Whether the tag is in an experimental stage.', 'Experimental indicator'));
        if (major === 4)
            flagFields.push(bits.field('Footer', 1, (v) => (v ? 'Yes: 10 bytes after the tag' : 'No'), 'Whether a footer ends the tag, so it can be found from the end of a file.', 'Footer present'));
    }
    const unused = bits.field('Unused', 8 - flagFields.length, (v) => v, 'Not used: always 0.');
    flagFields.push(unused);
    if (unused.number) warnings.push(`The ID3v2 tag sets flags version 2.${major} doesn’t define (${hex(flags, 2)}).`);
    if (major === 2 && flags & 0x40) warnings.push('The ID3v2.2 tag says it’s compressed, which version 2.2 defined no way to do: players ignore such a tag.');

    const header: Field = {
        name: 'Header',
        offset: 0,
        length: 10,
        value: `Version 2.${major}.${revision}, ${bytesLabel(size)}`,
        note: 'Says the tag starts here, which version it is, and how long it is.',
        children: [
            field('Identifier', 0, 3, 'ID3', 'Says an ID3v2 tag starts here.', 'file identifier', 'ID3'),
            field('Major version', 3, 1, `2.${major}`, 'The version of ID3v2 the tag follows: 2.2, 2.3 and 2.4 lay frames out differently.', 'version', major),
            field('Revision', 4, 1, revision, 'A revision of that version: always 0 so far.', 'revision', revision),
            { name: 'Flags', offset: 5, length: 1, value: hex(flags, 2), term: 'flags', raw: flags.toString(2).padStart(8, '0'), children: flagFields },
            field(
                'Size',
                6,
                4,
                bytesLabel(size),
                'How long the tag is after this header, footer not counted. Each byte holds seven bits, so no byte is FF (“syncsafe”).',
                'size',
                Array.from(data.subarray(6, 10), (v) => hex(v, 2)).join(' ')
            ),
        ],
    };
    const children: Field[] = [header];

    if (major < 2 || major > 4) {
        warnings.push(`The ID3v2 tag is version 2.${major}, which this doesn’t read: there are only 2.2, 2.3 and 2.4.`);
        children.push(field('Contents', 10, tagEnd - 10, bytesLabel(tagEnd - 10), 'Not read: a version that isn’t defined.'));
        return { field: { name: 'ID3v2 tag', offset: 0, length: tagEnd, value: `Version 2.${major}`, children }, end: tagEnd, texts, entries, warnings };
    }

    // In 2.2 and 2.3, unsynchronization is undone across the whole tag first; 2.4 does it frame by frame.
    let src = plain(data, 10, tagEnd);
    if (flags & 0x80 && major < 4) src = resync(src, 0, src.bytes.length);
    const b = src.bytes;
    let i = 0;

    if (major > 2 && flags & 0x40) {
        const ext = major === 3 ? extendedV23(src, warnings) : extendedV24(src, warnings);
        children.push(ext.field);
        i = ext.length;
    }

    // iTunes wrote 2.4 frame sizes as plain 32-bit numbers, not seven bits a byte; mutagen reads them as such when that's
    // what walks the frames cleanly, and so does this.
    const plainSizes = major === 4 && !walks(b, i, true) && walks(b, i, false);

    const idLength = major === 2 ? 3 : 4;
    const headLength = major === 2 ? 6 : 10;
    const frames: Field[] = [];
    while (i < b.length) {
        if (b[i] === 0) {
            const rest = b.subarray(i);
            const zeros = rest.every((v) => v === 0);
            frames.push(
                field(
                    zeros ? 'Padding' : 'Padding, not all zeros',
                    src.place(i),
                    src.place(b.length) - src.place(i),
                    bytesLabel(src.place(b.length) - src.place(i)),
                    'Room left for the tag to grow without rewriting the file: zeros.'
                )
            );
            if (!zeros) warnings.push(`The ID3v2 tag’s padding, from byte ${n(src.place(i))}, isn’t all zeros, as padding must be.`);
            break;
        }
        const id = latin1.decode(b.subarray(i, i + idLength));
        if (i + headLength > b.length || !/^[A-Z0-9]+$/.test(id) || id.length !== idLength) {
            const at = src.place(i);
            frames.push(field('Not a frame', at, src.place(b.length) - at, bytesLabel(src.place(b.length) - at), 'Bytes in the tag that aren’t a frame or padding.'));
            warnings.push(
                `The ID3v2 tag has ${bytesLabel(src.place(b.length) - at)} at byte ${n(at)} that aren’t a frame: a frame starts with a ${idLength}-character ID of capital letters and digits.`
            );
            break;
        }
        const declared = major === 2 ? be(b, i + 3, 3) : major === 3 || plainSizes ? be(b, i + 4, 4) : syncsafe(b, i + 4);
        let length = declared;
        if (i + headLength + length > b.length) {
            warnings.push(`The ID3v2 tag’s ${id} frame says it takes ${bytesLabel(declared)}, more than the tag has left.`);
            length = b.length - i - headLength;
        }
        const f = readFrame(src, i, id, length, declared, major, plainSizes, flags, budget, warnings, entries, texts);
        budget -= count(f);
        frames.push(f);
        i += headLength + length;
    }
    children.push(...frames);
    const frameCount = frames.filter((f) => f.name !== 'Padding' && f.name !== 'Padding, not all zeros' && f.name !== 'Not a frame').length;

    let end = 10 + size;
    if (footer) {
        const at = 10 + size;
        const ok = latin1.decode(data.subarray(at, at + 3)) === '3DI';
        if (!ok) warnings.push(`The ID3v2 tag says it has a footer, but the 10 bytes after it don't start with "3DI".`);
        children.push({
            name: 'Footer',
            offset: at,
            length: Math.min(10, data.length - at),
            value: ok ? '3DI' : 'Missing',
            note: 'The header again, with “3DI” for “ID3”, so the tag can be found from the end of a file.',
            term: 'footer',
            children: ok
                ? [
                      field('Identifier', at, 3, '3DI', 'Says a tag’s footer is here.', 'file identifier', '3DI'),
                      field('Version', at + 3, 2, `2.${data[at + 3]}.${data[at + 4]}`, 'The same as the header’s.', 'version'),
                      field('Flags', at + 5, 1, hex(data[at + 5], 2), 'The same as the header’s.', 'flags'),
                      field('Size', at + 6, 4, bytesLabel(syncsafe(data, at + 6)), 'The same as the header’s.', 'size'),
                  ]
                : undefined,
        });
        end += 10;
    }
    return {
        field: {
            name: 'ID3v2 tag',
            offset: 0,
            length: Math.min(end, data.length),
            value: `Version 2.${major}, ${n(frameCount)} frame${frameCount === 1 ? '' : 's'}`,
            note: 'The tag before the sound: its title, artist, pictures and the rest.',
            children,
        },
        end: Math.min(end, data.length),
        texts,
        entries,
        warnings,
    };
}

const count = (f: Field): number => 1 + (f.children ?? []).reduce((s, c) => s + count(c), 0);

/** Whether 2.4 frames walk from `i` to padding or the tag's end, their sizes read as syncsafe or plain. */
function walks(b: Uint8Array, i: number, safe: boolean): boolean {
    for (let k = 0; k < 10_000 && i < b.length; k++) {
        if (b[i] === 0) return true;
        if (i + 10 > b.length || !/^[A-Z0-9]{4}$/.test(latin1.decode(b.subarray(i, i + 4)))) return false;
        i += 10 + (safe ? syncsafe(b, i + 4) : be(b, i + 4, 4));
    }
    return i === b.length;
}

/** Makes a field of bytes start..start+length of `src`. */
const at = (src: Source, name: string, start: number, length: number, value?: string | number, note?: string, term?: string, raw?: string | number) =>
    field(name, src.place(start), src.place(start + length) - src.place(start), value, note, term, raw);

/** A field made by BitFields on src.bytes, moved to where its bytes are in the file. */
function placed<T extends Field>(src: Source, f: T): T {
    const end = src.place(f.offset + f.length);
    f.offset = src.place(f.offset);
    f.length = end - f.offset;
    return f;
}

function extendedV23(src: Source, warnings: string[]): { field: Field; length: number } {
    const b = src.bytes;
    const size = be(b, 0, 4);
    const crc = b[4] & 0x80;
    if (size !== 6 && size !== 10) warnings.push(`The ID3v2.3 extended header says it’s ${bytesLabel(size)} long; it’s 6, or 10 with a CRC.`);
    const length = Math.min(4 + size, b.length);
    const kids = [
        at(src, 'Size', 0, 4, bytesLabel(size), 'How long the rest of the extended header is: 6 bytes, or 10 with a CRC.', 'Extended header size', size),
        at(src, 'Flags', 4, 2, crc ? 'CRC follows' : 'None', 'Bit 15 says a CRC of the frames follows.', 'Extended Flags', hex(be(b, 4, 2), 4)),
        at(src, 'Padding size', 6, 4, bytesLabel(be(b, 6, 4)), 'How long the padding after the frames is.', 'Size of padding', be(b, 6, 4)),
    ];
    if (crc && length >= 14) kids.push(at(src, 'CRC', 10, 4, hex(be(b, 10, 4), 8), 'A CRC-32 of the frames, padding not counted.', 'Total frame CRC', hex(be(b, 10, 4), 8)));
    return {
        field: {
            name: 'Extended header',
            offset: src.place(0),
            length: src.place(length) - src.place(0),
            value: bytesLabel(length),
            note: 'More about the tag: its padding, and a CRC.',
            children: kids,
        },
        length,
    };
}

function extendedV24(src: Source, warnings: string[]): { field: Field; length: number } {
    const b = src.bytes;
    const size = syncsafe(b, 0);
    const length = Math.min(size, b.length);
    if (size < 6) warnings.push(`The ID3v2.4 extended header says it’s ${bytesLabel(size)} long, less than the 6 it always takes.`);
    const flagBytes = b[4];
    const flags = b[5];
    const kids = [
        at(src, 'Size', 0, 4, bytesLabel(size), 'How long the extended header is, all of it; seven bits a byte.', 'Extended header size', size),
        at(src, 'Flag bytes', 4, 1, flagBytes, 'How many bytes of flags follow: always 1.', 'Number of flag bytes', flagBytes),
        at(
            src,
            'Flags',
            5,
            1,
            [flags & 0x40 && 'Update', flags & 0x20 && 'CRC', flags & 0x10 && 'Restrictions'].filter(Boolean).join(', ') || 'None',
            'Which of the extras follow: each with a byte of its length first.',
            'Extended Flags',
            flags.toString(2).padStart(8, '0')
        ),
    ];
    let k = 6;
    for (const [bit, name, note] of [
        [0x40, 'Update', 'This tag updates an earlier one in the file, rather than replacing it.'],
        [0x20, 'CRC', 'A CRC-32 of the frames and padding, as five bytes of seven bits.'],
        [0x10, 'Restrictions', 'Limits the tag keeps to: its size, its text’s encoding and length, its pictures’ format and size.'],
    ] as const) {
        if (!(flags & bit) || k >= length) continue;
        const len = b[k];
        kids.push({
            name,
            offset: src.place(k),
            length: src.place(Math.min(k + 1 + len, length)) - src.place(k),
            value: name === 'CRC' && len === 5 ? hex(syncsafe(b, k + 1, 5), 8) : name === 'Restrictions' && len === 1 ? b[k + 1].toString(2).padStart(8, '0') : bytesLabel(len),
            note,
        });
        k += 1 + len;
    }
    return {
        field: {
            name: 'Extended header',
            offset: src.place(0),
            length: src.place(length) - src.place(0),
            value: bytesLabel(length),
            note: 'More about the tag: whether it updates another, a CRC, and limits it keeps to.',
            children: kids,
        },
        length,
    };
}

/** One frame: its header and its contents. */
function readFrame(
    tag: Source,
    i: number,
    id: string,
    length: number,
    declared: number,
    major: number,
    plainSizes: boolean,
    tagFlags: number,
    budget: number,
    warnings: string[],
    entries: Entry[],
    texts: Map<string, string>
): Field {
    const b = tag.bytes;
    const key = major === 2 ? (V22[id] ?? id) : id;
    const [name, note] = FRAMES[key] ?? [id, 'A frame the ID3v2 specifications don’t define: a program’s own.'];
    const headLength = major === 2 ? 6 : 10;
    const head: Field[] = [
        at(tag, 'Frame ID', i, major === 2 ? 3 : 4, id, `Which frame this is: ${name.toLowerCase()}.`, 'Frame ID', id),
        at(
            tag,
            'Size',
            i + (major === 2 ? 3 : 4),
            major === 2 ? 3 : 4,
            bytesLabel(declared),
            major === 4 && !plainSizes
                ? 'How long the frame is after its header, seven bits a byte.'
                : major === 4
                  ? 'How long the frame is after its header. Version 2.4 has it seven bits a byte, but this tag has it as a plain number, as iTunes wrote it.'
                  : 'How long the frame is after its header.',
            'Size',
            declared
        ),
    ];
    let body = i + headLength;
    let end = i + headLength + length;
    let compressed = false;
    let encrypted = false;
    let unsync = false;
    let dataLength: number | undefined;
    if (major > 2) {
        const r = new BitFields(b, i + 8);
        const kids: Field[] = [];
        const flag = (name: string, note: string, term: string) =>
            kids.push(
                placed(
                    tag,
                    r.field(name, 1, (v) => (v ? 'Yes' : 'No'), note, term)
                )
            );
        const skip = (count: number) => {
            const f = r.field('Unused', count, (v) => v, 'Not used: always 0.');
            if (f.number) warnings.push(`The ID3v2 tag’s ${id} frame sets flags its version doesn’t define.`);
            kids.push(placed(tag, f));
        };
        const v = be(b, i + 8, 2);
        if (major === 3) {
            flag('Discard if the tag changes', 'Whether a program that changes the tag, and doesn’t know this frame, should drop it.', 'Tag alter preservation');
            flag('Discard if the file changes', 'Whether a program that changes the sound, and doesn’t know this frame, should drop it.', 'File alter preservation');
            flag('Read only', 'Whether the frame is meant not to be changed.', 'Read only');
            skip(5);
            flag('Compressed', 'Whether the frame’s contents are zlib-compressed, after their size before.', 'Compression');
            flag('Encrypted', 'Whether the frame’s contents are encrypted, by a method an ENCR frame registers.', 'Encryption');
            flag('Grouped', 'Whether the frame belongs to a group, whose number follows.', 'Grouping identity');
            skip(5);
            compressed = !!(v & 0x80);
            encrypted = !!(v & 0x40);
        } else {
            skip(1);
            flag('Discard if the tag changes', 'Whether a program that changes the tag, and doesn’t know this frame, should drop it.', 'Tag alter preservation');
            flag('Discard if the file changes', 'Whether a program that changes the sound, and doesn’t know this frame, should drop it.', 'File alter preservation');
            flag('Read only', 'Whether the frame is meant not to be changed.', 'Read only');
            skip(5);
            flag('Grouped', 'Whether the frame belongs to a group, whose number follows.', 'Grouping identity');
            skip(2);
            flag('Compressed', 'Whether the frame’s contents are zlib-compressed.', 'Compression');
            flag('Encrypted', 'Whether the frame’s contents are encrypted, by a method an ENCR frame registers.', 'Encryption');
            flag('Unsynchronized', 'Whether a 0 was put after every FF in the frame that could be read as a sync.', 'Unsynchronisation');
            flag('Data length', 'Whether the frame’s length before compression and unsynchronization follows.', 'Data length indicator');
            compressed = !!(v & 0x08);
            encrypted = !!(v & 0x04);
            unsync = !!(v & 0x02) || !!(tagFlags & 0x80);
        }
        head.push({ name: 'Flags', offset: tag.place(i + 8), length: tag.place(i + 10) - tag.place(i + 8), value: hex(v, 4), term: 'Flags', raw: v.toString(2).padStart(16, '0'), children: kids });
        // What the flags add, in the order of the flags that add them.
        const extra = (name: string, count: number, value: (at: number) => string | number, note: string, term: string) => {
            if (body + count > end) return;
            head.push(at(tag, name, body, count, value(body), note, term, value(body)));
            body += count;
        };
        if (major === 3) {
            if (v & 0x80) extra('Size before compression', 4, (p) => be(b, p, 4), 'How long the contents are once decompressed.', 'Decompressed size');
            if (v & 0x40) extra('Encryption method', 1, (p) => b[p], 'Which method, of those ENCR frames register, encrypted it.', 'Encryption method');
            if (v & 0x20) extra('Group', 1, (p) => b[p], 'Which group, of those GRID frames register, the frame belongs to.', 'Group symbol');
        } else {
            if (v & 0x40) extra('Group', 1, (p) => b[p], 'Which group, of those GRID frames register, the frame belongs to.', 'Group symbol');
            if (v & 0x04) extra('Encryption method', 1, (p) => b[p], 'Which method, of those ENCR frames register, encrypted it.', 'Encryption method');
            if (v & 0x01) {
                dataLength = syncsafe(b, body);
                extra('Data length', 4, () => dataLength!, 'How long the contents are once decompressed and synchronized again, seven bits a byte.', 'Data length indicator');
            }
        }
    }
    const frameHeader: Field = { name: 'Frame header', offset: tag.place(i), length: tag.place(body) - tag.place(i), value: id, children: head };

    let contents: { value: string; fields: Field[] };
    let src = tag;
    let from = body;
    if (unsync) {
        src = resync(tag, body, end);
        from = 0;
        end = src.bytes.length;
    }
    if (encrypted) {
        contents = {
            value: bytesLabel(end - from),
            fields: [at(src, 'Encrypted data', from, end - from, bytesLabel(end - from), 'The frame’s contents, encrypted: they can’t be read without the method and its key.')],
        };
    } else if (compressed) {
        let value: string;
        try {
            const out = inflate(src.bytes.subarray(from, end), dataLength ?? 0);
            const inner = frameContents(plain(out, 0, out.length), 0, out.length, key, major, warnings, [], texts, id);
            value = `${inner.value} (compressed: ${bytesLabel(out.length)} decompressed)`;
        } catch (e) {
            value = bytesLabel(end - from);
            warnings.push(`The ID3v2 tag’s ${id} frame couldn’t be decompressed: ${(e as Error).message}`);
        }
        contents = { value, fields: [at(src, 'Compressed contents', from, end - from, value, 'The frame’s contents, zlib-compressed.')] };
    } else {
        contents = frameContents(src, from, end, key, major, warnings, entries, texts, id);
    }
    const kids = budget > 0 ? [frameHeader, ...contents.fields] : undefined;
    return { name, offset: tag.place(i), length: tag.place(i + headLength + length) - tag.place(i), value: contents.value, note, term: id, children: kids };
}

interface Text {
    text: string;
    /** Where the text ends, and where its terminator does. */
    end: number;
    next: number;
}

/** A string in an encoding, ending at a terminator (one 0 byte, or two for UTF-16) or at `limit`. */
function readString(b: Uint8Array, from: number, limit: number, encoding: number): Text {
    const wide = encoding === 1 || encoding === 2;
    let end = from;
    if (wide) {
        while (end + 1 < limit && (b[end] || b[end + 1])) end += 2;
        if (end + 1 >= limit) end = limit;
    } else {
        while (end < limit && b[end]) end++;
    }
    const next = Math.min(limit, end + (end < limit ? (wide ? 2 : 1) : 0));
    const bytes = b.subarray(from, end);
    let text: string;
    if (encoding === 0) text = latin1.decode(bytes);
    else if (encoding === 3) text = new TextDecoder('utf-8').decode(bytes);
    else if (encoding === 2) text = new TextDecoder('utf-16be').decode(bytes);
    // UTF-16 with a byte order mark; without one (which the spec doesn't allow), as little-endian, as Windows writes it.
    else if (bytes[0] === 0xfe && bytes[1] === 0xff) text = new TextDecoder('utf-16be').decode(bytes.subarray(2));
    else text = new TextDecoder('utf-16le').decode(bytes[0] === 0xff && bytes[1] === 0xfe ? bytes.subarray(2) : bytes);
    return { text, end, next };
}

/** A frame's contents, by its kind. */
function frameContents(
    src: Source,
    from: number,
    end: number,
    key: string,
    major: number,
    warnings: string[],
    entries: Entry[],
    texts: Map<string, string>,
    id: string
): { value: string; fields: Field[] } {
    const b = src.bytes;
    const fields: Field[] = [];
    let p = from;
    let encoding = 0;
    const encodingField = () => {
        if (p >= end) return;
        encoding = b[p];
        const known = encoding <= (major === 4 ? 3 : 1);
        if (!known) warnings.push(`The ID3v2 tag’s ${id} frame gives text encoding ${encoding}, which version 2.${major} doesn’t have: it’s read as ISO-8859-1.`);
        fields.push(
            at(
                src,
                'Text encoding',
                p,
                1,
                ENCODINGS[encoding] ?? 'Not defined',
                major === 4
                    ? 'How the frame’s text is written: 0 ISO-8859-1, 1 UTF-16 with a byte order mark, 2 UTF-16 big-endian, 3 UTF-8.'
                    : 'How the frame’s text is written: 0 ISO-8859-1, 1 UTF-16 with a byte order mark.',
                'Text encoding',
                encoding
            )
        );
        if (!known) encoding = 0;
        p++;
    };
    /** The next string, as a field (and its terminator as one); `enc` overrides the frame's encoding (URLs, MIME types). */
    const string = (name: string, note: string, term: string, enc = encoding, last = false): string => {
        const s = readString(b, p, end, enc);
        const textEnd = last && s.end === end ? end : s.end;
        fields.push(at(src, name, p, textEnd - p, clip(s.text), note, term));
        if (s.next > s.end) fields.push(at(src, 'End of text', s.end, s.next - s.end, 'Terminator', `Ends the ${name.toLowerCase()}: ${s.next - s.end === 2 ? 'two zero bytes' : 'a zero byte'}.`));
        p = s.next;
        return s.text;
    };
    const rest = (name: string, note: string, term?: string, value?: string): string => {
        const v = value ?? bytesLabel(end - p);
        if (end > p) fields.push(at(src, name, p, end - p, v, note, term));
        p = end;
        return v;
    };
    const remember = (text: string) => {
        if (!texts.has(key)) texts.set(key, text);
    };

    if (key[0] === 'T' && key !== 'TXXX') {
        encodingField();
        // 2.4 can hold several values, each ended by a terminator; 2.3 one, which may or may not have a terminator.
        const values: string[] = [];
        for (let k = 0; p < end && k < 1000; k++) {
            const s = readString(b, p, end, encoding);
            values.push(s.text);
            fields.push(at(src, values.length > 1 ? `Value ${values.length}` : 'Text', p, s.end - p, clip(meaning(key, s.text)), FRAMES[key]?.[1] ?? 'The frame’s text.', 'Information', clip(s.text)));
            if (s.next > s.end) fields.push(at(src, 'End of text', s.end, s.next - s.end, 'Terminator', 'Ends a value: more can follow in version 2.4.'));
            p = s.next;
            if (major < 4) break;
            if (s.next === end) break;
        }
        if (p < end) rest('After the text', 'Bytes after the text’s terminator, which the frame doesn’t use.');
        const shown = values.filter((v) => v !== '' || values.length === 1);
        const value = shown.map((v) => meaning(key, v)).join(' / ');
        remember(value);
        return { value: clip(value), fields };
    }
    if (key === 'TXXX') {
        encodingField();
        const description = string('Description', 'What the text is: the frame’s own name for it.', 'Description');
        const value = p < end ? string('Value', 'The text.', 'Value', encoding, true) : '';
        texts.set(`TXXX:${description}`, value);
        return { value: clip(`${description}: ${value}`), fields };
    }
    if (key[0] === 'W' && key !== 'WXXX') {
        const url = string('URL', 'The web address, in ISO-8859-1.', 'URL', 0, true);
        return { value: clip(url), fields };
    }
    if (key === 'WXXX') {
        encodingField();
        const description = string('Description', 'What the link is.', 'Description');
        const url = p < end ? string('URL', 'The web address, in ISO-8859-1.', 'URL', 0, true) : '';
        return { value: clip(description ? `${description}: ${url}` : url), fields };
    }
    if (key === 'COMM' || key === 'USLT') {
        encodingField();
        const language = latin1.decode(b.subarray(p, Math.min(p + 3, end)));
        fields.push(at(src, 'Language', p, Math.min(3, end - p), language, 'Which language the text is in, as three letters of ISO 639-2: eng for English.', 'Language', language));
        p = Math.min(p + 3, end);
        const description = string('Description', 'A short description of the text, which tells comments apart.', 'Content descriptor');
        const text = p < end ? string(key === 'COMM' ? 'Comment' : 'Lyrics', key === 'COMM' ? 'The comment.' : 'The words.', key === 'COMM' ? 'The actual text' : 'Lyrics/text', encoding, true) : '';
        if (key === 'COMM' && !texts.has('COMM')) texts.set('COMM', text);
        return { value: clip(description ? `${description}: ${text}` : text), fields };
    }
    if (key === 'APIC') {
        encodingField();
        let mime: string;
        if (major === 2) {
            mime = latin1.decode(b.subarray(p, Math.min(p + 3, end)));
            fields.push(at(src, 'Image format', p, Math.min(3, end - p), mime, 'What kind of picture it is, in three letters: JPG or PNG.', 'Image format', mime));
            p = Math.min(p + 3, end);
        } else {
            mime = string('MIME type', 'What kind of picture it is, such as image/jpeg; “-->” says the picture data is a link to it.', 'MIME type', 0);
        }
        const type = b[p];
        if (p < end) fields.push(at(src, 'Picture type', p, 1, PICTURE_TYPES[type] ?? `${type} (not defined)`, 'What the picture shows, from the specification’s list of 21.', 'Picture type', type));
        p = Math.min(p + 1, end);
        const description = string('Description', 'A short description of the picture.', 'Description');
        const size = end - p;
        const kind = PICTURE_TYPES[type] ?? 'Picture';
        rest('Picture data', 'The picture’s file, which Contents opens.', 'Picture data', bytesLabel(size));
        if (size > 0) {
            const ext = /png/i.test(mime) ? 'png' : /jpe?g/i.test(mime) ? 'jpg' : /gif/i.test(mime) ? 'gif' : /bmp/i.test(mime) ? 'bmp' : 'bin';
            entries.push({ name: null, label: `${(description || kind).replace(/[\\/:*?"<>|]/g, '_')}.${ext}`, offset: src.place(end - size), size, data: src.bytes.subarray(end - size, end) });
        }
        return { value: `${kind}, ${mime || 'no type'}, ${bytesLabel(size)}`, fields };
    }
    if (key === 'GEOB') {
        encodingField();
        const mime = string('MIME type', 'What kind of file it is.', 'MIME type', 0);
        const file = string('File name', 'The file’s name.', 'Filename');
        const description = string('Description', 'What the object is.', 'Content description');
        const size = end - p;
        rest('Object', 'The file itself, which Contents opens.', 'Encapsulated object', bytesLabel(size));
        if (size > 0) entries.push({ name: null, label: file || description || 'object', offset: src.place(end - size), size, data: src.bytes.subarray(end - size, end) });
        return { value: clip(`${description || file || 'Object'} (${mime || 'no type'}), ${bytesLabel(size)}`), fields };
    }
    if (key === 'PRIV') {
        const owner = string('Owner', 'Who the data belongs to: a program’s name, or a URL or e-mail address of its maker.', 'Owner identifier', 0);
        const data = b.subarray(p, end);
        const value = privateValue(owner, data);
        rest('Private data', 'Data only its owner’s programs read.', 'The private data', value);
        return { value: clip(`${owner}: ${value}`), fields };
    }
    if (key === 'UFID') {
        const owner = string('Owner', 'The database the identifier is from, as a URL or e-mail address.', 'Owner identifier', 0);
        const data = b.subarray(p, end);
        const value = printable(data) ? latin1.decode(data) : Array.from(data.subarray(0, 64), (v) => hex(v, 2)).join(' ');
        rest('Identifier', 'The recording’s identifier in that database: up to 64 bytes.', 'Identifier', clip(value));
        return { value: clip(`${owner}: ${value}`), fields };
    }
    if (key === 'POPM') {
        const email = string('E-mail', 'Whose rating and play count these are.', 'Email to user', 0);
        let rating = 0;
        if (p < end) {
            rating = b[p];
            fields.push(
                at(
                    src,
                    'Rating',
                    p,
                    1,
                    rating ? `${rating} of 255` : 'None',
                    'The rating, 1 the worst and 255 the best; 0 is none. Windows Media Player shows 1, 64, 128, 196 and 255 as one to five stars.',
                    'Rating',
                    rating
                )
            );
            p++;
        }
        const plays = end - p <= 8 ? be(b, p, end - p) : NaN;
        if (p < end) rest('Play count', 'How many times it’s been played: as many bytes as it needs, at least four.', 'Counter', Number.isNaN(plays) ? bytesLabel(end - p) : n(plays));
        return { value: clip(`${email}: ${rating ? `${rating} of 255` : 'no rating'}`), fields };
    }
    if (key === 'PCNT') {
        const plays = end - p <= 8 ? be(b, p, end - p) : NaN;
        rest('Play count', 'How many times it’s been played: as many bytes as it needs, at least four.', 'Counter', Number.isNaN(plays) ? bytesLabel(end - p) : n(plays));
        return { value: Number.isNaN(plays) ? 'Too big to show' : `${n(plays)} plays`, fields };
    }
    if (key === 'RVA2' || key === 'XRVA') {
        const what = string('Identification', 'What the adjustment is for, such as “track” or “album”.', 'Identification', 0);
        const channels: string[] = [];
        for (let k = 0; p + 4 <= end && k < 256; k++) {
            const type = b[p];
            const adjustment = ((b[p + 1] << 24) >> 16) | b[p + 2];
            const peakBits = b[p + 3];
            const peakBytes = Math.ceil(peakBits / 8);
            const length = Math.min(4 + peakBytes, end - p);
            const dB = adjustment / 512;
            const channel = CHANNELS[type] ?? `Channel type ${type}`;
            channels.push(`${channel} ${dB >= 0 ? '+' : ''}${dB.toFixed(2)} dB`);
            fields.push({
                name: channel,
                offset: src.place(p),
                length: src.place(p + length) - src.place(p),
                value: `${dB >= 0 ? '+' : ''}${dB.toFixed(2)} dB`,
                children: [
                    at(src, 'Channel', p, 1, channel, 'Which channel the adjustment is for.', 'Type of channel', type),
                    at(src, 'Adjustment', p + 1, 2, `${dB >= 0 ? '+' : ''}${dB.toFixed(2)} dB`, 'How much louder or quieter to play it, in 512ths of a decibel.', 'Volume adjustment', adjustment),
                    at(src, 'Peak bits', p + 3, 1, peakBits, 'How many bits the peak takes.', 'Bits representing peak', peakBits),
                    ...(peakBytes && length > 4 ? [at(src, 'Peak', p + 4, length - 4, be(b, p + 4, Math.min(length - 4, 6)), 'The loudest sample’s size.', 'Peak volume')] : []),
                ],
            });
            p += length;
        }
        if (p < end) rest('Not read', 'Bytes after the last whole channel.');
        return { value: clip(`${what}: ${channels.join(', ')}`), fields };
    }
    if (key === 'MCDI') {
        rest('CD table of contents', 'The CD’s table of contents as the drive read it: where each track starts.', 'CD TOC');
        return { value: bytesLabel(end - from), fields };
    }
    rest('Data', key in FRAMES ? 'The frame’s contents, which aren’t broken down here.' : 'The frame’s contents: what they mean is up to the program that wrote them.');
    return { value: bytesLabel(end - from), fields };
}

const CHANNELS = ['Other', 'Master volume', 'Front right', 'Front left', 'Back right', 'Back left', 'Front center', 'Back center', 'Subwoofer'];

const printable = (data: Uint8Array) => data.length > 0 && data.every((v) => v >= 0x20 && v < 0x7f);

/** What a PRIV frame's data says, for the owners whose data is known: Windows Media's GUIDs, text and levels. */
function privateValue(owner: string, data: Uint8Array): string {
    if (/^WM\/(MediaClass(Primary|Secondary)ID|WMContentID|WMCollectionID|WMCollectionGroupID)$/.test(owner) && data.length === 16) return guid(data, 0);
    if ((owner === 'WM/UniqueFileIdentifier' || owner === 'WM/Provider') && data.length % 2 === 0) return new TextDecoder('utf-16le').decode(data).replace(/\0+$/, '');
    if ((owner === 'AverageLevel' || owner === 'PeakValue') && data.length === 4) return n(data[0] | (data[1] << 8) | (data[2] << 16) | (data[3] * 0x1000000));
    if (printable(data)) return clip(latin1.decode(data));
    return bytesLabel(data.length);
}

/** A text frame's value in words, where its kind says how: genres by name, track numbers, lengths. */
function meaning(key: string, text: string): string {
    if (key === 'TCON') {
        // "(17)", "(17)Rock", "(RX)", "(CR)", or in 2.4 a bare number.
        const genres: string[] = [];
        let rest = text;
        for (let m = /^\((\d+|RX|CR)\)/.exec(rest); m; m = /^\((\d+|RX|CR)\)/.exec(rest)) {
            genres.push(m[1] === 'RX' ? 'Remix' : m[1] === 'CR' ? 'Cover' : (GENRES[Number(m[1])] ?? `Genre ${m[1]}`));
            rest = rest.slice(m[0].length);
        }
        if (rest.startsWith('((')) rest = rest.slice(1);
        if (/^\d+$/.test(rest)) rest = GENRES[Number(rest)] ?? rest;
        if (rest && !genres.includes(rest)) genres.push(rest);
        return genres.join(', ') || text;
    }
    if (key === 'TRCK' || key === 'TPOS') {
        const m = /^(\d+)\/(\d+)$/.exec(text);
        return m ? `${Number(m[1])} of ${Number(m[2])}` : text;
    }
    if (key === 'TLEN' && /^\d+$/.test(text)) {
        const ms = Number(text);
        return `${Math.floor(ms / 60000)}:${((ms % 60000) / 1000).toFixed(3).padStart(6, '0')}`;
    }
    if (key === 'TCMP') return text === '1' ? 'Yes' : text === '0' ? 'No' : text;
    return text;
}
