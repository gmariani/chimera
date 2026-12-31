import { bytesLabel, field } from '../../core/bytes';
import { FieldReader, glimpse, n, textOf, wideText } from '../../core/field-reader';
import type { StreamLayout } from './msg';

/**
 * Data spaces ([MS-OFFCRYPTO] 2.1 and 2.2, https://learn.microsoft.com/openspecs/office_file_formats/ms-offcrypto): the
 * streams under \x06DataSpaces of an encrypted Office file, which say what was done to the document in it: encrypted with a
 * password, or by rights management (IRM), which lets only some people open it. Programs read EncryptionInfo for how a
 * password works; these only name it.
 *
 * - Version: which version of data spaces this is.
 * - DataSpaceMap: which stream each data space is for.
 * - DataSpaceInfo/(name): what was done to it, a list of transforms.
 * - TransformInfo/(name)/\x06Primary: what each transform is.
 * - Beside a rights management transform's, EUL-… streams: a license for each person who has opened it.
 */

const FOLDER = '[6]dataspaces/';
/** Entries read from one list; a real one has one. */
const MOST = 100;

const TRANSFORMS: Record<string, string> = {
    '{FF9A3F03-56EF-4613-BDD5-5A41C1D07246}': 'Encryption with a password',
    '{C73DFACD-061F-43B0-8B64-0C620D2A8B50}': 'Rights management (IRM)',
};

export interface DataSpaces {
    layouts: Map<string, StreamLayout>;
    /** Its document is under rights management, not a password. */
    rights: boolean;
    /** Who has opened it, by the licenses in it. */
    people: string[];
}

class SpaceReader extends FieldReader {
    /** A string with its size before it, and zeros after to a multiple of 4 bytes (2.1.2 and 2.1.3). */
    prefixed(name: string, term: string, note: string, { wide = true, xml = false }: { wide?: boolean; xml?: boolean } = {}): string {
        let text = '';
        this.group(
            name,
            term,
            () => {
                const said = this.u32('Size', 'Length', { note: 'How many bytes the text takes.', show: bytesLabel });
                const size = Math.min(said, this.data.length - this.at);
                const bytes = this.data.subarray(this.at, this.at + size);
                text = (wide ? wideText(bytes) : textOf(bytes)).replace(/\0+$/, '');
                if (size > 0)
                    this.push({
                        ...field('Text', this.at, size, xml ? text.slice(0, 20_000) : glimpse(text), wide ? 'In UTF-16.' : 'In UTF-8.', 'Data'),
                        ...(xml ? { language: 'xml' as const } : {}),
                    });
                this.at += Math.max(0, size);
                const padding = Math.min(-this.at & 3, this.data.length - this.at);
                this.bytes('Padding', 'Padding', padding, 'Zeros, to a multiple of 4 bytes.');
                return glimpse(text) || '(none)';
            },
            note
        );
        return text;
    }
    version(name: string, term: string, note: string): void {
        this.group(
            name,
            term,
            () => {
                const major = this.u16('Major', 'vMajor');
                const minor = this.u16('Minor', 'vMinor');
                return `${major}.${minor}`;
            },
            note
        );
    }
    versions(): void {
        this.version('Oldest reader', 'ReaderVersion', 'The version of this layout a program has to know to read it.');
        this.version('Oldest changer', 'UpdaterVersion', 'The version of this layout a program has to know to change it.');
        this.version('Written as', 'WriterVersion', 'The version of this layout it was written in.');
    }
    get open(): boolean {
        return this.at < this.data.length;
    }
}

/** Reads a stream, and names what's left of it. */
function layout(data: Uint8Array, name: string, term: string, note: string, read: (r: SpaceReader) => string | undefined): StreamLayout {
    const r = new SpaceReader(data, 0);
    const value = read(r);
    if (r.open) r.bytes('Other bytes', undefined, data.length - r.at, 'More than the layout has.');
    return { name, term, note, value, fields: r.fields.filter((f) => f.offset + f.length <= data.length) };
}

