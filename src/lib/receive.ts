/**
 * Takes a file from another page of the same site: .janus hands over an email's attachment this way. Nothing is
 * uploaded: the two tabs talk over a BroadcastChannel, which only pages of the same origin can join. (window.opener is
 * cut by this site's Cross-Origin-Opener-Policy, and fetching the other page's blob: URL by its connect-src.)
 *
 * The other page opens .chimera at #receive=<id>, with an id it made up, and they use the channel `chimera-open:<id>`:
 *   .chimera -> { type: 'ready' }        it's listening
 *   sender   -> { type: 'file', file }   a File: the name and the bytes
 *   .chimera -> { type: 'received' }     it has the file, so both close the channel
 *
 * The sender's half is .janus's frontend/src/lib/chimera.ts: change them together.
 */

/** How long the other page has to answer. It's listening before this one opens, so it answers at once or not at all. */
const GIVE_UP_AFTER = 5000;

/** The hand-over an address asks for, or null when it's an ordinary one. */
export function receiveId(address: string): string | null {
    const id = new URLSearchParams(new URL(address).hash.slice(1)).get('receive');
    return id && /^[\w-]{1,64}$/.test(id) ? id : null;
}

/**
 * Asks for the file, and calls back once: with it, or with null when none came in time.
 * Returns a function that stops waiting (the sender can then be asked again).
 */
export function receiveFile(id: string, done: (file: File | null) => void, giveUpAfter = GIVE_UP_AFTER): () => void {
    const channel = new BroadcastChannel(`chimera-open:${id}`);
    const stop = () => {
        clearTimeout(timer);
        channel.onmessage = null;
        channel.close();
    };
    const timer = setTimeout(() => {
        stop();
        done(null);
    }, giveUpAfter);
    channel.onmessage = ({ data }: MessageEvent<{ type?: unknown; file?: unknown } | null>) => {
        if (data?.type !== 'file' || !(data.file instanceof File)) return;
        channel.postMessage({ type: 'received' });
        stop();
        done(data.file);
    };
    channel.postMessage({ type: 'ready' });
    return stop;
}
