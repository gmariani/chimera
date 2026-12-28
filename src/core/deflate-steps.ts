import { bytesLabel, field, hex } from './bytes';
import { Budget, n, notBrokenDown, plural, quoted } from './field-reader';
import { BLOCKS_KEPT, CODE_ORDER, DIST_BASE, DIST_EXTRA, type Ends, FIXED_DISTANCES, FIXED_LITERALS, type Huffman, huffman, inflate, LENGTH_BASE, LENGTH_EXTRA } from './inflate';
import { copied } from './steps';
import type { Field } from './types';

/**
 * Deflate data (RFC 1951) code by code: its blocks, the codes each one makes for itself, and then what the codes say,
 * bytes as they are and copies of ones before. Names are the RFC's. The blocks are found by unpacking the data, so each
 * is listed with what it holds even when there's no room to show what's in it.
 *
 * Everything but a stored block is bits, taken from each byte's lowest up. A field takes every byte it has a bit in, and
 * so shares its first and last with its neighbors.
 */

/** Unpacked to see its blocks, at most, when that hasn't been done already. */
const LOOK = 1 << 20;
/** Literals shown in one run. */
const RUN = 64;
/** What one stream may take of a file's fields, when others may want them. */
const EACH = 2_000;

/** What unpacking the data already said of it. */
export interface Unpacked {
    /** Filled by `inflate`, with its `blocks`. */
    ends: Ends;
    out: Uint8Array;
    /** Where the input it was unpacked from starts in the data. */
    from: number;
}

export interface DeflateOptions {
    known?: Unpacked;
    /** What came before, that copies can reach into. */
    dictionary?: Uint8Array;
    /** Fields it may take: Infinity for the file's one stream. */
    most?: number;
}

/** Why the codes can't be read any further. */
class Damaged extends Error {}

const KINDS = ['Stored, not compressed', 'The fixed codes', 'Codes of its own', 'Not a kind there is'];
const printable = (v: number) => v >= 0x20 && v < 0x7f;
const byteLabel = (v: number) => (printable(v) ? `${quoted(String.fromCharCode(v))} (0x${hex(v, 2)})` : `0x${hex(v, 2)}`);
const range = (base: number, extra: number) => (extra ? `${n(base)} to ${n(base + 2 ** extra - 1)}` : n(base));
/** Code 284's extra bits could reach 258, but that length has a code of its own. */
const lengthRange = (sym: number) => (sym === 284 ? '227 to 257' : range(LENGTH_BASE[sym - 257], LENGTH_EXTRA[sym - 257]));

class Walk {
    fields: Field[] = [];
    /** What the code last read was, as it's written in the RFC: its first bit first. */
    code = '';

    constructor(
        private readonly data: Uint8Array,
        /** The next bit, counted from the start of `data`. */
        public bit: number,
        private readonly end: number,
        private readonly out: Uint8Array,
        public made: number,
        /** How far before the start copies can reach. */
        private readonly before: number,
        private readonly room: Budget
    ) {}

    get byte(): number {
        return Math.ceil(this.bit / 8);
    }

    read(count: number): number {
        if (this.bit + count > this.end * 8) throw new Damaged('The data ends partway into a code.');
        let v = 0;
        for (let i = 0; i < count; i++, this.bit++) v |= ((this.data[Math.floor(this.bit / 8)] >> (this.bit % 8)) & 1) << i;
        return v;
    }

    /** The next symbol of a Huffman code, whose bits come highest first. */
    symbol(h: Huffman): number {
        let code = 0;
        let first = 0;
        let index = 0;
        this.code = '';
        for (let length = 1; length < 16; length++) {
            const b = this.read(1);
            this.code += b;
            code |= b;
            const count = h.counts[length];
            if (code - first < count) return h.symbols[index + code - first];
            index += count;
            first = (first + count) << 1;
            code <<= 1;
        }
        throw new Damaged('These bits aren’t any of the block’s codes.');
    }

