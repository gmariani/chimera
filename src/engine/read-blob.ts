/** How much of a file is read at a time. */
const PIECE = 256 * 1024 * 1024;

/**
 * A file's bytes. Read in pieces into one array, because Chromium refuses to read a file over 2 GB in one go (a DVD's
 * disc image, "The requested file could not be read"), though it holds an array that big.
 */
export async function readBlob(blob: Blob): Promise<Uint8Array> {
    if (blob.size <= PIECE) return new Uint8Array(await blob.arrayBuffer());
    const data = new Uint8Array(blob.size);
    for (let at = 0; at < blob.size; at += PIECE) data.set(new Uint8Array(await blob.slice(at, at + PIECE).arrayBuffer()), at);
    return data;
}
