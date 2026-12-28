import { bytesLabel } from '../../core/bytes';
import { FieldReader, plural } from '../../core/field-reader';
import type { FormatParser, IndexedImage } from '../../core/types';
import { sniffEobFont } from './sniff';

/**
 * Westwood's second kind of font (Font v2), as Eye of the Beholder (FONT6.FNT, FONT8.FNT), its sequel and BattleTech: The
 * Crescent Hawk's Revenge use it. Every character is the same size, a bit a pixel, a byte a row (the leftmost pixel in the
 * top bit), so at most 8 wide. The header is the size of the rest of the file, an offset for each of 128 characters, the
 * height and the width; then the characters' rows. Characters that look alike may share their rows.
 * See https://moddingwiki.shikadi.net/wiki/Westwood_Font_Format_v2.
 */

const parser: FormatParser = {
    parse(data) {
        if (!sniffEobFont(data))
            throw new Error('This isn’t a Westwood font (v2): its first two bytes have to be the size of the rest, and its 128 offsets, height and width (at most 8) have to fit the file.');
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const [height, width] = [data[0x102], data[0x103]];
        const offsets = Array.from({ length: 128 }, (_, c) => view.getUint16(2 + c * 2, true));
        const warnings: string[] = [];

        // The characters' rows, each block once: shared blocks are drawn for every character that points at them.
        const owners = new Map<number, number[]>();
        offsets.forEach((at, c) => owners.set(at, [...(owners.get(at) ?? []), c]));
        const blocks = [...owners.keys()].sort((a, b) => a - b);
        const overlapping = blocks.filter((at, i) => i + 1 < blocks.length && blocks[i + 1] < at + height).length;
        if (overlapping)
            warnings.push(
                `${overlapping} character${overlapping === 1 ? '’s rows run' : 's’ rows run'} into the next one’s: two characters share part of their rows, which the game’s own fonts never do.`
            );
        // Rows a character uses past its width: the game draws only `width` of the 8 bits.
        const mask = 0xff >> width;
        const wide = offsets.filter((at) => data.subarray(at, at + height).some((row) => row & mask)).length;
        if (wide) warnings.push(`${wide} character${wide === 1 ? ' has' : 's have'} pixels past the font’s width (${width}), which the game never draws.`);

        const show = (c: number) => (c >= 0x20 && c < 0x7f ? `“${String.fromCharCode(c)}”` : `0x${c.toString(16).padStart(2, '0')}`);
        const unused = 'No character points at these bytes, so nothing here is drawn.';
        const r = new FieldReader(data, 0);
        r.u16('Size', 'Size', { show: bytesLabel, note: 'The size of the rest of the file, after these 2 bytes.' });
        r.group(
            'Where the characters start',
            'Offsets',
            () => {
                offsets.forEach((_, c) =>
                    r.u16(`Character ${show(c)}`, `Offsets[${c}]`, {
                        note: 'Where this character’s rows start, in bytes from the start of the file. Characters that look the same can share their rows.',
                    })
                );
                return '128 characters';
            },
            'A place in the file for each of 128 character codes, in order from 0: the letter A is 65.'
        );
        const pixels = (v: number) => plural(v, 'pixel');
        r.u8('Height', 'Height', { show: pixels, note: 'How tall every character is. Each row takes a byte, so it’s also how many bytes a character takes.' });
        r.u8('Width', 'Width', { show: pixels, note: 'How wide every character is, at most 8: a row has a byte, with a bit for each pixel.' });
        r.group(
            'Characters',
            undefined,
            () => {
                for (const at of blocks) {
                    if (at > r.at) r.bytes('Unused', undefined, at - r.at, unused);
                    const chars = owners.get(at)!;
                    if (at + height > r.at)
                        r.group(
                            chars.length === 1 ? `Character ${show(chars[0])}` : `Characters ${chars.map(show).join(', ')}`,
                            undefined,
                            () => {
                                const rows = at + height - r.at;
                                while (r.at < at + height)
                                    r.u8(`Row ${r.at - at + 1}`, undefined, {
                                        show: (v) => Array.from({ length: width }, (_, x) => ((v >> (7 - x)) & 1 ? '█' : '·')).join(''),
                                        note: 'One row of the character, a bit for each pixel. The highest bit is the leftmost pixel, and 1 is drawn.',
                                    });
                                return plural(rows, 'row');
                            },
                            chars.length === 1 ? 'The character’s rows, from the top.' : 'Rows that all of these characters share, from the top.'
                        );
                }
                if (r.at < data.length) r.bytes('Unused', undefined, data.length - r.at, unused);
                return `${blocks.length} different`;
            },
            'The pixels of every character, as rows of 8 bits.'
        );

        const frames: IndexedImage[] = offsets.map((at) => {
            const pixels = new Uint8Array(width * height);
            for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) pixels[y * width + x] = (data[at + y] >> (7 - x)) & 1;
            return { width, height, pixels };
        });
        const palette = new Uint8Array(768);
        palette.set([255, 255, 255], 3);
        const shared = 128 - blocks.length;

        return {
            title: 'Font (Westwood v2: Eye of the Beholder)',
            summary: [
                ['Characters', '128'],
                ['Size', `${width} × ${height}`],
                ...(shared ? ([['Shared', `${shared} character${shared === 1 ? '' : 's'} use another’s rows`]] as [string, string][]) : []),
            ],
            fields: r.fields,
            preview: { kind: 'images', frames, palette, transparentIndex: 0 },
            end: data.length,
            warnings,
        };
    },
};

export default parser;
