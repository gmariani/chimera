import { bytesLabel, field, hex } from './bytes';
import { Budget, FieldReader, n, notBrokenDown, within } from './field-reader';
import type { Field } from './types';

/**
 * Compressed data shown step by step: each command of it a field, with its counts and distances, where in the unpacked
 * data it writes and what it gives. These only explain; the pictures and files come from the decoders. What a walk
 * makes is kept as it goes, both to show it and so the tests can hold each walk to its decoder, byte for byte.
 */

/** Fields the steps of all of a file's compressed parts may take together, and those of one part among many. */
const STEP_FIELDS = 24_000;
const EACH = 2_000;
/** The most unpacked data kept. Past it, steps no longer say what they give. */
const KEPT = 1 << 24;

/** The room for a file's steps, which all its compressed parts share. */
export function stepBudget(): Budget {
    const b = new Budget();
    b.left = STEP_FIELDS;
    return b;
}

/** Reads compressed data in order, a field for each step, and keeps what the steps make. */
export class Steps extends FieldReader {
    /** What's been made, and how much of it. */
    out = new Uint8Array(256);
    made = 0;
    /** What a step does to the unpacked data, and what that's counted in. */
    verb = 'Writes';
    unit = 'byte';
    private wrote = false;

    constructor(
        data: Uint8Array,
        at: number,
        /** Where the compressed data ends. */
        readonly end: number,
        /** How much it unpacks to: steps write nothing past it. */
        readonly size: number,
        readonly room: Budget
    ) {
        super(data, at);
    }

    /** Whether there's more to read, and room to write it. */
    get going(): boolean {
        return this.at < this.end && this.made < this.size;
    }

    /** Where in the unpacked data `count` from `from` are: "bytes 12 to 15". */
    span(from: number, count: number): string {
        return count === 1 ? `${this.unit} ${n(from)}` : `${this.unit}s ${n(from)} to ${n(from + count - 1)}`;
    }

    /** What `count` bytes made from `from` are, the first few of them. */
    glimpse(from: number, count: number): string {
        const shown = Array.from(this.out.subarray(from, from + Math.min(count, 12)), (v) => hex(v, 2)).join(' ');
        return count > 12 ? `${shown} …` : shown;
    }

    /** `count` of the compressed bytes themselves, from `at`. */
    glimpseAt(at: number, count: number): string {
        return Array.from({ length: count }, (_, i) => hex(this.u8At(at + i), 2)).join(' ');
    }

    /** What a step that began at `from` did, for its details. */
    did(from: number): [string, string][] {
        const count = this.made - from;
        if (!this.wrote || count <= 0) return [];
        const facts: [string, string][] = [[this.verb, `${this.span(from, count)}, counted from 0`]];
        if (this.unit === 'byte' && this.verb === 'Writes' && this.made <= this.out.length) facts.push(['Gives', this.glimpse(from, count)]);
        return facts;
    }

    /** One step: what `read` reads. False when there's no room for more; what's left is then one field. */
    step(name: string, term: string | undefined, note: string, read: () => string): boolean {
        return within(this, this.room, this.end, bytesLabel(this.end - this.at), () => {
            const [at, from] = [this.at, this.made];
            this.wrote = false;
            const f = this.group(name, term, read, note)!;
            if (this.at > this.end) {
                this.fields.pop();
                this.at = this.end;
                return this.push(field('Cut short', at, this.end - at, bytesLabel(this.end - at), 'A step that needs more bytes than are left.'));
            }
            const facts = this.did(from);
            if (facts.length) f.facts = [...(f.facts ?? []), ...facts];
            return f;
        });
    }

    /** Leaves the rest as one field, when there's no room to break it down. */
    rest(): void {
        if (this.at < this.end) this.push(notBrokenDown(this.at, this.end - this.at, bytesLabel(this.end - this.at)));
        this.at = this.end;
    }

    /** The byte that says which command it is, when that's all it says. */
    lead(note = 'Which command it is.'): void {
        this.u8('Command', undefined, { hex: true, note });
    }

    /** Parts of the next `size` bytes taken as one number: all of them at its place, in a field for the number when more of the step comes after it. */
    parts(size: number, list: [name: string, term: string | undefined, value: string | number, note: string, raw?: number][], more = false): void {
        const parts = list.map(([name, term, value, note, raw]) => field(name, this.at, size, value, note, term, raw ?? (typeof value === 'number' ? value : undefined)));
        if (more && parts.length > 1) this.push({ ...field('Command', this.at, size, this.glimpseAt(this.at, size), 'Which command it is, and its numbers, all in these bytes.'), children: parts });
        else for (const f of parts) this.push(f);
        this.at += size;
    }

    write(v: number): void {
        if (this.made >= this.size) return;
        this.wrote = true;
        this.keep(v);
        this.made++;
    }
    /** Changes what's there, which here is nothing: the change itself is kept. It may be past the end, as it only counts there. */
    xor(v: number, count: number): void {
        this.wrote = count > 0;
        for (let i = 0; i < count; i++, this.made++) if (this.made < this.size) this.keep(v);
    }
    /** Moves on without writing. */
    skip(count: number): void {
        this.made += count;
    }
    /** Counts what's made without keeping it, for what isn't bytes. */
    count(count: number): void {
        this.wrote = true;
        this.made += count;
    }
    fill(v: number, count: number): void {
        for (let i = 0; i < count && this.made < this.size; i++) this.write(v);
        this.wrote = true;
    }
    copy(from: number, count: number): void {
        for (let i = 0; i < count && this.made < this.size; i++) this.write(from + i >= 0 && from + i < this.made ? (this.out[from + i] ?? 0) : 0);
        this.wrote = true;
    }
    /** The next `count` bytes, as they are. */
    literal(count: number, note: string, term?: string, name = 'Bytes'): void {
        const at = this.at;
        this.bytes(name, term, count, note);
        for (let i = 0; i < count && at + i < this.end; i++) this.write(this.u8At(at + i));
    }

    private keep(v: number): void {
        if (this.made >= this.out.length) {
            if (this.made >= KEPT) return;
            const more = new Uint8Array(Math.min(KEPT, Math.max(this.out.length * 2, this.made + 1)));
            more.set(this.out);
            this.out = more;
        }
        this.out[this.made] = v;
    }
}

/**
 * The compressed data from `at` to `end` as its steps, which `read` reads, filling it. They come out of `budget`; `most`
 * is what this part of the file may take of it.
 */
export function stepFields(data: Uint8Array, at: number, end: number, size: number, budget: Budget, read: (s: Steps) => void, most = EACH): Field[] {
    end = Math.min(end, data.length);
    if (end <= at) return [];
    if (!budget.open) return [notBrokenDown(at, end - at, bytesLabel(end - at))];
    const room = new Budget();
    room.left = Math.min(most, budget.left);
    const s = new Steps(data, at, end, size, room);
    read(s);
    if (s.at < end) {
        const rest = data.subarray(s.at, end);
        if (rest.every((v) => !v)) s.push(field('Padding', s.at, rest.length, bytesLabel(rest.length), 'Zeros after the last step.'));
        else s.push(field('Not read', s.at, rest.length, bytesLabel(rest.length), 'After the last step: unpacking stops before these.'));
    }
    budget.take(...s.fields);
    return s.fields;
}

/** Where a copy is from, in words; one that reaches into what it's writing repeats it. */
export const copied = (count: number, back: number) => `${n(count)} byte${count === 1 ? '' : 's'} from ${n(back)} back${back > 0 && back < count ? ', repeating' : ''}`;
