import { Bytes, bytesLabel, field } from '../../core/bytes';
import { FieldReader } from '../../core/field-reader';
import type { FormatParser } from '../../core/types';
import { type DecodeInfo, westwoodLzw, westwoodRle } from './compression';
import { stepBudget, stepFields } from '../../core/steps';
import { rleSteps, westwoodLzwSteps } from './steps';
import { CMP_TYPES } from './sniff';
import { egaPalette } from './vga';

/**
 * The CMP pictures that came before CPS (A Nightmare on Elm Street,
 * DragonStrike): always 320 × 200, never a palette. A file size, a type byte
 * that gives the depth and compression, the decoded size for the LZW types,
 * then the picture. 4-bit pictures pack two pixels per byte (the left one in the
 * high half, as the EGA's packed modes do); type 2 stores them a column of
 * bytes at a time, top to bottom, which is turned back into rows here.
 * (Lands of Lore's .cmp sprites are something else: CPS-style packed files.)
 * See https://moddingwiki.shikadi.net/wiki/Westwood_CMP_Format.
 */

const WIDTH = 320;
const HEIGHT = 200;

const METHOD = { rle: 'RLE', lzw12: 'LZW, 12-bit', lzw14: 'LZW, 14-bit' } as const;

const TYPES: Record<number, string> = {
    1: '16 colors, RLE across each row',
    2: '16 colors, RLE down each column',
    3: '256 colors, 12-bit LZW',
    4: '256 colors, RLE',
    5: 'Not known to be used; read as 256 colors, RLE',
    6: '256 colors, 14-bit LZW',
};

const parser: FormatParser = {
    parse(data) {
        if (data.length < 4) throw new Error(`A CMP header is at least 3 bytes, then the picture; this is ${bytesLabel(data.length)}.`);
        const b = new Bytes(data);
        const fileSize = b.u16(0);
        const typeByte = data[2];
        const warnings: string[] = [];
        // DragonStrike loads any type it doesn't know as type 4; 5 is the only gap in the list, and the only one taken that way here.
        let type = CMP_TYPES[typeByte];
        if (!type && typeByte === 5) {
            type = CMP_TYPES[4];
            warnings.push("Type 5 isn't known to be used; DragonStrike reads any type it doesn't know as type 4 (8-bit RLE), so it's read that way here.");
        }
        if (!type) throw new Error(`Type ${typeByte} isn't one CMP pictures use (1 to 4, and 6, are).`);
        if (data.length < type.header + 1) throw new Error('The file ends inside its header.');

        const okSize = fileSize + 2 === data.length || (typeByte === 4 && fileSize + 3 === data.length);
        if (!okSize) warnings.push(`The header says the file is ${bytesLabel(fileSize + 2)}, but it's ${bytesLabel(data.length)}.`);
        const stated = type.header === 5 ? b.u16(3) : null;
        if (stated !== null && stated !== 64000) warnings.push(`The decoded size is ${bytesLabel(stated)}; CMP pictures are always 64,000 bytes. 64,000 are read.`);

        // A byte per pixel, or two pixels per byte.
        const size = type.bits === 8 ? WIDTH * HEIGHT : (WIDTH * HEIGHT) / 2;
        const decoded = new Uint8Array(size);
        const info: DecodeInfo = { read: data.length, ended: true, badRefs: 0 };
        const written =
            type.method === 'rle' ? westwoodRle(data, decoded, type.littleEndian === true, type.header, info) : westwoodLzw(data, decoded, type.method === 'lzw12' ? 12 : 14, type.header, info);
        const method = METHOD[type.method];
        if (written < size) warnings.push(`The picture data decodes to ${bytesLabel(written)}, short of the ${bytesLabel(size)} a ${type.bits}-bit 320 × 200 picture takes; the rest is left black.`);
        if (info.badRefs)
            warnings.push(
                `The ${method} data copies from outside what it's decoded so far ${info.badRefs.toLocaleString('en-US')} time${info.badRefs === 1 ? '' : 's'}: it's damaged, or made to trip up a decoder.`
            );
        if (type.method !== 'rle' && !info.ended)
            warnings.push(written >= size ? `The ${method} data goes on past the end of the picture without its end marker.` : `The ${method} data has no end marker.`);
        // LZW pads to whole bytes with zeros, up to two of them; type 4's size leaves out one more byte.
        let end = info.read;
        if (type.method !== 'rle') while (end < data.length && end < info.read + 2 && data[end] === 0) end++;
        if (typeByte === 4 && end === data.length - 1 && fileSize + 3 === data.length) end++;

        // Back to rows, a byte per pixel.
        const pixels = new Uint8Array(WIDTH * HEIGHT);
        if (type.bits === 8) pixels.set(decoded);
        else {
            const across = WIDTH / 2;
            for (let k = 0; k < size; k++) {
                // Type 2 went down each column of bytes (two pixels wide) before the next.
                const at = type.down ? (k % HEIGHT) * across + Math.floor(k / HEIGHT) : k;
                pixels[at * 2] = decoded[k] >> 4;
                pixels[at * 2 + 1] = decoded[k] & 15;
            }
        }

        const r = new FieldReader(data, 0);
        r.group(
            'Header',
            undefined,
            () => {
                r.u16('Size', 'FileSize', {
                    show: bytesLabel,
                    note: `How long the file is, not counting these 2 bytes.${typeByte === 4 ? ' For this kind of picture it’s often one byte less again.' : ''}`,
                });
                r.pick('Kind of picture', 'Type', 1, TYPES, 'How many colors the picture has, and how its pixels are packed.');
                if (stated !== null) r.u16('Unpacked size', undefined, { show: bytesLabel, note: 'How long the pixels are once unpacked. Always 64,000: a byte for each of 320 × 200.' });
            },
            'What the picture is. Its size isn’t stored, being always 320 × 200.'
        );

        return {
            title: 'Picture (CMP)',
            summary: [
                ['Size', '320 × 200'],
                ['Colors', type.bits === 4 ? '16 (EGA)' : '256 (the game palette)'],
                ['Compression', `${method}${type.down ? ', down each column' : ''}`],
            ],
            fields: [
                ...r.fields,
                {
                    ...field(
                        'Pixels',
                        type.header,
                        end - type.header,
                        bytesLabel(end - type.header),
                        `The picture, packed with ${type.method === 'rle' ? 'runs of one value (RLE)' : `LZW, in codes of up to ${type.method === 'lzw12' ? 12 : 14} bits`}. Unpacked, it’s ${bytesLabel(written)}: ${type.bits === 8 ? 'a byte per pixel' : 'two pixels per byte, the left one in the high half'}${type.down ? ', down each column in turn' : ''}.`
                    ),
                    children: stepFields(
                        data,
                        type.header,
                        end,
                        size,
                        stepBudget(),
                        (s) => (type.method === 'rle' ? rleSteps(s, type.littleEndian === true) : westwoodLzwSteps(s, type.method === 'lzw12' ? 12 : 14)),
                        Infinity
                    ),
                },
            ],
            preview: { kind: 'images', frames: [{ width: WIDTH, height: HEIGHT, pixels }], palette: type.bits === 4 ? egaPalette() : undefined },
            end,
            warnings,
        };
    },
};

export default parser;
