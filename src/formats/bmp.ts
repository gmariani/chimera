import { Bytes, bytesLabel, field } from '../core/bytes';
import type { Field, FormatParser } from '../core/types';
import { stepBudget, stepFields } from '../core/steps';
import { bitmapRleSteps } from './bitmap-steps';
import { sniffBmp } from './bmp-sniff';
import { decodeDib, dibColors, dibHeader, dibMasks, pixelsNote } from './dib';

/**
 * Windows bitmaps (.bmp, .dib): a 14-byte file header ("BM", the file's size, two reserved words, where the pixels
 * start), then a device-independent bitmap: its own header, the colors for 1, 4 and 8 bits per pixel, and the rows,
 * each padded to 4 bytes, the bottom row first unless the height is negative (see dib.ts). TS's and RA2's launchers
 * and Counterstrike's Windows setup use them; TS and RA2 also keep their autorun screens as 00000409.256 and .016
 * (the 256- and 16-color versions, for English, language 0x409).
 * See https://learn.microsoft.com/windows/win32/api/wingdi/ns-wingdi-bitmapfileheader, whose field names (bfType and
 * the rest) are the terms here.
 */

/** Pixels per meter as dots per inch, as programs show them. */
const dpi = (ppm: number) => `${Math.round(ppm * 0.0254)} dpi`;

