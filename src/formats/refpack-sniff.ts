import { refPackHeader } from '../core/refpack';

/** Generals' wrapping, or none; and where the RefPack stream starts. */
export function wrapping(data: Uint8Array): { ear: boolean; start: number } | null {
    if (data.length >= 10 && data[0] === 0x45 && data[1] === 0x41 && data[2] === 0x52 && data[3] === 0 && refPackHeader(data, 8)) return { ear: true, start: 8 };
    return refPackHeader(data) ? { ear: false, start: 0 } : null;
}

/** A packed file: its header, and an unpacked size it could reach (the longest run a command can copy is 1,028 bytes, from 4). */
export function sniffRefPack(data: Uint8Array): boolean {
    const w = wrapping(data);
    if (!w) return false;
    const header = refPackHeader(data, w.start)!;
    return header.size > 0 && header.size <= (data.length - header.start) * 1028;
}
