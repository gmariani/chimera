import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Field, Parsed } from '../core/types';
import { gameDir, gameFile } from '../testing/game-data';
import { authenticode, certificate, certificateBag, der, derOid } from '../testing/samples';
import { detect } from './index';
import { inspect } from './inspect';
import pe from './pe';
import pkcs7 from './pkcs7';

const parse = (data: Uint8Array | number[]) => pkcs7.parse(Uint8Array.from(data), { name: 'signature.p7s', names: [] }) as Parsed;
const summary = (r: Parsed) => Object.fromEntries(r.summary);
/** Every field, depth first. */
const all = (fields: Field[]): Field[] => fields.flatMap((f) => [f, ...all(f.children ?? [])]);
const byTerm = (r: Parsed, term: string) => all(r.fields).find((f) => f.term === term)!;
/** Each DER value as OpenSSL's asn1parse lists it: where it starts, its header's length, its contents' length. */
const values = (r: Parsed) =>
    all(r.fields)
        .filter((f) => f.children?.[0]?.term === 'identifier octets')
        .map((f) => {
            const length = f.children![1];
            const header = length.offset + length.length - f.offset;
            return `${f.offset}:${header}:${f.length - header}`;
        });
const text = (s: string) => Array.from(s, (c) => c.charCodeAt(0));

describe('signatures and certificates (PKCS #7, X.509)', () => {
    it('reads an Authenticode signature: who signed, the program’s hash, when, every byte marked', async () => {
        const data = authenticode();
        expect(detect(data, 'signature.p7s').id).toBe('pkcs7');
        expect(detect(data, null).id).toBe('pkcs7');
        const inspected = await inspect(data, { name: 'signature.p7s', names: [] });
        expect(inspected.checks).toEqual([]);
        const r = inspected.parsed;
        expect(r.warnings).toEqual([]);
        expect(r.title).toBe('Authenticode signature');
        expect(summary(r)).toMatchObject({
            'Signed by': 'Chimera Sample, vouched for by Chimera Test CA',
            Program: 'Chimera Sample',
            'Program’s hash': `SHA-256: ${'AB'.repeat(32)}`,
            'Signed on': '2021-06-15 12:00:00 UTC',
            Certificates: '1',
        });
        expect(r.fields.reduce((n, f) => n + f.length, 0)).toBe(data.length);
        expect(r.fields.at(-1)?.name).toBe('Padding');
        // The certificate, to open on its own.
        expect(r.entries!.map((e) => e.label)).toEqual(['Certificate 1 Chimera Sample.cer']);
        expect([...r.entries![0].data]).toEqual(certificate());
    });

    it('reads a certificate on its own', async () => {
        const data = Uint8Array.from(certificate());
        expect(detect(data, 'certificate.cer').id).toBe('x509');
        const inspected = await inspect(data, { name: 'certificate.cer', names: [] });
        expect(inspected.checks).toEqual([]);
        expect(summary(inspected.parsed)).toMatchObject({
            Subject: 'Chimera Sample (Chimera, US)',
            Issuer: 'Chimera Test CA',
            Valid: '2020-01-01 00:00:00 UTC to 2030-12-31 23:59:59 UTC',
            Key: 'RSA, 1024 bits',
        });
        const p = inspected.parsed.preview!;
        expect(p.kind === 'table' && p.rows).toEqual([{ group: 'Code signing', cells: expect.objectContaining({ serial: '1234', from: '2020-01-01', to: '2030-12-31' }) }]);
    });

    it('reads a version 1 certificate, which writes no version', async () => {
        const data = Uint8Array.from(certificate({ v1: true }));
        expect(detect(data, null).id).toBe('x509');
        const inspected = await inspect(data, { name: null, names: [] });
        expect(inspected.checks).toEqual([]);
        expect(inspected.parsed.warnings).toEqual([]);
        expect(summary(inspected.parsed)).toMatchObject({ Subject: 'Chimera Sample (Chimera, US)', Issuer: 'Chimera Test CA' });
        expect(inspected.parsed.fields.reduce((n, f) => n + f.length, 0)).toBe(data.length);
    });

    it('reads a bag of certificates: the signed data alone, with no signer', async () => {
        const data = certificateBag();
        expect(detect(data, null).id).toBe('pkcs7');
        const inspected = await inspect(data, { name: 'certificates.spc', names: [] });
        expect(inspected.checks).toEqual([]);
        const r = inspected.parsed;
        expect(r.warnings).toEqual([]);
        expect(r.title).toBe('Certificates (PKCS #7, no signer; the signed data alone)');
        expect(summary(r)).toMatchObject({ 'Signed by': 'no one: it only carries certificates', Certificates: '2' });
        expect(r.entries!.map((e) => [...e.data])).toEqual([certificate(), certificate({ v1: true })]);
        // Plain data with no certificates after it isn't taken for one.
        const empty = data.slice(0, data.indexOf(0xa0, 10));
        expect(detect(empty, null).id).not.toBe('pkcs7');
    });

    it('says what doesn’t fit, and refuses what isn’t one', () => {
        // The signer's certificate missing: its serial number changed.
        const data = authenticode();
        const serial = [...data].findLastIndex((v, i) => v === 0x12 && data[i + 1] === 0x34);
        data[serial] = 0x56;
        expect(parse(data).warnings).toEqual(['The certificate of the signer Chimera Test CA vouched for (serial 5634) isn’t in it: what signed it can’t be told from it.']);
        // A length that runs past the end; an indefinite length (BER, not DER).
        const cut = authenticode().subarray(0, 300);
        expect(() => parse(cut)).toThrow(/^This isn’t a signature or a certificate: the value at 0 says it’s \d[\d,]* bytes, past what holds it\.$/);
        const indefinite = authenticode();
        indefinite[1] = 0x80;
        expect(() => parse(indefinite)).toThrow('This isn’t a signature or a certificate: the value at 0 has an indefinite length, which DER doesn’t allow.');
    });
});

