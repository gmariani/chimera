/** Where Dune 2000's font's characters start: after an 8-byte header and 256 leftover 32-bit addresses. */
export const D2K_FONT_GLYPHS = 0x408;

/**
 * Dune 2000's fonts (FONT.FNT, FONTCOL.FNT): 01, a space width, 21 (the first character's code), padding, a height,
 * three zeros; then 256 characters each a 32-bit width and height and that many pixels, which together must end the
 * file exactly. That walk is what tells one of these from a Westwood font, whose header can look alike.
 */
export function sniffDune2000Font(data: Uint8Array): boolean {
    return d2kFontGlyphs(data) !== null;
}

/** Each character's place, width and height, or null when the bytes aren't such a font. */
export function d2kFontGlyphs(data: Uint8Array): { at: number; width: number; height: number }[] | null {
    if (data.length < D2K_FONT_GLYPHS + 256 * 8 || data[0] !== 1 || data[5] || data[6] || data[7]) return null;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const out: { at: number; width: number; height: number }[] = [];
    let at = D2K_FONT_GLYPHS;
    for (let i = 0; i < 256; i++) {
        if (at + 8 > data.length) return null;
        const [width, height] = [view.getInt32(at, true), view.getInt32(at + 4, true)];
        // A character wider or taller than a screen isn't one.
        if (width < 0 || height < 0 || width > 1024 || height > 1024) return null;
        out.push({ at, width, height });
        at += 8 + width * height;
    }
    return at === data.length ? out : null;
}

/**
 * Dune 2000's character map (FONT.BIN): 256 bytes, the font code drawn for each Windows-1252 character. Codes up to
 * the space map to the space, and the printable ASCII ones (0x21 to 0x7E) to themselves, as the game's does; only the
 * rest are its own. That much of a pattern tells it from any other 256 bytes.
 */
export function sniffDune2000FontMap(data: Uint8Array): boolean {
    if (data.length !== 256) return false;
    for (let i = 0; i < 256; i++) if (i <= 0x20 ? data[i] !== 0x20 : i < 0x7f ? data[i] !== i : data[i] < 0x20) return false;
    return true;
}

/**
 * A font palette (FONTCOL.FPL): 256 colors of 4 bytes, blue, green, red and one unused, as 8-bit RGB. The game converts
 * the first 16 (its colored font's pixels are 0 to 15), as OpenD2K found in its Graphlib_font_pal.
 */
export function fplPalette(data: Uint8Array): Uint8Array | null {
    if (data.length !== 1024) return null;
    const out = new Uint8Array(768);
    for (let i = 0; i < 256; i++) out.set([data[i * 4 + 2], data[i * 4 + 1], data[i * 4]], i * 3);
    return out;
}
