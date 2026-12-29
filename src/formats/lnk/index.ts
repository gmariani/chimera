import { bytesLabel, field } from '../../core/bytes';
import { Budget, FieldReader, textOf, wideText } from '../../core/field-reader';
import type { FormatParser } from '../../core/types';
import { readExtra } from './extra';
import { readHeader, SHOW } from './header';
import { readLocation } from './location';
import { pathOf, readShellItems, type ShellItem } from './shell-items';
import { sniffLnk } from './sniff';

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
 * called out as alerts.
 */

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

/** The strings after where the target is, in order: the flag that says there is one, its name and term, and what it's for. */
const STRINGS = [
    ['HasName', 'Description', 'NAME_STRING', 'The comment Explorer shows when the mouse rests on the shortcut.'],
    ['HasRelativePath', 'Relative path', 'RELATIVE_PATH', 'Where the target is from where the shortcut is: tried when it isn’t where it was.'],
    ['HasWorkingDir', 'Working folder', 'WORKING_DIR', 'The folder the target starts in: where it looks for files named without a path.'],
    ['HasArguments', 'Arguments', 'COMMAND_LINE_ARGUMENTS', 'What the target is given to run with, after its own name.'],
    ['HasIconLocation', 'Icon', 'ICON_LOCATION', 'The file the icon comes from: a program, a library or an .ico.'],
] as const;

const parser: FormatParser = {
    parse(data) {
        if (!sniffLnk(data)) throw new Error('This isn’t a Windows shortcut: it doesn’t start with a 76-byte header and the shortcut class ID (00021401-0000-0000-C000-000000000046).');
        const r = new FieldReader(data, 0);
        const budget = new Budget();
        const warnings: string[] = [];
        const alerts: string[] = [];
        const { has, show } = readHeader(r, warnings);
        const wide = has('IsUnicode');
        const past = (end: number, what: string) => {
            if (end <= data.length) return false;
            warnings.push(`${what} runs past the end of the file: it has been cut short.`);
            return true;
        };

        // The target as shell items: its path, one step at a time.
        let steps: ShellItem[] = [];
        if (has('HasLinkTargetIDList') && !past(r.at + 2, 'The target’s ID list')) {
            const end = r.at + 2 + r.u16At(r.at);
            r.group(
                'Target as shell items',
                'LinkTargetIDList',
                () => {
                    r.u16('Size', 'IDListSize', { show: bytesLabel, note: 'How big the list after it is.' });
                    const stop = Math.min(end, data.length);
                    const cut = past(end, 'The target’s ID list');
                    const list = readShellItems(r, stop, { list: 'the target’s ID list', problems: cut ? [] : warnings, budget, depth: 0 });
                    steps = list.items;
                    if (!list.ended && !cut) warnings.push('The target’s ID list doesn’t end with its 0.');
                    r.bytes('Left over', undefined, stop - r.at, 'After the last item that fits.');
                    return pathOf(steps) || steps.at(-1)?.kind || '(no path)';
                },
                'The target’s path from the desktop, one step (a shell item) at a time: a folder of Windows’ own, a drive, each folder, then the target.'
            );
        }
        const idPath = pathOf(steps);

        // Where the target is: a drive and path, or a network share.
        let localPath = '';
        let network = '';
        if (has('HasLinkInfo') && !past(r.at + 4, 'The link info')) {
            const location = readLocation(data, r.at, past, warnings);
            ({ localPath, network } = location);
            r.push(location.field);
            r.at = Math.min(location.end, data.length);
        }

        // The strings, each a count of characters, then the characters.
        const strings: Record<string, string> = {};
        for (const [flag, name, term, note] of STRINGS) {
            if (!has(flag) || past(r.at + 2, `The ${name.toLowerCase()} string`)) continue;
            const count = r.u16At(r.at);
            const length = count * (wide ? 2 : 1);
            if (past(r.at + 2 + length, `The ${name.toLowerCase()} string`)) {
                r.bytes('Cut short', undefined, data.length - r.at, `The ${name.toLowerCase()}, which goes on past the end of the file.`);
                break;
            }
            // Some writers (GOG's installer, Wine) count a NUL at the end in the length: it's dropped.
            const bytes = data.subarray(r.at + 2, r.at + 2 + length);
            strings[name] = (wide ? wideText(bytes) : textOf(bytes)).replace(/\0+$/, '');
            r.group(
                name,
                term,
                () => {
                    r.u16('Characters', 'CountCharacters', { note: 'How many characters it has: no 0 ends it.' });
                    if (length)
                        r.push(field('Text', r.at, length, shownText(strings[name]), wide ? 'In UTF-16.' : 'In the character set of the computer that made it.', 'String', shownText(strings[name])));
                    r.at += length;
                    return shownText(strings[name]) || '(empty)';
                },
                note
            );
        }

        // Windows 95 and 98 end a shortcut after its strings: the block of 0 came later.
        const older = r.at === data.length;
        const extra = readExtra(r, past, warnings, budget);
        if (!extra.ended && !older) warnings.push('The extra data has no block of 0 to end it: the file has been cut short.');
        const appId = extra.properties.find((p) => p.name === 'App’s ID')?.value;

        // What it runs, and the tricks that hide it.
        const target = localPath || network || extra.environment || strings['Relative path'] || idPath;
        const args = strings.Arguments ?? '';
        const runner = RUNNERS.test(target.replace(/"/g, '')) || RUNNERS.test(extra.environment.replace(/"/g, ''));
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
                ['Target', target || steps.at(-1)?.kind || '(none given)'],
                ...(args ? ([['Arguments', shownText(args)]] as [string, string][]) : []),
                ...(strings['Working folder'] ? ([['In', strings['Working folder']]] as [string, string][]) : []),
                ...(strings.Description ? ([['Description', strings.Description]] as [string, string][]) : []),
                ['Window', SHOW[show] ?? 'normal'],
                ...(appId ? ([['App’s ID', appId]] as [string, string][]) : []),
                ...(extra.machine ? ([['Made on', extra.machine]] as [string, string][]) : []),
            ],
            fields: r.fields,
            preview: {
                kind: 'text',
                text: [
                    `Runs: ${target || steps.at(-1)?.kind || '(none given)'}${args ? ` ${args}` : ''}`,
                    ...(strings['Working folder'] ? [`In:   ${strings['Working folder']}`] : []),
                    ...(strings.Icon ? [`Icon: ${strings.Icon}`] : []),
                ].join('\n'),
            },
            // Past the end block is nothing a shortcut has; the usual checks look at it (a payload appended to a shortcut).
            end: r.at,
            warnings,
            alerts,
        };
    },
};

export default parser;
