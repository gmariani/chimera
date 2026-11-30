import { bytesLabel, field } from '../../core/bytes';
import type { Field, FormatParser, IndexedImage } from '../../core/types';
import { FONT_HEADER, sniffEobFont } from './sniff';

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
        const glyphs: Field[] = [];
        let covered = FONT_HEADER;
        for (const at of blocks) {
            if (at > covered) glyphs.push(field('Unused', covered, at - covered, bytesLabel(at - covered), 'No character points here.'));
            const start = Math.max(at, covered);
            const chars = owners.get(at)!;
            if (at + height > start) glyphs.push(field(chars.length === 1 ? `Character ${show(chars[0])}` : `Characters ${chars.map(show).join(', ')}`, start, at + height - start, `${height} rows`));
            covered = Math.max(covered, at + height);
        }
        if (covered < data.length) glyphs.push(field('Unused', covered, data.length - covered, bytesLabel(data.length - covered), 'No character points here.'));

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
            fields: [
                {
                    name: 'Header',
                    offset: 0,
                    length: FONT_HEADER,
                    children: [
                        field('Size', 0, 2, bytesLabel(data.length - 2), 'Of the rest of the file, after these two bytes.'),
                        {
                            name: 'Offsets',
                            offset: 2,
                            length: 256,
                            value: '128 characters',
                            note: 'Where each character’s rows start, from the start of the file.',
                            children: offsets.map((at, c) => field(`Character ${show(c)}`, 2 + c * 2, 2, at)),
                        },
                        field('Height', 0x102, 1, height, 'Every character’s, in pixels: a byte a row.'),
                        field('Width', 0x103, 1, width, 'Every character’s, in pixels: the top bits of each row, at most 8.'),
                    ],
                },
                { name: 'Characters', offset: FONT_HEADER, length: data.length - FONT_HEADER, value: `${blocks.length} blocks of ${height} rows`, children: glyphs },
            ],
            preview: { kind: 'images', frames, palette, transparentIndex: 0 },
            end: data.length,
            warnings,
        };
    },
};

export default parser;
