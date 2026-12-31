import { useMemo, useState } from 'react';
import { Button, ButtonGroup, Form, Table } from 'react-bootstrap';
import type { TableColumn, TableRow } from '../core/types';
import { ScrollArea } from '../components/ScrollArea';
import { Muted } from '../components/ui';

const PAGE = 500;

/**
 * Rows of values in groups: pick a group, filter, sort by any column. A cell
 * that names files opens the first one found among the files in use.
 */
/** Marks a row or column that the file's own program hides. */
const Hidden = ({ what }: { what: string }) => (
    <span className='hidden-mark' title={`Hidden ${what}`}>
        <i className='bi bi-eye-slash' aria-hidden />
        <span className='visually-hidden'>Hidden {what}</span>
    </span>
);

export function TablePreview({
    columns,
    groups,
    rows,
    sheet,
    note,
    onOpenName,
    onShowPlace,
}: {
    columns: TableColumn[];
    groups: string[];
    rows: TableRow[];
    /** A spreadsheet's cells. */
    sheet?: boolean;
    /** Said above the table. */
    note?: string;
    onOpenName?: (names: string[]) => Promise<boolean>;
    /** Shows these bytes in the Structure view: what a cell with a place does when it's picked. */
    onShowPlace?: (place: { offset: number; length: number }) => void;
}) {
    const [group, setGroup] = useState('');
    const [filter, setFilter] = useState('');
    const [sort, setSort] = useState<{ key: string; descending: boolean } | null>(null);
    const [shown, setShown] = useState(PAGE);
    const [missing, setMissing] = useState<string | null>(null);

    const visible = useMemo(() => {
        const needle = filter.trim().toLowerCase();
        const list = rows.filter((r) => (!group || r.group === group) && (!needle || Object.values(r.cells).some((v) => v.toLowerCase().includes(needle))));
        if (sort) {
            const column = columns.find((c) => c.key === sort.key);
            list.sort((a, b) => {
                const [x, y] = [a.cells[sort.key] ?? '', b.cells[sort.key] ?? ''];
                const order = column?.numeric ? (Number(x) || 0) - (Number(y) || 0) : x.localeCompare(y);
                return sort.descending ? -order : order;
            });
        }
        return list;
    }, [rows, columns, group, filter, sort]);

    const open = async (names: string[]) => {
        if (await onOpenName?.(names)) setMissing(null);
        else setMissing(names[0]);
    };

    return (
        <div>
            <div className='d-flex flex-wrap gap-2 align-items-center mb-2'>
                {groups.length > 1 && (
                    <ButtonGroup size='sm'>
                        <Button variant={group ? 'outline-light' : 'primary'} onClick={() => setGroup('')}>
                            All {rows.length}
                        </Button>
                        {groups.map((g) => (
                            <Button key={g} variant={group === g ? 'primary' : 'outline-light'} onClick={() => setGroup(g)}>
                                {g} {rows.filter((r) => r.group === g).length}
                            </Button>
                        ))}
                    </ButtonGroup>
                )}
                <Form.Control size='sm' className='ms-auto' style={{ maxWidth: '16rem' }} placeholder='Filter' value={filter} onChange={(e) => setFilter(e.target.value)} />
            </div>
            {note && (
                <p className='table-note'>
                    <i className='bi bi-eye-slash' aria-hidden /> {note}
                </p>
            )}
            {missing && <div className='small text-warning mb-2'>{missing} isn't in the files in use. Add the archive that has it (Files in use, top right) and try again.</div>}
            <ScrollArea label={sheet ? `Cells of ${groups[0]}` : (groups[0] ?? 'Table')} sheet={sheet}>
                <Table size='sm' hover className='small contents-table'>
                    <thead>
                        <tr>
                            {columns.map((c) => (
                                <th
                                    key={c.key}
                                    className={`sortable ${c.numeric ? 'text-end' : ''} ${c.hidden ? 'is-hidden' : ''}`}
                                    onClick={() => setSort((s) => ({ key: c.key, descending: s?.key === c.key ? !s.descending : false }))}
                                    aria-sort={sort?.key === c.key ? (sort.descending ? 'descending' : 'ascending') : undefined}>
                                    {c.label}
                                    {c.hidden && <Hidden what='column' />}
                                    {sort?.key === c.key && <i className={`bi ms-1 ${sort.descending ? 'bi-caret-down-fill' : 'bi-caret-up-fill'}`} />}
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {visible.slice(0, shown).map((r, i) => (
                            <tr key={`${r.group}:${r.cells[columns[0].key]}:${i}`} className={r.hidden ? 'is-hidden' : undefined}>
                                {columns.map((c, at) => {
                                    const value = r.cells[c.key] ?? '';
                                    const files = r.files?.[c.key];
                                    const place = onShowPlace && value ? r.places?.[c.key] : undefined;
                                    return (
                                        <td key={c.key} className={`${c.numeric ? 'text-end font-monospace' : c.key === 'id' ? 'font-monospace' : ''} ${c.hidden ? 'is-hidden' : ''}`}>
                                            {r.hidden && at === 0 && <Hidden what='row' />}
                                            {place ? (
                                                <button
                                                    type='button'
                                                    className='btn btn-link btn-sm p-0 font-monospace'
                                                    title='Show it in the structure'
                                                    aria-label={`${value}: show it in the structure`}
                                                    onClick={() => onShowPlace!(place)}>
                                                    {value}
                                                </button>
                                            ) : files?.length && value ? (
                                                <button
                                                    type='button'
                                                    className={`btn btn-link btn-sm p-0 text-start font-monospace ${value.includes('(not in') ? 'link-secondary' : ''}`}
                                                    onClick={() => open(files)}>
                                                    {value}
                                                </button>
                                            ) : (
                                                value
                                            )}
                                        </td>
                                    );
                                })}
                            </tr>
                        ))}
                    </tbody>
                </Table>
            </ScrollArea>
            {visible.length > shown && (
                <Button size='sm' variant='outline-light' className='mt-2' onClick={() => setShown((n) => n + PAGE)}>
                    Show {Math.min(PAGE, visible.length - shown)} more of {visible.length - shown}
                </Button>
            )}
            {!visible.length && <Muted>Nothing matches.</Muted>}
        </div>
    );
}
