import { Bytes, bytesLabel, field } from '../../core/bytes';
import { FieldReader, n } from '../../core/field-reader';
import { Listed } from '../../core/listed';
import { pixelBuffer } from '../../core/limits';
import type { FormatParser, IndexedImage } from '../../core/types';
import { BITFONT, bitFontKind } from './sniff';

/**
 * Westwood's 1-bit fonts, three of them. A header, then glyphs all the same
 * size: a width byte, then the rows at 1 bit per pixel (leftmost in the high
 * bit), each row the header's stride long.
 *
 * - "fonT" (TS, RA2's game.fnt): Unicode. A 28-byte header, then for each of
 *   the 65,536 code points its glyph number plus one (0: none), then the glyphs.
 * - "FoNt" (RA2's map editor fonts): a 48-byte header giving the first and
 *   last character, then a glyph for each.
 * - "tNoF" (Nox): the same, with a 36-byte header and no separate font height.
 *
 * The width only limits what's shown, so pixels past it never appear: a place
 * data could hide. The fields' terms are the names in these pages. See https://moddingwiki.shikadi.net/wiki/Westwood_BitFont_Format
 * and https://moddingwiki.shikadi.net/wiki/Westwood_Unicode_BitFont_Format.
 */

const MAX_SHOWN = 4096;
const TABLE = 28;

