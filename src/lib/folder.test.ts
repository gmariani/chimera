import { describe, expect, it } from 'vitest';
import { folderFromDrop, folderFromInput, MAX_FOLDER_FILES, namedIn } from './folder';

/** A File as <input webkitdirectory> gives it: its path from the folder picked, that folder's name first. */
function picked(path: string): File {
    const file = new File(['x'], path.slice(path.lastIndexOf('/') + 1));
    Object.defineProperty(file, 'webkitRelativePath', { value: path });
    return file;
}

/** A dropped file or folder, as the File and Directory Entries API has them: a folder hands out its entries in batches of `batch`, then an empty one. */
function fileEntry(name: string): FileSystemEntry {
    return { name, isFile: true, isDirectory: false, file: (ok: (f: File) => void) => ok(new File(['x'], name)) } as unknown as FileSystemEntry;
}
function dirEntry(name: string, kids: FileSystemEntry[], batch = 2): FileSystemEntry {
    return {
        name,
        isFile: false,
        isDirectory: true,
        createReader: () => {
            let at = 0;
            return {
                readEntries: (ok: (e: FileSystemEntry[]) => void) => {
                    ok(kids.slice(at, at + batch));
                    at += batch;
                },
            };
        },
    } as unknown as FileSystemEntry;
}

describe('Folders', () => {
    it('takes the folder’s own name off the paths a picked folder gives, and sorts them as a file manager does', () => {
        const folder = folderFromInput([picked('Music/b/10 Ten.mp3'), picked('Music/b/2 Two.mp3'), picked('Music/top.txt'), picked('Music/a/x.mp3')])!;
        expect(folder.name).toBe('Music');
        expect(folder.files.map((f) => f.path)).toEqual(['top.txt', 'a/x.mp3', 'b/2 Two.mp3', 'b/10 Ten.mp3']);
        expect(folder.cut).toBe(false);
        expect(folderFromInput([])).toBeNull();
    });

    it('lists a dropped folder, every batch of every folder in it', async () => {
        const folder = (await folderFromDrop([dirEntry('Album', [fileEntry('1.mp3'), fileEntry('2.mp3'), fileEntry('3.mp3'), dirEntry('Art', [fileEntry('cover.jpg')])])]))!;
        expect(folder.name).toBe('Album');
        expect(folder.files.map((f) => f.path)).toEqual(['1.mp3', '2.mp3', '3.mp3', 'Art/cover.jpg']);
    });

    it('gathers a folder dropped with other things under a name for the drop', async () => {
        const folder = (await folderFromDrop([fileEntry('loose.txt'), dirEntry('Box', [fileEntry('in.txt')])]))!;
        expect(folder.name).toBe('Dropped files');
        expect(folder.files.map((f) => f.path)).toEqual(['loose.txt', 'Box/in.txt']);
        expect(await folderFromDrop([fileEntry('only.txt')])).toBeNull();
    });

    it('stops listing at its limit, and says so', async () => {
        const many = Array.from({ length: MAX_FOLDER_FILES + 5 }, (_, i) => fileEntry(`${i}.bin`));
        const folder = (await folderFromDrop([dirEntry('Big', many, 1000)]))!;
        expect(folder.files.length).toBe(MAX_FOLDER_FILES);
        expect(folder.cut).toBe(true);
    });
});

describe('The files another looks for in its folder', () => {
    const files = ['Game/disc.cue', 'Game/Disc.BIN', 'Other/disc.bin', 'Data/palette.pal', 'A/track.wav', 'B/track.wav'].map((path) => ({ path, file: new File(['x'], path) }));
    const found = (path: string, ...names: string[]) => namedIn(files, path, names).map((f) => f.path);

    it('are those of the same folder first, whatever the case of their names', () => {
        expect(found('Game/disc.cue', 'disc.bin')).toEqual(['Game/Disc.BIN']);
        expect(found('Other/disc.cue', 'disc.bin')).toEqual(['Other/disc.bin']);
    });

    it('are from elsewhere only when there’s one of the name', () => {
        expect(found('Game/disc.cue', 'PALETTE.PAL', 'track.wav', 'none.bin')).toEqual(['Data/palette.pal']);
    });

    it('never include the file itself', () => {
        expect(found('Game/disc.cue', 'disc.cue')).toEqual([]);
    });
});
