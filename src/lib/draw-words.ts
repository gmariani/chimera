import type { DrawingParagraph, DrawingRun, DrawingWords } from '../core/types';
import { fontFamily } from './fonts';

/**
 * Lays paragraphs out in their box and draws them: lines broken between words by the fonts this computer has, bullets
 * and tabs where the paragraph puts them. The canvas is already placed at the box's corner, `scale` of its pixels to
 * each of the box's units.
 */

type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Fonts are measured this many pixels tall at the least: browsers round smaller ones' widths. */
const MEASURED = 100;
/** A raised or lowered letter's size, next to the text's. */
const RAISED = 0.66;
/** Characters of one unbroken word tried on a line. */
const LONGEST = 2_000;
/** Tabs, when nothing says how far apart: an inch. */
const TAB = 72;

/** One run's piece of a line. */
interface Piece {
    run: DrawingRun;
    text: string;
    x: number;
    width: number;
}
interface Line {
    pieces: Piece[];
    width: number;
    ascent: number;
    descent: number;
    /** The paragraph's last, or one the text itself ends. */
    ends: boolean;
}

/** Where a line can be broken: after a space or a hyphen, and around characters written without spaces between words. */
const WORDS =
    /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]|[^\s\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef-]*(?:-+|[^\S\n\t]+)|[^\s\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef-]+|\n|\t/g;

class Typesetter {
    private font = '';
    private readonly heights = new Map<string, [ascent: number, descent: number]>();

    constructor(
        private readonly ctx: Context,
        private readonly scale: number
    ) {}

    private use(run: DrawingRun, pixels: number): string {
        const font = `${run.italic ? 'italic ' : ''}${run.bold ? 700 : 400} ${pixels}px ${fontFamily(run.face, run.family)}`;
        if (font !== this.font) this.ctx.font = this.font = font;
        return font;
    }
    size(run: DrawingRun): number {
        return run.size * (run.raise ? RAISED : 1);
    }
    /** How wide a run's text is, in the box's units. */
    width(run: DrawingRun, text: string): number {
        this.use(run, MEASURED);
        return (this.ctx.measureText(text).width / MEASURED) * this.size(run) + (run.space ?? 0) * text.length;
    }
    /** How far a run's font goes above and below the line. */
    height(run: DrawingRun): [number, number] {
        const font = this.use(run, MEASURED);
        let h = this.heights.get(font);
        if (!h) {
            const m = this.ctx.measureText('Hg');
            this.heights.set(font, (h = [m.fontBoundingBoxAscent / MEASURED, m.fontBoundingBoxDescent / MEASURED]));
        }
        return [h[0] * run.size, h[1] * run.size];
    }

    draw(piece: Piece, x: number, y: number, rtl: boolean, wider = 0) {
        const { ctx, scale: k } = this;
        const { run } = piece;
        const size = this.size(run);
        const up = (run.raise ?? 0) * run.size;
        const width = piece.width + wider;
        if (run.back) {
            const [ascent, descent] = this.height(run);
            ctx.fillStyle = run.back;
            ctx.fillRect(x * k, (y - ascent) * k, width * k, (ascent + descent) * k);
        }
        ctx.fillStyle = run.color;
        this.use(run, Math.max(0.1, size * k));
        ctx.direction = rtl ? 'rtl' : 'ltr';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        // Browsers without these set the text a little closer than the file does.
        if ('letterSpacing' in ctx) ctx.letterSpacing = `${(run.space ?? 0) * k}px`;
        const spaces = wider ? piece.text.split(' ').length - 1 : 0;
        if ('wordSpacing' in ctx) ctx.wordSpacing = `${spaces ? (wider / spaces) * k : 0}px`;
        ctx.fillText(piece.text, x * k, (y - up) * k);
        const thick = Math.max(size / 16, 0.75 / k);
        if (run.underline) ctx.fillRect(x * k, (y - up + size * 0.1) * k, width * k, thick * k);
        if (run.strike) ctx.fillRect(x * k, (y - up - size * 0.28) * k, width * k, thick * k);
    }
    done() {
        if ('letterSpacing' in this.ctx) this.ctx.letterSpacing = '0px';
        if ('wordSpacing' in this.ctx) this.ctx.wordSpacing = '0px';
    }
}

