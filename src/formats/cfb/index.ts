import { Bytes, bytesLabel, field, fileTime, guid, hex } from '../../core/bytes';
import { checkBytes } from '../../core/limits';
import type { Entry, Field, FormatParser, Preview } from '../../core/types';
import { readMsg, type MsgAttachment, type MsgFile, type MsgMessage, type MsgProperty, type StreamLayout } from './msg';
import { readPropertySets } from './properties';
import { sniffCfb } from './sniff';
import { readVbaProject, type VbaProject } from './vba';
import { readWordText, type WordText } from './word';

/**
 * Compound files (OLE structured storage, "compound documents"): a file system in a file, of storages (folders) and
 * streams (files). Word, Excel and PowerPoint's documents up to 2003 (.doc, .xls, .ppt), Windows Installer packages
 * (.msi), Outlook messages (.msg), Thumbs.db, and Tiberian Sun's and Red Alert 2's saved games are compound files.
 *
 * A 512-byte header (the signature D0 CF 11 E0 A1 B1 1A E1, version 3 or 4, the sector size, where the directory
 * starts, how many sectors the FAT takes and where its first 109 are), then sectors of 512 bytes (4,096 for version 4),
 * the header being sector -1. The FAT (file allocation table) gives each sector the next one of its chain, or the end
 * of it; the DIFAT lists the FAT's own sectors past the 109 the header has room for. The directory is a chain of
 * 128-byte entries: a name, a type (storage, stream, or the root), a red-black tree of siblings and each storage's
 * first child, a class ID, times, the first sector and the size. Streams under 4,096 bytes are kept in 64-byte mini
 * sectors inside one stream (the root's), chained by the mini FAT.
 *
 * Every chain is followed only as far as the file goes, and a sector claimed twice ends the chain that comes second:
 * a file can loop its chains, or point two streams at one place, to hide one.
 *
 * See [MS-CFB], "Compound File Binary File Format" (https://learn.microsoft.com/openspecs/windows_protocols/ms-cfb).
 */

const FREE = 0xffffffff;
const END = 0xfffffffe;
const FAT_SECTOR = 0xfffffffd;
const DIFAT_SECTOR = 0xfffffffc;
/** The highest number a sector can have: past it, the numbers mean the markers above. */
const LAST_SECTOR = 0xfffffffa;
const NO_STREAM = 0xffffffff;
const TYPES = ['unused', 'storage', 'stream', 'lock bytes', 'property', 'root'];
/** Stretches of sectors past this many aren't listed one by one. */
const MOST_FIELDS = 2000;
/** Directory entries past this many aren't broken into their parts. */
const MOST_DETAILED = 500;

interface DirEntry {
    index: number;
    /** Where it is in the file. */
    at: number;
    name: string;
    type: number;
    left: number;
    right: number;
    child: number;
    clsid: string;
    start: number;
    size: number;
    path: string;
    reached: boolean;
}

/** Control characters at the start of a name (\x01CompObj, \x05SummaryInformation) as 7-Zip shows them: [1]CompObj. */
const shown = (name: string) => Array.from(name, (c) => (c < ' ' ? `[${c.charCodeAt(0)}]` : c)).join('');

const guidText = guid;
const NO_CLASS = '{00000000-0000-0000-0000-000000000000}';
/** Class IDs some programs give the root, saying what the file is. */
const CLASSES: Record<string, string> = {
    '{000C1084-0000-0000-C000-000000000046}': 'Windows Installer package (MSI)',
    '{000C1086-0000-0000-C000-000000000046}': 'Windows Installer patch (MSP)',
    '{000C1082-0000-0000-C000-000000000046}': 'Windows Installer transform (MST)',
    '{00020906-0000-0000-C000-000000000046}': 'Word document',
    '{00020820-0000-0000-C000-000000000046}': 'Excel workbook',
    '{64818D10-4F9B-11CF-86EA-00AA00B929E8}': 'PowerPoint presentation',
};

