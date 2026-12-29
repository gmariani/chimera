import { Bytes, bytesLabel, field, fillGaps } from '../core/bytes';
import { checkCount } from '../core/limits';
import { minOf } from '../core/math';
import { Budget } from '../core/field-reader';
import type { Entry, Field, FormatParser, Preview, TableRow } from '../core/types';
import { debugInfo } from './debug-info';
import { decodeDib } from './dib';
import { pictureFinder, readDialog } from './win-dialogs';
import { readAccelerators } from './win-accelerators';
import { readMenu } from './win-menus';
import { bitmapFields, groupFields, imageFields, PictureBudget } from './win-pictures';
import { neOffset } from './ne-sniff';
import { dosHeader, dosStub } from './dos-header';
import { entryTable, nameEntry, NE_SYSTEMS, neHeader, relocations, resourceAlign, resourceEntry, resourceType, segmentEntry } from './ne-fields';
import { bitmapFile, iconGroupFile, readStringTable, readVersionInfo, versionText, namesForResources, resourceCounts, RESOURCE_TYPES as TYPES, type VersionInfo } from './win-resources';

/**
 * 16-bit Windows (and OS/2) modules, "New Executable": Windows 3's programs,
 * libraries and drivers, its bitmap fonts (.fon), and icon libraries (.icl,
 * and Dune II's DUNE2.ICO). An MZ header (and the DOS program that says it
 * needs Windows), then the NE header, which says where its tables are:
 *
 * - segments: the code and data, each where it is and how long;
 * - resources: icons, cursors, bitmaps, fonts, menus, strings and the rest;
 * - names: the module's own name and description, the modules it imports
 *   from (KERNEL, USER, GDI), and its exported entry points.
 *
 * A module with no segments and no entry points has nothing to run: it only
 * carries resources. Icons, cursors and bitmaps are device-independent bitmaps
 * (a BITMAPINFOHEADER, the colors, the pixels bottom row first, and for icons
 * and cursors a 1-bit mask of what's see-through).
 * See Microsoft's "Executable-File Header Format" (the NE spec in the Windows
 * 3.1 SDK), mirrored at https://wiki.osdev.org/NE, and ne-fields.ts for its
 * structures, named as winnt.h and newexe.h name them.
 */

const OS = NE_SYSTEMS;

interface Resource {
    type: number;
    typeName: string;
    id: number;
    name: string;
    /** Where its entry is in the resource table. */
    entryAt: number;
    at: number;
    length: number;
}

