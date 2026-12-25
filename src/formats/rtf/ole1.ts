import { guid } from '../../core/bytes';

/**
 * Objects as RTF embeds them (\objdata): OLE 1.0's layout ([MS-OLEDS] 2.2.4, "ObjectHeader" and "EmbeddedObject"): a
 * version (32 bits), a format (1 linked, 2 embedded), the class name, topic and item (each a 32-bit length and that many
 * bytes, ending in a zero), then for an embedded object its data's size and its data ("native data"), for a linked one
 * the path it links to. A "Package" object's native data is a file in an icon (Packager's layout: a 16-bit 2, the file's
 * name and the path it came from, each ending in a zero, 32 bits of kind and of length, the path again, then the
 * file's size and the file). Native data is often a compound file, whose root says its class by ID.
 *
 * Packager's layout is undocumented: as Didier Stevens's rtfdump (public domain) reads it, which was the check.
 */

export interface Ole1Object {
    format: 'linked' | 'embedded' | 'other';
    className: string;
    topic: string;
    item: string;
    /** Where the native data is in the object data, and the data. */
    nativeAt: number;
    native: Uint8Array | null;
    /** A linked object's path. */
    link: string | null;
    /** Problems with the layout, in words. */
    problems: string[];
}

export interface Package {
    label: string;
    path: string;
    tempPath: string;
    /** Where the file is in the native data. */
    at: number;
    data: Uint8Array;
}

/** Packaged files whose extension Windows runs, or opens in something that runs code. */
export const RUNS = /\.(exe|scr|com|pif|bat|cmd|vbs|vbe|js|jse|wsf|wsh|hta|ps1|lnk|jar|msi|msp|dll|cpl|reg|sct|inf|chm|url|iqy)$/i;

const ansi = new TextDecoder('windows-1252');

/** An OLE 1.0 object's header and its data, or null when it isn't one. */
export function readOle1(data: Uint8Array): Ole1Object | null {
    if (data.length < 20) return null;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    let p = 4;
    const formatId = view.getUint32(p, true);
    p += 4;
    if (formatId !== 1 && formatId !== 2) return null;
    const problems: string[] = [];
    const string = (): string | null => {
        if (p + 4 > data.length) return null;
        const n = view.getUint32(p, true);
        if (n > data.length - p - 4) return null;
        const s = data.subarray(p + 4, p + 4 + n);
        p += 4 + n;
        return ansi.decode(s).replace(/\0+$/, '');
    };
    const className = string();
    const topic = string();
    const item = string();
    if (className === null || topic === null || item === null) return null;
    if (formatId === 1) {
        // Linked: the network name, 4 reserved bytes, and how it's updated.
        const network = string();
        return { format: 'linked', className, topic, item, nativeAt: p, native: null, link: network || topic, problems };
    }
    if (p + 4 > data.length) return { format: 'embedded', className, topic, item, nativeAt: p, native: null, link: null, problems: ['It ends before its data’s size.'] };
    const size = view.getUint32(p, true);
    p += 4;
    const native = data.subarray(p, p + Math.min(size, data.length - p));
    if (size > data.length - p) problems.push(`It says its data is ${size.toLocaleString('en-US')} bytes, but ${(data.length - p).toLocaleString('en-US')} follow.`);
    else if (p + size < data.length) {
        // A presentation (the picture shown for it) can follow: OLE version, format, class name "METAFILEPICT" and the like.
        const rest = data.length - p - size;
        if (rest > 0 && !looksLikePresentation(data.subarray(p + size))) problems.push(`It has ${rest.toLocaleString('en-US')} bytes after its data that aren’t the picture shown for it.`);
    }
    return { format: 'embedded', className, topic, item, nativeAt: p, native, link: null, problems };
}

/**
 * What follows an embedded object's data: its presentation, which starts as an object header does (a version, then a
 * format: 0 for none, as Word writes in 8 bytes; 5 for a picture; 2 or 3 for others).
 */
function looksLikePresentation(data: Uint8Array): boolean {
    if (data.length < 8) return data.every((b) => b === 0);
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const format = view.getUint32(4, true);
    return format === 0 || format === 5 || format === 2 || format === 3;
}

/** A Package object's file, or null when its native data isn't laid out as one. */
export function readPackage(native: Uint8Array): Package | null {
    if (native.length < 4) return null;
    const view = new DataView(native.buffer, native.byteOffset, native.byteLength);
    let p = 2;
    const z = (): string | null => {
        const end = native.indexOf(0, p);
        if (end < 0) return null;
        const s = ansi.decode(native.subarray(p, end));
        p = end + 1;
        return s;
    };
    const label = z();
    const path = z();
    if (label === null || path === null || p + 8 > native.length) return null;
    p += 8;
    const tempPath = z();
    if (tempPath === null || p + 4 > native.length) return null;
    const size = view.getUint32(p, true);
    p += 4;
    if (size > native.length - p) return null;
    return { label, path, tempPath, at: p, data: native.subarray(p, p + size) };
}

/** A compound file's root class ID, which says what program the object is for, or null when it isn't one. */
export function compoundClass(data: Uint8Array): string | null {
    const signature = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
    if (data.length < 512 || signature.some((b, i) => data[i] !== b)) return null;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const sector = 1 << view.getUint16(30, true);
    if (sector !== 512 && sector !== 4096) return null;
    const at = (view.getUint32(48, true) + 1) * sector;
    if (at + 128 > data.length) return null;
    return guid(data, at + 80);
}

/** The URL moniker's class ID ({79EAC9E0-BAF9-11CE-8C82-00AA004BA90B}), as it's stored. */
const URL_MONIKER = [0xe0, 0xc9, 0xea, 0x79, 0xf9, 0xba, 0xce, 0x11, 0x8c, 0x82, 0x00, 0xaa, 0x00, 0x4b, 0xa9, 0x0b];

/**
 * The address a link object (OLE2Link) fetches: in its "\x01Ole" stream, a URL moniker (its class ID, a 32-bit length,
 * then the address in UTF-16). Looked for anywhere in the data, as the stream's place in the compound file varies.
 */
export function linkedUrl(data: Uint8Array): string | null {
    for (let i = 0; i + 20 <= data.length; i++) {
        if (data[i] !== 0xe0 || URL_MONIKER.some((b, k) => data[i + k] !== b)) continue;
        const n = new DataView(data.buffer, data.byteOffset + i + 16, 4).getUint32(0, true);
        const text = data.subarray(i + 20, Math.min(data.length, i + 20 + n));
        return new TextDecoder('utf-16le').decode(text).replace(/\0.*$/s, '');
    }
    return null;
}
