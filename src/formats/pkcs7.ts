import { bytesLabel, field } from '../core/bytes';
import type { Field, FormatParser, TableRow } from '../core/types';
import {
    BIT_STRING,
    BOOLEAN,
    derProblem,
    hexText,
    INTEGER,
    OCTET_STRING,
    OID,
    oidText,
    readTlv,
    SEQUENCE,
    SET,
    STRING_TYPES,
    stringText,
    tagFacts,
    tagName,
    timeParts,
    timeText,
    type Tlv,
} from './der';
import { contentsNote, NAMED_NOTES, OTHER_TYPE_NOTE, TYPE_NOTES } from './der-notes';

/**
 * Signatures and certificates: PKCS #7 (Cryptographic Message Syntax) signed data, as Windows programs carry their
 * Authenticode signature, and X.509 certificates on their own (.cer, .crt, .der), all in DER (see der.ts).
 *
 * A signature is a ContentInfo: what it holds (signed data), then the signed data: the hash algorithms it uses, what
 * was signed (for Authenticode, the program's hash), the certificates, and a SignerInfo for each signer, saying which
 * certificate is theirs, what they vouched for (the signed attributes: the hash of what was signed, when, the
 * program's name and web address) and their signature. A timestamp, a third party's signature saying when, is kept
 * in the signer's unsigned attributes, as is any further signature (with another hash algorithm).
 *
 * A certificate says who (the subject) holds a public key, signed by whoever vouches for it (the issuer), from when
 * to when, and what for (its extensions: whether it may vouch for others, what the key may sign).
 *
 * Every value is shown as DER has it (its tag, its length, its contents: X.690's identifier, length and contents
 * octets), and named as the ASN.1 of its specification names it: RFC 5652 (CMS: ContentInfo, SignedData, SignerInfo),
 * RFC 5280 (certificates and their extensions: TBSCertificate, Extension), RFC 3161 (timestamps: TSTInfo), RFC 5755 (attribute certificates), RFC 8017
 * (RSAPublicKey), and Microsoft's "Windows Authenticode Portable Executable Signature Format"
 * (https://learn.microsoft.com/windows-hardware/drivers/install/authenticode; SpcIndirectDataContent, SpcSpOpusInfo).
 * The DER inside an extension's value, a public key and a timestamp's information is read and named too.
 *
 * Nothing here checks a signature or a certificate: it says what they say.
 */

/** Object identifiers, in words. */
const OIDS: Record<string, string> = {
    '1.2.840.113549.1.7.1': 'data',
    '1.2.840.113549.1.7.2': 'signed data',
    '1.2.840.113549.1.1.1': 'RSA',
    '1.2.840.113549.1.1.2': 'MD2 with RSA',
    '1.2.840.113549.1.1.4': 'MD5 with RSA',
    '1.2.840.113549.2.2': 'MD2',
    '1.2.840.113549.1.1.5': 'SHA-1 with RSA',
    '1.2.840.113549.1.1.10': 'RSA-PSS',
    '1.2.840.113549.1.1.11': 'SHA-256 with RSA',
    '1.2.840.113549.1.1.12': 'SHA-384 with RSA',
    '1.2.840.113549.1.1.13': 'SHA-512 with RSA',
    '1.2.840.10045.2.1': 'elliptic curve',
    '1.2.840.10045.4.3.2': 'ECDSA with SHA-256',
    '1.2.840.10045.4.3.3': 'ECDSA with SHA-384',
    '1.2.840.10045.4.3.4': 'ECDSA with SHA-512',
    '1.2.840.10045.3.1.7': 'P-256',
    '1.3.132.0.34': 'P-384',
    '1.3.132.0.35': 'P-521',
    '1.3.101.112': 'Ed25519',
    '1.2.840.113549.2.5': 'MD5',
    '1.3.14.3.2.26': 'SHA-1',
    '1.3.14.3.2.29': 'SHA-1 with RSA (old OIW number)',
    '2.16.840.1.101.3.4.2.1': 'SHA-256',
    '2.16.840.1.101.3.4.2.2': 'SHA-384',
    '2.16.840.1.101.3.4.2.3': 'SHA-512',
    '2.5.4.3': 'common name',
    '2.5.4.4': 'surname',
    '2.5.4.5': 'serial number',
    '2.5.4.6': 'country',
    '2.5.4.7': 'locality',
    '2.5.4.8': 'state or province',
    '2.5.4.9': 'street',
    '2.5.4.10': 'organization',
    '2.5.4.11': 'organizational unit',
    '2.5.4.12': 'title',
    '2.5.4.15': 'business category',
    '2.5.4.17': 'postal code',
    '2.5.4.42': 'given name',
    '2.5.4.43': 'initials',
    '2.5.4.46': 'distinguished name qualifier',
    '2.5.4.97': 'organization identifier',
    '0.9.2342.19200300.100.1.25': 'domain component',
    '1.3.6.1.4.1.311.60.2.1.1': 'locality of incorporation',
    '1.3.6.1.4.1.311.60.2.1.2': 'state of incorporation',
    '1.3.6.1.4.1.311.60.2.1.3': 'country of incorporation',
    '1.2.840.113549.1.9.1': 'email',
    '1.2.840.113549.1.9.2': 'unstructured name',
    '1.2.840.113549.1.9.3': 'content type',
    '1.2.840.113549.1.9.4': 'message digest',
    '1.2.840.113549.1.9.5': 'signing time',
    '1.2.840.113549.1.9.6': 'countersignature',
    '1.2.840.113549.1.9.15': 'S/MIME capabilities',
    '1.2.840.113549.1.9.16.1.4': 'timestamp information',
    '1.2.840.113549.1.9.16.2.12': 'signing certificate',
    '1.2.840.113549.1.9.16.2.14': 'timestamp (RFC 3161)',
    '1.2.840.113549.1.9.16.2.47': 'signing certificate (v2)',
    '1.2.840.113549.1.9.52': 'algorithm protection',
    '2.5.29.4': 'key usage restriction (1996 draft)',
    '2.5.29.10': 'basic constraints (1996 draft)',
    '2.5.29.14': 'subject key identifier',
    '2.5.29.15': 'key usage',
    '2.5.29.17': 'subject alternative name',
    '2.5.29.18': 'issuer alternative name',
    '2.5.29.19': 'basic constraints',
    '2.5.29.30': 'name constraints',
    '2.5.29.31': 'CRL distribution points',
    '2.5.29.32': 'certificate policies',
    '2.5.29.32.0': 'any policy',
    '2.5.29.35': 'authority key identifier',
    '2.5.29.36': 'policy constraints',
    '2.5.29.37': 'extended key usage',
    '2.5.29.54': 'inhibit any policy',
    '1.3.6.1.5.5.7.1.1': 'authority information access',
    '1.3.6.1.5.5.7.2.1': 'certification practice statement',
    '1.3.6.1.5.5.7.2.2': 'user notice',
    '1.3.6.1.5.5.7.3.1': 'server authentication',
    '1.3.6.1.5.5.7.3.2': 'client authentication',
    '1.3.6.1.5.5.7.3.3': 'code signing',
    '1.3.6.1.5.5.7.3.4': 'email protection',
    '1.3.6.1.5.5.7.3.8': 'timestamping',
    '1.3.6.1.5.5.7.3.9': 'OCSP signing',
    '1.3.6.1.5.5.7.48.1': 'OCSP',
    '1.3.6.1.5.5.7.48.2': 'CA issuers',
    '2.23.140.1.1': 'extended validation (CA/Browser Forum)',
    '2.23.140.1.2.1': 'domain validated (CA/Browser Forum)',
    '2.23.140.1.2.2': 'organization validated (CA/Browser Forum)',
    '2.23.140.1.2.3': 'individual validated (CA/Browser Forum)',
    '2.23.140.1.3': 'extended validation code signing (CA/Browser Forum)',
    '2.23.140.1.4.1': 'code signing (CA/Browser Forum)',
    '2.23.140.1.4.2': 'timestamping (CA/Browser Forum)',
    '2.16.840.1.113730.1.1': 'Netscape certificate type',
    '2.16.840.1.113730.1.13': 'Netscape comment',
    '1.3.6.1.4.1.11129.2.4.2': 'certificate transparency timestamps',
    '1.3.6.1.4.1.311.2.1.4': 'Authenticode: what was signed',
    '1.3.6.1.4.1.311.2.1.10': 'Authenticode: agency information',
    '1.3.6.1.4.1.311.2.1.11': 'Authenticode: statement type',
    '1.3.6.1.4.1.311.2.1.12': 'Authenticode: program name and web address',
    '1.3.6.1.4.1.311.2.1.15': 'Authenticode: a program (PE)',
    '1.3.6.1.4.1.311.2.1.21': 'individual code signing',
    '1.3.6.1.4.1.311.2.1.22': 'commercial code signing',
    '1.3.6.1.4.1.311.2.1.25': 'Authenticode: a cabinet',
    '1.3.6.1.4.1.311.2.4.1': 'another signature',
    '1.3.6.1.4.1.311.3.3.1': 'timestamp (RFC 3161)',
    '1.3.6.1.4.1.311.10.3.13': 'lifetime signing',
    '1.3.6.1.4.1.311.20.2': 'certificate template name',
    '1.3.6.1.4.1.311.21.1': 'CA version',
    '1.3.6.1.4.1.311.21.2': 'previous CA certificate’s hash',
    '1.3.6.1.4.1.311.21.7': 'certificate template',
    '1.3.6.1.4.1.311.21.10': 'application policies',
};
const oidName = (oid: string) => OIDS[oid] ?? oid;
const capital = (s: string) => (s && /^[a-z]/.test(s) ? s[0].toUpperCase() + s.slice(1) : s);

