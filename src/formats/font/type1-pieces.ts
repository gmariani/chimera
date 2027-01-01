import { bytesLabel, field } from '../../core/bytes';
import { checkBytes } from '../../core/limits';
import type { Field } from '../../core/types';
import { decrypt } from './type1';

/**
 * A Type 1 font file's pieces put together as one program, with its encryption undone, and where in the file each of the
 * program's bytes is: so the program can be read from start to end, and its parts placed back on the file.
 *
 * Three ways a font is kept: as it is (.t1), with the encrypted part in hexadecimal (.pfa), or for a PC (.pfb), cut into
 * segments that each say what they hold and how long they are (Adobe Technical Note 5040, 3.3). Each byte of the
 * encrypted part is one of the program's, or two hexadecimal digits are.
 */
export interface Pieces {
    /** The program: the clear part, the encrypted part decrypted (its four random bytes too), and what follows it. */
    program: Uint8Array;
    /** Where the encrypted part is in the program: from its four random bytes. Null when there's none. */
    sealed: { from: number; to: number; hex: boolean } | null;
    segmented: boolean;
    /** Where the font's data ends in the file. */
    end: number;
    problems: string[];
    /** Places fields made from the program on the file, with the segments' headers put in where they fall. */
    place(fields: Field[]): Field[];
}

const SEGMENT_KINDS: Record<number, string> = { 1: 'Text', 2: 'Binary', 3: 'End of the font' };
const blank = (b: number) => b === 32 || b === 9 || b === 10 || b === 13;
const digit = (b: number) => (b >= 48 && b <= 57) || (b >= 65 && b <= 70) || (b >= 97 && b <= 102);

/** Where `word` is, at `from` or after it. */
function find(data: Uint8Array, word: string, from = 0): number {
    const first = word.charCodeAt(0);
    for (let at = data.indexOf(first, from); at >= 0; at = data.indexOf(first, at + 1)) {
        let i = 1;
        while (i < word.length && data[at + i] === word.charCodeAt(i)) i++;
        if (i === word.length) return at;
    }
    return -1;
}

interface Segment {
    kind: number;
    /** Its header's place in the file. */
    at: number;
    from: number;
    to: number;
}

