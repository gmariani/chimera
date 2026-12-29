import { bytesLabel, field, guid } from '../../core/bytes';
import { type Budget, type FieldReader, glimpse, h, n, plural } from '../../core/field-reader';
import type { Field } from '../../core/types';
import { codePageName } from '../cfb/properties';
import { KNOWN_FOLDERS, SPECIAL_FOLDERS } from './names';
import { readPropertyStore, type StoredProperty } from './property-store';
import { ansiAt, keepTo, pathOf, readShellItems, wideString } from './shell-items';

/**
 * What follows a shortcut's strings ([MS-SHLLINK] 2.5, ExtraData): blocks, each its size, a signature that says what it
 * is, and its data, to a size under 4.
 */

export interface Extra {
    /** The computer it was made on. */
    machine: string;
    /** The target, with environment variables. */
    environment: string;
    properties: StoredProperty[];
    ended: boolean;
}

interface Context {
    out: Extra;
    warnings: string[];
    budget: Budget;
}

interface Block {
    name: string;
    term: string;
    note: string;
    /** Reads its data, to `end`: what it says. */
    read: (r: FieldReader, end: number, c: Context) => string;
}

/** A path in 260 bytes, then in UTF-16 in 520: as three of the blocks have it. */
function twoPaths(r: FieldReader, end: number, term: string, what: string): string {
    if (r.at + 260 > end) return 'Cut short';
    const fixed = (name: string, t: string, size: number, wide: boolean) => {
        const stop = Math.min(end, r.at + size);
        const from = r.at;
        let text = '';
        // What follows the string's end is whatever was in memory: said, since it can tell something of where it was made.
        if (wide) {
            const before = r.fields.length;
            text = wideString(r, name, t, stop, `${what}, in UTF-16, in ${n(size)} bytes.`);
            const f = r.fields[before];
            if (f) f.length = stop - from;
        } else {
            text = ansiAt(r.data, from, stop);
            r.push(field(name, from, stop - from, text || '(empty)', `${what}, in the character set of the computer that made it, in ${n(size)} bytes.`, t, text));
        }
        const kept = r.data.subarray(from + (text.length + 1) * (wide ? 2 : 1), stop);
        const f = r.fields.at(-1);
        if (f && kept.some((v) => v)) f.facts = [['After its end', `${bytesLabel(kept.length)} that aren’t all zeros: left over from memory, or put there`]];
        r.at = stop;
        return text;
    };
    const ansi = fixed('Path', `${term}Ansi`, 260, false);
    return (r.at < end ? fixed('Path, in Unicode', `${term}Unicode`, 520, true) : '') || ansi;
}

/** A time-based (version 1) ID's own facts: when it was made, and the network card it was made with. */
function idFacts(d: Uint8Array): [string, string][] {
    if (d[7] >> 4 !== 1) return [];
    const v = new DataView(d.buffer, d.byteOffset, 16);
    const steps = (BigInt(v.getUint16(6, true) & 0xfff) << 48n) | (BigInt(v.getUint16(4, true)) << 32n) | BigInt(v.getUint32(0, true));
    const date = new Date(Number(steps / 10_000n) - 12_219_292_800_000);
    return [
        ['Made', `${date.toISOString().slice(0, 19).replace('T', ' ')} UTC, by the clock of the computer that made the ID`],
        ['Network card', macOf(d)],
    ];
}
const macOf = (d: Uint8Array) => (d[7] >> 4 === 1 ? [...d.subarray(10, 16)].map((b) => b.toString(16).padStart(2, '0')).join(':') : '');

const COLORS = ['black', 'dark blue', 'dark green', 'dark cyan', 'dark red', 'dark magenta', 'dark yellow', 'gray', 'dark gray', 'blue', 'green', 'cyan', 'red', 'magenta', 'yellow', 'white'];
const colorsOf = (v: number) => `${COLORS[v & 15]} on ${COLORS[(v >> 4) & 15]}`;

