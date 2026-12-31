import { createHash } from 'node:crypto';

/**
 * Locks a Word, Excel or PowerPoint 97 to 2003 file with a password as Office does ([MS-OFFCRYPTO] 2.3.5 to 2.3.7), for
 * tests and the samples. It's written apart from what opens them (legacy-crypt.ts), its hashes are Node's, and
 * LibreOffice opens what it makes. Nothing is random, so these files are worthless as protection.
 */
const u16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];
const u32 = (v: number) => [...u16(v & 0xffff), ...u16(v >>> 16)];
const utf16 = (s: string) => Array.from({ length: s.length }, (_, i) => u16(s.charCodeAt(i))).flat();
const at16 = (d: ArrayLike<number>, p: number) => d[p] | (d[p + 1] << 8);
const at32 = (d: ArrayLike<number>, p: number) => (at16(d, p) | (at16(d, p + 2) << 16)) >>> 0;
const made = (size: number, seed: number) => Array.from({ length: size }, (_, i) => (i * 73 + seed * 41 + 7) & 0xff);
const hashed = (name: string, ...parts: ArrayLike<number>[]) => [
    ...createHash(name)
        .update(Uint8Array.from(parts.flatMap((p) => Array.from(p))))
        .digest(),
];

function rc4(key: number[], data: ArrayLike<number>): number[] {
    const s = Array.from({ length: 256 }, (_, i) => i);
    for (let i = 0, j = 0; i < 256; i++) {
        j = (j + s[i] + key[i % key.length]) % 256;
        [s[i], s[j]] = [s[j], s[i]];
    }
    let [i, j] = [0, 0];
    return Array.from(data, (v) => {
        i = (i + 1) % 256;
        j = (j + s[i]) % 256;
        [s[i], s[j]] = [s[j], s[i]];
        return v ^ s[(s[i] + s[j]) % 256];
    });
}

export interface OldLock {
    /** What the file says of how it's locked: RC4's header, or the key and the check of XOR obfuscation. */
    header: number[];
    xor: boolean;
    /** For RC4: encrypts data as a block. */
    block: (i: number, data: ArrayLike<number>) => number[];
    /** For XOR obfuscation: its 16 bytes. */
    array: number[];
    /** The properties are encrypted too. */
    properties: boolean;
}

/** The older RC4, with a 40-bit key. */
export function lockRc4(password: string): OldLock {
    const salt = made(16, 1);
    const verifier = made(16, 2);
    const part = [...hashed('md5', utf16(password)).slice(0, 5), ...salt];
    const first = hashed('md5', ...Array.from({ length: 16 }, () => part)).slice(0, 5);
    const block = (i: number, data: ArrayLike<number>) => rc4(hashed('md5', first, u32(i)), data);
    return { header: [...u16(1), ...u16(1), ...salt, ...block(0, [...verifier, ...hashed('md5', verifier)])], xor: false, block, array: [], properties: false };
}

/** RC4 by the Windows CryptoAPI. */
export function lockCryptoApi(password: string, { keyBits = 128, properties = false, cipher = 0x6801 }: { keyBits?: number; properties?: boolean; cipher?: number } = {}): OldLock {
    const salt = made(16, 3);
    const verifier = made(16, 4);
    const first = hashed('sha1', salt, utf16(password));
    const keyOf = (i: number) => {
        const key = hashed('sha1', first, u32(i)).slice(0, keyBits / 8);
        return keyBits === 40 ? [...key, ...Array<number>(11).fill(0)] : key;
    };
    const block = (i: number, data: ArrayLike<number>) => rc4(keyOf(i), data);
    const flags = properties ? 4 : 12;
    const head = [flags, 0, cipher, 0x8004, keyBits, 1, 0, 0].flatMap(u32).concat(utf16('Microsoft Enhanced Cryptographic Provider v1.0\0'));
    const check = block(0, [...verifier, ...hashed('sha1', verifier)]);
    return {
        header: [...u16(4), ...u16(2), ...u32(flags), ...u32(head.length), ...head, ...u32(16), ...salt, ...check.slice(0, 16), ...u32(20), ...check.slice(16)],
        xor: false,
        block,
        array: [],
        properties,
    };
}

/**
 * XOR obfuscation. The specification makes the key from two tables; they come down to a CRC-16 of the password (0x1021,
 * from 0xFFFF), which is how it's made here, so the tables are checked against something else.
 */
export function lockXor(password: string): OldLock {
    const chars = Array.from(password, (c) => c.charCodeAt(0));
    let key = 0xffff;
    for (const c of chars) {
        key ^= c << 8;
        for (let i = 0; i < 8; i++) key = ((key << 1) & 0xffff) ^ (key & 0x8000 ? 0x1021 : 0);
    }
    // Fifteen bits, turned by one for each byte, from the last back to the length.
    let check = 0;
    for (const c of [chars.length, ...chars].reverse()) check = (((check << 1) | (check >> 14)) & 0x7fff) ^ c;
    const fill = [0xbb, 0xff, 0xff, 0xba, 0xff, 0xff, 0xb9, 0x80, 0x00, 0xbe, 0x0f, 0x00, 0xbf, 0x0f, 0x00];
    const array = [...chars, ...fill].slice(0, 16).map((c, i) => {
        const v = c ^ (i % 2 ? key >> 8 : key % 256);
        return (v >> 1) + (v % 2) * 128;
    });
    return { header: [...u16(key), ...u16(check ^ 0xce4b)], xor: true, block: () => [], array, properties: false };
}

