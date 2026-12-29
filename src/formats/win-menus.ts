import { bytesLabel, field } from '../core/bytes';
import { Budget, cutAt, FieldReader, n, quoted } from '../core/field-reader';
import type { Field } from '../core/types';
import { type Flag, flagsField } from './pe-fields';
import { aligned, plainLabel, terminated } from './win-text';

/**
 * Menu resources: a program's menu bar, or a menu it pops up, as a template Windows builds the menu from.
 *
 * - Classic menus: a header (version 0, then how many more header bytes), then the items. An item is its flags, its ID
 *   (unless it opens a submenu) and its text; a submenu's items follow the item that opens it, and the item flagged as
 *   the last ends each level. Text is UTF-16 in a 32-bit program's, in the code page in a 16-bit module's.
 * - Extended menus (version 1): the header's second word is its size (4); each level starts with a help ID,
 *   and each item is its type, state and ID (4 bytes each), a word of flags (0x01: opens a submenu; 0x80: the last),
 *   and its text, each item on a 4-byte boundary (32-bit only).
 *
 * See Raymond Chen's "The evolution of menu templates" (The Old New Thing, 2008:
 * https://devblogs.microsoft.com/oldnewthing/20080709-00/?p=21693 for 16-bit classic menus, ?p=21653 for 32-bit,
 * 20080716-00/?p=21603 for 32-bit extended; facts only), which Tiberian Sun's menu agrees with, and the flags'
 * values from MENUITEMINFO (https://learn.microsoft.com/windows/win32/api/winuser/ns-winuser-menuiteminfoa).
 */

const GRAYED = 'It’s shown dimmed, and choosing it does nothing.';
const CHECKED = 'It starts with a check mark beside it.';
const PICTURE = 'It’s a picture the program supplies, not text.';
const COLUMN_LINE = 'It starts a new column, with a line between the two.';
const COLUMN = 'It starts a new column.';
const OWN = 'The program draws it.';
const RIGHT = 'It and what follows sit at the right end of the menu bar.';
const LINE = 'It’s a line between items, not something to choose.';

/** A classic item's flags: what's said of it in a few words, its name, its term, what it means. */
const CLASSIC: [string, ...Flag][] = [
    ['grayed', 0x0001, 'Grayed', 'MF_GRAYED', GRAYED],
    ['disabled', 0x0002, 'Disabled', 'MF_DISABLED', 'Choosing it does nothing, though it looks as if it would.'],
    ['a picture', 0x0004, 'A picture', 'MF_BITMAP', PICTURE],
    ['checked', 0x0008, 'Checked', 'MF_CHECKED', CHECKED],
    ['', 0x0010, 'Opens a submenu', 'MF_POPUP', 'The submenu’s items follow it, and it has no ID.'],
    ['starts a column, with a line', 0x0020, 'Starts a column, with a line', 'MF_MENUBARBREAK', COLUMN_LINE],
    ['starts a column', 0x0040, 'Starts a column', 'MF_MENUBREAK', COLUMN],
    ['', 0x0080, 'The last at its level', 'MF_END', 'No more items follow in this menu.'],
    ['drawn by the program', 0x0100, 'Drawn by the program', 'MF_OWNERDRAW', OWN],
    ['a separator', 0x0800, 'A separator', 'MF_SEPARATOR', LINE],
    ['on the right', 0x4000, 'On the right', 'MF_HELP', RIGHT],
];
const TYPES: [string, ...Flag][] = [
    ['a picture', 0x0004, 'A picture', 'MFT_BITMAP', PICTURE],
    ['starts a column, with a line', 0x0020, 'Starts a column, with a line', 'MFT_MENUBARBREAK', COLUMN_LINE],
    ['starts a column', 0x0040, 'Starts a column', 'MFT_MENUBREAK', COLUMN],
    ['drawn by the program', 0x0100, 'Drawn by the program', 'MFT_OWNERDRAW', OWN],
    ['a round check mark', 0x0200, 'A round check mark', 'MFT_RADIOCHECK', 'When it’s checked it has a dot, as one choice of several, rather than a check mark.'],
    ['a separator', 0x0800, 'A separator', 'MFT_SEPARATOR', LINE],
    ['right to left', 0x2000, 'Right to left', 'MFT_RIGHTORDER', 'The menu runs right to left, as for Hebrew and Arabic.'],
    ['on the right', 0x4000, 'On the right', 'MFT_RIGHTJUSTIFY', RIGHT],
];
const STATES: [string, ...Flag][] = [
    ['grayed', 0x0003, 'Grayed', 'MFS_GRAYED', GRAYED],
    ['checked', 0x0008, 'Checked', 'MFS_CHECKED', CHECKED],
    ['highlighted', 0x0080, 'Highlighted', 'MFS_HILITE', 'It starts highlighted.'],
    ['the default', 0x1000, 'The default', 'MFS_DEFAULT', 'It’s in bold: what double-clicking the submenu does.'],
];
const PLACES: Flag[] = [
    [0x01, 'Opens a submenu', '0x01', 'The submenu’s items follow it.'],
    [0x80, 'The last at its level', '0x80', 'No more items follow in this menu.'],
];

