import { Budget, FieldReader, n, plural, within } from '../core/field-reader';
import type { Field } from '../core/types';
import type { TgaShape } from './tga-sniff';

/**
 * A TGA's parts as fields. The terms are the names of the fields in Truevision's "Truevision TGA File Format
 * Specification, Version 2.0", which numbers them 1 to 32.
 */

export const TYPES: Record<number, string> = {
    1: 'color-mapped',
    2: 'true color',
    3: 'gray',
    9: 'color-mapped, run-length encoded',
    10: 'true color, run-length encoded',
    11: 'gray, run-length encoded',
};
const ATTRIBUTES = ['no alpha', 'alpha undefined: ignore it', 'alpha undefined: keep it', 'alpha', 'alpha, premultiplied'];

/** One pixel of `bits` bits at `at` as RGBA, into `out`. */
export function pixel(data: Uint8Array, at: number, bits: number, gray: boolean, out: Uint8Array, o: number) {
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

/** A pixel in words: its color, its gray, or its number in the color map. */
function colorWords(data: Uint8Array, at: number, bits: number, base: number): string {
    if (base === 1) return `${bits === 16 ? data[at] | (data[at + 1] << 8) : data[at]}`;
    const c = new Uint8Array(4);
    pixel(data, at, bits, base === 3, c, 0);
    const alpha = bits === 32 || (base === 3 && bits === 16) ? `, alpha ${c[3]}` : '';
    return base === 3 ? `gray ${c[0]}${alpha}` : `#${[c[0], c[1], c[2]].map((v) => v.toString(16).padStart(2, '0')).join('')}${alpha}`;
}

/** How a pixel of this kind is stored, for notes. */
function layoutOf(bits: number, base: number): string {
    if (base === 1) return `Each is a number in the color map${bits === 16 ? ', in 2 bytes' : ''}.`;
    if (base === 3) return bits === 16 ? 'Each is a gray from 0 to 255, then an alpha.' : 'Each is a gray, from 0 (black) to 255 (white).';
    if (bits <= 16) return 'Each takes 2 bytes: blue in the lowest 5 bits, then green, then red, with the top bit left for alpha.';
    return `Each is a blue, a green and a red byte${bits === 32 ? ', then its alpha' : ''}.`;
}

export function headerFields(r: FieldReader, shape: TgaShape): void {
    const { width, height, bits, type, mapType } = shape;
    const unused = mapType ? '' : ' Without a color map, it means nothing.';
    r.group(
        'Header',
        undefined,
        () => {
            r.u8('Length of the image ID', 'ID Length', { show: (v) => plural(v, 'byte'), note: 'How long the text after the header is. 0 means there’s none.' });
            r.pick('Color map', 'Color Map Type', 1, { 0: 'none (0)', 1: 'has one (1)' }, 'Whether the file has a list of colors for the pixels to pick from.');
            r.u8('Kind of picture', 'Image Type', { show: (v) => `${TYPES[v]} (${v})`, note: 'What a pixel is, and whether the pixels are run-length encoded: 8 is added when they are.' });
            r.u16('First color', 'First Entry Index', { note: `The number of the first color in the map. The ones before it aren’t in the file.${unused}` });
            r.u16('Colors in the map', 'Color map Length', { note: `How many colors the map has.${unused}` });
            r.u8('Bits per color', 'Color map Entry Size', { note: `How many bits each color in the map takes: 15, 16, 24 or 32.${unused}` });
            r.u16('Left', 'X-origin of Image', { note: 'Where the picture’s left edge goes on the screen, in pixels. Hardly any program uses it.' });
            r.u16('Bottom', 'Y-origin of Image', { note: 'Where its bottom edge goes, in pixels up from the bottom of the screen.' });
            r.u16('Width', 'Image Width', { show: (v) => plural(v, 'pixel'), note: 'How wide the picture is.' });
            r.u16('Height', 'Image Height', { show: (v) => plural(v, 'pixel'), note: 'How tall the picture is.' });
            r.u8('Bits per pixel', 'Pixel Depth', { note: 'How many bits each pixel takes, with its alpha.' });
            r.bits(
                'Layout',
                'Image Descriptor',
                1,
                [
                    [0, 4, 'Alpha bits', 'Attribute bits', 'How many bits of each pixel are alpha: how solid it is. Many programs leave this 0 for pictures that do have alpha.'],
                    [4, 1, 'Direction of a row', 'Image Origin (bit 4)', 'Which end of a row comes first.', { 0: 'left to right', 1: 'right to left' }],
                    [5, 1, 'Order of the rows', 'Image Origin (bit 5)', 'Which row comes first. TGAs usually start at the bottom.', { 0: 'the bottom row first', 1: 'the top row first' }],
                    [6, 2, 'Reserved', undefined, 'Has to be 0.'],
                ],
                'How the pixels are arranged, and how many of their bits are alpha.',
                (v) => `${plural(v & 15, 'alpha bit')}; rows from the ${v & 0x20 ? 'top' : 'bottom'}${v & 0x10 ? ', right to left' : ''}`
            );
            return `${n(width)} × ${n(height)}, ${bits}-bit ${TYPES[type]}`;
        },
        'What the picture is: its size, and what each pixel is.'
    );
}

export function colorMapFields(r: FieldReader, shape: TgaShape, budget: Budget): void {
    const { mapFirst, mapLength, mapBits } = shape;
    const size = Math.ceil(mapBits / 8);
    const end = r.at + mapLength * size;
    r.group(
        'Color map',
        'Color Map Data',
        () => {
            for (let i = 0; i < mapLength; i++) {
                const more = within(r, budget, end, plural(mapLength - i, 'color'), () => {
                    r.bytes(`Color ${mapFirst + i}`, undefined, size, `A color of the map. ${layoutOf(mapBits, 2)}`);
                    const f = r.fields[r.fields.length - 1];
                    f.value = colorWords(r.data, f.offset, mapBits, 2);
                    return f;
                });
                if (!more) break;
            }
            return `${plural(mapLength, 'color')}, ${mapBits}-bit`;
        },
        'The colors the picture’s pixels pick from. A pixel is one’s number.'
    );
}

/** The first few pixels of some, in words, for a value in the tree. */
function glimpsePixels(data: Uint8Array, at: number, count: number, bits: number, base: number): string {
    const size = Math.ceil(bits / 8);
    const some = Array.from({ length: Math.min(count, 4) }, (_, i) => colorWords(data, at + i * size, bits, base));
    return `${some.join(base === 1 ? ' ' : '; ')}${count > 4 ? ` … ${plural(count, 'pixel')}` : ''}`;
}

/** The pixels: a field for each row, and in a run-length encoded picture, one for each packet in it. `end` is where they end. */
export function pixelFields(r: FieldReader, shape: TgaShape, end: number, budget: Budget): void {
    const { width, height, bits, type, descriptor } = shape;
    const base = type & 7;
    const size = Math.ceil(bits / 8);
    const topDown = !!(descriptor & 0x20);
    const count = width * height;
    const layout = layoutOf(bits, base);
    /** A row's name, counted from the picture's top as it's shown. */
    const rowName = (y: number) => `Row ${topDown ? y + 1 : height - y}`;
    const rowNote = `One row of pixels, counted from the picture’s top. ${topDown ? 'The top one is first in the file.' : 'The bottom one is first in the file.'}`;
    const run = (k: number) =>
        r.group(
            'Run',
            'Run-length Packet',
            () => {
                countByte(k);
                const from = r.at;
                r.bytes('Pixel', 'Pixel Value', Math.min(size, end - r.at), `The pixel to repeat. ${layout}`);
                if (r.at === from) return `${n(k)} × nothing: cut short`;
                const words = r.at - from === size ? colorWords(r.data, from, bits, base) : 'cut short';
                r.fields[r.fields.length - 1].value = words;
                return `${n(k)} × ${words}`;
            },
            'One pixel, repeated: a count, then the pixel.'
        );
    const raw = (k: number, left: number) =>
        r.group(
            'As they are',
            'Raw Packet',
            () => {
                countByte(k);
                const whole = Math.min(k, left, Math.floor((end - r.at) / size));
                const words = whole ? glimpsePixels(r.data, r.at, whole, bits, base) : 'none';
                if (whole) {
                    r.bytes('Pixels', 'Pixel Data', whole * size, `The pixels, one after another. ${layout}`);
                    r.fields[r.fields.length - 1].value = words;
                }
                return words;
            },
            'Pixels stored one after another: a count, then the pixels.'
        );
    const countByte = (k: number) =>
        r.bits(
            'Count',
            'Repetition Count',
            1,
            [
                [7, 1, 'Kind', 'packet type', 'Whether one pixel follows, to repeat, or as many as the count.', { 0: 'pixels as they are', 1: 'a run of one pixel' }],
                [0, 7, 'Pixels, less one', 'pixel count', 'How many pixels it makes, less one: up to 128 fit.'],
            ],
            'The top bit says which kind of packet this is, and the rest how many pixels, less one.',
            () => plural(k, 'pixel')
        );
    r.group(
        'Pixels',
        'Image Data',
        () => {
            if (type === base)
                for (let y = 0; y < height && r.at < end; y++) {
                    const length = Math.min(width * size, end - r.at);
                    const more = within(r, budget, end, plural(height - y, 'row'), () => {
                        r.bytes(rowName(y), undefined, length, `${rowNote} ${layout}`);
                        const f = r.fields[r.fields.length - 1];
                        f.value = length < size ? 'cut short' : glimpsePixels(r.data, f.offset, Math.floor(length / size), bits, base);
                        return f;
                    });
                    if (!more) break;
                }
            else
                for (let i = 0; i < count && r.at < end;) {
                    const y = Math.floor(i / width);
                    const more = within(r, budget, end, plural(height - y, 'row'), () =>
                        r.group(
                            rowName(y),
                            undefined,
                            () => {
                                let packets = 0;
                                while (i < (y + 1) * width && r.at < end) {
                                    const head = r.u8At(r.at);
                                    const k = (head & 0x7f) + 1;
                                    if (head & 0x80) run(k);
                                    else raw(k, count - i);
                                    i += k;
                                    packets++;
                                }
                                return `${plural(packets, 'packet')}${i > (y + 1) * width ? ', running on into the next row' : ''}`;
                            },
                            rowNote
                        )
                    );
                    if (!more) break;
                }
            return plural(count, 'pixel');
        },
        type === base ? `The picture, one pixel after another. ${layout}` : 'The picture, in packets: a pixel to repeat, or some as they are. Each starts with a count.'
    );
}

const zeroNone = (v: number) => (v ? n(v) : 'none (0)');

export function footerFields(data: Uint8Array, at: number): Field {
    const r = new FieldReader(data, at);
    return r.group(
        'Footer',
        'TGA File Footer',
        () => {
            r.u32('Where the extension area is', 'Extension Area Offset', {
                show: zeroNone,
                note: 'Where the picture’s author, date and so on are, in bytes from the start of the file. 0 means there’s none.',
            });
            r.u32('Where the developer directory is', 'Developer Directory Offset', {
                show: zeroNone,
                note: 'Where the list of the program’s own fields is, in bytes from the start of the file. 0 means there’s none.',
            });
            r.fixed('Signature', 'Signature', 16, 'Marks the file as a TGA 2.0. Older files have no footer.');
            r.fixed('Period', 'Reserved Character', 1, 'Always a period.');
            r.u8('End', 'Binary Zero String Terminator', { note: 'A 0, which ends the signature as text.' });
            return 'TGA 2.0';
        },
        'The last 26 bytes. They say this is a TGA 2.0, and where its extra parts are.'
    )!;
}

const at2 = (v: number) => String(v).padStart(2, '0');

/** The extension area's 495 bytes. */
export function extensionFields(data: Uint8Array, at: number): Field {
    const r = new FieldReader(data, at);
    const text = (name: string, term: string, note: string) => r.fixed(name, term, 41, `${note} Up to 40 letters, then a 0 byte.`);
    /** Two numbers that make one as a fraction. */
    const ratio = (name: string, term: string, note: string, says: (a: number, b: number) => string) =>
        r.group(
            name,
            term,
            () => {
                const a = r.u16('Top', 'Numerator', { note: 'The top number of the fraction.' });
                const b = r.u16('Bottom', 'Denominator', { note: 'The bottom number of the fraction. 0 means it isn’t given.' });
                return b ? says(a, b) : 'not given';
            },
            note
        );
    return r.group(
        'Extension area',
        'Extension Area',
        () => {
            r.u16('Size', 'Extension Size', { show: (v) => plural(v, 'byte'), note: 'How long this area is: always 495 in TGA 2.0.' });
            text('Author', 'Author Name', 'Who made the picture.');
            r.group(
                'Comments',
                'Author Comments',
                () => {
                    const lines = [1, 2, 3, 4].map((i) => r.fixed(`Line ${i}`, undefined, 81, 'Up to 80 letters, then a 0 byte.').trim());
                    return lines.filter(Boolean).join(' ') || '(empty)';
                },
                'What the author wrote about it, in four lines.'
            );
            r.group(
                'Date and time',
                'Date/Time Stamp',
                () => {
                    const [month, day, year, hour, minute, second] = ['Month', 'Day', 'Year', 'Hour', 'Minute', 'Second'].map((name) =>
                        r.u16(name, undefined, { show: (v) => v, note: 'Part of when the picture was saved.' })
                    );
                    return year ? `${year}-${at2(month)}-${at2(day)} ${at2(hour)}:${at2(minute)}:${at2(second)}` : 'not given';
                },
                'When the picture was saved.'
            );
            text('Job', 'Job Name/ID', 'The name or number of the job the picture was made for.');
            r.group(
                'Time spent',
                'Job Time',
                () => {
                    const [hours, minutes, seconds] = ['Hours', 'Minutes', 'Seconds'].map((name) => r.u16(name, undefined, { note: 'Part of the time spent on the picture.' }));
                    return `${hours}:${at2(minutes)}:${at2(seconds)}`;
                },
                'How long the author has worked on it, for billing.'
            );
            text('Program', 'Software ID', 'The program that wrote it.');
            r.group(
                'Program’s version',
                'Software Version',
                () => {
                    const v = r.u16('Number', 'Version Number', { show: (x) => (x / 100).toFixed(2), note: 'The version times 100: 417 is 4.17.' });
                    const letter = r.fixed('Letter', 'Version Letter', 1, 'A letter after the number, as in 1.17b, or a space.').trim();
                    return v ? `${(v / 100).toFixed(2)}${letter}` : 'not given';
                },
                'Which version of the program it was.'
            );
            r.u32('Key color', 'Key Color', { hex: true, note: 'The background color, or the one to see through: alpha in the top byte, then red, green and blue.' });
            ratio('Shape of a pixel', 'Pixel Aspect Ratio', 'A pixel’s width against its height. Two equal numbers are a square.', (a, b) => `${a}:${b}`);
            ratio('Gamma', 'Gamma Value', 'How much the picture’s brightness was corrected for a screen. 1 is not at all.', (a, b) => (a / b).toFixed(2));
            r.u32('Where the color correction table is', 'Color Correction Offset', { show: zeroNone, note: 'In bytes from the start of the file. 0 means there’s none.' });
            r.u32('Where the postage stamp is', 'Postage Stamp Offset', { show: zeroNone, note: 'Where the small copy of the picture is, in bytes from the start of the file. 0 means there’s none.' });
            r.u32('Where the scan line table is', 'Scan Line Offset', { show: zeroNone, note: 'Where the list of the rows’ places is, in bytes from the start of the file. 0 means there’s none.' });
            const alpha = r.u8('What the alpha is', 'Attributes Type', {
                show: (v) => `${ATTRIBUTES[v] ?? 'unknown'} (${v})`,
                note: 'Whether the pixels’ alpha bits mean anything. Premultiplied means the colors have already been multiplied by the alpha.',
            });
            return ATTRIBUTES[alpha] ?? 'unknown alpha';
        },
        'What TGA 2.0 can say about a picture: who made it, when, and with what.'
    )!;
}

/** The small copy of the picture: its size, then its rows, never run-length encoded. */
export function stampFields(data: Uint8Array, at: number, shape: TgaShape): Field {
    const r = new FieldReader(data, at);
    const [w, h] = [data[at], data[at + 1]];
    const base = shape.type & 7;
    const size = Math.ceil(shape.bits / 8);
    return r.group(
        'Postage stamp',
        'Postage Stamp Image',
        () => {
            r.u8('Width', undefined, { show: (v) => plural(v, 'pixel'), note: 'How wide the small picture is. 64 at most is advised.' });
            r.u8('Height', undefined, { show: (v) => plural(v, 'pixel'), note: 'How tall it is.' });
            for (let y = 0; y < h; y++) {
                r.bytes(`Row ${shape.descriptor & 0x20 ? y + 1 : h - y}`, undefined, w * size, `One row of pixels, counted from the top. ${layoutOf(shape.bits, base)}`);
                const f = r.fields[r.fields.length - 1];
                f.value = glimpsePixels(data, f.offset, w, shape.bits, base);
            }
            return `${w} × ${h}`;
        },
        'A small copy of the picture, to show in a list of files. Its pixels are like the picture’s, but never run-length encoded.'
    )!;
}

export function correctionFields(data: Uint8Array, at: number): Field {
    const r = new FieldReader(data, at);
    return r.group(
        'Color correction table',
        'Color Correction Table',
        () => {
            for (let i = 0; i < 256; i++)
                r.group(
                    `Level ${i}`,
                    undefined,
                    () => ['Alpha', 'Red', 'Green', 'Blue'].map((name) => r.u16(name, undefined, { note: 'What this level becomes, from 0 to 65,535.' })).join(' '),
                    'What a value of this much becomes, for alpha, red, green and blue.'
                );
            return '256 levels';
        },
        'What to change each level of alpha, red, green and blue to when the picture is shown.'
    )!;
}

export function scanLineFields(data: Uint8Array, at: number, rows: number, topDown: boolean, budget: Budget): Field {
    const r = new FieldReader(data, at);
    return r.group(
        'Scan line table',
        'Scan Line Table',
        () => {
            for (let y = 0; y < rows; y++) {
                const more = within(r, budget, at + rows * 4, plural(rows - y, 'row'), () => {
                    r.u32(`Row ${topDown ? y + 1 : rows - y}`, undefined, { note: 'Where this row starts, in bytes from the start of the file.' });
                    return r.fields[r.fields.length - 1];
                });
                if (!more) break;
            }
            return plural(rows, 'row');
        },
        'Where each row starts, so that a program can go to one without unpacking the ones before it.'
    )!;
}

export function directoryFields(data: Uint8Array, at: number, tags: number, budget: Budget): Field {
    const r = new FieldReader(data, at);
    return r.group(
        'Developer directory',
        'Developer Directory',
        () => {
            r.u16('Number of fields', 'NUMBER_OF_TAGS_IN_THE_DIRECTORY', { note: 'How many of the program’s own fields the file has. Each has 10 bytes here.' });
            for (let i = 0; i < tags; i++) {
                const more = within(r, budget, at + 2 + tags * 10, plural(tags - i, 'field'), () =>
                    r.group(
                        `Developer field ${r.u16At(r.at)}`,
                        undefined,
                        () => {
                            r.u16('Kind', 'TAG', { note: 'A number for what the field is. Truevision gave these out to the makers of programs, and kept 32,768 and up.' });
                            const from = r.u32('Where it is', 'OFFSET', { note: 'In bytes from the start of the file.' });
                            const size = r.u32('Size', 'FIELD SIZE', { show: (v) => plural(v, 'byte'), note: 'How long the field is.' });
                            return `${plural(size, 'byte')} at ${n(from)}`;
                        },
                        'One of the program’s own fields: what it is, and where.'
                    )
                );
                if (!more) break;
            }
            return plural(tags, 'field');
        },
        'A list of the fields that the program that wrote the file added for itself.'
    )!;
}
