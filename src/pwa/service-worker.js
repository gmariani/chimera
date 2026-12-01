/* global PRECACHE, VERSION */
/**
 * .chimera's service worker (built as sw.js beside index.html): it keeps the whole site, so the app opens and reads
 * files with no network. The build puts two constants before this: PRECACHE, every file the build wrote (relative to
 * the site), and VERSION, which changes with them, so a new build is a new worker.
 *
 * A new version takes over as soon as it has kept every file, and the next page load is the new version. The version
 * before it is kept too, and files are looked for in both: a window still open on the old version finds the old
 * version's files when it loads a reader it hadn't yet. Older versions are deleted. Only the site's own GET requests
 * are answered; .chimera makes no others. The Flash player (flash/: Ruffle, 29 MB) isn't kept: it's fetched when a movie
 * is played, and its page is its own.
 */

const CACHE = `chimera-${VERSION}`;

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches
            .open(CACHE)
            .then((cache) => cache.addAll(PRECACHE))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches
            .keys()
            .then((keys) => {
                // The caches in the order they were made: keep this version's, and the one just before it.
                const older = keys.filter((key) => key.startsWith('chimera-') && key !== CACHE);
                return Promise.all(older.slice(0, -1).map((key) => caches.delete(key)));
            })
            .then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (event) => {
    const request = event.request;
    const url = new URL(request.url);
    if (request.method !== 'GET' || url.origin !== self.location.origin) return;
    // The Flash player (flash/), from the server: it isn't kept, and its page is its own, not the app's.
    if (url.href.startsWith(new URL('./flash/', self.registration.scope).href)) return;
    event.respondWith(
        (async () => {
            // The page, however it's asked for (./, ./index.html, a launch with files): this version's.
            if (request.mode === 'navigate') return (await (await caches.open(CACHE)).match(new URL('./', self.registration.scope).href)) ?? fetch(request);
            // Anything else from this version, or the one before (a window still open on it).
            return (await caches.match(request)) ?? fetch(request);
        })()
    );
});
