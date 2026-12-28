import { field, hex } from './bytes';
import { n, plural } from './field-reader';
import type { Steps } from './steps';

/**
 * LZW's codes, one by one, as GIF and TIFF have them: a code below the clear code is a value, one above the end code a
 * string made before. A string is always in what's been unpacked already (the string of one code and the first value of
 * the next), which is how it's found here. A code's bits seldom start and end with a byte, so a field for one takes
 * every byte it has a bit in, and shares the first and last with its neighbors.
 */

export interface LzwKind {
    /** How many bits the values take: the codes start one wider. */
    bits: number;
    /** Whether a code's highest bit comes first (TIFF) or its lowest (GIF). */
    highFirst: boolean;
    /** Whether the codes grow one code early, as TIFF's do. */
    early: boolean;
    /** What the format calls the code that empties the table and the one that ends the data. */
    clear: string;
    end: string;
    /** What a value is: "Color", "Byte". */
    value: string;
}

/** Reads a code of `width` bits at `bit`, counted from the start of the data `from` is the first byte of. */
export function codeAt(s: Steps, from: number, bit: number, width: number, highFirst: boolean): number {
    let v = 0;
    for (let i = 0; i < width; i++, bit++) {
        const byte = s.u8At(from + (bit >> 3));
        if (highFirst) v = (v << 1) | ((byte >> (7 - (bit & 7))) & 1);
        else v |= ((byte >> (bit & 7)) & 1) << i;
    }
    return v;
}

/** Adds a code's field, on every byte it has a bit in. Returns whether there's room for more. */
export function addCode(s: Steps, from: number, bit: number, width: number, code: number, made: number, name: string, value: string, note: string, term?: string): boolean {
    const at = from + (bit >> 3);
    const next = from + ((bit + width + 7) >> 3);
    const f = field(name, at, next - at, value, note, term, `0x${hex(code, Math.ceil(width / 4))}`);
    f.facts = [['Size', `${width} bits, from bit ${bit & 7} of its first byte`], ...s.did(made)];
    s.push(f);
    s.room.take(f);
    s.at = next;
    return s.room.open;
}

export function lzwSteps(s: Steps, kind: LzwKind): void {
    const from = s.at;
    const clear = 1 << kind.bits;
    const total = (s.end - from) * 8;
    // Each string of the table: where it is in what's been made, and how long.
    const starts = new Int32Array(4096);
    const lengths = new Int32Array(4096);
    let width = kind.bits + 1;
    let next = clear + 2;
    let previous: [number, number] | null = null;
    let bit = 0;
    while (bit + width <= total) {
        const code = codeAt(s, from, bit, width, kind.highFirst);
        const add = (name: string, value: string, note: string, term?: string, made = s.made) => {
            const more = addCode(s, from, bit, width, code, made, name, value, note, term);
            bit += width;
            if (!more) s.rest();
            return more;
        };
        if (code === clear) {
            if (!add('Clear', `Code ${code}`, 'Empties the table of strings, and takes the codes back to their first size.', kind.clear)) return;
            width = kind.bits + 1;
            next = clear + 2;
            previous = null;
            continue;
        }
        if (code === clear + 1) {
            add('End', `Code ${code}`, 'The end of the data.', kind.end);
            return;
        }
        // Full: what's left could only have been the end.
        if (s.made >= s.size) return;
        if (code > next || (code > clear && !previous) || (code === next && next >= 4096)) return;
        const made = s.made;
        if (code < clear) {
            s.write(code);
        } else {
            // The code being made right now is the string before it, and its own first value.
            const [start, length]: [number, number] = code === next ? [previous![0], previous![1] + 1] : [starts[code], lengths[code]];
            s.copy(start, length);
        }
        let grows = false;
        if (previous && next < 4096) {
            starts[next] = previous[0];
            lengths[next] = previous[1] + 1;
            next++;
            grows = next + (kind.early ? 1 : 0) >= 1 << width && width < 12;
        }
        const count = s.made - made;
        previous = [made, count];
        const more =
            code < clear
                ? add(kind.value, String(code), `One ${kind.value.toLowerCase()} as it is. With what the code before it made, it becomes a new string of the table.`, undefined, made)
                : add(
                      'String',
                      `Code ${n(code)}: ${plural(count, kind.value.toLowerCase())}`,
                      'A string of the table: something already unpacked, written again. With what the code before it made, its first value becomes a new string.',
                      undefined,
                      made
                  );
        if (!more) return;
        if (grows) width++;
    }
}
