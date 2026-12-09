import { useMemo } from 'react';
import { Alert, Button, Form, Spinner } from 'react-bootstrap';
import { formatSize } from '../core/bytes';
import { folderOf, nameOf, type FolderFile, type OpenFolder } from '../lib/folder';
import { useRemembered, type ViewMemory } from '../lib/view-memory';
import { SectionBar } from './ui';

const PAGE = 500;

type SortKey = 'path' | 'size' | 'modified';

const n = (v: number) => v.toLocaleString('en-US');
const date = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' });

/** A folder's files, by their paths from it: find one and open it. Only names, sizes and dates are known until one is opened. */
export function FolderPanel({
    folder,
    memory,
    reading,
    error,
    onOpen,
}: {
    folder: OpenFolder;
    /** Where the filter and sort are kept while a file from the folder is open. */
    memory: ViewMemory;
    /** The path of the file being read, while it is. */
    reading: string | null;
    error: string | null;
    onOpen: (file: FolderFile) => void;
}) {
    const [filter, setFilter] = useRemembered(memory, 'filter', '');
    const [within, setWithin] = useRemembered(memory, 'within', '');
    const [sort, setSort] = useRemembered<{ key: SortKey; descending: boolean }>(memory, 'sort', { key: 'path', descending: false });
    const [shown, setShown] = useRemembered(memory, 'shown', PAGE);
    const folders = useMemo(() => [...new Set(folder.files.map((f) => folderOf(f.path)))].filter(Boolean), [folder]);
    const total = useMemo(() => folder.files.reduce((s, f) => s + f.file.size, 0), [folder]);

    const rows = useMemo(() => {
        const needle = filter.trim().toLowerCase();
        // The files come sorted by path; the other orders keep it among equals.
        const list = folder.files.filter((f) => (!within || f.path.startsWith(`${within}/`)) && (!needle || f.path.toLowerCase().includes(needle)));
        if (sort.key !== 'path') list.sort((a, b) => (sort.key === 'size' ? a.file.size - b.file.size : a.file.lastModified - b.file.lastModified));
        if (sort.descending) list.reverse();
        return list;
    }, [folder, filter, within, sort]);

    const header = (key: SortKey, label: string, className = '') => (
        <th
            className={`sortable ${className}`}
            onClick={() => setSort((s) => ({ key, descending: s.key === key ? !s.descending : false }))}
            aria-sort={sort.key === key ? (sort.descending ? 'descending' : 'ascending') : undefined}>
            {label}
            {sort.key === key && <i className={`bi ms-1 ${sort.descending ? 'bi-caret-down-fill' : 'bi-caret-up-fill'}`} />}
        </th>
    );

    return (
        <main className='frame bd-content'>
            <section className='frame-section'>
                <SectionBar index='01' title='Folder'>
                    <span className='privacy-note'>
                        <i className='bi bi-shield-lock-fill' /> Read in your browser · never uploaded
                    </span>
                </SectionBar>
                <div className='frame-pad'>
                    <h1 className='display-6 bd-title mb-1 text-break'>
                        <i className='bi bi-folder2-open me-2' />
                        {folder.name}
                    </h1>
                    <p className='text-body-secondary'>
                        {n(folder.files.length)} file{folder.files.length === 1 ? '' : 's'}
                        {folders.length > 0 && ` in ${n(folders.length + 1)} folders`} · {formatSize(total)}
                    </p>
                    {folder.cut && <Alert variant='warning'>Only the first {n(folder.files.length)} files are listed: open a folder further down to see the rest.</Alert>}
                    {error && <Alert variant='warning'>{error}</Alert>}

                    <div className='d-flex flex-wrap gap-2 align-items-center mb-3'>
                        <Form.Control className='contents-filter' placeholder='Filter by name or path' value={filter} onChange={(e) => setFilter(e.target.value)} />
                        {folders.length > 0 && (
                            <Form.Select className='contents-type' value={within} onChange={(e) => setWithin(e.target.value)} aria-label='Folder'>
                                <option value=''>All folders</option>
                                {folders.map((f) => (
                                    <option key={f} value={f}>
                                        {f}
                                    </option>
                                ))}
                            </Form.Select>
                        )}
                        {reading && (
                            <span className='text-body-secondary'>
                                <Spinner animation='border' size='sm' className='me-2' />
                                Reading {nameOf(reading)}…
                            </span>
                        )}
                    </div>

                    <div className='table-responsive'>
                        <table className='table table-sm table-hover align-middle contents-table'>
                            <thead>
                                <tr>
                                    {header('path', 'Name')}
                                    {header('size', 'Size', 'text-end')}
                                    {header('modified', 'Modified', 'text-end')}
                                </tr>
                            </thead>
                            <tbody>
                                {rows.slice(0, shown).map((f) => (
                                    <tr key={f.path} className='contents-row'>
                                        <td>
                                            <button
                                                type='button'
                                                className='btn btn-link p-0 text-reset text-decoration-none entry-name text-start'
                                                disabled={reading !== null}
                                                onClick={() => onOpen(f)}
                                                aria-label={`Open ${f.path}`}>
                                                {folderOf(f.path) && <span className='text-body-secondary'>{folderOf(f.path)}/</span>}
                                                {nameOf(f.path)}
                                            </button>
                                        </td>
                                        <td className='text-end text-nowrap'>{formatSize(f.file.size)}</td>
                                        <td className='text-end text-nowrap text-body-secondary'>{date.format(f.file.lastModified)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    {rows.length > shown && (
                        <Button variant='link' onClick={() => setShown((v) => v + PAGE)}>
                            Show {n(Math.min(PAGE, rows.length - shown))} more of {n(rows.length - shown)}
                        </Button>
                    )}
                    {rows.length === 0 && <p className='text-body-secondary'>{folder.files.length ? 'Nothing matches.' : 'The folder is empty.'}</p>}
                </div>
            </section>
        </main>
    );
}
