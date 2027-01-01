import { MQ_ROWS } from './mq-table.ts';

/** The MQ coder's other half, for tests and samples: decisions in, bytes out (ITU T.800 section C.2, and T.88 section E.2's flowcharts). */
export class MqEncoder {
    private a = 0x8000;
    private c = 0;
    private count = 12;
    /** The first is the byte before the data, and never written. */
    private readonly out: number[] = [0];

    bit(contexts: Uint8Array, i: number, answer: number): void {
        const row = contexts[i] >> 1;
        const likelier = contexts[i] & 1;
        const [qe, likely, unlikely, swap] = MQ_ROWS[row];
        this.a -= qe;
        if (answer === likelier) {
            if (this.a & 0x8000) {
                this.c += qe;
                return;
            }
            if (this.a < qe) this.a = qe;
            else this.c += qe;
            contexts[i] = likely * 2 + likelier;
        } else {
            if (this.a < qe) this.c += qe;
            else this.a = qe;
            contexts[i] = unlikely * 2 + (likelier ^ swap);
        }
        do {
            this.a <<= 1;
            this.c *= 2;
            if (--this.count === 0) this.write();
        } while (!(this.a & 0x8000));
    }

    private write(): void {
        const { out } = this;
        if (out[out.length - 1] !== 0xff && this.c >= 0x8000000) {
            out[out.length - 1]++;
            this.c -= 0x8000000;
        }
        // After an FF comes a byte of only 7 bits, so the two are never taken for a marker.
        const bits = out[out.length - 1] === 0xff ? 7 : 8;
        const shift = bits === 7 ? 20 : 19;
        out.push(Math.floor(this.c / 2 ** shift) & 0xff);
        this.c %= 2 ** shift;
        this.count = bits;
    }

    /** What's been coded, ended so it decodes whatever comes after. */
    finish(): number[] {
        const top = this.c + this.a;
        this.c = Math.floor(this.c / 0x10000) * 0x10000 + 0xffff;
        if (this.c >= top) this.c -= 0x8000;
        for (let i = 0; i < 2; i++) {
            this.c *= 2 ** this.count;
            this.write();
        }
        if (this.out[this.out.length - 1] === 0xff) this.out.pop();
        return this.out.slice(1);
    }
}