const parser: FormatParser = {
    parse(data, context) {
        const ne = neOffset(data);
        if (ne === null) throw new Error('This isn\'t a 16-bit Windows module: its MZ header doesn\'t point to an "NE" header that fits the file.');
        const b = new Bytes(data);
        const warnings: string[] = [];
        const at = (rel: number) => ne + b.u16(ne + rel);
        const table = { entry: at(0x04), segments: at(0x22), resources: at(0x24), resident: at(0x26), modules: at(0x28), imports: at(0x2a) };
        const entryLength = b.u16(ne + 0x06);
        const segmentCount = b.u16(ne + 0x1c);
        const moduleCount = b.u16(ne + 0x1e);
        const nonresidentSize = b.u16(ne + 0x20);
        const nonresidentAt = b.u32(ne + 0x2c);
        const shift = b.u16(ne + 0x32);
        const os = data[ne + 0x36];
        const fits = (from: number, length: number) => from >= 0 && from + length <= data.length;

        // The tables come one after another, in this order; each one's end is where the next starts.
        const order: [string, number][] = [
            ['segments', table.segments],
            ['resources', table.resources],
            ['resident', table.resident],
            ['modules', table.modules],
            ['imports', table.imports],
            ['entry', table.entry],
        ];
        for (const [name, offset] of order) if (offset > data.length) warnings.push(`The ${name} table is said to be at ${offset.toLocaleString('en-US')}, past the end of the file.`);
        if (shift > 16) throw new Error(`The segments are aligned to 2^${shift} bytes, which no module uses.`);

        // Pascal strings (a length, then that many characters), until a length of 0.
        const pascal = (from: number) => (from < data.length ? b.ascii(from + 1, data[from]) : '');
        /** A names table: each name with its ordinal, and where the table ends (after its closing 0). */
        const names = (from: number, to: number) => {
            const out: { name: string; ordinal: number; at: number }[] = [];
            let p = from;
            for (; p < Math.min(to, data.length) && data[p]; p += 1 + data[p] + 2) out.push({ name: pascal(p), ordinal: b.u16(p + 1 + data[p]), at: p });
            return Object.assign(out, { end: Math.min(data.length, p + 1) });
        };
        const resident = names(table.resident, data.length);
        const nonresident = fits(nonresidentAt, nonresidentSize) ? names(nonresidentAt, nonresidentAt + nonresidentSize) : Object.assign([], { end: 0 });
        if (nonresidentSize && !fits(nonresidentAt, nonresidentSize)) warnings.push('The table of names not kept in memory runs past the end of the file.');
        checkCount(moduleCount, 2, data.length - table.modules, 'Imported modules');
        const imports = Array.from({ length: moduleCount }, (_, i) => pascal(table.imports + b.u16(table.modules + i * 2)));

        // The segments: where each is (in units of 2^shift), how long (0 means 64 KB), and its flags.
        checkCount(segmentCount, 8, data.length - table.segments, 'Segments');
        const segments = Array.from({ length: segmentCount }, (_, i) => {
            const e = table.segments + i * 8;
            const sector = b.u16(e);
            const length = b.u16(e + 2) || (sector ? 0x10000 : 0);
            const flags = b.u16(e + 4);
            const start = sector * 2 ** shift;
            // Relocations follow the segment's bytes when bit 8 is set: a count, then 8 bytes each.
            const relocations = flags & 0x100 && fits(start + length, 2) ? b.u16(start + length) : 0;
            return { i, entryAt: e, start, length, flags, data: !!(flags & 1), relocations };
        });
        for (const s of segments)
            if (s.length && !fits(s.start, s.length)) warnings.push(`Segment ${s.i + 1} is said to be ${bytesLabel(s.length)} at ${s.start.toLocaleString('en-US')}, past the end of the file.`);

        // The resources: an alignment shift, then for each type its ID, a count and 4 unused bytes, then that many 12-byte
        // entries (where, how long, flags, ID), until a type of 0. Names (for IDs without the high bit) follow, as Pascal strings.
        const resources: Resource[] = [];
        const resourceFields: Field[] = [];
        const budget = { left: 40_000 };
        let resourcesEnd = table.resources;
        let resShift = 0;
        if (table.resources !== table.resident) {
            resShift = b.u16(table.resources);
            if (resShift > 16) throw new Error(`The resources are aligned to 2^${resShift} bytes, which no module uses.`);
            resourceFields.push(resourceAlign(b, table.resources));
            let p = table.resources + 2;
            // A type or ID without the high bit is a name: where it is in this table. Each name read is marked, wherever it is.
            const named: { at: number; length: number }[] = [];
            const label = (v: number) => {
                if (v & 0x8000) return null;
                const at = table.resources + v;
                named.push({ at, length: at < data.length ? 1 + data[at] : 0 });
                return pascal(at);
            };
            for (let guard = 0; p + 2 <= data.length && b.u16(p) !== 0; guard++) {
                if (guard > 256) throw new Error('The resource table never ends: it lists more than 256 types.');
                const type = b.u16(p);
                const count = checkCount(b.u16(p + 2), 12, data.length - p - 8, 'Resources');
                const typeName = label(type) ?? TYPES[type & 0x7fff]?.name ?? `Type ${type & 0x7fff}`;
                const entryFields: Field[] = [];
                const detailed = budget.left >= count * 7;
                if (detailed) budget.left -= count * 7;
                for (let i = 0; i < count; i++) {
                    const e = p + 8 + i * 12;
                    const id = b.u16(e + 6);
                    if (detailed) entryFields.push(resourceEntry(b, e, label(id) ?? `#${id & 0x7fff}`, resShift));
                    resources.push({
                        type: type & 0x8000 ? type & 0x7fff : -1,
                        typeName,
                        id: id & 0x8000 ? id & 0x7fff : -1,
                        name: label(id) ?? `#${id & 0x7fff}`,
                        entryAt: e,
                        at: b.u16(e) * 2 ** resShift,
                        length: b.u16(e + 2) * 2 ** resShift,
                    });
                }
                resourceFields.push(resourceType(b, p, typeName, count, entryFields));
                p += 8 + count * 12;
            }
            if (p + 2 <= data.length) resourceFields.push(field('End', p, 2, 0, 'A type of 0: the end of the types.', 'rt_id'));
            // The types end with a 0, and the names follow: as far as the last one read, and the 0 that ends them after it.
            let q = p + 2;
            for (const n of named) q = Math.max(q, n.at + n.length);
            const seen = new Set<number>();
            for (const n of named.toSorted((x, y) => x.at - y.at))
                if (!seen.has(n.at) && n.length && n.at + n.length <= data.length && n.at >= p + 2) {
                    seen.add(n.at);
                    resourceFields.push({
                        ...field(`"${pascal(n.at)}"`, n.at, n.length, pascal(n.at), 'A type’s or resource’s name: its length, then its characters (no zero at the end).'),
                        children: [field('Length', n.at, 1, n.length - 1, 'How many characters follow.'), field('Name', n.at + 1, n.length - 1, `"${pascal(n.at)}"`)],
                    });
                }
            if (q < data.length && data[q] === 0) {
                resourceFields.push(field('End', q, 1, 0, 'A name of length 0: the end of the names.'));
                q++;
            }
            resourcesEnd = Math.min(data.length, q);
        }
        // Where the segments' and resources' bytes start: the tables all come before. A names table said to be past here is
        // missing in all but name (Dune II's DUNE2.ICO, from an icon editor, points its into an icon, and has no names).
        const dataStart = minOf([data.length, ...segments.filter((x) => x.length).map((x) => x.start), ...resources.map((r) => r.at)]);
        const residentLost = table.resident >= dataStart && dataStart > table.resources;
        if (residentLost) resident.splice(0, resident.length);
        for (const r of resources)
            if (!fits(r.at, r.length)) warnings.push(`${r.typeName} ${r.name} is said to be ${bytesLabel(r.length)} at ${r.at.toLocaleString('en-US')}, past the end of the file.`);

        // What's inside the resources this reads (bitmaps, version information, strings), field by field, and what's shown of
        // them. Icons and cursors are in Contents, as the .ico and .cur files their groups make, which open as files of their own.
        const items: { title: string; preview: Preview }[] = [];
        const inside = new Map<Resource, { value: string; fields: Field[] }>();
        const parts = new Budget();
        const drawn = new PictureBudget();
        const picture = (r: Resource, read: () => { value: string; fields: Field[] } | null) => {
            const known = drawn.open ? read() : null;
            if (known) inside.set(r, drawn.keep(known));
        };
        const stringRows: TableRow[] = [];
        const dialogs: { title: string; preview: Preview }[] = [];
        const menus: { title: string; preview: Preview }[] = [];
        const pictures = pictureFinder(
            data,
            resources.filter((r) => fits(r.at, r.length))
        );
        let version: VersionInfo | null = null;
        for (const r of resources) {
            if (!fits(r.at, r.length)) continue;
            if (r.type === 2) {
                const dib = decodeDib(data, r.at, r.length, false);
                if ('problem' in dib) {
                    warnings.push(`${r.typeName} ${r.name} can't be drawn: ${dib.problem}.`);
                    continue;
                }
                const { width, height } = dib.info;
                warnings.push(...dib.info.problems.map((p) => `${r.typeName} ${r.name}: ${p}`));
                const { bits, colors } = dib.info;
                const value = `${width} × ${height}, ${colors ? `${colors} colors` : `${bits}-bit`}`;
                items.push({ title: `${r.typeName} ${r.name}: ${value}`, preview: { kind: 'picture', width, height, rgba: dib.rgba } });
                picture(r, () => ({ value, fields: bitmapFields(data, r.at, dib.info, false) }));
            } else if (r.type === 1 || r.type === 3) {
                picture(r, () => imageFields(data, r.at, r.length, r.type === 1));
            } else if (r.type === 12 || r.type === 14) {
                picture(r, () => groupFields(data, r.at, r.length, r.type === 12));
            } else if (r.type === 16 && !version) {
                version = readVersionInfo(data, r.at, r.length);
                warnings.push(...version.problems);
                inside.set(r, { value: version.fileVersion ?? bytesLabel(r.length), fields: version.fields[0]?.children ?? [] });
            } else if (r.type === 6) {
                const t = readStringTable(data, r.at, r.length, r.id, false, parts);
                warnings.push(...t.problems);
                for (const x of t.strings) stringRows.push({ group: 'Strings', cells: { id: String(x.id), text: x.text } });
                inside.set(r, { value: `${t.strings.length} string${t.strings.length === 1 ? '' : 's'}`, fields: t.fields });
            } else if (r.type === 4) {
                const m = readMenu(data, r.at, r.length, false, parts);
                warnings.push(...m.problems.map((p) => `${r.typeName} ${r.name}: ${p}`));
                inside.set(r, { value: m.items.map((i) => i.text.replace(/&(.)/g, '$1')).join(', ') || 'empty', fields: m.fields });
                if (m.text) menus.push({ title: `${r.typeName} ${r.name}`, preview: { kind: 'text', text: m.text } });
            } else if (r.type === 9) {
                const a = readAccelerators(data, r.at, r.length, false, parts);
                warnings.push(...a.problems.map((p) => `${r.typeName} ${r.name}: ${p}`));
                inside.set(r, { value: a.entries.map((e) => e.keys).join(', ') || 'none', fields: a.fields });
                if (a.entries.length) menus.push({ title: `${r.typeName} ${r.name}`, preview: { kind: 'text', text: a.entries.map((e) => `${e.keys}    [${e.id}]`).join('\n') } });
            } else if (r.type === 5) {
                const d = readDialog(data, r.at, r.length, false, pictures, parts);
                if (!d) {
                    warnings.push(`${r.typeName} ${r.name} is too short for a dialog’s header.`);
                    continue;
                }
                warnings.push(...d.problems.map((p) => `${r.typeName} ${r.name}: ${p}`));
                inside.set(r, { value: d.preview.title ? `"${d.preview.title}"` : `${d.preview.controls.length} controls`, fields: d.fields });
                dialogs.push({ title: `${r.typeName} ${r.name}${d.preview.title ? `: ${d.preview.title}` : ''}`, preview: d.preview });
            }
        }
        if (stringRows.length)
            items.push({
                title: `Strings: ${stringRows.length.toLocaleString('en-US')}`,
                preview: {
                    kind: 'table',
                    columns: [
                        { key: 'id', label: 'ID', numeric: true },
                        { key: 'text', label: 'Text' },
                    ],
                    groups: ['Strings'],
                    rows: stringRows,
                },
            });
        const versionLines = version ? versionText(version) : '';
        if (versionLines) items.push({ title: 'Version information', preview: { kind: 'text', text: versionLines } });
        items.push(...menus, ...dialogs);

        // Each resource to save as it's stored (bitmaps as .bmp files), except icons and cursors and their groups: those come together, below.
        const entries: Entry[] = [];
        const stem = (context.name ?? 'module').replace(/\.[^.]*$/, '');
        for (const r of resources) {
            if ([1, 3, 12, 14].includes(r.type) || !fits(r.at, r.length)) continue;
            const bmp = r.type === 2 ? bitmapFile(data, r.at, r.length) : null;
            entries.push({
                name: null,
                label: `${r.typeName} ${r.name}.${bmp ? 'bmp' : r.type === 2 ? 'bin' : (TYPES[r.type]?.ext ?? 'bin')}`,
                offset: r.at,
                size: bmp?.length ?? r.length,
                data: bmp ?? data.subarray(r.at, r.at + r.length),
                meta: { Type: bmp ? 'Bitmap file, from the resource' : r.typeName },
                // String tables and dialogs have no signature: say what they are, for when they're opened.
                ...(r.type === 9
                    ? { format: 'win-accelerators-16' }
                    : r.type === 4
                      ? { format: 'win-menu-16' }
                      : r.type === 5
                        ? { format: 'win-dialog-16' }
                        : r.type === 6
                          ? { format: 'win-strings-16' }
                          : {}),
            });
        }

        // Each icon or cursor group as the file Windows would save it as (see win-resources.ts).
        for (const r of resources) {
            if ((r.type !== 14 && r.type !== 12) || !fits(r.at, 6)) continue;
            const cursor = r.type === 12;
            const { file, images, missing } = iconGroupFile(data, r.at, r.length, cursor, (id) => resources.find((x) => x.type === (cursor ? 1 : 3) && x.id === id) ?? null);
            if (missing.length)
                warnings.push(
                    `${r.typeName} ${r.name} names ${cursor ? 'cursor' : 'icon'}${missing.length === 1 ? '' : 's'} ${missing.map((i) => `#${i}`).join(', ')}, which the module doesn't have.`
                );
            if (!file) continue;
            const ext = cursor ? 'cur' : 'ico';
            entries.push({
                name: `${stem}-${r.name.replace(/^#/, '')}.${ext}`,
                label: `${cursor ? 'Cursor' : 'Icon'} ${r.name}.${ext}`,
                offset: r.at,
                size: file.length,
                data: file,
                meta: { Type: `${cursor ? 'Cursor' : 'Icon'} file, from the group and its ${images === 1 ? 'image' : `${images} images`}` },
            });
        }

        // Fields, marking every byte: what the headers and tables say is where, and anything left over.
        const fields: Field[] = [];
        fields.push({
            ...field('MZ header', 0, 64, 'DOS’s header', 'What DOS reads to run the DOS stub, and where the module’s own header is.', 'IMAGE_DOS_HEADER'),
            children: dosHeader(b, 64, ne, 'NE'),
        });
        if (ne > 64) fields.push({ ...field('DOS stub', 64, ne - 64, bytesLabel(ne - 64), 'What runs under DOS: usually a message that the program needs Windows.'), ...dosStub(data, 64, ne) });
        fields.push(neHeader(b, ne));
        const tableField = (name: string, from: number, to: number, value: string, children?: Field[], note?: string, term?: string) => {
            if (to > from && from < data.length) fields.push({ ...field(name, from, Math.min(to, data.length) - from, value, note, term), ...(children ? { children } : {}) });
        };
        const importName = (offset: number) => pascal(table.imports + offset);
        const moduleName = (n: number) => imports[n - 1] ?? `module ${n}`;
        tableField(
            'Segment table',
            table.segments,
            table.segments + segmentCount * 8,
            `${segmentCount} segment${segmentCount === 1 ? '' : 's'}`,
            segments.map((s) => segmentEntry(b, s.entryAt, s.i + 1, shift)),
            'An 8-byte entry for each segment: where its bytes are, how many, its flags and how much memory it takes.'
        );
        tableField(
            'Resource table',
            table.resources,
            resourcesEnd,
            `${resources.length} resource${resources.length === 1 ? '' : 's'}`,
            resourceFields,
            'The alignment, then for each type of resource an entry for each resource of it, then the names.'
        );
        if (!residentLost)
            tableField(
                'Resident names',
                table.resident,
                resident.end,
                resident.map((n) => n.name || '(empty)').join(', ') || 'none',
                [
                    ...resident.map((n, i) => nameEntry(b, n.at, n.name, n.ordinal, i ? null : 'Module name')),
                    ...(resident.end > table.resident && data[resident.end - 1] === 0 ? [field('End', resident.end - 1, 1, 0, 'A length of 0: the end of the names.')] : []),
                ],
                'The module’s own name first, then the names of the entry points Windows keeps in memory, each with its number.'
            );
        tableField(
            'Module references',
            table.modules,
            table.modules + moduleCount * 2,
            imports.join(', ') || 'none',
            imports.map((name, i) => field(name || '(empty)', table.modules + i * 2, 2, b.u16(table.modules + i * 2), 'Where the module’s name is, counting from the start of the imported names.')),
            'For each module it imports from, where its name is.'
        );
        // Its size isn't given: it runs to the entry table, which follows it.
        if (table.entry > table.imports) {
            const strings: Field[] = [];
            for (let p = table.imports; p < Math.min(table.entry, data.length) && strings.length < 4096; p += 1 + data[p]) {
                const n = data[p];
                if (p + 1 + n > table.entry) break;
                strings.push({
                    ...field(n ? `"${b.ascii(p + 1, n)}"` : 'Empty', p, 1 + n, b.ascii(p + 1, n)),
                    children: [field('Length', p, 1, n, 'How many characters follow.'), ...(n ? [field('Name', p + 1, n, `"${b.ascii(p + 1, n)}"`)] : [])],
                });
            }
            tableField(
                'Imported names',
                table.imports,
                table.entry,
                imports.join(', ') || 'none',
                strings,
                'The names of the modules it imports from, and of the functions it imports by name: each its length, then its characters.'
            );
        }
        const entryList = entryTable(b, table.entry, Math.min(data.length, table.entry + entryLength), budget);
        tableField(
            'Entry table',
            table.entry,
            table.entry + entryLength,
            `${entryList.count.toLocaleString('en-US')} entry point${entryList.count === 1 ? '' : 's'}`,
            entryList.fields,
            'The functions it offers, and its own entry points, in bundles: each entry point’s number is its place here, from 1.'
        );
        if (nonresidentSize && fits(nonresidentAt, nonresidentSize))
            tableField(
                'Non-resident names',
                nonresidentAt,
                nonresidentAt + nonresidentSize,
                nonresident[0]?.name ?? '',
                [
                    ...nonresident.map((n, i) => nameEntry(b, n.at, n.name, n.ordinal, i ? null : 'Description')),
                    ...(nonresident.end > nonresidentAt && data[nonresident.end - 1] === 0 ? [field('End', nonresident.end - 1, 1, 0, 'A length of 0: the end of the names.')] : []),
                ],
                'The module’s description first, then the names of the entry points Windows reads only when asked for one by name.'
            );
        for (const s of segments)
            if (s.length && fits(s.start, 1)) {
                tableField(`Segment ${s.i + 1}`, s.start, s.start + s.length, `${s.data ? 'Data' : 'Code'}, ${bytesLabel(s.length)}`);
                if (s.relocations)
                    tableField(
                        `Segment ${s.i + 1} relocations`,
                        s.start + s.length,
                        s.start + s.length + 2 + s.relocations * 8,
                        `${s.relocations}`,
                        fits(s.start + s.length, 2 + s.relocations * 8) ? relocations(b, s.start + s.length, s.relocations, moduleName, importName, budget) : undefined,
                        'The places in the segment that hold an address, which Windows fills in once it knows where things are.'
                    );
            }
        for (const r of resources) {
            if (!fits(r.at, 1)) continue;
            const known = inside.get(r);
            const children = known && fillGaps(data, known.fields, r.at, Math.min(data.length, r.at + r.length), 'Not read');
            tableField(`${r.typeName} ${r.name}`, r.at, r.at + r.length, known?.value ?? bytesLabel(r.length), children?.length ? children : undefined);
        }

        // Overlaps aside, what nothing above points to: zeros are padding to the alignment; anything else is worth a look.
        fields.sort((x, y) => x.offset - y.offset || y.length - x.length);
        const filled: Field[] = [];
        let covered = 0;
        let stray = 0;
        const lastEnd = fields.reduce((n, f) => Math.max(n, f.offset + f.length), 0);
        for (const f of fields) {
            if (f.offset > covered) {
                const gap = data.subarray(covered, f.offset);
                const zeros = gap.every((v) => v === 0);
                if (!zeros) stray += gap.length;
                filled.push(
                    field(zeros ? 'Padding' : 'Not pointed to', covered, gap.length, bytesLabel(gap.length), zeros ? 'Zeros, to the next alignment.' : 'Nothing in the headers or tables points here.')
                );
            }
            filled.push(f);
            covered = Math.max(covered, f.offset + f.length);
        }
        // Real modules have these (DUNE2.ICO keeps a stale copy of a resource entry behind its table), so they're said, not warned
        // about; they're in the structure as "Not pointed to", where anything hidden in them can be seen.

        // Past everything the module points to is nothing it has (installers append their payload there), except the linker's debug info.
        let end = Math.min(data.length, Math.max(covered, lastEnd));
        const debug = debugInfo(data, end);
        if (debug && 'problem' in debug) warnings.push(debug.problem);
        else if (debug) {
            filled.push(...debug.fields);
            end = debug.end;
        }

        const codeless = segmentCount === 0 && entryLength === 0;
        // What a module with no code is for, as its resources say (icons: an icon library; fonts: a .fon), in the words identify.ts uses.
        const HELD: Record<number, string> = { 1: 'cursors', 2: 'bitmaps', 3: 'icons', 4: 'menus', 5: 'dialogs', 6: 'strings', 8: 'fonts' };
        const held = [...new Set(resources.map((r) => HELD[r.type]).filter(Boolean))].join(' and ') || 'resources';
        return {
            title: codeless
                ? `16-bit ${OS[os] === 'OS/2' ? 'OS/2' : 'Windows'} module with no code (NE), holding ${held}`
                : `16-bit ${OS[os] === 'OS/2' ? 'OS/2' : 'Windows'} ${b.u16(ne + 0x0c) & 0x8000 ? 'library' : 'program'} (NE)`,
            summary: [
                ['Module', residentLost ? 'No names: the table of them is said to be inside the module’s data' : resident[0]?.name || '(no name)'],
                ...(nonresident[0]?.name ? [['Description', nonresident[0].name] as [string, string]] : []),
                ['For', `${OS[os] ?? `system ${os}`}${os === 2 ? (data[ne + 0x3f] ? ` ${data[ne + 0x3f]}.${data[ne + 0x3e].toString().padStart(2, '0')}` : ' (no version given)') : ''}`],
                ['Code', codeless ? 'None: it holds only resources, and can’t run' : `${segments.filter((s) => !s.data).length} code and ${segments.filter((s) => s.data).length} data segments`],
                ...(imports.length ? [['Imports from', imports.join(', ')] as [string, string]] : []),
                ...(debug && !('problem' in debug) ? [['Debug info', debug.summary] as [string, string]] : []),
                ...(stray ? [['Not pointed to', `${bytesLabel(stray)} between the parts aren’t padding, and nothing in the module points to them`] as [string, string]] : []),
                ['Resources', resourceCounts(resources)],
            ],
            fields: filled,
            entries,
            preview: items.length ? (items.length === 1 ? items[0].preview : { kind: 'stack', items }) : undefined,
            // Anything after is the usual checks' to look at.
            end,
            alsoNamed: namesForResources(resources),
            warnings,
        };
    },
};

export default parser;