/** The parts of a name, in the order people read them, by their short form. */
const NAME_ORDER = ['2.5.4.3', '2.5.4.11', '2.5.4.10', '2.5.4.7', '2.5.4.8', '2.5.4.6'];

/** keyUsage's bits (RFC 5280 4.2.1.3), from the first. */
const KEY_USAGES: [string, string][] = [
    ['digitalSignature', 'signing'],
    ['nonRepudiation', 'vouching for what it signs (non-repudiation)'],
    ['keyEncipherment', 'encrypting keys'],
    ['dataEncipherment', 'encrypting data'],
    ['keyAgreement', 'agreeing on keys'],
    ['keyCertSign', 'signing certificates'],
    ['cRLSign', 'signing revocation lists'],
    ['encipherOnly', 'only encrypting, in key agreement'],
    ['decipherOnly', 'only decrypting, in key agreement'],
];

/** GeneralName's kinds by tag number (RFC 5280 4.2.1.6): its name in the ASN.1, and in words. */
const GENERAL_NAMES: Record<number, [string, string]> = {
    0: ['otherName', 'Other name'],
    1: ['rfc822Name', 'Email address'],
    2: ['dNSName', 'Domain name'],
    3: ['x400Address', 'X.400 address'],
    4: ['directoryName', 'Directory name'],
    5: ['ediPartyName', 'EDI party name'],
    6: ['uniformResourceIdentifier', 'Web address'],
    7: ['iPAddress', 'IP address'],
    8: ['registeredID', 'Registered ID'],
};

/** Past this many fields, values are left whole: a real signature has a few thousand. */
const FIELD_BUDGET = 40_000;

interface Certificate {
    tlv: Tlv;
    subject: [string, string][];
    issuer: [string, string][];
    serial: string;
    from: string;
    to: string;
    key: string;
    signedWith: string;
    usage: string[];
    authority: boolean | null;
}

interface Signer {
    issuer: [string, string][];
    serial: string;
    hash: string;
    signedAt?: string;
    program?: string;
    url?: string;
    timestamp?: { at: string; by: string };
}

export interface SignatureInfo {
    /** What it is: "Authenticode signature", "PKCS #7 signed data", "X.509 certificate". */
    what: string;
    certificates: Certificate[];
    signers: Signer[];
    /** For Authenticode, the hash of the program, and with what. */
    digest?: { algorithm: string; value: string };
    /** How many signatures it holds, counting those nested in the first. */
    signatures: number;
    fields: Field[];
    end: number;
    problems: string[];
}

/** What a value is, as its specification names it. */
interface Label {
    name: string;
    term?: string;
    value?: string;
    note?: string;
}

/** A name ("CN=…, O=…") as its parts. */
function readName(data: Uint8Array, t: Tlv | undefined): [string, string][] {
    const out: [string, string][] = [];
    for (const rdn of t?.children ?? [])
        for (const atv of rdn.children ?? []) if (atv.children?.length === 2 && atv.children[0].tag === OID) out.push([oidText(data, atv.children[0]), stringText(data, atv.children[1])]);
    return out;
}

/** A name in words: its common name (or organization), then the rest. */
export function nameText(name: [string, string][], full = false): string {
    const get = (oid: string) => name.filter(([k]) => k === oid).map(([, v]) => v);
    const main = get('2.5.4.3')[0] ?? get('2.5.4.10')[0] ?? name[0]?.[1] ?? '(no name)';
    if (!full) return main;
    const rest = NAME_ORDER.flatMap((oid) => get(oid)).filter((v, i, all) => v !== main && all.indexOf(v) === i);
    return rest.length ? `${main} (${rest.join(', ')})` : main;
}

/** An INTEGER's contents in hex, without the leading zero DER adds to keep it positive. */
const integerHex = (data: Uint8Array, t: Tlv) => hexText(data, t.contentAt + (data[t.contentAt] === 0 && t.end - t.contentAt > 1 ? 1 : 0), t.end);

/**
 * Reads a signature (PKCS #7 signed data) or a certificate starting at `at`, within `end`. Throws when it isn't DER, or
 * isn't either. Every value read is a field, named for what it is where it's known.
 */
