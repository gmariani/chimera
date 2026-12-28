import { bytesLabel, field } from '../core/bytes';
import { Budget, FieldReader, n } from '../core/field-reader';
import { pixelBuffer } from '../core/limits';
import type { Field, FormatParser, Preview } from '../core/types';
import { colorMapFields, correctionFields, directoryFields, extensionFields, footerFields, headerFields, pixel, pixelFields, scanLineFields, stampFields, TYPES } from './tga-fields';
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
 * As Truevision's "Truevision TGA File Format Specification, Version 2.0" (1989) lays it out; its parts are explained in
 * tga-fields.ts. The C&C Remastered
 * Collection keeps its sprites' frames this way, in the ZIPs in its TEXTURES MEGs: 32-bit and uncompressed, with no
 * footer, and no alpha bits in the descriptor though their alpha is real.
 */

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

        const budget = new Budget();

        // The pixels, in the order they're stored, then placed by the descriptor's corner.
        const rgba = pixelBuffer(width, height, 4, 'The picture');
        const count = width * height;
        let at = pixelsAt;
        let outOfMap = 0;
        /** The pixel stored at `from`, as RGBA. False when it's a color the map doesn't have. */
        const color = (from: number, out: Uint8Array, o: number): boolean => {
            if (base !== 1) {
                pixel(data, from, bits, base === 3, out, o);
                return true;
            }
            const index = (bits === 16 ? data[from] | (data[from + 1] << 8) : data[from]) - mapFirst;
            if (!map || index < 0 || index >= mapLength) return false;
            out.set(map.subarray(index * 4, index * 4 + 4), o);
            return true;
        };
        const put = (from: number, i: number) => {
            const row = Math.floor(i / width);
            const col = i % width;
            const x = rightToLeft ? width - 1 - col : col;
            const y = topDown ? row : height - 1 - row;
            const o = (y * width + x) * 4;
            if (!color(from, rgba, o)) outOfMap++;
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
            fields.push(footerFields(data, f));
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
                    const author = text(e + 2, 41);
                    const comments = [0, 1, 2, 3]
                        .map((k) => text(e + 43 + k * 81, 81))
                        .filter(Boolean)
                        .join(' ');
                    attributes = data[e + 494];
                    const stampAt = u32(e + 486);
                    extras.push(extensionFields(data, e));
                    if (author) summary.push(['Author', author]);
                    if (software) summary.push(['Software', software]);
                    if (date) summary.push(['Saved', date]);
                    if (comments) summary.push(['Comments', comments]);
                    // The postage stamp: a width and height byte, then its pixels as the picture's are, uncompressed.
                    if (stampAt && stampAt + 2 <= f) {
                        const [sw, sh] = [data[stampAt], data[stampAt + 1]];
                        const size = sw * sh * bytes;
                        if (sw && sh && stampAt + 2 + size <= f) {
                            const small = new Uint8Array(sw * sh * 4);
                            for (let i = 0; i < sw * sh; i++) {
                                const y = topDown ? Math.floor(i / sw) : sh - 1 - Math.floor(i / sw);
                                color(stampAt + 2 + i * bytes, small, (y * sw + (i % sw)) * 4);
                            }
                            stamp = { kind: 'picture', width: sw, height: sh, rgba: small };
                            extras.push(stampFields(data, stampAt, shape));
                        } else if (sw && sh) warnings.push('Its postage stamp runs past where the footer starts.');
                    }
                    const correction = u32(e + 482);
                    if (correction && correction + 2048 <= f) extras.push(correctionFields(data, correction));
                    const scanLines = u32(e + 490);
                    if (scanLines && scanLines + height * 4 <= f) extras.push(scanLineFields(data, scanLines, height, topDown, budget));
                }
            }
            if (devAt && devAt + 2 <= f) {
                const tags = u16(devAt);
                if (devAt + 2 + tags * 10 > f) warnings.push(`Its developer directory lists ${n(tags)} fields, more than fit before the footer.`);
                else {
                    for (let i = 0; i < tags; i++) {
                        const p = devAt + 2 + i * 10;
                        const [tag, from, size] = [u16(p), u32(p + 2), u32(p + 6)];
                        if (from + size <= f && size)
                            extras.push(field(`Developer field ${tag}`, from, size, bytesLabel(size), 'One of the program’s own fields. Only that program knows what’s in it.', 'Developer Data'));
                    }
                    extras.push(directoryFields(data, devAt, tags, budget));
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

        const r = new FieldReader(data, 0);
        headerFields(r, shape);
        if (idLength) r.fixed('Image ID', 'Image ID', idLength, 'Whatever the program wanted to say of the picture, usually a name.');
        if (mapType) colorMapFields(r, shape, budget);
        if (pixelsEnd > pixelsAt) pixelFields(r, shape, pixelsEnd, budget);
        const body = r.fields;
        if (crossed && rle)
            warnings.push(
                `${n(crossed)} run-length ${crossed === 1 ? 'packet runs' : 'packets run'} from one row into the next, which TGA 2.0 doesn’t allow (older writers did, and readers take it).`
            );
        const areas = extras.toSorted((a, b) => a.offset - b.offset);
        // What's between the pixels and the footer that nothing points to.
        let covered = pixelsEnd;
        for (const a of areas) {
            if (a.offset > covered) body.push(field('Not pointed to', covered, a.offset - covered, bytesLabel(a.offset - covered), 'Nothing in the file says what these bytes are.'));
            body.push(a);
            covered = Math.max(covered, a.offset + a.length);
        }
        if (footer && data.length - 26 > covered)
            body.push(field('Not pointed to', covered, data.length - 26 - covered, bytesLabel(data.length - 26 - covered), 'Nothing in the file says what these bytes are.'));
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
