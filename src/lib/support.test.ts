import { describe, expect, it } from 'vitest';
import { afterOpen, DAYS_BETWEEN, OPENS_BETWEEN, type SupportState } from './support';

const DAY = 24 * 60 * 60 * 1000;
const URL = 'https://ko-fi.com/example';
const fresh: SupportState = { opened: 0, shownAt: 0, never: false };

/** Opens `count` files at `now`; how many times it asked, and the state after. */
function open(state: SupportState, count: number, now: number, url: string | null = URL) {
    let asked = 0;
    for (let i = 0; i < count; i++) {
        const r = afterOpen(state, now, url);
        state = r.state;
        if (r.ask) asked++;
    }
    return { state, asked };
}

describe('Asking for support', () => {
    it('asks once enough files were opened, then not again for a while', () => {
        const now = 1_000 * DAY;
        expect(open(fresh, OPENS_BETWEEN - 1, now).asked).toBe(0);
        const first = open(fresh, OPENS_BETWEEN, now);
        expect(first.asked).toBe(1);
        // As many files again the next day: too soon.
        expect(open(first.state, OPENS_BETWEEN * 3, now + DAY).asked).toBe(0);
        // A month on, after enough files: once more.
        expect(open(first.state, OPENS_BETWEEN, now + DAYS_BETWEEN * DAY).asked).toBe(1);
    });

    it('never asks once told not to, or with no page to send people to', () => {
        expect(open({ ...fresh, never: true }, 100, 1_000 * DAY).asked).toBe(0);
        expect(open(fresh, 100, 1_000 * DAY, null).asked).toBe(0);
    });
});
