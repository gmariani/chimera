import { Bytes, bytesLabel, field } from '../../core/bytes';
import { type Budget, h, n, notBrokenDown, plural, quoted, textOf } from '../../core/field-reader';
import type { Field } from '../../core/types';
import { unpackHelp } from './lz77';
import { finishOrigins, type Origins, placeField } from '../../core/placing';
import { HelpReader } from './values';

/**
 * The phrases a help file's topic text is shortened with. Windows 3.x's |Phrases: how many, 0x0100, (after Windows
 * 3.0) their size unpacked, where each starts, then the phrases, LZ77-packed after Windows 3.0. Windows 95's Hall
 * compression: |PhrIndex (a header, then each phrase's length, bit-packed) and |PhrImage (the phrases, LZ77-packed
 * unless its sizes agree). As helpdeco's helpfile.txt describes them; helpdeco's source (GPL 2 or later) settled the
 * two-byte Hall codes (128 + the code ÷ 4 × 256 + the next byte).
 */

export interface Phrases {
    list: Uint8Array[];
    hall: boolean;
    fields: Field[];
    /** Hall compression's |PhrImage, which has the phrases themselves. */
    imageFields?: Field[];
    problems: string[];
}

/** The most phrases a table may hold: a code reaches 16,511 at most. */
const MOST = 16512;

/** How a topic's text writes a phrase, by its number: Windows 3.x's two bytes, or Hall's one or two. */
const codeOf = (i: number, hall: boolean): string => {
    const two = (a: number, b: number) => `${h(a, 2)} ${h(b, 2)}`;
    if (hall) return i < 128 ? h(i * 2, 2) : two(((i - 128) >> 8) * 4 + 1, (i - 128) & 0xff);
    return `${two((i >> 7) + 1, (i * 2) & 0xff)}, or ${two((i >> 7) + 1, ((i * 2) & 0xff) + 1)} with a space after it`;
};

/** The phrases as fields, placed on the bytes they were unpacked from. */
function phraseFields(list: Uint8Array[], text: Uint8Array, starts: number[], hall: boolean, at: number, size: number, origins: Origins | undefined, budget: Budget): Field[] {
    const out: Field[] = [];
    let covered = 0;
    let shown = 0;
    for (; shown < list.length && budget.open; shown++) {
        const from = starts[shown];
        // Phrases out of order, or outside the text, are said by a warning.
        if (from < covered || from + list[shown].length > text.length) break;
        const words = textOf(list[shown]);
        const f = placeField(
            { ...field(`Phrase ${n(shown)}`, from, list[shown].length, quoted(words), undefined, `Phrase[${shown}]`, words), facts: [['Written in topics as', codeOf(shown, hall)]] },
            { to: at, from: 0, size: text.length, origins }
        );
        covered = from + list[shown].length;
        if (!f) continue;
        out.push(f);
        budget.take(f);
    }
    const last = out.at(-1);
    const done = last ? last.offset + last.length : at;
    if (shown < list.length && done < at + size) out.push(notBrokenDown(done, at + size - done, plural(list.length - shown, 'more phrase')));
    else if (done < at + size) out.push(field('Unused', done, at + size - done, bytesLabel(at + size - done), 'After the last phrase.'));
    return out;
}

const LZ77 =
    'LZ77: a flag byte, then a code for each of its bits, from the lowest: 0 for a byte as it is, 1 for two bytes that say to copy 3 to 18 bytes from up to 4,096 back. Each phrase is marked where its codes are.';

