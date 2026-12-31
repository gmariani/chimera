/**
 * PDFs for the tests and the samples, written as a plain writer would: objects in order, a cross-reference table (or
 * stream) with every offset worked out, a trailer, and incremental updates appended after. Encryption is the
 * standard security handler's, worked out here from ISO 32000-2's algorithms on its own, apart from the reader's.
 *
 * This runs in Node without a bundler (the samples script), so it imports only modules with no imports of their own.
 */
import { aesCbcEncrypt } from '../../core/aes.ts';
import { md5 } from '../../core/md5.ts';
import { rc4 } from '../../core/rc4.ts';
import { sha256, sha384, sha512 } from '../../core/sha2.ts';

export interface PdfObject {
    num: number;
    gen?: number;
    /** The value as PDF text; a stream's dictionary without /Length, which is added. Strings made with `text()` are encrypted when the file is. */
    value: string;
    stream?: Uint8Array | string;
}

export interface PdfOptions {
    version?: string;
    /** The trailer's entries besides /Size and /Prev, e.g. "/Root 1 0 R /Info 9 0 R". */
    trailer: string;
    /** A table (the default), or an XRef stream with this object number. */
    xrefStream?: number;
    /** Objects to pack in an object stream with this number (they mustn't be streams). */
    objectStream?: { num: number; objects: number[] };
    /** RC4 (revision 3, 128-bit), AES-128 (revision 4) or AES-256 (revision 6). */
    encrypt?: 'rc4' | 'aes128' | 'aes256';
    /** The user's password, as the bytes it's hashed as; empty when it isn't given. */
    password?: Uint8Array;
    /** Bytes put in front of the header. */
    prefix?: Uint8Array;
}

const enc = new TextEncoder();
const latin1 = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const concat = (...parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
    let at = 0;
    for (const p of parts) {
        out.set(p, at);
        at += p.length;
    }
    return out;
};

/**
 * A string to put in a value, as a text string (PDFDocEncoding, or UTF-16 after its byte order mark when it has more
 * than Latin-1): written as it is, or encrypted with its object's key when the file is encrypted.
 */
export const text = (s: string) => {
    const wide = [...s].some((c) => c.charCodeAt(0) > 0x7e);
    const bytes = wide ? Uint8Array.from([0xfe, 0xff, ...[...s].flatMap((c) => [c.charCodeAt(0) >> 8, c.charCodeAt(0) & 0xff])]) : latin1(s);
    return `⟦${hex(bytes)}⟧`;
};

/** Deflate with fixed Huffman codes and no matches, in a zlib wrapper: real compressed data, plainly made. */
export function deflate(data: Uint8Array): Uint8Array {
    const out: number[] = [0x78, 0x01];
    let bits = 0;
    let count = 0;
    const put = (value: number, n: number) => {
        for (let i = 0; i < n; i++) {
            bits |= ((value >> i) & 1) << count++;
            if (count === 8) {
                out.push(bits);
                bits = count = 0;
            }
        }
    };
    const code = (value: number, n: number) => {
        let reversed = 0;
        for (let i = 0; i < n; i++) reversed |= ((value >> i) & 1) << (n - 1 - i);
        put(reversed, n);
    };
    put(1, 1);
    put(1, 2);
    for (const b of data)
        if (b < 144) code(0x30 + b, 8);
        else code(0x190 + b - 144, 9);
    code(0, 7);
    if (count) out.push(bits);
    let [a, b2] = [1, 0];
    for (const v of data) {
        a = (a + v) % 65521;
        b2 = (b2 + a) % 65521;
    }
    const adler = ((b2 << 16) | a) >>> 0;
    out.push(adler >>> 24, (adler >> 16) & 0xff, (adler >> 8) & 0xff, adler & 0xff);
    return Uint8Array.from(out);
}

