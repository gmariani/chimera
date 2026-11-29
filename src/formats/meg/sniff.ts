import { crc32 } from '../../core/crc32';

/**
 * LOC: no signature, so it's taken on shape: the records' lengths must add up to
 * exactly the file's size, and the first record's CRC must match the first key.
 */
export function sniffLoc(data: Uint8Array): boolean {
    if (data.length < 16) return false;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const count = view.getUint32(0, true);
    const valuesStart = 4 + count * 12;
    if (count === 0 || valuesStart > data.length) return false;
    let values = 0;
    let keys = 0;
    for (let i = 0; i < count; i++) {
        values += view.getUint32(8 + i * 12, true) * 2;
        keys += view.getUint32(12 + i * 12, true);
    }
    if (valuesStart + values + keys !== data.length) return false;
    const keysStart = valuesStart + values;
    return crc32(data.subarray(keysStart, keysStart + view.getUint32(12, true))) === view.getUint32(4, true);
}

/**
 * MEG: versions 2 and 3 start FF FF FF FF (FF FF FF 8F when encrypted: 0x8FFFFFFF, little-endian) and the float 0.99; version 1 has no
 * signature, so it's taken on shape: a name count and file count that agree, then a printable first name.
 */
export function sniffMeg(data: Uint8Array): boolean {
    if (data.length < 12) return false;
    if (data[0] === 0xff && data[1] === 0xff && data[2] === 0xff && (data[3] === 0xff || data[3] === 0x8f)) return data[4] === 0xa4 && data[5] === 0x70 && data[6] === 0x7d && data[7] === 0x3f;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const names = view.getUint32(0, true);
    const files = view.getUint32(4, true);
    const length = view.getUint16(8, true);
    if (names === 0 || names !== files || names > 1_000_000 || length === 0 || length > 260 || 10 + length > data.length) return false;
    return data.subarray(10, 10 + length).every((b) => b >= 0x20 && b < 0x7f);
}

/** Where a sprite frame goes: the whole frame's size, and the box the cropped picture fills (left, top, right, bottom). */
export interface SpriteMeta {
    size: [number, number];
    crop: [number, number, number, number];
}

/**
 * The C&C Remastered Collection's .meta files: one line of JSON beside each frame (a TGA) in its sprites' ZIPs, as
 * {"size":[w,h],"crop":[x0,y0,x1,y1]}. Read strictly, as exactly that shape (it's JSON, but JSON.parse would take far
 * more than these files ever hold): null for anything else.
 */
export function readSpriteMeta(data: Uint8Array): SpriteMeta | null {
    if (data.length > 256) return null;
    const m = /^\s*\{\s*"size"\s*:\s*\[\s*(\d{1,6})\s*,\s*(\d{1,6})\s*\]\s*,\s*"crop"\s*:\s*\[\s*(\d{1,6})\s*,\s*(\d{1,6})\s*,\s*(\d{1,6})\s*,\s*(\d{1,6})\s*\]\s*\}\s*$/.exec(
        String.fromCharCode(...data)
    );
    if (!m) return null;
    const v = m.slice(1).map(Number);
    return { size: [v[0], v[1]], crop: [v[2], v[3], v[4], v[5]] };
}

export const sniffSpriteMeta = (data: Uint8Array): boolean => readSpriteMeta(data) !== null;