/** |Phrases at `at` to `end`; `packed` after Windows 3.0. */
export function readPhrases(data: Uint8Array, at: number, end: number, packed: boolean, budget: Budget): Phrases {
    const b = new Bytes(data);
    const problems: string[] = [];
    const r = new HelpReader(data, at);
    // MediaView's put 0x0800 and 30 more bytes first.
    const mvb = b.u16(at) === 0x0800 && b.u16(at + 4) === 0x0100;
    if (mvb) r.u16('Layout', 'EightHundred', { hex: true, note: 'MediaView’s layout, with 30 more bytes in its header.' });
    const count = Math.min(r.u16('Phrases', 'NumPhrases', { note: 'How many phrases it holds.' }), MOST);
    r.u16('Always 0x0100', 'OneHundred', { hex: true, note: 'The same in every help file; what it says isn’t known.' });
    const size = packed ? r.u32('Size unpacked', 'DecompressedSize', { show: bytesLabel, note: 'How big the phrases are once unpacked.' }) : 0;
    if (mvb) r.bytes('Unused', 'unused', 30);
    const offsetsAt = r.at;
    const textAt = offsetsAt + (count + 1) * 2;
    const fields = r.fields;
    if (textAt > end) {
        if (offsetsAt < end) fields.push(field('Where each starts', offsetsAt, end - offsetsAt, bytesLabel(end - offsetsAt), undefined, 'PhraseOffset'));
        return { list: [], hall: false, fields, problems: ['Its phrase table runs past the end of its file.'] };
    }
    const unpacked = packed ? unpackHelp(data.subarray(textAt, end), Math.min(size, 1 << 24), true) : { data: data.subarray(textAt, end), origins: undefined };
    const text = unpacked.data;
    if (packed && text.length !== size) problems.push(`Its phrases unpack to ${bytesLabel(text.length)}, not the ${bytesLabel(size)} it says.`);
    // The offsets count from where they start, the first pointing just past them.
    const first = b.u16(offsetsAt);
    const list: Uint8Array[] = [];
    const starts: number[] = [];
    let bad = 0;
    for (let i = 0; i < count; i++) {
        const from = b.u16(offsetsAt + i * 2) - first;
        const to = b.u16(offsetsAt + i * 2 + 2) - first;
        if (from < 0 || to < from || to > text.length) bad++;
        starts.push(Math.max(0, from));
        list.push(text.subarray(Math.max(0, from), Math.max(from, Math.min(to, text.length))));
    }
    if (bad) problems.push(`${bad} of its phrases ${bad === 1 ? 'is' : 'are'} said to be outside the phrase text.`);
    r.group(
        'Where each starts',
        'PhraseOffset[]',
        () => {
            let i = 0;
            for (; i <= count && budget.open; i++, budget.left--) r.u16(i === count ? 'End of the last phrase' : `Phrase ${n(i)} at`, `PhraseOffset[${i}]`);
            if (i <= count) r.push(notBrokenDown(r.at, textAt - r.at, plural(count + 1 - i, 'more place')));
            r.at = textAt;
            return plural(count + 1, 'place');
        },
        'Where each phrase starts in the unpacked text, counting from the start of this list; one more says where the last ends. A phrase ends where the next begins.'
    );
    if (textAt < end)
        fields.push({
            ...field(
                'The phrases',
                textAt,
                end - textAt,
                packed ? `${bytesLabel(end - textAt)}, unpacking to ${bytesLabel(text.length)}` : bytesLabel(text.length),
                `Words and pieces of text the topics use often. A topic has a two-byte code in place of each.${packed ? ` Packed with ${LZ77}` : ''}`,
                'Phrase[]'
            ),
            children: phraseFields(list, text, starts, false, textAt, end - textAt, unpacked.origins, budget),
        });
    return { list, hall: false, fields, problems };
}