const codePoint = (cp: number) => `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
/** A character as it is, and its code point; just that when it can't be shown. */
const charText = (cp: number) =>
    cp === 32
        ? `Space (${codePoint(cp)})`
        : cp > 32 && cp < 0x110000 && !(cp >= 0x7f && cp < 0xa1) && !(cp >= 0xd800 && cp < 0xe000)
          ? `“${String.fromCodePoint(cp)}” (${codePoint(cp)})`
          : codePoint(cp);

const parser: FormatParser = {
    parse(data) {
        const kind = bitFontKind(data);
        if (!kind) throw new Error('This isn\'t one of Westwood\'s 1-bit fonts: no "fonT", "FoNt" or "tNoF" header whose sizes fit the file.');
        const layout = BITFONT[kind];
        const b = new Bytes(data);
        const warnings: string[] = [];
        const stride = b.u32(layout.stride);
        const lines = b.u32(layout.lines);
        const height = layout.height < 0 ? lines : b.u32(layout.height);
        const glyphSize = b.u32(layout.glyphSize);
        const unicode = kind === 'fonT';
        const [first, last] = kind === 'FoNt' ? [b.u32(40), b.u32(44)] : kind === 'tNoF' ? [b.u16(32), b.u16(34)] : [0, 0];
        const count = unicode ? b.u32(20) : last - first + 1;
        const glyphStart = layout.header;
        const glyphEnd = glyphStart + count * glyphSize;

        // The values the format always has.
        for (const [at, value, name] of layout.fixed) if (b.u32(at) !== value) warnings.push(`The header's ${name} at offset ${at} is ${b.u32(at)}, where every known font has ${value}.`);
        if (glyphSize !== 1 + stride * lines)
            warnings.push(
                `Each glyph takes ${bytesLabel(glyphSize)}, but a width byte and ${lines} rows of ${stride} make ${bytesLabel(1 + stride * lines)}: ${glyphSize - 1 - stride * lines === 1 ? 'the byte left over in each never shows' : `the ${glyphSize - 1 - stride * lines} bytes left over in each never show`}.`
            );
        if (lines > height) warnings.push(`The glyphs have ${lines} rows, more than the font's height of ${height}.`);

        // Code points with a glyph, and where it is.
        const mapped: [number, number][] = [];
        const used = new Uint8Array(count);
        let pastEnd = 0;
        if (unicode) {
            for (let cp = 0; cp < 65536; cp++) {
                const glyph = b.u16(TABLE + cp * 2);
                if (!glyph) continue;
                if (glyph > count) {
                    pastEnd++;
                    continue;
                }
                used[glyph - 1] = 1;
                mapped.push([cp, glyphStart + (glyph - 1) * glyphSize]);
            }
        } else {
            used.fill(1);
            for (let cp = first; cp <= last; cp++) mapped.push([cp, glyphStart + (cp - first) * glyphSize]);
        }
        if (pastEnd)
            warnings.push(
                `${pastEnd.toLocaleString('en-US')} character${pastEnd === 1 ? '' : 's'} in the table point${pastEnd === 1 ? 's' : ''} past the font's ${count.toLocaleString('en-US')} glyph${count === 1 ? '' : 's'}.`
            );

        // What never shows: pixels past a glyph's width (or past the stride's rows), and glyphs nothing points at.
        const has = (at: number, from: number, to: number) => {
            for (let i = from; i < to; i++) if (data[at + i]) return true;
            return false;
        };
        let hiddenPixels = 0;
        let hiddenUnused = 0;
        let unused = 0;
        const widest = stride * 8;
        let tooWide = 0;
        for (let g = 0; g < count; g++) {
            const at = glyphStart + g * glyphSize;
            const w = data[at];
            if (w > widest) tooWide++;
            if (!used[g]) {
                unused++;
                if (has(at, 1, glyphSize)) hiddenUnused++;
                continue;
            }
            let hidden = has(at, 1 + stride * lines, glyphSize);
            for (let y = 0; y < lines && !hidden; y++) {
                for (let x = Math.min(w, widest); x < widest; x++) {
                    if (data[at + 1 + y * stride + (x >> 3)] & (0x80 >> (x & 7))) {
                        hidden = true;
                        break;
                    }
                }
            }
            if (hidden) hiddenPixels++;
        }
        if (tooWide) warnings.push(`${tooWide.toLocaleString('en-US')} glyph${tooWide === 1 ? ' is' : 's are'} said to be wider than a row holds (${widest} pixels).`);
        if (hiddenPixels)
            warnings.push(
                `${hiddenPixels.toLocaleString('en-US')} glyph${hiddenPixels === 1 ? ' has' : 's have'} pixels set past ${hiddenPixels === 1 ? 'its' : 'their'} width, which never show: a place data can hide.`
            );
        if (hiddenUnused)
            warnings.push(`${hiddenUnused.toLocaleString('en-US')} glyph${hiddenUnused === 1 ? '' : 's'} that no character uses hold${hiddenUnused === 1 ? 's' : ''} pixels, which never show.`);

        const frames: IndexedImage[] = mapped.slice(0, MAX_SHOWN).map(([, at]) => {
            const w = Math.max(1, Math.min(data[at], widest));
            // The font's height, padding included; never less than the rows stored.
            const h = Math.max(height, lines);
            const pixels = pixelBuffer(w, h);
            for (let y = 0; y < lines; y++) for (let x = 0; x < w; x++) if (data[at + 1 + y * stride + (x >> 3)] & (0x80 >> (x & 7))) pixels[y * w + x] = 1;
            return { width: w, height: h, pixels };
        });
        const palette = new Uint8Array(768);
        palette.set([255, 255, 255], 3);

        const r = new FieldReader(data, 0);
        r.group(
            'Header',
            undefined,
            () => {
                const strideNote = 'How many bytes each row of a character takes.';
                const linesNote = 'How many rows are stored for each character, in pixels.';
                const sizeNote = 'How long each character is in the file: a byte for its width, then its rows.';
                const spaceNote = 'Not certain. It may be how wide a space is when the font has none.';
                r.fixed('Signature', 'Format', 4, `${unicode ? 'fonT: a Unicode font.' : kind === 'FoNt' ? 'FoNt: a font of Red Alert 2’s map editor.' : 'tNoF: a font of Nox.'}`);
                if (unicode) {
                    r.u32('Width of an East Asian space', 'IdeographWidth', { note: 'In pixels. The game uses it for that space (U+3000) in Japanese, when the font has no plain space.' });
                    r.u32('Bytes per row', 'Stride', { note: strideNote });
                    r.u32('Rows', 'Lines', { note: linesNote });
                    r.u32('Height', 'FontHeight', { note: 'A line’s height, in pixels. What’s more than the stored rows is empty space below them.' });
                    r.u32('Pictures', 'Count', { note: 'How many characters are drawn. Several characters can use one picture.' });
                    r.u32('Size of a picture', 'SymbolDataSize', { show: bytesLabel, note: sizeNote });
                } else if (kind === 'FoNt') {
                    r.u32('Width', 'FontWidth?', { note: spaceNote });
                    r.u32('Bytes per row', 'Stride', { note: strideNote });
                    r.u32('Rows', 'Lines', { note: linesNote });
                    r.u32('Height', 'FontHeight', { note: 'A line’s height, in pixels. What’s more than the stored rows is empty space below them.' });
                    r.u32('Unknown', 'Dword10', { note: 'Always 1. It may say that more header follows the first 36 bytes.' });
                    r.u32('Size of a picture', 'SymbolDataSize', { show: bytesLabel, note: sizeNote });
                    r.u32('Unknown', 'Dword1C', { note: 'Always 36, which may be where the rest of the header starts.' });
                    r.u32('Unknown', 'Dword20', { note: 'Always 48, which may be where the header ends.' });
                    r.u32('Unknown', 'Dword24', { note: 'Always 0.' });
                    r.u32('First character', 'StartSymbol', { show: charText, note: 'The characters are stored in order from this one.' });
                    r.u32('Last character', 'EndSymbol', { show: charText, note: 'The last one stored.' });
                } else {
                    r.u32('Unknown', 'Dword04', { note: 'Always 1.' });
                    r.u32('Width', 'FontWidth?', { note: spaceNote });
                    r.u32('Bytes per row', 'Stride', { note: strideNote });
                    r.u32('Rows', 'Lines', { note: `${linesNote} It’s also a line’s height.` });
                    r.u32('Unknown', 'Dword14', { note: 'Always 1.' });
                    r.u32('Size of a picture', 'SymbolDataSize', { show: bytesLabel, note: sizeNote });
                    r.u32('Unknown', 'Dword1C', { note: 'Always 0.' });
                    r.u16('First character', 'StartSymbol', { show: charText, note: 'The characters are stored in order from this one.' });
                    r.u16('Last character', 'EndSymbol', { show: charText, note: 'The last one stored.' });
                }
            },
            'The sizes every character shares.'
        );
        if (unicode) {
            // Stretches of characters whose pictures follow one another, and of ones with none.
            const map = new Listed('More of the map');
            const glyph = (cp: number) => b.u16(TABLE + cp * 2);
            for (let cp = 0; cp < 65536;) {
                const from = cp;
                const first = glyph(cp++);
                while (cp < 65536 && glyph(cp) === (first ? first + cp - from : 0)) cp++;
                const chars = cp - from === 1 ? charText(from) : `${codePoint(from)} to ${codePoint(cp - 1)}`;
                map.add(
                    field(
                        chars,
                        TABLE + from * 2,
                        (cp - from) * 2,
                        first ? (cp - from === 1 ? `Picture ${n(first)}` : `Pictures ${n(first)} to ${n(first + cp - from - 1)}`) : 'None',
                        first ? 'The pictures these characters are drawn with, one number of 2 bytes each, counting from 1.' : 'Characters the font doesn’t have: each has a 0.'
                    ),
                    () => []
                );
            }
            r.push({ ...field('Characters', TABLE, 65536 * 2, '65,536 numbers', 'Which picture each character in Unicode’s first 65,536 is drawn with.', 'UnicodeTable'), children: map.fields });
        }
        const glyphs = new Listed('More pictures');
        for (let g = 0; g < count; g++) {
            const at = glyphStart + g * glyphSize;
            glyphs.add(field(unicode ? `Picture ${n(g + 1)}` : charText(first + g), at, glyphSize, `${data[at]} × ${lines}`, 'One character’s width and pixels.'), () => {
                const e = new FieldReader(data, at);
                e.u8('Width', 'SymbolWidth', { note: 'How much of each row is shown, in pixels.' });
                e.bytes('Pixels', 'SymbolData', stride * lines, 'Row by row, one bit per pixel, the leftmost in the highest bit. A 1 is drawn.');
                e.bytes('Left over', undefined, glyphSize - 1 - stride * lines, 'More than the rows take. It never shows.');
                return e.fields;
            });
        }

        return {
            title: unicode ? 'Unicode font (TS/RA2)' : kind === 'FoNt' ? 'Font (RA2 map editor)' : 'Font (Nox)',
            summary: [
                ['Glyphs', count.toLocaleString('en-US')],
                ['Characters', `${mapped.length.toLocaleString('en-US')} ${unicode ? 'mapped' : `(${first} to ${last})`}${mapped.length > MAX_SHOWN ? `, the first ${MAX_SHOWN} shown` : ''}`],
                ['Height', `${height} pixels${height !== lines ? ` (${lines} stored)` : ''}`],
                ...(unused ? [['Unused glyphs', unused.toLocaleString('en-US')] as [string, string]] : []),
            ],
            fields: [...r.fields, { ...field('Pictures', glyphStart, glyphEnd - glyphStart, `${n(count)} of ${bytesLabel(glyphSize)}`, 'What each character looks like.'), children: glyphs.fields }],
            preview: { kind: 'images', frames, palette, transparentIndex: 0 },
            // Past the last glyph is nothing a font has; the usual checks look at it.
            end: glyphEnd,
            warnings,
        };
    },
};

export default parser;
