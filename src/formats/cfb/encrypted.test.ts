import { describe, expect, it } from 'vitest';
import type { Field, Parsed } from '../../core/types';
import { compoundFile, type CompoundItem, excelSample, wordDocument } from '../../testing/samples';
import { inspect } from '../inspect';
import cfb from './index';
import { type AgileOptions, dataSpaces, encryptAgile, encryptStandard, prefixed } from './office-crypt.test-util';

/** The encryption's own numbers are checked against Node's ciphers and hashes, which office-crypt.test-util.ts uses. */
const DOCUMENT = wordDocument({ body: '<w:p><w:r><w:t>You found it.</w:t></w:r></w:p>' });
const parse = (items: CompoundItem[], { name = 'a.docx', password }: { name?: string; password?: string } = {}) => cfb.parse(compoundFile(items), { name, names: [], password }) as Parsed;
const summary = (r: Parsed) => Object.fromEntries(r.summary);
const inner = (r: Parsed) => r.entries?.find((e) => e.label.startsWith('decrypted'));
const agile = (options: AgileOptions = {}, password = 'secret') => encryptAgile(DOCUMENT, password, { spins: 20, ...options });
const flat = (fields: Field[] = []): Field[] => fields.flatMap((f) => [f, ...flat(f.children)]);
const u32 = (...v: number[]) => v.flatMap((x) => [x & 0xff, (x >> 8) & 0xff, (x >> 16) & 0xff, (x >>> 24) & 0xff]);
const IRM = '{C73DFACD-061F-43B0-8B64-0C620D2A8B50}';

