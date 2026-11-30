/** Tile numbers a map can use, at most: a tile set holds 800, and the shipped maps use up to 759. */
export const MOST_TILE = 1000;
/** Cells a side, at most: the shipped maps are up to 128, and nothing past this is read. */
export const MOST_SIDE = 1024;

/**
 * A Dune 2000 map (.MAP): its width and height (16 bits each), then 4 bytes a cell, row by row: a tile number and a
 * special number, 16 bits each. Exactly that long, and every tile number one a tile set could have: a size and length
 * that happen to agree aren't enough on their own.
 */
export function sniffDune2000Map(data: Uint8Array): boolean {
    if (data.length < 8) return false;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const [width, height] = [view.getUint16(0, true), view.getUint16(2, true)];
    if (!width || !height || width > MOST_SIDE || height > MOST_SIDE || data.length !== 4 + width * height * 4) return false;
    // The tile is the low 12 bits: the community patch's maps keep concrete and spice in the top 4.
    for (let at = 4; at < data.length; at += 4) if ((view.getUint16(at, true) & 0xfff) >= MOST_TILE) return false;
    return true;
}
