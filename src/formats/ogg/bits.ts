import { bytesLabel, field } from '../../core/bytes';
import { n } from '../../core/field-reader';
import type { Field } from '../../core/types';

/**
 * Numbers packed bit by bit, as the setup headers of Vorbis and Theora have them, noted as fields. They start and end
 * inside bytes, so a field covers every byte it has a bit of, and shares its first and last with its neighbors.
 */

/** Why the rest can't be read: the message is the warning. */
export class Stop extends Error {}

/** How many bits a number takes: the specifications' ilog. */
export const ilog = (v: number) => (v > 0 ? 32 - Math.clz32(v) : 0);

export class PackedBits {
    fields: Field[] = [];

    constructor(
        private readonly data: Uint8Array,
        /** The next bit, counted from the start of the data. */
        public at: number,
        /** Vorbis fills a byte from its lowest bit up, Theora from its highest down. */
        private readonly lowFirst: boolean,
        /** Reads and makes no fields. */
        readonly quiet = false
    ) {}

    get left(): number {
        return this.data.length * 8 - this.at;
    }

    /** Stops when there aren't `count` more bits. */
    need(count: number): void {
        if (count > this.left) throw new Stop('The setup header ends before its tables do: players refuse it.');
    }

    /** The next number of `count` bits, 32 at most. */
    read(count: number): number {
        this.need(count);
        let v = 0;
        for (let i = 0; i < count; i++, this.at++) {
            const byte = this.data[this.at >> 3];
            if (this.lowFirst) v += ((byte >> (this.at & 7)) & 1) * 2 ** i;
            else v = v * 2 + ((byte >> (7 - (this.at & 7))) & 1);
        }
        return v;
    }

    /** Notes what's been read since bit `from` as a field. */
    note(name: string, term: string | undefined, from: number, value: string | number, note: string, raw?: string | number): Field {
        const offset = from >> 3;
        const f = field(name, offset, this.at > from ? ((this.at + 7) >> 3) - offset : 0, value, note, term, raw);
        if (!this.quiet && this.at > from) this.fields.push(f);
        return f;
    }

    number(name: string, term: string | undefined, count: number, note: string, show: (v: number) => string | number = n): number {
        const from = this.at;
        const v = this.read(count);
        this.note(name, term, from, show(v), note, v);
        return v;
    }

    yes(name: string, term: string | undefined, note: string): boolean {
        return !!this.number(name, term, 1, note, (v) => (v ? 'Yes' : 'No'));
    }

    /** The fields `read` makes, as one they're in, kept even when it stops partway. */
    group(name: string, term: string | undefined, note: string, read: () => string): void {
        const outer = this.fields;
        const from = this.at;
        this.fields = [];
        let value = 'Broken';
        try {
            value = read();
        } finally {
            const children = this.fields;
            this.fields = outer;
            const f = this.note(name, term, from, value, note);
            if (children.length) f.children = children;
        }
    }

    /** What's left once the last byte with a bit read is passed. */
    rest(name: string, note: string): void {
        const from = (this.at + 7) >> 3;
        if (!this.quiet && from < this.data.length) this.fields.push(field(name, from, this.data.length - from, bytesLabel(this.data.length - from), note));
    }
}

/** The start of a list, for a value in the tree. */
export const listText = (values: (number | string)[], most = 16) => values.slice(0, most).join(', ') + (values.length > most ? '…' : '');