const words = (value: number, names: [string, ...Flag][]) =>
    names
        .filter(([w, bit]) => w && (value & bit) === bit)
        .map(([w]) => w)
        .join(', ');
const flags = (names: [string, ...Flag][]) => names.map(([, ...f]) => f as Flag);

export interface MenuItem {
    text: string;
    id: number | null;
    /** What's said of it: checked, grayed, a separator. */
    marks: string;
    separator: boolean;
    items?: MenuItem[];
}

export interface Menu {
    items: MenuItem[];
    extended: boolean;
    fields: Field[];
    /** The menu as indented lines, for showing. */
    text: string;
    end: number;
    problems: string[];
}

/** Reads a menu template at `at`, at most `length` bytes; `wide` for a 32-bit program's, otherwise a 16-bit module's. */
export function readMenu(data: Uint8Array, at: number, length: number, wide: boolean, budget = new Budget()): Menu {
    const r = new FieldReader(data, at);
    const end = Math.min(data.length, at + length);
    const problems: string[] = [];
    const version = r.u16At(at);
    const extended = version === 1;
    let cut = false;
    let deep = false;
    const text = () => {
        const t = terminated(
            r,
            end,
            wide,
            'Text',
            extended ? 'szText' : 'mtString',
            'What it says. The letter after & is underlined, and chooses it from the keyboard; what follows a tab is the shortcut key.'
        );
        if (t.cut) cut = true;
        return t.text;
    };
    const flagged = (name: string, size: 2 | 4, names: Flag[], note: string, term: string): number => {
        const v = size === 2 ? r.u16At(r.at) : r.u32At(r.at);
        r.push(flagsField(name, r.at, size, v, names, note, term, false));
        r.at += size;
        return v;
    };
    const helpId = () => {
        if (r.at + 4 > end) return;
        r.u32('Help ID', 'dwHelpId', { note: 'The help page for this level of the menu. 0 for none.' });
    };
    let count = 0;
    // A level's items, to the one flagged as the last; a submenu's follow the item that opens it. Each item takes 4
    // bytes at least, so there can't be more than fit, and levels go only so deep.
    const level = (depth: number): MenuItem[] => {
        const items: MenuItem[] = [];
        if (extended) {
            if (wide) aligned(r, at, 4, end);
            helpId();
        }
        while (r.at < end && count < length) {
            if (extended && wide) aligned(r, at, 4, end);
            const from = r.at;
            if (from + (extended ? 14 : 2) > end) {
                cut = true;
                break;
            }
            const outer = r.fields;
            r.fields = [];
            let id: number | null = null;
            let marks: string, separator: boolean, popup: boolean, last: boolean;
            if (extended) {
                const type = flagged('Kind', 4, flags(TYPES), 'What kind of item it is.', 'dwType');
                const state = flagged('State', 4, flags(STATES), 'How it is when the menu is first shown.', 'dwState');
                id = r.u32('ID', 'uId', { note: 'The number the program is sent when it’s chosen.' });
                const place = flagged('Place in the menu', 2, PLACES, 'Whether it opens a submenu, and whether it ends its menu.', 'wFlags');
                popup = !!(place & 0x01);
                last = !!(place & 0x80);
                separator = !!(type & 0x800);
                marks = [words(type, TYPES), words(state, STATES)].filter(Boolean).join(', ');
            } else {
                const option = flagged('Options', 2, flags(CLASSIC), 'What kind of item it is, and how it starts out.', 'mtOption');
                popup = !!(option & 0x10);
                last = !!(option & 0x80);
                if (!popup) id = r.u16('ID', 'mtID', { note: 'The number the program is sent when it’s chosen.' });
                marks = words(option, CLASSIC);
                separator = !!(option & 0x800);
            }
            const said = text();
            // A separator, officially, has its flag; the other form is all zeros, with no text.
            if (!extended && !popup && id === 0 && !said) separator = true;
            count++;
            const item: MenuItem = { text: said, id, marks, separator };
            const mine = r.fields.slice();
            if (popup) {
                if (depth >= 16) deep = true;
                else item.items = level(depth + 1);
            }
            const own = r.fields;
            r.fields = outer;
            const label = quoted(plainLabel(said).replace(/\t/g, '  '));
            const f: Field = {
                ...field(
                    separator ? 'Separator' : popup ? `Submenu ${label}` : label,
                    from,
                    r.at - from,
                    [id !== null && !separator ? `ID ${id}` : '', popup && item.items ? `${n(item.items.length)} item${item.items.length === 1 ? '' : 's'}` : '', marks].filter(Boolean).join(', ') ||
                        undefined,
                    separator ? 'A line between items.' : popup ? 'An item that opens another menu, whose items are inside it here.' : 'Something to choose from the menu.',
                    extended ? 'MENUEX_TEMPLATE_ITEM' : popup ? 'POPUPMENUITEMTEMPLATE' : 'MENUITEMTEMPLATE'
                ),
                children: own,
            };
            if (budget.open) budget.take({ ...f, children: mine });
            else if (!item.items) delete f.children;
            r.push(f);
            if (popup && !item.items) break;
            items.push(item);
            if (last) return items;
        }
        if (r.at >= end) cut = true;
        return items;
    };

    const versions: Record<number, string> = { 0: 'Classic', 1: 'Extended' };
    r.pick('Layout', extended ? 'wVersion' : 'versionNumber', 2, versions, 'Which of the two kinds of menu this is: 0 for the classic one, 1 for the extended one Windows 95 added.');
    if (extended) {
        const offset = r.u16('Header’s size', 'wOffset', { show: bytesLabel, note: 'How far after this the menu starts: 4 when a help ID comes first, as it nearly always does.' });
        if (offset > 4 && at + offset <= end) r.bytes('More of the header', undefined, offset - 4, 'Bytes Windows skips.');
    } else {
        if (version !== 0) problems.push(`The menu says it’s version ${version}: Windows knows 0 (classic) and 1 (extended).`);
        const extra = r.u16('More of the header', 'offset', { show: bytesLabel, note: 'How many more bytes come before the first item. Always 0 in practice.' });
        r.bytes('Skipped', undefined, Math.min(extra, end - r.at), 'Bytes Windows skips.');
        if (extra > end - r.at) r.at = Math.min(r.at, end);
    }
    const items = level(0);
    const next = r.at;
    if (cut) problems.push('The menu runs past the end of its resource before its last item: what’s past it wasn’t read.');
    if (deep) problems.push('The menu nests deeper than any real one does: what’s below wasn’t read.');

    const lines: string[] = [];
    const show = (list: MenuItem[], indent: string) => {
        for (const it of list) {
            if (it.separator) lines.push(`${indent}────────`);
            else {
                const [label, keys] = it.text
                    .split('&&')
                    .map((part) => part.replace(/&/g, ''))
                    .join('&')
                    .split('\t');
                const marks = it.marks ? ` (${it.marks})` : '';
                lines.push(`${indent}${label}${keys ? `    ${keys}` : ''}${it.id !== null && !it.items ? `    [${it.id}]` : ''}${marks}`);
            }
            if (it.items) show(it.items, `${indent}    `);
        }
    };
    show(items, '');
    return { items, extended, fields: cutAt(end, r.fields), text: lines.join('\n'), end: Math.min(next, end), problems };
}
