import { bytesLabel, field, fillGaps } from '../../core/bytes';
import { cutAt, FieldReader, h, n } from '../../core/field-reader';
import type { Field } from '../../core/types';
import { keepTo, wideString } from './shell-items';

/**
 * Where the target is ([MS-SHLLINK] 2.3, LinkInfo): the drive it's on and its path, or the network share. The parts are
 * found by offsets from the start of this one, so they're read where they're said to be, and what's between is shown.
 */

const DRIVES: Record<number, string> = {
    0: 'Unknown',
    1: 'No drive at that path',
    2: 'Removable (a floppy disk, a USB stick)',
    3: 'Fixed (a hard disk)',
    4: 'Network drive',
    5: 'CD or DVD',
    6: 'RAM disk',
};
const KINDS = ['unknown', 'no root directory', 'removable', 'fixed', 'network', 'CD-ROM', 'RAM disk'];
/** Network providers a shortcut is likely to name (the spec lists them all: 2.3.2). */
const PROVIDERS: Record<number, string> = {
    0x00020000: 'Windows file sharing (SMB)',
    0x00030000: 'Novell NetWare',
    0x001a0000: 'Avid',
    0x001b0000: 'DocuSpace',
    0x001c0000: 'MangoSoft',
    0x001d0000: 'Sernet',
    0x00250000: 'Microsoft’s sample redirector',
    0x00260000: 'Offline files',
    0x002e0000: 'WebDAV: a web server',
    0x00360000: 'Remote Desktop: a drive of the computer connecting',
    0x003b0000: 'Distributed File System',
    0x003f0000: 'VMware shared folders',
    0x00420000: 'NFS: a Unix server',
    0x00430000: 'Google',
};

/** The parts in order, each on bytes of its own: one said to start inside another is left out and told of; past `end` they're cut. */
function apart(data: Uint8Array, fields: Field[], at: number, end: number, warnings: string[]): Field[] {
    const out: Field[] = [];
    let covered = at;
    for (const f of cutAt(
        end,
        // Those read in order come first where two start at one place.
        fields.toSorted((x, y) => x.offset - y.offset)
    )) {
        if (f.offset < covered) {
            warnings.push(`Its ${f.name.charAt(0).toLowerCase()}${f.name.slice(1)} is said to be inside another part of where the target is.`);
            continue;
        }
        out.push(f);
        covered = f.offset + f.length;
    }
    return fillGaps(data, out, at, end, 'Not referred to');
}

export interface Location {
    field: Field;
    localPath: string;
    network: string;
    /** Where it ends. */
    end: number;
}

export function readLocation(data: Uint8Array, at: number, past: (end: number, what: string) => boolean, warnings: string[]): Location {
    const r = new FieldReader(data, at);
    const size = r.u32At(at);
    const said = at + Math.max(size, 4);
    const end = Math.min(said, data.length);
    let localPath = '';
    let network = '';
    let suffix = '';
    const cut = past(said, 'The link info');
    r.u32('Size', 'LinkInfoSize', { show: bytesLabel, note: 'How big this part is, these 4 bytes included.' });
    const result = (fields: Field[]): Location => ({
        field: {
            ...field('Where the target is', at, end - at, localPath || network || '(not said)', 'The drive and path, or the network share, the target was at when the shortcut was made.', 'LinkInfo'),
            children: apart(data, fields, at, end, warnings),
        },
        localPath,
        network,
        end: said,
    });
    // A part of 4 bytes or less says nothing: Explorer accepts one that's all zeros.
    if (size < 28 || at + 28 > data.length) return result(r.fields);

    const headerSize = r.u32('Header’s size', 'LinkInfoHeaderSize', { show: bytesLabel, note: '28 bytes, or 36 and more when it has its paths in Unicode as well.' });
    const flags = r.bits(
        'What it has',
        'LinkInfoFlags',
        4,
        [
            [0, 1, 'A drive and a path', 'VolumeIDAndLocalBasePath', 'The target is on a drive of the computer.'],
            [1, 1, 'A network share', 'CommonNetworkRelativeLinkAndPathSuffix', 'The target is on another computer’s share.'],
        ],
        'Which of the parts below there are.'
    );
    const place = (name: string, term: string) => r.u32(name, term, { note: 'Counted from the start of this part; 0 when there’s none.' });
    const drive = place('Drive at', 'VolumeIDOffset');
    const base = place('Path at', 'LocalBasePathOffset');
    const share = place('Network share at', 'CommonNetworkRelativeLinkOffset');
    const rest = place('Rest of the path at', 'CommonPathSuffixOffset');
    const wideBase = headerSize >= 0x24 ? place('Path, in Unicode, at', 'LocalBasePathOffsetUnicode') : 0;
    const wideRest = headerSize >= 0x24 ? place('Rest of the path, in Unicode, at', 'CommonPathSuffixOffsetUnicode') : 0;
    // Its offsets may lead past what's left of a file cut short: nothing's read there.
    if (cut) return result(r.fields);

    const inside = (o: number) => o > 0 && at + o < end;
    const parts: Field[] = [...r.fields];
    /** A reader for the part at an offset; what it reads is added when `read` is done. */
    const part = <T>(o: number, read: (p: FieldReader) => T): T => {
        const p = new FieldReader(data, at + o);
        const v = read(p);
        parts.push(...p.fields);
        return v;
    };
    if (flags & 1 && inside(drive)) part(drive, (p) => readDrive(p, end));
    if (flags & 1 && inside(base)) localPath = part(base, (p) => p.string('Path', 'LocalBasePath', end, 'The target’s path, or the start of it: the rest of the path below goes after it.'));
    if (flags & 1 && inside(wideBase))
        localPath = part(wideBase, (p) => wideString(p, 'Path, in Unicode', 'LocalBasePathUnicode', end, 'The same path, in UTF-16: for names the 8-bit one can’t hold.')) || localPath;
    if (flags & 2 && inside(share)) network = part(share, (p) => readShare(p, end, warnings));
    if (inside(rest)) suffix = part(rest, (p) => p.string('Rest of the path', 'CommonPathSuffix', end, 'What goes after the path or the share to make the whole path; empty when nothing does.'));
    if (inside(wideRest)) suffix = part(wideRest, (p) => wideString(p, 'Rest of the path, in Unicode', 'CommonPathSuffixUnicode', end, 'The same, in UTF-16.')) || suffix;
    if (suffix) {
        if (localPath) localPath += suffix;
        if (network) network = `${network}\\${suffix}`;
    }
    return result(parts);
}

