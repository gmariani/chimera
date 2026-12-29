import { bytesLabel, dosDateTime, field, fileTime, guid, hex } from '../../core/bytes';
import { type Budget, cutAt, type FieldReader, glimpse, h, n, quoted, textOf, wideText, within } from '../../core/field-reader';
import type { Field } from '../../core/types';
import { flagsField } from '../pe-fields';
import { CONTROL_PANEL, KNOWN_FOLDERS, SHELL_FOLDERS } from './names';
import { ATTRIBUTES } from './header';
import { readPropertyStore, storageAt } from './property-store';

/**
 * Windows' shell item lists: a path from the desktop, one step (a "shell item") at a time, each its size and its data,
 * to a size of 0. The specifications of what keeps them ([MS-SHLLINK] 2.2.2 here) say no more, as each kind of folder
 * writes its items its own way: what the data holds is as Joachim Metz's libfwsi documentation ("Windows Shell Item
 * format", https://github.com/libyal/libfwsi) worked it out. What it couldn't is said to be unknown here as well.
 *
 * Extension blocks were added after an item's own data by later versions of Windows: each its size, a version, a
 * signature starting 0xBEEF, and at its end where the item's first one is.
 */

/** Lists inside items inside lists: no deeper than this. */
const DEEPEST = 8;
const DELEGATE = '{5E591A74-DF96-48D3-8D67-1733BCEE28BA}';
const USERS_FILES = 0x46534643; // "CFSF"
/** Signatures of a control panel's own files: a name each version of Windows gave its cached list. */
const CPL = new Set([0, 0xffffee79, 0xfffff444, 0xffffff36, 0xffffff37, 0xffffff38, 0xffffff9a, 0xffffff9c, 0xffffffff]);
const SORTS: Record<number, string> = { 0x42: 'Libraries', 0x44: 'the user', 0x48: 'Documents', 0x50: 'This PC', 0x58: 'Network', 0x60: 'Recycle Bin', 0x68: 'Internet Explorer', 0x80: 'Games' };
const VERSIONS: Record<number, string> = { 3: 'Windows XP and 2003', 7: 'Windows Vista', 8: 'Windows 7 to 8', 9: 'Windows 8.1 and later' };

export interface ShellItem {
    kind: string;
    /** What it adds to the path, if it has a name. */
    name: string;
    drive?: boolean;
}

interface Context {
    /** What the list is, for problems: "The target’s ID list". */
    list: string;
    problems: string[];
    budget: Budget;
    depth: number;
}

/** The items as a path: "C:\Windows\notepad.exe". */
export const pathOf = (items: ShellItem[]) =>
    items
        .filter((i) => i.name)
        .map((i) => (i.drive ? i.name.replace(/\\$/, '') : i.name))
        .join('\\');

/** Keeps what was read to `end`: a part too short for what it should hold. */
export function keepTo(r: FieldReader, end: number): void {
    if (r.at <= end) return;
    r.fields = cutAt(end + r.shift, r.fields);
    r.at = end;
}

/** A UTF-16 string ending in 0, at most to `end`. */
export function wideString(r: FieldReader, name: string, term: string | undefined, end: number, note: string): string {
    let z = r.at;
    while (z + 1 < end && r.u16At(z)) z += 2;
    const text = wideText(r.data.subarray(r.at, z));
    const next = Math.min(z + 2, Math.max(end, r.at));
    r.push(field(name, r.at, next - r.at, text ? glimpse(text, 300) : '(empty)', note, term, text));
    r.at = next;
    return text;
}

const id = (r: FieldReader, name: string, names: Record<string, string>, note: string): string => {
    const g = guid(r.data, r.at);
    r.push(field(name, r.at, 16, names[g] ? `${names[g]} ${g}` : g, note, undefined, g));
    r.at += 16;
    return names[g] ?? g;
};
const time = (r: FieldReader, name: string, note: string) => {
    const [low, high] = [r.u32At(r.at), r.u32At(r.at + 4)];
    r.push(field(name, r.at, 8, fileTime(low, high) ?? (low || high ? 'Not a date' : 'Not given'), `${note} In 100-nanosecond steps since 1601, UTC.`, undefined, `0x${hex(high, 8)}${hex(low, 8)}`));
    r.at += 8;
};
const dosTime = (r: FieldReader, name: string, note: string) => {
    const [date, at] = [r.u16At(r.at), r.u16At(r.at + 2)];
    r.push(field(name, r.at, 4, date ? `${dosDateTime(date, at)} UTC` : 'Not given', `${note} An MS-DOS date and time, in steps of 2 seconds.`, undefined, h(r.u32At(r.at), 8)));
    r.at += 4;
};

