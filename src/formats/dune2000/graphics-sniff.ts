/** One frame of a Dune 2000 graphics file, as its header has it, and where its parts are. */
export interface R8Frame {
    /** Where the zeros before it (if any), its header, its pixels and its palette (if it has one) start. */
    paddingAt: number;
    at: number;
    pixelsAt: number;
    paletteAt: number;
    end: number;
    type: number;
    width: number;
    height: number;
    x: number;
    y: number;
    imageHandle: number;
    paletteHandle: number;
    bits: 8 | 16;
    frameWidth: number;
    frameHeight: number;
}

/** Frames read, at most: Dune 2000's biggest (DATA.R8) has 4,841. */
const MOST_FRAMES = 100_000;

/**
 * Dune 2000's graphics (.R8, .R16): frames back to back, some with runs of zeros between, each a 29-byte header
 * (type 1 or 2, then width, height, x, y, two handles, bits a pixel (8 or 16), the frame's own width and height, an
 * alignment byte), its pixels, and (type 1 with a palette handle) a palette after. They must take the whole file:
 * that's what tells these from other data starting with a 1.
 */
export function r8Frames(data: Uint8Array): R8Frame[] | null {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const frames: R8Frame[] = [];
    let at = 0;
    while (at < data.length) {
        const paddingAt = at;
        while (at < data.length && data[at] === 0) at++;
        if (at === data.length) return frames.length ? frames : null;
        if (at + 29 > data.length || frames.length >= MOST_FRAMES) return null;
        const type = data[at];
        const [width, height, x, y] = [view.getInt32(at + 1, true), view.getInt32(at + 5, true), view.getInt32(at + 9, true), view.getInt32(at + 13, true)];
        const [imageHandle, paletteHandle] = [view.getUint32(at + 17, true), view.getInt32(at + 21, true)];
        const bits = data[at + 25];
        if ((type !== 1 && type !== 2) || (bits !== 8 && bits !== 16) || width < 0 || height < 0 || width > 4096 || height > 4096) return null;
        const pixelsAt = at + 29;
        const paletteAt = pixelsAt + (width * height * bits) / 8;
        const end = paletteAt + (type === 1 && paletteHandle !== 0 ? 8 + 512 : 0);
        if (end > data.length) return null;
        frames.push({ paddingAt, at, pixelsAt, paletteAt, end, type, width, height, x, y, imageHandle, paletteHandle, bits, frameWidth: data[at + 27], frameHeight: data[at + 26] });
        at = end;
    }
    return frames.length ? frames : null;
}

export const sniffDune2000Graphics = (data: Uint8Array): boolean => (data[0] === 1 || data[0] === 2) && (data[25] === 8 || data[25] === 16) && r8Frames(data) !== null;
