import { engine } from '../engine';
import { useEffect } from 'react';
import type { OpenFile } from '../lib/inspect';
import { useLibrary } from '../lib/library';

/** What the Launch Queue hands over: the files the app was opened with, from the system's file manager. */
interface LaunchParams {
    files: readonly FileSystemFileHandle[];
}
interface LaunchQueue {
    setConsumer(consumer: (params: LaunchParams) => void): void;
}

/**
 * Opens the files .chimera was launched with as an installed app ("Open with" in the system's file manager; see
 * src/lib/app-manifest.ts): the first as if dropped, the rest kept for it to use, as dropping several does.
 */
export function LaunchHandler({ onOpen }: { onOpen: (file: OpenFile) => void }) {
    const library = useLibrary();
    useEffect(() => {
        const queue = (window as { launchQueue?: LaunchQueue }).launchQueue;
        queue?.setConsumer(async ({ files }) => {
            const [first, ...others] = await Promise.all(files.map((handle) => handle.getFile()));
            if (!first) return;
            for (const other of others) await library.add(other.name, await engine.read(other));
            onOpen({ name: first.name, knownName: first.name, data: await engine.read(first) });
        });
        // Set once: the queue keeps its consumer, and hands it every launch after.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return null;
}
