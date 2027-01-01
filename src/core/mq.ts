import { MQ_ROWS } from './mq-table';

/**
 * The MQ arithmetic coder, which JBIG2 (ITU T.88 Annex E) and JPEG 2000 (ITU T.800 Annex C) share: a string of yes
 * or no decisions in less than a bit each, when they're easy to guess. Each kind of decision has a context, which
 * keeps the likelier answer and how sure of it to be, and learns as it goes. Written after the flowcharts in T.88's
 * section E.3; its state table is Table E.1, in mq-table.ts. T.88's section H.2 has a worked example, which the tests decode.
 *
 * A context is a byte here: its row in the table, doubled, plus the likelier answer.
 */

/** The same by context byte: Qe, and the context's byte after each answer. */
const MQ_QE = new Int32Array(MQ_ROWS.length * 2);
const MQ_LIKELY = new Uint8Array(MQ_ROWS.length * 2);
const MQ_UNLIKELY = new Uint8Array(MQ_ROWS.length * 2);
MQ_ROWS.forEach(([qe, likely, unlikely, swap], row) => {
    for (let answer = 0; answer < 2; answer++) {
        const i = row * 2 + answer;
        MQ_QE[i] = qe;
        MQ_LIKELY[i] = likely * 2 + answer;
        MQ_UNLIKELY[i] = unlikely * 2 + (answer ^ swap);
    }
});

export class MqDecoder {
    private a = 0x8000;
    private c: number;
    private count = 0;
    /** The byte being read; past `end`, the coder reads 1 bits, as both specifications have it. */
    private at: number;

    constructor(
        private readonly data: Uint8Array,
        start: number,
        private readonly end: number
    ) {
        this.at = start;
        this.c = this.byte(start) << 16;
        this.next();
        this.c <<= 7;
        this.count -= 7;
    }

    private byte(at: number): number {
        return at < this.end ? this.data[at] : 0xff;
    }

    /** BYTEIN: another byte into the code register. After an FF, a byte over 8F is a marker, and the data's end; any other has a stuffed bit. */
    private next(): void {
        if (this.byte(this.at) === 0xff) {
            const after = this.byte(this.at + 1);
            if (after > 0x8f) {
                this.c += 0xff00;
                this.count = 8;
            } else {
                this.at++;
                this.c += after << 9;
                this.count = 7;
            }
        } else {
            this.at++;
            this.c += this.byte(this.at) << 8;
            this.count = 8;
        }
    }

    /** The next decision, in context `i` of `contexts`. */
    bit(contexts: Uint8Array, i: number): number {
        const state = contexts[i];
        const qe = MQ_QE[state];
        let answer = state & 1;
        this.a -= qe;
        if (this.c >>> 16 < qe) {
            // The lower part of the interval; which answer that is depends on which part is larger.
            if (this.a < qe) contexts[i] = MQ_LIKELY[state];
            else {
                answer ^= 1;
                contexts[i] = MQ_UNLIKELY[state];
            }
            this.a = qe;
        } else {
            this.c -= qe << 16;
            if (this.a & 0x8000) return answer;
            if (this.a < qe) {
                answer ^= 1;
                contexts[i] = MQ_UNLIKELY[state];
            } else contexts[i] = MQ_LIKELY[state];
        }
        do {
            if (this.count === 0) this.next();
            this.a <<= 1;
            this.c <<= 1;
            this.count--;
        } while (!(this.a & 0x8000));
        return answer;
    }

    /** The first byte not read into a decision: where data that follows with no length of its own starts, past the coder's marker. */
    get position(): number {
        return Math.min(this.at, this.end);
    }
}
