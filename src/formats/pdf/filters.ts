import { inflate } from '../../core/inflate';
import { checkBytes, TooBig } from '../../core/limits';
import { Dict } from './syntax';

/**
 * PDF's stream filters (ISO 32000-1 section 7.4): what a stream's bytes go through, in the order its /Filter lists them,
 * to become what they hold. The general ones are undone here: FlateDecode (zlib, with PNG and TIFF predictors),
 * LZWDecode, ASCIIHexDecode, ASCII85Decode, RunLengthDecode, and Crypt (by the caller, which has the keys). The
 * picture codecs (DCTDecode is JPEG, JPXDecode is JPEG 2000, JBIG2Decode, CCITTFaxDecode) are left as they are: they
 * hold a picture in a format of its own, which is what's taken out.
 */

export interface FilterSpec {
    name: string;
    parms: Dict | null;
}

export interface Decoded {
    data: Uint8Array;
    /** The filters undone. */
    applied: string[];
    /** The picture codec the data is still in, when there's one. */
    image?: string;
    /** What stopped it, when something did: the data is what came before. */
    problem?: string;
    /** It was stopped for growing past what the app allows. */
    tooBig?: boolean;
    /** It's encrypted, and no password opened it: the data is as it's stored. */
    sealed?: boolean;
}

/** Inline images' short names for the filters (section 8.9.7, table 94). */
export const SHORT_FILTERS: Record<string, string> = {
    AHx: 'ASCIIHexDecode',
    A85: 'ASCII85Decode',
    LZW: 'LZWDecode',
    Fl: 'FlateDecode',
    RL: 'RunLengthDecode',
    CCF: 'CCITTFaxDecode',
    DCT: 'DCTDecode',
};
export const IMAGE_FILTERS = new Set(['DCTDecode', 'JPXDecode', 'JBIG2Decode', 'CCITTFaxDecode']);
export const KNOWN_FILTERS = new Set(['FlateDecode', 'LZWDecode', 'ASCIIHexDecode', 'ASCII85Decode', 'RunLengthDecode', 'Crypt', ...IMAGE_FILTERS]);

const num = (d: Dict | null, key: string, fallback: number) => {
    const v = d?.get(key);
    return typeof v === 'number' ? v : fallback;
};

/**
 * Undoes `filters` on `raw`, each output at most `limit` bytes. `crypt` undoes a Crypt filter (its /Name, or null for
 * the default), or says it can't by returning null.
 */
export function decodeStream(raw: Uint8Array, filters: FilterSpec[], limit: number, crypt?: (name: string | null) => ((d: Uint8Array) => Uint8Array) | null): Decoded {
    let data = raw;
    const applied: string[] = [];
    const softProblems: string[] = [];
    for (const [i, { name, parms }] of filters.entries()) {
        const full = SHORT_FILTERS[name] ?? name;
        if (IMAGE_FILTERS.has(full)) {
            const after = filters.slice(i + 1).map((f) => f.name);
            return { data, applied, image: full, problem: after.length ? `${after.join(', ')} after ${full}, which leaves a picture: no reader undoes a filter after that.` : undefined };
        }
        try {
            switch (full) {
                case 'FlateDecode': {
                    const partial: { problem?: string } = {};
                    data = predict(inflate(data, 0, limit, { partial }), parms, limit);
                    if (partial.problem) {
                        applied.push(full);
                        return { data, applied, problem: `${full}: ${partial.problem} What came before is kept.` };
                    }
                    break;
                }
                case 'LZWDecode':
                    data = predict(lzwDecode(data, num(parms, 'EarlyChange', 1) !== 0, limit), parms, limit);
                    break;
                case 'ASCIIHexDecode':
                case 'ASCII85Decode':
                case 'RunLengthDecode': {
                    const [out, unended] = full === 'ASCIIHexDecode' ? asciiHex(data) : full === 'ASCII85Decode' ? ascii85(data) : runLength(data, limit);
                    data = out;
                    // A missing end mark loses nothing: what's there is read, and said.
                    if (unended) softProblems.push(`${full}: ${unended}`);
                    break;
                }
                case 'Crypt': {
                    const how = crypt?.(parms?.name('Name') ?? null);
                    if (!how) return { data, applied, problem: 'Crypt: its crypt filter isn’t one that can be undone here.' };
                    data = how(data);
                    break;
                }
                default:
                    return { data, applied, problem: `${name} isn’t a filter PDF defines.` };
            }
        } catch (e) {
            return { data, applied, problem: `${full}: ${e instanceof Error ? e.message : e}`, tooBig: e instanceof TooBig };
        }
        applied.push(full);
    }
    return { data, applied, problem: softProblems.join(' ') || undefined };
}

