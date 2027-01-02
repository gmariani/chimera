import { describe, expect, it } from 'vitest';
import { scrypt } from './scrypt';

const bytes = (s: string) => new TextEncoder().encode(s);
const key = (password: string, salt: string, n: number, r: number, p: number, length = 64) => Buffer.from(scrypt(bytes(password), bytes(salt), n, r, p, length)).toString('hex');

describe('scrypt', () => {
    it('makes the keys of RFC 7914’s examples', () => {
        expect(key('', '', 16, 1, 1)).toBe('77d6576238657b203b19ca42c18a0497f16b4844e3074ae8dfdffa3fede21442fcd0069ded0948f8326a753a0fc81f17e8d3e0fb2e0d3628cf35e20c38d18906');
        expect(key('password', 'NaCl', 1024, 8, 16)).toBe('fdbabe1c9d3472007856e7190d01e9fe7c6ad7cbc8237830e77376634b3731622eaf30d92e22a3886ff109279d9830dac727afb94a83ee6d8360cbdfa2cc0640');
    });
});
