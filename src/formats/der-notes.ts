/**
 * What the parts of certificates and signatures are, for the Structure view: by the name their specification gives them
 * (RFC 5280, 5652, 3161 and 5755, X.501, and Microsoft's Authenticode), used where pkcs7.ts says nothing closer about one;
 * then by ASN.1 type, for a value no specification read here names, and for how each type writes its contents (X.690,
 * section 8).
 */

/** By the ASN.1's own name. */
export const NAMED_NOTES: Record<string, string> = {
    // Names (X.501, RFC 5280 4.1.2.4)
    Name: 'A name in parts, usually from the widest, the country, to the narrowest, whose it is.',
    RelativeDistinguishedName: 'One part of the name. It’s a SET because the standard lets a part have more than one kind of name; it nearly always has one.',
    AttributeTypeAndValue: 'A kind of name (a country, an organization…), then the name itself.',
    issuer: 'Who vouches for it: the subject of the certificate whose key signed this one.',
    GeneralName: 'A name of one kind of several. Its tag’s number says which.',
    otherName: 'A name of a kind not in the standard’s list: an object identifier says which.',
    rfc822Name: 'An email address, in ASCII.',
    dNSName: 'A domain name, in ASCII.',
    x400Address: 'An address in X.400, an older mail system.',
    directoryName: 'A name in parts, as a certificate’s subject has it.',
    ediPartyName: 'A name in EDI, businesses’ electronic data interchange.',
    uniformResourceIdentifier: 'A web address, in ASCII.',
    iPAddress: 'An IP address: 4 bytes, or 16 for IPv6.',
    registeredID: 'An object identifier someone registered for themselves.',
    // Certificates (RFC 5280)
    Certificate: 'Says whose a public key is: what’s signed, the algorithm it’s signed with, and the signature of whoever vouches for it.',
    Version: 'The version less one, so 2 is version 3.',
    notAfter: 'After this it’s no longer to be trusted, unless a timestamp shows that what it signed was signed before.',
    algorithm: 'Which algorithm, by its object identifier, and anything it needs to know besides the key.',
    issuerUniqueID: 'Tells the issuer from an earlier one with the same name. RFC 5280 has new certificates leave it out.',
    subjectUniqueID: 'Tells the subject from an earlier one with the same name. RFC 5280 has new certificates leave it out.',
    Extensions: 'The list itself: an entry for each extension.',
    Extension: 'One extension: which it is, whether it’s critical, and its value.',
    extnID: 'Which extension, by its object identifier.',
    signatureValue: 'The issuer’s signature over the hash of what’s signed. Their own certificate has the key to check it with.',
    // Extensions' values (RFC 5280 4.2)
    BasicConstraints: 'Whether the subject is an authority, whose key may sign other certificates. An empty one says it isn’t.',
    ExtKeyUsageSyntax: 'What the key may be used for. Signing programs is one use: a key whose list leaves it out can’t.',
    KeyPurposeId: 'One use the key may be put to, by its object identifier.',
    authorityCertIssuer: 'Who vouches for the issuer’s own certificate. With its serial number, it says which certificate that is.',
    authorityCertSerialNumber: 'The serial number of the issuer’s own certificate.',
    GeneralNames: 'A list of names, each of any kind.',
    DistributionPoint: 'One place the list of revoked certificates can be had from.',
    distributionPoint: 'Where the list is, as a list of names or a name to add to the issuer’s.',
    fullName: 'Where the list is, usually one web address. More than one are places to get the same list.',
    reasons: 'Which reasons for revoking a certificate this list covers, a bit for each. Without it, all of them.',
    cRLIssuer: 'Who signs the list, when it isn’t the certificate’s issuer.',
    PolicyInformation: 'One policy: which it is, and anything the issuer says about it.',
    policyIdentifier: 'Which set of rules, by an object identifier the issuer, or a standards body, gave it.',
    policyQualifiers: 'More about the policy: where to read it, or a notice to show.',
    PolicyQualifierInfo: 'One thing said about the policy: what kind it is, then what it says.',
    policyQualifierId: 'Whether it’s the web address of the issuer’s statement, or a notice to show.',
    cPSuri: 'The web address of the issuer’s certification practice statement: how it checks who it vouches for.',
    UserNotice: 'A notice a program may show to whoever relies on the certificate.',
    explicitText: 'The notice’s text, at most 200 characters.',
    AccessDescription: 'One service of the issuer’s: what it’s for, then where it is.',
    accessMethod: 'What’s there: the issuer’s certificate, or a server that answers whether this one is revoked (OCSP).',
    accessLocation: 'Where the service is.',
    // Attribute certificates (RFC 5652 10.2.2 and appendix A.2; RFC 5755)
    v1AttrCert: 'Says something about someone, and holds no key. Microsoft’s vouch for the clock a timestamp was made by.',
    v2AttrCert: 'Says something about someone, and holds no key.',
    AttributeCertificateInfo: 'Everything the issuer’s signature covers.',
    AttributeCertificateInfoV1: 'Everything the issuer’s signature covers.',
    holder: 'Who it’s about: by name, by their certificate, or by a hash.',
    entityName: 'The holder’s name, as a list of names.',
    objectDigestInfo: 'A hash that ties it to the holder’s own certificate or key.',
    digestedObjectType: 'What the hash is of: 0 for a public key, 1 for a certificate, 2 for something else.',
    objectDigest: 'The hash itself, in a BIT STRING.',
    issuerName: 'The issuer’s name, as a list of names.',
    subjectName: 'Who it’s about.',
    baseCertificateID: 'Whose certificate it’s about, by its issuer and serial number.',
    attCertValidityPeriod: 'When it holds: from, then to.',
    notBeforeTime: 'It doesn’t hold before this.',
    notAfterTime: 'It doesn’t hold after this.',
    attributes: 'What it says about them: a list of attributes, each a kind and its values.',
    // Signed data (RFC 5652)
    ContentInfo: 'The wrapping around anything PKCS #7 holds: what kind of thing it is, then the thing.',
    contentType: 'What kind of thing it holds, by its object identifier.',
    SignedData: 'What was signed, the certificates, and who signed it.',
    DigestAlgorithmIdentifier: 'One hash algorithm, so a reader can work out the hash as it goes.',
    eContentType: 'What kind of thing was signed, by its object identifier.',
    crls: 'Lists of revoked certificates, for whoever checks the signature.',
    signerInfos: 'An entry for each signer. Most signatures have one.',
    SignerInfo: 'One signer: which certificate is theirs, what they vouch for, and their signature.',
    signatureAlgorithm: 'How the signer signed it.',
    Attribute: 'One attribute: which it is, then its values.',
    attrType: 'Which attribute, by its object identifier.',
    attrValues: 'The attribute’s values. Nearly every kind has just one.',
    // Authenticode
    data: 'What kind of thing the hash is of, and more about it.',
    digestAlgorithm: 'The algorithm the hash was worked out with.',
    programName: 'The program’s name, in [0].',
    moreInfo: 'Where to read more about the program, in [1].',
    // Timestamps (RFC 3161)
    hashAlgorithm: 'The algorithm the stamped hash was worked out with.',
    messageImprint: 'The hash that was sent to be stamped, and its algorithm. The authority never sees what it’s the hash of.',
    TSTInfo: 'What the timestamping authority signs: the hash it was sent, and when.',
    ordering: 'Whether this authority’s stamps can always be put in order by their times.',
    tsa: 'The timestamping authority’s name.',
};