const BLOCKS: Record<number, Block> = {
    0xa0000001: {
        name: 'Target with variables',
        term: 'EnvironmentVariableDataBlock',
        note: 'The target’s path with environment variables in it, such as %windir%: it’s found wherever Windows is installed.',
        read: (r, end, c) => (c.out.environment = twoPaths(r, end, 'Target', 'The target’s path')),
    },
    0xa0000002: {
        name: 'Console’s settings',
        term: 'ConsoleDataBlock',
        note: 'How the window of a text-mode program looks: its size, font and colors.',
        read: (r, end) => {
            if (r.at + 196 > end) return 'Cut short';
            const colors = { show: colorsOf, note: 'The text’s color in the low 4 bits and the background’s in the next 4, each a place in the colors below, counting from 0.' };
            const cells = 'In characters.';
            const yes = (name: string, term: string, note: string) => r.yes(name, term, 4, note);
            r.u16('Colors', 'FillAttributes', colors);
            r.u16('Colors of its pop-ups', 'PopupFillAttributes', colors);
            r.i16('Buffer’s width', 'ScreenBufferSizeX', { note: cells });
            r.i16('Buffer’s height', 'ScreenBufferSizeY', { note: `${cells} More than the window shows can be scrolled back to.` });
            const width = r.i16('Window’s width', 'WindowSizeX', { note: cells });
            const height = r.i16('Window’s height', 'WindowSizeY', { note: cells });
            r.i16('Window from the left', 'WindowOriginX', { note: 'In pixels.' });
            r.i16('Window from the top', 'WindowOriginY', { note: 'In pixels.' });
            r.u32('Unused', 'Unused1', { note: 'Has no meaning.' });
            r.u32('Unused', 'Unused2', { note: 'Has no meaning.' });
            r.bits(
                'Font’s size',
                'FontSize',
                4,
                [
                    [0, 16, 'Width', undefined, 'In pixels; 0 leaves it to the font.'],
                    [16, 16, 'Height', undefined, 'In pixels.'],
                ],
                'A TrueType font’s height; both, for one drawn in pixels.',
                (v) => `${v & 0xffff} × ${v >>> 16}`
            );
            r.u32('Font’s family', 'FontFamily', { hex: true, note: 'Its kind, for Windows to find another when it isn’t there: 0x30 for one with characters all as wide.' });
            r.u32('Font’s weight', 'FontWeight', { show: (v) => (v >= 700 ? `${n(v)}: bold` : `${n(v)}: regular`), note: 'How heavy its strokes are: 400 is regular, 700 bold.' });
            r.fixed('Font', 'FaceName', 64, 'The font’s name, in UTF-16, in 64 bytes.', (b) => new TextDecoder('utf-16le').decode(b));
            r.u32('Cursor’s size', 'CursorSize', {
                show: (v) => (v <= 25 ? `${n(v)}: small` : v <= 50 ? `${n(v)}: medium` : `${n(v)}: large`),
                note: 'How much of a character’s height the cursor fills, as a percentage.',
            });
            const full = yes('Full screen', 'FullScreen', 'Whether it opens over the whole screen.');
            yes('Select with the mouse', 'QuickEdit', 'Whether the mouse selects text to copy.');
            yes('Typing inserts', 'InsertMode', 'Whether what’s typed goes between what’s there, rather than over it.');
            yes('Placed by Windows', 'AutoPosition', 'Whether Windows puts the window where it likes, whatever its place above.');
            r.u32('Commands remembered', 'HistoryBufferSize', { note: 'How many typed commands each program’s history keeps.' });
            r.u32('Histories', 'NumberOfHistoryBuffers', { note: 'How many programs may have a history of their own.' });
            yes('Duplicates left out', 'HistoryNoDup', 'Whether a command typed twice is remembered once.');
            r.group(
                'Color table',
                'ColorTable',
                () => {
                    for (let i = 0; i < 16; i++) r.color(COLORS[i].charAt(0).toUpperCase() + COLORS[i].slice(1), `ColorTable[${i}]`, `Color ${i}.`);
                    return '16 colors';
                },
                'What the 16 colors a console has look like.'
            );
            return `${n(width)} × ${n(height)} characters${full ? ', full screen' : ''}`;
        },
    },
    0xa0000003: {
        name: 'Tracker',
        term: 'TrackerDataBlock',
        note: 'Where the shortcut was made: the machine’s name, and IDs Windows’ link tracking service finds the target by when it’s moved.',
        read: (r, end, c) => {
            if (r.at + 88 > end) return 'Cut short';
            r.u32('Length', 'Length', { show: bytesLabel, note: 'Always 88 bytes: what follows, these 4 included.' });
            r.u32('Version', 'Version', { note: 'Always 0.' });
            const machine = r.fixed('Machine', 'MachineID', 16, 'The NetBIOS name of the computer the target was last on: the first 15 characters of its name.');
            c.out.machine = machine;
            const file = r.at + 16;
            const mac = macOf(r.data.subarray(file, file + 16));
            for (const [name, term, note] of [
                ['Volume', 'Droid[0]', 'The ID of the volume the target was on.'],
                ['File', 'Droid[1]', 'The target’s own ID on that volume. One made from the time and the computer’s network card says both.'],
                ['Volume it was made on', 'DroidBirth[0]', 'The volume the target was on when it got its ID: another than above when it was moved.'],
                ['File, when it was made', 'DroidBirth[1]', 'The ID the target was given first.'],
            ]) {
                const facts = idFacts(r.data.subarray(r.at, r.at + 16));
                r.push({ ...field(name, r.at, 16, guid(r.data, r.at), note, term), ...(facts.length && { facts }) });
                r.at += 16;
            }
            return `machine “${machine}”${mac ? `, network card ${mac}` : ''}`;
        },
    },
    0xa0000004: {
        name: 'Console’s code page',
        term: 'ConsoleFEDataBlock',
        note: 'The character set a text-mode program’s window uses.',
        read: (r) => codePageName(r.u32('Code page', 'CodePage', { show: codePageName, note: 'By Windows’ number for it.' })),
    },
    0xa0000005: {
        name: 'Special folder',
        term: 'SpecialFolderDataBlock',
        note: 'The target is in one of the folders every version of Windows has: it’s found there even when the folder is somewhere else on another computer.',
        read: (r) => {
            const what = (v: number) => SPECIAL_FOLDERS[v & 0xff] ?? n(v);
            const v = r.u32('Folder', 'SpecialFolderID', { show: what, note: 'Which folder, by its number (CSIDL).' });
            r.u32('Rest of the path at', 'Offset', { note: 'Where in the shell items the first step inside that folder is, counted from the start of the first item.' });
            return v === 0xffffffff ? 'None' : what(v);
        },
    },
    0xa0000006: {
        name: 'Windows Installer’s product',
        term: 'DarwinDataBlock',
        note: 'The product and the part of it Windows Installer finds the target by: it installs or repairs it first if it has to.',
        read: (r, end) => glimpse(twoPaths(r, end, 'DarwinData', 'The product and the component, packed into text')),
    },
    0xa0000007: {
        name: 'Icon with variables',
        term: 'IconEnvironmentDataBlock',
        note: 'The icon’s file, with environment variables in its path.',
        read: (r, end) => twoPaths(r, end, 'Target', 'The icon file’s path'),
    },
    0xa0000008: {
        name: 'Compatibility settings',
        term: 'ShimDataBlock',
        note: 'The settings for older programs Windows runs the target with.',
        read: (r, end) => wideString(r, 'Settings', 'LayerName', end, 'Their name, in UTF-16.'),
    },
    0xa0000009: {
        name: 'Properties',
        term: 'PropertyStoreDataBlock',
        note: 'What Windows knows of the target, or of the app it’s for: sets of properties.',
        read: (r, end, c) => {
            const found = readPropertyStore(r, end, c.budget, 'Its property store', c.warnings);
            c.out.properties.push(...found);
            return plural(found.length, 'property');
        },
    },
    0xa000000b: {
        name: 'Known folder',
        term: 'KnownFolderDataBlock',
        note: 'The target is in one of the folders Windows knows by an ID (since Vista): it’s found there even when the folder is somewhere else on another computer.',
        read: (r, end) => {
            if (r.at + 20 > end) return 'Cut short';
            const id = guid(r.data, r.at);
            r.push(field('Folder', r.at, 16, KNOWN_FOLDERS[id] ? `${KNOWN_FOLDERS[id]} ${id}` : id, 'Which folder, by its ID.', 'KnownFolderID', id));
            r.at += 16;
            r.u32('Rest of the path at', 'Offset', { note: 'Where in the shell items the first step inside that folder is, counted from the start of the first item.' });
            return KNOWN_FOLDERS[id] ?? id;
        },
    },
    0xa000000c: {
        name: 'Target as shell items, again',
        term: 'VistaAndAboveIDListDataBlock',
        note: 'The target’s path as Windows Vista and later write it, instead of the one after the header.',
        read: (r, end, c) => {
            const { items, ended } = readShellItems(r, end, { list: 'the second ID list', problems: c.warnings, budget: c.budget, depth: 0 });
            if (!ended) c.warnings.push('Its second ID list doesn’t end with its 0.');
            return pathOf(items) || items.at(-1)?.kind || '(no path)';
        },
    },
};

