/** Paint Shop Pro's palettes: "JASC-PAL", then "0100", each on its own line. */
export function sniffJascPalette(data: Uint8Array): boolean {
    const head = String.fromCharCode(...data.subarray(0, 16));
    return /^JASC-PAL\r?\n0100\r?\n/.test(head);
}

export interface JascPalette {
    /** As many colors as it has, 8-bit RGB. */
    colors: Uint8Array;
    count: number;
    /** Each line: where it is, its text. */
    lines: { at: number; length: number; text: string }[];
    problems: string[];
    /** Where the palette's text ends. */
    end: number;
}

/** A JASC palette's colors, or null when it isn't one (no header, or a color count that isn't a number). */
export function readJascPalette(data: Uint8Array): JascPalette | null {
    if (!sniffJascPalette(data)) return null;
    const lines: JascPalette['lines'] = [];
    for (let at = 0; at < data.length && lines.length < 4 + 1024;) {
        let end = at;
        while (end < data.length && data[end] !== 10) end++;
        const length = end < data.length ? end + 1 - at : end - at;
        // Decoded, not spread into fromCharCode: a line can be as long as the file, too many arguments for a call.
        const text = new TextDecoder('latin1').decode(data.subarray(at, end)).replace(/\r$/, '');
        lines.push({ at, length, text });
        at += length;
    }
    if (!/^\d{1,4}$/.test(lines[2]?.text.trim() ?? '')) return null;
    const count = Number(lines[2].text.trim());
    const problems: string[] = [];
    const colors = new Uint8Array(Math.min(count, 256) * 3);
    let read = 0;
    for (let i = 0; i < count && 3 + i < lines.length; i++) {
        const m = /^\s*(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})\s*$/.exec(lines[3 + i].text);
        if (!m) {
            problems.push(`its color ${i} (line ${4 + i}) isn’t three numbers: “${lines[3 + i].text.slice(0, 40)}”`);
            break;
        }
        const rgb = [Number(m[1]), Number(m[2]), Number(m[3])];
        if (rgb.some((v) => v > 255)) problems.push(`its color ${i} has a value over 255 (${rgb.join(' ')})`);
        if (i < 256)
            colors.set(
                rgb.map((v) => Math.min(v, 255)),
                i * 3
            );
        read++;
    }
    if (read < count && !problems.length) problems.push(`it says it has ${count} colors, but ${read} are in it`);
    if (count > 256) problems.push(`it says it has ${count} colors; only the first 256 can be used as a palette`);
    const last = lines[Math.min(lines.length, 3 + read) - 1];
    return { colors, count, lines: lines.slice(0, 3 + read), problems, end: last ? last.at + last.length : data.length };
}
