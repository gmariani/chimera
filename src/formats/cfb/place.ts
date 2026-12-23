import type { Field } from '../../core/types';

/** Part of a stream (or of anything split up): where it is in the stream, and where in the file. */
export interface Piece {
    streamAt: number;
    fileAt: number;
    length: number;
}

/**
 * Fields at a stream's offsets, placed where those bytes are in the file: a field that's in two of the stream's pieces is
 * split in two, each named "(part)". Only what's in `list` is placed. A stream's sectors needn't be in order in the file, so
 * what's placed is sorted by where it is in the file.
 */
export function place(fields: Field[], list: Piece[]): Field[] {
    const out: Field[] = [];
    for (const f of fields) {
        for (const p of list) {
            const a = Math.max(f.offset, p.streamAt);
            const z = Math.min(f.offset + f.length, p.streamAt + p.length);
            if (a >= z) continue;
            const whole = a === f.offset && z === f.offset + f.length;
            const fileAt = p.fileAt + a - p.streamAt;
            const children = f.children ? place(f.children, [{ streamAt: a, fileAt, length: z - a }]) : [];
            out.push({ ...f, name: whole ? f.name : `${f.name} (part)`, offset: fileAt, length: z - a, children: children.length ? children : undefined });
        }
    }
    return out.sort((a, b) => a.offset - b.offset);
}
