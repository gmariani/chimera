/**
 * The web app manifest the build writes (manifest.webmanifest), which makes .chimera installable as an app: its name,
 * colors and icons, and the files it can open from the desktop ("Open with" in the system's file manager), which are
 * all the extensions the readers know. A file opened that way goes to the window that's open already
 * (launch_handler's focus-existing), handed over by the Launch Queue (LaunchHandler.tsx).
 * See https://developer.mozilla.org/en-US/docs/Web/Manifest.
 */

/** The icons, in public/icons: the mascot on its chartreuse disc, and filling the square for masks to cut. */
export const APP_ICONS = [
    { src: 'icons/chimera-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: 'icons/chimera-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    { src: 'icons/chimera-maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
    { src: 'icons/chimera-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
];

/** The blueprint's deep blue (styles.css, --bp-ink): the window's title bar and the splash screen. */
export const APP_COLOR = '#0c2a4d';

/** Names a format goes by that aren't extensions a file is saved under, so not ones to offer to open. */
const NOT_SAVED_AS = new Set(['refpack']);

/** Every extension the readers know, once each, in order: what the app offers to open. */
export function openableExtensions(formats: readonly { extensions: string[]; alsoNamed?: string[] }[]): string[] {
    const all = new Set<string>();
    for (const f of formats) for (const e of [...f.extensions, ...(f.alsoNamed ?? [])]) if (!NOT_SAVED_AS.has(e.toLowerCase())) all.add(e.toLowerCase());
    return [...all].sort();
}

export function appManifest(extensions: string[]) {
    return {
        name: '.chimera',
        short_name: '.chimera',
        description: 'Open a file to see how it’s put together, what each part means, and pull out what’s inside. Everything runs in your browser.',
        id: './',
        start_url: './',
        scope: './',
        display: 'standalone',
        background_color: APP_COLOR,
        theme_color: APP_COLOR,
        icons: APP_ICONS,
        // Any kind of file: the readers tell what it is from its bytes, so one list under the generic type.
        file_handlers: [{ action: './', accept: { 'application/octet-stream': extensions.map((e) => `.${e}`) } }],
        launch_handler: { client_mode: 'focus-existing' },
    };
}