describe('the structure: every value as DER writes it, named as its specification does', () => {
    it('breaks each value into its tag, length and contents, and names it by RFC 5280', () => {
        const data = certificate();
        const r = parse(data);
        // Every byte is in exactly one innermost field: a tag, a length, or contents.
        const leaves = all(r.fields).filter((f) => !f.children?.length);
        const covered = new Uint8Array(data.length);
        for (const f of leaves) for (let i = f.offset; i < f.offset + f.length; i++) covered[i]++;
        expect([...covered].every((v) => v === 1)).toBe(true);

        expect(r.fields[0].term).toBe('Certificate');
        const serial = byTerm(r, 'serialNumber');
        expect([serial.value, serial.raw]).toEqual(['1234', '4660']);
        expect(serial.children!.map((f) => [f.term, f.raw])).toEqual([
            ['identifier octets', '0x02'],
            ['length octets', '2'],
            ['contents octets', '4660'],
        ]);
        expect(serial.children![0].facts).toContainEqual(['Form', 'primitive: it is one value (bit 6 clear)']);
        // The whole certificate's length is in the long form: 0x82 and two bytes.
        const length = r.fields[0].children![1];
        expect([length.length, length.facts]).toEqual([3, [['Form', 'long: 0x82 says 2 bytes of length follow']]]);
        expect(byTerm(r, 'notBefore').value).toBe('2020-01-01 00:00:00 UTC');
        expect(byTerm(r, 'issuer').value).toBe('Chimera Test CA');
        expect(byTerm(r, 'AttributeTypeAndValue').name).toBe('Common name');
        // The DER inside: the RSA key in its BIT STRING, the extension in its OCTET STRING.
        expect(byTerm(r, 'RSAPublicKey').value).toBe('RSA, 1024 bits');
        expect(byTerm(r, 'publicExponent').value).toBe('65,537');
        expect(byTerm(r, 'unused bits').value).toBe('0');
        expect(byTerm(r, 'ExtKeyUsageSyntax').value).toBe('code signing');
        expect(byTerm(r, 'Extension').name).toBe('Extended key usage');
    });

    it('names Authenticode’s parts and the signer’s, by Microsoft’s document and RFC 5652', () => {
        const r = parse(authenticode());
        expect(r.fields[0].term).toBe('ContentInfo');
        expect(byTerm(r, 'SignedData').name).toBe('Signed data');
        expect(byTerm(r, 'SpcIndirectDataContent')).toBeDefined();
        expect(byTerm(r, 'digest').value).toBe('AB'.repeat(32));
        expect(byTerm(r, 'programName').value).toBe('Chimera Sample');
        expect(byTerm(r, 'unicode').value).toBe('Chimera Sample');
        expect(byTerm(r, 'MessageDigest').value).toBe('CD'.repeat(32));
        expect(byTerm(r, 'SigningTime').value).toBe('2021-06-15 12:00:00 UTC');
        expect(byTerm(r, 'sid').value).toBe('Chimera Test CA’s, serial 1234');
    });

    it('names what’s inside each extension RFC 5280 has', () => {
        const extension = (oid: string, value: number[], critical = false) => der(0x30, derOid(oid), ...(critical ? [der(0x01, [0xff])] : []), der(0x04, value));
        const r = parse(
            certificate({
                extensions: [
                    extension('2.5.29.19', der(0x30, der(0x01, [0xff]), der(0x02, [0])), true),
                    // digitalSignature and keyCertSign: bits 0 and 5, with 1 unused bit.
                    extension('2.5.29.15', der(0x03, [1, 0x84]), true),
                    extension('2.5.29.14', der(0x04, [1, 2, 3, 4])),
                    extension('2.5.29.35', der(0x30, der(0x80, [5, 6, 7, 8]))),
                    extension('2.5.29.17', der(0x30, der(0x82, text('example.com')), der(0x87, [192, 0, 2, 1]))),
                    extension('2.5.29.31', der(0x30, der(0x30, der(0xa0, der(0xa0, der(0x86, text('http://example.com/ca.crl'))))))),
                    extension('2.5.29.32', der(0x30, der(0x30, derOid('2.23.140.1.4.1'), der(0x30, der(0x30, derOid('1.3.6.1.5.5.7.2.1'), der(0x16, text('http://example.com/cps'))))))),
                    extension('1.3.6.1.5.5.7.1.1', der(0x30, der(0x30, derOid('1.3.6.1.5.5.7.48.1'), der(0x86, text('http://ocsp.example.com'))))),
                ],
            })
        );
        expect(r.warnings).toEqual([]);
        expect(byTerm(r, 'BasicConstraints').value).toBe('may vouch for others, through at most 0 more');
        expect(byTerm(r, 'critical').value).toBe('Yes');
        expect(byTerm(r, 'KeyUsage').value).toBe('signing, signing certificates');
        expect(byTerm(r, 'SubjectKeyIdentifier').value).toBe('01020304');
        expect(byTerm(r, 'keyIdentifier').value).toBe('05060708');
        expect(byTerm(r, 'GeneralNames').value).toBe('example.com, 192.0.2.1');
        expect(byTerm(r, 'CRLDistributionPoints').value).toBe('http://example.com/ca.crl');
        expect(byTerm(r, 'CertificatePolicies').value).toBe('code signing (CA/Browser Forum)');
        expect(byTerm(r, 'cPSuri').value).toBe('http://example.com/cps');
        expect(byTerm(r, 'AccessDescription').value).toBe('http://ocsp.example.com');
    });

    it('takes VeriSign’s 1996 zero after an extension’s DER quietly', () => {
        const r = parse(certificate({ extensions: [der(0x30, derOid('2.5.29.4'), der(0x04, [...der(0x30, der(0x02, [1])), 0]))] }));
        expect(r.warnings).toEqual([]);
        expect(all(r.fields).find((f) => f.name === 'Zeros')!.length).toBe(1);
    });

    it('says when a certificate breaks RFC 5280’s rules', () => {
        const eku = der(0x30, derOid('2.5.29.37'), der(0x04, der(0x30, derOid('1.3.6.1.5.5.7.3.3'))));
        expect(parse(certificate({ signedWith: '1.2.840.113549.1.1.5' })).warnings).toEqual([
            'Certificate 1 (“Chimera Sample”) says it’s signed with SHA-256 with RSA inside what’s signed, but SHA-1 with RSA outside it: RFC 5280 has the two be the same, and only the inside one is protected by the signature.',
        ]);
        expect(parse(certificate({ validity: ['301231235959Z', '200101000000Z'] })).warnings).toEqual([
            'Certificate 1 (“Chimera Sample”) is valid from 2030-12-31 23:59:59 UTC to 2020-01-01 00:00:00 UTC: it ends before it begins, so no one could trust it.',
        ]);
        expect(parse(certificate({ validity: ['20200101000000Z', '301231235959Z'] })).warnings).toEqual([
            'Certificate 1 (“Chimera Sample”)’s validity has “20200101000000Z”, which isn’t a time as DER writes one.',
        ]);
        expect(parse(certificate({ v1: true, extensions: [eku] })).warnings).toEqual([
            'Certificate 1 (“Chimera Sample”) has extensions, but says it’s version 1: only version 3 has them (RFC 5280 4.1.2.1).',
        ]);
        expect(parse(certificate({ extensions: [eku, eku] })).warnings).toEqual([
            'Certificate 1 (“Chimera Sample”) has the extension extended key usage more than once, which RFC 5280 (4.2) doesn’t allow: programs may read either.',
        ]);
        expect(parse(certificate({ extensions: [der(0x30, derOid('2.5.29.15'), der(0x04, [0x03, 0x05, 0x00]))] })).warnings).toEqual([
            'Certificate 1 (“Chimera Sample”)’s key usage extension isn’t DER inside, as RFC 5280 has every extension’s value be.',
        ]);
    });

    it('says when a value breaks DER’s rules, which BER would allow', () => {
        // In a basic constraints extension: TRUE as 01, not FF; 5 as 00 05; then a key usage's length as 81 02.
        const r = parse(
            certificate({
                extensions: [
                    der(0x30, derOid('2.5.29.19'), der(0x04, der(0x30, der(0x01, [0x01]), der(0x02, [0x00, 0x05])))),
                    der(0x30, derOid('2.5.29.15'), der(0x04, [0x03, 0x81, 0x02, 0x07, 0x80])),
                ],
            })
        );
        expect(r.warnings).toHaveLength(1);
        expect(r.warnings[0]).toMatch(
            /^It breaks DER’s rules, though BER would allow it: May vouch for others at \d+ is a BOOLEAN that isn’t one byte of 00 or FF, as DER has it\. Most authorities below it at \d+ is an INTEGER with a needless first byte, which DER doesn’t allow\. Key usage at \d+ gives its length in 1 bytes, where DER has it in as few as hold it\. A signature is checked/
        );
        // A BIT STRING's unused bits must be zeros.
        const bits = parse(certificate({ extensions: [der(0x30, derOid('2.5.29.15'), der(0x04, der(0x03, [7, 0x81])))] }));
        expect(bits.warnings[0]).toMatch(/Key usage at \d+ is a BIT STRING whose unused bits aren’t zeros, as DER has them\./);
    });

    it('says when a signer’s attributes break RFC 5652’s rules', () => {
        // The content type attribute's OID changed from …2.1.4 to …2.1.15; the message digest's from 1.2.840.113549.1.9.4 to .9.2.
        const data = authenticode();
        const at = (bytes: number[], from = 0) => [...data].findIndex((_, i) => i >= from && bytes.every((v, k) => data[i + k] === v));
        const spc = [0x06, 0x0a, 0x2b, 0x06, 0x01, 0x04, 0x01, 0x82, 0x37, 0x02, 0x01, 0x04];
        const type = data.slice();
        type[at(spc, at(spc) + 1) + spc.length - 1] = 0x0f;
        expect(parse(type).warnings).toEqual([
            'A signer’s content type attribute says Authenticode: a program (PE), but what was signed is Authenticode: what was signed: RFC 5652 has the two be the same.',
        ]);
        const digest = data.slice();
        const md = [0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x09, 0x04];
        digest[at(md) + md.length - 1] = 0x02;
        expect(parse(digest).warnings).toEqual(['A signer’s signed attributes have no message digest, which RFC 5652 (5.3) has them hold: the signature doesn’t cover what was signed.']);
    });

    it('has a note on every field, whatever a value is', () => {
        const without = (fields: Field[]): string[] => all(fields).flatMap((f) => (f.note ? [] : [f.name]));
        expect(without(parse(authenticode()).fields)).toEqual([]);
        expect(without(parse(certificateBag()).fields)).toEqual([]);
    });

    it('reads attribute certificates: version 1’s, and the kind Microsoft’s timestamps come with', () => {
        // RFC 5652, appendix A.2: AttributeCertificateV1, in [1]. A subject by name, its issuer, and one attribute.
        const cn = (s: string) => der(0x30, der(0x31, der(0x30, derOid('2.5.4.3'), der(0x13, text(s)))));
        const sha1Rsa = der(0x30, derOid('1.2.840.113549.1.1.5'), der(0x05));
        const info = der(
            0x30,
            der(0x02, [0]),
            der(0xa1, der(0xa4, cn('Stamp'))),
            der(0x30, der(0xa4, cn('Maker'))),
            sha1Rsa,
            der(0x02, [7]),
            der(0x30, der(0x18, text('20160907175854Z')), der(0x18, text('20180907175854Z'))),
            der(0x30, der(0x30, derOid('1.2.3.4'), der(0x31, der(0x02, [1]))))
        );
        const bagOf = (attributeInfo: number[]) =>
            parse(der(0x30, der(0x02, [1]), der(0x31), der(0x30, derOid('1.2.840.113549.1.7.1')), der(0xa0, certificate(), der(0xa1, attributeInfo, sha1Rsa, der(0x03, [0, 1, 2]))), der(0x31)));
        const r = bagOf(info);
        expect(r.warnings).toEqual([]);
        expect(summary(r).Certificates).toBe('1');
        const said = Object.fromEntries(byTerm(r, 'AttributeCertificateInfoV1').children!.map((f) => [f.term, f.value]));
        expect(said).toMatchObject({
            version: '1',
            subjectName: 'Stamp',
            issuer: 'Maker',
            serialNumber: '07',
            attCertValidityPeriod: '2016-09-07 17:58:54 UTC to 2018-09-07 17:58:54 UTC',
            attributes: '1',
        });

        // Microsoft's: RFC 5755's layout (a holder, by name and by its certificate's hash; the issuer in [0]), still in [1].
        const holder = der(0x30, der(0xa1, der(0xa4, cn('Stamp'))), der(0xa2, der(0x0a, [1]), der(0x30, derOid('1.3.14.3.2.26'), der(0x05)), der(0x03, [0, 0xab, 0xcd])));
        const valid = der(0x30, der(0x18, text('20170913170426Z')), der(0x18, text('20170914170426Z')));
        const newer = bagOf(der(0x30, der(0x02, [1]), holder, der(0xa0, der(0x30, der(0xa4, cn('Master Clock')))), sha1Rsa, der(0x02, [7]), valid, der(0x30)));
        expect(newer.warnings).toEqual([]);
        const saidNewer = Object.fromEntries(byTerm(newer, 'AttributeCertificateInfo').children!.map((f) => [f.term, f.value]));
        expect(saidNewer).toMatchObject({ version: '2', holder: 'Stamp', issuer: 'Master Clock', attributes: '0' });
        expect(byTerm(newer, 'digestedObjectType').value).toBe('Their certificate');
        expect(byTerm(newer, 'objectDigest').value).toBe('ABCD');
    });

    it('leaves values whole past its budget of fields', () => {
        const bag = der(0x30, der(0x02, [1]), der(0x31), der(0x30, derOid('1.2.840.113549.1.7.1')), der(0xa0, ...new Array(250).fill(certificate())), der(0x31));
        const r = parse(bag);
        expect(summary(r).Certificates).toBe('250');
        expect(r.warnings).toEqual(['It holds more values than any real signature: past the first ones, each is left as one field, not broken down.']);
        expect(all(r.fields).length).toBeLessThan(45_000);
    });
});

