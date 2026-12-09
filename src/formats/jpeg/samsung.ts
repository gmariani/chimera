import { bytesLabel, field, hex } from '../../core/bytes';
import type { Entry, Field } from '../../core/types';
import { MOBILE_COUNTRY_CODES } from './mobile-country-codes';

/**
 * Samsung's trailer: what Samsung's phones and tablets (the Galaxy S4 on) add after a JPEG's end: named blocks of
 * data, then a directory of them that ends the file, so it's found from the end. Every number is little-endian.
 *
 * - Each block: 2 zero bytes, its type (16 bits), the length of its name (32 bits), the name in ASCII
 *   ("Image_UTC_Data"), then its data.
 * - The directory: "SEFH", a version (101 to 107 are seen), the number of blocks, and 12 bytes for each: 2 zero bytes,
 *   the block's type, how far before the directory's start the block starts, and its size.
 * - Then the directory's length (32 bits) and "SEFT", the file's last 8 bytes.
 *
 * Samsung hasn't published it. The layout and the blocks' meanings are from exiftool's Samsung.pm (Phil Harvey, from
 * Samsung's files; facts only), checked here against photos from Galaxy phones.
 */

/** Blocks whose meaning is known, by type: a name in words and what it holds. Most blocks are named well in the file. */
const KINDS: Record<number, { name: string; note: string; kind: 'time' | 'country' | 'file' }> = {
    0x0001: { name: 'Picture', note: 'Another picture, as a JPEG: a Dual Shot’s other camera, say.', kind: 'file' },
    0x0100: { name: 'Sound', note: 'The sound a Sound & Shot photo was taken with.', kind: 'file' },
    0x0201: { name: 'Surround shot video', note: 'The video of a Surround Shot (an interactive panorama).', kind: 'file' },
    0x0a01: { name: 'Time taken', note: 'When the picture was taken, by the phone’s clock, in UTC: written as the number of milliseconds since the start of 1970.', kind: 'time' },
    0x0a20: { name: 'Other camera’s picture', note: 'The picture the other camera took at the same moment (a dual camera shot), as a JPEG.', kind: 'file' },
    0x0a30: { name: 'Motion photo video', note: 'The few seconds of video a Motion Photo keeps from before the shot, as an MP4.', kind: 'file' },
    0x0aa1: {
        name: 'Network country',
        note: 'The mobile country code (ITU-T E.212) of the phone network the phone was on when the picture was taken: the country it was in, by its network.',
        kind: 'country',
    },
};

export interface SamsungTrailer {
    /** Where the trailer starts: its first block. */
    start: number;
    field: Field;
    entries: Entry[];
    warnings: string[];
}

const ascii = (data: Uint8Array) => String.fromCharCode(...data.subarray(0, 4096));

/**
 * The Samsung trailer that ends the file, if one does: not before `from`, where the JPEG ends. Null when the file
 * doesn't end with a directory that holds together.
 */
