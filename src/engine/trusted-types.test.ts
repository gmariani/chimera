import { describe, expect, it } from 'vitest';
import { isWorkerScript } from './trusted-types';

describe('the Trusted Types default policy', () => {
    const page = 'https://example.com/projects/chimera/';
    it('lets the parsing worker’s own script through, built or on the dev server, and the service worker’s', () => {
        expect(isWorkerScript('./assets/worker-B9oTThgn.js', page)).toBe(true);
        expect(isWorkerScript('http://localhost:5173/src/engine/worker.ts?worker_file&type=module', 'http://localhost:5173/')).toBe(true);
        // And the service worker's, beside the page.
        expect(isWorkerScript('./sw.js', page)).toBe(true);
    });

    it('refuses any other script: another of the site’s, another origin’s, or one made from data', () => {
        expect(isWorkerScript('./assets/index-Dz1rXJuG.js', page)).toBe(false);
        expect(isWorkerScript('https://evil.example/assets/worker-abc.js', page)).toBe(false);
        expect(isWorkerScript('data:text/javascript,postMessage(1)', page)).toBe(false);
        expect(isWorkerScript('blob:https://example.com/0c5c5b0e-worker-x.js', page)).toBe(false);
    });
});
