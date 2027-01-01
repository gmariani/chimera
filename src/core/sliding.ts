/**
 * What an LZ77 decoder has made so far, as far back as its matches can reach: a buffer that grows as it's needed, and
 * drops what's out of reach once it's several windows long. A window is as big as the file says it is, so nothing is
 * set aside for it up front.
 */
export class Sliding {
    buffer = new Uint8Array(1 << 16);
    /** Where in the buffer the next byte goes. */
    at = 0;

    constructor(readonly window: number) {}

    /** Makes room for `count` more bytes. */
    room(count: number): void {
        if (this.at + count <= this.buffer.length) return;
        if (this.at >= this.window * 2) {
            this.buffer.copyWithin(0, this.at - this.window, this.at);
            this.at = this.window;
        }
        if (this.at + count <= this.buffer.length) return;
        const grown = new Uint8Array(Math.max(this.buffer.length * 2, this.at + count));
        grown.set(this.buffer.subarray(0, this.at));
        this.buffer = grown;
    }

    /** Repeats `length` bytes from `distance` back, which may run into what it writes. Room has to have been made. */
    repeat(distance: number, length: number): void {
        if (distance < 1 || distance > this.window || distance > this.at) throw new Error('a repeat reaches back to before the data starts.');
        const { buffer } = this;
        for (let from = this.at - distance, end = this.at + length; this.at < end;) buffer[this.at++] = buffer[from++];
    }
}
