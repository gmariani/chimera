import { bytesLabel, field, hex } from '../../core/bytes';
import { type BitPart, FieldReader, glimpse, n, plural, quoted } from '../../core/field-reader';
import type { Field } from '../../core/types';
import { encryptionHeader } from './crypto-header';
import type { StreamLayout } from './msg';
import { type Agile, ALLOWED_SPINS, type Cipher, type Method, standardMethod } from './office-crypt';

/**
 * The EncryptionInfo stream of an Office file from 2007 on that's encrypted with a password ([MS-OFFCRYPTO] 2.3.4.5,
 * 2.3.4.6 and 2.3.4.10): how, in one of three layouts, told by its version. What it takes to open one is in office-crypt.ts.
 */

export interface EncryptionInfo {
    layout: StreamLayout;
    /** How it's encrypted, in words. */
    how: string;
    /** What it takes to open it, when it says enough. */
    method?: Method;
    /** Why it doesn't. */
    why?: string;
    problems: string[];
}

const base64 = (text: string): Uint8Array => {
    try {
        return Uint8Array.from(atob(text.replace(/\s+/g, '')), (c) => c.charCodeAt(0));
    } catch {
        return new Uint8Array(0);
    }
};

/** What each attribute is: its name, what it's for, and how its value reads. */
type About = [name: string, note: string, as?: 'bytes' | 'bits' | 'size' | 'count'];
const CIPHER: Record<string, About> = {
    saltSize: ['Salt’s size', 'How many bytes the salt takes.', 'size'],
    blockSize: ['Block size', 'How many bytes the cipher encrypts at a time: AES, 16.', 'size'],
    keyBits: ['Key’s size', 'How long the key is. AES has keys of 128, 192 and 256 bits.', 'bits'],
    hashSize: ['Hash’s size', 'How many bytes the hash gives.', 'size'],
    cipherAlgorithm: ['Cipher', 'What it’s encrypted with. Office uses AES, unless it’s set up to use another.'],
    cipherChaining: ['Chaining', 'How each block depends on the one before it, so the same bytes don’t encrypt alike: in CBC, each is mixed with the last one, encrypted.'],
    hashAlgorithm: ['Hash', 'What turns a password, or a salt, into as many bytes as a key needs.'],
    saltValue: ['Salt', 'Random bytes mixed in, so the same password doesn’t make the same key in two files.', 'bytes'],
};
const PASSWORD: Record<string, About> = {
    ...CIPHER,
    spinCount: ['Times hashed', 'How many times over the password is hashed to make the key. It’s there to be slow: each guess at the password takes as long. Office does it 100,000 times.', 'count'],
    encryptedVerifierHashInput: ['Verifier, encrypted', 'Random bytes, encrypted with a key made from the password. The right password turns them into bytes that match the hash after.', 'bytes'],
    encryptedVerifierHashValue: ['Verifier’s hash, encrypted', 'The hash of the verifier, encrypted with another key made from the password.', 'bytes'],
    encryptedKeyValue: ['Document’s key, encrypted', 'The key the document is encrypted with, itself encrypted with a key made from the password. Changing the password changes only this.', 'bytes'],
};
const CERTIFICATE: Record<string, About> = {
    encryptedKeyValue: ['Document’s key, encrypted', 'The key the document is encrypted with, encrypted for the certificate’s owner: only their private key opens it.', 'bytes'],
    X509Certificate: ['Certificate', 'Whose key it is: their X.509 certificate.', 'bytes'],
    certVerifier: ['Certificate’s check', 'A keyed hash (HMAC) of the certificate, which shows it’s the one the key was encrypted for.', 'bytes'],
};
const ELEMENTS: Record<string, { name: string; note: string; attributes: Record<string, About> }> = {
    encryption: { name: 'Encryption', note: 'How the document is encrypted, and what opens it.', attributes: {} },
    keyData: { name: 'Document’s encryption', note: 'What the document itself is encrypted with.', attributes: CIPHER },
    dataIntegrity: {
        name: 'Check against changes',
        note: 'What shows whether the encrypted document was changed since: a keyed hash (HMAC) of it. Only someone who can open it can make one that fits.',
        attributes: {
            encryptedHmacKey: ['Hash’s key, encrypted', 'The random key the hash was made with, encrypted with the document’s key.', 'bytes'],
            encryptedHmacValue: ['Hash, encrypted', 'The hash of the EncryptedPackage stream, encrypted with the document’s key.', 'bytes'],
        },
    },
    keyEncryptors: { name: 'What opens it', note: 'Each way there is to get at the document’s key.', attributes: {} },
    keyEncryptor: { name: 'One way to open it', note: 'The document’s key, encrypted with a password or for a certificate.', attributes: { uri: ['Kind', 'With a password, or with a certificate.'] } },
};
const KINDS: Record<string, string> = {
    'http://schemas.microsoft.com/office/2006/keyEncryptor/password': 'With a password',
    'http://schemas.microsoft.com/office/2006/keyEncryptor/certificate': 'With a certificate',
};
/** Tags read from one descriptor: a real one has about ten, and two for each certificate. */
const MOST_TAGS = 500;