/** PNG's "up" predictor (type 2) over rows of `columns` bytes, as an XRef stream's /DecodeParms says. */
function predictUp(data: Uint8Array, columns: number): Uint8Array {
    const rows = data.length / columns;
    const out = new Uint8Array(rows * (columns + 1));
    for (let r = 0; r < rows; r++) {
        out[r * (columns + 1)] = 2;
        for (let i = 0; i < columns; i++) out[r * (columns + 1) + 1 + i] = (data[r * columns + i] - (r ? data[(r - 1) * columns + i] : 0)) & 0xff;
    }
    return out;
}

const PAD = Uint8Array.from([
    0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08, 0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);
export const FILE_ID = Uint8Array.from({ length: 16 }, (_, i) => (i * 37 + 11) & 0xff);
export const OWNER_PASSWORD = 'owner';
/** Print, copy, and the rest: everything but changing it (bit 4). */
const PERMISSIONS = -4 & ~(1 << 3);

/** ISO 32000-2's Algorithm 2.B, for revision 6. */
function hash6(password: Uint8Array, salt: Uint8Array, user: Uint8Array): Uint8Array {
    let k = sha256(concat(password, salt, user));
    let e: Uint8Array = new Uint8Array(0);
    for (let round = 1; round <= 64 || e[e.length - 1] > round - 33; round++) {
        const one = concat(password, k, user);
        const k1 = new Uint8Array(one.length * 64);
        for (let i = 0; i < 64; i++) k1.set(one, i * one.length);
        e = aesCbcEncrypt(k.subarray(0, 16), k.subarray(16, 32), k1);
        let big = 0;
        for (let i = 0; i < 16; i++) big = (big * 256 + e[i]) % 3;
        k = big === 0 ? sha256(e) : big === 1 ? sha384(e) : sha512(e);
    }
    return k.subarray(0, 32);
}

interface Crypt {
    dict: string;
    string(data: Uint8Array, num: number, gen: number): Uint8Array;
    stream(data: Uint8Array, num: number, gen: number): Uint8Array;
}

function security(kind: 'rc4' | 'aes128' | 'aes256', user: Uint8Array = new Uint8Array(0)): Crypt {
    const p = new Uint8Array(4);
    new DataView(p.buffer).setInt32(0, PERMISSIONS, true);
    if (kind !== 'aes256') {
        // Revisions 3 and 4, 128 bits: /O from the owner's password (Algorithm 3), the key and /U from the user's (Algorithms 2 and 5).
        const padded = concat(user, PAD).slice(0, 32);
        let h = md5(concat(enc.encode(OWNER_PASSWORD), PAD.subarray(0, 32 - OWNER_PASSWORD.length)));
        for (let i = 0; i < 50; i++) h = md5(h);
        let o: Uint8Array = padded.slice();
        for (let i = 0; i <= 19; i++)
            o = rc4(
                h.map((b) => b ^ i),
                o
            );
        let key = md5(concat(padded, o, p, FILE_ID));
        for (let i = 0; i < 50; i++) key = md5(key);
        let u: Uint8Array = md5(concat(PAD, FILE_ID));
        for (let i = 0; i <= 19; i++)
            u = rc4(
                key.map((b) => b ^ i),
                u
            );
        const objectKey = (num: number, gen: number) => md5(concat(key, Uint8Array.of(num & 0xff, (num >> 8) & 0xff, (num >> 16) & 0xff, gen & 0xff, gen >> 8))).subarray(0, 16);
        const both = (data: Uint8Array, num: number, gen: number) => rc4(objectKey(num, gen), data);
        if (kind === 'aes128') {
            const salted = (num: number, gen: number) => md5(concat(key, Uint8Array.of(num & 0xff, (num >> 8) & 0xff, (num >> 16) & 0xff, gen & 0xff, gen >> 8, 0x73, 0x41, 0x6c, 0x54)));
            const aes = (data: Uint8Array, num: number, gen: number) => {
                const iv = Uint8Array.from({ length: 16 }, (_, i) => (num * 17 + i * 3) & 0xff);
                const pad = 16 - (data.length % 16);
                return concat(iv, aesCbcEncrypt(salted(num, gen), iv, concat(data, new Uint8Array(pad).fill(pad))));
            };
            return {
                dict: `<< /Filter /Standard /V 4 /R 4 /P ${PERMISSIONS} /O <${hex(o)}> /U <${hex(concat(u, new Uint8Array(16)))}> /CF << /StdCF << /CFM /AESV2 /AuthEvent /DocOpen /Length 16 >> >> /StmF /StdCF /StrF /StdCF >>`,
                string: aes,
                stream: aes,
            };
        }
        return { dict: `<< /Filter /Standard /V 2 /R 3 /Length 128 /P ${PERMISSIONS} /O <${hex(o)}> /U <${hex(concat(u, new Uint8Array(16)))}> >>`, string: both, stream: both };
    }
    // Revision 6, AES-256 (Algorithms 8, 9 and 10), with salts and a key fixed here so the file comes out the same each time.
    const fileKey = Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + 3) & 0xff);
    const salts = Uint8Array.from({ length: 32 }, (_, i) => (i * 13 + 5) & 0xff);
    const [uv, uk, ov, ok] = [0, 8, 16, 24].map((at) => salts.subarray(at, at + 8));
    const empty = new Uint8Array(0);
    const zero = new Uint8Array(16);
    const u = concat(hash6(user, uv, empty), uv, uk);
    const ue = aesCbcEncrypt(hash6(user, uk, empty), zero, fileKey);
    const owner = enc.encode(OWNER_PASSWORD);
    const o = concat(hash6(owner, ov, u), ov, ok);
    const oe = aesCbcEncrypt(hash6(owner, ok, u), zero, fileKey);
    const perms = aesCbcEncrypt(fileKey, zero, concat(p, Uint8Array.of(0xff, 0xff, 0xff, 0xff, 0x54, 0x61, 0x64, 0x62, 1, 2, 3, 4)));
    let counter = 0;
    const aes = (data: Uint8Array) => {
        const iv = Uint8Array.from({ length: 16 }, (_, i) => (counter * 17 + i * 3) & 0xff);
        counter++;
        const pad = 16 - (data.length % 16);
        return concat(iv, aesCbcEncrypt(fileKey, iv, concat(data, new Uint8Array(pad).fill(pad))));
    };
    return {
        dict: `<< /Filter /Standard /V 5 /R 6 /Length 256 /P ${PERMISSIONS} /O <${hex(o)}> /U <${hex(u)}> /OE <${hex(oe)}> /UE <${hex(ue)}> /Perms <${hex(perms)}> /CF << /StdCF << /CFM /AESV3 /AuthEvent /DocOpen /Length 32 >> >> /StmF /StdCF /StrF /StdCF >>`,
        string: aes,
        stream: aes,
    };
}