const parser: FormatParser = {
    parse(data) {
        if (!sniffBmp(data)) throw new Error('This isn\'t a Windows bitmap: it doesn\'t start with "BM" and a bitmap header, with its pixels inside the file.');
        const b = new Bytes(data);
        const warnings: string[] = [];
        const said = b.u32(2);
        const [reserved1, reserved2] = [b.u16(6), b.u16(8)];
        const offset = b.u32(10);
        const size = b.u32(14);
        const core = size === 12;
        const width = core ? b.u16(18) : b.i32(18);
        const height = core ? b.u16(20) : b.i32(22);
        const planes = b.u16(core ? 22 : 26);
        const bits = b.u16(core ? 24 : 28);
        const compression = core ? 0 : b.u32(30);
        const imageSize = core ? 0 : b.u32(34);
        const used = core ? 0 : b.u32(46);
        const important = core ? 0 : b.u32(50);
        const topDown = height < 0;

        if (said !== data.length) warnings.push(`The header says the file is ${bytesLabel(said)}, but it's ${bytesLabel(data.length)}.`);
        if (reserved1 || reserved2) warnings.push(`The two reserved words are ${reserved1} and ${reserved2}, not 0: something kept its own data there.`);
        if (planes !== 1) warnings.push(`It says it has ${planes} planes; a bitmap always has 1.`);

        const fields: Field[] = [
            {
                name: 'File header',
                offset: 0,
                length: 14,
                value: 'BM',
                note: 'What makes a bitmap a file: the DIB that follows is the same as Windows keeps in memory and in programs’ resources.',
                term: 'BITMAPFILEHEADER',
                children: [
                    field('Signature', 0, 2, 'BM', 'The two letters every bitmap file starts with.', 'bfType', '0x4D42'),
                    field('File size', 2, 4, bytesLabel(said), 'How many bytes the whole file takes.', 'bfSize', said),
                    field('Reserved', 6, 2, reserved1, 'Always 0.', 'bfReserved1'),
                    field('Reserved', 8, 2, reserved2, 'Always 0.', 'bfReserved2'),
                    field('Pixels at', 10, 4, offset.toLocaleString('en-US'), 'Where the pixels start, counting from the start of the file.', 'bfOffBits', offset),
                ],
            },
            dibHeader(data, 14, data.length),
        ];

        // The color masks of bit fields, when they're after the header, then the color table.
        const masks = dibMasks(data, 14, data.length);
        if (masks) fields.push(masks);
        const colorsAt = 14 + size + (masks?.length ?? 0);
        const entry = core ? 3 : 4;
        const room = Math.max(0, Math.floor((Math.min(offset, data.length) - colorsAt) / entry));
        // Up to 8 bits per pixel, the table is the colors the pixels are numbers into; past that, any colors listed are
        // only suggestions for a display that shows few.
        const listed = bits <= 8 ? (used && used <= 1 << bits ? used : 1 << bits) : used;
        const colors = Math.min(listed, room);
        if (bits > 8 && used > room) warnings.push(`It says it lists ${used.toLocaleString('en-US')} colors, but there's room for only ${room.toLocaleString('en-US')} before its pixels.`);
        if (colors)
            fields.push(
                dibColors(data, colorsAt, colors, core, bits > 8 ? `Colors to use on a display that can show only a few: the pixels hold their colors themselves, ${bits} bits each.` : undefined)
            );
        const colorsEnd = colorsAt + colors * entry;

        const dib = decodeDib(data, 14, data.length - 14, false, offset - 14);
        const stride = ((Math.abs(width) * bits + 31) >> 5) * 4;
        if ('problem' in dib) {
            // Not drawn: what the header says the pixels take, or the rest of the file.
            warnings.push(`The picture can't be drawn: ${dib.problem}.`);
            const end = imageSize && offset + imageSize <= data.length ? offset + imageSize : data.length;
            if (offset > colorsEnd && offset <= data.length) fields.push(field('Before the pixels', colorsEnd, offset - colorsEnd, bytesLabel(offset - colorsEnd)));
            if (offset < end)
                fields.push(
                    field(
                        'Pixels',
                        offset,
                        end - offset,
                        bytesLabel(end - offset),
                        compression ? 'Compressed, as the header says.' : `Row by row, ${topDown ? 'the top row first' : 'the bottom row first'}, each padded to 4 bytes.`
                    )
                );
            return {
                title: 'Picture (BMP)',
                summary: [
                    ['Size', `${Math.abs(width)} × ${Math.abs(height)}`],
                    ['Colors', `${bits} bits per pixel`],
                ],
                fields,
                end,
                warnings,
            };
        }

        const d = dib.info;
        const pixelsEnd = 14 + d.length;
        /** What's between two parts that nothing points to: zeros are padding, anything else is called out. */
        const gap = (from: number, to: number, between: string) => {
            if (to <= from) return;
            const bytes = data.subarray(from, to);
            const zeros = bytes.every((v) => v === 0);
            fields.push(
                field(
                    zeros ? 'Padding' : 'Not pointed to',
                    from,
                    bytes.length,
                    bytesLabel(bytes.length),
                    zeros ? `Zeros between ${between}.` : `Bytes between ${between}, which nothing in the header points to.`
                )
            );
            if (!zeros) warnings.push(`${bytesLabel(bytes.length)} between ${between} aren't part of the picture.`);
        };
        // A BITMAPV5HEADER's profile: Microsoft's documentation puts it after the colors, and programs put it after the pixels.
        const profile = size === 124 ? profileField(data, b, warnings) : null;
        const between = profile && profile.offset >= colorsEnd && profile.offset + profile.length <= offset;
        const after = profile && profile.offset >= pixelsEnd;
        if (profile && !between && !after) warnings.push('The color profile overlaps the header, the colors or the pixels.');
        if (between) {
            gap(colorsEnd, profile.offset, 'the colors and the color profile');
            fields.push(profile);
            gap(profile.offset + profile.length, offset, 'the color profile and the pixels');
        } else gap(colorsEnd, offset, 'the colors and the pixels');
        const pixels = field('Pixels', offset, pixelsEnd - offset, `${d.width} × ${d.height}`, pixelsNote(d, topDown));
        if (!d.compression) {
            const inRow = Math.ceil((d.width * bits) / 8);
            pixels.facts = [
                ['Bytes per row', `${stride.toLocaleString('en-US')}${stride > inRow ? `: ${inRow.toLocaleString('en-US')} of pixels, then ${stride - inRow} of padding` : ''}`],
                ['Rows', `${d.height.toLocaleString('en-US')}, ${topDown ? 'the top row first' : 'the bottom row first'}`],
            ];
        }
        if (d.compression) pixels.children = stepFields(data, offset, pixelsEnd, d.width * d.height, stepBudget(), (s) => bitmapRleSteps(s, d.compression === 1 ? 8 : 4), Infinity);
        fields.push(pixels);
        warnings.push(...d.problems);
        if (important > d.colors && d.colors) warnings.push(`It says ${important} colors are important, but it has only ${d.colors}.`);
        if (d.beyond)
            warnings.push(
                `${d.beyond.toLocaleString('en-US')} pixel${d.beyond === 1 ? ' uses a color' : 's use colors'} past the ${d.colors} in its table; ${d.beyond === 1 ? 'it’s' : 'they’re'} drawn black here, and other programs may draw them differently.`
            );

        let end = pixelsEnd;
        if (after) {
            gap(pixelsEnd, profile.offset, 'the pixels and the color profile');
            fields.push(profile);
            end = profile.offset + profile.length;
        }

        // Paint and other Windows programs of the time pad the file to a multiple of 4 with zeros after the pixels, and
        // count the padding in the file size: TS's and RA2's launcher and autorun bitmaps have 2 bytes of it.
        // Some count it in the pixels' size in the header too: the 24-bit bitmaps in the Remastered Collection's launcher, in
        // C&C 3's and RA3's, and in FinalSun and FinalAlert 2 say their pixels take the 2 bytes more that they're padded with.
        const rest = data.subarray(end);
        const padded = rest.length > 0 && rest.length < 4 && rest.every((v) => v === 0) && data.length % 4 === 0;
        if (padded) {
            fields.push(field('Padding', end, rest.length, bytesLabel(rest.length), 'Zeros to round the file up to a multiple of 4 bytes, which some programs write.'));
            end = data.length;
        }
        if (!d.compression && imageSize && imageSize !== stride * d.height && !(padded && imageSize === stride * d.height + rest.length))
            warnings.push(`The header says the pixels take ${bytesLabel(imageSize)}, but ${d.width} × ${d.height} at ${bits} bits per pixel takes ${bytesLabel(stride * d.height)}.`);

        const colorsLabel = `${bits <= 8 ? `${d.colors} (${bits} bit${bits === 1 ? '' : 's'} per pixel)` : `${bits}-bit`}${d.compression ? `, run-length compressed` : ''}`;
        return {
            title: 'Picture (BMP)',
            summary: [
                ['Size', `${d.width} × ${d.height}`],
                ['Colors', colorsLabel],
                ...(core ? [] : [['Resolution', b.i32(38) === b.i32(42) ? dpi(b.i32(38)) : `${dpi(b.i32(38))} across, ${dpi(b.i32(42))} down`] as [string, string]]),
            ],
            fields,
            preview: { kind: 'picture', width: d.width, height: d.height, rgba: dib.rgba },
            end,
            warnings,
        };
    },
};