function attributeValue(text: string, as: About[2], known: string | undefined): string {
    if (known) return known;
    if (as === 'bytes') {
        const bytes = base64(text);
        return bytes.length ? `${bytesLabel(bytes.length)}: ${glimpse(Array.from(bytes.subarray(0, 16), (v) => hex(v, 2)).join(' '))}${bytes.length > 16 ? '…' : ''}` : 'Not base64 text';
    }
    if (as && /^\d+$/.test(text)) return as === 'bits' ? plural(Number(text), 'bit') : as === 'size' ? bytesLabel(Number(text)) : n(Number(text));
    return glimpse(text) || '(empty)';
}

const cipherOf = (a: Record<string, string>): Cipher => ({
    cipher: a.cipherAlgorithm ?? '',
    chaining: a.cipherChaining ?? '',
    keyBits: Number(a.keyBits) || 0,
    blockSize: Number(a.blockSize) || 0,
    hash: a.hashAlgorithm ?? '',
    hashSize: Number(a.hashSize) || 0,
    salt: base64(a.saltValue ?? ''),
});
const HASH_NAMES: Record<string, string> = { SHA1: 'SHA-1', SHA256: 'SHA-256', SHA384: 'SHA-384', SHA512: 'SHA-512' };
const hashWords = (name: string) => glimpse(HASH_NAMES[name] ?? name, 40) || 'an unnamed hash';

