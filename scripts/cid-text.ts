/**
 * Writes src/formats/pdf/collections.json, what each character of Adobe's Chinese, Japanese and Korean character
 * collections is as text, for PDFs whose fonts give only the characters' numbers in one (CIDs). Adobe's own tables
 * aren't committed: get https://github.com/adobe-type-tools/mapping-resources-pdf and run
 *
 *     node scripts/cid-text.ts <that folder>/pdf2unicode
 *
 * Each collection is the text of CID 0, 1, 2 and on, as variable-length numbers (7 bits per byte, the lowest first, the
 * top bit set when more follow), compressed with Deflate and written in Base64. A CID takes one number: twice the
 * difference between its character's code point and the one before (zigzag: 0, -1, 1, -2 are 0, 1, 2, 3). When it's odd
 * (one more), another number follows: how many code points the text has, none or several, then those after the first.
 *
 * Left out: U+0000 and U+FFFD, which Adobe's tables have for "none"; private use characters, which mean nothing outside
 * one font; and the variation selectors after a character, which only say which of its forms it is.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { REPO } from '../src/testing/game-data.ts';

const folder = process.argv[2];
if (!folder) throw new Error('Give the folder Adobe’s pdf2unicode tables are in.');

const utf16 = (hex: string) => String.fromCharCode(...hex.match(/.{4}/g)!.map((h) => parseInt(h, 16)));

/** The CMap's text for each CID. */
function read(text: string): string[] {
    const out: string[] = [];
    for (const [, kind, body] of text.matchAll(/beginbf(char|range)([\s\S]*?)endbf/g)) {
        const codes = [...body.matchAll(/<([\da-f\s]+)>/gi)].map((m) => m[1].replace(/\s/g, ''));
        const step = kind === 'char' ? 2 : 3;
        for (let i = 0; i < codes.length; i += step) {
            const [low, high, to] = [parseInt(codes[i], 16), parseInt(codes[i + step - 2], 16), utf16(codes[i + step - 1])];
            // A range's last code unit counts up.
            for (let cid = low; cid <= high; cid++) out[cid] = to.slice(0, -1) + String.fromCharCode(to.charCodeAt(to.length - 1) + cid - low);
        }
    }
    return Array.from(out, (t) => ((t ?? '').match(/[\0\ufffd\ue000-\uf8ff]/) ? '' : (t ?? '').replace(/(?!^)[\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/gu, '')));
}

function pack(texts: string[]): string {
    const out: number[] = [];
    const number = (v: number) => {
        for (; v > 127; v = Math.floor(v / 128)) out.push((v & 127) | 128);
        out.push(v);
    };
    let last = 0;
    for (const t of texts) {
        const points = Array.from(t, (c) => c.codePointAt(0)!);
        const d = points.length ? points[0] - last : 0;
        number((d < 0 ? -2 * d - 1 : 2 * d) * 2 + (points.length === 1 ? 0 : 1));
        if (points.length !== 1) {
            number(points.length);
            points.slice(1).forEach(number);
        }
        last += d;
    }
    return deflateRawSync(Uint8Array.from(out), { level: 9 }).toString('base64');
}

const collections: Record<string, string> = {};
for (const name of ['Japan1', 'GB1', 'CNS1', 'Korea1', 'KR']) {
    const texts = read(readFileSync(join(folder, `Adobe-${name}-UCS2`), 'utf8'));
    collections[name] = pack(texts);
    console.log(`${name}: ${texts.length} CIDs, ${texts.filter((t) => !t).length} with no text, ${collections[name].length} bytes`);
}
const out = join(REPO, 'src/formats/pdf/collections.json');
writeFileSync(out, `${JSON.stringify(collections, null, 4)}\n`);
console.log(out);
