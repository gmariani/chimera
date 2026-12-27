import { Bytes, bytesLabel, field, fillGaps } from '../core/bytes';
import { FieldReader, n, plural } from '../core/field-reader';
import type { Field, FormatParser, Preview } from '../core/types';
import { decodeDib, dibColors, dibHeader } from './dib';
import { icoLayout } from './ico-sniff';
import png from './png';
import { moved } from './riff-fields';

/**
 * Windows icons and cursors (.ico, .cur): one picture at several sizes and
 * color depths, for Windows to pick the best fit from. A 6-byte header (0, 1
 * for an icon or 2 for a cursor, the number of images), then for each image a
 * 16-byte entry (its width and height, 0 meaning 256; its colors; for an icon
 * its planes and bits per pixel, for a cursor where its hot spot is; its size and
 * where it is), then the images: each a bitmap (DIB) with a see-through mask,
 * or, since Windows Vista, a PNG.
 * See https://learn.microsoft.com/previous-versions/ms997538(v=msdn.10), whose
 * names the fields' terms are; it doesn't cover cursors, so a hot spot has none.
 */

/**
 * Whether these bytes are other bytes saved as UTF-8 text, decoding to exactly `expected` of them: every byte from 0x80 up
 * written as two (0xFF as C3 BF). Some tools that turn cursor themes into .cur files do this to the mask.
 */
function savedAsUtf8(bytes: Uint8Array, expected: number): boolean {
    let decoded = 0;
    let wide = 0;
    for (let i = 0; i < bytes.length; decoded++) {
        const v = bytes[i];
        if (v < 0x80) i++;
        else if ((v === 0xc2 || v === 0xc3) && i + 1 < bytes.length && bytes[i + 1] >= 0x80 && bytes[i + 1] < 0xc0) {
            i += 2;
            wide++;
        } else return false;
    }
    return wide > 0 && decoded === expected;
}

