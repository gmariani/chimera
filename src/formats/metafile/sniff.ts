/**
 * Windows metafiles, by their first bytes. A placeable WMF starts with a key of its own (0x9AC6CDD7); a plain one with
 * a header that's always 9 words long, whose first record fits. An EMF's first record is its header (type 1), with
 * " EMF" 40 bytes in.
 */
const u16 = (d: Uint8Array, at: number) => (at + 2 <= d.length ? d[at] | (d[at + 1] << 8) : 0);
const u32 = (d: Uint8Array, at: number) => (at + 4 <= d.length ? (u16(d, at) | (u16(d, at + 2) << 16)) >>> 0 : 0);

export const PLACEABLE = 0x9ac6cdd7;

export function sniffWmf(data: Uint8Array): boolean {
    const at = u32(data, 0) === PLACEABLE ? 22 : 0;
    if (data.length < at + 24) return false;
    const type = u16(data, at);
    const version = u16(data, at + 4);
    if ((type !== 1 && type !== 2) || u16(data, at + 2) !== 9 || (version !== 0x0100 && version !== 0x0300)) return false;
    // Its first record: at least its own size and function, and inside the file.
    const words = u32(data, at + 18);
    return at > 0 || (words >= 3 && at + 18 + words * 2 <= data.length);
}

export function sniffEmf(data: Uint8Array): boolean {
    return data.length >= 88 && u32(data, 0) === 1 && u32(data, 40) === 0x464d4520 && u32(data, 4) >= 88;
}