/** The objects written out, with the offsets of each. */
function body(objects: PdfObject[], start: number, crypt: Crypt | null): { bytes: Uint8Array; offsets: Map<number, [number, number]> } {
    const parts: Uint8Array[] = [];
    const offsets = new Map<number, [number, number]>();
    let at = start;
    for (const o of objects) {
        const gen = o.gen ?? 0;
        const value = o.value.replace(/⟦([0-9a-f]*)⟧/g, (_, h: string) => {
            const plain = Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
            if (crypt) return `<${hex(crypt.string(plain, o.num, gen))}>`;
            return `(${Array.from(plain, (b) => (b === 0x28 || b === 0x29 || b === 0x5c ? `\\${String.fromCharCode(b)}` : b < 32 || b > 126 ? `\\${b.toString(8).padStart(3, '0')}` : String.fromCharCode(b))).join('')})`;
        });
        let piece: Uint8Array;
        if (o.stream !== undefined) {
            let data = typeof o.stream === 'string' ? latin1(o.stream) : o.stream;
            if (crypt && !/\/Type\s*\/XRef/.test(value)) data = crypt.stream(data, o.num, gen);
            piece = concat(latin1(`${o.num} ${gen} obj\n${value.replace(/^<</, `<< /Length ${data.length}`)}\nstream\n`), data, latin1('\nendstream\nendobj\n'));
        } else piece = latin1(`${o.num} ${gen} obj\n${value}\nendobj\n`);
        offsets.set(o.num, [at, gen]);
        parts.push(piece);
        at += piece.length;
    }
    return { bytes: concat(...parts), offsets };
}

