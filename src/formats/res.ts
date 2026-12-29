import { Bytes, bytesLabel, field, fillGaps } from '../core/bytes';
import { FieldReader, quoted } from '../core/field-reader';
import type { Field, FormatParser } from '../core/types';
import { type Flag, flagsField } from './pe-fields';
import { sniffRes } from './res-sniff';
import { viewResources, type WinResource } from './win-resource-view';
import { languageName, resourceCounts, RESOURCE_TYPES } from './win-resources';
import { aligned, numberOrText } from './win-text';

/**
 * Resource files (.res): what a resource compiler (Microsoft's rc.exe, Wine's wrc, windres) makes of a program's .rc
 * script, for the linker to put into the program; .chimera saves a program's dialogs as them too, with the pictures
 * they show. An empty entry first, then each resource: a header (the data's size, the header's own, the type and the
 * name, each a number or UTF-16 text, then the data's version, memory flags, language, version and characteristics)
 * and its data, each on a 4-byte boundary. What the resources hold is read as a program's are (win-resource-view.ts).
 * See Microsoft's "Resource File Formats" and RESOURCEHEADER (https://learn.microsoft.com/windows/win32/menurc/resourceheader);
 * the empty entry is what rc.exe and wrc write, as Warcraft II Remastered's .res files and wrc's own show.
 */

const MEMORY_FLAGS: Flag[] = [
    [0x10, 'Movable', 'MOVEABLE', 'Windows could move it in memory to make room.'],
    [0x20, 'Pure', 'PURE', 'It isn’t changed while the program runs, so one copy did for every copy of the program.'],
    [0x40, 'Loaded at the start', 'PRELOAD', 'It was loaded with the program, not when first used.'],
    [0x1000, 'Discardable', 'DISCARDABLE', 'Windows could drop it from memory, and read it again when it was needed.'],
];

