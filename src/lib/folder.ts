/**
 * A folder the user opened: the files in it and in the folders inside it, each with its path from the folder. A page
 * is never told where a file is on disk; a folder picked or dropped is the one place it's told a path, and only from
 * the folder down. Nothing is read here but names, sizes and dates: a file's bytes are read when it's opened.
 */

/** At most this many files are listed from one folder (a whole disk's worth would take minutes to list). */
export const MAX_FOLDER_FILES = 50_000;

export interface FolderFile {
    /** Its path from the folder, with "/" between folders: "Escaflowne OST 2/04 Charm.mp3". */
    path: string;
    file: File;
}

export interface OpenFolder {
    /** The folder's own name, or a name for several things dropped together. */
    name: string;
    /** Sorted by path, folders before the files after them as a file manager lists them. */
    files: FolderFile[];
    /** Whether files were left out, past MAX_FOLDER_FILES. */
    cut: boolean;
}

/** The folder a path is in ("" for the top), and its name. */
export const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
export const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/**
 * The folder's files that go by these names, for the one at `path` that looked for them (a cue sheet's .bin, a map's
 * tiles): the one in the same folder, or else the only one there is. Of several elsewhere, none can be told to be right.
 */
export function namedIn(files: FolderFile[], path: string, names: readonly string[]): FolderFile[] {
    const wanted = new Map<string, FolderFile[]>(names.map((n) => [n.toLowerCase(), []]));
    for (const f of files) if (f.path !== path) wanted.get(nameOf(f.path).toLowerCase())?.push(f);
    return [...wanted.values()].flatMap((found) => found.find((f) => folderOf(f.path) === folderOf(path)) ?? (found.length === 1 ? found : []));
}

const collator = new Intl.Collator('en-US', { numeric: true, sensitivity: 'base' });

/** By folder, then by name, numbers in order ("2" before "10"). */
export function byPath(a: FolderFile, b: FolderFile): number {
    return collator.compare(folderOf(a.path), folderOf(b.path)) || collator.compare(nameOf(a.path), nameOf(b.path));
}

function made(name: string, files: FolderFile[], cut: boolean): OpenFolder {
    return { name, files: files.sort(byPath), cut };
}

/**
 * From an <input webkitdirectory>: each file's webkitRelativePath starts with the folder's name ("Music/Seatbelts/04
 * Charm.mp3"), which is taken off.
 */
export function folderFromInput(list: FileList | File[]): OpenFolder | null {
    const all = Array.from(list);
    if (!all.length) return null;
    const first = all[0].webkitRelativePath || all[0].name;
    const name = first.includes('/') ? first.slice(0, first.indexOf('/')) : 'Folder';
    const files = all.slice(0, MAX_FOLDER_FILES).map((file) => {
        const path = file.webkitRelativePath || file.name;
        return { path: path.startsWith(`${name}/`) ? path.slice(name.length + 1) : path, file };
    });
    return made(name, files, all.length > MAX_FOLDER_FILES);
}

/** The entries of a drop, taken while the drop event lasts (the browser empties its list after). */
export function droppedEntries(items: DataTransferItemList): FileSystemEntry[] {
    return Array.from(items)
        .map((item) => (item.kind === 'file' ? item.webkitGetAsEntry() : null))
        .filter((e): e is FileSystemEntry => e !== null);
}

const isDirectory = (e: FileSystemEntry): e is FileSystemDirectoryEntry => e.isDirectory;
const isFile = (e: FileSystemEntry): e is FileSystemFileEntry => e.isFile;

/** Everything in a directory: readEntries gives a batch at a time (100 in Chromium), and an empty one at the end. */
async function children(dir: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
    const reader = dir.createReader();
    const out: FileSystemEntry[] = [];
    for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length || out.length + batch.length > MAX_FOLDER_FILES) return out.concat(batch);
        out.push(...batch);
    }
}

/**
 * A drop with a folder in it, as a folder: one folder is opened as itself; a folder dropped with other things gives
 * a folder named for the drop, holding them all. Null when no folder was dropped. Unreadable folders are left out.
 */
export async function folderFromDrop(entries: FileSystemEntry[]): Promise<OpenFolder | null> {
    if (!entries.some(isDirectory)) return null;
    const single = entries.length === 1 ? entries[0] : null;
    const files: FolderFile[] = [];
    let cut = false;
    // Paths are kept from the folder opened, without it: a single folder's own name isn't part of them.
    const queue: [FileSystemEntry, string][] = single && isDirectory(single) ? (await children(single).catch(() => [])).map((e) => [e, e.name]) : entries.map((e) => [e, e.name]);
    for (let i = 0; i < queue.length; i++) {
        const [entry, path] = queue[i];
        if (files.length >= MAX_FOLDER_FILES) {
            cut = true;
            break;
        }
        if (isFile(entry)) {
            const file = await new Promise<File | null>((resolve) => entry.file(resolve, () => resolve(null)));
            if (file) files.push({ path, file });
        } else if (isDirectory(entry)) {
            for (const child of await children(entry).catch(() => [])) queue.push([child, `${path}/${child.name}`]);
        }
    }
    return made(single?.name ?? 'Dropped files', files, cut);
}