/**
 * The predictors of FlateDecode and LZWDecode (section 7.4.4.4): 2 is TIFF's (each sample less the one to its left),
 * 10 to 15 are PNG's (a filter byte in front of each row, saying how it's predicted).
 */
function predict(data: Uint8Array, parms: Dict | null, limit: number): Uint8Array {
    const predictor = num(parms, 'Predictor', 1);
    if (predictor === 1) return data;
    const colors = num(parms, 'Colors', 1);
    const bits = num(parms, 'BitsPerComponent', 8);
    const columns = num(parms, 'Columns', 1);
    // Acrobat 9 overflowed a buffer on a huge /Colors (CVE-2009-3459): it's checked first.
    if (!Number.isInteger(colors) || colors < 1 || colors > 32)
        throw new Error(`its predictor has /Colors ${colors}: it must be 1 to 32, and a huge one is how CVE-2009-3459 overflowed Acrobat’s buffer.`);
    if (![1, 2, 4, 8, 16].includes(bits)) throw new Error(`its predictor has /BitsPerComponent ${bits}, which must be 1, 2, 4, 8 or 16.`);
    if (!Number.isInteger(columns) || columns < 1) throw new Error(`its predictor has /Columns ${columns}, which can’t be.`);
    const rowBytes = Math.ceil((colors * bits * columns) / 8);
    checkBytes(rowBytes, 'A predicted row', limit);
    const pixel = Math.max(1, Math.ceil((colors * bits) / 8));
    if (predictor === 2) {
        const out = data.slice();
        if (bits === 8) for (let row = 0; row + rowBytes <= out.length; row += rowBytes) for (let i = row + pixel; i < row + rowBytes; i++) out[i] = (out[i] + out[i - pixel]) & 0xff;
        else if (bits === 16)
            for (let row = 0; row + rowBytes <= out.length; row += rowBytes)
                for (let i = row + pixel; i + 1 < row + rowBytes; i += 2) {
                    const v = (((out[i] << 8) | out[i + 1]) + ((out[i - pixel] << 8) | out[i - pixel + 1])) & 0xffff;
                    out[i] = v >> 8;
                    out[i + 1] = v & 0xff;
                }
        else {
            // Samples under a byte: each less the one before, bit field by bit field.
            const mask = (1 << bits) - 1;
            for (let row = 0; row + rowBytes <= out.length; row += rowBytes) {
                const previous = new Array<number>(colors).fill(0);
                for (let s = 0; s < columns * colors; s++) {
                    const bit = s * bits;
                    const at = row + (bit >> 3);
                    const shift = 8 - bits - (bit & 7);
                    const v = (((out[at] >> shift) & mask) + previous[s % colors]) & mask;
                    out[at] = (out[at] & ~(mask << shift)) | (v << shift);
                    previous[s % colors] = v;
                }
            }
        }
        return out;
    }
    if (predictor < 10 || predictor > 15) throw new Error(`its /Predictor is ${predictor}, which isn’t one PDF defines (1, 2, or 10 to 15).`);
    const rows = Math.floor(data.length / (rowBytes + 1));
    const out = new Uint8Array(rows * rowBytes);
    let previousAt = -1;
    for (let r = 0; r < rows; r++) {
        const at = r * (rowBytes + 1);
        const type = data[at];
        const o = r * rowBytes;
        for (let i = 0; i < rowBytes; i++) {
            const x = data[at + 1 + i];
            const left = i >= pixel ? out[o + i - pixel] : 0;
            const up = previousAt >= 0 ? out[previousAt + i] : 0;
            const upLeft = previousAt >= 0 && i >= pixel ? out[previousAt + i - pixel] : 0;
            let v: number;
            switch (type) {
                case 0:
                    v = x;
                    break;
                case 1:
                    v = x + left;
                    break;
                case 2:
                    v = x + up;
                    break;
                case 3:
                    v = x + ((left + up) >> 1);
                    break;
                case 4: {
                    const p = left + up - upLeft;
                    const pa = Math.abs(p - left);
                    const pb = Math.abs(p - up);
                    const pc = Math.abs(p - upLeft);
                    v = x + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft);
                    break;
                }
                default:
                    throw new Error(`row ${r + 1} of its PNG predictor has filter type ${type}, which PNG doesn’t have (0 to 4).`);
            }
            out[o + i] = v & 0xff;
        }
        previousAt = o;
    }
    return out;
}

