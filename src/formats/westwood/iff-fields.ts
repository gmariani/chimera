import { bytesLabel } from '../../core/bytes';
import { FieldReader } from '../../core/field-reader';
import type { Field } from '../../core/types';

/**
 * The parts every IFF chunk has, as fields: its kind, its size and the byte
 * that evens it out. For Westwood's and Miles's files that are made of them
 * (EMC, the mentat's, XMIDI). The terms are IFF's own (Electronic Arts'
 * "EA IFF 85" standard).
 */

export interface Chunk {
    id: string;
    at: number;
    size: number;
    start: number;
    end: number;
}

/** How much of the file a chunk takes, the byte that evens it out too. */
export const chunkLength = (c: Chunk, data: Uint8Array) => Math.max(0, Math.min(8 + c.size + (c.size & 1), data.length - c.at));

/** A chunk's first 8 bytes, and for a FORM or a CAT the 4 that say what's in it: a reader that's just past them. */
export function chunkStart(data: Uint8Array, c: Pick<Chunk, 'at'>, type?: string, size = 'How long the rest is, most significant byte first.'): FieldReader {
    const r = new FieldReader(data, c.at);
    r.fixed('Kind', 'ckID', 4, 'Four letters that say what the chunk holds.');
    r.big('Size', 'ckSize', 4, { show: bytesLabel, note: size });
    if (type) r.fixed('Type', 'FormType', 4, type);
    return r;
}

/** What's left of a chunk past what was read of it, named `name`, and the byte that evens it out: all the chunk's fields. */
export function chunkRest(r: FieldReader, c: Chunk, data: Uint8Array, name: string, note: string): Field[] {
    if (c.end > r.at) r.bytes(name, undefined, c.end - r.at, note);
    if (c.size & 1 && c.end < data.length && c.end === c.start + c.size) r.bytes('Padding', undefined, 1, 'Chunks start at even places, so one with an odd size has a byte more.');
    return r.fields;
}