/** Reads a list of items from `r.at` to the size of 0 that ends it, at most to `end`. `ended` says whether it got there. */
export function readShellItems(r: FieldReader, end: number, c: Context): { items: ShellItem[]; ended: boolean } {
    const items: ShellItem[] = [];
    while (r.at + 2 <= end) {
        const size = r.u16At(r.at);
        if (!size) {
            r.u16('End', 'TerminalID', { note: 'A size of 0, where another item would start: the list ends here.' });
            return { items, ended: true };
        }
        if (size < 2 || r.at + size > end) {
            c.problems.push(`A shell item in ${c.list} (at ${n(r.at + r.shift)}) runs past the list.`);
            break;
        }
        if (!within(r, c.budget, end, 'the rest of the items', () => readItem(r, size, c, items))) break;
    }
    return { items, ended: false };
}

function readItem(r: FieldReader, size: number, c: Context, items: ShellItem[]): Field | null {
    const from = r.at;
    const end = from + size;
    let item: ShellItem = { kind: 'empty', name: '' };
    const f = r.group('Item', 'ItemID', () => {
        r.u16('Size', 'ItemIDSize', { show: bytesLabel, note: 'How big the item is, these 2 bytes included.' });
        if (size > 2) {
            const type = r.u8At(r.at);
            r.u8('Kind', undefined, {
                hex: true,
                note: 'What the item stands for. The high half is its kind (2 a drive, 3 a file or folder, 4 a place on the network); the low bits say more about it.',
            });
            // Where the first extension block is, in the item's last 2 bytes: believed when there is one there.
            const first = size > 14 ? r.u16At(end - 2) : 0;
            const extended = first >= 4 && first + 10 <= size && r.u32At(from + first + 4) >>> 16 === 0xbeef;
            const body = extended ? from + first : end;
            item = readBody(r, from, type, body, end, c);
            keepTo(r, body);
            if (r.at < body) r.bytes('Not known', undefined, body - r.at, r.data.subarray(r.at, body).some((v) => v) ? 'What it holds isn’t known.' : 'Zeros.');
            while (extended && r.at + 10 <= end) {
                const length = r.u16At(r.at);
                if (length < 10 || r.at + length > end || r.u32At(r.at + 4) >>> 16 !== 0xbeef) break;
                item.name = readExtension(r, r.at + length, c) || item.name;
            }
            r.bytes('Left over', undefined, end - r.at, 'After the item’s own data.');
        }
        return item.kind;
    });
    items.push(item);
    if (f) {
        f.name = item.name || item.kind.charAt(0).toUpperCase() + item.kind.slice(1);
        f.note = items.length === 1 ? 'The first step of the path: where it starts.' : 'The next step of the path, inside the one before.';
    }
    return f;
}

/** An item's data, after its kind: at most to `body`, where its extension blocks start; the item ends at `end`. */
function readBody(r: FieldReader, from: number, type: number, body: number, end: number, c: Context): ShellItem {
    const size = body - from;
    // A folder that hands its items to another to look after has its own class ID after them, then the other's.
    if (size >= 38 && guid(r.data, body - 32) === DELEGATE) return delegate(r, body, c);
    if (type === 0x1f && size === 20) {
        r.u8('Sort order', undefined, { hex: true, show: (v) => (SORTS[v] ? `${h(v, 2)}: ${SORTS[v]}` : h(v, 2)), note: 'Where the folder comes among the others on the desktop.' });
        return { kind: `root folder: ${id(r, 'Folder', SHELL_FOLDERS, 'Which of the folders on the desktop the path starts from, by its class ID.')}`, name: '' };
    }
    switch (type & 0x70) {
        case 0x20:
            return drive(r, type, body);
        case 0x30:
            if (size >= 14) return fileEntry(r, type, body, end !== body, c);
            break;
        case 0x40:
            if (size >= 6) return network(r, body);
            break;
        case 0x60:
            if (type === 0x61 && size >= 6) return address(r, body);
            break;
        case 0x70:
            if (type === 0x71 && size === 30) {
                r.u8('Sort order', undefined, { hex: true, note: 'Where it comes among the others, it seems.' });
                r.bytes('Reserved', undefined, 10, 'Zeros in the files looked at.');
                return { kind: `Control Panel item ${id(r, 'Item', SHELL_FOLDERS, 'Which of the Control Panel’s items it is, by its class ID.')}`, name: '' };
            }
    }
    return signed(r, from, size, body, c) ?? { kind: `shell item of type ${h(type, 2)}`, name: '' };
}