/** Reads the blocks, from `r.at` to the end block or the end of the file. */
export function readExtra(r: FieldReader, past: (end: number, what: string) => boolean, warnings: string[], budget: Budget): Extra {
    const out: Extra = { machine: '', environment: '', properties: [], ended: false };
    const total = r.data.length;
    if (r.at + 4 > total) return out;
    r.group(
        'Extra data',
        'ExtraData',
        () => {
            let count = 0;
            while (r.at + 4 <= total) {
                const size = r.u32At(r.at);
                if (size < 4) {
                    r.u32('End', 'TerminalBlock', { note: 'A size under 4 ends the blocks, and the shortcut: nothing after it is read.' });
                    out.ended = true;
                    break;
                }
                if (size < 8 || past(r.at + size, 'An extra data block')) {
                    r.bytes('Cut short', undefined, total - r.at, 'A block that doesn’t fit in what’s left of the file.');
                    break;
                }
                const end = r.at + size;
                const signature = r.u32At(r.at + 4);
                const known = BLOCKS[signature];
                const f: Field | null = r.group(
                    known?.name ?? `Block ${h(signature, 8)}`,
                    known?.term,
                    () => {
                        r.u32('Size', 'BlockSize', { show: bytesLabel, note: 'How big the block is, these 4 bytes included.' });
                        r.u32('Signature', 'BlockSignature', { hex: true, note: 'What kind of block it is.' });
                        const value = known && r.at + 4 <= end ? known.read(r, end, { out, warnings, budget }) : bytesLabel(size);
                        if (r.at > end) warnings.push(`Its block “${known.name}” is too short for what it should hold.`);
                        keepTo(r, end);
                        r.bytes(known ? 'Left over' : 'Data', undefined, end - r.at, known ? 'After what the block holds.' : 'The specification doesn’t have this kind of block.');
                        return value;
                    },
                    known?.note ?? 'A kind of block the specification doesn’t have.'
                );
                if (f) budget.take(f);
                count++;
            }
            return plural(count, 'block');
        },
        'Blocks for what later versions of Windows added, each optional.'
    );
    return out;
}
