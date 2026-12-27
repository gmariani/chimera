/**
 * ISO 9660 (ECMA-119), the file system of CDs and DVDs, as an image of the disc's 2,048-byte sectors (.iso): what tells
 * one from other bytes, and where its parts are. The parser (index.ts) names them.
 *
 * Sectors 0 to 15 are the system area, left to the system (a hybrid image's boot sector, for one). From sector 16, the
 * volume descriptors, each a sector starting with a type and "CD001": the primary one (type 1), supplementary ones
 * (type 2: Joliet's, for Windows' long names, in UCS-2), a boot record (type 0: El Torito's, for booting from the disc),
 * and the terminator (255). Each primary or supplementary descriptor names a root directory and the path tables (every
 * directory, listed in order, as DOS reads them). A directory is a run of records, each a file or a directory: where
 * its data is, its size, flags, date and name ("README.TXT;1"). A record never crosses a sector; a 0 where one would
 * start means the rest of the sector is empty. The numbers are stored twice, little-endian then big-endian ("both").
 *
 * Joliet: Microsoft's "Joliet Specification" (1995). Rock Ridge's names (the NM entries in a record's system use area,
 * after SUSP's SP marker): IEEE P1282, and SUSP P1281. El Torito: the "El Torito" Bootable CD-ROM Format Specification
 * 1.0 (Phoenix and IBM, 1995). UDF's volume recognition sequence after the terminator (BEA01, NSR02 or NSR03, TEA01):
 * ECMA-167.
 */

export const SECTOR = 2048;
export const SYSTEM_AREA = 16;
/** Descriptors read, at most, before the terminator: real discs have 3 or 4. */
const MOST_DESCRIPTORS = 64;

const STANDARD_ID = 'CD001';
const ascii = (d: Uint8Array, at: number, n: number) => String.fromCharCode(...d.subarray(at, at + n));
const le16 = (d: Uint8Array, at: number) => d[at] | (d[at + 1] << 8);
const le32 = (d: Uint8Array, at: number) => (d[at] | (d[at + 1] << 8) | (d[at + 2] << 16) | (d[at + 3] << 24)) >>> 0;
const be16 = (d: Uint8Array, at: number) => (d[at] << 8) | d[at + 1];
const be32 = (d: Uint8Array, at: number) => ((d[at] << 24) | (d[at + 1] << 16) | (d[at + 2] << 8) | d[at + 3]) >>> 0;

/** A number stored both ways: its little-endian half, and whether the big-endian half agrees. */
export function both32(d: Uint8Array, at: number): { value: number; agrees: boolean } {
    const value = le32(d, at);
    return { value, agrees: be32(d, at + 4) === value };
}
export function both16(d: Uint8Array, at: number): { value: number; agrees: boolean } {
    const value = le16(d, at);
    return { value, agrees: be16(d, at + 2) === value };
}
export { le16, le32, be16, be32 };

export interface Descriptor {
    at: number;
    type: number;
    version: number;
    /** For types 1 and 2: Joliet's escape sequences, when a supplementary one is Joliet's (level 1, 2 or 3). */
    joliet?: 1 | 2 | 3;
    /** UDF's recognition sequence, after the terminator: BEA01, NSR02, NSR03, TEA01 (and BOOT2, CDW02). */
    udf?: string;
}

/** The descriptors from sector 16: up to the terminator, then UDF's recognition sequence if it follows. */
export function descriptors(data: Uint8Array): Descriptor[] | null {
    const out: Descriptor[] = [];
    let terminated = false;
    for (let i = 0; i < MOST_DESCRIPTORS; i++) {
        const at = (SYSTEM_AREA + i) * SECTOR;
        if (at + SECTOR > data.length) break;
        const id = ascii(data, at + 1, 5);
        if (!terminated && id === STANDARD_ID) {
            const type = data[at];
            const d: Descriptor = { at, type, version: data[at + 6] };
            if (type === 2) {
                const escape = ascii(data, at + 88, 3);
                const level = { '%/@': 1, '%/C': 2, '%/E': 3 }[escape] as 1 | 2 | 3 | undefined;
                if (level) d.joliet = level;
            }
            out.push(d);
            if (type === 255) terminated = true;
            continue;
        }
        if (terminated && /^(BEA01|NSR02|NSR03|TEA01|BOOT2|CDW02)$/.test(id) && data[at] === 0) {
            out.push({ at, type: -1, version: data[at + 6], udf: id });
            if (id === 'TEA01') break;
            continue;
        }
        break;
    }
    return out.length && out[0].type !== 255 && out.some((d) => d.type === 1) ? out : null;
}

