import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_SECURITY_POLICY } from '../../vite.config';

/** The policies public/.htaccess sends, in order: the page's, then the worker's. */
const htaccess = readFileSync(join(__dirname, '../../public/.htaccess'), 'utf8');
const [page, worker, serviceWorker] = [...htaccess.matchAll(/Header always set Content-Security-Policy "([^"]+)"/g)].map((m) => m[1]);

describe('the security policy, in the page and in the server’s headers', () => {
    it('sends the page the same policy as its <meta> tag, with frame-ancestors, which only a header can set', () => {
        expect(page).toBe(`${CONTENT_SECURITY_POLICY}; frame-ancestors 'none'`);
    });

    it('lets the worker run its parsers and the Bink decoder’s WebAssembly, and nothing else', () => {
        expect(worker).toBe("default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; require-trusted-types-for 'script'; trusted-types 'none'");
        expect(htaccess).toMatch(/<FilesMatch "\^worker-\[\\w-\]\+\\\.js\$">/);
    });

    it('sends the Flash player’s frame the same policy as its <meta> tag, framed only by .chimera, its WebAssembly fetchable from its opaque origin', () => {
        const flashHtaccess = readFileSync(join(__dirname, '../flash/.htaccess'), 'utf8');
        const header = /Header always set Content-Security-Policy "([^"]+)"/.exec(flashHtaccess)![1];
        const meta = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(readFileSync(join(__dirname, '../flash/index.html'), 'utf8'))![1];
        expect(header).toBe(`${meta}; frame-ancestors 'self'`);
        // No eval (Ruffle's ExternalInterface would use it), no requests but to the site, no frames or forms.
        expect(meta).toBe(
            "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; style-src 'unsafe-inline'; img-src data: blob:; media-src blob:; base-uri 'none'; form-action 'none'"
        );
        expect(flashHtaccess).toMatch(/<FilesMatch "\\\.wasm\$">\s+Header always set Access-Control-Allow-Origin "\*"/);
        // And the page may frame it, and nothing else.
        expect(CONTENT_SECURITY_POLICY).toContain("frame-src 'self'");
    });

    it('lets the service worker fetch the site’s own files to keep them, and nothing else', () => {
        expect(serviceWorker).toBe("default-src 'none'; connect-src 'self'");
        expect(htaccess).toMatch(/<FilesMatch "\^sw\\\.js\$">/);
    });
});