const parser: FormatParser = {
    parse(data, context) {
        if (!sniffCfb(data)) throw new Error('This isn’t a compound file: it doesn’t start with D0 CF 11 E0 A1 B1 1A E1 and a header for version 3 or 4, with 512- or 4,096-byte sectors.');
        const b = new Bytes(data);
        const warnings: string[] = [];
        const minor = b.u16(24);
        const major = b.u16(26);
        const shift = b.u16(30);
        const ss = 1 << shift;
        const miniShift = b.u16(32);
        const dirSectors = b.u32(40);
        const fatCount = b.u32(44);
        const dirStart = b.u32(48);
        const cutoffSaid = b.u32(56);
        const miniFatStart = b.u32(60);
        const miniFatCount = b.u32(64);
        const difatStart = b.u32(68);
        const difatCount = b.u32(72);
        const clsid = guidText(data, 8);
        if (shift !== (major === 3 ? 9 : 12))
            warnings.push(`It’s version ${major}, whose sectors are ${major === 3 ? 512 : '4,096'} bytes, but it says its sectors are ${ss.toLocaleString('en-US')}.`);
        if (clsid !== NO_CLASS) warnings.push(`Its header has a class ID (${clsid}) where a compound file has zeros.`);
        if (miniShift !== 6) warnings.push(`It says its mini sectors are ${2 ** Math.min(miniShift, 31)} bytes; they’re always 64, and are read so here.`);
        if (data.subarray(34, 40).some((v) => v)) warnings.push('The 6 reserved bytes of its header aren’t zeros.');
        if (major === 3 && dirSectors) warnings.push(`It says its directory takes ${dirSectors.toLocaleString('en-US')} sectors, but version 3 leaves that 0.`);
        if (cutoffSaid !== 4096) warnings.push(`It says streams under ${cutoffSaid.toLocaleString('en-US')} bytes are kept in mini sectors; it’s always 4,096, and is read so here.`);
        if (major === 4 && data.subarray(512, Math.min(data.length, 4096)).some((v) => v)) warnings.push('The rest of its 4,096-byte header, after the first 512 bytes, isn’t zeros.');
        const cutoff = 4096;
        const MINI = 64;

        // The sectors in the file, counting one cut short at the end.
        const total = data.length > ss ? Math.ceil((data.length - ss) / ss) : 0;
        const at = (s: number) => (s + 1) * ss;
        /** What each sector is, by number: an index into `owners`, or -1. */
        const owner = new Int32Array(total).fill(-1);
        const owners: string[] = [];
        const ownerOf = (label: string) => {
            const i = owners.indexOf(label);
            return i >= 0 ? i : owners.push(label) - 1;
        };
        let cut = 0;
        /** A sector's bytes, or as many as the file has; `need` is how many of them have to be there. */
        const sector = (s: number, need = ss) => {
            if (at(s) + need > data.length) cut++;
            return data.subarray(at(s), Math.min(data.length, at(s) + ss));
        };
        const claimed = (s: number, label: string): string | null => {
            if (owner[s] >= 0) return owners[owner[s]];
            owner[s] = ownerOf(label);
            return null;
        };

        // The FAT's sectors: the first 109 in the header, the rest in the DIFAT's chain.
        const fatSectors: number[] = [];
        for (let i = 0; i < 109; i++) {
            const s = b.u32(76 + i * 4);
            if (s === FREE) continue;
            fatSectors.push(s);
        }
        const difatSectors: number[] = [];
        for (let s = difatStart, i = 0; s <= LAST_SECTOR && i < difatCount; i++) {
            if (s >= total) {
                warnings.push(`Its DIFAT goes on to sector ${s.toLocaleString('en-US')}, past the end of the file.`);
                break;
            }
            const twice = claimed(s, 'DIFAT');
            if (twice) {
                warnings.push(`Its DIFAT runs into sector ${s.toLocaleString('en-US')}, which is ${twice === 'DIFAT' ? 'already in it: it loops' : `part of ${twice}`}.`);
                break;
            }
            difatSectors.push(s);
            const d = new Bytes(sector(s));
            for (let j = 0; j < ss / 4 - 1; j++) {
                const f = d.u32(j * 4);
                if (f !== FREE) fatSectors.push(f);
            }
            s = d.u32(ss - 4);
        }
        if (difatSectors.length !== difatCount)
            warnings.push(`Its header says its DIFAT takes ${difatCount.toLocaleString('en-US')} sectors, but ${difatSectors.length.toLocaleString('en-US')} were found.`);
        const fatHere: number[] = [];
        for (const s of fatSectors) {
            if (s > LAST_SECTOR || s >= total) {
                warnings.push(`Its FAT is said to have a sector at ${s > LAST_SECTOR ? `0x${hex(s)}, which isn’t a sector` : `${s.toLocaleString('en-US')}, past the end of the file`}.`);
                continue;
            }
            const twice = claimed(s, 'FAT');
            if (twice) {
                warnings.push(`Sector ${s.toLocaleString('en-US')} is listed as part of the FAT, but it’s ${twice === 'FAT' ? 'listed twice' : `part of ${twice}`}.`);
                continue;
            }
            fatHere.push(s);
        }
        if (fatSectors.length !== fatCount) warnings.push(`Its header says its FAT takes ${fatCount.toLocaleString('en-US')} sectors, but it lists ${fatSectors.length.toLocaleString('en-US')}.`);
        const fat = new Uint32Array(fatHere.length * (ss / 4)).fill(FREE);
        fatHere.forEach((s, i) => {
            const d = new Bytes(sector(s));
            for (let j = 0; j < ss / 4 && j * 4 + 4 <= d.length; j++) fat[i * (ss / 4) + j] = d.u32(j * 4);
        });
        const unmarked = [...fatHere.filter((s) => s < fat.length && fat[s] !== FAT_SECTOR), ...difatSectors.filter((s) => s < fat.length && fat[s] !== DIFAT_SECTOR)];
        if (unmarked.length) warnings.push(`${unmarked.length.toLocaleString('en-US')} of the FAT’s and DIFAT’s own sectors aren’t marked as theirs in the FAT.`);

        /** A chain of sectors from `start`, for `label`: as far as it goes inside the file and doesn't run into another. */
        const follow = (start: number, label: string, table: Uint32Array, owned: Int32Array, small: boolean): number[] => {
            const chain: number[] = [];
            const what = small ? 'mini sector' : 'sector';
            let s = start;
            while (s <= LAST_SECTOR) {
                if (s >= owned.length || s >= table.length) {
                    warnings.push(`${label} goes on to ${what} ${s.toLocaleString('en-US')}, past the end of ${small ? 'the mini stream' : 'the file'}: what’s past it is lost.`);
                    return chain;
                }
                if (owned[s] >= 0) {
                    const other = owners[owned[s]];
                    warnings.push(`${label} runs into ${what} ${s.toLocaleString('en-US')}, which is ${other === label ? 'already part of it: its chain loops' : `part of ${other}`}.`);
                    return chain;
                }
                owned[s] = ownerOf(label);
                chain.push(s);
                s = table[s];
            }
            if (s !== END) warnings.push(`${label}’s chain ends with 0x${hex(s)}, not the end-of-chain mark.`);
            return chain;
        };

        // The directory.
        const dirChain = follow(dirStart, 'The directory', fat, owner, false);
        const dirBytes = dirChain.length * (ss / 128);
        const entries: DirEntry[] = [];
        for (let i = 0; i < dirBytes; i++) {
            const s = dirChain[Math.floor((i * 128) / ss)];
            const e = at(s) + ((i * 128) % ss);
            if (e + 128 > data.length) break;
            const nameLength = b.u16(e + 64);
            const type = data[e + 66];
            const name = new TextDecoder('utf-16le').decode(data.subarray(e, e + Math.min(64, nameLength))).replace(/\0.*$/s, '');
            entries.push({
                index: i,
                at: e,
                name,
                type,
                left: b.u32(e + 68),
                right: b.u32(e + 72),
                child: b.u32(e + 76),
                clsid: guidText(data, e + 80),
                start: b.u32(e + 116),
                // Version 3 has only the low 32 bits of the size: Windows' own code once wrote anything in the high ones.
                size: major === 3 ? b.u32(e + 120) : b.u32(e + 120) + b.u32(e + 124) * 2 ** 32,
                path: shown(name),
                reached: false,
            });
            if (type > 5 || type === 3 || type === 4) warnings.push(`Directory entry ${i} is of type ${type}, which isn’t a storage, a stream or the root.`);
            else if (type && (nameLength > 64 || nameLength % 2 || !nameLength))
                warnings.push(`Directory entry ${i} (“${shown(name)}”) says its name is ${nameLength} bytes, which isn’t an even number from 2 to 64.`);
        }
        const root = entries[0];
        if (!root || root.type !== 5) throw new Error('This isn’t a compound file that can be read: its directory doesn’t start with the root.');

        // The tree, from the root: each storage's children, and their siblings to the left and right.
        const visit = (index: number, parent: string, depth: number) => {
            const stack = [index];
            while (stack.length) {
                const i = stack.pop()!;
                if (i === NO_STREAM) continue;
                const e = entries[i];
                if (!e || !e.type) {
                    warnings.push(`The directory’s tree points to entry ${i.toLocaleString('en-US')}, which ${e ? 'is unused' : 'isn’t there'}.`);
                    continue;
                }
                if (e.reached || e === root) {
                    warnings.push(`The directory’s tree reaches entry ${i.toLocaleString('en-US')} (“${shown(e.name)}”) twice: it loops.`);
                    continue;
                }
                e.reached = true;
                e.path = parent ? `${parent}/${shown(e.name)}` : shown(e.name);
                stack.push(e.right, e.left);
                if (e.type === 1) {
                    if (depth > 32) warnings.push(`The storages go more than 32 deep, at “${e.path}”: what’s inside it isn’t listed.`);
                    else visit(e.child, e.path, depth + 1);
                } else if (e.child !== NO_STREAM) warnings.push(`The stream “${e.path}” says it has a child; only storages do.`);
            }
        };
        visit(root.child, '', 0);
        const unreached = entries.filter((e) => e.type && e !== root && !e.reached);
        if (unreached.length)
            warnings.push(
                `${unreached.length.toLocaleString('en-US')} of its directory’s entries aren’t in its tree, so Windows doesn’t show them: ${unreached
                    .slice(0, 5)
                    .map((e) => `“${shown(e.name)}”`)
                    .join(', ')}${unreached.length > 5 ? '…' : ''}. They’re listed under Contents.`
            );

        // The mini stream (the root's data) and the mini FAT.
        const miniStreamChain = follow(root.start, 'The mini stream', fat, owner, false);
        const miniStream = new Uint8Array(Math.min(root.size, miniStreamChain.length * ss));
        miniStreamChain.forEach((s, i) => {
            const want = Math.min(ss, miniStream.length - i * ss);
            if (want > 0) miniStream.set(sector(s, want).subarray(0, want), i * ss);
        });
        if (root.size > miniStreamChain.length * ss) warnings.push(`The mini stream says it’s ${bytesLabel(root.size)}, but its sectors hold ${bytesLabel(miniStreamChain.length * ss)}.`);
        const miniFatChain = follow(miniFatStart, 'The mini FAT', fat, owner, false);
        if (miniFatChain.length !== miniFatCount)
            warnings.push(`Its header says its mini FAT takes ${miniFatCount.toLocaleString('en-US')} sectors, but its chain has ${miniFatChain.length.toLocaleString('en-US')}.`);
        const miniFat = new Uint32Array(miniFatChain.length * (ss / 4)).fill(FREE);
        miniFatChain.forEach((s, i) => {
            const d = new Bytes(sector(s));
            for (let j = 0; j < ss / 4 && j * 4 + 4 <= d.length; j++) miniFat[i * (ss / 4) + j] = d.u32(j * 4);
        });
        const miniOwner = new Int32Array(Math.floor(miniStream.length / MINI)).fill(-1);

        // Each stream's bytes.
        const streams = new Map<DirEntry, { data: Uint8Array; offset: number }>();
        /** Where each stream's bytes are in the file, in order: for placing what's in it. */
        const pieces = new Map<DirEntry, Piece[]>();
        for (const e of entries) {
            if (e.type !== 2) continue;
            const label = `“${e.path}”`;
            const small = e.size < cutoff;
            const unit = small ? MINI : ss;
            const chain = e.size ? follow(e.start, label, small ? miniFat : fat, small ? miniOwner : owner, small) : [];
            const room = chain.length * unit;
            if (room < e.size) warnings.push(`${label} says it’s ${bytesLabel(e.size)}, but its ${small ? 'mini sectors' : 'sectors'} hold ${bytesLabel(room)}: the rest is lost.`);
            else if (room - e.size >= unit)
                warnings.push(`${label} has ${Math.floor((room - e.size) / unit).toLocaleString('en-US')} more ${small ? 'mini sectors' : 'sectors'} than its ${bytesLabel(e.size)} take.`);
            const out = new Uint8Array(checkBytes(Math.min(e.size, room), `The stream ${label}`));
            chain.forEach((s, i) => {
                const want = Math.min(unit, out.length - i * unit);
                if (want <= 0) return;
                const from = small ? miniStream.subarray(s * MINI, s * MINI + want) : sector(s, want).subarray(0, want);
                out.set(from, i * unit);
            });
            const first = chain[0];
            const offset = first === undefined ? 0 : small ? miniOffset(first * MINI) : at(first);
            streams.set(e, { data: out, offset });
            const list: Piece[] = [];
            chain.forEach((s, i) => {
                const length = Math.min(unit, out.length - i * unit);
                if (length <= 0) return;
                const fileAt = small ? miniOffset(s * MINI) : at(s);
                const last = list[list.length - 1];
                if (last && last.fileAt + last.length === fileAt && last.streamAt + last.length === i * unit) last.length += length;
                else list.push({ streamAt: i * unit, fileAt, length });
            });
            pieces.set(e, list);
        }
        /** Where a place in the mini stream is in the file. */
        function miniOffset(p: number) {
            const s = miniStreamChain[Math.floor(p / ss)];
            return s === undefined ? 0 : at(s) + (p % ss);
        }
        // A file cut short partway through its last sector is fine if nothing in it is lost: Tiberian Sun's and Red
        // Alert 2's saved games end right after their last stream's last byte, short of a whole sector.
        if (cut) warnings.push('The file ends partway through a sector that has to be there whole: what’s in it is lost.');

        // What each sector is, in stretches.
        let lastUsed = -1;
        for (let s = 0; s < Math.min(total, fat.length); s++) if (fat[s] !== FREE || owner[s] >= 0) lastUsed = s;
        for (let s = fat.length; s < total; s++) if (owner[s] >= 0) lastUsed = s;
        const end = Math.min(data.length, at(lastUsed + 1));
        let stray = 0;
        const runs: { label: string; from: number; to: number }[] = [];
        for (let s = 0; s <= lastUsed; s++) {
            let label = owner[s] >= 0 ? owners[owner[s]] : s < fat.length && fat[s] !== FREE ? 'Not used' : 'Free';
            if (label === 'Not used') stray++;
            if (label.startsWith('“')) label = `Stream ${label}`;
            const last = runs[runs.length - 1];
            if (last && last.label === label && last.to === s - 1) last.to = s;
            else runs.push({ label, from: s, to: s });
        }
        if (stray)
            warnings.push(
                `${stray.toLocaleString('en-US')} sector${stray === 1 ? ' is' : 's are'} marked in use in the FAT, but ${stray === 1 ? 'isn’t' : 'aren’t'} part of anything its directory lists.`
            );

        // What the file holds.
        const byPath = new Map([...streams].map(([e, s]) => [e.path, s.data]));
        const list: Entry[] = [];
        for (const [e, s] of streams) {
            const label = e.reached ? e.path : `(not in the tree) ${shown(e.name)}`;
            const properties = e.name === '\x05SummaryInformation' || e.name === '\x05DocumentSummaryInformation';
            list.push({ name: label, label, offset: s.offset, size: s.data.length, data: s.data, ...(properties ? { format: 'ole-properties' } : {}) });
        }
        /** What the streams hold, made readable (macros' source, a message's attachments and body): listed first. */
        const readable: Entry[] = [];

        const summary: [string, string][] = [];
        const info: Record<string, string> = {};
        for (const name of ['[5]SummaryInformation', '[5]DocumentSummaryInformation']) {
            const stream = byPath.get(name);
            if (!stream) continue;
            try {
                const sets = readPropertySets(stream);
                for (const p of sets.properties) if (p.value && !(p.name in info)) info[p.name] = p.value;
                for (const w of sets.problems) warnings.push(`In ${name}: ${w}`);
            } catch (e) {
                warnings.push(`${name} can’t be read: ${e instanceof Error ? e.message : e}`);
            }
        }
        for (const key of ['Title', 'Subject', 'Author', 'Last saved by', 'Company', 'Created', 'Last saved', 'Program', 'Template', 'Security']) if (info[key]) summary.push([key, info[key]]);

        const ext = context.name?.includes('.') ? context.name.split('.').pop()!.toLowerCase() : '';
        const wordStream = byPath.get('WordDocument');
        let word: WordText | null = null;
        if (wordStream) {
            word = readWordText(wordStream, (n) => byPath.get(n) ?? null);
            if (word) {
                warnings.push(...word.problems);
                const c = word.counts;
                const parts = [
                    [c.footnotes, 'in footnotes'],
                    [c.headers, 'in headers and footers'],
                    [c.comments, 'in comments'],
                    [c.endnotes, 'in endnotes'],
                    [c.textBoxes, 'in text boxes'],
                ].filter(([n]) => n) as [number, string][];
                summary.unshift(['Word', `${word.version}${word.template ? ', a template' : ''}`]);
                summary.push(['Characters', [`${c.text.toLocaleString('en-US')} in the text`, ...parts.map(([n, w]) => `${n.toLocaleString('en-US')} ${w}`)].join(', ')]);
                if (word.text === null) summary.push(['Text', `not shown: ${word.why}`]);
                // Word 6.0's macro viruses (Concept, 1995, the first) save the documents they infect as templates, which can hold macros, under the document's own name.
                if (word.template && ext === 'doc') warnings.push('It’s a template, named .doc: Word 6.0’s and 95’s macro viruses save the documents they infect that way, to carry their macros.');
            }
        }
        if (ext === 'wri' && wordStream) summary.push(['Named', '.wri, as Windows Write’s documents are, but it’s a Word document']);

        // VBA projects: a VBA storage with a dir stream in it.
        const projects: VbaProject[] = [];
        for (const e of entries) {
            if (e.type !== 1 || !e.reached || e.name !== 'VBA' || !byPath.has(`${e.path}/dir`)) continue;
            const project = readVbaProject(e.path, (p) => byPath.get(p) ?? null);
            projects.push(project);
            warnings.push(...project.problems);
            const dirEntry = list.find((l) => l.label === `${e.path}/dir`);
            if (dirEntry) dirEntry.format = 'vba-dir';
            for (const source of project.sources) {
                if (!source.bytes) continue;
                const label = `${source.path}.${source.module.kind === 'procedural' ? 'bas' : 'cls'}`;
                const from = list.find((l) => l.label === source.path);
                readable.push({ name: label, label, offset: from?.offset ?? 0, size: source.bytes.length, data: source.bytes, format: 'text' });
            }
            if (project.hidden.length)
                warnings.push(
                    `The macro project in “${e.path}” has modules the VBA editor doesn’t list, because its PROJECT stream leaves them out: ${project.hidden.map((n) => `“${n}”`).join(', ')}. Office still runs them: it’s a way to hide macros from someone looking in the editor.`
                );
        }
        const withCode = projects.flatMap((p) => p.sources.filter((s) => s.code));
        const modules = projects.reduce((n, p) => n + p.dir.modules.length, 0);
        if (projects.length) {
            const names = withCode.map((s) => s.module.name);
            summary.push([
                'Macros',
                withCode.length
                    ? `${names.join(', ')} hold${names.length === 1 ? 's' : ''} code${modules > names.length ? `; ${(modules - names.length).toLocaleString('en-US')} other module${modules - names.length === 1 ? ' holds' : 's hold'} none` : ''}`
                    : `none: ${modules.toLocaleString('en-US')} module${modules === 1 ? '' : 's'}, holding only what Office writes in every module (their compiled code isn’t read here)`,
            ]);
        }
        if (withCode.length)
            warnings.push(
                `It has macros: ${withCode.map((s) => `“${s.module.name}”`).join(', ')} hold${withCode.length === 1 ? 's' : ''} code, which the program that opens it may run, if it’s allowed to. The source is shown under Preview, and under Contents as .bas and .cls files.`
            );
        // Other macros (Word 6.0's and 95's WordBasic, and VBA projects that can't be read): only that they're there.
        const macros = entries.filter(
            (e) => e.type === 1 && /^(Macros|_VBA_PROJECT_CUR|_VBA_PROJECT|VBA)$/.test(e.name) && !projects.some((p) => p.path === e.path || p.path.startsWith(`${e.path}/`))
        );
        if (macros.length) warnings.push(`It holds macros (in ${macros.map((e) => `“${e.path}”`).join(', ')}): the program that opens it may run them, if it’s allowed to.`);
        const objects = entries.filter((e) => e.type === 1 && e.name === 'ObjectPool');
        const embedded = objects.reduce((n, o) => n + entries.filter((e) => e.type === 1 && e.reached && e.path.startsWith(`${o.path}/`) && !e.path.slice(o.path.length + 1).includes('/')).length, 0);
        if (embedded) summary.push(['Embedded objects', embedded.toLocaleString('en-US')]);

        // An Outlook message: a property list at the root, and the properties' streams.
        let msg: MsgFile | null = null;
        if (byPath.has('__properties_version1.0') && [...byPath.keys()].some((p) => p.startsWith('__substg1.0_'))) {
            msg = readMsg((p) => byPath.get(p) ?? null, [...byPath.keys()]);
            warnings.push(...msg.problems);
            const m = msg.message;
            const text = (id: number, props = m.properties) => props.find((p) => p.id === id && p.text !== undefined)?.text?.trim() || '';
            const value = (id: number) => m.properties.find((p) => p.id === id)?.value ?? '';
            const from = [text(0x0c1a), text(0x5d01) || text(0x0c1f)].filter(Boolean);
            const sender = from.length === 2 && from[0] !== from[1] ? `${from[0]} <${from[1]}>` : from[0];
            for (const [key, v] of [
                ['Subject', text(0x0037)],
                ['From', sender],
                ['To', text(0x0e04)],
                ['Cc', text(0x0e03)],
                ['Sent', value(0x0039)],
                ['Delivered', value(0x0e06)],
            ] as [string, string][])
                if (v) summary.push([key, v]);
            const all = attachmentsIn(m);
            if (all.length) summary.push(['Attachments', all.map((a) => `${a.fileName}${a.data ? ` (${bytesLabel(a.data.length)})` : ''}`).join(', ')]);
            for (const a of all) {
                if (!a.data) continue;
                const label = `${a.label}: ${a.fileName}`;
                const at = list.find((l) => l.label === a.stream);
                readable.push({ name: a.fileName, label, offset: at?.offset ?? 0, size: a.data.length, data: a.data });
            }
            const bodies = [m, ...all.flatMap((a) => (a.message ? [a.message] : []))];
            for (const [i, b] of bodies.entries()) {
                if (!b.rtf) continue;
                const label = i ? `${all.find((a) => a.message === b)!.label}: body.rtf` : 'body.rtf';
                const at = list.find((l) => l.label === `${b.path ? `${b.path}/` : ''}__substg1.0_10090102`);
                readable.push({ name: 'body.rtf', label, offset: at?.offset ?? 0, size: b.rtf.length, data: b.rtf, format: 'rtf' });
            }
        }

        const listedFat = fatSectors.slice(0, 109);
        const headerFields: Field[] = [
            field(
                'Signature',
                0,
                8,
                'D0 CF 11 E0 A1 B1 1A E1',
                'Eight bytes every compound file starts with. (Read as hex, they spell DOCFILE, roughly: D0CF11E0.)',
                'Header Signature',
                'D0 CF 11 E0 A1 B1 1A E1'
            ),
            field(
                'Class ID',
                8,
                16,
                clsid === NO_CLASS ? 'None (zeros)' : clsid,
                'Reserved: always zeros. (The class that says what a file is goes in the root’s directory entry.)',
                'Header CLSID',
                clsid
            ),
            field('Minor version', 24, 2, minor, 'The format’s minor version. Windows writes 0x003E (62) for both versions; readers don’t check it.', 'Minor Version', `0x${hex(minor, 4)}`),
            field('Version', 26, 2, major, 'The format’s version: 3 has 512-byte sectors, and 4 has 4,096-byte ones (for files over 2 GB).', 'Major Version', `0x${hex(major, 4)}`),
            field('Byte order', 28, 2, 'Little-endian', 'Always FE FF: the numbers in the file are little-endian.', 'Byte Order', '0xFFFE'),
            field('Sector size', 30, 2, bytesLabel(ss), 'How big a sector is, as a power of 2: 9 means 512 bytes (version 3), 12 means 4,096 (version 4).', 'Sector Shift', shift),
            field('Mini sector size', 32, 2, bytesLabel(2 ** Math.min(miniShift, 31)), 'How big a mini sector is, as a power of 2: always 6, for 64 bytes.', 'Mini Sector Shift', miniShift),
            field('Reserved', 34, 6, bytesLabel(6), 'Always zeros.', 'Reserved'),
            field('Directory sectors', 40, 4, dirSectors, 'How many sectors the directory takes. Version 3 doesn’t say: it’s always 0 there.', 'Number of Directory Sectors', dirSectors),
            field('FAT sectors', 44, 4, fatCount, 'How many sectors the FAT (the table of which sector follows which) takes.', 'Number of FAT Sectors', fatCount),
            field('Directory starts', 48, 4, sectorName(dirStart), 'The directory’s first sector; the FAT gives the rest of its chain.', 'First Directory Sector Location', dirStart),
            field('Transaction number', 52, 4, b.u32(52), 'For saving with transactions, which hardly anything does: usually 0.', 'Transaction Signature Number', b.u32(52)),
            field(
                'Mini stream cutoff',
                56,
                4,
                bytesLabel(cutoffSaid),
                'Streams smaller than this are kept in 64-byte mini sectors, inside the mini stream, so a small stream doesn’t take a whole sector. Always 4,096.',
                'Mini Stream Cutoff Size',
                cutoffSaid
            ),
            field('Mini FAT starts', 60, 4, sectorName(miniFatStart), 'The first sector of the mini FAT, which says which mini sector follows which.', 'First Mini FAT Sector Location', miniFatStart),
            field('Mini FAT sectors', 64, 4, miniFatCount, 'How many sectors the mini FAT takes.', 'Number of Mini FAT Sectors', miniFatCount),
            field(
                'DIFAT starts',
                68,
                4,
                sectorName(difatStart),
                'The first sector of the DIFAT, which lists the FAT’s own sectors past the 109 this header has room for.',
                'First DIFAT Sector Location',
                difatStart
            ),
            field('DIFAT sectors', 72, 4, difatCount, 'How many sectors the DIFAT takes: 0 unless the FAT has more than 109 sectors (a file over about 7 MB).', 'Number of DIFAT Sectors', difatCount),
            {
                ...field(
                    'FAT’s sectors',
                    76,
                    436,
                    listedFat.length ? listedFat.map((v) => v.toLocaleString('en-US')).join(', ') : 'None',
                    'Where the FAT’s first 109 sectors are, by sector number; unused places hold 0xFFFFFFFF.',
                    'DIFAT'
                ),
                children: (() => {
                    const out: Field[] = [];
                    let i = 0;
                    for (; i < 109 && b.u32(76 + i * 4) !== FREE; i++)
                        out.push(field(`FAT sector ${i + 1}`, 76 + i * 4, 4, sectorName(b.u32(76 + i * 4)), undefined, `DIFAT[${i}]`, b.u32(76 + i * 4)));
                    if (i < 109) out.push(field('Unused', 76 + i * 4, (109 - i) * 4, `${109 - i} places`, 'Places for more FAT sectors, holding 0xFFFFFFFF (free).'));
                    return out;
                })(),
            },
            ...(ss > 512 && data.length > 512
                ? [
                      field(
                          'Rest of the header',
                          512,
                          Math.min(ss, data.length) - 512,
                          bytesLabel(Math.min(ss, data.length) - 512),
                          'Version 4’s header fills a whole 4,096-byte sector; past the first 512 bytes, it’s zeros.'
                      ),
                  ]
                : []),
        ];
        const fields: Field[] = [
            {
                name: 'Header',
                offset: 0,
                length: Math.min(ss, data.length),
                value: `version ${major}`,
                note: 'Says how the file is laid out: its sector size, and where the directory and the tables of sectors start.',
                children: headerFields,
            },
        ];
        const detailed = entries.length <= MOST_DETAILED;
        const layouts = msg?.layouts ?? new Map<string, StreamLayout>();
        const entryByLabel = new Map([...streams.keys()].map((e) => [`“${e.path}”`, e]));
        /** A stream's piece as a field: what the stream is, and the parts of it in this piece. */
        const streamPiece = (e: DirEntry, from: number, to: number, where: string): Field => {
            const layout = layouts.get(e.path);
            const mine = (pieces.get(e) ?? []).flatMap((p) => {
                const a = Math.max(from, p.fileAt);
                const z = Math.min(to, p.fileAt + p.length);
                return a < z ? [{ streamAt: p.streamAt + a - p.fileAt, fileAt: a, length: z - a }] : [];
            });
            const whole = mine.length === (pieces.get(e)?.length ?? 0) && mine.every((m, i) => m.length === pieces.get(e)![i].length);
            const children = layout ? place(layout.fields, mine) : [];
            // The rest of the stream's last sector, past its end.
            const used = mine.reduce((sum, m) => sum + m.length, 0);
            const tail = mine.length ? mine[mine.length - 1].fileAt + mine[mine.length - 1].length : from;
            if (layout && used < to - from && tail < to)
                children.push(
                    field(
                        'Slack',
                        tail,
                        to - tail,
                        bytesLabel(to - tail),
                        'The rest of the stream’s last sector, after its end: not part of anything, and often zeros, though old data can be left here.'
                    )
                );
            return {
                name: `${layout?.name ?? `Stream “${e.path}”`}${whole ? '' : ' (part)'}`,
                offset: from,
                length: to - from,
                value: layout?.value ?? where,
                note: layout ? `${layout.note ? `${layout.note} ` : ''}It’s in ${where}.` : `It’s in ${where}.`,
                term: shown(e.name),
                children: children.length ? children : undefined,
            };
        };
        // The mini sectors in the file, in stretches of one stream's (or free) next to each other.
        const miniRuns: { owner: number; from: number; to: number; first: number; last: number }[] = [];
        for (let m = 0; m < miniOwner.length; m++) {
            const fileAt = miniOffset(m * MINI);
            const last = miniRuns[miniRuns.length - 1];
            if (last && last.owner === miniOwner[m] && last.to === fileAt) {
                last.to += MINI;
                last.last = m;
            } else miniRuns.push({ owner: miniOwner[m], from: fileAt, to: fileAt + MINI, first: m, last: m });
        }
        const miniWords = (r: { first: number; last: number }) =>
            r.first === r.last ? `mini sector ${r.first.toLocaleString('en-US')}` : `mini sectors ${r.first.toLocaleString('en-US')} to ${r.last.toLocaleString('en-US')}`;
        for (const [i, r] of runs.entries()) {
            if (i === MOST_FIELDS - 1) {
                const rest = runs.slice(i);
                const from = at(rest[0].from);
                fields.push(
                    field(
                        'The rest',
                        from,
                        end - from,
                        `sectors ${rest[0].from.toLocaleString('en-US')} to ${lastUsed.toLocaleString('en-US')}`,
                        `In ${rest.length.toLocaleString('en-US')} stretches, too many to list.`
                    )
                );
                break;
            }
            const from = at(r.from);
            const to = Math.min(end, at(r.to + 1));
            const sectors = r.from === r.to ? `sector ${r.from.toLocaleString('en-US')}` : `sectors ${r.from.toLocaleString('en-US')} to ${r.to.toLocaleString('en-US')}`;
            const f: Field = { name: r.label, offset: from, length: to - from, value: sectors };
            const stream = r.label.startsWith('Stream “') ? entryByLabel.get(r.label.slice(7)) : undefined;
            if (stream) Object.assign(f, streamPiece(stream, from, to, sectors));
            if (r.label === 'The directory') {
                f.note = 'The list of every storage and stream, 128 bytes each: its name, type, where its siblings and children are in the list, and where its data starts and how big it is.';
                if (detailed) f.children = entries.filter((e) => e.at >= from && e.at < to).map((e) => dirField(data, e));
            }
            if (r.label === 'FAT')
                f.note =
                    'The file allocation table: for each sector, the number of the one that follows it in its chain, or a mark (0xFFFFFFFE ends a chain, 0xFFFFFFFF is free, 0xFFFFFFFD is the FAT’s own).';
            if (r.label === 'DIFAT') f.note = 'More of the list of the FAT’s sectors, past the 109 the header holds; the last 4 bytes of each say where the next DIFAT sector is.';
            if (r.label === 'The mini FAT') f.note = 'The mini FAT: for each 64-byte mini sector, the number of the one that follows it, or a mark, as the FAT does for sectors.';
            if (r.label === 'Free') f.note = 'Not in use: the FAT marks them free.';
            if (r.label === 'Not used') f.note = 'The FAT marks them in use, but nothing the directory lists is in them.';
            if (r.label === 'The mini stream') {
                f.note = 'Where the streams under 4,096 bytes are, in 64-byte mini sectors: the root’s own data. The mini FAT chains them.';
                const inside = miniRuns.filter((m) => m.from < to && m.to > from).slice(0, MOST_FIELDS);
                f.children = inside.map((m) => {
                    const a = Math.max(from, m.from);
                    const z = Math.min(to, m.to);
                    const e = m.owner >= 0 ? entryByLabel.get(owners[m.owner]) : undefined;
                    return e
                        ? streamPiece(e, a, z, miniWords(m))
                        : field('Free', a, z - a, miniWords(m), 'Mini sectors not in use: the mini FAT marks them free, or nothing in the directory has them.');
                });
                const last = f.children.reduce((v, c) => Math.max(v, c.offset + c.length), from);
                if (inside.length < MOST_FIELDS && last < to)
                    f.children.push(field('Past the mini stream', last, to - last, bytesLabel(to - last), 'The rest of the mini stream’s last sector, past the size the root gives it: not in use.'));
            }
            fields.push(f);
        }

        const counted = [...streams.keys()];
        summary.push(['Streams', `${counted.length.toLocaleString('en-US')}, ${bytesLabel(counted.reduce((n, e) => n + streams.get(e)!.data.length, 0))}`]);
        summary.push(['Layout', `version ${major}, ${ss.toLocaleString('en-US')}-byte sectors`]);

        const save = byPath.has('Scenario Description') && byPath.has('CONTENTS');
        const title = word
            ? `Word ${word.template ? 'template' : 'document'} (${word.version})`
            : save
              ? 'Saved game (Tiberian Sun, Red Alert 2)'
              : (CLASSES[root.clsid] ??
                (byPath.has('Workbook') || byPath.has('Book')
                    ? 'Excel workbook'
                    : byPath.has('PowerPoint Document')
                      ? 'PowerPoint presentation'
                      : msg
                        ? messageTitle(msg.message.properties.find((p) => p.id === 0x001a)?.text ?? '')
                        : projects.some((p) => p.path === 'VBA')
                          ? 'Macro project (VBA)'
                          : 'Compound file (OLE)'));

        const table: Preview = {
            kind: 'table',
            columns: [
                { key: 'name', label: 'Stream' },
                { key: 'size', label: 'Size', numeric: true },
            ],
            groups: ['Streams'],
            rows: list.map((e) => ({ group: 'Streams', cells: { name: e.label, size: e.size.toLocaleString('en-US') } })),
        };
        const items: { title: string; preview: Preview }[] = [];
        if (word && word.text !== null) items.push({ title: 'Text', preview: { kind: 'text', text: word.text } });
        if (msg) items.push(...messagePreviews(msg.message));
        for (const s of withCode) items.push({ title: `Macros: ${s.module.name}`, preview: { kind: 'text', text: s.text.replace(/\r\n?/g, '\n') } });
        items.push({ title: 'Streams', preview: table });
        const preview: Preview = items.length > 1 ? { kind: 'stack', items } : table;
        return { title, summary, fields, preview, entries: [...readable, ...list], end, warnings };
    },
};