/** Hall compression's |PhrIndex at `at` and |PhrImage at `image`. */
export function readHallPhrases(data: Uint8Array, at: number, end: number, image: number, imageEnd: number, budget: Budget): Phrases {
    const b = new Bytes(data);
    const problems: string[] = [];
    const count = Math.min(b.u32(at + 4), MOST);
    const imageSize = b.u32(at + 12);
    const imagePacked = b.u32(at + 16);
    const bitCount = b.u16(at + 24) & 15;
    const r = new HelpReader(data, at);
    r.u32('Signature', 'Magic', { hex: true, note: 'Usually 1.' });
    r.u32('Phrases', 'NEntries', { note: 'How many phrases there are.' });
    r.u32('Size of this file', 'CompressedSize', { show: bytesLabel, note: 'How big this file, |PhrIndex, is.' });
    r.u32('Phrases’ size', 'PhrImageSize', { show: bytesLabel, note: 'How big the phrases in |PhrImage are, unpacked.' });
    r.u32('Phrases’ size packed', 'PhrImageCompressedSize', { show: bytesLabel, note: 'How big |PhrImage is. When it’s the same as the size unpacked, the phrases aren’t packed.' });
    r.u32('Zero', 'Always0', { note: 'Always 0.' });
    const bitsAt = r.at;
    r.push({
        ...field('Bits', bitsAt, 2, `${bitCount} low bits to a length`, undefined, 'BitCount, UnknownBits', h(b.u16(bitsAt), 4)),
        children: [
            field(
                'Low bits',
                bitsAt,
                2,
                bitCount,
                `How many bits of each phrase’s length, less 1, are written as they are. What’s left is written before them, as that many 1s and a 0.`,
                'BitCount',
                bitCount
            ),
            field('Not known', bitsAt, 2, h(b.u16(bitsAt) >> 4, 3), 'The other 12 bits: what they say isn’t known.', 'UnknownBits', b.u16(bitsAt) >> 4),
        ],
    });
    r.at += 2;
    r.u16('Not known', 'Always4A00', { hex: true, note: '0x4A00 in most help files.' });
    const fields = r.fields;
    // Each phrase's length, its bits taken from the lowest of each 32-bit word on.
    let bit = 0;
    const bits = at + 28;
    const get = () => {
        const p = bits + (bit >> 5) * 4;
        const v = p + 4 <= end ? (b.u32(p) >>> (bit & 31)) & 1 : 0;
        bit++;
        return v;
    };
    const starts = [0];
    /** The word each phrase's length starts in. */
    const words: number[] = [];
    for (let i = 0; i < count && bits + (bit >> 5) * 4 < end; i++) {
        words.push(bit >> 5);
        let size = 1;
        while (get() && size < 1 << 16) size += 1 << bitCount;
        // The first of these bits is always there, even when the count says 0.
        for (let k = 0; k < Math.max(1, bitCount); k++) if (get()) size += 1 << k;
        starts.push(starts[i] + size);
    }
    if (starts.length - 1 < count) problems.push(`Its phrase lengths run out after ${starts.length - 1} of the ${count} phrases.`);
    const flagsAt = Math.min(end, bits + Math.ceil(bit / 32) * 4);
    if (flagsAt > bits) {
        const children: Field[] = [];
        for (let i = 0; i < words.length;) {
            let next = i;
            while (next < words.length && words[next] === words[i]) next++;
            const from = bits + words[i] * 4;
            const to = next < words.length ? bits + words[next] * 4 : flagsAt;
            if (!budget.open) {
                children.push(notBrokenDown(from, flagsAt - from, `the lengths of ${plural(words.length - i, 'more phrase')}`));
                break;
            }
            const lengths = Array.from({ length: next - i }, (_, k) => starts[i + k + 1] - starts[i + k]);
            children.push(
                field(
                    next - i === 1 ? `Phrase ${n(i)}` : `Phrases ${n(i)} to ${n(next - 1)}`,
                    from,
                    to - from,
                    `${lengths.join(', ')} byte${lengths.length === 1 && lengths[0] === 1 ? '' : 's'}`,
                    'The lengths that start in these four bytes, read as one 32-bit number from its lowest bit up. The last can end in the bytes after.'
                )
            );
            budget.left--;
            i = next;
        }
        fields.push({
            ...field(
                'Lengths',
                bits,
                flagsAt - bits,
                plural(words.length, 'phrase'),
                `Each phrase’s length in bytes, written in bits: a 1 for each ${1 << bitCount} in the length less 1, a 0, then what’s left in ${Math.max(1, bitCount)} ${bitCount > 1 ? 'bits, the lowest first' : 'bit'}.`
            ),
            children,
        });
    }
    if (flagsAt < end)
        fields.push(field('Flags', flagsAt, end - flagsAt, bytesLabel(end - flagsAt), 'A bit for each phrase. helpfile.txt’s author took them to be for full-text search, to leave some phrases out.'));
    const raw = data.subarray(image, imageEnd);
    const packed = imagePacked !== imageSize;
    const unpacked = packed ? unpackHelp(raw, Math.min(imageSize, 1 << 24), true) : { data: raw, origins: undefined };
    const text = unpacked.data;
    if (text.length < imageSize) problems.push(`Its phrases unpack to ${bytesLabel(text.length)}, not the ${bytesLabel(imageSize)} its index says.`);
    const list = starts.slice(0, -1).map((s, i) => text.subarray(Math.min(s, text.length), Math.min(starts[i + 1], text.length)));
    const imageFields =
        imageEnd > image
            ? [
                  {
                      ...field(
                          'The phrases',
                          image,
                          imageEnd - image,
                          packed ? `${bytesLabel(raw.length)}, unpacking to ${bytesLabel(text.length)}` : bytesLabel(raw.length),
                          `Words and pieces of text the topics use often, one after another with nothing between them: |PhrIndex has their lengths. A topic has a one- or two-byte code in place of each.${packed ? ` Packed with ${LZ77}` : ''}`,
                          'Phrase[]'
                      ),
                      children: phraseFields(list, text, starts, true, image, imageEnd - image, unpacked.origins, budget),
                  },
              ]
            : [];
    return { list, hall: true, fields, imageFields, problems };
}

/** Topic text with its phrases put back; with `trace`, where each byte came from as well. */
export function expandPhrases(input: Uint8Array, phrases: Phrases | null, missing: { count: number }, trace?: { origins?: Origins }): Uint8Array {
    if (!phrases) return input;
    const out: number[] = [];
    /** Where in the text each code begins, and the code. */
    const codes: number[] = [];
    const put = (n: number, space = false) => {
        const phrase = phrases.list[n];
        if (!phrase) missing.count++;
        else for (const v of phrase) out.push(v);
        if (space) out.push(0x20);
    };
    for (let i = 0; i < input.length; i++) {
        const c = input[i];
        if (trace) codes.push(out.length, i);
        if (!phrases.hall) {
            // 1 to 15 and the next byte: a phrase, and a space after it when the number is odd.
            if (c === 0 || c > 15 || i + 1 >= input.length) out.push(c);
            else {
                const n = c * 256 - 256 + input[++i];
                put(n >> 1, !!(n & 1));
            }
        } else if (!(c & 1)) put(c >> 1);
        else if ((c & 3) === 1) put(128 + (c >> 2) * 256 + (input[++i] ?? 0));
        else if ((c & 7) === 3) for (let k = (c >> 3) + 1; k > 0 && i + 1 < input.length; k--) out.push(input[++i]);
        else if ((c & 15) === 7) for (let k = (c >> 4) + 1; k > 0; k--) out.push(0x20);
        else for (let k = (c >> 4) + 1; k > 0; k--) out.push(0);
    }
    if (trace) {
        const origins = new Int32Array(out.length + 1).fill(-1);
        // A code that writes nothing (a phrase it doesn't have) goes with the one after it.
        for (let k = codes.length - 2; k >= 0; k -= 2) origins[codes[k]] = codes[k + 1];
        trace.origins = finishOrigins(origins, out.length, input.length);
    }
    return Uint8Array.from(out);
}
