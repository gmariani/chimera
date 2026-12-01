import { bytesLabel, field, fileTime, guid } from '../core/bytes';
import type { Field, FormatParser } from '../core/types';
import { sniffLnk } from './lnk-sniff';

/**
 * Windows shortcuts (.lnk), as Microsoft's [MS-SHLLINK] specification lays them out
 * (https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-shllink/): a 76-byte header (flags saying which
 * parts follow, the target's attributes, times and size, the icon, how its window opens, a hotkey); the target as a
 * list of shell items (its path from the desktop, one folder at a time); where it is (a drive and path, or a network
 * share), with the drive's type, serial number and label; strings (a description, a relative path, the working folder,
 * the arguments, the icon's file); and extra data blocks, ended by a 4-byte 0. Read alongside 010 Editor's LNK.bt
 * (public domain), and checked against LnkParse3 on real shortcuts.
 *
 * A shortcut runs what it points to, so it's a common way in for malware: a document's icon on a shortcut that runs
 * PowerShell, a command hidden past what Windows' Properties dialog shows, a payload appended after the end. Those are
 * called out as alerts. The shell items' kinds (folders, drives, files) are as Joachim Metz's libfwsi documents them.
 */

const FLAGS = [
    'HasLinkTargetIDList',
    'HasLinkInfo',
    'HasName',
    'HasRelativePath',
    'HasWorkingDir',
    'HasArguments',
    'HasIconLocation',
    'IsUnicode',
    'ForceNoLinkInfo',
    'HasExpString',
    'RunInSeparateProcess',
    'Unused1',
    'HasDarwinID',
    'RunAsUser',
    'HasExpIcon',
    'NoPidlAlias',
    'Unused2',
    'RunWithShimLayer',
    'ForceNoLinkTrack',
    'EnableTargetMetadata',
    'DisableLinkPathTracking',
    'DisableKnownFolderTracking',
    'DisableKnownFolderAlias',
    'AllowLinkToLink',
    'UnaliasOnSave',
    'PreferEnvironmentPath',
    'KeepLocalIDListForUNCTarget',
];
const ATTRIBUTES: [number, string][] = [
    [0x1, 'read-only'],
    [0x2, 'hidden'],
    [0x4, 'system'],
    [0x10, 'directory'],
    [0x20, 'archive'],
    [0x80, 'normal'],
    [0x100, 'temporary'],
    [0x200, 'sparse'],
    [0x400, 'reparse point'],
    [0x800, 'compressed'],
    [0x1000, 'offline'],
    [0x2000, 'not content-indexed'],
    [0x4000, 'encrypted'],
];
const SHOW: Record<number, string> = { 1: 'normal', 3: 'maximized', 7: 'minimized, without focus' };
const DRIVES = ['unknown', 'no root directory', 'removable', 'fixed', 'network', 'CD-ROM', 'RAM disk'];
const ROOT_FOLDERS: Record<string, string> = {
    '{20D04FE0-3AEA-1069-A2D8-08002B30309D}': 'This PC',
    '{59031A47-3F72-44A7-89C5-5595FE6B30EE}': 'the user’s folder',
    '{208D2C60-3AEA-1069-A2D7-08002B30309D}': 'Network',
    '{21EC2020-3AEA-1069-A2DD-08002B30309D}': 'Control Panel',
    '{450D8FBA-AD25-11D0-98A8-0800361B1103}': 'Documents',
    '{645FF040-5081-101B-9F08-00AA002F954E}': 'Recycle Bin',
    '{F02C1A0D-BE21-4350-88B0-7367FC96EF3C}': 'Network',
    '{26EE0668-A00A-44D7-9371-BEB064C98683}': 'Control Panel',
    '{031E4825-7B94-4DC3-B131-E946B44C8DD5}': 'Libraries',
    '{374DE290-123F-4565-9164-39C4925E467B}': 'Downloads',
};
const BLOCKS: Record<number, string> = {
    0xa0000001: 'Environment variables',
    0xa0000002: 'Console',
    0xa0000003: 'Tracker',
    0xa0000004: 'Console code page',
    0xa0000005: 'Special folder',
    0xa0000006: 'Darwin (Windows Installer)',
    0xa0000007: 'Icon with environment variables',
    0xa0000008: 'Shim layer',
    0xa0000009: 'Property store',
    0xa000000b: 'Known folder',
    0xa000000c: 'ID list (Vista and later)',
};
/** Programs that run what they're given: script hosts, and Windows' own tools that load or fetch code. */
const RUNNERS =
    /(^|\\)(cmd|powershell|pwsh|mshta|wscript|cscript|rundll32|regsvr32|certutil|bitsadmin|msiexec|forfiles|conhost|schtasks|wmic|msbuild|installutil|regasm|regsvcs|hh|bash|curl)(\.exe)?$/i;
