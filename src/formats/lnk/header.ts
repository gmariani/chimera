import { bytesLabel, field, fileTime, hex } from '../../core/bytes';
import { type FieldReader, n } from '../../core/field-reader';
import type { Field } from '../../core/types';
import { type Flag, flagsField } from '../pe-fields';
import { keyName } from '../win-accelerators';

/** A shortcut's header ([MS-SHLLINK] 2.1): 76 bytes that say which parts follow, and what the target was when it was made. */

const FLAGS: Flag[] = [
    [0x1, 'Has the target as shell items', 'HasLinkTargetIDList', 'The target’s path from the desktop follows the header, one step at a time.'],
    [0x2, 'Has where the target is', 'HasLinkInfo', 'The drive or network share the target is on, and its path, follow.'],
    [0x4, 'Has a description', 'HasName', 'The comment Explorer shows for the shortcut.'],
    [0x8, 'Has a relative path', 'HasRelativePath', 'Where the target is, counted from the shortcut.'],
    [0x10, 'Has a folder to start in', 'HasWorkingDir', 'The folder the target starts in.'],
    [0x20, 'Has arguments', 'HasArguments', 'What the target is given to run with.'],
    [0x40, 'Has an icon', 'HasIconLocation', 'The file its icon comes from.'],
    [0x80, 'Strings in Unicode', 'IsUnicode', 'Its strings are in UTF-16. Otherwise they’re in the character set of the computer that made it.'],
    [0x100, 'Ignore where the target is', 'ForceNoLinkInfo', 'Windows doesn’t use the part that says where the target is.'],
    [0x200, 'Target with variables', 'HasExpString', 'A block at the end has the target’s path with environment variables, such as %windir%.'],
    [0x400, '16-bit program on its own', 'RunInSeparateProcess', 'A 16-bit target runs in a virtual machine of its own.'],
    [0x800, 'Unused', 'Unused1', 'Has no meaning.'],
    [0x1000, 'Target from Windows Installer', 'HasDarwinID', 'A block at the end has the product Windows Installer finds the target by.'],
    [0x2000, 'Run as another user', 'RunAsUser', 'Windows asks for another user (an administrator) to run the target as.'],
    [0x4000, 'Icon with variables', 'HasExpIcon', 'A block at the end has the icon’s path with environment variables.'],
    [0x8000, 'Path only from the file system', 'NoPidlAlias', 'The target is found through the file system, not through the folders of Windows’ shell.'],
    [0x10000, 'Unused', 'Unused2', 'Has no meaning.'],
    [0x20000, 'Has compatibility settings', 'RunWithShimLayer', 'A block at the end names the compatibility settings the target runs with.'],
    [0x40000, 'Not tracked', 'ForceNoLinkTrack', 'Windows doesn’t follow the target when it’s moved: the tracker block isn’t used.'],
    [0x80000, 'Has properties of the target', 'EnableTargetMetadata', 'What Windows knows of the target is kept in the property store.'],
    [0x100000, 'Path isn’t tracked', 'DisableLinkPathTracking', 'The block with the target’s path and variables isn’t used.'],
    [0x200000, 'Known folder isn’t tracked', 'DisableKnownFolderTracking', 'The blocks for special and known folders aren’t used, or saved.'],
    [0x400000, 'Known folder’s own name', 'DisableKnownFolderAlias', 'A known folder is kept as the folder itself, not as the place it stands for.'],
    [0x800000, 'May lead to a shortcut', 'AllowLinkToLink', 'The target may be another shortcut.'],
    [0x1000000, 'Known folders put back on saving', 'UnaliasOnSave', 'A known folder is turned back into what it stands for when the shortcut is saved.'],
    [0x2000000, 'Prefer the path with variables', 'PreferEnvironmentPath', 'The path with environment variables is the target, rather than the shell items.'],
    [0x4000000, 'Keep the local path', 'KeepLocalIDListForUNCTarget', 'When the target is on a network share that’s also a folder of this computer, the local one is kept.'],
];

/** Windows' file attributes, by the spec's names (2.1.2). */
export const ATTRIBUTES: Flag[] = [
    [0x1, 'Read-only', 'FILE_ATTRIBUTE_READONLY', 'It can’t be changed.'],
    [0x2, 'Hidden', 'FILE_ATTRIBUTE_HIDDEN', 'It’s left out of folder listings.'],
    [0x4, 'System', 'FILE_ATTRIBUTE_SYSTEM', 'It’s part of Windows, or used only by it.'],
    [0x10, 'Folder', 'FILE_ATTRIBUTE_DIRECTORY', 'It’s a folder.'],
    [0x20, 'Archive', 'FILE_ATTRIBUTE_ARCHIVE', 'It has changed since it was last backed up.'],
    [0x80, 'Normal', 'FILE_ATTRIBUTE_NORMAL', 'It has no other attributes.'],
    [0x100, 'Temporary', 'FILE_ATTRIBUTE_TEMPORARY', 'It’s kept for a short time.'],
    [0x200, 'Sparse', 'FILE_ATTRIBUTE_SPARSE_FILE', 'Its long runs of zeros take no room on the disk.'],
    [0x400, 'Leads elsewhere', 'FILE_ATTRIBUTE_REPARSE_POINT', 'It’s a link, or a file another program supplies.'],
    [0x800, 'Compressed', 'FILE_ATTRIBUTE_COMPRESSED', 'It’s compressed on the disk.'],
    [0x1000, 'Offline', 'FILE_ATTRIBUTE_OFFLINE', 'Its data isn’t on the disk right away.'],
    [0x2000, 'Not indexed', 'FILE_ATTRIBUTE_NOT_CONTENT_INDEXED', 'Windows Search leaves its contents out.'],
    [0x4000, 'Encrypted', 'FILE_ATTRIBUTE_ENCRYPTED', 'It’s encrypted on the disk.'],
];

