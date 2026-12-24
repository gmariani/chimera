import type { Field } from './types';
import { bytesLabel } from './bytes';

/**
 * Placing the parts of unpacked data on the packed bytes they came from: a decompressor notes, for each byte it writes,
 * where in the packed data the code that wrote it is, and the fields read from the unpacked data are moved there.
 */

/**
 * For data that was unpacked, where each of its bytes came from: for the byte at i, the first packed byte of the first
 * code that starts at i or after it, so that the parts of the unpacked data share the packed bytes out between them,
 * none twice. A part that a copy begun before it writes whole has none of its own.
 */
export type Origins = Int32Array;

/** Fills in the bytes no code starts at (-1), each with where the next code starts. */
export function finishOrigins(origins: Origins, size: number, used: number): Origins {
    const out = origins.subarray(0, size + 1);
    out[size] = used;
    for (let i = size - 1; i >= 0; i--) if (out[i] < 0) out[i] = out[i + 1];
    return out;
}

export interface Placing {
    /** Where the packed data is, and the unpacked data's first byte (in the fields' offsets) and size. */
    to: number;
    from: number;
    size: number;
    /** None when it isn't packed. */
    origins?: Origins;
    /** How a field says how many bytes it is unpacked, when that isn't how many it takes. */
    fact?: string;
}

/**
 * A field of unpacked data, and those in it, placed on the packed bytes they came from; null when it isn't in this piece
 * of the data. One that's also in another piece is named "(part)".
 */
export function placeField(f: Field, p: Placing): Field | null {
    const a = Math.max(f.offset, p.from);
    const z = Math.min(f.offset + f.length, p.from + p.size);
    if (a > z || (a === z && (f.length > 0 || a === p.from + p.size))) return null;
    const at = (i: number) => p.to + (p.origins ? p.origins[i - p.from] : i - p.from);
    const offset = at(a);
    const length = at(z) - offset;
    const whole = z - a === f.length;
    const out: Field = { ...f, offset, length };
    if (!whole) out.name = `${f.name} (part)`;
    if (p.origins && length !== z - a)
        out.facts = [...(f.facts ?? []), [p.fact ?? 'Unpacked', bytesLabel(z - a)], ...(length ? [] : ([['Packed', 'In the code before it, which writes this too']] as [string, string][]))];
    if (f.children) out.children = f.children.flatMap((c) => placeField(c, p) ?? []);
    return out;
}
