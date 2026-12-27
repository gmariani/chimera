import { bytesLabel, field } from './bytes';
import type { Field } from './types';

/** Laying out blocks a file points at from a table: in any order, with room between them, or one shared by many. */

/** What a gap is called, and what's said about it: one of zeros, and one of anything else. */
export interface Gaps {
    zeros?: [name: string, note: string];
    other?: [name: string, note: string];
}

/**
 * The fields from `from` to `to` in the order they lie, with what nothing points at between them made fields too, so
 * every byte is named.
 */
export function laidOut(data: Uint8Array, fields: Field[], from: number, to: number, gaps: Gaps = {}): Field[] {
    const { zeros = ['Padding', 'Zeros between one part and the next, which nothing points at.'], other = ['Not used', 'Nothing in the file points at these bytes, so nothing reads them.'] } = gaps;
    const out: Field[] = [];
    let covered = from;
    const gap = (end: number) => {
        if (end <= covered) return;
        const [name, note] = data.subarray(covered, end).every((v) => v === 0) ? zeros : other;
        out.push(field(name, covered, end - covered, bytesLabel(end - covered), note));
    };
    for (const f of [...fields].sort((x, y) => x.offset - y.offset || y.length - x.length)) {
        gap(Math.min(f.offset, to));
        out.push(f);
        covered = Math.max(covered, f.offset + f.length);
    }
    gap(to);
    return out;
}

/** Where the block at each of these places ends: where the next one starts, or at `end` for the last. */
export function blockEnds(starts: number[], end: number): Map<number, number> {
    const sorted = [...new Set(starts)].sort((a, b) => a - b);
    return new Map(sorted.map((at, i) => [at, Math.max(at, Math.min(end, sorted[i + 1] ?? end))]));
}

/** Which items are at each place, in order: the first owns the block there, and the rest share it. */
export function sharers(starts: number[]): Map<number, number[]> {
    const by = new Map<number, number[]>();
    starts.forEach((at, i) => {
        const list = by.get(at);
        if (list) list.push(i);
        else by.set(at, [i]);
    });
    return by;
}

/** Numbers as people list them: "1, 2, 3, 4, 5, 6 and 12 more". */
export function someOf(numbers: (number | string)[], most = 6): string {
    if (numbers.length <= most + 1) return numbers.length < 2 ? numbers.join('') : `${numbers.slice(0, -1).join(', ')} and ${numbers.at(-1)}`;
    return `${numbers.slice(0, most).join(', ')} and ${(numbers.length - most).toLocaleString('en-US')} more`;
}
