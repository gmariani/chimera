/**
 * EA's BIG archives, as Command & Conquer Generals (BIGF) and Red Alert 3 (BIG4) keep their files: "BIGF" or "BIG4",
 * the archive's size (little-endian, the only number that is), the file count and where the header ends (big-endian),
 * then a record for each file: its offset and size (big-endian) and its path, ending in a NUL. The tools that built
 * the games' archives put 8 bytes after the records ("L231", "L280" and a few more), which the header's end counts.
 */

export interface BigRecord {
    at: number;
    offset: number;
    size: number;
    /** As stored: folders split by backslashes, as the games write them. */
    path: string;
    /** Where the record ends: after its path's NUL. */
    end: number;
}

export interface BigLayout {
    signature: 'BIGF' | 'BIG4';
    archiveSize: number;
    count: number;
    headerEnd: number;
    records: BigRecord[];
    /** Where the last record ends. */
    recordsEnd: number;
}

const be32 = (d: Uint8Array, at: number) => ((d[at] << 24) | (d[at + 1] << 16) | (d[at + 2] << 8) | d[at + 3]) >>> 0;

/** The records, or null when the bytes aren't a BIG: the signature, and records that end inside the file, each path a path. */
export function bigLayout(data: Uint8Array): BigLayout | null {
    if (data.length < 16) return null;
    const signature = String.fromCharCode(...data.subarray(0, 4));
    if (signature !== 'BIGF' && signature !== 'BIG4') return null;
    const archiveSize = (data[4] | (data[5] << 8) | (data[6] << 16) | (data[7] << 24)) >>> 0;
    const count = be32(data, 8);
    const headerEnd = be32(data, 12);
    // Each record takes at least 9 bytes: its offset, size and a NUL.
    if (count > (data.length - 16) / 9) return null;
    const records: BigRecord[] = [];
    let at = 16;
    for (let i = 0; i < count; i++) {
        if (at + 9 > data.length) return null;
        let end = at + 8;
        while (end < data.length && data[end] !== 0) {
            // A path is printable, at most the 260 characters Windows allows.
            if (data[end] < 0x20 || data[end] === 0x7f || end - at - 8 >= 260) return null;
            end++;
        }
        if (end >= data.length || end === at + 8) return null;
        records.push({ at, offset: be32(data, at), size: be32(data, at + 4), path: new TextDecoder('latin1').decode(data.subarray(at + 8, end)), end: end + 1 });
        at = end + 1;
    }
    return { signature, archiveSize, count, headerEnd, records, recordsEnd: at };
}

export const sniffBig = (data: Uint8Array): boolean => bigLayout(data) !== null;