    /** A field on what's been read since `from`. */
    add(from: number, name: string, value: string | number, note: string, term?: string, raw?: string | number, facts: [string, string][] = []): Field {
        const at = Math.floor(from / 8);
        const f = field(name, at, this.byte - at, value, note, term, raw);
        const bits = this.bit - from;
        f.facts = [['Size', `${n(bits)} bit${bits === 1 ? '' : 's'}, from bit ${from % 8} of its first byte`], ...facts];
        this.fields.push(f);
        this.room.left--;
        return f;
    }

    number(name: string, term: string, count: number, note: string, show: (v: number) => string): number {
        const from = this.bit;
        const v = this.read(count);
        this.add(from, name, show(v), note, term, v);
        return v;
    }

    /** What `read` reads, as one field. What it had when the data turned out damaged is dropped. */
    group(name: string, term: string | undefined, note: string, read: () => { value: string; facts?: [string, string][] }): void {
        const [outer, from] = [this.fields, this.bit];
        this.fields = [];
        try {
            const { value, facts } = read();
            const children = this.fields;
            this.fields = outer;
            this.add(from, name, value, note, term, undefined, facts).children = children;
        } catch (e) {
            this.fields = outer;
            this.bit = from;
            throw e;
        }
    }

    did(from: number, gives = true): [string, string][] {
        const count = this.made - from;
        const facts: [string, string][] = [['Writes', `${count === 1 ? `byte ${n(from)}` : `bytes ${n(from)} to ${n(this.made - 1)}`}, counted from 0`]];
        if (gives) facts.push(['Gives', this.glimpse(from, count)]);
        return facts;
    }

    private glimpse(from: number, count: number): string {
        const shown = Array.from(this.out.subarray(from, from + Math.min(count, 12)), (v) => hex(v, 2)).join(' ');
        return count > 12 ? `${shown} …` : shown;
    }

    /** One block, to its end or until there's no room for more. */
    block(): void {
        this.number('Last block', 'BFINAL', 1, 'Whether the data ends with this block.', (v) => (v ? 'Yes' : 'No'));
        const type = this.number('Kind', 'BTYPE', 2, 'How the block is packed: as it is, with codes every program knows, or with codes made for it.', (v) => KINDS[v]);
        if (type === 3) throw new Damaged('The block is of a kind there isn’t.');
        if (type === 0) return this.stored();
        const [literals, distances] = type === 2 ? this.tables() : [FIXED_LITERALS, FIXED_DISTANCES];
        while (this.room.open) if (!this.next(literals, distances)) return;
    }

    private stored(): void {
        const at = this.byte;
        if (at + 4 > this.end) throw new Damaged('The data ends before the block’s length.');
        this.bit = at * 8;
        const length = this.read(16);
        this.add(at * 8, 'Length', bytesLabel(length), 'How many bytes the block holds. It starts at a whole byte: the bits left before it aren’t used.', 'LEN', length);
        const check = this.read(16);
        const good = (length ^ check) === 0xffff;
        this.add(at * 8 + 16, 'Length check', good ? 'Matches' : 'Doesn’t match', 'The length again with every bit the other way round, so that damage shows.', 'NLEN', `0x${hex(check, 4)}`);
        if (!good) throw new Damaged('The block’s length doesn’t match its check.');
        if (at + 4 + length > this.end) throw new Damaged('The block says it’s longer than what’s left.');
        if (!length) return;
        const [from, made] = [this.bit, this.made];
        this.bit += length * 8;
        this.made += length;
        this.add(from, 'Bytes', bytesLabel(length), 'Copied as they are.', 'literal data', undefined, this.did(made));
    }