function drive(r: FieldReader, type: number, body: number): ShellItem {
    if (!(type & 1)) {
        r.u8('Flags', undefined, { hex: true, note: 'What they mean isn’t known.' });
        if (r.at + 16 > body) return { kind: 'drive', name: '' };
        return { kind: id(r, 'Folder', SHELL_FOLDERS[guid(r.data, r.at)] ? SHELL_FOLDERS : KNOWN_FOLDERS, 'A folder Windows keeps beside the drives under This PC, by its class ID.'), name: '' };
    }
    const name = r.fixed('Name', undefined, Math.min(20, body - r.at), 'The drive’s letter, and the backslash after it, in 20 bytes.');
    if (r.at + 2 <= body) r.u16('Not known', undefined, { hex: true, note: 'An icon’s number or attributes, perhaps.' });
    if (r.at + 16 <= body) id(r, 'Folder', SHELL_FOLDERS, 'The class of folder that shows what’s on the drive.');
    return { kind: 'drive', name, drive: true };
}

/** A string ending in 0, in 8-bit characters or UTF-16. */
const text = (r: FieldReader, wide: boolean, name: string, end: number, note: string) => (wide ? wideString(r, name, undefined, end, note) : r.string(name, undefined, end, note));

function fileEntry(r: FieldReader, type: number, body: number, extended: boolean, c: Context): ShellItem {
    const wide = !!(type & 4);
    const folder = !!(type & 1);
    r.u8('Reserved', undefined, { note: 'Always 0.' });
    const size = r.u32('File’s size', undefined, { show: folder ? (v) => n(v) : bytesLabel, note: 'How big the file was when the shortcut was made; 0 for a folder.' });
    dosTime(r, 'Changed', 'When the file was last changed.');
    r.push(flagsField('Attributes', r.at + r.shift, 2, r.u16At(r.at), ATTRIBUTES, 'The file’s attributes: the low 16 bits of Windows’ own.', '', false));
    delete r.fields.at(-1)!.term;
    r.at += 2;
    const name = text(r, wide, 'Name', body, 'The file’s or folder’s name. When there’s a longer one after it, this is the short one DOS programs see, up to 8 characters and 3.');
    // Before Windows XP, the other name came next; since, extension blocks. An 8-bit name is filled out to an even size first.
    if (extended) {
        if (r.at < body) r.bytes('Padding', undefined, body - r.at, 'A zero, so that what follows starts at an even place.');
    } else if (r.at < body) {
        text(r, wide, 'Short name', body, 'The name DOS programs see, up to 8 characters and 3, when the name above is longer than that.');
        if (type & 0x80 && r.at + 16 <= body) id(r, 'Folder', SHELL_FOLDERS, 'The class of folder that shows what’s in it.');
        else if (type & 0x80) c.problems.push(`An item in ${c.list} (${quoted(name)}) should have a class ID, but ends before it.`);
        if (r.at < body && r.data.subarray(r.at, body).every((v) => !v)) r.bytes('Padding', undefined, body - r.at, 'Zeros, to the end of the item.');
    }
    return { kind: folder ? 'folder' : `file${type & 2 ? `, ${bytesLabel(size)}` : ''}`, name };
}

