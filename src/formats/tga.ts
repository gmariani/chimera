import { bytesLabel, field } from '../core/bytes';
import { pixelBuffer } from '../core/limits';
import type { Field, FormatParser, Preview } from '../core/types';
import { hasFooter, tgaShape } from './tga-sniff';

/**
 * Truevision TGA pictures (Targa, 1984; TGA 2.0, 1989): an 18-byte header (the image type, a color map's place and
 * size, the picture's size, bits a pixel, and a descriptor byte saying how many of them are alpha and which corner the
 * rows start from), an image ID of up to 255 bytes, the color map, and the pixels, as they are or in run-length
 * packets (a byte whose top bit says a run of one pixel or a stretch of pixels as they are, and whose low 7 bits are the
 * count, less one). TGA 2.0 adds a 26-byte footer at the end ("TRUEVISION-XFILE.") pointing to an extension area (who
 * made it, when, with what, comments, gamma, a small "postage stamp" picture of it, and whether its alpha means
 * anything) and a developer directory of tagged fields of the program's own.
 *
 * Image types: 1 color-mapped, 2 true color, 3 gray; 9, 10 and 11 the same run-length encoded. Pixels are 8 (index or
 * gray), 15 or 16 (5 bits each, blue lowest, the top bit alpha), 24 (blue, green, red) or 32 bits (and alpha).
 *
 * As Truevision's "Truevision TGA File Format Specification, Version 2.0" (1989) lays it out. The C&C Remastered
 * Collection keeps its sprites' frames this way, in the ZIPs in its TEXTURES MEGs: 32-bit and uncompressed, with no
 * footer, and no alpha bits in the descriptor though their alpha is real.
 */

const TYPES: Record<number, string> = { 1: 'color-mapped', 2: 'true color', 3: 'gray', 9: 'color-mapped, run-length encoded', 10: 'true color, run-length encoded', 11: 'gray, run-length encoded' };
const ATTRIBUTES = ['no alpha', 'alpha undefined: ignore it', 'alpha undefined: keep it', 'alpha', 'alpha, premultiplied'];
const n = (v: number) => v.toLocaleString('en-US');

/** One pixel of `bits` bits at `at` as RGBA, into `out`. */
function pixel(data: Uint8Array, at: number, bits: number, gray: boolean, out: Uint8Array, o: number) {
    if (gray) {
        out[o] = out[o + 1] = out[o + 2] = data[at];
        out[o + 3] = bits === 16 ? data[at + 1] : 255;
    } else if (bits === 15 || bits === 16) {
        const v = data[at] | (data[at + 1] << 8);
        const five = (x: number) => (x << 3) | (x >> 2);
        out[o] = five((v >> 10) & 31);
        out[o + 1] = five((v >> 5) & 31);
        out[o + 2] = five(v & 31);
        out[o + 3] = bits === 16 && !(v & 0x8000) ? 0 : 255;
    } else {
        out[o] = data[at + 2];
        out[o + 1] = data[at + 1];
        out[o + 2] = data[at];
        out[o + 3] = bits === 32 ? data[at + 3] : 255;
    }
}