    /** The codes a block makes for itself: only how long each is, which is all it takes to work them out. */
    private tables(): [Huffman, Huffman] {
        let found: [Huffman, Huffman] | undefined;
        this.group('Codes', 'code trees', 'The codes the block uses: common things get short ones. Only their lengths are stored, since the codes follow from them in order.', () => {
            const nLit = this.number('Literal and length codes', 'HLIT', 5, 'How many codes for bytes, the block’s end and lengths there are. Stored as 257 less.', (v) => n(v + 257)) + 257;
            const nDist = this.number('Distance codes', 'HDIST', 5, 'How many codes for distances there are. Stored as 1 less.', (v) => n(v + 1)) + 1;
            const nCode = this.number('Code length codes', 'HCLEN', 4, 'How many codes the lengths themselves are packed with. Stored as 4 less.', (v) => n(v + 4)) + 4;
            const first = new Uint8Array(19);
            this.group(
                'Lengths of the code length codes',
                'code lengths for the code length alphabet',
                'The lengths below are packed with a code too, and this is how long each of its codes is.',
                () => {
                    for (const sym of CODE_ORDER.slice(0, nCode)) {
                        first[sym] = this.number(
                            sym < 16 ? `Length ${sym}` : `Repeat ${sym}`,
                            `code length ${sym}`,
                            3,
                            sym < 16
                                ? `How long the code is that says “${sym ? `a code of ${plural(sym, 'bit')}` : 'not used'}”.`
                                : ['The code for the length before, again.', 'The code for 3 to 10 unused.', 'The code for 11 to 138 unused.'][sym - 16],
                            (v) => (v ? plural(v, 'bit') : 'Not used')
                        );
                    }
                    return { value: `${n(first.filter(Boolean).length)} used` };
                }
            );
            const codes = huffman(first);
            const lengths = new Uint8Array(nLit + nDist);
            const what = (i: number) => {
                if (i >= nLit) return i - nLit > 29 ? `Distance code ${i - nLit}` : `Distance ${range(DIST_BASE[i - nLit], DIST_EXTRA[i - nLit])}`;
                if (i < 256) return `Byte ${byteLabel(i)}`;
                return i === 256 ? 'End of block' : i > 285 ? `Length code ${i}` : `Length ${lengthRange(i)}`;
            };
            this.group(
                'Lengths of the codes',
                'code lengths',
                'How long each code is: first those for bytes, the block’s end and lengths, then those for distances. 0 means it’s not in the block.',
                () => {
                    for (let i = 0; i < lengths.length;) {
                        const from = this.bit;
                        const sym = this.symbol(codes);
                        const facts: [string, string][] = [['Code', this.code]];
                        if (sym < 16) {
                            lengths[i] = sym;
                            this.add(from, what(i), sym ? plural(sym, 'bit') : 'Not used', 'How long its code is.', `code length ${sym}`, sym, facts);
                            i++;
                            continue;
                        }
                        const repeat = sym === 16 ? 3 + this.read(2) : sym === 17 ? 3 + this.read(3) : 11 + this.read(7);
                        if ((sym === 16 && !i) || i + repeat > lengths.length) throw new Damaged('A repeat that starts before the first code, or goes past the last.');
                        const v = sym === 16 ? lengths[i - 1] : 0;
                        lengths.fill(v, i, i + repeat);
                        this.add(
                            from,
                            `${n(repeat)} codes`,
                            v ? `${plural(v, 'bit')} each` : 'Not used',
                            `${sym === 16 ? 'The length before, again' : 'A run of unused codes'}, from “${what(i)}” to “${what(i + repeat - 1)}”.`,
                            `code length ${sym}`,
                            sym,
                            facts
                        );
                        i += repeat;
                    }
                    return { value: plural(lengths.length, 'length') };
                }
            );
            found = [huffman(lengths.subarray(0, nLit)), huffman(lengths.subarray(nLit))];
            const used = (list: Uint8Array) => n(list.filter(Boolean).length);
            return { value: `${used(lengths.subarray(0, nLit))} for bytes and lengths, ${used(lengths.subarray(nLit))} for distances` };
        });
        return found!;
    }

