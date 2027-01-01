/** A ToUnicode or encoding CMap (section 9.7.5): code space ranges, and codes to text or CIDs. */
export class CMap {
    /** Each range of codes: its length in bytes, and its low and high bytes. */
    readonly spaces: { bytes: number; low: number[]; high: number[] }[] = [];
    readonly single = new Map<number, string | number>();
    readonly ranges: { bytes: number; low: number; high: number; to: string | number | (string | number)[] }[] = [];

    /** The CMap this one adds to (usecmap): what it doesn't say itself is as that one has it. */
    private base: CMap | null = null;

    use(base: CMap): void {
        this.base = base;
        this.spaces.push(...base.spaces);
    }

    /** The code at `at`, and how many bytes it takes; for one that fits no range, `fallback` bytes. */
    code(data: Uint8Array, at: number, fallback: number): { code: number; bytes: number } {
        for (let bytes = 1; bytes <= 4; bytes++) {
            if (at + bytes > data.length) break;
            for (const s of this.spaces) {
                if (s.bytes !== bytes) continue;
                let inside = true;
                for (let i = 0; i < bytes && inside; i++) inside = data[at + i] >= s.low[i] && data[at + i] <= s.high[i];
                if (inside) {
                    let code = 0;
                    for (let i = 0; i < bytes; i++) code = code * 256 + data[at + i];
                    return { code, bytes };
                }
            }
        }
        // One that starts as a longer code does is as long as that one, and stands for nothing (section 9.7.6.3).
        const partly = this.spaces.filter((s) => data[at] >= s.low[0] && data[at] <= s.high[0]).map((s) => s.bytes);
        const bytes = Math.min(partly.length ? Math.min(...partly) : fallback, data.length - at);
        let code = 0;
        for (let i = 0; i < bytes; i++) code = code * 256 + data[at + i];
        return { code, bytes: Math.max(1, bytes) };
    }

    lookup(code: number): string | number | undefined {
        const found = this.single.get(code);
        if (found !== undefined) return found;
        for (const r of this.ranges) {
            if (code < r.low || code > r.high) continue;
            if (Array.isArray(r.to)) return r.to[code - r.low];
            if (typeof r.to === 'number') return r.to + (code - r.low);
            // The last code unit counts up through the range (it doesn't carry: section 9.10.3).
            const offset = code - r.low;
            return r.to.slice(0, -1) + String.fromCharCode(r.to.charCodeAt(r.to.length - 1) + offset);
        }
        return this.base?.lookup(code);
    }
}