/** A cross-reference table for `offsets` (and object 0, free), then the trailer, startxref and %%EOF. */
function table(offsets: Map<number, [number, number]>, at: number, trailer: string, size: number, prev?: number, first = false): Uint8Array {
    const nums = [...offsets.keys()].sort((a, b) => a - b);
    let out = 'xref\n';
    if (first) {
        out += `0 ${size}\n0000000000 65535 f\r\n`;
        for (let i = 1; i < size; i++) {
            const e = offsets.get(i);
            out += e ? `${String(e[0]).padStart(10, '0')} ${String(e[1]).padStart(5, '0')} n\r\n` : '0000000000 00001 f\r\n';
        }
    } else
        for (const num of nums) {
            const [offset, gen] = offsets.get(num)!;
            out += `${num} 1\n${String(offset).padStart(10, '0')} ${String(gen).padStart(5, '0')} n\r\n`;
        }
    out += `trailer\n<< /Size ${size} ${trailer}${prev !== undefined ? ` /Prev ${prev}` : ''} >>\nstartxref\n${at}\n%%EOF\n`;
    return latin1(out);
}

/** A whole PDF. */
export function buildPdf(objects: PdfObject[], options: PdfOptions): Uint8Array {
    const version = options.version ?? '1.7';
    const prefix = options.prefix ?? new Uint8Array(0);
    const header = concat(prefix, latin1(`%PDF-${version}\n%\xe2\xe3\xcf\xd3\n`));
    const crypt = options.encrypt ? security(options.encrypt, options.password) : null;
    let list = [...objects];
    let trailer = options.trailer;
    const encryptNum = crypt ? Math.max(...objects.map((o) => o.num), options.objectStream?.num ?? 0, options.xrefStream ?? 0) + 1 : 0;
    if (crypt) {
        trailer += ` /Encrypt ${encryptNum} 0 R /ID [<${hex(FILE_ID)}> <${hex(FILE_ID)}>]`;
    } else trailer += ` /ID [<${hex(FILE_ID)}> <${hex(FILE_ID)}>]`;

    // An object stream: the packed objects' numbers and places, then the objects.
    const packed = new Map<number, number>();
    if (options.objectStream) {
        const inside = list.filter((o) => options.objectStream!.objects.includes(o.num));
        list = list.filter((o) => !options.objectStream!.objects.includes(o.num));
        let pairs = '';
        let bodies = '';
        inside.forEach((o, i) => {
            pairs += `${o.num} ${bodies.length} `;
            bodies += `${o.value.replace(/⟦([0-9a-f]*)⟧/g, (_, h: string) => `<${h}>`)}\n`;
            packed.set(o.num, i);
        });
        const data = latin1(pairs + bodies);
        list.push({ num: options.objectStream.num, value: `<< /Type /ObjStm /N ${inside.length} /First ${pairs.length} /Filter /FlateDecode >>`, stream: deflate(data) });
    }
    const all = crypt ? [...list, { num: encryptNum, value: crypt.dict }] : list;
    // The Encrypt dictionary's own strings aren't encrypted: written with a null security so they stay as they are.
    const main = body(
        all.filter((o) => o.num !== encryptNum),
        header.length,
        crypt
    );
    const encryptPart = crypt ? body([{ num: encryptNum, value: crypt.dict }], header.length + main.bytes.length, null) : null;
    const offsets = new Map([...main.offsets, ...(encryptPart?.offsets ?? [])]);
    const bodyBytes = concat(main.bytes, encryptPart?.bytes ?? new Uint8Array(0));
    const xrefAt = header.length + bodyBytes.length;
    const size = Math.max(...offsets.keys(), ...packed.keys(), options.xrefStream ?? 0) + 1;
    if (options.xrefStream === undefined) return concat(header, bodyBytes, table(offsets, xrefAt, trailer, size, undefined, true));

    // An XRef stream: 1 byte of type, 4 of offset (or object stream), 1 of generation (or index); PNG-predicted rows.
    offsets.set(options.xrefStream, [xrefAt, 0]);
    const rows = new Uint8Array(size * 6);
    for (let i = 0; i < size; i++) {
        const e = offsets.get(i);
        const index = packed.get(i);
        const [type, field2, field3] = e ? [1, e[0], e[1]] : index !== undefined ? [2, options.objectStream!.num, index] : [0, 0, i === 0 ? 255 : 0];
        rows.set([type, field2 >>> 24, (field2 >> 16) & 0xff, (field2 >> 8) & 0xff, field2 & 0xff, field3], i * 6);
    }
    const xref = body(
        [
            {
                num: options.xrefStream,
                value: `<< /Type /XRef /Size ${size} /W [1 4 1] ${trailer} /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 6 >> >>`,
                stream: deflate(predictUp(rows, 6)),
            },
        ],
        xrefAt,
        null
    );
    return concat(header, bodyBytes, xref.bytes, latin1(`startxref\n${xrefAt}\n%%EOF\n`));
}

