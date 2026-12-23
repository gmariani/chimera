import { bytesLabel, field } from '../../core/bytes';
import { FieldReader, h, n, type Shown } from '../../core/field-reader';
import type { Field } from '../../core/types';

/**
 * What the readers of a help file's parts share: reading values in order, each noted as a field named as helpdeco's
 * helpfile.txt names it (little-endian integers, strings ending in 0, and the "compressed" numbers of topics and
 * pictures); what leads to a topic, named once the topics are read; and placing the parts of unpacked data on the packed
 * bytes they came from.
 */

/** What names the topic something leads to, once the topics are read: by a TOPICOFFSET, a TOPICPOS, a context name's hash, or a topic's number. */
export interface TopicNames {
    offset(v: number): string | null;
    position(v: number): string | null;
    hash(v: number): string | null;
    number(v: number): string | null;
}

/** Fields whose value is where a topic is: the topic's title goes in them once every topic is known. */
export class References {
    private readonly list: { field: Field; kind: keyof TopicNames; value: number }[] = [];

    add(f: Field, kind: keyof TopicNames, value: number): Field {
        this.list.push({ field: f, kind, value });
        return f;
    }

    resolve(names: TopicNames): void {
        for (const { field: f, kind, value } of this.list) {
            const name = names[kind](value);
            if (name !== null) f.value = f.value ? `${f.value}: ${name}` : name;
        }
        this.list.length = 0;
    }
}

/** Reads a help file's values in order, noting each as a field. */
export class HelpReader extends FieldReader {
    /**
     * A number written short when it's small: doubled, in the short form (a byte, or a word for a long), or doubled plus
     * 1 in one twice as long. A signed one has half the form's range added first.
     */
    packed(kind: 'word' | 'short' | 'long' | 'signed long' | 'unsigned long', name: string, term: string, { note, show }: Shown = {}): number {
        const wide = this.byte(this.at) & 1;
        const small = kind === 'word' || kind === 'short' ? 1 : 2;
        const size = wide ? small * 2 : small;
        const stored = size === 1 ? this.byte(this.at) : size === 2 ? this.u16At(this.at) : this.u32At(this.at);
        const added = kind === 'short' || kind === 'signed long' ? 2 ** (size * 8 - 2) : 0;
        const v = (stored >>> 1) - added;
        if (!this.quiet) {
            const f = field(name, this.at + this.shift, size, show ? show(v) : n(v), note, term, v);
            f.facts = [
                ['Written as', `${h(stored, size * 2)}: ${added ? `the number with ${h(added, size * 2)} added, doubled` : 'the number doubled'}${wide ? ', plus 1 to say it’s the longer form' : ''}`],
            ];
            this.push(f);
        }
        this.at += size;
        return v;
    }
}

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
