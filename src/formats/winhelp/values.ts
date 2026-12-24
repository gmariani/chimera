import { field } from '../../core/bytes';
import { FieldReader, h, n, type Shown } from '../../core/field-reader';
import type { Field } from '../../core/types';

/**
 * What the readers of a help file's parts share: reading values in order, each noted as a field named as helpdeco's
 * helpfile.txt names it (little-endian integers, strings ending in 0, and the "compressed" numbers of topics and
 * pictures); and what leads to a topic, named once the topics are read. Placing unpacked data's parts on the packed
 * bytes they came from is in src/core/placing.ts.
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