export function readPieces(data: Uint8Array): Pieces {
    const problems: string[] = [];
    const segments: Segment[] = [];
    let end = data.length;
    const segmented = data[0] === 0x80;
    if (segmented) {
        let at = 0;
        for (;;) {
            if (at >= data.length) {
                problems.push('It doesn’t end with the marker that says a .pfb font is over: its end may be missing.');
                break;
            }
            const kind = data[at + 1];
            if (data[at] !== 0x80 || !(kind >= 1 && kind <= 3)) {
                problems.push(`There’s no segment at byte ${at.toLocaleString('en-US')}, where the one before it ends: a .pfb font should have one there, or the marker for its end.`);
                end = at;
                break;
            }
            if (kind === 3) {
                segments.push({ kind, at, from: at + 2, to: at + 2 });
                end = at + 2;
                break;
            }
            if (at + 6 > data.length) {
                problems.push('It stops partway through a segment’s header: it’s been cut short.');
                segments.push({ kind, at, from: data.length, to: data.length });
                break;
            }
            const size = (data[at + 2] | (data[at + 3] << 8) | (data[at + 4] << 16) | (data[at + 5] << 24)) >>> 0;
            const from = at + 6;
            const to = Math.min(from + size, data.length);
            if (from + size > data.length)
                problems.push(`Segment ${segments.length + 1} says it’s ${bytesLabel(size)}, but the file has ${bytesLabel(data.length - from)} left: it’s been cut short, or the size is wrong.`);
            segments.push({ kind, at, from, to });
            at = to;
            if (from + size > data.length) break;
        }
    } else segments.push({ kind: 0, at: 0, from: 0, to: data.length });

    // The segments' data as one, and where each byte of it is in the file.
    const size = segments.reduce((n, s) => n + s.to - s.from, 0);
    checkBytes(size * 5, 'The font’s program, with where each of its bytes is,');
    const joined = new Uint8Array(size);
    const places = new Uint32Array(size);
    const starts: number[] = [];
    let filled = 0;
    for (const s of segments) {
        starts.push(filled);
        joined.set(data.subarray(s.from, s.to), filled);
        for (let i = s.from; i < s.to; i++) places[filled++] = i;
    }

    const eexec = find(joined, 'eexec');
    let program = joined;
    let origins = places;
    let sealed: Pieces['sealed'] = null;
    /** Where the program's bytes stop following the joined data's one for one, and start again. */
    let back = { program: 0, joined: 0 };
    if (eexec >= 0) {
        let from = eexec + 5;
        while (from < size && blank(joined[from])) from++;
        // In hexadecimal when its first four bytes are all such digits (section 7.2).
        const hex = from + 4 <= size && [0, 1, 2, 3].every((i) => digit(joined[from + i]));
        let cipher = joined.subarray(from);
        let cipherPlaces: Uint32Array | null = null;
        if (hex) {
            const value = (b: number) => (b <= 57 ? b - 48 : (b | 32) - 87);
            const out = new Uint8Array((size - from) >> 1);
            cipherPlaces = new Uint32Array(out.length);
            let n = 0;
            let high = -1;
            for (let i = from; i < size; i++) {
                if (blank(joined[i])) continue;
                if (!digit(joined[i])) break;
                if (high < 0) high = i;
                else {
                    cipherPlaces[n] = high;
                    out[n++] = (value(joined[high]) << 4) | value(joined[i]);
                    high = -1;
                }
            }
            cipher = out.subarray(0, n);
        }
        const plain = decrypt(cipher, 55665, 0);
        // It ends with the program's own "closefile", and the end of that line. (Nothing else in the file says where.)
        // The last one: a slanted font has others, for when the file stops too soon (section 9.1).
        let closed = -1;
        for (let p = find(plain, 'closefile', 4); p >= 0; p = find(plain, 'closefile', p + 9)) closed = p;
        let stop: number;
        if (closed >= 0) {
            stop = closed + 9;
            if (plain[stop] === 13) stop++;
            if (plain[stop] === 10) stop++;
        } else {
            // Without one: where the zeros before "cleartomark" start, or the text segment after the binary one.
            stop = plain.length;
            const word = hex ? -1 : find(joined, 'cleartomark', from);
            if (word >= 0) {
                let zeros = word;
                while (zeros > from && (joined[zeros - 1] === 48 || blank(joined[zeros - 1]))) zeros--;
                stop = zeros - from;
            }
            const text = segments.findIndex((s, i) => s.kind === 1 && starts[i] > from);
            if (!hex && text >= 0) stop = Math.min(stop, starts[text] - from);
            problems.push('Its encrypted part has no “closefile”, which is how a printer knows to stop decrypting: its end may be missing.');
        }
        // What follows starts right after; in hexadecimal, past the digits of the last byte.
        let after = from + stop;
        if (hex) {
            const last = stop > 0 ? cipherPlaces![stop - 1] : from;
            after = last;
            for (let used = 0; after < size && used < 2; after++) if (digit(joined[after])) used++;
            while (after < size && blank(joined[after])) after++;
        }
        program = new Uint8Array(from + stop + size - after);
        origins = new Uint32Array(program.length);
        program.set(joined.subarray(0, from));
        origins.set(places.subarray(0, from));
        program.set(plain.subarray(0, stop), from);
        for (let i = 0; i < stop; i++) origins[from + i] = places[cipherPlaces ? cipherPlaces[i] : from + i];
        program.set(joined.subarray(after), from + stop);
        origins.set(places.subarray(after), from + stop);
        sealed = { from, to: from + stop, hex };
        back = { program: from + stop, joined: after };
    }

    // The segments' headers, each at the byte of the program it comes before.
    const headers = segmented
        ? segments.map((s, i) => {
              let p = starts[i];
              if (sealed && p > sealed.from) {
                  if (p >= back.joined) p = p - back.joined + back.program;
                  else {
                      // Inside the encrypted part, where hexadecimal has two bytes to the program's one: the first placed after the header.
                      let [low, high] = [sealed.from, sealed.to];
                      while (low < high) {
                          const mid = (low + high) >> 1;
                          if (origins[mid] < s.from) low = mid + 1;
                          else high = mid;
                      }
                      p = low;
                  }
              }
              return { p, field: headerField(s, i, data.length) };
          })
        : [];
    const fileEnd = segmented ? Math.max(0, ...[segments.at(-1)!].map((s) => s.to)) : data.length;
    /** Where in the file the program's byte `p` is, and where what's before it ends: the same, but at a segment's header. */
    const starting = (p: number) => (p < program.length ? origins[p] : fileEnd);
    const cuts = new Map<number, number>();
    for (const h of headers) if (!cuts.has(h.p)) cuts.set(h.p, h.field.offset);
    const ending = (p: number) => cuts.get(p) ?? starting(p);

    /** The headers strictly between two of the program's bytes, by halves. */
    const between = (a: number, b: number) => {
        let [low, high] = [0, headers.length];
        while (low < high) {
            const mid = (low + high) >> 1;
            if (headers[mid].p <= a) low = mid + 1;
            else high = mid;
        }
        const first = low;
        while (low < headers.length && headers[low].p < b) low++;
        return headers.slice(first, low);
    };
    const placeOne = (f: Field): Field => {
        const [a, b] = [f.offset, f.offset + f.length];
        const offset = starting(a);
        const out: Field = { ...f, offset, length: Math.max(0, ending(b) - offset) };
        const inside = a < b ? between(a, b) : [];
        if (f.children?.length) out.children = weave(f.children, inside);
        else if (inside.length) {
            // A part with a segment's header in the middle of it: what's before, and what's after.
            const edges = [a, ...inside.map((h) => h.p), b];
            out.children = inside.flatMap((h, i) => [
                field(i ? 'More of it' : 'Its start', starting(edges[i]), ending(h.p) - starting(edges[i]), undefined, 'The segment ends before it does: the rest is in the next one.'),
                h.field,
            ]);
            out.children.push(field('The rest of it', starting(edges.at(-2)!), ending(b) - starting(edges.at(-2)!)));
        }
        return out;
    };
    /** The fields placed, with the headers that fall between them. */
    const weave = (fields: Field[], inside: typeof headers): Field[] => {
        const out: Field[] = [];
        let next = 0;
        for (const f of fields) {
            for (; next < inside.length && inside[next].p <= f.offset; next++) out.push(inside[next].field);
            while (next < inside.length && inside[next].p < f.offset + f.length) next++;
            out.push(placeOne(f));
        }
        for (; next < inside.length; next++) out.push(inside[next].field);
        return out;
    };
    return { program, sealed, segmented, end, problems, place: (fields) => weave(fields, headers) };
}