/** Agile encryption's XML, tag by tag: its fields, and what they say. */
function descriptor(info: Uint8Array, from: number): { fields: Field[]; method?: Agile; certificates: number; problems: string[] } {
    // A character to each byte, so a place in the text is one in the stream: what's read here is all ASCII.
    let text = '';
    for (let at = from; at < info.length; at += 0x8000) text += String.fromCharCode(...info.subarray(at, at + 0x8000));
    const fields: Field[] = [];
    const problems: string[] = [];
    let document: Record<string, string> | undefined;
    let integrity: Record<string, string> | undefined;
    let password: Record<string, string> | undefined;
    let certificates = 0;
    let passwords = 0;
    let covered = 0;
    let count = 0;
    const spacing = (to: number) => {
        if (to <= covered) return;
        const between = text.slice(covered, to);
        fields.push(
            field(
                /^\s*$/.test(between) ? 'Spacing' : 'Other bytes',
                from + covered,
                to - covered,
                bytesLabel(to - covered),
                /^\s*$/.test(between) ? 'Spaces and line ends between the tags.' : 'Not part of any tag.'
            )
        );
    };
    for (const tag of text.matchAll(/<([^<>]*)>/g)) {
        if (++count > MOST_TAGS) break;
        const at = tag.index;
        spacing(at);
        covered = at + tag[0].length;
        const inner = tag[1];
        const full = /^[/?]?([^\s/?]*)/.exec(inner)![1];
        const local = full.replace(/^.*:/, '');
        if (inner.startsWith('?')) {
            fields.push(field('XML declaration', from + at, tag[0].length, undefined, 'Says that what follows is XML, and how its text is stored.', '<?xml ?>'));
            continue;
        }
        if (inner.startsWith('/')) {
            fields.push(field(`End of ${ELEMENTS[local] ? `“${ELEMENTS[local].name}”` : quoted(glimpse(local, 40))}`, from + at, tag[0].length, undefined, undefined, `</${full}>`));
            continue;
        }
        const values: Record<string, string> = {};
        const found = [...inner.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)];
        for (const [, key, double, single] of found) values[key] ??= double ?? single;
        let about = ELEMENTS[local];
        if (local === 'encryptedKey')
            about =
                'X509Certificate' in values
                    ? { name: 'For a certificate', note: 'The document’s key, encrypted for one certificate.', attributes: CERTIFICATE }
                    : { name: 'For a password', note: 'How the password is made into a key, what tells the right one from a wrong one, and the document’s key.', attributes: PASSWORD };
        const children = found.map((m) => {
            const [whole, key] = m;
            const value = m[2] ?? m[3];
            const place = from + at + 1 + m.index;
            const known = about?.attributes[key];
            if (/^xmlns(:|$)/.test(key)) return field('Namespace', place, whole.length, glimpse(value), 'Says which vocabulary the names after belong to.', key, value);
            return field(known?.[0] ?? glimpse(key, 40), place, whole.length, attributeValue(value, known?.[2], KINDS[value]), known?.[1] ?? 'Not in the specification.', key, value);
        });
        const said =
            local === 'keyData' || (local === 'encryptedKey' && 'spinCount' in values)
                ? `${glimpse(values.cipherAlgorithm ?? '', 20)}, ${glimpse(values.keyBits ?? '', 20)}-bit, with ${hashWords(values.hashAlgorithm ?? '')}`
                : undefined;
        fields.push({
            ...field(about?.name ?? quoted(glimpse(local, 40)), from + at, tag[0].length, said, about?.note ?? 'Not in the specification.', `<${full}>`),
            ...(children.length ? { children } : {}),
        });
        if (local === 'keyData') document ??= values;
        else if (local === 'dataIntegrity') integrity ??= values;
        else if (local === 'encryptedKey') {
            if ('X509Certificate' in values) certificates++;
            else {
                passwords++;
                password ??= values;
            }
        }
    }
    spacing(text.length);
    if (passwords > 1) problems.push(`It has settings for ${n(passwords)} passwords, and Office’s files have one: the first is read here.`);
    if (!document) return { fields, certificates, problems };
    const p = password && {
        ...cipherOf(password),
        spins: /^\d+$/.test(password.spinCount ?? '') ? Number(password.spinCount) : 0,
        verifier: base64(password.encryptedVerifierHashInput ?? ''),
        verifierHash: base64(password.encryptedVerifierHashValue ?? ''),
        key: base64(password.encryptedKeyValue ?? ''),
    };
    const method: Agile = {
        kind: 'agile',
        document: cipherOf(document),
        ...(integrity ? { integrity: { key: base64(integrity.encryptedHmacKey ?? ''), value: base64(integrity.encryptedHmacValue ?? '') } } : {}),
        ...(p ? { password: p } : {}),
    };
    for (const [what, c, said] of [
        ['document', method.document, document.saltSize],
        ['password', p, password?.saltSize],
    ] as const)
        if (c && String(c.salt.length) !== said) problems.push(`It says the ${what}’s salt is ${glimpse(said ?? '', 20) || 'an unsaid number of'} bytes, but it has ${n(c.salt.length)}.`);
    if (p && p.spins > ALLOWED_SPINS) problems.push(`It says to hash the password ${n(p.spins)} times over, and the most allowed is ${n(ALLOWED_SPINS)}: Office wouldn’t open it.`);
    if (!integrity) problems.push('It has no check against changes, which Office always writes: a change made to the encrypted document wouldn’t show.');
    return { fields, method, certificates, problems };
}

const NOTE = 'How the document in EncryptedPackage is encrypted, and what tells the right password from a wrong one. It isn’t encrypted itself.';