/** Text as shown here: long runs of whitespace (padding that pushes a command out of view) as a count of them, then cut. */
const shownText = (s: string, most = 200) => {
    const t = s.replace(/\s{10,}/g, (run) => ` [${run.length.toLocaleString('en-US')} spaces] `).trim();
    return t.length > most ? `${t.slice(0, most)}…` : t;
};

/** What the Properties dialog shows of the target and arguments: past this, a command is out of sight. */
const SHOWN = 260;

const latin1 = new TextDecoder('latin1');
const utf16 = new TextDecoder('utf-16le');
/** A NUL-terminated string inside [at, end): ANSI (as Latin-1) or UTF-16. */
function cString(d: Uint8Array, at: number, end: number, wide: boolean): string {
    if (wide) {
        let e = at;
        while (e + 1 < end && (d[e] || d[e + 1])) e += 2;
        return utf16.decode(d.subarray(at, e));
    }
    let e = at;
    while (e < end && d[e]) e++;
    return latin1.decode(d.subarray(at, e));
}

/** One shell item of the target's ID list, in words, and the name it adds to the path. */
function shellItem(item: Uint8Array): { kind: string; name: string | null } {
    if (item.length < 3) return { kind: 'empty', name: null };
    const type = item[2];
    const view = new DataView(item.buffer, item.byteOffset, item.byteLength);
    if (type === 0x1f && item.length >= 20) {
        const id = guid(item, 4);
        return { kind: `root folder ${ROOT_FOLDERS[id] ?? id}`, name: null };
    }
    if ((type & 0x70) === 0x20) return { kind: 'drive', name: cString(item, 3, item.length, false) || null };
    if ((type & 0x70) === 0x30 && item.length >= 14) {
        const unicode = !!(type & 0x04);
        const name = cString(item, 14, item.length, unicode);
        const size = view.getUint32(4, true);
        return { kind: `${type & 0x01 ? 'folder' : 'file'}${type & 0x02 && !(type & 0x01) ? `, ${bytesLabel(size)}` : ''}`, name: name || null };
    }
    if ((type & 0x70) === 0x40) return { kind: 'network location', name: cString(item, 5, item.length, false) || null };
    if (type === 0x61) return { kind: 'URL', name: null };
    return { kind: `shell item of type 0x${type.toString(16).padStart(2, '0')}`, name: null };
}