/** By a universal type's tag number, for a value nothing here names. */
export const TYPE_NOTES: Record<number, string> = {
    1: 'True or false.',
    2: 'A whole number, of any size.',
    3: 'A string of bits.',
    4: 'Any bytes at all.',
    5: 'Holds nothing: it only takes a value’s place.',
    6: 'An object identifier: a number for a thing (an algorithm, a kind of name), from a tree whose branches are handed out so that no two are the same.',
    10: 'One of a list of choices, by its number.',
    12: 'Text in UTF-8.',
    16: 'Values in a set order, each with its own meaning.',
    17: 'Values in no particular order. DER sorts them by their bytes, so there’s only one way to write a set.',
    18: 'Text of digits and spaces only.',
    19: 'Text of letters, digits, spaces and a few signs, which any system can print.',
    20: 'Text in an old teletext character set, though most tools wrote Latin letters as Windows does.',
    22: 'Text in ASCII.',
    23: 'A date and time, its year in two digits.',
    24: 'A date and time, its year in four digits.',
    26: 'Text of ASCII’s printable characters.',
    28: 'Text at 4 bytes per character.',
    30: 'Text at 2 bytes per character.',
};

/** What any other tag is: its meaning depends on where it is. */
export const OTHER_TYPE_NOTE = 'What a tag with a number in brackets means depends on where it is: it marks which of the optional values, or of the choices, this one is.';

/** How a type writes its contents, by its tag number (X.690, 8.2 to 8.23, 11.7 and 11.8). */
const CONTENTS: Record<number, string> = {
    1: 'One byte: 0xFF for true, 0 for false.',
    2: 'The number, its most significant byte first. The first bit is the sign, so a positive number that would start with a 1 has a zero byte put before it.',
    3: 'The first byte says how many bits at the end aren’t used; the bits follow, the first in the top of the first byte.',
    4: 'The bytes themselves.',
    6: 'The identifier’s numbers. The first two share a byte (40 times the first, plus the second); each after it takes 7 bits per byte, with the top bit set on all its bytes but the last.',
    10: 'The choice’s number, written as an INTEGER is.',
    12: 'The text, in UTF-8.',
    20: 'The text, a byte per character.',
    23: 'The time in ASCII, as YYMMDDHHMMSSZ: years from 50 are in the 1900s, those below it in the 2000s. Z means it’s in UTC.',
    24: 'The time in ASCII, as YYYYMMDDHHMMSSZ, with fractions of a second after a point when it has them. Z means it’s in UTC.',
    28: 'The text, at 4 bytes per character, the most significant first.',
    30: 'The text, at 2 bytes per character, the most significant first.',
};

/** How a value's contents are written: `tag` is its first byte. */
export function contentsNote(tag: number): string {
    if (tag >= 0x40) return 'The value’s bytes. Its tag stands in for its type’s own, so the specification says how to read them.';
    return CONTENTS[tag & 0x1f] ?? 'The text, a byte per character.';
}