export function readSamsungTrailer(data: Uint8Array, from: number): SamsungTrailer | null {
    const end = data.length;
    if (end - from < 8 + 12 || ascii(data.subarray(end - 4)) !== 'SEFT') return null;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const u16 = (at: number) => view.getUint16(at, true);
    const u32 = (at: number) => view.getUint32(at, true);

    const length = u32(end - 8);
    const dir = end - 8 - length;
    if (length < 12 || dir < from || ascii(data.subarray(dir, dir + 4)) !== 'SEFH') return null;
    const version = u32(dir + 4);
    const count = u32(dir + 8);
    if (12 + count * 12 > length) return null;

    const warnings: string[] = [];
    const entries: Entry[] = [];
    const n = (v: number) => v.toLocaleString('en-US');

    // The directory.
    const listed: { type: number; at: number; size: number; k: number }[] = [];
    const rows: Field[] = [];
    for (let k = 0; k < count; k++) {
        const e = dir + 12 + k * 12;
        const [pad, type, back, size] = [u16(e), u16(e + 2), u32(e + 4), u32(e + 8)];
        const at = dir - back;
        const fits = back <= dir - from && size >= 8 && size <= back;
        if (!fits)
            warnings.push(
                `Samsung’s trailer lists a block ${n(back)} bytes before its directory, of ${n(size)} bytes, which ${back > dir - from ? 'starts before the picture ends' : size < 8 ? 'is too small to hold a block' : 'runs into the directory'}: it’s passed over.`
            );
        else listed.push({ type, at, size, k });
        rows.push({
            name: `Block ${k + 1}`,
            offset: e,
            length: 12,
            value: fits ? `${bytesLabel(size)} at byte ${n(at)}` : 'Not where it can be',
            children: [
                field('Zero', e, 2, pad, 'Always 0.', undefined, pad),
                field('Type', e + 2, 2, hex(type, 4), 'Which kind of block it is.', undefined, type),
                field('Starts', e + 4, 4, `${n(back)} bytes before the directory (byte ${n(at)})`, 'Where the block starts, counted back from the directory’s first byte.', undefined, back),
                field('Size', e + 8, 4, bytesLabel(size), 'How long the block is, all of it.', undefined, size),
            ],
        });
    }
    const directory: Field = {
        name: 'Directory',
        offset: dir,
        length: length + 8,
        value: `${n(count)} block${count === 1 ? '' : 's'}`,
        note: 'Where each block is. It ends the file, so it’s found from the end.',
        term: 'SEFH',
        children: [
            field('Signature', dir, 4, 'SEFH', 'Says the directory starts here.', undefined, 'SEFH'),
            field('Version', dir + 4, 4, version, 'The trailer’s version: 101 to 107 are seen.', undefined, version),
            field('Blocks', dir + 8, 4, n(count), 'How many blocks the directory lists.', undefined, count),
            ...rows,
            ...(length > 12 + count * 12
                ? [field('Padding', dir + 12 + count * 12, length - 12 - count * 12, bytesLabel(length - 12 - count * 12), 'Between the last entry and the end of the directory.')]
                : []),
            field('Directory length', end - 8, 4, bytesLabel(length), 'How long the directory is, from “SEFH”: how the directory is found, back from the end.', undefined, length),
            field('Signature', end - 4, 4, 'SEFT', 'Says the file ends with Samsung’s trailer.', undefined, 'SEFT'),
        ],
    };

    // The blocks, in the order they're in the file.
    const blocks: Field[] = [];
    let start = dir;
    let covered = -1;
    for (const b of listed.sort((x, y) => x.at - y.at)) {
        start = Math.min(start, b.at);
        if (b.at < covered) {
            warnings.push(`Samsung’s trailer lists block ${b.k + 1} over the end of the one before it.`);
            continue;
        }
        if (covered >= 0 && b.at > covered) blocks.push(gap(covered, b.at - covered, warnings));
        covered = b.at + b.size;
        const [pad, type, nameLength] = [u16(b.at), u16(b.at + 2), u32(b.at + 4)];
        const head = [
            field('Zero', b.at, 2, pad, 'Always 0.', undefined, pad),
            field('Type', b.at + 2, 2, hex(type, 4), 'Which kind of block it is: the same as its directory entry says.', undefined, type),
        ];
        if (type !== b.type) warnings.push(`Samsung’s trailer’s block ${b.k + 1} says it’s of type ${hex(type, 4)}, but its directory entry says ${hex(b.type, 4)}.`);
        if (nameLength > b.size - 8) {
            warnings.push(`Samsung’s trailer’s block ${b.k + 1} gives its name ${n(nameLength)} bytes, more than the block has.`);
            blocks.push({
                name: `Block ${b.k + 1}`,
                offset: b.at,
                length: b.size,
                value: bytesLabel(b.size),
                children: [...head, field('Rest', b.at + 4, b.size - 4, bytesLabel(b.size - 4), 'Can’t be read: its name’s length is wrong.')],
            });
            continue;
        }
        const name = ascii(data.subarray(b.at + 8, b.at + 8 + Math.min(nameLength, 256))).replace(/[^\x20-\x7e]/g, '?');
        const body = data.subarray(b.at + 8 + nameLength, b.at + b.size);
        const bodyAt = b.at + 8 + nameLength;
        const known = KINDS[b.type];
        const text = ascii(body);
        let value: string;
        let raw: string | undefined;
        if (known?.kind === 'time' && /^\d{1,15}$/.test(text)) {
            const date = new Date(Number(text));
            value = Number.isNaN(date.getTime())
                ? text
                : `${date
                      .toISOString()
                      .replace('T', ' ')
                      .replace(/\.\d+Z$/, '')} UTC`;
            raw = text;
        } else if (known?.kind === 'country' && /^\d{3}$/.test(text)) {
            value = `${text} (${MOBILE_COUNTRY_CODES[Number(text)] ?? 'no country has it'})`;
            raw = text;
        } else if (known?.kind !== 'file' && body.length <= 256 && /^[\x20-\x7e]*$/.test(text)) {
            value = text || 'Empty';
        } else if (known?.kind !== 'file' && body.length <= 32) {
            value = Array.from(body, (v) => hex(v, 2)).join(' ');
        } else {
            value = bytesLabel(body.length);
            if (body.length) entries.push({ name: null, label: name || `samsung block ${b.k + 1}`, offset: bodyAt, size: body.length, data: body });
        }
        blocks.push({
            name: known?.name ?? name,
            offset: b.at,
            length: b.size,
            value,
            note: known?.note ?? 'A block whose meaning isn’t known: Samsung hasn’t published them.',
            term: name,
            ...(raw !== undefined ? { raw } : {}),
            children: [
                ...head,
                field('Name length', b.at + 4, 4, bytesLabel(nameLength), 'How long the block’s name is.', undefined, nameLength),
                field('Name', b.at + 8, nameLength, name, 'The block’s name, as Samsung’s software calls it.', undefined, name),
                field('Data', bodyAt, body.length, value, known?.note ?? 'What the block holds.', undefined, raw),
            ],
        });
    }
    if (covered >= 0 && covered < dir) blocks.push(gap(covered, dir - covered, warnings));

    return {
        start,
        field: {
            name: 'Samsung trailer',
            offset: start,
            length: end - start,
            value: `${n(listed.length)} block${listed.length === 1 ? '' : 's'}`,
            note: 'What Samsung’s phones add after the picture: when it was taken, the country of the phone’s network, and for some shots a video, a sound or another picture. Samsung hasn’t published it.',
            children: [...blocks, directory],
        },
        entries,
        warnings,
    };
}

/** Bytes between blocks: zeros, or something no block accounts for. */
function gap(at: number, length: number, warnings: string[]): Field {
    warnings.push(`${bytesLabel(length)} in Samsung’s trailer, at byte ${at.toLocaleString('en-US')}, aren’t in any block its directory lists.`);
    return field('Not pointed to', at, length, bytesLabel(length), 'Bytes no block of the directory accounts for.');
}