/** A BITMAPV5HEADER's embedded ICC profile or linked profile's file name, when its color space says there's one. */
function profileField(data: Uint8Array, b: Bytes, warnings: string[]): Field | null {
    const type = b.u32(14 + 56);
    if (type !== 0x4d424544 && type !== 0x4c494e4b) return null;
    const at = 14 + b.u32(14 + 112);
    const length = b.u32(14 + 116);
    if (!length) {
        warnings.push('The header says the picture has a color profile, but gives it a size of 0.');
        return null;
    }
    if (at + length > data.length) {
        warnings.push(`The header says its color profile is ${bytesLabel(length)} at byte ${at.toLocaleString('en-US')}, which runs past the end of the file.`);
        return null;
    }
    if (type === 0x4d424544) {
        const signed = b.u32be(at + 36) === 0x61637370;
        if (!signed) warnings.push("The embedded color profile doesn't have an ICC profile's signature (acsp).");
        return field('Color profile', at, length, bytesLabel(length), 'An ICC profile, which says exactly what the picture’s colors mean.', 'ProfileData');
    }
    // A linked profile is its file's name, in the Windows code page, ending in a NUL.
    const bytes = data.subarray(at, at + length);
    const nul = bytes.indexOf(0);
    const name = new TextDecoder('windows-1252').decode(bytes.subarray(0, nul < 0 ? bytes.length : nul));
    return field('Linked profile', at, length, name, 'The name of the file that holds the picture’s ICC profile.', 'ProfileData');
}

export default parser;
