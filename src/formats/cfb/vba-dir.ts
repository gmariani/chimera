import { bytesLabel } from '../../core/bytes';
import { Budget } from '../../core/field-reader';
import type { FormatParser, TableRow } from '../../core/types';
import { decompressVba, DIR_RECORDS, readDir, recordValue } from './vba';
import { containerFields, dirFields } from './vba-fields';

/**
 * A VBA project's dir stream, on its own: what the project holds (its code page and name, the libraries it refers to,
 * its modules and where each one's source starts), compressed. See vba.ts for the format; this shows the chunks it's
 * compressed in, with each record placed on the bytes it was decompressed from (vba-fields.ts), and the records as a table.
 */

const parser: FormatParser = {
    parse(data) {
        const unpacked = decompressVba(data, 0, true);
        if (!unpacked.chunks.length) throw new Error(`This isn’t a VBA project’s dir stream: ${unpacked.problems[0] ?? 'it has no chunks.'}`);
        const dir = readDir(unpacked.data);
        const fields = [
            containerFields(data, 0, unpacked, {
                name: 'Records',
                term: 'CompressedContainer',
                note: 'The dir stream’s records, compressed: each is placed on the bytes it was decompressed from.',
                inner: dirFields(unpacked.data, dir.codePage, new Budget()),
                codePage: dir.codePage,
            }),
        ];
        let group = 'Project';
        const rows: TableRow[] = dir.records.map((r) => {
            if (r.id === 0x0016 || r.id === 0x000d || r.id === 0x000e || r.id === 0x002f || r.id === 0x0033) group = group === 'Project' ? 'References' : group;
            if (r.id === 0x000f) group = 'Modules';
            return {
                group,
                cells: {
                    at: r.at.toLocaleString('en-US'),
                    id: `0x${r.id.toString(16).padStart(4, '0').toUpperCase()}`,
                    record: DIR_RECORDS[r.id] ?? 'Not known',
                    value: recordValue(r, dir.codePage),
                },
            };
        });
        const summary: [string, string][] = [
            ['Project', dir.name],
            ['Code page', `${dir.codePage}`],
            ['Modules', dir.modules.map((m) => m.name).join(', ') || 'none'],
            ['References', dir.references.map((r) => r.name || r.library).join(', ') || 'none'],
            ['Decompressed', bytesLabel(unpacked.data.length)],
        ];
        return {
            title: 'VBA project directory (dir stream)',
            summary,
            fields,
            end: unpacked.end,
            warnings: [...unpacked.problems, ...dir.problems.map((p) => `Its records: ${p}`)],
            preview: {
                kind: 'table',
                columns: [
                    { key: 'at', label: 'At', numeric: true },
                    { key: 'id', label: 'ID' },
                    { key: 'record', label: 'Record' },
                    { key: 'value', label: 'Value' },
                ],
                groups: ['Project', 'References', 'Modules'],
                rows,
            },
        };
    },
};

export default parser;
