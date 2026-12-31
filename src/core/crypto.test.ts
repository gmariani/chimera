import { describe, expect, it } from 'vitest';
import { aesCbcDecrypt, aesCbcEncrypt, aesEcbDecrypt, aesEncryptBlock } from './aes';
import { hmac } from './hmac';
import { md5 } from './md5';
import { rc4 } from './rc4';
import { sha256, sha384, sha512 } from './sha2';

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (text: string) => Uint8Array.from(text.match(/../g)!, (h) => parseInt(h, 16));
const ascii = (text: string) => new TextEncoder().encode(text);

describe('MD5', () => {
    // RFC 1321, appendix A.5.
    it.each([
        ['', 'd41d8cd98f00b204e9800998ecf8427e'],
        ['a', '0cc175b9c0f1b6a831c399e269772661'],
        ['abc', '900150983cd24fb0d6963f7d28e17f72'],
        ['message digest', 'f96b697d7cb7938d525a2f31aaf161d0'],
        ['abcdefghijklmnopqrstuvwxyz', 'c3fcd3d76192e4007dfb496cca67e13b'],
        ['12345678901234567890123456789012345678901234567890123456789012345678901234567890', '57edf4a22be3c955ac49da2e2107b67a'],
    ])('hashes %j as RFC 1321 does', (text, digest) => expect(hex(md5(ascii(text)))).toBe(digest));
});

describe('RC4', () => {
    it('makes the key stream RFC 6229 gives for a 40-bit key', () => {
        expect(hex(rc4(unhex('0102030405'), new Uint8Array(16)))).toBe('b2396305f03dc027ccc3524a0a1118a8');
    });
    it('makes the 128-bit key stream RFC 6229 gives, and the bytes at 1,520 OpenSSL does', () => {
        const stream = rc4(unhex('0102030405060708090a0b0c0d0e0f10'), new Uint8Array(1536));
        expect(hex(stream.subarray(0, 16))).toBe('9ac7cc9a609d1ef7b2932899cde41b97');
        // openssl enc -rc4 -K 0102030405060708090a0b0c0d0e0f10 -provider legacy, over 1,536 zeros.
        expect(hex(stream.subarray(1520, 1536))).toBe('b40110c4190b5622a96116b0017ed297');
    });
    it('decrypts what it encrypts', () => {
        const text = ascii('Attack at dawn');
        expect(hex(rc4(ascii('Secret'), text))).toBe('45a01f645fc35b383552544b9bf5');
        expect(rc4(ascii('Secret'), rc4(ascii('Secret'), text))).toEqual(text);
    });
});

describe('AES', () => {
    const plain = unhex('00112233445566778899aabbccddeeff');
    // FIPS 197, appendix C.
    it.each([
        ['000102030405060708090a0b0c0d0e0f', '69c4e0d86a7b0430d8cdb78070b4c55a'],
        ['000102030405060708090a0b0c0d0e0f1011121314151617', 'dda97ca4864cdfe06eaf70a0ec0d7191'],
        ['000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f', '8ea2b7ca516745bfeafc49904b496089'],
    ])('encrypts and decrypts FIPS 197’s example with the key %s', (key, cipher) => {
        expect(hex(aesEncryptBlock(unhex(key), plain))).toBe(cipher);
        expect(hex(aesCbcDecrypt(unhex(key), new Uint8Array(16), unhex(cipher)))).toBe(hex(plain));
    });

    // NIST SP 800-38A, F.2.1 and F.2.5 (CBC).
    const vectors = unhex('6bc1bee22e409f96e93d7e117393172aae2d8a571e03ac9c9eb76fac45af8e5130c81c46a35ce411e5fbc1191a0a52eff69f2445df4f9b17ad2b417be66c3710');
    const iv = unhex('000102030405060708090a0b0c0d0e0f');
    it.each([
        ['2b7e151628aed2a6abf7158809cf4f3c', '7649abac8119b246cee98e9b12e9197d5086cb9b507219ee95db113a917678b273bed6b8e3c1743b7116e69e222295163ff1caa1681fac09120eca307586e1a7'],
        [
            '603deb1015ca71be2b73aef0857d77811f352c073b6108d72d9810a30914dff4',
            'f58c4c04d6e5f1ba779eabfb5f7bfbd69cfc4e967edb808d679f777bc6702c7d39f23369a9d9bacfa530e26304231461b2eb05e2c39be9fcda6c19078c6a9d1b',
        ],
    ])('chains blocks as SP 800-38A’s CBC example with the key %s', (key, cipher) => {
        expect(hex(aesCbcEncrypt(unhex(key), iv, vectors))).toBe(cipher);
        expect(hex(aesCbcDecrypt(unhex(key), iv, unhex(cipher)))).toBe(hex(vectors));
    });
});

