import { aesCbcDecrypt } from '../core/aes';
import { bytesLabel, field } from '../core/bytes';
import { hmac } from '../core/hmac';
import { scrypt } from '../core/scrypt';
import { sha256 } from '../core/sha2';
import type { Entry, Field, Parsed, Preview } from '../core/types';
import type { WinResource } from './win-resource-view';

/**
 * Steganos LockNote 2 (2023), a notepad that saves its note inside its own program: each save writes a new copy of the
 * .exe, with the note, encrypted, as a resource of type PAYLOAD named CONTENT, and its window's settings as ones of type
 * INFORMATION. The program itself isn't encrypted, and Steganos's signature of it doesn't survive the first save.
 *
 * The resource is hex digits, in capitals, ending with a zero byte. What they spell: a 16-byte salt, the note, 16 bytes
 * the cipher's starting point is made from, and 32 of an HMAC-SHA256 of the note and those 16. The note is UTF-8, padded
 * to a multiple of 16 bytes (PKCS #7) and encrypted with AES-256 in CBC mode. Its key, which the HMAC uses too, is made
 * from the password (in UTF-8) by scrypt with the salt, in 16,384 steps; the starting point likewise, in 2.
 *
 * From LockNote 2's source (https://github.com/steganos-oss/locknote2, GPL 2 or later: facts only). LockNote 1 encrypted
 * another way (AES in CFB mode, with an HMAC-SHA1), and isn't opened here.
 */
const SALT = 16;
const SEED = 16;
const CODE = 32;

export interface LockNote {
    /** What's in the resource, in a few words, and its fields. */
    value: string;
    fields: Field[];
    /** For the program's summary. */
    summary: [string, string];
    /** The note, once it's opened. */
    shown?: { title: string; preview: Preview };
    entry?: Entry;
    locked?: Parsed['locked'];
}

/** The note kept in a program's resource, or null when the resource isn't one. */
export function readLockNote(data: Uint8Array, r: WinResource, password: string | undefined): LockNote | null {
    if (r.typeName !== 'PAYLOAD' || r.name !== 'CONTENT') return null;
    const length = data[r.at + r.length - 1] === 0 ? r.length - 1 : r.length;
    const bytes = unhex(data.subarray(r.at, r.at + length));
    if (!bytes || bytes.length <= SALT + SEED + CODE) return null;
    const note = bytes.length - SALT - SEED - CODE;
    if (note % 16) {
        const value = `A note encrypted another way, ${bytesLabel(bytes.length)}`;
        return {
            value,
            fields: [
                field(
                    'Encrypted note',
                    r.at,
                    length,
                    bytesLabel(bytes.length),
                    'In hex digits, but not laid out as LockNote 2 does it. LockNote 1 encrypted its notes another way, which isn’t opened here.'
                ),
            ],
            summary: ['Holds', 'What looks like an encrypted LockNote note, not laid out as LockNote 2 does it'],
        };
    }

    // Two digits for each byte.
    const at = (byte: number) => r.at + byte * 2;
    const fields = [
        field('Salt', at(0), SALT * 2, `${SALT} bytes, in hex`, 'Random bytes mixed into the password, so the same password makes another key in each file.', 'salt'),
        field(
            'Note',
            at(SALT),
            note * 2,
            `${bytesLabel(note)} encrypted, in hex`,
            `The note’s text, encrypted with AES-256. It’s filled up to a multiple of 16 bytes, so the text is ${size(note)}.`,
            'payload'
        ),
        field('Starting point', at(SALT + note), SEED * 2, `${SEED} bytes, in hex`, 'Random bytes that, with the password, start the cipher off.', 'iv_seed'),
        field(
            'Authentication code',
            at(SALT + note + SEED),
            CODE * 2,
            `${CODE} bytes, in hex`,
            'A checksum only the password’s holder can make (HMAC-SHA256): it tells a wrong password, and a changed note.',
            'digest'
        ),
        ...(length < r.length ? [field('End', r.at + length, 1, 0, 'The zero byte that ends the text.')] : []),
    ];
    const locked = { value: `An encrypted note of ${size(note)}`, fields, summary: ['Holds', `A note encrypted by LockNote, ${size(note)} of text`] as [string, string] };
    const why = 'It holds a note encrypted by LockNote. With the password, it’s decrypted here, in your browser, and shown.';
    if (!password) return { ...locked, locked: { why } };

    const key = new TextEncoder().encode(password);
    const made = scrypt(key, bytes.subarray(0, SALT), 0x4000, 8, 5, 32);
    const code = hmac(sha256, 64, made, bytes.subarray(SALT, bytes.length - CODE));
    if (!code.every((v, i) => v === bytes[bytes.length - CODE + i])) return { ...locked, locked: { why, wrong: true } };
    const iv = scrypt(key, bytes.subarray(SALT + note, SALT + note + SEED), 2, 8, 5, 16);
    const padded = aesCbcDecrypt(made, iv, bytes.subarray(SALT, SALT + note));
    // The code vouches for the padding too: this only keeps a file made by something else from being cut wrong.
    const filler = padded[padded.length - 1];
    const plain = padded.subarray(0, filler >= 1 && filler <= 16 ? padded.length - filler : padded.length);
    return {
        value: `A note of ${bytesLabel(plain.length)}, decrypted with the password`,
        fields,
        summary: ['Holds', `A note encrypted by LockNote, ${bytesLabel(plain.length)}, decrypted with the password`],
        shown: { title: 'The note', preview: { kind: 'text', text: new TextDecoder().decode(plain), maxLines: 40 } },
        entry: { name: 'note.txt', label: 'The note, decrypted', offset: r.at, size: plain.length, data: plain, meta: { Type: 'LockNote’s note' } },
    };
}

const size = (encrypted: number) => `${(encrypted - 16).toLocaleString('en-US')} to ${(encrypted - 1).toLocaleString('en-US')} bytes`;

/** What the program keeps about its window, as text in resources of type INFORMATION. */
const SETTINGS: Record<string, [string, string]> = {
    SIZEX: ['Window width', 'How wide its window was when the note was saved, in pixels.'],
    SIZEY: ['Window height', 'How tall its window was when the note was saved, in pixels.'],
    FONTSIZE: ['Font size', 'The size the note is shown in.'],
    TYPEFACE: ['Font', 'The font the note is shown in.'],
    LANGID: ['Language', 'The language its menus are in, by Windows’s number for it (9 is English, 7 German).'],
};
export function lockNoteSetting(data: Uint8Array, r: WinResource): { value: string; fields: Field[] } | null {
    const known = r.typeName === 'INFORMATION' && r.length <= 64 && Object.hasOwn(SETTINGS, r.name) ? SETTINGS[r.name] : null;
    if (!known) return null;
    const value = new TextDecoder().decode(data.subarray(r.at, r.at + r.length)).replace(/\0[^]*$/, '');
    return { value, fields: [field(known[0], r.at, r.length, value, `${known[1]} Not encrypted.`, r.name)] };
}

/** The bytes hex digits spell, or null when they aren't (only) that. */
function unhex(digits: Uint8Array): Uint8Array | null {
    if (digits.length % 2) return null;
    const out = new Uint8Array(digits.length / 2);
    for (let i = 0; i < digits.length; i++) {
        const c = digits[i];
        const v = c >= 0x30 && c <= 0x39 ? c - 0x30 : c >= 0x41 && c <= 0x46 ? c - 0x37 : c >= 0x61 && c <= 0x66 ? c - 0x57 : -1;
        if (v < 0) return null;
        out[i >> 1] = (out[i >> 1] << 4) | v;
    }
    return out;
}
