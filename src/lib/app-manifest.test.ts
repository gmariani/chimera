import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FORMATS } from '../formats/index';
import { APP_ICONS, appManifest, openableExtensions } from './app-manifest';

const manifest = appManifest(openableExtensions(FORMATS));
const offered = manifest.file_handlers[0].accept['application/octet-stream'];

describe('the app manifest', () => {
    it('offers to open every extension a reader knows, once each, but no made-up one', () => {
        for (const f of FORMATS) for (const e of f.extensions) if (e !== 'refpack') expect(offered, f.id).toContain(`.${e.toLowerCase()}`);
        expect(new Set(offered).size).toBe(offered.length);
        expect(offered).toContain('.mix');
        expect(offered).not.toContain('.refpack');
    });

    it('has the icons it names, at the sizes it says, for both purposes', () => {
        for (const icon of APP_ICONS) {
            const png = readFileSync(join(__dirname, '../../public', icon.src));
            const view = new DataView(png.buffer, png.byteOffset);
            // A PNG's width and height, in its header chunk.
            expect(`${view.getUint32(16)}x${view.getUint32(20)}`, icon.src).toBe(icon.sizes);
        }
        expect(new Set(APP_ICONS.map((i) => i.purpose))).toEqual(new Set(['any', 'maskable']));
    });

    it('opens launched files in the window that’s open, from the site’s own folder', () => {
        expect(manifest.launch_handler).toEqual({ client_mode: 'focus-existing' });
        expect([manifest.start_url, manifest.scope, manifest.file_handlers[0].action]).toEqual(['./', './', './']);
    });
});
