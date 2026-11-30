/**
 * A plain RefPack encoder, for round trips through the decoder (refpack.ts): greedy, each match the longest of the last
 * few places its first three bytes were seen, written in the shortest form that holds it. The forms, as the decoder
 * reads them: short (a run of 3–10 from up to 1,024 back), medium (4–67, up to 16,384), long (5–1,028, up to 131,072),
 * literal blocks of 4 to 112, and the end with 0–3 last literals.
 */
export function refPack(src: Uint8Array, { wide = false }: { wide?: boolean } = {}): Uint8Array {
    const n = src.length;
    const out: number[] = wide ? [0x90, 0xfb, (n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255] : [0x10, 0xfb, (n >> 16) & 255, (n >> 8) & 255, n & 255];
    const seen = new Map<number, number[]>();
    const key = (i: number) => (src[i] << 16) | (src[i + 1] << 8) | src[i + 2];
    let pending = 0;
    // Literal blocks of whole fours, leaving 0 to 3 for the next command.
    const blocks = (upTo: number) => {
        while (upTo - pending >= 4) {
            const run = Math.min(112, (upTo - pending) & ~3);
            out.push(0xe0 | ((run - 4) >> 2), ...src.subarray(pending, pending + run));
            pending += run;
        }
    };
    let i = 0;
    while (i + 3 <= n) {
        let best = 0;
        let from = 0;
        for (const c of (seen.get(key(i)) ?? []).slice(-8)) {
            if (i - c > 131072) continue;
            let len = 0;
            while (i + len < n && len < 1028 && src[c + len] === src[i + len]) len++;
            if (len > best) [best, from] = [len, c];
        }
        const dist = i - from - 1;
        const form = best >= 3 && best <= 10 && dist < 1024 ? 'short' : best >= 4 && best <= 67 && dist < 16384 ? 'medium' : best >= 5 && dist < 131072 ? 'long' : null;
        seen.set(key(i), [...(seen.get(key(i)) ?? []), i]);
        if (!form) {
            i++;
            continue;
        }
        blocks(i);
        const lits = i - pending;
        const literals = [...src.subarray(pending, i)];
        if (form === 'short') out.push(((dist >> 8) << 5) | ((best - 3) << 2) | lits, dist & 255, ...literals);
        else if (form === 'medium') out.push(0x80 | (best - 4), (lits << 6) | (dist >> 8), dist & 255, ...literals);
        else out.push(0xc0 | ((dist >> 16) << 4) | (((best - 5) >> 8) << 2) | lits, (dist >> 8) & 255, dist & 255, (best - 5) & 255, ...literals);
        for (let k = 1; k < best && i + k + 3 <= n; k++) seen.set(key(i + k), [...(seen.get(key(i + k)) ?? []), i + k]);
        i += best;
        pending = i;
    }
    blocks(n);
    out.push(0xfc | (n - pending), ...src.subarray(pending, n));
    return Uint8Array.from(out);
}