function network(r: FieldReader, body: number): ShellItem {
    r.u8('Not known', undefined, { hex: true });
    const flags = r.bits(
        'Flags',
        undefined,
        1,
        [
            [7, 1, 'Has a provider', undefined, 'The name of the network it’s on follows.'],
            [6, 1, 'Has a comment', undefined, 'What whoever shares it says about it follows.'],
            [0, 6, 'Others', undefined, 'What they mean isn’t known.', (v) => h(v, 2)],
        ],
        'Which strings follow the place’s name.'
    );
    const name = r.string('Place', undefined, body, 'The name of the computer, the share or the group of computers.');
    if (flags & 0x80) r.string('Network', undefined, body, 'Which network it’s on, by the name of what connects to it.');
    if (flags & 0x40) r.string('Comment', undefined, body, 'What whoever shares it says about it.');
    return { kind: 'network location', name };
}

function address(r: FieldReader, body: number): ShellItem {
    const flags = r.u8('Flags', undefined, { hex: true, note: '0x80 when its text is in UTF-16; what the others mean isn’t known.' });
    const size = r.u16('Data’s size', undefined, { show: bytesLabel, note: 'How big the data before the address is.' });
    if (size) r.bytes('Data', undefined, Math.min(size, body - r.at), 'For an FTP site: when it was used, its host, the user’s name and the password. Not broken down here.');
    const name = r.at < body ? text(r, !!(flags & 0x80), 'Address', body, 'The web address, or the FTP site’s.') : '';
    return { kind: name ? `web address ${quoted(glimpse(name))}` : 'web address', name };
}

function delegate(r: FieldReader, body: number, c: Context): ShellItem {
    const inner = body - 32;
    r.u8('Not known', undefined, { hex: true });
    r.u16('Inner size', undefined, { show: bytesLabel, note: 'How big what the other folder looks after is.' });
    let item: ShellItem = { kind: 'item', name: '' };
    if (r.at + 20 <= inner && r.u32At(r.at) === USERS_FILES) {
        r.push(field('Signature', r.at, 4, 'CFSF', 'Says a file’s item is inside.', undefined, h(USERS_FILES, 8)));
        r.at += 4;
        const stop = Math.min(inner, r.at + 2 + r.u16('Item’s size', undefined, { show: bytesLabel, note: 'How big the item is, without these 2 bytes.' }));
        r.group(
            'Item inside',
            undefined,
            () => {
                const type = r.u8('Kind', undefined, { hex: true, note: 'As an item’s own: 0x31 for a folder, 0x32 for a file.' });
                item = fileEntry(r, type, stop, false, c);
                if (r.at < stop) r.bytes('Not known', undefined, stop - r.at);
                return item.name;
            },
            'The item as the user’s folder keeps it: a file or a folder.'
        );
    }
    if (r.at < inner) r.bytes('Its data', undefined, inner - r.at, 'What the other folder keeps about the item: its form isn’t known here.');
    id(r, 'Class', { [DELEGATE]: 'Delegate folder' }, 'Says another folder looks after the item.');
    const by = id(r, 'Looked after by', SHELL_FOLDERS, 'The folder that knows what the item is, by its class ID.');
    return { ...item, kind: `${item.kind} looked after by ${by}` };
}