/** An image of an ISO 9660 disc: CD001 at sector 16, and a primary volume descriptor before the terminator. */
export function sniffIso(data: Uint8Array): boolean {
    if (data.length < (SYSTEM_AREA + 1) * SECTOR || ascii(data, SYSTEM_AREA * SECTOR + 1, 5) !== STANDARD_ID) return false;
    return descriptors(data) !== null;
}

export interface DirectoryRecord {
    at: number;
    length: number;
    /** How many blocks at the start of its extent its extended attribute record takes. */
    extendedLength: number;
    extent: number;
    /** The block its contents start in: past the extended attributes. */
    start: number;
    size: number;
    /** Whether each of the two numbers' big-endian halves agrees with its little-endian one. */
    agrees: boolean;
    date: Uint8Array;
    flags: number;
    unitSize: number;
    gap: number;
    volume: number;
    /** As stored: "." and ".." are 0 and 1. */
    rawName: Uint8Array;
    systemUse: Uint8Array;
}

export const FLAG = { hidden: 0x01, directory: 0x02, associated: 0x04, record: 0x08, protection: 0x10, multiExtent: 0x80 };

/** The record at `at`, or null when its length doesn't fit (or is 0: the rest of the sector is empty). */
export function directoryRecord(data: Uint8Array, at: number, limit: number): DirectoryRecord | null {
    const length = data[at];
    if (!length || length < 34 || at + length > limit || at + length > data.length) return null;
    const nameLength = data[at + 32];
    if (33 + nameLength > length) return null;
    const extent = both32(data, at + 2);
    const size = both32(data, at + 10);
    const systemUse = 33 + nameLength + (nameLength % 2 === 0 ? 1 : 0);
    return {
        at,
        length,
        extendedLength: data[at + 1],
        extent: extent.value,
        start: extent.value + data[at + 1],
        size: size.value,
        agrees: extent.agrees && size.agrees,
        date: data.subarray(at + 18, at + 25),
        flags: data[at + 25],
        unitSize: data[at + 26],
        gap: data[at + 27],
        volume: both16(data, at + 28).value,
        rawName: data.subarray(at + 33, at + 33 + nameLength),
        systemUse: data.subarray(at + Math.min(systemUse, length), at + length),
    };
}

/** A record's name, decoded: "." and ".." for 0 and 1; UCS-2 for Joliet; otherwise as stored, its ";1" kept. */
export function recordName(raw: Uint8Array, joliet: boolean): string {
    if (raw.length === 1 && raw[0] <= 1) return raw[0] === 0 ? '.' : '..';
    if (!joliet) return String.fromCharCode(...raw);
    let s = '';
    for (let i = 0; i + 1 < raw.length; i += 2) s += String.fromCharCode((raw[i] << 8) | raw[i + 1]);
    return s;
}

/** The name without its version (";1") and, for a name with no extension, the lone "." ISO 9660 makes it end in. */
export const plainName = (name: string): string => name.replace(/;\d+$/, '').replace(/\.$/, '');

/**
 * A record's system use areas (SUSP): its own (after `skip` bytes, SP's count), then each continuation area its CE
 * entries point to (block, offset, length), as many as 8 deep: where long Rock Ridge names go on.
 */
export function systemUseAreas(data: Uint8Array, use: Uint8Array, skip: number, block: number): { areas: Uint8Array[]; continuations: { at: number; length: number }[] } {
    const areas = [use.subarray(skip)];
    const continuations: { at: number; length: number }[] = [];
    for (let i = 0; i < areas.length && i < 8; i++) {
        const area = areas[i];
        for (let at = 0; at + 4 <= area.length;) {
            const length = area[at + 2];
            if (length < 4 || at + length > area.length) break;
            if (area[at] === 0x43 && area[at + 1] === 0x45 && length >= 28) {
                const from = both32(area, at + 4).value * block + both32(area, at + 12).value;
                const size = both32(area, at + 20).value;
                if (from + size <= data.length && size <= SECTOR) {
                    areas.push(data.subarray(from, from + size));
                    continuations.push({ at: from, length: size });
                }
            }
            if (area[at] === 0x53 && area[at + 1] === 0x54) break;
            at += length;
        }
    }
    return { areas, continuations };
}

