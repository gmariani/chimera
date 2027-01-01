import { FieldReader } from './field-reader';

/** Reads and notes numbers with the high byte first. */
export class BigReader extends FieldReader {
    override u16At(p: number): number {
        return p + 2 <= this.data.length ? (this.byte(p) << 8) | this.byte(p + 1) : 0;
    }
    override u32At(p: number): number {
        return p + 4 <= this.data.length ? ((this.byte(p) << 24) | (this.byte(p + 1) << 16) | (this.byte(p + 2) << 8) | this.byte(p + 3)) >>> 0 : 0;
    }
}