interface Item {
    name: string;
    data?: Uint8Array;
}

const blocks = (lock: OldLock, data: Uint8Array, size: number): number[] => {
    const out: number[] = [];
    for (let at = 0; at < data.length; at += size) for (const v of lock.block(at / size, data.subarray(at, at + size))) out.push(v);
    return out;
};

/** Puts the summary information in a stream of its own, encrypted, when the lock has it so. */
function hideProperties(items: Item[], lock: OldLock, name: string): Item[] {
    const summary = items.find((i) => i.name === '\x05SummaryInformation');
    if (!lock.properties || !summary?.data) return items;
    const body = lock.block(1, summary.data);
    const list = [...u32(1), ...u32(8), ...u32(body.length), ...u16(1), summary.name.length, 1, ...u32(0), ...utf16(summary.name), 0, 0];
    const data = [...lock.block(0, [...u32(8 + body.length), ...u32(list.length)]), ...body, ...lock.block(0, list)];
    return [...items.filter((i) => i !== summary), { name: '\x05DocumentSummaryInformation', data: new Uint8Array(0) }, { name, data: Uint8Array.from(data) }];
}

/** Word's streams: its table's has room for RC4's header at its start. */
export function lockWord<T extends Item>(items: T[], lock: OldLock): (T | Item)[] {
    const encrypt = (data: Uint8Array, plain: number) => {
        const out = Uint8Array.from(lock.xor ? data.map((v, i) => (v === 0 || v === lock.array[i % 16] ? v : v ^ lock.array[i % 16])) : blocks(lock, data, 512));
        out.set(data.subarray(0, plain));
        return out;
    };
    const done = items.map((i) => {
        if (i.name === '1Table') return { ...i, data: encrypt(i.data!, lock.xor ? 0 : lock.header.length) };
        if (i.name === 'Data') return { ...i, data: encrypt(i.data!, 0) };
        if (i.name !== 'WordDocument') return i;
        const data = i.data!.slice();
        const old = at16(data, 0) === 0xa5dc;
        data[0x0b] |= lock.xor && !old ? 0x81 : 1;
        // The check, then the key; or the size of RC4's header.
        data.set(lock.xor ? [...lock.header.slice(2), ...lock.header.slice(0, 2)] : u32(lock.header.length), 0x0e);
        return { ...i, data: encrypt(data, old ? 0x34 : 68) };
    });
    return hideProperties(done, lock, 'encryption');
}

/** What the FilePass record of a workbook holds. */
export const filePassOf = (lock: OldLock) => [...u16(lock.xor ? 0 : 1), ...lock.header];

/** A workbook's stream, which has its FilePass record in it already. */
export function lockWorkbook<T extends Item>(items: T[], lock: OldLock): (T | Item)[] {
    const done = items.map((i) => {
        if (i.name !== 'Workbook' && i.name !== 'Book') return i;
        const data = i.data!;
        const out = data.slice();
        const all = lock.xor ? [] : blocks(lock, data, 1024);
        let on = false;
        for (let at = 0; at + 4 <= data.length;) {
            const [type, size] = [at16(data, at), at16(data, at + 2)];
            if (on && ![0x809, 0x2f, 0xe1].includes(type))
                for (let k = type === 0x85 ? 4 : 0; k < size; k++) {
                    const p = at + 4 + k;
                    out[p] = lock.xor ? (((data[p] << 5) | (data[p] >> 3)) & 0xff) ^ lock.array[(at + 4 + size + k) % 16] : all[p];
                }
            if (type === 0x2f) on = true;
            at += 4 + size;
        }
        return { ...i, data: out };
    });
    return hideProperties(done, lock, 'encryption');
}

/** A presentation's streams: `objects` is where each of its objects is, but for the one that says how it's locked. */
export function lockPresentation<T extends Item>(items: T[], lock: OldLock, objects: Map<number, number>): (T | Item)[] {
    const done = items.map((i) => {
        const data = i.data!;
        const out = Array.from(data);
        const set = (at: number, block: number, size: number) => lock.block(block, data.subarray(at, at + size)).forEach((v, k) => (out[at + k] = v));
        if (i.name === 'PowerPoint Document') for (const [id, at] of objects) set(at, id, 8 + at32(data, at + 4));
        else if (i.name === 'Pictures')
            // Each part of a picture by itself: its header, its ID, a byte, and its data.
            for (let at = 0; at + 8 <= data.length;) {
                const size = at32(data, at + 4);
                set(at, 0, 8);
                set(at + 8, 0, 16);
                set(at + 24, 0, 1);
                set(at + 25, 0, size - 17);
                at += 8 + size;
            }
        else return i;
        return { ...i, data: Uint8Array.from(out) };
    });
    return hideProperties(done, lock, 'EncryptedSummary');
}