/** Rock Ridge's name for a record, from the NM entries in its system use areas, if it has one. */
export function rockRidgeName(areas: Uint8Array[]): string | null {
    const parts: Uint8Array[] = [];
    for (const area of areas) {
        for (let at = 0; at + 4 <= area.length;) {
            const length = area[at + 2];
            if (length < 4 || at + length > area.length) break;
            // NM: a flags byte (1: continued in the next NM; 2 and 4: "." and ".."), then the name.
            if (area[at] === 0x4e && area[at + 1] === 0x4d && !(area[at + 4] & 6)) parts.push(area.subarray(at + 5, at + length));
            if (area[at] === 0x53 && area[at + 1] === 0x54) break;
            at += length;
        }
    }
    const name = new TextDecoder().decode(new Uint8Array(parts.flatMap((p) => [...p])));
    return name || null;
}

/** The size of CD-ROM XA's attributes, which come first in a record's system use area. */
export const XA_SIZE = 14;

/** Whether CD-ROM XA's attributes are at `at`: 14 bytes, “XA” at the seventh. */
export const xaAt = (data: Uint8Array, at: number, end: number) => at + XA_SIZE <= end && data[at + 6] === 0x58 && data[at + 7] === 0x41;

/** Where SUSP's entries start in the root's "." record, which SP's count isn't for: after CD-ROM XA's attributes, where it has them. */
export const rootSkip = (use: Uint8Array) => (xaAt(use, 0, use.length) ? XA_SIZE : 0);

/**
 * SUSP's SP entry at the start of the root's "." record (after CD-ROM XA's attributes, where it has them: SUSP 5.3):
 * Rock Ridge (or another extension) is in use, with this many bytes to skip in each record.
 */
export function suspSkip(all: Uint8Array): number | null {
    const use = all.subarray(rootSkip(all));
    return use.length >= 7 && use[0] === 0x53 && use[1] === 0x50 && use[2] === 7 && use[4] === 0xbe && use[5] === 0xef ? use[6] : null;
}

/** A 7-byte recording date: years since 1900, month, day, hour, minute, second, and its offset from UTC in quarter hours. */
export function recordDate(d: Uint8Array): string | null {
    if (d.every((b) => !b)) return null;
    const pad = (n: number) => String(n).padStart(2, '0');
    const offset = (d[6] << 24) >> 24;
    const sign = offset < 0 ? '-' : '+';
    const minutes = Math.abs(offset) * 15;
    return `${1900 + d[0]}-${pad(d[1])}-${pad(d[2])} ${pad(d[3])}:${pad(d[4])}:${pad(d[5])} UTC${sign}${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

/** A 17-byte descriptor date: "YYYYMMDDHHMMSScc" in ASCII and the same offset; all zeros (or "0"s) when not given. */
export function volumeDate(d: Uint8Array, at: number): string | null {
    const digits = ascii(d, at, 16);
    if (!/^\d{16}$/.test(digits) || /^0+$/.test(digits)) return null;
    const offset = (d[at + 16] << 24) >> 24;
    const sign = offset < 0 ? '-' : '+';
    const minutes = Math.abs(offset) * 15;
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)} ${digits.slice(8, 10)}:${digits.slice(10, 12)}:${digits.slice(12, 14)} UTC${sign}${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

export interface PathTableRecord {
    at: number;
    length: number;
    extent: number;
    extendedLength: number;
    parent: number;
    name: Uint8Array;
}

/** A path table, as stored: little-endian (the L table) or big-endian (the M table). Null when its records don't fit. */
export function pathTable(data: Uint8Array, at: number, size: number, bigEndian: boolean, most: number): PathTableRecord[] | null {
    if (at + size > data.length) return null;
    const out: PathTableRecord[] = [];
    for (let p = at; p < at + size;) {
        const n = data[p];
        if (!n) break;
        const length = 8 + n + (n % 2);
        if (p + 8 + n > at + size || out.length >= most) return null;
        out.push({
            at: p,
            length,
            extendedLength: data[p + 1],
            extent: bigEndian ? be32(data, p + 2) : le32(data, p + 2),
            parent: bigEndian ? be16(data, p + 6) : le16(data, p + 6),
            name: data.subarray(p + 8, p + 8 + n),
        });
        p += length;
    }
    return out;
}