export function readDataSpaces(streams: ReadonlyMap<string, Uint8Array>): DataSpaces {
    const out: DataSpaces = { layouts: new Map(), rights: false, people: [] };
    for (const [path, data] of streams) {
        // Names in a compound file don't tell one case from another.
        const lower = path.toLowerCase();
        if (!lower.startsWith(FOLDER) || !data.length) continue;
        const [folder, name, file] = lower.slice(FOLDER.length).split('/');
        const add = (l: StreamLayout) => out.layouts.set(path, l);
        if (folder === 'version' && name === undefined)
            add(
                layout(data, 'Data spaces’ version', 'DataSpaceVersionInfo', 'Which version of data spaces the file is laid out in: always 1.0.', (r) => {
                    const feature = r.prefixed('Feature', 'FeatureIdentifier', 'What the versions after are of.');
                    r.versions();
                    return glimpse(feature);
                })
            );
        else if (folder === 'dataspacemap' && name === undefined)
            add(
                layout(data, 'What’s encrypted', 'DataSpaceMap', 'Which stream each data space is for.', (r) => {
                    r.u32('Header’s size', 'HeaderLength', { note: 'How many bytes come before the list: always 8.', show: bytesLabel });
                    const count = r.u32('Entries', 'EntryCount', { note: 'How many entries follow.' });
                    const said: string[] = [];
                    for (let i = 0; i < Math.min(count, MOST) && r.open; i++)
                        r.group(
                            `Entry ${n(i + 1)}`,
                            'DataSpaceMapEntry',
                            () => {
                                r.u32('Size', 'Length', { note: 'How many bytes this entry takes.', show: bytesLabel });
                                const parts = r.u32('Names', 'ReferenceComponentCount', { note: 'How many names lead to the stream: the folders it’s in, then its own.' });
                                const names: string[] = [];
                                for (let j = 0; j < Math.min(parts, MOST) && r.open; j++) {
                                    r.pick('Leads to', 'ReferenceComponentType', 4, { 0: 'A stream', 1: 'A folder (storage)' });
                                    names.push(r.prefixed('Name', 'ReferenceComponent', 'The stream’s name, or a folder’s.'));
                                }
                                const space = r.prefixed('Data space', 'DataSpaceName', 'What was done to it: the name of a stream under DataSpaceInfo.');
                                said.push(`${names.join('/')}: ${space}`);
                                return glimpse(said[said.length - 1]);
                            },
                            'A stream, and the data space that says what was done to it.'
                        );
                    return glimpse(said.join('; '));
                })
            );
        else if (folder === 'dataspaceinfo' && name !== undefined && file === undefined)
            add(
                layout(data, 'What was done to it', 'DataSpaceDefinition', 'The transforms the document was put through, last first: undone in this order.', (r) => {
                    r.u32('Header’s size', 'HeaderLength', { note: 'How many bytes come before the list: always 8.', show: bytesLabel });
                    const count = r.u32('Transforms', 'TransformReferenceCount', { note: 'How many transforms follow.' });
                    const names: string[] = [];
                    for (let i = 0; i < Math.min(count, MOST) && r.open; i++) names.push(r.prefixed('Transform', 'TransformReferences', 'A transform’s name: a folder under TransformInfo.'));
                    return glimpse(names.join(', '));
                })
            );
        else if (folder === 'transforminfo' && file === '[6]primary')
            add(
                layout(data, 'What the transform is', 'TransformInfoHeader', 'Which transform it is, by its ID.', (r) => {
                    r.u32('Size to the name', 'TransformLength', { note: 'How many bytes come before the transform’s name.', show: bytesLabel });
                    r.u32('Kind', 'TransformType', { note: 'Always 1.' });
                    const id = r.prefixed('ID', 'TransformID', 'Which transform it is, whatever it’s called.');
                    const called = r.prefixed('Name', 'TransformName', 'What it’s called.');
                    r.versions();
                    const known = TRANSFORMS[id.toUpperCase()];
                    if (known === TRANSFORMS['{C73DFACD-061F-43B0-8B64-0C620D2A8B50}']) {
                        out.rights = true;
                        r.u32('Extra size', 'ExtensibilityHeader', { note: 'Room for more in later versions: always 4, its own size.', show: bytesLabel });
                        if (r.open) r.prefixed('Issuance license', 'XrMLLicense', 'What the document’s owner allows, and to whom, signed by the rights management server.', { wide: false, xml: true });
                    } else if (known && r.open) {
                        r.prefixed('Cipher', 'EncryptionName', 'What it’s encrypted with. Empty with agile encryption: the EncryptionInfo stream says, and counts either way.', { wide: false });
                        r.u32('Block size', 'EncryptionBlockSize', { note: 'How many bytes the cipher encrypts at a time; 0 with agile encryption.', show: bytesLabel });
                        r.u32('Mode', 'CipherMode', { note: 'Always 0.' });
                        r.u32('Reserved', 'Reserved', { note: 'Always 4.' });
                    }
                    return known ?? glimpse(called);
                })
            );
        else if (folder === 'transforminfo' && /^eul-/.test(file ?? ''))
            add(
                layout(data, 'License to open it', 'End-User License', 'One person’s license to open the document, kept so they can without asking the server again.', (r) => {
                    let who = '';
                    r.group(
                        'Whose',
                        'EndUserLicenseHeader',
                        () => {
                            r.u32('Size', 'Length', { note: 'How many bytes this part takes.', show: bytesLabel });
                            const id = r.prefixed('ID', 'ID_String', 'Who it’s for, as base64 of UTF-16 text.', { wide: false });
                            try {
                                who = wideText(Uint8Array.from(atob(id), (c) => c.charCodeAt(0)));
                            } catch {
                                who = '';
                            }
                            return glimpse(who) || 'Not readable';
                        },
                        'Who the license is for.'
                    );
                    if (r.open) r.prefixed('Certificates', 'CertificateChain', 'The license and what vouches for it, as XML holding base64.', { wide: false, xml: true });
                    if (who) out.people.push(who.replace(/^Windows:/, ''));
                    return glimpse(who);
                })
            );
    }
    return out;
}

/** The EncryptedPackage stream: how big the document is, then the document, encrypted. */
export function packageLayout(data: Uint8Array): StreamLayout {
    const r = new FieldReader(data, 0);
    if (data.length >= 8) {
        const size = r.u32At(0) + r.u32At(4) * 2 ** 32;
        r.push(field('Document’s size', 0, 8, bytesLabel(size), 'How big the document is once decrypted. What’s encrypted is a little longer: it fills whole blocks.', 'StreamSize', size));
        r.at = 8;
    }
    if (r.at < data.length) r.bytes('Document, encrypted', 'EncryptedData', data.length - r.at, 'Even its properties and the names of its parts can’t be read without the password.');
    return { name: 'Document, encrypted', term: 'EncryptedPackage', value: bytesLabel(data.length), note: 'The whole document, a ZIP file, encrypted, with its size in front.', fields: r.fields };
}
