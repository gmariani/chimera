/** A file listed in SOUND.RS: where its entry is, its name, and where its data is. */
export interface SoundRsEntry {
    at: number;
    length: number;
    name: string;
    offset: number;
    size: number;
}

/** Entries read, at most: the game's has 57. */
const MOST_ENTRIES = 65536;

/**
 * Dune 2000's sound archive (SOUND.RS): a 32-bit size of the list after it, then each file's name (ending in a NUL),
 * offset and size, the list filling exactly that many bytes. Every name printable and every file inside the archive,
 * after the list: that's what tells one from anything starting with a small number. Null when it isn't one.
 */
export function soundRsEntries(data: Uint8Array): { listEnd: number; entries: SoundRsEntry[] } | null {
    if (data.length < 4 + 9) return null;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const listEnd = 4 + view.getUint32(0, true);
    if (listEnd > data.length) return null;
    const entries: SoundRsEntry[] = [];
    let at = 4;
    while (at < listEnd) {
        if (entries.length >= MOST_ENTRIES) return null;
        let end = at;
        while (end < listEnd && data[end] !== 0) {
            if (data[end] < 0x20 || data[end] > 0x7e) return null;
            end++;
        }
        if (end === at || end + 9 > listEnd) return null;
        const [offset, size] = [view.getUint32(end + 1, true), view.getUint32(end + 5, true)];
        if (offset < listEnd || offset + size > data.length) return null;
        entries.push({ at, length: end + 9 - at, name: new TextDecoder('latin1').decode(data.subarray(at, end)), offset, size });
        at = end + 9;
    }
    return at === listEnd && entries.length ? { listEnd, entries } : null;
}

export const sniffSoundRs = (data: Uint8Array): boolean => soundRsEntries(data) !== null;