// Ground truth from outside: what OpenSSL makes, and says, when it's installed.
const openssl = spawnSync('openssl', ['version']).status === 0;
describe.skipIf(!openssl)('what OpenSSL makes', () => {
    it('reads its certificate and its signature as OpenSSL does', () => {
        const dir = mkdtempSync(join(tmpdir(), 'chimera-openssl-'));
        const run = (...args: string[]) => {
            const r = spawnSync('openssl', args, { cwd: dir, encoding: 'utf-8' });
            if (r.status !== 0) throw new Error(r.stderr);
            return r.stdout;
        };
        try {
            run('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'key.pem', '-out', 'cert.pem', '-days', '30', '-subj', '/C=US/O=Chimera Test/CN=Chimera OpenSSL', '-set_serial', '4660');
            run('x509', '-in', 'cert.pem', '-outform', 'DER', '-out', 'cert.der');
            writeFileSync(join(dir, 'data.txt'), 'hello');
            run('cms', '-sign', '-in', 'data.txt', '-signer', 'cert.pem', '-inkey', 'key.pem', '-outform', 'DER', '-out', 'sig.p7s', '-binary');
            const said = run('x509', '-in', 'cert.pem', '-noout', '-startdate', '-enddate');
            const date = (line: string) => new Date(said.match(new RegExp(`${line}=(.*)`))![1]).toISOString().replace('T', ' ').replace('.000Z', ' UTC');

            const cert = parse(new Uint8Array(readFileSync(join(dir, 'cert.der'))));
            expect(cert.warnings).toEqual([]);
            // Every value OpenSSL's asn1parse finds, where it finds it, with the same header and contents.
            const asn1 = (file: string) =>
                run('asn1parse', '-inform', 'DER', '-in', file)
                    .split('\n')
                    .map((line) => line.match(/^\s*(\d+):d=\d+\s+hl=(\d+)\s+l=\s*(\d+)/))
                    .filter((m) => m)
                    .map((m) => `${m![1]}:${m![2]}:${m![3]}`);
            expect(values(cert)).toEqual(expect.arrayContaining(asn1('cert.der')));
            expect(summary(cert)).toMatchObject({
                Subject: 'Chimera OpenSSL (Chimera Test, US)',
                Issuer: 'Chimera OpenSSL (Chimera Test, US)',
                Valid: `${date('notBefore')} to ${date('notAfter')}`,
                Key: 'RSA, 2048 bits',
            });
            // A version 1 certificate, and a bag of both (crl2pkcs7), with its ContentInfo and without it. Newer
            // OpenSSLs (3.5 does) write version 3 unless told otherwise, with -x509v1; ones without that option write
            // version 1 when there are no extensions, which this config leaves out.
            writeFileSync(join(dir, 'plain.cnf'), '[req]\ndistinguished_name = name\n[name]\n');
            const hasV1 = spawnSync('openssl', ['req', '-help'], { encoding: 'utf-8' }).stderr.includes('-x509v1');
            const subject = '/C=US/O=Chimera Test/CN=Chimera Version 1';
            run('req', '-x509', ...(hasV1 ? ['-x509v1'] : []), '-config', 'plain.cnf', '-key', 'key.pem', '-subj', subject, '-days', '30', '-outform', 'DER', '-out', 'v1.der');
            expect(run('x509', '-inform', 'DER', '-in', 'v1.der', '-noout', '-text')).toContain('Version: 1 (0x0)');
            const v1 = new Uint8Array(readFileSync(join(dir, 'v1.der')));
            expect(detect(v1, null).id).toBe('x509');
            expect(summary(parse(v1))).toMatchObject({ Subject: 'Chimera Version 1 (Chimera Test, US)', Issuer: 'Chimera Version 1 (Chimera Test, US)' });
            run('x509', '-inform', 'DER', '-in', 'v1.der', '-out', 'v1.pem');
            run('crl2pkcs7', '-nocrl', '-certfile', 'cert.pem', '-certfile', 'v1.pem', '-outform', 'DER', '-out', 'bag.p7b');
            const bag = new Uint8Array(readFileSync(join(dir, 'bag.p7b')));
            const wrapped = parse(bag);
            expect([wrapped.title, summary(wrapped).Certificates, wrapped.warnings]).toEqual(['Certificates (PKCS #7, no signer)', '2', []]);
            // The signed data inside its ContentInfo: [0] at the ContentInfo's second value, holding it.
            const inner = parse(bag)
                .fields[0].children!.find((f) => f.term === 'content')!
                .children!.find((f) => f.term === 'SignedData')!;
            const alone = bag.slice(inner.offset, inner.offset + inner.length);
            expect(detect(alone, null).id).toBe('pkcs7');
            expect([parse(alone).title, summary(parse(alone)).Certificates]).toEqual(['Certificates (PKCS #7, no signer; the signed data alone)', '2']);

            const sig = new Uint8Array(readFileSync(join(dir, 'sig.p7s')));
            expect(detect(sig, 'sig.p7s').id).toBe('pkcs7');
            const r = parse(sig);
            expect(r.warnings).toEqual([]);
            expect(r.title).toBe('Signed data (PKCS #7)');
            expect(summary(r)['Signed by']).toBe('Chimera OpenSSL, vouched for by Chimera OpenSSL');
            expect(r.fields.reduce((n, f) => n + f.length, 0)).toBe(sig.length);
            expect(values(r)).toEqual(expect.arrayContaining(asn1('sig.p7s')));
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

const game = gameFile('tiberianSun', 'Game.exe');
describe.skipIf(!game)('Tiberian Sun’s Game.exe', () => {
    it('is signed by Electronic Arts, vouched for by DigiCert, and timestamped', () => {
        const r = pe.parse(new Uint8Array(readFileSync(game!)), { name: 'Game.exe', names: [] }) as Parsed;
        expect(summary(r).Signed).toBe(
            'Electronic Arts, Inc., vouched for by DigiCert Trusted G4 Code Signing RSA4096 SHA384 2021 CA1; the program’s SHA-256 hash; timestamped 2024-03-08 (Authenticode), not checked here'
        );
        const sig = parse(r.entries!.find((e) => e.name === 'Game-signature-1.p7s')!.data);
        expect(summary(sig)).toMatchObject({
            'Program’s hash': 'SHA-256: FB68FFCA298A8DF1852E0002E13EDD35A15DB8C2EF4CB5DB496D7E1B78FBD36F',
            Timestamped: '2024-03-08 22:32:16 UTC, by DigiCert Timestamp 2023',
            Certificates: '5',
        });
    });
});

const CNC = gameDir('cncRemastered');
describe.skipIf(!CNC)('Internet Explorer 3’s certificates, in Counterstrike’s INTERNET folder', () => {
    it('reads schannel.dll’s 1996 roots, version 1, and softpub.dll’s bag of 14', async () => {
        // IE301M95.EXE › its CABINET resource › Iexplore.cab › the DLLs.
        const open = async (data: Uint8Array, name: string | null, label = name ?? '') => (await inspect(data, { name, names: [] }, { shownName: label })).parsed;
        const ie = await open(new Uint8Array(readFileSync(join(CNC!, 'RED_ALERT/COUNTERSTRIKE/INTERNET/MSIE/IE301M95.EXE'))), 'IE301M95.EXE');
        const outer = await open(ie.entries!.find((e) => e.label === 'Raw data CABINET.bin')!.data, null, 'CABINET.bin');
        const inner = await open(outer.entries!.find((e) => e.name === 'Iexplore.cab')!.data, 'Iexplore.cab');
        const dll = async (name: string) => open(inner.entries!.find((e) => e.name === name)!.data, name);
        const roots = (await dll('schannel.dll')).entries!.filter((e) => e.label.startsWith('CERT'));
        expect(roots).toHaveLength(14);
        const verisign = await inspect(roots.find((e) => e.label === 'CERT #110.cer')!.data, { name: null, names: [] });
        expect([verisign.format.id, verisign.parsed.warnings]).toEqual(['x509', []]);
        expect(summary(verisign.parsed)).toMatchObject({ Subject: 'VeriSign, Inc. (Class 3 Public Primary Certification Authority, US)', Valid: '1996-01-29 00:00:00 UTC to 1999-12-31 23:59:59 UTC' });
        const bag = (await dll('softpub.dll')).entries!.find((e) => e.label === 'SPC #108.spc')!;
        const read = await inspect(bag.data, { name: null, names: [] });
        expect([read.format.id, read.parsed.title, summary(read.parsed).Certificates, read.parsed.warnings]).toEqual(['pkcs7', 'Certificates (PKCS #7, no signer; the signed data alone)', '14', []]);
    });
});

describe.skipIf(!CNC)('the first Authenticode signatures', () => {
    it('reads Acrobat Reader 3’s installer’s, from 1996: the signed data alone', () => {
        const r = pe.parse(new Uint8Array(readFileSync(join(CNC!, 'RED_ALERT/COUNTERSTRIKE/INTERNET/TA/ACROREAD.EXE'))), { name: 'ACROREAD.EXE', names: [] }) as Parsed;
        expect(r.warnings).toEqual([]);
        const sig = parse(r.entries!.find((e) => e.name === 'ACROREAD-signature-1.p7s')!.data);
        expect(sig.title).toBe('Authenticode signature (the first kind, 1996–97)');
        expect(summary(sig)).toMatchObject({
            'Signed by': 'Adobe Systems Incorporated, vouched for by VeriSign, Inc.',
            Program: 'Acrobat Reader 3.0, http://www.adobe.com',
            'Program’s hash': 'MD5: 41B837F3809C3B44657C3821C56C2ACC',
        });
    });
});
