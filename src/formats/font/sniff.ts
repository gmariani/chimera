/** sfnt fonts: TrueType (0x00010000 or "true"), OpenType with CFF ("OTTO"), or a collection ("ttcf"). */
export function sniffFont(data: Uint8Array): boolean {
    if (data.length < 12) return false;
    const tag = String.fromCharCode(data[0], data[1], data[2], data[3]);
    if (tag === 'ttcf') return true;
    if (tag !== 'OTTO' && tag !== 'true' && !(data[0] === 0 && data[1] === 1 && data[2] === 0 && data[3] === 0)) return false;
    // 0, 1, 0, 0 starts other files too (a W3D model's hierarchy chunk): the table directory has to be one, its first
    // table's tag four printable letters and its data starting inside the file (a cut-short font is still read, and said to be).
    const tables = (data[4] << 8) | data[5];
    if (tables < 1 || tables > 255 || data.length < 12 + 16) return false;
    if (![12, 13, 14, 15].every((i) => data[i] >= 0x20 && data[i] < 0x7f)) return false;
    const u32 = (at: number) => ((data[at] << 24) | (data[at + 1] << 16) | (data[at + 2] << 8) | data[at + 3]) >>> 0;
    return u32(20) >= 12 + tables * 16 && u32(20) < data.length;
}

/**
 * Why bytes aren't a bare CFF font, or null when they are one: a header (major version 1, its own size, the size of
 * offsets), then a Name INDEX of PostScript names (printable, no spaces) and a Top DICT INDEX with one DICT for each.
 * Four bytes of header alone match too much; the names are what make it a font.
 */
export function cffProblem(data: Uint8Array): string | null {
    if (data.length < 16) return 'it’s too short for a CFF header and its names';
    if (data[0] !== 1) return `its major version is ${data[0]}, not 1`;
    const header = data[2];
    if (header < 4 || data[3] < 1 || data[3] > 4) return 'its header gives a size, or a size of offsets, that CFF doesn’t have';
    const at = header;
    const count = (data[at] << 8) | data[at + 1];
    const size = data[at + 2];
    if (count < 1 || count > 64 || size < 1 || size > 4) return 'it has no Name INDEX of fonts where its header ends';
    const offset = (i: number) => {
        let v = 0;
        for (let k = 0; k < size; k++) v = v * 256 + data[at + 3 + i * size + k];
        return v;
    };
    const base = at + 3 + (count + 1) * size - 1;
    if (offset(0) !== 1) return 'its Name INDEX’s first offset isn’t 1';
    for (let i = 0; i < count; i++) {
        const [from, to] = [base + offset(i), base + offset(i + 1)];
        if (to <= from || to - from > 127 || to > data.length) return 'its Name INDEX doesn’t hold names';
        for (let k = from; k < to; k++) if (data[k] < 33 || data[k] > 126) return 'its font names aren’t PostScript names';
    }
    const end = base + offset(count);
    if (end + 3 > data.length || ((data[end] << 8) | data[end + 1]) !== count) return 'its Top DICT INDEX doesn’t have a DICT for each font';
    return null;
}

export const sniffCff = (data: Uint8Array): boolean => cffProblem(data) === null;

/**
 * Why bytes aren't a Type 1 font, or null when they are one: PostScript ("%!"), behind a .pfb's first segment's header
 * or not, whose first line says it's such a font, or that starts decrypting ("eexec") near its start, as some with
 * another first line do. PostScript programs that only borrow a printer's font, as some .pfa files are, have neither.
 */
export function type1Problem(data: Uint8Array): string | null {
    const at = data[0] === 0x80 && data[1] === 1 ? 6 : 0;
    const head = new TextDecoder('latin1').decode(data.subarray(at, at + 64));
    if (/^%!(PS-AdobeFont-|FontType1)/.test(head)) return null;
    if (!head.startsWith('%!')) return 'it doesn’t start with “%!”, as a PostScript program does';
    const more = new TextDecoder('latin1').decode(data.subarray(at, at + 65_536));
    return /\/FontName\b/.test(more) && /currentfile\s+eexec\b/.test(more) ? null : 'it’s a PostScript program, but not one with a Type 1 font’s encrypted part';
}

export const sniffType1 = (data: Uint8Array): boolean => type1Problem(data) === null;

/** Why bytes aren't a PostScript font's metrics, or null when they are: their first line always says so (Technical Note 5004, section 4). */
export function afmProblem(data: Uint8Array): string | null {
    const head = new TextDecoder('latin1').decode(data.subarray(0, 64));
    return /^Start(Comp|Master)?FontMetrics[ \t]+\d/.test(head) ? null : 'they don’t start with “StartFontMetrics” and a version, as every such file does';
}

export const sniffAfm = (data: Uint8Array): boolean => afmProblem(data) === null;

/** Where a .pfm file's second part is: after the header, or after a table of widths in dots, when it has one. Null when it's at neither. */
export function pfmLayout(data: Uint8Array): { extension: number; widths: boolean } | null {
    const u32 = (at: number) => (data[at] | (data[at + 1] << 8) | (data[at + 2] << 16) | (data[at + 3] << 24)) >>> 0;
    // Its size, and then places in the file: a width of 30 in the table would pass for the size alone.
    const at = (p: number) => p + 30 <= data.length && (data[p] | (data[p + 1] << 8)) === 30 && [2, 6, 14, 18, 22].every((k) => u32(p + k) <= 0xffff);
    if (at(117)) return { extension: 117, widths: false };
    const after = 117 + (data[96] - data[95] + 2) * 2;
    return at(after) ? { extension: after, widths: true } : null;
}

/**
 * Why bytes aren't a printer font's metrics, or null when they are. They have no signature: version 1.0, a kind of font
 * with no other bits set, characters in order, and a second part whose size is always 30, right where the first ends.
 */
export function pfmProblem(data: Uint8Array): string | null {
    if (data.length < 147) return 'they’re too short for its header';
    if (data[0] !== 0 || data[1] !== 1) return 'they don’t start with version 1.0 of the format';
    if ((data[66] & ~0x85) | data[67]) return 'the kind of font isn’t one there is';
    if (data[96] < data[95]) return 'their last character comes before their first';
    return pfmLayout(data) ? null : 'their second part isn’t where the first one ends';
}

export const sniffPfm = (data: Uint8Array): boolean => pfmProblem(data) === null;