export function readSignature(data: Uint8Array, at: number, end: number): SignatureInfo {
    const root = readTlv(data, at, end);
    const labels = new Map<Tlv, Label>();
    /** Names a value: the ASN.1's name for it (`term`), in words, what it says, and what the specification says about it. */
    const label = (t: Tlv | undefined, term: string | undefined, name: string, value?: string, note?: string) => {
        if (t) labels.set(t, { name, term, value, note: note ?? (term === undefined ? undefined : NAMED_NOTES[term]) });
    };
    // The DER inside a primitive value (an extension's value, a public key, a timestamp's information), read in its place.
    const inner = new Map<Tlv, Tlv>();
    const problems: string[] = [];
    const certificates: Certificate[] = [];
    const signers: Signer[] = [];
    let digest: SignatureInfo['digest'];
    let signatures = 0;
    const oidOf = (t: Tlv | undefined) => (t?.tag === OID ? oidText(data, t) : '');
    const text = (t: Tlv | undefined) => (t ? stringText(data, t) : '');
    const time = (t: Tlv | undefined) => (t ? timeText(data, t) : '');
    /**
     * The DER inside `t`'s contents, after `skip` bytes (a BIT STRING's count of unused bits); null when it isn't DER, all
     * of it. VeriSign's certificates of 1996 (Acrobat Reader 3's signature has one) end the value of their
     * keyUsageRestriction extension, from X.509's drafts of the time, with a zero after its DER: zeros after it are
     * taken quietly, as their own field.
     */
    const encapsulated = (t: Tlv | undefined, skip = 0): Tlv | null => {
        if (!t || t.contentAt + skip >= t.end) return null;
        try {
            const x = readTlv(data, t.contentAt + skip, t.end);
            if (x.end !== t.end && !data.subarray(x.end, t.end).every((v) => v === 0)) return null;
            inner.set(t, x);
            return x;
        } catch {
            return null;
        }
    };
    /** An AlgorithmIdentifier: the algorithm, then its parameters (NULL for RSA's, a curve for an elliptic curve key). */
    const algorithm = (t: Tlv | undefined, term: string, name: string, note?: string) => {
        const oid = oidOf(t?.children?.[0]);
        label(t, term, name, oidName(oid), note ?? NAMED_NOTES[term] ?? NAMED_NOTES.algorithm);
        label(t?.children?.[0], 'algorithm', 'Algorithm', oidName(oid), 'Which algorithm, by its object identifier.');
        const parameters = t?.children?.[1];
        if (parameters)
            label(
                parameters,
                'parameters',
                'Parameters',
                parameters.tag === 0x05 ? 'None (NULL)' : parameters.tag === OID ? oidName(oidOf(parameters)) : undefined,
                'What the algorithm needs besides the key; RSA’s are NULL, written as none.'
            );
        return oidName(oid);
    };
    /** A Name: a SEQUENCE of RelativeDistinguishedNames, each a SET of a kind of name and its value. */
    const name = (t: Tlv | undefined, term: string, words: string, note?: string) => {
        const parts = readName(data, t);
        label(t, term, words, nameText(parts, true), note ?? NAMED_NOTES[term] ?? NAMED_NOTES.Name);
        for (const rdn of t?.children ?? []) {
            for (const atv of rdn.children ?? []) {
                const [type, value] = atv.children ?? [];
                const kind = capital(oidName(oidOf(type)));
                label(atv, 'AttributeTypeAndValue', kind, text(value));
                label(type, 'type', 'Kind', kind, 'Which kind of name this is, by its object identifier.');
                label(value, 'value', 'Value', text(value), value ? `Written as a ${tagName(value.tag)}.` : undefined);
            }
            const first = rdn.children?.[0];
            label(rdn, 'RelativeDistinguishedName', first?.children ? capital(oidName(oidOf(first.children[0]))) : 'Part of the name', first?.children ? text(first.children[1]) : undefined);
        }
    };
    /** A GeneralName: a web address, domain name, email address or directory name, by its context tag. */
    const generalName = (t: Tlv) => {
        const [term, words] = GENERAL_NAMES[t.tag & 0x1f] ?? ['GeneralName', 'Name'];
        if ((t.tag & 0x1f) === 4) name(t.children?.[0], 'Name', 'Directory name');
        const value =
            (t.tag & 0x1f) === 7
                ? t.end - t.contentAt === 4
                    ? Array.from(data.subarray(t.contentAt, t.end)).join('.')
                    : hexText(data, t.contentAt, t.end, true)
                : (t.tag & 0x1f) === 4
                  ? nameText(readName(data, t.children?.[0]), true)
                  : t.children
                    ? undefined
                    : text(t);
        label(t, term, words, value);
        return value ?? '';
    };
    const generalNames = (t: Tlv | undefined, term: string, words: string, note?: string) => {
        const values = (t?.children ?? []).map(generalName);
        label(t, term, words, values.filter(Boolean).join(', '), note ?? NAMED_NOTES[term] ?? NAMED_NOTES.GeneralNames);
    };

    /** An extension's value, by its kind: the DER inside its OCTET STRING, named (RFC 5280 4.2). */
    const readExtensionValue = (oid: string, v: Tlv, c: Certificate) => {
        const kids = v.children ?? [];
        switch (oid) {
            case '2.5.29.19': {
                const ca = kids.find((x) => x.tag === BOOLEAN);
                const depth = kids.find((x) => x.tag === INTEGER);
                c.authority = !!ca && data[ca.contentAt] !== 0;
                label(ca, 'cA', 'May vouch for others', c.authority ? 'Yes' : 'No', 'Whether the key may sign other certificates: whether it’s an authority’s.');
                label(
                    depth,
                    'pathLenConstraint',
                    'Most authorities below it',
                    depth ? String(data[depth.end - 1]) : undefined,
                    'How many more authorities may come between it and a certificate it vouches for, at most.'
                );
                label(
                    v,
                    'BasicConstraints',
                    'Basic constraints',
                    `${c.authority ? 'may vouch for others' : 'may not vouch for others'}${depth ? `, through at most ${data[depth.end - 1]} more` : ''}`
                );
                return `${c.authority ? 'may vouch for others' : 'may not vouch for others'}`;
            }
            case '2.5.29.15': {
                if (v.tag !== BIT_STRING || v.end <= v.contentAt) return '';
                const bits = data.subarray(v.contentAt + 1, v.end);
                const set = KEY_USAGES.filter((_, i) => i < bits.length * 8 && bits[i >> 3] & (0x80 >> (i & 7)));
                const words = set.map(([, w]) => w).join(', ') || 'nothing';
                label(v, 'KeyUsage', 'Key usage', words, `Each bit, from the first, allows one use: ${KEY_USAGES.map(([t]) => t).join(', ')}.`);
                return words;
            }
            case '2.5.29.37': {
                c.usage = kids.map((u) => oidName(oidOf(u)));
                for (const u of kids) label(u, 'KeyPurposeId', 'Use', oidName(oidOf(u)));
                label(v, 'ExtKeyUsageSyntax', 'What the key may sign', c.usage.join(', '));
                return c.usage.join(', ');
            }
            case '2.5.29.14': {
                const id = hexText(data, v.contentAt, v.end);
                label(v, 'SubjectKeyIdentifier', 'Key identifier', id, 'A short name for the key, usually its SHA-1 hash: what certificates it vouches for point to it by.');
                return id;
            }
            case '2.5.29.35': {
                const id = kids.find((x) => x.tag === 0x80);
                const issuer = kids.find((x) => x.tag === 0xa1);
                const serial = kids.find((x) => x.tag === 0x82);
                label(id, 'keyIdentifier', 'Key identifier', id ? hexText(data, id.contentAt, id.end) : undefined, 'The issuer’s key, by its subject key identifier.');
                generalNames(issuer, 'authorityCertIssuer', 'Issuer’s issuer');
                label(serial, 'authorityCertSerialNumber', 'Issuer’s serial number', serial ? integerHex(data, serial) : undefined);
                const words = id ? hexText(data, id.contentAt, id.end) : serial ? `serial ${integerHex(data, serial)}` : '';
                label(v, 'AuthorityKeyIdentifier', 'Issuer’s key', words, 'Which of the issuer’s keys signed it.');
                return words;
            }
            case '2.5.29.17':
            case '2.5.29.18': {
                generalNames(v, 'GeneralNames', oid === '2.5.29.17' ? 'Subject’s other names' : 'Issuer’s other names');
                return labels.get(v)?.value ?? '';
            }
            case '2.5.29.31': {
                const where: string[] = [];
                for (const dp of kids) {
                    for (const part of dp.children ?? []) {
                        if (part.tag === 0xa0) {
                            const full = part.children?.[0];
                            if (full?.tag === 0xa0) generalNames(full, 'fullName', 'Where');
                            label(part, 'distributionPoint', 'Where', full ? labels.get(full)?.value : undefined);
                            if (full && labels.get(full)?.value) where.push(labels.get(full)!.value!);
                        } else if (part.tag === 0x81) label(part, 'reasons', 'For which reasons');
                        else if (part.tag === 0xa2) generalNames(part, 'cRLIssuer', 'Revocation list’s issuer');
                    }
                    label(dp, 'DistributionPoint', 'Revocation list', where.at(-1));
                }
                label(v, 'CRLDistributionPoints', 'Revocation lists', where.join(', '), 'Where to find the list of the issuer’s certificates it has revoked.');
                return where.join(', ');
            }
            case '2.5.29.32': {
                const policies: string[] = [];
                for (const info of kids) {
                    const [id, qualifiers] = info.children ?? [];
                    const policy = oidName(oidOf(id));
                    policies.push(policy);
                    label(id, 'policyIdentifier', 'Policy', policy);
                    for (const q of qualifiers?.children ?? []) {
                        const [qid, qualifier] = q.children ?? [];
                        const kind = oidOf(qid);
                        label(qid, 'policyQualifierId', 'Kind', oidName(kind));
                        let said = '';
                        if (kind === '1.3.6.1.5.5.7.2.1') {
                            said = text(qualifier);
                            label(qualifier, 'cPSuri', 'Where the statement is', said);
                        } else if (kind === '1.3.6.1.5.5.7.2.2') {
                            const explicit = qualifier?.children?.find((x) => STRING_TYPES.has(x.tag & 0x1f) && x.tag < 0x40);
                            said = text(explicit);
                            label(explicit, 'explicitText', 'Text', said);
                            label(qualifier, 'UserNotice', 'Notice', said);
                        }
                        label(q, 'PolicyQualifierInfo', capital(oidName(kind)), said);
                    }
                    label(qualifiers, 'policyQualifiers', 'Qualifiers');
                    label(info, 'PolicyInformation', 'Policy', policy);
                }
                label(v, 'CertificatePolicies', 'Policies', policies.join(', '), 'The rules the issuer says it followed in vouching for the subject.');
                return policies.join(', ');
            }
            case '1.3.6.1.5.5.7.1.1': {
                const said: string[] = [];
                for (const d of kids) {
                    const [method, location] = d.children ?? [];
                    const what = oidName(oidOf(method));
                    label(method, 'accessMethod', 'What for', what);
                    const where = location ? generalName(location) : '';
                    label(location, labels.get(location!)?.term ?? 'accessLocation', 'Where', where);
                    label(d, 'AccessDescription', capital(what), where);
                    said.push(`${what}: ${where}`);
                }
                label(v, 'AuthorityInfoAccessSyntax', 'Issuer’s services', said.join(', '), 'Where to ask whether it’s been revoked (OCSP), and where to get the issuer’s certificate.');
                return said.join(', ');
            }
        }
        return '';
    };

    const readCertificate = (t: Tlv, n: number): Certificate | null => {
        const tbs = t.children?.[0];
        if (t.tag !== SEQUENCE || tbs?.tag !== SEQUENCE || !tbs.children) return null;
        const parts = tbs.children;
        let i = 0;
        let version = 1;
        if (parts[0]?.tag === 0xa0) {
            const v = parts[0].children?.[0];
            version = (v ? data[v.end - 1] : 0) + 1;
            label(parts[0], 'version', 'Version', String(version), 'Written as the version less one: 2 for version 3, which has extensions. Version 1 writes none.');
            label(v, 'Version', 'Number', `${v ? data[v.end - 1] : ''}, meaning version ${version}`);
            i = 1;
        }
        const [serial, sigAlg, issuer, validity, subject, spki] = parts.slice(i, i + 6);
        if (serial?.tag !== INTEGER || validity?.tag !== SEQUENCE || spki?.tag !== SEQUENCE) return null;
        const c: Certificate = {
            tlv: t,
            subject: readName(data, subject),
            issuer: readName(data, issuer),
            serial: integerHex(data, serial),
            from: time(validity.children?.[0]),
            to: time(validity.children?.[1]),
            key: '',
            signedWith: algorithm(t.children?.[1], 'signatureAlgorithm', 'Signed with', 'How the issuer signed it: the same as the algorithm inside what’s signed.'),
            usage: [],
            authority: null,
        };
        const said = `Certificate ${n} (“${nameText(c.subject)}”)`;
        label(serial, 'serialNumber', 'Serial number', c.serial, 'The number the issuer gave it, unique among the issuer’s certificates.');
        algorithm(sigAlg, 'signature', 'Signed with', 'How the issuer signed it, inside what’s signed, so it can’t be changed.');
        // The algorithm is written twice, inside what's signed and out; RFC 5280 (4.1.1.2) has them be the same.
        const outer = t.children?.[1];
        if (sigAlg && outer && hexText(data, sigAlg.at, sigAlg.end) !== hexText(data, outer.at, outer.end))
            problems.push(
                `${said} says it’s signed with ${oidName(oidOf(sigAlg.children?.[0]))} inside what’s signed, but ${c.signedWith} outside it: RFC 5280 has the two be the same, and only the inside one is protected by the signature.`
            );
        name(issuer, 'issuer', 'Issuer', 'Who vouches for it.');
        name(subject, 'subject', 'Subject', 'Whose key it is.');
        label(validity, 'validity', 'Valid', `${c.from} to ${c.to}`, 'When it may be trusted: from, then to.');
        label(validity.children?.[0], 'notBefore', 'From', c.from, 'A UTCTime for years up to 2049, a GeneralizedTime from 2050 (RFC 5280 4.1.2.5).');
        label(validity.children?.[1], 'notAfter', 'To', c.to);
        for (const v of validity.children ?? []) if (!timeParts(data, v)) problems.push(`${said}’s validity has “${text(v)}”, which isn’t a time as DER writes one.`);
        if (c.from > c.to && timeParts(data, validity.children![0]) && timeParts(data, validity.children![1]))
            problems.push(`${said} is valid from ${c.from} to ${c.to}: it ends before it begins, so no one could trust it.`);
        // The key: RSA's size is its modulus's, in bits; an elliptic curve's, the curve's name.
        const keyAlg = algorithm(spki.children?.[0], 'algorithm', 'Kind of key');
        const bits = spki.children?.[1];
        label(bits, 'subjectPublicKey', 'Key', undefined, 'The key itself, in a BIT STRING: for RSA, the DER of its modulus and exponent.');
        const rsa = keyAlg === 'RSA' && bits?.tag === BIT_STRING ? encapsulated(bits, 1) : null;
        const modulus = rsa?.children?.[0];
        if (rsa && modulus?.tag === INTEGER) {
            let from = modulus.contentAt;
            while (from < modulus.end && data[from] === 0) from++;
            const size = from < modulus.end ? (modulus.end - from) * 8 - Math.clz32(data[from]) + 24 : 0;
            // A key's size is its name (RSA 2048), not a count: written without a separator.
            c.key = `RSA, ${size} bits`;
            label(rsa, 'RSAPublicKey', 'RSA key', c.key, 'RFC 8017’s RSAPublicKey: the modulus, then the public exponent.');
            label(modulus, 'modulus', 'Modulus', `${size} bits`, 'The product of two secret primes: its size is the key’s.');
            const exponent = rsa.children?.[1];
            label(
                exponent,
                'publicExponent',
                'Public exponent',
                exponent && exponent.end - exponent.contentAt <= 6 ? Number.parseInt(hexText(data, exponent.contentAt, exponent.end), 16).toLocaleString('en-US') : undefined,
                'Almost always 65,537.'
            );
        } else c.key = keyAlg === 'RSA' ? 'RSA' : keyAlg === 'elliptic curve' ? `elliptic curve ${oidName(oidOf(spki.children?.[0]?.children?.[1]))}` : keyAlg;
        label(spki, 'subjectPublicKeyInfo', 'Public key', c.key, 'The subject’s key, and what kind it is.');
        const unique = parts.slice(i + 6).filter((p) => p.tag === 0x81 || p.tag === 0xa1 || p.tag === 0x82 || p.tag === 0xa2);
        for (const u of unique) label(u, (u.tag & 0x1f) === 1 ? 'issuerUniqueID' : 'subjectUniqueID', (u.tag & 0x1f) === 1 ? 'Issuer’s unique ID' : 'Subject’s unique ID');
        // Extensions: what it may do.
        const extensions = parts.find((p) => p.tag === 0xa3);
        if (extensions && version < 3) problems.push(`${said} has extensions, but says it’s version ${version}: only version 3 has them (RFC 5280 4.1.2.1).`);
        const list = extensions?.children?.[0];
        label(extensions, 'extensions', 'Extensions', String(list?.children?.length ?? 0), 'What else it says about the key: what it may sign, whether it may vouch for others.');
        label(list, 'Extensions', 'Extensions', String(list?.children?.length ?? 0));
        const seen = new Set<string>();
        for (const ext of list?.children ?? []) {
            const [id, ...rest] = ext.children ?? [];
            const oid = oidOf(id);
            if (seen.has(oid)) problems.push(`${said} has the extension ${oidName(oid)} more than once, which RFC 5280 (4.2) doesn’t allow: programs may read either.`);
            seen.add(oid);
            const critical = rest.find((x) => x.tag === BOOLEAN);
            const value = rest.find((x) => x.tag === OCTET_STRING);
            label(id, 'extnID', 'Which', oidName(oid));
            label(critical, 'critical', 'Critical', critical && data[critical.contentAt] ? 'Yes' : 'No', 'Whether a program that doesn’t know the extension must refuse the certificate.');
            let said2 = '';
            if (value) {
                const v = encapsulated(value);
                if (!v) problems.push(`${said}’s ${oidName(oid)} extension isn’t DER inside, as RFC 5280 has every extension’s value be.`);
                else said2 = readExtensionValue(oid, v, c);
            }
            label(value, 'extnValue', 'Value', said2 || undefined, 'The extension’s own DER, inside an OCTET STRING.');
            label(ext, 'Extension', capital(oidName(oid)), said2 || undefined);
        }
        label(tbs, 'tbsCertificate', 'What’s signed', `version ${version}`, 'Everything the issuer’s signature covers.');
        const signature = t.children?.[2];
        label(signature, 'signatureValue', 'Issuer’s signature', signature ? bytesLabel(Math.max(0, signature.end - signature.contentAt - 1)) : undefined);
        label(t, 'Certificate', `Certificate ${n}`, nameText(c.subject));
        return c;
    };

    /**
     * An attribute certificate, which says something about someone and holds no key: the version 1 kind in [1]
     * (AttributeCertificateV1, RFC 5652 appendix A.2, obsolete), or RFC 5755's in [2]. Microsoft's timestamps of the
     * 2010s have one, its "Time Source Master Clock" vouching for the timestamping service's: RFC 5755's kind, but in
     * [1]. So which it is is told from its second value: a holder is a SEQUENCE, version 1's subject isn't.
     */
    const readAttributeCertificate = (t: Tlv) => {
        const [info, algorithmUsed, signature] = t.children ?? [];
        const [version, subject, issuer, signedWith, serial, validity, attributes, ...rest] = info?.children ?? [];
        const newer = subject?.tag === SEQUENCE;
        label(version, 'version', 'Version', version?.tag === INTEGER ? String(data[version.end - 1] + 1) : undefined, 'Written as the version less one: 0 for version 1.');
        if (newer) {
            // Holder: [0] whose certificate, [1] their name, [2] a hash of their certificate or key.
            for (const part of subject.children ?? []) {
                if (part.tag === 0xa1) generalNames(part, 'entityName', 'Holder’s name');
                else if (part.tag === 0xa0) label(part, 'baseCertificateID', 'Holder’s certificate');
                else if (part.tag === 0xa2) {
                    const kids = part.children ?? [];
                    const kind = kids.find((x) => x.tag === 0x0a);
                    const what = kind ? data[kind.end - 1] : -1;
                    label(kind, 'digestedObjectType', 'Hash of', ['Their public key', 'Their certificate', 'Something else'][what] ?? String(what));
                    algorithm(
                        kids.find((x) => x.tag === SEQUENCE),
                        'digestAlgorithm',
                        'Hash algorithm'
                    );
                    const hash = kids.find((x) => x.tag === BIT_STRING);
                    label(hash, 'objectDigest', 'Hash', hash ? hexText(data, Math.min(hash.contentAt + 1, hash.end), hash.end) : undefined);
                    label(part, 'objectDigestInfo', 'Holder’s hash');
                }
            }
            const named = subject.children?.find((x) => x.tag === 0xa1);
            label(subject, 'holder', 'Holder', named && labels.get(named)?.value);
        } else if (subject?.tag === 0xa1) generalNames(subject, 'subjectName', 'Subject');
        else if (subject?.tag === 0xa0) {
            generalNames(subject.children?.[0], 'issuer', 'Issuer');
            label(subject.children?.[1], 'serial', 'Serial number', undefined, 'The number that issuer gave the certificate.');
            label(subject, 'baseCertificateID', 'Subject’s certificate');
        }
        if (issuer?.tag === 0xa0) {
            const names = issuer.children?.[0];
            generalNames(names, 'issuerName', 'Issuer’s name');
            label(issuer, 'issuer', 'Issuer', names && labels.get(names)?.value, 'Who says it.');
        } else generalNames(issuer, 'issuer', 'Issuer', 'Who says it.');
        algorithm(signedWith, 'signature', 'Signed with', 'How the issuer signed it, inside what’s signed, so it can’t be changed.');
        label(serial, 'serialNumber', 'Serial number', serial?.tag === INTEGER ? integerHex(data, serial) : undefined, 'The number the issuer gave it.');
        const [from, to] = validity?.children ?? [];
        label(from, 'notBeforeTime', 'From', time(from));
        label(to, 'notAfterTime', 'To', time(to));
        label(validity, 'attCertValidityPeriod', 'Valid', `${time(from)} to ${time(to)}`);
        for (const attr of attributes?.children ?? []) {
            const [type, values] = attr.children ?? [];
            label(type, 'attrType', 'Which', oidName(oidOf(type)));
            label(values, 'attrValues', 'Values', String(values?.children?.length ?? 0));
            label(attr, 'Attribute', capital(oidName(oidOf(type))));
        }
        label(attributes, 'attributes', 'Attributes', String(attributes?.children?.length ?? 0));
        for (const x of rest) if (x.tag === SEQUENCE) label(x, 'extensions', 'Extensions', undefined, 'More about it, in the form a certificate’s extensions have.');
        label(info, newer ? 'AttributeCertificateInfo' : 'AttributeCertificateInfoV1', 'What’s signed');
        algorithm(algorithmUsed, 'signatureAlgorithm', 'Signed with', 'How the issuer signed it: the same as the algorithm inside what’s signed.');
        label(
            signature,
            'signature',
            'Issuer’s signature',
            signature ? bytesLabel(Math.max(0, signature.end - signature.contentAt - 1)) : undefined,
            'The issuer’s signature over the hash of what’s signed.'
        );
        label(t, t.tag === 0xa1 ? 'v1AttrCert' : 'v2AttrCert', 'Attribute certificate');
    };

    /** An SpcString: [0] UTF-16 (a BMPString, most significant byte first), or [1] ASCII. */
    const spcString = (t: Tlv | undefined): string => {
        if (!t || t.children) return '';
        const v = t.tag === 0x80 ? stringText(data, { ...t, tag: 0x1e }) : stringText(data, t);
        label(t, t.tag === 0x80 ? 'unicode' : 'ascii', t.tag === 0x80 ? 'Text, in UTF-16' : 'Text, in ASCII', v, 'SpcString: [0] for UTF-16 (most significant byte first), [1] for ASCII.');
        return v;
    };
    /** An SpcLink: [0] a web address in ASCII, [1] a serialized object (not read), or [2] a file's name, as an SpcString. */
    const spcLink = (t: Tlv | undefined): string => {
        if (!t) return '';
        const v = t.tag === 0x80 ? stringText(data, t) : t.tag === 0xa2 ? spcString(t.children?.[0]) : '';
        const [term, words] = t.tag === 0x80 ? ['url', 'Web address'] : t.tag === 0xa2 ? ['file', 'File name'] : ['moniker', 'Serialized object'];
        label(t, term, words, v, 'SpcLink: [0] a web address, [1] a serialized object, or [2] a file’s name.');
        return v;
    };

    /** A SignerInfo: which certificate is the signer's, what they vouched for, their signature; `counter` for a countersignature's. */
    const readSignerInfo = (si: Tlv, depth: number, eContentType: string): Signer => {
        const parts = si.children ?? [];
        const [version, sid] = parts;
        const signer: Signer = { issuer: readName(data, sid?.children?.[0]), serial: sid?.children?.[1]?.tag === INTEGER ? integerHex(data, sid.children[1]) : '', hash: '' };
        label(
            version,
            'version',
            'Version',
            version ? String(data[version.end - 1]) : undefined,
            '1 when the signer’s certificate is named by its issuer and serial number, 3 when by its key identifier.'
        );
        if (sid?.tag === SEQUENCE) {
            name(sid.children?.[0], 'issuer', 'Issuer');
            label(sid.children?.[1], 'serialNumber', 'Serial number', signer.serial, 'The number that issuer gave the certificate.');
            label(
                sid,
                'sid',
                'Signer’s certificate',
                `${nameText(signer.issuer)}’s, serial ${signer.serial}`,
                'Which certificate is the signer’s: its issuer and serial number (IssuerAndSerialNumber).'
            );
        } else if (sid?.tag === 0x80) {
            signer.serial = hexText(data, sid.contentAt, sid.end);
            label(sid, 'sid', 'Signer’s key', signer.serial, 'Which certificate is the signer’s, by its subject key identifier.');
        }
        signer.hash = algorithm(parts[2], 'digestAlgorithm', 'Hash algorithm', 'How what was signed, and the signed attributes, were hashed.');
        let rest = 3;
        const signed = parts[rest]?.tag === 0xa0 ? parts[rest++] : undefined;
        algorithm(parts[rest], 'signatureAlgorithm', 'Signed with');
        const signature = parts[rest + 1]?.tag === OCTET_STRING ? parts[rest + 1] : undefined;
        label(signature, 'signature', 'Signature', signature ? bytesLabel(signature.end - signature.contentAt) : undefined, 'The signer’s signature over the hash of the signed attributes.');
        const unsigned = parts.find((x) => x.tag === 0xa1);
        let digestSaid = false;
        for (const set of [signed, unsigned]) {
            if (!set) continue;
            label(
                set,
                set === signed ? 'signedAttrs' : 'unsignedAttrs',
                set === signed ? 'Signed attributes' : 'Unsigned attributes',
                String(set.children?.length ?? 0),
                set === signed ? 'What the signer vouches for: the hash of what was signed, and more.' : 'Added after signing: timestamps, more signatures.'
            );
            for (const attr of set.children ?? []) {
                const [type, values] = attr.children ?? [];
                const oid = oidOf(type);
                const value = values?.children?.[0];
                label(type, 'attrType', 'Which', oidName(oid));
                label(values, 'attrValues', 'Values', String(values?.children?.length ?? 0));
                let said: string | undefined;
                if (oid === '1.2.840.113549.1.9.3') {
                    said = oidName(oidOf(value));
                    label(value, 'ContentType', 'Content type', said, 'What was signed: the same as the signed data’s eContentType.');
                    if (set === signed && oidOf(value) !== eContentType)
                        problems.push(`A signer’s content type attribute says ${said}, but what was signed is ${oidName(eContentType)}: RFC 5652 has the two be the same.`);
                } else if (oid === '1.2.840.113549.1.9.4' && value) {
                    digestSaid = true;
                    said = hexText(data, value.contentAt, value.end);
                    label(value, 'MessageDigest', 'Hash of what was signed', said, 'The hash of the eContent, which the signature covers by covering this.');
                } else if (oid === '1.2.840.113549.1.9.5' && value) {
                    said = time(value);
                    if (depth === 0 || set === signed) signer.signedAt ??= said;
                    label(value, 'SigningTime', 'Signing time', said, 'When the signer says they signed: their own clock, not a timestamp’s.');
                } else if (oid === '1.3.6.1.4.1.311.2.1.12' && value) {
                    for (const part of value.children ?? []) {
                        // programName is [0] holding an SpcString; moreInfo, [1] holding an SpcLink.
                        const v = part.tag === 0xa0 ? spcString(part.children?.[0]) : spcLink(part.children?.[0]);
                        if (part.tag === 0xa0) signer.program = v.trim();
                        if (part.tag === 0xa1) signer.url = v.trim();
                        label(part, part.tag === 0xa0 ? 'programName' : part.tag === 0xa1 ? 'moreInfo' : undefined, part.tag === 0xa0 ? 'Program’s name' : 'Web address', v.trim());
                    }
                    said = [signer.program, signer.url].filter(Boolean).join(', ');
                    label(value, 'SpcSpOpusInfo', 'Program name and web address', said, 'What Windows shows as the program’s name, and the link it gives for more.');
                } else if (oid === '1.3.6.1.4.1.311.2.1.11' && value) {
                    said = (value.children ?? []).map((x) => oidName(oidOf(x))).join(', ');
                    for (const x of value.children ?? []) label(x, undefined, 'Kind', oidName(oidOf(x)), 'Whether it’s an individual’s or a company’s signature, by its object identifier.');
                    label(value, 'SpcStatementType', 'Statement type', said, 'Whether an individual or a company signed it.');
                } else if (oid === '1.2.840.113549.1.9.6' && value) {
                    // A countersignature: a SignerInfo whose signing time is the timestamp.
                    const counter = readSignerInfo(value, depth + 1, '1.2.840.113549.1.7.1');
                    const by = certificates.find((c) => c.serial === counter.serial);
                    signer.timestamp = { at: counter.signedAt ?? '', by: by ? nameText(by.subject) : `someone ${nameText(counter.issuer)} vouched for` };
                    said = signer.timestamp.at;
                    label(value, 'SignerInfo', 'Countersignature', said, 'A timestamping authority’s signature over this signer’s, with when it signed.');
                } else if ((oid === '1.3.6.1.4.1.311.3.3.1' || oid === '1.2.840.113549.1.9.16.2.14') && value) {
                    const stamp: { at?: string } = {};
                    const before = signers.length;
                    readContentInfo(value, depth + 1, stamp);
                    // Its signer's certificate may be in the timestamp, or with the program's.
                    const tsSigner = signers.length > before ? signers.at(-1) : undefined;
                    signer.timestamp = { at: stamp.at ?? '', by: tsSigner ? nameText(certificates.find((c) => c.serial === tsSigner.serial)?.subject ?? tsSigner.issuer) : '' };
                    signers.length = before;
                    said = signer.timestamp.at;
                } else if (oid === '1.3.6.1.4.1.311.2.4.1') {
                    for (const nested of values?.children ?? []) readContentInfo(nested, depth + 1);
                    said = `${values?.children?.length ?? 0} more`;
                }
                label(attr, 'Attribute', capital(oidName(oid)), said);
            }
        }
        if (signed && !digestSaid) problems.push('A signer’s signed attributes have no message digest, which RFC 5652 (5.3) has them hold: the signature doesn’t cover what was signed.');
        label(si, depth ? 'SignerInfo' : 'SignerInfo', 'Signer', nameText(certificates.find((c) => c.serial === signer.serial)?.subject ?? signer.issuer));
        return signer;
    };

    /** SignedData: the hash algorithms, what's signed, the certificates, the signers; `depth` for those nested in signers' attributes. */
    const readSignedData = (sd: Tlv, depth: number, timestamp?: { at?: string }) => {
        if (sd.tag !== SEQUENCE || !sd.children) throw new Error('its signed data isn’t laid out as signed data is');
        signatures++;
        label(sd, 'SignedData', 'Signed data');
        const [version, algorithms, content] = sd.children;
        label(version, 'version', 'Version', version ? String(data[version.end - 1]) : '', 'CMSVersion: 1 for signed data as PKCS #7 has it, higher for what only CMS has.');
        const hashes = (algorithms?.children ?? []).map((a) => algorithm(a, 'DigestAlgorithmIdentifier', 'Hash algorithm'));
        label(algorithms, 'digestAlgorithms', 'Hash algorithms', hashes.join(', '), 'The hash algorithms the signers use.');
        // What's signed: Authenticode's says what the program's hash is.
        const contentType = oidOf(content?.children?.[0]);
        label(content, 'encapContentInfo', 'What’s signed', oidName(contentType), 'What was signed, or for a detached signature only what kind of thing it was.');
        label(content?.children?.[0], 'eContentType', 'Content type', oidName(contentType));
        const wrapper = content?.children?.[1];
        const eContent = wrapper?.children?.[0];
        label(wrapper, 'eContent', 'Content', undefined, 'What was signed, inside [0]: an OCTET STRING in CMS, or for Authenticode its SpcIndirectDataContent as it is.');
        if (contentType === '1.3.6.1.4.1.311.2.1.4' && eContent?.tag === SEQUENCE) {
            label(eContent, 'SpcIndirectDataContent', 'Authenticode content', undefined, 'What the program is, and its hash.');
            const [what, digestInfo] = eContent.children ?? [];
            const kind = oidName(oidOf(what?.children?.[0]));
            label(what, 'data', 'What it is', kind);
            label(what?.children?.[0], 'type', 'Kind', kind, 'What kind of thing the hash is of, by its object identifier: a program, an installer, a script.');
            const image = what?.children?.[1];
            if (image?.tag === SEQUENCE) {
                const flags = image.children?.find((x) => x.tag === BIT_STRING);
                const file = image.children?.find((x) => x.tag === 0xa0);
                label(flags, 'flags', 'Flags', undefined, 'SpcPeImageFlags: kept for older versions of Windows; it’s empty, and Windows ignores it.');
                label(file, 'file', 'File', spcLink(file?.children?.[0]), 'SpcLink: Windows writes “<<<Obsolete>>>” here, and ignores it.');
                label(image, 'value', 'Details', undefined, 'SpcPeImageData, for a program.');
            }
            const alg = algorithm(digestInfo?.children?.[0], 'digestAlgorithm', 'Hash algorithm');
            const value = digestInfo?.children?.[1];
            if (value?.tag === OCTET_STRING) {
                const hash = hexText(data, value.contentAt, value.end);
                label(value, 'digest', 'Hash of the program', hash, 'What Windows compares with the program’s own, to tell it hasn’t changed since.');
                if (!depth) digest = { algorithm: alg, value: hash };
            }
            label(digestInfo, 'messageDigest', 'Program’s hash', alg, 'DigestInfo: the hash algorithm, then the hash.');
        } else if (contentType === '1.2.840.113549.1.9.16.1.4' && eContent?.tag === OCTET_STRING) {
            // A timestamp's: when, in its TSTInfo (version, policy, the hash it stamped, a serial number, the time).
            const tst = encapsulated(eContent);
            if (!tst) problems.push('A timestamp’s information isn’t DER.');
            else {
                const [tv, policy, imprint, serial, genTime] = tst.children ?? [];
                const at = genTime?.tag === 0x18 ? time(genTime) : '';
                if (timestamp) timestamp.at = at;
                label(tv, 'version', 'Version', tv ? String(data[tv.end - 1]) : undefined, 'The version of TSTInfo: always 1.');
                label(policy, 'policy', 'Policy', oidName(oidOf(policy)), 'The rules the timestamping authority says it followed.');
                algorithm(imprint?.children?.[0], 'hashAlgorithm', 'Hash algorithm');
                const hashed = imprint?.children?.[1];
                label(hashed, 'hashedMessage', 'Hash stamped', hashed ? hexText(data, hashed.contentAt, hashed.end) : undefined, 'The hash of the signature it stamps.');
                label(imprint, 'messageImprint', 'What it stamped');
                label(serial, 'serialNumber', 'Serial number', serial?.tag === INTEGER ? integerHex(data, serial) : undefined, 'The number the authority gave this stamp, different for each.');
                label(genTime, 'genTime', 'When', at, 'When the timestamping authority says it stamped it, by its own clock.');
                for (const x of (tst.children ?? []).slice(5)) {
                    if (x.tag === SEQUENCE) label(x, 'accuracy', 'Accuracy', undefined, 'How far from the time it may be: seconds, milliseconds, microseconds.');
                    else if (x.tag === BOOLEAN) label(x, 'ordering', 'Ordering');
                    else if (x.tag === INTEGER) label(x, 'nonce', 'Nonce', integerHex(data, x), 'A number from the request, to match the answer to it.');
                    else if (x.tag === 0xa0) generalNames(x, 'tsa', 'Timestamping authority');
                    else if (x.tag === 0xa1) label(x, 'extensions', 'Extensions', undefined, 'More about the stamp, in the form a certificate’s extensions have.');
                }
                label(tst, 'TSTInfo', 'Timestamp information', at);
            }
            label(eContent, undefined, 'Timestamp information', timestamp?.at, 'TSTInfo’s DER, inside an OCTET STRING.');
        } else if (eContent?.tag === OCTET_STRING) label(eContent, undefined, 'Data', bytesLabel(eContent.end - eContent.contentAt), 'What was signed, as it is.');
        // Then [0] certificates, [1] revocation lists, and the signers.
        const rest = sd.children.slice(3);
        const certs = rest.find((x) => x.tag === 0xa0);
        const start = certificates.length;
        for (const c of certs?.children ?? []) {
            if (c.tag === 0xa1 || c.tag === 0xa2) {
                readAttributeCertificate(c);
                continue;
            }
            const read = readCertificate(c, certificates.length + 1);
            if (read) certificates.push(read);
        }
        label(
            certs,
            'certificates',
            'Certificates',
            String(certificates.length - start),
            'The signers’ certificates, and those of whoever vouches for them, so they can be followed up to an authority people trust.'
        );
        label(
            rest.find((x) => x.tag === 0xa1),
            'crls',
            'Revocation lists'
        );
        const signerSet = rest.find((x) => x.tag === SET);
        label(signerSet, 'signerInfos', 'Signers', String(signerSet?.children?.length ?? 0));
        for (const si of signerSet?.children ?? []) signers.push(readSignerInfo(si, depth, contentType));
    };

    /** A ContentInfo: what it holds, then the content in [0]. Signed data is read; anything else is said, at the top refused. */
    const readContentInfo = (info: Tlv, depth: number, timestamp?: { at?: string }) => {
        if (depth > 4) return;
        const type = oidOf(info.children?.[0]);
        label(info.children?.[0], 'contentType', 'Content type', oidName(type));
        label(info, 'ContentInfo', depth ? 'Signature' : 'Signature', oidName(type));
        if (type !== '1.2.840.113549.1.7.2') {
            if (!depth) throw new Error(`it holds ${oidName(type) || 'something'}, not signed data`);
            return;
        }
        label(info.children?.[1], 'content', 'Content', undefined, 'The signed data, inside [0].');
        const sd = info.children?.[1]?.children?.[0];
        if (!sd) throw new Error('its signed data isn’t laid out as signed data is');
        readSignedData(sd, depth, timestamp);
    };

    let what: string;
    // The first Authenticode signatures (1996 and 1997: Internet Explorer 3's and Acrobat Reader 3's installers, in
    // Counterstrike's INTERNET folder) are the signed data alone, version 0, without the ContentInfo around it; so is
    // the bag of certificates Internet Explorer 3's softpub.dll keeps, holding plain data, certificates and no signers.
    const held = root.tag === SEQUENCE && root.children?.[0]?.tag === INTEGER && root.children[1]?.tag === SET ? oidOf(root.children[2]?.children?.[0]) : '';
    const bare = held === '1.3.6.1.4.1.311.2.1.4' || (held === '1.2.840.113549.1.7.1' && root.children?.[3]?.tag === 0xa0);
    if (bare || (root.tag === SEQUENCE && oidOf(root.children?.[0]))) {
        if (bare) readSignedData(root, 0);
        else readContentInfo(root, 0);
        what = digest
            ? `Authenticode signature${bare ? ' (the first kind, 1996–97)' : ''}`
            : !signers.length && certificates.length
              ? `Certificates (PKCS #7, no signer${bare ? '; the signed data alone' : ''})`
              : 'Signed data (PKCS #7)';
        const top = labels.get(root);
        if (top) labels.set(root, { ...top, name: what, value: bare ? top.value : 'signed data' });
    } else {
        const alone = readCertificate(root, 1);
        if (!alone) throw new Error('it’s neither signed data (PKCS #7) nor a certificate (X.509)');
        certificates.push(alone);
        what = 'Certificate (X.509)';
    }
    for (const s of signers)
        if (!certificates.some((c) => c.serial === s.serial))
            problems.push(`The certificate of the signer ${nameText(s.issuer)} vouched for (serial ${s.serial}) isn’t in it: what signed it can’t be told from it.`);

    // Every value as a field: its tag, its length, then its contents (the values it holds, or what it says).
    let budget = FIELD_BUDGET;
    const derSaid: string[] = [];
    const toField = (t: Tlv): Field => {
        const l = labels.get(t);
        const n = t.end - t.contentAt;
        const kind = t.tag & 0x1f;
        const universal = t.tag < 0x40;
        let value = l?.value;
        let raw: string | undefined;
        if (!t.children) {
            if (t.tag === OID) raw = oidText(data, t);
            // As stored: a small number as it is, up to a serial number's 20 bytes in hex; past that (a key's modulus) the value says it.
            else if (t.tag === INTEGER) raw = n <= 6 ? String(Number.parseInt(hexText(data, t.contentAt, t.end) || '0', 16)) : n <= 21 ? `0x${hexText(data, t.contentAt, t.end)}` : undefined;
            else if (t.tag === BOOLEAN) raw = `0x${hexText(data, t.contentAt, t.end)}`;
            if (value === undefined) {
                if (t.tag === OID) value = oidName(raw!);
                else if (t.tag === INTEGER) value = n <= 6 ? raw : integerHex(data, t);
                else if (t.tag === BOOLEAN) value = data[t.contentAt] ? 'Yes' : 'No';
                else if (universal && STRING_TYPES.has(kind)) value = stringText(data, t);
                else if (t.tag === 0x17 || t.tag === 0x18) value = timeText(data, t);
                else if (t.tag === 0x05) value = 'None';
                else value = n <= 32 ? hexText(data, t.contentAt, t.end, true) : bytesLabel(n);
            }
        }
        // A value that holds others says how many, when there's nothing closer to say.
        else value ??= `${t.children.length} ${t.children.length === 1 ? 'value' : 'values'}`;
        const note = l?.note ?? (universal ? TYPE_NOTES[kind] : undefined) ?? OTHER_TYPE_NOTE;
        const problem = derProblem(data, t);
        if (problem) derSaid.push(`${l?.name ?? tagName(t.tag)} at ${t.at.toLocaleString('en-US')} ${problem}.`);
        const whole: Field = { ...field(l?.name ?? tagName(t.tag), t.at, t.end - t.at, value, note, l?.term ?? tagName(t.tag), raw) };
        if (--budget < 0) return whole;
        const lengthSize = t.contentAt - t.at - 1;
        const long = lengthSize > 1;
        const tag: Field = {
            ...field(
                'Tag',
                t.at,
                1,
                tagName(t.tag),
                'What kind of value follows: its class in the top two bits, whether it holds other values in the next, and its number in the low five.',
                'identifier octets',
                `0x${hexText(data, t.at, t.at + 1)}`
            ),
            facts: tagFacts(t.tag),
        };
        const length: Field = {
            ...field(
                'Length',
                t.at + 1,
                lengthSize,
                bytesLabel(n),
                'How many bytes the contents take. Under 128, one byte says it; otherwise the first byte is 0x80 plus how many bytes of length follow, most significant first.',
                'length octets',
                n
            ),
            facts: [['Form', long ? `long: 0x${hexText(data, t.at + 1, t.at + 2)} says ${lengthSize - 1} ${lengthSize - 1 === 1 ? 'byte' : 'bytes'} of length follow` : 'short: one byte']],
        };
        // Its tag, length and contents.
        budget -= 3;
        const children: Field[] = [tag, length];
        if (t.children) children.push(...t.children.map(toField));
        else if (n) {
            const contents = field('Contents', t.contentAt, n, value, contentsNote(t.tag), 'contents octets', raw);
            const encapsulatedTlv = inner.get(t);
            if (t.tag === BIT_STRING) {
                contents.children = [
                    field(
                        'Unused bits',
                        t.contentAt,
                        1,
                        data[t.contentAt],
                        'How many of the last byte’s low bits aren’t part of the string: 0 when it’s whole bytes.',
                        'unused bits',
                        data[t.contentAt]
                    ),
                    ...(n > 1
                        ? [
                              encapsulatedTlv
                                  ? toField(encapsulatedTlv)
                                  : field(
                                        'Bits',
                                        t.contentAt + 1,
                                        n - 1,
                                        n - 1 <= 32 ? hexText(data, t.contentAt + 1, t.end, true) : bytesLabel(n - 1),
                                        'The bits themselves, the first in the top of the first byte.',
                                        'bits'
                                    ),
                          ]
                        : []),
                ];
            } else if (encapsulatedTlv)
                contents.children = [
                    toField(encapsulatedTlv),
                    ...(encapsulatedTlv.end < t.end
                        ? [
                              field(
                                  'Zeros',
                                  encapsulatedTlv.end,
                                  t.end - encapsulatedTlv.end,
                                  bytesLabel(t.end - encapsulatedTlv.end),
                                  'Zeros after the DER inside, as VeriSign’s tools of 1996 wrote them.'
                              ),
                          ]
                        : []),
                ];
            children.push(contents);
        }
        return { ...whole, children };
    };
    const fields = [toField(root)];
    if (budget < 0) problems.push('It holds more values than any real signature: past the first ones, each is left as one field, not broken down.');
    if (derSaid.length)
        problems.push(
            `It breaks DER’s rules, though BER would allow it: ${derSaid.slice(0, 3).join(' ')}${derSaid.length > 3 ? ` And ${(derSaid.length - 3).toLocaleString('en-US')} more.` : ''} A signature is checked over its exact bytes, so DER allows only one way to write each value.`
        );
    return { what, certificates, signers, digest, signatures, fields, end: root.end, problems };
}

