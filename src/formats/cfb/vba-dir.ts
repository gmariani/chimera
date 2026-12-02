import { bytesLabel, field } from '../../core/bytes';
import type { Field, FormatParser, TableRow } from '../../core/types';
import { decompressVba, DIR_RECORDS, readDir, recordValue } from './vba';

/**
 * A VBA project's dir stream, on its own: what the project holds (its code page and name, the libraries it refers to,
 * its modules and where each one's source starts), compressed. See vba.ts for the format; this shows the chunks it's
 * compressed in, and its records decompressed.
 */

const parser: FormatParser = {
    parse(data) {
        const unpacked = decompressVba(data);
        if (!unpacked.chunks.length) throw new Error(`This isn’t a VBA project’s dir stream: ${unpacked.problems[0] ?? 'it has no chunks.'}`);
        const dir = readDir(unpacked.data);
        const fields: Field[] = [field('Signature', 0, 1, '1', 'Compressed data starts with it.')];
        for (const [i, c] of unpacked.chunks.entries()) {
            fields.push({
                name: `Chunk ${i + 1}`,
                offset: c.at,
                length: c.size,
                value: `${c.compressed ? 'compressed' : 'kept as it is'}, to ${bytesLabel(c.out)}`,
                children: [
                    field('Header', c.at, 2, `${(c.size - 2).toLocaleString('en-US')} bytes follow`, 'Its size less 3, the signature 3, and whether it’s compressed (the top bit).'),
                    field(
                        'Data',
                        c.at + 2,
                        c.size - 2,
                        bytesLabel(c.size - 2),
                        c.compressed ? 'Each flag byte says which of the eight tokens after it are bytes as they are, and which copy what came before.' : undefined
                    ),
                ],
            });
        }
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
