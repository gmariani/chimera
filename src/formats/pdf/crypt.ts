import { aesCbcDecrypt, aesCbcEncrypt } from '../../core/aes';
import { md5 } from '../../core/md5';
import { rc4 } from '../../core/rc4';
import { sha256, sha384, sha512 } from '../../core/sha2';
import { Dict, Str, type Value } from './syntax';

/**
 * PDF's standard security handler (ISO 32000-2:2020 section 7.6.4, which keeps 32000-1's revisions 2 to 4 and adds
 * Adobe's AES-256, revisions 5 and 6). A file is encrypted with a key made from the user's password; the trailer's
 * /Encrypt dictionary holds what's needed to check a password and make the key: /O and /U (hashes of the owner's and
 * user's passwords), /P (what the user may do), and for AES-256, /OE and /UE (the key, encrypted with each password).
 *
 * Revisions 2 to 4 make each object's key from the file's key and the object's number (Algorithm 1), and encrypt
 * with RC4 or AES-128; revisions 5 and 6 use the file's key for everything, with AES-256.
 *
 * Most encrypted files have an empty user password: they open without asking, and the encryption only stops a
 * scanner reading their strings and streams as they're stored. Malware does it for that. So the empty password is
 * tried as the user's, then as the owner's.
 */

/** Algorithm 2's padding for passwords: 32 bytes from the spec. */
const PAD = Uint8Array.from([
    0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08, 0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);

export type CryptMethod = 'None' | 'V2' | 'AESV2' | 'AESV3';

export interface Security {
    filter: string;
    subFilter: string | null;
    v: number;
    r: number;
    /** The key's length, in bytes. */
    keyLength: number;
    p: number;
    encryptMetadata: boolean;
    stringMethod: CryptMethod | string;
    streamMethod: CryptMethod | string;
    fileMethod: CryptMethod | string;
    /** The crypt filters it names, by name, for streams that pick one with a Crypt filter. */
    filters: Map<string, CryptMethod | string>;
    /** The file's key, once a password opened it. */
    key: Uint8Array | null;
    /** Which empty password opened it. */
    opened: 'user' | 'owner' | null;
    /** Why it couldn't be opened, or what's odd about how it's encrypted. */
    problem?: string;
    /** /Perms (AES-256) disagrees with /P: the permissions were changed after it was encrypted. */
    permsMismatch?: boolean;
}

const bytes = (v: Value | undefined) => (v instanceof Str ? v.bytes : new Uint8Array(0));
const concat = (...parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
    let at = 0;
    for (const p of parts) {
        out.set(p, at);
        at += p.length;
    }
    return out;
};
const le32 = (v: number) => Uint8Array.from([v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]);
const same = (a: Uint8Array, b: Uint8Array, length: number) => {
    if (a.length < length || b.length < length) return false;
    for (let i = 0; i < length; i++) if (a[i] !== b[i]) return false;
    return true;
};
const padded = (password: Uint8Array) => concat(password.subarray(0, 32), PAD.subarray(0, 32 - Math.min(32, password.length)));

/** What each bit of /P allows (table 22), from bit 3. */
export const PERMISSIONS: [number, string][] = [
    [3, 'print'],
    [4, 'change it'],
    [5, 'copy its text and pictures'],
    [6, 'add notes and fill in forms'],
    [9, 'fill in forms'],
    [10, 'extract for accessibility'],
    [11, 'insert, rotate or delete pages'],
    [12, 'print at full quality'],
];

/** Reads the /Encrypt dictionary, and opens it with an empty password when one does. `id` is the first of the trailer's /ID. */
export function openSecurity(encrypt: Dict, id: Uint8Array, get: (v: Value | undefined) => Value | undefined): Security {
    const num = (key: string, fallback: number) => {
        const v = get(encrypt.get(key));
        return typeof v === 'number' ? v : fallback;
    };
    const name = (v: Value | undefined) => {
        const r = get(v);
        return r && typeof r === 'object' && 'value' in r && typeof r.value === 'string' ? r.value : null;
    };
    const v = num('V', 0);
    const r = num('R', 0);
    const filter = name(encrypt.get('Filter')) ?? '';
    const security: Security = {
        filter,
        subFilter: name(encrypt.get('SubFilter')),
        v,
        r,
        keyLength: v === 1 ? 5 : v >= 5 ? 32 : Math.floor(num('Length', 40) / 8),
        p: num('P', 0) | 0,
        encryptMetadata: get(encrypt.get('EncryptMetadata')) !== false,
        stringMethod: 'V2',
        streamMethod: 'V2',
        fileMethod: 'V2',
        filters: new Map(),
        key: null,
        opened: null,
    };
    if (filter !== 'Standard') {
        security.problem = `It’s encrypted by the ${filter || 'unnamed'} security handler, not the standard one: ${
            filter === 'Adobe.PubSec' ? 'it opens only with the recipient’s private key (it’s encrypted to a certificate)' : 'only the program that made it can open it'
        }.`;
        return security;
    }
    if (v === 4 || v >= 5) {
        // Crypt filters (section 7.6.5): each names how it encrypts; /StmF, /StrF and /EFF pick one for streams, strings and embedded files.
        const cf = get(encrypt.get('CF'));
        if (cf instanceof Dict)
            for (const e of cf.entries) {
                const d = get(e.value);
                if (d instanceof Dict) security.filters.set(e.key, name(d.get('CFM')) ?? 'None');
            }
        const pick = (key: string, fallback: string) => {
            const which = name(encrypt.get(key)) ?? fallback;
            return which === 'Identity' ? 'None' : (security.filters.get(which) ?? `the crypt filter “${which}”, which /CF doesn’t define`);
        };
        security.streamMethod = pick('StmF', 'Identity');
        security.stringMethod = pick('StrF', 'Identity');
        security.fileMethod = encrypt.has('EFF') ? pick('EFF', 'Identity') : security.streamMethod;
    }
    if (![1, 2, 4, 5].includes(v)) {
        security.problem = `Its /V is ${v}, an encryption algorithm PDF doesn’t define (1, 2, 4 and 5 are).`;
        return security;
    }
    if (security.keyLength < 5 || security.keyLength > 32) {
        security.problem = `Its key is said to be ${security.keyLength * 8} bits, which can’t be (40 to 128, or 256).`;
        return security;
    }
    const o = bytes(get(encrypt.get('O')));
    const u = bytes(get(encrypt.get('U')));
    const empty = new Uint8Array(0);

    if (r >= 5) {
        if (o.length < 48 || u.length < 48) {
            security.problem = 'Its /O and /U are too short for AES-256 (48 bytes each): it can’t be opened.';
            return security;
        }
        const hash = (password: Uint8Array, salt: Uint8Array, user: Uint8Array) => (r === 5 ? sha256(concat(password, salt, user)) : hash2B(password, salt, user));
        const ue = bytes(get(encrypt.get('UE')));
        const oe = bytes(get(encrypt.get('OE')));
        const zero = new Uint8Array(16);
        if (same(hash(empty, u.subarray(32, 40), empty), u, 32) && ue.length >= 32) {
            security.key = aesCbcDecrypt(hash(empty, u.subarray(40, 48), empty), zero, ue.subarray(0, 32));
            security.opened = 'user';
        } else if (same(hash(empty, o.subarray(32, 40), u.subarray(0, 48)), o, 32) && oe.length >= 32) {
            security.key = aesCbcDecrypt(hash(empty, o.subarray(40, 48), u.subarray(0, 48)), zero, oe.subarray(0, 32));
            security.opened = 'owner';
        }
        // /Perms: /P again, encrypted with the key, so changing /P is found out (Algorithm 13).
        const perms = bytes(get(encrypt.get('Perms')));
        if (security.key && perms.length >= 16) {
            const plain = aesCbcDecrypt(security.key, zero, perms.subarray(0, 16));
            if (plain[9] === 0x61 && plain[10] === 0x64 && plain[11] === 0x62) {
                if (!same(plain, le32(security.p), 4)) security.permsMismatch = true;
            }
        }
    } else {
        const fileKey = (password: Uint8Array) => {
            let h = md5(concat(padded(password), o.subarray(0, 32), le32(security.p), id, r >= 4 && !security.encryptMetadata ? Uint8Array.from([255, 255, 255, 255]) : empty));
            const n = r === 2 ? 5 : security.keyLength;
            if (r >= 3) for (let i = 0; i < 50; i++) h = md5(h.subarray(0, n));
            return h.slice(0, n);
        };
        const userMatches = (key: Uint8Array) => {
            if (r === 2) return same(rc4(key, PAD), u, 32);
            let x = rc4(key, md5(concat(PAD, id)));
            for (let i = 1; i <= 19; i++)
                x = rc4(
                    key.map((b) => b ^ i),
                    x
                );
            return same(x, u, 16);
        };
        let key = fileKey(empty);
        if (userMatches(key)) {
            security.key = key;
            security.opened = 'user';
        } else {
            // Algorithm 7: the owner's password decrypts /O to the user's.
            let h = md5(padded(empty));
            if (r >= 3) for (let i = 0; i < 50; i++) h = md5(h);
            const ownerKey = h.subarray(0, r === 2 ? 5 : security.keyLength);
            let user = o.subarray(0, 32);
            if (r === 2) user = rc4(ownerKey, user);
            else
                for (let i = 19; i >= 0; i--)
                    user = rc4(
                        ownerKey.map((b) => b ^ i),
                        user
                    );
            key = fileKey(user);
            if (userMatches(key)) {
                security.key = key;
                security.opened = 'owner';
            }
        }
        if (v < 4) security.stringMethod = security.streamMethod = security.fileMethod = 'V2';
    }
    if (!security.key) security.problem = 'It needs a password to open: neither the user’s nor the owner’s is empty, so its strings and streams can’t be read here.';
    return security;
}

/** Algorithm 2.B (revision 6): SHA-256, then rounds of AES-128 and SHA-2 until the last byte says stop, at least 64. */
function hash2B(password: Uint8Array, salt: Uint8Array, user: Uint8Array): Uint8Array {
    let k = sha256(concat(password, salt, user));
    for (let round = 0; ;) {
        const one = concat(password, k, user);
        const k1 = new Uint8Array(one.length * 64);
        for (let i = 0; i < 64; i++) k1.set(one, i * one.length);
        const e = aesCbcEncrypt(k.subarray(0, 16), k.subarray(16, 32), k1);
        // The first 16 bytes as a number, modulo 3: since 256 is 1 more than a multiple of 3, the sum of the bytes does.
        let sum = 0;
        for (let i = 0; i < 16; i++) sum += e[i];
        k = [sha256, sha384, sha512][sum % 3](e);
        round++;
        if (round >= 64 && e[e.length - 1] <= round - 32) break;
    }
    return k.subarray(0, 32);
}

/** Algorithm 1: the key for one object, for revisions 2 to 4. */
function objectKey(security: Security, num: number, gen: number, aes: boolean): Uint8Array {
    const key = security.key!;
    const extra = Uint8Array.from([num & 0xff, (num >> 8) & 0xff, (num >> 16) & 0xff, gen & 0xff, (gen >> 8) & 0xff]);
    const h = md5(concat(key, extra, aes ? Uint8Array.from([0x73, 0x41, 0x6c, 0x54]) : new Uint8Array(0)));
    return h.subarray(0, Math.min(key.length + 5, 16));
}

/** Decrypts one string's or stream's bytes, belonging to object `num`, by `method`; null when the method isn't one this knows. */
export function decrypt(security: Security, method: string, num: number, gen: number, data: Uint8Array): { data: Uint8Array; problem?: string } | null {
    if (!security.key) return null;
    switch (method) {
        case 'None':
            return { data };
        case 'V2':
            return { data: rc4(objectKey(security, num, gen, false), data) };
        case 'AESV2':
        case 'AESV3': {
            const key = method === 'AESV3' ? security.key : objectKey(security, num, gen, true);
            if (data.length < 16) return { data: new Uint8Array(0), problem: 'too short for AES (it needs at least its 16-byte IV)' };
            const plain = aesCbcDecrypt(key, data.subarray(0, 16), data.subarray(16));
            let problem = (data.length - 16) % 16 ? 'not a whole number of AES blocks' : undefined;
            // PKCS #5 padding: the last byte says how many bytes of padding there are, each that value.
            const last = plain[plain.length - 1];
            if (plain.length && last >= 1 && last <= 16 && plain.subarray(plain.length - last).every((b) => b === last)) return { data: plain.subarray(0, plain.length - last), problem };
            if (plain.length) problem ??= 'its padding isn’t right: the wrong key, or damaged data';
            return { data: plain, problem };
        }
    }
    return null;
}
