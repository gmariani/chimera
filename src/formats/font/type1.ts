import type { PathCommand } from './raster';

/**
 * Type 1 fonts, as PDFs embed them (/FontFile): "Adobe Type 1 Font Format" (1990). The font is a PostScript program in
 * two parts: one in the clear (its name, matrix and encoding), and one encrypted with a fixed key (eexec, chapter 7),
 * which holds the glyphs, each an encrypted charstring (chapter 6), and the subroutines they share. The program isn't
 * run: the parts that matter always look the same, since the programs that read them (Adobe Type Manager first) look
 * for them as text. This reads just what drawing its glyphs needs; type1-program.ts reads the whole of one, to explain it.
 */
export interface Type1Font {
    /** Each code's glyph name, from the font's own encoding; null when it uses the standard one. */
    encoding: Map<number, string> | null;
    matrix: number[];
    glyphs: Map<string, Uint8Array>;
    /** A glyph's outline, in its own units. */
    glyph(name: string): PathCommand[];
}

const MOST_GLYPHS = 65_536;
const latin1 = (b: Uint8Array) => new TextDecoder('latin1').decode(b);

/** Section 7.1: a running key, and the first `skip` bytes only there to vary the rest. */
export function decrypt(data: Uint8Array, key: number, skip: number): Uint8Array {
    const out = new Uint8Array(data.length);
    let r = key;
    for (let i = 0; i < data.length; i++) {
        out[i] = data[i] ^ (r >> 8);
        r = ((data[i] + r) * 52845 + 22719) & 0xffff;
    }
    return out.subarray(Math.min(skip, out.length));
}

/** The glyph names of the standard encoding's codes, for accented letters made of two others (seac). */
export type StandardName = (code: number) => string | undefined;

