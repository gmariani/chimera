import { createCipheriv, createHmac, scryptSync } from 'node:crypto';

/**
 * A note encrypted as LockNote 2 keeps it in its program, in hex, for tests and the samples: apart from what opens it
 * (locknote.ts), with Node's scrypt, AES and HMAC. Nothing is random, so these are worthless as protection.
 */
export function lockNote(text: string, password: string): number[] {
    const salt = Buffer.from(Array.from({ length: 16 }, (_, i) => i * 7 + 1));
    const seed = Buffer.from(Array.from({ length: 16 }, (_, i) => i * 11 + 2));
    const key = scryptSync(password, salt, 32, { N: 16384, r: 8, p: 5 });
    const cipher = createCipheriv('aes-256-cbc', key, scryptSync(password, seed, 16, { N: 2, r: 8, p: 5 }));
    const note = Buffer.concat([cipher.update(text, 'utf-8'), cipher.final(), seed]);
    const all = Buffer.concat([salt, note, createHmac('sha256', key).update(note).digest()]);
    return [...Buffer.from(`${all.toString('hex').toUpperCase()}\0`, 'latin1')];
}