/** Grows a buffer for output whose size isn't known ahead. */
class Output {
    bytes: Uint8Array;
    size = 0;
    constructor(
        hint: number,
        readonly limit: number
    ) {
        this.bytes = new Uint8Array(Math.max(256, Math.min(hint, limit)));
    }
    room(n: number) {
        if (this.size + n <= this.bytes.length) return;
        checkBytes(this.size + n, 'The decoded data', this.limit);
        const grown = new Uint8Array(Math.min(Math.max(this.bytes.length * 2, this.size + n), this.limit));
        grown.set(this.bytes.subarray(0, this.size));
        this.bytes = grown;
    }
    push(b: number) {
        this.room(1);
        this.bytes[this.size++] = b;
    }
    done(): Uint8Array {
        return this.bytes.subarray(0, this.size);
    }
}

/**
 * LZW (section 7.4.4): codes of 9 to 12 bits, most significant bit first; 256 clears the table, 257 ends the data.
 * With EarlyChange (the default), the code grows a bit one code early, as TIFF's does.
 */
export function lzwDecode(packed: Uint8Array, early: boolean, limit: number): Uint8Array {
    const out = new Output(packed.length * 3, limit);
    const suffix = new Uint8Array(4096);
    const prefix = new Uint16Array(4096);
    const length = new Uint16Array(4096);
    for (let i = 0; i < 256; i++) {
        suffix[i] = i;
        length[i] = 1;
    }
    let next = 258;
    let width = 9;
    let bitPos = 0;
    const totalBits = packed.length * 8;
    const read = (): number => {
        if (bitPos + width > totalBits) return 257;
        let v = 0;
        for (let i = 0; i < width; i++, bitPos++) v = (v << 1) | ((packed[bitPos >> 3] >> (7 - (bitPos & 7))) & 1);
        return v;
    };
    const emit = (code: number) => {
        const n = length[code];
        out.room(n);
        for (let i = n - 1, c = code; i >= 0; i--, c = prefix[c]) out.bytes[out.size + i] = suffix[c];
        out.size += n;
    };
    const first = (code: number) => {
        while (length[code] > 1) code = prefix[code];
        return suffix[code];
    };
    for (let previous = -1; ;) {
        const code = read();
        if (code === 257) break;
        if (code === 256) {
            next = 258;
            width = 9;
            previous = -1;
            continue;
        }
        if (previous < 0) {
            if (code > 255) throw new Error(`the data starts with code ${code}, which isn’t in the table yet.`);
            emit(code);
            previous = code;
            continue;
        }
        let byte: number;
        if (code < next) byte = first(code);
        else if (code === next) byte = first(previous);
        else throw new Error(`code ${code} comes before the table has it (it has ${next}).`);
        if (next < 4096) {
            suffix[next] = byte;
            prefix[next] = previous;
            length[next] = length[previous] + 1;
            next++;
        }
        emit(code);
        if (next + (early ? 1 : 0) >= 1 << width && width < 12) width++;
        previous = code;
    }
    return out.done();
}