/** The certificates as rows. */
export function certificateRows(info: SignatureInfo): TableRow[] {
    return info.certificates.map((c) => ({
        group: c.usage.includes('timestamping') ? 'Timestamping' : c.usage.includes('code signing') ? 'Code signing' : c.authority ? 'Authorities' : 'Other',
        cells: { subject: nameText(c.subject, true), issuer: nameText(c.issuer), from: c.from.slice(0, 10), to: c.to.slice(0, 10), key: c.key, serial: c.serial },
    }));
}

/** Who signed it, in words: the signer and who vouches for them, for a summary. */
export function signedBy(info: SignatureInfo): string {
    const signer = info.signers[0];
    if (!signer) return info.certificates[0] ? nameText(info.certificates[0].subject) : 'no one';
    const cert = info.certificates.find((c) => c.serial === signer.serial);
    return cert ? `${nameText(cert.subject)}, vouched for by ${nameText(cert.issuer)}` : `someone ${nameText(signer.issuer)} vouched for`;
}

const parser: FormatParser = {
    parse(data) {
        let info: SignatureInfo;
        try {
            info = readSignature(data, 0, data.length);
        } catch (e) {
            throw new Error(`This isn’t a signature or a certificate: ${e instanceof Error ? e.message : String(e)}.`, { cause: e });
        }
        const signer = info.signers[0];
        const fields = [...info.fields];
        let end = info.end;
        // Authenticode pads its signature to 8 bytes with zeros (WIN_CERTIFICATE's length is a multiple of 8): saved as it's stored, they come along.
        if (end < data.length && data.length - end < 8 && data.subarray(end).every((v) => v === 0)) {
            fields.push(field('Padding', end, data.length - end, bytesLabel(data.length - end), 'Zeros, as Windows programs pad their signatures to 8 bytes.'));
            end = data.length;
        }
        const rows = certificateRows(info);
        return {
            title: info.what,
            summary: [
                ...(info.certificates.length && info.what === 'Certificate (X.509)'
                    ? [
                          ['Subject', nameText(info.certificates[0].subject, true)] as [string, string],
                          ['Issuer', nameText(info.certificates[0].issuer, true)] as [string, string],
                          ['Valid', `${info.certificates[0].from} to ${info.certificates[0].to}`] as [string, string],
                          ['Key', info.certificates[0].key] as [string, string],
                      ]
                    : info.signers.length
                      ? [['Signed by', signedBy(info)] as [string, string]]
                      : // A bag of certificates: nothing in it is signed, only carried.
                        [['Signed by', 'no one: it only carries certificates'] as [string, string]]),
                ...(signer?.program || signer?.url ? [['Program', [signer.program, signer.url].filter(Boolean).join(', ')] as [string, string]] : []),
                ...(info.digest ? [['Program’s hash', `${info.digest.algorithm}: ${info.digest.value}`] as [string, string]] : []),
                ...(signer?.signedAt ? [['Signed on', signer.signedAt] as [string, string]] : []),
                ...(signer?.timestamp ? [['Timestamped', `${signer.timestamp.at}${signer.timestamp.by ? `, by ${signer.timestamp.by}` : ''}`] as [string, string]] : []),
                ...(info.signatures > 1 ? [['Signatures', `${info.signatures}: the first, and ${info.signatures - 1} more inside it (with other hash algorithms)`] as [string, string]] : []),
                ['Certificates', String(info.certificates.length)],
                ['Checked', 'No: this says what the signature and certificates say, not whether they hold'],
            ],
            fields,
            entries:
                info.certificates.length > (info.what === 'Certificate (X.509)' ? 1 : 0)
                    ? info.certificates.map((c, i) => ({
                          name: null,
                          label: `Certificate ${i + 1} ${nameText(c.subject).replace(/[\\/:*?"<>|]/g, '_')}.cer`,
                          offset: c.tlv.at,
                          size: c.tlv.end - c.tlv.at,
                          data: data.subarray(c.tlv.at, c.tlv.end),
                          meta: { Issuer: nameText(c.issuer), Valid: `${c.from.slice(0, 10)} to ${c.to.slice(0, 10)}` },
                      }))
                    : undefined,
            preview: rows.length
                ? {
                      kind: 'table',
                      columns: [
                          { key: 'subject', label: 'Subject' },
                          { key: 'issuer', label: 'Issuer' },
                          { key: 'from', label: 'From' },
                          { key: 'to', label: 'To' },
                          { key: 'key', label: 'Key' },
                          { key: 'serial', label: 'Serial number' },
                      ],
                      groups: [...new Set(rows.map((r) => r.group))],
                      rows,
                  }
                : undefined,
            end,
            warnings: info.problems,
        };
    },
};

export default parser;
