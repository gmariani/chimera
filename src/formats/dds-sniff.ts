/** DirectDraw Surfaces: "DDS " and a header saying it's 124 bytes, with its pixel format saying it's 32. */
export function sniffDds(data: Uint8Array): boolean {
    return data.length >= 128 && data[0] === 0x44 && data[1] === 0x44 && data[2] === 0x53 && data[3] === 0x20 && data[4] === 124 && !data[5] && !data[6] && !data[7] && data[76] === 32;
}