/** A paragraph's lines, broken to fit `room`. */
function broken(p: DrawingParagraph, room: number, wrap: boolean, set: Typesetter): Line[] {
    const lines: Line[] = [];
    const left = p.left ?? 0;
    // A bullet stands at the start of the first line, and its text after it, at the indent or past the bullet.
    const start = (first: boolean) => {
        if (!first) return left;
        const at = left + (p.first ?? 0);
        return p.bullet ? Math.max(left, at + set.width(p.bullet, p.bullet.text)) : at;
    };
    const most = room - (p.right ?? 0);
    let line: Line = { pieces: [], width: start(true), ascent: 0, descent: 0, ends: false };
    let any = false;
    const close = (run: DrawingRun, ends: boolean) => {
        if (!line.pieces.length || !line.ascent) [line.ascent, line.descent] = set.height(run);
        line.ends = ends;
        // Spaces at a line's end hang past it.
        const last = line.pieces[line.pieces.length - 1];
        if (last && !ends) {
            const text = last.text.trimEnd();
            if (text !== last.text) {
                const width = set.width(last.run, text);
                line.width -= last.width - width;
                last.text = text;
                last.width = width;
            }
        }
        lines.push(line);
        line = { pieces: [], width: start(false), ascent: 0, descent: 0, ends: false };
        any = false;
    };
    const put = (run: DrawingRun, text: string, width: number) => {
        const last = line.pieces[line.pieces.length - 1];
        if (last && last.run === run && last.text !== '\t' && text !== '\t') {
            last.text += text;
            last.width += width;
        } else line.pieces.push({ run, text, x: line.width, width });
        line.width += width;
        const [ascent, descent] = set.height(run);
        line.ascent = Math.max(line.ascent, ascent);
        line.descent = Math.max(line.descent, descent);
        any = true;
    };
    for (const run of p.runs)
        for (const [word] of run.text.matchAll(WORDS)) {
            if (word === '\n') {
                close(run, true);
                continue;
            }
            if (word === '\t') {
                const every = p.tabEvery || TAB;
                // A hanging first line's text stops at the indent too.
                const stop =
                    p.tabs?.find((t) => t.at > line.width + 0.5) ??
                    (line.width < left - 0.5 ? { at: left, align: 'left' } : { at: (Math.floor(line.width / every + 0.01) + 1) * every, align: 'left' });
                put(run, '\t', stop.at - line.width);
                continue;
            }
            const width = set.width(run, word);
            if (wrap && any && line.width + set.width(run, word.trimEnd()) > most + 0.01) close(run, false);
            if (!wrap || line.width + width <= most + 0.01 || word.length === 1) {
                put(run, word, width);
                continue;
            }
            // A word longer than a line is broken where the line ends.
            let rest = word;
            while (rest) {
                // No line has room for more than this many characters, so no more are measured.
                let fits = Math.min(rest.length, LONGEST);
                if (line.width + set.width(run, rest.slice(0, fits).trimEnd()) > most + 0.01) {
                    let low = 1;
                    let high = fits;
                    while (low < high) {
                        const middle = (low + high + 1) >> 1;
                        if (line.width + set.width(run, rest.slice(0, middle)) <= most) low = middle;
                        else high = middle - 1;
                    }
                    fits = low;
                }
                const piece = rest.slice(0, fits);
                put(run, piece, set.width(run, piece));
                rest = rest.slice(fits);
                if (rest) close(run, false);
            }
        }
    close(p.runs[p.runs.length - 1], true);
    return lines;
}

export function drawWords(ctx: Context, words: DrawingWords, scale: number) {
    const set = new Typesetter(ctx, scale);
    const columns = Math.max(1, words.columns?.count ?? 1);
    const gap = words.columns?.gap ?? 0;
    const room = Math.max(1, (words.width - gap * (columns - 1)) / columns);
    /** Every line, and how far its foot is below the one before it. */
    const placed: { line: Line; p: DrawingParagraph; first: boolean; before: number; base: number; height: number }[] = [];
    let widest = 0;
    words.paragraphs.forEach((p, i) => {
        broken(p, room, words.wrap, set).forEach((line, j) => {
            const own = line.ascent + line.descent;
            const lines = p.lines;
            let [height, base] = [own, line.ascent];
            if (lines && 'exact' in lines) [height, base] = [lines.exact, lines.exact * 0.8];
            else if (lines) {
                height = own * lines.times;
                // What's added or taken is above the line, but nothing's added above the box's first.
                base = line.ascent + (placed.length || lines.times < 1 ? height - own : 0);
                if (!placed.length && lines.times > 1) height = own;
            }
            widest = Math.max(widest, line.width);
            placed.push({ line, p, first: j === 0, before: j === 0 && i > 0 ? (p.before ?? 0) + (words.paragraphs[i - 1].after ?? 0) : 0, base, height });
        });
    });
    const total = placed.reduce((sum, l) => sum + l.before + l.height, 0);
    let y = columns > 1 ? 0 : words.line === 'middle' ? (words.height - total) / 2 : words.line === 'bottom' ? words.height - total : 0;
    // Text that isn't wrapped lines up with itself, and stands in the box where its first paragraph would.
    const wide = words.wrap ? room : widest;
    const align = words.paragraphs[0]?.align;
    const aside = words.wrap ? 0 : align === 'center' ? (room - widest) / 2 : align === 'right' ? room - widest : 0;
    let column = 0;
    for (const { line, p, first, before, base, height } of placed) {
        y += before;
        if (columns > 1 && y + height > words.height + 0.5 && column < columns - 1 && y > 0) {
            column++;
            y = 0;
        }
        const left = column * (room + gap) + aside;
        const start = line.pieces[0]?.x ?? 0;
        const spare = wide - (p.right ?? 0) - line.width;
        const rtl = !!p.rtl;
        // From the side the text starts from: in right-to-left text, being on the right is no shift at all.
        const shift = p.align === 'center' ? spare / 2 : p.align === (rtl ? 'left' : 'right') ? spare : 0;
        const at = y + base;
        // From right to left, the same is laid out from the other side.
        const place = (x: number, width: number) => (rtl ? left + wide - x - width : left + x);
        if (first && p.bullet) {
            const width = set.width(p.bullet, p.bullet.text);
            const x = (p.left ?? 0) + (p.first ?? 0);
            set.draw({ run: p.bullet, text: p.bullet.text, x, width }, place(x + shift, width), at, rtl);
        }
        const last = line.pieces[line.pieces.length - 1];
        const spaces = p.align === 'justify' && !line.ends && spare > 0 ? line.pieces.reduce((sum, q) => sum + (q.text === '\t' ? 0 : q.text.split(' ').length - 1), 0) : 0;
        let added = 0;
        for (const piece of line.pieces) {
            if (piece.text === '\t' || (piece === last && !piece.text.trim() && piece.x === start)) continue;
            const wider = spaces ? (spare * (piece.text.split(' ').length - 1)) / spaces : 0;
            set.draw(piece, place(piece.x + shift + added, piece.width + wider), at, rtl, wider);
            added += wider;
        }
        y += height;
    }
    set.done();
}