/** Items told by a signature inside them, whatever their kind says. */
function signed(r: FieldReader, from: number, size: number, body: number, c: Context): ShellItem | null {
    const mark = (at: number) => (from + at + 4 <= body ? r.u32At(from + at) : 0);
    const signature = (name: string, note: string) => {
        r.push(field('Signature', r.at, 4, name, note, undefined, h(r.u32At(r.at), 8)));
        r.at += 4;
    };
    const reserved = (to: number) => r.bytes('Reserved', undefined, from + to - r.at, 'Zeros in the files looked at.');
    if (size === 12 && mark(4) === 0x39de2184) {
        reserved(4);
        signature('Control Panel category', 'Says which kind of item it is.');
        const v = r.u32('Category', undefined, { show: (x) => CONTROL_PANEL[x] ?? n(x), note: 'Which of the Control Panel’s categories, counting from 0.' });
        return { kind: `Control Panel category: ${CONTROL_PANEL[v] ?? n(v)}`, name: '' };
    }
    if (size === 32 && mark(4) === 0x49534647) {
        reserved(4);
        signature('GFSI', 'A game, in Windows Vista’s and 7’s Games folder.');
        id(r, 'Game', {}, 'The game, by the ID Windows gave it.');
        return { kind: 'game', name: '' };
    }
    if (size >= 14 && mark(6) === 0x53505041) {
        reserved(4);
        r.u16('Data’s size', undefined, { show: bytesLabel, note: 'How big what the item holds is.' });
        signature('APPS', 'A Windows Store app, in the Applications folder.');
        r.u16('Properties’ size', undefined, { show: bytesLabel, note: 'How big its properties are.' });
        r.bytes('Not known', undefined, Math.min(10, body - r.at));
        const found = storageAt(r, r.at, body) ? readPropertyStore(r, body, c.budget, `An app in ${c.list}`, c.problems) : [];
        const app = found.find((p) => p.name === 'App’s ID')?.value;
        return { kind: 'app', name: app ?? '' };
    }
    // What the libraries and the user's folder keep: a signature, properties, and an ID.
    if (size >= 14 && [0x23febbee, 0x10141981, 0x23a3dfd5, 0x3b93afbb, 0xbeebee00].includes(mark(6))) {
        reserved(4);
        r.u16('Data’s size', undefined, { show: bytesLabel, note: 'How big what the item holds is.' });
        const known = mark(6) === 0x23febbee;
        signature(known ? 'Known folder' : h(mark(6), 8), 'Says what the ID below is.');
        const stored = r.u16('Properties’ size', undefined, { show: bytesLabel, note: '0 when it has none.' });
        const length = Math.min(r.u16('ID’s size', undefined, { show: bytesLabel, note: 'How big its ID is.' }), body - r.at);
        let kind = 'item with properties';
        if (known && length === 16) kind = `known folder: ${id(r, 'Folder', KNOWN_FOLDERS, 'Which of Windows’ known folders, by its ID.')}`;
        else r.bytes('ID', undefined, length, 'What it’s an ID of isn’t known.');
        let name = '';
        if (stored && storageAt(r, r.at, body)) {
            const stop = Math.min(body, r.at + stored);
            const found = readPropertyStore(r, stop, c.budget, `An item in ${c.list}`, c.problems);
            name = found.find((p) => p.name === 'Path')?.value ?? found.find((p) => p.name === 'Name')?.value ?? '';
        }
        return { kind, name };
    }
    if (size > 26 && r.u32At(from + 8) === 0 && CPL.has(mark(4))) {
        reserved(4);
        r.i32('Icon', undefined, { note: 'Which of the file’s icons, it seems: negative for one by its number.' });
        r.bytes('Reserved', undefined, 4, 'Zeros in the files looked at.');
        r.bytes('Not known', undefined, 8);
        r.u16('Name at', undefined, { note: 'Where the name is, in characters after the numbers.' });
        r.u16('Comment at', undefined, { note: 'Where the comment is, in characters after the numbers.' });
        const path = wideString(r, 'File', undefined, body, 'The Control Panel file (.cpl): a library Windows loads and runs to open the item.');
        const name = wideString(r, 'Name', undefined, body, 'What the Control Panel calls it.');
        wideString(r, 'Comment', undefined, body, 'What the Control Panel says about it.');
        return { kind: `Control Panel item ${quoted(name)}`, name: path };
    }
    return null;
}

