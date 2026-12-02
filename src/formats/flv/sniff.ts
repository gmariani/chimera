/** FLV: "FLV", version 1, flags, and where the tags start (9 or more). */
export function sniffFlv(data: Uint8Array): boolean {
    if (data.length < 13 || data[0] !== 0x46 || data[1] !== 0x4c || data[2] !== 0x56 || data[3] !== 1) return false;
    const offset = ((data[5] << 24) | (data[6] << 16) | (data[7] << 8) | data[8]) >>> 0;
    return offset >= 9 && offset <= data.length;
}
