import { bytesLabel, field, hex } from './bytes';
import { deflateFields, type Unpacked } from './deflate-steps';
import { type Budget, n } from './field-reader';
import { type Ends, inflate } from './inflate';
import type { Field } from './types';

/**
 * A zlib stream (RFC 1950) as fields: its two-byte header, the Deflate data, with its blocks and codes, and the
 * Adler-32 check. The names are the RFC's.
 */

const LEVELS = ['Fastest', 'Fast', 'Default', 'Best'];
const LOOK = 1 << 20;

/** Whether the bytes at `at` can start a zlib stream: Deflate, and a check that makes them a multiple of 31. */
export const zlibStarts = (data: Uint8Array, at: number) => (data[at] & 15) === 8 && ((data[at] << 8) | data[at + 1]) % 31 === 0;

/**
 * The parts of the zlib stream in the `length` bytes at `at`; none when it doesn't start as one. The codes come out of
 * `steps`. `known` is what unpacking the stream said, when it's been done with its `blocks`.
 */
export function zlibFields(data: Uint8Array, at: number, length: number, steps: Budget, { known, most }: { known?: Unpacked; most?: number } = {}): Field[] {
    length = Math.min(length, data.length - at);
    if (length < 6 || !zlibStarts(data, at)) return [];
    const [cmf, flg] = [data[at], data[at + 1]];
    const preset = (flg >> 5) & 1;
    const start = at + (preset ? 6 : 2);
    const end = at + length;
    const fields: Field[] = [
        {
            ...field(
                'zlib header',
                at,
                2,
                `Deflate, ${LEVELS[flg >> 6].toLowerCase()} compression`,
                'Two bytes that start every zlib stream (RFC 1950): how it’s compressed, and a check that this is one.',
                'CMF, FLG'
            ),
            children: [
                field('Compression method', at, 1, 'Deflate', 'The low 4 bits of the first byte: 8 is deflate.', 'CM', cmf & 15),
                field(
                    'Window size',
                    at,
                    1,
                    bytesLabel(2 ** ((cmf >> 4) + 8)),
                    'The high 4 bits of the first byte: how far back the compressor could refer, as 2 to the power of (this + 8).',
                    'CINFO',
                    cmf >> 4
                ),
                field('Check bits', at + 1, 1, n(flg & 31), 'The low 5 bits of the second byte, which make the two bytes a multiple of 31.', 'FCHECK', flg & 31),
                field('Preset dictionary', at + 1, 1, preset ? 'Yes' : 'No', 'Bit 5 of the second byte: whether a dictionary must be loaded before inflating.', 'FDICT', preset),
                field('Compression level', at + 1, 1, LEVELS[flg >> 6], 'The top 2 bits of the second byte: how hard the compressor tried. Only for information.', 'FLEVEL', flg >> 6),
            ],
        },
    ];
    if (preset) fields.push(field('Dictionary ID', at + 2, 4, `0x${hex(big(data, at + 2))}`, 'The Adler-32 of the dictionary to load first.', 'DICTID'));
    if (!known && steps.open) {
        const ends: Ends = { blocks: [] };
        known = { ends, from: start, out: inflate(data.subarray(start, end), 0, LOOK + 65_536, { raw: true, ends, partial: {}, enough: LOOK }) };
    }
    // Where it wasn't unpacked to its end, the check is taken to be the last four bytes.
    const ended = known?.ends.at === undefined ? undefined : known.from + known.ends.at;
    const checked = ended === undefined || ended + 4 <= end;
    const stop = Math.max(start, checked ? (ended ?? end - 4) : ended);
    if (stop > start) {
        const deflated = field('Deflate data', start, stop - start, bytesLabel(stop - start), 'The data, compressed with deflate (RFC 1951): blocks, each packed in its own way.', 'compressed data');
        fields.push({ ...deflated, children: deflateFields(data, start, stop, steps, { known, most }) });
    }
    if (!checked) {
        if (stop < end) fields.push(field('Adler-32', stop, end - stop, 'Cut short', 'A check of the inflated data, which should take 4 bytes.', 'ADLER32'));
        return fields;
    }
    fields.push(field('Adler-32', stop, 4, `0x${hex(big(data, stop))}`, 'A check of the inflated data, big-endian: inflating it must give the same.', 'ADLER32'));
    if (stop + 4 < end) fields.push(field('After the zlib stream', stop + 4, end - stop - 4, bytesLabel(end - stop - 4), 'Bytes after the stream’s end.'));
    return fields;
}

const big = (data: Uint8Array, at: number) => ((data[at] << 24) | (data[at + 1] << 16) | (data[at + 2] << 8) | data[at + 3]) >>> 0;
