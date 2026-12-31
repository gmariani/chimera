import type { Resolver } from './file';
import { textFont, type TextFont } from './fonts';
import type { Page } from './document';
import { Dict, Lexer, Name, PdfSyntaxError, Str, Stream, WHITE, textString, type Value } from './syntax';

/**
 * A page's text, from its content streams (ISO 32000-1 section 9.4): the text operators show strings in a font
 * (Tj, TJ, ' and "), placed by the text matrix (Tm, Td, TD, T*) and the transformation in force (cm, q, Q). Text is
 * taken in the order it's drawn, as pdftotext's -raw does: a line break where the baseline moves, a space where the
 * pen jumps further than a space's width. Forms (Do) are followed into, with their own resources.
 *
 * Nothing is drawn, so nothing but the text operators matters; the rest are read past.
 */

type Matrix = [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
/** a × b: a applied first. */
const times = (a: Matrix, b: Matrix): Matrix => [
    a[0] * b[0] + a[1] * b[2],
    a[0] * b[1] + a[1] * b[3],
    a[2] * b[0] + a[3] * b[2],
    a[2] * b[1] + a[3] * b[3],
    a[4] * b[0] + a[5] * b[2] + b[4],
    a[4] * b[1] + a[5] * b[3] + b[5],
];
const apply = (m: Matrix, x: number, y: number): [number, number] => [x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]];

/** Operators read per page, at most: a page made of millions is made to hang a reader. */
const MAX_OPERATORS = 4_000_000;
/** Forms inside forms, at most. */
const MAX_FORM_DEPTH = 12;
/** What a page's content streams may decode to, each. */
const STREAM_LIMIT = 1 << 27;

export interface PageText {
    text: string;
    /** Fonts whose codes can't be told as text. */
    unmapped: Set<string>;
    problem?: string;
}

interface State {
    ctm: Matrix;
    charSpace: number;
    wordSpace: number;
    scale: number;
    leading: number;
    font: TextFont | null;
    fontName: string;
    size: number;
    rise: number;
}

