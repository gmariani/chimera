import { bytesLabel } from '../core/bytes';
import { FieldReader, glimpse, quoted, textOf } from '../core/field-reader';
import type { Listed } from '../core/listed';
import type { Field } from '../core/types';

/**
 * The parts every RIFF file has, as fields, for the readers of WAV, AVI and ANI: the header, the chunks (four letters
 * and a u32 size, padded to an even length), the lists of chunks, and the INFO list's texts. The terms are those of
 * Microsoft's "AVI RIFF File Reference" (https://learn.microsoft.com/windows/win32/directshow/avi-riff-file-reference)
 * for the parts of any RIFF file, and the INFO texts' names those of Microsoft's and IBM's "Multimedia Programming
 * Interface and Data Specifications 1.0" (1991), which defined RIFF.
 */

export interface RiffChunk {
    id: string;
    /** Where it starts, and where its data does. */
    at: number;
    start: number;
    /** How much data it has: what it says, or what there is when that runs past the end. */
    size: number;
    end: number;
}

/** What a chunk is, for the field it's in; `rest` names what its reader left unread. */
export interface ChunkSaid {
    name: string;
    value?: string;
    note: string;
    term?: string;
    rest?: [name: string, note: string];
}

export interface ChunkWalk {
    data: Uint8Array;
    warn(text: string): void;
    /** What's said of a chunk the format doesn't have. */
    unknown: string;
}

/** The 12 bytes a RIFF file starts with, or a RIFF after the first. */
export function riffHeader(data: Uint8Array, at: number, form: string, wholeLength = false): Field {
    const r = new FieldReader(data, at);
    return r.group(
        'RIFF header',
        undefined,
        () => {
            r.fixed('ID', 'ckID', 4, 'Four letters that mark a RIFF file: Resource Interchange File Format.');
            r.u32('Size', 'fileSize', {
                show: bytesLabel,
                note: wholeLength ? 'The whole file’s length, its first 8 bytes too. The format counts only what follows this field, but Windows takes both.' : 'How many bytes follow this field.',
            });
            return r.fixed('Form', 'fileType', 4, form);
        },
        'What kind of RIFF file this is, and how long.'
    )!;
}

const PADDING = 'Chunks start at even places, so one with an odd size has a byte more.';

/**
 * The chunks from `from` to `to`. `read` reads one's data with the reader it's given, and says what it is; null when it
 * isn't one it knows. With `listed`, the chunks go there and only as many as it has room for are broken down.
 */
export function riffChunks(walk: ChunkWalk, from: number, to: number, where: string, read: (c: RiffChunk, r: FieldReader) => ChunkSaid | null, listed?: Listed): Field[] {
    const { data, warn } = walk;
    const out: Field[] = [];
    const look = new FieldReader(data, 0, 0, true);
    let p = from;
    while (p + 8 <= to) {
        const id = textOf(data.subarray(p, p + 4));
        let size = look.u32At(p + 4);
        if (p + 8 + size > to) {
            // A program that writes a file as it's made (to a pipe) can't go back to fill in the size, and leaves this.
            if (size !== 0xffffffff) warn(`The ${JSON.stringify(id)} chunk ${where}says it’s ${bytesLabel(size)}, past where ${where ? 'its list' : 'the file'} ends: it’s been cut short.`);
            size = to - p - 8;
        }
        const c: RiffChunk = { id, at: p, start: p + 8, size, end: p + 8 + size };
        const r = new FieldReader(data, p);
        const list = id === 'LIST';
        r.fixed('ID', 'ckID', 4, 'Four letters that say what the chunk holds.');
        r.u32('Size', list ? 'listSize' : 'ckSize', { show: bytesLabel, note: 'How much data follows this field, without any padding.' });
        const said = read(c, r) ?? { name: `Chunk ${quoted(id)}`, value: bytesLabel(size), note: walk.unknown, term: id };
        if (r.at < c.end) r.bytes(said.rest?.[0] ?? 'Data', 'ckData', c.end - r.at, said.rest?.[1] ?? 'What the chunk holds.');
        if (size & 1 && c.end < to) {
            r.at = c.end;
            r.bytes('Padding', undefined, 1, PADDING);
        }
        const next = c.end + (size & 1 && c.end < to ? 1 : 0);
        const whole: Field = { name: said.name, offset: p, length: next - p, value: said.value, note: said.note, term: said.term ?? id };
        if (listed) listed.add(whole, () => r.fields);
        else out.push({ ...whole, children: r.fields });
        p = next;
    }
    if (listed) out.push(...listed.fields);
    if (p < to) out.push({ name: 'Too short for a chunk', offset: p, length: to - p, value: bytesLabel(to - p), note: 'A chunk takes at least 8 bytes, so nothing reads these.' });
    return out;
}

