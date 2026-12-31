import { createCipheriv, createHash, createHmac } from 'node:crypto';

/**
 * Encrypts a document as Office does ([MS-OFFCRYPTO] 2.3.4), for tests and the samples. The ciphers and hashes are Node's,
 * so what decrypts here is checked against something other than itself. Nothing is random: the same document gives the same
 * bytes. That makes these files worthless as protection, and they aren't meant as any.
 */
const u16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];
const u32 = (v: number) => [...u16(v & 0xffff), ...u16(v >>> 16)];
const utf16 = (s: string) => Array.from({ length: s.length }, (_, i) => u16(s.charCodeAt(i))).flat();
const join = (...parts: ArrayLike<number>[]) => Uint8Array.from(parts.flatMap((p) => Array.from(p)));
/** Bytes that stand in for random ones. */
const made = (size: number, seed: number) => Uint8Array.from({ length: size }, (_, i) => (i * 73 + seed * 41 + 7) & 0xff);

/** A stream (with data) or a storage (with what's in it), as compoundFile takes them. */
export interface Item {
    name: string;
    data?: Uint8Array;
    items?: Item[];
}

/** Text after its size, with zeros to a multiple of 4 bytes. */
export const prefixed = (s: string, wide = true) => {
    const text = wide ? utf16(s) : Array.from(new TextEncoder().encode(s));
    return [...u32(text.length), ...text, ...new Array<number>(-text.length & 3).fill(0)];
};
const VERSIONS = [...u16(1), ...u16(0), ...u16(1), ...u16(0), ...u16(1), ...u16(0)];

/** The data spaces, as [MS-OFFCRYPTO] 3.1 to 3.4 has them; `after` is what follows the transform's name and versions. */
export function dataSpaces(space: string, transform: string, id: string, called: string, after: number[], beside: Item[] = []): Item {
    const entry = [...u32(1), ...u32(0), ...prefixed('EncryptedPackage'), ...prefixed(space)];
    return {
        name: '\x06DataSpaces',
        items: [
            { name: 'Version', data: join(prefixed('Microsoft.Container.DataSpaces'), VERSIONS) },
            { name: 'DataSpaceMap', data: join(u32(8), u32(1), u32(entry.length + 4), entry) },
            { name: 'DataSpaceInfo', items: [{ name: space, data: join(u32(8), u32(1), prefixed(transform)) }] },
            {
                name: 'TransformInfo',
                items: [{ name: transform, items: [{ name: '\x06Primary', data: join(u32(8 + prefixed(id).length), u32(1), prefixed(id), prefixed(called), VERSIONS, after) }, ...beside] }],
            },
        ],
    };
}
const strong = (cipher: string, block: number) =>
    dataSpaces('StrongEncryptionDataSpace', 'StrongEncryptionTransform', '{FF9A3F03-56EF-4613-BDD5-5A41C1D07246}', 'Microsoft.Container.EncryptionTransform', [
        ...prefixed(cipher, false),
        ...u32(block),
        ...u32(0),
        ...u32(4),
    ]);

const sized = (data: Uint8Array) => join(u32(data.length), u32(0));
const filled = (data: ArrayLike<number>) => join(data, new Uint8Array(-data.length & 15));

/** Office 2007's way: AES-128, and SHA-1 50,000 times. */
export function encryptStandard(data: Uint8Array, password: string): Item[] {
    const sha1 = (d: Uint8Array) => createHash('sha1').update(d).digest();
    const [salt, verifier] = [made(16, 1), made(16, 2)];
    let last: Uint8Array = sha1(join(salt, utf16(password)));
    for (let i = 0; i < 50_000; i++) last = sha1(join(u32(i), last));
    last = sha1(join(last, u32(0)));
    const key = sha1(new Uint8Array(64).fill(0x36).map((v, i) => v ^ (last[i] ?? 0))).subarray(0, 16);
    const ecb = (d: Uint8Array) => {
        const c = createCipheriv('aes-128-ecb', key, null).setAutoPadding(false);
        return join(c.update(d), c.final());
    };
    const header = [...[0x24, 0, 0x660e, 0x8004, 128, 0x18, 0, 0].flatMap(u32), ...utf16('Microsoft Enhanced RSA and AES Cryptographic Provider\0')];
    return [
        strong('AES 128', 16),
        { name: 'EncryptionInfo', data: join(u16(3), u16(2), u32(0x24), u32(header.length), header, u32(16), salt, ecb(verifier), u32(20), ecb(filled(sha1(verifier)))) },
        { name: 'EncryptedPackage', data: join(sized(data), ecb(filled(data))) },
    ];
}