/** `base` with an incremental update appended: `objects` added or replacing theirs, and a table pointing back. */
export function updatePdf(base: Uint8Array, objects: PdfObject[], trailer: string): Uint8Array {
    const text = new TextDecoder('latin1').decode(base);
    const prev = Number(/startxref\s+(\d+)\s+%%EOF\s*$/.exec(text)![1]);
    const size = Math.max(Number(/\/Size (\d+)/.exec(text.slice(text.lastIndexOf('trailer')))?.[1] ?? 0), ...objects.map((o) => o.num + 1));
    const added = body(objects, base.length, null);
    return concat(base, added.bytes, table(added.offsets, base.length + added.bytes.length, `${trailer} /ID [<${hex(FILE_ID)}> <${hex(FILE_ID)}>]`, size, prev));
}

/** The objects of a small, plain document: a catalog, two pages of text in Helvetica, the document information. */
export function plainDocument(pages = ['Hello from Chimera.', 'The second page.']): PdfObject[] {
    const kids = pages.map((_, i) => `${3 + i * 2} 0 R`).join(' ');
    const objects: PdfObject[] = [
        { num: 1, value: '<< /Type /Catalog /Pages 2 0 R >>' },
        { num: 2, value: `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} /MediaBox [0 0 612 792] >>` },
    ];
    pages.forEach((line, i) => {
        const content = `BT /F1 24 Tf 72 700 Td (${line.replace(/[()\\]/g, (c) => `\\${c}`)}) Tj ET`;
        objects.push(
            { num: 3 + i * 2, value: `<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 ${3 + pages.length * 2} 0 R >> >> /Contents ${4 + i * 2} 0 R >>` },
            { num: 4 + i * 2, value: '<< /Filter /FlateDecode >>', stream: deflate(latin1(content)) }
        );
    });
    objects.push(
        { num: 3 + pages.length * 2, value: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>' },
        { num: 4 + pages.length * 2, value: `<< /Title ${text('Chimera sample')} /Producer ${text('Chimera’s sample generator')} /CreationDate ${text('D:20261128120000Z')} >>` }
    );
    return objects;
}
