import { bytesLabel, field } from '../../core/bytes';
import { deflateFields, pieceOf } from '../../core/deflate-steps';
import type { Budget as StepBudget } from '../../core/field-reader';
import { adler32, type Ends, inflate } from '../../core/inflate';
import { lzmaProperties, unlzma } from '../../core/lzma';
import { Budget, MAX_BYTES, TooBig } from '../../core/limits';
import type { Field } from '../../core/types';

/**
 * The compression ActionScript 3's ByteArray.compress() writes, which a saved byte array may be in: zlib (RFC 1950,
 * its default), raw deflate (RFC 1951, "deflate"), or LZMA ("lzma", Flash Player 11.4 and later). The LZMA layout is
 * Adobe's (the ByteArray.compress() reference): 5 bytes of properties, the uncompressed size as 8 bytes, little-endian,
 * then the data, as the LZMA SDK's .lzma files have it. Nothing in the file says which was used: each is told by its
 * bytes, and claimed only when the whole array decodes as it, to its last byte. Checked against what Flash Player 11
 * wrote, from .minerva's samples.
 */

export type Compression = 'zlib' | 'deflate' | 'lzma';

export interface Unpacked {
    kind: Compression;
    data: Uint8Array;
    /** The array's bytes, part by part: the header, the compressed data, the check. */
    fields: Field[];
}

/** What each is called, in words. */
export const COMPRESSION: Record<Compression, string> = { zlib: 'zlib', deflate: 'raw deflate', lzma: 'LZMA' };

const hex = (v: number, digits: number) => `0x${v.toString(16).toUpperCase().padStart(digits, '0')}`;

/**
 * `bytes`, which are at `at` in the file, uncompressed, when they're compressed as ByteArray.compress() does; null when
 * they aren't. `budget` is what all the byte arrays of a file may come to; past it, or past what one may, `tooBig` is
 * told, and the array is left as it is.
 */
export function unpackByteArray(bytes: Uint8Array, at: number, budget: Budget, steps: StepBudget, tooBig: (message: string) => void): Unpacked | null {
    try {
        const found = zlib(bytes, at, steps) ?? lzma(bytes, at) ?? deflate(bytes, at, steps);
        if (found) budget.take(found.data.length);
        return found;
    } catch (e) {
        if (e instanceof TooBig) tooBig(e.message);
        return null;
    }
}

/** Runs a decoder that throws on what isn't its data: as there's no saying which a byte array is in, that's "not this one". */
function attempt<T>(f: () => T): T | null {
    try {
        return f();
    } catch (e) {
        if (e instanceof TooBig) throw e;
        return null;
    }
}

function zlib(bytes: Uint8Array, at: number, steps: StepBudget): Unpacked | null {
    if (bytes.length < 7) return null;
    const cmf = bytes[0];
    const flg = bytes[1];
    // CM 8 (deflate), a window of at most 32 KB, no preset dictionary (Flash never uses one), and the check.
    if ((cmf & 0x0f) !== 8 || cmf >> 4 > 7 || flg & 0x20 || ((cmf << 8) | flg) % 31) return null;
    const ends: Ends = { blocks: [] };
    const data = attempt(() => inflate(bytes, 0, MAX_BYTES, { ends }));
    if (!data || ends.at !== bytes.length - 4) return null;
    const said = ((bytes[bytes.length - 4] << 24) | (bytes[bytes.length - 3] << 16) | (bytes[bytes.length - 2] << 8) | bytes[bytes.length - 1]) >>> 0;
    if (said !== adler32(data)) return null;
    const window = 2 ** ((cmf >> 4) + 8);
    const levels = ['the fastest', 'fast', 'the default', 'the best'];
    return {
        kind: 'zlib',
        data,
        fields: [
            field(
                'Method and window',
                at,
                1,
                `deflate, a ${window >= 1024 ? `${window / 1024} KB` : `${window}-byte`} window`,
                'Its low 4 bits are the compression method, 8 for deflate; its high 4, the window size, as its base-2 logarithm less 8.',
                'CMF',
                hex(cmf, 2)
            ),
            field(
                'Flags',
                at + 1,
                1,
                `${levels[flg >> 6]} compression; no preset dictionary`,
                'How hard it was compressed (in its top 2 bits), whether a preset dictionary is used, and 5 bits that make the first two bytes a multiple of 31, as a check.',
                'FLG',
                hex(flg, 2)
            ),
            {
                ...field(
                    'Compressed data',
                    at + 2,
                    bytes.length - 6,
                    `${bytesLabel(bytes.length - 6)}, ${bytesLabel(data.length)} inflated`,
                    'The deflate data (RFC 1951): the bytes as they were before they were compressed, under Contents.',
                    'compressed data'
                ),
                children: pieceOf(deflateFields(bytes, 2, bytes.length - 4, steps, { known: { ends, out: data, from: 0 } }), 0, bytes.length, at),
            },
            field(
                'Adler-32',
                at + bytes.length - 4,
                4,
                `${hex(said, 8)} (correct)`,
                'A checksum of the bytes before they were compressed, big-endian: it matches what they inflate to.',
                'ADLER32',
                hex(said, 8)
            ),
        ],
    };
}