const HEX = new Int8Array(256).fill(-1);
for (let i = 0; i < 16; i++) HEX['0123456789abcdef'.charCodeAt(i)] = HEX['0123456789ABCDEF'.charCodeAt(i)] = i;
const isWhite = (c: number) => c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32;

/** Two hex digits a byte, whitespace ignored, ">" ending it; an odd last digit is as if followed by 0 (section 7.4.2). */
function asciiHex(data: Uint8Array): [Uint8Array, string?] {
    const out = new Uint8Array(Math.ceil(data.length / 2));
    let n = 0;
    let high = -1;
    let ended = false;
    for (let i = 0; i < data.length; i++) {
        const c = data[i];
        if (c === 0x3e) {
            ended = true;
            break;
        }
        if (isWhite(c)) continue;
        const v = HEX[c];
        if (v < 0) throw new Error(`“${String.fromCharCode(c)}” at byte ${i.toLocaleString('en-US')}, which isn’t a hex digit.`);
        if (high < 0) high = v;
        else {
            out[n++] = (high << 4) | v;
            high = -1;
        }
    }
    if (high >= 0) out[n++] = high << 4;
    return [out.subarray(0, n), ended ? undefined : 'it has no “>” to end it.'];
}

/** Five characters from ! to u for each four bytes, base 85; z for four zeros; ~> ends it (section 7.4.3). */
function ascii85(data: Uint8Array): [Uint8Array, string?] {
    const out = new Uint8Array(Math.ceil((data.length * 4) / 5) * 4 + 4);
    let n = 0;
    const group: number[] = [];
    let ended = false;
    const flush = (count: number) => {
        while (group.length < 5) group.push(84);
        let v = 0;
        for (const g of group) v = v * 85 + g;
        if (v > 0xffffffff) throw new Error('a group of five is more than four bytes can hold.');
        for (let k = 0; k < count; k++) out[n++] = (v >>> (24 - 8 * k)) & 0xff;
        group.length = 0;
    };
    // Some writers start it with the "<~" PostScript does; it isn't part of PDF's, but it's harmless.
    let i = data[0] === 0x3c && data[1] === 0x7e ? 2 : 0;
    for (; i < data.length; i++) {
        const c = data[i];
        if (isWhite(c)) continue;
        if (c === 0x7e) {
            ended = true;
            break;
        }
        if (c === 0x7a && group.length === 0) {
            out.fill(0, n, n + 4);
            n += 4;
            continue;
        }
        if (c < 0x21 || c > 0x75) throw new Error(`“${String.fromCharCode(c)}” at byte ${i.toLocaleString('en-US')}, which isn’t a base-85 digit.`);
        group.push(c - 0x21);
        if (group.length === 5) flush(4);
    }
    if (group.length === 1) throw new Error('it ends with a single character of a group, which can’t stand for a byte.');
    if (group.length) flush(group.length - 1);
    return [out.subarray(0, n), ended ? undefined : 'it has no “~>” to end it.'];
}

/** A length byte, then length + 1 bytes as they are (0 to 127) or one byte 257 − length times (129 to 255); 128 ends it (section 7.4.5). */
function runLength(data: Uint8Array, limit: number): [Uint8Array, string?] {
    const out = new Output(data.length * 2, limit);
    for (let i = 0; i < data.length;) {
        const length = data[i++];
        if (length === 128) return [out.done()];
        if (length < 128) {
            const n = Math.min(length + 1, data.length - i);
            out.room(n);
            out.bytes.set(data.subarray(i, i + n), out.size);
            out.size += n;
            i += n;
        } else {
            const n = 257 - length;
            out.room(n);
            out.bytes.fill(data[i++], out.size, out.size + n);
            out.size += n;
        }
    }
    return [out.done(), 'it has no end mark (128).'];
}