export function pageText(r: Resolver, page: Page): PageText {
    const out: string[] = [];
    const unmapped = new Set<string>();
    let problem: string | undefined;
    let operators = 0;
    /** Where the last text ended, its direction, and its size, in the page's space. */
    let last: { x: number; y: number; dx: number; dy: number; size: number } | null = null;
    let length = 0;

    const emit = (text: string, start: [number, number], end: [number, number], direction: [number, number], size: number) => {
        if (!text) return;
        if (last) {
            // How far along the line and across it the new text starts from where the last ended.
            const ox = start[0] - last.x;
            const oy = start[1] - last.y;
            const along = ox * last.dx + oy * last.dy;
            const across = -ox * last.dy + oy * last.dx;
            const sameDirection = Math.abs(direction[0] * last.dx + direction[1] * last.dy) > 0.99;
            const lineSize = Math.max(size, last.size, 1e-6);
            if (!sameDirection || Math.abs(across) > lineSize * 0.5 || along < -lineSize * 2) {
                out.push('\n');
            } else if (along > lineSize * 0.15 && !/\s$/.test(out.at(-1) ?? '') && !/^\s/.test(text)) out.push(' ');
        }
        out.push(text);
        length += text.length;
        last = { x: end[0], y: end[1], dx: direction[0], dy: direction[1], size };
    };

    const run = (data: Uint8Array, resources: Dict | null, base: Matrix, depth: number, forms: Set<Stream>) => {
        const lexer = new Lexer(data, 0, data.length, undefined, -1);
        const operands: Value[] = [];
        const stack: State[] = [];
        let gs: State = { ctm: base, charSpace: 0, wordSpace: 0, scale: 1, leading: 0, font: null, fontName: '', size: 0, rise: 0 };
        let tm: Matrix = IDENTITY;
        let tlm: Matrix = IDENTITY;
        const fonts = r.dict(resources?.get('Font'));
        const xobjects = r.dict(resources?.get('XObject'));
        const properties = r.dict(resources?.get('Properties'));
        // Marked content (section 14.6): /ActualText says what text the glyphs inside stand for (section 14.9.4), as
        // InDesign writes for small capitals and ligatures; it's taken in their place.
        const marked: { actual: string | null; shown: boolean }[] = [];
        const actual = () => {
            for (let i = marked.length - 1; i >= 0; i--) if (marked[i].actual !== null) return marked[i];
            return null;
        };

        const show = (s: Str) => {
            if (!gs.font) return;
            const glyphs = gs.font.glyphs(s.bytes);
            const m = times(tm, gs.ctm);
            const startText = times([1, 0, 0, 1, 0, gs.rise], m);
            const start = apply(startText, 0, 0);
            let text = '';
            for (const g of glyphs) {
                text += g.text;
                const tx = (g.width * gs.size + gs.charSpace + (g.space ? gs.wordSpace : 0)) * gs.scale;
                tm = times([1, 0, 0, 1, tx, 0], tm);
            }
            const endM = times([1, 0, 0, 1, 0, gs.rise], times(tm, gs.ctm));
            const end = apply(endM, 0, 0);
            const ux = m[0];
            const uy = m[1];
            const norm = Math.hypot(ux, uy) || 1;
            // The size on the page: the font size through the text matrix and the transformation, upward.
            const size = Math.abs(gs.size) * Math.hypot(m[2], m[3]);
            if (gs.font.unmapped && glyphs.length) unmapped.add(gs.fontName);
            const replaced = actual();
            if (replaced) {
                // The whole sequence's text once, where its first glyphs are; the rest only moves the pen.
                if (!replaced.shown) emit(replaced.actual!, start, end, [ux / norm, uy / norm], size);
                else if (last) last = { ...last, x: end[0], y: end[1] };
                replaced.shown = true;
                return;
            }
            emit(text.replace(/\0/g, ''), start, end, [ux / norm, uy / norm], size);
        };
        const nextLine = () => {
            tlm = times([1, 0, 0, 1, 0, -gs.leading], tlm);
            tm = tlm;
        };
        const nums = (k: number) => {
            const list = operands.slice(-k);
            return list.length === k && list.every((x) => typeof x === 'number') ? (list as number[]) : null;
        };

        for (;;) {
            if (++operators > MAX_OPERATORS) {
                problem = `it has more than ${MAX_OPERATORS.toLocaleString('en-US')} operators, so the rest of its text isn’t read`;
                return;
            }
            let t;
            try {
                t = lexer.next();
            } catch (e) {
                if (!(e instanceof PdfSyntaxError)) throw e;
                // A content stream with bytes that aren't syntax: readers skip them.
                problem ??= `its content has bytes that aren’t PDF syntax (${e.message.replace(/\.$/, '')})`;
                lexer.pos++;
                operands.length = 0;
                continue;
            }
            if (t.kind === 'end') return;
            if (t.kind === 'value') {
                operands.push(t.value);
                if (operands.length > 10_000) operands.splice(0, operands.length - 16);
                continue;
            }
            if (t.kind === 'mark') {
                operands.length = 0;
                continue;
            }
            switch (t.word) {
                case 'q':
                    if (stack.length < 1024) stack.push({ ...gs });
                    break;
                case 'Q':
                    gs = stack.pop() ?? gs;
                    break;
                case 'cm': {
                    const m = nums(6);
                    if (m) gs.ctm = times(m as Matrix, gs.ctm);
                    break;
                }
                case 'BT':
                    tm = tlm = IDENTITY;
                    break;
                case 'Tf': {
                    const [name, size] = operands.slice(-2);
                    if (name instanceof Name && typeof size === 'number') {
                        const font = r.dict(fonts?.get(name.value));
                        gs.font = font ? textFont(r, font, STREAM_LIMIT) : null;
                        gs.fontName = font?.name('BaseFont') ?? name.value;
                        gs.size = size;
                    }
                    break;
                }
                case 'Tc':
                    gs.charSpace = nums(1)?.[0] ?? gs.charSpace;
                    break;
                case 'Tw':
                    gs.wordSpace = nums(1)?.[0] ?? gs.wordSpace;
                    break;
                case 'Tz':
                    gs.scale = (nums(1)?.[0] ?? gs.scale * 100) / 100;
                    break;
                case 'TL':
                    gs.leading = nums(1)?.[0] ?? gs.leading;
                    break;
                case 'Ts':
                    gs.rise = nums(1)?.[0] ?? gs.rise;
                    break;
                case 'Td':
                case 'TD': {
                    const m = nums(2);
                    if (m) {
                        if (t.word === 'TD') gs.leading = -m[1];
                        tlm = times([1, 0, 0, 1, m[0], m[1]], tlm);
                        tm = tlm;
                    }
                    break;
                }
                case 'Tm': {
                    const m = nums(6);
                    if (m) tm = tlm = m as Matrix;
                    break;
                }
                case 'T*':
                    nextLine();
                    break;
                case 'Tj': {
                    const s = operands.at(-1);
                    if (s instanceof Str) show(s);
                    break;
                }
                case "'":
                case '"': {
                    if (t.word === '"') {
                        const [w, c] = operands.slice(-3, -1);
                        if (typeof w === 'number') gs.wordSpace = w;
                        if (typeof c === 'number') gs.charSpace = c;
                    }
                    nextLine();
                    const s = operands.at(-1);
                    if (s instanceof Str) show(s);
                    break;
                }
                case 'TJ': {
                    const list = operands.at(-1);
                    if (!Array.isArray(list)) break;
                    for (const item of list) {
                        if (item instanceof Str) show(item);
                        else if (typeof item === 'number') tm = times([1, 0, 0, 1, (-item / 1000) * gs.size * gs.scale, 0], tm);
                    }
                    break;
                }
                case 'Do': {
                    const name = operands.at(-1);
                    if (!(name instanceof Name) || depth >= MAX_FORM_DEPTH) break;
                    const form = r.stream(xobjects?.get(name.value));
                    if (!form || form.dict.name('Subtype') !== 'Form' || forms.has(form)) break;
                    const matrix = r.array(form.dict.get('Matrix')).map((x) => r.number(x) ?? 0);
                    const decoded = r.decode(form, STREAM_LIMIT);
                    if (decoded.sealed || (decoded.problem && !decoded.data.length)) break;
                    forms.add(form);
                    run(decoded.data, r.dict(form.dict.get('Resources')) ?? resources, times(matrix.length === 6 ? (matrix as Matrix) : IDENTITY, gs.ctm), depth + 1, forms);
                    forms.delete(form);
                    break;
                }
                case 'BMC':
                case 'BDC': {
                    const props = t.word === 'BDC' ? operands.at(-1) : undefined;
                    const d = props instanceof Name ? r.dict(properties?.get(props.value)) : r.dict(props);
                    const text = r.get(d?.get('ActualText'));
                    if (marked.length < 1024) marked.push({ actual: text instanceof Str ? textString(text.bytes) : null, shown: false });
                    break;
                }
                case 'EMC':
                    marked.pop();
                    break;
                case 'BI': {
                    // An inline image: its entries, "ID", one whitespace byte, the data, then "EI" on its own.
                    let found = -1;
                    for (let p = lexer.pos; p + 2 <= data.length; p++) {
                        if (data[p] === 0x49 && data[p + 1] === 0x44 && (p === 0 || WHITE[data[p - 1]])) {
                            found = p + 3;
                            break;
                        }
                    }
                    if (found < 0) return;
                    let end = data.length;
                    for (let p = found; p + 2 <= data.length; p++)
                        if (WHITE[data[p - 1]] && data[p] === 0x45 && data[p + 1] === 0x49 && (p + 2 === data.length || WHITE[data[p + 2]])) {
                            end = p + 2;
                            break;
                        }
                    lexer.pos = end;
                    break;
                }
            }
            operands.length = 0;
        }
    };

    // A page's content streams are read as one, joined by whitespace (section 7.8.2): the state carries from one into
    // the next, and a token can even be split between them.
    const parts: Uint8Array[] = [];
    let total = 0;
    for (const stream of page.contents) {
        const decoded = r.decode(stream, STREAM_LIMIT);
        if (decoded.sealed) continue;
        if (decoded.problem) problem ??= `its content can’t all be decoded: ${decoded.problem}`;
        parts.push(decoded.data);
        total += decoded.data.length + 1;
        if (total > STREAM_LIMIT) {
            problem ??= 'its content streams together are more than are read for one page';
            break;
        }
    }
    const joined = new Uint8Array(total);
    let at = 0;
    for (const part of parts) {
        joined.set(part.subarray(0, Math.min(part.length, total - at - 1)), at);
        at += part.length;
        joined[at++] = 10;
    }
    run(joined, page.resources, IDENTITY, 0, new Set());
    if (length > 4_000_000) problem ??= 'its text is more than 4,000,000 characters, so the rest isn’t read';
    return { text: out.join('').replace(/[ \t]+\n/g, '\n'), unmapped, problem };
}
