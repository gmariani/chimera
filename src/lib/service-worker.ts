/**
 * Registers the service worker (sw.js, from src/pwa/service-worker.js), which keeps the site for working with no network
 * and makes it installable as an app. A new version takes over by itself (see the worker), so there's nothing more to do.
 */
export function startServiceWorker(): void {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('./sw.js').catch(() => {
        // No worker (a private window, or a browser that refuses one): the site works as before, online.
    });
}