    /** What the next code says, or the next few when they're bytes. False at the block's end. */
    private next(literals: Huffman, distances: Huffman): boolean {
        const [from, made] = [this.bit, this.made];
        const sym = this.symbol(literals);
        const facts: [string, string][] = [['Code', this.code]];
        if (sym === 256) {
            this.add(from, 'End of block', 'Code 256', 'Nothing more in this block.', 'end-of-block', sym, facts);
            return false;
        }
        if (sym < 256) {
            this.literals(from, sym, literals);
            return true;
        }
        this.bit = from;
        this.group('Copy', '<length, backward distance>', 'Writes again what was written before, that far back.', () => {
            const length = this.pair('Length', 'length', literals, 'How many bytes to copy.', (s) => (s > 285 ? null : [LENGTH_BASE[s - 257], LENGTH_EXTRA[s - 257], lengthRange(s)]));
            const distance = this.pair('Distance', 'distance', distances, 'How far back to copy from.', (s) => (s > 29 ? null : [DIST_BASE[s], DIST_EXTRA[s], range(DIST_BASE[s], DIST_EXTRA[s])]));
            if (distance > this.made + this.before) throw new Damaged('A copy from before the start.');
            this.made += length;
            return { value: copied(length, distance), facts: this.did(made) };
        });
        return true;
    }

    /** A code, and the extra bits that say which of its range is meant. */
    private pair(name: string, term: string, codes: Huffman, note: string, of: (sym: number) => [number, number, string] | null): number {
        const from = this.bit;
        const sym = this.symbol(codes);
        const facts: [string, string][] = [['Code', this.code]];
        const means = of(sym);
        if (!means) throw new Damaged('A code that’s never used.');
        const [base, extra, all] = means;
        const more = this.read(extra);
        if (extra) facts.push(['Extra bits', `${more.toString(2).padStart(extra, '0')}, or ${n(more)}`]);
        this.add(
            from,
            name,
            n(base + more),
            extra ? `${note} Code ${sym} is for ${all}, and ${extra === 1 ? 'the bit' : `the ${extra} bits`} after it ${extra === 1 ? 'says' : 'say'} which.` : `${note} Code ${sym} is for just this.`,
            term,
            sym,
            facts
        );
        return base + more;
    }

    private literals(start: number, sym: number, codes: Huffman): void {
        const outer = this.fields;
        const made = this.made;
        const values: number[] = [];
        this.fields = [];
        let from = start;
        // A damaged code after some bytes is the next step's to find: they're still good.
        for (;;) {
            values.push(sym);
            this.made++;
            this.add(from, 'Byte', byteLabel(sym), 'A byte written as it is.', 'literal byte', sym, [['Code', this.code], ...this.did(this.made - 1, false)]);
            if (values.length >= RUN || !this.room.open) break;
            from = this.bit;
            try {
                sym = this.symbol(codes);
            } catch (e) {
                if (!(e instanceof Damaged)) throw e;
                sym = 256;
            }
            if (sym > 255) {
                this.bit = from;
                break;
            }
        }
        const children = this.fields;
        this.fields = outer;
        if (children.length === 1) {
            outer.push(children[0]);
            return;
        }
        const text = values.every((v) => printable(v) || v === 10) ? quoted(String.fromCharCode(...values).replace(/\n/g, '⏎')) : null;
        this.add(start, 'Bytes', text ?? plural(values.length, 'byte'), 'Bytes written as they are, each with its own code.', 'literal bytes', undefined, this.did(made)).children = children;
    }
}

