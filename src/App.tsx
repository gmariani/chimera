import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from 'react-bootstrap';
import { engine } from './engine';
import { EngineNotices } from './components/EngineNotices';
import { SectionBar } from './components/ui';
import { FilesPanel } from './components/FilesPanel';
import { FolderPanel } from './components/FolderPanel';
import { Footer } from './components/Footer';
import { Inspector } from './components/Inspector';
import { LaunchHandler, type Incoming } from './components/LaunchHandler';
import { OpenPanel } from './components/OpenPanel';
import { SupportNotice } from './components/SupportNotice';
import { TopBar } from './components/TopBar';
import { folderOf, namedIn, nameOf, type FolderFile, type OpenFolder } from './lib/folder';
import type { OpenFile } from './lib/inspect';
import { LibraryProvider, useLibrary } from './lib/library';
import { PaletteProvider } from './lib/palettes';
import type { ViewMemory } from './lib/view-memory';

// File names the user loaded for MIX archives. Kept between visits; the files themselves never are.
const NAMES_KEY = 'chimera:names';

function storedNames(): string[] {
    try {
        return JSON.parse(localStorage.getItem(NAMES_KEY) ?? '[]');
    } catch {
        return [];
    }
}

function storeNames(names: string[]) {
    try {
        localStorage.setItem(NAMES_KEY, JSON.stringify(names));
    } catch {
        // Private mode or storage full: the names last until the tab closes.
    }
}

const NONE: readonly string[] = [];

/** The most files added from a folder for one file, which may name any number. */
const MOST_COMPANIONS = 500;

/**
 * A file opened from a folder is in the files in use while it's open, as any opened file is, and so are the folder's
 * files it looked for and didn't find (`missing`: a cue sheet's .bin). Moving on to another file of the folder takes
 * them out, so looking through a folder doesn't keep every file looked at.
 */
function FolderFilesInUse({ root, folder, missing }: { root: OpenFile | undefined; folder: OpenFolder | null; missing: readonly string[] }) {
    const { addAll, idOf, remove } = useLibrary();
    const last = useRef<OpenFile | undefined>(undefined);
    /** What was read from the folder for the open file, by path: each only once, so one the user takes out stays out. */
    const brought = useRef(new Map<string, Uint8Array | null>());
    useEffect(() => {
        const before = last.current;
        last.current = root;
        if (before === root || (before && before.data === root?.data)) return;
        const done = [...brought.current.values()];
        brought.current = new Map();
        for (const data of [before?.path === undefined ? null : before.data, ...done]) {
            const id = data && idOf(data);
            if (id) remove(id);
        }
    }, [root, idOf, remove]);

    useEffect(() => {
        if (!folder || root?.path === undefined || !missing.length) return;
        const mine = brought.current;
        const found = namedIn(folder.files, root.path, missing)
            .filter((f) => !mine.has(f.path))
            .slice(0, Math.max(0, MOST_COMPANIONS - mine.size));
        if (!found.length) return;
        for (const f of found) mine.set(f.path, null);
        void (async () => {
            const files: { name: string; data: Uint8Array }[] = [];
            for (const f of found) {
                // One that can't be read stays among those not found.
                const data = await engine.read(f.file).catch(() => null);
                if (brought.current !== mine) return;
                if (!data) continue;
                mine.set(f.path, data);
                files.push({ name: nameOf(f.path), data });
            }
            await addAll(files);
            // Another file was opened while these were going in.
            if (brought.current === mine) return;
            for (const { data } of files) {
                const id = idOf(data);
                if (id) remove(id);
            }
        })();
    }, [root, folder, missing, addAll, idOf, remove]);
    return null;
}