/** A message's attachments, and those of the messages attached to it. */
function attachmentsIn(m: MsgMessage): MsgAttachment[] {
    return m.attachments.flatMap((a) => [a, ...(a.message ? attachmentsIn(a.message) : [])]);
}

/** What kind of Outlook item a message class (IPM.Note, IPM.Appointment) is. */
function messageTitle(kind: string): string {
    const known: [string, string][] = [
        ['IPM.Note', 'Outlook email'],
        ['IPM.Schedule.Meeting', 'Outlook meeting request'],
        ['IPM.Appointment', 'Outlook appointment'],
        ['IPM.Contact', 'Outlook contact'],
        ['IPM.Task', 'Outlook task'],
        ['IPM.StickyNote', 'Outlook note'],
        ['IPM.Activity', 'Outlook journal entry'],
        ['IPM.Post', 'Outlook post'],
    ];
    const found = known.find(([k]) => kind.toLowerCase() === k.toLowerCase() || kind.toLowerCase().startsWith(`${k.toLowerCase()}.`));
    return found ? found[1] : kind ? `Outlook message (${kind})` : 'Outlook message';
}

/** A message as it reads (who it's from and to, when, the subject, the body), its mail headers, and all its properties. */
function messagePreviews(m: MsgMessage): { title: string; preview: Preview }[] {
    const text = (id: number, props: MsgProperty[] = m.properties) => props.find((p) => p.id === id && p.text !== undefined)?.text?.trim() || '';
    const value = (id: number) => m.properties.find((p) => p.id === id)?.value ?? '';
    const lines: string[] = [];
    const sender = [text(0x0c1a), text(0x5d01) || text(0x0c1f)].filter(Boolean);
    const said: [string, string][] = [
        ['From', sender.length === 2 && sender[0] !== sender[1] ? `${sender[0]} <${sender[1]}>` : (sender[0] ?? '')],
        ['To', text(0x0e04)],
        ['Cc', text(0x0e03)],
        ['Bcc', text(0x0e02)],
        ['Sent', value(0x0039)],
        ['Subject', text(0x0037)],
        ['Attachments', m.attachments.map((a) => a.fileName).join(', ')],
    ];
    for (const [k, v] of said) if (v) lines.push(`${k}: ${v}`);
    const body = text(0x1000);
    const html = text(0x1013);
    const items: { title: string; preview: Preview }[] = [
        {
            title: 'Message',
            preview: {
                kind: 'text',
                text: `${lines.join('\n')}\n\n${body || (html ? '(Only an HTML body: it’s under Properties.)' : m.rtf ? '(Only an RTF body: it’s under Contents, as body.rtf.)' : '(No body.)')}`,
            },
        },
    ];
    const headers = text(0x007d);
    if (headers) items.push({ title: 'Mail headers', preview: { kind: 'text', text: headers } });
    if (html && !body) items.push({ title: 'Body (HTML)', preview: { kind: 'text', text: html } });
    const rows: { group: string; cells: Record<string, string> }[] = [];
    const add = (group: string, props: MsgProperty[]) => {
        for (const p of props)
            rows.push({ group, cells: { property: p.name, id: `0x${p.id.toString(16).padStart(4, '0').toUpperCase()}`, type: TYPE_NAMES[p.type] ?? `0x${p.type.toString(16)}`, value: p.value } });
    };
    const groups: string[] = [];
    const walk = (msg: MsgMessage, prefix: string) => {
        groups.push(prefix || 'Message');
        add(prefix || 'Message', msg.properties);
        msg.recipients.forEach((r, i) => {
            const g = `${prefix ? `${prefix} › ` : ''}Recipient ${i + 1}`;
            groups.push(g);
            add(g, r);
        });
        for (const a of msg.attachments) {
            groups.push(a.label);
            add(a.label, a.properties);
            if (a.message) walk(a.message, `${a.label} › Message`);
        }
    };
    walk(m, '');
    items.push({
        title: 'Properties',
        preview: {
            kind: 'table',
            columns: [
                { key: 'property', label: 'Property' },
                { key: 'id', label: 'ID' },
                { key: 'type', label: 'Type' },
                { key: 'value', label: 'Value' },
            ],
            groups,
            rows,
        },
    });
    return items;
}

