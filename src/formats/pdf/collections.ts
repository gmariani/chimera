import { inflate } from '../../core/inflate';

/**
 * Adobe's character collections (ISO 32000-1 section 9.7.3): Chinese, Japanese and Korean fonts number their
 * characters (CIDs) as one of these lists does, and a PDF may give the numbers and nothing else. What each is as text
 * is in the tables Adobe publishes for just that (section 9.10.2): Adobe-Japan1-UCS2 and the like.
 *
 * collections.json is those tables (https://github.com/adobe-type-tools/mapping-resources-pdf), packed by
 * scripts/cid-text.ts, which says how and what it leaves out. It's loaded only for a PDF that needs it. Adobe's notice:
 *
 *   Copyright 1990-2019 Adobe. All rights reserved.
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

/** Each loaded collection as it's packed, by its name in a font (its /Ordering); null until they're loaded. */
let packed: Record<string, string> | null = null;
let loading: Promise<void> | null = null;
const unpacked = new Map<string, string[]>();

const NAMES = new Set(['Japan1', 'GB1', 'CNS1', 'Korea1', 'KR']);

/** Whether Adobe has a table for the collection. */
export const isCollection = (registry: string, ordering: string): boolean => registry === 'Adobe' && NAMES.has(ordering);

/** Whether loading the tables has been tried. */
export const collectionsTried = (): boolean => packed !== null;

export function loadCollections(): Promise<void> {
    loading ??= import('./collections.json')
        .then((m) => {
            packed = m.default;
        })
        .catch(() => {
            // Without them (the app offline, say) the text can't be told, and the preview says so.
            packed = {};
        });
    return loading;
}

/** The text of each of a collection's CIDs ('' for none), or null when its table isn't loaded. */
export function collectionText(ordering: string): string[] | null {
    const known = unpacked.get(ordering);
    if (known) return known;
    if (!packed || !Object.hasOwn(packed, ordering)) return null;
    const data = inflate(
        Uint8Array.from(atob(packed[ordering]), (c) => c.charCodeAt(0)),
        0,
        undefined,
        { raw: true }
    );
    const out: string[] = [];
    let at = 0;
    const number = () => {
        let [v, place] = [0, 1];
        for (; data[at] > 127; place *= 128) v += (data[at++] & 127) * place;
        return v + data[at++] * place;
    };
    let point = 0;
    while (at < data.length) {
        const v = number();
        const zigzag = v >> 1;
        point += zigzag & 1 ? -((zigzag + 1) >> 1) : zigzag >> 1;
        let length = v & 1 ? number() : 1;
        let text = length ? String.fromCodePoint(point) : '';
        while (--length > 0) text += String.fromCodePoint(number());
        out.push(text);
    }
    unpacked.set(ordering, out);
    return out;
}
