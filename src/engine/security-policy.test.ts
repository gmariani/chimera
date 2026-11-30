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

    it('lets the service worker fetch the site’s own files to keep them, and nothing else', () => {
        expect(serviceWorker).toBe("default-src 'none'; connect-src 'self'");
        expect(htaccess).toMatch(/<FilesMatch "\^sw\\\.js\$">/);
    });
});