const parser: FormatParser = {
    parse(data, context) {
        if (!sniffRes(data)) throw new Error('This isn’t a 32-bit resource file: it doesn’t start with the empty entry rc.exe writes.');
        const b = new Bytes(data);
        const warnings: string[] = [];
        const repeated = new Map<string, { text: string; more: number }>();
        const repeat = (kind: string, text: string) => {
            const seen = repeated.get(kind);
            if (seen) seen.more++;
            else repeated.set(kind, { text, more: 0 });
        };
        const resources: WinResource[] = [];
        const headers = new Map<WinResource, Field[]>();
        const fields: Field[] = [];
        let p = 0;
        let end = 0;
        // Each entry is 32 bytes at least, so there can't be more than fit.
        for (let n = 0; p + 8 <= data.length && n <= data.length / 32; n++) {
            const size = b.u32(p);
            const headerSize = b.u32(p + 4);
            if (headerSize < 32 || p + headerSize > data.length) {
                warnings.push(
                    `The resource at ${p.toLocaleString('en-US')} says its header is ${bytesLabel(headerSize)}, ${headerSize < 32 ? 'less than the 32 every header takes' : 'past the end of the file'}: what follows wasn’t read.`
                );
                break;
            }
            const h = p + headerSize;
            const r = new FieldReader(data, p);
            r.u32('Data’s size', 'DataSize', { show: bytesLabel, note: 'How long the resource itself is, after this header.' });
            r.u32('Header’s size', 'HeaderSize', { show: bytesLabel, note: 'How long this header is: longer when the type or the name is text.' });
            const typed = (v: number | string) => (typeof v === 'number' ? `${RESOURCE_TYPES[v]?.name ?? (v ? 'Type' : 'None')} (${v})` : quoted(v));
            const type = numberOrText(r, h - 16, true, 'Type', 'TYPE', 'What kind of resource it is.', typed).value;
            const name = numberOrText(r, h - 16, true, 'Name', 'NAME', 'What the program asks for it by: a number, or text.').value;
            aligned(r, p, 4, h - 16);
            r.bytes('Skipped', undefined, h - 16 - r.at, 'More of the header than its type and name need.');
            r.at = h - 16;
            r.u32('Data’s version', 'DataVersion', { note: 'The version of the way the data is laid out. Always 0.' });
            r.push(flagsField('Memory flags', r.at, 2, r.u16At(r.at), MEMORY_FLAGS, 'How 16-bit Windows kept it in memory. Windows ignores them now.', 'MemoryFlags'));
            r.at += 2;
            const lang = r.u16('Language', 'LanguageId', { show: languageName, note: 'The language it’s in, for Windows to pick the user’s.' });
            r.u32('Version', 'Version', { note: 'A number the makers can give it. Nothing uses it.' });
            r.u32('Characteristics', 'Characteristics', { note: 'Another number for the makers’ own use.' });
            const head = r.fields;
            const typeId = typeof type === 'number' ? type : -1;
            const nameId = typeof name === 'number' ? name : -1;
            const typeName = typeof type === 'number' ? (RESOURCE_TYPES[type]?.name ?? `Type ${type}`) : type;
            const shownName = typeof name === 'number' ? `#${name}` : name;
            const length = Math.min(size, data.length - h);
            if (length < size) warnings.push(`${typeName} ${shownName} says it’s ${bytesLabel(size)}, past the end of the file: it’s cut short.`);
            const next = Math.min(data.length, h + length + ((4 - ((h + length) % 4)) % 4));
            if (p === 0) {
                fields.push({
                    ...field(
                        'Empty entry',
                        0,
                        32,
                        'Marks a 32-bit resource file',
                        'A resource with no data, whose type and name are 0. Older tools, for 16-bit Windows, stop at it.',
                        'RESOURCEHEADER'
                    ),
                    children: head,
                });
            } else {
                const resource: WinResource = { type: typeId, typeName, id: nameId, name: shownName, lang, at: h, length };
                resources.push(resource);
                headers.set(resource, fillGaps(data, head, p, h, 'Not read'));
            }
            end = h + length;
            // Up to 3 bytes to the next 4-byte boundary, the last one’s when they’re zeros.
            if (next < data.length || data.subarray(end, next).every((v) => v === 0)) end = next;
            p = next;
        }
        const view = viewResources(data, resources, { stem: (context.name ?? context.label ?? 'resources').replace(/\.[^.]*$/, ''), owner: 'file', repeat, warn: (t) => warnings.push(t) });
        for (const r of resources) {
            const known = view.inside.get(r);
            const head = headers.get(r)!;
            const children: Field[] = [
                {
                    ...field(
                        'Header',
                        head[0].offset,
                        r.at - head[0].offset,
                        `${view.nameOf(r)}, ${languageName(r.lang)}`,
                        'What the resource is, for the linker to put it in its place in the program.',
                        'RESOURCEHEADER'
                    ),
                    children: head,
                },
            ];
            if (r.length)
                children.push({
                    ...field('Data', r.at, r.length, known?.value ?? bytesLabel(r.length), 'The resource itself, as it is in the program.'),
                    ...(known?.fields ? { children: fillGaps(data, known.fields, r.at, r.at + r.length, 'Not read') } : {}),
                });
            const to = Math.min(end, r.at + r.length + ((4 - ((r.at + r.length) % 4)) % 4));
            if (to > r.at + r.length) {
                const zeros = data.subarray(r.at + r.length, to).every((v) => v === 0);
                children.push(
                    field(
                        'Padding',
                        r.at + r.length,
                        to - r.at - r.length,
                        bytesLabel(to - r.at - r.length),
                        `Skipped, so that the next resource starts on a multiple of 4 bytes.${zeros ? '' : ' It isn’t zeros, as it usually is.'}`
                    )
                );
            }
            fields.push({
                ...field(
                    view.nameOf(r),
                    head[0].offset,
                    children.reduce((n, c) => n + c.length, 0),
                    known?.value ?? bytesLabel(r.length),
                    'One resource: its header, then its data.'
                ),
                children,
            });
        }
        for (const { text, more } of repeated.values()) warnings.push(more ? `${text} There ${more === 1 ? 'is 1 more' : `are ${more} more`} like it.` : text);
        const { items, entries, undrawn } = view;
        const languages = [...new Set(resources.map((r) => languageName(r.lang)))];
        return {
            title: 'Resource file (.res, 32-bit)',
            summary: [
                ['Resources', resourceCounts(resources)],
                ...(languages.length ? [['Languages', languages.join(', ')] as [string, string]] : []),
                ...(undrawn ? [['Not drawn', `${undrawn} bitmap${undrawn === 1 ? '' : 's'}, compressed in a way not drawn here (under Contents)`] as [string, string]] : []),
            ],
            fields,
            entries,
            preview: items.length ? (items.length === 1 ? items[0].preview : { kind: 'stack', items }) : undefined,
            end,
            warnings,
        };
    },
};

export default parser;