const parser: FormatParser = {
    parse(data) {
        const shape = tgaShape(data);
        if (!shape) throw new Error('This isn’t a TGA: its header isn’t one (an image type, color map and pixel size TGA has), or its pixels don’t fit the file.');
        const { idLength, mapType, type, mapFirst, mapLength, mapBits, width, height, bits, descriptor, pixelsAt } = shape;
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const u16 = (at: number) => view.getUint16(at, true);
        const u32 = (at: number) => view.getUint32(at, true);
        const warnings: string[] = [];
        const base = type & 7;
        const rle = type > 8;
        const bytes = Math.ceil(bits / 8);
        const alphaBits = descriptor & 15;
        const rightToLeft = (descriptor & 0x10) !== 0;
        const topDown = (descriptor & 0x20) !== 0;

        // The color map, as RGBA.
        const mapAt = 18 + idLength;
        const mapBytes = Math.ceil(mapBits / 8);
        const map = mapType ? new Uint8Array(mapLength * 4) : null;
        if (map) for (let i = 0; i < mapLength; i++) pixel(data, mapAt + i * mapBytes, mapBits, false, map, i * 4);

        // The pixels, in the order they're stored, then placed by the descriptor's corner.
        const rgba = pixelBuffer(width, height, 4, 'The picture');
        const count = width * height;
        let at = pixelsAt;
        let outOfMap = 0;
        const put = (from: number, i: number) => {
            const row = Math.floor(i / width);
            const col = i % width;
            const x = rightToLeft ? width - 1 - col : col;
            const y = topDown ? row : height - 1 - row;
            const o = (y * width + x) * 4;
            if (base === 1) {
                const index = (bits === 16 ? data[from] | (data[from + 1] << 8) : data[from]) - mapFirst;
                if (map && index >= 0 && index < mapLength) rgba.set(map.subarray(index * 4, index * 4 + 4), o);
                else outOfMap++;
            } else pixel(data, from, bits, base === 3, rgba, o);
        };
        let short = false;
        let crossed = 0;
        if (!rle) {
            for (let i = 0; i < count; i++) {
                if (at + bytes > data.length) {
                    short = true;
                    break;
                }
                put(at, i);
                at += bytes;
            }
        } else {
            for (let i = 0; i < count;) {
                if (at >= data.length) {
                    short = true;
                    break;
                }
                const head = data[at++];
                const k = (head & 0x7f) + 1;
                // TGA 2.0 says a packet stays within a row; older writers didn't keep to that, and readers take it either way.
                if (Math.floor(i / width) !== Math.floor((i + k - 1) / width)) crossed++;
                if (head & 0x80) {
                    if (at + bytes > data.length) {
                        short = true;
                        break;
                    }
                    for (let j = 0; j < k && i < count; j++) put(at, i++);
                    at += bytes;
                } else
                    for (let j = 0; j < k && i < count; j++) {
                        if (at + bytes > data.length) {
                            short = true;
                            break;
                        }
                        put(at, i++);
                        at += bytes;
                    }
                if (short) break;
            }
        }
        const pixelsEnd = at;
        if (short) warnings.push('Its pixels end before the picture does: it’s been cut short.');
        if (outOfMap) warnings.push(`${n(outOfMap)} ${outOfMap === 1 ? 'pixel is a color' : 'pixels are colors'} its color map doesn’t have.`);

        // TGA 2.0's footer, extension area and developer directory.
        const footer = hasFooter(data);
        const fields: Field[] = [];
        let attributes = -1;
        const extras: Field[] = [];
        const summary: [string, string][] = [];
        let stamp: Preview | null = null;
        let end = pixelsEnd;
        const text = (from: number, length: number) =>
            new TextDecoder('latin1')
                .decode(data.subarray(from, Math.min(from + length, data.length)))
                .replace(/\0.*$/s, '')
                .trim();
        if (footer) {
            const f = data.length - 26;
            const [extAt, devAt] = [u32(f), u32(f + 4)];
            end = data.length;
            fields.push({
                name: 'Footer',
                offset: f,
                length: 26,
                children: [
                    field('Extension area at', f, 4, extAt || 'none'),
                    field('Developer directory at', f + 4, 4, devAt || 'none'),
                    field('Signature', f + 8, 18, 'TRUEVISION-XFILE.', 'Marks a TGA 2.0 file.'),
                ],
            });
            if (extAt) {
                const size = extAt + 2 <= f ? u16(extAt) : 0;
                if (extAt < pixelsEnd || extAt + 495 > f || size !== 495) warnings.push(`Its footer puts the extension area at ${n(extAt)}, where there isn’t one of TGA 2.0’s 495 bytes.`);
                else {
                    const e = extAt;
                    const [month, day, year, hour, minute, second] = [0, 2, 4, 6, 8, 10].map((k) => u16(e + 367 + k));
                    const date = year
                        ? `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}`
                        : '';
                    const software = text(e + 426, 41);
                    const version = u16(e + 467);
                    const author = text(e + 2, 41);
                    const comments = [0, 1, 2, 3]
                        .map((k) => text(e + 43 + k * 81, 81))
                        .filter(Boolean)
                        .join(' ');
                    attributes = data[e + 494];
                    const stampAt = u32(e + 486);
                    extras.push({
                        name: 'Extension area',
                        offset: e,
                        length: 495,
                        children: [
                            field('Size', e, 2, size, 'Always 495.'),
                            field('Author', e + 2, 41, JSON.stringify(author)),
                            field('Comments', e + 43, 324, JSON.stringify(comments), 'Four lines of 81 bytes.'),
                            field('Date and time', e + 367, 12, date || 'none'),
                            field('Job name', e + 379, 41, JSON.stringify(text(e + 379, 41))),
                            field(
                                'Job time',
                                e + 420,
                                6,
                                `${u16(e + 420)}:${String(u16(e + 422)).padStart(2, '0')}:${String(u16(e + 424)).padStart(2, '0')}`,
                                'Hours, minutes and seconds spent on it.'
                            ),
                            field('Software', e + 426, 41, JSON.stringify(software)),
                            field('Software version', e + 467, 3, version ? `${(version / 100).toFixed(2)}${String.fromCharCode(data[e + 469]).trim()}` : 'none'),
                            field(
                                'Key color',
                                e + 470,
                                4,
                                `0x${u32(e + 470)
                                    .toString(16)
                                    .padStart(8, '0')}`,
                                'The background color, as ARGB.'
                            ),
                            field('Pixel aspect ratio', e + 474, 4, u16(e + 476) ? `${u16(e + 474)}:${u16(e + 476)}` : 'none'),
                            field('Gamma', e + 478, 4, u16(e + 480) ? (u16(e + 478) / u16(e + 480)).toFixed(2) : 'none'),
                            field('Color correction table at', e + 482, 4, u32(e + 482) || 'none'),
                            field('Postage stamp at', e + 486, 4, stampAt || 'none', 'A small copy of the picture, for a file browser.'),
                            field('Scan line table at', e + 490, 4, u32(e + 490) || 'none'),
                            field('Attributes type', e + 494, 1, ATTRIBUTES[attributes] ?? attributes, 'What its alpha bits mean.'),
                        ],
                    });
                    if (author) summary.push(['Author', author]);
                    if (software) summary.push(['Software', software]);
                    if (date) summary.push(['Saved', date]);
                    if (comments) summary.push(['Comments', comments]);
                    // The postage stamp: a width and height byte, then its pixels as the picture's are, uncompressed.
                    if (stampAt && stampAt + 2 <= f) {
                        const [sw, sh] = [data[stampAt], data[stampAt + 1]];
                        const size = sw * sh * bytes;
                        if (sw && sh && stampAt + 2 + size <= f && base !== 1) {
                            const small = new Uint8Array(sw * sh * 4);
                            for (let i = 0; i < sw * sh; i++) {
                                const y = topDown ? Math.floor(i / sw) : sh - 1 - Math.floor(i / sw);
                                pixel(data, stampAt + 2 + i * bytes, bits, base === 3, small, (y * sw + (i % sw)) * 4);
                            }
                            stamp = { kind: 'picture', width: sw, height: sh, rgba: small };
                            extras.push(field('Postage stamp', stampAt, 2 + size, `${sw} × ${sh}`, 'A small copy of the picture.'));
                        } else if (sw && sh) warnings.push('Its postage stamp runs past where the footer starts.');
                    }
                    const correction = u32(e + 482);
                    if (correction && correction + 2048 <= f) extras.push(field('Color correction table', correction, 2048, '256 entries of ARGB, 16 bits each'));
                    const scanLines = u32(e + 490);
                    if (scanLines && scanLines + height * 4 <= f)
                        extras.push(field('Scan line table', scanLines, height * 4, `${n(height)} offsets`, 'Where each row starts, for reading a run-length encoded picture row by row.'));
                }
            }
            if (devAt && devAt + 2 <= f) {
                const tags = u16(devAt);
                if (devAt + 2 + tags * 10 > f) warnings.push(`Its developer directory lists ${n(tags)} fields, more than fit before the footer.`);
                else {
                    const entries: Field[] = [field('Fields', devAt, 2, tags)];
                    for (let i = 0; i < tags; i++) {
                        const p = devAt + 2 + i * 10;
                        entries.push(field(`Tag ${u16(p)}`, p, 10, `${bytesLabel(u32(p + 6))} at ${n(u32(p + 2))}`));
                        if (u32(p + 2) + u32(p + 6) <= f && u32(p + 6)) extras.push(field(`Developer field ${u16(p)}`, u32(p + 2), u32(p + 6), bytesLabel(u32(p + 6))));
                    }
                    extras.push({ name: 'Developer directory', offset: devAt, length: 2 + tags * 10, children: entries });
                }
            }
        }

        // Alpha: TGA 2.0's attributes type says whether it means anything. Without one, the descriptor's alpha bits do;
        // but writers often leave those 0 for 32-bit pictures with real alpha (the Remastered Collection's do), and set
        // them for pictures with none (Dune 2000's 16-bit TGAs say 1 alpha bit, and it's 0 in every pixel). So without
        // an attributes type, alpha is taken as alpha unless it's 0 everywhere, which only means none was written: a
        // picture no one can see is never what's meant.
        const anyAlpha = () => rgba.some((v, i) => (i & 3) === 3 && v !== 0);
        const hasAlpha = attributes >= 0 ? attributes === 3 || attributes === 4 : (alphaBits > 0 || bits === 32) && anyAlpha();
        if (!hasAlpha) for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
        if (bits === 32 && alphaBits !== 8 && alphaBits !== 0) warnings.push(`It’s 32-bit, but its descriptor says ${alphaBits} bits of each pixel are alpha, not 8.`);

        const headerFields: Field[] = [
            field('ID length', 0, 1, idLength),
            field('Color map type', 1, 1, mapType ? 'has one' : 'none'),
            field('Image type', 2, 1, `${type}: ${TYPES[type]}`),
            field('Color map: first entry', 3, 2, mapFirst, 'The index of its first color.'),
            field('Color map: length', 5, 2, mapLength),
            field('Color map: bits per entry', 7, 1, mapBits),
            field('X origin', 8, 2, u16(8), 'Where it goes on a screen; nothing uses it.'),
            field('Y origin', 10, 2, u16(10)),
            field('Width', 12, 2, width),
            field('Height', 14, 2, height),
            field('Bits per pixel', 16, 1, bits),
            field(
                'Descriptor',
                17,
                1,
                `${alphaBits} alpha bits; rows from the ${topDown ? 'top' : 'bottom'}${rightToLeft ? ', right to left' : ''}`,
                'Low 4 bits: how many bits of each pixel are alpha. 0x10: right to left. 0x20: top row first.'
            ),
        ];
        const body: Field[] = [{ name: 'Header', offset: 0, length: 18, value: `${n(width)} × ${n(height)}, ${bits}-bit ${TYPES[type]}`, children: headerFields }];
        if (idLength) body.push(field('Image ID', 18, idLength, JSON.stringify(text(18, idLength))));
        if (mapType) body.push(field('Color map', mapAt, mapLength * mapBytes, `${n(mapLength)} colors, ${mapBits}-bit`));
        if (pixelsEnd > pixelsAt)
            body.push(
                field(
                    'Pixels',
                    pixelsAt,
                    pixelsEnd - pixelsAt,
                    bytesLabel(pixelsEnd - pixelsAt),
                    rle ? 'Run-length packets: a count byte, then one pixel to repeat or that many as they are.' : undefined
                )
            );
        if (crossed && rle)
            warnings.push(
                `${n(crossed)} run-length ${crossed === 1 ? 'packet runs' : 'packets run'} from one row into the next, which TGA 2.0 doesn’t allow (older writers did, and readers take it).`
            );
        const areas = [...extras].sort((a, b) => a.offset - b.offset);
        // What's between the pixels and the footer that nothing points to.
        let covered = pixelsEnd;
        for (const a of areas) {
            if (a.offset > covered) body.push(field('Not pointed to', covered, a.offset - covered, bytesLabel(a.offset - covered)));
            body.push(a);
            covered = Math.max(covered, a.offset + a.length);
        }
        if (footer && data.length - 26 > covered) body.push(field('Not pointed to', covered, data.length - 26 - covered, bytesLabel(data.length - 26 - covered)));
        body.push(...fields);

        const picture: Preview = { kind: 'picture', width, height, rgba };
        return {
            title: `Picture (TGA${footer ? ' 2.0' : ''})`,
            summary: [['Size', `${n(width)} × ${n(height)}`], ['Kind', `${bits}-bit ${TYPES[type]}`], ['Alpha', hasAlpha ? 'yes' : 'no'], ...summary],
            fields: body,
            preview: stamp
                ? {
                      kind: 'stack',
                      items: [
                          { title: 'Picture', preview: picture },
                          { title: 'Postage stamp', preview: stamp },
                      ],
                  }
                : picture,
            end,
            warnings,
        };
    },
};

export default parser;