function deflate(bytes: Uint8Array, at: number, steps: StepBudget): Unpacked | null {
    if (!bytes.length) return null;
    const ends: Ends = { blocks: [] };
    const data = attempt(() => inflate(bytes, 0, MAX_BYTES, { raw: true, ends }));
    // Deflate has no header or check to tell it by, so the whole array must be one deflate stream that ends at its end.
    if (!data?.length || ends.at !== bytes.length) return null;
    return {
        kind: 'deflate',
        data,
        fields: [
            {
                ...field(
                    'Compressed data',
                    at,
                    bytes.length,
                    `${bytesLabel(bytes.length)}, ${bytesLabel(data.length)} inflated`,
                    'Raw deflate data (RFC 1951), with no header or check: what ByteArray.compress("deflate") writes. Nothing says it’s deflate, but the whole array inflates, to its last byte. What it inflates to is under Contents.'
                ),
                children: pieceOf(deflateFields(bytes, 0, bytes.length, steps, { known: { ends, out: data, from: 0 } }), 0, bytes.length, at),
            },
        ],
    };
}

function lzma(bytes: Uint8Array, at: number): Unpacked | null {
    if (bytes.length < 18) return null;
    const props = attempt(() => lzmaProperties(bytes));
    if (!props) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const low = view.getUint32(5, true);
    const high = view.getUint32(9, true);
    // All ones is the .lzma files' "size not known"; Flash always writes the size.
    if (high === 0xffffffff && low === 0xffffffff) return null;
    const size = high * 2 ** 32 + low;
    if (!Number.isSafeInteger(size)) return null;
    const result = attempt(() => unlzma(props, bytes.subarray(13), size));
    // The range coder's last bytes may not be needed to decode the last symbol: up to 4 can be left.
    if (!result || bytes.length - 13 - result.read > 4) return null;
    return {
        kind: 'lzma',
        data: result.data,
        fields: [
            field(
                'Properties',
                at,
                1,
                `lc ${props.lc}, lp ${props.lp}, pb ${props.pb}`,
                'How the literals and matches are modeled, in one byte, as (pb × 5 + lp) × 9 + lc: lc is how many high bits of the byte before choose how a byte is coded, lp and pb how many low bits of its position do.',
                undefined,
                bytes[0]
            ),
            field('Dictionary size', at + 1, 4, bytesLabel(props.dictionary), 'How far back a match may reach, little-endian.', undefined, props.dictionary),
            field('Uncompressed size', at + 5, 8, bytesLabel(size), 'How many bytes it decompresses to, as 64 bits, little-endian.', undefined, size),
            field(
                'Compressed data',
                at + 13,
                bytes.length - 13,
                `${bytesLabel(bytes.length - 13)}, ${bytesLabel(result.data.length)} decompressed`,
                `The range-coded LZMA data${result.marker ? ', ending with an end marker' : ''}. What it decompresses to is under Contents.`
            ),
        ],
    };
}

/** The words for an array's value once it's known to be compressed. */
export function unpackedText(stored: number, u: Unpacked): string {
    return `${bytesLabel(stored)}, compressed with ${COMPRESSION[u.kind]}: ${bytesLabel(u.data.length)} uncompressed`;
}