export function readType1(file: Uint8Array, standard: StandardName): Type1Font | null {
    // A .pfb's segments, each with a 6-byte header, joined: PDFs shouldn't have them, but some do.
    let data = file;
    if (data[0] === 0x80) {
        const parts: Uint8Array[] = [];
        for (let at = 0; at + 6 <= data.length && data[at] === 0x80 && data[at + 1] !== 3;) {
            const size = data[at + 2] | (data[at + 3] << 8) | (data[at + 4] << 16) | ((data[at + 5] << 24) >>> 0);
            parts.push(data.subarray(at + 6, at + 6 + size));
            at += 6 + size;
        }
        const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
        let at = 0;
        for (const p of parts) {
            all.set(p, at);
            at += p.length;
        }
        data = all;
    }
    const text = latin1(data);
    const eexec = text.indexOf('eexec');
    if (eexec < 0) return null;
    const clear = text.slice(0, eexec);
    let at = eexec + 5;
    while (at < data.length && (data[at] === 32 || data[at] === 9 || data[at] === 10 || data[at] === 13)) at++;
    // In hexadecimal when its first four bytes are all such digits (section 7.2).
    let sealed = data.subarray(at);
    if (/^[0-9A-Fa-f]{4}/.test(text.slice(at, at + 4))) {
        const digits = text.slice(at).replace(/[^0-9A-Fa-f]/g, '');
        sealed = Uint8Array.from({ length: digits.length >> 1 }, (_, i) => parseInt(digits.slice(i * 2, i * 2 + 2), 16));
    }
    const open = decrypt(sealed, 55665, 4);
    const inner = latin1(open);
    const skip = Number(/\/lenIV\s+(-?\d+)/.exec(inner)?.[1] ?? 4);
    const plain = (from: number, length: number) => (skip < 0 ? open.subarray(from, from + length) : decrypt(open.subarray(from, from + length), 4330, skip));

    const glyphsAt = inner.indexOf('/CharStrings');
    // Each is its number (or name), its length, a word for "read these bytes" (RD or -|), one space, and the bytes.
    const subrs: Uint8Array[] = [];
    const subrsAt = inner.indexOf('/Subrs');
    if (subrsAt >= 0) {
        const entry = /dup\s+(\d+)\s+(\d+)\s+\S+ /g;
        entry.lastIndex = subrsAt;
        for (let m = entry.exec(inner); m && (subrsAt > glyphsAt || m.index < glyphsAt); m = entry.exec(inner)) {
            const [index, length] = [Number(m[1]), Number(m[2])];
            if (index >= MOST_GLYPHS || entry.lastIndex + length > open.length) break;
            subrs[index] = plain(entry.lastIndex, length);
            entry.lastIndex += length;
        }
    }
    const glyphs = new Map<string, Uint8Array>();
    if (glyphsAt >= 0) {
        const entry = /\/(\S+)\s+(\d+)\s+\S+ /g;
        entry.lastIndex = inner.indexOf('begin', glyphsAt);
        for (let m = entry.lastIndex > 0 ? entry.exec(inner) : null; m && glyphs.size < MOST_GLYPHS; m = entry.exec(inner)) {
            const length = Number(m[2]);
            if (entry.lastIndex + length > open.length) break;
            glyphs.set(m[1], plain(entry.lastIndex, length));
            entry.lastIndex += length;
        }
    }
    if (!glyphs.size) return null;

    let encoding: Map<number, string> | null = null;
    if (!/\/Encoding\s+StandardEncoding/.test(clear)) {
        encoding = new Map();
        for (const m of clear.matchAll(/dup\s+(8#)?(\d+)\s*\/(\S+)\s+put/g)) encoding.set(parseInt(m[2], m[1] ? 8 : 10), m[3]);
    }
    const matrix = (/\/FontMatrix\s*\[([^\]]*)\]/.exec(clear)?.[1] ?? '').trim().split(/\s+/).map(Number);
    return {
        encoding,
        matrix: matrix.length === 6 && matrix.every(Number.isFinite) && matrix[0] ? matrix : [0.001, 0, 0, 0.001, 0, 0],
        glyphs,
        glyph: (name) => outline(name, glyphs, subrs, standard, weightsOf(clear)).path,
    };
}

/** How much of each of its designs a multiple master font is drawn with by itself (/WeightVector, Technical Note 5015, 3.4). */
export const weightsOf = (clear: string): number[] => (/\/WeightVector\s*\[([^\]]*)\]/.exec(clear)?.[1] ?? '').trim().split(/\s+/).map(Number).filter(Number.isFinite).slice(0, 16);

/** How many numbers the "other" subroutines that blend a multiple master font's designs give back (Technical Note 5015, 3.12). */
const BLENDED: Record<number, number> = { 14: 1, 15: 2, 16: 3, 17: 4, 18: 6 };

interface Outline {
    path: PathCommand[];
    /** Its left side bearing: where its first point is counted from. */
    left: number;
    /** How far on the next glyph goes; null when it never says. */
    width: number | null;
}

/** Runs a Type 1 charstring (chapter 6). Hints are read past; flex and hint replacement are the first four "other" subroutines (chapter 8). */
export function outline(
    name: string,
    glyphs: Map<string, Uint8Array>,
    subrs: (Uint8Array | undefined)[],
    standard: StandardName,
    weights: number[] = [],
    depth = 0,
    budget = { steps: 100_000 }
): Outline {
    const out: Outline = { path: [], left: 0, width: null };
    const code = glyphs.get(name);
    if (!code) return out;
    const { path } = out;
    const stack: number[] = [];
    const passed: number[] = [];
    let x = 0;
    let y = 0;
    let open = false;
    /** Points a flex is collecting, when it is. */
    let flex: number[] | null = null;
    const move = (dx: number, dy: number) => {
        x += dx;
        y += dy;
        if (flex) return void flex.push(x, y);
        if (open) path.push(['Z']);
        path.push(['M', x, y]);
        open = true;
    };
    const line = (dx: number, dy: number) => {
        x += dx;
        y += dy;
        path.push(['L', x, y]);
    };
    const curve = (a: number, b: number, c: number, d: number, e: number, f: number) => {
        const [x1, y1] = [x + a, y + b];
        const [x2, y2] = [x1 + c, y1 + d];
        x = x2 + e;
        y = y2 + f;
        path.push(['C', x1, y1, x2, y2, x, y]);
    };
    /** True once the glyph has ended. */
    const run = (data: Uint8Array, level: number): boolean => {
        if (level > 10) return true;
        const s = stack;
        for (let at = 0; at < data.length;) {
            if (--budget.steps < 0) throw new Error('Its charstring runs more than 100,000 operators, more than any real glyph.');
            const b = data[at++];
            if (b >= 32) {
                if (b <= 246) s.push(b - 139);
                else if (b <= 250) s.push((b - 247) * 256 + data[at++] + 108);
                else if (b <= 254) s.push(-(b - 251) * 256 - data[at++] - 108);
                else {
                    s.push((data[at] << 24) | (data[at + 1] << 16) | (data[at + 2] << 8) | data[at + 3]);
                    at += 4;
                }
                if (s.length > 200) s.shift();
                continue;
            }
            const v = (i: number) => s[i] ?? 0;
            switch (b) {
                case 4: // vmoveto
                    move(0, v(0));
                    break;
                case 5: // rlineto
                    line(v(0), v(1));
                    break;
                case 6: // hlineto
                    line(v(0), 0);
                    break;
                case 7: // vlineto
                    line(0, v(0));
                    break;
                case 8: // rrcurveto
                    curve(v(0), v(1), v(2), v(3), v(4), v(5));
                    break;
                case 9: // closepath
                    if (open) path.push(['Z']);
                    open = false;
                    break;
                case 10: {
                    // callsubr
                    const sub = subrs[s.pop() ?? -1];
                    if (sub && run(sub, level + 1)) return true;
                    continue;
                }
                case 11: // return
                    return false;
                case 13: // hsbw
                    out.left = x = v(0);
                    out.width = v(1);
                    break;
                case 14: // endchar
                    if (open) path.push(['Z']);
                    return true;
                case 21: // rmoveto
                    move(v(0), v(1));
                    break;
                case 22: // hmoveto
                    move(v(0), 0);
                    break;
                case 30: // vhcurveto
                    curve(0, v(0), v(1), v(2), v(3), 0);
                    break;
                case 31: // hvcurveto
                    curve(v(0), 0, v(1), v(2), 0, v(3));
                    break;
                case 12: {
                    const op = data[at++];
                    if (op === 12) {
                        // div
                        const d = s.pop() ?? 1;
                        s.push((s.pop() ?? 0) / (d || 1));
                        continue;
                    }
                    if (op === 16) {
                        // callothersubr
                        const which = s.pop();
                        const count = Math.max(0, Math.min(s.length, s.pop() ?? 0));
                        const args = count ? s.splice(-count) : [];
                        passed.length = 0;
                        if (which === 1) flex = [];
                        else if (which === 0 && flex) {
                            // Seven points: the first only says where the flex is measured from.
                            const p = flex as number[];
                            flex = null;
                            if (p.length >= 14) {
                                path.push(['C', p[2], p[3], p[4], p[5], p[6], p[7]], ['C', p[8], p[9], p[10], p[11], p[12], p[13]]);
                                [x, y] = [p[12], p[13]];
                            }
                            passed.push(y, x);
                        } else if (which === 3) passed.push(3);
                        else if (BLENDED[which ?? -1] && weights.length > 1 && args.length === BLENDED[which!] * weights.length) {
                            // Each value in the first design, then how far each other design is from it.
                            const many = BLENDED[which!];
                            for (let j = many - 1; j >= 0; j--) passed.push(args[j] + weights.slice(1).reduce((sum, w, i) => sum + w * args[many + j * (weights.length - 1) + i], 0));
                        } else for (const a of args.reverse()) passed.push(a);
                        continue;
                    }
                    if (op === 17) {
                        // pop
                        s.push(passed.pop() ?? 0);
                        continue;
                    }
                    if (op === 7) {
                        // sbw
                        out.left = x = v(0);
                        y = v(1);
                        out.width = v(2);
                    } else if (op === 6 && depth === 0) {
                        // seac: a letter, and an accent moved over it.
                        const [asb, adx, ady, base, accent] = [v(0), v(1), v(2), v(3), v(4)];
                        const letter = outline(standard(base) ?? '', glyphs, subrs, standard, weights, 1, budget);
                        const mark = outline(standard(accent) ?? '', glyphs, subrs, standard, weights, 1, budget);
                        const [dx, dy] = [out.left - asb + adx, ady];
                        for (const c of letter.path) path.push(c);
                        for (const c of mark.path) path.push(c.map((n, i) => (typeof n === 'number' ? n + (i % 2 ? dx : dy) : n)) as PathCommand);
                        return true;
                    }
                    break;
                }
            }
            s.length = 0;
        }
        return false;
    };
    run(code, 0);
    if (open && path.at(-1)?.[0] !== 'Z') path.push(['Z']);
    return out;
}
