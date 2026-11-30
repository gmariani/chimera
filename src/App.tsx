import { useEffect, useState } from 'react';
import { EngineNotices } from './components/EngineNotices';
import { SectionBar } from './components/ui';
import { FilesPanel } from './components/FilesPanel';
import { Footer } from './components/Footer';
import { Inspector } from './components/Inspector';
import { LaunchHandler } from './components/LaunchHandler';
import { OpenPanel } from './components/OpenPanel';
import { TopBar } from './components/TopBar';
import type { OpenFile } from './lib/inspect';
import { LibraryProvider } from './lib/library';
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

export function App() {
    /** The opened file, then each file opened from inside the one before. */
    const [trail, setTrail] = useState<OpenFile[]>([]);
    const [names, setNames] = useState<string[]>(storedNames);
    const [showFiles, setShowFiles] = useState(false);
    const current = trail.at(-1);
    // Each opened file's page settings, so going back to it restores them.
    // Made once and kept for the page's life (a ref couldn't be read while rendering).
    const [memories] = useState(() => new WeakMap<OpenFile, ViewMemory>());
    const memoryOf = (file: OpenFile) => {
        if (!memories.has(file)) memories.set(file, new Map());
        return memories.get(file)!;
    };

    useEffect(() => {
        document.title = current ? `${current.name} — .chimera` : '.chimera';
        window.scrollTo(0, 0);
    }, [current]);

    const updateNames = (next: string[]) => {
        setNames(next);
        storeNames(next);
    };

    return (
        <LibraryProvider names={names}>
            <PaletteProvider>
                <div className='page'>
                    <LaunchHandler onOpen={(file) => setTrail([file])} />
                    <TopBar onNew={current ? () => setTrail([]) : undefined} onShowFiles={() => setShowFiles(true)} />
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
                                    trail.length > 1 ? (
                                        <nav aria-label='Where this file came from' className='d-inline'>
                                            <ol className='breadcrumb'>
                                                {trail.map((file, i) => (
                                                    <li key={i} className={`breadcrumb-item ${i === trail.length - 1 ? 'active' : ''}`} aria-current={i === trail.length - 1 ? 'page' : undefined}>
                                                        {i === trail.length - 1 ? (
                                                            file.name
                                                        ) : (
                                                            <button type='button' className='btn btn-link p-0' onClick={() => setTrail((t) => t.slice(0, i + 1))}>
                                                                {file.name}
                                                            </button>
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
                            </SectionBar>
                            <Inspector
                                key={`${trail.length}${current.name}${current.as ?? ''}`}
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
                                onNames={updateNames}
                            />
                        </main>
                    ) : (
                        <OpenPanel onOpen={(file) => setTrail([file])} />
                    )}
                    <Footer />
                </div>
            </PaletteProvider>
        </LibraryProvider>
    );
}