/** The Deflate data from `at` to `end` as its blocks, and the codes in the first of them, which come out of `budget`. */
export function deflateFields(data: Uint8Array, at: number, end: number, budget: Budget, { known, dictionary, most = EACH }: DeflateOptions = {}): Field[] {
    end = Math.min(end, data.length);
    if (end <= at) return [];
    if (!budget.open) return [notBrokenDown(at, end - at, bytesLabel(end - at))];
    if (!known) {
        const ends: Ends = { blocks: [] };
        // What's damaged is found again below, where it is.
        const out = inflate(data.subarray(at, end), 0, LOOK + 65_536, { raw: true, dictionary, ends, partial: {}, enough: LOOK });
        known = { ends, out, from: at };
    }
    const { ends, out, from } = known;
    const all = ends.blocks ?? [];
    const room = new Budget();
    room.left = Math.min(most, budget.left);
    const shown = Math.min(all.length, BLOCKS_KEPT, Math.max(1, Math.floor(room.left / 2)));
    room.left -= shown;
    const fields: Field[] = [];
    let next = at;
    let damaged = false;
    for (let i = 0; i < shown; i++) {
        const { bit, made, type, last } = all[i];
        const start = from * 8 + bit;
        const after = all[i + 1];
        // Without a block after it or an end, the data is damaged in this one, or wasn't unpacked past it.
        const stop = after ? from * 8 + after.bit : ends.bit !== undefined ? from * 8 + ends.bit : end * 8;
        const whole = !!after || ends.bit !== undefined;
        const size = (after ? after.made : out.length) - made;
        const offset = Math.floor(start / 8);
        const f = field(
            `Block ${n(i + 1)}`,
            offset,
            Math.ceil(stop / 8) - offset,
            `${KINDS[type]}: ${bytesLabel(size)}${whole ? '' : ' or more'}`,
            type === 0
                ? 'Bytes that wouldn’t get any smaller, kept as they are.'
                : type === 1
                  ? 'Packed with the codes every program knows, which takes no room to say.'
                  : type === 2
                    ? 'Packed with codes made for what’s in it, which come first.'
                    : undefined,
            'block'
        );
        f.facts = [['Size', `${n(stop - start)} bits, from bit ${start % 8} of its first byte`]];
        if (size > 0) f.facts.push(['Writes', `${size === 1 ? `byte ${n(made)}` : `bytes ${n(made)} to ${n(made + size - 1)}`}, counted from 0`]);
        if (last) f.facts.push(['Last block', 'Yes']);
        if (room.open) {
            const w = new Walk(data, start, Math.ceil(stop / 8), out, made, dictionary?.length ?? 0, room);
            try {
                w.block();
                if (w.byte < f.offset + f.length) w.fields.push(notBrokenDown(w.byte, f.offset + f.length - w.byte, bytesLabel(f.offset + f.length - w.byte)));
            } catch (e) {
                if (!(e instanceof Damaged)) throw e;
                damaged = true;
                const good = w.fields.at(-1);
                const bad = good ? good.offset + good.length : f.offset;
                const left = f.offset + f.length - bad;
                if (left > 0) w.fields.push(field('Not read', bad, left, bytesLabel(left), `${e.message} The data is damaged, or cut short.`));
                else f.note = `${e.message} The data is damaged, or cut short.`;
            }
            if (w.fields.length) f.children = w.fields;
        }
        fields.push(f);
        next = f.offset + f.length;
    }
    if (next < end) {
        const left = data.subarray(next, end);
        const more = (ends.count ?? all.length) - shown;
        if (more > 0 || (ends.at === undefined && !damaged)) fields.push(notBrokenDown(next, left.length, more > 0 && ends.at !== undefined ? plural(more, 'block') : bytesLabel(left.length)));
        else fields.push(field('Not read', next, left.length, bytesLabel(left.length), 'After the last block: unpacking stops before these.'));
    }
    budget.take(...fields);
    return fields;
}

/**
 * Fields on data that lies in pieces, such as a PNG's picture data in its chunks: those with bytes in the data from
 * `from` to `to`, moved to where that piece is. Pieces cut the data anywhere, so one can start in one and end in the next.
 */
export function pieceOf(fields: Field[], from: number, to: number, at: number): Field[] {
    const found: Field[] = [];
    // The first that ends past `from`: they're in order, and a long list is cut into many pieces.
    let low = 0;
    for (let high = fields.length; low < high;) {
        const middle = (low + high) >> 1;
        if (fields[middle].offset + fields[middle].length > from) high = middle;
        else low = middle + 1;
    }
    for (let i = low; i < fields.length && fields[i].offset < to; i++) {
        const f = fields[i];
        const [a, b] = [Math.max(f.offset, from), Math.min(f.offset + f.length, to)];
        const whole = b - a === f.length;
        found.push({ ...f, name: whole ? f.name : `${f.name} (part)`, offset: at + a - from, length: b - a, ...(f.children ? { children: pieceOf(f.children, from, to, at) } : {}) });
    }
    return found;
}
