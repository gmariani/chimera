/**
 * Writes src/formats/pdf/encodings/*.json, the Chinese, Japanese and Korean encodings every PDF reader has to know by
 * name (ISO 32000-1 table 118): which character of Adobe's collections (CID) each code is. Adobe's own files aren't
 * committed: get https://github.com/adobe-type-tools/cmap-resources and run
 *
 *     node scripts/cjk-encodings.ts <that folder>
 *
 * There's a file for each collection, with its encodings by name. Each has the one it adds to, if any (`use`); how long
 * its codes are and which bytes they may have (`spaces`, each the lowest and highest code in hex); and `ranges` of codes
 * in a row whose CIDs are in a row too, compressed with Deflate and written in Base64: every range's first code (as the
 * distance from the last range's end), then how many codes each has past its first, then each one's first CID (as the
 * difference from the CID after the last range's, zigzag: 0, -1, 1, -2 are 0, 1, 2, 3). All are variable-length
 * numbers: 7 bits per byte, the lowest first, the top bit set when more follow.
 *
 * The CIDs for codes that stand for no character (notdef ranges, all control codes) are left out.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { ENCODING_NAMES } from '../src/formats/pdf/encoding-names.ts';
import { REPO } from '../src/testing/game-data.ts';

const folder = process.argv[2];
if (!folder) throw new Error('Give the folder Adobe’s cmap-resources is in.');
const FOLDERS: Record<string, string> = { Japan1: 'Adobe-Japan1-7', GB1: 'Adobe-GB1-6', CNS1: 'Adobe-CNS1-7', Korea1: 'Adobe-Korea1-2' };

const hex = (s: string) => parseInt(s, 16);

function pack(name: string, text: string) {
    const sections = (kind: string) => [...text.matchAll(new RegExp(`begin${kind}\\s([\\s\\S]*?)end${kind}`, 'g'))].map((m) => m[1]).join('\n');
    const ranges = [
        ...[...sections('cidrange').matchAll(/<([\da-f]+)>\s*<([\da-f]+)>\s*(\d+)/gi)].map((m) => [hex(m[1]), hex(m[2]), Number(m[3])]),
        ...[...sections('cidchar').matchAll(/<([\da-f]+)>\s*(\d+)/gi)].map((m) => [hex(m[1]), hex(m[1]), Number(m[2])]),
    ].sort((a, b) => a[0] - b[0]);
    const out: number[] = [];
    const number = (v: number) => {
        for (; v > 127; v = Math.floor(v / 128)) out.push((v & 127) | 128);
        out.push(v);
    };
    let end = -1;
    for (const [low, high] of ranges) {
        if (low <= end || high < low) throw new Error(`${name}: its ranges overlap at ${low.toString(16)}`);
        number(low - end - 1);
        end = high;
    }
    for (const [low, high] of ranges) number(high - low);
    let next = 0;
    for (const [low, high, cid] of ranges) {
        const d = cid - next;
        number(d < 0 ? -2 * d - 1 : 2 * d);
        next = cid + high - low + 1;
    }
    const use = /\/(\S+)\s+usecmap/.exec(text)?.[1];
    const spaces = [...sections('codespacerange').matchAll(/<([\da-f]+)>\s*<([\da-f]+)>/gi)].map((m) => `${m[1]}-${m[2]}`.toLowerCase()).join(' ');
    return { ...(use ? { use } : {}), ...(spaces ? { spaces } : {}), ranges: deflateRawSync(Uint8Array.from(out), { level: 9 }).toString('base64') };
}

const to = join(REPO, 'src/formats/pdf/encodings');
mkdirSync(to, { recursive: true });
for (const [collection, from] of Object.entries(FOLDERS)) {
    const names = Object.keys(ENCODING_NAMES).filter((n) => ENCODING_NAMES[n].collection === collection);
    const packed = Object.fromEntries(names.map((n) => [n, pack(n, readFileSync(join(folder, from, 'CMap', n), 'latin1'))]));
    for (const { use } of Object.values(packed)) if (use && !packed[use]) throw new Error(`${use} isn’t among them`);
    const text = `${JSON.stringify(packed, null, 4)}\n`;
    writeFileSync(join(to, `${collection}.json`), text);
    console.log(`${collection}: ${names.length} encodings, ${text.length} bytes`);
}
