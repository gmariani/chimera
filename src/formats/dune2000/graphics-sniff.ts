/** Where on the screen the frames after it go: 8 bytes, x and y, in UI_ENG.R8 and UI_ENG.R16. */
export interface R8Position {
    at: number;
    x: number;
    y: number;
}

/** One entry of a Dune 2000 graphics file, as its header has it, and where its parts are. */
export interface R8Frame {
    /** Where its header, its pixels and its palette (if it has one) start, and where it ends. */
    at: number;
    pixelsAt: number;
    paletteAt: number;
    end: number;
    /** 0 for an empty entry: a single zero byte, which still takes a frame number. */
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
    /** The position just before it, for the first frame of each of the sidebar's buttons. */
    position?: R8Position;
}

/** Entries read, at most: Dune 2000's biggest (DATA.R8) has 6,555, 1,450 of them empty. */
const MOST_FRAMES = 100_000;
/** The game's screen, which positions are on. */
export const SCREEN = { width: 640, height: 400 };
/** In the sidebar's files, a position comes before every third entry of the first 45: the 15 buttons. */
export const PLACED_ENTRIES = 45;

/** The frame whose header starts at `at`, if one does and fits in the file. */
function frameAt(data: Uint8Array, view: DataView, at: number): R8Frame | null {
    if (at + 29 > data.length) return null;
    const type = data[at];
    const [width, height, x, y] = [view.getInt32(at + 1, true), view.getInt32(at + 5, true), view.getInt32(at + 9, true), view.getInt32(at + 13, true)];
    const [imageHandle, paletteHandle] = [view.getUint32(at + 17, true), view.getInt32(at + 21, true)];
    const bits = data[at + 25];
    if ((type !== 1 && type !== 2) || (bits !== 8 && bits !== 16) || width < 0 || height < 0 || width > 4096 || height > 4096) return null;
    const pixelsAt = at + 29;
    const paletteAt = pixelsAt + (width * height * bits) / 8;
    // Only an 8-bit frame has a palette: a 16-bit one's colors are in its pixels.
    const end = paletteAt + (type === 1 && paletteHandle !== 0 && bits === 8 ? 8 + 512 : 0);
    if (end > data.length) return null;
    return { at, pixelsAt, paletteAt, end, type, width, height, x, y, imageHandle, paletteHandle, bits, frameWidth: data[at + 27], frameHeight: data[at + 26] };
}

const empty = (at: number): R8Frame => ({
    at,
    pixelsAt: at + 1,
    paletteAt: at + 1,
    end: at + 1,
    type: 0,
    width: 0,
    height: 0,
    x: 0,
    y: 0,
    imageHandle: 0,
    paletteHandle: 0,
    bits: 8,
    frameWidth: 0,
    frameHeight: 0,
});

/** Whether the bytes at `at` start a frame. */
const startsFrame = (data: Uint8Array, at: number) => (data[at] === 1 || data[at] === 2) && (data[at + 25] === 8 || data[at + 25] === 16);

/**
 * Dune 2000's graphics (.R8, .R16): entries back to back, each a frame or a single zero byte (an empty entry, which
 * still takes a frame number: the art tables of Templates.bin count them). A frame is a 29-byte header (type 1 or 2,
 * then width, height, x, y, two handles, bits a pixel (8 or 16), the frame's own width and height, an alignment byte),
 * its pixels, and (an 8-bit type 1 frame with a palette handle) a palette after. The sidebar's labeled parts
 * (UI_ENG.R8, UI_ENG.R16) put a position on the screen, x and y, before every third entry of the first 45: they don't
 * start with a frame, as the rest do. The entries must take the whole file: that's what tells these from other data.
 */
export function r8Frames(data: Uint8Array): R8Frame[] | null {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const frames: R8Frame[] = [];
    const placed = data.length > 8 && !startsFrame(data, 0) && startsFrame(data, 8);
    let at = 0;
    while (at < data.length) {
        if (frames.length >= MOST_FRAMES) return null;
        let position: R8Position | undefined;
        if (placed && frames.length % 3 === 0 && frames.length < PLACED_ENTRIES) {
            if (at + 8 > data.length) return null;
            position = { at, x: view.getUint32(at, true), y: view.getUint32(at + 4, true) };
            if (position.x > SCREEN.width || position.y > SCREEN.height) return null;
            at += 8;
        }
        const frame = data[at] === 0 ? empty(at) : frameAt(data, view, at);
        if (!frame) return null;
        if (position) frame.position = position;
        frames.push(frame);
        at = frame.end;
    }
    return frames.some((f) => f.type) ? frames : null;
}

export const sniffDune2000Graphics = (data: Uint8Array): boolean => (startsFrame(data, 0) || startsFrame(data, 8)) && r8Frames(data) !== null;
