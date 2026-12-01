/// <reference types="vitest/config" />
import { defineConfig, runnerImport, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { packagesOf } from './scripts/licenses.ts';
import { APP_COLOR, appManifest, openableExtensions } from './src/lib/app-manifest.ts';

/**
 * Writes licenses.json beside the site: every npm package whose code is in the bundle, with its license, for the
 * Credits list. Only modules that made it into a chunk count, so a package that's imported but shaken out isn't
 * listed. The parsing worker is built on its own and uses no packages.
 */
function licenses(): Plugin {
    return {
        name: 'chimera-licenses',
        apply: 'build',
        generateBundle(_, bundle) {
            // Code that was rendered into a chunk, and stylesheets (Bootstrap's, its icon font's), which Vite takes out of
            // the chunks into their own files, leaving them nothing rendered there.
            const ids = Object.values(bundle).flatMap((chunk) =>
                chunk.type === 'chunk'
                    ? Object.entries(chunk.modules)
                          .filter(([id, m]) => m.renderedLength > 0 || /\.css($|\?)/.test(id))
                          .map(([id]) => id)
                    : []
            );
            this.emitFile({ type: 'asset', fileName: 'licenses.json', source: JSON.stringify(packagesOf(ids)) });
        },
    };
}

/**
 * The Content Security Policy the built site carries, as a <meta> tag: Chimera opens hostile files, and never needs the
 * network, so the page may load only its own scripts, styles, icon font and licenses.json; sound plays from blob: URLs;
 * the one data: URL is a switch's knob in styles.css. Nothing else: no outside requests, plug-ins, frames, forms or
 * <base>. Trusted Types are required, so raw HTML can't be put into the page at all (none is: React builds every
 * element); the one policy allowed only starts the parsing worker.
 *
 * A <meta> policy covers the page, not its worker (a worker takes its policy from its own HTTP response), and can't set
 * frame-ancestors: both need the server's headers. Only the build has it: Vite's dev server injects an inline script.
 */
export const CONTENT_SECURITY_POLICY = [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "manifest-src 'self'",
    'media-src blob:',
    "connect-src 'self'",
    "worker-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "require-trusted-types-for 'script'",
    // The one policy, "default" (src/engine/trusted-types.ts): it lets the parsing worker's script through, nothing else.
    'trusted-types default',
].join('; ');

function securityPolicy(): Plugin {
    return {
        name: 'chimera-security-policy',
        apply: 'build',
        transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CONTENT_SECURITY_POLICY }, injectTo: 'head-prepend' }],
    };
}

/** Every file under a folder, relative to it, with forward slashes. */
function filesUnder(dir: string, root = dir): string[] {
    return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? filesUnder(path, root) : [relative(root, path).split('\\').join('/')];
    });
}

/**
 * Makes the built site an installable app: the manifest (src/lib/app-manifest.ts), linked from the page with the theme
 * color; and sw.js, the service worker (src/pwa/service-worker.js) with the list of every file the build wrote, to keep
 * them all for working with no network, and a version made from their contents, so a new build is a new worker.
 */
function installableApp(): Plugin {
    let outDir = 'build';
    return {
        name: 'chimera-installable-app',
        apply: 'build',
        configResolved(config) {
            outDir = config.build.outDir;
        },
        transformIndexHtml: () => [
            { tag: 'link', attrs: { rel: 'manifest', href: './manifest.webmanifest' }, injectTo: 'head' },
            { tag: 'meta', attrs: { name: 'theme-color', content: APP_COLOR }, injectTo: 'head' },
        ],
        // The registry through Vite's own loader, as the app imports it (folders by their index, no extensions), rather
        // than by this file's import: Vite's coming native config loader won't take those.
        async generateBundle() {
            const { module } = await runnerImport<typeof import('./src/formats/index.ts')>('./src/formats/index.ts', { configFile: false, logLevel: 'error' });
            this.emitFile({ type: 'asset', fileName: 'manifest.webmanifest', source: `${JSON.stringify(appManifest(openableExtensions(module.FORMATS)), null, 4)}\n` });
        },
        // Once everything is written, public/ included: the worker, listing it all.
        closeBundle() {
            const files = filesUnder(outDir)
                .filter((f) => f !== 'sw.js' && f !== '.htaccess')
                .sort();
            const version = createHash('sha256');
            for (const f of files) version.update(f).update(readFileSync(join(outDir, f)));
            const precache = ['./', ...files.map((f) => `./${f}`)];
            const worker = readFileSync('src/pwa/service-worker.js', 'utf8');
            writeFileSync(join(outDir, 'sw.js'), `const PRECACHE = ${JSON.stringify(precache)};\nconst VERSION = '${version.digest('hex').slice(0, 16)}';\n${worker}`);
        },
    };
}

/** When the site was built, as the footer shows it: 2-November-2026. */
const built = new Date();
const BUILD_DATE = `${built.getDate()}-${built.toLocaleString('en-US', { month: 'long' })}-${built.getFullYear()}`;

export default defineConfig({
    plugins: [react(), licenses(), securityPolicy(), installableApp()],
    define: {
        __BUILD_DATE__: JSON.stringify(BUILD_DATE),
        __BUILD_YEAR__: JSON.stringify(String(built.getFullYear())),
    },
    // Relative asset URLs so the site works from a sub-directory (e.g. /projects/chimera/).
    base: './',
    build: {
        outDir: 'build',
        emptyOutDir: true,
        // The Bink decoders (WebAssembly, ~670 kB) are one chunk, loaded only for .bik files.
        chunkSizeWarningLimit: 700,
    },
    // The parsing worker loads each format's parser on demand, as the page used to, so it's built as a module.
    worker: {
        format: 'es',
    },
    server: {
        port: 5173,
    },
    test: {
        // Says which games' files the opt-in tests found (src/testing/game-data.ts).
        globalSetup: ['src/testing/report-game-data.ts'],
    },
});
