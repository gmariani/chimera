import { Engine, workerTransport } from './client';
// Before the worker starts: the built site's Trusted Types let only its script through.
import './trusted-types';

export { Stopped, type UiInspection, type UiParsed, type UiPreview } from './client';

/** The one parsing worker the page uses. */
export const engine = new Engine(() => workerTransport(new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })));