/** Up to where a part that says its own size goes. */
const stopOf = (r: FieldReader, end: number) => Math.min(end, r.at + Math.max(4, r.u32At(r.at)));

function readDrive(r: FieldReader, end: number): void {
    const from = r.at;
    const stop = stopOf(r, end);
    r.group(
        'Drive',
        'VolumeID',
        () => {
            r.u32('Size', 'VolumeIDSize', { show: bytesLabel, note: 'How big this part is, these 4 bytes included.' });
            if (from + 16 > stop) {
                keepTo(r, stop);
                r.bytes('Not referred to', undefined, stop - r.at);
                return 'Cut short';
            }
            const kind = r.pick('Kind', 'DriveType', 4, DRIVES, 'What kind of drive it is, by Windows’ number for it.');
            const serial = r.u32('Serial number', 'DriveSerialNumber', {
                show: (v) => serialText(v),
                note: 'The number Windows gave the disk when it was formatted: what “dir” shows. It ties the shortcut to one disk.',
            });
            const label = r.u32('Label at', 'VolumeLabelOffset', { note: 'Counted from the start of this part; 0x14 says the label is in Unicode instead.' });
            const wide = label === 0x14 && r.at + 4 <= stop ? r.u32('Label, in Unicode, at', 'VolumeLabelOffsetUnicode', { note: 'Counted from the start of this part.' }) : 0;
            const place = from + (wide || label);
            let text = '';
            if (place >= r.at && place < stop) {
                r.bytes('Not referred to', undefined, place - r.at);
                const note = 'The name the user gave the drive.';
                text = wide ? wideString(r, 'Label', 'Data', stop, note) : r.string('Label', 'Data', stop, note);
            }
            keepTo(r, stop);
            r.bytes('Not referred to', undefined, stop - r.at);
            return `${KINDS[kind] ?? kind}, serial ${serialText(serial)}${text ? `, “${text}”` : ''}`;
        },
        'The drive the target was on when the shortcut was made.'
    );
}
const serialText = (v: number) => `${h(v, 8).slice(2, 6)}-${h(v, 8).slice(6)}`;

function readShare(r: FieldReader, end: number, warnings: string[]): string {
    const from = r.at;
    const stop = stopOf(r, end);
    let name = '';
    const data = r.data;
    r.group(
        'Network share',
        'CommonNetworkRelativeLink',
        () => {
            const own = new FieldReader(data, from);
            own.u32('Size', 'CommonNetworkRelativeLinkSize', { show: bytesLabel, note: 'How big this part is, these 4 bytes included.' });
            if (from + 20 <= stop) {
                const flags = own.bits(
                    'What it has',
                    'CommonNetworkRelativeLinkFlags',
                    4,
                    [
                        [0, 1, 'A drive letter', 'ValidDevice', 'The share had a drive letter, given below.'],
                        [1, 1, 'A kind of network', 'ValidNetType', 'The kind of network below is right.'],
                    ],
                    'Which of the values below count.'
                );
                const place = (label: string, term: string) => own.u32(label, term, { note: 'Counted from the start of this part; 0 when there’s none.' });
                const nameAt = place('Name at', 'NetNameOffset');
                const deviceAt = place('Drive letter at', 'DeviceNameOffset');
                own.u32('Kind of network', 'NetworkProviderType', {
                    show: (v) => (flags & 2 ? (PROVIDERS[v & 0xffff0000] ?? h(v, 8)) : `${n(v)} (not used)`),
                    note: 'Whose network it is: the software Windows connects to it with.',
                });
                const wide = nameAt > 0x14 && from + 28 <= stop;
                const wideName = wide ? place('Name, in Unicode, at', 'NetNameOffsetUnicode') : 0;
                const wideDevice = wide ? place('Drive letter, in Unicode, at', 'DeviceNameOffsetUnicode') : 0;
                const part = (o: number, read: (p: FieldReader) => string) => {
                    if (!o || from + o >= stop) return '';
                    const p = new FieldReader(data, from + o);
                    const text = read(p);
                    own.fields.push(...p.fields);
                    return text;
                };
                name = part(nameAt, (p) => p.string('Name', 'NetName', stop, 'The computer and the share: \\\\computer\\share.'));
                name = part(wideName, (p) => wideString(p, 'Name, in Unicode', 'NetNameUnicode', stop, 'The same, in UTF-16.')) || name;
                part(deviceAt, (p) => p.string('Drive letter', 'DeviceName', stop, 'The drive letter the share had.'));
                part(wideDevice, (p) => wideString(p, 'Drive letter, in Unicode', 'DeviceNameUnicode', stop, 'The same, in UTF-16.'));
            }
            r.fields.push(...apart(data, own.fields, from, stop, warnings));
            r.at = stop;
            return name;
        },
        'The network share the target was on.'
    );
    return name;
}
