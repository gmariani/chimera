/** A JP2 family file (T.800 section I.5.1): a signature box of 12 bytes, "jP" and two spaces, then CR LF, 87, LF. */
export const JP2_SIGNATURE = [0, 0, 0, 12, 0x6a, 0x50, 0x20, 0x20, 0x0d, 0x0a, 0x87, 0x0a];

/** JPEG 2000: a JP2 file, or a codestream alone (start of codestream, then the picture's size). */
export function sniffJpeg2000(data: Uint8Array): boolean {
    if (JP2_SIGNATURE.every((b, i) => data[i] === b)) return true;
    return data.length > 12 && data[0] === 0xff && data[1] === 0x4f && data[2] === 0xff && data[3] === 0x51;
}