function headerField(s: Segment, index: number, size: number): Field {
    const over = s.kind === 3;
    const out = field(
        over ? 'End marker' : `Segment ${index + 1}’s header`,
        s.at,
        s.from - s.at,
        over ? 'The font is over' : `${SEGMENT_KINDS[s.kind]}, ${bytesLabel(s.to - s.from)}`,
        over
            ? 'The last segment: it holds nothing, and only says the font ends here.'
            : 'A .pfb font is cut into segments, each starting with a header like this. It isn’t part of the font: it’s taken out when the font is sent to a printer.',
        'Segment header'
    );
    const parts = [
        field('Mark', s.at, 1, '128', 'Always 128: a segment starts here.', 'Byte 1', '0x80'),
        field(
            'Kind',
            s.at + 1,
            1,
            SEGMENT_KINDS[s.kind],
            '1 is text, which a printer gets as it is; 2 is binary, which may have to be turned into hexadecimal for it; 3 ends the font.',
            'Byte 2',
            s.kind
        ),
    ];
    if (!over && s.from - s.at === 6) {
        const claimed = s.to - s.from;
        parts.push(field('Size', s.at + 2, 4, s.to < size ? bytesLabel(claimed) : `At least ${bytesLabel(claimed)}`, 'How many bytes of the font follow, lowest byte first.', 'Bytes 3–6', claimed));
    }
    out.children = parts;
    return out;
}
