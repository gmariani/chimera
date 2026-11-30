/**
 * The built site requires Trusted Types and allows only this, the default policy (see the Content Security Policy in
 * vite.config.ts). The browser calls it whenever a plain string goes where Trusted Types guard, and it lets exactly two
 * scripts through, from the site's own origin: the parsing worker's, to start it, and the service worker's (sw.js), to
 * register it. Every other string, HTML or script, is refused, as there's no createHTML or createScript.
 */

/** The parsing worker's script as Vite names it (worker-<hash>.js built, worker.ts on the dev server), and sw.js. */
const WORKER = /\/(assets\/worker-[\w-]+\.js|src\/engine\/worker\.ts|sw\.js)$/;

interface TrustedTypesFactory {
    createPolicy(name: string, rules: { createScriptURL(url: string): string }): unknown;
    defaultPolicy: unknown;
}

/** Whether a script URL is the parsing worker's or the service worker's, from the page's own origin. */
export function isWorkerScript(url: string, page: string): boolean {
    const parsed = new URL(url, page);
    // A blob: URL reports its page's origin: only an ordinary address of the site's own counts.
    return /^https?:$/.test(parsed.protocol) && parsed.origin === new URL(page).origin && WORKER.test(parsed.pathname);
}

const factory = (globalThis as { trustedTypes?: TrustedTypesFactory }).trustedTypes;
if (factory && !factory.defaultPolicy) {
    factory.createPolicy('default', {
        createScriptURL(url) {
            if (isWorkerScript(url, location.href)) return url;
            throw new TypeError(`Trusted Types: only the parsing worker's own script may be loaded, not ${url}.`);
        },
    });
}