describe('Office files encrypted with a password', () => {
    it.each([
        ['SHA1', 128],
        ['SHA256', 256],
        ['SHA384', 192],
        ['SHA512', 256],
    ] as const)('opens agile encryption with %s and a %i-bit key', (hash, keyBits) => {
        const r = parse(agile({ hash, keyBits }), { password: 'secret' });
        expect(r.warnings).toEqual([]);
        expect(r.title).toBe('Word document (.docx), encrypted');
        expect(r.locked).toBeUndefined();
        expect(inner(r)?.data).toEqual(DOCUMENT);
        expect(summary(r)).toMatchObject({ Password: 'the one given opens it', 'Changed since': 'no, by its keyed hash' });
    });

    it('opens a document longer than one piece, and one with a password that isn’t plain letters', () => {
        const long = wordDocument({ body: `<w:p><w:r><w:t>${Array.from({ length: 4000 }, (_, i) => i * 7919).join(' ')}</w:t></w:r></w:p>` });
        expect(long.length).toBeGreaterThan(3 * 4096);
        expect(inner(parse(encryptAgile(long, 'pässwörd €😀', { spins: 5 }), { password: 'pässwörd €😀' }))?.data).toEqual(long);
    });

    it('opens standard encryption, Office 2007’s', () => {
        const r = parse(encryptStandard(DOCUMENT, 'secret'), { password: 'secret' });
        expect(r.warnings).toEqual([]);
        expect(inner(r)?.data).toEqual(DOCUMENT);
        expect(summary(r).Encrypted).toBe('AES, 128-bit; the password is hashed 50,000 times with SHA-1 (standard encryption, Office 2007’s)');
        expect(parse(encryptStandard(DOCUMENT, 'secret'), { password: 'other' }).locked?.wrong).toBe(true);
    });

    it('asks for the password, and says when it’s wrong', async () => {
        const data = compoundFile(agile());
        const { parsed, checks } = await inspect(data, { name: 'a.docx', names: [] });
        // It's named as what it is once it's opened: nothing's wrong with that.
        expect(checks).toEqual([]);
        expect(parsed.locked).toEqual({ why: 'The document is encrypted. With its password, it’s decrypted here, in your browser, and shown.' });
        expect(parsed.title).toBe('Office document, encrypted');
        expect(inner(parsed)).toBeUndefined();
        expect(parse(agile(), { password: 'Secret' }).locked).toMatchObject({ wrong: true });
        expect(parse(agile(), { password: '' }).locked).toMatchObject({ wrong: true });
    });

    it('tries Office’s own passwords, and says what they’re for', () => {
        const excel = parse(encryptAgile(excelSample(), 'VelvetSweatshop', { spins: 5 }), { name: 'a.xlsx' });
        expect(excel.title).toBe('Excel workbook (.xlsx), encrypted');
        expect(excel.alerts).toEqual([expect.stringContaining('Excel opens it without asking for one, but a scanner that doesn’t try it sees only encrypted bytes')]);
        // Word doesn't try Excel's.
        const word = parse(agile({}, 'VelvetSweatshop'));
        expect(word.alerts).toEqual([]);
        expect(word.warnings).toEqual([expect.stringContaining('it isn’t one of Excel’s files: the program that opens it asks for the password')]);
        const slides = parse(agile({}, '/01Hannes Ruescher/01'), { name: 'a.pptx' });
        expect(summary(slides).Password).toBe('“/01Hannes Ruescher/01”, which is built into PowerPoint');
    });

    it('says when the encrypted document was changed, or is cut short', () => {
        const changed = parse(agile({ body: (b) => b.map((v, i) => (i === b.length - 1 ? v ^ 1 : v)) }), { password: 'secret' });
        expect(changed.warnings).toContainEqual(expect.stringContaining('isn’t the one its keyed hash (HMAC) was made for'));
        const short = parse(agile({ body: (b) => b.subarray(0, 8 + 512) }), { password: 'secret' });
        expect(short.warnings).toContainEqual(expect.stringMatching(/^It says the document is .*, but only 512 bytes of it are there/));
    });

    it('says when what’s decrypted isn’t a document', () => {
        const r = parse(encryptAgile(Uint8Array.of(0x4d, 0x5a, 0x90, 0, 1, 2, 3), 'secret', { spins: 1 }), { password: 'secret' });
        expect(r.warnings).toContainEqual('What’s decrypted isn’t a ZIP file, as an Office document is: it starts with 0x4D5A9000. It’s under Contents, as it is.');
        expect(inner(r)?.data).toEqual(Uint8Array.of(0x4d, 0x5a, 0x90, 0, 1, 2, 3));
    });

    it.each<[string, (xml: string) => string, string]>([
        ['another cipher', (x) => x.replaceAll('"AES"', '"RC2"'), 'encrypted with “RC2”, and only AES'],
        ['another chaining', (x) => x.replaceAll('ChainingModeCBC', 'ChainingModeCFB'), 'chained as “ChainingModeCFB”, and only CBC'],
        ['a key there isn’t', (x) => x.replaceAll('keyBits="256"', 'keyBits="100"'), 'its AES key is 100 bits'],
        ['a block there isn’t', (x) => x.replaceAll('blockSize="16"', 'blockSize="8"'), 'blocks of 8 bytes'],
        ['another hash', (x) => x.replaceAll('"SHA512"', '"WHIRLPOOL"'), 'hashed with “WHIRLPOOL”'],
        ['a password hashed for minutes', (x) => x.replace('spinCount="20"', 'spinCount="9000000"'), '9,000,000 times over, which would take too long'],
        ['no password', (x) => x.replace(/<keyEncryptors>.*<\/keyEncryptors>/, ''), 'it opens only with a certificate'],
        ['no settings', () => '<encryption/>', 'doesn’t say what it’s encrypted with'],
    ])('doesn’t ask for a password it couldn’t use: %s', (_, xml, why) => {
        const r = parse(agile({ xml }));
        expect(r.locked).toBeUndefined();
        expect(r.warnings).toContainEqual(expect.stringMatching(/^The document is encrypted, and can’t be opened here: /));
        expect(r.warnings.join(' ')).toContain(why);
    });

    it.each<[string, (xml: string) => string, string]>([
        ['no check against changes', (x) => x.replace(/<dataIntegrity[^>]*>/, ''), 'It has no check against changes'],
        ['more hashing than allowed', (x) => x.replace('spinCount="20"', 'spinCount="10000001"'), 'the most allowed is 10,000,000'],
        ['a salt of another size', (x) => x.replace('<keyData saltSize="16"', '<keyData saltSize="32"'), 'It says the document’s salt is 32 bytes, but it has 16.'],
        ['two passwords', (x) => x.replace(/(<p:encryptedKey[^>]*>)/, '$1$1'), 'It has settings for 2 passwords'],
    ])('warns about %s', (_, xml, what) => expect(parse(agile({ xml })).warnings).toContainEqual(expect.stringContaining(what)));

    it('explains each stream, down to the settings’ attributes, with every byte marked', () => {
        const r = parse(agile());
        const all = flat(r.fields);
        expect(all.find((f) => f.name === 'Times hashed' || f.term === 'spinCount')).toMatchObject({ value: '20' });
        expect(all.find((f) => f.term === 'EncryptedPackage')).toBeDefined();
        // [MS-OFFCRYPTO] 3.1 to 3.4's data spaces, which the test's encoder writes.
        expect(all.find((f) => f.term === 'DataSpaceMap')?.value).toBe('EncryptedPackage: StrongEncryptionDataSpace');
        expect(all.find((f) => f.name === 'What the transform is')?.value).toBe('Encryption with a password');
        expect(all.filter((f) => f.name === 'Other bytes')).toEqual([]);
    });

    it('finds the streams whatever the case of their names', () => {
        const upper = agile().map((i) => ({ ...i, name: i.name.toUpperCase() }));
        expect(inner(parse(upper, { password: 'secret' }))?.data).toEqual(DOCUMENT);
    });

    it('says when an add-in encrypted it, when its version isn’t known, and when its settings are missing or cut short', () => {
        const [spaces, , body] = agile();
        const info = (data: number[]) => parse([spaces, { name: 'EncryptionInfo', data: Uint8Array.from(data) }, body]).warnings;
        expect(info([4, 0, 3, 0, ...u32(0x10, 4, 0), 60, 0])).toEqual([expect.stringContaining('encrypted by an add-in, and only that can open it')]);
        expect(info([9, 0, 9, 0])).toEqual([expect.stringContaining('its EncryptionInfo stream is version 9.9')]);
        expect(info([3, 0, 2, 0, ...u32(0x24)])).toEqual([expect.stringContaining('ends before it says how it’s encrypted')]);
        expect(parse([spaces, body]).warnings).toEqual([expect.stringContaining('the EncryptionInfo stream that says how isn’t in the file')]);
    });

    it('tells rights management from a password, and who has opened it', () => {
        // Laid out as [MS-OFFCRYPTO] 3.1 to 3.5 has it: a license's ID is base64 of UTF-16 text.
        const who = Buffer.from('Windows:someone@example.com', 'utf16le').toString('base64');
        const id = prefixed(who, false);
        const license = { name: 'EUL-ETRHA1143ZLUDD412YTI3M5CTZ', data: Uint8Array.from([...u32(id.length + 4), ...id, ...prefixed('<CERTIFICATECHAIN/>', false)]) };
        const spaces = dataSpaces('DRMEncryptedDataSpace', 'DRMEncryptedTransform', IRM, 'Microsoft.Metadata.DRMTransform', [...u32(4), ...prefixed('<XrML/>', false)], [license]);
        const r = parse([spaces, { name: 'EncryptedPackage', data: Uint8Array.from([...u32(16, 0), ...new Array<number>(16).fill(9)]) }]);
        expect(summary(r)).toMatchObject({ Encrypted: 'By rights management (IRM)', 'Opened by': 'someone@example.com' });
        expect(r.locked).toBeUndefined();
        expect(r.warnings).toEqual([expect.stringContaining('There’s no password to try.')]);
        expect(flat(r.fields).filter((f) => f.name === 'Other bytes')).toEqual([]);
    });
});