export function App() {
    /** The opened file, then each file opened from inside the one before. */
    const [trail, setTrail] = useState<OpenFile[]>([]);
    const [names, setNames] = useState<string[]>(storedNames);
    const [showFiles, setShowFiles] = useState(false);
    /** The folder opened, if one was: its files are listed when no file is open, and the trail starts from it. */
    const [folder, setFolder] = useState<OpenFolder | null>(null);
    /** A file coming from another page of the site, while it's on its way or when it didn't come. */
    const [incoming, setIncoming] = useState<Incoming | null>(null);
    const [reading, setReading] = useState<string | null>(null);
    const [folderError, setFolderError] = useState<string | null>(null);
    /** The files looked for and not found, by the open one or one inside it, and which file that was. */
    const [missing, setMissing] = useState<{ root: OpenFile | undefined; names: readonly string[] }>({ root: undefined, names: NONE });
    const root = trail[0];
    const noteMissing = useCallback((names: readonly string[]) => setMissing({ root, names }), [root]);
    const [folderMemory, setFolderMemory] = useState<ViewMemory>(() => new Map());
    const current = trail.at(-1);
    // The file the trail starts from is the folder's when it has a path in it.
    const inFolder = folder && trail[0]?.path !== undefined ? folder : null;
    const place = inFolder ? folder!.files.findIndex((f) => f.path === trail[0].path) : -1;
    // Each opened file's page settings, so going back to it restores them.
    // Made once and kept for the page's life (a ref couldn't be read while rendering).
    const [memories] = useState(() => new WeakMap<OpenFile, ViewMemory>());
    const memoryOf = (file: OpenFile) => {
        if (!memories.has(file)) memories.set(file, new Map());
        return memories.get(file)!;
    };

    useEffect(() => {
        // A file from a folder says which folder it's in, so tabs of files of the same name can be told apart.
        const where = folder && trail[0]?.path !== undefined ? [folder.name, folderOf(trail[0].path)].filter(Boolean).join('/') : '';
        document.title = current ? `${current.name}${where ? ` — ${where}` : ''} — .chimera` : folder ? `${folder.name} — .chimera` : '.chimera';
        window.scrollTo(0, 0);
    }, [current, folder, trail]);

    const openFolder = (opened: OpenFolder) => {
        setFolder(opened);
        setFolderMemory(new Map());
        setFolderError(null);
        setTrail([]);
    };

    /** Reads a file of the folder and opens it. */
    const openFromFolder = async (f: FolderFile) => {
        setReading(f.path);
        setFolderError(null);
        try {
            const data = await engine.read(f.file);
            setTrail([{ name: nameOf(f.path), knownName: nameOf(f.path), data, path: f.path }]);
        } catch (e) {
            setFolderError(`Couldn't read ${f.path}: ${e instanceof Error ? e.message : String(e)}`);
            setTrail([]);
        } finally {
            setReading(null);
        }
    };

    /** Where the open file is: the folder and the folders in it, then each file it was opened from. */
    const crumbs: { label: string; go?: () => void }[] = [
        ...(inFolder
            ? [
                  { label: inFolder.name, go: () => setTrail([]) },
                  ...folderOf(trail[0].path!)
                      .split('/')
                      .filter(Boolean)
                      .map((part, i, parts) => ({
                          label: part,
                          go: () => {
                              folderMemory.set('within', parts.slice(0, i + 1).join('/'));
                              folderMemory.set('filter', '');
                              setTrail([]);
                          },
                      })),
              ]
            : []),
        ...trail.map((file, i) => ({ label: file.name, go: i < trail.length - 1 ? () => setTrail((t) => t.slice(0, i + 1)) : undefined })),
    ];

    const updateNames = (next: string[]) => {
        setNames(next);
        storeNames(next);
    };

    return (
        <LibraryProvider names={names}>
            <PaletteProvider>
                <div className='page'>
                    <LaunchHandler onOpen={(file) => setTrail([file])} onIncoming={setIncoming} />
                    <FolderFilesInUse root={trail[0]} folder={inFolder} missing={missing.root === root ? missing.names : NONE} />
                    <TopBar
                        onNew={
                            current || folder
                                ? () => {
                                      setTrail([]);
                                      setFolder(null);
                                      setIncoming(null);
                                  }
                                : undefined
                        }
                        onShowFiles={() => setShowFiles(true)}
                    />
                    <FilesPanel
                        show={showFiles}
                        onHide={() => setShowFiles(false)}
                        onOpen={(file) => {
                            // The file that's open already, from the top: back to it; anything else opens on its own.
                            setTrail((t) => (t[0]?.data === file.data ? [t[0]] : [file]));
                            setShowFiles(false);
                        }}
                    />
                    <EngineNotices />
                    {current ? (
                        <main className='frame bd-content'>
                            <SectionBar
                                index='01'
                                title={
                                    crumbs.length > 1 ? (
                                        <nav aria-label='Where this file came from' className='d-inline'>
                                            <ol className='breadcrumb'>
                                                {crumbs.map((c, i) => (
                                                    <li key={i} className={`breadcrumb-item ${c.go ? '' : 'active'}`} aria-current={c.go ? undefined : 'page'}>
                                                        {c.go ? (
                                                            <button type='button' className='btn btn-link p-0' onClick={c.go}>
                                                                {c.label}
                                                            </button>
                                                        ) : (
                                                            c.label
                                                        )}
                                                    </li>
                                                ))}
                                            </ol>
                                        </nav>
                                    ) : (
                                        'File'
                                    )
                                }>
                                {trail.length > 1 && `${trail.length - 1} level${trail.length > 2 ? 's' : ''} in`}
                                {inFolder && trail.length === 1 && place >= 0 && (
                                    <span className='folder-steps'>
                                        <Button
                                            size='sm'
                                            variant='outline-light'
                                            disabled={place === 0 || reading !== null}
                                            onClick={() => void openFromFolder(inFolder.files[place - 1])}
                                            aria-label='Previous file in the folder'>
                                            <i className='bi bi-chevron-left' />
                                        </Button>
                                        <span>
                                            {(place + 1).toLocaleString('en-US')} of {inFolder.files.length.toLocaleString('en-US')}
                                        </span>
                                        <Button
                                            size='sm'
                                            variant='outline-light'
                                            disabled={place === inFolder.files.length - 1 || reading !== null}
                                            onClick={() => void openFromFolder(inFolder.files[place + 1])}
                                            aria-label='Next file in the folder'>
                                            <i className='bi bi-chevron-right' />
                                        </Button>
                                    </span>
                                )}
                            </SectionBar>
                            <Inspector
                                key={`${trail.length}${trail[0].path ?? ''}${current.name}${current.as ?? ''}`}
                                file={current}
                                root={trail.length === 1}
                                near={
                                    trail.length > 1
                                        ? trail
                                              .slice(0, -1)
                                              .map((f) => f.name)
                                              .join(' › ')
                                        : undefined
                                }
                                names={names}
                                memory={memoryOf(current)}
                                onShowFiles={() => setShowFiles(true)}
                                onOpen={(file) => setTrail((t) => [...t, file])}
                                onOpenAs={(as) => setTrail((t) => [...t.slice(0, -1), { ...t[t.length - 1], as }])}
                                onPassword={(password) => setTrail((t) => [...t.slice(0, -1), { ...t[t.length - 1], password }])}
                                onNames={updateNames}
                                onMissing={noteMissing}
                            />
                        </main>
                    ) : folder ? (
                        <FolderPanel folder={folder} memory={folderMemory} reading={reading} error={folderError} onOpen={(f) => void openFromFolder(f)} />
                    ) : (
                        <OpenPanel incoming={incoming} onOpen={(file) => setTrail([file])} onOpenFolder={openFolder} />
                    )}
                    <Footer />
                    <SupportNotice opened={trail[0]} />
                </div>
            </PaletteProvider>
        </LibraryProvider>
    );
}