export const SHOW: Record<number, string> = { 1: 'normal', 3: 'maximized', 7: 'minimized, without focus' };

export interface LinkHeader {
    field: Field;
    flags: number;
    show: number;
    /** Whether a flag is set, by the spec's name. */
    has: (term: string) => boolean;
}

export function readHeader(r: FieldReader, warnings: string[]): LinkHeader {
    let flags = 0;
    let show = 0;
    const time = (name: string, term: string, note: string) => {
        const [low, high] = [r.u32At(r.at), r.u32At(r.at + 4)];
        r.push(field(name, r.at, 8, fileTime(low, high) ?? (low || high ? 'Not a date' : 'Not given'), `${note} In 100-nanosecond steps since 1601, UTC.`, term, `0x${hex(high, 8)}${hex(low, 8)}`));
        r.at += 8;
    };
    const header = r.group(
        'Header',
        'ShellLinkHeader',
        () => {
            r.u32('Header’s size', 'HeaderSize', { show: bytesLabel, note: 'Always 76 bytes.' });
            r.push(field('Class', r.at, 16, '{00021401-0000-0000-C000-000000000046}', 'The class ID of Windows’ shortcuts: with the size before it, how a shortcut is told.', 'LinkCLSID'));
            r.at += 16;
            flags = r.u32At(r.at);
            r.push(flagsField('What it has', r.at, 4, flags, FLAGS, 'Which parts follow the header, in this order, and how Windows uses the shortcut.', 'LinkFlags'));
            r.at += 4;
            r.push(flagsField('Target’s attributes', r.at, 4, r.u32At(r.at), ATTRIBUTES, 'The target’s attributes when the shortcut was made, as Windows’ file system keeps them.', 'FileAttributes'));
            r.at += 4;
            time('Target created', 'CreationTime', 'When the target was made.');
            time('Target opened', 'AccessTime', 'When the target was last opened.');
            time('Target changed', 'WriteTime', 'When the target was last changed.');
            r.u32('Target’s size', 'FileSize', { show: bytesLabel, note: 'How big the target was; for one over 4 GB, the low 32 bits.' });
            r.i32('Icon', 'IconIndex', { note: 'Which of the icon file’s icons it shows, counting from 0; a negative number is an icon’s own number.' });
            show = r.u32('Window', 'ShowCommand', {
                show: (v) => SHOW[v] ?? `${n(v)}: normal`,
                note: 'How the target’s window opens: 1 normal, 3 maximized, 7 minimized and without focus. Anything else is taken as normal.',
            });
            const hotkey = r.u16At(r.at);
            r.bits(
                'Shortcut key',
                'HotKey',
                2,
                [
                    [0, 8, 'Key', 'LowByte', 'The key, by Windows’ number for it.', (v) => (v ? keyName(v) : 'None')],
                    [8, 1, 'Shift', 'HOTKEYF_SHIFT', 'With Shift held.'],
                    [9, 1, 'Ctrl', 'HOTKEYF_CONTROL', 'With Ctrl held.'],
                    [10, 1, 'Alt', 'HOTKEYF_ALT', 'With Alt held.'],
                ],
                'The keys that run the shortcut from anywhere, while it’s on the desktop or in the Start menu.',
                () => (hotkey ? hotkeyName(hotkey) : 'None')
            );
            if (r.u16At(r.at) || r.u32At(r.at + 2) || r.u32At(r.at + 6)) warnings.push('The header’s reserved bytes (66 to 75) aren’t zero, as the specification has them.');
            r.u16('Reserved', 'Reserved1', { hex: true, note: 'Always 0.' });
            r.u32('Reserved', 'Reserved2', { hex: true, note: 'Always 0.' });
            r.u32('Reserved', 'Reserved3', { hex: true, note: 'Always 0.' });
            return undefined;
        },
        'Says what the file is and which parts follow, and what the target was like when the shortcut was made.'
    )!;
    return { field: header, flags, show, has: (term) => FLAGS.some(([bit, , t]) => t === term && flags & bit) };
}

/** A hotkey: the key's virtual-key code in the low byte, Shift (1), Ctrl (2) and Alt (4) in the high one. */
function hotkeyName(hotkey: number): string {
    const mods = hotkey >> 8;
    return [...(mods & 2 ? ['Ctrl'] : []), ...(mods & 4 ? ['Alt'] : []), ...(mods & 1 ? ['Shift'] : []), keyName(hotkey & 0xff)].join('+');
}
