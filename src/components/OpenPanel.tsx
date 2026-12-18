import { engine } from '../engine';
import { useRef, useState, type DragEvent } from 'react';
import { Alert, Button, Modal } from 'react-bootstrap';
import { FormatsCarousel } from './Formats';
import type { Incoming } from './LaunchHandler';
import { SectionBar } from './ui';
import { droppedEntries, folderFromDrop, folderFromInput, type OpenFolder } from '../lib/folder';
import type { OpenFile } from '../lib/inspect';
import { useLibrary } from '../lib/library';

// Whether the notice about the browser's "upload" prompt was seen: it's shown before the first folder is picked.
const FOLDER_NOTICE_KEY = 'chimera:folder-notice-seen';

function folderNoticeSeen(): boolean {
    try {
        return localStorage.getItem(FOLDER_NOTICE_KEY) === '1';
    } catch {
        return false;
    }
}

function markFolderNoticeSeen() {
    try {
        localStorage.setItem(FOLDER_NOTICE_KEY, '1');
    } catch {
        // Private mode or storage full: it's shown again next visit.
    }
}

/** Where a file or a folder comes in: dropped or picked from disk, or on its way from another page. Everything is read in the browser. */
export function OpenPanel({ incoming, onOpen, onOpenFolder }: { incoming: Incoming | null; onOpen: (file: OpenFile) => void; onOpenFolder: (folder: OpenFolder) => void }) {
    const [dragging, setDragging] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [reading, setReading] = useState<string | null>(null);
    const input = useRef<HTMLInputElement>(null);
    const folderInput = useRef<HTMLInputElement>(null);
    const [folderNotice, setFolderNotice] = useState(false);
    const pickFolder = () => (folderNoticeSeen() ? folderInput.current?.click() : setFolderNotice(true));
    const library = useLibrary();

    /** Opens the first file; any others are there for it to use, like a map's theater archive. */
    const load = async (files: FileList | File[] | null | undefined) => {
        const [file, ...others] = files ?? [];
        if (!file) return;
        setError(null);
        setReading(file.name);
        try {
            for (const other of others) await library.add(other.name, await engine.read(other));
            onOpen({
                name: file.name,
                knownName: file.name,
                data: await engine.read(file),
            });
        } catch (e) {
            setError(`Couldn't read ${file.name}: ${e instanceof Error ? e.message : String(e)}`);
        } finally {
            setReading(null);
        }
    };

    const drop = (event: DragEvent) => {
        event.preventDefault();
        setDragging(false);
        // Taken now: the browser empties the drop's lists once the event is over.
        const files = Array.from(event.dataTransfer.files);
        const entries = droppedEntries(event.dataTransfer.items);
        if (!entries.some((e) => e.isDirectory)) {
            void load(files);
            return;
        }
        setError(null);
        setReading('the folder');
        folderFromDrop(entries)
            .then((folder) => folder && onOpenFolder(folder))
            .catch((e: unknown) => setError(`Couldn't list the folder: ${e instanceof Error ? e.message : String(e)}`))
            .finally(() => setReading(null));
    };

    return (
        <main className='frame'>
            <section className='frame-section'>
                <SectionBar index='01' title='Open'>
                    <span className='privacy-note'>
                        <i className='bi bi-shield-lock-fill' /> Read in your browser · never uploaded
                    </span>
                </SectionBar>
                <div
                    className={`drop-zone frame-pad ${dragging ? 'drop-zone--active' : ''}`}
                    onDragOver={(e) => {
                        e.preventDefault();
                        setDragging(true);
                    }}
                    onDragLeave={() => setDragging(false)}
                    onDrop={drop}>
                    <h1 className='display-4 bd-title mb-3'>.chimera</h1>
                    <p className='lead text-body-secondary mb-4'>
                        Drop a file here to see how it's put together: every field, what it means, and the bytes behind it. Archives open up so you can look inside each file they hold, and pull any of
                        it out.
                    </p>

                    {(error ?? incoming?.problem) && <Alert variant='warning'>{error ?? incoming?.problem}</Alert>}

                    <button type='button' className='drop-target' onClick={() => input.current?.click()}>
                        <i className='bi bi-file-earmark-arrow-down display-4 d-block mb-2' />
                        {reading ? <>Reading {reading}…</> : incoming?.waiting ? <>Opening the file from the other page…</> : <>Drop a file or a folder, or click to choose a file</>}
                    </button>

                    <div className='d-flex flex-wrap gap-2 mt-3 align-items-center'>
                        <Button variant='primary' onClick={() => input.current?.click()}>
                            <i className='bi bi-file-earmark me-1' /> Open file…
                        </Button>
                        <Button variant='outline-light' onClick={pickFolder}>
                            <i className='bi bi-folder2-open me-1' /> Open folder…
                        </Button>
                        <span className='small text-body-secondary'>A folder's files are listed with their paths from it; each is read only when you open it.</span>
                    </div>
                    <input ref={input} type='file' multiple hidden onChange={(e) => void load(e.target.files).finally(() => (e.target.value = ''))} />
                    <Modal show={folderNotice} onHide={() => setFolderNotice(false)} centered>
                        <Modal.Header closeButton>
                            <Modal.Title className='h5'>Your browser may say “upload”</Modal.Title>
                        </Modal.Header>
                        <Modal.Body>
                            <p>
                                When a page asks for a folder, some browsers (Chrome and Edge among them) ask whether to <em>upload</em> its files to the site. That’s their wording for letting a page
                                read the files.
                            </p>
                            <p className='mb-0'>
                                Nothing is uploaded. .chimera has no server: it lists the folder’s files and reads each one, in your browser, only when you open it. Dropping a folder on the page works
                                without the question.
                            </p>
                        </Modal.Body>
                        <Modal.Footer>
                            <Button variant='outline-light' onClick={() => setFolderNotice(false)}>
                                Cancel
                            </Button>
                            <Button
                                variant='primary'
                                onClick={() => {
                                    markFolderNoticeSeen();
                                    setFolderNotice(false);
                                    folderInput.current?.click();
                                }}>
                                Choose a folder
                            </Button>
                        </Modal.Footer>
                    </Modal>
                    {/* webkitdirectory isn't in React's types; every browser .chimera runs in has it. */}
                    <input
                        ref={folderInput}
                        type='file'
                        hidden
                        {...{ webkitdirectory: '' }}
                        onChange={(e) => {
                            const folder = e.target.files && folderFromInput(e.target.files);
                            e.target.value = '';
                            if (folder) onOpenFolder(folder);
                        }}
                    />
                </div>
            </section>

            <section className='frame-section'>
                <FormatsCarousel />
            </section>

            <section className='frame-section'>
                <SectionBar index='03' title='Guide'></SectionBar>
                <div className='frame-pad'>
                    <h3 className='h3 mb-4'>How it works</h3>
                    <div className='tile-grid small guide'>
                        <div className='tile'>
                            <div className='tile-head'>
                                <h4>Open a file</h4>
                                <span>01</span>
                            </div>
                            <p>
                                Drop it above or choose it, or open a folder to go through its files one by one. It's recognized by what's in it, not by its name, and opens on a summary, a preview
                                where there is one, and its structure: every field, with its bytes highlighted in the hex view.
                            </p>
                        </div>
                        <div className='tile'>
                            <div className='tile-head'>
                                <h4>Look inside</h4>
                                <span>02</span>
                            </div>
                            <p>
                                An archive lists what it holds under Contents. Open any of those to look at it the same way, and use the trail at the top to go back. Save any file, or all of them as a
                                ZIP.
                            </p>
                        </div>
                        <div className='tile'>
                            <div className='tile-head'>
                                <h4>Alerts</h4>
                                <span>03</span>
                            </div>
                            <p>
                                Red means the file isn't what its name or first bytes say it is, or hides data past its end. Yellow is anything else the format's rules don't allow. When it could be
                                read another way, Open as shows it that way.
                            </p>
                        </div>
                        <div className='tile'>
                            <div className='tile-head'>
                                <h4>Other files</h4>
                                <span>04</span>
                            </div>
                            <p>
                                Some files need others: an archive's contents may draw on another archive. Drop them together and the first opens with the rest alongside it, or add them later under
                                Files in use. They stay for the session, and Open another keeps them.
                            </p>
                        </div>
                        <div className='tile'>
                            <div className='tile-head'>
                                <h4>Stop</h4>
                                <span>05</span>
                            </div>
                            <p>
                                Files are read in the background, so a broken or hostile one can't freeze the page. After a few seconds a Stop button appears, and after 30 seconds with no progress it
                                stops on its own. You still get the file's bytes, and it isn't read again until you reload.
                            </p>
                        </div>
                        <div className='tile'>
                            <div className='tile-head'>
                                <h4>Limits</h4>
                                <span>06</span>
                            </div>
                            <p>
                                Nothing is uploaded, so big files need memory in your browser (about twice their size). Anything it doesn't recognize opens in the hex view only. Some formats aren't
                                fully documented, so some of their fields are unnamed.
                            </p>
                        </div>
                    </div>
                </div>
            </section>
        </main>
    );
}
