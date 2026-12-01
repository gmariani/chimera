/** One length-prefixed string of a Dune 2000 UI file: where its length is, and its text up to the first NUL. */
export interface D2kString {
    at: number;
    length: number;
    text: string;
    /** It ends with a NUL, as the game writes them. */
    terminated: boolean;
}

const latin1 = new TextDecoder('windows-1252');

/**
 * Dune 2000's UI files (made by Intelligent Games): a 32-bit count, then length-prefixed strings, each a 16-bit length
 * and that many bytes. In a string table (.UIB) the count is of pairs, a key and its text; in a screen layout (.UIL) of
 * lines. They must end exactly where the file does: that's what tells them from anything else that starts with a small
 * number. Null when they don't, or when a string fails `keep` (so a sniffer stops at the first wrong one, rather than
 * reading a big file's worth of them first).
 */
export function d2kStrings(data: Uint8Array, pairs: boolean, keep?: (s: D2kString) => boolean): D2kString[] | null {
    if (data.length < 4) return null;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const count = view.getUint32(0, true) * (pairs ? 2 : 1);
    // Each string takes at least its 2-byte length: a count past that can't be right, and isn't read.
    if (count === 0 || count > (data.length - 4) / 2) return null;
    const out: D2kString[] = [];
    let at = 4;
    for (let i = 0; i < count; i++) {
        if (at + 2 > data.length) return null;
        const length = view.getUint16(at, true);
        if (at + 2 + length > data.length) return null;
        const bytes = data.subarray(at + 2, at + 2 + length);
        const nul = bytes.indexOf(0);
        const s = { at, length, text: latin1.decode(nul < 0 ? bytes : bytes.subarray(0, nul)), terminated: length > 0 && nul === length - 1 };
        if (keep && !keep(s)) return null;
        out.push(s);
        at += 2 + length;
    }
    return at === data.length ? out : null;
}

/** Control characters other than tab (9), line feed (10) and carriage return (13): text has none. */
const hasControl = (text: string) => {
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        if (c < 32 && c !== 9 && c !== 10 && c !== 13) return true;
    }
    return false;
};

/** A string as the game writes them: ending in its only NUL, with no control characters but tabs and line ends. */
export const wellFormed = (s: D2kString): boolean => s.terminated && !hasControl(s.text);

/**
 * Laid out this way, and every string as the game writes them (true of all 24,290 in Dune 2000's): a count and lengths
 * that happen to fit a small file aren't enough on their own.
 */
const sniff = (data: Uint8Array, pairs: boolean): boolean => d2kStrings(data, pairs, wellFormed) !== null;

export const sniffD2kStringTable = (data: Uint8Array): boolean => sniff(data, true);
export const sniffD2kLayout = (data: Uint8Array): boolean => sniff(data, false);
