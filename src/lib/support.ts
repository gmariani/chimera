/**
 * Asking people to chip in for the server: the address of the page to do it on, and when to ask. .chimera is free
 * (GPL 3), so this only ever asks: rarely, after a file has opened rather than while one is being looked for, and
 * never again once someone says so.
 */

/**
 * The Ko-fi page, once it's made ("https://ko-fi.com/<name>"). Until it's set, there's no link in the footer and no
 * notice. Only a link: nothing of Ko-fi's is loaded on the page.
 */
export const SUPPORT_URL: string | null = null;

/** Files opened before the first notice, and between one and the next. */
export const OPENS_BETWEEN = 10;
/** Days at least between one notice and the next. */
export const DAYS_BETWEEN = 30;

const KEY = 'chimera:support';
const DAY = 24 * 60 * 60 * 1000;

export interface SupportState {
    /** Files opened since the last notice (or ever, before the first). */
    opened: number;
    /** When the last notice was shown, in milliseconds since 1970; 0 if never. */
    shownAt: number;
    /** Whether the person asked not to be asked again. */
    never: boolean;
}

const FRESH: SupportState = { opened: 0, shownAt: 0, never: false };

/** Kept between visits; what's stored is checked, as anything read back from storage is. */
export function loadSupport(): SupportState {
    try {
        const v = JSON.parse(localStorage.getItem(KEY) ?? 'null');
        if (v && typeof v.opened === 'number' && typeof v.shownAt === 'number' && typeof v.never === 'boolean') return { opened: v.opened, shownAt: v.shownAt, never: v.never };
    } catch {
        // Unreadable: start again.
    }
    return FRESH;
}

export function saveSupport(state: SupportState) {
    try {
        localStorage.setItem(KEY, JSON.stringify(state));
    } catch {
        // Private mode or storage full: the count starts again next visit.
    }
}

/** A file was opened: the state after, and whether to ask now. */
export function afterOpen(state: SupportState, now: number, url: string | null = SUPPORT_URL): { state: SupportState; ask: boolean } {
    if (!url || state.never) return { state, ask: false };
    const opened = state.opened + 1;
    const ask = opened >= OPENS_BETWEEN && now - state.shownAt >= DAYS_BETWEEN * DAY;
    return { state: ask ? { ...state, opened: 0, shownAt: now } : { ...state, opened }, ask };
}
