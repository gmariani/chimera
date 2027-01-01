import { Dict, type Lexer, Name, PdfSyntaxError, Stream, WHITE } from './syntax';

/**
 * Pictures written straight into a content stream (ISO 32000-1 section 8.9.7): BI, its entries, ID, one whitespace byte,
 * its data, EI. Nothing says how long the data is before PDF 2.0, and the data can have the letters "EI" in it, so where
 * it ends is worked out: from its size when it isn't compressed, and otherwise by looking for EI.
 */

/** Inline pictures' short keys (table 93, and /L from PDF 2.0). */
const SHORT_KEYS: Record<string, string> = {
    BPC: 'BitsPerComponent',
    CS: 'ColorSpace',
    D: 'Decode',
    DP: 'DecodeParms',
    F: 'Filter',
    H: 'Height',
    IM: 'ImageMask',
    I: 'Interpolate',
    L: 'Length',
    W: 'Width',
};
/** Values for each pixel in the color spaces that can be told by name. The rest are in the page's resources. */
const PARTS: Record<string, number> = { G: 1, DeviceGray: 1, RGB: 3, DeviceRGB: 3, CMYK: 4, DeviceCMYK: 4, I: 1, Indexed: 1 };

/** How many bytes the data takes, when its entries say. */
function sizeOf(dict: Dict): number | null {
    const number = (key: string) => {
        const v = dict.get(key);
        return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null;
    };
    const filter = dict.get('Filter');
    if (filter !== undefined && filter !== null && !(Array.isArray(filter) && !filter.length)) return number('Length');
    const [width, height] = [number('Width'), number('Height')];
    const space = dict.get('ColorSpace');
    const named = Array.isArray(space) ? space[0] : space;
    const stencil = dict.get('ImageMask') === true;
    const parts = stencil ? 1 : named instanceof Name ? PARTS[named.value] : undefined;
    const bits = stencil ? 1 : number('BitsPerComponent');
    if (width === null || height === null || !parts || !bits) return number('Length');
    return Math.ceil((width * parts * bits) / 8) * height;
}

/** Whether an EI is at `p`, with what looks like operators after it. */
function endsAt(data: Uint8Array, p: number): boolean {
    if (data[p] !== 0x45 || data[p + 1] !== 0x49 || (p + 2 < data.length && !WHITE[data[p + 2]])) return false;
    return data.subarray(p + 2, p + 14).every((b) => (b >= 0x20 && b < 0x7f) || WHITE[b]);
}

/** Reads an inline picture, after its BI, and leaves the lexer after its EI. Null when its entries or its end can't be made out. */
export function inlinePicture(lexer: Lexer): Stream | null {
    const dict = new Dict();
    const { data } = lexer;
    let broken = false;
    for (;;) {
        try {
            const key = lexer.next();
            if (key.kind === 'word' && key.word === 'ID') break;
            const value = key.kind === 'value' && key.value instanceof Name ? lexer.next() : null;
            if (key.kind === 'value' && key.value instanceof Name && value?.kind === 'value') {
                dict.map.set(SHORT_KEYS[key.value.value] ?? key.value.value, value.value);
                continue;
            }
        } catch (e) {
            if (!(e instanceof PdfSyntaxError)) throw e;
        }
        // Entries that make no sense: it can't be drawn, but what comes after it can, once its data is passed.
        broken = true;
        let p = lexer.pos;
        while (p + 2 <= data.length && !(data[p] === 0x49 && data[p + 1] === 0x44 && WHITE[data[p - 1]] && WHITE[data[p + 2]])) p++;
        lexer.pos = Math.min(p + 2, data.length);
        break;
    }
    const from = lexer.pos + (WHITE[data[lexer.pos]] ? 1 : 0);
    const taken = (to: number, end: number) => {
        lexer.pos = end + 2;
        return broken ? null : new Stream(dict, data.subarray(from, to), -1);
    };
    const size = broken ? null : sizeOf(dict);
    if (size !== null && from + size <= data.length) {
        let p = from + size;
        while (p < from + size + 4 && WHITE[data[p]]) p++;
        if (endsAt(data, p)) return taken(from + size, p);
    }
    // The spec asks for whitespace before EI, but some writers leave it out: seen in a real file's bitmap fonts.
    for (let p = from; p + 2 <= data.length; p++) if (endsAt(data, p)) return taken(p > from && WHITE[data[p - 1]] ? p - 1 : p, p);
    lexer.pos = data.length;
    return null;
}
