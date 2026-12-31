import type { DrawingPreview, FormatParser, Preview } from '../core/types';
import bmp from './bmp';
import gif from './gif';
import gzip from './gzip';
import jpeg from './jpeg';
import type { MetafileDrawer } from './metafile/inside';
import png from './png';
import tiff from './tiff';

/** Which reader draws a picture, by how its bytes start. */
function readerFor(d: Uint8Array): FormatParser | null {
    if (d[0] === 0x89 && d[1] === 0x50 && d[2] === 0x4e && d[3] === 0x47) return png;
    if (d[0] === 0xff && d[1] === 0xd8 && d[2] === 0xff) return jpeg;
    if (d[0] === 0x47 && d[1] === 0x49 && d[2] === 0x46) return gif;
    if (d[0] === 0x42 && d[1] === 0x4d) return bmp;
    if ((d[0] === 0x49 && d[1] === 0x49 && d[2] === 42) || (d[0] === 0x4d && d[1] === 0x4d && d[3] === 42)) return tiff;
    return null;
}

const first = (p: Preview | undefined): Preview | undefined => (p?.kind === 'stack' ? p.items.map((i) => i.preview).find((x) => x.kind === 'picture' || x.kind === 'video') : p);

/**
 * A picture inside a document, as pixels, drawn by the reader for its kind: PNG, JPEG, BMP, a GIF's or a TIFF's first.
 * Null when it's none of these, can't be read, or the document's pictures have taken all the room there is.
 */
export function decodePicture(data: Uint8Array, drawer: MetafileDrawer): { width: number; height: number; rgba: Uint8Array } | null {
    const reader = readerFor(data);
    if (!reader || !drawer.open) return null;
    try {
        const drawn = first(reader.parse(data, { name: 'picture', names: [] }).preview);
        if (drawn?.kind === 'picture' && drawer.spend(drawn.width * drawn.height)) return { width: drawn.width, height: drawn.height, rgba: drawn.rgba };
        // An animation's first frame.
        if (drawn?.kind === 'video' && drawer.spend(drawn.width * drawn.height)) {
            const frame = drawn.frame(0);
            if ('rgba' in frame) return { width: drawn.width, height: drawn.height, rgba: frame.rgba };
        }
    } catch {
        // It's said in words instead.
    }
    return null;
}

/** A metafile as its bytes: unpacked first when it's compressed, as an .emz or .wmz is. */
export function unpackedMetafile(data: Uint8Array): Uint8Array {
    if (data[0] !== 0x1f || data[1] !== 0x8b) return data;
    try {
        return gzip.parse(data, { name: null, names: [] }).entries?.[0]?.data ?? data;
    } catch {
        return data;
    }
}

/** A picture of any kind that's drawn here: its pixels, or a metafile's drawing. */
export interface DrawnPicture {
    width: number;
    height: number;
    rgba?: Uint8Array;
    drawing?: DrawingPreview;
}

export function drawPicture(data: Uint8Array, drawer: MetafileDrawer): DrawnPicture | null {
    const bytes = unpackedMetafile(data);
    const drawing = drawer.draw(bytes);
    return drawing ? { width: drawing.width, height: drawing.height, drawing } : decodePicture(bytes, drawer);
}