const parser: FormatParser = {
    parse(data) {
        if (!sniffLnk(data)) throw new Error('This isn’t a Windows shortcut: it doesn’t start with a 76-byte header and the shortcut class ID (00021401-0000-0000-C000-000000000046).');
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const u16 = (at: number) => view.getUint16(at, true);
        const u32 = (at: number) => view.getUint32(at, true);
        const warnings: string[] = [];
        const alerts: string[] = [];
        const flags = u32(20);
        const has = (name: string) => !!(flags & (1 << FLAGS.indexOf(name)));
        const wide = has('IsUnicode');
        const attributes = u32(24);
        const show = u32(60);
        const hotkey = u16(64);
        if (u16(66) || u32(68) || u32(72)) warnings.push('The header’s reserved bytes (66 to 75) aren’t zero, as the specification has them.');
        const times = [28, 36, 44].map((o) => fileTime(u32(o), u32(o + 4)));
        const header: Field = {
            name: 'Header',
            offset: 0,
            length: 76,
            children: [
                field('Header size', 0, 4, 76),
                field('Class ID', 4, 16, '{00021401-0000-0000-C000-000000000046}', 'The shortcut class.'),
                field('Flags', 20, 4, `0x${flags.toString(16).padStart(8, '0')}`, FLAGS.filter((_, i) => flags & (1 << i)).join(', ') || 'none'),
                field(
                    'Target’s attributes',
                    24,
                    4,
                    ATTRIBUTES.filter(([b]) => attributes & b)
                        .map(([, w]) => w)
                        .join(', ') || 'none'
                ),
                field('Target created', 28, 8, times[0] ?? 'not given'),
                field('Target opened', 36, 8, times[1] ?? 'not given'),
                field('Target written', 44, 8, times[2] ?? 'not given'),
                field('Target’s size', 52, 4, bytesLabel(u32(52))),
                field('Icon index', 56, 4, view.getInt32(56, true)),
                field('Window', 60, 4, SHOW[show] ?? `${show}: normal`, 'How the target’s window opens.'),
                field('Hotkey', 64, 2, hotkey ? hotkeyName(hotkey) : 'none'),
                field('Reserved', 66, 10, '0'),
            ],
        };
        const fields: Field[] = [header];
        let at = 76;
        const past = (end: number, what: string) => {
            if (end <= data.length) return false;
            warnings.push(`${what} runs past the end of the file: it has been cut short.`);
            return true;
        };

        // The target as shell items: its path, one step at a time.
        const pathParts: string[] = [];
        if (has('HasLinkTargetIDList') && !past(at + 2, 'The target’s ID list')) {
            const size = u16(at);
            const end = at + 2 + size;
            const items: Field[] = [field('Size', at, 2, bytesLabel(size))];
            let p = at + 2;
            let ended = false;
            while (p + 2 <= Math.min(end, data.length)) {
                const n = u16(p);
                if (!n) {
                    items.push(field('End', p, 2, '0'));
                    p += 2;
                    ended = true;
                    break;
                }
                if (n < 2 || p + n > end || p + n > data.length) {
                    warnings.push(`A shell item in the target’s ID list (at ${p.toLocaleString('en-US')}) runs past the list.`);
                    break;
                }
                const item = shellItem(data.subarray(p, p + n));
                if (item.name) pathParts.push(item.kind === 'drive' ? item.name.replace(/\\$/, '') : item.name);
                items.push(field(item.name ?? item.kind, p, n, item.kind));
                p += n;
            }
            if (!ended && !past(end, 'The target’s ID list')) warnings.push('The target’s ID list doesn’t end with its 0.');
            fields.push({ name: 'Target ID list', offset: at, length: Math.min(end, data.length) - at, value: pathParts.join('\\') || '(no path)', children: items });
            at = end;
        }

        // Where the target is: a drive and path, or a network share.
        let localPath = '';
        let network = '';
        if (has('HasLinkInfo') && !past(at + 28, 'The link info')) {
            const size = u32(at);
            const headerSize = u32(at + 4);
            const infoFlags = u32(at + 8);
            const end = at + size;
            const inside = (o: number) => o && at + o < end && at + o < data.length;
            const children: Field[] = [
                field('Size', at, 4, bytesLabel(size)),
                field('Header size', at + 4, 4, headerSize),
                field('Flags', at + 8, 4, `0x${infoFlags.toString(16)}`, '1: a drive and path; 2: a network share.'),
            ];
            if (!past(end, 'The link info')) {
                const [volumeAt, baseAt, networkAt, suffixAt] = [u32(at + 12), u32(at + 16), u32(at + 20), u32(at + 24)];
                const unicode = headerSize >= 0x24 ? [u32(at + 28), u32(at + 32)] : [0, 0];
                if (infoFlags & 1 && inside(volumeAt)) {
                    const v = at + volumeAt;
                    const [driveType, serial, labelAt] = [u32(v + 4), u32(v + 8), u32(v + 12)];
                    const label = labelAt === 0x14 ? cString(data, v + u32(v + 16), end, true) : cString(data, v + labelAt, end, false);
                    children.push(
                        field(
                            'Drive',
                            v,
                            u32(v),
                            `${DRIVES[driveType] ?? driveType}, serial ${serial.toString(16).toUpperCase().padStart(8, '0')}${label ? `, “${label}”` : ''}`,
                            'The drive it was on when the shortcut was made.'
                        )
                    );
                }
                if (infoFlags & 1 && inside(baseAt)) {
                    const wideBase = !!unicode[0] && !!inside(unicode[0]);
                    const from = at + (wideBase ? unicode[0] : baseAt);
                    localPath = cString(data, from, end, wideBase);
                    children.push(field('Local base path', from, (localPath.length + 1) * (wideBase ? 2 : 1), localPath));
                }
                if (infoFlags & 2 && inside(networkAt)) {
                    const n = at + networkAt;
                    network = cString(data, n + u32(n + 8), end, false);
                    children.push(field('Network share', n, u32(n), network));
                }
                // The full path: the base path (or the share) and the common suffix after it.
                const suffix = unicode[1] && inside(unicode[1]) ? cString(data, at + unicode[1], end, true) : inside(suffixAt) ? cString(data, at + suffixAt, end, false) : '';
                if (suffix) {
                    if (localPath) localPath += suffix;
                    if (network) network = `${network}\\${suffix}`;
                }
            }
            fields.push({ name: 'Link info', offset: at, length: Math.min(end, data.length) - at, value: localPath || network || '', children });
            at = end;
        }

        // The strings, each a count of characters, then the characters.
        const strings: Record<string, string> = {};
        for (const [flag, name] of [
            ['HasName', 'Description'],
            ['HasRelativePath', 'Relative path'],
            ['HasWorkingDir', 'Working folder'],
            ['HasArguments', 'Arguments'],
            ['HasIconLocation', 'Icon'],
        ] as const) {
            if (!has(flag) || past(at + 2, `The ${name.toLowerCase()} string`)) continue;
            const count = u16(at);
            const length = count * (wide ? 2 : 1);
            if (past(at + 2 + length, `The ${name.toLowerCase()} string`)) {
                at = data.length;
                break;
            }
            // Some writers (GOG's installer, Wine) count a NUL at the end in the length: it's dropped.
            strings[name] = (wide ? utf16 : latin1).decode(data.subarray(at + 2, at + 2 + length)).replace(/\0+$/, '');
            fields.push({
                name,
                offset: at,
                length: 2 + length,
                value: shownText(strings[name]),
                children: [field('Characters', at, 2, count), field('Text', at + 2, length, `${count.toLocaleString('en-US')} characters`)],
            });
            at += 2 + length;
        }

        // The extra data blocks, to the 4-byte 0 that ends them.
        let machine = '';
        let environmentTarget = '';
        let ended = false;
        const blocks: Field[] = [];
        const blocksStart = at;
        while (at + 4 <= data.length) {
            const size = u32(at);
            if (size < 4) {
                blocks.push(field('End', at, 4, '0'));
                at += 4;
                ended = true;
                break;
            }
            if (size < 8 || past(at + size, 'An extra data block')) {
                at = data.length;
                break;
            }
            const signature = u32(at + 4);
            const name = BLOCKS[signature] ?? `Block 0x${signature.toString(16).toUpperCase()}`;
            let value = bytesLabel(size);
            if ((signature === 0xa0000001 || signature === 0xa0000007 || signature === 0xa0000006) && size >= 0x314) {
                const text = cString(data, at + 268, at + size, true) || cString(data, at + 8, at + 268, false);
                value = text;
                if (signature === 0xa0000001) environmentTarget = text;
            } else if (signature === 0xa0000003 && size >= 0x60) {
                machine = cString(data, at + 16, at + 32, false);
                // The droid: the volume's ID (at 32), then the object's (at 48), a time-based GUID ending in a network card's address.
                const object = data.subarray(at + 48, at + 64);
                const mac = object[7] >> 4 === 1 ? [...object.subarray(10, 16)].map((b) => b.toString(16).padStart(2, '0')).join(':') : '';
                value = `machine “${machine}”${mac ? `, network card ${mac}` : ''}`;
            } else if (signature === 0xa000000b && size >= 0x1c) value = guid(data, at + 8);
            else if (signature === 0xa0000008) value = cString(data, at + 8, at + size, true);
            blocks.push(
                field(
                    name,
                    at,
                    size,
                    value,
                    signature === 0xa0000003 ? 'Where the shortcut was made: the machine’s name, and its network card’s address when the object ID was made from it.' : undefined
                )
            );
            at += size;
        }
        if (blocks.length)
            fields.push({
                name: 'Extra data',
                offset: blocksStart,
                length: at - blocksStart,
                value: `${blocks.length - (ended ? 1 : 0)} block${blocks.length - (ended ? 1 : 0) === 1 ? '' : 's'}`,
                children: blocks,
            });
        if (!ended && at >= data.length) warnings.push('The extra data has no block of 0 to end it: the file has been cut short.');

        // What it runs, and the tricks that hide it.
        const target = localPath || network || environmentTarget || strings['Relative path'] || pathParts.join('\\');
        const args = strings.Arguments ?? '';
        const runner = RUNNERS.test(target.replace(/"/g, '')) || RUNNERS.test((environmentTarget || '').replace(/"/g, ''));
        if (runner && args) alerts.push(`It runs ${target.split('\\').pop()} with arguments: “${shownText(args, 160)}”.`);
        if (args.length + target.length >= SHOWN || /\s{30,}/.test(args))
            alerts.push(
                `Its arguments are padded or long (${args.length.toLocaleString('en-US')} characters): Windows’ Properties dialog shows only the first ${SHOWN} of the target and arguments, so the rest is out of sight.`
            );
        const urls = args.match(/\b(https?|ftp):\/\/[^\s"']+|\\\\[\w.-]+\\[^\s"']+/gi);
        if (urls) alerts.push(`Its arguments reach out to ${urls.slice(0, 3).join(', ')}${urls.length > 3 ? ' …' : ''}.`);
        const icon = (strings.Icon ?? '').toLowerCase();
        if (runner && /\.(pdf|docx?|xlsx?|pptx?|txt|rtf|jpe?g|png|gif)$/.test(icon)) alerts.push(`It wears a document’s icon (${strings.Icon}) while it runs ${target.split('\\').pop()}.`);
        if (show === 7 && runner) alerts.push('Its window opens minimized, without focus: what it runs stays out of view.');

        return {
            title: 'Windows shortcut (.lnk)',
            summary: [
                ['Target', target || '(none given)'],
                ...(args ? ([['Arguments', shownText(args)]] as [string, string][]) : []),
                ...(strings['Working folder'] ? ([['In', strings['Working folder']]] as [string, string][]) : []),
                ...(strings.Description ? ([['Description', strings.Description]] as [string, string][]) : []),
                ['Window', SHOW[show] ?? 'normal'],
                ...(machine ? ([['Made on', machine]] as [string, string][]) : []),
            ],
            fields,
            preview: {
                kind: 'text',
                text: [
                    `Runs: ${target || '(none given)'}${args ? ` ${args}` : ''}`,
                    ...(strings['Working folder'] ? [`In:   ${strings['Working folder']}`] : []),
                    ...(strings.Icon ? [`Icon: ${strings.Icon}`] : []),
                ].join('\n'),
            },
            // Past the end block is nothing a shortcut has; the usual checks look at it (a payload appended to a shortcut).
            end: at,
            warnings,
            alerts,
        };
    },
};

/** A hotkey: the key's virtual-key code in the low byte, Shift (1), Ctrl (2) and Alt (4) in the high one. */
function hotkeyName(hotkey: number): string {
    const key = hotkey & 0xff;
    const mods = hotkey >> 8;
    const name = key >= 0x30 && key <= 0x5a ? String.fromCharCode(key) : key >= 0x70 && key <= 0x87 ? `F${key - 0x6f}` : `key 0x${key.toString(16)}`;
    return [...(mods & 2 ? ['Ctrl'] : []), ...(mods & 4 ? ['Alt'] : []), ...(mods & 1 ? ['Shift'] : []), name].join('+');
}

export default parser;
