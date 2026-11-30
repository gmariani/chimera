import { bytesLabel, field } from '../../core/bytes';
import type { FormatParser } from '../../core/types';
import { expandPalette } from './vga';

/**
 * Westwood's palettes (.pal), from Tiberian Dawn to Red Alert 2: 256 colors,
 * each three bytes of red, green and blue from 0 to 63, as VGA's DAC takes
 * them (6 bits a channel), as ModEnc's page describes them:
 * https://modenc.renegadeprojects.com/PAL
 *
 * Eye of the Beholder's level palettes (BRICK.PAL and the rest) store each value with its bit 5 copied into the top two
 * bits, as if it were a signed 6-bit number: 42 (0x2A) is stored as 0xEA, 63 as 0xFF. The VGA keeps only the low 6
 * bits, so they show as they should; the ModdingWiki's palette page has the game's PC version shift them out
 * (https://moddingwiki.shikadi.net/wiki/Eye_of_the_Beholder_Palette_Format). Every value of these files is so.
 */

/** Whether every value over 63 is a 6-bit one with its bit 5 copied up, as Eye of the Beholder's level palettes are. */
const extended = (values: Uint8Array) => values.every((v) => v < 64 || (v & 0xe0) === 0xe0);

const parser: FormatParser = {
    parse(data) {
        // 256 colors, 3 bytes each, 0 to 63 (VGA's 6 bits).
        if (data.length < 768) throw new Error(`A palette is 768 bytes; this is ${bytesLabel(data.length)}.`);
        let over = 0;
        for (let i = 0; i < 768; i++) if (data[i] > 63) over++;
        if (over && data.length !== 768)
            throw new Error(`This isn't a palette: a palette is 768 bytes of values up to 63, and this is ${bytesLabel(data.length)} with ${over} of its first 768 over 63.`);
        const warnings: string[] = [];
        const signed = over > 0 && extended(data.subarray(0, 768));
        if (over && !signed) warnings.push(`${over} of the 768 values are over 63, more than VGA's 6 bits can hold; the colors shown are likely wrong.`);
        if (data.length > 768) warnings.push(`A palette is 768 bytes, but this file is ${bytesLabel(data.length)}; the rest isn't part of it.`);
        const colors = expandPalette(data.subarray(0, 768));
        return {
            title: 'Palette',
            summary: [
                ['Colors', '256'],
                ['Depth', '6 bits per channel (VGA)'],
                ...(signed ? ([['Stored', 'with bit 5 copied to the top two bits, as in Eye of the Beholder: the VGA leaves them out']] as [string, string][]) : []),
            ],
            fields: [
                ...Array.from({ length: 256 }, (_, i) => {
                    const [r, g, b] = data.subarray(i * 3, i * 3 + 3);
                    return field(
                        `Color ${i}`,
                        i * 3,
                        3,
                        signed ? `${r & 63}, ${g & 63}, ${b & 63}` : `${r}, ${g}, ${b}`,
                        `#${[colors[i * 3], colors[i * 3 + 1], colors[i * 3 + 2]].map((v) => v.toString(16).padStart(2, '0')).join('')} on screen`
                    );
                }),
                ...(data.length > 768 ? [field('Rest of the file', 768, data.length - 768, bytesLabel(data.length - 768), 'Not part of a palette.')] : []),
            ],
            preview: { kind: 'palette', colors },
            warnings,
        };
    },
};

export default parser;
