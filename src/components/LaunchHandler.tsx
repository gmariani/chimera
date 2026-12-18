import { engine } from '../engine';
import { useEffect } from 'react';
import type { OpenFile } from '../lib/inspect';
import { useLibrary } from '../lib/library';
import { receiveFile, receiveId } from '../lib/receive';

/** What the Launch Queue hands over: the files the app was opened with, from the system's file manager, or a link. */
interface LaunchParams {
    files: readonly FileSystemFileHandle[];
    targetURL?: string | null;
}
interface LaunchQueue {
    setConsumer(consumer: (params: LaunchParams) => void): void;
}

/** A file on its way from another page: being waited for, or what went wrong. */
export interface Incoming {
    waiting: boolean;
    problem: string | null;
}

/**
 * Opens what .chimera was launched with:
 * - files, as an installed app ("Open with" in the system's file manager; see src/lib/app-manifest.ts): the first as if
 *   dropped, the rest kept for it to use, as dropping several does;
 * - a file from another page of the site, such as an email's attachment from .janus (see src/lib/receive.ts).
 */
export function LaunchHandler({ onOpen, onIncoming }: { onOpen: (file: OpenFile) => void; onIncoming: (incoming: Incoming | null) => void }) {
    const library = useLibrary();
    useEffect(() => {
        /** The hand-overs asked for, with what stops each. */
        const asked = new Map<string, () => void>();

        const receive = (id: string) => {
            // An installed app's first page gets its address twice: as its own, and from the Launch Queue.
            if (asked.has(id)) return;
            onIncoming({ waiting: true, problem: null });
            const stop = receiveFile(id, async (file) => {
                // It works once, so it isn't left in the address to be reloaded or bookmarked.
                if (receiveId(location.href) === id) history.replaceState(history.state, '', location.pathname + location.search);
                if (!file) {
                    onIncoming({ waiting: false, problem: 'The file from the other page didn’t arrive. Open it from there again, or save it and drop it here.' });
                    return;
                }
                try {
                    onOpen({ name: file.name, knownName: file.name, data: await engine.read(file) });
                    onIncoming(null);
                } catch (e) {
                    onIncoming({ waiting: false, problem: `Couldn't read ${file.name}: ${e instanceof Error ? e.message : String(e)}` });
                }
            });
            asked.set(id, stop);
        };

        const queue = (window as { launchQueue?: LaunchQueue }).launchQueue;
        queue?.setConsumer(async ({ files, targetURL }) => {
            // A link to the app while it's open may come here, to the open window, without changing its address.
            const id = targetURL ? receiveId(targetURL) : null;
            if (id) receive(id);
            const [first, ...others] = await Promise.all(files.map((handle) => handle.getFile()));
            if (!first) return;
            for (const other of others) await library.add(other.name, await engine.read(other));
            onOpen({ name: first.name, knownName: first.name, data: await engine.read(first) });
        });

        const id = receiveId(location.href);
        if (id) receive(id);
        return () => {
            for (const stop of asked.values()) stop();
        };
        // Set once: the queue keeps its consumer, and hands it every launch after.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return null;
}
