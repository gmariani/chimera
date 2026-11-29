/** Where on the screen the frames after it go: 8 bytes, x and y, in UI_ENG.R8 and UI_ENG.R16. */
export interface R8Position {
    at: number;
    x: number;
    y: number;
}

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
    /** The position just before it, for the first frame of the ones it places. */
    position?: R8Position;
}

/** Frames read, at most: Dune 2000's biggest (DATA.R8) has 4,841. */
const MOST_FRAMES = 100_000;
/** The game's screen, which positions are on. */
export const SCREEN = { width: 640, height: 400 };

/** The frame whose header starts at `at`, if one does and fits in the file. */
function frameAt(data: Uint8Array, view: DataView, at: number, paddingAt: number): R8Frame | null {
    if (at + 29 > data.length) return null;
    const type = data[at];
    const [width, height, x, y] = [view.getInt32(at + 1, true), view.getInt32(at + 5, true), view.getInt32(at + 9, true), view.getInt32(at + 13, true)];
    const [imageHandle, paletteHandle] = [view.getUint32(at + 17, true), view.getInt32(at + 21, true)];
    const bits = data[at + 25];
    if ((type !== 1 && type !== 2) || (bits !== 8 && bits !== 16) || width < 0 || height < 0 || width > 4096 || height > 4096) return null;
    const pixelsAt = at + 29;
    const paletteAt = pixelsAt + (width * height * bits) / 8;
    const end = paletteAt + (type === 1 && paletteHandle !== 0 ? 8 + 512 : 0);
    if (end > data.length) return null;
    return { paddingAt, at, pixelsAt, paletteAt, end, type, width, height, x, y, imageHandle, paletteHandle, bits, frameWidth: data[at + 27], frameHeight: data[at + 26] };
}

/**
 * Dune 2000's graphics (.R8, .R16): frames back to back, some with runs of zeros between, each a 29-byte header
 * (type 1 or 2, then width, height, x, y, two handles, bits a pixel (8 or 16), the frame's own width and height, an
 * alignment byte), its pixels, and (type 1 with a palette handle) a palette after. The sidebar's labeled parts
 * (UI_ENG.R8) put before some frames a position on the screen, x and y: 8 bytes that aren't a frame's header, followed
 * by one. Its one at (0, 0) is 8 zeros, so in a file with positions, a run of exactly 8 zeros is one too. They must take
 * the whole file: that's what tells these from other data starting with a 1.
 */
export function r8Frames(data: Uint8Array): R8Frame[] | null {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const frames: R8Frame[] = [];
    let positions = 0;
    let at = 0;
    while (at < data.length) {
        if (frames.length >= MOST_FRAMES) return null;
        const paddingAt = at;
        while (at < data.length && data[at] === 0) at++;
        if (at === data.length) return frames.length ? frames : null;
        let frame = frameAt(data, view, at, paddingAt);
        // A position: x and y on the screen, then a frame.
        const zeroPosition = positions > 0 && at - paddingAt === 8;
        if (!frame && at === paddingAt && at + 8 <= data.length) {
            const [x, y] = [view.getUint32(at, true), view.getUint32(at + 4, true)];
            if (x <= SCREEN.width && y <= SCREEN.height) {
                frame = frameAt(data, view, at + 8, at + 8);
                if (frame) {
                    frame.position = { at, x, y };
                    positions++;
                }
            }
        } else if (frame && zeroPosition) {
            frame.position = { at: paddingAt, x: 0, y: 0 };
            frame.paddingAt = at;
        }
        if (!frame) return null;
        frames.push(frame);
        at = frame.end;
    }
    return frames.length ? frames : null;
}

export const sniffDune2000Graphics = (data: Uint8Array): boolean => {
    // A frame first, or a position and then one.
    const first = (at: number) => (data[at] === 1 || data[at] === 2) && (data[at + 25] === 8 || data[at + 25] === 16);
    return (first(0) || first(8)) && r8Frames(data) !== null;
};