/** The four letters after a LIST's size, which say what it lists. */
export const listType = (r: FieldReader, c: RiffChunk): string => (c.size >= 4 ? r.fixed('Form', 'listType', 4, 'Four letters that say what the list holds.') : '');

/** Room left empty, which most RIFF files may have. */
export const junk = (c: RiffChunk): ChunkSaid | null =>
    c.id === 'JUNK' || c.id === 'junk' || c.id === 'PAD '
        ? {
              name: 'Filler',
              value: bytesLabel(c.size),
              note: 'Room left empty, such as to start the next chunk at a round place on the disc. Every program skips it.',
              rest: ['Filler', 'It can hold anything: often zeros, or what was in memory when the file was written.'],
          }
        : null;

/** The texts an INFO list can have. */
const INFO: Record<string, [name: string, note: string]> = {
    IARL: ['Archive', 'Where the original is kept.'],
    IART: ['Artist', 'Who made what’s in the file.'],
    ICMS: ['Commissioned by', 'Who had it made.'],
    ICMT: ['Comment', 'Anything else about it.'],
    ICOP: ['Copyright', 'Who it belongs to.'],
    ICRD: ['Date', 'When it was made.'],
    ICRP: ['Cropped', 'Whether it was cropped, and how.'],
    IDIM: ['Dimensions', 'How big the original was.'],
    IDPI: ['Dots per inch', 'How finely it was scanned.'],
    IENG: ['Engineer', 'Who worked on the file.'],
    IGNR: ['Genre', 'What kind of work it is.'],
    IKEY: ['Keywords', 'Words to find it by.'],
    ILGT: ['Lightness', 'How its lightness was changed as it was scanned.'],
    IMED: ['Medium', 'What the original was on.'],
    INAM: ['Title', 'What it’s called.'],
    IPLT: ['Palette', 'How many colors were asked for as it was scanned.'],
    IPRD: ['Product', 'What it was made for. Many programs keep the album here.'],
    ISBJ: ['Subject', 'What it shows or is about.'],
    ISFT: ['Software', 'The program that made the file.'],
    ISHP: ['Sharpness', 'How its sharpness was changed as it was scanned.'],
    ISRC: ['Source', 'Who supplied the original.'],
    ISRF: ['Source’s form', 'What the original was, before it was digitized.'],
    ITCH: ['Technician', 'Who digitized it.'],
    // Not in the 1991 list, but common since.
    ITRK: ['Track', 'Its number on the album.'],
    IPRT: ['Part', 'Its number in the set.'],
    ILNG: ['Language', 'What language it’s in.'],
};

/** The texts of an INFO list, whose form has been read: each a chunk of text. `found` gets each one, by its four letters. */
export function infoList(walk: ChunkWalk, c: RiffChunk, r: FieldReader, found?: (id: string, text: string) => void): ChunkSaid {
    const inside = riffChunks(walk, r.at, c.end, 'in the INFO list ', (t, tr) => {
        const text = textOf(data(walk, t)).replace(/\0.*$/s, '').trim();
        found?.(t.id, text);
        const [name, note] = INFO[t.id] ?? [`Text ${quoted(t.id)}`, 'Not one the format lists, so only the program that wrote it knows what it’s for.'];
        if (t.size) tr.push({ name: 'Text', offset: t.start, length: t.size, value: glimpse(text, 200) || '(empty)', note: 'The text, which ends in a 0.', term: 'ZSTR' });
        tr.at = t.end;
        return { name, value: glimpse(text) || '(empty)', note };
    });
    r.fields.push(...inside);
    r.at = c.end;
    return { name: 'About it', value: `${inside.length} ${inside.length === 1 ? 'text' : 'texts'}`, note: 'Texts about the file, such as its title and who made it.', term: 'LIST INFO' };
}
const data = (walk: ChunkWalk, c: RiffChunk) => walk.data.subarray(c.start, c.end);

/** Fields of a file read on its own, moved to where it is inside another. */
export const moved = (fields: Field[], by: number): Field[] => fields.map((f) => ({ ...f, offset: f.offset + by, ...(f.children ? { children: moved(f.children, by) } : {}) }));
