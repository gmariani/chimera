import { inflate } from '../../core/inflate';
import { CMap } from './cmap';
import { ENCODING_NAMES } from './encoding-names';

/**
 * The Chinese, Japanese and Korean encodings a PDF can name without carrying them (ISO 32000-1 section 9.7.5.2): which
 * character of Adobe's collections each code is. A font goes by one for its glyphs and widths, and for its text when it
 * has no ToUnicode map (collections.ts says what each character is).
 *
 * The files in encodings/ are Adobe's (https://github.com/adobe-type-tools/cmap-resources), packed by
 * scripts/cjk-encodings.ts, which says how. Each collection's is loaded only for a PDF that needs it. Adobe's notice:
 *
 *   Copyright 1990-2023 Adobe. All rights reserved.
 *
 *   Redistribution and use in source and binary forms, with or without
 *   modification, are permitted provided that the following conditions are
 *   met:
 *
 *   Redistributions of source code must retain the above copyright notice,
 *   this list of conditions and the following disclaimer.
 *
 *   Redistributions in binary form must reproduce the above copyright
 *   notice, this list of conditions and the following disclaimer in the
 *   documentation and/or other materials provided with the distribution.
 *
 *   Neither the name of Adobe nor the names of its contributors may be
 *   used to endorse or promote products derived from this software without
 *   specific prior written permission.
 *
 *   THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
 *   "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
 *   LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
 *   A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
 *   HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
 *   SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
 *   LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
 *   DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
 *   THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
 *   (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
 *   OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */

interface Packed {
    use?: string;
    spaces?: string;
    ranges: string;
}

const FILES: Record<string, () => Promise<{ default: Record<string, Packed> }>> = {
    Japan1: () => import('./encodings/Japan1.json'),
    GB1: () => import('./encodings/GB1.json'),
    CNS1: () => import('./encodings/CNS1.json'),
    Korea1: () => import('./encodings/Korea1.json'),
};

/** Each collection's encodings as they're packed, once loaded. */
const loaded = new Map<string, Record<string, Packed>>();
const loading = new Map<string, Promise<void>>();
const unpacked = new Map<string, CMap>();

/** Whether loading the collection's encodings has been tried. */
export const encodingsTried = (collection: string): boolean => loaded.has(collection);

export function loadEncodings(collection: string): Promise<void> {
    let found = loading.get(collection);
    if (!found) {
        found = FILES[collection]()
            .then((m) => void loaded.set(collection, m.default))
            // Without them (the app offline, say) the text can't be told or drawn, and the preview says so.
            .catch(() => void loaded.set(collection, {}));
        loading.set(collection, found);
    }
    return found;
}

/** A CMap of many ranges in order, none over another: found by halves rather than one by one. */
class Encoding extends CMap {
    constructor(
        private readonly low: Float64Array,
        private readonly high: Float64Array,
        private readonly cid: Float64Array
    ) {
        super();
    }

    override lookup(code: number): string | number | undefined {
        let [from, to] = [0, this.low.length];
        while (from < to) {
            const middle = (from + to) >> 1;
            if (code > this.high[middle]) from = middle + 1;
            else to = middle;
        }
        if (from < this.low.length && code >= this.low[from]) return this.cid[from] + code - this.low[from];
        return super.lookup(code);
    }
}

/** The encoding of this name, or null when it isn't one of them or isn't loaded. */
export function encodingNamed(name: string): CMap | null {
    const known = unpacked.get(name);
    if (known) return known;
    const packed = Object.hasOwn(ENCODING_NAMES, name) ? loaded.get(ENCODING_NAMES[name].collection)?.[name] : undefined;
    if (!packed) return null;
    const data = inflate(
        Uint8Array.from(atob(packed.ranges), (c) => c.charCodeAt(0)),
        0,
        undefined,
        { raw: true }
    );
    const numbers: number[] = [];
    for (let at = 0; at < data.length; at++) {
        let [v, place] = [0, 1];
        for (; data[at] > 127; place *= 128) v += (data[at++] & 127) * place;
        numbers.push(v + data[at] * place);
    }
    const count = numbers.length / 3;
    const [low, high, cid] = [new Float64Array(count), new Float64Array(count), new Float64Array(count)];
    for (let i = 0, code = 0, next = 0; i < count; i++) {
        low[i] = code + numbers[i];
        high[i] = low[i] + numbers[count + i];
        code = high[i] + 1;
        const zigzag = numbers[2 * count + i];
        cid[i] = next + (zigzag & 1 ? -(zigzag + 1) / 2 : zigzag / 2);
        next = cid[i] + high[i] - low[i] + 1;
    }
    const encoding = new Encoding(low, high, cid);
    const bytesOf = (hex: string) => hex.match(/../g)!.map((h) => parseInt(h, 16));
    for (const space of packed.spaces?.split(' ') ?? []) {
        const [from, to] = space.split('-').map(bytesOf);
        encoding.spaces.push({ bytes: from.length, low: from, high: to });
    }
    const base = packed.use ? encodingNamed(packed.use) : null;
    if (base) encoding.use(base);
    unpacked.set(name, encoding);
    return encoding;
}
