import { Bytes, bytesLabel, field } from '../core/bytes';
import { Budget, FIELD_BUDGET, FieldReader, n, plural } from '../core/field-reader';
import type { Field } from '../core/types';
import { decodeDib, dibColors, dibHeader, type DibInfo, dibMasks, pixelsNote } from './dib';

/**
 * The pictures in a Windows program's resources, field by field: a bitmap, an icon or a cursor's image, and the groups
 * that list an icon's or a cursor's images. A group is GRPICONDIR and a GRPICONDIRENTRY for each image
 * (https://learn.microsoft.com/previous-versions/ms997538(v=msdn.10)); a cursor's entries, and the hot spot its images
 * start with, are CURSORDIR and LOCALHEADER (https://learn.microsoft.com/windows/win32/menurc/resource-file-formats).
 */

/** A bitmap (DIB) that could be read, an icon's or cursor's when `masked`: its header, colors, pixels and mask. */
export function bitmapFields(data: Uint8Array, at: number, info: DibInfo, masked: boolean): Field[] {
    const { colors, headerSize, colorsAt, pixelsAt, maskAt, length } = info;
    const pixelsEnd = maskAt ?? length;
    const masks = dibMasks(data, at, at + length);
    return [
        dibHeader(data, at, at + length, masked),
        ...(masks && masks.offset + masks.length <= at + pixelsAt ? [masks] : []),
        ...(colors ? [dibColors(data, at + colorsAt, colors, headerSize === 12)] : []),
        field('Pixels', at + pixelsAt, pixelsEnd - pixelsAt, bytesLabel(pixelsEnd - pixelsAt), pixelsNote(info)),
        ...(maskAt !== null && length > maskAt
            ? [
                  field(
                      'Mask',
                      at + maskAt,
                      length - maskAt,
                      bytesLabel(length - maskAt),
                      'A bit for each pixel: 1 where what’s behind shows through. Row by row like the pixels, each row padded to 4 bytes.'
                  ),
              ]
            : []),
    ];
}

/** An icon's or a cursor's image, as its resource has it: a cursor's hot spot first, then a bitmap with a mask, or a PNG. */
export function imageFields(data: Uint8Array, at: number, length: number, cursor: boolean): { value: string; fields: Field[] } | null {
    if (length < 8) return null;
    const r = new FieldReader(data, at);
    if (cursor) {
        r.i16('Hot spot x', 'xHotSpot', { note: 'Where the cursor points, in pixels from its left.' });
        r.i16('Hot spot y', 'yHotSpot', { note: 'Where the cursor points, in pixels from its top.' });
    }
    const rest = at + length - r.at;
    if (r.u32At(r.at) === 0x474e5089)
        return {
            value: 'PNG',
            fields: [...r.fields, field('Picture', r.at, rest, `PNG, ${bytesLabel(rest)}`, 'A whole PNG file, which Windows takes since Vista. The icon file under Contents opens it.')],
        };
    const dib = decodeDib(data, r.at, rest, true);
    if ('problem' in dib) return null;
    const { width, height, bits, colors } = dib.info;
    return { value: `${width} × ${height}, ${colors ? `${colors} colors` : `${bits}-bit`}`, fields: [...r.fields, ...bitmapFields(data, r.at, dib.info, true)] };
}

/** An icon or cursor group: which images there are, for Windows to pick from. */
export function groupFields(data: Uint8Array, at: number, length: number, cursor: boolean): { value: string; fields: Field[] } | null {
    if (length < 6 || at + 6 > data.length) return null;
    const b = new Bytes(data);
    const r = new FieldReader(data, at);
    const thing = cursor ? 'cursor' : 'icon';
    r.u16('Reserved', 'idReserved', { note: 'Always 0.' });
    r.pick('Type', 'idType', 2, { 1: 'Icon', 2: 'Cursor' }, 'What the images are: a cursor is an icon with a point that does the pointing.');
    const count = r.u16('Images', 'idCount', { note: `How many images the ${thing} has, each at a size or color depth of its own.` });
    const fitting = Math.min(count, Math.floor((Math.min(length, data.length - at) - 6) / 14));
    for (let i = 0; i < fitting; i++) {
        const e = r.at;
        const [width, height] = cursor ? [b.u16(e), b.u16(e + 2) >> 1] : [data[e] || 256, data[e + 1] || 256];
        r.group(
            `Image ${i + 1}`,
            cursor ? undefined : 'GRPICONDIRENTRY',
            () => {
                if (cursor) {
                    r.u16('Width', 'Width', { show: (v) => plural(v, 'pixel'), note: 'How wide the image is.' });
                    r.u16('Height', 'Height', { show: (v) => `${plural(v, 'pixel')}: ${n(v >> 1)} of picture`, note: 'How high the image and its mask are together, so twice the picture’s height.' });
                } else {
                    const side = (v: number) => plural(v || 256, 'pixel');
                    r.u8('Width', 'bWidth', { show: side, note: 'How wide the image is. A byte only goes to 255, so 0 stands for 256.' });
                    r.u8('Height', 'bHeight', { show: side, note: 'How high the image is. 0 stands for 256.' });
                    r.u8('Colors', 'bColorCount', { show: (v) => (v ? n(v) : '0 (256 or more)'), note: 'How many colors the image has.' });
                    r.u8('Reserved', 'bReserved', { note: 'Always 0.' });
                }
                r.u16('Planes', 'wPlanes', { note: 'How many planes the bits of a pixel are spread over: 1, or 0 when it isn’t given.' });
                r.u16('Bits per pixel', 'wBitCount', { note: 'How many colors a pixel can have. Windows picks the image that suits the screen best by it.' });
                r.u32('Size', 'dwBytesInRes', { show: bytesLabel, note: 'How long the image’s own resource is.' });
                r.u16('Resource', 'nId', { show: (v) => `${cursor ? 'Cursor' : 'Icon'} #${v}`, note: 'Which resource has the image itself.' });
                return `${n(width)} × ${n(height)}`;
            },
            `One of the ${thing}’s images: its size, its colors, and which resource it is.`
        );
    }
    return { value: plural(fitting, 'image'), fields: r.fields };
}

/** Fields a module's pictures may take between them, apart from what its other resources do: a program full of icons still has its dialogs read. */
export class PictureBudget {
    private readonly budget = new Budget();

    /** Whether to take any more apart. */
    get open(): boolean {
        return this.budget.left > -FIELD_BUDGET;
    }

    /** What's kept of a picture's fields: all of them, or, once there are many, without its colors one by one. */
    keep(known: { value: string; fields: Field[] }): { value: string; fields: Field[] } {
        const fields = this.budget.open ? known.fields : known.fields.map((f) => (f.name === 'Color table' ? { ...f, children: undefined } : f));
        this.budget.take(...fields);
        return { value: known.value, fields };
    }
}