describe('SHA-2', () => {
    const two = 'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq';
    const long = 'abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu';
    // FIPS 180-4's examples (NIST's "Examples with intermediate values").
    it('hashes with SHA-256 as FIPS 180-4’s examples do', () => {
        expect(hex(sha256(ascii('')))).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
        expect(hex(sha256(ascii('abc')))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
        expect(hex(sha256(ascii(two)))).toBe('248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
    });
    it('hashes with SHA-512 and SHA-384 as FIPS 180-4’s examples do', () => {
        expect(hex(sha512(ascii('abc')))).toBe('ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f');
        expect(hex(sha512(ascii(long)))).toBe('8e959b75dae313da8cf4f72814fc143f8f7779c6eb9f7fa17299aeadb6889018501d289e4900f7e4331b99dec4b5433ac7d329eeb6dd26545e96e55b874be909');
        expect(hex(sha384(ascii('abc')))).toBe('cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7');
        expect(hex(sha384(ascii(long)))).toBe('09330c33f71147e83d192fc782cd1b4753111b173b3b05d22fa08086e3b0f712fcc7c71a557e2db966c3e9fa91746039');
    });
    it('agrees with Node’s hashes across block boundaries', async () => {
        const { createHash } = await import('node:crypto');
        for (const length of [55, 56, 63, 64, 111, 112, 127, 128, 1000]) {
            const data = Uint8Array.from({ length }, (_, i) => (i * 31 + 7) & 0xff);
            for (const [name, fn] of [
                ['sha256', sha256],
                ['sha384', sha384],
                ['sha512', sha512],
                ['md5', md5],
            ] as const)
                expect(hex(fn(data)), `${name} of ${length} bytes`).toBe(createHash(name).update(data).digest('hex'));
        }
    });
});

describe('AES, each block by itself (ECB)', () => {
    // NIST SP 800-38A, F.1.2 and F.1.6.
    const plain = '6bc1bee22e409f96e93d7e117393172aae2d8a571e03ac9c9eb76fac45af8e5130c81c46a35ce411e5fbc1191a0a52eff69f2445df4f9b17ad2b417be66c3710';
    it.each([
        ['2b7e151628aed2a6abf7158809cf4f3c', '3ad77bb40d7a3660a89ecaf32466ef97f5d3d58503b9699de785895a96fdbaaf43b1cd7f598ece23881b00e3ed0306887b0c785e27e8ad3f8223207104725dd4'],
        [
            '603deb1015ca71be2b73aef0857d77811f352c073b6108d72d9810a30914dff4',
            'f3eed1bdb5d2a03c064b5a7e3db181f8591ccb10d410ed26dc5ba74a31362870b6ed21b99ca6f4f9f153e7b1beafed1d23304b7a39f9f3ff067d8d8f9e24ecc7',
        ],
    ])('decrypts SP 800-38A’s example with the key %s, and leaves out part of a block', (key, cipher) => {
        expect(hex(aesEcbDecrypt(unhex(key), unhex(`${cipher}00112233`)))).toBe(plain);
    });
});

describe('HMAC', () => {
    // RFC 2202 and RFC 4231, test cases 2, and 6: a key longer than a block.
    it('gives what RFC 2202 and RFC 4231 do', () => {
        const what = ascii('what do ya want for nothing?');
        expect(hex(hmac(md5, 64, ascii('Jefe'), what))).toBe('750c783e6ab0b503eaa86e310a5db738');
        expect(hex(hmac(sha256, 64, ascii('Jefe'), what))).toBe('5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843');
        expect(hex(hmac(sha512, 128, ascii('Jefe'), what))).toBe('164b7a7bfcf819e2e395fbe73b56e0a387bd64222e831fd610270cd7ea2505549758bf75c05a994a6d034f65f8f0e6fdcaeab1a34d4a6b4b636e070a38bce737');
        const long = ascii('Test Using Larger Than Block-Size Key - Hash Key First');
        expect(hex(hmac(sha256, 64, new Uint8Array(131).fill(0xaa), long))).toBe('60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54');
    });
});