export function readEncryptionInfo(info: Uint8Array): EncryptionInfo {
    const r = new FieldReader(info, 0);
    const major = r.u16At(0);
    const minor = r.u16At(2);
    const rest = (note = 'Not part of the layout.') => {
        if (r.at < info.length) r.bytes('Other bytes', undefined, info.length - r.at, note);
    };
    const layout = (how: string): StreamLayout => ({ name: 'Encryption settings', term: 'EncryptionInfo', value: how, note: NOTE, fields: r.fields });

    if (major === 4 && minor === 4) {
        r.u16('Major version', 'EncryptionVersionInfo.vMajor', { note: '4, with a minor version of 4, for agile encryption: Office 2010’s and later.' });
        r.u16('Minor version', 'EncryptionVersionInfo.vMinor', { note: '4 for agile encryption.' });
        const reserved = r.u32('Reserved', 'Reserved', { note: 'Always 0x40.', hex: true });
        const d = descriptor(info, r.at);
        r.push({ ...field('Settings', 8, Math.max(0, info.length - 8), 'As XML', 'Everything else, as XML.', 'XmlEncryptionDescriptor'), children: d.fields });
        const problems = d.problems;
        if (reserved !== 0x40) problems.push('Its EncryptionInfo stream has something other than 0x40 where the specification has that: Office may not open it.');
        if (!d.method) return { layout: layout('Agile encryption'), how: 'Agile encryption, with no settings', why: 'its EncryptionInfo stream doesn’t say what it’s encrypted with', problems };
        const { document, password } = d.method;
        const how = `${glimpse(document.cipher, 40) || 'An unnamed cipher'}, ${n(document.keyBits)}-bit${password ? `; the password is hashed ${n(password.spins)} times with ${hashWords(password.hash)}` : ''}${d.certificates ? `; ${plural(d.certificates, 'certificate')} can open it too` : ''} (agile encryption)`;
        return { layout: layout(how), how, method: d.method, problems };
    }
    if (minor === 3 && (major === 3 || major === 4)) {
        const EXTERNAL: BitPart[] = [[4, 1, 'By another program', 'fExternal', 'Another program’s encryption is used.']];
        r.u16('Major version', 'EncryptionVersionInfo.vMajor', { note: '3 or 4, with a minor version of 3, for extensible encryption.' });
        r.u16('Minor version', 'EncryptionVersionInfo.vMinor', { note: '3 for extensible encryption: an add-in’s own.' });
        r.bits('Flags', 'EncryptionHeader.Flags', 4, EXTERNAL, 'How it’s encrypted, in short.');
        const size = r.u32('Header’s size', 'EncryptionHeaderSize', { note: 'How many bytes the header after takes.', show: bytesLabel });
        const end = Math.min(info.length, r.at + size);
        if (r.at < end) r.bytes('Header', 'EncryptionHeader', end - r.at, 'Mostly zeros, then the ID of the add-in.');
        rest('The add-in’s settings, as XML in UTF-16: its ID, where to get it, and data of its own.');
        const how = 'By an add-in of Office’s (extensible encryption)';
        return { layout: layout(how), how, why: 'it’s encrypted by an add-in, and only that can open it', problems: [] };
    }
    if (minor === 2 && major >= 2 && major <= 4) {
        encryptionHeader(r, info.length);
        rest();
        const method = standardMethod(info);
        const how =
            typeof method === 'string' ? 'Standard encryption, Office 2007’s' : `AES, ${n(method.keyBits)}-bit; the password is hashed 50,000 times with SHA-1 (standard encryption, Office 2007’s)`;
        return typeof method === 'string' ? { layout: layout(how), how, why: method, problems: [] } : { layout: layout(how), how, method, problems: [] };
    }
    rest('Not a version known here.');
    const how = `Version ${n(major)}.${n(minor)}, which isn’t known here`;
    return { layout: layout(how), how, why: `its EncryptionInfo stream is version ${n(major)}.${n(minor)}, which isn’t one Office writes`, problems: [] };
}