const parser: FormatParser = {
    parse(data) {
        const layout = icoLayout(data);
        if (!layout) throw new Error("This isn't a Windows icon or cursor: its header and entries don't point to pictures that fit the file.");
        const { type, count } = layout;
        const cursor = type === 2;
        const picture = (i: number) => `The picture that entry ${i} points at.`;
        const b = new Bytes(data);
        const warnings: string[] = [];
        const items: { title: string; preview: Preview }[] = [];
        const head = new FieldReader(data, 0);
        head.group(
            'Header',
            'ICONDIR',
            () => {
                head.u16('Reserved', 'idReserved', { note: 'Always 0.' });
                head.pick('Type', 'idType', 2, { 1: 'Icon', 2: 'Cursor' }, 'What the pictures are: a cursor is an icon with a point that does the pointing.');
                head.u16('Images', 'idCount', { note: 'How many pictures the file has, each at a size or color depth of its own.' });
                return plural(count, 'image');
            },
            'What kind of file this is, and how many pictures it has.'
        );
        const fields: Field[] = head.fields;
        const entryFields: Field[] = [];
        const images: { at: number; size: number; index: number }[] = [];
        const seen = new Map<string, number>();
        /** Images whose mask was saved as UTF-8 text: said once, for all of them. */
        const utf8Masks: { index: number; drawsRight: boolean }[] = [];

        for (let i = 0; i < count; i++) {
            const e = 6 + i * 16;
            const [w, h, reserved] = [data[e] || 256, data[e + 1] || 256, data[e + 3]];
            const size = b.u32(e + 8);
            const at = b.u32(e + 12);
            images.push({ at, size, index: i });
            const r = new FieldReader(data, e);
            const side = (v: number) => plural(v || 256, 'pixel');
            r.u8('Width', 'bWidth', { show: side, note: 'How wide the picture is. A byte only goes to 255, so 0 stands for 256 or more.' });
            r.u8('Height', 'bHeight', { show: side, note: 'How high the picture is. 0 stands for 256 or more.' });
            r.u8('Colors', 'bColorCount', { show: (v) => (v ? n(v) : '0 (256 or more)'), note: 'How many colors the picture has. Many programs always leave this at 0.' });
            r.u8('Reserved', 'bReserved', { note: 'Always 0.' });
            if (cursor) {
                r.u16('Hot spot x', undefined, { note: 'Where the cursor points, in pixels from the left.' });
                r.u16('Hot spot y', undefined, { note: 'Where the cursor points, in pixels from the top.' });
            } else {
                r.u16('Planes', 'wPlanes', { note: 'How many planes the bits of a pixel are spread over: 1, or 0 when it isn’t given.' });
                r.u16('Bits per pixel', 'wBitCount', { note: 'How many colors a pixel can have: 8 bits allow 256. Windows picks the image that suits the screen best by it.' });
            }
            r.u32('Size', 'dwBytesInRes', { show: bytesLabel, note: 'How much of the file the picture takes.' });
            r.u32('Place', 'dwImageOffset', { show: (v) => `byte ${n(v)}`, note: 'Where in the file the picture starts.' });
            entryFields.push({
                name: `Entry ${i + 1}`,
                offset: e,
                length: 16,
                value: `${w} × ${h}`,
                note: 'One of the pictures: its size, its colors and where it is.',
                term: 'ICONDIRENTRY',
                children: r.fields,
            });
            if (reserved) warnings.push(`Entry ${i + 1}’s reserved byte is ${reserved}, not 0.`);

            // The picture: a PNG, or a bitmap with its mask.
            const isPng = data[at] === 0x89 && data[at + 1] === 0x50;
            const key = `${size}:${Array.from(data.subarray(at, at + Math.min(size, 64))).join(',')}`;
            const same = seen.get(key);
            const sameNote = same !== undefined && data.subarray(at, at + size).every((v, k) => v === data[images[same].at + k]) ? `, the same picture as image ${same + 1}` : '';
            if (!sameNote) seen.set(key, i);
            let drawn: { width: number; height: number; rgba: Uint8Array; about: string } | null = null;
            if (isPng) {
                let inside: Field[] | undefined;
                try {
                    const r = png.parse(data.subarray(at, at + size), { name: 'image.png', names: [] });
                    const p = r.preview?.kind === 'stack' ? r.preview.items[0].preview : r.preview;
                    if (p?.kind === 'picture') drawn = { width: p.width, height: p.height, rgba: p.rgba, about: 'PNG' };
                    warnings.push(...r.warnings.map((w) => `Image ${i + 1} (PNG): ${w}`));
                    const used = r.end ?? size;
                    inside = moved(r.fields, at);
                    if (used < size) inside.push(field('Unused', at + used, size - used, bytesLabel(size - used), 'More than the picture needs, so nothing reads it.'));
                } catch (err) {
                    warnings.push(`Image ${i + 1} is a PNG that can't be read: ${err instanceof Error ? err.message : err}`);
                }
                fields.push({
                    ...field(`Image ${i + 1}`, at, size, `PNG, ${bytesLabel(size)}`, `${picture(i + 1)} It’s a whole PNG file, which Windows takes since Vista.`),
                    ...(inside ? { children: inside } : {}),
                });
            } else {
                const dib = decodeDib(data, at, size, true);
                if ('problem' in dib) {
                    warnings.push(`Image ${i + 1} can't be drawn: ${dib.problem}.`);
                    fields.push(field(`Image ${i + 1}`, at, size, bytesLabel(size), `${picture(i + 1)} It can’t be read.`));
                } else {
                    const { info } = dib;
                    drawn = { width: info.width, height: info.height, rgba: dib.rgba, about: info.bits <= 8 ? `${info.colors} colors` : `${info.bits}-bit` };
                    if (info.length < size) {
                        if (info.maskAt !== null && savedAsUtf8(data.subarray(at + info.maskAt, at + size), info.length - info.maskAt)) utf8Masks.push({ index: i + 1, drawsRight: info.bits === 32 });
                        else warnings.push(`Image ${i + 1} takes ${bytesLabel(info.length)}, but its entry gives it ${bytesLabel(size)}: the rest is never drawn.`);
                    }
                    if (info.inverted) warnings.push(`Image ${i + 1} has ${info.inverted} pixel${info.inverted === 1 ? '' : 's'} that invert the screen under them; they're drawn see-through here.`);
                    const children = [
                        { ...dibHeader(data, at, at + size, true), term: 'icHeader' },
                        ...(info.colors ? [{ ...dibColors(data, at + info.colorsAt, info.colors, info.headerSize === 12), term: 'icColors' }] : []),
                        field(
                            'Pixels',
                            at + info.pixelsAt,
                            (info.maskAt ?? info.length) - info.pixelsAt,
                            `${info.bits} bits per pixel`,
                            'Each pixel’s color, a row at a time from the bottom up. Where the mask is set, they’re mixed with the screen instead, so black leaves it as it is.',
                            'icXOR'
                        ),
                        ...(info.maskAt !== null
                            ? [
                                  field(
                                      'Mask',
                                      at + info.maskAt,
                                      info.length - info.maskAt,
                                      '1 bit per pixel',
                                      'Where the picture is see-through: a bit for each pixel, set where the screen shows.',
                                      'icAND'
                                  ),
                              ]
                            : []),
                    ];
                    if (info.length < size) children.push(field('Unused', at + info.length, size - info.length, bytesLabel(size - info.length), 'More than the picture needs, so nothing reads it.'));
                    fields.push({
                        name: `Image ${i + 1}`,
                        offset: at,
                        length: size,
                        value: `${info.width} × ${info.height}, ${drawn.about}`,
                        note: picture(i + 1),
                        term: 'ICONIMAGE',
                        children: fillGaps(data, children, at, at + size, 'Not read'),
                    });
                }
            }
            if (drawn) {
                // A size byte only goes to 255: 0 stands for 256 or more (large PNGs say 0 too).
                const fitsEntry = (actual: number, said: number, raw: number) => (raw === 0 ? actual >= 256 : actual === said);
                if (!fitsEntry(drawn.width, w, data[e]) || !fitsEntry(drawn.height, h, data[e + 1]))
                    warnings.push(`Entry ${i + 1} says ${w} × ${h}, but its image is ${drawn.width} × ${drawn.height}.`);
                items.push({ title: `${drawn.width} × ${drawn.height}, ${drawn.about}${sameNote}`, preview: { kind: 'picture', width: drawn.width, height: drawn.height, rgba: drawn.rgba } });
            }
        }
        if (utf8Masks.length) {
            const which = utf8Masks.length === count ? (count === 1 ? 'The image' : `All ${count} images`) : `Image${utf8Masks.length === 1 ? '' : 's'} ${utf8Masks.map((m) => m.index).join(', ')}`;
            const one = utf8Masks.length === 1;
            warnings.push(
                `${which} had ${one ? 'its' : 'their'} mask saved as UTF-8 text (the byte 0xFF became C3 BF), which made ${one ? 'it' : 'each'} longer than it should be. ${
                    utf8Masks.every((m) => m.drawsRight)
                        ? `The ${one ? 'picture carries its' : 'pictures carry their'} own transparency, so the mask isn't used and ${one ? 'it draws' : 'they draw'} as meant.`
                        : "The mask is wrong, so what's see-through may be."
                }`
            );
        }
        fields.splice(1, 0, {
            name: 'Entries',
            offset: 6,
            length: count * 16,
            value: plural(count, 'entry'),
            note: 'A list of the pictures, for Windows to pick the best fit from.',
            term: 'idEntries',
            children: entryFields,
        });

        // Images that overlap, and bytes between them nothing points to.
        const sorted = images.toSorted((x, y) => x.at - y.at);
        let covered = 6 + count * 16;
        let stray = 0;
        for (const img of sorted) {
            if (img.at < covered) warnings.push(`Image ${img.index + 1} overlaps the one before it.`);
            else if (img.at > covered) {
                const gap = data.subarray(covered, img.at);
                if (gap.some((v) => v)) stray += gap.length;
                fields.push(field(gap.some((v) => v) ? 'Not pointed to' : 'Padding', covered, gap.length, bytesLabel(gap.length), 'Between one picture and the next, where no entry points.'));
            }
            covered = Math.max(covered, img.at + img.size);
        }
        if (stray) warnings.push(`${bytesLabel(stray)} between the images aren't pointed to by any entry.`);
        fields.sort((x, y) => x.offset - y.offset);

        return {
            title: cursor ? 'Cursor (CUR)' : 'Icon (ICO)',
            summary: [
                ['Images', `${count}`],
                ['Sizes', [...new Set(items.map((x) => x.title.split(',')[0]))].join(', ') || 'none drawn'],
            ],
            fields,
            preview: items.length === 1 ? items[0].preview : items.length ? { kind: 'stack', items } : undefined,
            // Past the last image is nothing the file has; the usual checks look at it.
            end: covered,
            warnings,
        };
    },
};

export default parser;
