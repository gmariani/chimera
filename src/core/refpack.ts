import { checkBytes } from './limits';

/**
 * RefPack, EA's LZ77 compression (EA Canada's "REF" codec, 1995–2002): what Command & Conquer Generals packs its maps
 * with and Red Alert 3 most of its files. A header (two bytes, 0x10FB and its variants: bit 15 for 4-byte sizes
 * instead of 3, bit 8 for a packed size before the unpacked one), the unpacked size, big-endian, then commands. Each
 * copies 0 to 3 (or up to 112) literal bytes and then a run from earlier in the output; the last copies 0 to 3
 * literals and ends.
 *
 * Ported from REF_decode, in EA's released source of Command & Conquer Generals Zero Hour
 * (https://github.com/electronicarts/CnC_Generals_Zero_Hour, GeneralsMD/Code/Libraries/Source/Compression/EAC/
 * refdecode.cpp). This is an altered version, not the original: translated to TypeScript, and made safe against what
 * a damaged or crafted stream asks for: it never reads past the data or writes past the size the header gives, and it
 * counts runs that reach back before the start. Its notice:
 *
 *   Command & Conquer Generals Zero Hour(tm)
 *   Copyright 2025 Electronic Arts Inc.
 *
 *   This program is free software: you can redistribute it and/or modify
 *   it under the terms of the GNU General Public License as published by
 *   the Free Software Foundation, either version 3 of the License, or
 *   (at your option) any later version.
 *
 *   This program is distributed in the hope that it will be useful,
 *   but WITHOUT ANY WARRANTY; without even the implied warranty of
 *   MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 *   GNU General Public License for more details.
 *
 *   You should have received a copy of the GNU General Public License
 *   along with this program.  If not, see <http://www.gnu.org/licenses/>.
 *
 *   Copyright (C) Electronic Arts Canada Inc. 1995-2002.  All rights reserved.
 */

export interface RefPackHeader {
    /** The two header bytes, 0x10FB, 0x11FB, 0x90FB or 0x91FB. */
    type: number;
    /** The packed size the 0x11FB kinds give, or null. */
    packed: number | null;
    size: number;
    /** Where the commands start. */
    start: number;
}

/** The header at `at`, or null when it isn't one of the four RefPack's decoder takes. */
export function refPackHeader(data: Uint8Array, at = 0): RefPackHeader | null {
    if (at + 2 > data.length) return null;
    const type = (data[at] << 8) | data[at + 1];
    if (type !== 0x10fb && type !== 0x11fb && type !== 0x90fb && type !== 0x91fb) return null;
    const width = type & 0x8000 ? 4 : 3;
    const sizes = type & 0x100 ? 2 : 1;
    if (at + 2 + width * sizes > data.length) return null;
    const read = (p: number) => {
        let v = 0;
        for (let i = 0; i < width; i++) v = v * 256 + data[p + i];
        return v;
    };
    const packed = sizes === 2 ? read(at + 2) : null;
    return { type, packed, size: read(at + 2 + (sizes - 1) * width), start: at + 2 + width * sizes };
}

export interface RefPackResult {
    data: Uint8Array;
    /** Where the commands ended: just after the end command, or where the data ran out. */
    read: number;
    /** Whether it reached the end command. */
    ended: boolean;
    /** Runs reaching back before the start of the output: damaged or crafted data. */
    badRefs: number;
    /** Bytes the commands would have written past the size the header gives. */
    overrun: number;
}

/** Unpacks the RefPack stream whose header is at `at`; null when there isn't one. */
export function unRefPack(src: Uint8Array, at = 0, most?: number): RefPackResult | null {
    const header = refPackHeader(src, at);
    if (!header) return null;
    const out = new Uint8Array(checkBytes(header.size, 'The unpacked file', most));
    let s = header.start;
    let d = 0;
    let badRefs = 0;
    let overrun = 0;
    let ended = false;
    const literal = (n: number) => {
        for (let i = 0; i < n; i++) {
            if (s >= src.length) return false;
            const v = src[s++];
            if (d < out.length) out[d++] = v;
            else overrun++;
        }
        return true;
    };
    const copy = (back: number, n: number) => {
        const from = d - back;
        if (from < 0) badRefs++;
        for (let i = 0; i < n; i++) {
            if (d >= out.length) {
                overrun += n - i;
                return;
            }
            out[d] = from + i >= 0 ? out[from + i] : 0;
            d++;
        }
    };
    while (s < src.length) {
        const first = src[s++];
        if (!(first & 0x80)) {
            // Short: 0–3 literals, a run of 3–10 from up to 1,024 back.
            if (s >= src.length) break;
            const second = src[s++];
            if (!literal(first & 3)) break;
            copy(((first & 0x60) << 3) + second + 1, ((first & 0x1c) >> 2) + 3);
        } else if (!(first & 0x40)) {
            // Medium: 0–3 literals, a run of 4–67 from up to 16,384 back.
            if (s + 2 > src.length) break;
            const [second, third] = [src[s++], src[s++]];
            if (!literal(second >> 6)) break;
            copy(((second & 0x3f) << 8) + third + 1, (first & 0x3f) + 4);
        } else if (!(first & 0x20)) {
            // Long: 0–3 literals, a run of 5–1,028 from up to 131,072 back.
            if (s + 3 > src.length) break;
            const [second, third, fourth] = [src[s++], src[s++], src[s++]];
            if (!literal(first & 3)) break;
            copy((((first & 0x10) >> 4) << 16) + (second << 8) + third + 1, (((first & 0x0c) >> 2) << 8) + fourth + 5);
        } else {
            const run = ((first & 0x1f) << 2) + 4;
            if (run <= 112) {
                if (!literal(run)) break;
            } else {
                // The end: 0–3 literals last.
                ended = literal(first & 3);
                break;
            }
        }
    }
    return { data: out.subarray(0, d), read: s, ended, badRefs, overrun };
}