/** An extension block, to `end`. Returns the item's longer name, if it's the one that has it. */
function readExtension(r: FieldReader, end: number, c: Context): string {
    const at = r.at;
    const kind = r.u32At(at + 4) & 0xffff;
    const version = r.u16At(at + 2);
    let long = '';
    r.group(
        'Extension',
        undefined,
        () => {
            const last = end - 2;
            let about = `Block ${h(0xbeef0000 | kind, 8)}`;
            r.u16('Size', undefined, { show: bytesLabel, note: 'How big the block is, these 2 bytes included.' });
            r.u16('Version', undefined, {
                show: (v) => (kind === 4 && VERSIONS[v] ? `${v}: ${VERSIONS[v]}` : v),
                note: kind === 4 ? 'Which version of Windows made it.' : 'The version of this kind of block.',
            });
            r.u32('Signature', undefined, { hex: true, note: 'BEEF, then what kind of block it is.' });
            const folderType = () => {
                id(r, 'Folder’s kind', {}, 'What kind of folder it is, by an ID in the registry: it decides how Explorer shows it.');
                id(r, 'View', {}, 'Which of that kind’s views it’s shown in, it seems.');
                return 'How Explorer shows it';
            };
            if (kind === 4 && last - at >= 18) {
                about = 'The file’s dates and long name';
                dosTime(r, 'Created', 'When the file was made.');
                dosTime(r, 'Opened', 'When the file was last opened.');
                r.u16('Long name at', undefined, { note: 'Counted from the block’s start.' });
                if (version >= 7 && r.at + 18 <= last) {
                    r.u16('Not known', undefined, { hex: true });
                    r.group(
                        'File on the disk',
                        undefined,
                        () => {
                            const [low, high] = [r.u32At(r.at), r.u16At(r.at + 4)];
                            const entry = high * 2 ** 32 + low;
                            r.push(field('Record', r.at, 6, n(entry), 'Its number in the disk’s master file table.'));
                            r.at += 6;
                            const use = r.u16('Times reused', undefined, { note: 'How many times that record has been given to a file: another number means the file there now isn’t this one.' });
                            return entry ? `Record ${n(entry)}, use ${n(use)}` : 'Not given';
                        },
                        'Which file it was on an NTFS disk, however it was renamed since.'
                    );
                    r.bytes('Not known', undefined, 8);
                }
                const localized = version >= 3 && r.at + 2 <= last ? r.u16('Localized name at', undefined, { note: 'Counted from the block’s start; 0 when it has none.' }) : 0;
                if (version >= 9 && r.at + 4 <= last) r.bytes('Not known', undefined, 4);
                if (version >= 8 && r.at + 4 <= last) r.bytes('Not known', undefined, 4);
                if (r.at < last) long = wideString(r, 'Long name', undefined, last, 'The file’s or folder’s full name.');
                if (localized && r.at < last)
                    text(r, version >= 7, 'Localized name', last, 'Where Windows gets the name it shows in the user’s language: a file with a list of texts, and the text’s number.');
            } else if (kind === 3 && last - r.at >= 16) about = `Shown by ${id(r, 'Folder', SHELL_FOLDERS, 'The class of folder that shows what’s in it.')}`;
            else if ((kind === 0 || kind === 0x19) && last - r.at >= 32) about = folderType();
            else if (kind === 6) about = `Shown as ${quoted(wideString(r, 'Name', undefined, last, 'The name of the user whose folder it is, for Explorer to show.'))}`;
            else if ((kind === 0x25 || kind === 0x26) && last - r.at >= 12) {
                about = 'When it was used';
                r.u32('Not known', undefined, { hex: true });
                for (let i = 1; r.at + 8 <= last; i++) time(r, `Time ${i}`, 'What it’s the time of isn’t known.');
            } else if (kind === 5 && last - r.at >= 18 && c.depth < DEEPEST) {
                r.bytes('Reserved', undefined, 16, 'Zeros in the files looked at.');
                const inside = readShellItems(r, last, { ...c, depth: c.depth + 1 });
                about = `Where it was found: ${pathOf(inside.items) || inside.items.at(-1)?.kind || 'nowhere said'}`;
            } else if (kind === 0x1a && last - r.at >= 2) {
                r.u16('Not known', undefined, { hex: true });
                about = `Opens as ${quoted(wideString(r, 'File’s kind', undefined, last, 'What kind of document it is, by its name in the registry.'))}`;
            } else if (kind === 0x21 || kind === 0x27) {
                about = 'Properties';
                if (kind === 0x27) r.u16('Not known', undefined, { hex: true });
                if (storageAt(r, r.at, last)) readPropertyStore(r, last, c.budget, `An item in ${c.list}`, c.problems);
            }
            keepTo(r, last);
            if (r.at < last) r.bytes(r.data.subarray(r.at, last).some((v) => v) ? 'Not known' : 'Zeros', undefined, last - r.at);
            r.u16('First extension at', undefined, { note: 'Where the item’s first extension block is, counted from the item’s start. Every block ends with it.' });
            return about;
        },
        'What a later version of Windows added to the item: older ones skip it.'
    );
    return long;
}

/** What `text` in 8-bit characters says: shared with the shortcut's own strings. */
export const ansiAt = (data: Uint8Array, at: number, end: number) => textOf(data.subarray(at, end)).replace(/\0.*$/s, '');