const TYPE_NAMES: Record<number, string> = {
    0x0002: 'number',
    0x0003: 'number',
    0x0014: 'number',
    0x0004: 'number',
    0x0005: 'number',
    0x0006: 'currency',
    0x0007: 'date',
    0x0040: 'date',
    0x000a: 'error',
    0x000b: 'yes or no',
    0x000d: 'object',
    0x001e: 'text',
    0x001f: 'text',
    0x0048: 'GUID',
    0x0102: 'bytes',
};

function sectorName(s: number): string {
    if (s === END) return 'None (end of chain)';
    if (s === FREE) return 'None';
    return s > LAST_SECTOR ? `0x${hex(s)}` : `Sector ${s.toLocaleString('en-US')}`;
}

/** Part of a stream: where it is in the stream, and where in the file. */
interface Piece {
    streamAt: number;
    fileAt: number;
    length: number;
}

/**
 * Fields at a stream's offsets, placed where those bytes are in the file: a field that's in two of the stream's pieces is
 * split in two, each named "(part)". Only what's in `list` is placed.
 */
function place(fields: Field[], list: Piece[]): Field[] {
    const out: Field[] = [];
    for (const f of fields) {
        for (const p of list) {
            const a = Math.max(f.offset, p.streamAt);
            const z = Math.min(f.offset + f.length, p.streamAt + p.length);
            if (a >= z) continue;
            const whole = a === f.offset && z === f.offset + f.length;
            const fileAt = p.fileAt + a - p.streamAt;
            const children = f.children ? place(f.children, [{ streamAt: a, fileAt, length: z - a }]) : [];
            out.push({ ...f, name: whole ? f.name : `${f.name} (part)`, offset: fileAt, length: z - a, children: children.length ? children : undefined });
        }
    }
    return out;
}

