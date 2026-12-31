import { bytesLabel } from '../../core/bytes';
import { type BitPart, type FieldReader, h, n, plural, quoted } from '../../core/field-reader';

/**
 * How a Word, Excel or PowerPoint file up to 2003 is encrypted ([MS-OFFCRYPTO] 2.3.5.1, the Windows CryptoAPI's RC4, and
 * 2.3.6.1, the older RC4 with a 40-bit key), and one of Office 2007's (2.3.4.5, AES): the method, and what checks a password.
 * The header isn't encrypted.
 */

const FLAGS: BitPart[] = [
    [2, 1, 'By the CryptoAPI', 'fCryptoAPI', 'It’s encrypted with Windows’ cryptography.'],
    [3, 1, 'Properties readable', 'fDocProps', 'The title, author and other properties aren’t encrypted.'],
    [4, 1, 'By another program', 'fExternal', 'Another program’s encryption is used.'],
    [5, 1, 'AES', 'fAES', 'It’s encrypted with AES.'],
];
const CIPHERS: Record<number, string> = { 0: 'As the flags say', 0x6801: 'RC4', 0x660e: 'AES, 128-bit', 0x660f: 'AES, 192-bit', 0x6610: 'AES, 256-bit' };
const HASHES: Record<number, string> = { 0: 'As the flags say', 0x8004: 'SHA-1' };
const PROVIDERS: Record<number, string> = { 0: 'As the cipher says', 1: 'RC4’s', 0x18: 'AES’s' };

/** Reads the header at the reader's place, which ends by `end`. Returns the method, in words. */
export function encryptionHeader(r: FieldReader, end: number): string {
    const major = r.u16('Major version', 'EncryptionVersionInfo.vMajor', { note: '1 for the older RC4 with a 40-bit key; 2 to 4 for the Windows CryptoAPI.' });
    r.u16('Minor version', 'EncryptionVersionInfo.vMinor', { note: 'Always 1 with the older RC4; 2 with the CryptoAPI.' });
    const verifier = 'Random bytes, encrypted. The right password turns them into bytes that match the hash after.';
    if (major === 1) {
        if (end - r.at < 48) return 'RC4, with a 40-bit key';
        r.bytes('Salt', 'Salt', 16, 'Random bytes mixed with the password to make the key.');
        r.bytes('Verifier, encrypted', 'EncryptedVerifier', 16, verifier);
        r.bytes('Verifier’s hash, encrypted', 'EncryptedVerifierHash', 16, 'An MD5 hash of the verifier, encrypted.');
        return 'RC4, with a 40-bit key';
    }
    if (end - r.at < 8 + 32) return 'By the Windows CryptoAPI';
    r.bits('Flags', 'Flags', 4, FLAGS, 'How it’s encrypted, in short. The header after says the same.');
    const size = r.u32('Header’s size', 'HeaderSize', { note: 'How many bytes the header after takes.', show: bytesLabel });
    const stop = Math.min(end, r.at + Math.max(32, size));
    let cipher = 0;
    let bits = 0;
    r.group(
        'Method',
        'EncryptionHeader',
        () => {
            r.bits('Flags', 'Flags', 4, FLAGS, 'How it’s encrypted, in short.');
            r.u32('Extra size', 'SizeExtra', { note: 'Always 0.' });
            cipher = r.pick('Cipher', 'AlgID', 4, CIPHERS, 'What the file is encrypted with, by Windows’ number.');
            r.pick('Hash', 'AlgIDHash', 4, HASHES, 'What turns the password into a key, by Windows’ number.');
            bits = r.u32('Key’s size', 'KeySize', { note: 'In bits. 0 stands for 40. Short keys can be found by trying them all.', show: (v) => plural(v || 40, 'bit') }) || 40;
            r.pick('Provider’s kind', 'ProviderType', 4, PROVIDERS, 'What kind of Windows cryptography it needs.');
            r.u32('Reserved', 'Reserved1', { note: 'Ignored.' });
            r.u32('Reserved', 'Reserved2', { note: 'Always 0.' });
            if (stop - r.at > 1) r.utf16('Provider', 'CSPName', (stop - r.at) >> 1, 'The name of the Windows cryptography it was encrypted with.');
            if (r.at < stop) r.bytes('Padding', undefined, stop - r.at, 'Ignored.');
            return `${CIPHERS[cipher] ?? `Cipher ${h(cipher, 4)}`}, ${n(bits)}-bit`;
        },
        'Which cipher, and how large its key is.'
    );
    if (end - r.at >= 40)
        r.group(
            'Password’s check',
            'EncryptionVerifier',
            () => {
                r.u32('Salt’s size', 'SaltSize', { note: 'Always 16.', show: bytesLabel });
                r.bytes('Salt', 'Salt', 16, 'Random bytes mixed with the password to make the key.');
                r.bytes('Verifier, encrypted', 'EncryptedVerifier', 16, verifier);
                r.u32('Hash’s size', 'VerifierHashSize', { note: 'Always 20, an SHA-1 hash’s.', show: bytesLabel });
                r.bytes('Verifier’s hash, encrypted', 'EncryptedVerifierHash', Math.min(end - r.at, cipher === 0x6801 || !cipher ? 20 : 32), 'An SHA-1 hash of the verifier, encrypted.');
            },
            'What tells the right password from a wrong one.'
        );
    return `${CIPHERS[cipher] ?? quoted(h(cipher, 4))} with a ${n(bits)}-bit key, by the Windows CryptoAPI`;
}