export interface AgileOptions {
    spins?: number;
    hash?: 'SHA1' | 'SHA256' | 'SHA384' | 'SHA512';
    keyBits?: 128 | 192 | 256;
    /** Changes the XML before it's stored. */
    xml?: (xml: string) => string;
    /** Changes the encrypted document once its hash is made. */
    body?: (body: Uint8Array) => Uint8Array;
}
/** Office 2010's way and later ones'. */
export function encryptAgile(data: Uint8Array, password: string, { spins = 100_000, hash = 'SHA512', keyBits = 256, xml = (x) => x, body = (b) => b }: AgileOptions = {}): Item[] {
    const name = hash.toLowerCase();
    const hashed = (...d: ArrayLike<number>[]) =>
        createHash(name)
            .update(join(...d))
            .digest();
    const size = hashed([]).length;
    const fitted = (d: Uint8Array, to: number) => join(d.subarray(0, to), new Uint8Array(Math.max(0, to - d.length)).fill(0x36));
    const cbc = (key: Uint8Array, iv: Uint8Array, d: ArrayLike<number>) => {
        const c = createCipheriv(`aes-${keyBits}-cbc`, key, iv).setAutoPadding(false);
        return join(c.update(filled(d)), c.final());
    };
    const [salt, own, verifier, key, macKey] = [made(16, 3), made(16, 4), made(16, 5), made(keyBits / 8, 6), made(size, 7)];

    let last: Uint8Array = hashed(salt, utf16(password));
    for (let i = 0; i < spins; i++) last = hashed(u32(i), last);
    const lock = (purpose: number[], d: Uint8Array) => cbc(fitted(hashed(last, purpose), keyBits / 8), salt, d);
    const pieces: Uint8Array[] = [];
    for (let at = 0; at < data.length; at += 4096) pieces.push(cbc(key, fitted(hashed(own, u32(at / 4096)), 16), data.subarray(at, at + 4096)));
    const encrypted = join(sized(data), ...pieces);
    const about = (purpose: number[], d: Uint8Array) => cbc(key, fitted(hashed(own, purpose), 16), d);
    const mac = createHmac(name, macKey).update(encrypted).digest();

    const b64 = (d: Uint8Array) => Buffer.from(d).toString('base64');
    const cipher = (s: Uint8Array) =>
        `saltSize="16" blockSize="16" keyBits="${keyBits}" hashSize="${size}" cipherAlgorithm="AES" cipherChaining="ChainingModeCBC" hashAlgorithm="${hash}" saltValue="${b64(s)}"`;
    const uri = 'http://schemas.microsoft.com/office/2006';
    const settings =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<encryption xmlns="${uri}/encryption" xmlns:p="${uri}/keyEncryptor/password" xmlns:c="${uri}/keyEncryptor/certificate"><keyData ${cipher(own)}/>` +
        `<dataIntegrity encryptedHmacKey="${b64(about([0x5f, 0xb2, 0xad, 0x01, 0x0c, 0xb9, 0xe1, 0xf6], macKey))}" encryptedHmacValue="${b64(about([0xa0, 0x67, 0x7f, 0x02, 0xb2, 0x2c, 0x84, 0x33], mac))}"/>` +
        `<keyEncryptors><keyEncryptor uri="${uri}/keyEncryptor/password"><p:encryptedKey spinCount="${spins}" ${cipher(salt)} encryptedVerifierHashInput="${b64(lock([0xfe, 0xa7, 0xd2, 0x76, 0x3b, 0x4b, 0x9e, 0x79], verifier))}"` +
        ` encryptedVerifierHashValue="${b64(lock([0xd7, 0xaa, 0x0f, 0x6d, 0x30, 0x61, 0x34, 0x4e], hashed(verifier)))}" encryptedKeyValue="${b64(lock([0x14, 0x6e, 0x0b, 0xe7, 0xab, 0xac, 0xd0, 0xd6], key))}"/></keyEncryptor></keyEncryptors></encryption>`;
    return [strong('', 0), { name: 'EncryptionInfo', data: join(u16(4), u16(4), u32(0x40), new TextEncoder().encode(xml(settings))) }, { name: 'EncryptedPackage', data: body(encrypted) }];
}