/** A directory entry's parts. */
function dirField(data: Uint8Array, e: DirEntry): Field {
    const b = new Bytes(data);
    const o = e.at;
    const link = (v: number) => (v === NO_STREAM ? 'None' : `Entry ${v.toLocaleString('en-US')}`);
    const time = (p: number) => fileTime(b.u32(p), b.u32(p + 4)) ?? (b.u32(p) || b.u32(p + 4) ? 'Not a date' : 'None');
    const raw = (v: number) => `0x${hex(v)}`;
    const nameLength = b.u16(o + 64);
    const small = e.type === 2 && e.size < 4096 && e.size;
    return {
        name: e.type ? `Entry ${e.index}: ${shown(e.name) || '(no name)'}` : `Entry ${e.index}: unused`,
        offset: o,
        length: 128,
        value: TYPES[e.type] ?? `type ${e.type}`,
        note: e.type ? undefined : 'An unused entry: the directory’s sectors hold four entries each (32 in version 4), and the spare ones are left empty.',
        term: e.type ? `Directory Entry ${e.index}` : undefined,
        children: e.type
            ? [
                  field(
                      'Name',
                      o,
                      64,
                      shown(e.name),
                      'The storage’s or stream’s name, in UTF-16, ending in a zero: at most 31 characters. A leading control character (shown here as [5]) marks a name Windows uses for itself, such as \x05SummaryInformation.',
                      'Directory Entry Name'
                  ),
                  field('Name length', o + 64, 2, bytesLabel(nameLength), 'How many bytes of the 64 the name takes, counting its ending zero.', 'Directory Entry Name Length', nameLength),
                  field(
                      'Type',
                      o + 66,
                      1,
                      TYPES[e.type] ?? 'Unknown',
                      '1 is a storage (a folder), 2 a stream (a file), 5 the root storage, the first entry; 0 is unused.',
                      'Object Type',
                      `0x${hex(e.type, 2)}`
                  ),
                  field(
                      'Color',
                      o + 67,
                      1,
                      data[o + 67] ? 'Black' : 'Red',
                      'The entries of one storage form a red-black tree, sorted by name (shorter names first), so a name can be found quickly. 0 is red, 1 black.',
                      'Color Flag',
                      data[o + 67]
                  ),
                  field(
                      'Left sibling',
                      o + 68,
                      4,
                      link(e.left),
                      'The entry in the same storage whose name sorts before this one, by its place in the directory; 0xFFFFFFFF for none.',
                      'Left Sibling ID',
                      raw(e.left)
                  ),
                  field(
                      'Right sibling',
                      o + 72,
                      4,
                      link(e.right),
                      'The entry in the same storage whose name sorts after this one, by its place in the directory; 0xFFFFFFFF for none.',
                      'Right Sibling ID',
                      raw(e.right)
                  ),
                  field(
                      'First child',
                      o + 76,
                      4,
                      link(e.child),
                      'For a storage, the root of the tree of what’s inside it, by its place in the directory; 0xFFFFFFFF for none, and always for a stream.',
                      'Child ID',
                      raw(e.child)
                  ),
                  field(
                      'Class ID',
                      o + 80,
                      16,
                      e.clsid === NO_CLASS ? 'None' : (CLASSES[e.clsid] ?? e.clsid),
                      'For a storage, the COM class of the program its data is for; zeros when none is said. Streams have zeros.',
                      'CLSID',
                      e.clsid
                  ),
                  field('State', o + 96, 4, raw(b.u32(o + 96)), 'Bits a program can set for itself. Usually 0.', 'State Bits', raw(b.u32(o + 96))),
                  field(
                      'Created',
                      o + 100,
                      8,
                      time(o + 100),
                      'When the storage was made, as a FILETIME (100-nanosecond intervals since 1601, UTC); zeros when not kept, and always for streams.',
                      'Creation Time'
                  ),
                  field('Changed', o + 108, 8, time(o + 108), 'When the storage was last changed, as a FILETIME; zeros when not kept, and always for streams.', 'Modified Time'),
                  field(
                      'First sector',
                      o + 116,
                      4,
                      small ? `Mini sector ${e.start.toLocaleString('en-US')}` : sectorName(e.start),
                      e.type === 5
                          ? 'For the root, where the mini stream starts: the root’s own data holds the small streams.'
                          : 'Where the stream’s data starts: a mini sector for streams under 4,096 bytes, a sector otherwise. The FAT or the mini FAT gives the rest of the chain.',
                      'Starting Sector Location',
                      raw(e.start)
                  ),
                  field(
                      'Size',
                      o + 120,
                      8,
                      bytesLabel(e.size),
                      'How big the stream is (for the root, the mini stream). Version 3 files use only the low 4 bytes: old versions of Windows wrote anything in the high ones.',
                      'Stream Size',
                      e.size
                  ),
              ]
            : undefined,
    };
}

export default parser;
